import { createHash } from "node:crypto"
import { Data, Effect, Redacted } from "effect"
import type { AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import type { CloudSyncEventInput } from "@openagentsinc/shared/cloud-wire.ts"

export type NotificationTriggerKind =
  | "approval_pending"
  | "waiting_on_user"
  | "ready_for_review"
  | "turn_completed"
  | "turn_failed"
  | "turn_started"
  | "turn_cancelled"
  | "resolved"
import {
  redactProviderSecrets,
  sanitizeProviderShortText,
  validateProviderBaseUrl
} from "@openagentsinc/shared/provider-security.ts"

/**
 * Shared security, SSRF validation, credential redaction, PR link extraction,
 * and SSE parsing primitives for Control-Plane Remote Agent Loop Adapters (#46 / ACP-5).
 */

export type RemoteRuntimeErrorCode =
  | "ssrf_blocked"
  | "invalid_url"
  | "invalid_input"
  | "unsupported_runtime"
  | "auth_required"
  | "invalid_signature"
  | "upstream_error"
  | "protocol_error"
  | "connection_failed"
  | "timeout"
  | "cancelled"
  | "not_found"
  | "webhook_unconfigured"

export class RemoteRuntimeError extends Data.TaggedError("RemoteRuntimeError")<{
  readonly code: RemoteRuntimeErrorCode
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 502, code: RemoteRuntimeErrorCode = "upstream_error") {
    super({ message: sanitizeProviderShortText(message, 512) || "Remote runtime error.", status, code })
  }
}

export interface ValidateRemoteUrlOptions {
  readonly protocolKind: "http" | "ws"
  /**
   * Explicit opt-in ONLY for deterministic local test harnesses. NEVER defaults
   * to `true`. Even when enabled, still strictly blocks cloud metadata
   * (`169.254.169.254`), private RFC 1918 networks (`10/8`, `172.16/12`,
   * `192.168/16`), IPv6 unique-local (`fc00::/7`), non-http(s)/ws(s) schemes,
   * embedded credentials, query strings, and fragments.
   */
  readonly allowLoopbackForTest?: boolean | undefined
  /**
   * Explicit opt-in ONLY for verified Desktop Host Bridge loopback tunnels
   * (e.g. desktop-scoped OpenClaw Gateway on `127.0.0.1` tunneled via `DesktopHostHub`).
   */
  readonly allowDesktopBridgeLoopbackTunnel?: boolean | undefined
}

const CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/
const STRICT_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"])

export const isStrictLoopbackHost = (hostname: string): boolean =>
  STRICT_LOOPBACK_HOSTS.has(hostname.trim().toLowerCase())

/**
 * Strict SSRF validator for all remote external agent adapters (`Devin`, `OpenClaw`,
 * `Hermes / OpenAI-Compat`, `A2A`).
 *
 * Delegates all non-loopback public host validation directly to
 * `validateProviderBaseUrl` from `src/shared/provider-security.ts` so every
 * loopback, RFC 1918, CGNAT, link-local / cloud metadata (`169.254.169.254`),
 * IPv6 ULA (`fc00::/7`), IPv4-mapped IPv6 (`::ffff:...`), internal DNS suffix,
 * credential-bearing, and non-TLS URL is rejected uniformly.
 */
