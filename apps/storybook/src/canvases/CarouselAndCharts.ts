import { Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { EffectStoryTarget } from "@openagentsinc/storybook-effect-ui"
import type { IconName } from "@openagentsinc/ui"
import {
  type BadgeTone,
  CanvasShell,
  DL,
  PillButton,
  SectionEyebrow,
  SegmentedGroup,
  ToneBadge
} from "./theme.ts"

export type ChartMode = "line" | "stacked_bar" | "latency_quantiles"
export type TimeWindow = "24h" | "7d" | "30d"
export type ExportFormat = "none" | "csv" | "svg"
export type SuiteSectionFocus = "both" | "carousel" | "chart"

interface ArtifactDeckItem {
  readonly id: string
  readonly title: string
  readonly badge: string
  readonly tone: BadgeTone
  readonly icon: IconName
  readonly path: string
  readonly summary: string
  readonly metrics: string
  readonly previewKind: "markdown" | "sql" | "benchmark" | "schema" | "checklist"
  readonly previewLines: ReadonlyArray<string>
}

const ARTIFACT_DECK: ReadonlyArray<ArtifactDeckItem> = [
  {
    id: "art-arch",
    title: "Architecture Spec",
    badge: "SPEC · v4.2",
    tone: "violet",
    icon: "file-text",
    path: "docs/architecture/radix-kv-engine.md",
    summary: "64-token BLAKE3 prefix addressing, zero-copy RDMA DRAM tiering, and lease eviction watermarks.",
    metrics: "142 lines · Approved",
    previewKind: "markdown",
    previewLines: [
      "# Radix KV Block Engine (v4.2)",
      "- Page granularity: 64 tokens aligned on 256-bit keyed BLAKE3 digests.",
      "- Hot HBM lease: 180s grace window while collaborator cursors remain active.",
      "- Tail-only Magic Edit prefill cuts warm TTFT from 64.0ms to 11.8ms p50.",
      "- Backpressure signal `oa.kv.evict_blocked` fires at >= 92% HBM occupancy."
    ]
  },
  {
    id: "art-sqlite",
    title: "SQLite Migration Plan",
    badge: "SQL · DDL",
    tone: "info",
    icon: "database",
    path: "packages/storage/migrations/0048_worktree_leases.sql",
    summary: "WAL-safe additive schema for isolated git worktree port leases, env digests, and orphan GC.",
    metrics: "3 tables · 0ms lock",
    previewKind: "sql",
    previewLines: [
      "PRAGMA journal_mode = WAL;",
      "CREATE TABLE IF NOT EXISTS worktree_leases (",
      "  lease_id TEXT PRIMARY KEY,",
      "  branch_name TEXT NOT NULL,",
      "  port_range TEXT NOT NULL,",
      "  dirty_additions INTEGER NOT NULL DEFAULT 0,",
      "  heartbeat_epoch_ms INTEGER NOT NULL",
      ") STRICT;",
      "CREATE INDEX idx_worktree_heartbeat ON worktree_leases(heartbeat_epoch_ms);"
    ]
  },
  {
    id: "art-bench",
    title: "Latency Benchmark",
    badge: "BENCH · H100",
    tone: "ok",
    icon: "activity",
    path: "benchmarks/2026-q4-ttft-quantiles.json",
    summary: "8x H100 cluster replay across 12,400 SpacePage & coding sessions comparing prefix hit tiers.",
    metrics: "p50 11.8ms · -68% p99",
    previewKind: "benchmark",
    previewLines: [
      "Engine                   | P50 (ms) | P95 (ms) | P99 (ms) | Tok/s",
      "-------------------------+----------+----------+----------+-------",
      "Psionic Radix HBM v4     |    11.8  |    18.4  |    24.1  | 1,480",
      "Speculative Eagle-3      |    19.2  |    31.0  |    42.6  | 1,190",
      "Baseline Unpinned KV     |    48.5  |    74.2  |    96.8  |   740"
    ]
  },
  {
    id: "art-schema",
    title: "API Schema",
    badge: "OPENAPI · 3.1",
    tone: "cyan",
    icon: "file-code",
    path: "openapi/psionic-visualize-v3.yaml",
    summary: "Typed Effect Schema + OpenAPI 3.1 contract for streaming artifact decks and telemetry slices.",
    metrics: "18 routes · Strict",
    previewKind: "schema",
    previewLines: [
      "openapi: 3.1.0",
      "paths:",
      "  /v3/artifacts/{artifactId}/PromoteSidePane:",
      "    post:",
      "      summary: Pin artifact card into workspace side-pane dock",
      "      responses:",
      "        '200': { $ref: '#/components/schemas/PinnedArtifactLease' }"
    ]
  },
  {
    id: "art-rollout",
    title: "Rollout Checklist",
    badge: "RUNBOOK · 7/8",
    tone: "warn",
    icon: "list-checks",
    path: "ops/rollouts/2026-12-canary-gates.md",
    summary: "Staged canary promotion checklist from dogfood cluster (`us-west-h100-a`) to global fleet.",
    metrics: "7/8 gates verified",
    previewKind: "checklist",
    previewLines: [
      "[x] Deterministic BLAKE3 radix hash parity across arm64 + x86_64",
      "[x] SQLite WAL migration 0048 dry-run on 1.2M session rows",
      "[x] Zero-secret MCP proxy redaction audit passed",
      "[ ] Promote 25% -> 100% production traffic after 24h p99 soak"
    ]
  }
]

interface BucketPoint {
  readonly label: string
  readonly seriesA: number // Psionic Radix HBM /Cached tok/s
  readonly seriesB: number // Speculative Eagle-3 / Decode tok/s
  readonly seriesC: number // Baseline / Prefill tok/s
}

const SERIES_BY_WINDOW: Record<TimeWindow, ReadonlyArray<BucketPoint>> = {
  "24h": [
    { label: "00:00", seriesA: 1240, seriesB: 940, seriesC: 620 },
    { label: "03:00", seriesA: 1180, seriesB: 910, seriesC: 590 },
    { label: "06:00", seriesA: 1320, seriesB: 990, seriesC: 640 },
    { label: "09:00", seriesA: 1490, seriesB: 1120, seriesC: 710 },
    { label: "12:00", seriesA: 1620, seriesB: 1210, seriesC: 760 },
    { label: "15:00", seriesA: 1580, seriesB: 1185, seriesC: 745 },
    { label: "18:00", seriesA: 1690, seriesB: 1260, seriesC: 790 },
    { label: "21:00", seriesA: 1540, seriesB: 1170, seriesC: 720 },
    { label: "Now", seriesA: 1740, seriesB: 1295, seriesC: 810 }
  ],
  "7d": [
    { label: "Mon", seriesA: 1310, seriesB: 980, seriesC: 650 },
    { label: "Tue", seriesA: 1420, seriesB: 1060, seriesC: 690 },
    { label: "Wed", seriesA: 1510, seriesB: 1140, seriesC: 720 },
    { label: "Thu", seriesA: 1480, seriesB: 1110, seriesC: 705 },
    { label: "Fri", seriesA: 1660, seriesB: 1230, seriesC: 775 },
    { label: "Sat", seriesA: 1390, seriesB: 1040, seriesC: 660 },
    { label: "Sun", seriesA: 1710, seriesB: 1280, seriesC: 800 }
  ],
  "30d": [
    { label: "W1", seriesA: 1190, seriesB: 890, seriesC: 580 },
    { label: "W2", seriesA: 1340, seriesB: 1010, seriesC: 640 },
    { label: "W3", seriesA: 1520, seriesB: 1150, seriesC: 725 },
    { label: "W4", seriesA: 1680, seriesB: 1255, seriesC: 790 },
    { label: "MTD", seriesA: 1760, seriesB: 1310, seriesC: 820 }
  ]
}

interface LatencyQuantileRow {
  readonly workload: string
  readonly p50: number
  readonly p95: number
  readonly p99: number
}

const LATENCY_QUANTILES_BY_WINDOW: Record<TimeWindow, ReadonlyArray<LatencyQuantileRow>> = {
  "24h": [
    { workload: "Psionic Radix HBM (Warm)", p50: 11.8, p95: 18.4, p99: 24.1 },
    { workload: "SpacePage Magic Edit Delta", p50: 14.2, p95: 22.6, p99: 29.8 },
    { workload: "Speculative Eagle-3 Decode", p50: 19.2, p95: 31.0, p99: 42.6 },
    { workload: "Cold Unpinned Prefill", p50: 48.5, p95: 74.2, p99: 96.8 }
  ],
  "7d": [
    { workload: "Psionic Radix HBM (Warm)", p50: 12.1, p95: 19.0, p99: 25.4 },
    { workload: "SpacePage Magic Edit Delta", p50: 14.9, p95: 23.4, p99: 31.2 },
    { workload: "Speculative Eagle-3 Decode", p50: 20.4, p95: 32.8, p99: 45.0 },
    { workload: "Cold Unpinned Prefill", p50: 51.0, p95: 78.5, p99: 102.4 }
  ],
  "30d": [
    { workload: "Psionic Radix HBM (Warm)", p50: 12.6, p95: 19.8, p99: 26.9 },
    { workload: "SpacePage Magic Edit Delta", p50: 15.5, p95: 24.9, p99: 33.0 },
    { workload: "Speculative Eagle-3 Decode", p50: 21.8, p95: 35.1, p99: 47.9 },
    { workload: "Cold Unpinned Prefill", p50: 54.2, p95: 82.0, p99: 108.6 }
  ]
}

export const CarouselAndChartsProps = Schema.Struct({
  focusSection: Schema.Literals(["both", "carousel", "chart"]),
  activeCardIndex: Schema.Number,
  sidePaneOpen: Schema.Boolean,
  chartMode: Schema.Literals(["line", "stacked_bar", "latency_quantiles"]),
  timeWindow: Schema.Literals(["24h", "7d", "30d"]),
  exportFormat: Schema.Literals(["none", "csv", "svg"])
})
export type CarouselAndChartsProps = typeof CarouselAndChartsProps.Type

const CarouselAndChartsModel = Schema.Struct({
  syncedKey: Schema.String,
  focusSection: Schema.Literals(["both", "carousel", "chart"]),
  activeCardIndex: Schema.Number,
  sidePaneOpen: Schema.Boolean,
  pinnedIds: Schema.Array(Schema.String),
  finalGateChecked: Schema.Boolean,
  chartMode: Schema.Literals(["line", "stacked_bar", "latency_quantiles"]),
  timeWindow: Schema.Literals(["24h", "7d", "30d"]),
  selectedBucketIndex: Schema.Number,
  showSeriesA: Schema.Boolean,
  showSeriesB: Schema.Boolean,
  showSeriesC: Schema.Boolean,
  exportFormat: Schema.Literals(["none", "csv", "svg"]),
  copiedNotice: Schema.Boolean
})

const CarouselAndChartsMsg = UiSchema.TaggedEnum({
  SyncProps: {
    syncedKey: Schema.String,
    focusSection: Schema.Literals(["both", "carousel", "chart"]),
    activeCardIndex: Schema.Number,
    sidePaneOpen: Schema.Boolean,
    chartMode: Schema.Literals(["line", "stacked_bar", "latency_quantiles"]),
    timeWindow: Schema.Literals(["24h", "7d", "30d"]),
    exportFormat: Schema.Literals(["none", "csv", "svg"])
  },
  SelectCard: { index: Schema.Number, openPane: Schema.Boolean },
  StepCarousel: { delta: Schema.Number },
  ToggleSidePane: { open: Schema.Boolean },
  TogglePinCard: { id: Schema.String },
  ToggleFinalGate: {},
  SetFocusSection: { section: Schema.Literals(["both", "carousel", "chart"]) },
  SetChartMode: { mode: Schema.Literals(["line", "stacked_bar", "latency_quantiles"]) },
  SetTimeWindow: { window: Schema.Literals(["24h", "7d", "30d"]) },
  SelectBucket: { index: Schema.Number },
  ToggleSeries: { series: Schema.Literals(["A", "B", "C"]) },
  SetExportFormat: { format: Schema.Literals(["none", "csv", "svg"]) },
  MarkCopied: {}
})

const buildCsvPayload = (
  mode: ChartMode,
  window: TimeWindow,
  pts: ReadonlyArray<BucketPoint>,
  quantiles: ReadonlyArray<LatencyQuantileRow>
): string => {
  if (mode === "latency_quantiles") {
    return [
      `workload,window,p50_ms,p95_ms,p99_ms`,
      ...quantiles.map((q) => `"${q.workload}",${window},${q.p50},${q.p95},${q.p99}`)
    ].join("\n")
  }
  const colHeaders =
    mode === "line"
      ? "bucket,psionic_radix_tok_s,speculative_eagle3_tok_s,baseline_tok_s"
      : "bucket,prefix_cached_tok_s,decode_tok_s,prefill_tok_s"
  return [
    colHeaders,
    ...pts.map((p) => `${p.label},${p.seriesA},${p.seriesB},${p.seriesC}`)
  ].join("\n")
}

const buildSvgMarkupPreview = (mode: ChartMode, window: TimeWindow, pts: ReadonlyArray<BucketPoint>): string => {
  const sample = pts.map((p, i) => `${i * 72},${Math.round(180 - p.seriesA / 12)}`).join(" ")
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 220" data-mode="${mode}" data-window="${window}">`,
    `  <rect width="680" height="220" fill="#09090b" />`,
    `  <polyline fill="none" stroke="#34d399" stroke-width="2.2" points="${sample}" />`,
    `</svg>`
  ].join("\n")
}

