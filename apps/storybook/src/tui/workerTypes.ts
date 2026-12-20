import type { CliRenderer, RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"
import type { ModalKeyInput } from "../../../psionic-code/src/tui/modalPrimitives.ts"
import {
  resolveThemePreset,
  type PsionicThemeTokens,
  type ThemePresetName
} from "../../../psionic-code/src/tui/theme.ts"
import type { TuiThemePresetName } from "./types.ts"

export interface TuiSceneKeyInput {
  readonly key: string
  readonly code: string
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
}

export interface TuiMountedScene {
  readonly dispose?: () => void
  readonly onKey?: (input: TuiSceneKeyInput) => void | Promise<void>
  readonly onRowClick?: (row: number, button: number) => void | Promise<void>
  readonly defaultFgHex?: string | undefined
  readonly defaultBgHex?: string | undefined
}

export interface TuiSceneMountContext<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  readonly renderer: CliRenderer
  readonly setup: TestRendererSetup
  readonly args: TArgs
  readonly cols: number
  readonly rows: number
  readonly theme: PsionicThemeTokens
  readonly themeName: TuiThemePresetName
}

export interface TuiSceneDefinition<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string
  readonly title: string
  readonly defaultArgs: TArgs
  readonly interactive?: boolean | undefined
  readonly trimBlankBottom?: boolean | undefined
  readonly resolveSize: (args: TArgs) => { readonly cols: number; readonly rows: number }
  readonly mount: (
    ctx: TuiSceneMountContext<TArgs>
  ) => TuiMountedScene | Promise<TuiMountedScene> | void | Promise<void>
}

const THEME_MAP: Record<TuiThemePresetName, ThemePresetName> = {
  darklit: "dark",
  dark: "dark",
  mono: "none",
  "dark-daltonized": "dark-daltonized",
  "dark-ansi": "dark-ansi",
  light: "light",
  "light-daltonized": "light-daltonized",
  "light-ansi": "light-ansi"
}

export const resolveSceneTheme = (raw: unknown): {
  readonly themeName: TuiThemePresetName
  readonly theme: PsionicThemeTokens
} => {
  const key =
    typeof raw === "string" && raw in THEME_MAP ? (raw as TuiThemePresetName) : "darklit"
  const resolved = resolveThemePreset(THEME_MAP[key]) as
    | PsionicThemeTokens
    | { readonly tokens: PsionicThemeTokens }
  const tokens = "tokens" in resolved ? resolved.tokens : resolved
  return {
    themeName: key,
    theme: tokens
  }
}

export const browserKeyToModalKey = (input: TuiSceneKeyInput): ModalKeyInput => {
  const keyMap: Record<string, string> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "return",
    Escape: "escape",
    Backspace: "backspace",
    Delete: "delete",
    Tab: "tab",
    Home: "home",
    End: "end",
    PageUp: "pageup",
    PageDown: "pagedown",
    " ": "space"
  }
  const mappedName =
    keyMap[input.key] ?? (input.key.length === 1 ? input.key.toLowerCase() : input.key.toLowerCase())
  const sequence = input.key.length === 1 && !input.ctrl && !input.meta ? input.key : ""
  return {
    name: mappedName,
    sequence,
    ctrl: input.ctrl,
    meta: input.meta || input.alt,
    shift: input.shift
  }
}

export const hexToRgbaTuple = (hex: string): readonly [number, number, number, number] => {
  const clean = hex.trim().replace(/^#/, "")
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16)
    const g = Number.parseInt(clean.slice(2, 4), 16)
    const b = Number.parseInt(clean.slice(4, 6), 16)
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b, 255]
    }
  }
  return [0, 0, 0, 255]
}

export const rgbaToTuple = (rgba: RGBA): readonly [number, number, number, number] => {
  const buf = rgba.buffer
  return [buf[0] ?? 0, buf[1] ?? 0, buf[2] ?? 0, buf[3] ?? 255]
}