export const validateRemoteRuntimeUrl = (
  rawUrl: string,
  opts: ValidateRemoteUrlOptions
): Effect.Effect<string, RemoteRuntimeError> =>
  Effect.suspend(() => {
    const trimmed = rawUrl.trim()
    if (trimmed.length === 0 || trimmed.length > 2048 || CONTROL_OR_SPACE_RE.test(trimmed)) {
      return Effect.fail(
        new RemoteRuntimeError(
          `Remote endpoint URL must be a valid ${opts.protocolKind === "ws" ? "wss://" : "https://"} URL without whitespace or control characters.`,
          400,
          "ssrf_blocked"
        )
      )
    }
    if (trimmed.includes("?") || trimmed.includes("#")) {
      return Effect.fail(
        new RemoteRuntimeError(
          "Remote endpoint URL must not contain a query string or fragment.",
          400,
          "ssrf_blocked"
        )
      )
    }

    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      return Effect.fail(
        new RemoteRuntimeError("Remote endpoint URL is not a valid URL.", 400, "ssrf_blocked")
      )
    }

    const proto = parsed.protocol.toLowerCase()
    const loopbackOptIn =
      opts.allowLoopbackForTest === true || opts.allowDesktopBridgeLoopbackTunnel === true

    if (opts.protocolKind === "http") {
      if (proto !== "https:" && proto !== "http:") {
        return Effect.fail(
          new RemoteRuntimeError(
            `Remote HTTP endpoint URL rejected disallowed scheme "${proto}". Only https:// is allowed.`,
            400,
            "ssrf_blocked"
          )
        )
      }
    } else {
      if (proto !== "wss:" && proto !== "ws:") {
        return Effect.fail(
          new RemoteRuntimeError(
            `Remote WebSocket endpoint URL rejected disallowed scheme "${proto}". Only wss:// is allowed.`,
            400,
            "ssrf_blocked"
          )
        )
      }
    }

    if (parsed.username !== "" || parsed.password !== "") {
      return Effect.fail(
        new RemoteRuntimeError(
          "Remote endpoint URL must not contain embedded credentials.",
          400,
          "ssrf_blocked"
        )
      )
    }
    if (parsed.search !== "" || parsed.hash !== "") {
      return Effect.fail(
        new RemoteRuntimeError(
          "Remote endpoint URL must not contain a query string or fragment.",
          400,
          "ssrf_blocked"
        )
      )
    }

    const normalizedPath = parsed.pathname.replace(/\/+$/, "")

    if (loopbackOptIn && isStrictLoopbackHost(parsed.hostname)) {
      return Effect.succeed(`${proto}//${parsed.host}${normalizedPath}`)
    }

    if (opts.protocolKind === "http" && proto !== "https:") {
      return Effect.fail(
        new RemoteRuntimeError(
          "Remote HTTP endpoint URL must use TLS (https://).",
          400,
          "ssrf_blocked"
        )
      )
    }
    if (opts.protocolKind === "ws" && proto !== "wss:") {
      return Effect.fail(
        new RemoteRuntimeError(
          "Remote WebSocket endpoint URL must use TLS (wss://).",
          400,
          "ssrf_blocked"
        )
      )
    }

    const httpsCheckTarget =
      opts.protocolKind === "ws"
        ? `https://${parsed.host}${normalizedPath}`
        : `https://${parsed.host}${normalizedPath}`

    const checked = validateProviderBaseUrl(httpsCheckTarget)
    if (!checked.ok) {
      return Effect.fail(new RemoteRuntimeError(checked.message, 400, "ssrf_blocked"))
    }

    return Effect.succeed(`${proto}//${parsed.host}${normalizedPath}`)
  })

// ---- Server-Side Credential Types (NEVER serialized, logged, or persisted) ----

export interface ResolvedRemoteCredentials {
  readonly bearerToken?: Redacted.Redacted<string> | undefined
  readonly apiKey?: Redacted.Redacted<string> | undefined
  readonly deviceKey?: Redacted.Redacted<string> | undefined
  readonly webhookSecret?: Redacted.Redacted<string> | undefined
  readonly headers?: Readonly<Record<string, Redacted.Redacted<string>>> | undefined
}

export type RemoteCredentialResolver = (input: {
  readonly accountId: string
  readonly runtime: AgentRuntimeRecord
  readonly sessionId?: string | undefined
}) => Effect.Effect<ResolvedRemoteCredentials, RemoteRuntimeError>

// ---- Canonical Event & Mobile Push Emission Hooks ----

export interface RemotePushNotificationInput {
  readonly triggerKind: NotificationTriggerKind
  readonly threadTitle?: string | undefined
  readonly detail?: string | undefined
  readonly ticket?: number | undefined
  readonly discriminator?: string | undefined
}

export interface RemoteEventSink {
  readonly emitEvent: (
    event: CloudSyncEventInput,
    meta?: {
      readonly sourceDevice?: string | undefined
      readonly model?: string | undefined
    }
  ) => Effect.Effect<void, RemoteRuntimeError>
  readonly notifyPush?: (
    input: RemotePushNotificationInput
  ) => Effect.Effect<void>
}

/**
 * Sanitizes a canonical event before it touches `SessionEventStore` so no
 * credential, bearer token, or API key can ever be persisted into transcripts.
 */
