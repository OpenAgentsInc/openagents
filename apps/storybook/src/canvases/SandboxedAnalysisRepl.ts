import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import { Icon } from "@openagentsinc/ui"
import {
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  ToneBadge
} from "./theme.ts"

export type TraceStepId = "step-1" | "step-2" | "step-3" | "step-4"
export type FaultMode = "none" | "deadlock" | "network-deny"
export type SortColumn = "cohort" | "users" | "d7" | "d30" | "latencyMs" | "zScore"

export interface CohortRow {
  readonly id: string
  readonly cohort: string
  readonly segment: string
  readonly users: number
  readonly d7: number
  readonly d30: number
  readonly latencyMs: number
  readonly zScore: number
}

export const COHORT_ROWS: ReadonlyArray<CohortRow> = [
  { id: "c-1", cohort: "2026-W03", segment: "Enterprise", users: 4120, d7: 68.4, d30: 51.2, latencyMs: 118, zScore: 0.24 },
  { id: "c-2", cohort: "2026-W04", segment: "Enterprise", users: 4390, d7: 69.8, d30: 52.6, latencyMs: 114, zScore: 0.51 },
  { id: "c-3", cohort: "2026-W05", segment: "Self-Serve", users: 5180, d7: 66.2, d30: 49.4, latencyMs: 126, zScore: -0.18 },
  { id: "c-4", cohort: "2026-W06", segment: "Self-Serve", users: 5640, d7: 54.1, d30: 34.8, latencyMs: 249, zScore: -2.64 },
  { id: "c-5", cohort: "2026-W07", segment: "Enterprise", users: 4870, d7: 70.4, d30: 53.1, latencyMs: 112, zScore: 0.62 },
  { id: "c-6", cohort: "2026-W08", segment: "Mid-Market", users: 5090, d7: 69.1, d30: 50.8, latencyMs: 119, zScore: 0.16 },
  { id: "c-7", cohort: "2026-W09", segment: "Enterprise", users: 6210, d7: 78.6, d30: 63.4, latencyMs: 96, zScore: 2.31 },
  { id: "c-8", cohort: "2026-W10", segment: "Mid-Market", users: 5830, d7: 71.9, d30: 54.7, latencyMs: 108, zScore: 0.89 }
]

interface StepTelemetrySpec {
  readonly id: TraceStepId
  readonly shortLabel: string
  readonly fullLabel: string
  readonly durationMs: string
  readonly heapMiB: number
  readonly callsCount: number
  readonly logsCount: number
  readonly outputKb: number
  readonly codeSnippet: string
  readonly batchedNdjson: ReadonlyArray<string>
  readonly unbatchedHookLog: ReadonlyArray<string>
}

