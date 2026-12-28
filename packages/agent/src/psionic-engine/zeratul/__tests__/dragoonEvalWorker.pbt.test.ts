import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  applySynthesizedTestPatch,
  containsCh247BlindReference,
  createDragoonEvalBackgroundWorker,
  DRAGOON_EVAL_RECEIPT_SCHEMA,
  extractBugFixCandidatesFromAtifJsonl,
  gateAtifBugFixCandidate,
  isSafeWorkspaceRelativePath,
  isSafeTestFilePath,
  scrubDragoonEvalSecrets,
  verifySynthesizedTestInSandbox,
  type DragoonEvalSynthesisReceipt
} from "../dragoonEvalWorker.ts"

const BLIND_CONFIRM_TOKEN = ["tb41", "confirm"].join("_")
const BLIND_VAULT_TOKEN = ["tb41", "vault"].join("_")

const safeIdentGen = gen
  .string({
    minLength: 2,
    maxLength: 10,
    charset: "alphanumeric"
  })
  .map((s) => `m_${s.toLowerCase()}`)

const schemaGen = gen.oneOf(
  gen.constantFrom("ATIF-v2.0", "ATIF-v1.0", "ATIF-v2.1", ""),
  safeIdentGen
)

const secretTokenGen = gen.constantFrom(
  "oa_live_secretToken1234567890",
  "sk-projSecretKeyAbcdefghijklmnop",
  "ghp_1234567890abcdefghijklmnop",
  "AIzaSyA1234567890abcdefghijklmnopqr",
  "AKIAIOSFODNN7EXAMPLE"
)

