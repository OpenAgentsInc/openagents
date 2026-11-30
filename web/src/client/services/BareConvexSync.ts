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
const TOKEN_REFRESH_MARGIN_MS = 60_000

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
}

export interface BareConversationSummary {
  readonly id: string
  readonly title: string
  readonly workspace: string
  readonly sourceDevice: string
  readonly updatedMs: number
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

export const clipUtf8Bytes = (text: string, maxBytes = MAX_INLINE_TEXT_BYTES): string => {
  if (text.length === 0) return ""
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
    if (os === "macos" || os === "linux" || os === "windows" || os === "ios") {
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

export const buildAssistantTurnSyncEvents = (params: {
  readonly text: string
  readonly activity: ReadonlyArray<ActivityItem>
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
}): ReadonlyArray<SyncEventPayload> => {
  const events: Array<SyncEventPayload> = []
  let seqIdx = 0
  for (const item of params.activity) {
    seqIdx += 1
    if (item.kind === "thought") {
      const thoughtText = clipUtf8Bytes(item.text ?? "")
      if (thoughtText.length > 0) {
        events.push({
          kind: "thinking_delta",
          text: thoughtText,
          createdMs: params.createdMs + seqIdx
        })
      }
    } else if (item.kind === "command") {
      const toolId = item.id || `cmd-${seqIdx}`
      const cmd = clipUtf8Bytes(item.command ?? "", 16 * 1024)
      events.push({
        kind: "tool_call",
        toolId,
        toolName: "Bash",
        toolArgs: cmd,
        createdMs: params.createdMs + seqIdx
      })
      events.push({
        kind: "tool_result",
        toolId,
        toolName: "Bash",
        text: clipUtf8Bytes(item.output ?? ""),
        failed: Boolean(item.timedOut) || (typeof item.exit === "number" && item.exit !== 0),
        createdMs: params.createdMs + seqIdx
      })
    } else if (item.kind === "view") {
      const toolId = item.id || `view-${seqIdx}`
      const path = clipUtf8Bytes(item.path ?? "", 8 * 1024)
      events.push({
        kind: "tool_call",
        toolId,
        toolName: "Read",
        toolArgs: path,
        createdMs: params.createdMs + seqIdx
      })
      events.push({
        kind: "tool_result",
        toolId,
        toolName: "Read",
        text: path,
        failed: item.found === false,
        createdMs: params.createdMs + seqIdx
      })
    }
  }

  const normalizedEnding = params.ending.trim().toLowerCase()
  if (normalizedEnding === "interrupted" || normalizedEnding === "cancelled" || normalizedEnding === "stopped") {
    events.push({
      kind: "cancelled",
      text: clipUtf8Bytes(params.text),
      stopReason: "cancelled",
      createdMs: params.createdMs + seqIdx + 1
    })
  } else if (params.errorText.length > 0 || normalizedEnding === "error" || normalizedEnding === "failed") {
    events.push({
      kind: "failed",
      text: clipUtf8Bytes(params.errorText || params.text || "Turn failed"),
      failed: true,
      stopReason: "failed",
      createdMs: params.createdMs + seqIdx + 1
    })
  } else {
    events.push({
      kind: "completed",
      text: clipUtf8Bytes(params.text),
      stopReason: "finished",
      createdMs: params.createdMs + seqIdx + 1
    })
  }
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
      if ((ev.toolName ?? "").toLowerCase() === "read") {
        a.activity.push({
          id: toolId,
          kind: "view",
          path: ev.toolArgs ?? "",
          found: true,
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

export type SyncTokenFetcher = (forceRefresh: boolean) => Promise<BareConvexSyncToken | null>

export class BareConvexSyncClient {
  private cachedToken: BareConvexSyncToken | null = null
  private readonly getSyncToken: SyncTokenFetcher
  private readonly fetchImpl: typeof fetch

  constructor(opts: {
    readonly getSyncToken: SyncTokenFetcher
    readonly fetchImpl?: typeof fetch | undefined
  }) {
    this.getSyncToken = opts.getSyncToken
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
  }

  clearToken(): void {
    this.cachedToken = null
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

  private async callConvex<T>(
    endpoint: "query" | "mutation",
    path: string,
    args: Record<string, unknown>
  ): Promise<T | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const grant = await this.resolveToken(attempt > 0)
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
        if (isAuthErr && attempt === 0) {
          this.cachedToken = null
          continue
        }
        return null
      } catch {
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
    const args: Record<string, unknown> = {
      operation: `bare-u:${params.conversationId}:${params.turnId}`,
      conversation: params.conversationId,
      turn: params.turnId,
      compute: "local",
      model: "google/gemini-4-neon",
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
    readonly sourceDevice?: string | undefined
  }): Promise<boolean> {
    const now = Date.now()
    const clippedOutput = clipUtf8Bytes(params.text)
    const events = buildAssistantTurnSyncEvents({
      text: clippedOutput,
      activity: params.activity,
      errorText: params.errorText,
      ending: params.ending,
      createdMs: now
    })
    const args: Record<string, unknown> = {
      operation: `bare-a:${params.conversationId}:${params.turnId}`,
      conversation: params.conversationId,
      turn: params.turnId,
      compute: "local",
      model: "google/gemini-4-neon",
      costMsat: 0,
      sourceDevice: params.sourceDevice ?? detectBareSourceDevice(),
      workspace: params.cwd,
      output: clippedOutput,
      stopReason: params.ending || "finished",
      events
    }
    if (params.errorText.length > 0) {
      args["error"] = clipUtf8Bytes(params.errorText, 16 * 1024)
    }
    const res = await this.callConvex<Record<string, unknown>>("mutation", "sync:applySync", args)
    return res !== null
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

  async loadConversation(conversationId: string): Promise<ReadonlyArray<BareSavedMessage> | null> {
    const id = conversationId.trim()
    if (id.length === 0) return []
    const pageLimit = 250
    const maxPages = 5
    const allEvents: Array<ConvexTurnEventWire> = []
    let afterSeq: number | undefined = undefined

    for (let page = 0; page < maxPages; page += 1) {
      const args: Record<string, unknown> = { conversationId: id, limit: pageLimit }
      if (afterSeq !== undefined) {
        args["afterSeq"] = afterSeq
      }
      const chunk = await this.callConvex<ReadonlyArray<ConvexTurnEventWire>>(
        "query",
        "events:listEvents",
        args
      )
      if (!Array.isArray(chunk)) {
        return page === 0 ? null : mapConvexEventsToBareMessages(allEvents)
      }
      if (chunk.length === 0) break
      allEvents.push(...chunk)
      if (chunk.length < pageLimit) break
      const last = chunk[chunk.length - 1]
      const lastSeq = typeof last?.sequence === "number" ? last.sequence : undefined
      if (lastSeq === undefined || (afterSeq !== undefined && lastSeq <= afterSeq)) break
      afterSeq = lastSeq
    }

    return mapConvexEventsToBareMessages(allEvents)
  }

  async loadLatestConversation(): Promise<{
    readonly conversations: ReadonlyArray<BareConversationSummary>
    readonly conversationId: string
    readonly messages: ReadonlyArray<BareSavedMessage>
  } | null> {
    const conversations = await this.listConversations(50)
    if (conversations === null) return null
    const latest = conversations[0]
    if (!latest) {
      return {
        conversations: [],
        conversationId: "",
        messages: []
      }
    }
    const messages = await this.loadConversation(latest.id)
    return {
      conversations,
      conversationId: latest.id,
      messages: messages ?? []
    }
  }
}
