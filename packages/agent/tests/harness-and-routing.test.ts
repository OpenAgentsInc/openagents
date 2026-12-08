// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace exception #14321)
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { decodeInferenceRequestBodyStream } from "@openagentsinc/shared/node/inference-compression.ts"
import { Effect } from "effect"
import { Tool } from "@opencode/plugin/effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  canonicalizeToolCallInput,
  checkBroadOrTccScan,
  clampExecuteBatchTimeoutMs,
  classifyDescriptorHttpError,
  computeSimHash256FromDigests,
  computeToolCallSig,
  createNeonProviderPlugin,
  createOaWorkerHarnessPlugin,
  detectLatestTruncatedWriteToolFailure,
  detectSecretInMemoryText,
  encodeOutboundInferencePayload,
  evaluateReadOnlySpinGuard,
  evaluateToolCallLoopWindow,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  extractChunkSliceTargetKey,
  buildCompactLocalCodingSystemPrompt,
  captureCacheStableGitSnapshot,
  COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES,
  isUntrackedBuildArtifactGhost,
  normalizeAgentQQwen4RequestBody,
  resolveAgentCapabilityProfile,
  FIREWORKS_DEEPSEEK_V4P1_FLASH_ULTRAFAST_MODEL_ID,
  FIREWORKS_PROVIDER_ID,
  hammingDistance256,
  isFastTierModelId,
  isPsionicErgoModelId,
  isSubqModelId,
  isTransientNeonError,
  isTruncatedStreamError,
  normalizeDescriptorBaseUrl,
  OPENAGENTS_PROVIDER_ID,
  parseGitignoreContent,
  parseModelRef,
  PSIONIC_ERGO_MODEL_ID,
  resolveInferenceEndpointUrl,
  resolveSessionTieredModelRoute,
  STREAM_TRUNCATION_RECOVERY_CUE,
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

  it("normalizes shell loop signatures and escalates allow -> warn -> hard_block", () => {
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
    expect(evaluateToolCallLoopWindow([], candidate).action).toBe("allow")
    expect(evaluateToolCallLoopWindow([candidate], candidate).action).toBe("warn")
    expect(evaluateToolCallLoopWindow([candidate, candidate], candidate).action).toBe("hard_block")
    expect(evaluateToolCallLoopWindow([candidate, candidate, candidate], candidate).action).toBe("hard_block")

    // Edit epoch bump resets duplicate loop counter
    expect(evaluateToolCallLoopWindow([candidate, candidate], makeEntry(sigA, 1)).action).toBe("allow")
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

  it("classifies truncated SSE stream errors in isTransientNeonError and injects Stream Truncation Recovery cues on aborted write/edit tool calls", async () => {
    expect(isTransientNeonError(undefined, "OpenAI Chat stream ended without finish_reason")).toBe(true)
    expect(isTransientNeonError(undefined, "provider.invalid-output: incomplete-stream")).toBe(true)
    expect(isTransientNeonError(undefined, '{"error":{"code":"stream_interrupted"}}')).toBe(true)
    expect(
      isTransientNeonError(
        undefined,
        "Upstream inference stream interrupted before completion (timeout or connection reset)."
      )
    ).toBe(true)
    expect(isTransientNeonError(401, "Unauthorized")).toBe(false)
    expect(isTransientNeonError(400, "Invalid argument")).toBe(false)

    expect(isTruncatedStreamError("OpenAI Chat stream ended without finish_reason")).toBe(true)
    expect(isTruncatedStreamError({ type: "provider.invalid-output", classification: "incomplete-stream" })).toBe(true)
    expect(isTruncatedStreamError({ message: "Upstream error", response: { body: '{"code":"stream_interrupted"}' } })).toBe(true)
    expect(isTruncatedStreamError("ENOENT: no such file or directory")).toBe(false)

    // 1. Verify Neon retry hook retries stream_interrupted / ended without finish_reason
    let neonRetryHook: ((event: Record<string, unknown>) => Effect.Effect<void>) | null = null
    const neonPlugin = createNeonProviderPlugin({
      getApiOrigin: () => "https://openagents.com",
      getAuthHeader: () => "Bearer test",
      requireAuth: false
    })
    await Effect.runPromise(
      Effect.scoped(
        neonPlugin.effect({
          provider: { transform: () => Effect.void },
          model: { transform: () => Effect.void },
          session: {
            hook: (name: string, fn: (event: Record<string, unknown>) => Effect.Effect<void>) =>
              Effect.sync(() => {
                if (name === "retry") neonRetryHook = fn
              })
          },
          http: { hook: () => Effect.void }
        } as never)
      )
    )
    expect(neonRetryHook).not.toBeNull()
    const retryEvent: Record<string, unknown> = {
      sessionID: "ses_trunc_1",
      attempt: 1,
      error: {
        type: "provider.invalid-output",
        message: "OpenAI Chat stream ended without finish_reason"
      },
      decision: { retry: false }
    }
    await Effect.runPromise(neonRetryHook!(retryEvent))
    expect(retryEvent["decision"]).toEqual({ retry: true, delay: 500 })

    // 2. Verify detectLatestTruncatedWriteToolFailure detects raw OpenCode SessionMessage failed write (executed: false)
    const storedOpenCodeItems = [
      { id: "msg_u1", type: "user", text: "Write the full 900-line specification to docs/spec.md" },
      {
        id: "msg_a1",
        type: "assistant",
        finish: "error",
        error: {
          type: "provider.invalid-output",
          message: "OpenAI Chat stream ended without finish_reason"
        },
        content: [
          { type: "reasoning", text: "Drafting full spec..." },
          {
            type: "tool",
            id: "call_w1",
            name: "write",
            executed: false,
            state: {
              status: "error",
              input: {},
              error: {
                type: "provider.invalid-output",
                message: "OpenAI Chat stream ended without finish_reason"
              }
            }
          }
        ]
      }
    ]
    const detected = detectLatestTruncatedWriteToolFailure(storedOpenCodeItems)
    expect(detected).not.toBeNull()
    expect(detected?.toolName).toBe("write")

    // Once a subsequent concise write succeeds, no stale recovery cue should trigger
    const recoveredItems = [
      ...storedOpenCodeItems,
      {
        id: "msg_a2",
        type: "assistant",
        finish: "tool-calls",
        content: [
          {
            type: "tool",
            id: "call_w2",
            name: "write",
            executed: false,
            state: {
              status: "completed",
              input: { path: "docs/spec.md", content: "# Concise outline" },
              content: [{ type: "text", text: "Wrote docs/spec.md" }]
            }
          }
        ]
      }
    ]
    expect(detectLatestTruncatedWriteToolFailure(recoveredItems)).toBeNull()

    // 3. End-to-end plugin test: when OpenCode's toLLMMessages2 strips the failed assistant message
    //    on Outcome.Retry(freshAssistant: true), oaWorkerHarnessPlugin reads ctx.session.context()
    //    after retry and injects STREAM_TRUNCATION_RECOVERY_CUE into the next LLM request tail!
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-trunc-recovery-"))
    tempDirs.push(tmpDir)
    const sessionHooks = new Map<string, (event: any) => Effect.Effect<void>>()
    const toolHooks = new Map<string, (event: any) => Effect.Effect<void>>()

    const harnessPlugin = createOaWorkerHarnessPlugin({
      getCwd: () => tmpDir,
      sessionsDir: path.join(tmpDir, "sessions"),
      storesDir: path.join(tmpDir, "stores"),
      projectsDir: path.join(tmpDir, "projects"),
      indexDir: path.join(tmpDir, "index"),
      searchDbPath: path.join(tmpDir, "search.db"),
      speculativeCompaction: false,
      config: {
        lspTools: false,
        dynamicTools: false,
        workspaceIndex: false,
        multiRepoDiscovery: false,
        gitSnapshot: false
      }
    })

    await Effect.runPromise(
      Effect.scoped(
        harnessPlugin.effect({
          permission: { hook: () => Effect.void },
          shell: { hook: () => Effect.void },
          agent: { transform: () => Effect.void },
          tool: {
            transform: () => Effect.void,
            reload: () => Effect.void,
            list: () => Effect.succeed([]),
            hook: (name: string, fn: (event: any) => Effect.Effect<void>) =>
              Effect.sync(() => {
                toolHooks.set(name, fn)
              })
          },
          session: {
            get: () => Effect.succeed({ id: "ses_trunc_1" }),
            context: () => Effect.succeed(storedOpenCodeItems),
            synthetic: () => Effect.void,
            hook: (name: string, fn: (event: any) => Effect.Effect<void>) =>
              Effect.sync(() => {
                sessionHooks.set(name, fn)
              })
          }
        } as never)
      )
    )

    const harnessRetry = sessionHooks.get("retry")
    const harnessContext = sessionHooks.get("context")
    const toolAfter = toolHooks.get("execute.after")
    expect(harnessContext).toBeDefined()
    expect(toolAfter).toBeDefined()

    if (harnessRetry) {
      await Effect.runPromise(
        harnessRetry({
          sessionID: "ses_trunc_1",
          agent: "build",
          model: { providerID: OPENAGENTS_PROVIDER_ID, id: "google/gemini-4-carbon" },
          error: {
            type: "provider.internal",
            message:
              "Upstream inference stream interrupted before completion (timeout or connection reset).",
            response: { body: '{"error":{"code":"stream_interrupted"}}' }
          },
          attempt: 1,
          decision: { retry: true, delay: 500 }
        })
      )
    }

    const contextEvent = {
      sessionID: "ses_trunc_1",
      agent: "build",
      model: { providerID: OPENAGENTS_PROVIDER_ID, id: "google/gemini-4-carbon" },
      system: [{ type: "text" as const, text: "Today's date: Sat Dec 05 2026" }],
      tools: {},
      options: {},
      // Note: OpenCode's toLLMMessages2 stripped msg_a1 because executed === false, leaving only msg_u1!
      messages: [
        {
          id: "msg_u1",
          role: "user" as const,
          content: [{ type: "text" as const, text: "Write the full 900-line specification to docs/spec.md" }]
        }
      ]
    }
    await Effect.runPromise(harnessContext!(contextEvent))
    const serializedTail = JSON.stringify(contextEvent.messages[0])
    expect(serializedTail).toContain(STREAM_TRUNCATION_RECOVERY_CUE)
    expect(serializedTail).toContain("<= 150")

    // 4. Also verify tool.hook("execute.after") attaches the recovery cue when status === "error"
    const afterErrEvent = {
      id: "call_w_err",
      sessionID: "ses_trunc_1",
      agent: "build",
      messageID: "msg_a3",
      tool: "write",
      codemode: false,
      input: { path: "docs/spec.md" },
      status: "error" as const,
      error: new Tool.Error({ message: "OpenAI Chat stream ended without finish_reason" })
    }
    await Effect.runPromise(toolAfter!(afterErrEvent))
    expect(afterErrEvent.error.message).toContain(STREAM_TRUNCATION_RECOVERY_CUE)
  })

  it("enforces read-only spin ceiling, shell chunk-slice loop detection, and Agent Q reasoning-repeat escape (#14487)", () => {
    // 1. Agent Q resolves to tight 14-step soft / 20-step hard read-only spin profile
    const qProfile = resolveAgentCapabilityProfile({
      providerID: "agent-q",
      modelID: "agent-q",
      contextTokens: 262_144,
      agentRole: "build"
    })
    expect(qProfile.readOnlySpinSteps).toBe(14)

    const spinSoft = evaluateReadOnlySpinGuard({
      consecutiveReadOnlySteps: 14,
      softSpinCap: qProfile.readOnlySpinSteps,
      enforceLocalCap: true,
      isGoalModeTurn: false,
      isSpecialistRole: false,
      isIncomingToolReadOnly: true,
      readOnlySpinCueAlreadySent: false
    })
    expect(spinSoft.shouldWarnAfter).toBe(true)
    expect(spinSoft.shouldHardBlock).toBe(false)
    expect(spinSoft.softWarnMessage).toContain("informational or explanation question")

    const spinHard = evaluateReadOnlySpinGuard({
      consecutiveReadOnlySteps: 20,
      softSpinCap: qProfile.readOnlySpinSteps,
      enforceLocalCap: true,
      isGoalModeTurn: false,
      isSpecialistRole: false,
      isIncomingToolReadOnly: true,
      readOnlySpinCueAlreadySent: true
    })
    expect(spinHard.shouldHardBlock).toBe(true)

    // Mutating tools (`edit`) and `/goal` turns remain unblocked at the read-only ceiling
    expect(
      evaluateReadOnlySpinGuard({
        consecutiveReadOnlySteps: 25,
        softSpinCap: qProfile.readOnlySpinSteps,
        enforceLocalCap: true,
        isGoalModeTurn: false,
        isSpecialistRole: false,
        isIncomingToolReadOnly: false,
        readOnlySpinCueAlreadySent: true
      }).shouldHardBlock
    ).toBe(false)
    expect(
      evaluateReadOnlySpinGuard({
        consecutiveReadOnlySteps: 25,
        softSpinCap: qProfile.readOnlySpinSteps,
        enforceLocalCap: true,
        isGoalModeTurn: true,
        isSpecialistRole: false,
        isIncomingToolReadOnly: true,
        readOnlySpinCueAlreadySent: true
      }).shouldHardBlock
    ).toBe(false)

    // 2. Shell chunk-slicing (`git show <rev>:<path> | sed -n ...`) warns at 4x and hard-blocks at 6x
    const makeSliceEntry = (range: string): ToolCallWindowEntry => {
      const cmd = `cd /repo && git show 3c29e03815^:apps/openagents-desktop/page/layout/layout.coax | sed -n '${range}p'`
      return {
        sig: computeToolCallSig("shell", { command: cmd }),
        tool: "shell",
        summary: cmd,
        editEpoch: 0,
        sliceTargetKey: extractChunkSliceTargetKey("shell", { command: cmd })
      }
    }
    expect(makeSliceEntry("1,60").sliceTargetKey).toBe(
      "git-show:3c29e03815^:apps/openagents-desktop/page/layout/layout.coax"
    )
    const sliceHistory = [makeSliceEntry("1,60"), makeSliceEntry("60,120"), makeSliceEntry("120,200")]
    expect(evaluateToolCallLoopWindow(sliceHistory, makeSliceEntry("200,300")).action).toBe("warn")
    const sliceHistory5 = [...sliceHistory, makeSliceEntry("200,300"), makeSliceEntry("300,400")]
    expect(evaluateToolCallLoopWindow(sliceHistory5, makeSliceEntry("400,500")).action).toBe("hard_block")

    // 3. Agent Q reasoning-repeat escape breaks deterministic greedy `<think>` clone loops
    const repeatedReasoning =
      "The user is asking about the Linux desktop app header — where the header is defined, where the colors are defined. I found the source in git history (deleted in commit 3c29e03815)."
    const normalReq = normalizeAgentQQwen4RequestBody(
      { messages: [{ role: "user", content: "explain header" }] },
      { reasoningEffort: "low" }
    )
    expect(normalReq["temperature"]).toBe(0.0)
    expect(normalReq["reasoning_effort"]).toBe("low")

    const cloneLoopReq = normalizeAgentQQwen4RequestBody(
      {
        messages: [
          { role: "user", content: "explain header" },
          { role: "assistant", reasoning_content: repeatedReasoning, content: "" },
          { role: "tool", content: "chunk 1" },
          { role: "assistant", reasoning_content: repeatedReasoning, content: "" },
          { role: "tool", content: "chunk 2" },
          { role: "assistant", reasoning_content: repeatedReasoning, content: "" },
          { role: "tool", content: "chunk 3" }
        ]
      },
      { reasoningEffort: "low" }
    )
    expect(cloneLoopReq["temperature"]).toBeGreaterThan(0)
    expect(cloneLoopReq["presence_penalty"]).toBeGreaterThan(0)
    expect(cloneLoopReq["reasoning_effort"]).toBe("off")
    expect(cloneLoopReq["enable_thinking"]).toBe(false)
  })

  it("includes compact landmarks in local Agent Q system prompt and filters untracked build-artifact ghosts (#14488)", () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ghost-git-test-"))
    tempDirs.push(repoDir)
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir, stdio: "ignore" })
    fs.mkdirSync(path.join(repoDir, "apps", "desktop", "src"), { recursive: true })
    fs.writeFileSync(path.join(repoDir, "apps", "desktop", "src", "index.ts"), "export const ok = true\n")
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" })

    // Leftover untracked ghost dir containing only `linux/build/c/gallery.c` (build artifacts)
    const ghostDir = path.join(repoDir, "apps", "openagents-desktop", "linux", "build", "c")
    fs.mkdirSync(ghostDir, { recursive: true })
    fs.writeFileSync(path.join(ghostDir, "gallery.c"), "/* old artifact */\n")

    // Genuine untracked source file in active tree
    fs.writeFileSync(path.join(repoDir, "apps", "desktop", "src", "header.ts"), "export const header = 1\n")

    expect(isUntrackedBuildArtifactGhost(path.join(repoDir, "apps", "openagents-desktop"))).toBe(true)
    expect(isUntrackedBuildArtifactGhost(path.join(repoDir, "apps", "desktop"))).toBe(false)

    const snapshot = captureCacheStableGitSnapshot(repoDir)
    expect(snapshot).not.toContain("openagents-desktop")
    expect(snapshot).toContain("apps/desktop/src/header.ts")

    const localPrompt = buildCompactLocalCodingSystemPrompt({
      cwd: repoDir,
      modelIdentity: "Agent Q",
      contextTokens: 32_768,
      landmarkSection: [
        "# Workspace Structural Map (captured at session start)",
        "Key landmarks:",
        "- AGENTS.md (governance)",
        "- apps/desktop/src/main/index.ts (entrypoint)",
        "- packages/ui/styles/app-shell.css (entrypoint)"
      ].join("\n"),
      gitSnapshotSection: snapshot
    })
    expect(Buffer.byteLength(localPrompt, "utf8")).toBeLessThan(COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES)
    expect(localPrompt).toContain(
      "Landmarks: AGENTS.md, apps/desktop/src/main/index.ts, packages/ui/styles/app-shell.css"
    )
    expect(localPrompt).toContain("never excavate deleted git history")
    expect(localPrompt).not.toContain("openagents-desktop")
  })
})
