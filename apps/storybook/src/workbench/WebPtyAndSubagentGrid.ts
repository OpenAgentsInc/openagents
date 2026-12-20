import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon, RingGlyph, type RingGlyphState, type RingGlyphTone } from "@openagentsinc/ui"
import {
  WB_COLORS,
  WB_FONTS,
  wbBadge,
  wbButtonStyle,
  wbInputStyle,
  wbStageStyle,
  wbTopChromeStyle,
  wbTrafficLights
} from "./workbenchStyles.ts"

export const PtyGridViewModeSchema = Schema.Literals(["pty-only", "grid-only", "combined"])
export type PtyGridViewMode = typeof PtyGridViewModeSchema.Type

export const GridDensitySchema = Schema.Literals(["3x2", "2x2"])
export type GridDensity = typeof GridDensitySchema.Type

export const PtyTabIdSchema = Schema.Literals(["zsh", "vitest", "qwen-serve"])
export type PtyTabId = typeof PtyTabIdSchema.Type

export const SubagentStatusSchema = Schema.Literals([
  "Running",
  "Needs Approval",
  "Verifying",
  "Completed",
  "Paused"
])
export type SubagentStatus = typeof SubagentStatusSchema.Type

const PtyLineSchema = Schema.Struct({
  lineNo: Schema.Number,
  text: Schema.String,
  tone: Schema.Literals(["default", "ok", "warn", "info", "cmd"])
})
type PtyLine = typeof PtyLineSchema.Type

const SubagentCardSchema = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  worktree: Schema.String,
  status: SubagentStatusSchema,
  tps: Schema.Number,
  tokensK: Schema.Number,
  streamTail: Schema.Array(Schema.String),
  steerDraft: Schema.String
})
type SubagentCard = typeof SubagentCardSchema.Type

const MintedTerminalChipSchema = Schema.Struct({
  id: Schema.String,
  tabLabel: Schema.String,
  rangeLabel: Schema.String,
  snippet: Schema.String
})

const INITIAL_PTY_BUFFERS: Record<PtyTabId, ReadonlyArray<PtyLine>> = {
  zsh: [
    { lineNo: 11, text: "chris@macbook-pro ~/work/openagents (wt/ui-parity) % git status -sb", tone: "cmd" },
    { lineNo: 12, text: "## wt/ui-parity...origin/wt/ui-parity [ahead 2]", tone: "info" },
    { lineNo: 13, text: " M apps/storybook/src/workbench/WebPtyAndSubagentGrid.ts", tone: "default" },
    { lineNo: 14, text: "chris@macbook-pro ~/work/openagents % pnpm --filter @openagentsinc/storybook check", tone: "cmd" },
    { lineNo: 15, text: "> @openagentsinc/storybook@0.1.0 check", tone: "default" },
    { lineNo: 16, text: "> tsc --noEmit -p tsconfig.json", tone: "default" },
    { lineNo: 17, text: "✓ Checked 5 Workbench MVU modules + 16 CSF3 stories in 612ms", tone: "ok" },
    { lineNo: 18, text: "✓ 0 errors · 0 warnings · Effect 4.2 strict mode", tone: "ok" },
    { lineNo: 19, text: "Done in 0.84s using pnpm v10.6.1", tone: "info" }
  ],
  vitest: [
    { lineNo: 11, text: " DEV  v3.1.2 /Users/chris/work/openagents/packages/storybook-effect-ui", tone: "info" },
    { lineNo: 12, text: " ✓ test/render.test.ts (9 tests) 24ms", tone: "ok" },
    { lineNo: 13, text: " ✓ test/schemaArgTypes.test.ts (11 tests) 17ms", tone: "ok" },
    { lineNo: 14, text: " ✓ test/darklitWordBudget.test.ts (7 tests) 11ms", tone: "ok" },
    { lineNo: 15, text: " Test Files  3 passed (3)", tone: "ok" },
    { lineNo: 16, text: "      Tests  27 passed (27)", tone: "ok" },
    { lineNo: 17, text: "   Duration  198ms (transform 42ms, collect 61ms)", tone: "default" },
    { lineNo: 18, text: " PASS  Waiting for file changes... press h to show help", tone: "info" },
    { lineNo: 19, text: " watching apps/storybook/src/workbench/**/*.ts", tone: "default" }
  ],
  "qwen-serve": [
    { lineNo: 11, text: "[psionic-qwen4-serve] Metal M4 Max · Unified VRAM 96.0 GB bound", tone: "info" },
    { lineNo: 12, text: "[kv-pager] PagedAttention block_size=32 · 6 subagent prefix trees cached", tone: "default" },
    { lineNo: 13, text: "[slot:0] Lead Coordinator · prefix_hit=94.2% · decode=148.4 tok/s", tone: "ok" },
    { lineNo: 14, text: "[slot:1] UI Coverage A    · prefix_hit=91.8% · decode=132.1 tok/s", tone: "ok" },
    { lineNo: 15, text: "[slot:2] UI Coverage B    · paused awaiting tool approval (git worktree)", tone: "warn" },
    { lineNo: 16, text: "[slot:3] Diff Verifier    · prefix_hit=96.0% · decode=116.7 tok/s", tone: "ok" },
    { lineNo: 17, text: "[slot:4] Security Auditor · scanning sandbox & CSP invariants (124 tok/s)", tone: "info" },
    { lineNo: 18, text: "[slot:5] Perf Bench       · completed p95 flush=3.8ms (<16ms budget)", tone: "ok" },
    { lineNo: 19, text: "[telemetry] aggregate throughput = 520.2 tok/s across 6 workers", tone: "info" }
  ]
}

