import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "@openagentsinc/ui"

/**
 * Shared Darklit v2 tokens and pure Effect UI building blocks for
 * Bucket 4 (`Canvases & Viewers/*` and `Product Screens/*`).
 *
 * Strictly adheres to `#000000` void, `#09090b` surface-0, `#0e0e11` surface-1,
 * `rgba(255,255,255,0.08)` hairlines, Psionic Sans, and Psionic Mono.
 */
export const DL = {
  void: "var(--oa-void, #000000)",
  surface0: "var(--oa-surface-0, #09090b)",
  surface1: "var(--oa-surface-1, #0e0e11)",
  surface2: "var(--oa-surface-2, #16161b)",
  surface3: "var(--oa-surface-3, #202027)",
  hairlineSubtle: "var(--oa-hairline-subtle, rgba(255, 255, 255, 0.05))",
  hairline: "var(--oa-hairline, rgba(255, 255, 255, 0.08))",
  hairlineStrong: "var(--oa-hairline-strong, rgba(255, 255, 255, 0.16))",
  inkPrimary: "var(--oa-ink-primary, #f4f4f6)",
  inkBody: "var(--oa-ink-body, #b8b8c2)",
  inkMuted: "var(--oa-ink-muted, #858591)",
  inkFaint: "var(--oa-ink-faint, #585864)",
  fontSans: 'var(--font-sans, "Psionic Sans", sans-serif)',
  fontMono: 'var(--font-mono, "Psionic Mono", monospace)',
  ok: "#34d399",
  okBg: "rgba(52, 211, 153, 0.12)",
  okBorder: "rgba(52, 211, 153, 0.30)",
  info: "#60a5fa",
  infoBg: "rgba(96, 165, 250, 0.12)",
  infoBorder: "rgba(96, 165, 250, 0.32)",
  warn: "#fbbf24",
  warnBg: "rgba(251, 191, 36, 0.12)",
  warnBorder: "rgba(251, 191, 36, 0.30)",
  alert: "#f87171",
  alertBg: "rgba(248, 113, 113, 0.12)",
  alertBorder: "rgba(248, 113, 113, 0.32)",
  violet: "#a78bfa",
  violetBg: "rgba(167, 139, 250, 0.13)",
  violetBorder: "rgba(167, 139, 250, 0.34)",
  cyan: "#22d3ee",
  cyanBg: "rgba(34, 211, 238, 0.12)",
  cyanBorder: "rgba(34, 211, 238, 0.30)"
} as const

export type BadgeTone = "neutral" | "ok" | "info" | "warn" | "alert" | "violet" | "cyan"

const TONE_PALETTE: Record<
  BadgeTone,
  { readonly fg: string; readonly bg: string; readonly border: string }
> = {
  neutral: {
    fg: DL.inkBody,
    bg: "rgba(255, 255, 255, 0.05)",
    border: DL.hairline
  },
  ok: { fg: DL.ok, bg: DL.okBg, border: DL.okBorder },
  info: { fg: DL.info, bg: DL.infoBg, border: DL.infoBorder },
  warn: { fg: DL.warn, bg: DL.warnBg, border: DL.warnBorder },
  alert: { fg: DL.alert, bg: DL.alertBg, border: DL.alertBorder },
  violet: { fg: DL.violet, bg: DL.violetBg, border: DL.violetBorder },
  cyan: { fg: DL.cyan, bg: DL.cyanBg, border: DL.cyanBorder }
}

export const CanvasShell = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly testId: string
    readonly minHeight?: string | undefined
  },
  ...children: ReadonlyArray<View.Input<Msg>>
) =>
  h.div
    .attrs({
      "data-words": "skip",
      "data-testid": options.testId
    })
    .style({
      width: "100%",
      minHeight: options.minHeight ?? "740px",
      background: DL.void,
      color: DL.inkBody,
      fontFamily: DL.fontSans,
      fontSize: "13px",
      lineHeight: "1.5",
      display: "flex",
      flexDirection: "column",
      border: `1px solid ${DL.hairline}`,
      borderRadius: "12px",
      overflow: "hidden"
    })
    .children(...children)

export const ToneBadge = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label: string
    readonly tone?: BadgeTone | undefined
    readonly icon?: IconName | undefined
    readonly mono?: boolean | undefined
  }
) => {
  const palette = TONE_PALETTE[options.tone ?? "neutral"]
  return h.span
    .style({
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      padding: "2px 8px",
      borderRadius: "999px",
      background: palette.bg,
      color: palette.fg,
      border: `1px solid ${palette.border}`,
      fontFamily: options.mono ? DL.fontMono : DL.fontSans,
      fontSize: "11px",
      fontWeight: "600",
      letterSpacing: options.mono ? "0.01em" : "0.02em",
      whiteSpace: "nowrap"
    })
    .children(
      options.icon ? Icon(h, { name: options.icon, size: 12 }) : null,
      options.label
    )
}

