import { ConvexClient } from "convex/browser"
import { makeFunctionReference } from "convex/server"
import type { ActivityItem } from "../../shared/wire.ts"
import {
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  decodeAttachmentsToolArgs,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  type ImageAttachment
} from "../../shared/wire.ts"

export const DEFAULT_CONVEX_URL = "https://convex.openagents.com"
const MAX_INLINE_TEXT_BYTES = 110 * 1024
const MAX_SYNC_EVENTS_TOTAL_BYTES = 512 * 1024
const MAX_SYNC_ACTIVITY_ITEMS = 250
const MAX_STREAM_DELTA_BYTES = 32 * 1024
const TOKEN_REFRESH_MARGIN_MS = 60_000
const DEFAULT_RETRY_DELAYS_MS: ReadonlyArray<number> = [300, 1000]
const LIST_EVENTS_PAGE_LIMIT = 500
const LIST_EVENTS_MAX_PAGES = 50
const REMOTE_ACTIVE_TURN_STALE_MS = 15 * 60_000
const FALLBACK_POLL_INTERVAL_MS = 5_000

const TURN_STATE_RUNNING = 1
const TURN_STATE_WAITING_APPROVAL = 2

export interface BareConvexSyncToken {
  readonly token: string
  readonly expiresAtMs: number
  readonly accountId: string
  readonly convexUrl: string
}

export interface BareSavedMessage {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
  readonly activity: ReadonlyArray<ActivityItem>
  readonly errorText: string
  readonly createdMs: number
  readonly streaming?: boolean | undefined
}

export interface ConvexTurnEventWire {
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly sequence?: number | undefined
  readonly kind?: string | undefined
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly diff?: string | undefined
  readonly failed?: boolean | undefined
  readonly stopReason?: string | undefined
  readonly createdMs?: number | undefined
}

export interface ConvexStreamDeltaWire {
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly deltaSeq?: number | undefined
  readonly kind?: string | undefined
  readonly text?: string | undefined
  readonly createdMs?: number | undefined
}

export interface ConvexLatestTurnWire {
  readonly turnId?: string | undefined
  readonly state?: number | undefined
  readonly createdMs?: number | undefined
  readonly updatedMs?: number | undefined
}

export interface ConvexConversationSummary {
  readonly externalId?: string | undefined
  readonly title?: string | undefined
  readonly workspace?: string | undefined
  readonly sourceDevice?: string | undefined
  readonly lastEventSeq?: number | undefined
  readonly updatedMs?: number | undefined
  readonly createdMs?: number | undefined
  readonly archived?: boolean | undefined
  readonly isSideChat?: boolean | undefined
  readonly deleting?: boolean | undefined
  readonly activeTurnId?: string | undefined
}

export interface ConvexSessionSnapshotWire {
  readonly conversation?: ConvexConversationSummary | null | undefined
  readonly events?: ReadonlyArray<ConvexTurnEventWire> | undefined
  readonly streamDeltas?: ReadonlyArray<ConvexStreamDeltaWire> | undefined
  readonly latestTurn?: ConvexLatestTurnWire | null | undefined
}

export interface BareConversationSummary {
  readonly id: string
  readonly title: string
  readonly workspace: string
  readonly sourceDevice: string
  readonly updatedMs: number
}

export interface BareConversationSnapshot {
  readonly conversationId: string
  readonly lastEventSeq: number
  readonly updatedMs: number
  readonly messages: ReadonlyArray<BareSavedMessage>
  readonly remoteStreaming: boolean
}

export interface BareLiveCreditStatus {
  readonly balanceUsdMicros: number
  readonly starterClaimed: boolean
  readonly starterClaimsUsed: number
  readonly starterClaimsCap: number
  readonly starterClaimsRemaining: number
  readonly starterCapReached: boolean
  readonly nearestExpiryMs: number | null
  readonly expired: boolean
  readonly githubLogin: string | null
}

interface ConvexCreditStatusWire {
  readonly accountId?: string
  readonly balanceUsdMicros?: number
  readonly starterClaimed?: boolean
  readonly starterClaimsUsed?: number
  readonly starterClaimsCap?: number
  readonly starterCapReached?: boolean
  readonly nearestExpiryMs?: number | null
  readonly starterGrant?: {
    readonly expired?: boolean
    readonly githubLogin?: string | null
  } | null
}

const LIST_CONVERSATIONS_QUERY = makeFunctionReference<
  "query",
  { readonly archived?: boolean; readonly limit?: number },
  ReadonlyArray<ConvexConversationSummary>
>("conversations:list")

const SESSION_SNAPSHOT_QUERY = makeFunctionReference<
  "query",
  { readonly conversationId: string },
  ConvexSessionSnapshotWire
>("snapshots:getSessionSnapshot")

const CREDIT_STATUS_QUERY = makeFunctionReference<
  "query",
  Record<string, never>,
  ConvexCreditStatusWire
>("accounts:getCreditStatus")

export const normalizeConvexCreditStatus = (raw: unknown): BareLiveCreditStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec["balanceUsdMicros"] !== "number" || !Number.isFinite(rec["balanceUsdMicros"])) {
    return null
  }
  const starterGrant =
    typeof rec["starterGrant"] === "object" &&
    rec["starterGrant"] !== null &&
    !Array.isArray(rec["starterGrant"])
      ? (rec["starterGrant"] as Record<string, unknown>)
      : null
  const starterClaimsCap =
    typeof rec["starterClaimsCap"] === "number" &&
    Number.isFinite(rec["starterClaimsCap"]) &&
    rec["starterClaimsCap"] > 0
      ? Math.trunc(rec["starterClaimsCap"])
      : 50
  const starterClaimsUsed =
    typeof rec["starterClaimsUsed"] === "number" && Number.isFinite(rec["starterClaimsUsed"])
      ? Math.max(0, Math.trunc(rec["starterClaimsUsed"]))
      : 0
  const starterClaimsRemaining = Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    rec["starterCapReached"] === true || starterClaimsUsed >= starterClaimsCap
  const githubLoginRaw =
    typeof starterGrant?.["githubLogin"] === "string" ? starterGrant["githubLogin"].trim() : ""
  return {
    balanceUsdMicros: Math.max(0, Math.trunc(rec["balanceUsdMicros"])),
    starterClaimed: rec["starterClaimed"] === true,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
    nearestExpiryMs:
      typeof rec["nearestExpiryMs"] === "number" && Number.isFinite(rec["nearestExpiryMs"])
        ? rec["nearestExpiryMs"]
        : null,
    expired: starterGrant?.["expired"] === true,
    githubLogin: githubLoginRaw.length > 0 ? githubLoginRaw : null
  }
}

