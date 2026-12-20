import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { CLAUDE_THEME_NAMES } from "./claude/claudePalette.ts"
import { CODEX_THEME_NAMES } from "./codex/codexPalette.ts"
import { TuiSceneStage } from "./TuiSceneStage.ts"
import { TUI_THEME_PRESETS } from "./types.ts"

export type ComparisonStatusKind =
  | "psionic-ahead"
  | "parity"
  | "visual-delta"
  | "missing-p0"
  | "missing-p1"
  | "missing-p2"
  | "skip"

export type ComparisonLayoutMode = "side-by-side" | "stacked" | "codex-only" | "psionic-only"

const STATUS_META: Record<
  ComparisonStatusKind,
  { readonly badge: string; readonly tone: "ahead" | "parity" | "delta" | "missing" | "skip" }
> = {
  "psionic-ahead": { badge: "PSIONIC AHEAD", tone: "ahead" },
  parity: { badge: "PARITY", tone: "parity" },
  "visual-delta": { badge: "VISUAL / UX DELTA", tone: "delta" },
  "missing-p0": { badge: "MISSING IN PSIONIC · P0", tone: "missing" },
  "missing-p1": { badge: "MISSING IN PSIONIC · P1", tone: "missing" },
  "missing-p2": { badge: "MISSING IN PSIONIC · P2", tone: "delta" },
  skip: { badge: "CODEX NOVELTY · SKIP", tone: "skip" }
}

export const TuiComparisonStageProps = Schema.Struct({
  comparisonId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  psionicTitle: Schema.String,
  psionicModule: Schema.String,
  psionicSceneId: Schema.String,
  psionicArgsJson: Schema.String,
  psionicThemeLabel: Schema.String,
  psionicClosestSceneId: Schema.optional(Schema.String),
  psionicClosestTitle: Schema.optional(Schema.String),
  psionicClosestArgsJson: Schema.optional(Schema.String),
  codexTitle: Schema.String,
  codexModule: Schema.String,
  codexSceneId: Schema.String,
  codexArgsJson: Schema.String,
  codexThemeLabel: Schema.String,
  rightVendorLabel: Schema.optional(Schema.String),
  defaultLayout: Schema.String,
  defaultLeftMode: Schema.String,
  deltasJson: Schema.String
})
export type TuiComparisonStageProps = typeof TuiComparisonStageProps.Type

const TuiComparisonStageModel = Schema.Struct({
  layoutOverride: Schema.NullOr(Schema.String),
  leftModeOverride: Schema.NullOr(Schema.String)
})

const TuiComparisonStageMsg = UiSchema.TaggedEnum({
  SetLayout: { layout: Schema.String },
  SetLeftMode: { mode: Schema.String }
})

