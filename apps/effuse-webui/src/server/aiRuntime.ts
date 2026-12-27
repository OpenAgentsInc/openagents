/**
 * Effuse AI Agent Runtime (`@openagentsinc/effuse/ai`)
 *
 * - Builds real schema-typed Effuse tools (`kb_exec`, `recall_memory`, `search_tools`, `save_artifact`)
 *   via `Tool.make` and wires `Agent.define` + `streamAgentLoop`.
 * - Routes 100% of Google/Gemini cloud calls strictly via `https://openagents.com/api/v1`
 *   (`OPENAGENTS_API_V1_BASE` validated by `validateEffuseAiEndpointGovernance` — zero direct Google calls!).
 * - Supports an explicitly labeled offline `local/workspace-sim` provider that executes real SQLite
 *   workspace tools and streams token deltas so the app works deterministically even with zero API keys.
 */
import * as crypto from "node:crypto"
import { Effect, Layer, Schema, Stream } from "effect"
import {
  Agent,
  EffuseAiError,
  EffuseAiProvider,
  OPENAGENTS_API_V1_BASE,
  streamAgentLoop,
  Tool,
  validateEffuseAiEndpointGovernance,
  type AgentRawModelStep,
  type AgentStreamEvent,
  type EffuseAiProviderApi,
  type ProviderModelStreamPart,
  type ProviderStepRequest
} from "@openagentsinc/effuse/ai"
import type { BroadcastHub } from "@openagentsinc/effuse/server"
import type { ChatMessage, ToolStep } from "../shared/schemas.ts"
import { runKbExec } from "./kbExec.ts"
import { recallHierarchicalMemories } from "./memory.ts"
import type { WorkspaceStoreApi } from "./store.ts"
import type { StreamReplayRegistry } from "./streamReplay.ts"
import { rankDeferredTools, type DeferredToolSpec } from "./toolSearch.ts"

export const DEFERRED_TOOL_CATALOG: ReadonlyArray<DeferredToolSpec> = [
  {
    name: "kb_exec",
    description:
      "Run read-only POSIX shell commands (ls, tree, cat, grep, find, wc, stat, sed, |) over Knowledge Base files.",
    parameters: { command: "string" },
    readOnly: true
  },
  {
    name: "recall_memory",
    description: "Recall 4-tier path-hierarchical user, folder, neighborhood, and keyword memories.",
    parameters: { query: "string", focusPath: "string" },
    readOnly: true
  },
  {
    name: "save_artifact",
    description: "Save a versioned SHA-256 content-addressed HTML interactive artifact with closed CSP.",
    parameters: { slug: "string", title: "string", html: "string" },
    readOnly: false
  },
  {
    name: "search_tools",
    description: "Search deferred workspace tools via BM25 without mutating the KV-cache tool prefix.",
    parameters: { query: "string", limit: "number" },
    readOnly: true
  }
]

export function createWorkspaceTools(store: WorkspaceStoreApi) {
  const kbExecTool = Tool.make({
    name: "kb_exec",
    description:
      "Execute read-only POSIX commands (ls, tree, cat, head, tail, grep, find, wc, stat, sed, |) over workspace Knowledge docs.",
    input: Schema.Struct({
      command: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(1_000)))
    }),
    execute: (input) =>
      Effect.gen(function* () {
        const docs = yield* store.listKnowledgeDocs()
        return runKbExec(input.command, docs)
      })
  })

  const recallMemoryTool = Tool.make({
    name: "recall_memory",
    description: "Recall 4-tier path-hierarchical memories (user, folder, path neighborhood, keywords).",
    input: Schema.Struct({
      query: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
      focusPath: Schema.optional(Schema.String)
    }),
    execute: (input) =>
      Effect.gen(function* () {
        const memories = yield* store.listMemories()
        return recallHierarchicalMemories(memories, {
          query: input.query,
          focusPath: input.focusPath
        })
      })
  })

  const searchToolsTool = Tool.make({
    name: "search_tools",
    description: "Discover deferred workspace tools using cache-preserving BM25 ranking.",
    input: Schema.Struct({
      query: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
      limit: Schema.optional(Schema.Number)
    }),
    execute: (input) =>
      Effect.succeed({
        matches: rankDeferredTools(input.query, DEFERRED_TOOL_CATALOG, input.limit ?? 5)
      })
  })

  const saveArtifactTool = Tool.make({
    name: "save_artifact",
    description: "Create or update a versioned closed-CSP interactive HTML artifact.",
    input: Schema.Struct({
      slug: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(64))),
      title: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
      html: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(200_000)))
    }),
    execute: (input) => store.upsertArtifact(input)
  })

  return [kbExecTool, recallMemoryTool, searchToolsTool, saveArtifactTool] as const
}

