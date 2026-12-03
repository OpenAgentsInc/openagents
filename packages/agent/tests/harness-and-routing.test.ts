// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace exception #14321)
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { decodeInferenceRequestBodyStream } from "@openagentsinc/shared/node/inference-compression.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  canonicalizeToolCallInput,
  checkBroadOrTccScan,
  clampExecuteBatchTimeoutMs,
  classifyDescriptorHttpError,
  computeSimHash256FromDigests,
  computeToolCallSig,
  detectSecretInMemoryText,
  encodeOutboundInferencePayload,
  evaluateToolCallLoopWindow,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_PROVIDER_ID,
  hammingDistance256,
  isFastTierModelId,
  isPsionicErgoModelId,
  isSubqModelId,
  normalizeDescriptorBaseUrl,
  OPENAGENTS_PROVIDER_ID,
  parseGitignoreContent,
  parseModelRef,
  PSIONIC_ERGO_MODEL_ID,
  resolveInferenceEndpointUrl,
  resolveSessionTieredModelRoute,
  SUBQ_PROVIDER_ID,
  SUBQ_SAVANT_14_MODEL_ID,
  validateExecuteBatchCode,
  VerifiedMemoryLedger,
  type ToolCallWindowEntry
} from "../src/index.ts"

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const srcRoot = path.join(pkgRoot, "src")

function collectTsFiles(dir: string): Array<string> {
  const results: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full))
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(full)
    }
  }
  return results.sort()
}

