import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  createRsiOpenCodePlugin,
  OpenAgentsEngine,
  RSI_DYNAMIC_NAMESPACE,
  RSI_OPENCODE_TOOL_NAMES,
  type RsiActionDispatchParams
} from "../src/index.ts"

const tempDirs: Array<string> = []

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("OpenAgentsEngine RSI dynamic namespace & createRsiOpenCodePlugin (#14619)", () => {
  it("registers the 'rsi' namespace in OpenAgentsEngine on Turn 1 and discovers all 7 rsi_* tools via get_dynamic_tools lookup", async () => {
    const workspace = makeTempDir("oa-rsi-plugin-ws-")
    const dispatchedCalls: Array<RsiActionDispatchParams> = []

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: path.join(workspace, ".opencode-cfg"),
      sessionsDir: path.join(workspace, ".oa-sessions"),
      storesDir: path.join(workspace, ".oa-stores"),
      searchDbPath: path.join(workspace, ".oa-search", "conversations.db"),
      projectsDir: path.join(workspace, ".oa-projects"),
      indexDir: path.join(workspace, ".oa-index"),
      databasePath: ":memory:",
      requireAuth: false,
      rsi: {
        invokeAction: async (params) => {
          dispatchedCalls.push(params)
          return {
            ok: true,
            action: params.action,
            loopId: String(params.input["loopId"] ?? params.input["loop_id"] ?? "rsi_loop_1"),
            slug: String(params.input["slug"] ?? "latency-loop"),
            status: params.action.endsWith(".pause") ? "paused_user" : "active",
            currency: "USD",
            monthlyCapUsdMicros: Number(params.input["monthlyCapUsdMicros"] ?? 25_000_000),
            monthlyCapUsd: "$25.00"
          }
        }
      }
    })

    try {
      await engine.start()
      const dynamicToolRegistry = engine.getDynamicToolRegistry()

      // 1. Turn-1 catalog overview (`lookup({})`) surfaces `'rsi'` namespace with RSI keywords
      const overview = dynamicToolRegistry.lookup({})
      expect(overview).toContain("namespace `rsi`")
      expect(overview).toContain("recursive self-improvement")
      expect(overview).toContain("/rsi")
      expect(overview).toContain("Day-Zero calibration")
      expect(overview).toContain("Cloud USD Credit")

      // 2. Namespace schema listing (`lookup({ namespace: "rsi" })`) lists all 7 `rsi_*` tools
      const nsListing = dynamicToolRegistry.lookup({
        namespace: RSI_DYNAMIC_NAMESPACE
      })
      for (const toolName of RSI_OPENCODE_TOOL_NAMES) {
        expect(nsListing).toContain(toolName)
      }

      // 3. Pattern search (`lookup({ pattern: "hillclimb|rsi_onboard|set_cap" })`) matches `'rsi'`
      const patternSearch = dynamicToolRegistry.lookup({
        pattern: "hillclimb|rsi_onboard|set_cap"
      })
      expect(patternSearch).toContain("rsi_onboard")
      expect(patternSearch).toContain("rsi_set_cap")

      // 4. Verify all 7 `rsi_*` tools resolve cleanly in DynamicToolRegistry
      for (const toolName of RSI_OPENCODE_TOOL_NAMES) {
        const resolved = dynamicToolRegistry.resolveCall({
          namespace: RSI_DYNAMIC_NAMESPACE,
          toolName,
          arguments: { loop_id: "rsi_loop_1", monthly_cap_usd: 25 }
        })
        expect(resolved.ok).toBe(true)
        if (!resolved.ok) continue
        expect(resolved.entry.namespace).toBe("rsi")
        expect(resolved.entry.source).toBe("opencode")
      }
    } finally {
      await engine.close()
    }
  }, 25_000)

  it("executes all 7 rsi_* tools end-to-end inside OpenAgentsEngine via call_dynamic_tool over HTTP /api/v1/invoke with USD conversion and secret redaction", async () => {
    const workspace = makeTempDir("oa-rsi-http-ws-")
    const capturedRequests: Array<{
      readonly url: string
      readonly auth: string | null
      readonly body: Record<string, unknown>
    }> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      let rawBody = "{}"
      if (typeof init?.body === "string") {
        rawBody = init.body
      } else if (init?.body instanceof Uint8Array) {
        rawBody = new TextDecoder().decode(init.body)
      } else if (init?.body instanceof ArrayBuffer) {
        rawBody = new TextDecoder().decode(new Uint8Array(init.body))
      } else if (input instanceof Request) {
        rawBody = await input.clone().text()
      }
      const body = JSON.parse(rawBody || "{}") as Record<string, unknown>
      capturedRequests.push({
        url,
        auth: headers.get("authorization"),
        body
      })
      const action = String(body["action"] ?? "")
      const reqInput = (body["input"] ?? {}) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          result: {
            loopId: String(reqInput["loopId"] ?? reqInput["loop_id"] ?? "rsi_http_1"),
            slug: String(reqInput["slug"] ?? "http-loop"),
            action,
            status: action.endsWith(".pause") ? "paused_user" : "active",
            currency: "USD",
            monthlyCapUsdMicros: Number(reqInput["monthlyCapUsdMicros"] ?? 25_000_000),
            accessToken: "Bearer sk-proj-super-secret-value-9876543210"
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // Boot a minimal mock Neon SSE inference server driving Turn 1 (`get_dynamic_tools`) -> Step 2 (`call_dynamic_tool` x 7) -> Step 3 (final answer)
    let llmStep = 0
    const neonRequestBodies: Array<string> = []
    const sseFrame = (delta: Record<string, unknown>, finishReason: string | null = null) =>
      `data: ${JSON.stringify({
        id: "chatcmpl_rsi_e2e",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: finishReason }]
      })}\n\n`

    const neonServer = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk))
      }
      neonRequestBodies.push(Buffer.concat(chunks).toString("utf8"))
      llmStep += 1
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      })
      if (llmStep === 1) {
        res.write(
          sseFrame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_disc_1",
                type: "function",
                function: {
                  name: "get_dynamic_tools",
                  arguments: JSON.stringify({ namespace: "rsi" })
                }
              }
            ]
          })
        )
        res.write(sseFrame({}, "tool_calls"))
      } else if (llmStep === 2) {
        const calls = [
          {
            toolName: "rsi_onboard",
            arguments: {
              goal_statement: "Optimize T1 latency",
              slug: "lat-1",
              template: "T1",
              monthly_cap_usd: 25
            }
          },
          {
            toolName: "rsi_start",
            arguments: { loop_id: "rsi_http_1", monthly_cap_usd: 40 }
          },
          {
            toolName: "rsi_run_shift",
            arguments: { loop_id: "rsi_http_1" }
          },
          {
            toolName: "rsi_status",
            arguments: {}
          },
          {
            toolName: "rsi_pause",
            arguments: { loop_id: "rsi_http_1" }
          },
          {
            toolName: "rsi_resume",
            arguments: { loop_id: "rsi_http_1" }
          },
          {
            toolName: "rsi_set_cap",
            arguments: { loop_id: "rsi_http_1", monthly_cap_usd: 50 }
          }
        ]
        res.write(
          sseFrame({
            role: "assistant",
            tool_calls: calls.map((c, idx) => ({
              index: idx,
              id: `call_rsi_${idx}`,
              type: "function",
              function: {
                name: "call_dynamic_tool",
                arguments: JSON.stringify({
                  namespace: "rsi",
                  toolName: c.toolName,
                  arguments: c.arguments
                })
              }
            }))
          })
        )
        res.write(sseFrame({}, "tool_calls"))
      } else {
        res.write(
          sseFrame({
            role: "assistant",
            content: "Completed all 7 RSI operations ($50.00 USD cap)."
          })
        )
        res.write(sseFrame({}, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => neonServer.listen(0, "127.0.0.1", () => resolve()))
    const neonPort = (neonServer.address() as { port: number }).port

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      configDir: path.join(workspace, ".opencode-cfg"),
      sessionsDir: path.join(workspace, ".oa-sessions"),
      storesDir: path.join(workspace, ".oa-stores"),
      searchDbPath: path.join(workspace, ".oa-search", "conversations.db"),
      projectsDir: path.join(workspace, ".oa-projects"),
      indexDir: path.join(workspace, ".oa-index"),
      databasePath: ":memory:",
      apiOrigin: "http://127.0.0.1:4319",
      inferenceUrl: `http://127.0.0.1:${neonPort}/v1/chat/completions`,
      initialAuthHeader: "Bearer oa_live_session_tok",
      enableRequestCompression: false,
      rsi: {
        fetchImpl: mockFetch
      }
    })

    try {
      await engine.start()
      expect(createRsiOpenCodePlugin({ fetchImpl: mockFetch })).toBeDefined()

      await engine.sendPrompt("Onboard, start, shift, check status, pause, resume, and set $50 cap.", {
        conversationId: "conv_http_rsi"
      })
      await engine.waitForIdle()

      expect(capturedRequests).toHaveLength(7)
      expect(capturedRequests.map((r) => r.body["action"])).toEqual([
        "openagents.rsi_chat.onboard",
        "openagents.rsi_chat.start",
        "openagents.rsi.run_shift",
        "openagents.rsi_chat.status",
        "openagents.rsi_chat.pause",
        "openagents.rsi_chat.resume",
        "openagents.rsi_chat.set_cap"
      ])
      expect(capturedRequests.every((r) => r.url === "http://127.0.0.1:4319/api/v1/invoke")).toBe(
        true
      )
      expect(capturedRequests.every((r) => r.auth === "Bearer oa_live_session_tok")).toBe(true)

      const onboardInput = capturedRequests[0]!.body["input"] as Record<string, unknown>
      expect(onboardInput["template"]).toBe("T1_repo_performance")
      expect(onboardInput["monthlyCapUsdMicros"]).toBe(25_000_000)
      expect(onboardInput["conversationId"]).toBe("conv_http_rsi")

      const setCapInput = capturedRequests[6]!.body["input"] as Record<string, unknown>
      expect(setCapInput["monthlyCapUsdMicros"]).toBe(50_000_000)

      const step3Payload = neonRequestBodies[2] ?? ""
      expect(step3Payload).toContain("USD")
      expect(step3Payload).not.toContain("sk-proj-super-secret-value")
      expect(step3Payload).not.toContain("accessToken")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => neonServer.close(() => resolve()))
    }
  }, 30_000)
})
