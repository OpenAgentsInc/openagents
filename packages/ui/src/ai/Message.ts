import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { extractMessageFromRawBody } from "@openagentsinc/shared/error-format.ts"
import { GoalVerificationReport } from "@openagentsinc/shared/goal-verification.ts"
import {
  formatCapabilityProvenancePill,
  formatUsdMicrosExact,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { InferenceStats } from "@openagentsinc/shared/wire.ts"
import { CopyButton } from "../Button.ts"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { primitiveButton } from "../primitives/ControlPrimitives.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { checkWordBudget } from "../WordBudget.ts"
import { plainStatusLine, statusLineDetail } from "./statusLine.ts"

/**
 * Formats per-turn under-message metadata identically to OpenAgents Desktop's
 * `cp_turn_info_text`: `[<provider> · ]<model> · <X.Y> tok/s · <Nms|X.Ys> TTFT`.
 */
export const formatTurnInfoText = (opts: {
  readonly providerLabel?: string | undefined
  readonly modelLabel?: string | undefined
  readonly stats?: InferenceStats | null | undefined
  readonly ending?: string | null | undefined
}): string | undefined => {
  const parts: Array<string> = []
  const provider = opts.providerLabel?.trim() ?? ""
  const model = opts.modelLabel?.trim() ?? ""
  if (
    provider.length > 0 &&
    provider !== "OpenAgents Managed" &&
    !model.toLowerCase().includes(provider.toLowerCase())
  ) {
    parts.push(provider)
  }
  if (model.length > 0) parts.push(model)
  const stats = opts.stats
  if (stats) {
    if (stats.fastPath) {
      const fp = stats.fastPath
      const modeLabel =
        fp.tier === "reflex_canned"
          ? "Instant"
          : fp.tier === "lookup_template"
            ? fp.lookupProvider && fp.lookupProvider !== "none"
              ? `Fast Lookup (${fp.lookupProvider.replace(/_readonly$|_status$/, "")})`
              : "Fast Lookup"
            : "Fast Route"
      parts.push(modeLabel)
      const ms = Math.max(1, Math.round(fp.elapsedMs > 0 ? fp.elapsedMs : stats.ttftMs))
      parts.push(`${ms}ms`)
    } else {
      if (stats.decodeMs > 0 && stats.outputTokens > 0) {
        const tpsX10 = Math.max(
          1,
          Math.floor((stats.outputTokens * 10000 + stats.decodeMs / 2) / stats.decodeMs)
        )
        parts.push(`${Math.floor(tpsX10 / 10)}.${tpsX10 % 10} tok/s`)
      }
      if (stats.ttftMs > 0) {
        if (stats.ttftMs < 1000) {
          parts.push(`${Math.round(stats.ttftMs)}ms TTFT`)
        } else {
          const ds = Math.floor((stats.ttftMs + 50) / 100)
          parts.push(`${Math.floor(ds / 10)}.${ds % 10}s TTFT`)
        }
      }
    }
  }
  const ending = opts.ending?.trim() ?? ""
  const endingLower = ending.toLowerCase()
  if (ending.length > 0 && endingLower !== "finished" && endingLower !== "done") {
    parts.push(ending)
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}

export type MessageAlign = "start" | "end"
export type BubbleVariant = "default" | "secondary" | "muted" | "outline" | "ghost" | "destructive"

export const MessageGroup = <Msg>(
  h: Html.H<Msg>,
  options?: { readonly className?: string | undefined }
) =>
  h.div
    .attrs({ "data-slot": "message-group" })
    .class(options?.className ?? "")

export const Message = <Msg>(
  h: Html.H<Msg>,
  options?: {
    readonly align?: MessageAlign | undefined
    readonly className?: string | undefined
    readonly attrs?: Record<string, string | undefined> | undefined
  }
) =>
  h.article
    .attrs({
      "data-slot": "message",
      "data-align": options?.align ?? "start",
      ...options?.attrs
    })
    .class(options?.className ?? "")

export const MessageContent = <Msg>(
  h: Html.H<Msg>,
  options?: { readonly className?: string | undefined }
) =>
  h.div
    .attrs({ "data-slot": "message-content" })
    .class(options?.className ?? "")

export const MessageHeader = <Msg>(
  h: Html.H<Msg>,
  options?: { readonly className?: string | undefined }
) =>
  h.div
    .attrs({ "data-slot": "message-header" })
    .class(options?.className ?? "")

export const MessageFooter = <Msg>(
  h: Html.H<Msg>,
  options?: {
    readonly align?: MessageAlign | undefined
    readonly alwaysVisible?: boolean | undefined
    readonly className?: string | undefined
  }
) =>
  h.div
    .attrs({
      "data-slot": "message-footer",
      "data-align": options?.align,
      "data-visible": options?.alwaysVisible ? "true" : undefined
    })
    .class(options?.className ?? "")

export const MessageLaneButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly icon: IconName
    readonly label: string
    readonly title?: string | undefined
    readonly active?: boolean | undefined
    readonly testId?: string | undefined
    readonly onClick: Msg
  }
) =>
  primitiveButton(h)
    .attrs({
      type: "button",
      "data-slot": "message-lane-btn",
      "data-active": options.active ? "true" : undefined,
      "aria-label": options.label,
      title: options.title ?? options.label,
      "data-testid": options.testId
    })
    .on("click", options.onClick)
    .children(Icon(h, { name: options.icon, size: 14 }))