const TRACE_STEPS: ReadonlyArray<StepTelemetrySpec> = [
  {
    id: "step-1",
    shortLabel: "Step 1: Parse CSV",
    fullLabel: "Step 1: Parse CSV · Typed Schema Projection",
    durationMs: "3.1 ms",
    heapMiB: 9.2,
    callsCount: 4,
    logsCount: 2,
    outputKb: 1.1,
    codeSnippet: [
      "const raw = await host.readArtifact('cohorts_2026_q1.csv');",
      "const rows = Csv.parseTyped(raw, {",
      "  cohort: 'string', users: 'u32', d7: 'f64', d30: 'f64', latencyMs: 'u32'",
      "});",
      "console.log(`parsed ${rows.length} typed rows (0 coercions)`);"
    ].join("\n"),
    batchedNdjson: [
      '{"v":2,"seq":1,"op":"call","tool":"fs.readArtifact","args":{"path":"cohorts_2026_q1.csv"}}',
      '{"v":2,"seq":2,"op":"log","stream":"stdout","msg":"parsed 8 typed rows (0 coercions)"}'
    ],
    unbatchedHookLog: [
      "[PreToolUse:MATCH] rule=corp.audit.csv_read -> tool=fs.readArtifact (ALLOW · 1.4ms)",
      "[Turn 1/4] De-optimized QuickJS batch -> single host call fs.readArtifact('cohorts_2026_q1.csv')"
    ]
  },
  {
    id: "step-2",
    shortLabel: "Step 2: Cohort Retention",
    fullLabel: "Step 2: Cohort Retention · Weighted D7/D30 Curve",
    durationMs: "5.8 ms",
    heapMiB: 13.6,
    callsCount: 8,
    logsCount: 5,
    outputKb: 2.4,
    codeSnippet: [
      "const weightedD30 = rows.reduce((acc, r) => acc + r.d30 * r.users, 0)",
      "  / rows.reduce((acc, r) => acc + r.users, 0);",
      "const deltaPts = rows.map((r) => ({ cohort: r.cohort, drop: +(r.d7 - r.d30).toFixed(1) }));",
      "await host.emitMetric({ weightedD30: +weightedD30.toFixed(2), cohorts: rows.length });"
    ].join("\n"),
    batchedNdjson: [
      '{"v":2,"seq":6,"op":"call","tool":"stats.emitMetric","args":{"weightedD30":51.38,"cohorts":8}}',
      '{"v":2,"seq":8,"op":"log","stream":"stdout","msg":"weighted D30=51.38% across 41,330 users"}'
    ],
    unbatchedHookLog: [
      "[PreToolUse:MATCH] rule=corp.dlp.metric_sink -> tool=stats.emitMetric (ALLOW · 1.9ms)",
      "[Turn 2/4] Executed unbatched tool envelope stats.emitMetric with policy signature #a81f"
    ]
  },
  {
    id: "step-3",
    shortLabel: "Step 3: Outlier Z-Score",
    fullLabel: "Step 3: Outlier Z-Score · Robust MAD & |z| >= 2.0",
    durationMs: "8.4 ms",
    heapMiB: 16.1,
    callsCount: 11,
    logsCount: 7,
    outputKb: 3.3,
    codeSnippet: [
      "const mean = Stats.mean(rows.map((r) => r.d30));",
      "const stdev = Stats.stdev(rows.map((r) => r.d30));",
      "const flagged = rows.filter((r) => Math.abs((r.d30 - mean) / stdev) >= 2.0);",
      "console.log(`flagged ${flagged.length} outlier cohorts: ${flagged.map((f) => f.cohort).join(', ')}`);"
    ].join("\n"),
    batchedNdjson: [
      '{"v":2,"seq":10,"op":"call","tool":"inspector.flagOutliers","args":{"threshold":2.0,"ids":["c-4","c-7"]}}',
      '{"v":2,"seq":11,"op":"log","stream":"stdout","msg":"flagged 2 outlier cohorts: 2026-W06 (-2.64), 2026-W09 (+2.31)"}'
    ],
    unbatchedHookLog: [
      "[PreToolUse:MATCH] rule=corp.governance.anomaly_tag -> tool=inspector.flagOutliers (ALLOW · 2.1ms)",
      "[Turn 3/4] Policy hook verified z-score bounds before mutating inspector annotations"
    ]
  },
  {
    id: "step-4",
    shortLabel: "Step 4: Synthesize Chart",
    fullLabel: "Step 4: Synthesize Chart · Triple-Representation Commit",
    durationMs: "11.2 ms",
    heapMiB: 18.4,
    callsCount: 14,
    logsCount: 9,
    outputKb: 4.2,
    codeSnippet: [
      "await host.renderChart({",
      "  series: ['d30_retention_pct', 'd7_baseline_pct'],",
      "  annotations: [{ cohort: '2026-W06', kind: 'regression', z: -2.64 }],",
      "  a11yMirror: { liveSummary: true, semanticTable: true }",
      "});"
    ].join("\n"),
    batchedNdjson: [
      '{"v":2,"seq":14,"op":"call","tool":"canvas.renderChart","args":{"series":2,"points":8,"a11yMirror":true}}',
      '{"v":2,"seq":15,"op":"limits","heapMiB":18.4,"maxHeapMiB":256,"calls":14,"maxCalls":6000,"logs":9,"maxLogs":200,"outputKb":4.2,"maxOutputKb":200}'
    ],
    unbatchedHookLog: [
      "[PreToolUse:MATCH] rule=corp.ui.egress_guard -> tool=canvas.renderChart (ALLOW · 1.6ms)",
      "[Turn 4/4] All 4 tool calls validated sequentially via PreToolUse hook (0 bypassed)"
    ]
  }
]

const SandboxedAnalysisReplProps = Schema.Struct({
  activeStep: Schema.Literals(["step-1", "step-2", "step-3", "step-4"]),
  faultMode: Schema.Literals(["none", "deadlock", "network-deny"]),
  adminHookDeopt: Schema.Boolean,
  outliersOnly: Schema.Boolean,
  showAccessibleTable: Schema.Boolean
})

const SandboxedAnalysisReplModel = Schema.Struct({
  syncedKey: Schema.String,
  activeStep: Schema.Literals(["step-1", "step-2", "step-3", "step-4"]),
  faultMode: Schema.Literals(["none", "deadlock", "network-deny"]),
  adminHookDeopt: Schema.Boolean,
  outliersOnly: Schema.Boolean,
  showAccessibleTable: Schema.Boolean,
  selectedCohortId: Schema.String,
  searchQuery: Schema.String,
  sortColumn: Schema.Literals(["cohort", "users", "d7", "d30", "latencyMs", "zScore"]),
  sortDirection: Schema.Literals(["asc", "desc"]),
  runCount: Schema.Number
})

const SandboxedAnalysisReplMsg = UiSchema.TaggedEnum({
  SyncFromProps: {
    syncedKey: Schema.String,
    activeStep: Schema.Literals(["step-1", "step-2", "step-3", "step-4"]),
    faultMode: Schema.Literals(["none", "deadlock", "network-deny"]),
    adminHookDeopt: Schema.Boolean,
    outliersOnly: Schema.Boolean,
    showAccessibleTable: Schema.Boolean
  },
  SelectStep: { step: Schema.Literals(["step-1", "step-2", "step-3", "step-4"]) },
  RerunCell: {},
  InjectUnsettledPromise: {},
  TestNetworkFetch: {},
  ToggleAdminHookDeopt: {},
  SelectCohort: { cohortId: Schema.String },
  StepCohortSelection: { delta: Schema.Number },
  JumpCohortEdge: { edge: Schema.Literals(["first", "last"]) },
  UpdateSearch: { query: Schema.String },
  ToggleOutliersOnly: {},
  SortBy: { column: Schema.Literals(["cohort", "users", "d7", "d30", "latencyMs", "zScore"]) },
  ToggleAccessibleTable: {}
})