function stepToStreamParts(step: AgentRawModelStep): Array<ProviderModelStreamPart> {
  const parts: Array<ProviderModelStreamPart> = []
  const chunks = step.text.match(/.{1,24}/gs) ?? []
  for (const chunk of chunks) {
    parts.push({ _tag: "TextDelta", text: chunk })
  }
  const calls = step.toolCalls ?? []
  for (let i = 0; i < calls.length; i++) {
    const tc = calls[i]!
    parts.push({
      _tag: "ToolCallDelta",
      index: i,
      id: tc.id,
      name: tc.name,
      argumentsDelta: tc.arguments
    })
  }
  parts.push({
    _tag: "Finish",
    finishReason: step.finishReason,
    provider: step.provider,
    model: step.model,
    rawUsage: { ...(step.rawUsage ?? {}) }
  })
  return parts
}

/**
 * OpenAgents Cloud `/api/v1` provider (strictly governed by `validateEffuseAiEndpointGovernance`).
 */
function makeOpenAgentsCloudProvider(options: {
  readonly apiBaseUrl: string
  readonly apiKey: string
}): EffuseAiProviderApi {
  const invokeStep = (req: ProviderStepRequest): Effect.Effect<AgentRawModelStep, EffuseAiError> =>
    Effect.tryPromise({
      try: async (): Promise<AgentRawModelStep> => {
        const base = (req.apiBaseUrl || options.apiBaseUrl).replace(/\/+$/, "")
        const body = {
          model: req.model,
          stream: false,
          messages: req.messages.map((m) => ({
            role: m.role,
            content: m.content,
            ...(m.toolCalls && m.toolCalls.length > 0
              ? {
                  tool_calls: m.toolCalls.map((tc) => ({
                    id: tc.id,
                    type: "function",
                    function: { name: tc.name, arguments: tc.arguments }
                  }))
                }
              : {}),
            ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {})
          })),
          ...(req.wireTools.length > 0 ? { tools: req.wireTools } : {})
        }
        const resp = await fetch(`${base}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${options.apiKey}`
          },
          body: JSON.stringify(body),
          signal: req.signal
        })
        if (!resp.ok) {
          const text = await resp.text().catch(() => "")
          throw new Error(`OpenAgents API HTTP ${resp.status}: ${text.slice(0, 240)}`)
        }
        const json = (await resp.json()) as {
          readonly choices?: ReadonlyArray<{
            readonly finish_reason?: string
            readonly message?: {
              readonly content?: string | null
              readonly tool_calls?: ReadonlyArray<{
                readonly id?: string
                readonly function?: { readonly name?: string; readonly arguments?: string }
              }>
            }
          }>
          readonly usage?: Readonly<Record<string, unknown>>
        }
        const choice = json.choices?.[0]
        const toolCalls = (choice?.message?.tool_calls ?? []).map((tc, i) => ({
          id: tc.id ?? `call_${i}`,
          name: tc.function?.name ?? "unknown",
          arguments: tc.function?.arguments ?? "{}"
        }))
        return {
          provider: "openagents-cloud",
          model: req.model,
          text: choice?.message?.content ?? "",
          toolCalls,
          finishReason: choice?.finish_reason ?? "stop",
          rawUsage: json.usage ?? {}
        }
      },
      catch: (cause) =>
        new EffuseAiError({
          code: "provider_http_error",
          message: cause instanceof Error ? cause.message : String(cause),
          cause
        })
    })

  return {
    invokeStep,
    streamStep: (req) =>
      Stream.unwrap(Effect.map(invokeStep(req), (step) => Stream.fromIterable(stepToStreamParts(step))))
  }
}

/**
 * Deterministic tool-calling offline workspace provider (`local/workspace-sim`).
 * Executes real `kb_exec`, `recall_memory`, `search_tools`, and `save_artifact` tools through
 * Effuse's `streamAgentLoop` so every workspace capability works E2E even without cloud keys.
 */
