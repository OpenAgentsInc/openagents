/**
 * Self-contained localhost dev-server URL detector & 1-tap `Preview` trigger (Issue 15049).
 *
 * Scans assistant messages and tool outputs for `http://localhost:<port>`,
 * `http://127.0.0.1:<port>`, and `http://[::1]:<port>` (`1024..65535`), mints a 30-second
 * single-use ticket via `POST /api/session/:id/preview-ticket`, and opens the isolated
 * native ephemeral preview sheet via `"preview.open"`.
 *
 * Zero hex literals, zero ALL-CAPS labels, zero rest descriptions, and `<= 3w` button copy.
 */
import type { Html } from "effect/ui/html"
import { ArcadeButton } from "@openagentsinc/ui"
import { openRemotePreviewSheet, requestHostJson } from "./bridge.ts"

export interface DetectedLocalPreviewTarget {
  readonly port: number
  readonly path: string
  readonly rawUrl: string
  readonly label: string
}

export interface MintedPreviewTicketDto {
  readonly ok: boolean
  readonly ticket: string
  readonly sessionID: string
  readonly port: number
  readonly path: string
  readonly expiresAt: string
  readonly redeemPath: string
}

const LOCALHOST_URL_RE =
  /\bhttp:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{4,5})(\/[^\s"'<>`)\]]*)?/gi

export function extractLocalhostPreviewTargets(
  text: string
): ReadonlyArray<DetectedLocalPreviewTarget> {
  if (!text || !text.includes("://")) return []
  const seen = new Set<string>()
  const out: Array<DetectedLocalPreviewTarget> = []

  LOCALHOST_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null = LOCALHOST_URL_RE.exec(text)
  while (match !== null) {
    const portNum = Number.parseInt(match[1] ?? "", 10)
    if (Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535) {
      let rawPath = (match[2] ?? "/").replace(/[.,;:!?]+$/, "")
      if (!rawPath.startsWith("/") || rawPath.startsWith("//")) {
        rawPath = "/"
      }
      const dedupeKey = `${portNum}:${rawPath}`
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey)
        out.push({
          port: portNum,
          path: rawPath,
          rawUrl: `http://localhost:${portNum}${rawPath}`,
          label: `Preview :${portNum}`
        })
      }
    }
    match = LOCALHOST_URL_RE.exec(text)
  }
  return out
}

export async function mintAndOpenSessionPreview(options: {
  readonly hostId: string
  readonly sessionId: string
  readonly port: number
  readonly path?: string | undefined
  readonly title?: string | undefined
}): Promise<MintedPreviewTicketDto> {
  const { status, data, rawBody } = await requestHostJson<MintedPreviewTicketDto>(
    options.hostId,
    "POST",
    `/api/session/${encodeURIComponent(options.sessionId)}/preview-ticket`,
    {
      body: {
        port: options.port,
        path: options.path ?? "/"
      }
    }
  )
  if (status !== 200 || !data?.ok || !data.redeemPath) {
    let errMsg = `Preview failed (HTTP ${status})`
    try {
      const parsed = JSON.parse(rawBody) as { message?: string }
      if (typeof parsed.message === "string" && parsed.message.length > 0) {
        errMsg = parsed.message
      }
    } catch {
      // ignore
    }
    throw new Error(errMsg)
  }

  await openRemotePreviewSheet({
    hostId: options.hostId,
    ticketUrl: data.redeemPath,
    title: options.title ?? `localhost:${options.port}`
  })
  return data
}

export interface PreviewTriggerBarProps<Msg> {
  readonly targets: ReadonlyArray<DetectedLocalPreviewTarget>
  readonly busyPort?: number | undefined
  readonly onOpenTarget: (target: DetectedLocalPreviewTarget) => Msg
}

export function renderPreviewTriggerBar<Msg>(
  h: Html.H<Msg>,
  props: PreviewTriggerBarProps<Msg>
) {
  if (props.targets.length === 0) return null
  return h.div
    .class("pm-actions-row")
    .attrs({ "data-testid": "preview-trigger-bar" })
    .children(
      ...props.targets.map((target) =>
        ArcadeButton(h, {
          key: `preview-${target.port}-${target.path}`,
          preset: "hud",
          size: "sm",
          loading: props.busyPort === target.port,
          disabled: props.busyPort !== undefined && props.busyPort !== target.port,
          onClick: props.onOpenTarget(target),
          testId: `open-preview-${target.port}`,
          attrs: { "data-variant": "ghost" },
          text: target.label
        })
      )
    )
}

// ---- GH-15069 Preview Runtime Error Capture & Send-to-Chat Helper ----

export type PreviewRuntimeErrorKind =
  | "pageerror"
  | "console.error"
  | "unhandledrejection"

export interface PreviewRuntimeErrorEntry {
  readonly id: string
  readonly kind: PreviewRuntimeErrorKind
  readonly message: string
  readonly source?: string | undefined
  readonly line?: number | undefined
  readonly column?: number | undefined
  readonly stack?: string | undefined
  readonly url?: string | undefined
  readonly timestampMs: number
}

export interface PreviewErrorBufferState {
  readonly entries: ReadonlyArray<PreviewRuntimeErrorEntry>
  readonly maxEntries: number
  readonly nextSeq: number
}

export const DEFAULT_PREVIEW_ERROR_BUFFER_MAX = 20
export const DEFAULT_PREVIEW_ERROR_MESSAGE_MAX_CHARS = 500
export const DEFAULT_PREVIEW_ERROR_STACK_MAX_CHARS = 800

export function createPreviewErrorBuffer(
  maxEntries = DEFAULT_PREVIEW_ERROR_BUFFER_MAX
): PreviewErrorBufferState {
  return {
    entries: [],
    maxEntries: Math.max(1, Math.floor(maxEntries)),
    nextSeq: 1
  }
}