export const normalizeConvexConversations = (
  raw: ReadonlyArray<ConvexConversationSummary>
): ReadonlyArray<BareConversationSummary> => {
  const byId = new Map<string, BareConversationSummary>()
  for (const item of raw) {
    if (item.archived === true || item.deleting === true || item.isSideChat === true) continue
    const id = typeof item.externalId === "string" ? item.externalId.trim() : ""
    if (id.length === 0) continue
    const seq = typeof item.lastEventSeq === "number" && Number.isFinite(item.lastEventSeq) ? item.lastEventSeq : 0
    if (seq <= 0) continue
    const updatedMs =
      typeof item.updatedMs === "number" && Number.isFinite(item.updatedMs) && item.updatedMs > 0
        ? item.updatedMs
        : typeof item.createdMs === "number" && Number.isFinite(item.createdMs) && item.createdMs > 0
          ? item.createdMs
          : 0
    const next: BareConversationSummary = {
      id,
      title: typeof item.title === "string" ? item.title.trim() : "",
      workspace: typeof item.workspace === "string" ? item.workspace.trim() : "",
      sourceDevice: typeof item.sourceDevice === "string" ? item.sourceDevice.trim() : "",
      updatedMs
    }
    const existing = byId.get(id)
    if (!existing || next.updatedMs >= existing.updatedMs) {
      byId.set(id, next)
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedMs - a.updatedMs)
}

const encoder = new TextEncoder()

const utf8ByteLength = (text: string): number =>
  text.length === 0 ? 0 : encoder.encode(text).byteLength

export const clipUtf8Bytes = (text: string, maxBytes = MAX_INLINE_TEXT_BYTES): string => {
  if (text.length === 0 || maxBytes <= 0) return ""
  if (encoder.encode(text).byteLength <= maxBytes) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (encoder.encode(text.slice(0, mid)).byteLength <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return text.slice(0, lo)
}

export const generateBareUuid = (): string => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID()
  }
  const hex = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0")
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-8${hex().slice(0, 3)}-${hex()}${hex().slice(0, 4)}`
}

export const detectBareSourceDevice = (): string => {
  if (typeof document !== "undefined") {
    const os = document.documentElement?.getAttribute("data-desktop-os")
    if (os === "macos" || os === "linux" || os === "windows" || os === "ios" || os === "android") {
      return `desktop-${os}`
    }
  }
  return "desktop"
}

export const deriveBareTitle = (prompt: string): string => {
  const single = prompt.replace(/\s+/g, " ").trim()
  return single.length <= 72 ? single : `${single.slice(0, 69)}...`
}

export interface SyncEventPayload {
  readonly kind:
    | "user_message"
    | "thinking_delta"
    | "tool_call"
    | "tool_result"
    | "completed"
    | "failed"
    | "cancelled"
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly failed?: boolean | undefined
  readonly stopReason?: string | undefined
  readonly createdMs?: number | undefined
}

const estimateSyncEventBytes = (ev: SyncEventPayload): number =>
  128 +
  utf8ByteLength(ev.text ?? "") +
  utf8ByteLength(ev.toolId ?? "") +
  utf8ByteLength(ev.toolName ?? "") +
  utf8ByteLength(ev.toolArgs ?? "")

const buildTerminalSyncEvent = (params: {
  readonly text: string
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
}): SyncEventPayload => {
  const normalizedEnding = params.ending.trim().toLowerCase()
  if (normalizedEnding === "interrupted" || normalizedEnding === "cancelled" || normalizedEnding === "stopped") {
    const persistedText = params.text.trim().length > 0 ? params.text : params.errorText
    return {
      kind: "cancelled",
      text: clipUtf8Bytes(persistedText),
      stopReason: "cancelled",
      createdMs: params.createdMs
    }
  }
  if (
    params.errorText.length > 0 ||
    normalizedEnding === "error" ||
    normalizedEnding === "failed" ||
    normalizedEnding === "auth_required" ||
    normalizedEnding === "usage_limit" ||
    normalizedEnding === "dispatch_failed" ||
    normalizedEnding === "timeout" ||
    normalizedEnding === "bad_replies" ||
    normalizedEnding === "no_capacity"
  ) {
    return {
      kind: "failed",
      text: clipUtf8Bytes(params.errorText || params.text || "Turn failed"),
      failed: true,
      stopReason:
        normalizedEnding.length > 0 && normalizedEnding !== "finished"
          ? normalizedEnding
          : "failed",
      createdMs: params.createdMs
    }
  }
  return {
    kind: "completed",
    text: clipUtf8Bytes(params.text),
    stopReason: "finished",
    createdMs: params.createdMs
  }
}

export const buildMinimalAssistantTurnSyncEvents = (params: {
  readonly text: string
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
}): ReadonlyArray<SyncEventPayload> => [buildTerminalSyncEvent(params)]

export const buildAssistantTurnSyncEvents = (params: {
  readonly text: string
  readonly activity: ReadonlyArray<ActivityItem>
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
  readonly maxTotalBytes?: number | undefined
}): ReadonlyArray<SyncEventPayload> => {
  const totalBudget = Math.max(
    128 * 1024,
    params.maxTotalBytes ?? MAX_SYNC_EVENTS_TOTAL_BYTES
  )
  const items =
    params.activity.length > MAX_SYNC_ACTIVITY_ITEMS
      ? params.activity.slice(params.activity.length - MAX_SYNC_ACTIVITY_ITEMS)
      : params.activity

  const terminalEvent = buildTerminalSyncEvent({
    text: params.text,
    errorText: params.errorText,
    ending: params.ending,
    createdMs: params.createdMs + items.length + 1
  })
  const terminalBytes = estimateSyncEventBytes(terminalEvent)
  const activityBudget = Math.max(0, totalBudget - terminalBytes - 8 * 1024)

  const itemCount = Math.max(1, items.length)
  const perThoughtCap = Math.min(
    MAX_INLINE_TEXT_BYTES,
    Math.max(1024, Math.floor(activityBudget / itemCount))
  )
  const perCommandOutputCap = Math.min(
    32 * 1024,
    Math.max(512, Math.floor(activityBudget / (itemCount * 2)))
  )

  const events: Array<SyncEventPayload> = []
  let usedBytes = 0
  let seqIdx = 0

  for (const item of items) {
    seqIdx += 1
    const remaining = activityBudget - usedBytes
    if (remaining < 256) break

    if (item.kind === "thought") {
      const cap = Math.min(perThoughtCap, Math.max(0, remaining - 160))
      const thoughtText = clipUtf8Bytes(item.text ?? "", cap)
      if (thoughtText.length > 0) {
        const ev: SyncEventPayload = {
          kind: "thinking_delta",
          text: thoughtText,
          createdMs: params.createdMs + seqIdx
        }
        const evBytes = estimateSyncEventBytes(ev)
        if (usedBytes + evBytes <= activityBudget) {
          events.push(ev)
          usedBytes += evBytes
        }
      }
    } else if (item.kind === "command") {
      const toolId = item.id || `cmd-${seqIdx}`
      const cmdCap = Math.min(16 * 1024, Math.max(128, Math.floor(remaining / 4)))
      const cmd = clipUtf8Bytes(item.command ?? "", cmdCap)
      const callEv: SyncEventPayload = {
        kind: "tool_call",
        toolId,
        toolName: "Bash",
        toolArgs: cmd,
        createdMs: params.createdMs + seqIdx
      }
      const callBytes = estimateSyncEventBytes(callEv)
      const outputRemaining = Math.max(0, activityBudget - usedBytes - callBytes - 256)
      const outCap = Math.min(perCommandOutputCap, outputRemaining)
      const resultEv: SyncEventPayload = {
        kind: "tool_result",
        toolId,
        toolName: "Bash",
        text: clipUtf8Bytes(item.output ?? "", outCap),
        failed: Boolean(item.timedOut) || (typeof item.exit === "number" && item.exit !== 0),
        createdMs: params.createdMs + seqIdx
      }
      const pairBytes = callBytes + estimateSyncEventBytes(resultEv)
      if (usedBytes + pairBytes <= activityBudget) {
        events.push(callEv, resultEv)
        usedBytes += pairBytes
      }
    } else if (item.kind === "view") {
      const toolId = item.id || `view-${seqIdx}`
      const pathCap = Math.min(8 * 1024, Math.max(128, Math.floor(remaining / 4)))
      const path = clipUtf8Bytes(item.path ?? "", pathCap)
      const callEv: SyncEventPayload = {
        kind: "tool_call",
        toolId,
        toolName: "Read",
        toolArgs: path,
        createdMs: params.createdMs + seqIdx
      }
      const resultEv: SyncEventPayload = {
        kind: "tool_result",
        toolId,
        toolName: "Read",
        text: path,
        failed: item.found === false,
        createdMs: params.createdMs + seqIdx
      }
      const pairBytes = estimateSyncEventBytes(callEv) + estimateSyncEventBytes(resultEv)
      if (usedBytes + pairBytes <= activityBudget) {
        events.push(callEv, resultEv)
        usedBytes += pairBytes
      }
    } else if (item.kind === "subagent") {
      const toolId = item.id || `subagent-${seqIdx}`
      const argsPayload = JSON.stringify({
        ...(item.subagentId ? { sessionId: item.subagentId } : {}),
        ...(item.agent ? { agent: item.agent } : {}),
        ...(item.description ? { description: item.description } : {}),
        ...(item.directory ? { directory: item.directory } : {}),
        ...(item.status ? { status: item.status } : {})
      })
      const callEv: SyncEventPayload = {
        kind: "tool_call",
        toolId,
        toolName: "subagent",
        toolArgs: clipUtf8Bytes(argsPayload, 4 * 1024),
        createdMs: params.createdMs + seqIdx
      }
      const outCap = Math.min(perCommandOutputCap, Math.max(512, remaining - 512))
      const resultEv: SyncEventPayload = {
        kind: "tool_result",
        toolId,
        toolName: "subagent",
        text: clipUtf8Bytes(item.output ?? "", outCap),
        failed: item.status === "failed" || item.status === "error",
        createdMs: params.createdMs + seqIdx
      }
      const pairBytes = estimateSyncEventBytes(callEv) + estimateSyncEventBytes(resultEv)
      if (usedBytes + pairBytes <= activityBudget) {
        events.push(callEv, resultEv)
        usedBytes += pairBytes
      }
    }
  }

  events.push(terminalEvent)
  return events
}

export const mapConvexEventsToBareMessages = (
  rawEvents: ReadonlyArray<ConvexTurnEventWire>
): ReadonlyArray<BareSavedMessage> => {
  const sorted = [...rawEvents].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
  const messages: Array<BareSavedMessage> = []
  let activeAssistant: {
    id: string
    turnId: string
    text: string
    activity: Array<ActivityItem>
    errorText: string
    createdMs: number
  } | null = null
  let lastUserMessageIndex = -1
  const userMessageIndexByTurn = new Map<string, number>()
  const attachmentToolIds = new Set<string>()

  const flushAssistant = () => {
    if (!activeAssistant) return
    if (
      activeAssistant.text.length > 0 ||
      activeAssistant.activity.length > 0 ||
      activeAssistant.errorText.length > 0
    ) {
      messages.push({
        id: activeAssistant.id,
        role: "assistant",
        text: activeAssistant.text,
        activity: activeAssistant.activity,
        errorText: activeAssistant.errorText,
        createdMs: activeAssistant.createdMs
      })
    }
    activeAssistant = null
  }

  const ensureAssistant = (turnId: string, createdMs: number, seq: number) => {
    if (activeAssistant && activeAssistant.turnId === turnId) {
      return activeAssistant
    }
    flushAssistant()
    activeAssistant = {
      id: `convex-a-${turnId || seq}`,
      turnId,
      text: "",
      activity: [],
      errorText: "",
      createdMs
    }
    return activeAssistant
  }

  for (let i = 0; i < sorted.length; i += 1) {
    const ev = sorted[i]!
    const kind = ev.kind ?? ""
    const turnId = ev.turnId ?? ""
    const seq = ev.sequence ?? i + 1
    const createdMs = ev.createdMs ?? 0
    const text = ev.text ?? ""

    if (kind === "user_message") {
      flushAssistant()
      if (text.trim().length > 0) {
        messages.push({
          id: `convex-u-${turnId || seq}`,
          role: "user",
          text,
          activity: [],
          errorText: "",
          createdMs
        })
        lastUserMessageIndex = messages.length - 1
        if (turnId.length > 0) {
          userMessageIndexByTurn.set(turnId, lastUserMessageIndex)
        }
      }
      continue
    }

    if (kind === "thinking_delta" && text.length > 0) {
      const a = ensureAssistant(turnId, createdMs, seq)
      const prev = a.activity[a.activity.length - 1]
      if (prev && prev.kind === "thought") {
        a.activity[a.activity.length - 1] = {
          ...prev,
          text: `${prev.text ?? ""}${text}`,
          running: false
        }
      } else {
        a.activity.push({
          id: `cx-thought-${seq}`,
          kind: "thought",
          text,
          running: false
        })
      }
      continue
    }

    if (kind === "tool_call") {
      const toolId = ev.toolId || `cx-tool-${seq}`
      if ((ev.toolName ?? "") === ATTACHMENTS_TOOL_NAME) {
        attachmentToolIds.add(toolId)
        const decoded = decodeAttachmentsToolArgs(ev.toolName ?? "", ev.toolArgs ?? "")
        if (decoded.length > 0) {
          const targetIdx =
            (turnId.length > 0 ? userMessageIndexByTurn.get(turnId) : undefined) ??
            lastUserMessageIndex
          if (targetIdx >= 0 && targetIdx < messages.length && messages[targetIdx]!.role === "user") {
            const existing = messages[targetIdx]!
            const prevAttachments = existing.attachments ?? []
            messages[targetIdx] = {
              ...existing,
              attachments: [...prevAttachments, ...decoded]
            }
          }
        }
        continue
      }
      const a = ensureAssistant(turnId, createdMs, seq)
      const lowerName = (ev.toolName ?? "").toLowerCase()
      const rawArgs = (ev.toolArgs ?? "").trim()
      if (lowerName === "read") {
        a.activity.push({
          id: toolId,
          kind: "view",
          path: ev.toolArgs ?? "",
          found: true,
          running: false
        })
      } else if (lowerName === "subagent" || rawArgs.startsWith("subagent ")) {
        let subagentId = ""
        let agent = ""
        let description = ""
        let directory = ""
        let status = "completed"
        if (rawArgs.startsWith("{")) {
          try {
            const parsed = JSON.parse(rawArgs) as Record<string, unknown>
            if (typeof parsed["sessionId"] === "string") subagentId = parsed["sessionId"].trim()
            if (typeof parsed["agent"] === "string") agent = parsed["agent"].trim()
            if (typeof parsed["description"] === "string") description = parsed["description"].trim()
            if (typeof parsed["directory"] === "string") directory = parsed["directory"].trim()
            if (typeof parsed["status"] === "string" && parsed["status"].trim().length > 0) {
              status = parsed["status"].trim()
            }
          } catch {
            // fall back to plain string description below
          }
        }
        if (description.length === 0) {
          description = rawArgs.startsWith("subagent ")
            ? rawArgs.slice("subagent ".length).trim()
            : rawArgs
        }
        a.activity.push({
          id: toolId,
          kind: "subagent",
          ...(subagentId.length > 0 ? { subagentId } : {}),
          ...(agent.length > 0 ? { agent } : {}),
          ...(description.length > 0 ? { description } : {}),
          ...(directory.length > 0 ? { directory } : {}),
          status,
          output: "",
          running: false
        })
      } else {
        a.activity.push({
          id: toolId,
          kind: "command",
          command: ev.toolArgs || ev.toolName || "command",
          output: "",
          running: false
        })
      }
      continue
    }

    if (kind === "tool_result") {
      const toolId = ev.toolId ?? ""
      if (toolId.length > 0 && attachmentToolIds.has(toolId)) continue
      const a = ensureAssistant(turnId, createdMs, seq)
      const idx =
        toolId.length > 0 ? a.activity.findIndex((item) => item.id === toolId) : -1
      if (idx >= 0) {
        const existing = a.activity[idx]!
        if (existing.kind === "command") {
          a.activity[idx] = {
            ...existing,
            output: text,
            exit: ev.failed ? 1 : 0,
            running: false
          }
        } else if (existing.kind === "view") {
          a.activity[idx] = {
            ...existing,
            found: !ev.failed,
            running: false
          }
        } else if (existing.kind === "subagent") {
          const sessionMatch = text.match(/sessionID:\s*(ses_[a-zA-Z0-9_-]+)/)
          const extractedId = existing.subagentId || sessionMatch?.[1] || ""
          a.activity[idx] = {
            ...existing,
            ...(extractedId.length > 0 ? { subagentId: extractedId } : {}),
            output: text,
            status: ev.failed ? "failed" : existing.status || "completed",
            running: false
          }
        }
      }
      continue
    }

    if (kind === "text_delta" && text.length > 0) {
      const a = ensureAssistant(turnId, createdMs, seq)
      a.text += text
      continue
    }

    if (kind === "completed") {
      const a = ensureAssistant(turnId, createdMs, seq)
      if (text.length > 0) a.text = text
      flushAssistant()
      continue
    }

    if (kind === "cancelled") {
      const a = ensureAssistant(turnId, createdMs, seq)
      if (text.length > 0) a.text = text
      flushAssistant()
      continue
    }

    if (kind === "failed") {
      const a = ensureAssistant(turnId, createdMs, seq)
      a.errorText = text || "Turn failed"
      flushAssistant()
      continue
    }
  }

  flushAssistant()
  return messages
}

export const mapConvexSnapshotToBareMessages = (
  snapshot: ConvexSessionSnapshotWire,
  opts?: {
    readonly conversationId?: string | undefined
    readonly nowMs?: number | undefined
  }
): BareConversationSnapshot => {
  const events = Array.isArray(snapshot.events) ? snapshot.events : []
  const streamDeltas = Array.isArray(snapshot.streamDeltas) ? snapshot.streamDeltas : []
  const conversation = snapshot.conversation ?? null
  const latestTurn = snapshot.latestTurn ?? null
  const conversationId =
    (typeof conversation?.externalId === "string" && conversation.externalId.trim().length > 0
      ? conversation.externalId.trim()
      : opts?.conversationId?.trim()) ?? ""

  let maxEventSeq =
    typeof conversation?.lastEventSeq === "number" && Number.isFinite(conversation.lastEventSeq)
      ? conversation.lastEventSeq
      : 0
  let latestEventMs =
    typeof conversation?.updatedMs === "number" && Number.isFinite(conversation.updatedMs)
      ? conversation.updatedMs
      : 0

  const terminalTurnIds = new Set<string>()
  for (const ev of events) {
    if (typeof ev.sequence === "number" && Number.isFinite(ev.sequence) && ev.sequence > maxEventSeq) {
      maxEventSeq = ev.sequence
    }
    if (typeof ev.createdMs === "number" && Number.isFinite(ev.createdMs) && ev.createdMs > latestEventMs) {
      latestEventMs = ev.createdMs
    }
    const kind = ev.kind ?? ""
    if (
      (kind === "completed" || kind === "failed" || kind === "cancelled") &&
      typeof ev.turnId === "string" &&
      ev.turnId.length > 0
    ) {
      terminalTurnIds.add(ev.turnId)
    }
  }

  const baseMessages = [...mapConvexEventsToBareMessages(events)]
  const nowMs = opts?.nowMs ?? Date.now()
  const activeTurnId =
    typeof latestTurn?.turnId === "string" && latestTurn.turnId.trim().length > 0
      ? latestTurn.turnId.trim()
      : typeof conversation?.activeTurnId === "string" && conversation.activeTurnId.trim().length > 0
        ? conversation.activeTurnId.trim()
        : ""
  const isTurnRunning =
    latestTurn !== null &&
    (latestTurn.state === TURN_STATE_RUNNING || latestTurn.state === TURN_STATE_WAITING_APPROVAL) &&
    activeTurnId.length > 0 &&
    !terminalTurnIds.has(activeTurnId)

  let remoteStreaming = false

  if (isTurnRunning) {
    const turnDeltas = streamDeltas
      .filter((d) => !d.turnId || d.turnId === activeTurnId)
      .sort((a, b) => (a.deltaSeq ?? 0) - (b.deltaSeq ?? 0))
    let freshestMs =
      typeof latestTurn.updatedMs === "number" && latestTurn.updatedMs > 0
        ? latestTurn.updatedMs
        : typeof latestTurn.createdMs === "number" && latestTurn.createdMs > 0
          ? latestTurn.createdMs
          : latestEventMs
    for (const d of turnDeltas) {
      if (typeof d.createdMs === "number" && d.createdMs > freshestMs) {
        freshestMs = d.createdMs
      }
    }
    if (freshestMs > latestEventMs) {
      latestEventMs = freshestMs
    }
    const isStale =
      freshestMs > 0 &&
      nowMs > freshestMs &&
      nowMs - freshestMs > REMOTE_ACTIVE_TURN_STALE_MS

    if (!isStale) {
      remoteStreaming = true
      let deltaText = ""
      let deltaThought = ""
      for (const d of turnDeltas) {
        const chunk = typeof d.text === "string" ? d.text : ""
        if (chunk.length === 0) continue
        if (d.kind === "thinking_delta") {
          deltaThought += chunk
        } else if (d.kind === "text_delta") {
          deltaText += chunk
        }
      }

      const expectedId = `convex-a-${activeTurnId}`
      const last = baseMessages[baseMessages.length - 1]
      if (last && last.role === "assistant" && last.id === expectedId) {
        const nextActivity = [...last.activity]
        if (deltaThought.length > 0) {
          const prevAct = nextActivity[nextActivity.length - 1]
          if (prevAct && prevAct.kind === "thought") {
            nextActivity[nextActivity.length - 1] = {
              ...prevAct,
              text: `${prevAct.text ?? ""}${deltaThought}`,
              running: deltaText.length === 0
            }
          } else {
            nextActivity.push({
              id: `cx-stream-thought-${activeTurnId}`,
              kind: "thought",
              text: deltaThought,
              running: deltaText.length === 0
            })
          }
        }
        baseMessages[baseMessages.length - 1] = {
          ...last,
          text: deltaText.length > 0 ? `${last.text}${deltaText}` : last.text,
          activity: nextActivity,
          streaming: true
        }
      } else {
        const activity: Array<ActivityItem> = []
        if (deltaThought.length > 0) {
          activity.push({
            id: `cx-stream-thought-${activeTurnId}`,
            kind: "thought",
            text: deltaThought,
            running: deltaText.length === 0
          })
        }
        baseMessages.push({
          id: expectedId,
          role: "assistant",
          text: deltaText,
          activity,
          errorText: "",
          createdMs: latestTurn.createdMs ?? freshestMs,
          streaming: true
        })
      }
    }
  }

  return {
    conversationId,
    lastEventSeq: maxEventSeq,
    updatedMs: latestEventMs,
    messages: baseMessages,
    remoteStreaming
  }
}

export type SyncTokenFetcher = (forceRefresh: boolean) => Promise<BareConvexSyncToken | null>

const sleepMs = (ms: number): Promise<void> =>
  ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms))

const isTransientHttpStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500

export class BareConvexSyncClient {
  private cachedToken: BareConvexSyncToken | null = null
  private readonly getSyncToken: SyncTokenFetcher
  private readonly fetchImpl: typeof fetch
  private readonly retryDelaysMs: ReadonlyArray<number>
  private readonly writeChainByConv = new Map<string, Promise<void>>()
  private readonly inFlightWritesByConv = new Map<string, number>()
  private readonly minCommittedSeqByConv = new Map<string, number>()
  private readonly finalizedTurns = new Set<string>()
  private readonly writeSettledListeners = new Set<(conversationId: string) => void>()

  constructor(opts: {
    readonly getSyncToken: SyncTokenFetcher
    readonly fetchImpl?: typeof fetch | undefined
    readonly retryDelaysMs?: ReadonlyArray<number> | undefined
  }) {
    this.getSyncToken = opts.getSyncToken
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
  }

  clearToken(): void {
    this.cachedToken = null
  }

  hasInFlightWrite(conversationId: string): boolean {
    const id = conversationId.trim()
    return id.length > 0 && (this.inFlightWritesByConv.get(id) ?? 0) > 0
  }

  getMinCommittedSeq(conversationId: string): number {
    const id = conversationId.trim()
    return id.length > 0 ? (this.minCommittedSeqByConv.get(id) ?? 0) : 0
  }

  onWriteSettled(listener: (conversationId: string) => void): () => void {
    this.writeSettledListeners.add(listener)
    return () => {
      this.writeSettledListeners.delete(listener)
    }
  }

  async getToken(forceRefresh = false): Promise<BareConvexSyncToken | null> {
    return this.resolveToken(forceRefresh)
  }

  private async resolveToken(forceRefresh = false): Promise<BareConvexSyncToken | null> {
    const now = Date.now()
    if (
      !forceRefresh &&
      this.cachedToken !== null &&
      this.cachedToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > now
    ) {
      return this.cachedToken
    }
    const fresh = await this.getSyncToken(forceRefresh)
    if (!fresh || fresh.token.length === 0) {
      this.cachedToken = null
      return null
    }
    this.cachedToken = fresh
    return fresh
  }

  private enqueueConversationWrite<T>(
    conversationId: string,
    task: () => Promise<T>
  ): Promise<T> {
    const id = conversationId.trim()
    if (id.length === 0) return task()
    this.inFlightWritesByConv.set(id, (this.inFlightWritesByConv.get(id) ?? 0) + 1)
    const prev = this.writeChainByConv.get(id) ?? Promise.resolve()
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        try {
          return await task()
        } finally {
          const remaining = Math.max(0, (this.inFlightWritesByConv.get(id) ?? 1) - 1)
          if (remaining === 0) {
            this.inFlightWritesByConv.delete(id)
            for (const listener of this.writeSettledListeners) {
              try {
                listener(id)
              } catch {
                // ignore listener errors
              }
            }
          } else {
            this.inFlightWritesByConv.set(id, remaining)
          }
        }
      })
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.writeChainByConv.set(id, tail)
    void tail.finally(() => {
      if (this.writeChainByConv.get(id) === tail) {
        this.writeChainByConv.delete(id)
      }
    })
    return run
  }

  private recordCommittedSeq(conversationId: string, res: Record<string, unknown> | null): void {
    if (!res) return
    const seq = res["lastEventSeq"]
    if (typeof seq === "number" && Number.isFinite(seq) && seq > 0) {
      const id = conversationId.trim()
      if (id.length > 0) {
        const prev = this.minCommittedSeqByConv.get(id) ?? 0
        if (seq > prev) {
          this.minCommittedSeqByConv.set(id, seq)
        }
      }
    }
  }

  private async callConvex<T>(
    endpoint: "query" | "mutation",
    path: string,
    args: Record<string, unknown>,
    opts?: { readonly retryTransient?: boolean | undefined }
  ): Promise<T | null> {
    const retryTransient = opts?.retryTransient !== false
    const maxTransientAttempts = retryTransient ? this.retryDelaysMs.length + 1 : 1
    let authRetried = false
    let transientAttempt = 0

    while (transientAttempt < maxTransientAttempts) {
      const grant = await this.resolveToken(authRetried && transientAttempt === 0)
      if (!grant) return null
      const base = (grant.convexUrl || DEFAULT_CONVEX_URL).replace(/\/+$/, "")
      try {
        const res = await this.fetchImpl(`${base}/api/${endpoint}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            authorization: `Bearer ${grant.token}`
          },
          body: JSON.stringify({ path, args, format: "json" })
        })
        const raw = await res.text()
        let parsed: Record<string, unknown> | null = null
        try {
          const decoded: unknown = JSON.parse(raw)
          if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
            parsed = decoded as Record<string, unknown>
          }
        } catch {
          parsed = null
        }

        if (res.ok && parsed?.["status"] === "success") {
          return (parsed["value"] as T) ?? null
        }

        const errData = parsed?.["errorData"] as Record<string, unknown> | undefined
        const isAuthErr =
          res.status === 401 ||
          res.status === 403 ||
          errData?.["_tag"] === "UnauthenticatedError"
        if (isAuthErr && !authRetried) {
          authRetried = true
          this.cachedToken = null
          continue
        }

        if (retryTransient && isTransientHttpStatus(res.status) && transientAttempt + 1 < maxTransientAttempts) {
          const delay = this.retryDelaysMs[transientAttempt] ?? 0
          transientAttempt += 1
          await sleepMs(delay)
          continue
        }

        return null
      } catch {
        if (retryTransient && transientAttempt + 1 < maxTransientAttempts) {
          const delay = this.retryDelaysMs[transientAttempt] ?? 0
          transientAttempt += 1
          await sleepMs(delay)
          continue
        }
        return null
      }
    }
    return null
  }

  async saveUserMessage(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly cwd: string
    readonly isFirstMessage: boolean
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<boolean> {
    const persisted =
      params.attachments && params.attachments.length > 0
        ? buildPersistedAttachments(params.attachments)
        : []
    const effectiveText =
      params.text.trim().length > 0
        ? params.text
        : persisted.length > 0
          ? defaultImagePrompt(persisted.length)
          : ""
    const clipped = clipUtf8Bytes(effectiveText)
    if (clipped.length === 0 && persisted.length === 0) return false

    return this.enqueueConversationWrite(params.conversationId, async () => {
      const now = Date.now()
      const events: Array<SyncEventPayload> = [
        {
          kind: "user_message",
          text: clipped,
          createdMs: now
        }
      ]
      if (persisted.length > 0) {
        events.push({
          kind: "tool_call",
          toolId: `att-${params.turnId}`,
          toolName: ATTACHMENTS_TOOL_NAME,
          toolArgs: encodeAttachmentsToolArgs(persisted),
          createdMs: now + 1
        })
      }
      const resolvedModel = (params.model ?? "").trim() || "google/gemini-4-neon"
      const args: Record<string, unknown> = {
        operation: `bare-u:${params.conversationId}:${params.turnId}`,
        conversation: params.conversationId,
        turn: params.turnId,
        compute: "local",
        model: resolvedModel,
        costMsat: 0,
        sourceDevice: params.sourceDevice ?? detectBareSourceDevice(),
        workspace: params.cwd,
        userText: clipped,
        events
      }
      if (params.isFirstMessage) {
        args["title"] = deriveBareTitle(clipped)
      }
      const res = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", args)
      this.recordCommittedSeq(params.conversationId, res)
      return res !== null
    })
  }

  async appendStreamDelta(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly kind: "thinking_delta" | "text_delta"
    readonly text: string
    readonly deltaSeq?: number | undefined
  }): Promise<boolean> {
    const convId = params.conversationId.trim()
    const turnId = params.turnId.trim()
    const turnKey = `${convId}:${turnId}`
    if (convId.length === 0 || turnId.length === 0 || this.finalizedTurns.has(turnKey)) {
      return false
    }
    const clipped = clipUtf8Bytes(params.text, MAX_STREAM_DELTA_BYTES)
    if (clipped.length === 0) return false

    // Wait for an earlier user_message write on this conversation to land before streaming deltas,
    // without blocking final saveAssistantTurn in the main write queue.
    const existingChain = this.writeChainByConv.get(convId)
    if (existingChain) {
      await existingChain.catch(() => undefined)
    }
    if (this.finalizedTurns.has(turnKey)) return false

    const args: Record<string, unknown> = {
      conversationId: convId,
      turnId,
      kind: params.kind,
      text: clipped
    }
    if (typeof params.deltaSeq === "number" && Number.isFinite(params.deltaSeq) && params.deltaSeq > 0) {
      args["deltaSeq"] = params.deltaSeq
    }
    const res = await this.callConvex<Record<string, unknown>>(
      "mutation",
      "events:appendStreamDelta",
      args,
      { retryTransient: false }
    )
    return res !== null
  }

  async saveAssistantTurn(params: {
    readonly conversationId: string
    readonly turnId: string
    readonly text: string
    readonly activity: ReadonlyArray<ActivityItem>
    readonly errorText: string
    readonly ending: string
    readonly cwd: string
    readonly model?: string | undefined
    readonly sourceDevice?: string | undefined
  }): Promise<boolean> {
    const turnKey = `${params.conversationId.trim()}:${params.turnId.trim()}`
    this.finalizedTurns.add(turnKey)
    if (this.finalizedTurns.size > 200) {
      const oldest = this.finalizedTurns.values().next().value
      if (oldest !== undefined) this.finalizedTurns.delete(oldest)
    }

    return this.enqueueConversationWrite(params.conversationId, async () => {
      const now = Date.now()
      const clippedOutput = clipUtf8Bytes(params.text)
      const events = buildAssistantTurnSyncEvents({
        text: clippedOutput,
        activity: params.activity,
        errorText: params.errorText,
        ending: params.ending,
        createdMs: now
      })
      const resolvedModel = (params.model ?? "").trim() || "google/gemini-4-neon"
      const baseArgs: Record<string, unknown> = {
        conversation: params.conversationId,
        turn: params.turnId,
        compute: "local",
        model: resolvedModel,
        costMsat: 0,
        sourceDevice: params.sourceDevice ?? detectBareSourceDevice(),
        workspace: params.cwd,
        output: clippedOutput,
        stopReason: params.ending || "finished"
      }
      if (params.errorText.length > 0) {
        baseArgs["error"] = clipUtf8Bytes(params.errorText, 16 * 1024)
      }

      const fullRes = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", {
        ...baseArgs,
        operation: `bare-a:${params.conversationId}:${params.turnId}`,
        events
      })
      if (fullRes !== null) {
        this.recordCommittedSeq(params.conversationId, fullRes)
        return true
      }

      // Fallback: if a large full-activity turn was rejected, guarantee the final answer still persists.
      if (events.length > 1) {
        const minimalEvents = buildMinimalAssistantTurnSyncEvents({
          text: clippedOutput,
          errorText: params.errorText,
          ending: params.ending,
          createdMs: now
        })
        const minimalRes = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", {
          ...baseArgs,
          operation: `bare-a:${params.conversationId}:${params.turnId}:min`,
          events: minimalEvents
        })
        if (minimalRes !== null) {
          this.recordCommittedSeq(params.conversationId, minimalRes)
          return true
        }
      }

      return false
    })
  }

  async listConversations(limit = 50): Promise<ReadonlyArray<BareConversationSummary> | null> {
    const list = await this.callConvex<ReadonlyArray<ConvexConversationSummary>>(
      "query",
      "conversations:list",
      { archived: false, limit }
    )
    if (!Array.isArray(list)) return null
    return normalizeConvexConversations(list)
  }

  async loadConversationEvents(
    conversationId: string,
    startAfterSeq?: number | undefined
  ): Promise<ReadonlyArray<ConvexTurnEventWire> | null> {
    const id = conversationId.trim()
    if (id.length === 0) return []
    const allEvents: Array<ConvexTurnEventWire> = []
    let afterSeq: number | undefined = startAfterSeq

    for (let page = 0; page < LIST_EVENTS_MAX_PAGES; page += 1) {
      const args: Record<string, unknown> = {
        conversationId: id,
        limit: LIST_EVENTS_PAGE_LIMIT
      }
      if (afterSeq !== undefined) {
        args["afterSeq"] = afterSeq
      }
      const chunk = await this.callConvex<ReadonlyArray<ConvexTurnEventWire>>(
        "query",
        "events:listEvents",
        args
      )
      if (!Array.isArray(chunk)) {
        return page === 0 ? null : allEvents
      }
      if (chunk.length === 0) break
      allEvents.push(...chunk)
      if (chunk.length < LIST_EVENTS_PAGE_LIMIT) break
      const last = chunk[chunk.length - 1]
      const lastSeq = typeof last?.sequence === "number" ? last.sequence : undefined
      if (lastSeq === undefined || (afterSeq !== undefined && lastSeq <= afterSeq)) break
      afterSeq = lastSeq
    }

    return allEvents
  }

  async loadConversation(conversationId: string): Promise<ReadonlyArray<BareSavedMessage> | null> {
    const events = await this.loadConversationEvents(conversationId)
    if (events === null) return null
    return mapConvexEventsToBareMessages(events)
  }

  async loadConversationSnapshot(
    conversationId: string
  ): Promise<BareConversationSnapshot | null> {
    const id = conversationId.trim()
    if (id.length === 0) {
      return {
        conversationId: "",
        lastEventSeq: 0,
        updatedMs: 0,
        messages: [],
        remoteStreaming: false
      }
    }

    const rawSnap = await this.callConvex<ConvexSessionSnapshotWire>(
      "query",
      "snapshots:getSessionSnapshot",
      { conversationId: id }
    )
    if (rawSnap && typeof rawSnap === "object") {
      const events = Array.isArray(rawSnap.events) ? [...rawSnap.events] : []
      const convSeq =
        typeof rawSnap.conversation?.lastEventSeq === "number" &&
        Number.isFinite(rawSnap.conversation.lastEventSeq)
          ? rawSnap.conversation.lastEventSeq
          : 0
      const lastSeq =
        events.length > 0 && typeof events[events.length - 1]?.sequence === "number"
          ? events[events.length - 1]!.sequence!
          : 0
      if (convSeq > lastSeq && lastSeq > 0) {
        const tail = await this.loadConversationEvents(id, lastSeq)
        if (tail && tail.length > 0) {
          events.push(...tail)
        }
      }
      return mapConvexSnapshotToBareMessages(
        {
          ...rawSnap,
          events
        },
        { conversationId: id }
      )
    }

    const fallbackEvents = await this.loadConversationEvents(id)
    if (fallbackEvents === null) return null
    let maxSeq = 0
    let maxMs = 0
    for (const ev of fallbackEvents) {
      if (typeof ev.sequence === "number" && ev.sequence > maxSeq) maxSeq = ev.sequence
      if (typeof ev.createdMs === "number" && ev.createdMs > maxMs) maxMs = ev.createdMs
    }
    return {
      conversationId: id,
      lastEventSeq: maxSeq,
      updatedMs: maxMs,
      messages: mapConvexEventsToBareMessages(fallbackEvents),
      remoteStreaming: false
    }
  }

  async getCreditStatus(): Promise<BareLiveCreditStatus | null> {
    const raw = await this.callConvex<ConvexCreditStatusWire>(
      "query",
      "accounts:getCreditStatus",
      {}
    )
    return normalizeConvexCreditStatus(raw)
  }

  async loadLatestConversation(): Promise<{
    readonly conversations: ReadonlyArray<BareConversationSummary>
    readonly conversationId: string
    readonly lastEventSeq: number
    readonly messages: ReadonlyArray<BareSavedMessage>
  } | null> {
    const conversations = await this.listConversations(50)
    if (conversations === null) return null
    const latest = conversations[0]
    if (!latest) {
      return {
        conversations: [],
        conversationId: "",
        lastEventSeq: 0,
        messages: []
      }
    }
    const snapshot = await this.loadConversationSnapshot(latest.id)
    return {
      conversations,
      conversationId: latest.id,
      lastEventSeq: snapshot?.lastEventSeq ?? 0,
      messages: snapshot?.messages ?? []
    }
  }
}