const MessageInfoToggleProps = Schema.Struct({
  infoText: Schema.String,
  verification: Schema.optional(GoalVerificationReport)
})

const MessageInfoToggleModel = Schema.Struct({
  open: Schema.Boolean
})

const MessageInfoToggleMessage = UiSchema.TaggedEnum({
  Toggled: {}
})

const renderVerificationReceiptsDrawer = <Msg>(
  h: Html.H<Msg>,
  report: GoalVerificationReport
) => {
  const stageA = report.stageA
  const stageB = report.stageB
  return h.div
    .attrs({
      "data-slot": "message-verification-drawer",
      "data-testid": "message-verification-receipts",
      "data-status": report.status
    })
    .class(
      "mt-1.5 flex w-full max-w-2xl flex-col gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2.5 oa-text-12 text-secondary"
    )
    .children(
      h.div
        .class("flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-1.5")
        .children(
          h.span
            .attrs({ "data-testid": "verification-status-summary" })
            .class("font-medium text-primary")
            .children(
              `Verification · ${report.status} · iter ${report.iteration}/${report.maxIterations}`
            ),
          h.span.class("font-mono text-tertiary").children(report.goalId)
        ),
      h.div.class("flex flex-col gap-1").children(
        h.div
          .attrs({ "data-testid": "verification-stage-a" })
          .class("font-medium text-primary")
          .children(
            `Stage A — Deterministic Oracles (${stageA.passed ? "passed" : "failed"})`
          ),
        ...stageA.checks.map((check) =>
          h.div
            .attrs({
              "data-testid": `verification-check-${check.receiptId}`,
              "data-passed": String(check.passed)
            })
            .class("flex flex-col gap-0.5 rounded border border-subtle bg-surface px-2 py-1.5")
            .children(
              h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                h.span
                  .class(check.passed ? "font-medium text-primary" : "font-medium text-danger")
                  .children(`${check.passed ? "PASS" : "FAIL"} · ${check.label}`),
                h.span.class("font-mono text-tertiary").children(check.receiptId)
              ),
              h.div.class("text-secondary").children(check.summary),
              check.command
                ? h.div
                    .class("font-mono text-tertiary")
                    .children(
                      `$ ${check.command}${check.exitCode !== undefined && check.exitCode !== null ? ` (exit ${check.exitCode})` : ""}`
                    )
                : null,
              check.branch
                ? h.div
                    .class("font-mono text-tertiary")
                    .children(
                      `git: ${check.branch}${check.headSha ? ` @ ${check.headSha.slice(0, 12)}` : ""}${check.pushed !== undefined ? ` · pushed=${check.pushed ? "yes" : "no"}` : ""}`
                    )
                : null,
              check.filePath
                ? h.div
                    .class("font-mono text-tertiary")
                    .children(
                      `file: ${check.filePath}${check.fileSizeBytes !== undefined ? ` (${check.fileSizeBytes} bytes)` : ""}`
                    )
                : null
            )
        )
      ),
      stageB !== undefined
        ? h.div
            .attrs({ "data-testid": "verification-stage-b" })
            .class("flex flex-col gap-1 border-t border-subtle pt-1.5")
            .children(
              h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                h.span
                  .class(
                    stageB.verdict === "approved"
                      ? "font-medium text-primary"
                      : "font-medium text-danger"
                  )
                  .children(
                    `Stage B (${stageB.verdict}${stageB.readOnlyEnforced ? " · RO" : ""})`
                  ),
                h.span.class("font-mono text-tertiary").children(stageB.receiptId)
              ),
              h.div.class("text-secondary").children(stageB.summary),
              stageB.citedReceipts.length > 0
                ? h.div
                    .attrs({ "data-testid": "verification-cited-receipts" })
                    .class("text-tertiary")
                    .children(`Cited receipts: ${stageB.citedReceipts.join(", ")}`)
                : null,
              stageB.failClosedReason
                ? h.div
                    .class("text-danger")
                    .children(`Fail-closed: ${stageB.failClosedReason}`)
                : null
            )
        : null,
      report.failureChecklist.length > 0
        ? h.div
            .attrs({ "data-testid": "verification-failure-checklist" })
            .class("flex flex-col gap-0.5 border-t border-subtle pt-1.5")
            .children(
              h.div.class("font-medium text-danger").children("Failure checklist"),
              h.ul.class("list-disc pl-4 text-secondary").children(
                ...report.failureChecklist.map((item) => h.li.children(item))
              )
            )
        : null
    )
}