const PTY_TAB_LABELS: Record<PtyTabId, string> = {
  zsh: "1: zsh · openagents",
  vitest: "2: vitest --watch",
  "qwen-serve": "3: psionic-qwen4-serve"
}

export const INITIAL_SIX_SUBAGENTS: ReadonlyArray<SubagentCard> = [
  {
    id: "lead-coordinator",
    role: "Lead Coordinator",
    worktree: "wt/ui-parity",
    status: "Running",
    tps: 148,
    tokensK: 42.1,
    streamTail: [
      "▸ Partitioned Bucket 3 into 5 orthogonal Effect UI organisms",
      "▸ Syncing shared Darklit v2 tokens (#000000 void / #09090b s0)",
      "▸ Awaiting Diff Verifier & Security Auditor sign-off..."
    ],
    steerDraft: ""
  },
  {
    id: "ui-coverage-a",
    role: "UI Coverage A",
    worktree: "wt/ui-cov-a",
    status: "Running",
    tps: 132,
    tokensK: 28.4,
    streamTail: [
      "▸ Built SplitDropdownButton with all 29 IDE/Terminal targets",
      "▸ Verified 16px straddled sash dblclick -> 50/50 reset",
      "▸ Auditing 720px / 960px responsive auto-collapse..."
    ],
    steerDraft: ""
  },
  {
    id: "ui-coverage-b",
    role: "UI Coverage B",
    worktree: "wt/ui-cov-b",
    status: "Needs Approval",
    tps: 0,
    tokensK: 19.8,
    streamTail: [
      "▸ Wired RichAgenticComposer 19 atomic pills & Ultra ring",
      "⚠ Pending approval: `pnpm --filter @openagentsinc/storybook check`",
      "▸ Click Approve to resume typecheck verification"
    ],
    steerDraft: ""
  },
  {
    id: "diff-verifier",
    role: "Diff Verifier",
    worktree: "wt/ui-parity",
    status: "Verifying",
    tps: 116,
    tokensK: 31.0,
    streamTail: [
      "▸ Checked gutter '+' inline comment -> DiffReviewCommentChip",
      "▸ Checked L18–L41 unchanged fold expansion (24 lines)",
      "▸ Verifying right-edge TurnScrubRail 18-tick jump..."
    ],
    steerDraft: ""
  },
  {
    id: "security-auditor",
    role: "Security Auditor",
    worktree: "wt/sec-audit",
    status: "Running",
    tps: 124,
    tokensK: 22.6,
    streamTail: [
      "▸ Inspected Browser Computer-Use Take Control handoff",
      "▸ Verified zero unsanitized innerHTML or external fetches",
      "▸ Exclusive scope check: src/workbench & stories/workbench OK"
    ],
    steerDraft: ""
  },
  {
    id: "perf-bench",
    role: "Perf Bench",
    worktree: "wt/perf-bench",
    status: "Completed",
    tps: 0,
    tokensK: 15.2,
    streamTail: [
      "✓ MVU update phase p95: 0.42ms (budget: 4.0ms)",
      "✓ Virtual DOM view phase p95: 2.18ms (budget: 16.0ms)",
      "✓ All 6 subagent worktrees clean"
    ],
    steerDraft: ""
  }
]

export const WebPtyAndSubagentGridProps = Schema.Struct({
  viewMode: PtyGridViewModeSchema,
  splitPtyPane: Schema.Boolean,
  activePtyTab: PtyTabIdSchema,
  gridDensity: GridDensitySchema,
  selectionActive: Schema.Boolean
})
export type WebPtyAndSubagentGridProps = typeof WebPtyAndSubagentGridProps.Type

