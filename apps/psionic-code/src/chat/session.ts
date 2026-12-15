/**
 * Layer 2 — In-memory chat session state and Cloud + Local slash-command controller.
 */
import { canonicalizeToolCallInput } from "@openagentsinc/agent/harness/loopBreaker.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { parseSlashCommand } from "../contracts/command.ts"
import { assembleToolPool, type ToolExecutionContext } from "../contracts/tool.ts"
import {
  createDefaultWorkspaceTools,
  toWireToolDefinitions,
  type WorkspaceTool
} from "../tools/workspaceTools.ts"
import type { InstalledLocalPsionicModel } from "./localPsionic.ts"
import {
  buildDefaultSystemPrompt,
  ChatProviderError,
  ChatTurnEvent,
  matchCatalogModel,
  optionToEndpoint,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnMetrics,
  type ChatUsage,
  type ExecutionMode,
  streamChatTurn
} from "./provider.ts"
import { AGENT_TOOL_NAME, createSubagentTool, isSubagentTool } from "./subagent.ts"
import type { SessionTranscriptWriter } from "./transcript.ts"

const MAX_TOOL_ROUNDS = 8
const ZERO_MATCH_WARN_THRESHOLD = 3

const GrepArgsMetaJson = Schema.fromJsonString(
  Schema.Struct({
    pattern: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
    include: Schema.optionalKey(Schema.String),
    glob: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    case_sensitive: Schema.optionalKey(Schema.Boolean)
  })
)

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

function canonicalizeToolArgs(toolName: string, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "{}"
  const decoded = Schema.decodeOption(JsonRecordSchema)(trimmed)
  if (Option.isNone(decoded)) return trimmed
  return canonicalizeToolCallInput(toolName, decoded.value)
}

interface ParsedGrepMeta {
  readonly query: string
  readonly isUnfiltered: boolean
}

