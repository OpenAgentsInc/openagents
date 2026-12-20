import {
  type DarklitLintReportPayload,
  EFFECT_UI_CHANNELS
} from "@openagentsinc/storybook-effect-ui/events"
import * as React from "react"
import { addons, types, useChannel, useGlobals, useStorybookApi, useStorybookState } from "storybook/internal/manager-api"
import { renderRingSvg, type RingTone } from "../shared-ui.ts"

const ADDON_ID = "openagents/darklit-lint"
const PANEL_ID = `${ADDON_ID}/panel`
const TOOL_ID = `${ADDON_ID}/toolbar`

const VIEWPORTS = [390, 768, 1440] as const
const GROUNDS = ["void", "surface-0", "surface-1"] as const

const ringToneForBudget = (report: DarklitLintReportPayload | null): RingTone => {
  if (report === null || report.status === "unbounded") return "idle"
  return report.status === "pass" ? "ok" : "alert"
}

const statusLabelForBudget = (report: DarklitLintReportPayload | null): string => {
  if (report === null) return "Measuring"
  if (report.status === "unbounded") return `${report.words}w`
  const verdict = report.status === "pass" ? "Pass" : "Over budget"
  return `${report.words}/${report.budgetWords}w · ${verdict}`
}

const DarklitToolbar: React.FC = () => {
  const [globals, updateGlobals] = useGlobals()
  const state = useStorybookState()
  const api = useStorybookApi()
  const [report, setReport] = React.useState<DarklitLintReportPayload | null>(null)

  const emit = useChannel({
    [EFFECT_UI_CHANNELS.DARKLIT_REPORT]: (payload: DarklitLintReportPayload) => {
      if (!state.storyId || payload.storyId === state.storyId) {
        setReport(payload)
      }
    }
  })

  React.useEffect(() => {
    emit(EFFECT_UI_CHANNELS.REQUEST_SNAPSHOT)
  }, [state.storyId, emit])

  const activeViewport = Number(globals["viewport"] ?? 1440)
  const activeGround = String(globals["ground"] ?? "void")
  const reducedMotion = Boolean(globals["reducedMotion"])
  const isStoryView = state.viewMode === "story" && Boolean(state.storyId)

  const goToDocs = () => {
    if (!state.storyId) return
    const docsId = state.storyId.replace(/--[^-]+$/, "--docs")
    try {
      api.selectStory(docsId)
    } catch {
      // Fallback if story has no docs entry.
    }
  }

  return React.createElement(
    React.Fragment,
    null,
    isStoryView
      ? React.createElement(
          "div",
          { className: "oa-mgr-toolbar-group" },
          React.createElement(
            "button",
            {
              type: "button",
              className: "oa-mgr-chip",
              "data-testid": "oa-toolbar-back-to-docs",
              onClick: goToDocs,
              title: "Return to component docs"
            },
            "<- Docs"
          )
        )
      : null,
    React.createElement(
      "div",
      {
        className: "oa-mgr-toolbar-group",
        role: "group",
        "aria-label": "Viewport",
        "data-testid": "oa-toolbar-viewport"
      },
      VIEWPORTS.map((vp) =>
        React.createElement(
          "button",
          {
            key: vp,
            type: "button",
            className: "oa-mgr-chip",
            "data-active": String(activeViewport === vp),
            "data-testid": `oa-viewport-${vp}`,
            onClick: () => updateGlobals({ viewport: vp })
          },
          String(vp)
        )
      )
    ),
    React.createElement(
      "div",
      {
        className: "oa-mgr-toolbar-group",
        role: "group",
        "aria-label": "Ground",
        "data-testid": "oa-toolbar-ground"
      },
      GROUNDS.map((ground) =>
        React.createElement(
          "button",
          {
            key: ground,
            type: "button",
            className: "oa-mgr-chip",
            "data-active": String(activeGround === ground),
            "data-testid": `oa-ground-${ground}`,
            onClick: () => updateGlobals({ ground })
          },
          ground
        )
      )
    ),
    React.createElement(
      "div",
      {
        className: "oa-mgr-toolbar-group",
        role: "group",
        "aria-label": "Motion",
        "data-testid": "oa-toolbar-motion"
      },
      React.createElement(
        "button",
        {
          type: "button",
          className: "oa-mgr-chip",
          "data-active": String(!reducedMotion),
          "data-testid": "oa-motion-normal",
          onClick: () => updateGlobals({ reducedMotion: false })
        },
        "normal"
      ),
      React.createElement(
        "button",
        {
          type: "button",
          className: "oa-mgr-chip",
          "data-active": String(reducedMotion),
          "data-testid": "oa-motion-reduced",
          onClick: () => updateGlobals({ reducedMotion: true })
        },
        "reduced"
      )
    ),
    React.createElement(
      "div",
      {
        className: "oa-mgr-toolbar-group",
        "data-testid": "oa-toolbar-word-budget"
      },
      React.createElement(
        "span",
        { className: "oa-mgr-readout" },
        renderRingSvg(ringToneForBudget(report), statusLabelForBudget(report)),
        React.createElement("span", null, statusLabelForBudget(report))
      )
    )
  )
}

