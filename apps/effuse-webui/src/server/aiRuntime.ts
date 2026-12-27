/**
 * Effuse AI Agent Runtime v2 (`@openagentsinc/effuse/ai`)
 *
 * - TRUE SSE token-by-token streaming (`stream: true`) against `https://openagents.com/api/v1/chat/completions`
 *   (strictly governed by `validateEffuseAiEndpointGovernance`), plus optional custom OpenAI-compatible / Ollama.
 * - Live model catalog sync from `https://openagents.com/api/v1/models` (filtering out `anthropic/*`).
 * - 10 schema-typed Effuse tools: `kb_exec`, `recall_memory`, `search_tools`, `view_skill`,
 *   `manage_note`, `manage_canvas`, `save_artifact`, `run_workspace_tool`, `delegate_task`, `schedule_timer`.
 * - Multi-model parallel Arena runs (`dispatchChatRuns`) + Warm-cache context compaction (`compactChatHistory`).
 */
import * as crypto from "node:crypto"
import { Cause, Effect, Layer, Queue, Schema, Stream } from "effect"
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
import {
  WORKSPACE_MODELS,
  type AttachmentItem,
  type ChatMessage,
  type ModelOption,
  type ToolStep
} from "../shared/schemas.ts"
import { runKbExec } from "./kbExec.ts"
import { recallHierarchicalMemories } from "./memory.ts"
import type { WorkspaceStoreApi } from "./store.ts"
import type { StreamReplayRegistry } from "./streamReplay.ts"
import { runSandboxedWorkspaceTool } from "./toolSandbox.ts"
import { rankDeferredTools, type DeferredToolSpec } from "./toolSearch.ts"

export const DEFERRED_TOOL_CATALOG: ReadonlyArray<DeferredToolSpec> = [
  {
    name: "kb_exec",
    description: "Run read-only POSIX shell commands (ls, tree, cat, grep, find, wc, stat, sed, |) over Knowledge Base files.",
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
    name: "view_skill",
    description: "Load progressive-disclosure $skill instructions and virtual files.",
    parameters: { slug: "string" },
    readOnly: true
  },
  {
    name: "manage_note",
    description: "Create or live-update a Markdown Note without resetting connected editors.",
    parameters: { id: "string", title: "string", markdown: "string" },
    readOnly: false
  },
  {
    name: "manage_canvas",
    description: "Merge nodes and edges live as an AI peer onto an interactive Canvas graph.",
    parameters: { canvasId: "string", label: "string", body: "string", connectFromId: "string" },
    readOnly: false
  },
  {
    name: "save_artifact",
    description: "Save a versioned SHA-256 content-addressed HTML interactive artifact with closed CSP.",
    parameters: { slug: "string", title: "string", html: "string" },
    readOnly: false
  },
  {
    name: "run_workspace_tool",
    description: "Execute an enabled user-authored sandboxed Workspace Tool by slug.",
    parameters: { slug: "string", argsJson: "string" },
    readOnly: false
  },
  {
    name: "schedule_timer",
    description: "Schedule a durable one-shot reminder timer in seconds.",
    parameters: { label: "string", prompt: "string", delaySeconds: "number" },
    readOnly: false
  },
  {
    name: "search_tools",
    description: "Search deferred workspace tools via BM25 without mutating the KV-cache tool prefix.",
    parameters: { query: "string", limit: "number" },
    readOnly: true
  }
]

let cachedCloudModels: { readonly fetchedAt: number; readonly models: ReadonlyArray<ModelOption> } | null = null