export const TuiComparisonStage = Html.component({
  name: "TuiComparisonStage",
  props: TuiComparisonStageProps,
  model: TuiComparisonStageModel,
  message: TuiComparisonStageMsg,
  restore: false
}).make({
  init: () => ({
    layoutOverride: null,
    leftModeOverride: null
  }),
  update: {
    SetLayout: ($, { layout }) => $.evolve({ layoutOverride: layout }),
    SetLeftMode: ($, { mode }) => $.evolve({ leftModeOverride: mode })
  },
  view: (h, model) => {
    const statusKey = (
      h.props.status in STATUS_META ? h.props.status : "visual-delta"
    ) as ComparisonStatusKind
    const rightVendor = h.props.rightVendorLabel ?? "Codex"
    const meta =
      statusKey === "skip" && rightVendor !== "Codex"
        ? { badge: `${rightVendor.toUpperCase()} NOVELTY · SKIP`, tone: "skip" as const }
        : STATUS_META[statusKey]

    const activeLayout = (model.layoutOverride ?? h.props.defaultLayout ?? "side-by-side") as ComparisonLayoutMode
    const hasClosest = Boolean(h.props.psionicClosestSceneId)
    const leftMode = model.leftModeOverride ?? h.props.defaultLeftMode ?? "default"
    const useClosest = hasClosest && leftMode === "closest"

    const resolvedPsiSceneId = useClosest
      ? h.props.psionicClosestSceneId!
      : h.props.psionicSceneId
    const resolvedPsiTitle = useClosest
      ? (h.props.psionicClosestTitle ?? h.props.psionicTitle)
      : h.props.psionicTitle
    const resolvedPsiArgsJson = useClosest
      ? (h.props.psionicClosestArgsJson ?? h.props.psionicArgsJson)
      : h.props.psionicArgsJson

    let deltas: ReadonlyArray<string> = []
    try {
      const parsed = JSON.parse(h.props.deltasJson)
      if (Array.isArray(parsed)) {
        deltas = parsed.map(String)
      }
    } catch {
      deltas = []
    }

    const layoutModes: ReadonlyArray<readonly [ComparisonLayoutMode, string]> = [
      ["side-by-side", "Side-by-Side"],
      ["stacked", "Stacked"],
      ["codex-only", `${rightVendor} Only`],
      ["psionic-only", "Psionic Only"]
    ]

    const showPsionic = activeLayout !== "codex-only"
    const showCodex = activeLayout !== "psionic-only"

    return h.div
      .class("oa-tui-compare")
      .attrs({
        "data-words": "skip",
        "data-testid": `tui-compare-${h.props.comparisonId}`,
        "data-layout": activeLayout
      })
      .children(
        h.div.class("oa-tui-compare-header").children(
          h.div.class("oa-tui-compare-title-row").children(
            h.div.class("oa-tui-compare-heading-group").children(
              h.span
                .class("oa-tui-compare-badge")
                .attrs({ "data-tone": meta.tone })
                .children(meta.badge),
              h.span.class("oa-tui-compare-title").children(h.props.title)
            ),
            h.div.class("oa-tui-compare-controls").children(
              hasClosest
                ? h.div.class("oa-tui-compare-pill-group").children(
                    h.button
                      .class("oa-tui-compare-btn")
                      .attrs({
                        type: "button",
                        "data-active": !useClosest ? "true" : undefined
                      })
                      .on("click", () => TuiComparisonStageMsg.SetLeftMode({ mode: "default" }))
                      .children("Gap Spec"),
                    h.button
                      .class("oa-tui-compare-btn")
                      .attrs({
                        type: "button",
                        "data-active": useClosest ? "true" : undefined
                      })
                      .on("click", () => TuiComparisonStageMsg.SetLeftMode({ mode: "closest" }))
                      .children("Closest Psionic")
                  )
                : null,
              h.div.class("oa-tui-compare-pill-group").children(
                ...layoutModes.map(([modeKey, label]) =>
                  h.button
                    .class("oa-tui-compare-btn")
                    .attrs({
                      type: "button",
                      "data-active": activeLayout === modeKey ? "true" : undefined
                    })
                    .on("click", () => TuiComparisonStageMsg.SetLayout({ layout: modeKey }))
                    .children(label)
                )
              )
            )
          ),
          h.div.class("oa-tui-compare-paths").children(
            h.span.class("oa-tui-compare-path").children(`Psionic: ${h.props.psionicModule}`),
            h.span.class("oa-tui-compare-sep").children("↔"),
            h.span.class("oa-tui-compare-path").children(`${rightVendor}: ${h.props.codexModule}`)
          ),
          deltas.length > 0
            ? h.div.class("oa-tui-compare-deltas").children(
                ...deltas.map((d) => h.span.class("oa-tui-compare-delta-chip").children(d))
              )
            : null
        ),
        h.div
          .class("oa-tui-compare-grid")
          .attrs({ "data-layout": activeLayout })
          .children(
            showPsionic
              ? h.div.class("oa-tui-compare-pane").children(
                  TuiSceneStage(h, {
                    key: `psi-${h.props.comparisonId}-${resolvedPsiSceneId}`,
                    props: {
                      sceneId: resolvedPsiSceneId,
                      title: resolvedPsiTitle,
                      interactive: resolvedPsiSceneId !== "psionic-gap-diagnostic-card",
                      showCursor: false,
                      themeLabel: h.props.psionicThemeLabel,
                      argsJson: resolvedPsiArgsJson
                    }
                  })
                )
              : null,
            showCodex
              ? h.div.class("oa-tui-compare-pane").children(
                  TuiSceneStage(h, {
                    key: `cdx-${h.props.comparisonId}-${h.props.codexSceneId}`,
                    props: {
                      sceneId: h.props.codexSceneId,
                      title: h.props.codexTitle,
                      interactive: true,
                      showCursor: true,
                      themeLabel: h.props.codexThemeLabel,
                      argsJson: h.props.codexArgsJson
                    }
                  })
                )
              : null
          )
      )
  }
})

