import type { Component } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { DARKLIT_TOKENS, Icon, RingGlyph, type IconName, type RingGlyphState, type RingGlyphTone } from "@openagentsinc/ui"

/**
 * Canonical Darklit v2 tokens & reusable inline style primitives for Bucket 3
 * Desktop Workbench & Agentic Organisms (`apps/storybook/src/workbench/*`).
 */
export const WB_COLORS = {
  void: `var(--oa-void, ${DARKLIT_TOKENS.void})`,
  surface0: `var(--oa-surface-0, ${DARKLIT_TOKENS.surface0})`,
  surface1: `var(--oa-surface-1, ${DARKLIT_TOKENS.surface1})`,
  surface2: `var(--oa-surface-2, ${DARKLIT_TOKENS.surface2})`,
  surface3: `var(--oa-surface-3, ${DARKLIT_TOKENS.surface3})`,
  hairlineSubtle: `var(--oa-hairline-subtle, ${DARKLIT_TOKENS.hairlineSubtle})`,
  hairline: `var(--oa-hairline, ${DARKLIT_TOKENS.hairline})`,
  hairlineStrong: `var(--oa-hairline-strong, ${DARKLIT_TOKENS.hairlineStrong})`,
  inkPrimary: `var(--oa-ink-primary, ${DARKLIT_TOKENS.inkPrimary})`,
  inkBody: `var(--oa-ink-body, ${DARKLIT_TOKENS.inkBody})`,
  inkMuted: `var(--oa-ink-muted, ${DARKLIT_TOKENS.inkMuted})`,
  inkFaint: `var(--oa-ink-faint, ${DARKLIT_TOKENS.inkFaint})`,
  inkInverse: `var(--oa-ink-inverse, ${DARKLIT_TOKENS.inkInverse})`,
  ok: `var(--oa-sem-ok, ${DARKLIT_TOKENS.semOk})`,
  okBg: "rgba(74, 222, 128, 0.12)",
  okBorder: "rgba(74, 222, 128, 0.28)",
  alert: `var(--oa-sem-alert, ${DARKLIT_TOKENS.semAlert})`,
  alertBg: "rgba(240, 100, 88, 0.12)",
  alertBorder: "rgba(240, 100, 88, 0.30)",
  info: `var(--oa-sem-info, ${DARKLIT_TOKENS.semInfo})`,
  infoBg: "rgba(122, 162, 196, 0.14)",
  infoBorder: "rgba(122, 162, 196, 0.32)",
  warn: `var(--oa-sem-warn, ${DARKLIT_TOKENS.semWarn})`,
  warnBg: "rgba(245, 158, 11, 0.12)",
  warnBorder: "rgba(245, 158, 11, 0.32)",
  ultraAccent: "#c4a7e7",
  ultraBg: "rgba(196, 167, 231, 0.14)",
  ultraBorder: "rgba(196, 167, 231, 0.42)",
  synKeyword: DARKLIT_TOKENS.synKeyword,
  synString: DARKLIT_TOKENS.synString,
  synNumber: DARKLIT_TOKENS.synNumber,
  synType: DARKLIT_TOKENS.synType,
  synFn: DARKLIT_TOKENS.synFn,
  synProperty: DARKLIT_TOKENS.synProperty,
  synVariable: DARKLIT_TOKENS.synVariable,
  synOperator: DARKLIT_TOKENS.synOperator,
  synComment: DARKLIT_TOKENS.synComment
} as const

export const WB_FONTS = {
  sans: `var(--font-sans, ${DARKLIT_TOKENS.fontSans})`,
  mono: `var(--font-mono, ${DARKLIT_TOKENS.fontMono})`
} as const

export const wbStageStyle: Html.Style = {
  width: "100%",
  minHeight: "640px",
  backgroundColor: WB_COLORS.void,
  color: WB_COLORS.inkBody,
  fontFamily: WB_FONTS.sans,
  fontSize: "13px",
  lineHeight: "1.45",
  border: `1px solid ${WB_COLORS.hairline}`,
  borderRadius: "12px",
  overflow: "hidden",
  display: "flex",
  flexDirection: "column",
  boxSizing: "border-box"
}

export const wbTopChromeStyle: Html.Style = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "12px",
  padding: "10px 14px",
  backgroundColor: WB_COLORS.surface0,
  borderBottom: `1px solid ${WB_COLORS.hairline}`,
  flexWrap: "wrap"
}