export class BareConvexLiveConnection {
  private readonly syncClient: BareConvexSyncClient
  private readonly onConversations: (
    accountId: string,
    conversations: ReadonlyArray<BareConversationSummary>
  ) => void
  private readonly onSnapshot: (
    accountId: string,
    snapshot: BareConversationSnapshot
  ) => void
  private readonly onCreditsStatus:
    | ((accountId: string, credits: BareLiveCreditStatus) => void)
    | undefined
  private accountId = ""
  private watchedConversationId = ""
  private client: ConvexClient | null = null
  private unsubConversations: (() => void) | null = null
  private unsubSnapshot: (() => void) | null = null
  private unsubCredits: (() => void) | null = null
  private unsubWriteSettled: (() => void) | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private startGen = 0
  private snapshotFetchGen = 0
  private lastDeliveredSeqByConv = new Map<string, number>()
  private pendingResyncAfterWrite = new Set<string>()
  private wsConnected = false

  constructor(opts: {
    readonly syncClient: BareConvexSyncClient
    readonly onConversations: (
      accountId: string,
      conversations: ReadonlyArray<BareConversationSummary>
    ) => void
    readonly onSnapshot: (
      accountId: string,
      snapshot: BareConversationSnapshot
    ) => void
    readonly onCreditsStatus?:
      | ((accountId: string, credits: BareLiveCreditStatus) => void)
      | undefined
  }) {
    this.syncClient = opts.syncClient
    this.onConversations = opts.onConversations
    this.onSnapshot = opts.onSnapshot
    this.onCreditsStatus = opts.onCreditsStatus
  }