export const PillButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label: string
    readonly onClick: Msg
    readonly active?: boolean | undefined
    readonly primary?: boolean | undefined
    readonly tone?: BadgeTone | undefined
    readonly icon?: IconName | undefined
    readonly mono?: boolean | undefined
    readonly compact?: boolean | undefined
    readonly testId?: string | undefined
    readonly title?: string | undefined
    readonly disabled?: boolean | undefined
  }
) => {
  const tonePalette = options.tone ? TONE_PALETTE[options.tone] : undefined
  const bg = options.primary
    ? DL.inkPrimary
    : tonePalette
      ? tonePalette.bg
      : options.active
        ? DL.surface2
        : DL.surface0
  const fg = options.primary
    ? "#050507"
    : tonePalette
      ? tonePalette.fg
      : options.active
        ? DL.inkPrimary
        : DL.inkBody
  const border = options.primary
    ? DL.inkPrimary
    : tonePalette
      ? tonePalette.border
      : options.active
        ? DL.hairlineStrong
        : DL.hairline

  return h.button
    .attrs({
      type: "button",
      "data-testid": options.testId,
      "data-active": options.active ? "true" : undefined,
      title: options.title
    })
    .prop("disabled", Boolean(options.disabled))
    .on("click", options.onClick)
    .style({
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "6px",
      padding: options.compact ? "3px 8px" : "5px 11px",
      borderRadius: "7px",
      background: bg,
      color: fg,
      border: `1px solid ${border}`,
      fontFamily: options.mono ? DL.fontMono : DL.fontSans,
      fontSize: options.compact ? "11.5px" : "12px",
      fontWeight: options.primary || options.active ? "600" : "500",
      cursor: options.disabled ? "not-allowed" : "pointer",
      opacity: options.disabled ? "0.45" : "1",
      whiteSpace: "nowrap",
      transition: "background 120ms ease, border-color 120ms ease, color 120ms ease"
    })
    .children(
      options.icon ? Icon(h, { name: options.icon, size: options.compact ? 12 : 13 }) : null,
      options.label
    )
}

export const SegmentedGroup = <Msg, V extends string>(
  h: Html.H<Msg>,
  options: {
    readonly items: ReadonlyArray<{
      readonly value: V
      readonly label: string
      readonly icon?: IconName | undefined
      readonly badge?: string | undefined
    }>
    readonly value: V
    readonly onSelect: (value: V) => Msg
    readonly mono?: boolean | undefined
    readonly testIdPrefix?: string | undefined
  }
) =>
  h.div
    .style({
      display: "inline-flex",
      alignItems: "center",
      gap: "2px",
      padding: "2px",
      background: DL.void,
      border: `1px solid ${DL.hairline}`,
      borderRadius: "8px"
    })
    .children(
      ...options.items.map((item) => {
        const active = item.value === options.value
        return h.button
          .key(item.value)
          .attrs({
            type: "button",
            "data-active": active ? "true" : undefined,
            "data-testid": options.testIdPrefix
              ? `${options.testIdPrefix}-${item.value}`
              : undefined
          })
          .on("click", options.onSelect(item.value))
          .style({
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            padding: "4px 10px",
            borderRadius: "6px",
            border: "0",
            background: active ? DL.surface2 : "transparent",
            color: active ? DL.inkPrimary : DL.inkMuted,
            fontFamily: options.mono ? DL.fontMono : DL.fontSans,
            fontSize: "12px",
            fontWeight: active ? "600" : "500",
            cursor: "pointer",
            whiteSpace: "nowrap"
          })
          .children(
            item.icon ? Icon(h, { name: item.icon, size: 13 }) : null,
            item.label,
            item.badge
              ? h.span
                  .style({
                    fontFamily: DL.fontMono,
                    fontSize: "10.5px",
                    padding: "0 5px",
                    borderRadius: "999px",
                    background: active ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.06)",
                    color: active ? DL.inkPrimary : DL.inkMuted
                  })
                  .children(item.badge)
              : null
          )
      })
    )

export const SectionEyebrow = <Msg>(h: Html.H<Msg>, label: string, right?: View.Input<Msg>) =>
  h.div
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      fontFamily: DL.fontMono,
      fontSize: "10.5px",
      fontWeight: "600",
      letterSpacing: "0.06em",
      textTransform: "uppercase",
      color: DL.inkMuted
    })
    .children(h.span(label), right ?? null)