export const wbButtonStyle = (options?: {
  readonly variant?: "primary" | "secondary" | "ghost" | "subtle" | "ok" | "warn" | "alert" | "ultra" | undefined
  readonly active?: boolean | undefined
  readonly compact?: boolean | undefined
  readonly mono?: boolean | undefined
}): Html.Style => {
  const variant = options?.variant ?? "secondary"
  const compact = options?.compact === true
  const active = options?.active === true

  let bg: string = WB_COLORS.surface1
  let fg: string = WB_COLORS.inkPrimary
  let border: string = WB_COLORS.hairline

  if (variant === "primary") {
    bg = WB_COLORS.inkPrimary
    fg = WB_COLORS.inkInverse
    border = WB_COLORS.inkPrimary
  } else if (variant === "ghost") {
    bg = active ? WB_COLORS.surface2 : "transparent"
    fg = active ? WB_COLORS.inkPrimary : WB_COLORS.inkBody
    border = active ? WB_COLORS.hairlineStrong : "transparent"
  } else if (variant === "subtle") {
    bg = active ? WB_COLORS.surface2 : WB_COLORS.surface0
    fg = active ? WB_COLORS.inkPrimary : WB_COLORS.inkBody
    border = active ? WB_COLORS.hairlineStrong : WB_COLORS.hairline
  } else if (variant === "ok") {
    bg = WB_COLORS.okBg
    fg = WB_COLORS.ok
    border = WB_COLORS.okBorder
  } else if (variant === "warn") {
    bg = WB_COLORS.warnBg
    fg = WB_COLORS.warn
    border = WB_COLORS.warnBorder
  } else if (variant === "alert") {
    bg = WB_COLORS.alertBg
    fg = WB_COLORS.alert
    border = WB_COLORS.alertBorder
  } else if (variant === "ultra") {
    bg = WB_COLORS.ultraBg
    fg = WB_COLORS.ultraAccent
    border = WB_COLORS.ultraBorder
  } else if (active) {
    bg = WB_COLORS.surface2
    border = WB_COLORS.hairlineStrong
  }

  return {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: compact ? "5px" : "6px",
    padding: compact ? "4px 8px" : "6px 11px",
    borderRadius: "7px",
    border: `1px solid ${border}`,
    backgroundColor: bg,
    color: fg,
    fontFamily: options?.mono ? WB_FONTS.mono : WB_FONTS.sans,
    fontSize: compact ? "11.5px" : "12.5px",
    fontWeight: variant === "primary" ? "600" : "500",
    lineHeight: "1.2",
    cursor: "pointer",
    whiteSpace: "nowrap",
    transition: "background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1)"
  }
}

export const wbInputStyle = (mono = false): Html.Style => ({
  width: "100%",
  backgroundColor: WB_COLORS.void,
  color: WB_COLORS.inkPrimary,
  border: `1px solid ${WB_COLORS.hairline}`,
  borderRadius: "7px",
  padding: "6px 10px",
  fontFamily: mono ? WB_FONTS.mono : WB_FONTS.sans,
  fontSize: "12.5px",
  lineHeight: "1.35",
  outline: "none",
  boxSizing: "border-box"
})

export const wbKbd = <Msg>(h: Html.H<Msg>, label: string) =>
  h.kbd
    .style({
      display: "inline-flex",
      alignItems: "center",
      padding: "1px 5px",
      borderRadius: "4px",
      border: `1px solid ${WB_COLORS.hairline}`,
      backgroundColor: WB_COLORS.surface1,
      color: WB_COLORS.inkMuted,
      fontFamily: WB_FONTS.mono,
      fontSize: "10.5px",
      lineHeight: "1.35"
    })
    .children(label)

export const wbBadge = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label: string
    readonly tone?: "neutral" | "ok" | "warn" | "alert" | "info" | "ultra" | undefined
    readonly icon?: IconName | undefined
    readonly ring?: { readonly state: RingGlyphState; readonly tone?: RingGlyphTone | undefined } | undefined
    readonly mono?: boolean | undefined
  }
) => {
  const tone = options.tone ?? "neutral"
  const bg =
    tone === "ok"
      ? WB_COLORS.okBg
      : tone === "warn"
        ? WB_COLORS.warnBg
        : tone === "alert"
          ? WB_COLORS.alertBg
          : tone === "info"
            ? WB_COLORS.infoBg
            : tone === "ultra"
              ? WB_COLORS.ultraBg
              : WB_COLORS.surface1
  const fg =
    tone === "ok"
      ? WB_COLORS.ok
      : tone === "warn"
        ? WB_COLORS.warn
        : tone === "alert"
          ? WB_COLORS.alert
          : tone === "info"
            ? WB_COLORS.info
            : tone === "ultra"
              ? WB_COLORS.ultraAccent
              : WB_COLORS.inkBody
  const border =
    tone === "ok"
      ? WB_COLORS.okBorder
      : tone === "warn"
        ? WB_COLORS.warnBorder
        : tone === "alert"
          ? WB_COLORS.alertBorder
          : tone === "info"
            ? WB_COLORS.infoBorder
            : tone === "ultra"
              ? WB_COLORS.ultraBorder
              : WB_COLORS.hairline

  return h.span
    .style({
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      padding: "2px 7px",
      borderRadius: "999px",
      border: `1px solid ${border}`,
      backgroundColor: bg,
      color: fg,
      fontFamily: options.mono ? WB_FONTS.mono : WB_FONTS.sans,
      fontSize: "11px",
      fontWeight: "500",
      lineHeight: "1.3",
      whiteSpace: "nowrap"
    })
    .children(
      options.ring
        ? RingGlyph(h, { state: options.ring.state, tone: options.ring.tone, size: 10, decorative: true })
        : null,
      options.icon ? Icon(h, { name: options.icon, size: 14 }) : null,
      options.label
    )
}

export const wbTrafficLights = <Msg>(h: Html.H<Msg>) =>
  h.div
    .attrs({ "aria-hidden": "true" })
    .style({ display: "inline-flex", alignItems: "center", gap: "6px", marginRight: "4px" })
    .children(
      h.span.style({
        width: "10px",
        height: "10px",
        borderRadius: "999px",
        backgroundColor: "#27272c",
        border: `1px solid ${WB_COLORS.hairlineStrong}`
      }),
      h.span.style({
        width: "10px",
        height: "10px",
        borderRadius: "999px",
        backgroundColor: "#27272c",
        border: `1px solid ${WB_COLORS.hairlineStrong}`
      }),
      h.span.style({
        width: "10px",
        height: "10px",
        borderRadius: "999px",
        backgroundColor: "#27272c",
        border: `1px solid ${WB_COLORS.hairlineStrong}`
      })
    )

export const makeWorkbenchStoryTarget = <TArgs extends Record<string, unknown>>(
  component: Component.Any,
  propsFromArgs: (args: TArgs) => Record<string, unknown>
): EffectStoryTarget<TArgs> => ({
  kind: "component",
  component,
  propsFromArgs
})
