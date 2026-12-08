// Firm reason: 1 (Effect v4 Gmail API adapter for user-authorized [ASK] sending and thread reply polling, #14491).
import { Effect } from "effect"

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me"
const GMAIL_TIMEOUT_MS = 10_000

export interface GmailFetchFn {
  (input: string | URL, init?: RequestInit): Promise<Response>
}

export interface SendGmailAskInput {
  readonly accessToken: string
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
  readonly interactionId: string
  readonly fromEmail?: string | undefined
}

export interface SendGmailAskResult {
  readonly delivered: boolean
  readonly messageId?: string | undefined
  readonly threadId?: string | undefined
  readonly error?: string | undefined
}

export interface GmailThreadReply {
  readonly messageId: string
  readonly threadId: string
  readonly sender: string
  readonly text: string
  readonly receivedAtMs: number
}

const toBase64Url = (raw: string): string =>
  Buffer.from(raw, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")

const decodeBase64Url = (raw: string): string => {
  const padded = raw.replace(/-/g, "+").replace(/_/g, "/")
  return Buffer.from(padded, "base64").toString("utf8")
}

const sanitizeHeaderValue = (raw: string): string =>
  raw.replace(/[\r\n]+/g, " ").trim()

/**
 * Build an RFC 2822 multipart/alternative email suitable for Gmail `messages.send`.
 */
export const buildGmailRawMimeMessage = (input: {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
  readonly interactionId: string
  readonly fromEmail?: string | undefined
}): string => {
  const boundary = `oa_ask_${input.interactionId.replace(/[^A-Za-z0-9]/g, "").slice(0, 16) || "mime"}`
  const headers = [
    ...(input.fromEmail ? [`From: ${sanitizeHeaderValue(input.fromEmail)}`] : []),
    `To: ${sanitizeHeaderValue(input.to)}`,
    `Subject: ${sanitizeHeaderValue(input.subject)}`,
    `X-OpenAgents-Interaction-Id: ${sanitizeHeaderValue(input.interactionId)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`
  ]
  return [
    headers.join("\r\n"),
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    input.text,
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    input.html,
    "",
    `--${boundary}--`
  ].join("\r\n")
}

interface GmailMessagePart {
  readonly mimeType?: string
  readonly body?: { readonly data?: string }
  readonly parts?: ReadonlyArray<GmailMessagePart>
}

interface RawGmailMessage {
  readonly id?: string
  readonly threadId?: string
  readonly internalDate?: string
  readonly snippet?: string
  readonly payload?: {
    readonly headers?: ReadonlyArray<{ readonly name?: string; readonly value?: string }>
    readonly mimeType?: string
    readonly body?: { readonly data?: string }
    readonly parts?: ReadonlyArray<GmailMessagePart>
  }
}

const extractPlainTextFromPart = (part?: GmailMessagePart): string => {
  if (!part) return ""
  if (part.mimeType === "text/plain" && part.body?.data) {
    return decodeBase64Url(part.body.data).trim()
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      const found = extractPlainTextFromPart(child)
      if (found.length > 0) return found
    }
  }
  if (part.body?.data) {
    return decodeBase64Url(part.body.data)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  }
  return ""
}

const stripQuotedReplyLines = (raw: string): string => {
  const lines = raw.split(/\r?\n/)
  const kept: Array<string> = []
  for (const line of lines) {
    if (/^On .+ wrote:\s*$/i.test(line.trim())) break
    if (/^>/.test(line.trim())) continue
    kept.push(line)
  }
  return kept.join("\n").trim() || raw.trim()
}

export const sendGmailAsk = (
  input: SendGmailAskInput,
  fetchImpl: GmailFetchFn = fetch
): Effect.Effect<SendGmailAskResult> =>
  Effect.tryPromise({
    try: async () => {
      const mime = buildGmailRawMimeMessage(input)
      const res = await fetchImpl(`${GMAIL_API_BASE}/messages/send`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${input.accessToken}`,
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({ raw: toBase64Url(mime) }),
        signal: AbortSignal.timeout(GMAIL_TIMEOUT_MS)
      })
      if (!res.ok) {
        const errBody = await res.text().catch(() => "")
        return {
          delivered: false,
          error: `Gmail HTTP ${res.status}: ${errBody.slice(0, 200)}`
        }
      }
      const json = (await res.json().catch(() => ({}))) as {
        readonly id?: unknown
        readonly threadId?: unknown
      }
      return {
        delivered: true,
        ...(typeof json.id === "string" ? { messageId: json.id } : {}),
        ...(typeof json.threadId === "string" ? { threadId: json.threadId } : {})
      }
    },
    catch: (err) => ({
      delivered: false,
      error: err instanceof Error ? err.message : String(err)
    })
  }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))

export const pollGmailThreadReplies = (
  input: {
    readonly accessToken: string
    readonly threadId: string
    readonly sentMessageId?: string | undefined
    readonly selfEmail?: string | undefined
  },
  fetchImpl: GmailFetchFn = fetch
): Effect.Effect<ReadonlyArray<GmailThreadReply>> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetchImpl(
        `${GMAIL_API_BASE}/threads/${encodeURIComponent(input.threadId)}?format=full`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${input.accessToken}`,
            accept: "application/json"
          },
          signal: AbortSignal.timeout(GMAIL_TIMEOUT_MS)
        }
      )
      if (!res.ok) return []
      const json = (await res.json().catch(() => ({}))) as {
        readonly messages?: ReadonlyArray<RawGmailMessage>
      }
      const selfLower = (input.selfEmail ?? "").trim().toLowerCase()
      const replies: Array<GmailThreadReply> = []
      let seenSent = !input.sentMessageId
      for (const msg of json.messages ?? []) {
        const msgId = typeof msg.id === "string" ? msg.id : ""
        if (!msgId) continue
        if (input.sentMessageId && msgId === input.sentMessageId) {
          seenSent = true
          continue
        }
        if (!seenSent) continue
        const fromHeader =
          msg.payload?.headers?.find((h) => (h.name ?? "").toLowerCase() === "from")?.value ?? ""
        if (selfLower.length > 0 && fromHeader.toLowerCase().includes(selfLower)) {
          continue
        }
        const rawBody =
          extractPlainTextFromPart(msg.payload) || (typeof msg.snippet === "string" ? msg.snippet : "")
        const cleanBody = stripQuotedReplyLines(rawBody)
        if (cleanBody.length === 0) continue
        const parsedMs = Number.parseInt(String(msg.internalDate ?? ""), 10)
        replies.push({
          messageId: msgId,
          threadId: input.threadId,
          sender: fromHeader.trim() || "Email respondent",
          text: cleanBody,
          receivedAtMs: Number.isFinite(parsedMs) ? parsedMs : Date.now()
        })
      }
      return replies
    },
    catch: () => [] as ReadonlyArray<GmailThreadReply>
  }).pipe(Effect.catch(() => Effect.succeed([] as ReadonlyArray<GmailThreadReply>)))
