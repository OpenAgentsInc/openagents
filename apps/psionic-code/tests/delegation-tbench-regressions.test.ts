import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import { createPsionicCloudHarnessAdapter } from "../src/chat/harnesses/psionicCloudHarness.ts"
import { streamChatTurn, type ChatEndpoint, type ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Terminal-Bench delegation & Gemini streaming regressions", () => {
  it("disambiguates parallel OpenAI-compat SSE tool calls that reuse index 0 with distinct ids", async () => {
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "qwen4-35b-a3b"
    }

    const sseBody = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_gemini_1",
                  type: "function",
                  function: { name: "read", arguments: "{\"filePath\":\"/app/a.sql\"}" }
                }
              ]
            }
          }
        ]
      })}`,
      "",
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_gemini_2",
                  type: "function",
                  function: { name: "bash", arguments: "{\"command\":\"ls -la\"}" }
                }
              ]
            }
          }
        ]
      })}`,
      "",
      `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }] })}`,
      "",
      "data: [DONE]",
      ""
    ].join("\n")

    const mockFetch: typeof fetch = async () =>
      new Response(sseBody, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      streamChatTurn(endpoint, [{ role: "user", content: "Inspect workspace" }], {
        fetchImpl: mockFetch
      }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )
    )

    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      const calls = done.toolCalls ?? []
      expect(calls).toHaveLength(2)
      expect(calls[0]?.id).toBe("call_gemini_1")
      expect(calls[0]?.name).toBe("read")
      expect(JSON.parse(calls[0]?.arguments ?? "")).toEqual({ filePath: "/app/a.sql" })
      expect(calls[1]?.id).toBe("call_gemini_2")
      expect(calls[1]?.name).toBe("bash")
      expect(JSON.parse(calls[1]?.arguments ?? "")).toEqual({ command: "ls -la" })
    }
  })

  it("uses dynamic getFetchImpl() in PsionicCloudHarness.probeAvailability()", async () => {
    if (!cloudCapabilities.cloudEnabled) return
    const auth: OpenAgentsStoredAuth = {
      origin: "https://openagents.com",
      accountId: "acct_dynamic_fetch",
      email: "bench@openagents.com",
      label: "Bench",
      accessToken: "oa_at_dynamic_fetch",
      authKind: "api-key"
    }
    let probedUrl = ""
    const dynamicFetch: typeof fetch = async (url) => {
      probedUrl = String(url)
      return new Response(
        JSON.stringify({ authenticated: true, usd_credits_micros: 7_500_000 }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const adapter = createPsionicCloudHarnessAdapter({
      getCloudAuth: () => auth,
      getMode: () => "auto",
      getParentReasoningEffort: () => "low",
      getDefaultSubagentEffort: () => undefined,
      getActiveDispatchRequest: () => undefined,
      getFetchImpl: () => dynamicFetch
    })

    const availability = await Effect.runPromise(adapter.probeAvailability())
    expect(probedUrl).toBe("https://openagents.com/api/auth/me")
    expect(availability.ready).toBe(true)
    expect(availability.creditsRemainingUsd).toBeCloseTo(7.5, 4)
  })

  it("propagates containerBinding and container system-prompt block to spawned child subagents", async () => {
    const tmpDir = makeTempDir("psi-container-subagent-")
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "qwen4-35b-a3b"
    }
    const parent = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      tmpDir,
      undefined,
      {
        homeDir: tmpDir,
        permissionMode: "bypassPermissions",
        bare: true,
        loadSettingsPermissions: false,
        loadSettingsHooks: false,
        enableMemory: false,
        watchSkills: false,
        headless: true,
        toolSurfaceMode: "all"
      }
    )

    parent.bindContainer({
      containerName: "oa-tb-test-container",
      dockerBin: "/usr/local/bin/docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: tmpDir,
      launcherDir: tmpDir,
      taskSlug: "db-wal-recovery"
    })

    let childSystemPrompt = ""
    let callIdx = 0
    const mockFetch: typeof fetch = async (_url, init) => {
      callIdx += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      if (callIdx === 1) {
        // Parent turn 1: delegate to a subagent
        const sse = [
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_sub_1",
                      type: "function",
                      function: {
                        name: "agent",
                        arguments: JSON.stringify({
                          description: "Inspect container",
                          prompt: "Say READY",
                          subagent_type: "general"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "tool_calls", delta: {} }] })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      if (callIdx === 2) {
        // Child subagent turn 1: capture its resolved system prompt
        const sysMsg = (body.messages ?? []).find((m) => m.role === "system")
        childSystemPrompt = typeof sysMsg?.content === "string" ? sysMsg.content : ""
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "READY" } }] })}`,
          "",
          `data: ${JSON.stringify({ choices: [{ finish_reason: "stop", delta: {} }] })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      // Parent turn 2: finish
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "DONE" } }] })}`,
        "",
        `data: ${JSON.stringify({ choices: [{ finish_reason: "stop", delta: {} }] })}`,
        "",
        "data: [DONE]",
        ""
      ].join("\n")
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }

    await Effect.runPromise(
      parent
        .streamTurn("Delegate to a subagent", { fetchImpl: mockFetch })
        .pipe(Stream.runDrain)
    )

    const childRecords = parent.getSubagentRegistry().listAll()
    expect(childRecords).toHaveLength(1)
    const childSession = childRecords[0]?.session as ChatSession
    expect(childSession.getContainerBinding()?.containerName).toBe("oa-tb-test-container")
    expect(childSystemPrompt).toContain("[Active Terminal-Bench Container]")
    expect(childSystemPrompt).toContain("oa-tb-test-container")
    expect(childSystemPrompt).toContain("db-wal-recovery")

    parent.unbindContainer()
    parent.close()
  })
})