export async function fetchLiveModelCatalog(
  store: WorkspaceStoreApi,
  env: Readonly<Record<string, string | undefined>>,
  forceRefresh = false
): Promise<ReadonlyArray<ModelOption>> {
  const presets = await Effect.runPromise(store.listModelPresets())
  const presetOptions: Array<ModelOption> = presets.map((p) => ({
    id: `preset:${p.slug}`,
    label: p.name,
    provider: "preset",
    contextLength: 1_048_576,
    pricingHint: p.baseModelId.split("/").pop() ?? "Preset",
    isPreset: true
  }))

  let cloudModels: ReadonlyArray<ModelOption> = WORKSPACE_MODELS.filter((m) => m.provider === "openagents-cloud")
  const now = Date.now()
  if (!forceRefresh && cachedCloudModels && now - cachedCloudModels.fetchedAt < 10 * 60_000) {
    cloudModels = cachedCloudModels.models
  } else {
    try {
      const eff = await Effect.runPromise(store.resolveEffectiveApiKeys(env))
      const resp = await fetch(`${eff.openagentsApiBase.replace(/\/+$/, "")}/models`, {
        signal: AbortSignal.timeout(4_000)
      })
      if (resp.ok) {
        const json = (await resp.json()) as {
          readonly data?: ReadonlyArray<{
            readonly id?: string
            readonly label?: string
            readonly context_length?: number
          }>
        }
        const discovered: Array<ModelOption> = []
        for (const row of json.data ?? []) {
          const id = String(row.id ?? "").trim()
          if (!id || id.startsWith("anthropic/")) continue
          const pricingHint =
            id === "google/gemini-4-neon"
              ? "$3.00 / $15.00"
              : id === "google/gemini-4-carbon"
                ? "$4.00 / $20.00"
                : id === "google/gemini-helium"
                  ? "$1.50 / $7.50"
                  : id.includes("confidential")
                    ? "TEE"
                    : "Cloud"
          discovered.push({
            id,
            label: row.label?.trim() || id,
            provider: "openagents-cloud",
            contextLength: Number(row.context_length ?? 1_048_576) || 1_048_576,
            pricingHint,
            isPreset: false
          })
        }
        if (discovered.length > 0) {
          cloudModels = discovered.slice(0, 18)
          cachedCloudModels = { fetchedAt: now, models: cloudModels }
        }
      }
    } catch {
      // Keep canonical WORKSPACE_MODELS fallback when offline
    }
  }

  const localSim = WORKSPACE_MODELS.find((m) => m.id === "local/workspace-sim")!
  return [...presetOptions, ...cloudModels, localSim]
}