const WebPtyAndSubagentGridModel = Schema.Struct({
  viewMode: PtyGridViewModeSchema,
  activePtyTab: PtyTabIdSchema,
  secondaryPtyTab: PtyTabIdSchema,
  splitPtyPane: Schema.Boolean,
  ptySearchQuery: Schema.String,
  ptyCommandDraft: Schema.String,
  selectionStartLine: Schema.Number,
  selectionEndLine: Schema.Number,
  selectionActive: Schema.Boolean,
  zshLines: Schema.Array(PtyLineSchema),
  vitestLines: Schema.Array(PtyLineSchema),
  qwenLines: Schema.Array(PtyLineSchema),
  mintedChips: Schema.Array(MintedTerminalChipSchema),
  gridDensity: GridDensitySchema,
  subagents: Schema.Array(SubagentCardSchema)
})

const WebPtyAndSubagentGridMessage = UiSchema.TaggedEnum({
  SyncedFromProps: {},
  SetViewMode: { mode: PtyGridViewModeSchema },
  SelectedPtyTab: { tab: PtyTabIdSchema },
  ToggledSplitPtyPane: {},
  UpdatedPtySearch: { value: Schema.String },
  UpdatedPtyCommandDraft: { value: Schema.String },
  RanPtyCommand: { command: Schema.String },
  ToggledPtySelection: {},
  ClickedPtyLine: { lineNo: Schema.Number },
  AddedSelectionToChat: {},
  RemovedMintedChip: { id: Schema.String },
  SetGridDensity: { density: GridDensitySchema },
  ToggledSubagentAction: { id: Schema.String },
  UpdatedSubagentSteerDraft: { id: Schema.String, value: Schema.String },
  SubmittedSubagentSteer: { id: Schema.String }
})