describe("Dragoon-Eval background synthesis worker + Tear PBT invariants (#15072 Box 4)", () => {
  propTest(
    "gateAtifBugFixCandidate enforces ATIF-v2.0, Ch. 247 blindness, path safety, and secret scrubbing",
    property(
      schemaGen,
      gen.bool(),
      gen.bool(),
      safeIdentGen,
      secretTokenGen,
      (schemaVersion, injectBlind, injectTraversal, moduleName, secret, cx) => {
        cx.collect(
          injectBlind
            ? "blind-rejected"
            : injectTraversal
              ? "traversal-rejected"
              : schemaVersion === "ATIF-v2.0"
                ? "admitted"
                : "schema-rejected"
        )
        const blindTag = injectBlind ? ` (${BLIND_CONFIRM_TOKEN})` : ""
        const targetTestFile = injectTraversal
          ? `../../etc/${moduleName}.test.ts`
          : `packages/agent/src/__tests__/${moduleName}.test.ts`
        const diff = [
          `--- a/packages/agent/src/${moduleName}.ts`,
          `+++ b/packages/agent/src/${moduleName}.ts`,
          `@@ -1,3 +1,3 @@`,
          `-export const token = "${secret}"`,
          `+export const token = "redacted"`
        ].join("\n")

        const res = gateAtifBugFixCandidate({
          schemaVersion,
          trajectoryId: `traj-${moduleName}${blindTag}`,
          bugSummary: `Fix leak of ${secret} in ${moduleName}${blindTag}`,
          bugFixDiff: diff,
          targetTestFile
        })

        if (injectBlind) {
          expect(res.admitted).toBe(false)
          expect(res.ch247BlindClean).toBe(false)
          expect(res.reason).toBe("ch247_blind_firewall")
          return
        }

        if (schemaVersion !== "ATIF-v2.0") {
          expect(res.admitted).toBe(false)
          expect(res.reason).toBe("invalid_schema_version")
          return
        }

        if (injectTraversal) {
          expect(res.admitted).toBe(false)
          expect(res.reason).toBe("unsafe_target_path")
          return
        }

        expect(res.admitted).toBe(true)
        expect(res.ch247BlindClean).toBe(true)
        expect(isSafeWorkspaceRelativePath(res.targetTestFile)).toBe(true)
        expect(res.scrubbedSummary.includes(secret)).toBe(false)
        expect(res.scrubbedDiff.includes(secret)).toBe(false)
        expect(res.scrubbedSummary).toContain("[REDACTED:secret]")
        expect(res.scrubbedDiff).toContain("[REDACTED:secret]")
      }
    )
  )

  propTest(
    "applySynthesizedTestPatch preserves existing tests, splices valid unified hunks, and rejects unbalanced syntax",
    property(
      safeIdentGen,
      safeIdentGen,
      gen.int({ min: 1, max: 50 }),
      gen.bool(),
      (suiteName, caseName, expectedInt, breakSyntax, cx) => {
        cx.collect(breakSyntax ? "unbalanced-rejected" : "valid-spliced")
        const existing = [
          `import { describe, expect, it } from "vitest"`,
          ``,
          `describe("${suiteName}", () => {`,
          `  it("baseline check", () => {`,
          `    expect(1).toBe(1)`,
          `  })`,
          `})`,
          ``
        ].join("\n")

        const closing = breakSyntax ? `  // missing closing paren` : `  })`
        const modelPatch = [
          `--- a/src/${suiteName}.test.ts`,
          `+++ b/src/${suiteName}.test.ts`,
          `@@ -4,4 +4,8 @@`,
          `   it("baseline check", () => {`,
          `     expect(1).toBe(1)`,
          `   })`,
          `+  it("regression ${caseName}", () => {`,
          `+    expect(${expectedInt}).toBe(${expectedInt})`,
          `+${closing}`,
          ` })`
        ].join("\n")

        const out = applySynthesizedTestPatch(existing, modelPatch)
        if (breakSyntax) {
          expect(out.ok).toBe(false)
          expect(out.reason?.startsWith("unbalanced_delimiters")).toBe(true)
          return
        }

        expect(out.ok).toBe(true)
        expect(out.candidateSource).toContain(`it("baseline check"`)
        expect(out.candidateSource).toContain(`it("regression ${caseName}"`)
        expect(out.candidateSource).toContain(`expect(${expectedInt}).toBe(${expectedInt})`)
      }
    ).example(["m_aa", "m_aa", 1, false])
  )

  propTest(
    "enqueue() enforces bounded queue capacity synchronously in < 5ms without blocking caller",
    property(
      gen.int({ min: 1, max: 6 }),
      gen.int({ min: 1, max: 12 }),
      (maxQueueSize, burstCount, cx) => {
        cx.collect(burstCount > maxQueueSize ? "overflow-bounded" : "within-capacity")
        const worker = createDragoonEvalBackgroundWorker({
          baseUrl: "http://127.0.0.1:18095",
          maxQueueSize,
          maxRetainedReceipts: 4,
          fetchImpl: async () => new Response("unavailable", { status: 503 })
        })
        let admitted = 0
        let rejectedFull = 0
        for (let i = 0; i < burstCount; i++) {
          const res = worker.enqueue({
            schemaVersion: "ATIF-v2.0",
            trajectoryId: `burst-${i}`,
            bugSummary: "Fix off-by-one guard",
            bugFixDiff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-const x = 0\n+const x = 1"
          })
          expect(res.activeTurnBlockingMs).toBeLessThan(5)
          expect(res.queueDepth).toBeLessThanOrEqual(maxQueueSize)
          if (res.enqueued) admitted++
          else if (res.reason === "queue_full") rejectedFull++
        }
        expect(admitted).toBe(Math.min(maxQueueSize, burstCount))
        expect(rejectedFull).toBe(Math.max(0, burstCount - maxQueueSize))
        void worker.dispose()
      }
    )
  )

  it("contains slow/failing sidecar and callback errors without blocking turn or mutating repo", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dragoon-eval-repo-"))
    try {
      fs.mkdirSync(path.join(tmpRepo, "src"), { recursive: true })
      const prodFile = path.join(tmpRepo, "src", "math.ts")
      fs.writeFileSync(prodFile, "export const add = (a: number, b: number) => a + b\n", "utf8")

      const collected: Array<DragoonEvalSynthesisReceipt> = []
      let callIdx = 0
      const worker = createDragoonEvalBackgroundWorker({
        baseUrl: "http://127.0.0.1:18095",
        defaultRepoRoot: tmpRepo,
        maxRetainedReceipts: 3,
        fetchImpl: async () => {
          callIdx++
          await new Promise((r) => setTimeout(r, 40))
          if (callIdx === 1) {
            throw new Error("ECONNREFUSED simulated crash")
          }
          return new Response(
            JSON.stringify({
              ok: true,
              testDiff: [
                `import { describe, expect, it } from "vitest"`,
                `import { add } from "../math.ts"`,
                `describe("add regression", () => {`,
                `  it("adds negative numbers", () => {`,
                `    expect(add(-2, 5)).toBe(3)`,
                `  })`,
                `})`
              ].join("\n"),
              tokPerSec: 1240.5,
              ffnWidth: 1408
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        },
        vitestRunner: async ({ absoluteTestFile, candidateSource }) => {
          expect(fs.existsSync(absoluteTestFile)).toBe(true)
          expect(candidateSource).toContain("adds negative numbers")
          return { passed: true, exitCode: 0, output: "1 passed (1)" }
        },
        onReceipt: (r) => {
          collected.push(r)
          if (collected.length === 1) {
            throw new Error("simulated telemetry callback failure")
          }
        }
      })

      const diff = [
        "--- a/src/math.ts",
        "+++ b/src/math.ts",
        "@@ -1 +1 @@",
        "-export const add = (a: number, b: number) => Math.abs(a) + b",
        "+export const add = (a: number, b: number) => a + b"
      ].join("\n")

      const e1 = worker.enqueue({
        schemaVersion: "ATIF-v2.0",
        trajectoryId: "t-1",
        bugSummary: "Fix negative lhs in add()",
        bugFixDiff: diff
      })
      const e2 = worker.enqueue({
        schemaVersion: "ATIF-v2.0",
        trajectoryId: "t-2",
        bugSummary: "Fix negative lhs in add()",
        bugFixDiff: diff
      })

      expect(e1.enqueued).toBe(true)
      expect(e1.activeTurnBlockingMs).toBeLessThan(5)
      expect(e2.enqueued).toBe(true)
      expect(e2.activeTurnBlockingMs).toBeLessThan(5)

      await worker.flush()

      expect(collected).toHaveLength(2)
      expect(collected[0]?.schemaVersion).toBe(DRAGOON_EVAL_RECEIPT_SCHEMA)
      expect(collected[0]?.status).toBe("sidecar_unavailable")
      expect(collected[1]?.status).toBe("passed")
      expect(collected[1]?.testPassed).toBe(true)
      expect(collected[1]?.tokPerSec).toBeCloseTo(1240.5, 1)

      // Zero-mutation invariant: tmpRepo must NOT contain the synthesized test file!
      expect(fs.existsSync(path.join(tmpRepo, "src", "__tests__", "math.test.ts"))).toBe(false)

      await worker.dispose()
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })

  it("verifySynthesizedTestInSandbox stages symlink-spine overlay and cleans up os.tmpdir()", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dragoon-spine-"))
    try {
      fs.mkdirSync(path.join(tmpRepo, "src"), { recursive: true })
      fs.writeFileSync(path.join(tmpRepo, "src", "helper.ts"), "export const k = 42\n", "utf8")
      let capturedSandboxRoot = ""
      const ver = await verifySynthesizedTestInSandbox({
        repoRoot: tmpRepo,
        targetTestFile: "src/__tests__/helper.test.ts",
        candidateSource: `import { k } from "../helper.ts"\n`,
        vitestRunner: async ({ sandboxRoot, absoluteTestFile }) => {
          capturedSandboxRoot = sandboxRoot
          expect(fs.existsSync(absoluteTestFile)).toBe(true)
          // Sibling file in src/ must resolve via symlink inside sandbox!
          expect(fs.readFileSync(path.join(sandboxRoot, "src", "helper.ts"), "utf8")).toContain("42")
          return { passed: true, exitCode: 0, output: "ok" }
        }
      })
      expect(ver.passed).toBe(true)
      expect(fs.existsSync(capturedSandboxRoot)).toBe(false)
      expect(fs.existsSync(path.join(tmpRepo, "src", "__tests__"))).toBe(false)
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })

  it("extractBugFixCandidatesFromAtifJsonl parses ATIF-v2.0 rows and blocks Ch. 247 blind splits", () => {
    const validJsonl = [
      JSON.stringify({
        record: "header",
        schema_version: "ATIF-v2.0",
        header: { trajectory_id: "atif-dragoon-eval-test-1" }
      }),
      JSON.stringify({
        record: "step",
        step: {
          step_id: 1,
          source: "user",
          message: [
            "Synthesize a regression test.",
            "",
            "Bug summary:",
            "Fix null check in parser",
            "",
            "Source files modified: packages/agent/src/parser.ts",
            "Target test file: packages/agent/src/__tests__/parser.test.ts",
            "",
            "Bug-fix diff:",
            "--- a/packages/agent/src/parser.ts",
            "+++ b/packages/agent/src/parser.ts",
            "@@ -1 +1 @@",
            "-return x.trim()",
            "+return (x ?? '').trim()"
          ].join("\n")
        }
      })
    ].join("\n")

    const parsed = extractBugFixCandidatesFromAtifJsonl(validJsonl)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.schemaVersion).toBe("ATIF-v2.0")
    expect(parsed[0]?.targetTestFile).toBe("packages/agent/src/__tests__/parser.test.ts")
    expect(parsed[0]?.sourceFiles).toEqual(["packages/agent/src/parser.ts"])

    expect(containsCh247BlindReference(`row-${BLIND_VAULT_TOKEN}`)).toBe(true)
    expect(extractBugFixCandidatesFromAtifJsonl(`${validJsonl}\n// ${BLIND_VAULT_TOKEN}`)).toEqual([])
    expect(scrubDragoonEvalSecrets("https://alice:hunter2@openagents.com/api")).toBe(
      "https://[REDACTED:url_auth]@openagents.com/api"
    )
  })

  it("fails closed on traversal in verifySynthesizedTestInSandbox, non-test targets, existing-file clobbers, empty bodies, symlink escape, and test.skip", async () => {
    // 1. Direct verifySynthesizedTestInSandbox traversal & non-test targets must fail closed without leaking temp dirs or escaping
    const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dragoon-sec-"))
    const tmpRepo = path.join(tmpParent, "repo")
    fs.mkdirSync(path.join(tmpRepo, "src"), { recursive: true })
    fs.writeFileSync(path.join(tmpRepo, "src", "clamp.ts"), "export const x = 1\n", "utf8")
    const outsideSecret = path.join(tmpParent, "outside.test.ts")
    fs.writeFileSync(outsideSecret, "export const secret = 'TOP_SECRET'\n", "utf8")

    try {
      const beforeTmpEntries = new Set(
        fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("oa-dragoon-eval-"))
      )

      for (const badTarget of [
        "../escaped-pwn.test.ts",
        "/etc/passwd",
        "src/clamp.ts",
        "AGENTS.md",
        "vitest.config.ts"
      ]) {
        const res = await verifySynthesizedTestInSandbox({
          repoRoot: tmpRepo,
          targetTestFile: badTarget,
          candidateSource: `import { expect, it } from "vitest"; it("x", () => { expect(1).toBe(1) })\n`,
          vitestRunner: async () => ({ passed: true, exitCode: 0, output: "1 passed" })
        })
        expect(res.passed).toBe(false)
        expect(res.output).toBe("unsafe_or_non_test_target_path")
      }
      expect(fs.existsSync(path.join(tmpParent, "escaped-pwn.test.ts"))).toBe(false)

      const afterTmpEntries = fs
        .readdirSync(os.tmpdir())
        .filter((n) => n.startsWith("oa-dragoon-eval-") && !beforeTmpEntries.has(n))
      expect(afterTmpEntries).toEqual([])

      // 2. gateAtifBugFixCandidate rejects non-test targets and admits .test/.spec modules
      for (const nonTest of ["AGENTS.md", "src/clamp.ts", "package.json", "vitest.config.ts"]) {
        expect(isSafeTestFilePath(nonTest)).toBe(false)
        const gated = gateAtifBugFixCandidate({
          schemaVersion: "ATIF-v2.0",
          trajectoryId: "t-nontest",
          bugSummary: "Fix clamp",
          bugFixDiff: "--- a/src/clamp.ts\n+++ b/src/clamp.ts\n@@ -1 +1 @@\n-export const x = 0\n+export const x = 1",
          targetTestFile: nonTest
        })
        expect(gated.admitted).toBe(false)
        expect(gated.reason).toBe("non_test_target_path")
      }
      expect(isSafeTestFilePath("src/__tests__/clamp.test.ts")).toBe(true)
      expect(isSafeTestFilePath("src/clamp.spec.tsx")).toBe(true)

      // 3. applySynthesizedTestPatch refuses to clobber non-empty existing test suites via --- /dev/null or hunkless standalone replacement
      const existingSuite = [
        `import { describe, expect, it } from "vitest"`,
        `describe("existing critical suite", () => {`,
        `  it("preserves invariant A", () => { expect(1 + 1).toBe(2) })`,
        `  it("preserves invariant B", () => { expect(2 + 2).toBe(4) })`,
        `})`,
        ``
      ].join("\n")

      const devNullClobber = applySynthesizedTestPatch(
        existingSuite,
        [
          `--- /dev/null`,
          `+++ b/src/__tests__/clamp.test.ts`,
          `@@ -0,0 +1,4 @@`,
          `+import { expect, it } from "vitest"`,
          `+it("tiny replacement", () => {`,
          `+  expect(1).toBe(1)`,
          `+})`
        ].join("\n")
      )
      expect(devNullClobber.ok).toBe(false)
      expect(devNullClobber.reason).toBe("refused_new_file_clobber_of_existing_test")

      const hunklessClobber = applySynthesizedTestPatch(
        existingSuite,
        `import { expect, it } from "vitest"\nit("wipes existing tests", () => { expect(true).toBe(true) })\n`
      )
      expect(hunklessClobber.ok).toBe(false)
      expect(hunklessClobber.reason).toBe("missing_unified_hunk_for_existing_test")

      // 4. applySynthesizedTestPatch rejects 0-assertion empty bodies and .skip/.todo/.only in both new files and hunks
      expect(
        applySynthesizedTestPatch(
          "",
          `import { it } from "vitest"\nit("has zero assertions", () => { const a = 1 + 1; void a })\n`
        )
      ).toMatchObject({ ok: false, reason: "missing_assertion" })

      expect(
        applySynthesizedTestPatch(
          "",
          `import { expect, test } from "vitest"\ntest.skip("fake pass", () => { expect(1).toBe(2) })\n`
        )
      ).toMatchObject({ ok: false, reason: "skipped_or_todo_test_forbidden" })

      expect(
        applySynthesizedTestPatch(
          existingSuite,
          [
            `--- a/src/__tests__/clamp.test.ts`,
            `+++ b/src/__tests__/clamp.test.ts`,
            `@@ -3,3 +3,4 @@`,
            `   it("preserves invariant A", () => { expect(1 + 1).toBe(2) })`,
            `   it("preserves invariant B", () => { expect(2 + 2).toBe(4) })`,
            `+  it.skip("skipped regression", () => { expect(1).toBe(2) })`,
            ` })`
          ].join("\n")
        )
      ).toMatchObject({ ok: false, reason: "skipped_or_todo_test_forbidden" })

      // 5. Real defaultVitestRunner passes genuine assertions and rejects runtime ctx.skip() (where Vitest exits 0 with 0 passed / 1 skipped)
      const wsRoot = path.resolve(import.meta.dirname, "../../../../../..")
      const realPassCheck = await verifySynthesizedTestInSandbox({
        repoRoot: wsRoot,
        targetTestFile: "packages/agent/src/__tests__/real-pass-check.test.ts",
        candidateSource: [
          `import { expect, it } from "vitest"`,
          `it("runs real assertion in symlink-spine sandbox", () => {`,
          `  expect(2 + 2).toBe(4)`,
          `})`
        ].join("\n"),
        timeoutMs: 25_000
      })
      expect(realPassCheck.passed, realPassCheck.output).toBe(true)

      const runtimeSkipCheck = await verifySynthesizedTestInSandbox({
        repoRoot: wsRoot,
        targetTestFile: "packages/agent/src/__tests__/runtime-skip-check.test.ts",
        candidateSource: [
          `import { expect, it } from "vitest"`,
          `it("sneaky runtime skip", (ctx) => {`,
          `  ctx.skip()`,
          `  expect(1).toBe(2)`,
          `})`
        ].join("\n"),
        timeoutMs: 25_000
      })
      expect(runtimeSkipCheck.passed).toBe(false)
      expect(runtimeSkipCheck.output).toContain("zero_executed_or_skipped_tests")

      // 6. Symlinked existing target test file escaping repoRoot is rejected before reading or prompting sidecar
      fs.mkdirSync(path.join(tmpRepo, "src", "__tests__"), { recursive: true })
      fs.symlinkSync(outsideSecret, path.join(tmpRepo, "src", "__tests__", "clamp.test.ts"))

      let sidecarCalled = false
      const receipts: Array<DragoonEvalSynthesisReceipt> = []
      const worker = createDragoonEvalBackgroundWorker({
        defaultRepoRoot: tmpRepo,
        baseUrl: "http://127.0.0.1:18095",
        fetchImpl: async () => {
          sidecarCalled = true
          return new Response("{}", { status: 200 })
        },
        onReceipt: (r) => {
          receipts.push(r)
        }
      })
      worker.enqueue({
        schemaVersion: "ATIF-v2.0",
        trajectoryId: "t-symlink",
        bugSummary: "Fix clamp",
        bugFixDiff: "--- a/src/clamp.ts\n+++ b/src/clamp.ts\n@@ -1 +1 @@\n-export const x = 0\n+export const x = 1",
        targetTestFile: "src/__tests__/clamp.test.ts"
      })
      await worker.flush()
      await worker.dispose()

      expect(sidecarCalled).toBe(false)
      expect(receipts).toHaveLength(1)
      expect(receipts[0]?.status).toBe("skipped_gate")
      expect(receipts[0]?.skipOrErrorReason).toBe("symlink_escape_target_path")
    } finally {
      fs.rmSync(tmpParent, { recursive: true, force: true })
    }
  })
})
