import { Command, Component } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect } from "effect"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { type ResolvedUiTheme, UiThemeMode } from "./types.ts"

export type UiTheme = UiThemeMode

const THEME_STORAGE_KEY = "oa.theme.mode.v1"

export const resolveTheme = (theme: UiTheme): ResolvedUiTheme => {
  if (theme === "light") return "light"
  if (theme === "dark") return "dark"
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  ) {
    return "light"
  }
  return "dark"
}

export const readStoredThemeMode = (): UiTheme | null => {
  if (typeof window === "undefined") return null
  try {
    const raw = window.localStorage?.getItem(THEME_STORAGE_KEY)
    if (raw === "system" || raw === "light" || raw === "dark") {
      return raw
    }
  } catch {
    // ignore storage access errors
  }
  return null
}

export const getTheme = (): UiTheme => {
  if (typeof document === "undefined") return "dark"
  const modeAttr = document.documentElement.getAttribute("data-theme-mode")
  if (modeAttr === "system" || modeAttr === "light" || modeAttr === "dark") {
    return modeAttr
  }
  const attr = document.documentElement.getAttribute("data-theme")
  return attr === "light" ? "light" : "dark"
}

export const applyTheme = (theme: UiTheme): void => {
  if (typeof document === "undefined") return
  const resolved = resolveTheme(theme)
  document.documentElement.setAttribute("data-theme", resolved)
  document.documentElement.setAttribute("data-theme-mode", theme)
  document.documentElement.style.colorScheme = resolved
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      // ignore storage quota / privacy errors
    }
  }
}

export const ApplyThemeCommand = Command.make(
  "ui/ApplyTheme",
  { args: { theme: UiThemeMode }, mode: "switch" },
  ({ theme }) =>
    Effect.sync(() => {
      applyTheme(theme)
      return Component.noop
    })
)

export interface ThemeToggleOptions<Msg> {
  readonly theme: UiTheme
  readonly onToggle: Msg
  readonly size?: "2xs" | "xs" | "sm" | "md" | undefined
  readonly showLabel?: boolean | undefined
  readonly testId?: string | undefined
}

export const ThemeToggle = <Msg>(h: Html.H<Msg>, options: ThemeToggleOptions<Msg>) => {
  const isDark = resolveTheme(options.theme) === "dark"
  const nextLabel = isDark ? "Switch to light theme" : "Switch to dark theme"
  return Button(h, {
    color: "secondary",
    variant: "outline",
    size: options.size ?? "sm",
    uniform: !options.showLabel,
    pill: true,
    onClick: options.onToggle,
    attrs: {
      "aria-label": nextLabel,
      title: nextLabel,
      "data-testid": options.testId ?? "theme-toggle"
    },
    children: options.showLabel
      ? [
        Icon(h, { name: isDark ? "sun" : "moon", size: 14 }),
        h.span(isDark ? "Light" : "Dark")
      ]
      : Icon(h, { name: isDark ? "sun" : "moon", size: 15 })
  })
}

export const ThemeProvider = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly theme: UiTheme
    readonly className?: string | undefined
  }
) => {
  const resolved = resolveTheme(options.theme)
  const el = h.div
    .class(options.className ? `oa-surface ${options.className}` : "oa-surface")
    .attr("data-theme", resolved)
    .attr("data-theme-mode", options.theme)
  return el
}