  start(accountId: string): void {
    const trimmed = accountId.trim()
    if (trimmed.length === 0) {
      this.stop()
      return
    }
    if (this.accountId === trimmed && this.client !== null) {
      return
    }
    this.stop()
    this.accountId = trimmed
    const myGen = ++this.startGen

    this.unsubWriteSettled = this.syncClient.onWriteSettled((convId) => {
      if (this.accountId !== trimmed) return
      if (this.pendingResyncAfterWrite.delete(convId) && convId === this.watchedConversationId) {
        void this.refreshConversationHttp(trimmed, convId)
      }
    })

    if (typeof setInterval === "function") {
      this.pollTimer = setInterval(() => {
        if (this.accountId !== trimmed) return
        if (!this.wsConnected) {
          void this.refreshNow()
        }
      }, FALLBACK_POLL_INTERVAL_MS)
    }

    void this.connectWebSocket(trimmed, myGen)
  }

  watchConversation(conversationId: string): void {
    const next = conversationId.trim()
    if (next === this.watchedConversationId) return
    this.watchedConversationId = next
    if (this.unsubSnapshot !== null) {
      try {
        this.unsubSnapshot()
      } catch {
        // ignore
      }
      this.unsubSnapshot = null
    }
    if (this.client !== null && this.accountId.length > 0 && next.length > 0) {
      this.subscribeToSnapshot(this.client, this.accountId, next)
    }
  }