function parseGrepMeta(raw: string): ParsedGrepMeta | undefined {
  const decoded = Schema.decodeOption(GrepArgsMetaJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const q = (decoded.value.pattern ?? decoded.value.query)?.trim().toLowerCase()
  if (!q || q.length === 0) return undefined
  const filter = decoded.value.include ?? decoded.value.glob
  const hasGlob = Boolean(filter && filter.trim().length > 0)
  const hasSubpath = Boolean(
    decoded.value.path && decoded.value.path.trim().length > 0 && decoded.value.path.trim() !== "."
  )
  return {
    query: q,
    isUnfiltered: !hasGlob && !hasSubpath && decoded.value.case_sensitive !== true
  }
}

export interface ChatSessionStats {
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}

export type SlashActionResult =
  | {
      readonly kind: "output"
      readonly text: string
      readonly switchedEndpoint?: ChatEndpoint | undefined
    }
  | { readonly kind: "clear"; readonly text: string }
  | {
      readonly kind: "boot-local-psionic"
      readonly option: AvailableModelOption
      readonly spec: InstalledLocalPsionicModel
    }
  | { readonly kind: "login-browser"; readonly provider?: string | undefined }
  | { readonly kind: "login-email-start"; readonly email: string }
  | { readonly kind: "login-email-verify"; readonly email: string; readonly code: string }
  | { readonly kind: "login-api-key"; readonly apiKey: string }
  | { readonly kind: "logout" }
  | { readonly kind: "whoami" }
  | { readonly kind: "switch-mode"; readonly mode: ExecutionMode }
  | { readonly kind: "exit" }
  | { readonly kind: "prompt"; readonly prompt: string }

export interface ChatSessionOptions {
  readonly depth?: number | undefined
  readonly maxToolRounds?: number | undefined
  readonly enableSubagents?: boolean | undefined
}

export class ChatSession {
  private endpoint: ChatEndpoint
  private readonly explicitSystemPrompt: string | undefined
  private catalog: ReadonlyArray<AvailableModelOption>
  private mode: ExecutionMode
  private cloudAuth: OpenAgentsStoredAuth | undefined
  private readonly baseTools: ReadonlyArray<WorkspaceTool>
  private readonly tools: ReadonlyArray<WorkspaceTool>
  private readonly cwd: string
  private readonly transcript: SessionTranscriptWriter | undefined
  private readonly depth: number
  private readonly maxToolRounds: number
  private history: Array<ChatMessage> = []
  private turns = 0
  private totalInputTokens = 0
  private totalOutputTokens = 0

  constructor(
    endpoint: ChatEndpoint,
    systemPrompt?: string,
    catalog: ReadonlyArray<AvailableModelOption> = [],
    mode: ExecutionMode = "auto",
    cloudAuth?: OpenAgentsStoredAuth,
    tools: ReadonlyArray<WorkspaceTool> = createDefaultWorkspaceTools(),
    cwd: string = process.cwd(),
    transcript?: SessionTranscriptWriter,
    sessionOptions?: ChatSessionOptions
  ) {
    this.endpoint = endpoint
    this.cwd = cwd
    this.explicitSystemPrompt = systemPrompt
    this.catalog = catalog
    this.mode = mode
    this.cloudAuth = cloudAuth
    this.baseTools = tools
    this.transcript = transcript
    this.depth = sessionOptions?.depth ?? 0
    this.maxToolRounds = sessionOptions?.maxToolRounds ?? MAX_TOOL_ROUNDS

    const shouldAttachAgent =
      this.depth === 0 &&
      sessionOptions?.enableSubagents !== false &&
      !tools.some((tool) => tool.name === AGENT_TOOL_NAME)

    if (shouldAttachAgent) {
      const subagentTool = createSubagentTool({
        getEndpoint: () => this.endpoint,
        getCatalog: () => this.catalog,
        getMode: () => this.mode,
        getBaseTools: () => this.baseTools,
        getCwd: () => this.cwd,
        getDepth: () => this.depth,
        createChildSession: (input) =>
          new ChatSession(
            input.endpoint,
            input.systemPrompt,
            input.catalog,
            input.mode,
            this.cloudAuth,
            input.tools,
            input.cwd,
            undefined,
            {
              depth: input.depth,
              maxToolRounds: input.maxToolRounds,
              enableSubagents: false
            }
          )
      })
      this.tools = assembleToolPool([...tools, subagentTool])
    } else {
      this.tools = assembleToolPool(tools)
    }
  }

  private getActiveModelLabel(): string | undefined {
    const hit = this.catalog.find(
      (opt) => opt.id === this.endpoint.model && opt.baseUrl === this.endpoint.baseUrl
    )
    if (hit) return hit.label
    if (this.endpoint.provider === "psionic-pq4a" || this.endpoint.model === "local/pq4a") {
      return "PQ4A — Psionic Qwen 4 Abliterated (35B-A3B MoE + v24_L11_24 surgical LoRA on local Apple Silicon Metal)"
    }
    return undefined
  }

  private getSystemPrompt(): string {
    return (
      this.explicitSystemPrompt ??
      buildDefaultSystemPrompt(this.cwd, {
        model: this.endpoint.model,
        provider: this.endpoint.provider,
        label: this.getActiveModelLabel(),
        mode: this.mode,
        baseUrl: this.endpoint.baseUrl
      })
    )
  }

  getTranscriptPath(): string | undefined {
    return this.transcript?.filePath
  }

  getTools(): ReadonlyArray<WorkspaceTool> {
    return this.tools
  }

  getEndpoint(): ChatEndpoint {
    return this.endpoint
  }

  getMode(): ExecutionMode {
    return this.mode
  }

  getCloudAuth(): OpenAgentsStoredAuth | undefined {
    return this.cloudAuth
  }

  getCatalog(): ReadonlyArray<AvailableModelOption> {
    return this.catalog
  }

  updateSelection(input: {
    readonly endpoint: ChatEndpoint
    readonly catalog: ReadonlyArray<AvailableModelOption>
    readonly mode: ExecutionMode
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  }): void {
    this.endpoint = input.endpoint
    this.catalog = input.catalog
    this.mode = input.mode
    this.cloudAuth = input.cloudAuth
  }

  setEndpoint(endpoint: ChatEndpoint): void {
    this.endpoint = endpoint
  }

  setModel(model: string): void {
    const trimmed = model.trim()
    if (trimmed.length === 0) return
    this.endpoint = { ...this.endpoint, model: trimmed }
  }

  getHistory(): ReadonlyArray<ChatMessage> {
    return this.history
  }

  getStats(): ChatSessionStats {
    return {
      turns: this.turns,
      totalInputTokens: this.totalInputTokens,
      totalOutputTokens: this.totalOutputTokens
    }
  }

  clear(): void {
    this.history = []
  }

  private formatModelRow(opt: AvailableModelOption, index: number): string {
    const isCurrent = opt.id === this.endpoint.model && opt.baseUrl === this.endpoint.baseUrl
    const marker = isCurrent ? "*" : " "
    const tag = Match.value(opt.status).pipe(
      Match.when("local-installed", () => "[local · auto-boot]"),
      Match.when("live", () => `[${opt.provider} · live]`),
      Match.when("cloud", () => `[${opt.provider}]`),
      Match.exhaustive
    )
    const labelPart = opt.label !== opt.id ? ` — ${opt.label}` : ""
    return `${marker} ${String(index + 1).padStart(2, " ")}. ${opt.id}${labelPart} ${tag}`
  }

  private formatModelList(): string {
    const lines: Array<string> = [
      `Active: ${this.endpoint.model} (${this.endpoint.provider} · mode: ${this.mode})`
    ]

    const cloudIndices: Array<number> = []
    const localIndices: Array<number> = []
    for (let i = 0; i < this.catalog.length; i += 1) {
      const opt = this.catalog[i]
      if (!opt) continue
      if (opt.status === "cloud") {
        cloudIndices.push(i)
      } else {
        localIndices.push(i)
      }
    }

    if (this.mode !== "local") {
      lines.push("")
      lines.push("Cloud models:")
      if (cloudIndices.length > 0) {
        for (const i of cloudIndices) {
          const opt = this.catalog[i]
          if (opt) lines.push(this.formatModelRow(opt, i))
        }
      } else {
        lines.push(
          "  (not logged in — run /login or 'psi login' to unlock OpenAgents Cloud models)"
        )
      }
    }

    if (this.mode !== "cloud") {
      lines.push("")
      lines.push("Local models:")
      if (localIndices.length > 0) {
        for (const i of localIndices) {
          const opt = this.catalog[i]
          if (opt) lines.push(this.formatModelRow(opt, i))
        }
      } else {
        lines.push("  (no local Psionic or OpenAI-compatible chat models detected)")
      }
    }

    lines.push("")
    lines.push("Switch with: /model <number|id|name>   ·   Mode: /mode <auto|cloud|local>")
    return lines.join("\n")
  }

  handleInput(raw: string): SlashActionResult {
    const parsed = parseSlashCommand(raw)
    if (!parsed) {
      return { kind: "prompt", prompt: raw.trim() }
    }

    switch (parsed.name) {
      case "exit":
      case "quit":
      case "q":
        return { kind: "exit" }

      case "clear":
        this.clear()
        return { kind: "clear", text: "Cleared conversation history." }

      case "login": {
        const parts = parsed.args.split(/\s+/).filter((p) => p.length > 0)
        const sub = parts[0]?.toLowerCase()
        if (!sub) {
          return { kind: "login-browser" }
        }
        if (sub === "google" || sub === "apple" || sub === "authkit") {
          return { kind: "login-browser", provider: sub }
        }
        if (sub === "email" && parts[1]) {
          return { kind: "login-email-start", email: parts[1] }
        }
        if (sub === "code" && parts[1] && parts[2]) {
          return { kind: "login-email-verify", email: parts[1], code: parts[2] }
        }
        if ((sub === "key" || sub === "token") && parts[1]) {
          return { kind: "login-api-key", apiKey: parts[1] }
        }
        return {
          kind: "output",
          text: [
            "Login usage:",
            "  /login                          Open browser to log in to OpenAgents",
            "  /login google | apple           Open Google or Apple WorkOS login",
            "  /login email <you@domain.com>   Send a 6-digit email login code",
            "  /login code <email> <6-digits>  Verify your 6-digit email login code",
            "  /login key <oa_live_...>        Save an OpenAgents API key"
          ].join("\n")
        }
      }

      case "logout":
        return { kind: "logout" }

      case "whoami":
        return { kind: "whoami" }

      case "mode": {
        const target = parsed.args.trim().toLowerCase()
        if (target.length === 0) {
          return {
            kind: "output",
            text: `Current mode: ${this.mode}\nUsage: /mode auto | cloud | local`
          }
        }
        if (target === "auto" || target === "cloud" || target === "local") {
          return { kind: "switch-mode", mode: target }
        }
        return {
          kind: "output",
          text: `Invalid mode '${target}'. Use: /mode auto | cloud | local`
        }
      }

      case "model":
      case "models": {
        if (parsed.args.length === 0) {
          return { kind: "output", text: this.formatModelList() }
        }
        const matched = matchCatalogModel(this.catalog, parsed.args)
        if (matched) {
          if (matched.localPsionic && matched.status === "local-installed") {
            return {
              kind: "boot-local-psionic",
              option: matched,
              spec: matched.localPsionic
            }
          }
          const nextEndpoint = optionToEndpoint(matched)
          this.setEndpoint(nextEndpoint)
          return {
            kind: "output",
            text: `Switched to ${matched.id} (${matched.provider} · ${matched.baseUrl}).`,
            switchedEndpoint: nextEndpoint
          }
        }
        this.setModel(parsed.args)
        return {
          kind: "output",
          text: `Switched active model to ${this.endpoint.model} (${this.endpoint.provider}).`,
          switchedEndpoint: this.endpoint
        }
      }

      case "tools": {
        if (this.tools.length === 0) {
          return { kind: "output", text: "No tools enabled in this session." }
        }
        const rows = this.tools.map(
          (t) =>
            `  • ${t.name} (${t.isReadOnly() ? "read-only" : "write/shell"}) — ${t.description}`
        )
        return {
          kind: "output",
          text: [`Workspace tools (${this.cwd}):`, ...rows].join("\n")
        }
      }

      case "log":
      case "transcript": {
        return {
          kind: "output",
          text: this.transcript
            ? `Session transcript: ${this.transcript.filePath}`
            : "Transcript recording is not enabled for this session."
        }
      }

      case "status": {
        const accountLine = this.cloudAuth
          ? `${this.cloudAuth.email || this.cloudAuth.label} (${this.cloudAuth.origin})`
          : "not logged in (/login)"
        const lines = [
          `Mode:     ${this.mode}`,
          `Account:  ${accountLine}`,
          `Provider: ${this.endpoint.provider} (${this.endpoint.protocol})`,
          `Endpoint: ${this.endpoint.baseUrl}`,
          `Model:    ${this.endpoint.model}`,
          `Catalog:  ${this.catalog.length} chat model(s) (/model)`,
          `Messages: ${this.history.length}`
        ]
        if (this.transcript) {
          lines.push(`Log:      ${this.transcript.filePath}`)
        }
        return {
          kind: "output",
          text: lines.join("\n")
        }
      }

      case "usage":
        return {
          kind: "output",
          text: [
            `Turns:         ${this.turns}`,
            `Input tokens:  ${this.totalInputTokens}`,
            `Output tokens: ${this.totalOutputTokens}`
          ].join("\n")
        }

      case "agents":
        return {
          kind: "output",
          text: [
            "Built-in subagent profiles (via the `agent` tool, parallelizable):",
            "  explore  Read-only codebase researcher (`read`, `list`, `glob`, `grep`, `env_info`)",
            "  plan     Read-only architecture & implementation planner",
            "  general  Autonomous worker with full read/write/shell workspace tools",
            "",
            "Ask Psionic Code to delegate research, planning, or parallel subtasks to subagents."
          ].join("\n")
        }

      case "help":
        return {
          kind: "output",
          text: [
            "Available commands:",
            "  /login [email|key] Log in to OpenAgents Cloud (unlocks all remote models)",
            "  /logout            Log out of OpenAgents Cloud",
            "  /whoami            Show logged-in OpenAgents account and credits",
            "  /mode [mode]       Switch between auto, cloud, and local modes",
            "  /model [id|#]      List or switch across Cloud and Local Psionic models",
            "  /tools             List active workspace tools (read, write, edit, bash, agent)",
            "  /agents            List built-in subagent profiles (explore, plan, general)",
            "  /log               Show path to this session's JSONL transcript",
            "  /status            Show active mode, account, provider, and endpoint",
            "  /usage             Show session token counts",
            "  /clear             Clear conversation history",
            "  /exit              Quit Psionic Code"
          ].join("\n")
        }

      default:
        return {
          kind: "output",
          text: `Unknown command '/${parsed.name}'. Type /help for available commands.`
        }
    }
  }

  streamTurn(
    userPrompt: string,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    } = {}
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const wireTools = toWireToolDefinitions(this.tools)
    const toolMap = new Map(this.tools.map((t) => [t.name, t]))
    const toolContext: ToolExecutionContext = {
      cwd: this.cwd,
      sessionId: this.transcript?.sessionId ?? "psionic-session",
      agentId: "psionic-main",
      model: this.endpoint.model,
      modelLabel: this.getActiveModelLabel(),
      provider: this.endpoint.provider,
      mode: this.mode,
      endpointBaseUrl: this.endpoint.baseUrl
    }

    return this.streamMultiStepTurn(userPrompt, wireTools, toolMap, toolContext, options)
  }

  private streamMultiStepTurn(
    userPrompt: string,
    wireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>,
    toolMap: ReadonlyMap<string, WorkspaceTool>,
    toolContext: ToolExecutionContext,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    }
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const turnNumber = this.turns + 1
    this.transcript?.recordUserPrompt(turnNumber, userPrompt)

    const turnMessages: Array<ChatMessage> = [
      { role: "system", content: this.getSystemPrompt() },
      ...this.history,
      { role: "user", content: userPrompt }
    ]
    const newHistoryEntries: Array<ChatMessage> = [{ role: "user", content: userPrompt }]
    const executedCalls = new Set<string>()
    const zeroMatchQueries = new Map<string, number>()
    const exhaustiveUnfilteredGreps = new Map<string, string>()

    let totalInput = 0
    let totalOutput = 0
    let sawUsage = false
    let latestMetrics: ChatTurnMetrics | undefined
    let lastNonEmptyText = ""

    const runRound = (
      round: number,
      forceNoTools: boolean
    ): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
      let roundDone:
        | {
            readonly text: string
            readonly reasoning: string
            readonly toolCalls: ReadonlyArray<ChatToolCall>
            readonly usage?: ChatUsage | undefined
            readonly metrics?: ChatTurnMetrics | undefined
          }
        | undefined

      // Keep the identical `tools` array on forced synthesis rounds and pass `toolChoice: "none"`
      // so local Psionic `--auto-prefix-cache` preserves 100% of the KV prefix instead of cold-prefilling!
      const modelStream = streamChatTurn(this.endpoint, turnMessages, {
        tools: wireTools,
        toolChoice: forceNoTools ? "none" : undefined,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      }).pipe(
        Stream.filter((event) => {
          if (ChatTurnEvent.guards.Done(event)) {
            roundDone = {
              text: event.text,
              reasoning: event.reasoning,
              toolCalls: forceNoTools ? [] : (event.toolCalls ?? []),
              usage: event.usage,
              metrics: event.metrics
            }
            return false
          }
          return true
        })
      )

      const afterModel: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.suspend(() => {
        const done = roundDone
        if (!done) {
          return Stream.empty
        }
        if (done.text.trim().length > 0) {
          lastNonEmptyText = done.text
        }
        if (done.usage) {
          sawUsage = true
          totalInput += done.usage.inputTokens
          totalOutput += done.usage.outputTokens
        }
        if (done.metrics) {
          latestMetrics = done.metrics
        }

        if (done.toolCalls.length === 0 || forceNoTools) {
          const finalText = done.text.trim().length > 0 ? done.text : lastNonEmptyText
          const assistantEntry: ChatMessage = { role: "assistant", content: finalText }
          newHistoryEntries.push(assistantEntry)
          this.history.push(...newHistoryEntries)
          this.turns += 1
          if (sawUsage) {
            this.totalInputTokens += totalInput
            this.totalOutputTokens += totalOutput
          }
          interface FinalDoneFields {
            text: string
            reasoning: string
            usage?: ChatUsage
            metrics?: ChatTurnMetrics
          }
          const finalDone: FinalDoneFields = {
            text: finalText,
            reasoning: done.reasoning
          }
          if (sawUsage) {
            finalDone.usage = { inputTokens: totalInput, outputTokens: totalOutput }
          }
          if (latestMetrics) {
            finalDone.metrics = latestMetrics
          }
          this.transcript?.recordAssistantTurn({
            turn: turnNumber,
            text: finalText,
            reasoning: done.reasoning,
            rounds: round + 1,
            forcedSynthesis: forceNoTools,
            usage: finalDone.usage,
            metrics: finalDone.metrics
          })
          return Stream.make(ChatTurnEvent.cases.Done.make(finalDone))
        }

        const assistantWithCalls: ChatMessage = {
          role: "assistant",
          content: done.text,
          toolCalls: done.toolCalls
        }
        turnMessages.push(assistantWithCalls)
        newHistoryEntries.push(assistantWithCalls)

        const startEvents: ReadonlyArray<ChatTurnEvent> = done.toolCalls.map((call) => {
          const tool = toolMap.get(call.name)
          const summary = tool ? tool.summarizeArgs(call.arguments) : ""
          return ChatTurnEvent.cases.ToolCallStart.make({
            id: call.id,
            name: call.name,
            summary
          })
        })

        const allConcurrencySafe = done.toolCalls.every((call) => {
          const tool = toolMap.get(call.name)
          return tool ? tool.isConcurrencySafe() : false
        })

        let nextForceNoTools = round + 1 >= this.maxToolRounds
        const transcript = this.transcript

        const toolExecutionStream: Stream.Stream<ChatTurnEvent, ChatProviderError> =
          Stream.callback<ChatTurnEvent, ChatProviderError>((queue) =>
            Effect.forkScoped(
              Effect.gen(function* () {
                for (const startEvent of startEvents) {
                  Queue.offerUnsafe(queue, startEvent)
                }

                const results = yield* Effect.forEach(
                  done.toolCalls,
                  (call) =>
                    Effect.gen(function* () {
                      const started = Date.now()
                      const tool = toolMap.get(call.name)
                      const summary = tool ? tool.summarizeArgs(call.arguments) : ""
                      const dedupeKey = `${call.name}:${canonicalizeToolArgs(call.name, call.arguments)}`
                      const grepMeta =
                        call.name === "grep" ? parseGrepMeta(call.arguments) : undefined

                      if (executedCalls.has(dedupeKey)) {
                        const durationMs = Date.now() - started
                        const event = ChatTurnEvent.cases.ToolCallResult.make({
                          id: call.id,
                          name: call.name,
                          summary,
                          preview: "duplicate skipped",
                          ok: false,
                          durationMs
                        })
                        Queue.offerUnsafe(queue, event)
                        return {
                          call,
                          summary,
                          deduped: true,
                          mutated: false,
                          ok: false,
                          preview: "duplicate skipped",
                          durationMs,
                          content:
                            `Duplicate tool call skipped: ${call.name}(${summary}) already ran earlier in this turn with unchanged workspace state. ` +
                            "Do not repeat identical calls — use the previous result or give your final answer now."
                        }
                      }

                      // If an unfiltered grep(pattern) already exhaustively returned all matches (< max limit),
                      // any narrower extension/path-filtered grep for the same query is strictly redundant.
                      if (grepMeta && !grepMeta.isUnfiltered) {
                        const priorSummary = exhaustiveUnfilteredGreps.get(grepMeta.query)
                        if (priorSummary !== undefined) {
                          const durationMs = Date.now() - started
                          const event = ChatTurnEvent.cases.ToolCallResult.make({
                            id: call.id,
                            name: call.name,
                            summary,
                            preview: "already searched all files",
                            ok: false,
                            durationMs
                          })
                          Queue.offerUnsafe(queue, event)
                          return {
                            call,
                            summary,
                            deduped: true,
                            mutated: false,
                            ok: false,
                            preview: "already searched all files",
                            durationMs,
                            content:
                              `Skipped redundant filtered search: an unfiltered grep("${grepMeta.query}") already searched ALL files in ${toolContext.cwd} (${priorSummary}). ` +
                              "Do not sweep individual file extensions — synthesize your answer from the unfiltered results (or report that it is absent from this checkout)."
                          }
                        }
                      }

                      executedCalls.add(dedupeKey)

                      if (!tool) {
                        const msg = `Unknown tool '${call.name}'.`
                        const durationMs = Date.now() - started
                        const event = ChatTurnEvent.cases.ToolCallResult.make({
                          id: call.id,
                          name: call.name,
                          summary,
                          preview: "unknown tool",
                          ok: false,
                          durationMs
                        })
                        Queue.offerUnsafe(queue, event)
                        return {
                          call,
                          summary,
                          deduped: false,
                          mutated: false,
                          ok: false,
                          preview: "unknown tool",
                          durationMs,
                          content: msg
                        }
                      }

                      const output = isSubagentTool(tool)
                        ? yield* tool.executeWithHooks(call.arguments, toolContext, {
                            signal: options.signal,
                            fetchImpl: options.fetchImpl,
                            onProgress: (detail) => {
                              Queue.offerUnsafe(
                                queue,
                                ChatTurnEvent.cases.ToolCallProgress.make({
                                  id: call.id,
                                  name: call.name,
                                  detail
                                })
                              )
                            }
                          })
                        : yield* tool.executeRaw(call.arguments, toolContext)

                      const durationMs = Date.now() - started
                      let content = output.content

                      // Reset read/search deduplication caches after any workspace mutation (write/edit/mutating bash/subagent)
                      if (output.mutated) {
                        executedCalls.clear()
                        zeroMatchQueries.clear()
                        exhaustiveUnfilteredGreps.clear()
                      }

                      if (grepMeta) {
                        if (grepMeta.isUnfiltered && output.ok) {
                          const matchCount = Number.parseInt(output.preview, 10)
                          if (Number.isFinite(matchCount) && matchCount < 20) {
                            exhaustiveUnfilteredGreps.set(grepMeta.query, output.preview)
                          }
                        }
                        if (output.preview === "0 matches") {
                          const count = (zeroMatchQueries.get(grepMeta.query) ?? 0) + 1
                          zeroMatchQueries.set(grepMeta.query, count)
                          if (count >= ZERO_MATCH_WARN_THRESHOLD) {
                            content +=
                              `\nNote: '${grepMeta.query}' returned 0 matches across ${count} searches in ${toolContext.cwd}. ` +
                              "Stop repeating this search and report what you found (or that it is absent from this checkout)."
                          }
                        }
                      }

                      const event = ChatTurnEvent.cases.ToolCallResult.make({
                        id: call.id,
                        name: call.name,
                        summary,
                        preview: output.preview,
                        ok: output.ok,
                        durationMs,
                        mutated: output.mutated === true
                      })
                      Queue.offerUnsafe(queue, event)

                      return {
                        call,
                        summary,
                        deduped: false,
                        mutated: output.mutated === true,
                        ok: output.ok,
                        preview: output.preview,
                        durationMs,
                        content
                      }
                    }),
                  { concurrency: allConcurrencySafe ? "unbounded" : 1 }
                )

                const allDeduped = results.length > 0 && results.every((r) => r.deduped)
                if (allDeduped) {
                  nextForceNoTools = true
                }
                for (const r of results) {
                  transcript?.recordToolCall({
                    turn: turnNumber,
                    round: round + 1,
                    id: r.call.id,
                    name: r.call.name,
                    arguments: r.call.arguments,
                    summary: r.summary,
                    deduped: r.deduped,
                    ok: r.ok,
                    preview: r.preview,
                    durationMs: r.durationMs
                  })
                  const toolMsg: ChatMessage = {
                    role: "tool",
                    content: r.content,
                    toolCallId: r.call.id,
                    toolName: r.call.name
                  }
                  turnMessages.push(toolMsg)
                  newHistoryEntries.push(toolMsg)
                }
                if (nextForceNoTools) {
                  turnMessages.push({
                    role: "user",
                    content:
                      "Tool budget reached for this turn. Using only the evidence gathered above, write your concise final answer now without calling more tools."
                  })
                }
                Queue.endUnsafe(queue)
              })
            )
          )

        return Stream.concat(
          toolExecutionStream,
          Stream.suspend(() => runRound(round + 1, nextForceNoTools))
        )
      })

      return Stream.concat(modelStream, afterModel)
    }

    return runRound(0, false).pipe(
      Stream.tapError((error) =>
        Effect.sync(() => {
          this.transcript?.recordError(turnNumber, error.message)
        })
      )
    )
  }
}