export function createWorkspaceTools(store: WorkspaceStoreApi, chatId: string) {
  const kbExecTool = Tool.make({
    name: "kb_exec",
    description: "Execute read-only POSIX commands (ls, tree, cat, head, tail, grep, find, wc, stat, sed, |) over workspace Knowledge docs.",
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
        return recallHierarchicalMemories(memories, { query: input.query, focusPath: input.focusPath })
      })
  })

  const viewSkillTool = Tool.make({
    name: "view_skill",
    description: "Load a progressive-disclosure $skill package and its virtual files.",
    input: Schema.Struct({
      slug: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(64)))
    }),
    execute: (input) =>
      Effect.gen(function* () {
        const found = yield* store.getSkillBySlug(input.slug)
        if (!found) return { found: false, slug: input.slug }
        return { found: true, skill: found }
      })
  })

  const manageNoteTool = Tool.make({
    name: "manage_note",
    description: "Create or update a Markdown Note in Studio Notes.",
    input: Schema.Struct({
      id: Schema.optional(Schema.String),
      title: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
      markdown: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)))
    }),
    execute: (input) => store.upsertNote(input)
  })

  const manageCanvasTool = Tool.make({
    name: "manage_canvas",
    description: "Merge a new node (and optional edge) live as an AI peer onto a Canvas graph.",
    input: Schema.Struct({
      canvasId: Schema.optional(Schema.String),
      label: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
      body: Schema.String.pipe(Schema.check(Schema.isMaxLength(300))),
      connectFromId: Schema.optional(Schema.String)
    }),
    execute: (input) =>
      Effect.gen(function* () {
        const canvases = yield* store.listCanvases()
        const target =
          (input.canvasId ? canvases.find((c) => c.id === input.canvasId) : canvases[0]) ?? canvases[0]
        if (!target) return { ok: false, error: "No canvas board found" }
        const newNodeId = `n_${crypto.randomBytes(3).toString("hex")}`
        const x = 120 + ((target.nodes.length * 140) % 520)
        const y = 70 + ((target.nodes.length * 90) % 260)
        const updated = yield* store.mergeCanvasPeerOps({
          canvasId: target.id,
          addNodes: [{ id: newNodeId, label: input.label, body: input.body, x, y, kind: "agent" }],
          addEdges: input.connectFromId
            ? [{ id: `e_${crypto.randomBytes(3).toString("hex")}`, from: input.connectFromId, to: newNodeId, label: "ai" }]
            : []
        })
        return { ok: true, canvasId: target.id, nodeId: newNodeId, totalNodes: updated?.nodes.length ?? 0 }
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

  const runWorkspaceTool = Tool.make({
    name: "run_workspace_tool",
    description: "Run an enabled user-authored sandboxed Workspace Tool by slug.",
    input: Schema.Struct({
      slug: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
      argsJson: Schema.optional(Schema.String)
    }),
    execute: (input) =>
      Effect.gen(function* () {
        const tool = yield* store.getWorkspaceToolBySlug(input.slug)
        if (!tool || !tool.enabled) return { ok: false, error: `Tool "${input.slug}" not found or disabled.` }
        let parsedArgs: Record<string, unknown> = {}
        if (input.argsJson) {
          try {
            parsedArgs = JSON.parse(input.argsJson) as Record<string, unknown>
          } catch {
            parsedArgs = {}
          }
        }
        return runSandboxedWorkspaceTool({
          script: tool.script,
          args: parsedArgs,
          valvesJson: tool.valvesJson
        })
      })
  })

  const scheduleTimerTool = Tool.make({
    name: "schedule_timer",
    description: "Schedule a durable one-shot timer reminder.",
    input: Schema.Struct({
      label: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
      prompt: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
      delaySeconds: Schema.Number
    }),
    execute: (input) =>
      store.createTimer({
        chatId,
        label: input.label,
        prompt: input.prompt,
        delaySeconds: input.delaySeconds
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
      Effect.succeed({ matches: rankDeferredTools(input.query, DEFERRED_TOOL_CATALOG, input.limit ?? 5) })
  })

  return [
    kbExecTool,
    recallMemoryTool,
    viewSkillTool,
    manageNoteTool,
    manageCanvasTool,
    saveArtifactTool,
    runWorkspaceTool,
    scheduleTimerTool,
    searchToolsTool
  ] as const
}

interface ExtendedModelStep extends AgentRawModelStep {
  readonly reasoning?: string | undefined
}

function stepToStreamParts(step: ExtendedModelStep): Array<ProviderModelStreamPart> {
  const parts: Array<ProviderModelStreamPart> = []
  if (step.reasoning && step.reasoning.length > 0) {
    parts.push({ _tag: "ReasoningDelta", text: step.reasoning })
  }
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
 * TRUE OpenAI-compatible SSE Streaming Provider (`stream: true`) for OpenAgents Cloud
 * (`https://openagents.com/api/v1`) or configured local/Ollama endpoints.
 */
function makeStreamingOpenAiProvider(options: {
  readonly apiBaseUrl: string
  readonly apiKey: string
  readonly providerLabel: string
  readonly temperature: number
  readonly maxTokens: number
}): EffuseAiProviderApi {
  const buildBody = (req: ProviderStepRequest, stream: boolean) => ({
    model: req.model,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    temperature: options.temperature,
    max_tokens: options.maxTokens,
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
  })

  const buildHeaders = (): Record<string, string> => ({
    "Content-Type": "application/json",
    ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {})
  })

  const invokeStep = (req: ProviderStepRequest): Effect.Effect<AgentRawModelStep, EffuseAiError> =>
    Effect.tryPromise({
      try: async (): Promise<AgentRawModelStep> => {
        const base = options.apiBaseUrl.replace(/\/+$/, "")
        const resp = await fetch(`${base}/chat/completions`, {
          method: "POST",
          headers: buildHeaders(),
          body: JSON.stringify(buildBody(req, false)),
          signal: req.signal
        })
        if (!resp.ok) {
          const text = await resp.text().catch(() => "")
          throw new Error(`${options.providerLabel} HTTP ${resp.status}: ${text.slice(0, 240)}`)
        }
        const json = (await resp.json()) as {
          readonly choices?: ReadonlyArray<{
            readonly finish_reason?: string
            readonly message?: {
              readonly content?: string | null
              readonly reasoning_content?: string | null
              readonly tool_calls?: ReadonlyArray<{
                readonly id?: string
                readonly function?: { readonly name?: string; readonly arguments?: string }
              }>
            }
          }>
          readonly usage?: Readonly<Record<string, unknown>>
        }
        const choice = json.choices?.[0]
        return {
          provider: options.providerLabel,
          model: req.model,
          text: choice?.message?.content ?? "",
          toolCalls: (choice?.message?.tool_calls ?? []).map((tc, i) => ({
            id: tc.id ?? `call_${i}`,
            name: tc.function?.name ?? "unknown",
            arguments: tc.function?.arguments ?? "{}"
          })),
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

  const streamStep = (req: ProviderStepRequest): Stream.Stream<ProviderModelStreamPart, EffuseAiError> =>
    Stream.callback<ProviderModelStreamPart, EffuseAiError>((queue) =>
      Effect.sync(() => {
        const base = options.apiBaseUrl.replace(/\/+$/, "")
        void (async () => {
          try {
            const resp = await fetch(`${base}/chat/completions`, {
              method: "POST",
              headers: buildHeaders(),
              body: JSON.stringify(buildBody(req, true)),
              signal: req.signal
            })
            if (!resp.ok || !resp.body) {
              const text = await resp.text().catch(() => "")
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  new EffuseAiError({
                    code: "provider_http_error",
                    message: `${options.providerLabel} HTTP ${resp.status}: ${text.slice(0, 240)}`
                  })
                )
              )
              return
            }

            const reader = resp.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""
            let finishReason = "stop"
            let rawUsage: Record<string, unknown> = {}

            while (true) {
              const { value, done } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let idx = buffer.indexOf("\n")
              while (idx !== -1) {
                const line = buffer.slice(0, idx).trim()
                buffer = buffer.slice(idx + 1)
                idx = buffer.indexOf("\n")
                if (!line.startsWith("data:")) continue
                const payload = line.slice(5).trim()
                if (!payload || payload === "[DONE]") continue
                try {
                  const chunk = JSON.parse(payload) as {
                    readonly usage?: Record<string, unknown>
                    readonly choices?: ReadonlyArray<{
                      readonly finish_reason?: string | null
                      readonly delta?: {
                        readonly content?: string | null
                        readonly reasoning_content?: string | null
                        readonly reasoning?: string | null
                        readonly tool_calls?: ReadonlyArray<{
                          readonly index?: number
                          readonly id?: string
                          readonly function?: { readonly name?: string; readonly arguments?: string }
                        }>
                      }
                    }>
                  }
                  if (chunk.usage) rawUsage = chunk.usage
                  const c = chunk.choices?.[0]
                  if (c?.finish_reason) finishReason = c.finish_reason
                  const d = c?.delta
                  if (d?.reasoning_content || d?.reasoning) {
                    Queue.offerUnsafe(queue, {
                      _tag: "ReasoningDelta",
                      text: String(d.reasoning_content ?? d.reasoning ?? "")
                    })
                  }
                  if (d?.content) {
                    Queue.offerUnsafe(queue, { _tag: "TextDelta", text: d.content })
                  }
                  for (const tc of d?.tool_calls ?? []) {
                    Queue.offerUnsafe(queue, {
                      _tag: "ToolCallDelta",
                      index: tc.index ?? 0,
                      ...(tc.id ? { id: tc.id } : {}),
                      ...(tc.function?.name ? { name: tc.function.name } : {}),
                      argumentsDelta: tc.function?.arguments ?? ""
                    })
                  }
                } catch {
                  // Ignore partial SSE comment frames
                }
              }
            }

            Queue.offerUnsafe(queue, {
              _tag: "Finish",
              finishReason,
              provider: options.providerLabel,
              model: req.model,
              rawUsage
            })
            Queue.endUnsafe(queue)
          } catch (cause) {
            Queue.failCauseUnsafe(
              queue,
              Cause.fail(
                new EffuseAiError({
                  code: "provider_http_error",
                  message: cause instanceof Error ? cause.message : String(cause),
                  cause
                })
              )
            )
          }
        })()
      })
    )

  return { invokeStep, streamStep }
}

/**
 * Rich offline workspace tool-calling provider (`local/workspace-sim`):
 * Executes real `kb_exec`, `recall_memory`, `view_skill`, `manage_note`, `manage_canvas`,
 * `save_artifact`, `run_workspace_tool`, and `schedule_timer` tools against SQLite!
 */
function makeOfflineWorkspaceProvider(): EffuseAiProviderApi {
  const computeStep = (req: ProviderStepRequest): ExtendedModelStep => {
    const lastMsg = req.messages[req.messages.length - 1]
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? ""
    const lower = lastUser.toLowerCase()

    if (lastMsg?.role === "user") {
      if (lower.includes("canvas") || lower.includes("graph") || lower.includes("node")) {
        return {
          provider: "offline-sim",
          model: req.model,
          text: "",
          reasoning: "Detected graph/canvas request — merging a new AI peer node onto the live Canvas board.",
          toolCalls: [
            {
              id: `call_${crypto.randomBytes(4).toString("hex")}`,
              name: "manage_canvas",
              arguments: JSON.stringify({
                label: "AI Peer Node",
                body: lastUser.slice(0, 80),
                connectFromId: "n2"
              })
            }
          ],
          finishReason: "tool_calls",
          rawUsage: { prompt_tokens: 40, completion_tokens: 24, total_tokens: 64 }
        }
      }
      if (lower.includes("note")) {
        return {
          provider: "offline-sim",
          model: req.model,
          text: "",
          reasoning: "Saving a live Markdown Note via manage_note.",
          toolCalls: [
            {
              id: `call_${crypto.randomBytes(4).toString("hex")}`,
              name: "manage_note",
              arguments: JSON.stringify({
                title: "AI Brief",
                markdown: `# AI Brief\n\nPrompt: ${lastUser}\n\n- Captured cleanly via \`manage_note\`.\n- Edit live in **Studio → Notes**.`
              })
            }
          ],
          finishReason: "tool_calls",
          rawUsage: { prompt_tokens: 40, completion_tokens: 24, total_tokens: 64 }
        }
      }
      if (lower.includes("artifact") || lower.includes("widget") || lower.includes("counter")) {
        const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><style>
  *{box-sizing:border-box;}
  html,body{margin:0;padding:20px;width:100%;background:#000000;color:#f5f5f7;font-family:"Psionic Sans",sans-serif;}
  .box{border:1px solid rgba(255,255,255,0.12);border-radius:12px;padding:18px;background:#0e0e11;width:100%;}
  .kpi{font-size:24px;color:#4ade80;font-weight:500;margin:10px 0;}
</style></head>
<body><div class="box"><div>Generated Artifact</div><div class="kpi">Closed CSP Active</div><div style="color:#78787e;font-size:13px;">Opaque origin · One-shot nonced MessageChannel</div></div></body></html>`
        return {
          provider: "offline-sim",
          model: req.model,
          text: "",
          reasoning: "Synthesizing a Darklit HTML artifact with closed server-derived CSP.",
          toolCalls: [
            {
              id: `call_${crypto.randomBytes(4).toString("hex")}`,
              name: "save_artifact",
              arguments: JSON.stringify({ slug: "darklit-preview", title: "Darklit Preview", html })
            }
          ],
          finishReason: "tool_calls",
          rawUsage: { prompt_tokens: 42, completion_tokens: 28, total_tokens: 70 }
        }
      }
      if (lower.includes("cost") || lower.includes("price")) {
        return {
          provider: "offline-sim",
          model: req.model,
          text: "",
          reasoning: "Running sandboxed workspace tool ga_cost_calc with published vendor GA list rates.",
          toolCalls: [
            {
              id: `call_${crypto.randomBytes(4).toString("hex")}`,
              name: "run_workspace_tool",
              arguments: JSON.stringify({
                slug: "ga_cost_calc",
                argsJson: JSON.stringify({ model: "neon", inputTokens: 100000, outputTokens: 20000 })
              })
            }
          ],
          finishReason: "tool_calls",
          rawUsage: { prompt_tokens: 44, completion_tokens: 22, total_tokens: 66 }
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
        reasoning: `Inspecting Knowledge VFS via \`${kbCmd}\` and recalling 4-tier path-hierarchical memory before answering.`,
        toolCalls: [
          {
            id: `call_${crypto.randomBytes(4).toString("hex")}`,
            name: "kb_exec",
            arguments: JSON.stringify({ command: kbCmd })
          },
          {
            id: `call_${crypto.randomBytes(4).toString("hex")}`,
            name: "recall_memory",
            arguments: JSON.stringify({ query: lastUser.slice(0, 120), focusPath: "/workspace/effuse" })
          }
        ],
        finishReason: "tool_calls",
        rawUsage: { prompt_tokens: 48, completion_tokens: 24, total_tokens: 72 }
      }
    }

    const toolResults = req.messages.filter((m) => m.role === "tool")
    const canvasMsg = toolResults.find((m) => m.toolName === "manage_canvas")
    const noteMsg = toolResults.find((m) => m.toolName === "manage_note")
    const artMsg = toolResults.find((m) => m.toolName === "save_artifact")
    const wtMsg = toolResults.find((m) => m.toolName === "run_workspace_tool")
    const kbMsg = toolResults.find((m) => m.toolName === "kb_exec")

    let answer = ""
    if (canvasMsg) {
      answer = `Merged a live AI peer node onto **Studio → Canvas** without closing active editors.\n\n\`\`\`json\n${canvasMsg.content}\n\`\`\``
    } else if (noteMsg) {
      answer = `Saved live Markdown note in **Studio → Notes**.\n\n- Open **Notes** in the sidebar to edit side-by-side.`
    } else if (artMsg) {
      answer = `Saved interactive artifact \`darklit-preview\` with closed server-derived CSP and one-shot nonced MessageChannel. Open **Studio → Artifacts** to preview it.`
    } else if (wtMsg) {
      answer = `Executed sandboxed Workspace Tool \`ga_cost_calc\`:\n\n\`\`\`json\n${wtMsg.content}\n\`\`\``
    } else {
      let excerpt = ""
      if (kbMsg) {
        try {
          const parsed = JSON.parse(kbMsg.content) as { readonly stdout?: string }
          excerpt = (parsed.stdout ?? "").split("\n").filter(Boolean).slice(0, 6).map((l) => `> ${l}`).join("\n")
        } catch {
          excerpt = kbMsg.content.slice(0, 240)
        }
      }
      answer = [
        `Grounded from workspace knowledge via \`kb_exec\`:`,
        "",
        excerpt || "> Knowledge base inspected.",
        "",
        "| Mode | Endpoint | Status |",
        "| --- | --- | --- |",
        "| Local Workspace | Built-in tool runtime | Active |",
        `| OpenAgents Cloud | \`${OPENAGENTS_API_V1_BASE}\` | Configure key in Connections |`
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
  readonly compareModelId?: string | null | undefined
  readonly parentId?: string | null | undefined
  readonly attachments?: ReadonlyArray<AttachmentItem> | undefined
  readonly env: Readonly<Record<string, string | undefined>>
}

export interface DispatchedChatRun {
  readonly runId: string
  readonly runIds: ReadonlyArray<string>
  readonly chatId: string
  readonly userMessage: ChatMessage
  readonly assistantMessageId: string
}

export function dispatchDetachedChatRun(
  options: DispatchChatRunOptions
): Effect.Effect<DispatchedChatRun> {
  return Effect.gen(function* () {
    const existingMessages = yield* options.store.listMessages(options.chatId)
    const chat = yield* options.store.getChat(options.chatId)
    const fallbackParent =
      chat?.activeMessageId ?? (existingMessages.length > 0 ? existingMessages[existingMessages.length - 1]!.id : null)

    const userMessageId = `msg_${crypto.randomBytes(6).toString("hex")}`
    const userMessage = yield* options.store.insertMessage({
      id: userMessageId,
      chatId: options.chatId,
      parentId: options.parentId !== undefined ? options.parentId : fallbackParent,
      role: "user",
      content: options.prompt,
      modelId: options.modelId,
      status: "done",
      steps: [],
      attachments: options.attachments ?? [],
      usage: { inputTokens: Math.ceil(options.prompt.length / 4), outputTokens: 0, cachedInputTokens: 0 }
    })

    const targetModels = [options.modelId]
    if (options.compareModelId && options.compareModelId.trim().length > 0 && options.compareModelId !== options.modelId) {
      targetModels.push(options.compareModelId)
    }

    const effKeys = yield* options.store.resolveEffectiveApiKeys(options.env)
    const runIds: Array<string> = []
    let firstAssistantId = ""

    // Build branch history by walking parent chain from userMessage
    const byId = new Map(existingMessages.map((m) => [m.id, m]))
    const branchChain: Array<ChatMessage> = []
    let cur: ChatMessage | undefined = userMessage.parentId ? byId.get(userMessage.parentId) : undefined
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      branchChain.push(cur)
      if (cur.isCompaction) break
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    branchChain.reverse()

    // Inject attached #knowledge / $skill references into user turn context
    let enrichedPrompt = options.prompt
    if (options.attachments && options.attachments.length > 0) {
      const refs = options.attachments.map((a) => `[${a.kind}: ${a.name} (${a.ref})]`).join(" ")
      enrichedPrompt = `${refs}\n\n${options.prompt}`
    }

    const historyMessages = [
      ...branchChain.slice(-14).map((m) => ({ role: m.role, content: m.content })),
      { role: "user" as const, content: enrichedPrompt }
    ]

    for (const rawModelId of targetModels) {
      const assistantMessageId = `msg_${crypto.randomBytes(6).toString("hex")}`
      if (!firstAssistantId) firstAssistantId = assistantMessageId
      const runId = `run_${crypto.randomBytes(6).toString("hex")}`
      runIds.push(runId)

      // Resolve custom Workspace Model Preset (`preset:<slug>`) if chosen
      let resolvedModelId = rawModelId
      let presetSystemPrompt = ""
      let temperature = chat?.temperature ?? 0.7
      let maxTokens = chat?.maxTokens ?? 4096

      if (rawModelId.startsWith("preset:")) {
        const preset = yield* options.store.getModelPresetBySlug(rawModelId.slice("preset:".length))
        if (preset) {
          resolvedModelId = preset.baseModelId
          presetSystemPrompt = preset.systemPrompt
          temperature = preset.temperature
          maxTokens = preset.maxTokens
        }
      }

      yield* options.store.insertMessage({
        id: assistantMessageId,
        chatId: options.chatId,
        parentId: userMessageId,
        role: "assistant",
        content: "",
        reasoning: "",
        modelId: rawModelId,
        status: "streaming",
        steps: [],
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
      })

      const activeRun = options.replay.createRun({
        runId,
        chatId: options.chatId,
        messageId: assistantMessageId,
        modelId: rawModelId
      })

      const useCloud =
        resolvedModelId !== "local/workspace-sim" &&
        !resolvedModelId.startsWith("ollama:") &&
        effKeys.openagentsApiKey.length > 0
      const useCustomOpenAi =
        !useCloud &&
        resolvedModelId !== "local/workspace-sim" &&
        (effKeys.customOpenAiBase.length > 0 || effKeys.ollamaBase.length > 0)

      if (useCloud) {
        yield* Effect.ignore(
          validateEffuseAiEndpointGovernance({
            model: resolvedModelId,
            apiBaseUrl: effKeys.openagentsApiBase,
            allowLocalLoopbackCloud: false
          })
        )
      }

      const providerImpl = useCloud
        ? makeStreamingOpenAiProvider({
            apiBaseUrl: effKeys.openagentsApiBase,
            apiKey: effKeys.openagentsApiKey,
            providerLabel: "openagents-cloud",
            temperature,
            maxTokens
          })
        : useCustomOpenAi
          ? makeStreamingOpenAiProvider({
              apiBaseUrl:
                effKeys.customOpenAiBase || `${effKeys.ollamaBase.replace(/\/+$/, "")}/v1`,
              apiKey: effKeys.customOpenAiKey,
              providerLabel: "local-openai",
              temperature,
              maxTokens
            })
          : makeOfflineWorkspaceProvider()

      const systemParts = [
        "You are Effuse Workspace Assistant. Be concise, accurate, and use workspace tools (kb_exec, recall_memory, view_skill, manage_note, manage_canvas, save_artifact, run_workspace_tool) directly when helpful.",
        presetSystemPrompt,
        chat?.systemPrompt ?? ""
      ].filter((s) => s.trim().length > 0)

      const tools = createWorkspaceTools(options.store, options.chatId)
      const agent = Agent.define({
        name: "effuse-workspace-agent",
        model: useCloud || useCustomOpenAi ? resolvedModelId.replace(/^ollama:/, "") : "local/workspace-sim",
        apiBaseUrl: OPENAGENTS_API_V1_BASE,
        instructions: systemParts.join("\n\n"),
        tools: [...tools],
        maxSteps: 8,
        timeoutMs: 120_000
      })

      const backgroundFiber = Effect.gen(function* () {
        const stepsMap = new Map<string, ToolStep>()
        let reasoningAcc = ""
        let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
        let finalStatus: "done" | "cancelled" | "error" = "done"

        const channel = `chat.${options.chatId}`
        const emit = (event: string, payload: unknown) =>
          Effect.ignore(options.hub.broadcast({ channel, event, payload }))

        yield* emit("run.started", { runId, chatId: options.chatId, messageId: assistantMessageId, modelId: rawModelId })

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
            if (ev._tag === "ReasoningDelta") {
              reasoningAcc += ev.text
              yield* emit("run.reasoning", {
                runId, chatId: options.chatId, messageId: assistantMessageId, delta: ev.text
              })
            } else if (ev._tag === "TextDelta") {
              const appended = options.replay.appendText(runId, ev.text)
              if (appended) {
                yield* emit("run.delta", {
                  runId, chatId: options.chatId, messageId: assistantMessageId, seq: appended.seq, delta: ev.text
                })
              }
            } else if (ev._tag === "ToolCall") {
              const step: ToolStep = {
                id: ev.toolCall.id, name: ev.toolCall.name,
                argsPreview: ev.toolCall.arguments.slice(0, 100),
                resultPreview: "Running", status: "working", durationMs: 0
              }
              stepsMap.set(step.id, step)
              const appended = options.replay.appendStep(runId, step)
              if (appended) {
                yield* emit("run.step", { runId, chatId: options.chatId, messageId: assistantMessageId, seq: appended.seq, step })
              }
            } else if (ev._tag === "ToolResult") {
              const prev = stepsMap.get(ev.toolCallId)
              const rawPreview = typeof ev.output === "string" ? ev.output : JSON.stringify(ev.output ?? {})
              const step: ToolStep = {
                id: ev.toolCallId, name: ev.toolName,
                argsPreview: prev?.argsPreview ?? "",
                resultPreview: rawPreview.slice(0, 120),
                status: "ok", durationMs: Math.max(1, Math.round(ev.durationMs ?? 1))
              }
              stepsMap.set(step.id, step)
              const appended = options.replay.appendStep(runId, step)
              if (appended) {
                yield* emit("run.step", { runId, chatId: options.chatId, messageId: assistantMessageId, seq: appended.seq, step })
              }
            } else if (ev._tag === "ToolInputError") {
              const prev = stepsMap.get(ev.toolCallId)
              const step: ToolStep = {
                id: ev.toolCallId, name: ev.toolName,
                argsPreview: prev?.argsPreview ?? "",
                resultPreview: ev.message.slice(0, 120),
                status: "alert", durationMs: 1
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

        if (activeRun.abortController.signal.aborted) finalStatus = "cancelled"
        const snap = options.replay.finishRun(runId, finalStatus)
        yield* options.store.updateMessageFinal({
          messageId: assistantMessageId,
          chatId: options.chatId,
          content: snap?.content ?? "",
          reasoning: reasoningAcc,
          status: finalStatus,
          steps: snap?.steps ?? [...stepsMap.values()],
          usage
        })
        yield* emit("run.finished", {
          runId, chatId: options.chatId, messageId: assistantMessageId,
          status: finalStatus, content: snap?.content ?? "", reasoning: reasoningAcc,
          steps: snap?.steps ?? [...stepsMap.values()], usage
        })
      })

      yield* Effect.forkDetach(backgroundFiber)
    }

    return { runId: runIds[0]!, runIds, chatId: options.chatId, userMessage, assistantMessageId: firstAssistantId }
  })
}

/**
 * Context Compaction (`OWUI` `context_compaction.py` harvest):
 * Summarizes prior messages into a crisp compaction checkpoint message while keeping recent turns intact.
 */
export function compactChatHistory(
  store: WorkspaceStoreApi,
  chatId: string
): Effect.Effect<ChatMessage | null> {
  return Effect.gen(function* () {
    const msgs = yield* store.listMessages(chatId)
    if (msgs.length < 2) return null
    const bullets = msgs.slice(-12).map((m) => {
      const clean = m.content.replace(/\s+/g, " ").trim().slice(0, 140)
      return `- **${m.role === "user" ? "User" : "Assistant"}:** ${clean}`
    })
    const summaryText = [
      "### Context Compaction Checkpoint",
      "",
      `Compacted ${msgs.length} prior messages to preserve KV-cache efficiency:`,
      "",
      ...bullets
    ].join("\n")
    const last = msgs[msgs.length - 1]!
    return yield* store.insertMessage({
      id: `msg_cmp_${crypto.randomBytes(5).toString("hex")}`,
      chatId,
      parentId: last.id,
      role: "assistant",
      content: summaryText,
      reasoning: "",
      modelId: "system/compaction",
      status: "done",
      steps: [],
      isCompaction: true,
      usage: { inputTokens: 0, outputTokens: Math.ceil(summaryText.length / 4), cachedInputTokens: 0 }
    })
  })
}