/**
 * Quiet 24x24 Desktop hover-lane info button beside Copy: hovering or clicking
 * reveals inline model/inference metadata without cluttering the reply footer.
 * When a message carries immutable two-stage verification receipts (`verification`),
 * expanding `(i)` quietly reveals Stage A + Stage B receipt drill-down below the
 * info line — with zero extra chrome when receipts are absent or collapsed.
 */
export const MessageInfoToggle = Html.component({
  name: "MessageInfoToggle",
  props: MessageInfoToggleProps,
  model: MessageInfoToggleModel,
  message: MessageInfoToggleMessage
}).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($) => $.evolve({ open: !$.model.open })
  },
  view: (h, model) =>
    h.span
      .attrs({
        "data-slot": "message-info-group",
        "data-open": model.open ? "true" : undefined,
        "data-has-verification": h.props.verification !== undefined ? "true" : undefined
      })
      .children(
        h.span.attrs({ "data-slot": "message-info-row" }).children(
          primitiveButton(h)
            .attrs({
              type: "button",
              "data-slot": "message-lane-btn",
              "data-active": model.open ? "true" : undefined,
              "aria-label": "Model info",
              "aria-expanded": model.open ? "true" : "false",
              title: "Model info"
            })
            .on("click", MessageInfoToggleMessage.Toggled())
            .children(Icon(h, { name: "info", size: 14 })),
          h.span
            .attrs({
              "data-slot": "message-info-meta",
              "data-testid": "message-info-meta"
            })
            .children(h.props.infoText)
        ),
        model.open && h.props.verification !== undefined
          ? renderVerificationReceiptsDrawer(h, h.props.verification)
          : null
      )
})

/**
 * A turn that has not answered yet: a working ring and at most three plain
 * words. The phase a host reports is shortened by `plainStatusLine`; the full
 * text and `detail` go in the tooltip and are read by screen readers.
 */
export const WorkingRow = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label: string
    readonly detail?: string | undefined
    readonly testId?: string | undefined
    readonly rawLabel?: boolean | undefined
    readonly showDetail?: boolean | undefined
  }
) => {
  const visibleLabel = options.rawLabel === true
    ? options.label.replace(/…|\.{3,}/g, "").trim() || "Working"
    : plainStatusLine(options.label)
  const detail = options.showDetail === true
    ? (options.detail?.trim() || undefined)
    : statusLineDetail(options.label, options.detail)
  const tooltip =
    detail !== undefined ? `${visibleLabel} · ${detail}` : visibleLabel
  return h.div
    .attrs({
      "data-slot": "working-row",
      role: "status",
      "aria-live": "polite",
      title: tooltip,
      "data-testid": options.testId ?? "working-row"
    })
    .children(
      RingGlyph(h, { state: "working", decorative: true }),
      h.span.attrs({ "data-slot": "working-label" }).children(visibleLabel),
      detail !== undefined
        ? options.showDetail === true
          ? h.span.attrs({ "data-slot": "working-detail" }).children(detail)
          : h.span.class("oa-sr-only").children(`. ${detail}`)
        : null
    )
}

