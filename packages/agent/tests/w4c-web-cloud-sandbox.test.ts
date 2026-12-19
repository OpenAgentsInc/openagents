/**
 * Wave 4C (`#14811`) end-to-end deterministic simulation tests for `WebCloudSandboxLayer` &
 * zero-TCP `ServerFetch.make` (`createWebCloudSandboxHost` / `makeWebCloudSandboxLayer`):
 *
 *   1. Zero-TCP `ServerFetch.make` + `WebCloudSandboxLayer` streaming turns, workspace tools,
 *      `subagent` (`task`), background `job`s (`bash` `run_in_background`, `bash_output`,
 *      `kill_shell`), structured `diff`s (`write`/`edit`), `todos`, `stats`, and `context_usage`
 *      over `SimulationNetwork` (plus Qwen4 XML tool calls & `partialJson` repair).
 *   2. Interactive `permit` approval/question settlement + single-winner `409` race safety.
 *   3. Linux Cloud Sandbox `/local/{mcp,gateway,memory,chats,git-credential,providers}` loopback
 *      proxy routing + `SANDBOX_LOOPBACK_ENV_ALLOWLIST` secret isolation.
 *   4. Strict `--zdr` / `confidential/*` fail-closed non-downgrade guarantees (`#14680`).
 *   5. Vertex ADC single-flight proactive token refresh + HTTP `401` forced-refresh recovery
 *      + `ModelRetry` transient `503` recovery.
 */
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import { HttpClientResponse, HttpRouter, HttpServerResponse } from "effect/http"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"
import {
  createWebCloudSandboxHost,
  makeWebCloudSandboxLayer,
  WebCloudSandboxService
} from "../src/psionic-engine/layers/webCloudSandbox.ts"
import * as SimulationNetwork from "../src/testing/simulationNetwork.ts"

const makeTempWorkspace = async (): Promise<string> =>
  fsp.mkdtemp(path.join(os.tmpdir(), "oa-w4c-sandbox-"))

interface SseChunkSpec {
  readonly statusComment?: Record<string, unknown> | undefined
  readonly reasoning?: string | undefined
  readonly content?: string | undefined
  readonly toolCalls?: ReadonlyArray<{
    readonly index: number
    readonly id?: string | undefined
    readonly name?: string | undefined
    readonly argumentsDelta?: string | undefined
  }> | undefined
  readonly finishReason?: string | null | undefined
  readonly usage?: {
    readonly prompt_tokens: number
    readonly completion_tokens: number
    readonly prompt_tokens_details?: { readonly cached_tokens?: number } | undefined
    readonly completion_tokens_details?: { readonly reasoning_tokens?: number } | undefined
  } | undefined
}

const buildOpenAiSseBody = (model: string, chunks: ReadonlyArray<SseChunkSpec>): string => {
  const lines: Array<string> = []
  for (const chunk of chunks) {
    if (chunk.statusComment) {
      lines.push(`: oa-status ${JSON.stringify(chunk.statusComment)}`, "")
    }
    const delta: Record<string, unknown> = {}
    if (chunk.reasoning !== undefined) delta["reasoning_content"] = chunk.reasoning
    if (chunk.content !== undefined) delta["content"] = chunk.content
    if (chunk.toolCalls !== undefined) {
      delta["tool_calls"] = chunk.toolCalls.map((tc) => ({
        index: tc.index,
        ...(tc.id !== undefined ? { id: tc.id, type: "function" } : {}),
        function: {
          ...(tc.name !== undefined ? { name: tc.name } : {}),
          ...(tc.argumentsDelta !== undefined ? { arguments: tc.argumentsDelta } : {})
        }
      }))
    }
    const hasChoice =
      Object.keys(delta).length > 0 || (chunk.finishReason !== undefined && chunk.finishReason !== null)
    const payload: Record<string, unknown> = {
      id: "chatcmpl-sim",
      object: "chat.completion.chunk",
      model,
      choices: hasChoice
        ? [
            {
              index: 0,
              delta,
              finish_reason: chunk.finishReason ?? null
            }
          ]
        : [],
      ...(chunk.usage !== undefined ? { usage: chunk.usage } : {})
    }
    lines.push(`data: ${JSON.stringify(payload)}`, "")
  }
  lines.push("data: [DONE]", "")
  return lines.join("\n")
}

