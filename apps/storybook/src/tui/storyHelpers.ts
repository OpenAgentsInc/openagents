import { TUI_THEME_PRESETS } from "./types.ts"

export const tuiThemeArgType = {
  control: { type: "select" as const },
  options: [...TUI_THEME_PRESETS],
  description: "Psionic Code TUI OKLCH theme preset"
}

export const tuiColsArgType = (min = 48, max = 140, step = 4) => ({
  control: { type: "range" as const, min, max, step },
  description: "Terminal viewport width in character columns"
})

export const tuiRowsArgType = (min = 8, max = 48, step = 2) => ({
  control: { type: "range" as const, min, max, step },
  description: "Terminal viewport height in character rows"
})

export const baseTuiArgTypes = (colsRange?: { min?: number; max?: number; step?: number }) => ({
  theme: tuiThemeArgType,
  cols: tuiColsArgType(colsRange?.min ?? 56, colsRange?.max ?? 132, colsRange?.step ?? 4)
})