export const WebPtyAndSubagentGrid = Html.component({
  name: "WebPtyAndSubagentGrid",
  props: WebPtyAndSubagentGridProps,
  model: WebPtyAndSubagentGridModel,
  message: WebPtyAndSubagentGridMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    viewMode: props.viewMode,
    activePtyTab: props.activePtyTab,
    secondaryPtyTab: "qwen-serve",
    splitPtyPane: props.splitPtyPane,
    ptySearchQuery: "",
    ptyCommandDraft: "",
    selectionStartLine: 14,
    selectionEndLine: 19,
    selectionActive: props.selectionActive,
    zshLines: [...INITIAL_PTY_BUFFERS.zsh],
    vitestLines: [...INITIAL_PTY_BUFFERS.vitest],
    qwenLines: [...INITIAL_PTY_BUFFERS["qwen-serve"]],
    mintedChips: [
      {
        id: "term-chip-init",
        tabLabel: "1: zsh · openagents",
        rangeLabel: "L14–L19",
        snippet: "✓ Checked 5 Workbench MVU modules + 16 CSF3 stories in 612ms"
      }
    ],
    gridDensity: props.gridDensity,
    subagents: INITIAL_SIX_SUBAGENTS.map((a) => ({
      ...a,
      streamTail: [...a.streamTail]
    }))
  }),
  subscriptions: ({ props }) => [
    Subscription.make(
      "sync-web-pty-subagent-props",
      [
        props.viewMode,
        props.splitPtyPane,
        props.activePtyTab,
        props.gridDensity,
        props.selectionActive
      ],
      () => Stream.make(WebPtyAndSubagentGridMessage.SyncedFromProps())
    )
  ],
  update: {
    SyncedFromProps: ($) =>
      $.evolve({
        viewMode: $.props.viewMode,
        splitPtyPane: $.props.splitPtyPane,
        activePtyTab: $.props.activePtyTab,
        gridDensity: $.props.gridDensity,
        selectionActive: $.props.selectionActive
      }),
    SetViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),
    SelectedPtyTab: ($, { tab }) => $.evolve({ activePtyTab: tab }),
    ToggledSplitPtyPane: ($) => $.evolve({ splitPtyPane: !$.model.splitPtyPane }),
    UpdatedPtySearch: ($, { value }) => $.evolve({ ptySearchQuery: value }),
    UpdatedPtyCommandDraft: ($, { value }) => $.evolve({ ptyCommandDraft: value }),
    RanPtyCommand: ($, { command }) => {
      const cmd = command.trim()
      if (cmd.length === 0) return $.model
      const currentList =
        $.model.activePtyTab === "zsh"
          ? $.model.zshLines
          : $.model.activePtyTab === "vitest"
            ? $.model.vitestLines
            : $.model.qwenLines
      const lastLineNo = currentList[currentList.length - 1]?.lineNo ?? 19
      const appended: ReadonlyArray<PtyLine> = [
        ...currentList,
        {
          lineNo: lastLineNo + 1,
          text: `chris@macbook-pro ~/work/openagents % ${cmd}`,
          tone: "cmd"
        },
        {
          lineNo: lastLineNo + 2,
          text: `✓ Executed "${cmd}" (exit 0 · 38ms)`,
          tone: "ok"
        }
      ]
      if ($.model.activePtyTab === "zsh") {
        return $.evolve({ zshLines: [...appended], ptyCommandDraft: "" })
      }
      if ($.model.activePtyTab === "vitest") {
        return $.evolve({ vitestLines: [...appended], ptyCommandDraft: "" })
      }
      return $.evolve({ qwenLines: [...appended], ptyCommandDraft: "" })
    },
    ToggledPtySelection: ($) =>
      $.evolve({
        selectionActive: !$.model.selectionActive,
        selectionStartLine: 14,
        selectionEndLine: 19
      }),
    ClickedPtyLine: ($, { lineNo }) =>
      $.evolve({
        selectionActive: true,
        selectionStartLine: Math.min(14, lineNo),
        selectionEndLine: Math.max(14, lineNo)
      }),
    AddedSelectionToChat: ($) => {
      const lines =
        $.model.activePtyTab === "zsh"
          ? $.model.zshLines
          : $.model.activePtyTab === "vitest"
            ? $.model.vitestLines
            : $.model.qwenLines
      const selected = lines.filter(
        (l) =>
          l.lineNo >= $.model.selectionStartLine && l.lineNo <= $.model.selectionEndLine
      )
      const snippet =
        selected.map((l) => l.text).find((t) => t.includes("✓")) ??
        selected[0]?.text ??
        "PTY output selection"
      const rangeLabel = `L${$.model.selectionStartLine}–L${$.model.selectionEndLine}`
      return $.evolve({
        mintedChips: [
          ...$.model.mintedChips,
          {
            id: `term-chip-${$.model.mintedChips.length + 1}`,
            tabLabel: PTY_TAB_LABELS[$.model.activePtyTab],
            rangeLabel,
            snippet
          }
        ]
      })
    },
    RemovedMintedChip: ($, { id }) =>
      $.evolve({
        mintedChips: $.model.mintedChips.filter((c) => c.id !== id)
      }),
    SetGridDensity: ($, { density }) => $.evolve({ gridDensity: density }),
    ToggledSubagentAction: ($, { id }) =>
      $.evolve({
        subagents: $.model.subagents.map((agent) => {
          if (agent.id !== id) return agent
          if (agent.status === "Needs Approval") {
            return {
              ...agent,
              status: "Running" as const,
              tps: 138,
              tokensK: Number((agent.tokensK + 1.4).toFixed(1)),
              streamTail: [
                ...agent.streamTail.slice(-2),
                "✓ Approved by user — running tsc --noEmit verification"
              ]
            }
          }
          if (agent.status === "Paused" || agent.status === "Completed") {
            return {
              ...agent,
              status: "Running" as const,
              tps: 126,
              streamTail: [
                ...agent.streamTail.slice(-2),
                "▸ Resumed worker fiber on worktree " + agent.worktree
              ]
            }
          }
          return {
            ...agent,
            status: "Paused" as const,
            tps: 0,
            streamTail: [
              ...agent.streamTail.slice(-2),
              "⏸ Paused at safe tool checkpoint"
            ]
          }
        })
      }),
    UpdatedSubagentSteerDraft: ($, { id, value }) =>
      $.evolve({
        subagents: $.model.subagents.map((agent) =>
          agent.id === id ? { ...agent, steerDraft: value } : agent
        )
      }),
    SubmittedSubagentSteer: ($, { id }) =>
      $.evolve({
        subagents: $.model.subagents.map((agent) => {
          if (agent.id !== id) return agent
          const msg = agent.steerDraft.trim()
          if (msg.length === 0) return agent
          return {
            ...agent,
            status: agent.status === "Completed" ? ("Running" as const) : agent.status,
            tps: agent.tps === 0 ? 134 : agent.tps,
            tokensK: Number((agent.tokensK + 0.8).toFixed(1)),
            steerDraft: "",
            streamTail: [
              ...agent.streamTail.slice(-2),
              `⚡ Steer applied: "${msg}"`
            ]
          }
        })
      })
  },
  view: (h, model) =>
    h.div
      .attrs({ "data-testid": "web-pty-subagent-grid-root" })
      .style({
        width: "100%",
        padding: "16px",
        backgroundColor: WB_COLORS.void,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: "12px"
      })
      .children(
        // Top View Switcher + Minted `TerminalSelectionChip` Context Bar
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexWrap: "wrap",
            padding: "8px 12px",
            borderRadius: "10px",
            backgroundColor: WB_COLORS.surface0,
            border: `1px solid ${WB_COLORS.hairline}`
          })
          .children(
            h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
              wbBadge(h, {
                label: "TerminalWorkspace PTY & 2D Subagent Supervision Grid",
                tone: "info",
                ring: { state: "working" }
              }),
              model.mintedChips.map((chip) =>
                h.span
                  .key(chip.id)
                  .attrs({ "data-testid": `minted-terminal-chip-${chip.id}` })
                  .style({
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "2px 8px",
                    borderRadius: "6px",
                    backgroundColor: WB_COLORS.surface1,
                    border: `1px solid ${WB_COLORS.okBorder}`,
                    color: WB_COLORS.ok,
                    fontFamily: WB_FONTS.mono,
                    fontSize: "11px"
                  })
                  .children(
                    Icon(h, { name: "terminal", size: 14 }),
                    `TerminalSelectionChip · ${chip.tabLabel} (${chip.rangeLabel})`,
                    h.button
                      .attrs({ type: "button", "aria-label": "Remove TerminalSelectionChip" })
                      .style({
                        backgroundColor: "transparent",
                        border: "none",
                        color: WB_COLORS.inkMuted,
                        cursor: "pointer",
                        padding: "0 2px"
                      })
                      .on("click", () =>
                        WebPtyAndSubagentGridMessage.RemovedMintedChip({ id: chip.id })
                      )
                      .children("×")
                  )
              )
            ),

            h.div.style({ display: "flex", gap: "6px", flexWrap: "wrap" }).children(
              (
                [
                  { id: "pty-only" as const, label: "Web PTY Drawer" },
                  { id: "grid-only" as const, label: "2D Subagent Grid (6)" },
                  { id: "combined" as const, label: "Combined Grid + PTY Dock" }
                ]
              ).map((m) =>
                h.button
                  .key(m.id)
                  .attrs({
                    type: "button",
                    "data-testid": `view-mode-${m.id}`
                  })
                  .style(
                    wbButtonStyle({
                      variant: model.viewMode === m.id ? "primary" : "subtle",
                      compact: true
                    })
                  )
                  .on("click", WebPtyAndSubagentGridMessage.SetViewMode({ mode: m.id }))
                  .children(m.label)
              )
            )
          ),

        model.viewMode === "grid-only" || model.viewMode === "combined"
          ? renderSubagentWorkbenchGrid(h, model)
          : null,

        model.viewMode === "pty-only" || model.viewMode === "combined"
          ? renderTerminalWorkspaceDrawer(h, model)
          : null
      )
})