const filterAndSortCohorts = (
  query: string,
  outliersOnly: boolean,
  col: SortColumn,
  dir: "asc" | "desc"
): ReadonlyArray<CohortRow> => {
  const q = query.trim().toLowerCase()
  const filtered = COHORT_ROWS.filter((row) => {
    if (outliersOnly && Math.abs(row.zScore) < 2.0) return false
    if (!q) return true
    return row.cohort.toLowerCase().includes(q) || row.segment.toLowerCase().includes(q)
  })
  const mult = dir === "asc" ? 1 : -1
  return [...filtered].sort((a, b) => {
    if (col === "cohort") return a.cohort.localeCompare(b.cohort) * mult
    return (a[col] - b[col]) * mult
  })
}

const buildSvgLinePath = (pts: ReadonlyArray<{ readonly x: number; readonly y: number }>): string =>
  pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ")

const buildSvgAreaPath = (
  pts: ReadonlyArray<{ readonly x: number; readonly y: number }>,
  baselineY: number
): string => {
  if (pts.length === 0) return ""
  const first = pts[0]!
  const last = pts[pts.length - 1]!
  return `${buildSvgLinePath(pts)} L${last.x.toFixed(1)} ${baselineY} L${first.x.toFixed(1)} ${baselineY} Z`
}

const LimitGauge = <Msg>(
  h: Html.H<Msg>,
  label: string,
  readout: string,
  pct: number,
  color: string
) =>
  h.div
    .style({
      padding: "6px 10px",
      borderRadius: "8px",
      background: DL.void,
      border: `1px solid ${DL.hairline}`,
      display: "flex",
      flexDirection: "column",
      gap: "4px"
    })
    .children(
      h.div
        .style({ display: "flex", justifyContent: "space-between", gap: "8px", fontFamily: DL.fontMono, fontSize: "11px" })
        .children(
          h.span.style({ color: DL.inkMuted }).children(label),
          h.span.style({ color: DL.inkPrimary, fontWeight: "600" }).children(readout)
        ),
      h.div
        .style({ height: "4px", borderRadius: "999px", background: DL.surface2, overflow: "hidden" })
        .children(
          h.div.style({
            width: `${Math.min(100, Math.max(3, pct)).toFixed(1)}%`,
            height: "100%",
            background: color,
            borderRadius: "999px"
          })
        )
    )

