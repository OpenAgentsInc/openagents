/**
 * Layer 1 — Prompt-Cache Prefix Break Forensics for Psionic Code.
 *
 * Hashes the full wire system prompt (both static and dynamic segments as sent on the wire),
 * canonicalized wire tool list, active model ID, and message prefix across consecutive turns
 * to detect and attribute prompt-cache misses (`system_prompt_changed`, `tools_changed`,
 * `model_changed`, `message_prefix_edited`, `cold_start`, `cache_hit`).
 */
import crypto from "node:crypto"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  stripSystemPromptDynamicBoundary
} from "../chat/provider.ts"

export type CacheAttributionReason =
  | "cold_start"
  | "cache_hit"
  | "system_prompt_changed"
  | "tools_changed"
  | "model_changed"
  | "message_prefix_edited"

export interface CacheForensicsMessageLike {
  readonly role: string
  readonly content: unknown
  readonly toolCalls?: unknown
  readonly toolCallId?: string | undefined
}

export interface CacheForensicsTurnInput {
  readonly model: string
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<unknown>
  readonly messages: ReadonlyArray<CacheForensicsMessageLike>
  readonly usage?:
    | {
        readonly inputTokens: number
        readonly cachedInputTokens?: number | undefined
      }
    | undefined
}

export interface CacheForensicsHashes {
  readonly model: string
  readonly systemPrompt: string
  readonly staticSystemPrompt?: string | undefined
  readonly tools: string
  readonly messagePrefix: string
}

export interface CacheForensicsRecord {
  readonly turnIndex: number
  readonly reason: CacheAttributionReason
  readonly reasons: ReadonlyArray<CacheAttributionReason>
  readonly cacheHit: boolean
  readonly hashes: CacheForensicsHashes
  readonly prefixLengthCompared: number
  readonly inputTokens?: number | undefined
  readonly cachedInputTokens?: number | undefined
}

export interface CacheForensicsSummary {
  readonly totalTurns: number
  readonly warmTurns: number
  readonly cacheHits: number
  readonly cacheMisses: number
  /** Prompt-cache hit rate across warm turns (`cacheHits / warmTurns`), or `0` before turn 2. */
  readonly hitRate: number
  /** Overall hit rate across all turns (`cacheHits / totalTurns`). */
  readonly overallHitRate: number
  readonly breakdownByReason: Readonly<Record<CacheAttributionReason, number>>
  readonly lastTurn?: CacheForensicsRecord | undefined
}

function sha256Short(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16)
}

