import type { View } from "effect/ui"
import { Schema } from "effect"

export type UiChild<Msg> = View.Input<Msg, any>
export type UiSlot<Msg, R = never> = View.Input<Msg, R>

export const SemanticColor = Schema.Literals([
  "primary",
  "secondary",
  "danger",
  "success",
  "warning",
  "caution",
  "discovery",
  "info"
])
export type SemanticColor = typeof SemanticColor.Type

export const ControlSize = Schema.Literals([
  "3xs",
  "2xs",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl"
])
export type ControlSize = typeof ControlSize.Type

export const ButtonVariant = Schema.Literals(["solid", "soft", "outline", "ghost"])
export type ButtonVariant = typeof ButtonVariant.Type

export const AlertColor = Schema.Literals([
  "primary",
  "danger",
  "success",
  "info",
  "discovery",
  "caution",
  "warning"
])
export type AlertColor = typeof AlertColor.Type

export const AlertVariant = Schema.Literals(["soft", "outline", "solid"])
export type AlertVariant = typeof AlertVariant.Type

export const BadgeColor = Schema.Literals([
  "secondary",
  "success",
  "warning",
  "danger",
  "info",
  "discovery"
])
export type BadgeColor = typeof BadgeColor.Type

export const BadgeVariant = Schema.Literals(["soft", "solid", "outline"])
export type BadgeVariant = typeof BadgeVariant.Type

export const BadgeSize = Schema.Literals(["sm", "md", "lg"])
export type BadgeSize = typeof BadgeSize.Type

export const InputVariant = Schema.Literals(["outline", "soft"])
export type InputVariant = typeof InputVariant.Type

export const SelectControlVariant = Schema.Literals(["outline", "soft", "ghost"])
export type SelectControlVariant = typeof SelectControlVariant.Type

/**
 * Darklit is the only theme and it is dark. `light` and `system` stay in these
 * two unions only so values stored or sent by older builds still decode. They
 * always resolve to dark (see `resolveTheme` in Theme.ts).
 */
export const ResolvedUiTheme = Schema.Literals(["light", "dark"])
export type ResolvedUiTheme = typeof ResolvedUiTheme.Type

export const UiThemeMode = Schema.Literals(["system", "light", "dark"])
export type UiThemeMode = typeof UiThemeMode.Type

/** Supported color theme ids (`darklit` default, `arcade`, and `psionic`). Retired ids normalize to `darklit`. */
export const UiColorThemeId = Schema.Literals(["darklit", "arcade", "psionic"])
export type UiColorThemeId = typeof UiColorThemeId.Type
