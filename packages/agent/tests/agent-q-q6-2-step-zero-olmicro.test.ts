// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q6.2 Step-0 probes & Olmicro Judgment curator tests)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  AGENT_Q_CONTEXT_TOKENS,
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  executeOlmicroStepZeroJudgment
} from "../src/index.ts"

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkGitRepo = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
  for (const pkg of ["auth", "billing", "ledger", "router", "storage"]) {
    const sub = path.join(dir, "packages", pkg, "src")
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(sub, "index.js"), `export const ${pkg}Ready = true;\n`, "utf8")
    fs.writeFileSync(path.join(sub, "helpers.js"), `export function init_${pkg}() { return 1; }\n`, "utf8")
  }
  const targetDir = path.join(dir, "packages", "analytics", "rollup")
  fs.mkdirSync(targetDir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, "INVARIANTS.md"),
    "- Keep sumPositive strictly summing positive integers only.\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "step0-fixture", type: "module" }),
    "utf8"
  )
  fs.writeFileSync(
    path.join(targetDir, "calc.js"),
    [
      "export function sumPositive(nums) {",
      "  let total = 0;",
      "  for (const n of nums) {",
      "    if (n >= 0) total -= n;",
      "  }",
      "  return total;",
      "}",
      ""
    ].join("\n"),
    "utf8"
  )
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
  return dir
}