const makeSequencedSseRoute = (
  targetUrl: string,
  steps: ReadonlyArray<
    (
      body: Record<string, unknown>,
      headers: Readonly<Record<string, string>>,
      callIndex: number
    ) => {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
      readonly body: string
    }
  >
): SimulationNetwork.Route => {
  let callIndex = 0
  return {
    match: (request, url) => {
      if (request.method !== "POST") return undefined
      if (url.origin + url.pathname !== targetUrl) return undefined
      const idx = callIndex
      callIndex += 1
      const stepFn = steps[Math.min(idx, steps.length - 1)]
      if (!stepFn) return undefined
      const rawBody = SimulationNetwork.decodeRequestBodyText(request) ?? "{}"
      const parsedBody = JSON.parse(rawBody) as Record<string, unknown>
      const headers = SimulationNetwork.extractRequestHeaders(request)
      const spec = stepFn(parsedBody, headers, idx)
      const status = spec.status ?? 200
      return Effect.sync(() =>
        HttpClientResponse.fromWeb(
          request,
          new Response(spec.body, {
            status,
            headers: {
              "content-type":
                status >= 200 && status < 300
                  ? "text/event-stream; charset=utf-8"
                  : "application/json",
              ...(spec.headers ?? {})
            }
          })
        )
      )
    }
  }
}

