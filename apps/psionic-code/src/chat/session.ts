/**
 * Layer 2 — In-memory chat session state and slash-command controller.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { parseSlashCommand } from "../contracts/command.ts"
import {
  ChatTurnEvent,
  DEFAULT_SYSTEM_PROMPT,
  type ChatEndpoint,
  type ChatMessage,
  type ChatProviderError,
  type ChatUsage,
  streamChatTurn
} from "./provider.ts"

export interface ChatSessionStats {
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}

export type SlashActionResult =
  | { readonly kind: "output"; readonly text: string }
  | { readonly kind: "clear"; readonly text: string }
  | { readonly kind: "exit" }
  | { readonly kind: "prompt"; readonly prompt: string }

export class ChatSession {
  private endpoint: ChatEndpoint
  private readonly systemPrompt: string
  private history: Array<ChatMessage> = []
  private turns = 0
  private totalInputTokens = 0
  private totalOutputTokens = 0

  constructor(endpoint: ChatEndpoint, systemPrompt: string = DEFAULT_SYSTEM_PROMPT) {
    this.endpoint = endpoint
    this.systemPrompt = systemPrompt
  }

  getEndpoint(): ChatEndpoint {
    return this.endpoint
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

      case "model": {
        if (parsed.args.length === 0) {
          return {
            kind: "output",
            text: `Active model: ${this.endpoint.model} (${this.endpoint.provider} · ${this.endpoint.baseUrl})\nUsage: /model <model-id>`
          }
        }
        this.setModel(parsed.args)
        return {
          kind: "output",
          text: `Switched active model to ${this.endpoint.model}.`
        }
      }

      case "status":
        return {
          kind: "output",
          text: [
            `Provider: ${this.endpoint.provider} (${this.endpoint.protocol})`,
            `Endpoint: ${this.endpoint.baseUrl}`,
            `Model:    ${this.endpoint.model}`,
            `Messages: ${this.history.length}`
          ].join("\n")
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
            "  /help              Show commands and shortcuts",
            "  /model [id]        Show or switch active model",
            "  /status            Show active provider and endpoint",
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
    const messages: ReadonlyArray<ChatMessage> = [
      { role: "system", content: this.systemPrompt },
      ...this.history,
      { role: "user", content: userPrompt }
    ]

    return streamChatTurn(this.endpoint, messages, options).pipe(
      Stream.tap((event) =>
        Effect.sync(() => {
          if (!ChatTurnEvent.guards.Done(event)) return
          this.history.push({ role: "user", content: userPrompt })
          this.history.push({ role: "assistant", content: event.text })
          this.turns += 1
          const usage: ChatUsage | undefined = event.usage
          if (usage) {
            this.totalInputTokens += usage.inputTokens
            this.totalOutputTokens += usage.outputTokens
          }
        })
      )
    )
  }
}