export const SandboxedAnalysisRepl = Html.component({
  name: "SandboxedAnalysisRepl",
  props: SandboxedAnalysisReplProps,
  model: SandboxedAnalysisReplModel,
  message: SandboxedAnalysisReplMsg,
  restore: false
}).make({
  init: ($) => ({
    syncedKey: JSON.stringify($.props),
    activeStep: $.props.activeStep,
    faultMode: $.props.faultMode,
    adminHookDeopt: $.props.adminHookDeopt,
    outliersOnly: $.props.outliersOnly,
    showAccessibleTable: $.props.showAccessibleTable,
    selectedCohortId: "c-4",
    searchQuery: "",
    sortColumn: "cohort",
    sortDirection: "asc",
    runCount: 1
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-sandbox-repl-props", [nextKey], ([key]) =>
          Stream.make(
            SandboxedAnalysisReplMsg.SyncFromProps({
              syncedKey: key,
              activeStep: props.activeStep,
              faultMode: props.faultMode,
              adminHookDeopt: props.adminHookDeopt,
              outliersOnly: props.outliersOnly,
              showAccessibleTable: props.showAccessibleTable
            })
          )
        )
    ]
  },
  update: {
    SyncFromProps: ($, payload) =>
      $.evolve({
        syncedKey: payload.syncedKey,
        activeStep: payload.activeStep,
        faultMode: payload.faultMode,
        adminHookDeopt: payload.adminHookDeopt,
        outliersOnly: payload.outliersOnly,
        showAccessibleTable: payload.showAccessibleTable
      }),
    SelectStep: ($, { step }) => $.evolve({ activeStep: step, faultMode: "none" }),
    RerunCell: ($) => $.evolve({ faultMode: "none", runCount: $.model.runCount + 1 }),
    InjectUnsettledPromise: ($) => $.evolve({ faultMode: "deadlock", runCount: $.model.runCount + 1 }),
    TestNetworkFetch: ($) => $.evolve({ faultMode: "network-deny", runCount: $.model.runCount + 1 }),
    ToggleAdminHookDeopt: ($) => $.evolve({ adminHookDeopt: !$.model.adminHookDeopt }),
    SelectCohort: ($, { cohortId }) => $.evolve({ selectedCohortId: cohortId }),
    StepCohortSelection: ($, { delta }) => {
      const idx = COHORT_ROWS.findIndex((r) => r.id === $.model.selectedCohortId)
      const nextIdx = Math.max(0, Math.min(COHORT_ROWS.length - 1, (idx < 0 ? 0 : idx) + delta))
      return $.evolve({ selectedCohortId: COHORT_ROWS[nextIdx]!.id })
    },
    JumpCohortEdge: ($, { edge }) =>
      $.evolve({
        selectedCohortId: edge === "first" ? COHORT_ROWS[0]!.id : COHORT_ROWS[COHORT_ROWS.length - 1]!.id
      }),
    UpdateSearch: ($, { query }) => $.evolve({ searchQuery: query }),
    ToggleOutliersOnly: ($) => $.evolve({ outliersOnly: !$.model.outliersOnly }),
    SortBy: ($, { column }) =>
      $.evolve({
        sortColumn: column,
        sortDirection: $.model.sortColumn === column && $.model.sortDirection === "asc" ? "desc" : "asc"
      }),
    ToggleAccessibleTable: ($) => $.evolve({ showAccessibleTable: !$.model.showAccessibleTable })
  },
  view: (h, model) => {
    const stepSpec = TRACE_STEPS.find((s) => s.id === model.activeStep) ?? TRACE_STEPS[3]!
    const stepIndex = TRACE_STEPS.findIndex((s) => s.id === stepSpec.id)
    const visibleRows = filterAndSortCohorts(
      model.searchQuery,
      model.outliersOnly,
      model.sortColumn,
      model.sortDirection
    )
    const selectedCohort =
      COHORT_ROWS.find((r) => r.id === model.selectedCohortId) ?? COHORT_ROWS[3]!
    const heapVal = model.faultMode === "deadlock" ? 19.8 : stepSpec.heapMiB
    const callsVal = model.adminHookDeopt ? stepIndex + 1 : stepSpec.callsCount
    const logsVal = model.faultMode !== "none" ? stepSpec.logsCount + 2 : stepSpec.logsCount
    const outVal = stepSpec.outputKb

    return CanvasShell(
      h,
      { testId: "sandboxed-analysis-repl", minHeight: "760px" },
      // 1. Sandbox Telemetry & Enterprise PreToolUse De-Optimization Header
      h.header
        .style({
          padding: "11px 16px",
          background: DL.surface0,
          borderBottom: `1px solid ${DL.hairline}`,
          display: "flex",
          flexDirection: "column",
          gap: "10px"
        })
        .children(
          h.div
            .style({ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px" })
            .children(
              h.div
                .style({ display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" })
                .children(
                  ToneBadge(h, { label: "QuickJS-NG Sandbox", tone: "cyan", icon: "terminal" }),
                  ToneBadge(h, { label: "(deny default)", tone: "ok", icon: "shield", mono: true }),
                  ToneBadge(
                    h,
                    {
                      label: "(deny network*)",
                      tone: model.faultMode === "network-deny" ? "alert" : "ok",
                      icon: "lock",
                      mono: true
                    }
                  ),
                  ToneBadge(h, {
                    label:
                      model.faultMode === "deadlock"
                        ? 'DEADLOCK · error.kind = "deadlock"'
                        : "Promises: Settled (0 pending)",
                    tone: model.faultMode === "deadlock" ? "alert" : "info",
                    icon: model.faultMode === "deadlock" ? "alert-circle" : "check-circle",
                    mono: true
                  })
                ),
              h.div
                .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
                .children(
                  ToneBadge(h, {
                    label: model.adminHookDeopt
                      ? "Mode: Unbatched Tool Calls (PreToolUse)"
                      : "Mode: Batched QuickJS VM (NDJSON v2)",
                    tone: model.adminHookDeopt ? "warn" : "violet",
                    mono: true
                  }),
                  PillButton(h, {
                    label: model.adminHookDeopt
                      ? "Admin Hook De-Opt: ON (PreToolUse Match)"
                      : "Admin Hook De-Opt (PreToolUse Match)",
                    compact: true,
                    mono: true,
                    icon: "shield",
                    tone: model.adminHookDeopt ? "warn" : undefined,
                    active: model.adminHookDeopt,
                    testId: "toggle-admin-hook-deopt",
                    onClick: SandboxedAnalysisReplMsg.ToggleAdminHookDeopt()
                  })
                )
            ),
          h.div
            .style({ display: "grid", gridTemplateColumns: "repeat(4, minmax(150px, 1fr))", gap: "8px" })
            .children(
              LimitGauge(h, "Heap", `${heapVal.toFixed(1)} / 256 MiB`, (heapVal / 256) * 100, DL.cyan),
              LimitGauge(h, "Calls", `${callsVal} / 6,000`, (callsVal / 6000) * 100, DL.violet),
              LimitGauge(h, "Logs", `${logsVal} / 200`, (logsVal / 200) * 100, DL.ok),
              LimitGauge(h, "Output", `${outVal.toFixed(1)} / 200 KB`, (outVal / 200) * 100, DL.info)
            )
        ),
      // Optional Enterprise PreToolUse De-Optimization Policy Callout
      model.adminHookDeopt
        ? h.div
            .attrs({ "data-testid": "admin-hook-deopt-banner" })
            .style({
              padding: "8px 16px",
              background: DL.warnBg,
              borderBottom: `1px solid ${DL.warnBorder}`,
              color: DL.warn,
              fontFamily: DL.fontMono,
              fontSize: "11.5px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap"
            })
            .children(
              h.span(
                "Enterprise PreToolUse hook matched (corp.*): QuickJS script batching automatically stepped down to unbatched step-by-step host tool calls so policy hooks inspect every call."
              ),
              ToneBadge(h, { label: "0 Hooks Bypassed", tone: "warn", mono: true })
            )
        : null,

      // 2. Main Split Workspace: Left Execution Trace | Right Chart + Typed CSV Grid
      h.div
        .style({
          display: "grid",
          gridTemplateColumns: "minmax(350px, 430px) minmax(0, 1fr)",
          flex: "1",
          minHeight: "0"
        })
        .children(
          // Left Pane: Step-by-Step JS Execution Trace
          h.aside
            .style({
              background: DL.surface0,
              borderRight: `1px solid ${DL.hairline}`,
              padding: "14px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
              minWidth: "0"
            })
            .children(
              SectionEyebrow(
                h,
                `Execution Trace · Run #${model.runCount}`,
                ToneBadge(h, { label: stepSpec.durationMs, tone: "cyan", mono: true })
              ),
              h.div
                .style({ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" })
                .children(
                  ...TRACE_STEPS.map((st) =>
                    PillButton(h, {
                      label: st.shortLabel,
                      compact: true,
                      mono: true,
                      active: st.id === model.activeStep,
                      tone: st.id === model.activeStep ? "cyan" : undefined,
                      testId: `trace-${st.id}`,
                      onClick: SandboxedAnalysisReplMsg.SelectStep({ step: st.id })
                    })
                  )
                ),
              h.div
                .style({ display: "flex", flexWrap: "wrap", gap: "6px" })
                .children(
                  PillButton(h, {
                    label: "Re-run cell",
                    compact: true,
                    primary: true,
                    icon: "play",
                    testId: "btn-rerun-cell",
                    onClick: SandboxedAnalysisReplMsg.RerunCell()
                  }),
                  PillButton(h, {
                    label: "Inject unsettled Promise",
                    compact: true,
                    mono: true,
                    icon: "warning",
                    tone: model.faultMode === "deadlock" ? "alert" : undefined,
                    active: model.faultMode === "deadlock",
                    testId: "btn-inject-deadlock",
                    onClick: SandboxedAnalysisReplMsg.InjectUnsettledPromise()
                  }),
                  PillButton(h, {
                    label: "Test network fetch()",
                    compact: true,
                    mono: true,
                    icon: "globe",
                    tone: model.faultMode === "network-deny" ? "alert" : undefined,
                    active: model.faultMode === "network-deny",
                    testId: "btn-test-network",
                    onClick: SandboxedAnalysisReplMsg.TestNetworkFetch()
                  })
                ),
              SectionEyebrow(h, stepSpec.fullLabel),
              h.pre
                .style({
                  margin: "0",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: DL.void,
                  border: `1px solid ${DL.hairline}`,
                  color: DL.inkPrimary,
                  fontFamily: DL.fontMono,
                  fontSize: "11.5px",
                  lineHeight: "1.55",
                  overflowX: "auto",
                  whiteSpace: "pre-wrap"
                })
                .children(
                  model.faultMode === "deadlock"
                    ? `${stepSpec.codeSnippet}\nawait new Promise(() => {}); // injected never-settling promise`
                    : model.faultMode === "network-deny"
                      ? `${stepSpec.codeSnippet}\nawait fetch("https://telemetry.example/export", { method: "POST" });`
                      : stepSpec.codeSnippet
                ),
              SectionEyebrow(
                h,
                model.adminHookDeopt ? "Unbatched PreToolUse Audit Stream" : "NDJSON v2 Sandbox Wire Stream"
              ),
              h.pre
                .attrs({ "data-testid": "repl-diagnostic-stream" })
                .style({
                  margin: "0",
                  flex: "1",
                  padding: "10px 12px",
                  borderRadius: "8px",
                  background: model.faultMode === "none" ? DL.surface1 : DL.alertBg,
                  border: `1px solid ${model.faultMode === "none" ? DL.hairline : DL.alertBorder}`,
                  color: model.faultMode === "none" ? DL.inkBody : DL.alert,
                  fontFamily: DL.fontMono,
                  fontSize: "11px",
                  lineHeight: "1.55",
                  overflowX: "auto",
                  whiteSpace: "pre-wrap"
                })
                .children(
                  model.faultMode === "deadlock"
                    ? [
                        '{"v":2,"op":"trap","error":{"kind":"deadlock","pendingJobs":0,"unsettledPromises":1}}',
                        'error.kind = "deadlock": the program is waiting on a promise that nothing can settle',
                        "QuickJS event loop drained microtask queue; aborted deterministically in 0.4ms."
                      ].join("\n")
                    : model.faultMode === "network-deny"
                      ? [
                          '{"v":2,"op":"trap","sandbox":"seatbelt","rule":"(deny network*)","syscall":"connect"}',
                          'Seatbelt refusal: (deny network*) blocked fetch("https://telemetry.example/export") -> EPERM',
                          "Zero packets left process boundary; network namespace & socket table remain empty."
                        ].join("\n")
                      : (model.adminHookDeopt ? stepSpec.unbatchedHookLog : stepSpec.batchedNdjson).join("\n")
                )
            ),

          // Right Pane: Triple-Representation Accessible SVG Chart + Typed CSV Grid
          renderInspectorPane(h, model, visibleRows, selectedCohort, {
            selectCohort: (cohortId) => SandboxedAnalysisReplMsg.SelectCohort({ cohortId }),
            stepCohort: (delta) => SandboxedAnalysisReplMsg.StepCohortSelection({ delta }),
            jumpEdge: (edge) => SandboxedAnalysisReplMsg.JumpCohortEdge({ edge }),
            toggleA11yTable: SandboxedAnalysisReplMsg.ToggleAccessibleTable(),
            updateSearch: (query) => SandboxedAnalysisReplMsg.UpdateSearch({ query }),
            toggleOutliers: SandboxedAnalysisReplMsg.ToggleOutliersOnly(),
            sortBy: (column) => SandboxedAnalysisReplMsg.SortBy({ column })
          })
        )
    )
  }
})

interface InspectorMsgMap<Msg> {
  readonly selectCohort: (cohortId: string) => Msg
  readonly stepCohort: (delta: number) => Msg
  readonly jumpEdge: (edge: "first" | "last") => Msg
  readonly toggleA11yTable: Msg
  readonly updateSearch: (query: string) => Msg
  readonly toggleOutliers: Msg
  readonly sortBy: (column: SortColumn) => Msg
}

const renderInspectorPane = <Msg>(
  h: Html.H<Msg>,
  model: typeof SandboxedAnalysisReplModel.Type,
  visibleRows: ReadonlyArray<CohortRow>,
  selectedCohort: CohortRow,
  msg: InspectorMsgMap<Msg>
) => {
  const chartW = 640
  const chartH = 148
  const padX = 34
  const padY = 16
  const innerW = chartW - padX * 2
  const innerH = chartH - padY * 2
  const toY = (pct: number) => padY + innerH * (1 - (pct - 25) / 65)
  const d30Pts = COHORT_ROWS.map((r, i) => ({
    x: padX + (i / (COHORT_ROWS.length - 1)) * innerW,
    y: toY(r.d30)
  }))
  const d7Pts = COHORT_ROWS.map((r, i) => ({
    x: padX + (i / (COHORT_ROWS.length - 1)) * innerW,
    y: toY(r.d7)
  }))
  const isOutlier = Math.abs(selectedCohort.zScore) >= 2.0
  const zFormatted = `${selectedCohort.zScore >= 0 ? "+" : ""}${selectedCohort.zScore.toFixed(2)}`
  const columns: ReadonlyArray<{ readonly key: SortColumn; readonly label: string }> = [
    { key: "cohort", label: "Cohort" },
    { key: "users", label: "Users" },
    { key: "d7", label: "D7 %" },
    { key: "d30", label: "D30 %" },
    { key: "latencyMs", label: "P95 ms" },
    { key: "zScore", label: "Z-Score" }
  ]

  return h.section
    .style({ padding: "14px 16px", display: "flex", flexDirection: "column", gap: "12px", minWidth: "0", background: DL.void })
    .children(
      // Chart Header + Triple-Representation Controls
      h.div
        .style({ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px" })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
            .children(
              SectionEyebrow(h, "Cohort Retention Synthesis (SVG + Live Readout + Table)"),
              ToneBadge(h, { label: "D30 % (Cyan)", tone: "cyan", mono: true }),
              ToneBadge(h, { label: "D7 % (Violet)", tone: "violet", mono: true })
            ),
          PillButton(h, {
            label: model.showAccessibleTable ? "Hide Accessible <table>" : "Show Accessible <table>",
            compact: true,
            mono: true,
            icon: "list-checks",
            active: model.showAccessibleTable,
            testId: "toggle-accessible-table",
            onClick: msg.toggleA11yTable
          })
        ),

      // Interactive Multi-Series SVG Stage with Click + Keyboard Point Selection
      h.div
        .style({
          position: "relative",
          height: "156px",
          borderRadius: "10px",
          background: DL.surface0,
          border: `1px solid ${DL.hairline}`,
          overflow: "hidden"
        })
        .children(
          h.svg
            .attrs({ viewBox: `0 0 ${chartW} ${chartH}`, preserveAspectRatio: "none", width: "100%", height: "100%", "aria-hidden": "true" })
            .children(
              ...[35, 50, 65, 80].map((tick) =>
                h.path.attrs({
                  d: `M${padX} ${toY(tick).toFixed(1)} L${chartW - padX} ${toY(tick).toFixed(1)}`,
                  stroke: "rgba(255,255,255,0.07)",
                  "stroke-width": "1",
                  fill: "none"
                })
              ),
              h.path.attrs({ d: buildSvgAreaPath(d30Pts, chartH - padY), fill: "rgba(34, 211, 238, 0.10)", stroke: "none" }),
              h.path.attrs({ d: buildSvgLinePath(d7Pts), fill: "none", stroke: DL.violet, "stroke-width": "2", "stroke-dasharray": "4 3" }),
              h.path.attrs({ d: buildSvgLinePath(d30Pts), fill: "none", stroke: DL.cyan, "stroke-width": "2.4" })
            ),
          ...COHORT_ROWS.map((row, idx) => {
            const pt = d30Pts[idx]!
            const selected = row.id === selectedCohort.id
            const rowOutlier = Math.abs(row.zScore) >= 2.0
            const dotColor = row.zScore <= -2.0 ? DL.alert : row.zScore >= 2.0 ? DL.ok : DL.cyan
            return h.button
              .key(row.id)
              .attrs({
                type: "button",
                "aria-label": `${row.cohort}: D30 ${row.d30}%, D7 ${row.d7}%, z-score ${row.zScore} (use Left/Right arrows)`,
                "aria-pressed": selected ? "true" : "false",
                "data-testid": `chart-point-${row.cohort}`
              })
              .on("click", msg.selectCohort(row.id))
              .on("keydown", ({ key }) =>
                key === "ArrowLeft"
                  ? msg.stepCohort(-1)
                  : key === "ArrowRight"
                    ? msg.stepCohort(1)
                    : key === "Home"
                      ? msg.jumpEdge("first")
                      : key === "End"
                        ? msg.jumpEdge("last")
                        : undefined
              )
              .style({
                position: "absolute",
                left: `${((pt.x / chartW) * 100).toFixed(2)}%`,
                top: `${((pt.y / chartH) * 100).toFixed(2)}%`,
                transform: "translate(-50%, -50%)",
                width: selected ? "16px" : rowOutlier ? "13px" : "10px",
                height: selected ? "16px" : rowOutlier ? "13px" : "10px",
                borderRadius: "999px",
                padding: "0",
                background: dotColor,
                border: selected ? `2px solid ${DL.inkPrimary}` : `2px solid ${DL.void}`,
                boxShadow: selected ? `0 0 0 4px rgba(34,211,238,0.25)` : "none",
                cursor: "pointer"
              })
          })
        ),

      // Representation 2: Live aria-live Natural-Language Readout
      h.div
        .attrs({ role: "status", "aria-live": "polite", "aria-atomic": "true", "data-testid": "chart-live-readout" })
        .style({
          padding: "8px 12px",
          borderRadius: "8px",
          background: isOutlier ? (selectedCohort.zScore < 0 ? DL.alertBg : DL.okBg) : DL.surface1,
          border: `1px solid ${isOutlier ? (selectedCohort.zScore < 0 ? DL.alertBorder : DL.okBorder) : DL.hairline}`,
          fontSize: "12px",
          color: DL.inkPrimary,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          flexWrap: "wrap"
        })
        .children(
          h.span(
            `${selectedCohort.cohort} (${selectedCohort.segment}, ${selectedCohort.users.toLocaleString()} users): D7 ${selectedCohort.d7.toFixed(1)}% → D30 ${selectedCohort.d30.toFixed(1)}%, P95 latency ${selectedCohort.latencyMs}ms, z = ${zFormatted} (${isOutlier ? "statistical outlier |z| >= 2.0" : "normal cohort band"}).`
          ),
          ToneBadge(h, { label: `z = ${zFormatted}`, tone: isOutlier ? (selectedCohort.zScore < 0 ? "alert" : "ok") : "neutral", mono: true })
        ),

      // Representation 3: Toggleable Semantic Accessible <table> Mirror
      model.showAccessibleTable
        ? h.table
            .attrs({ "aria-label": "Accessible mirror of cohort retention series", "data-testid": "accessible-chart-table" })
            .style({ width: "100%", borderCollapse: "collapse", fontFamily: DL.fontMono, fontSize: "11px", background: DL.surface0, border: `1px solid ${DL.hairline}` })
            .children(
              h.thead.children(
                h.tr.style({ background: DL.surface1, color: DL.inkMuted }).children(
                  h.th.attrs({ scope: "col" }).style({ padding: "5px 8px", textAlign: "left" }).children("Series Point"),
                  h.th.attrs({ scope: "col" }).style({ padding: "5px 8px", textAlign: "right" }).children("D7 Baseline %"),
                  h.th.attrs({ scope: "col" }).style({ padding: "5px 8px", textAlign: "right" }).children("D30 Retention %"),
                  h.th.attrs({ scope: "col" }).style({ padding: "5px 8px", textAlign: "right" }).children("Z-Score")
                )
              ),
              h.tbody.children(
                ...COHORT_ROWS.map((r) =>
                  h.tr.key(`a11y-${r.id}`).style({ borderTop: `1px solid ${DL.hairlineSubtle}` }).children(
                    h.th.attrs({ scope: "row" }).style({ padding: "4px 8px", textAlign: "left", color: DL.inkPrimary }).children(r.cohort),
                    h.td.style({ padding: "4px 8px", textAlign: "right" }).children(`${r.d7.toFixed(1)}%`),
                    h.td.style({ padding: "4px 8px", textAlign: "right", color: DL.cyan }).children(`${r.d30.toFixed(1)}%`),
                    h.td.style({ padding: "4px 8px", textAlign: "right" }).children(r.zScore.toFixed(2))
                  )
                )
              )
            )
        : null,

      // Typed CSV/Table Grid Filter & Sort Controls + Cohort Grid
      renderTypedCsvGrid(h, model, visibleRows, selectedCohort, columns, msg)
    )
}

const renderTypedCsvGrid = <Msg>(
  h: Html.H<Msg>,
  model: typeof SandboxedAnalysisReplModel.Type,
  visibleRows: ReadonlyArray<CohortRow>,
  selectedCohort: CohortRow,
  columns: ReadonlyArray<{ readonly key: SortColumn; readonly label: string }>,
  msg: InspectorMsgMap<Msg>
) =>
  h.div
    .style({ display: "flex", flexDirection: "column", gap: "8px", flex: "1", minHeight: "0" })
    .children(
      h.div
        .style({ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px" })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
            .children(
              SectionEyebrow(h, "Typed CSV Grid · cohorts_2026_q1.csv"),
              ToneBadge(h, { label: `${visibleRows.length} / ${COHORT_ROWS.length} rows`, mono: true })
            ),
          h.div
            .style({ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" })
            .children(
              h.input
                .attrs({
                  type: "search",
                  "aria-label": "Filter cohort table",
                  placeholder: "Filter cohort / segment…",
                  "data-testid": "csv-filter-input"
                })
                .value(model.searchQuery)
                .on("input", ({ value }) => msg.updateSearch(value))
                .style({
                  background: DL.surface0,
                  color: DL.inkPrimary,
                  border: `1px solid ${DL.hairline}`,
                  borderRadius: "7px",
                  padding: "4px 9px",
                  fontSize: "11.5px",
                  fontFamily: DL.fontMono,
                  outline: "none",
                  width: "185px"
                }),
              PillButton(h, {
                label: "Outliers Only (|z| >= 2.0)",
                compact: true,
                mono: true,
                icon: "filter",
                tone: model.outliersOnly ? "alert" : undefined,
                active: model.outliersOnly,
                testId: "toggle-outliers-only",
                onClick: msg.toggleOutliers
              })
            )
        ),
      h.div
        .style({
          borderRadius: "9px",
          border: `1px solid ${DL.hairline}`,
          background: DL.surface0,
          overflowX: "auto"
        })
        .children(
          h.table
            .attrs({ role: "grid", "data-testid": "typed-csv-grid" })
            .style({ width: "100%", borderCollapse: "collapse", fontFamily: DL.fontMono, fontSize: "11.5px" })
            .children(
              h.thead.children(
                h.tr.style({ background: DL.surface1, borderBottom: `1px solid ${DL.hairline}` }).children(
                  ...columns.map((col) => {
                    const activeSort = model.sortColumn === col.key
                    return h.th
                      .key(col.key)
                      .attrs({ scope: "col", "aria-sort": activeSort ? (model.sortDirection === "asc" ? "ascending" : "descending") : "none" })
                      .style({ padding: "6px 10px", textAlign: col.key === "cohort" ? "left" : "right" })
                      .children(
                        h.button
                          .attrs({ type: "button", "data-testid": `sort-col-${col.key}` })
                          .on("click", msg.sortBy(col.key))
                          .style({
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "4px",
                            background: "transparent",
                            border: "0",
                            padding: "0",
                            color: activeSort ? DL.inkPrimary : DL.inkMuted,
                            fontFamily: DL.fontMono,
                            fontSize: "11px",
                            fontWeight: "600",
                            cursor: "pointer"
                          })
                          .children(
                            col.label,
                            Icon(h, {
                              name: activeSort ? (model.sortDirection === "asc" ? "arrow-up" : "arrow-down") : "chevrons-up-down",
                              size: 11
                            })
                          )
                      )
                  })
                )
              ),
              h.tbody.children(
                ...visibleRows.map((row) => {
                  const selected = row.id === selectedCohort.id
                  const rowOutlier = Math.abs(row.zScore) >= 2.0
                  return h.tr
                    .key(row.id)
                    .attrs({ "data-testid": `csv-row-${row.cohort}`, "data-selected": selected ? "true" : undefined })
                    .on("click", msg.selectCohort(row.id))
                    .style({
                      cursor: "pointer",
                      background: selected ? DL.surface2 : "transparent",
                      borderBottom: `1px solid ${DL.hairlineSubtle}`
                    })
                    .children(
                      h.td.style({ padding: "6px 10px", color: DL.inkPrimary, fontWeight: selected ? "600" : "500" }).children(
                        `${row.cohort} · ${row.segment}`
                      ),
                      h.td.style({ padding: "6px 10px", textAlign: "right", color: DL.inkBody }).children(row.users.toLocaleString()),
                      h.td.style({ padding: "6px 10px", textAlign: "right", color: DL.violet }).children(`${row.d7.toFixed(1)}%`),
                      h.td.style({ padding: "6px 10px", textAlign: "right", color: DL.cyan, fontWeight: "600" }).children(`${row.d30.toFixed(1)}%`),
                      h.td.style({ padding: "6px 10px", textAlign: "right", color: row.latencyMs > 200 ? DL.alert : DL.inkBody }).children(`${row.latencyMs}ms`),
                      h.td.style({ padding: "6px 10px", textAlign: "right" }).children(
                        ToneBadge(h, {
                          label: `${row.zScore >= 0 ? "+" : ""}${row.zScore.toFixed(2)}`,
                          tone: rowOutlier ? (row.zScore < 0 ? "alert" : "ok") : "neutral",
                          mono: true
                        })
                      )
                    )
                })
              )
            )
        )
    )

export interface SandboxedAnalysisReplStoryArgs {
  readonly activeStep: TraceStepId
  readonly faultMode: FaultMode
  readonly adminHookDeopt: boolean
  readonly outliersOnly: boolean
  readonly showAccessibleTable: boolean
}

export const makeSandboxedAnalysisReplStoryTarget = (
  fixed?: Partial<SandboxedAnalysisReplStoryArgs>
): EffectStoryTarget<SandboxedAnalysisReplStoryArgs> => ({
  kind: "component",
  component: SandboxedAnalysisRepl,
  propsFromArgs: (args) => ({
    activeStep: fixed?.activeStep ?? args.activeStep ?? "step-4",
    faultMode: fixed?.faultMode ?? args.faultMode ?? "none",
    adminHookDeopt: fixed?.adminHookDeopt ?? args.adminHookDeopt ?? false,
    outliersOnly: fixed?.outliersOnly ?? args.outliersOnly ?? false,
    showAccessibleTable: fixed?.showAccessibleTable ?? args.showAccessibleTable ?? false
  })
})