const renderSubagentWorkbenchGrid = (
  h: Html.H<typeof WebPtyAndSubagentGridMessage.Type>,
  model: typeof WebPtyAndSubagentGridModel.Type
) => {
  const totalTps = model.subagents.reduce((sum, a) => sum + a.tps, 0)
  const visibleAgents =
    model.gridDensity === "2x2" ? model.subagents.slice(0, 4) : model.subagents

  const ringForStatus = (
    status: SubagentStatus
  ): { readonly state: RingGlyphState; readonly tone?: RingGlyphTone | undefined } => {
    switch (status) {
      case "Running":
        return { state: "working" }
      case "Verifying":
        return { state: "semantic", tone: "info" }
      case "Needs Approval":
        return { state: "semantic", tone: "warn" }
      case "Completed":
        return { state: "semantic", tone: "ok" }
      case "Paused":
        return { state: "idle" }
    }
  }

  const badgeToneForStatus = (status: SubagentStatus) =>
    status === "Running"
      ? ("info" as const)
      : status === "Needs Approval"
        ? ("warn" as const)
        : status === "Completed"
          ? ("ok" as const)
          : status === "Verifying"
            ? ("ultra" as const)
            : ("neutral" as const)

  return h.section
    .attrs({
      "aria-label": "2D SubagentWorkbenchGrid",
      "data-testid": "subagent-workbench-grid"
    })
    .style({
      ...wbStageStyle,
      minHeight: model.viewMode === "combined" ? "400px" : "560px"
    })
    .children(
      // Grid Header + 2x2 / 3x2 Density Switcher + Aggregate Throughput
      h.header.style(wbTopChromeStyle).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }).children(
          wbTrafficLights(h),
          h.span
            .style({ fontSize: "13.5px", fontWeight: "600", color: WB_COLORS.inkPrimary })
            .children("SubagentWorkbenchGrid · Parallel Worktree Supervision"),
          wbBadge(h, {
            label: `${model.subagents.length} Concurrent Agents · ${totalTps} tok/s total`,
            tone: "ok",
            mono: true
          })
        ),

        h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
          h.span
            .style({ fontSize: "11.5px", color: WB_COLORS.inkMuted })
            .children("Grid Layout:"),
          (["3x2", "2x2"] as const).map((density) =>
            h.button
              .key(density)
              .attrs({
                type: "button",
                "aria-pressed": `${model.gridDensity === density}`,
                "data-testid": `grid-density-${density}`
              })
              .style(
                wbButtonStyle({
                  variant: model.gridDensity === density ? "primary" : "subtle",
                  compact: true,
                  mono: true
                })
              )
              .on("click", WebPtyAndSubagentGridMessage.SetGridDensity({ density }))
              .children(density === "3x2" ? "3×2 (All 6)" : "2×2 (Top 4)")
          )
        )
      ),

      // 2D Tiled Grid of Subagent Cards
      h.div
        .style({
          padding: "14px",
          display: "grid",
          gridTemplateColumns:
            model.gridDensity === "3x2"
              ? "repeat(auto-fit, minmax(330px, 1fr))"
              : "repeat(auto-fit, minmax(440px, 1fr))",
          gap: "12px",
          backgroundColor: WB_COLORS.void,
          flex: "1"
        })
        .children(
          visibleAgents.map((agent) => {
            const ringSpec = ringForStatus(agent.status)
            const needsApproval = agent.status === "Needs Approval"
            return h.article
              .key(agent.id)
              .attrs({ "data-testid": `subagent-card-${agent.id}` })
              .style({
                padding: "12px",
                borderRadius: "10px",
                backgroundColor: WB_COLORS.surface0,
                border: `1px solid ${
                  needsApproval ? WB_COLORS.warnBorder : WB_COLORS.hairline
                }`,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: "10px"
              })
              .children(
                // Card Top: Status Ring + Role + Worktree Pill + Quick Approve/Pause Button
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap"
                  })
                  .children(
                    h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
                      RingGlyph(h, {
                        state: ringSpec.state,
                        tone: ringSpec.tone,
                        size: 12
                      }),
                      h.span
                        .style({
                          fontSize: "13px",
                          fontWeight: "600",
                          color: WB_COLORS.inkPrimary
                        })
                        .children(agent.role),
                      wbBadge(h, {
                        label: agent.worktree,
                        icon: "git-branch",
                        mono: true
                      })
                    ),

                    h.div.style({ display: "flex", alignItems: "center", gap: "6px" }).children(
                      wbBadge(h, {
                        label: agent.status,
                        tone: badgeToneForStatus(agent.status)
                      }),
                      h.button
                        .attrs({
                          type: "button",
                          "data-testid": `subagent-action-${agent.id}`
                        })
                        .style(
                          wbButtonStyle({
                            variant: needsApproval
                              ? "ok"
                              : agent.status === "Paused" || agent.status === "Completed"
                                ? "subtle"
                                : "ghost",
                            compact: true
                          })
                        )
                        .on("click", () =>
                          WebPtyAndSubagentGridMessage.ToggledSubagentAction({
                            id: agent.id
                          })
                        )
                        .children(
                          needsApproval
                            ? "Approve"
                            : agent.status === "Paused" || agent.status === "Completed"
                              ? "Resume"
                              : "Pause"
                        )
                    )
                  ),

                // 3-Line Monospace Streaming Output Tail
                h.div
                  .attrs({ "data-testid": `subagent-stream-${agent.id}` })
                  .style({
                    padding: "8px 10px",
                    borderRadius: "8px",
                    backgroundColor: WB_COLORS.void,
                    border: `1px solid ${WB_COLORS.hairlineSubtle}`,
                    fontFamily: WB_FONTS.mono,
                    fontSize: "11px",
                    lineHeight: "1.55",
                    display: "flex",
                    flexDirection: "column",
                    gap: "2px"
                  })
                  .children(
                    agent.streamTail.slice(-3).map((line, idx) =>
                      h.div
                        .key(`${agent.id}-ln-${idx}`)
                        .style({
                          color: line.startsWith("⚡")
                            ? WB_COLORS.ultraAccent
                            : line.startsWith("✓")
                              ? WB_COLORS.ok
                              : line.startsWith("⚠")
                                ? WB_COLORS.warn
                                : WB_COLORS.inkBody,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        })
                        .children(line)
                    )
                  ),

                // Footer: Token / tps Counter + Inline Per-Agent "Steer this agent…" Input
                h.div
                  .style({
                    display: "flex",
                    alignItems: "center",
                    gap: "8px"
                  })
                  .children(
                    h.span
                      .style({
                        fontFamily: WB_FONTS.mono,
                        fontSize: "11px",
                        color: WB_COLORS.inkMuted,
                        whiteSpace: "nowrap"
                      })
                      .children(`${agent.tps} tok/s · ${agent.tokensK}K tok`),

                    h.input
                      .attrs({
                        type: "text",
                        placeholder: "Steer this agent…",
                        "aria-label": `Steer ${agent.role}`,
                        "data-testid": `steer-input-${agent.id}`
                      })
                      .style({
                        ...wbInputStyle(false),
                        padding: "4px 8px",
                        fontSize: "11.5px"
                      })
                      .value(agent.steerDraft)
                      .on("input", ({ value }) =>
                        WebPtyAndSubagentGridMessage.UpdatedSubagentSteerDraft({
                          id: agent.id,
                          value
                        })
                      )
                      .on(
                        "keydown",
                        ({ key, composing }) =>
                          key === "Enter" && !composing
                            ? WebPtyAndSubagentGridMessage.SubmittedSubagentSteer({
                                id: agent.id
                              })
                            : undefined,
                        { preventDefault: true }
                      ),

                    h.button
                      .attrs({
                        type: "button",
                        "data-testid": `steer-send-${agent.id}`
                      })
                      .style(wbButtonStyle({ variant: "subtle", compact: true }))
                      .on("click", () =>
                        WebPtyAndSubagentGridMessage.SubmittedSubagentSteer({
                          id: agent.id
                        })
                      )
                      .children(Icon(h, { name: "corner-down-left", size: 14 }))
                  )
              )
          })
        )
    )
}