export interface SideBySideComparisonSpec {
  readonly id: string
  readonly title: string
  readonly status: ComparisonStatusKind
  readonly psionicTitle: string
  readonly psionicModule: string
  readonly psionicSceneId: string
  readonly psionicFixedArgs?: Record<string, unknown> | undefined
  readonly psionicClosestSceneId?: string | undefined
  readonly psionicClosestTitle?: string | undefined
  readonly psionicClosestFixedArgs?: Record<string, unknown> | undefined
  readonly codexTitle: string
  readonly codexModule: string
  readonly codexSceneId: string
  readonly codexFixedArgs?: Record<string, unknown> | undefined
  readonly deltas: ReadonlyArray<string>
}

export const comparisonArgTypes = {
  viewMode: {
    control: { type: "select" as const },
    options: ["side-by-side", "stacked", "codex-only", "psionic-only"],
    description: "Comparison pane arrangement"
  },
  psionicFallback: {
    control: { type: "select" as const },
    options: ["default", "closest"],
    description: "For Codex-only gaps: show Gap Diagnostic Spec vs Closest Psionic Surface"
  },
  psionicTheme: {
    control: { type: "select" as const },
    options: [...TUI_THEME_PRESETS],
    description: "Psionic Code TUI OKLCH theme preset"
  },
  codexTheme: {
    control: { type: "select" as const },
    options: [...CODEX_THEME_NAMES],
    description: "Codex TUI .tmTheme / OSC-11 palette preset"
  },
  cols: {
    control: { type: "range" as const, min: 64, max: 132, step: 4 },
    description: "Per-pane terminal width in columns"
  },
  rows: {
    control: { type: "range" as const, min: 16, max: 40, step: 2 },
    description: "Per-pane terminal height in rows"
  }
}

export const defaultComparisonArgs = {
  viewMode: "side-by-side" as ComparisonLayoutMode,
  psionicFallback: "default" as "default" | "closest",
  psionicTheme: "darklit",
  codexTheme: "codex-dark",
  cols: 80,
  rows: 24
}

export const codexCatalogArgTypes = (colsMin = 60, colsMax = 148, rowsMin = 16, rowsMax = 42) => ({
  codexTheme: {
    control: { type: "select" as const },
    options: [...CODEX_THEME_NAMES],
    description: "Codex TUI .tmTheme / OSC-11 palette (`codex-dark`, `darklit`, `ada`, `curie`, `babbage`, `davinci`, `codex-light`, `ansi16`)"
  },
  cols: {
    control: { type: "range" as const, min: colsMin, max: colsMax, step: 4 },
    description: "Terminal width in character columns"
  },
  rows: {
    control: { type: "range" as const, min: rowsMin, max: rowsMax, step: 2 },
    description: "Terminal height in character rows"
  }
})