describe("Phase Q6.2 (#14377) — Live Step-0 Probe Battery & Co-Resident Olmicro Judgment Curator", () => {
  it("enforces #authority QA_ROLE_JUDGMENT role isolation, resolves basename git paths in <250ms, and runs Olmicro scorer in <50ms", async () => {
    const repo = mkGitRepo("oa-q6-2-unit-")

    // `#authority` Judgment role MUST refuse external effects or policy authorization
    await expect(
      executeOlmicroStepZeroJudgment({
        rootCwd: repo,
        prompt: "Fix sumPositive in calc.js",
        wantsEffects: true
      })
    ).rejects.toThrow(/QA_ROLE_JUDGMENT/)

    await expect(
      executeOlmicroStepZeroJudgment({
        rootCwd: repo,
        prompt: "Fix sumPositive in calc.js",
        wantsPolicyAuth: true
      })
    ).rejects.toThrow(/QA_ROLE_JUDGMENT/)

    // 36GB+ / 128GB co-residency + basename `calc.js` -> `src/calc.js` resolution
    const res128 = await executeOlmicroStepZeroJudgment({
      rootCwd: repo,
      prompt: "Fix the subtraction bug in sumPositive inside calc.js",
      unifiedOrVramGb: 128
    })
    expect(res128.authorityRoleVerified).toBe(true)
    expect(res128.coResidencyAdmitted).toBe(true)
    expect(res128.scorerElapsedMs).toBeLessThan(50)
    expect(res128.briefing.elapsedMs).toBeLessThan(250)
    expect(res128.briefing.renderedEpochZeroBriefing).toContain("packages/analytics/rollup/calc.js")
    expect(res128.briefing.renderedEpochZeroBriefing).toContain("if (n >= 0) total -= n;")
    expect(res128.briefing.resolvedFullTargetPaths).toHaveLength(1)

    // 16GB tier cleanly falls back without admitting co-resident Olmicro sidecar
    const res16 = await executeOlmicroStepZeroJudgment({
      rootCwd: repo,
      prompt: "Fix sumPositive in calc.js",
      unifiedOrVramGb: 16
    })
    expect(res16.coResidencyAdmitted).toBe(false)
    expect(res16.briefing.renderedEpochZeroBriefing).toContain("packages/analytics/rollup/calc.js")

    // Active HTTP sidecar endpoint (`admitStatus === "ok"`) honored in <50ms
    const customCkpt = fs.mkdtempSync(path.join(os.tmpdir(), "oa-q6-2-ckpt-"))
    cleanupDirs.push(customCkpt)
    fs.writeFileSync(path.join(customCkpt, "config.json"), "{}")
    fs.writeFileSync(path.join(customCkpt, "tokenizer.json"), JSON.stringify({ model: { vocab: { sum: 1 } } }))
    fs.writeFileSync(path.join(customCkpt, "sidecar_heads.json"), "{}")
    fs.writeFileSync(path.join(customCkpt, "model.safetensors"), "weights")

    const sidecarSrv = http.createServer((_req, resp) => {
      resp.writeHead(200, { "content-type": "application/json" })
      resp.end(JSON.stringify({ scores: { "packages/analytics/rollup/calc.js": "full", git: "omit" } }))
    })
    await new Promise<void>((r) => sidecarSrv.listen(0, "127.0.0.1", () => r()))
    const sidecarPort = (sidecarSrv.address() as AddressInfo).port
    try {
      const resRemote = await executeOlmicroStepZeroJudgment({
        rootCwd: repo,
        prompt: "Fix calc.js",
        unifiedOrVramGb: 36,
        checkpointDir: customCkpt,
        judgmentEndpointUrl: `http://127.0.0.1:${sidecarPort}/judge`
      })
      expect(resRemote.usedLiveSidecarEndpoint).toBe(true)
      expect(resRemote.checkpointAdmitStatus).toBe("ok")
      expect(resRemote.briefing.chunks.some((c) => c.kind === "git")).toBe(false)
    } finally {
      await new Promise<void>((r) => sidecarSrv.close(() => r()))
    }
  })

  it(
    "freezes <step_zero_briefing> into Epoch 0 and eliminates exploratory read/shell calls on live psionic-qwen4-serve",
    async () => {
      let qwen4Live = false
      try {
        const resp = await fetch("http://127.0.0.1:8093/health", {
          signal: AbortSignal.timeout(1_500)
        })
        qwen4Live = resp.ok
      } catch {
        qwen4Live = false
      }
      if (!qwen4Live) return

      const runTrial = async (enableStepZero: boolean) => {
        const repo = mkGitRepo(`oa-q6-2-live-${enableStepZero ? "on" : "off"}-`)
        const calcPath = path.join(repo, "packages", "analytics", "rollup", "calc.js")
        let exploratoryCallsBeforeFirstEdit = 0
        let totalViewOrCommandCalls = 0

        const stepEvents: Array<string> = []
        const engine = new OpenAgentsEngine({
          cwd: repo,
          configDir: path.join(repo, ".opencode-cfg"),
          sessionsDir: path.join(repo, ".oa-sessions"),
          storesDir: path.join(repo, ".oa-stores"),
          searchDbPath: path.join(repo, ".oa-search", "conversations.db"),
          projectsDir: path.join(repo, ".oa-projects"),
          indexDir: path.join(repo, ".oa-index"),
          databasePath: ":memory:",
          harness: {
            qStepZeroProbes: enableStepZero
          },
          psionic: {
            ensureServerBaseUrl: async () => "http://127.0.0.1:8093/v1",
            ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:8093/v1",
            getContextLimit: () => AGENT_Q_CONTEXT_TOKENS,
            getQwen4ContextLimit: () => AGENT_Q_CONTEXT_TOKENS
          },
          agentQ: {
            mode: "psionic-qwen4",
            enablePrefixPrewarm: false,
            ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:8093/v1"
          },
          onEvent: (ev) => {
            if (ev.kind === "view" || ev.kind === "command" || ev.kind === "edit") {
              stepEvents.push(`${ev.kind}:${(ev as unknown as Record<string, unknown>)["tool"] ?? ""}:${(ev as unknown as Record<string, unknown>)["title"] ?? ""}`)
            }
            if (ev.kind === "view" || ev.kind === "command") {
              totalViewOrCommandCalls += 1
              const alreadyPatched = fs.readFileSync(calcPath, "utf8").includes("total += n")
              if (!alreadyPatched) {
                exploratoryCallsBeforeFirstEdit += 1
              }
            }
          }
        })

        try {
          await engine.start()
          const t0 = performance.now()
          await engine.sendPrompt(
            "Fix the subtraction bug in `sumPositive` inside `calc.js` so it adds `n` instead of subtracting `n`, then reply concisely without running shell commands.",
            { model: AGENT_Q_MODEL_OPTION_ID }
          )
          await engine.waitForIdle()
          const elapsedMs = Math.round(performance.now() - t0)
          const patched = fs.readFileSync(calcPath, "utf8")
          const diag = engine.getHarnessDiagnostics()
          return {
            elapsedMs,
            exploratoryCallsBeforeFirstEdit,
            totalViewOrCommandCalls,
            stepEvents,
            fixed: patched.includes("total += n"),
            qStepZeroBriefings: diag.qStepZeroBriefings,
            prefixInvalidations: diag.prefixInvalidations
          }
        } finally {
          await engine.close().catch(() => undefined)
        }
      }

      const withoutStepZero = await runTrial(false)
      const withStepZero = await runTrial(true)
      console.info(JSON.stringify({ q62PairedLiveQwen4: { withStepZero, withoutStepZero } }))

      expect(withStepZero.qStepZeroBriefings).toBe(1)
      expect(withStepZero.prefixInvalidations).toBe(0)
      expect(withStepZero.fixed).toBe(true)
      expect(withStepZero.exploratoryCallsBeforeFirstEdit).toBe(0)
      expect(withoutStepZero.exploratoryCallsBeforeFirstEdit).toBeGreaterThanOrEqual(1)
      expect(withStepZero.totalViewOrCommandCalls).toBeLessThan(
        withoutStepZero.totalViewOrCommandCalls
      )
      expect(withStepZero.elapsedMs).toBeLessThan(withoutStepZero.elapsedMs)
    },
    90_000
  )
})