/**
 * A message's actions (copy, retry, fork and the like) behind one `···`. The
 * `···` shows when the message is hovered or holds focus, and always on touch.
 * It needs no state: it is a native disclosure.
 */
export const MessageActions = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly children: ReadonlyArray<UiSlot<Msg>>
    readonly testId?: string | undefined
  }
) =>
  h.details
    .attrs({ "data-slot": "message-actions", "data-testid": options.testId })
    .children(
      h.summary
        .attrs({ "data-slot": "message-actions-more", "aria-label": "Actions", title: "Actions" })
        .children(Icon(h, { name: "more-horizontal", size: 16 })),
      h.div.attrs({ "data-slot": "message-actions-row" }).children(...options.children)
    )

/** The first line of an error, cut to 10 words. The full text goes in `detail`. */
export const messageErrorLine = (raw: string): string => {
  const unwrapped = extractMessageFromRawBody(raw)
  const line = ((unwrapped.length > 0 ? unwrapped : raw).split("\n").find((part) => part.trim().length > 0) ?? "").trim()
  const words = line.split(/\s+/).filter((word) => word.length > 0)
  return words.length <= MESSAGE_ERROR_WORDS
    ? line
    : `${words.slice(0, MESSAGE_ERROR_WORDS - 1).join(" ")}…`
}

export const MESSAGE_ERROR_WORDS = 10

/**
 * An error in the thread: a coral ring, one line of at most 10 words, and
 * Retry when the turn can run again. `detail` holds the full text for the
 * tooltip when the line is cut.
 */
export const MessageError = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly text: string
    readonly detail?: string | undefined
    readonly onRetry?: Msg | undefined
    readonly retryLabel?: string | undefined
    readonly testId?: string | undefined
  }
) => {
  checkWordBudget("MessageError", "text", options.text, MESSAGE_ERROR_WORDS)
  return h.div
    .attrs({
      "data-slot": "message-error",
      role: "alert",
      title: options.detail,
      "data-testid": options.testId
    })
    .children(
      RingGlyph(h, { state: "semantic", tone: "alert", decorative: true }),
      h.span.attrs({ "data-slot": "message-error-text" }).children(options.text),
      options.onRetry !== undefined
        ? primitiveButton(h)
          .attrs({
            type: "button",
            "data-slot": "message-error-retry",
            "data-testid": options.testId ? `${options.testId}-retry` : undefined
          })
          .on("click", options.onRetry)
          .children(options.retryLabel ?? "Retry")
        : null
    )
}

export const MessageCopyAction = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key: string
    readonly text: string
    readonly ariaLabel?: string | undefined
  }
) =>
  CopyButton(h, {
    key: options.key,
    props: {
      copyValue: options.text,
      size: "2xs",
      variant: "ghost",
      color: "secondary",
      uniform: true,
      ariaLabel: options.ariaLabel ?? "Copy message"
    }
  })

export type { CapabilityProvenanceItem }

const SAFE_USD_AMOUNT_RE = /^\$\d+\.\d{2,6}$/
const HEX_SHORT_DIGEST_RE = /^[0-9a-f]{4,64}$/i
const CONTROL_AND_BIDI_RE = /[\x00-\x1f\x7f-\x9f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]+/g
const FORBIDDEN_CRYPTO_SUBSTRING_RE =
  /(?:bitcoin|lightning|bolt11|millisatoshis?|satoshis?|lnbc[a-z0-9]*|lntb[a-z0-9]*|lnsb[a-z0-9]*|wallet)/gi
const FORBIDDEN_CRYPTO_UNIT_TOKEN_RE =
  /(?:(?<![A-Za-z])(?:\d+[\s._:-]*)?(?:msats?|sats?|btc)(?![A-Za-z])|(?<=[a-z0-9])(?:Msats?|Sats?|Btc)(?![a-z]))/g

const scrubForbiddenUiCryptoTerms = (raw: string): string => {
  let cur = raw.replace(CONTROL_AND_BIDI_RE, "")
  for (let pass = 0; pass < 8; pass++) {
    const next = cur
      .replace(FORBIDDEN_CRYPTO_SUBSTRING_RE, "")
      .replace(FORBIDDEN_CRYPTO_UNIT_TOKEN_RE, "")
    if (next === cur) break
    cur = next
  }
  return cur
}