export const makeSideBySideComparisonTarget = (
  spec: SideBySideComparisonSpec
): EffectStoryTarget<Record<string, unknown>> => ({
  kind: "component",
  component: TuiComparisonStage,
  propsFromArgs: (args) => {
    const cols = typeof args["cols"] === "number" ? args["cols"] : 92
    const rows = typeof args["rows"] === "number" ? args["rows"] : 24
    const psionicTheme = typeof args["psionicTheme"] === "string" ? args["psionicTheme"] : "darklit"
    const codexTheme = typeof args["codexTheme"] === "string" ? args["codexTheme"] : "codex-dark"
    const viewMode = typeof args["viewMode"] === "string" ? args["viewMode"] : "side-by-side"
    const leftMode = typeof args["psionicFallback"] === "string" ? args["psionicFallback"] : "default"

    const psiArgs = {
      theme: psionicTheme,
      cols,
      rows,
      ...(spec.psionicFixedArgs ?? {})
    }
    const psiClosestArgs = spec.psionicClosestFixedArgs
      ? {
          theme: psionicTheme,
          cols,
          rows,
          ...spec.psionicClosestFixedArgs
        }
      : undefined
    const cdxArgs = {
      codexTheme,
      cols,
      rows,
      ...(spec.codexFixedArgs ?? {})
    }

    return {
      comparisonId: spec.id,
      title: spec.title,
      status: spec.status,
      psionicTitle: spec.psionicTitle,
      psionicModule: spec.psionicModule,
      psionicSceneId: spec.psionicSceneId,
      psionicArgsJson: JSON.stringify(psiArgs),
      psionicThemeLabel: psionicTheme,
      ...(spec.psionicClosestSceneId ? { psionicClosestSceneId: spec.psionicClosestSceneId } : {}),
      ...(spec.psionicClosestTitle ? { psionicClosestTitle: spec.psionicClosestTitle } : {}),
      ...(psiClosestArgs ? { psionicClosestArgsJson: JSON.stringify(psiClosestArgs) } : {}),
      codexTitle: spec.codexTitle,
      codexModule: spec.codexModule,
      codexSceneId: spec.codexSceneId,
      codexArgsJson: JSON.stringify(cdxArgs),
      codexThemeLabel: codexTheme,
      defaultLayout: viewMode,
      defaultLeftMode: leftMode,
      deltasJson: JSON.stringify(spec.deltas)
    }
  }
})

export interface ClaudeSideBySideComparisonSpec {
  readonly id: string
  readonly title: string
  readonly status: ComparisonStatusKind
  readonly psionicTitle: string
  readonly psionicModule: string
  readonly psionicSceneId: string
  readonly psionicFixedArgs?: Record<string, unknown> | undefined
  readonly psionicClosestSceneId?: string | undefined
  readonly psionicClosestTitle?: string | undefined
  readonly psionicClosestFixedArgs?: Record<string, unknown> | undefined
  readonly claudeTitle: string
  readonly claudeModule: string
  readonly claudeSceneId: string
  readonly claudeFixedArgs?: Record<string, unknown> | undefined
  readonly deltas: ReadonlyArray<string>
}

export const claudeComparisonArgTypes = {
  viewMode: {
    control: { type: "select" as const },
    options: ["side-by-side", "stacked", "codex-only", "psionic-only"],
    description: "Comparison pane arrangement (`codex-only` isolates right Claude Code pane)"
  },
  psionicFallback: {
    control: { type: "select" as const },
    options: ["default", "closest"],
    description: "For Claude-only gaps: show Gap Diagnostic Spec vs Closest Psionic Surface"
  },
  psionicTheme: {
    control: { type: "select" as const },
    options: [...TUI_THEME_PRESETS],
    description: "Psionic Code TUI OKLCH theme preset"
  },
  claudeTheme: {
    control: { type: "select" as const },
    options: [...CLAUDE_THEME_NAMES],
    description: "Claude Code TUI 72-token palette preset (`claude-dark`, `claude-darklit`, `claude-dark-daltonized`, `claude-light`, `claude-light-daltonized`, `claude-dark-ansi`, `claude-light-ansi`)"
  },
  cols: {
    control: { type: "range" as const, min: 64, max: 132, step: 4 },
    description: "Per-pane terminal width in columns (80 fits cleanly side-by-side at 1440x900)"
  },
  rows: {
    control: { type: "range" as const, min: 16, max: 40, step: 2 },
    description: "Per-pane terminal height in rows"
  }
}