const renderTerminalWorkspaceDrawer = (
  h: Html.H<typeof WebPtyAndSubagentGridMessage.Type>,
  model: typeof WebPtyAndSubagentGridModel.Type
) => {
  const linesForTab = (tab: PtyTabId): ReadonlyArray<PtyLine> =>
    tab === "zsh"
      ? model.zshLines
      : tab === "vitest"
        ? model.vitestLines
        : model.qwenLines

  const primaryLines = linesForTab(model.activePtyTab)
  const secondaryLines = linesForTab(model.secondaryPtyTab)
  const searchLower = model.ptySearchQuery.trim().toLowerCase()
  const matchCount =
    searchLower.length === 0
      ? 0
      : primaryLines.filter((l) => l.text.toLowerCase().includes(searchLower)).length

  const renderPtyPane = (
    tabId: PtyTabId,
    lines: ReadonlyArray<PtyLine>,
    isPrimary: boolean
  ) =>
    h.div
      .attrs({
        "data-testid": isPrimary ? "pty-primary-pane" : "pty-secondary-split-pane"
      })
      .style({
        flex: "1",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundColor: WB_COLORS.void,
        borderRight:
          isPrimary && model.splitPtyPane ? `1px solid ${WB_COLORS.hairlineStrong}` : "none",
        padding: "12px 14px",
        position: "relative",
        minWidth: "0"
      })
      .children(
        h.div.style({ display: "flex", flexDirection: "column", gap: "3px" }).children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "6px"
            })
            .children(
              wbBadge(h, {
                label: PTY_TAB_LABELS[tabId],
                tone: isPrimary ? "info" : "neutral",
                icon: "terminal",
                mono: true
              }),
              isPrimary && model.selectionActive
                ? h.button
                    .attrs({
                      type: "button",
                      "data-testid": "add-pty-selection-to-chat-btn"
                    })
                    .style(wbButtonStyle({ variant: "ok", compact: true }))
                    .on("click", WebPtyAndSubagentGridMessage.AddedSelectionToChat())
                    .children(
                      Icon(h, { name: "plus", size: 14 }),
                      `Add selection to chat (L${model.selectionStartLine}–L${model.selectionEndLine})`
                    )
                : null
            ),

          lines.map((line) => {
            const inSelection =
              isPrimary &&
              model.selectionActive &&
              line.lineNo >= model.selectionStartLine &&
              line.lineNo <= model.selectionEndLine
            const searchHit =
              searchLower.length > 0 && line.text.toLowerCase().includes(searchLower)

            const lineFg =
              line.tone === "ok"
                ? WB_COLORS.ok
                : line.tone === "warn"
                  ? WB_COLORS.warn
                  : line.tone === "info"
                    ? WB_COLORS.info
                    : line.tone === "cmd"
                      ? WB_COLORS.inkPrimary
                      : WB_COLORS.inkBody

            return h.div
              .key(`${tabId}-${line.lineNo}`)
              .style({
                display: "flex",
                alignItems: "center",
                gap: "10px",
                padding: "2px 6px",
                borderRadius: "4px",
                backgroundColor: searchHit
                  ? WB_COLORS.warnBg
                  : inSelection
                    ? WB_COLORS.infoBg
                    : "transparent",
                borderLeft: inSelection
                  ? `2px solid ${WB_COLORS.info}`
                  : "2px solid transparent",
                fontFamily: WB_FONTS.mono,
                fontSize: "12px",
                cursor: isPrimary ? "pointer" : "default"
              })
              .on("click", () =>
                isPrimary
                  ? WebPtyAndSubagentGridMessage.ClickedPtyLine({ lineNo: line.lineNo })
                  : undefined
              )
              .children(
                h.span
                  .style({
                    width: "26px",
                    textAlign: "right",
                    color: WB_COLORS.inkFaint,
                    fontSize: "11px",
                    userSelect: "none",
                    flexShrink: "0"
                  })
                  .children(`L${line.lineNo}`),
                h.span
                  .style({
                    color: lineFg,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-all"
                  })
                  .children(line.text)
              )
          })
        ),

        isPrimary
          ? h.div
              .style({
                marginTop: "12px",
                paddingTop: "10px",
                borderTop: `1px solid ${WB_COLORS.hairline}`,
                display: "flex",
                alignItems: "center",
                gap: "8px",
                flexWrap: "wrap"
              })
              .children(
                h.span
                  .style({
                    fontFamily: WB_FONTS.mono,
                    fontSize: "12px",
                    color: WB_COLORS.ok
                  })
                  .children("❯"),
                h.input
                  .attrs({
                    type: "text",
                    placeholder: "Run command in active Web PTY…",
                    "aria-label": "Web PTY shell command input",
                    "data-testid": "pty-command-input"
                  })
                  .style({
                    ...wbInputStyle(true),
                    flex: "1",
                    minWidth: "200px"
                  })
                  .value(model.ptyCommandDraft)
                  .on("input", ({ value }) =>
                    WebPtyAndSubagentGridMessage.UpdatedPtyCommandDraft({ value })
                  )
                  .on(
                    "keydown",
                    ({ key, composing }) =>
                      key === "Enter" && !composing
                        ? WebPtyAndSubagentGridMessage.RanPtyCommand({
                            command: model.ptyCommandDraft
                          })
                        : undefined,
                    { preventDefault: true }
                  ),
                (["pnpm check", "git status -sb", "vitest run"] as const).map((presetCmd) =>
                  h.button
                    .key(presetCmd)
                    .attrs({ type: "button" })
                    .style(wbButtonStyle({ variant: "subtle", compact: true, mono: true }))
                    .on("click", () =>
                      WebPtyAndSubagentGridMessage.RanPtyCommand({ command: presetCmd })
                    )
                    .children(presetCmd)
                )
              )
          : null
      )

  return h.section
    .attrs({
      "aria-label": "TerminalWorkspace Multi-Tab Split Web PTY Drawer",
      "data-testid": "terminal-workspace-drawer"
    })
    .style({
      ...wbStageStyle,
      minHeight: model.viewMode === "combined" ? "330px" : "480px"
    })
    .children(
      // PTY Tab Bar + `+ Split Pane` Toggle + Terminal Search Bar
      h.header.style(wbTopChromeStyle).children(
        h.div.style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }).children(
          (["zsh", "vitest", "qwen-serve"] as const).map((tabId) => {
            const active = model.activePtyTab === tabId
            return h.button
              .key(tabId)
              .attrs({
                type: "button",
                role: "tab",
                "aria-selected": `${active}`,
                "data-testid": `pty-tab-${tabId}`
              })
              .style(
                wbButtonStyle({
                  variant: active ? "primary" : "subtle",
                  compact: true,
                  mono: true
                })
              )
              .on("click", WebPtyAndSubagentGridMessage.SelectedPtyTab({ tab: tabId }))
              .children(PTY_TAB_LABELS[tabId])
          }),

          h.button
            .attrs({
              type: "button",
              "aria-pressed": `${model.splitPtyPane}`,
              "data-testid": "pty-split-pane-btn"
            })
            .style(
              wbButtonStyle({
                variant: model.splitPtyPane ? "ok" : "subtle",
                compact: true
              })
            )
            .on("click", WebPtyAndSubagentGridMessage.ToggledSplitPtyPane())
            .children(
              Icon(h, { name: "columns", size: 14 }),
              model.splitPtyPane ? "2-Pane Split: ON" : "+ Split Pane"
            ),

          h.button
            .attrs({
              type: "button",
              "aria-pressed": `${model.selectionActive}`
            })
            .style(wbButtonStyle({ variant: "ghost", compact: true }))
            .on("click", WebPtyAndSubagentGridMessage.ToggledPtySelection())
            .children(
              model.selectionActive ? "Clear L14–L19 Highlight" : "Select L14–L19"
            )
        ),

        // Terminal Scrollback Search Input
        h.div.style({ display: "flex", alignItems: "center", gap: "8px" }).children(
          h.input
            .attrs({
              type: "search",
              placeholder: "Search PTY scrollback…",
              "aria-label": "Search terminal scrollback",
              "data-testid": "pty-search-input"
            })
            .style({
              ...wbInputStyle(true),
              width: "220px",
              padding: "4px 9px",
              fontSize: "11.5px"
            })
            .value(model.ptySearchQuery)
            .on("input", ({ value }) =>
              WebPtyAndSubagentGridMessage.UpdatedPtySearch({ value })
            ),
          searchLower.length > 0
            ? wbBadge(h, {
                label: `${matchCount} matches`,
                tone: matchCount > 0 ? "warn" : "neutral",
                mono: true
              })
            : null
        )
      ),

      // Single or Side-by-Side 2-Pane PTY Body
      h.div
        .style({
          flex: "1",
          display: "flex",
          flexDirection: "row",
          minHeight: "260px"
        })
        .children(
          renderPtyPane(model.activePtyTab, primaryLines, true),
          model.splitPtyPane
            ? renderPtyPane(model.secondaryPtyTab, secondaryLines, false)
            : null
        )
    )
}