const DarklitLintPanel: React.FC = () => {
  const state = useStorybookState()
  const [report, setReport] = React.useState<DarklitLintReportPayload | null>(null)

  const emit = useChannel({
    [EFFECT_UI_CHANNELS.DARKLIT_REPORT]: (payload: DarklitLintReportPayload) => {
      if (!state.storyId || payload.storyId === state.storyId) {
        setReport(payload)
      }
    }
  })

  React.useEffect(() => {
    emit(EFFECT_UI_CHANNELS.REQUEST_SNAPSHOT)
  }, [state.storyId, emit])

  const tokenEntries = React.useMemo(() => {
    if (report === null) return []
    const declared = new Set(report.declaredTokens)
    const all = Object.entries(report.tokens)
    const prioritized = all.filter(([name]) => declared.has(name))
    const rest = all.filter(([name]) => !declared.has(name))
    return [...prioritized, ...rest]
  }, [report])

  const verdictLabel =
    report === null
      ? "Measuring"
      : report.status === "pass"
        ? "Pass"
        : report.status === "over-budget"
          ? "Over budget"
          : "Unbounded"

  return React.createElement(
    "div",
    {
      className: "oa-mgr-panel",
      "data-testid": "oa-darklit-lint-panel"
    },
    React.createElement(
      "section",
      { className: "oa-mgr-card", "data-testid": "oa-darklit-word-card" },
      React.createElement(
        "div",
        { className: "oa-mgr-card-header" },
        React.createElement(
          "span",
          { className: "oa-mgr-inline-pair" },
          renderRingSvg(ringToneForBudget(report), verdictLabel),
          React.createElement("span", { className: "oa-mgr-primary" }, "Word budget")
        ),
        React.createElement(
          "span",
          {
            className: "oa-mgr-muted",
            "data-testid": "oa-darklit-budget-status",
            "data-budget-status": report?.status ?? "pending"
          },
          verdictLabel
        )
      ),
      React.createElement(
        "div",
        { className: "oa-mgr-row" },
        React.createElement("span", { className: "oa-mgr-primary" }, "Rendered words"),
        React.createElement(
          "span",
          { className: "oa-mgr-mono-value", "data-testid": "oa-darklit-word-count" },
          report
            ? report.budgetWords !== null
              ? `${report.words} / ${report.budgetWords}`
              : String(report.words)
            : "—"
        )
      ),
      React.createElement(
        "div",
        { className: "oa-mgr-row" },
        React.createElement("span", { className: "oa-mgr-primary" }, "Stage"),
        React.createElement(
          "span",
          { className: "oa-mgr-mono-value" },
          report
            ? `${report.viewport}px · ${report.ground} · ${report.reducedMotion ? "reduced" : "normal"}`
            : "—"
        )
      ),
      report?.spec
        ? React.createElement(
            "div",
            { className: "oa-mgr-row" },
            React.createElement("span", { className: "oa-mgr-primary" }, "Spec"),
            React.createElement("span", { className: "oa-mgr-mono-value" }, report.spec)
          )
        : null,
      report?.visibleSample
        ? React.createElement(
            "pre",
            { className: "oa-mgr-code", style: { marginTop: "8px" } },
            report.visibleSample
          )
        : null
    ),
    React.createElement(
      "section",
      { className: "oa-mgr-card", "data-testid": "oa-darklit-tokens-card" },
      React.createElement(
        "div",
        { className: "oa-mgr-card-header" },
        React.createElement(
          "span",
          { className: "oa-mgr-inline-pair" },
          renderRingSvg("active", "Tokens"),
          React.createElement("span", { className: "oa-mgr-primary" }, "Resolved tokens")
        ),
        React.createElement("span", { className: "oa-mgr-muted" }, String(tokenEntries.length))
      ),
      React.createElement(
        "ul",
        { className: "oa-mgr-list" },
        tokenEntries.map(([name, value]) =>
          React.createElement(
            "li",
            { key: name, className: "oa-mgr-row" },
            React.createElement("span", { className: "oa-mgr-mono-value" }, name),
            React.createElement("span", { className: "oa-mgr-mono-value" }, value)
          )
        )
      )
    )
  )
}

export const registerDarklitLintAddon = (): void => {
  addons.register(ADDON_ID, () => {
    addons.add(TOOL_ID, {
      type: types.TOOL,
      title: "Darklit Stage Controls",
      render: () => React.createElement(DarklitToolbar)
    })
    addons.add(PANEL_ID, {
      type: types.PANEL,
      title: "Darklit Lint",
      render: ({ active }) => (active ? React.createElement(DarklitLintPanel) : null)
    })
  })
}