describe("@openagentsinc/agent package boundaries, provider routing & payload compression", () => {
  it("enforces zero upward imports from packages/agent/src into apps/ or UI packages", () => {
    const files = collectTsFiles(srcRoot)
    expect(files.length).toBeGreaterThan(25)
    const importRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g
    const violations: Array<string> = []

    for (const file of files) {
      const rel = path.relative(pkgRoot, file).replaceAll(path.sep, "/")
      const source = fs.readFileSync(file, "utf8")
      let match: RegExpExecArray | null
      while ((match = importRe.exec(source)) !== null) {
        const spec = match[1] ?? ""
        if (
          spec.startsWith("@openagentsinc/web") ||
          spec.startsWith("@openagentsinc/desktop") ||
          spec.startsWith("@openagentsinc/ui") ||
          spec.includes("/apps/")
        ) {
          violations.push(`${rel} -> ${spec}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it("parses provider/model refs and routes auxiliary turns onto fast-tier models", () => {
    const subqRef = parseModelRef(SUBQ_SAVANT_14_MODEL_ID)
    expect(String(subqRef.providerID)).toBe(SUBQ_PROVIDER_ID)
    expect(isSubqModelId(SUBQ_SAVANT_14_MODEL_ID)).toBe(true)

    const fwRef = parseModelRef(FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID)
    expect(String(fwRef.providerID)).toBe(FIREWORKS_PROVIDER_ID)

    expect(isPsionicErgoModelId(PSIONIC_ERGO_MODEL_ID)).toBe(true)
    expect(isFastTierModelId("gemini-2.5-flash")).toBe(true)

    const titleRoute = resolveSessionTieredModelRoute({
      enabled: true,
      providerID: OPENAGENTS_PROVIDER_ID,
      currentModelId: "gemini-2.5-pro",
      agent: "coding",
      kind: "title"
    })
    expect(titleRoute.nextModelId).not.toBeNull()
    expect(titleRoute.reason).toBe("title")

    const disabledRoute = resolveSessionTieredModelRoute({
      enabled: false,
      providerID: OPENAGENTS_PROVIDER_ID,
      currentModelId: "gemini-2.5-pro",
      agent: "coding",
      kind: "title"
    })
    expect(disabledRoute).toEqual({ nextModelId: null, reason: null })

    expect(resolveInferenceEndpointUrl("https://openagents.com/")).toBe(
      "https://openagents.com/api/v1/inference"
    )
    expect(
      normalizeDescriptorBaseUrl("https://api.openai.com/v1/", "https://api.openai.com/v1")
    ).toBe("https://api.openai.com/v1")
    expect(classifyDescriptorHttpError(401)).toBe("fail_fast")
    expect(classifyDescriptorHttpError(429)).toBe("retryable")
  })

  it("round-trips compressed outbound inference payloads through @openagentsinc/shared/node/inference-compression", async () => {
    const largePrompt = JSON.stringify({
      model: "gemini-4",
      messages: Array.from({ length: 80 }, (_, idx) => ({
        role: "user",
        content: `Repeated context block ${idx}: verify isomorphic shared/agent boundary isolation.`
      }))
    })

    const encoded = await encodeOutboundInferencePayload(largePrompt, { minBytes: 512 })
    expect(encoded.encoding === "zstd" || encoded.encoding === "gzip").toBe(true)
    expect(encoded.wireBytes).toBeLessThan(encoded.rawBytes)

    const bodyBytes =
      typeof encoded.body === "string" ? new TextEncoder().encode(encoded.body) : encoded.body
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bodyBytes)
        controller.close()
      }
    })
    const decoded = await decodeInferenceRequestBodyStream(stream, {
      "content-encoding": encoded.encoding
    })
    expect(decoded.ok).toBe(true)
    if (decoded.ok) {
      expect(decoded.text).toBe(largePrompt)
      expect(decoded.encoding).toBe(encoded.encoding)
    }
  })
})

describe("@openagentsinc/agent TCC confinement, loop breaker, execute_batch & verified memory", () => {
  const tempDirs: Array<string> = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("blocks macOS TCC / global filesystem scans and confined CWD escapes while allowing workspace paths", () => {
    const fakeHome = "/Users/tester"
    const cwd = "/Users/tester/work/openagents"

    expect(checkBroadOrTccScan("read", { filePath: `${cwd}/packages/agent/src/index.ts` }, cwd, fakeHome)).toBeNull()
    expect(checkBroadOrTccScan("shell", { command: "rg -n parseModelRef packages/agent" }, cwd, fakeHome)).toBeNull()

    expect(checkBroadOrTccScan("read", { filePath: "~/Desktop/secrets.txt" }, cwd, fakeHome)).toMatch(/Refused:/)
    expect(checkBroadOrTccScan("shell", { command: "find / -name '*.pem'" }, cwd, fakeHome)).toMatch(/Refused:/)
    expect(checkBroadOrTccScan("shell", { command: "mdfind kMDItemFSName == 'key'" }, cwd, fakeHome)).toMatch(
      /Refused:/
    )
    expect(
      checkBroadOrTccScan("read", { filePath: "/Users/tester/work/other-repo/file.ts" }, cwd, fakeHome, {
        confineCwd: true
      })
    ).toMatch(/escapes confined workspace/)
  })

  it("normalizes shell loop signatures and escalates allow -> warn -> hard_block -> fire_loop", () => {
    const sigA = computeToolCallSig("bash", { command: "git status -sb | head -n 20 2>&1" })
    const sigB = computeToolCallSig("shell", { command: "git   status -sb" })
    expect(sigA).toBe(sigB)
    expect(canonicalizeToolCallInput("bash", "rg foo src | tail -n 40")).toBe("rg foo src")

    const makeEntry = (sig: string, editEpoch = 0): ToolCallWindowEntry => ({
      sig,
      tool: "shell",
      summary: "shell(git status -sb)",
      editEpoch
    })

    const candidate = makeEntry(sigA, 0)
    expect(evaluateToolCallLoopWindow([], candidate, 0).action).toBe("allow")
    expect(evaluateToolCallLoopWindow([candidate], candidate, 0).action).toBe("warn")
    expect(evaluateToolCallLoopWindow([candidate, candidate], candidate, 0).action).toBe("hard_block")
    expect(evaluateToolCallLoopWindow([candidate, candidate], candidate, 1).action).toBe("fire_loop")

    // Edit epoch bump resets duplicate loop counter
    expect(evaluateToolCallLoopWindow([candidate, candidate], makeEntry(sigA, 1), 0).action).toBe("allow")
  })

  it("validates execute_batch timeout bounds, markdown fences, and forbidden host globals", () => {
    expect(clampExecuteBatchTimeoutMs(undefined)).toBe(EXECUTE_BATCH_DEFAULT_TIMEOUT_MS)
    expect(clampExecuteBatchTimeoutMs(999_999)).toBe(EXECUTE_BATCH_MAX_TIMEOUT_MS)
    expect(clampExecuteBatchTimeoutMs(5)).toBe(50)

    expect(validateExecuteBatchCode("```js\nreturn await tools.read({ path: 'README.md' })\n```")).toEqual({
      ok: true,
      code: "return await tools.read({ path: 'README.md' })"
    })
    expect(validateExecuteBatchCode("return 1", true).ok).toBe(false)
    expect(validateExecuteBatchCode("return Bun.file('/etc/passwd')").ok).toBe(false)
    expect(validateExecuteBatchCode("return Deno.readTextFile('/etc/passwd')").ok).toBe(false)
  })

  it("maintains tamper-evident hash-chained VerifiedMemoryLedger and blocks secret writes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-agent-mem-test-"))
    tempDirs.push(tmpDir)
    const logPath = path.join(tmpDir, "events.jsonl")
    const ledger = new VerifiedMemoryLedger(logPath)

    expect(detectSecretInMemoryText("ghp_1234567890abcdefghijklmnopqrstuv")).toBe("GitHub token")
    const rejected = ledger.remember({
      key: "deploy_token",
      value: "sk-proj-1234567890abcdef1234567890",
      scope: "project",
      projectRoot: tmpDir
    })
    expect(rejected.ok).toBe(false)

    const r1 = ledger.remember({
      key: "package_boundary",
      value: "shared browser modules contain zero node:* imports",
      scope: "project",
      projectRoot: tmpDir
    })
    expect(r1.ok).toBe(true)

    const r2 = ledger.revise({
      key: "package_boundary",
      value: "Node helpers live strictly under @openagentsinc/shared/node/*",
      reason: "update",
      scope: "project",
      projectRoot: tmpDir
    })
    expect(r2.ok).toBe(true)
    expect(r2.version).toBe(2)

    const verified = ledger.verifyAndLoad()
    expect(verified.ok).toBe(true)
    expect(verified.events).toHaveLength(2)

    // Tamper with line 1 on disk -> fail-closed verification
    const lines = fs.readFileSync(logPath, "utf8").trim().split("\n")
    const mutated = JSON.parse(lines[0]!) as Record<string, unknown>
    mutated["value"] = "tampered fact"
    fs.writeFileSync(logPath, `${[JSON.stringify(mutated), lines[1]!].join("\n")}\n`, "utf8")

    const afterTamper = ledger.verifyAndLoad()
    expect(afterTamper.ok).toBe(false)
    expect(afterTamper.tamperedAtSeq).toBe(1)
  })

  it("computes deterministic workspace SimHash256 distances and gitignore rules", () => {
    const rules = parseGitignoreContent("# comment\nnode_modules/\n*.log\n!important.log\n", "")
    expect(rules.length).toBe(3)

    const digest = (s: string): Buffer => crypto.createHash("sha256").update(s).digest()
    const simA = computeSimHash256FromDigests([digest("alpha"), digest("beta"), digest("gamma")]).toString("hex")
    const simB = computeSimHash256FromDigests([digest("alpha"), digest("beta"), digest("delta")]).toString("hex")
    expect(hammingDistance256(simA, simA)).toBe(0)
    expect(hammingDistance256(simA, simB)).toBeGreaterThan(0)
  })
})
