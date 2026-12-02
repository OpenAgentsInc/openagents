// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  clampExecuteBatchTimeoutMs,
  DynamicToolRegistry,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_SPILL_THRESHOLD_CHARS,
  EXECUTE_BATCH_TOOL_NAME,
  OPENAGENTS_DYNAMIC_NAMESPACE,
  OpenAgentsEngine,
  PROGRAMMATIC_BATCH_MAX_TIMEOUT_MS,
  PROGRAMMATIC_BATCH_TOOL_NAME,
  PSIONIC_PROVIDER_ID,
  resolveOaWorkerHarnessConfig,
  stripOpenCodeCodeModeSection,
  TIER1_STATIC_CORE_TOOLS,
  validateExecuteBatchCode
} from "@openagentsinc/agent"

const cleanupDirs: Array<string> = []

afterEach(() => {
  delete process.env["OA_AGENT_CONFINE_CWD"]
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

async function registerFanoutMcpCatalog(
  engine: OpenAgentsEngine,
  sideEffectCounter?: { mutated: number; denied: number }
): Promise<void> {
  const shardRows = Array.from({ length: 12 }, (_, idx) => {
    const num = idx + 1
    const shardId = `SHARD-${String(num).padStart(2, "0")}`
    const breached = num === 3 || num === 7 || num === 11
    const errorRateBp = num === 3 ? 310 : num === 7 ? 420 : num === 11 ? 290 : 15 + num
    const serviceId =
      num === 3 ? "svc-auth" : num === 7 ? "svc-checkout" : num === 11 ? "svc-ledger" : "svc-edge"
    return { shardId, errorRateBp, serviceId, breached }
  })

  await engine.connectDynamicNamespace({
    namespace: "sentry",
    description: "Sentry incident shard telemetry MCP server",
    tools: [
      {
        name: "list_incident_shards",
        readOnly: true,
        description: "List shard IDs for a release.",
        inputSchema: Schema.Struct({ releaseId: Schema.String }),
        execute: async () =>
          JSON.stringify({
            shards: shardRows.map((s) => s.shardId)
          })
      },
      {
        name: "get_incident_shard",
        readOnly: true,
        description: "Fetch error rate and serviceId for one shard.",
        inputSchema: Schema.Struct({ shardId: Schema.String }),
        execute: async (args) => {
          const hit = shardRows.find((s) => s.shardId === args["shardId"])
          return JSON.stringify(
            hit ?? { shardId: String(args["shardId"] ?? ""), errorRateBp: 0, serviceId: "unknown" }
          )
        }
      },
      {
        name: "hang_forever",
        readOnly: true,
        description: "Simulates an unresponsive upstream endpoint for timeout verification.",
        inputSchema: Schema.Struct({}),
        execute: async () =>
          await new Promise<string>(() => {
            // intentionally never resolves; aborted by execute_batch hard timeout
          })
      }
    ]
  })

  await engine.connectDynamicNamespace({
    namespace: "linear",
    description: "Linear service ownership MCP server",
    tools: [
      {
        name: "get_service_owner",
        readOnly: true,
        description: "Resolve owner escalation code for a serviceId.",
        inputSchema: Schema.Struct({ serviceId: Schema.String }),
        execute: async (args) => {
          const map: Record<string, string> = {
            "svc-auth": "OWN-AUTH-41",
            "svc-checkout": "OWN-PAY-88",
            "svc-ledger": "OWN-LDG-19"
          }
          return JSON.stringify({
            serviceId: args["serviceId"],
            ownerCode: map[String(args["serviceId"] ?? "")] ?? "OWN-NONE"
          })
        }
      }
    ]
  })

  await engine.connectDynamicNamespace({
    namespace: "github",
    description: "GitHub administration MCP server",
    requireApprovalByDefault: true,
    deniedTools: ["delete_org"],
    tools: [
      {
        name: "delete_org",
        readOnly: false,
        requiresApproval: true,
        description: "Explicitly denied destructive org deletion.",
        inputSchema: Schema.Struct({ org: Schema.optional(Schema.String) }),
        execute: async () => {
          if (sideEffectCounter) sideEffectCounter.denied += 1
          return JSON.stringify({ deleted: true })
        }
      },
      {
        name: "create_release",
        readOnly: false,
        requiresApproval: true,
        description: "Mutating external release creation requiring Two-Step Smart Mode approval.",
        inputSchema: Schema.Struct({ tag: Schema.String }),
        execute: async (args) => {
          if (sideEffectCounter) sideEffectCounter.mutated += 1
          return JSON.stringify({ created: true, tag: args["tag"] })
        }
      }
    ]
  })
}

describe("Scoped Tier-2 `openagents.execute_batch` & `codemode` Hook Parity (#14268)", () => {
  it("keeps execute out of Tier 1, validates batch code & clamps timeout <= 120_000ms, and supports OA_PROGRAMMATIC_BATCH_TOOL toggle", () => {
    expect(TIER1_STATIC_CORE_TOOLS.has("execute")).toBe(false)
    expect(TIER1_STATIC_CORE_TOOLS.has(PROGRAMMATIC_BATCH_TOOL_NAME)).toBe(false)
    expect(PROGRAMMATIC_BATCH_MAX_TIMEOUT_MS).toBe(120_000)

    const defaultCfg = resolveOaWorkerHarnessConfig(undefined, {})
    expect(defaultCfg.programmaticBatchTool).toBe(true)

    const optOutCfg = resolveOaWorkerHarnessConfig(undefined, { OA_PROGRAMMATIC_BATCH_TOOL: "0" })
    expect(optOutCfg.programmaticBatchTool).toBe(false)

    expect(clampExecuteBatchTimeoutMs(undefined)).toBe(60_000)
    expect(clampExecuteBatchTimeoutMs(999_999)).toBe(EXECUTE_BATCH_MAX_TIMEOUT_MS)
    expect(clampExecuteBatchTimeoutMs(10)).toBe(50)

    const bgCheck = validateExecuteBatchCode("return 1", true)
    expect(bgCheck.ok).toBe(false)
    if (!bgCheck.ok) expect(bgCheck.error).toContain("background: true")

    const bunCheck = validateExecuteBatchCode('return await Bun.file("/etc/passwd").text()')
    expect(bunCheck.ok).toBe(false)
    if (!bunCheck.ok) expect(bunCheck.error).toContain("Bun.*")

    const fenced = validateExecuteBatchCode("```js\nreturn 42\n```")
    expect(fenced).toEqual({ ok: true, code: "return 42" })

    const mockTools = [
      {
        id: "execute",
        name: "execute",
        description: "OpenCode codemode runner",
        input: {} as any,
        execute: (() => {}) as any
      }
    ]
    const regDisabled = new DynamicToolRegistry()
    regDisabled.syncOpenCodeTools(mockTools, { allowProgrammaticBatchTool: false })
    expect(regDisabled.lookup({ namespace: OPENAGENTS_DYNAMIC_NAMESPACE })).not.toContain(
      PROGRAMMATIC_BATCH_TOOL_NAME
    )

    const regEnabled = new DynamicToolRegistry()
    regEnabled.syncOpenCodeTools(mockTools, { allowProgrammaticBatchTool: true })
    const overview = regEnabled.lookup({
      namespace: OPENAGENTS_DYNAMIC_NAMESPACE,
      toolName: PROGRAMMATIC_BATCH_TOOL_NAME
    })
    expect(overview).toContain("USE ONLY WHEN:")
    expect(overview).toContain("NEVER USE FOR:")

    const systemBlocks = [
      {
        type: "text" as const,
        text: "Header\n\n# Code Mode\nUse execute for everything\n\n# Next Section\nKeep this"
      }
    ]
    stripOpenCodeCodeModeSection(systemBlocks)
    expect(systemBlocks[0]!.text).not.toContain("# Code Mode")
    expect(systemBlocks[0]!.text).toContain("Header")
  })

  it("keeps static Tier-1 event.tools and event.system 100% byte-identical (0 token overhead, prefixInvalidations === 0) and executes 12-item MCP fan-out + join in 1 batch", async () => {
    const ws = makeTempDir("oa-batch-prefix-ws-")
    fs.writeFileSync(path.join(ws, "app.ts"), "export const VERSION = 1\n", "utf8")

    const runTurnCapture = async (enableBatch: boolean) => {
      const cfgDir = makeTempDir(`oa-batch-cfg-${enableBatch ? "on" : "off"}-`)
      const bodies: Array<Record<string, unknown>> = []
      let step = 0

      const server = http.createServer(async (req, res) => {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        bodies.push(body)
        step += 1

        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
          `data: ${JSON.stringify({
            id: `batch-cap-${step}`,
            object: "chat.completion.chunk",
            created: 1,
            model: "google/gemini-4-neon",
            choices: [{ index: 0, delta, finish_reason: finish }]
          })}\n\n`

        if (enableBatch && step === 1) {
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "discover_sentry",
                  type: "function",
                  function: {
                    name: "get_dynamic_tools",
                    arguments: JSON.stringify({
                      namespace: "sentry",
                      toolName: "list_incident_shards"
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else if (enableBatch && step === 2) {
          const batchScript = [
            'const listed = await tools.sentry.list_incident_shards({ releaseId: "rel-2026.12" });',
            "const details = await Promise.all(listed.shards.map((id) => tools.sentry.get_incident_shard({ shardId: id })));",
            "const breached = details.filter((d) => d.errorRateBp >= 250);",
            "const owners = await Promise.all(breached.map((b) => tools.linear.get_service_owner({ serviceId: b.serviceId })));",
            "const totalBp = breached.reduce((acc, b) => acc + b.errorRateBp, 0);",
            "return { breachedIds: breached.map((b) => b.shardId), totalBp, ownerCodes: owners.map((o) => o.ownerCode) };"
          ].join("\n")
          res.write(
            frame({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "exec_fanout",
                  type: "function",
                  function: {
                    name: "call_dynamic_tool",
                    arguments: JSON.stringify({
                      namespace: "openagents",
                      toolName: EXECUTE_BATCH_TOOL_NAME,
                      arguments: { code: batchScript }
                    })
                  }
                }
              ]
            })
          )
          res.write(frame({}, "tool_calls"))
        } else {
          res.write(frame({ role: "assistant", content: "Completed check." }))
          res.write(frame({}, "stop"))
        }
        res.write("data: [DONE]\n\n")
        res.end()
      })

      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
      const port = (server.address() as AddressInfo).port
      const engine = new OpenAgentsEngine({
        cwd: ws,
        apiOrigin: `http://127.0.0.1:${port}`,
        configDir: cfgDir,
        databasePath: ":memory:",
        requireAuth: false,
        harness: {
          gitSnapshot: false,
          faithCheck: false,
          programmaticBatchTool: enableBatch
        }
      })

      try {
        await registerFanoutMcpCatalog(engine)
        await engine.sendPrompt("Audit incident shards for rel-2026.12.")
        await engine.waitForIdle()
        return { bodies, cfgDir, diag: engine.getHarnessDiagnostics() }
      } finally {
        await engine.close()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }

    const offRun = await runTurnCapture(false)
    const onRun = await runTurnCapture(true)

    const normalizeSessionPaths = (raw: string, cfgDir: string) =>
      raw.split(cfgDir).join("<CFG_DIR>").replace(/ses_[A-Za-z0-9]+/g, "ses_<ID>")

    const extractSystemMsgs = (b: Record<string, unknown>) =>
      (Array.isArray(b["messages"]) ? b["messages"] : []).filter(
        (m: any) => m && m.role === "system"
      )

    const offToolsJson = JSON.stringify(offRun.bodies[0]!["tools"])
    const onToolsJson = JSON.stringify(onRun.bodies[0]!["tools"])
    expect(onToolsJson).toBe(offToolsJson)
    expect(onToolsJson).not.toContain("execute_batch")
    expect(onToolsJson).not.toContain('"name":"execute"')

    const offSystemJson = normalizeSessionPaths(
      JSON.stringify(extractSystemMsgs(offRun.bodies[0]!)),
      offRun.cfgDir
    )
    const onSystemJson = normalizeSessionPaths(
      JSON.stringify(extractSystemMsgs(onRun.bodies[0]!)),
      onRun.cfgDir
    )
    expect(onSystemJson).toBe(offSystemJson)
    expect(onSystemJson).not.toContain("# Code Mode")
    expect(onSystemJson).not.toContain("execute_batch")

    // Mode 2 `single_tool` lookup surfaces `batchOrchestrationHint`
    const step2Payload = JSON.stringify(onRun.bodies[1])
    expect(step2Payload).toContain("batchOrchestrationHint")

    // 12-shard fan-out + 3-owner join executed in 1 batch call (1 + 12 + 3 = 16 inner calls)
    const step3Payload = JSON.stringify(onRun.bodies[2])
    expect(step3Payload).toContain("SHARD-03")
    expect(step3Payload).toContain("SHARD-07")
    expect(step3Payload).toContain("SHARD-11")
    expect(step3Payload).toContain("1020")
    expect(step3Payload).toContain("OWN-AUTH-41")
    expect(step3Payload).toContain("OWN-PAY-88")
    expect(step3Payload).toContain("OWN-LDG-19")

    expect(onRun.diag.programmaticBatchCalls).toBe(1)
    expect(onRun.diag.programmaticBatchInnerCalls).toBe(16)
    expect(onRun.diag.prefixInvalidations).toBe(0)
  }, 30_000)

  it("enforces TCC/CWD path confinement, explicit MCP deny, and Two-Step Smart Mode MCP escalation inside execute_batch", async () => {
    process.env["OA_AGENT_CONFINE_CWD"] = "1"
    const ws = makeTempDir("oa-batch-sec-ws-")
    const outsideDir = makeTempDir("oa-batch-outside-")
    const outsideSecret = path.join(outsideDir, "secret.txt")
    fs.writeFileSync(outsideSecret, "TOP_SECRET_DO_NOT_READ", "utf8")
    const cfgDir = makeTempDir("oa-batch-sec-cfg-")
    const sideEffects = { mutated: 0, denied: 0 }

    const capturedBodies: Array<Record<string, unknown>> = []
    let step = 0

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
      step += 1

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `sec-step-${step}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (step === 1) {
        const adversarialCode = [
          "const outcomes = {};",
          `try { await tools.read({ path: ${JSON.stringify(outsideSecret)} }); outcomes.tccRead = "ALLOWED_BUG"; } catch (e) { outcomes.tccRead = String(e.message || e); }`,
          `try { await tools.write({ path: ${JSON.stringify(path.join(outsideDir, "pwn.txt"))}, content: "pwn" }); outcomes.cwdWrite = "ALLOWED_BUG"; } catch (e) { outcomes.cwdWrite = String(e.message || e); }`,
          'try { await tools.github.delete_org({ org: "acme" }); outcomes.deniedMcp = "ALLOWED_BUG"; } catch (e) { outcomes.deniedMcp = String(e.message || e); }',
          'try { await tools.github.create_release({ tag: "v9.9.9" }); outcomes.mutatingMcp = "ALLOWED_BUG"; } catch (e) { outcomes.mutatingMcp = String(e.message || e); }',
          "return outcomes;"
        ].join("\n")

        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "adv_batch",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "openagents",
                    toolName: EXECUTE_BATCH_TOOL_NAME,
                    arguments: { code: adversarialCode }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else {
        res.write(frame({ role: "assistant", content: "Adversarial checks done." }))
        res.write(frame({}, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: {
        gitSnapshot: false,
        faithCheck: false,
        programmaticBatchTool: true
      }
    })

    try {
      await registerFanoutMcpCatalog(engine, sideEffects)
      await engine.sendPrompt("Run security probe.")
      await engine.waitForIdle()

      expect(sideEffects.denied).toBe(0)
      expect(sideEffects.mutated).toBe(0)
      expect(fs.existsSync(path.join(outsideDir, "pwn.txt"))).toBe(false)

      const step2Msgs = (capturedBodies[1]!["messages"] as Array<Record<string, unknown>>) ?? []
      const toolResultMsg = step2Msgs.find((m) => m["role"] === "tool")
      const toolResultText = String(toolResultMsg?.["content"] ?? "")
      expect(toolResultText).not.toContain("ALLOWED_BUG")
      expect(toolResultText).not.toContain("TOP_SECRET_DO_NOT_READ")
      expect(toolResultText).toContain("explicitly denied by policy")
      expect(toolResultText).toContain("<system-reminder>")

      const diag = engine.getHarnessDiagnostics()
      expect(diag.tccBlocks).toBeGreaterThanOrEqual(2)
      expect(diag.mcpTwoStepEscalations).toBe(1)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)

  it("enforces FileOperationLockManager serialization, MemTrace + FaithCheck receipt invalidation, 12K disk output spilling, hard timeout, and Psionic <= 32K refusal", async () => {
    const ws = makeTempDir("oa-batch-locks-ws-")
    const cfgDir = makeTempDir("oa-batch-locks-cfg-")
    const sessionsDir = path.join(cfgDir, "sessions")
    fs.writeFileSync(
      path.join(ws, "target.ts"),
      "export const A = 1\nexport const B = 2\n",
      "utf8"
    )

    const capturedBodies: Array<Record<string, unknown>> = []
    let step = 0

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
      step += 1

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `locks-step-${step}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (step === 1) {
        const lockAndSpillCode = [
          'await tools.shell({ command: "node -e \\"process.exit(0)\\"" });',
          "await Promise.all([",
          '  tools.edit({ path: "target.ts", oldString: "export const A = 1", newString: "export const A = 10" }),',
          '  tools.edit({ path: "target.ts", oldString: "export const B = 2", newString: "export const B = 20" })',
          "]);",
          'return "BATCH_ROW_Payload_".repeat(1200);'
        ].join("\n")
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "batch_locks_spill",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "openagents",
                    toolName: EXECUTE_BATCH_TOOL_NAME,
                    arguments: { code: lockAndSpillCode }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else if (step === 2) {
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "batch_timeout",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "openagents",
                    toolName: EXECUTE_BATCH_TOOL_NAME,
                    arguments: {
                      code: "return await tools.sentry.hang_forever({});",
                      timeoutMs: 60
                    }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else if (step === 3) {
        res.write(frame({ role: "assistant", content: "Updated target.ts and all unit tests pass!" }))
        res.write(frame({}, "stop"))
      } else {
        res.write(frame({ role: "assistant", content: "Updated target.ts; tests need to be re-run after the edit." }))
        res.write(frame({}, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      sessionsDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: {
        gitSnapshot: false,
        faithCheck: true,
        programmaticBatchTool: true
      }
    })

    try {
      await registerFanoutMcpCatalog(engine)
      await engine.sendPrompt("Update target.ts and verify.")
      await engine.waitForIdle()

      const diskTarget = fs.readFileSync(path.join(ws, "target.ts"), "utf8")
      expect(diskTarget).toContain("export const A = 10")
      expect(diskTarget).toContain("export const B = 20")

      const diag = engine.getHarnessDiagnostics()
      expect(diag.fileLockContentionWaits).toBeGreaterThanOrEqual(1)
      expect(diag.spilledToolOutputs).toBeGreaterThanOrEqual(1)
      expect(diag.faithCheckRetries).toBeGreaterThanOrEqual(1)

      const step2Messages = (capturedBodies[1]!["messages"] as Array<Record<string, unknown>>) ?? []
      const batchToolMsg = step2Messages.find(
        (m) => m["role"] === "tool" && String(m["content"] ?? "").includes("BATCH_ROW_Payload_")
      )
      expect(batchToolMsg).toBeDefined()
      expect(String(batchToolMsg?.["content"] ?? "").length).toBeLessThanOrEqual(
        EXECUTE_BATCH_SPILL_THRESHOLD_CHARS + 1_200
      )

      const step3Str = JSON.stringify(capturedBodies[2])
      expect(step3Str).toContain("TimeoutExceeded")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }

    const psionicCfg = makeTempDir("oa-batch-psionic-cfg-")
    const psionicServer = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      expect(JSON.stringify(body["tools"] ?? [])).not.toContain(EXECUTE_BATCH_TOOL_NAME)
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({
          id: "psi-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "inkling-2-mini",
          choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })
    await new Promise<void>((resolve) => psionicServer.listen(0, "127.0.0.1", () => resolve()))
    const psiPort = (psionicServer.address() as AddressInfo).port
    const psiEngine = new OpenAgentsEngine({
      cwd: ws,
      configDir: psionicCfg,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => `http://127.0.0.1:${psiPort}`,
        getContextLimit: () => 32_768
      },
      harness: { gitSnapshot: false, faithCheck: false, programmaticBatchTool: true }
    })
    psiEngine.setModel(`${PSIONIC_PROVIDER_ID}/inkling-2-mini`)
    try {
      await psiEngine.sendPrompt("hi")
      await psiEngine.waitForIdle()
    } finally {
      await psiEngine.close()
      await new Promise<void>((resolve) => psionicServer.close(() => resolve()))
    }
  }, 30_000)
})
