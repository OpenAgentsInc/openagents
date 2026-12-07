// Firm reason: 6 (Electron main enrolled Desktop host consult_read handler with DisclosurePolicy redaction & row bounds, #14386).
import type { DesktopConsultReadRequest } from "@openagentsinc/shared/desktop-host.ts"
import {
  handleDesktopChatsRequest,
  scrubChatSecrets,
  type DesktopChatsOptions,
  type DesktopChatsResponse
} from "@openagentsinc/shared/node/desktop-chat-history.ts"

export interface DesktopConsultReadPolicy {
  readonly allowConsultRead: boolean
  readonly redactedFields?: ReadonlyArray<string> | undefined
  readonly maxRows?: number | undefined
}

export interface DesktopConsultReadOutcome {
  readonly ok: boolean
  readonly refused: boolean
  readonly refusalCode?: "chats_read_disabled" | "missing_right" | "malformed" | undefined
  readonly error?: string | undefined
  readonly redactedFieldCount: number
  readonly response?: DesktopChatsResponse | undefined
}

export const applyFieldRedactionToSnippet = (
  raw: string,
  redactedFields: ReadonlyArray<string>
): { readonly text: string; readonly count: number } => {
  let out = scrubChatSecrets(raw)
  let count = 0
  for (const field of redactedFields) {
    const clean = field.trim()
    if (!clean) continue
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const kvRe = new RegExp(`("${escaped}"\\s*:\\s*"|${escaped}\\s*[:=]\\s*)([^"\\s,;}\\]]+)`, "gi")
    out = out.replace(kvRe, (_m, prefix: string) => {
      count += 1
      return `${prefix}[REDACTED]`
    })
  }
  return { text: out, count }
}

export const handleEnrolledDesktopConsultRead = (
  req: DesktopConsultReadRequest,
  policy: DesktopConsultReadPolicy,
  chatOpts?: DesktopChatsOptions | undefined
): DesktopConsultReadOutcome => {
  if (!policy.allowConsultRead) {
    return {
      ok: false,
      refused: true,
      refusalCode: "chats_read_disabled",
      error: "Enrolled Desktop host has consult_read disabled.",
      redactedFieldCount: 0
    }
  }
  const maxRows = Math.max(1, Math.min(30, Math.floor(policy.maxRows ?? req.limit ?? 10)))
  const boundedReq =
    req.action === "search"
      ? {
          action: "search" as const,
          query: String(req.query ?? "").trim(),
          ...(req.source ? { source: req.source } : {}),
          limit: maxRows
        }
      : req.action === "list"
        ? {
            action: "list" as const,
            ...(req.source ? { source: req.source } : {}),
            limit: maxRows
          }
        : {
            action: "read" as const,
            chatId: String(req.chatId ?? "").trim(),
            ...(req.source === "antigravity" || req.source === "openagents"
              ? { source: req.source }
              : {}),
            ...(req.tail !== undefined ? { tail: req.tail } : {}),
            ...(req.maxChars !== undefined ? { maxChars: req.maxChars } : {})
          }

  const rawResp = handleDesktopChatsRequest(boundedReq, chatOpts)
  if (!rawResp.ok) {
    return {
      ok: false,
      refused: false,
      error: rawResp.error,
      redactedFieldCount: 0,
      response: rawResp
    }
  }

  const redactedFields = policy.redactedFields ?? []
  let redactedFieldCount = 0

  if (rawResp.action === "search") {
    const hits = rawResp.hits.slice(0, maxRows).map((hit) => {
      const titleR = applyFieldRedactionToSnippet(hit.title, redactedFields)
      const prevR = applyFieldRedactionToSnippet(hit.preview, redactedFields)
      const snipR = applyFieldRedactionToSnippet(hit.matchSnippet, redactedFields)
      redactedFieldCount += titleR.count + prevR.count + snipR.count
      return {
        ...hit,
        title: titleR.text,
        preview: prevR.text,
        matchSnippet: snipR.text
      }
    })
    return {
      ok: true,
      refused: false,
      redactedFieldCount,
      response: { ...rawResp, hits }
    }
  }

  if (rawResp.action === "list") {
    const chats = rawResp.chats.slice(0, maxRows).map((chat) => {
      const titleR = applyFieldRedactionToSnippet(chat.title, redactedFields)
      const prevR = applyFieldRedactionToSnippet(chat.preview, redactedFields)
      redactedFieldCount += titleR.count + prevR.count
      return {
        ...chat,
        title: titleR.text,
        preview: prevR.text
      }
    })
    return {
      ok: true,
      refused: false,
      redactedFieldCount,
      response: { ...rawResp, chats }
    }
  }

  const messages = rawResp.chat.messages.slice(-maxRows).map((msg) => {
    const r = applyFieldRedactionToSnippet(msg.text, redactedFields)
    redactedFieldCount += r.count
    return { ...msg, text: r.text }
  })
  return {
    ok: true,
    refused: false,
    redactedFieldCount,
    response: {
      ...rawResp,
      chat: {
        ...rawResp.chat,
        returnedMessages: messages.length,
        messages
      }
    }
  }
}