export function normalizePreviewErrorEntry(
  raw: {
    readonly kind: PreviewRuntimeErrorKind
    readonly message: string
    readonly source?: string | undefined
    readonly line?: number | undefined
    readonly column?: number | undefined
    readonly stack?: string | undefined
    readonly url?: string | undefined
    readonly timestampMs?: number | undefined
  },
  id: string
): PreviewRuntimeErrorEntry | undefined {
  const message = raw.message.trim()
  if (message.length === 0) return undefined
  const boundedMessage =
    message.length > DEFAULT_PREVIEW_ERROR_MESSAGE_MAX_CHARS
      ? `${message.slice(0, DEFAULT_PREVIEW_ERROR_MESSAGE_MAX_CHARS)}…`
      : message
  const boundedStack =
    raw.stack && raw.stack.trim().length > 0
      ? raw.stack.trim().slice(0, DEFAULT_PREVIEW_ERROR_STACK_MAX_CHARS)
      : undefined
  return {
    id,
    kind: raw.kind,
    message: boundedMessage,
    ...(raw.source && raw.source.trim().length > 0 ? { source: raw.source.trim() } : {}),
    ...(typeof raw.line === "number" && Number.isFinite(raw.line) ? { line: raw.line } : {}),
    ...(typeof raw.column === "number" && Number.isFinite(raw.column) ? { column: raw.column } : {}),
    ...(boundedStack ? { stack: boundedStack } : {}),
    ...(raw.url && raw.url.trim().length > 0 ? { url: raw.url.trim() } : {}),
    timestampMs: typeof raw.timestampMs === "number" && Number.isFinite(raw.timestampMs)
      ? raw.timestampMs
      : Date.now()
  }
}

export function recordPreviewRuntimeError(
  buffer: PreviewErrorBufferState,
  raw: {
    readonly kind: PreviewRuntimeErrorKind
    readonly message: string
    readonly source?: string | undefined
    readonly line?: number | undefined
    readonly column?: number | undefined
    readonly stack?: string | undefined
    readonly url?: string | undefined
    readonly timestampMs?: number | undefined
  }
): PreviewErrorBufferState {
  const entry = normalizePreviewErrorEntry(raw, `prerr_${buffer.nextSeq}`)
  if (!entry) return buffer
  const nextEntries = [...buffer.entries, entry]
  const trimmed =
    nextEntries.length > buffer.maxEntries
      ? nextEntries.slice(nextEntries.length - buffer.maxEntries)
      : nextEntries
  return {
    ...buffer,
    entries: trimmed,
    nextSeq: buffer.nextSeq + 1
  }
}

export function clearPreviewRuntimeErrors(
  buffer: PreviewErrorBufferState
): PreviewErrorBufferState {
  return {
    ...buffer,
    entries: []
  }
}

export function formatPreviewErrorForChat(
  entry: PreviewRuntimeErrorEntry,
  targetUrl?: string
): string {
  const locParts: Array<string> = []
  if (entry.source) {
    let loc = entry.source
    if (entry.line !== undefined) {
      loc += `:${entry.line}`
      if (entry.column !== undefined) {
        loc += `:${entry.column}`
      }
    }
    locParts.push(loc)
  }
  const url = entry.url ?? targetUrl
  const headerLines = [
    `Preview ${entry.kind}${url ? ` at ${url}` : ""}:`,
    entry.message
  ]
  if (locParts.length > 0) {
    headerLines.push(`Source: ${locParts.join(" ")}`)
  }
  if (entry.stack) {
    headerLines.push(`\`\`\`\n${entry.stack}\n\`\`\``)
  }
  return headerLines.join("\n")
}

export interface PreviewErrorBarProps<Msg> {
  readonly entry: PreviewRuntimeErrorEntry
  readonly errorCount?: number | undefined
  readonly onSendToChat: (entry: PreviewRuntimeErrorEntry) => Msg
  readonly onDismiss?: (() => Msg) | undefined
}

export function renderPreviewErrorBar<Msg>(
  h: Html.H<Msg>,
  props: PreviewErrorBarProps<Msg>
) {
  const summary =
    props.entry.message.length > 72
      ? `${props.entry.message.slice(0, 71)}…`
      : props.entry.message
  const countSuffix =
    props.errorCount !== undefined && props.errorCount > 1
      ? ` (${props.errorCount})`
      : ""

  return h.div
    .class("pm-preview-error-bar")
    .attrs({
      "data-testid": "preview-error-bar",
      "data-error-kind": props.entry.kind,
      role: "status"
    })
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      padding: "8px 10px",
      borderRadius: "8px",
      border: "1px solid var(--oa-hairline)",
      background: "var(--oa-surface-1)",
      color: "var(--oa-ink-primary)"
    })
    .children(
      h.span
        .attrs({
          "data-testid": "preview-error-message",
          style:
            "font-size:12px;line-height:16px;color:var(--oa-sem-alert);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0"
        })
        .children(`${summary}${countSuffix}`),
      h.div
        .style({ display: "inline-flex", alignItems: "center", gap: "6px", flexShrink: "0" })
        .children(
          ArcadeButton(h, {
            key: "send-preview-error",
            preset: "hud",
            size: "sm",
            onClick: props.onSendToChat(props.entry),
            testId: "preview-send-error-btn",
            text: "Send error"
          }),
          props.onDismiss
            ? ArcadeButton(h, {
                key: "dismiss-preview-error",
                preset: "hud",
                size: "sm",
                onClick: props.onDismiss(),
                testId: "preview-dismiss-error-btn",
                attrs: { "data-variant": "ghost" },
                text: "Dismiss"
              })
            : null
        )
    )
}
