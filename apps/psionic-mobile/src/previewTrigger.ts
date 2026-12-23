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
