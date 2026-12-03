// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Low-level accessible HTML control primitives for internal `@openagentsinc/ui`
 * modules (`ai/`, `desktop-kit/`, `workbench/`).
 *
 * Centralizes raw `<button>`, `<input>`, `<textarea>`, and `<select>` creation
 * inside `packages/ui/src/primitives/` with accessible defaults (`type="button"`)
 * while preserving the fluent `effect/ui/html` builder API for specialized
 * layout/popover/editor surfaces.
 */
import type { Html } from "effect/ui/html"

/** Accessible `<button>` primitive defaulting to `type="button"`. */
export const primitiveButton = <Msg>(h: Html.H<Msg>) =>
  h.button.attr("type", "button")

/** Raw `<input>` primitive (file inputs, search inputs, inline editors). */
export const primitiveInput = <Msg>(h: Html.H<Msg>) => h.input

/** Raw `<textarea>` primitive (composer textarea adapter, inline editors). */
export const primitiveTextarea = <Msg>(h: Html.H<Msg>) => h.textarea

/** Raw `<select>` primitive (native version/option selects). */
export const primitiveSelect = <Msg>(h: Html.H<Msg>) => h.select