export const defaultClaudeComparisonArgs = {
  viewMode: "side-by-side" as ComparisonLayoutMode,
  psionicFallback: "default" as "default" | "closest",
  psionicTheme: "darklit",
  claudeTheme: "claude-dark",
  cols: 80,
  rows: 24
}

export const claudeCatalogArgTypes = (colsMin = 60, colsMax = 148, rowsMin = 16, rowsMax = 42) => ({
  claudeTheme: {
    control: { type: "select" as const },
    options: [...CLAUDE_THEME_NAMES],
    description: "Claude Code TUI 72-token palette (`claude-dark`, `claude-darklit`, `claude-dark-daltonized`, `claude-light`, `claude-light-daltonized`, `claude-dark-ansi`, `claude-light-ansi`)"
  },
  cols: {
    control: { type: "range" as const, min: colsMin, max: colsMax, step: 4 },
    description: "Terminal width in character columns"
  },
  rows: {
    control: { type: "range" as const, min: rowsMin, max: rowsMax, step: 2 },
    description: "Terminal height in character rows"
  }
})

export const makeClaudeSideBySideComparisonTarget = (
  spec: ClaudeSideBySideComparisonSpec
): EffectStoryTarget<Record<string, unknown>> => ({
  kind: "component",
  component: TuiComparisonStage,
  propsFromArgs: (args) => {
    const cols = typeof args["cols"] === "number" ? args["cols"] : 80
    const rows = typeof args["rows"] === "number" ? args["rows"] : 24
    const psionicTheme = typeof args["psionicTheme"] === "string" ? args["psionicTheme"] : "darklit"
    const claudeTheme = typeof args["claudeTheme"] === "string" ? args["claudeTheme"] : "claude-dark"
    const viewMode = typeof args["viewMode"] === "string" ? args["viewMode"] : "side-by-side"
    const leftMode = typeof args["psionicFallback"] === "string" ? args["psionicFallback"] : "default"

    const psiArgs = {
      theme: psionicTheme,
      cols,
      rows,
      ...(spec.psionicFixedArgs ?? {})
    }
    const psiClosestArgs = spec.psionicClosestFixedArgs
      ? {
          theme: psionicTheme,
          cols,
          rows,
          ...spec.psionicClosestFixedArgs
        }
      : undefined
    const claudeArgs = {
      claudeTheme,
      cols,
      rows,
      ...(spec.claudeFixedArgs ?? {})
    }

    return {
      comparisonId: spec.id,
      title: spec.title,
      status: spec.status,
      psionicTitle: spec.psionicTitle,
      psionicModule: spec.psionicModule,
      psionicSceneId: spec.psionicSceneId,
      psionicArgsJson: JSON.stringify(psiArgs),
      psionicThemeLabel: psionicTheme,
      ...(spec.psionicClosestSceneId ? { psionicClosestSceneId: spec.psionicClosestSceneId } : {}),
      ...(spec.psionicClosestTitle ? { psionicClosestTitle: spec.psionicClosestTitle } : {}),
      ...(psiClosestArgs ? { psionicClosestArgsJson: JSON.stringify(psiClosestArgs) } : {}),
      codexTitle: spec.claudeTitle,
      codexModule: spec.claudeModule,
      codexSceneId: spec.claudeSceneId,
      codexArgsJson: JSON.stringify(claudeArgs),
      codexThemeLabel: claudeTheme,
      rightVendorLabel: "Claude Code",
      defaultLayout: viewMode,
      defaultLeftMode: leftMode,
      deltasJson: JSON.stringify(spec.deltas)
    }
  }
})