  unwatchConversation(conversationId: string): void {
    if (this.watchedConversationId === conversationId.trim()) {
      this.watchConversation("")
    }
  }

  async refreshNow(): Promise<void> {
    const accountId = this.accountId
    if (accountId.length === 0) return
    if (this.client === null && typeof WebSocket !== "undefined") {
      void this.connectWebSocket(accountId, ++this.startGen)
    }
    const [conversations, credits] = await Promise.all([
      this.syncClient.listConversations(50),
      this.onCreditsStatus ? this.syncClient.getCreditStatus() : Promise.resolve(null)
    ])
    if (this.accountId !== accountId) return
    if (conversations !== null) {
      this.onConversations(accountId, conversations)
    }
    if (credits !== null && this.onCreditsStatus) {
      this.onCreditsStatus(accountId, credits)
    }
    const convId = this.watchedConversationId
    if (convId.length > 0) {
      await this.refreshConversationHttp(accountId, convId)
    }
  }

  stop(): void {
    this.startGen += 1
    this.snapshotFetchGen += 1
    this.accountId = ""
    this.watchedConversationId = ""
    this.wsConnected = false
    this.lastDeliveredSeqByConv.clear()
    this.pendingResyncAfterWrite.clear()

    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.unsubSnapshot !== null) {
      try {
        this.unsubSnapshot()
      } catch {
        // ignore
      }
      this.unsubSnapshot = null
    }
    if (this.unsubConversations !== null) {
      try {
        this.unsubConversations()
      } catch {
        // ignore
      }
      this.unsubConversations = null
    }
    if (this.unsubCredits !== null) {
      try {
        this.unsubCredits()
      } catch {
        // ignore
      }
      this.unsubCredits = null
    }
    if (this.unsubWriteSettled !== null) {
      this.unsubWriteSettled()
      this.unsubWriteSettled = null
    }
    if (this.client !== null) {
      const closing = this.client
      this.client = null
      void closing.close().catch(() => undefined)
    }
  }

  private async connectWebSocket(accountId: string, gen: number): Promise<void> {
    if (typeof WebSocket === "undefined") {
      return
    }
    const grant = await this.syncClient.getToken(false)
    if (gen !== this.startGen || this.accountId !== accountId || !grant) {
      return
    }
    const convexUrl = (grant.convexUrl || DEFAULT_CONVEX_URL).replace(/\/+$/, "")
    let client: ConvexClient
    try {
      client = new ConvexClient(convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false
      })
    } catch {
      return
    }
    if (gen !== this.startGen || this.accountId !== accountId) {
      void client.close().catch(() => undefined)
      return
    }

    this.client = client
    client.setAuth(async ({ forceRefreshToken }) => {
      const nextGrant = await this.syncClient.getToken(forceRefreshToken)
      return nextGrant?.token ?? null
    })

    const updateConnState = () => {
      try {
        this.wsConnected = client.connectionState().isWebSocketConnected
      } catch {
        this.wsConnected = false
      }
    }
    updateConnState()
    try {
      client.client.subscribeToConnectionState((state) => {
        if (this.client === client) {
          const becameConnected = !this.wsConnected && state.isWebSocketConnected
          this.wsConnected = state.isWebSocketConnected
          if (becameConnected && this.watchedConversationId.length > 0) {
            void this.refreshConversationHttp(accountId, this.watchedConversationId)
          }
        }
      })
    } catch {
      // ignore if internal subscription unavailable
    }

    this.unsubConversations = client.onUpdate(
      LIST_CONVERSATIONS_QUERY,
      { archived: false, limit: 50 },
      (rawList) => {
        if (this.accountId !== accountId || !Array.isArray(rawList)) return
        this.wsConnected = true
        this.onConversations(accountId, normalizeConvexConversations(rawList))

        // If the active conversation has advanced beyond the last delivered snapshot
        // (for instance >4,096 events or a delayed snapshot), pull the latest snapshot over HTTP.
        const watched = this.watchedConversationId
        if (watched.length > 0) {
          const row = rawList.find(
            (item) => typeof item.externalId === "string" && item.externalId.trim() === watched
          )
          const rowSeq =
            typeof row?.lastEventSeq === "number" && Number.isFinite(row.lastEventSeq)
              ? row.lastEventSeq
              : 0
          const deliveredSeq = this.lastDeliveredSeqByConv.get(watched) ?? 0
          if (rowSeq > deliveredSeq && rowSeq >= 4096) {
            void this.refreshConversationHttp(accountId, watched)
          }
        }
      },
      () => {
        // Query errors (e.g. transient token refresh) are recovered by ConvexClient + focus refresh.
      }
    )

    if (this.onCreditsStatus) {
      this.unsubCredits = client.onUpdate(
        CREDIT_STATUS_QUERY,
        {},
        (rawStatus) => {
          if (this.accountId !== accountId) return
          const normalized = normalizeConvexCreditStatus(rawStatus)
          if (!normalized) return
          this.wsConnected = true
          this.onCreditsStatus?.(accountId, normalized)
        },
        () => {
          // Query errors (e.g. transient token refresh) are recovered by ConvexClient + focus refresh.
        }
      )
    }

    if (this.watchedConversationId.length > 0) {
      this.subscribeToSnapshot(client, accountId, this.watchedConversationId)
    }
  }

  private subscribeToSnapshot(
    client: ConvexClient,
    accountId: string,
    conversationId: string
  ): void {
    this.unsubSnapshot = client.onUpdate(
      SESSION_SNAPSHOT_QUERY,
      { conversationId },
      (rawSnap) => {
        if (
          this.accountId !== accountId ||
          this.watchedConversationId !== conversationId ||
          !rawSnap ||
          typeof rawSnap !== "object"
        ) {
          return
        }
        this.wsConnected = true
        if (this.syncClient.hasInFlightWrite(conversationId)) {
          this.pendingResyncAfterWrite.add(conversationId)
          return
        }
        const events = Array.isArray(rawSnap.events) ? rawSnap.events : []
        const convSeq =
          typeof rawSnap.conversation?.lastEventSeq === "number" &&
          Number.isFinite(rawSnap.conversation.lastEventSeq)
            ? rawSnap.conversation.lastEventSeq
            : 0
        const lastEventSeq =
          events.length > 0 && typeof events[events.length - 1]?.sequence === "number"
            ? events[events.length - 1]!.sequence!
            : 0

        if (convSeq > lastEventSeq && lastEventSeq > 0) {
          void this.refreshConversationHttp(accountId, conversationId)
          return
        }

        const mapped = mapConvexSnapshotToBareMessages(rawSnap, { conversationId })
        this.deliverSnapshot(accountId, mapped)
      },
      () => {
        // Recover via focus / fallback HTTP refresh.
      }
    )
  }

  private async refreshConversationHttp(
    accountId: string,
    conversationId: string
  ): Promise<void> {
    if (this.syncClient.hasInFlightWrite(conversationId)) {
      this.pendingResyncAfterWrite.add(conversationId)
      return
    }
    const gen = ++this.snapshotFetchGen
    const snapshot = await this.syncClient.loadConversationSnapshot(conversationId)
    if (
      gen !== this.snapshotFetchGen ||
      this.accountId !== accountId ||
      this.watchedConversationId !== conversationId ||
      snapshot === null
    ) {
      return
    }
    if (this.syncClient.hasInFlightWrite(conversationId)) {
      this.pendingResyncAfterWrite.add(conversationId)
      return
    }
    this.deliverSnapshot(accountId, snapshot)
  }

  private deliverSnapshot(accountId: string, snapshot: BareConversationSnapshot): void {
    const convId = snapshot.conversationId
    if (convId.length === 0) return
    const minCommitted = this.syncClient.getMinCommittedSeq(convId)
    if (minCommitted > 0 && snapshot.lastEventSeq > 0 && snapshot.lastEventSeq < minCommitted) {
      return
    }
    this.lastDeliveredSeqByConv.set(convId, snapshot.lastEventSeq)
    this.onSnapshot(accountId, snapshot)
  }
}
