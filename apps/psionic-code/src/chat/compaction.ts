/**
 * Layer 2 — Context compaction pipeline (`/compact`, Coder Book ch007 & OpenCode parity).
 *
 * Estimates conversation token footprint and condenses long multi-turn histories into a
 * structured summary preserving active goals, files touched, key decisions, and open items.
 */
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { ChatTurnEvent, streamChatTurn, type ChatEndpoint, type ChatMessage } from "./provider.ts"

export interface CompactionResult {
  readonly compactedMessages: ReadonlyArray<ChatMessage>
  readonly summary: string
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly usedModel: boolean
}

export function estimateMessageTokens(message: ChatMessage): number {
  let chars = message.content.length + 16
  if (message.toolCalls) {
    for (const call of message.toolCalls) {
      chars += call.name.length + call.arguments.length + 24
    }
  }
  return Math.max(4, Math.ceil(chars / 4))
}

export function estimateHistoryTokens(messages: ReadonlyArray<ChatMessage>): number {
  let total = 0
  for (const msg of messages) {
    total += estimateMessageTokens(msg)
  }
  return total
}

function buildExtractiveFallbackSummary(
  history: ReadonlyArray<ChatMessage>,
  focus?: string
): string {
  const userPrompts: Array<string> = []
  const toolNotes: Array<string> = []
  let lastAssistant = ""

  for (const msg of history) {
    if (msg.role === "user" && msg.content.trim().length > 0) {
      userPrompts.push(msg.content.trim().slice(0, 180))
    } else if (msg.role === "assistant") {
      if (msg.content.trim().length > 0) {
        lastAssistant = msg.content.trim().slice(0, 500)
      }
      if (msg.toolCalls) {
        for (const call of msg.toolCalls) {
          toolNotes.push(`${call.name}(${call.arguments.slice(0, 80)})`)
        }
      }
    }
  }

  const lines: Array<string> = ["Compacted session summary:"]
  if (focus && focus.trim().length > 0) {
    lines.push(`Focus: ${focus.trim()}`)
  }
  if (userPrompts.length > 0) {
    lines.push("User requests:")
    for (const p of userPrompts.slice(-6)) {
      lines.push(`- ${p.replace(/\s+/g, " ")}`)
    }
  }
  if (toolNotes.length > 0) {
    lines.push(`Recent tool calls: ${toolNotes.slice(-8).join(", ")}`)
  }
  if (lastAssistant.length > 0) {
    lines.push(`Latest assistant state:\n${lastAssistant}`)
  }
  return lines.join("\n")
}

function serializeHistoryForCompaction(history: ReadonlyArray<ChatMessage>): string {
  const parts: Array<string> = []
  for (const msg of history) {
    if (msg.role === "user") {
      parts.push(`[USER]\n${msg.content.slice(0, 1500)}`)
    } else if (msg.role === "assistant") {
      const calls =
        msg.toolCalls && msg.toolCalls.length > 0
          ? `\nTools: ${msg.toolCalls.map((c) => `${c.name}(${c.arguments.slice(0, 120)})`).join(", ")}`
          : ""
      parts.push(`[ASSISTANT]\n${msg.content.slice(0, 1500)}${calls}`)
    } else if (msg.role === "tool") {
      parts.push(`[TOOL:${msg.toolName ?? "tool"}]\n${msg.content.slice(0, 600)}`)
    }
  }
  const joined = parts.join("\n\n")
  if (joined.length <= 24_000) return joined
  return `${joined.slice(0, 6_000)}\n\n…[earlier middle omitted]…\n\n${joined.slice(-16_000)}`
}

export function compactConversationHistory(
  endpoint: ChatEndpoint,
  history: ReadonlyArray<ChatMessage>,
  options: {
    readonly focus?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<CompactionResult> {
  return Effect.gen(function* () {
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)

    if (beforeMessages === 0) {
      return {
        compactedMessages: [],
        summary: "Nothing to compact — conversation history is empty.",
        beforeMessages: 0,
        afterMessages: 0,
        beforeTokens: 0,
        afterTokens: 0,
        usedModel: false
      }
    }

    const focusLine =
      options.focus && options.focus.trim().length > 0
        ? `\nPay special attention to: ${options.focus.trim()}`
        : ""

    const compactionMessages: ReadonlyArray<ChatMessage> = [
      {
        role: "system",
        content:
          "You condense coding-agent conversation transcripts into crisp, high-signal continuation summaries. Preserve exact file paths, symbol names, edits made, commands run, test results, user preferences, and remaining open tasks. Never invent facts."
      },
      {
        role: "user",
        content:
          `Summarize the following conversation for seamless continuation in under 350 words using concise bullet sections (Goal, Files & Changes, Decisions & Facts, Open Next Steps).${focusLine}\n\n` +
          serializeHistoryForCompaction(history)
      }
    ]

    let modelSummary = ""
    const modelAttempt = yield* streamChatTurn(endpoint, compactionMessages, {
      toolChoice: "none",
      signal: options.signal,
      fetchImpl: options.fetchImpl
    }).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (ChatTurnEvent.guards.Done(event)) {
            modelSummary = event.text.trim()
          }
        })
      ),
      Effect.isSuccess
    )

    const usedModel = modelAttempt && modelSummary.length > 0
    const summary = usedModel
      ? modelSummary
      : buildExtractiveFallbackSummary(history, options.focus)

    const compactedMessages: ReadonlyArray<ChatMessage> = [
      {
        role: "user",
        content: `<compacted_context>\n${summary}\n</compacted_context>`
      },
      {
        role: "assistant",
        content: "Context compacted. Continuing with the preserved state above."
      }
    ]

    const afterTokens = estimateHistoryTokens(compactedMessages)
    return {
      compactedMessages,
      summary,
      beforeMessages,
      afterMessages: compactedMessages.length,
      beforeTokens,
      afterTokens,
      usedModel
    }
  })
}