export const CarouselAndCharts = Html.component({
  name: "CarouselAndCharts",
  props: CarouselAndChartsProps,
  model: CarouselAndChartsModel,
  message: CarouselAndChartsMsg,
  restore: false
}).make({
  init: ($) => ({
    syncedKey: JSON.stringify($.props),
    focusSection: $.props.focusSection,
    activeCardIndex: Math.max(0, Math.min(ARTIFACT_DECK.length - 1, $.props.activeCardIndex)),
    sidePaneOpen: $.props.sidePaneOpen,
    pinnedIds: ["art-arch"],
    finalGateChecked: false,
    chartMode: $.props.chartMode,
    timeWindow: $.props.timeWindow,
    selectedBucketIndex: 4,
    showSeriesA: true,
    showSeriesB: true,
    showSeriesC: true,
    exportFormat: $.props.exportFormat,
    copiedNotice: false
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = JSON.stringify(props)
    return [
      nextKey !== model.syncedKey &&
        Subscription.make("sync-carousel-charts-props", [nextKey], ([key]) =>
          Stream.make(
            CarouselAndChartsMsg.SyncProps({
              syncedKey: key,
              focusSection: props.focusSection,
              activeCardIndex: props.activeCardIndex,
              sidePaneOpen: props.sidePaneOpen,
              chartMode: props.chartMode,
              timeWindow: props.timeWindow,
              exportFormat: props.exportFormat
            })
          )
        )
    ]
  },
  update: {
    SyncProps: ($, p) =>
      $.evolve({
        syncedKey: p.syncedKey,
        focusSection: p.focusSection,
        activeCardIndex: Math.max(0, Math.min(ARTIFACT_DECK.length - 1, p.activeCardIndex)),
        sidePaneOpen: p.sidePaneOpen,
        chartMode: p.chartMode,
        timeWindow: p.timeWindow,
        exportFormat: p.exportFormat,
        selectedBucketIndex: 0
      }),

    SelectCard: ($, { index, openPane }) =>
      $.evolve({
        activeCardIndex: (index + ARTIFACT_DECK.length) % ARTIFACT_DECK.length,
        sidePaneOpen: openPane ? true : $.model.sidePaneOpen
      }),

    StepCarousel: ($, { delta }) =>
      $.evolve({
        activeCardIndex:
          ($.model.activeCardIndex + delta + ARTIFACT_DECK.length) % ARTIFACT_DECK.length
      }),

    ToggleSidePane: ($, { open }) => $.evolve({ sidePaneOpen: open }),

    TogglePinCard: ($, { id }) =>
      $.evolve({
        pinnedIds: $.model.pinnedIds.includes(id)
          ? $.model.pinnedIds.filter((x) => x !== id)
          : [...$.model.pinnedIds, id]
      }),

    ToggleFinalGate: ($) => $.evolve({ finalGateChecked: !$.model.finalGateChecked }),

    SetFocusSection: ($, { section }) => $.evolve({ focusSection: section }),

    SetChartMode: ($, { mode }) =>
      $.evolve({ chartMode: mode, selectedBucketIndex: 0, copiedNotice: false }),

    SetTimeWindow: ($, { window }) =>
      $.evolve({ timeWindow: window, selectedBucketIndex: 0, copiedNotice: false }),

    SelectBucket: ($, { index }) => $.evolve({ selectedBucketIndex: index }),

    ToggleSeries: ($, { series }) => {
      if (series === "A") return $.evolve({ showSeriesA: !$.model.showSeriesA })
      if (series === "B") return $.evolve({ showSeriesB: !$.model.showSeriesB })
      return $.evolve({ showSeriesC: !$.model.showSeriesC })
    },

    SetExportFormat: ($, { format }) =>
      $.evolve({
        exportFormat: $.model.exportFormat === format ? "none" : format,
        copiedNotice: false
      }),

    MarkCopied: ($) => $.evolve({ copiedNotice: true })
  },
  view: (h, model) => {
    const activeCard = ARTIFACT_DECK[model.activeCardIndex] ?? ARTIFACT_DECK[0]!
    const points = SERIES_BY_WINDOW[model.timeWindow]
    const quantiles = LATENCY_QUANTILES_BY_WINDOW[model.timeWindow]
    const safeBucketIdx = Math.min(
      model.chartMode === "latency_quantiles" ? quantiles.length - 1 : points.length - 1,
      Math.max(0, model.selectedBucketIndex)
    )
    const activePoint = points[safeBucketIdx] ?? points[0]!
    const activeQuantile = quantiles[safeBucketIdx] ?? quantiles[0]!

    const showCarousel = model.focusSection !== "chart"
    const showChart = model.focusSection !== "carousel"

    return CanvasShell(
      h,
      { testId: "artifact-carousel-and-charts", minHeight: "760px" },
      // Top Workbench Bar
      h.div
        .style({
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "10px",
          padding: "11px 16px",
          background: DL.surface0,
          borderBottom: `1px solid ${DL.hairline}`
        })
        .children(
          h.div
            .style({ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" })
            .children(
              ToneBadge(h, { label: "Artifacts & Visualize", tone: "ok", icon: "layers" }),
              h.span
                .style({ color: DL.inkPrimary, fontWeight: "600", fontSize: "13.5px" })
                .children("Multi-Artifact Deck & Darklit Telemetry SVG Canvas"),
              ToneBadge(h, {
                label: `${model.pinnedIds.length} pinned`,
                tone: "neutral",
                mono: true
              })
            ),
          SegmentedGroup(h, {
            value: model.focusSection,
            onSelect: (section) => CarouselAndChartsMsg.SetFocusSection({ section }),
            testIdPrefix: "suite2-section",
            items: [
              { value: "both", label: "Deck + Chart" },
              { value: "carousel", label: "Carousel Deck" },
              { value: "chart", label: "Visualize Chart" }
            ]
          })
        ),

      // Main Content + Optional Side Pane Split
      h.div
        .style({
          display: "grid",
          gridTemplateColumns:
            showCarousel && model.sidePaneOpen
              ? "minmax(0, 1fr) minmax(320px, 390px)"
              : "minmax(0, 1fr)",
          flex: "1",
          minHeight: "0"
        })
        .children(
          h.div
            .style({
              padding: "18px 20px",
              display: "flex",
              flexDirection: "column",
              gap: "20px",
              minWidth: "0"
            })
            .children(
              // 1. Artifact Card Carousel Deck
              showCarousel
                ? h.section
                    .attrs({ "data-testid": "artifact-carousel-section" })
                    .style({
                      padding: "16px",
                      borderRadius: "11px",
                      background: DL.surface0,
                      border: `1px solid ${DL.hairline}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "14px"
                    })
                    .children(
                      // Carousel Header + Prev/Next Chevrons + Dots
                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px",
                          flexWrap: "wrap"
                        })
                        .children(
                          h.div
                            .style({ display: "flex", alignItems: "center", gap: "8px" })
                            .children(
                              SectionEyebrow(h, "Session Artifact Deck (5 Cards)"),
                              ToneBadge(h, {
                                label: `${model.activeCardIndex + 1} / ${ARTIFACT_DECK.length}`,
                                mono: true
                              })
                            ),
                          h.div
                            .style({ display: "flex", alignItems: "center", gap: "8px" })
                            .children(
                              // Pagination Dots
                              h.div
                                .style({ display: "inline-flex", alignItems: "center", gap: "5px" })
                                .children(
                                  ...ARTIFACT_DECK.map((item, idx) => {
                                    const active = idx === model.activeCardIndex
                                    return h.button
                                      .key(item.id)
                                      .attrs({
                                        type: "button",
                                        "aria-label": `Select artifact ${idx + 1}: ${item.title}`,
                                        "data-testid": `carousel-dot-${idx}`
                                      })
                                      .on(
                                        "click",
                                        CarouselAndChartsMsg.SelectCard({
                                          index: idx,
                                          openPane: false
                                        })
                                      )
                                      .style({
                                        width: active ? "20px" : "7px",
                                        height: "7px",
                                        borderRadius: "999px",
                                        border: "0",
                                        padding: "0",
                                        background: active ? DL.inkPrimary : DL.inkFaint,
                                        cursor: "pointer",
                                        transition: "width 150ms ease, background 150ms ease"
                                      })
                                  })
                                ),
                              PillButton(h, {
                                label: "Prev",
                                compact: true,
                                icon: "chevron-left",
                                testId: "carousel-prev",
                                onClick: CarouselAndChartsMsg.StepCarousel({ delta: -1 })
                              }),
                              PillButton(h, {
                                label: "Next",
                                compact: true,
                                icon: "chevron-right",
                                testId: "carousel-next",
                                onClick: CarouselAndChartsMsg.StepCarousel({ delta: 1 })
                              })
                            )
                        ),

                      // Horizontal Multi-Card Deck Strip
                      h.div
                        .style({
                          display: "grid",
                          gridTemplateColumns: "repeat(auto-fit, minmax(215px, 1fr))",
                          gap: "10px"
                        })
                        .children(
                          ...ARTIFACT_DECK.map((card, idx) => {
                            const isSelected = idx === model.activeCardIndex
                            const isPinned = model.pinnedIds.includes(card.id)
                            return h.div
                              .key(card.id)
                              .attrs({
                                role: "button",
                                tabindex: "0",
                                "aria-pressed": `${isSelected}`,
                                "data-testid": `artifact-card-${card.id}`
                              })
                              .on(
                                "click",
                                CarouselAndChartsMsg.SelectCard({
                                  index: idx,
                                  openPane: false
                                })
                              )
                              .style({
                                padding: "13px",
                                borderRadius: "10px",
                                background: isSelected ? DL.surface1 : DL.void,
                                border: `1px solid ${
                                  isSelected ? DL.hairlineStrong : DL.hairline
                                }`,
                                display: "flex",
                                flexDirection: "column",
                                justifyContent: "space-between",
                                gap: "10px",
                                cursor: "pointer"
                              })
                              .children(
                                h.div
                                  .style({ display: "flex", flexDirection: "column", gap: "7px" })
                                  .children(
                                    h.div
                                      .style({
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: "6px"
                                      })
                                      .children(
                                        ToneBadge(h, {
                                          label: card.badge,
                                          tone: card.tone,
                                          icon: card.icon,
                                          mono: true
                                        }),
                                        isPinned
                                          ? ToneBadge(h, { label: "Pinned", tone: "ok" })
                                          : null
                                      ),
                                    h.div
                                      .style({
                                        color: DL.inkPrimary,
                                        fontSize: "13.5px",
                                        fontWeight: "600"
                                      })
                                      .children(card.title),
                                    h.div
                                      .style({
                                        fontFamily: DL.fontMono,
                                        fontSize: "11px",
                                        color: DL.inkMuted,
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                        whiteSpace: "nowrap"
                                      })
                                      .children(card.path),
                                    h.div
                                      .style({
                                        fontSize: "12px",
                                        color: DL.inkBody,
                                        lineHeight: "1.45"
                                      })
                                      .children(card.summary)
                                  ),
                                h.div
                                  .style({
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: "6px",
                                    paddingTop: "8px",
                                    borderTop: `1px solid ${DL.hairlineSubtle}`
                                  })
                                  .children(
                                    h.span
                                      .style({
                                        fontFamily: DL.fontMono,
                                        fontSize: "11px",
                                        color: DL.inkMuted
                                      })
                                      .children(card.metrics),
                                    PillButton(h, {
                                      label: "Open in Side Pane",
                                      compact: true,
                                      active: isSelected && model.sidePaneOpen,
                                      icon: "panel-right",
                                      testId: `open-pane-${card.id}`,
                                      onClick: CarouselAndChartsMsg.SelectCard({
                                        index: idx,
                                        openPane: true
                                      })
                                    })
                                  )
                              )
                          })
                        )
                    )
                : null,

              // 2. Interactive Visualize Chart Card
              showChart
                ? h.section
                    .attrs({ "data-testid": "visualize-chart-card" })
                    .style({
                      padding: "16px 18px",
                      borderRadius: "11px",
                      background: DL.surface0,
                      border: `1px solid ${DL.hairline}`,
                      display: "flex",
                      flexDirection: "column",
                      gap: "14px"
                    })
                    .children(
                      // Chart Header + Mode Switcher + Window Pills + Export
                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px",
                          flexWrap: "wrap"
                        })
                        .children(
                          h.div
                            .style({ display: "flex", flexDirection: "column", gap: "3px" })
                            .children(
                              h.div
                                .style({ display: "flex", alignItems: "center", gap: "8px" })
                                .children(
                                  ToneBadge(h, {
                                    label: "Visualize",
                                    tone: "cyan",
                                    icon: "activity"
                                  }),
                                  h.span
                                    .style({
                                      color: DL.inkPrimary,
                                      fontSize: "14px",
                                      fontWeight: "600"
                                    })
                                    .children(
                                      model.chartMode === "line"
                                        ? "Cluster Token Throughput · Multi-Series Line"
                                        : model.chartMode === "stacked_bar"
                                          ? "Prefill / Decode / Cached · Stacked Throughput Bars"
                                          : "P50 / P95 / P99 Tail Latency Quantile Comparison"
                                    )
                                ),
                              h.span
                                .style({ fontSize: "12px", color: DL.inkMuted })
                                .children(
                                  "Click or hover any bucket/bar to inspect exact series telemetry, toggle legend series, or export CSV/SVG."
                                )
                            ),
                          h.div
                            .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
                            .children(
                              SegmentedGroup(h, {
                                value: model.chartMode,
                                onSelect: (mode) => CarouselAndChartsMsg.SetChartMode({ mode }),
                                testIdPrefix: "chart-mode",
                                items: [
                                  { value: "line", label: "Multi-Series Line" },
                                  { value: "stacked_bar", label: "Stacked Bars" },
                                  { value: "latency_quantiles", label: "P50/P95/P99 Latency" }
                                ]
                              }),
                              SegmentedGroup(h, {
                                value: model.timeWindow,
                                mono: true,
                                onSelect: (window) =>
                                  CarouselAndChartsMsg.SetTimeWindow({ window }),
                                testIdPrefix: "chart-window",
                                items: [
                                  { value: "24h", label: "24h" },
                                  { value: "7d", label: "7d" },
                                  { value: "30d", label: "30d" }
                                ]
                              }),
                              PillButton(h, {
                                label: "CSV",
                                compact: true,
                                mono: true,
                                icon: "download",
                                active: model.exportFormat === "csv",
                                testId: "export-csv-btn",
                                onClick: CarouselAndChartsMsg.SetExportFormat({ format: "csv" })
                              }),
                              PillButton(h, {
                                label: "SVG",
                                compact: true,
                                mono: true,
                                icon: "code",
                                active: model.exportFormat === "svg",
                                testId: "export-svg-btn",
                                onClick: CarouselAndChartsMsg.SetExportFormat({ format: "svg" })
                              })
                            )
                        ),

                      // Series Legend Visibility Toggles + Live Readout Strip
                      h.div
                        .style({
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "10px",
                          flexWrap: "wrap",
                          padding: "10px 12px",
                          borderRadius: "8px",
                          background: DL.void,
                          border: `1px solid ${DL.hairline}`
                        })
                        .children(
                          h.div
                            .style({ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" })
                            .children(
                              renderSeriesTogglePill(h, {
                                label:
                                  model.chartMode === "latency_quantiles"
                                    ? "P50 Median"
                                    : model.chartMode === "stacked_bar"
                                      ? "Prefix-Cached tok/s"
                                      : "Psionic Radix HBM",
                                color: DL.ok,
                                active: model.showSeriesA,
                                onClick: CarouselAndChartsMsg.ToggleSeries({ series: "A" })
                              }),
                              renderSeriesTogglePill(h, {
                                label:
                                  model.chartMode === "latency_quantiles"
                                    ? "P95 Tail"
                                    : model.chartMode === "stacked_bar"
                                      ? "Decode tok/s"
                                      : "Speculative Eagle-3",
                                color: DL.info,
                                active: model.showSeriesB,
                                onClick: CarouselAndChartsMsg.ToggleSeries({ series: "B" })
                              }),
                              renderSeriesTogglePill(h, {
                                label:
                                  model.chartMode === "latency_quantiles"
                                    ? "P99 Worst-Case"
                                    : model.chartMode === "stacked_bar"
                                      ? "Prefill tok/s"
                                      : "Baseline Unpinned",
                                color: DL.violet,
                                active: model.showSeriesC,
                                onClick: CarouselAndChartsMsg.ToggleSeries({ series: "C" })
                              })
                            ),
                          // Interactive Point/Bar Tooltip Readout
                          h.div
                            .attrs({ "data-testid": "chart-tooltip-readout" })
                            .style({
                              display: "flex",
                              alignItems: "center",
                              gap: "12px",
                              fontFamily: DL.fontMono,
                              fontSize: "11.5px"
                            })
                            .children(
                              model.chartMode === "latency_quantiles"
                                ? h.span
                                    .style({ color: DL.inkPrimary })
                                    .children(
                                      `${activeQuantile.workload}: P50 ${activeQuantile.p50}ms · P95 ${activeQuantile.p95}ms · P99 ${activeQuantile.p99}ms`
                                    )
                                : h.span
                                    .style({ color: DL.inkPrimary })
                                    .children(
                                      `[${activePoint.label}] ${
                                        model.chartMode === "stacked_bar"
                                          ? `Total ${(activePoint.seriesA + activePoint.seriesB + activePoint.seriesC).toLocaleString()} tok/s`
                                          : `Psionic ${activePoint.seriesA} · Eagle-3 ${activePoint.seriesB} · Base ${activePoint.seriesC} tok/s`
                                      }`
                                    )
                            )
                        ),

                      // SVG Visualization Stage
                      model.chartMode === "line"
                        ? renderMultiSeriesLineSvg(h, points, safeBucketIdx, model)
                        : model.chartMode === "stacked_bar"
                          ? renderStackedBarSvg(h, points, safeBucketIdx, model)
                          : renderLatencyQuantilesSvg(h, quantiles, safeBucketIdx, model),

                      // Export Drawer (CSV / SVG)
                      model.exportFormat !== "none"
                        ? h.div
                            .class("oa-sb-enter")
                            .attrs({ "data-testid": "chart-export-drawer" })
                            .style({
                              padding: "12px 14px",
                              borderRadius: "9px",
                              background: DL.void,
                              border: `1px solid ${DL.hairlineStrong}`,
                              display: "flex",
                              flexDirection: "column",
                              gap: "8px"
                            })
                            .children(
                              h.div
                                .style({
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between"
                                })
                                .children(
                                  SectionEyebrow(
                                    h,
                                    `Export ${model.exportFormat.toUpperCase()} Snapshot (${model.timeWindow})`
                                  ),
                                  h.div
                                    .style({ display: "flex", gap: "6px", alignItems: "center" })
                                    .children(
                                      model.copiedNotice
                                        ? ToneBadge(h, {
                                            label: "Prepared in buffer",
                                            tone: "ok",
                                            icon: "check"
                                          })
                                        : null,
                                      PillButton(h, {
                                        label: "Copy Payload",
                                        compact: true,
                                        icon: "copy",
                                        onClick: CarouselAndChartsMsg.MarkCopied()
                                      }),
                                      PillButton(h, {
                                        label: "Close",
                                        compact: true,
                                        icon: "x",
                                        onClick: CarouselAndChartsMsg.SetExportFormat({
                                          format: "none"
                                        })
                                      })
                                    )
                                ),
                              h.pre
                                .style({
                                  margin: "0",
                                  padding: "10px 12px",
                                  borderRadius: "7px",
                                  background: DL.surface1,
                                  border: `1px solid ${DL.hairline}`,
                                  fontFamily: DL.fontMono,
                                  fontSize: "11.5px",
                                  color: DL.inkBody,
                                  overflowX: "auto"
                                })
                                .children(
                                  model.exportFormat === "csv"
                                    ? buildCsvPayload(
                                        model.chartMode,
                                        model.timeWindow,
                                        points,
                                        quantiles
                                      )
                                    : buildSvgMarkupPreview(model.chartMode, model.timeWindow, points)
                                )
                            )
                        : null
                    )
                : null
            ),

          // Right Side-Pane Artifact Inspector
          showCarousel && model.sidePaneOpen
            ? h.aside
                .class("oa-sb-enter")
                .attrs({ "data-testid": "artifact-side-pane" })
                .style({
                  background: DL.surface0,
                  borderLeft: `1px solid ${DL.hairline}`,
                  padding: "16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px"
                })
                .children(
                  h.div
                    .style({
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px"
                    })
                    .children(
                      ToneBadge(h, {
                        label: activeCard.badge,
                        tone: activeCard.tone,
                        icon: activeCard.icon,
                        mono: true
                      }),
                      h.div
                        .style({ display: "flex", gap: "6px" })
                        .children(
                          PillButton(h, {
                            label: model.pinnedIds.includes(activeCard.id) ? "Pinned" : "Pin",
                            compact: true,
                            icon: "pin",
                            active: model.pinnedIds.includes(activeCard.id),
                            onClick: CarouselAndChartsMsg.TogglePinCard({ id: activeCard.id })
                          }),
                          PillButton(h, {
                            label: "Close",
                            compact: true,
                            icon: "x",
                            onClick: CarouselAndChartsMsg.ToggleSidePane({ open: false })
                          })
                        )
                    ),
                  h.div
                    .style({
                      color: DL.inkPrimary,
                      fontSize: "15px",
                      fontWeight: "600"
                    })
                    .children(activeCard.title),
                  h.div
                    .style({
                      fontFamily: DL.fontMono,
                      fontSize: "11.5px",
                      color: DL.inkMuted
                    })
                    .children(activeCard.path),
                  h.div
                    .style({
                      fontSize: "12.5px",
                      color: DL.inkBody,
                      lineHeight: "1.5"
                    })
                    .children(activeCard.summary),
                  SectionEyebrow(h, "Side-Pane Live Artifact Preview"),
                  h.pre
                    .style({
                      margin: "0",
                      padding: "12px",
                      borderRadius: "8px",
                      background: DL.void,
                      border: `1px solid ${DL.hairline}`,
                      fontFamily: DL.fontMono,
                      fontSize: "11.5px",
                      lineHeight: "1.6",
                      color: "#dcdce6",
                      overflowX: "auto",
                      whiteSpace: "pre-wrap"
                    })
                    .children(
                      activeCard.previewKind === "checklist"
                        ? activeCard.previewLines
                            .map((line, i) =>
                              i === 3 && model.finalGateChecked
                                ? line.replace("[ ]", "[x]")
                                : line
                            )
                            .join("\n")
                        : activeCard.previewLines.join("\n")
                    ),
                  activeCard.previewKind === "checklist"
                    ? PillButton(h, {
                        label: model.finalGateChecked
                          ? "Gate 8 Verified (8/8)"
                          : "Verify Final Canary Gate (8/8)",
                        tone: model.finalGateChecked ? "ok" : "warn",
                        icon: "check-circle",
                        onClick: CarouselAndChartsMsg.ToggleFinalGate()
                      })
                    : null
                )
            : null
        )
    )
  }
})

const renderSeriesTogglePill = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly label: string
    readonly color: string
    readonly active: boolean
    readonly onClick: Msg
  }
) =>
  h.button
    .attrs({ type: "button", "aria-pressed": `${opts.active}` })
    .on("click", opts.onClick)
    .style({
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      padding: "4px 9px",
      borderRadius: "999px",
      background: opts.active ? DL.surface1 : "transparent",
      border: `1px solid ${opts.active ? DL.hairlineStrong : DL.hairline}`,
      color: opts.active ? DL.inkPrimary : DL.inkFaint,
      fontSize: "11.5px",
      cursor: "pointer",
      opacity: opts.active ? "1" : "0.55"
    })
    .children(
      h.span.style({
        width: "8px",
        height: "8px",
        borderRadius: "999px",
        background: opts.color
      }),
      opts.label
    )

const renderMultiSeriesLineSvg = (
  h: Html.H<typeof CarouselAndChartsMsg.Type>,
  points: ReadonlyArray<BucketPoint>,
  selectedIdx: number,
  model: typeof CarouselAndChartsModel.Type
) => {
  const svgW = 780
  const svgH = 240
  const padL = 44
  const padR = 24
  const padT = 18
  const padB = 30
  const plotW = svgW - padL - padR
  const plotH = svgH - padT - padB
  const maxVal = 1900

  const xAt = (idx: number) =>
    padL + (points.length <= 1 ? 0 : (idx / (points.length - 1)) * plotW)
  const yAt = (v: number) => padT + plotH - (Math.min(maxVal, v) / maxVal) * plotH

  const buildPath = (pick: (p: BucketPoint) => number) =>
    points
      .map((p, idx) => `${idx === 0 ? "M" : "L"}${xAt(idx).toFixed(1)},${yAt(pick(p)).toFixed(1)}`)
      .join(" ")

  const selX = xAt(selectedIdx)

  return h.svg
    .attrs({
      viewBox: `0 0 ${svgW} ${svgH}`,
      role: "img",
      "aria-label": "Multi-series token throughput line chart"
    })
    .style({
      width: "100%",
      height: "auto",
      background: DL.void,
      borderRadius: "9px",
      border: `1px solid ${DL.hairline}`
    })
    .children(
      ...[0, 0.5, 1].map((frac, idx) => {
        const y = padT + plotH * frac
        const label = Math.round(maxVal * (1 - frac))
        return h.g.key(`grid-${idx}`).children(
          h.line.attrs({
            x1: String(padL),
            y1: y.toFixed(1),
            x2: String(padL + plotW),
            y2: y.toFixed(1),
            stroke: "rgba(255,255,255,0.07)",
            "stroke-width": "1"
          }),
          h.svgText
            .attrs({
              x: String(padL - 8),
              y: (y + 4).toFixed(1),
              "text-anchor": "end",
              fill: "#71717a",
              "font-size": "10.5"
            })
            .children(String(label))
        )
      }),
      // Selected vertical crosshair
      h.line.attrs({
        x1: selX.toFixed(1),
        y1: String(padT),
        x2: selX.toFixed(1),
        y2: String(padT + plotH),
        stroke: "rgba(255,255,255,0.22)",
        "stroke-dasharray": "3 3",
        "stroke-width": "1"
      }),
      model.showSeriesC
        ? h.path.attrs({
            d: buildPath((p) => p.seriesC),
            fill: "none",
            stroke: DL.violet,
            "stroke-width": "2"
          })
        : null,
      model.showSeriesB
        ? h.path.attrs({
            d: buildPath((p) => p.seriesB),
            fill: "none",
            stroke: DL.info,
            "stroke-width": "2"
          })
        : null,
      model.showSeriesA
        ? h.path.attrs({
            d: buildPath((p) => p.seriesA),
            fill: "none",
            stroke: DL.ok,
            "stroke-width": "2.4"
          })
        : null,
      // Interactive hit columns + circles + X labels
      ...points.map((pt, idx) => {
        const cx = xAt(idx)
        const isSel = idx === selectedIdx
        const colW = plotW / Math.max(1, points.length)
        return h.g
          .key(`pt-${pt.label}`)
          .style({ cursor: "pointer" })
          .on("click", CarouselAndChartsMsg.SelectBucket({ index: idx }))
          .on("pointerenter", CarouselAndChartsMsg.SelectBucket({ index: idx }))
          .children(
            h.rect.attrs({
              x: (cx - colW / 2).toFixed(1),
              y: String(padT),
              width: colW.toFixed(1),
              height: String(plotH),
              fill: "transparent"
            }),
            model.showSeriesA
              ? h.circle.attrs({
                  cx: cx.toFixed(1),
                  cy: yAt(pt.seriesA).toFixed(1),
                  r: isSel ? "5" : "3",
                  fill: DL.ok,
                  stroke: "#000000",
                  "stroke-width": "1.5"
                })
              : null,
            model.showSeriesB
              ? h.circle.attrs({
                  cx: cx.toFixed(1),
                  cy: yAt(pt.seriesB).toFixed(1),
                  r: isSel ? "4.5" : "2.8",
                  fill: DL.info,
                  stroke: "#000000",
                  "stroke-width": "1.5"
                })
              : null,
            model.showSeriesC
              ? h.circle.attrs({
                  cx: cx.toFixed(1),
                  cy: yAt(pt.seriesC).toFixed(1),
                  r: isSel ? "4.5" : "2.8",
                  fill: DL.violet,
                  stroke: "#000000",
                  "stroke-width": "1.5"
                })
              : null,
            h.svgText
              .attrs({
                x: cx.toFixed(1),
                y: String(svgH - 8),
                "text-anchor": "middle",
                fill: isSel ? "#ffffff" : "#84848e",
                "font-size": "11"
              })
              .children(pt.label)
          )
      })
    )
}

const renderStackedBarSvg = (
  h: Html.H<typeof CarouselAndChartsMsg.Type>,
  points: ReadonlyArray<BucketPoint>,
  selectedIdx: number,
  model: typeof CarouselAndChartsModel.Type
) => {
  const svgW = 780
  const svgH = 240
  const padL = 48
  const padR = 20
  const padT = 18
  const padB = 30
  const plotW = svgW - padL - padR
  const plotH = svgH - padT - padB
  const maxStack = 4000
  const slotW = plotW / points.length
  const barW = Math.min(44, slotW * 0.58)
  const baseY = padT + plotH

  return h.svg
    .attrs({
      viewBox: `0 0 ${svgW} ${svgH}`,
      role: "img",
      "aria-label": "Stacked token throughput bar chart"
    })
    .style({
      width: "100%",
      height: "auto",
      background: DL.void,
      borderRadius: "9px",
      border: `1px solid ${DL.hairline}`
    })
    .children(
      ...[0, 0.5, 1].map((frac, idx) => {
        const y = padT + plotH * frac
        const label = `${((maxStack * (1 - frac)) / 1000).toFixed(1)}k`
        return h.g.key(`sgrid-${idx}`).children(
          h.line.attrs({
            x1: String(padL),
            y1: y.toFixed(1),
            x2: String(padL + plotW),
            y2: y.toFixed(1),
            stroke: "rgba(255,255,255,0.07)",
            "stroke-width": "1"
          }),
          h.svgText
            .attrs({
              x: String(padL - 8),
              y: (y + 4).toFixed(1),
              "text-anchor": "end",
              fill: "#71717a",
              "font-size": "10.5"
            })
            .children(label)
        )
      }),
      ...points.map((pt, idx) => {
        const slotX = padL + idx * slotW
        const bx = slotX + (slotW - barW) / 2
        const isSel = idx === selectedIdx
        const hC = model.showSeriesC ? (pt.seriesC / maxStack) * plotH : 0
        const hB = model.showSeriesB ? (pt.seriesB / maxStack) * plotH : 0
        const hA = model.showSeriesA ? (pt.seriesA / maxStack) * plotH : 0
        const yC = baseY - hC
        const yB = yC - hB
        const yA = yB - hA
        const opacity = isSel ? "1" : "0.78"

        return h.g
          .key(`bar-${pt.label}`)
          .style({ cursor: "pointer" })
          .on("click", CarouselAndChartsMsg.SelectBucket({ index: idx }))
          .on("pointerenter", CarouselAndChartsMsg.SelectBucket({ index: idx }))
          .children(
            h.rect.attrs({
              x: slotX.toFixed(1),
              y: String(padT),
              width: slotW.toFixed(1),
              height: String(plotH),
              fill: isSel ? "rgba(255,255,255,0.04)" : "transparent"
            }),
            hC > 0
              ? h.rect.attrs({
                  x: bx.toFixed(1),
                  y: yC.toFixed(1),
                  width: barW.toFixed(1),
                  height: hC.toFixed(1),
                  fill: DL.violet,
                  opacity
                })
              : null,
            hB > 0
              ? h.rect.attrs({
                  x: bx.toFixed(1),
                  y: yB.toFixed(1),
                  width: barW.toFixed(1),
                  height: hB.toFixed(1),
                  fill: DL.info,
                  opacity
                })
              : null,
            hA > 0
              ? h.rect.attrs({
                  x: bx.toFixed(1),
                  y: yA.toFixed(1),
                  width: barW.toFixed(1),
                  height: hA.toFixed(1),
                  rx: "2",
                  fill: DL.ok,
                  opacity
                })
              : null,
            h.svgText
              .attrs({
                x: (slotX + slotW / 2).toFixed(1),
                y: String(svgH - 8),
                "text-anchor": "middle",
                fill: isSel ? "#ffffff" : "#84848e",
                "font-size": "11"
              })
              .children(pt.label)
          )
      })
    )
}

const renderLatencyQuantilesSvg = (
  h: Html.H<typeof CarouselAndChartsMsg.Type>,
  rows: ReadonlyArray<LatencyQuantileRow>,
  selectedIdx: number,
  model: typeof CarouselAndChartsModel.Type
) => {
  const svgW = 780
  const svgH = 240
  const padL = 195
  const padR = 46
  const padT = 18
  const padB = 26
  const plotW = svgW - padL - padR
  const plotH = svgH - padT - padB
  const maxMs = 115
  const rowH = plotH / rows.length
  const slaX = padL + (30 / maxMs) * plotW

  return h.svg
    .attrs({
      viewBox: `0 0 ${svgW} ${svgH}`,
      role: "img",
      "aria-label": "P50 P95 P99 latency quantile comparison chart"
    })
    .style({
      width: "100%",
      height: "auto",
      background: DL.void,
      borderRadius: "9px",
      border: `1px solid ${DL.hairline}`
    })
    .children(
      // 30ms SLA Vertical Marker
      h.line.attrs({
        x1: slaX.toFixed(1),
        y1: String(padT),
        x2: slaX.toFixed(1),
        y2: String(padT + plotH),
        stroke: DL.warn,
        "stroke-dasharray": "4 3",
        "stroke-width": "1.2"
      }),
      h.svgText
        .attrs({
          x: (slaX + 5).toFixed(1),
          y: String(padT + 10),
          fill: DL.warn,
          "font-size": "10"
        })
        .children("30ms Interactive SLA"),
      ...rows.map((row, idx) => {
        const y0 = padT + idx * rowH
        const isSel = idx === selectedIdx
        const w50 = model.showSeriesA ? (row.p50 / maxMs) * plotW : 0
        const w95 = model.showSeriesB ? (row.p95 / maxMs) * plotW : 0
        const w99 = model.showSeriesC ? (row.p99 / maxMs) * plotW : 0
        return h.g
          .key(row.workload)
          .style({ cursor: "pointer" })
          .on("click", CarouselAndChartsMsg.SelectBucket({ index: idx }))
          .on("pointerenter", CarouselAndChartsMsg.SelectBucket({ index: idx }))
          .children(
            h.rect.attrs({
              x: "8",
              y: (y0 + 2).toFixed(1),
              width: String(svgW - 16),
              height: (rowH - 4).toFixed(1),
              rx: "6",
              fill: isSel ? "rgba(255,255,255,0.05)" : "transparent"
            }),
            h.svgText
              .attrs({
                x: String(padL - 12),
                y: (y0 + rowH / 2 + 4).toFixed(1),
                "text-anchor": "end",
                fill: isSel ? "#ffffff" : "#b8b8c2",
                "font-size": "11.5"
              })
              .children(row.workload),
            w99 > 0
              ? h.rect.attrs({
                  x: String(padL),
                  y: (y0 + rowH / 2 - 9).toFixed(1),
                  width: w99.toFixed(1),
                  height: "18",
                  rx: "3",
                  fill: DL.violet,
                  opacity: "0.38"
                })
              : null,
            w95 > 0
              ? h.rect.attrs({
                  x: String(padL),
                  y: (y0 + rowH / 2 - 6).toFixed(1),
                  width: w95.toFixed(1),
                  height: "12",
                  rx: "2.5",
                  fill: DL.info,
                  opacity: "0.75"
                })
              : null,
            w50 > 0
              ? h.rect.attrs({
                  x: String(padL),
                  y: (y0 + rowH / 2 - 3.5).toFixed(1),
                  width: w50.toFixed(1),
                  height: "7",
                  rx: "2",
                  fill: DL.ok
                })
              : null,
            h.svgText
              .attrs({
                x: (padL + Math.max(w99, w95, w50) + 7).toFixed(1),
                y: (y0 + rowH / 2 + 4).toFixed(1),
                fill: "#a1a1aa",
                "font-size": "10.5"
              })
              .children(`${row.p50} / ${row.p99} ms`)
          )
      })
    )
}

export interface CarouselAndChartsStoryArgs {
  readonly focusSection: SuiteSectionFocus
  readonly activeCardIndex: number
  readonly sidePaneOpen: boolean
  readonly chartMode: ChartMode
  readonly timeWindow: TimeWindow
  readonly exportFormat: ExportFormat
}

export const makeCarouselAndChartsStoryTarget = (
  fixed?: Partial<CarouselAndChartsStoryArgs>
): EffectStoryTarget<CarouselAndChartsStoryArgs> => ({
  kind: "component",
  component: CarouselAndCharts,
  propsFromArgs: (args) => ({
    focusSection: fixed?.focusSection ?? args.focusSection ?? "both",
    activeCardIndex: fixed?.activeCardIndex ?? args.activeCardIndex ?? 0,
    sidePaneOpen: fixed?.sidePaneOpen ?? args.sidePaneOpen ?? true,
    chartMode: fixed?.chartMode ?? args.chartMode ?? "line",
    timeWindow: fixed?.timeWindow ?? args.timeWindow ?? "24h",
    exportFormat: fixed?.exportFormat ?? args.exportFormat ?? "none"
  })
})