const cleanIdentifierSlug = (raw: string, fallback: string): string => {
  const head = (raw.split(/[·\s]/)[0] ?? "").trim()
  const scrubbed = scrubForbiddenUiCryptoTerms(head)
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/[-_.]{2,}/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "")
  return scrubbed.length > 0 ? scrubbed : fallback
}

const sanitizeProvenancePluginId = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined
  const trimmed = stripLeadingTrailingSlashes(raw.split(/[·\s]/)[0] ?? "")
  if (trimmed.length === 0) return undefined
  const slashIdx = trimmed.indexOf("/")
  if (slashIdx < 0) {
    return cleanIdentifierSlug(trimmed, "plugin")
  }
  const ns = cleanIdentifierSlug(trimmed.slice(0, slashIdx), "plugin")
  const name = cleanIdentifierSlug(trimmed.slice(slashIdx + 1), "capability")
  return `${ns}/${name}`
}

const stripLeadingTrailingSlashes = (value: string): string =>
  value.trim().replace(/^\/+|\/+$/g, "")

const sanitizeProvenanceCapabilityId = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined
  const head = (raw.split(/[·\s@]/)[0] ?? "").trim()
  if (head.length === 0) return undefined
  return cleanIdentifierSlug(head, "action")
}

const sanitizeProvenanceShortDigest = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined
  const head = scrubForbiddenUiCryptoTerms((raw.split(/[·\s]/)[0] ?? "").trim()).replace(
    /^@+/,
    ""
  )
  if (!HEX_SHORT_DIGEST_RE.test(head)) return undefined
  return head.toLowerCase()
}

const sanitizeProvenancePillHead = (rawHead: string, fallbackKind: "skill" | "tool"): string => {
  const withoutControls = rawHead.replace(CONTROL_AND_BIDI_RE, "").trim()
  const atIdx = withoutControls.indexOf("@")
  const rawMain = atIdx >= 0 ? withoutControls.slice(0, atIdx) : withoutControls
  const rawDigest = atIdx >= 0 ? withoutControls.slice(atIdx + 1) : undefined
  const validDigest = sanitizeProvenanceShortDigest(rawDigest)

  const scrubbedMain = scrubForbiddenUiCryptoTerms(rawMain)
    .replace(/[^A-Za-z0-9_:./-]+/g, "-")
    .replace(/[:./-]{2,}/g, (m) => m[0]!)
    .replace(/^[:./-]+|[:./-]+$/g, "")

  const base =
    scrubbedMain.length > 0 && scrubbedMain !== "skill" && scrubbedMain !== "tool"
      ? scrubbedMain
      : fallbackKind
  return validDigest ? `${base}@${validDigest}` : base
}

/**
 * Strict crypto-free sanitizer for UI capability provenance items (`SPEC.md` §1.4,
 * `C5-15`, `C5-16`): scrubs control characters and all non-USD crypto/unit terms across
 * `pluginId`, `capabilityId`, `shortDigest`, and `pillLabel`.
 */
export const sanitizeUiCapabilityProvenanceItem = (
  item: CapabilityProvenanceItem
): CapabilityProvenanceItem => {
  if (item.kind === "weights-only") {
    return {
      kind: "weights-only",
      pillLabel: "weights-only"
    }
  }

  const segments = item.pillLabel
    .replace(CONTROL_AND_BIDI_RE, "")
    .split("·")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  const rawHead = (segments[0] ?? "").split(/\s+/)[0] ?? ""
  const safeHead = sanitizeProvenancePillHead(rawHead, item.kind)
  const usdTail = segments.slice(1).find((seg) => SAFE_USD_AMOUNT_RE.test(seg))
  const safeUsdMicros =
    item.usdMicros !== undefined && Number.isFinite(item.usdMicros)
      ? Math.max(0, Math.round(item.usdMicros))
      : undefined
  const safePluginId = sanitizeProvenancePluginId(item.pluginId)
  const safeCapabilityId = sanitizeProvenanceCapabilityId(item.capabilityId)
  const safeShortDigest = sanitizeProvenanceShortDigest(item.shortDigest)

  return {
    kind: item.kind,
    pillLabel: usdTail && safeUsdMicros === undefined ? `${safeHead} · ${usdTail}` : safeHead,
    ...(safePluginId !== undefined ? { pluginId: safePluginId } : {}),
    ...(safeCapabilityId !== undefined ? { capabilityId: safeCapabilityId } : {}),
    ...(safeShortDigest !== undefined ? { shortDigest: safeShortDigest } : {}),
    ...(safeUsdMicros !== undefined ? { usdMicros: safeUsdMicros } : {})
  }
}