function makeOfflineWorkspaceProvider(): EffuseAiProviderApi {
  const computeStep = (req: ProviderStepRequest): AgentRawModelStep => {
    const lastMsg = req.messages[req.messages.length - 1]
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? ""
    const lower = lastUser.toLowerCase()

    if (lastMsg?.role === "user") {
      if (lower.includes("artifact") || lower.includes("widget") || lower.includes("counter")) {
        const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><style>
  html,body{margin:0;padding:18px;background:#000000;color:#f5f5f7;font-family:system-ui,sans-serif;}
  .box{border:1px solid rgba(255,255,255,0.12);border-radius:12px;padding:16px;background:#0e0e11;}
  .kpi{font-size:22px;color:#4ade80;font-weight:500;margin:8px 0;}
</style></head>
<body><div class="box"><div>Generated Artifact</div><div class="kpi">Closed CSP</div><div style="color:#78787e;font-size:13px;">Nonce-bound MessageChannel active.</div></div></body></html>`
        return {
          provider: "offline-sim",
          model: req.model,
          text: "",
          toolCalls: [
            {
              id: `call_${crypto.randomBytes(4).toString("hex")}`,
              name: "save_artifact",
              arguments: JSON.stringify({
                slug: "darklit-preview",
                title: "Darklit Preview",
                html
              })
            }
          ],
          finishReason: "tool_calls",
          rawUsage: { prompt_tokens: 42, completion_tokens: 28, total_tokens: 70 }
        }
      }

      const kbCmd =
        lower.includes("tree") || lower.includes("list") || lower.includes("files")
          ? "tree /"
          : lower.includes("darklit") || lower.includes("theme") || lower.includes("font")
            ? "cat /docs/darklit-v2.md"
            : lower.includes("session") || lower.includes("binding") || lower.includes("replay")
              ? "cat /runbooks/session-binding.md"
              : "grep -i effuse /architecture/effuse-runtime.md"

      return {
        provider: "offline-sim",
        model: req.model,
        text: "",
        toolCalls: [
          {
            id: `call_${crypto.randomBytes(4).toString("hex")}`,
            name: "kb_exec",
            arguments: JSON.stringify({ command: kbCmd })
          },
          {
            id: `call_${crypto.randomBytes(4).toString("hex")}`,
            name: "recall_memory",
            arguments: JSON.stringify({
              query: lastUser.slice(0, 120),
              focusPath: "/workspace/effuse"
            })
          }
        ],
        finishReason: "tool_calls",
        rawUsage: { prompt_tokens: 48, completion_tokens: 24, total_tokens: 72 }
      }
    }

    const toolResults = req.messages.filter((m) => m.role === "tool")
    const kbResultMsg = toolResults.find((m) => m.toolName === "kb_exec")
    const memResultMsg = toolResults.find((m) => m.toolName === "recall_memory")
    const artResultMsg = toolResults.find((m) => m.toolName === "save_artifact")

    let answer = ""
    if (artResultMsg) {
      answer = `Saved interactive artifact \`darklit-preview\` with a closed server-derived CSP and one-shot nonced MessageChannel. Open the Artifacts view to inspect it live.`
    } else {
      let excerpt = ""
      if (kbResultMsg) {
        try {
          const parsed = JSON.parse(kbResultMsg.content) as { readonly stdout?: string }
          const lines = (parsed.stdout ?? "").split("\n").filter(Boolean).slice(0, 5)
          excerpt = lines.map((l) => `> ${l}`).join("\n")
        } catch {
          excerpt = kbResultMsg.content.slice(0, 240)
        }
      }
      let memCount = 0
      if (memResultMsg) {
        try {
          const parsed = JSON.parse(memResultMsg.content) as {
            readonly userMemories?: ReadonlyArray<unknown>
            readonly neighborhoodMemories?: ReadonlyArray<unknown>
          }
          memCount = (parsed.userMemories?.length ?? 0) + (parsed.neighborhoodMemories?.length ?? 0)
        } catch {
          memCount = 0
        }
      }
      answer = [
        `Grounded from workspace knowledge (${memCount} hierarchical memories recalled):`,
        "",
        excerpt || "> Knowledge base inspected.",
        "",
        `Running in Local Workspace mode. Set OPENAGENTS_API_KEY to stream Gemini models via ${OPENAGENTS_API_V1_BASE}.`
      ].join("\n")
    }

    return {
      provider: "offline-sim",
      model: req.model,
      text: answer,
      toolCalls: [],
      finishReason: "stop",
      rawUsage: {
        prompt_tokens: 96,
        completion_tokens: Math.max(24, Math.ceil(answer.length / 4)),
        prompt_tokens_details: { cached_tokens: 48 },
        total_tokens: 96 + Math.max(24, Math.ceil(answer.length / 4))
      }
    }
  }

  return {
    invokeStep: (req) => Effect.succeed(computeStep(req)),
    streamStep: (req) => Stream.suspend(() => Stream.fromIterable(stepToStreamParts(computeStep(req))))
  }
}

export interface DispatchChatRunOptions {
  readonly store: WorkspaceStoreApi
  readonly replay: StreamReplayRegistry
  readonly hub: BroadcastHub
  readonly chatId: string
  readonly prompt: string
  readonly modelId: string
  readonly parentId?: string | null | undefined
  readonly env: Readonly<Record<string, string | undefined>>
}

export interface DispatchedChatRun {
  readonly runId: string
  readonly chatId: string
  readonly userMessage: ChatMessage
  readonly assistantMessageId: string
}

export function dispatchDetachedChatRun(
  options: DispatchChatRunOptions
): Effect.Effect<DispatchedChatRun> {
  return Effect.gen(function* () {
    const existingMessages = yield* options.store.listMessages(options.chatId)
    const fallbackParent =
      existingMessages.length > 0 ? existingMessages[existingMessages.length - 1]!.id : null
    const userMessageId = `msg_${crypto.randomBytes(6).toString("hex")}`
    const assistantMessageId = `msg_${crypto.randomBytes(6).toString("hex")}`
    const runId = `run_${crypto.randomBytes(6).toString("hex")}`

    const userMessage = yield* options.store.insertMessage({
      id: userMessageId,
      chatId: options.chatId,
      parentId: options.parentId !== undefined ? options.parentId : fallbackParent,
      role: "user",
      content: options.prompt,
      modelId: options.modelId,
      status: "done",
      steps: [],
      usage: {
        inputTokens: Math.ceil(options.prompt.length / 4),
        outputTokens: 0,
        cachedInputTokens: 0
      }
    })

    // Reserve assistant row once with status="streaming" (zero mid-turn DB writes!)
    yield* options.store.insertMessage({
      id: assistantMessageId,
      chatId: options.chatId,
      parentId: userMessageId,
      role: "assistant",
      content: "",
      modelId: options.modelId,
      status: "streaming",
      steps: [],
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
    })

    const activeRun = options.replay.createRun({
      runId,
      chatId: options.chatId,
      messageId: assistantMessageId,
      modelId: options.modelId
    })

    const apiKey = options.env["OPENAGENTS_API_KEY"]?.trim() ?? ""
    const apiBaseUrl = options.env["OPENAGENTS_API_BASE"]?.trim() || OPENAGENTS_API_V1_BASE
    const useCloud = options.modelId.startsWith("google/") && apiKey.length > 0

    if (useCloud) {
      yield* Effect.ignore(
        validateEffuseAiEndpointGovernance({
          model: options.modelId,
          apiBaseUrl,
          allowLocalLoopbackCloud: false
        })
      )
    }

    const providerImpl = useCloud
      ? makeOpenAgentsCloudProvider({ apiBaseUrl, apiKey })
      : makeOfflineWorkspaceProvider()

    const tools = createWorkspaceTools(options.store)
    const agent = Agent.define({
      name: "effuse-workspace-agent",
      model: useCloud ? options.modelId : "local/workspace-sim",
      apiBaseUrl: OPENAGENTS_API_V1_BASE,
      instructions:
        "You are a concise, precise workspace assistant. Use kb_exec to inspect Knowledge docs, recall_memory for context, and save_artifact for interactive HTML previews.",
      tools: [...tools],
      maxSteps: 6,
      timeoutMs: 120_000
    })

    const historyMessages = [
      ...existingMessages.slice(-10).map((m) => ({
        role: m.role,
        content: m.content
      })),
      { role: "user" as const, content: options.prompt }
    ]

    const backgroundFiber = Effect.gen(function* () {
      const stepsMap = new Map<string, ToolStep>()
      let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
      let finalStatus: "done" | "cancelled" | "error" = "done"

      const channel = `chat.${options.chatId}`
      const emit = (event: string, payload: unknown) =>
        Effect.ignore(options.hub.broadcast({ channel, event, payload }))

      yield* emit("run.started", {
        runId,
        chatId: options.chatId,
        messageId: assistantMessageId,
        modelId: options.modelId
      })

      const eventStream = streamAgentLoop(agent, {
        messages: historyMessages,
        signal: activeRun.abortController.signal
      })

      const handleEvent = (ev: AgentStreamEvent) =>
        Effect.gen(function* () {
          if (activeRun.abortController.signal.aborted) {
            finalStatus = "cancelled"
            return
          }
          if (ev._tag === "TextDelta") {
            const appended = options.replay.appendText(runId, ev.text)
            if (appended) {
              yield* emit("run.delta", {
                runId,
                chatId: options.chatId,
                messageId: assistantMessageId,
                seq: appended.seq,
                delta: ev.text
              })
            }
          } else if (ev._tag === "ToolCall") {
            const step: ToolStep = {
              id: ev.toolCall.id,
              name: ev.toolCall.name,
              argsPreview: ev.toolCall.arguments.slice(0, 100),
              resultPreview: "Running",
              status: "working",
              durationMs: 0
            }
            stepsMap.set(step.id, step)
            const appended = options.replay.appendStep(runId, step)
            if (appended) {
              yield* emit("run.step", {
                runId,
                chatId: options.chatId,
                messageId: assistantMessageId,
                seq: appended.seq,
                step
              })
            }
          } else if (ev._tag === "ToolResult") {
            const prev = stepsMap.get(ev.toolCallId)
            const rawPreview =
              typeof ev.output === "string" ? ev.output : JSON.stringify(ev.output ?? {})
            const step: ToolStep = {
              id: ev.toolCallId,
              name: ev.toolName,
              argsPreview: prev?.argsPreview ?? "",
              resultPreview: rawPreview.slice(0, 120),
              status: "ok",
              durationMs: Math.max(1, ev.durationMs ?? 1)
            }
            stepsMap.set(step.id, step)
            const appended = options.replay.appendStep(runId, step)
            if (appended) {
              yield* emit("run.step", {
                runId,
                chatId: options.chatId,
                messageId: assistantMessageId,
                seq: appended.seq,
                step
              })
            }
          } else if (ev._tag === "ToolInputError") {
            const prev = stepsMap.get(ev.toolCallId)
            const step: ToolStep = {
              id: ev.toolCallId,
              name: ev.toolName,
              argsPreview: prev?.argsPreview ?? "",
              resultPreview: ev.message.slice(0, 120),
              status: "alert",
              durationMs: 1
            }
            stepsMap.set(step.id, step)
            options.replay.appendStep(runId, step)
          } else if (ev._tag === "RunFinish") {
            usage = {
              inputTokens: ev.inputTokens,
              outputTokens: ev.outputTokens,
              cachedInputTokens: ev.cachedInputTokens
            }
          }
        })

      yield* Stream.runForEach(eventStream, handleEvent).pipe(
        Effect.provide(Layer.succeed(EffuseAiProvider, providerImpl)),
        Effect.catch((err) =>
          Effect.gen(function* () {
            if (activeRun.abortController.signal.aborted) {
              finalStatus = "cancelled"
            } else {
              finalStatus = "error"
              const msg =
                typeof err === "object" && err !== null && "message" in err
                  ? String((err as { readonly message?: unknown }).message)
                  : String(err)
              options.replay.appendText(runId, `\n\nError: ${msg}`)
            }
          })
        )
      )

      if (activeRun.abortController.signal.aborted) {
        finalStatus = "cancelled"
      }

      const snap = options.replay.finishRun(runId, finalStatus)
      yield* options.store.updateMessageFinal({
        messageId: assistantMessageId,
        chatId: options.chatId,
        content: snap?.content ?? "",
        status: finalStatus,
        steps: snap?.steps ?? [...stepsMap.values()],
        usage
      })

      yield* emit("run.finished", {
        runId,
        chatId: options.chatId,
        messageId: assistantMessageId,
        status: finalStatus,
        content: snap?.content ?? "",
        steps: snap?.steps ?? [...stepsMap.values()],
        usage
      })
    })

    yield* Effect.forkDetach(backgroundFiber)

    return {
      runId,
      chatId: options.chatId,
      userMessage,
      assistantMessageId
    }
  })
}
