/**
 * Layer 2 — In-memory chat session state and Cloud + Local slash-command controller.
 */
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Stream from "effect/Stream"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { parseSlashCommand } from "../contracts/command.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import {
  createDefaultReadOnlyTools,
  toWireToolDefinitions,
  type RegisteredReadOnlyTool
} from "../tools/readOnlyTools.ts"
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

const MAX_TOOL_ROUNDS = 8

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

export class ChatSession {
  private endpoint: ChatEndpoint
  private readonly systemPrompt: string
  private catalog: ReadonlyArray<AvailableModelOption>
  private mode: ExecutionMode
  private cloudAuth: OpenAgentsStoredAuth | undefined
  private readonly tools: ReadonlyArray<RegisteredReadOnlyTool>
  private readonly cwd: string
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
    tools: ReadonlyArray<RegisteredReadOnlyTool> = createDefaultReadOnlyTools(),
    cwd: string = process.cwd()
  ) {
    this.endpoint = endpoint
    this.cwd = cwd
    this.systemPrompt = systemPrompt ?? buildDefaultSystemPrompt(cwd)
    this.catalog = catalog
    this.mode = mode
    this.cloudAuth = cloudAuth
    this.tools = tools
  }

  getTools(): ReadonlyArray<RegisteredReadOnlyTool> {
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
        const rows = this.tools.map((t) => `  • ${t.name} (read-only) — ${t.description}`)
        return {
          kind: "output",
          text: [`Workspace tools (${this.cwd}):`, ...rows].join("\n")
        }
      }

      case "status": {
        const accountLine = this.cloudAuth
          ? `${this.cloudAuth.email || this.cloudAuth.label} (${this.cloudAuth.origin})`
          : "not logged in (/login)"
        return {
          kind: "output",
          text: [
            `Mode:     ${this.mode}`,
            `Account:  ${accountLine}`,
            `Provider: ${this.endpoint.provider} (${this.endpoint.protocol})`,
            `Endpoint: ${this.endpoint.baseUrl}`,
            `Model:    ${this.endpoint.model}`,
            `Catalog:  ${this.catalog.length} chat model(s) (/model)`,
            `Messages: ${this.history.length}`
          ].join("\n")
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
            "  /tools             List active read-only workspace tools",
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
      sessionId: "psionic-session",
      agentId: "psionic-main"
    }

    return this.streamMultiStepTurn(userPrompt, wireTools, toolMap, toolContext, options)
  }

  private streamMultiStepTurn(
    userPrompt: string,
    wireTools: ReadonlyArray<ReturnType<typeof toWireToolDefinitions>[number]>,
    toolMap: ReadonlyMap<string, RegisteredReadOnlyTool>,
    toolContext: ToolExecutionContext,
    options: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
    }
  ): Stream.Stream<ChatTurnEvent, ChatProviderError> {
    const turnMessages: Array<ChatMessage> = [
      { role: "system", content: this.systemPrompt },
      ...this.history,
      { role: "user", content: userPrompt }
    ]
    const newHistoryEntries: Array<ChatMessage> = [{ role: "user", content: userPrompt }]

    let totalInput = 0
    let totalOutput = 0
    let sawUsage = false
    let latestMetrics: ChatTurnMetrics | undefined

    const runRound = (round: number): Stream.Stream<ChatTurnEvent, ChatProviderError> => {
      let roundDone:
        | {
            readonly text: string
            readonly reasoning: string
            readonly toolCalls: ReadonlyArray<ChatToolCall>
            readonly usage?: ChatUsage | undefined
            readonly metrics?: ChatTurnMetrics | undefined
          }
        | undefined

      const modelStream = streamChatTurn(this.endpoint, turnMessages, {
        tools: wireTools,
        signal: options.signal,
        fetchImpl: options.fetchImpl
      }).pipe(
        Stream.filter((event) => {
          if (ChatTurnEvent.guards.Done(event)) {
            roundDone = {
              text: event.text,
              reasoning: event.reasoning,
              toolCalls: event.toolCalls ?? [],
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
        if (done.usage) {
          sawUsage = true
          totalInput += done.usage.inputTokens
          totalOutput += done.usage.outputTokens
        }
        if (done.metrics) {
          latestMetrics = done.metrics
        }

        if (done.toolCalls.length === 0 || round + 1 >= MAX_TOOL_ROUNDS) {
          const assistantEntry: ChatMessage = { role: "assistant", content: done.text }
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
            text: done.text,
            reasoning: done.reasoning
          }
          if (sawUsage) {
            finalDone.usage = { inputTokens: totalInput, outputTokens: totalOutput }
          }
          if (latestMetrics) {
            finalDone.metrics = latestMetrics
          }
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

        const executeTools = Effect.forEach(
          done.toolCalls,
          (call) =>
            Effect.gen(function* () {
              const started = Date.now()
              const tool = toolMap.get(call.name)
              const summary = tool ? tool.summarizeArgs(call.arguments) : ""
              if (!tool) {
                const msg = `Unknown tool '${call.name}'.`
                return {
                  call,
                  content: msg,
                  event: ChatTurnEvent.cases.ToolCallResult.make({
                    id: call.id,
                    name: call.name,
                    summary,
                    preview: "unknown tool",
                    ok: false,
                    durationMs: Date.now() - started
                  })
                }
              }
              const output = yield* tool.executeRaw(call.arguments, toolContext)
              return {
                call,
                content: output.content,
                event: ChatTurnEvent.cases.ToolCallResult.make({
                  id: call.id,
                  name: call.name,
                  summary,
                  preview: output.preview,
                  ok: output.ok,
                  durationMs: Date.now() - started
                })
              }
            }),
          { concurrency: "unbounded" }
        )

        const toolResultStream: Stream.Stream<ChatTurnEvent, ChatProviderError> = Stream.unwrap(
          executeTools.pipe(
            Effect.map((results) => {
              for (const r of results) {
                const toolMsg: ChatMessage = {
                  role: "tool",
                  content: r.content,
                  toolCallId: r.call.id,
                  toolName: r.call.name
                }
                turnMessages.push(toolMsg)
                newHistoryEntries.push(toolMsg)
              }
              return Stream.fromIterable(results.map((r) => r.event))
            })
          )
        )

        return Stream.concat(
          Stream.fromIterable(startEvents),
          Stream.concat(
            toolResultStream,
            Stream.suspend(() => runRound(round + 1))
          )
        )
      })

      return Stream.concat(modelStream, afterModel)
    }

    return runRound(0)
  }
}