export const sanitizeCloudEventInputForStorage = (
  ev: CloudSyncEventInput
): CloudSyncEventInput => ({
  ...ev,
  ...(ev.text !== undefined ? { text: redactProviderSecrets(ev.text) } : {}),
  ...(ev.toolArgs !== undefined ? { toolArgs: redactProviderSecrets(ev.toolArgs) } : {}),
  ...(ev.diff !== undefined ? { diff: redactProviderSecrets(ev.diff) } : {}),
  ...(ev.options !== undefined
    ? { options: ev.options.map((opt) => sanitizeProviderShortText(opt, 160)) }
    : {})
})

// ---- Safe Outbound HTTP Header Builder ----

const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade"
])

export const mergeSafeOutboundHeaders = (input: {
  readonly base?: Readonly<Record<string, string>> | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly secretHeaders?: Readonly<Record<string, Redacted.Redacted<string>>> | undefined
  readonly bearerToken?: Redacted.Redacted<string> | undefined
  readonly apiKey?: Redacted.Redacted<string> | undefined
}): Record<string, string> => {
  const out: Record<string, string> = {}

  const setSafe = (rawName: string, rawVal: string) => {
    const name = rawName.trim()
    if (!name || name.length > 128 || !HEADER_NAME_RE.test(name)) return
    const lower = name.toLowerCase()
    if (FORBIDDEN_CUSTOM_HEADERS.has(lower)) return
    const val = rawVal.replace(/[\r\n\0]+/g, " ").trim()
    if (val.length === 0 || val === "[REDACTED]") return
    out[name] = val
  }

  if (input.base) {
    for (const [k, v] of Object.entries(input.base)) {
      setSafe(k, v)
    }
  }
  if (input.extraHeaders) {
    for (const [k, v] of Object.entries(input.extraHeaders)) {
      setSafe(k, v)
    }
  }
  if (input.secretHeaders) {
    for (const [k, v] of Object.entries(input.secretHeaders)) {
      setSafe(k, Redacted.value(v))
    }
  }
  const token = input.bearerToken ?? input.apiKey
  if (token !== undefined) {
    const raw = Redacted.value(token).trim()
    if (raw.length > 0 && !Object.keys(out).some((k) => k.toLowerCase() === "authorization")) {
      out["Authorization"] = raw.toLowerCase().startsWith("bearer ") ? raw : `Bearer ${raw}`
    }
  }
  return out
}

// ---- GitHub Pull Request Link Extraction ----

export interface ExtractedPullRequestLink {
  readonly url: string
  readonly owner: string
  readonly repo: string
  readonly number: number
  readonly title?: string | undefined
  readonly state?: string | undefined
}

const GITHUB_PR_URL_RE =
  /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:\/[A-Za-z0-9_./#?-]*)?/gi

export const parseGitHubPullRequestUrl = (
  rawUrl: string,
  extra?: { readonly title?: string | undefined; readonly state?: string | undefined }
): ExtractedPullRequestLink | null => {
  const trimmed = rawUrl.trim()
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/i.exec(
    trimmed
  )
  if (!m) return null
  const owner = m[1]!
  const repo = m[2]!
  const num = Number.parseInt(m[3]!, 10)
  if (!Number.isSafeInteger(num) || num <= 0) return null
  const canonicalUrl = `https://github.com/${owner}/${repo}/pull/${num}`
  return {
    url: canonicalUrl,
    owner,
    repo,
    number: num,
    ...(extra?.title && extra.title.trim().length > 0 ? { title: extra.title.trim() } : {}),
    ...(extra?.state && extra.state.trim().length > 0 ? { state: extra.state.trim() } : {})
  }
}

export const extractGitHubPullRequestLinksFromText = (
  text: string
): ReadonlyArray<ExtractedPullRequestLink> => {
  if (!text || !text.includes("github.com")) return []
  const seen = new Set<string>()
  const out: Array<ExtractedPullRequestLink> = []
  GITHUB_PR_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = GITHUB_PR_URL_RE.exec(text)) !== null) {
    const parsed = parseGitHubPullRequestUrl(match[0]!)
    if (parsed && !seen.has(parsed.url)) {
      seen.add(parsed.url)
      out.push(parsed)
    }
  }
  return out
}