function stableStringify(value: unknown): string {
  if (value === undefined) {
    return "null"
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: Array<string> = []
  for (const k of keys) {
    const v = obj[k]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(k)}:${stableStringify(v)}`)
  }
  return `{${parts.join(",")}}`
}

export function extractStaticSystemPromptPrefix(systemPrompt: string): string {
  const boundaryIdx = systemPrompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
  if (boundaryIdx === -1) return systemPrompt
  return systemPrompt.slice(0, boundaryIdx)
}

export function normalizeWireSystemPromptForHash(systemPrompt: string): string {
  return stripSystemPromptDynamicBoundary(systemPrompt)
}

export function canonicalizeWireToolsForHash(tools: ReadonlyArray<unknown>): string {
  return stableStringify(tools)
}

function hashMessage(msg: CacheForensicsMessageLike): string {
  return sha256Short(
    stableStringify({
      role: msg.role,
      content: msg.content,
      ...(msg.toolCalls !== undefined ? { toolCalls: msg.toolCalls } : {}),
      ...(msg.toolCallId !== undefined ? { toolCallId: msg.toolCallId } : {})
    })
  )
}

interface PreviousTurnSnapshot {
  readonly model: string
  readonly modelHash: string
  readonly systemPromptHash: string
  readonly toolsHash: string
  readonly messageHashes: ReadonlyArray<string>
}

export class PromptCacheTracker {
  private prev: PreviousTurnSnapshot | undefined
  private readonly history: Array<CacheForensicsRecord> = []

  recordTurn(input: CacheForensicsTurnInput): CacheForensicsRecord {
    const turnIndex = this.history.length + 1
    const model = input.model.trim()
    const modelHash = sha256Short(model)
    const wireSystemPrompt = normalizeWireSystemPromptForHash(input.systemPrompt)
    const staticSystemPromptHash = sha256Short(extractStaticSystemPromptPrefix(input.systemPrompt))
    const systemPromptHash = sha256Short(wireSystemPrompt)
    const toolsHash = sha256Short(canonicalizeWireToolsForHash(input.tools))

    // Exclude system messages from the conversation message prefix array because
    // system prompt changes are attributed separately via `system_prompt_changed`.
    const conversationMessages = input.messages.filter((m) => m.role !== "system")
    const messageHashes = conversationMessages.map(hashMessage)
    const messagePrefixHash = sha256Short(messageHashes.join("|"))

    const hashes: CacheForensicsHashes = {
      model: modelHash,
      systemPrompt: systemPromptHash,
      staticSystemPrompt: staticSystemPromptHash,
      tools: toolsHash,
      messagePrefix: messagePrefixHash
    }

    let reasons: Array<CacheAttributionReason>
    let prefixLengthCompared = 0

    if (!this.prev) {
      reasons = ["cold_start"]
    } else {
      reasons = []
      if (model !== this.prev.model) {
        reasons.push("model_changed")
      }
      if (systemPromptHash !== this.prev.systemPromptHash) {
        reasons.push("system_prompt_changed")
      }
      if (toolsHash !== this.prev.toolsHash) {
        reasons.push("tools_changed")
      }

      const prevMsgs = this.prev.messageHashes
      prefixLengthCompared = prevMsgs.length
      if (prevMsgs.length > 0) {
        let prefixBroken = messageHashes.length < prevMsgs.length
        if (!prefixBroken) {
          for (let i = 0; i < prevMsgs.length; i += 1) {
            if (messageHashes[i] !== prevMsgs[i]) {
              prefixBroken = true
              break
            }
          }
        }
        if (prefixBroken) {
          reasons.push("message_prefix_edited")
        }
      }

      if (reasons.length === 0) {
        reasons.push("cache_hit")
      }
    }

    const primaryReason = reasons[0]!
    const cacheHit = primaryReason === "cache_hit"

    const record: CacheForensicsRecord = {
      turnIndex,
      reason: primaryReason,
      reasons,
      cacheHit,
      hashes,
      prefixLengthCompared,
      ...(input.usage?.inputTokens !== undefined ? { inputTokens: input.usage.inputTokens } : {}),
      ...(input.usage?.cachedInputTokens !== undefined
        ? { cachedInputTokens: input.usage.cachedInputTokens }
        : {})
    }

    this.history.push(record)
    this.prev = {
      model,
      modelHash,
      systemPromptHash,
      toolsHash,
      messageHashes
    }

    return record
  }

  getHistory(): ReadonlyArray<CacheForensicsRecord> {
    return [...this.history]
  }

  getSummary(): CacheForensicsSummary {
    const breakdown: Record<CacheAttributionReason, number> = {
      cold_start: 0,
      cache_hit: 0,
      system_prompt_changed: 0,
      tools_changed: 0,
      model_changed: 0,
      message_prefix_edited: 0
    }
    let cacheHits = 0
    let warmMisses = 0

    for (const rec of this.history) {
      breakdown[rec.reason] += 1
      if (rec.cacheHit) {
        cacheHits += 1
      } else if (rec.reason !== "cold_start") {
        warmMisses += 1
      }
    }

    const totalTurns = this.history.length
    const warmTurns = Math.max(0, totalTurns - (breakdown.cold_start > 0 ? 1 : 0))
    const hitRate = warmTurns > 0 ? cacheHits / warmTurns : 0
    const overallHitRate = totalTurns > 0 ? cacheHits / totalTurns : 0

    return {
      totalTurns,
      warmTurns,
      cacheHits,
      cacheMisses: warmMisses,
      hitRate,
      overallHitRate,
      breakdownByReason: breakdown,
      ...(this.history.length > 0 ? { lastTurn: this.history[this.history.length - 1] } : {})
    }
  }

  formatSummary(): string {
    const summary = this.getSummary()
    if (summary.totalTurns === 0) {
      return "Prompt cache:    no turns recorded yet"
    }
    const pct = `${(summary.hitRate * 100).toFixed(0)}%`
    const lastReason = summary.lastTurn?.reason ?? "cold_start"
    const missReasons = (
      [
        "model_changed",
        "system_prompt_changed",
        "tools_changed",
        "message_prefix_edited"
      ] as const
    )
      .filter((r) => summary.breakdownByReason[r] > 0)
      .map((r) => `${r}=${summary.breakdownByReason[r]}`)
    const missDetail = missReasons.length > 0 ? ` · breaks: ${missReasons.join(", ")}` : ""
    return `Prompt cache:    ${summary.cacheHits}/${summary.warmTurns} warm hits (${pct}) · last=${lastReason}${missDetail}`
  }

  reset(): void {
    this.prev = undefined
    this.history.length = 0
  }
}