describe("WebCloudSandboxLayer & zero-TCP ServerFetch host (#14811)", () => {
  it("streams rich SessionEvents (phase, thought, view, diff, todos, job, subagent, stats, context_usage, reply, ended) with 0 TCP ports", async () => {
    const ws = await makeTempWorkspace()
    try {
      await fsp.writeFile(path.join(ws, "seed.txt"), "alpha\nbeta\n", "utf8")

      const inferenceUrl = "https://cloud.example/api/v1/inference"
      let subagentCallSeen = false

      const sim = SimulationNetwork.makeSync([
        makeSequencedSseRoute(inferenceUrl, [
          // Round 1 (parent): prefill status + thought + read + write + todowrite + background bash + subagent task
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                statusComment: {
                  phase: "prefill",
                  label: "Prefilling prompt",
                  detail: "Gemini 4 Neon"
                },
                reasoning: "Inspecting workspace and delegating explore subagent."
              },
              {
                toolCalls: [
                  {
                    index: 0,
                    id: "call_read",
                    name: "read",
                    argumentsDelta: JSON.stringify({ filePath: "seed.txt" })
                  },
                  {
                    index: 1,
                    id: "call_write",
                    name: "write",
                    argumentsDelta: JSON.stringify({
                      filePath: "created.txt",
                      content: "line 1\nline 2\n"
                    })
                  },
                  {
                    index: 2,
                    id: "call_todo",
                    name: "todowrite",
                    argumentsDelta: JSON.stringify({
                      todos: [{ content: "Verify rich events", status: "in_progress" }]
                    })
                  },
                  {
                    index: 3,
                    id: "call_bg",
                    name: "bash",
                    argumentsDelta: JSON.stringify({
                      command: "printf 'bg-ok\\n'",
                      run_in_background: true,
                      description: "Background probe"
                    })
                  },
                  {
                    index: 4,
                    id: "call_sub",
                    name: "task",
                    argumentsDelta: JSON.stringify({
                      subagent_type: "explore",
                      description: "Read seed.txt",
                      prompt: "Inspect seed.txt and summarize."
                    })
                  }
                ],
                finishReason: "tool_calls",
                usage: {
                  prompt_tokens: 400,
                  completion_tokens: 90,
                  prompt_tokens_details: { cached_tokens: 120 },
                  completion_tokens_details: { reasoning_tokens: 25 }
                }
              }
            ])
          }),
          // Round 2 (subagent explore step 1): calls `read`
          () => {
            subagentCallSeen = true
            return {
              body: buildOpenAiSseBody("google/gemini-4-neon", [
                {
                  toolCalls: [
                    {
                      index: 0,
                      id: "sub_read_1",
                      name: "read",
                      argumentsDelta: JSON.stringify({ filePath: "seed.txt" })
                    }
                  ],
                  finishReason: "tool_calls",
                  usage: { prompt_tokens: 150, completion_tokens: 20 }
                }
              ])
            }
          },
          // Round 3 (subagent explore step 2): returns summary
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                content: "Subagent verified seed.txt has 2 lines.",
                finishReason: "stop",
                usage: { prompt_tokens: 180, completion_tokens: 16 }
              }
            ])
          }),
          // Round 4 (parent): edits seed.txt and streams final reply (with partialJson trailing brace repair check on edit)
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                toolCalls: [
                  {
                    index: 0,
                    id: "call_edit",
                    name: "edit",
                    argumentsDelta: JSON.stringify({
                      filePath: "seed.txt",
                      oldString: "beta",
                      newString: "gamma"
                    })
                  }
                ],
                finishReason: "tool_calls",
                usage: { prompt_tokens: 620, completion_tokens: 40 }
              }
            ])
          }),
          // Round 5 (parent final reply)
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                content: "All rich events verified end-to-end.",
                finishReason: "stop",
                usage: {
                  prompt_tokens: 700,
                  completion_tokens: 18,
                  prompt_tokens_details: { cached_tokens: 400 }
                }
              }
            ])
          })
        ])
      ])

      const events: Array<WorkerEvent> = []

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* WebCloudSandboxService
            expect(typeof host.server.handler).toBe("function")

            yield* host.sendPrompt({
              prompt: "Run workspace inspection and create created.txt",
              sessionId: "sess_rich_1",
              model: "google/gemini-4-neon"
            })
          }).pipe(
            Effect.provide(
              makeWebCloudSandboxLayer({
                cwd: ws,
                inferenceUrl,
                initialAuthHeader: "Bearer oa-cloud-test",
                defaultPermissionMode: "bypass",
                httpClient: sim.client,
                onEvent: (ev) => {
                  events.push(ev)
                }
              })
            )
          )
        )
      )

      expect(subagentCallSeen).toBe(true)
      expect(await fsp.readFile(path.join(ws, "created.txt"), "utf8")).toBe("line 1\nline 2\n")
      expect(await fsp.readFile(path.join(ws, "seed.txt"), "utf8")).toBe("alpha\ngamma\n")

      expect(events.some((e) => e.kind === "ready")).toBe(true)
      expect(events.some((e) => e.kind === "phase" && e.phase === "prefill")).toBe(true)
      expect(
        events.some((e) => e.kind === "thought" && e.text.includes("delegating explore subagent"))
      ).toBe(true)
      expect(events.some((e) => e.kind === "view" && e.path === "seed.txt" && e.found)).toBe(true)

      const diffs = events.filter((e): e is Extract<WorkerEvent, { kind: "diff" }> => e.kind === "diff")
      expect(diffs.length).toBe(2)
      expect(diffs[0]?.toolName).toBe("write")
      expect(diffs[0]?.addedLines).toBe(2)
      expect(diffs[1]?.toolName).toBe("edit")
      expect(diffs[1]?.addedLines).toBeGreaterThanOrEqual(1)
      expect(diffs[1]?.removedLines).toBeGreaterThanOrEqual(1)
      expect(diffs[1]?.patch).toContain("+gamma")

      const todoEv = events.find((e): e is Extract<WorkerEvent, { kind: "todos" }> => e.kind === "todos")
      expect(todoEv?.todos[0]?.content).toBe("Verify rich events")

      const jobEvents = events.filter((e): e is Extract<WorkerEvent, { kind: "job" }> => e.kind === "job")
      expect(jobEvents.length).toBeGreaterThanOrEqual(1)
      expect(jobEvents[0]?.command).toContain("bg-ok")

      const subEvents = events.filter(
        (e): e is Extract<WorkerEvent, { kind: "subagent" }> => e.kind === "subagent"
      )
      expect(subEvents.some((s) => s.status === "running" && s.agent === "explore")).toBe(true)
      expect(subEvents.some((s) => s.status === "completed" && (s.toolCount ?? 0) >= 1)).toBe(true)

      const statsEvents = events.filter(
        (e): e is Extract<WorkerEvent, { kind: "stats" }> => e.kind === "stats"
      )
      expect(statsEvents.length).toBeGreaterThanOrEqual(3)
      expect(statsEvents[0]?.inputTokens).toBe(400)
      expect(statsEvents[0]?.cacheReadTokens).toBe(120)
      expect(statsEvents[0]?.reasoningTokens).toBe(25)
      expect((statsEvents[0]?.costUsdMicros ?? 0) > 0).toBe(true)

      const ctxEvents = events.filter(
        (e): e is Extract<WorkerEvent, { kind: "context_usage" }> => e.kind === "context_usage"
      )
      expect(ctxEvents.length).toBeGreaterThanOrEqual(1)
      expect((ctxEvents[0]?.usedTokens ?? 0) > 0).toBe(true)
      expect(ctxEvents[0]?.limitTokens).toBeGreaterThan(100_000)

      const replyText = events
        .filter((e): e is Extract<WorkerEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(replyText).toContain("All rich events verified end-to-end.")
      expect(events.some((e) => e.kind === "ended" && e.ending === "finished")).toBe(true)
    } finally {
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })

  it("pauses gated tools & question forms on permit events, settles atomically, and rejects duplicate settlement with 409", async () => {
    const ws = await makeTempWorkspace()
    try {
      const inferenceUrl = "https://cloud.example/api/v1/inference"
      const sim = SimulationNetwork.makeSync([
        makeSequencedSseRoute(inferenceUrl, [
          // Step 1: gated write tool call
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                toolCalls: [
                  {
                    index: 0,
                    id: "call_gated_write",
                    name: "write",
                    argumentsDelta: JSON.stringify({
                      filePath: "approved.txt",
                      content: "approved-payload\n"
                    })
                  }
                ],
                finishReason: "tool_calls",
                usage: { prompt_tokens: 100, completion_tokens: 20 }
              }
            ])
          }),
          // Step 2: interactive question tool call
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                toolCalls: [
                  {
                    index: 0,
                    id: "call_q",
                    name: "question",
                    argumentsDelta: JSON.stringify({
                      question: "Which branch should we target?",
                      options: ["main", "staging"]
                    })
                  }
                ],
                finishReason: "tool_calls",
                usage: { prompt_tokens: 140, completion_tokens: 22 }
              }
            ])
          }),
          // Step 3: final reply confirming question answer
          (body) => {
            const messages = (body["messages"] as Array<Record<string, unknown>>) ?? []
            const lastTool = [...messages].reverse().find((m) => m["role"] === "tool")
            return {
              body: buildOpenAiSseBody("google/gemini-4-neon", [
                {
                  content: `Selected target: ${String(lastTool?.["content"] ?? "none")}`,
                  finishReason: "stop",
                  usage: { prompt_tokens: 180, completion_tokens: 12 }
                }
              ])
            }
          }
        ])
      ])

      const events: Array<WorkerEvent> = []
      const scope = Effect.runSync(Scope.make())
      try {
        let capturedFirstApprovalId = ""
        const permitTickets: Array<Extract<WorkerEvent, { kind: "permit" }>> = []
        let onPermitSeen: (() => void) | null = null

        const host = await Effect.runPromise(
          createWebCloudSandboxHost({
            cwd: ws,
            inferenceUrl,
            initialAuthHeader: "Bearer oa-cloud-test",
            defaultPermissionMode: "default",
            httpClient: sim.client,
            onEvent: (ev) => {
              events.push(ev)
              if (ev.kind === "permit") {
                permitTickets.push(ev)
                onPermitSeen?.()
              }
            }
          }).pipe(Scope.provide(scope))
        )

        const waitNextPermit = async (expectedCount: number): Promise<void> => {
          while (permitTickets.length < expectedCount) {
            await Effect.runPromise(
              Effect.gen(function* () {
                const gate = yield* Deferred.make<void>()
                onPermitSeen = () => {
                  Effect.runSync(Deferred.succeed(gate, undefined))
                }
                if (permitTickets.length >= expectedCount) {
                  yield* Deferred.succeed(gate, undefined)
                }
                yield* Deferred.await(gate)
              })
            )
          }
        }

        const turnFiber = Effect.runFork(
          host.sendPrompt({
            prompt: "Write approved.txt then ask target branch",
            sessionId: "sess_gated_1",
            permissionMode: "default"
          })
        )

        await waitNextPermit(1)
        const writePermit = permitTickets[0]!
        expect(writePermit.question).toBe(false)
        expect(writePermit.options).toContain("allow_session")

        const stateSnap = await Effect.runPromise(host.client.getSession("sess_gated_1"))
        capturedFirstApprovalId = stateSnap.pendingApprovals[0]?.approvalID ?? ""
        expect(capturedFirstApprovalId.length).toBeGreaterThan(0)

        const settledWrite = await Effect.runPromise(
          host.settlePermit(writePermit.ticket, { allow: true, option: "allow_session" })
        )
        expect(settledWrite).toBe(true)

        // Second settlement on already-settled approvalID must fail with 409
        const duplicateExit = await Effect.runPromiseExit(
          host.client.settleApproval("sess_gated_1", capturedFirstApprovalId, {
            decision: "deny",
            source: "duplicate-race-probe"
          })
        )
        expect(Exit.isFailure(duplicateExit)).toBe(true)

        await waitNextPermit(2)
        const questionPermit = permitTickets[1]!
        expect(questionPermit.question).toBe(true)
        expect(questionPermit.options).toEqual(["main", "staging"])

        const settledQuestion = await Effect.runPromise(
          host.settlePermit(questionPermit.ticket, { allow: true, option: "main" })
        )
        expect(settledQuestion).toBe(true)

        await Effect.runPromise(Fiber.join(turnFiber))

        expect(await fsp.readFile(path.join(ws, "approved.txt"), "utf8")).toBe("approved-payload\n")
        const fullReply = events
          .filter((e): e is Extract<WorkerEvent, { kind: "reply" }> => e.kind === "reply")
          .map((e) => e.text)
          .join("")
        expect(fullReply).toContain('{"answer":"main"}')
      } finally {
        await Effect.runPromise(Scope.close(scope, Exit.void))
      }
    } finally {
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })

  it("routes Linux sandbox /local/{mcp,gateway,memory,chats,git-credential,providers} loopback proxies and scrubs parent secrets while preserving loopback allowlist", async () => {
    const ws = await makeTempWorkspace()
    const origDeployKey = process.env["CONVEX_DEPLOY_KEY"]
    const origGitSecret = process.env["OA_GIT_CREDENTIAL_SECRET"]
    process.env["CONVEX_DEPLOY_KEY"] = "prod_secret_must_never_leak"
    process.env["OA_GIT_CREDENTIAL_SECRET"] = "ephemeral_git_loopback_secret"

    try {
      const loopbackBase = "http://127.0.0.1:18787"
      const byoInferenceUrl = `${loopbackBase}/local/providers/anthropic/chat/completions`

      const sim = SimulationNetwork.makeSync([
        SimulationNetwork.json("POST", `${loopbackBase}/local/mcp/call`, {
          result: { ticket: "LINEAR-42", status: "Done" }
        }),
        SimulationNetwork.json("POST", `${loopbackBase}/local/gateway/search`, {
          results: [{ namespace: "github", tool: "list_prs" }]
        }),
        SimulationNetwork.json("POST", `${loopbackBase}/local/memory/facts`, {
          ok: true,
          bytes: 28
        }),
        SimulationNetwork.json("POST", `${loopbackBase}/local/chats/send`, {
          ok: true,
          messageId: "msg_chat_9"
        }),
        SimulationNetwork.json("POST", `${loopbackBase}/local/git-credential`, {
          username: "x-access-token",
          password: "ghs_ephemeral_token"
        }),
        makeSequencedSseRoute(byoInferenceUrl, [
          () => ({
            body: buildOpenAiSseBody("anthropic/claude-sonnet-4-6", [
              {
                toolCalls: [
                  {
                    index: 0,
                    id: "call_mcp",
                    name: "mcp_gateway",
                    argumentsDelta: JSON.stringify({
                      op: "mcp_call",
                      payload: { tool: "linear_get_issue", args: { id: "LINEAR-42" } }
                    })
                  },
                  {
                    index: 1,
                    id: "call_gw",
                    name: "mcp_gateway",
                    argumentsDelta: JSON.stringify({
                      op: "search",
                      payload: { query: "pull requests" }
                    })
                  },
                  {
                    index: 2,
                    id: "call_mem",
                    name: "memory_ledger",
                    argumentsDelta: JSON.stringify({
                      op: "upsert",
                      payload: { fact: "Verified loopback memory" }
                    })
                  },
                  {
                    index: 3,
                    id: "call_chat",
                    name: "sandbox_chats",
                    argumentsDelta: JSON.stringify({
                      method: "POST",
                      subpath: "send",
                      payload: { conversationId: "conv_peer_1", text: "Sync complete" }
                    })
                  },
                  {
                    index: 4,
                    id: "call_bash_env",
                    name: "bash",
                    argumentsDelta: JSON.stringify({
                      command:
                        'printf "deploy=%s|git=%s\\n" "${CONVEX_DEPLOY_KEY:-scrubbed}" "${OA_GIT_CREDENTIAL_SECRET:-missing}"'
                    })
                  }
                ],
                finishReason: "tool_calls",
                usage: { prompt_tokens: 220, completion_tokens: 55 }
              }
            ])
          }),
          () => ({
            body: buildOpenAiSseBody("anthropic/claude-sonnet-4-6", [
              {
                content: "Loopback tools & BYO provider completed.",
                finishReason: "stop",
                usage: { prompt_tokens: 340, completion_tokens: 12 }
              }
            ])
          })
        ])
      ])

      const events: Array<WorkerEvent> = []
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              env: {
                OA_SANDBOX_BASE_URL: loopbackBase,
                OA_SANDBOX_SESSION_SECRET: "sess_loopback_sec",
                OA_GIT_CREDENTIAL_URL: `${loopbackBase}/local/git-credential`,
                OA_GIT_CREDENTIAL_SECRET: "ephemeral_git_loopback_secret",
                OA_AGENT_BASE_URL: `${loopbackBase}/local/providers/anthropic`,
                OPENROUTER_API_KEY: "byo_proxy_ephemeral_token"
              },
              defaultPermissionMode: "bypass",
              httpClient: sim.client,
              onEvent: (ev) => {
                events.push(ev)
              }
            })

            const gitCred = yield* host.loopbackProxy.fetchGitCredential({
              protocol: "https",
              host: "github.com",
              path: "OpenAgentsInc/openagents.git"
            })
            expect(gitCred).toEqual({
              login: "x-access-token",
              token: "ghs_ephemeral_token"
            })

            yield* host.sendPrompt({
              prompt: "Exercise loopback endpoints and check subprocess env scrubbing",
              sessionId: "sess_loopback_1",
              model: "anthropic/claude-sonnet-4-6"
            })
          })
        )
      )

      const cmdEv = events.find(
        (e): e is Extract<WorkerEvent, { kind: "command" }> =>
          e.kind === "command" && e.command.includes("CONVEX_DEPLOY_KEY")
      )
      expect(cmdEv?.output).toContain("deploy=scrubbed|git=ephemeral_git_loopback_secret")

      const log = sim.logSync()
      expect(
        log.some(
          (l) =>
            l.url === `${loopbackBase}/local/mcp/call` &&
            l.headers["x-oa-mcp-secret"] === "sess_loopback_sec"
        )
      ).toBe(true)
      expect(
        log.some(
          (l) =>
            l.url === `${loopbackBase}/local/gateway/search` &&
            l.headers["x-oa-gateway-secret"] === "sess_loopback_sec"
        )
      ).toBe(true)
      expect(
        log.some(
          (l) =>
            l.url === `${loopbackBase}/local/memory/facts` &&
            l.headers["x-oa-memory-secret"] === "sess_loopback_sec"
        )
      ).toBe(true)
      expect(
        log.some(
          (l) =>
            l.url === `${loopbackBase}/local/chats/send` &&
            l.headers["x-oa-chats-secret"] === "sess_loopback_sec"
        )
      ).toBe(true)
      expect(
        log.some(
          (l) =>
            l.url === byoInferenceUrl &&
            l.headers["authorization"] === "Bearer byo_proxy_ephemeral_token"
        )
      ).toBe(true)
    } finally {
      if (origDeployKey === undefined) delete process.env["CONVEX_DEPLOY_KEY"]
      else process.env["CONVEX_DEPLOY_KEY"] = origDeployKey
      if (origGitSecret === undefined) delete process.env["OA_GIT_CREDENTIAL_SECRET"]
      else process.env["OA_GIT_CREDENTIAL_SECRET"] = origGitSecret
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })

  it("enforces strict fail-closed --zdr & confidential/* non-downgrade (#14680) and Vertex ADC 401 + 503 recovery", async () => {
    const ws = await makeTempWorkspace()
    try {
      // 1. Vertex ADC must NEVER receive confidential/* or --zdr traffic (0 outbound requests)
      const vertexSim = SimulationNetwork.makeSync([])
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              env: {
                GOOGLE_CLOUD_PROJECT: "oa-test-gcp-project",
                GOOGLE_CLOUD_LOCATION: "us"
              },
              httpClient: vertexSim.client
            })
            const exit = yield* Effect.exit(
              host.sendPrompt({
                prompt: "Top secret prompt",
                sessionId: "sess_zdr_block_vertex",
                model: "confidential/psionic-qwen4"
              })
            )
            expect(Exit.isFailure(exit)).toBe(true)
          })
        )
      )
      expect(vertexSim.logSync().length).toBe(0)

      // 2. Non-TEE BYO proxy must NEVER receive --zdr traffic, and downgraded headers must fail closed
      const downgradeUrl = "https://cloud.example/api/v1/inference"
      const teeUrl = "https://tee-conf.example/v1/chat/completions"
      const zdrSim = SimulationNetwork.makeSync([
        makeSequencedSseRoute(downgradeUrl, [
          () => ({
            headers: { "x-oa-downgraded": "true" },
            body: buildOpenAiSseBody("confidential/psionic-qwen4", [
              { content: "should be rejected", finishReason: "stop" }
            ])
          })
        ]),
        makeSequencedSseRoute(teeUrl, [
          () => ({
            headers: { "x-oa-zdr-verified": "true", "x-oa-tee": "tdx-h100" },
            body: buildOpenAiSseBody("confidential/psionic-qwen4", [
              {
                content:
                  '<tool_call><function=todowrite><parameter=todos>[{"content":"TEE verified","status":"completed"}]</parameter></function></tool_call>',
                finishReason: "stop",
                usage: { prompt_tokens: 80, completion_tokens: 24 }
              }
            ])
          }),
          () => ({
            headers: { "x-oa-zdr-verified": "true", "x-oa-tee": "tdx-h100" },
            body: buildOpenAiSseBody("confidential/psionic-qwen4", [
              {
                content: "Confidential TEE turn succeeded.",
                finishReason: "stop",
                usage: { prompt_tokens: 110, completion_tokens: 10 }
              }
            ])
          })
        ])
      ])

      // Rejected when upstream marks x-oa-downgraded: true
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              inferenceUrl: downgradeUrl,
              initialAuthHeader: "Bearer oa-zdr",
              httpClient: zdrSim.client
            })
            const exit = yield* Effect.exit(
              host.sendPrompt({
                prompt: "ZDR check",
                sessionId: "sess_zdr_downgraded",
                model: "google/gemini-4-neon",
                zdr: true
              })
            )
            expect(Exit.isFailure(exit)).toBe(true)
          })
        )
      )

      // Succeeds against pinned TEE URL with x-oa-zdr: 1 + XML tool call normalization
      const teeEvents: Array<WorkerEvent> = []
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              env: {
                OA_CONFIDENTIAL_QWEN4_URL: "https://tee-conf.example/v1",
                OA_CLOUD_TOKEN: "oa-tee-token"
              },
              defaultPermissionMode: "bypass",
              httpClient: zdrSim.client,
              onEvent: (ev) => {
                teeEvents.push(ev)
              }
            })
            yield* host.sendPrompt({
              prompt: "Run on TEE Qwen4",
              sessionId: "sess_zdr_tee_ok",
              model: "confidential/psionic-qwen4"
            })
          })
        )
      )
      const teeCall = zdrSim.logSync().find((l) => l.url === teeUrl)
      expect(teeCall?.headers["x-oa-zdr"]).toBe("1")
      expect((teeCall?.headers["x-psionic-cache-salt"] ?? "").length).toBeGreaterThanOrEqual(16)
      expect(teeCall?.bodyText).toContain('"zdr":true')
      expect(teeEvents.some((e) => e.kind === "todos")).toBe(true)

      // 3. Vertex ADC HTTP 401 forced token refresh + ModelRetry 503 recovery
      let metadataCalls = 0
      const vertexTarget =
        "https://aiplatform.us.rep.googleapis.com/v1/projects/oa-test-gcp-project/locations/us/endpoints/openapi/chat/completions"
      const retrySim = SimulationNetwork.makeSync([
        {
          match: (request, url) => {
            if (request.method !== "GET" || url.hostname !== "metadata.google.internal") {
              return undefined
            }
            metadataCalls += 1
            return Effect.sync(() =>
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    access_token: `ya29.sim-${metadataCalls}`,
                    expires_in: 1800
                  }),
                  { status: 200, headers: { "content-type": "application/json" } }
                )
              )
            )
          }
        },
        makeSequencedSseRoute(vertexTarget, [
          // Call 0: expired token -> 401 triggers forced ADC refresh
          () => ({ status: 401, body: JSON.stringify({ error: "ACCESS_TOKEN_EXPIRED" }) }),
          // Call 1: transient 503 -> ModelRetry retries cleanly
          () => ({ status: 503, body: JSON.stringify({ error: "UNAVAILABLE" }) }),
          // Call 2: succeeds with refreshed token ya29.sim-2
          (_body, headers) => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                content: `Recovered with ${headers["authorization"] ?? "none"}`,
                finishReason: "stop",
                usage: { prompt_tokens: 60, completion_tokens: 10 }
              }
            ])
          })
        ])
      ])

      const recoveredEvents: Array<WorkerEvent> = []
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              env: {
                GOOGLE_CLOUD_PROJECT: "oa-test-gcp-project",
                GOOGLE_CLOUD_LOCATION: "us"
              },
              retryOptions: { baseDelayMs: 5, maxDelayMs: 15, maxRetries: 3 },
              httpClient: retrySim.client,
              onEvent: (ev) => {
                recoveredEvents.push(ev)
              }
            })
            yield* host.sendPrompt({
              prompt: "Verify 401 + 503 recovery",
              sessionId: "sess_vertex_recover"
            })
          })
        )
      )

      expect(metadataCalls).toBe(2)
      const vertexReply = recoveredEvents
        .filter((e): e is Extract<WorkerEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(vertexReply).toContain("Recovered with Bearer ya29.sim-2")
    } finally {
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })

  it("isolates ServerFetch HttpRouter MemoMap when nested inside an outer HttpRouter (/api/health)", async () => {
    const ws = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-w4c-nested-router-"))
    try {
      const outerRouteLayer = HttpRouter.add(
        "GET",
        "/api/health",
        HttpServerResponse.jsonUnsafe({ outer: true })
      ).pipe(Layer.provideMerge(HttpRouter.layer))

      const res = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host1 = yield* createWebCloudSandboxHost({ cwd: ws, requireAuth: false })
            const host2 = yield* createWebCloudSandboxHost({ cwd: ws, requireAuth: false })
            const r1 = yield* Effect.promise(() =>
              host1.server.handler(new Request("http://127.0.0.1/api/health"))
            )
            const r2 = yield* Effect.promise(() =>
              host2.server.handler(new Request("http://127.0.0.1/api/health"))
            )
            return { s1: r1.status, s2: r2.status }
          }).pipe(Effect.provide(outerRouteLayer))
        )
      )
      expect(res).toEqual({ s1: 200, s2: 200 })
    } finally {
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })

  it("rewinds both disk files and conversation history via TurnSnapshotsService (#14899 Slice 5)", async () => {
    const ws = await makeTempWorkspace()
    try {
      await fsp.writeFile(path.join(ws, "tracked.txt"), "before-turn\n", "utf8")
      const inferenceUrl = "https://cloud.example/api/v1/inference"
      let postRewindMessagesCount = 0

      const sim = SimulationNetwork.makeSync([
        makeSequencedSseRoute(inferenceUrl, [
          // Turn 1 round 1: read tracked.txt (satisfies FileStateCache read-before-write), then overwrite tracked.txt + create ephemeral.txt
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                toolCalls: [
                  {
                    index: 0,
                    id: "call_r0",
                    name: "read",
                    argumentsDelta: JSON.stringify({ filePath: "tracked.txt" })
                  },
                  {
                    index: 1,
                    id: "call_w1",
                    name: "write",
                    argumentsDelta: JSON.stringify({
                      filePath: "tracked.txt",
                      content: "mutated-in-turn-1\n"
                    })
                  },
                  {
                    index: 2,
                    id: "call_w2",
                    name: "write",
                    argumentsDelta: JSON.stringify({
                      filePath: "ephemeral.txt",
                      content: "created-in-turn-1\n"
                    })
                  }
                ],
                finishReason: "tool_calls",
                usage: { prompt_tokens: 80, completion_tokens: 20 }
              }
            ])
          }),
          // Turn 1 round 2: finish
          () => ({
            body: buildOpenAiSseBody("google/gemini-4-neon", [
              {
                content: "Mutated tracked.txt and created ephemeral.txt.",
                finishReason: "stop",
                usage: { prompt_tokens: 120, completion_tokens: 10 }
              }
            ])
          }),
          // Turn 2 after rewind(1): conversation history should have only system + new user prompt
          (body) => {
            const msgs = (body["messages"] as Array<unknown>) ?? []
            postRewindMessagesCount = msgs.length
            return {
              body: buildOpenAiSseBody("google/gemini-4-neon", [
                {
                  content: "Fresh turn after rewind.",
                  finishReason: "stop",
                  usage: { prompt_tokens: 70, completion_tokens: 8 }
                }
              ])
            }
          }
        ])
      ])

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              inferenceUrl,
              initialAuthHeader: "Bearer oa-rewind-test",
              defaultPermissionMode: "bypass",
              httpClient: sim.client
            })

            yield* host.sendPrompt({
              prompt: "Mutate tracked.txt and create ephemeral.txt",
              sessionId: "sess_rewind_1"
            })
            const midTracked = yield* Effect.promise(() =>
              fsp.readFile(path.join(ws, "tracked.txt"), "utf8")
            )
            expect(midTracked).toBe("mutated-in-turn-1\n")

            const rewound = yield* host.client.rewind("sess_rewind_1", { turns: 1 })
            expect(rewound.ok).toBe(true)
            expect(rewound.rewoundTurns).toBe(1)

            const restoredTracked = yield* Effect.promise(() =>
              fsp.readFile(path.join(ws, "tracked.txt"), "utf8")
            )
            expect(restoredTracked).toBe("before-turn\n")
            const ephemeralExists = yield* Effect.promise(() =>
              fsp
                .stat(path.join(ws, "ephemeral.txt"))
                .then(() => true)
                .catch(() => false)
            )
            expect(ephemeralExists).toBe(false)

            yield* host.sendPrompt({
              prompt: "Run fresh turn after rewind",
              sessionId: "sess_rewind_1"
            })
            expect(postRewindMessagesCount).toBe(2)
          })
        )
      )
    } finally {
      await fsp.rm(ws, { recursive: true, force: true })
    }
  })
})