export const extractPullRequestLinksFromUnknown = (
  value: unknown,
  seen = new Set<string>(),
  depth = 0
): Array<ExtractedPullRequestLink> => {
  if (depth > 8 || value === null || value === undefined) return []
  const out: Array<ExtractedPullRequestLink> = []

  const addLink = (link: ExtractedPullRequestLink | null) => {
    if (link && !seen.has(link.url)) {
      seen.add(link.url)
      out.push(link)
    }
  }

  if (typeof value === "string") {
    for (const link of extractGitHubPullRequestLinksFromText(value)) {
      addLink(link)
    }
    return out
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      out.push(...extractPullRequestLinksFromUnknown(item, seen, depth + 1))
    }
    return out
  }

  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const title = typeof rec["title"] === "string" ? rec["title"] : undefined
    const state = typeof rec["state"] === "string" ? rec["state"] : undefined
    for (const key of ["url", "pr_url", "prUrl", "pull_request_url", "pullRequestUrl", "html_url"]) {
      const candidate = rec[key]
      if (typeof candidate === "string") {
        addLink(parseGitHubPullRequestUrl(candidate, { title, state }))
      }
    }
    for (const v of Object.values(rec)) {
      out.push(...extractPullRequestLinksFromUnknown(v, seen, depth + 1))
    }
  }

  return out
}

export const makePullRequestArtifactEvent = (
  pr: ExtractedPullRequestLink,
  createdAtMs = Date.now()
): CloudSyncEventInput => ({
  kind: "tool_result",
  toolId: `pr:${pr.owner}/${pr.repo}#${pr.number}`,
  toolName: "github_pull_request",
  toolArgs: JSON.stringify(pr),
  text: pr.url,
  failed: false,
  createdAtMs
})

// ---- Incremental Server-Sent Events (SSE) Stream Parser ----

export interface ParsedSseFrame {
  readonly event?: string | undefined
  readonly id?: string | undefined
  readonly data: string
}

/**
 * Incrementally parses an HTTP `Response` body containing `text/event-stream`
 * SSE frames, safely handling arbitrary TCP chunk splits, `\r\n` / `\n` line
 * endings, multi-line `data:` fields, comments, and `AbortSignal` cancellation.
 */
export const consumeSseResponse = async (
  response: Response,
  onFrame: (frame: ParsedSseFrame) => void | Promise<void>,
  signal?: AbortSignal
): Promise<void> => {
  const body = response.body
  if (!body) return
  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8")
  let buffer = ""
  let currentEvent: string | undefined
  let currentId: string | undefined
  let dataLines: Array<string> = []

  const flushFrame = async () => {
    if (dataLines.length === 0) {
      currentEvent = undefined
      currentId = undefined
      return
    }
    const frame: ParsedSseFrame = {
      ...(currentEvent !== undefined ? { event: currentEvent } : {}),
      ...(currentId !== undefined ? { id: currentId } : {}),
      data: dataLines.join("\n")
    }
    currentEvent = undefined
    currentId = undefined
    dataLines = []
    await onFrame(frame)
  }

  const processLine = async (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (line.length === 0) {
      await flushFrame()
      return
    }
    if (line.startsWith(":")) {
      return
    }
    const colonIdx = line.indexOf(":")
    const field = colonIdx >= 0 ? line.slice(0, colonIdx) : line
    let value = colonIdx >= 0 ? line.slice(colonIdx + 1) : ""
    if (value.startsWith(" ")) {
      value = value.slice(1)
    }
    if (field === "data") {
      dataLines.push(value)
    } else if (field === "event") {
      currentEvent = value
    } else if (field === "id") {
      currentId = value
    }
  }

  try {
    while (true) {
      if (signal?.aborted) {
        const err = new Error("SSE stream cancelled")
        err.name = "AbortError"
        throw err
      }
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newlineIdx = buffer.indexOf("\n")
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx)
        buffer = buffer.slice(newlineIdx + 1)
        await processLine(line)
        newlineIdx = buffer.indexOf("\n")
      }
    }
    buffer += decoder.decode()
    if (buffer.length > 0) {
      for (const line of buffer.split("\n")) {
        await processLine(line)
      }
    }
    await flushFrame()
  } finally {
    try {
      await reader.cancel()
    } catch {
      // ignore close race
    }
  }
}

export const sha256Hex = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex")

export const asJsonRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