export const formatUiCapabilityProvenancePill = (
  item: CapabilityProvenanceItem,
  options?: { readonly showZeroUsd?: boolean | undefined }
): string => {
  const sanitized = sanitizeUiCapabilityProvenanceItem(item)
  const formatted = scrubForbiddenUiCryptoTerms(formatCapabilityProvenancePill(sanitized))
  if (
    options?.showZeroUsd === true &&
    sanitized.kind !== "weights-only" &&
    sanitized.usdMicros === 0 &&
    !formatted.includes("$")
  ) {
    return `${formatted} · ${formatUsdMicrosExact(0)}`
  }
  return formatted
}

const renderProvenancePillSegments = <Msg>(h: Html.H<Msg>, text: string) => {
  const dotIdx = text.indexOf(" · $")
  const mainPart = dotIdx >= 0 ? text.slice(0, dotIdx) : text
  const usdPart = dotIdx >= 0 ? text.slice(dotIdx + 3) : null
  const atIdx = mainPart.indexOf("@")
  const labelPrefix = atIdx >= 0 ? mainPart.slice(0, atIdx) : mainPart
  const digestSuffix = atIdx >= 0 ? mainPart.slice(atIdx) : null

  return [
    h.span.children(labelPrefix),
    digestSuffix !== null ? h.code.class("tabular-nums text-tertiary").children(digestSuffix) : null,
    usdPart !== null ? h.span.class("text-tertiary").children(" · ") : null,
    usdPart !== null ? h.code.class("tabular-nums text-secondary").children(usdPart) : null
  ]
}

/**
 * Renders Darklit v2 turn-level capability provenance pills (`weights-only`, `skill:<id>`,
 * `tool:<id>@<digest>` + USD-only credits). Non-interactive metadata chips with `Psionic Sans`
 * chrome and `<code>` (`Psionic Mono`) strictly on digests and USD amounts.
 */
export const renderCapabilityProvenancePills = <Msg>(
  h: Html.H<Msg>,
  items: ReadonlyArray<CapabilityProvenanceItem> | undefined,
  options?: {
    readonly testId?: string | undefined
    readonly showZeroUsd?: boolean | undefined
  }
) => {
  if (!items || items.length === 0) return null
  const baseTestId = options?.testId ?? "capability-provenance-pills"
  return h.div
    .attrs({
      "data-slot": "capability-provenance",
      "data-testid": baseTestId,
      role: "group",
      "aria-label": "Turn provenance"
    })
    .class("flex flex-wrap items-center gap-1.5 oa-text-12 text-secondary")
    .children(
      ...items.map((rawItem, idx) => {
        const sanitized = sanitizeUiCapabilityProvenanceItem(rawItem)
        const formatted = formatUiCapabilityProvenancePill(sanitized, {
          showZeroUsd: options?.showZeroUsd
        })
        const formattedUsd =
          sanitized.usdMicros !== undefined ? formatUsdMicrosExact(sanitized.usdMicros) : undefined
        return h.span
          .attrs({
            "data-slot": "capability-provenance-pill",
            "data-provenance-kind": sanitized.kind,
            "data-testid": `${baseTestId}-item-${idx}`,
            ...(formattedUsd !== undefined ? { "data-usd": formattedUsd } : {})
          })
          .class(
            "inline-flex items-center gap-1.5 rounded-lg border border-subtle bg-surface-secondary px-2 py-0.5 oa-text-12 text-secondary tabular-nums"
          )
          .children(
            RingGlyph(h, {
              state: "idle",
              settled: sanitized.kind !== "weights-only",
              size: 10,
              decorative: true
            }),
            ...renderProvenancePillSegments(h, formatted)
          )
      })
    )
}
