import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  BentoCard,
  BentoFeedPreview,
  BentoGrid,
  BentoMetricSpark,
  Button,
  CopyButton,
  DATAFLOW_GRAPH_INITIAL_STATE,
  DataflowGraph,
  InlinePair,
  Input,
  InspectorCard,
  PirateFaceSimpleView,
  PirateFaceSwarmPyramid,
  projectSwarmPlanesToDataflowGraph,
  RingGlyph,
  SegmentedControl,
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  SplineGraphState,
  splineGraphInspectorRing,
  type BentoFeedItem,
  type DataflowRing,
  type PirateFaceGroup,
  type SplineGraphEdge,
  type SplineGraphNode,
  type SplineGraphRing,
  type UiSlot
} from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }
import swarmContent from "../content/swarm.json" with { type: "json" }

const SwarmGraphModeSchema = Schema.Literals(["planes", "dataflow", "pirateface"])

const SwarmCatalogCategorySchema = Schema.Literals(["all", "Reasoning", "Coding", "Adapters"])
type SwarmCatalogCategory = typeof SwarmCatalogCategorySchema.Type

const LiveMeshOverviewSnapshotSchema = Schema.Struct({
  onlineNodes: Schema.Number,
  hostedPylons: Schema.Number,
  seededModels: Schema.Number
})

export type SwarmCatalogEntry = (typeof swarmContent.catalog.entries)[number]

const BASELINE_PYRAMID = swarmContent.baselinePyramid as unknown as PirateFaceSimpleView

const PLANE_NODES: ReadonlyArray<SplineGraphNode> = swarmContent.planes.map((plane) => ({
  id: plane.id,
  label: plane.label,
  ring: plane.ring as SplineGraphRing,
  ...("group" in plane && typeof plane.group === "string" ? { group: plane.group } : {})
}))

const PLANE_EDGES: ReadonlyArray<SplineGraphEdge> = [
  { from: "hub", to: "plane-0" },
  { from: "hub", to: "plane-1" },
  { from: "hub", to: "plane-2" },
  { from: "hub", to: "plane-3" }
]

const PLANE_FEED_ITEMS: ReadonlyArray<BentoFeedItem> = swarmContent.planeFeedPreview.map((item) => ({
  label: item.label,
  detail: item.detail,
  meta: item.meta,
  ring:
    item.state === "working"
      ? { state: "working", size: 10, decorative: true }
      : item.state === "info"
        ? { state: "semantic", tone: "info", size: 10, decorative: true }
        : { state: "semantic", tone: "ok", size: 10, decorative: true }
}))

export const shortBtmh = (btmh: string): string =>
  btmh.length > 30 ? `${btmh.slice(0, 22)}...${btmh.slice(-6)}` : btmh

export const filterSwarmCatalogEntries = (
  entries: ReadonlyArray<SwarmCatalogEntry>,
  category: SwarmCatalogCategory,
  query: string
): ReadonlyArray<SwarmCatalogEntry> => {
  const normalized = query.trim().toLowerCase()
  return entries.filter((entry) => {
    if (category !== "all" && entry.category !== category) {
      return false
    }
    if (normalized.length === 0) return true
    return (
      entry.name.toLowerCase().includes(normalized) ||
      entry.category.toLowerCase().includes(normalized) ||
      entry.fileName.toLowerCase().includes(normalized) ||
      entry.quantLabel.toLowerCase().includes(normalized) ||
      entry.btmh.toLowerCase().includes(normalized) ||
      entry.summary.toLowerCase().includes(normalized)
    )
  })
}

const parseOverviewSnapshot = (
  payload: unknown
): typeof LiveMeshOverviewSnapshotSchema.Type | null => {
  if (typeof payload !== "object" || payload === null) return null
  const rec = payload as Record<string, unknown>
  const onlineNodes =
    typeof rec["onlineNodes"] === "number" && Number.isFinite(rec["onlineNodes"])
      ? Math.max(0, Math.floor(rec["onlineNodes"]))
      : null
  const hostedPylons =
    typeof rec["hostedPylons"] === "number" && Number.isFinite(rec["hostedPylons"])
      ? Math.max(0, Math.floor(rec["hostedPylons"]))
      : null
  const seededModels =
    typeof rec["seededModels"] === "number" && Number.isFinite(rec["seededModels"])
      ? Math.max(0, Math.floor(rec["seededModels"]))
      : null
  if (onlineNodes === null || hostedPylons === null || seededModels === null) {
    return null
  }
  return { onlineNodes, hostedPylons, seededModels }
}

const decodePyramidPayload = (payload: unknown): PirateFaceSimpleView | null => {
  const candidate =
    typeof payload === "object" && payload !== null && "view" in payload
      ? (payload as Record<string, unknown>)["view"]
      : payload
  const decoded = Schema.decodeUnknownOption(PirateFaceSimpleView)(candidate)
  return decoded._tag === "Some" ? decoded.value : null
}

const fetchMeshOverviewSnapshot = () =>
  Effect.tryPromise({
    try: async (signal) => {
      if (typeof fetch !== "function") return null
      const res = await fetch("/api/mesh/overview", {
        headers: { accept: "application/json" },
        signal
      })
      if (!res.ok) return null
      const body: unknown = await res.json()
      return parseOverviewSnapshot(body)
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))

const fetchPirateFacePyramid = () =>
  Effect.tryPromise({
    try: async (signal) => {
      if (typeof fetch !== "function") return null
      const res = await fetch("/api/mesh/pirateface/pyramid", {
        headers: { accept: "application/json" },
        signal
      })
      if (!res.ok) return null
      const body: unknown = await res.json()
      return decodePyramidPayload(body)
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))

const SeederEntryStatusSchema = Schema.Struct({
  listed: Schema.Boolean,
  seeders: Schema.Number
})
export type SeederEntryStatus = typeof SeederEntryStatusSchema.Type

export const parseSeederStatus = (payload: unknown): SeederEntryStatus | null => {
  if (typeof payload !== "object" || payload === null) return null
  const rec = payload as Record<string, unknown>
  if (rec["listed"] === false) {
    return { listed: false, seeders: 0 }
  }
  const explicitListed = typeof rec["listed"] === "boolean" ? rec["listed"] : null
  if (typeof rec["seeders"] === "number" && Number.isFinite(rec["seeders"])) {
    const seeders = Math.max(0, Math.floor(rec["seeders"]))
    return { listed: explicitListed ?? true, seeders }
  }
  const nested =
    (typeof rec["file"] === "object" && rec["file"] !== null
      ? (rec["file"] as Record<string, unknown>)
      : null) ??
    (Array.isArray(rec["rows"]) &&
    rec["rows"].length > 0 &&
    typeof rec["rows"][0] === "object" &&
    rec["rows"][0] !== null
      ? (rec["rows"][0] as Record<string, unknown>)
      : null)
  if (nested !== null) {
    if (nested["listed"] === false) {
      return { listed: false, seeders: 0 }
    }
    if (typeof nested["seeders"] === "number" && Number.isFinite(nested["seeders"])) {
      const seeders = Math.max(0, Math.floor(nested["seeders"]))
      const nestedListed = typeof nested["listed"] === "boolean" ? nested["listed"] : true
      return { listed: nestedListed, seeders }
    }
  }
  return null
}

const fetchCatalogSeeders = () =>
  Effect.forEach(
    swarmContent.catalog.entries,
    (entry) =>
      Effect.tryPromise({
        try: async (signal) => {
          if (typeof fetch !== "function") return [entry.id, null] as const
          const res = await fetch(
            `/api/mesh/pirateface/by-sha256?sha256=${encodeURIComponent(entry.sha256)}`,
            {
              headers: { accept: "application/json" },
              signal
            }
          )
          if (!res.ok) return [entry.id, null] as const
          const body: unknown = await res.json()
          return [entry.id, parseSeederStatus(body)] as const
        },
        catch: () => [entry.id, null] as const
      }).pipe(Effect.orElseSucceed(() => [entry.id, null] as const)),
    { concurrency: 3 }
  ).pipe(
    Effect.map((pairs) => {
      const counts: Record<string, SeederEntryStatus> = {}
      for (const [id, status] of pairs) {
        if (status !== null) counts[id] = status
      }
      return counts
    })
  )

const SwarmShowcaseModelSchema = Schema.Struct({
  graphMode: SwarmGraphModeSchema,
  graphState: SplineGraphState,
  hoveredPyramidGroupId: Schema.NullOr(Schema.String),
  selectedPyramidGroupId: Schema.NullOr(Schema.String),
  categoryFilter: SwarmCatalogCategorySchema,
  query: Schema.String,
  overviewLoaded: Schema.Boolean,
  overview: Schema.NullOr(LiveMeshOverviewSnapshotSchema),
  pyramidLoaded: Schema.Boolean,
  livePyramid: Schema.NullOr(PirateFaceSimpleView),
  seedersLoaded: Schema.Boolean,
  seederCounts: Schema.Record(Schema.String, SeederEntryStatusSchema)
})

const SwarmShowcaseMessage = UiSchema.TaggedEnum({
  Noop: {},
  SetGraphMode: { mode: SwarmGraphModeSchema },
  SetGraphState: { state: SplineGraphState },
  HoverPyramidGroup: { id: Schema.NullOr(Schema.String) },
  SelectPyramidGroup: { id: Schema.String },
  SetCategoryFilter: { category: SwarmCatalogCategorySchema },
  SetQuery: { query: Schema.String },
  ClearCatalogFilter: {},
  NavigateAction: { href: Schema.String },
  LoadedOverview: { overview: Schema.NullOr(LiveMeshOverviewSnapshotSchema) },
  LoadedPyramid: { pyramid: Schema.NullOr(PirateFaceSimpleView) },
  LoadedSeeders: { counts: Schema.Record(Schema.String, SeederEntryStatusSchema) }
})

const NavigateHrefCommand = Command.make(
  "swarm-showcase/NavigateHref",
  { args: { href: Schema.String }, mode: "switch" },
  ({ href }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") {
        window.location.assign(href)
      }
      return SwarmShowcaseMessage.Noop()
    })
)

export const formatCatalogSeederLabel = (status: SeederEntryStatus | undefined): string => {
  if (status === undefined) return swarmContent.catalog.verifiedFallback
  if (!status.listed) return "Unlisted"
  if (status.seeders <= 0) return "0 seeders"
  if (status.seeders === 1) return "1 seeder"
  return `${status.seeders.toLocaleString("en-US")} seeders`
}

const mapPyramidCategoryToFilter = (label: string): SwarmCatalogCategory | null => {
  if (label === "Reasoning") return "Reasoning"
  if (label === "Coding") return "Coding"
  if (label === "Surgical LoRAs") return "Adapters"
  return null
}

const buildPlaneInspector = (
  selectedId: string | null,
  overview: typeof LiveMeshOverviewSnapshotSchema.Type | null
) => {
  if (selectedId === null) return null
  const plane = swarmContent.planes.find((p) => p.id === selectedId)
  const node = PLANE_NODES.find((n) => n.id === selectedId)
  if (!plane || !node) return null

  const baseBullets = plane.inspector.bullets
  const bullets: readonly [string, string, string, string] =
    overview !== null && selectedId === "plane-3"
      ? [
          `${overview.onlineNodes} nodes online`,
          `${overview.hostedPylons} hosted Pylons`,
          "Under 5 ms preemption",
          "Credit payouts"
        ]
      : [
          baseBullets[0] ?? "",
          baseBullets[1] ?? "",
          baseBullets[2] ?? "",
          baseBullets[3] ?? ""
        ]

  return {
    node,
    name: plane.inspector.name,
    bullets,
    summary: plane.inspector.summary,
    actionLabel: plane.inspector.actionLabel,
    actionHref: plane.inspector.actionHref
  }
}

export const SwarmShowcasePage = Html.component({
  name: "SwarmShowcasePage",
  props: Schema.Struct({}),
  model: SwarmShowcaseModelSchema,
  message: SwarmShowcaseMessage
}).make({
  init: () => ({
    graphMode: "planes" as const,
    graphState: SPLINE_GRAPH_INITIAL_STATE,
    hoveredPyramidGroupId: null,
    selectedPyramidGroupId: null,
    categoryFilter: "all" as const,
    query: "",
    overviewLoaded: false,
    overview: null,
    pyramidLoaded: false,
    livePyramid: null,
    seedersLoaded: false,
    seederCounts: {}
  }),
  subscriptions: ({ model }) => {
    if (typeof window === "undefined") return []
    const subs: Array<Subscription.Subscription<typeof SwarmShowcaseMessage.Type>> = []
    if (!model.overviewLoaded) {
      subs.push(
        Subscription.make(
          "swarm-showcase/overview",
          Stream.fromEffect(fetchMeshOverviewSnapshot()).pipe(
            Stream.map((overview) => SwarmShowcaseMessage.LoadedOverview({ overview }))
          )
        )
      )
    }
    if (!model.pyramidLoaded) {
      subs.push(
        Subscription.make(
          "swarm-showcase/pyramid",
          Stream.fromEffect(fetchPirateFacePyramid()).pipe(
            Stream.map((pyramid) => SwarmShowcaseMessage.LoadedPyramid({ pyramid }))
          )
        )
      )
    }
    if (!model.seedersLoaded) {
      subs.push(
        Subscription.make(
          "swarm-showcase/catalog-seeders",
          Stream.fromEffect(fetchCatalogSeeders()).pipe(
            Stream.map((counts) => SwarmShowcaseMessage.LoadedSeeders({ counts }))
          )
        )
      )
    }
    return subs
  },
  update: {
    Noop: ($) => $.model,
    SetGraphMode: ($, { mode }) =>
      $.evolve({
        graphMode: mode,
        hoveredPyramidGroupId: null
      }),
    SetGraphState: ($, { state }) => $.evolve({ graphState: state }),
    HoverPyramidGroup: ($, { id }) => $.evolve({ hoveredPyramidGroupId: id }),
    SelectPyramidGroup: ($, { id }) =>
      $.evolve({
        selectedPyramidGroupId: $.model.selectedPyramidGroupId === id ? null : id
      }),
    SetCategoryFilter: ($, { category }) => $.evolve({ categoryFilter: category }),
    SetQuery: ($, { query }) => $.evolve({ query }),
    ClearCatalogFilter: ($) => $.evolve({ categoryFilter: "all" as const, query: "" }),
    NavigateAction: ($, { href }) => $.evolve({}).run(NavigateHrefCommand.make({ href })),
    LoadedOverview: ($, { overview }) => $.evolve({ overviewLoaded: true, overview }),
    LoadedPyramid: ($, { pyramid }) => $.evolve({ pyramidLoaded: true, livePyramid: pyramid }),
    LoadedSeeders: ($, { counts }) => $.evolve({ seedersLoaded: true, seederCounts: counts })
  },
  view: (h, model) => {
    const activePyramid = model.livePyramid ?? BASELINE_PYRAMID
    const isLive = model.overview !== null || model.livePyramid !== null
    const selectedPlane = buildPlaneInspector(model.graphState.selectedId, model.overview)
    const selectedPyramidGroup: PirateFaceGroup | null =
      model.selectedPyramidGroupId !== null
        ? (activePyramid.groups.find((g) => g.id === model.selectedPyramidGroupId) ?? null)
        : null
    const filteredCatalog = filterSwarmCatalogEntries(
      swarmContent.catalog.entries,
      model.categoryFilter,
      model.query
    )
    const isCompactViewport =
      typeof window !== "undefined" && Number.isFinite(window.innerWidth) && window.innerWidth < 720
    const bentoCards = swarmContent.bento.cards

    return h.div
      .class("oa-landing-page")
      .attrs({ "data-standalone": "true", "data-testid": "swarm-showcase-page" })
      .children(
        LandingHeader(h, {
          brandName: landerContent.brandName,
          navLinks: landerContent.navLinks,
          navAriaLabel: landerContent.navAriaLabel,
          loginLabel: landerContent.loginLabel,
          loginHref: landerContent.loginHref,
          currentPath: "/swarm"
        }),
        h.main.class("oa-dl-main").children(
          h.div.class("oa-landing-container").children(
            h.section.class("oa-dl-hero").children(
              h.h1.class("oa-dl-title").children(swarmContent.title),
              h.p.class("oa-models-subtitle").children(swarmContent.subtitle),
              h.div.class("oa-models-actions").children(
                h.a
                  .class("oa-landing-btn-primary")
                  .attrs({
                    href: swarmContent.primaryCta.href,
                    "data-testid": "swarm-cta-earn"
                  })
                  .children(swarmContent.primaryCta.label),
                h.a
                  .class("oa-landing-btn-secondary")
                  .attrs({
                    href: swarmContent.secondaryCta.href,
                    "data-testid": "swarm-cta-playground"
                  })
                  .children(swarmContent.secondaryCta.label),
                h.a
                  .class("oa-landing-btn-secondary")
                  .attrs({
                    href: swarmContent.downloadCta.href,
                    "data-testid": "swarm-cta-download"
                  })
                  .children(swarmContent.downloadCta.label)
              ),
              h.div
                .class("flex flex-wrap items-center gap-x-6 gap-y-2 mt-6")
                .attrs({ "data-testid": "swarm-summary-strip" })
                .children(
                  InlinePair(h, {
                    primary: "4 planes",
                    muted:
                      model.overview !== null
                        ? `${model.overview.onlineNodes} online`
                        : "Local to Pylons"
                  }),
                  InlinePair(h, {
                    primary: `${activePyramid.totals.models} weights`,
                    muted: "BEP 52 Merkle"
                  }),
                  InlinePair(h, {
                    primary: "Credits",
                    muted: "NIP-XP rewards"
                  })
                )
            ),
            h.section
              .class("pb-12")
              .attrs({ "data-testid": "swarm-graph-stage" })
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-3 mb-4").children(
                  SegmentedControl(h, {
                    key: "swarm-graph-mode",
                    value: model.graphMode,
                    ariaLabel: swarmContent.stage.modeAriaLabel,
                    size: "sm",
                    pill: true,
                    testId: "swarm-graph-toggle",
                    options: swarmContent.stage.modes,
                    onChange: (value) =>
                      value === "planes" || value === "dataflow" || value === "pirateface"
                        ? SwarmShowcaseMessage.SetGraphMode({ mode: value })
                        : undefined
                  }),
                  h.div
                    .class("inline-flex items-center gap-2 text-[12px] text-[var(--oa-ink-muted)]")
                    .attrs({ "data-testid": "swarm-telemetry-status" })
                    .children(
                      RingGlyph(h, {
                        state: isLive ? "semantic" : "idle",
                        tone: "ok",
                        size: 10,
                        decorative: true
                      }),
                      h.span(isLive ? swarmContent.stage.liveLabel : swarmContent.stage.baselineLabel)
                    )
                ),
                h.div
                  .class(
                    "rounded-[12px] border border-[var(--oa-hairline)] bg-[var(--oa-surface-0)] overflow-hidden"
                  )
                  .children(
                    model.graphMode === "planes"
                      ? h.div
                          .class("h-[440px] w-full")
                          .attrs({ "data-testid": "swarm-planes-graph-wrap" })
                          .children(
                            SplineGraph(h, {
                              label: swarmContent.stage.planesAriaLabel,
                              nodes: PLANE_NODES,
                              edges: PLANE_EDGES,
                              rootId: "hub",
                              layout: "radial",
                              compact: isCompactViewport,
                              fitWidth: isCompactViewport ? 336 : undefined,
                              state: model.graphState,
                              onState: (state) => SwarmShowcaseMessage.SetGraphState({ state }),
                              testId: "swarm-planes-graph",
                              inspector:
                                selectedPlane !== null
                                  ? InspectorCard(h, {
                                      name: selectedPlane.name,
                                      ring: splineGraphInspectorRing(selectedPlane.node),
                                      bullets: selectedPlane.bullets,
                                      summary: selectedPlane.summary,
                                      action: {
                                        label: selectedPlane.actionLabel,
                                        onPress: SwarmShowcaseMessage.NavigateAction({
                                          href: selectedPlane.actionHref
                                        }),
                                        testId: "swarm-plane-inspector-action"
                                      },
                                      testId: "swarm-plane-inspector"
                                    })
                                  : undefined
                            })
                          )
                      : model.graphMode === "dataflow"
                        ? h.div
                            .class("p-4")
                            .attrs({ "data-testid": "swarm-dataflow-graph-wrap" })
                            .children(
                              DataflowGraph(h, {
                                label: swarmContent.stage.planesAriaLabel,
                                spec: projectSwarmPlanesToDataflowGraph({
                                  planes: swarmContent.planes.map((plane) => ({
                                    id: plane.id,
                                    label: plane.label,
                                    ring: plane.ring as DataflowRing
                                  })),
                                  isLive,
                                  onlineNodes: model.overview?.onlineNodes,
                                  seededModels: model.overview?.seededModels
                                }),
                                compact: isCompactViewport,
                                fitWidth: isCompactViewport ? 336 : undefined,
                                state: {
                                  ...DATAFLOW_GRAPH_INITIAL_STATE,
                                  selectedId: model.graphState.selectedId,
                                  focusedId: model.graphState.focusedId,
                                  view: model.graphState.view,
                                  query: model.graphState.query
                                },
                                onState: (next) =>
                                  SwarmShowcaseMessage.SetGraphState({
                                    state: {
                                      selectedId: next.selectedId,
                                      focusedId: next.focusedId,
                                      view: next.view,
                                      query: next.query
                                    }
                                  }),
                                testId: "swarm-dataflow-graph",
                                inspector:
                                  selectedPlane !== null
                                    ? InspectorCard(h, {
                                        name: selectedPlane.name,
                                        ring: splineGraphInspectorRing(selectedPlane.node),
                                        bullets: selectedPlane.bullets,
                                        summary: selectedPlane.summary,
                                        action: {
                                          label: selectedPlane.actionLabel,
                                          onPress: SwarmShowcaseMessage.NavigateAction({
                                            href: selectedPlane.actionHref
                                          }),
                                          testId: "swarm-plane-inspector-action"
                                        },
                                        testId: "swarm-plane-inspector"
                                      })
                                    : undefined
                              })
                            )
                      : h.div
                          .class("p-4")
                          .attrs({ "data-testid": "swarm-pirateface-graph-wrap" })
                          .children(
                            PirateFaceSwarmPyramid(h, {
                              view: activePyramid,
                              width: 920,
                              height: 460,
                              fontSize: 12,
                              hoverFade: 0.15,
                              nodeStyle: "ring",
                              bandBar: true,
                              locked: true,
                              showLegend: true,
                              hoveredId: model.hoveredPyramidGroupId,
                              selectedId: model.selectedPyramidGroupId,
                              onHover: (id) => SwarmShowcaseMessage.HoverPyramidGroup({ id }),
                              onGroupClick: (group) =>
                                SwarmShowcaseMessage.SelectPyramidGroup({ id: group.id }),
                              testId: "swarm-pirateface-pyramid"
                            }),
                            selectedPyramidGroup !== null
                              ? h.div
                                  .class(
                                    "mt-3 pt-3 border-t border-[var(--oa-hairline-subtle)] flex flex-wrap items-center justify-between gap-3"
                                  )
                                  .attrs({ "data-testid": "swarm-pyramid-selection" })
                                  .children(
                                    InlinePair(h, {
                                      primary: selectedPyramidGroup.label,
                                      muted:
                                        selectedPyramidGroup.details?.lines?.[0] ??
                                        selectedPyramidGroup.kind
                                    }),
                                    (() => {
                                      const mapped = mapPyramidCategoryToFilter(
                                        selectedPyramidGroup.label
                                      )
                                      return mapped !== null
                                        ? Button(h, {
                                            size: "sm",
                                            variant: "outline",
                                            color: "secondary",
                                            onClick: SwarmShowcaseMessage.SetCategoryFilter({
                                              category: mapped
                                            }),
                                            attrs: {
                                              "data-testid": "swarm-pyramid-filter-btn"
                                            },
                                            children: "Filter catalog"
                                          })
                                        : null
                                    })()
                                  )
                              : null
                          )
                  )
              ),
            h.div.class("oa-models-section").children(
              BentoGrid(h, {
                preset: "two-row-asymmetric",
                gap: "tight",
                maxWidth: "full",
                eyebrow: swarmContent.bento.eyebrow,
                heading: swarmContent.bento.heading,
                testId: "swarm-bento-grid",
                children: [
                  BentoCard(h, {
                    key: "bento-planes",
                    colSpan: 4,
                    corners: "tl",
                    ring: { state: "working", size: 10, label: "Active" },
                    eyebrow: bentoCards.planes.eyebrow,
                    title: bentoCards.planes.title,
                    metric: {
                      value: bentoCards.planes.metricValue,
                      delta: bentoCards.planes.metricDelta,
                      tone: "ok"
                    },
                    summary: bentoCards.planes.summary,
                    action: {
                      label: bentoCards.planes.actionLabel,
                      href: bentoCards.planes.actionHref,
                      testId: "swarm-bento-planes-cta"
                    },
                    media: BentoFeedPreview(h, {
                      items: PLANE_FEED_ITEMS,
                      testId: "swarm-bento-planes-feed"
                    }),
                    testId: "swarm-bento-planes"
                  }),
                  BentoCard(h, {
                    key: "bento-bep52",
                    colSpan: 2,
                    corners: "tr",
                    ring: { state: "semantic", tone: "ok", size: 10, label: "Verified" },
                    eyebrow: bentoCards.bep52.eyebrow,
                    title: bentoCards.bep52.title,
                    metric: {
                      value: bentoCards.bep52.metricValue,
                      delta: bentoCards.bep52.metricDelta,
                      tone: "info"
                    },
                    summary: bentoCards.bep52.summary,
                    action: {
                      label: bentoCards.bep52.actionLabel,
                      href: bentoCards.bep52.actionHref,
                      testId: "swarm-bento-bep52-cta"
                    },
                    testId: "swarm-bento-bep52"
                  }),
                  BentoCard(h, {
                    key: "bento-earn",
                    colSpan: 2,
                    corners: "bl",
                    ring: { state: "semantic", tone: "ok", size: 10, label: "Ready" },
                    eyebrow: bentoCards.earn.eyebrow,
                    title: bentoCards.earn.title,
                    metric: {
                      value: bentoCards.earn.metricValue,
                      delta: bentoCards.earn.metricDelta,
                      tone: "ok"
                    },
                    summary: bentoCards.earn.summary,
                    action: {
                      label: bentoCards.earn.actionLabel,
                      href: bentoCards.earn.actionHref,
                      testId: "swarm-bento-earn-cta"
                    },
                    testId: "swarm-bento-earn"
                  }),
                  BentoCard(h, {
                    key: "bento-forge",
                    colSpan: 4,
                    corners: "br",
                    ring: { state: "semantic", tone: "info", size: 10, label: "Adapters" },
                    eyebrow: bentoCards.forge.eyebrow,
                    title: bentoCards.forge.title,
                    metric: {
                      value: bentoCards.forge.metricValue,
                      delta: bentoCards.forge.metricDelta,
                      tone: "info"
                    },
                    summary: bentoCards.forge.summary,
                    action: {
                      label: bentoCards.forge.actionLabel,
                      href: bentoCards.forge.actionHref,
                      testId: "swarm-bento-forge-cta"
                    },
                    media: BentoMetricSpark(h, {
                      points: [28, 42, 51, 64, 72, 86, 94],
                      kind: "line",
                      tone: "ok",
                      labels: ["L11", "L15", "L19", "L24"],
                      testId: "swarm-bento-forge-spark"
                    }),
                    testId: "swarm-bento-forge"
                  })
                ]
              }) as unknown as UiSlot<typeof SwarmShowcaseMessage.Type, never>
            ),
            h.section
              .class("oa-models-section")
              .attrs({ id: "swarm-catalog", "data-testid": "swarm-catalog-section" })
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-4 mb-6").children(
                  h.h2
                    .class("oa-models-section-heading m-0")
                    .children(swarmContent.catalog.heading),
                  h.div.class("flex flex-wrap items-center gap-3").children(
                    SegmentedControl(h, {
                      key: "swarm-catalog-category",
                      value: model.categoryFilter,
                      ariaLabel: "Filter by category",
                      size: "sm",
                      pill: true,
                      testId: "swarm-catalog-category",
                      options: swarmContent.catalog.categories,
                      onChange: (value) =>
                        value === "all" ||
                        value === "Reasoning" ||
                        value === "Coding" ||
                        value === "Adapters"
                          ? SwarmShowcaseMessage.SetCategoryFilter({ category: value })
                          : undefined
                    }),
                    h.div.class("w-[220px] max-w-full").children(
                      Input(h, {
                        value: model.query,
                        placeholder: swarmContent.catalog.searchPlaceholder,
                        size: "sm",
                        onInput: (query) => SwarmShowcaseMessage.SetQuery({ query }),
                        attrs: {
                          "aria-label": swarmContent.catalog.searchPlaceholder,
                          "data-testid": "swarm-catalog-search"
                        }
                      })
                    )
                  )
                ),
                filteredCatalog.length === 0
                  ? h.div
                      .class(
                        "py-12 flex flex-col items-center justify-center gap-3 border-t border-[var(--oa-hairline-subtle)]"
                      )
                      .attrs({ "data-testid": "swarm-catalog-empty" })
                      .children(
                        RingGlyph(h, { state: "idle", size: 14, decorative: true }),
                        h.p
                          .class("m-0 text-[13px] text-[var(--oa-ink-muted)]")
                          .children(swarmContent.catalog.emptyMessage),
                        Button(h, {
                          size: "sm",
                          variant: "outline",
                          color: "secondary",
                          onClick: SwarmShowcaseMessage.ClearCatalogFilter(),
                          attrs: { "data-testid": "swarm-catalog-clear-btn" },
                          children: swarmContent.catalog.clearFilterLabel
                        })
                      )
                  : h.div.class("oa-models-list").children(
                      ...filteredCatalog.map((entry) => {
                        const liveCount = model.seederCounts[entry.id]
                        return h.article
                          .key(entry.id)
                          .class("oa-models-row")
                          .attrs({ "data-testid": `swarm-catalog-row-${entry.id}` })
                          .children(
                            h.div.class("oa-models-row-lead").children(
                              h.div.class("oa-models-row-head").children(
                                h.a
                                  .class("oa-models-row-name no-underline hover:underline")
                                  .attrs({
                                    href: entry.modelHref,
                                    "data-testid": `swarm-catalog-model-${entry.id}`
                                  })
                                  .children(entry.name),
                                h.span
                                  .class("oa-models-row-cat")
                                  .children(`${entry.category} · ${entry.quantLabel}`)
                              ),
                              h.p.class("oa-models-row-desc").children(entry.summary),
                              h.div
                                .class("oa-models-row-id flex flex-wrap items-center gap-2")
                                .children(
                                  h.code
                                    .class("oa-models-code-pill")
                                    .attrs({
                                      title: entry.btmh,
                                      "data-testid": `swarm-btmh-${entry.id}`
                                    })
                                    .children(shortBtmh(entry.btmh)),
                                  CopyButton(h, {
                                    key: `swarm-copy-${entry.id}`,
                                    props: {
                                      copyValue: entry.btmh,
                                      label: swarmContent.catalog.copyLabel,
                                      copiedLabel: swarmContent.catalog.copiedLabel,
                                      size: "sm",
                                      variant: "outline",
                                      ariaLabel: `Copy ${entry.name} BEP 52 root`,
                                      testId: `swarm-copy-btmh-${entry.id}`
                                    }
                                  })
                                )
                            ),
                            h.div.class("oa-models-row-meta").children(
                              h.dl.class("oa-models-stats").children(
                                h.div.key("size").class("oa-models-stat").children(
                                  h.dt.class("oa-models-stat-label").children("Size"),
                                  h.dd.class("oa-models-stat-value").children(entry.sizeLabel)
                                ),
                                h.div.key("status").class("oa-models-stat").children(
                                  h.dt.class("oa-models-stat-label").children("Swarm"),
                                  h.dd
                                    .class("oa-models-stat-value inline-flex items-center gap-1.5")
                                    .attrs({ "data-testid": `swarm-seeders-${entry.id}` })
                                    .children(
                                      RingGlyph(h, {
                                        state:
                                          liveCount !== undefined &&
                                          liveCount.listed &&
                                          liveCount.seeders > 0
                                            ? "semantic"
                                            : "idle",
                                        tone: "ok",
                                        size: 10,
                                        decorative: true
                                      }),
                                      h.span(formatCatalogSeederLabel(liveCount))
                                    )
                                ),
                                h.div.key("artifact").class("oa-models-stat").children(
                                  h.dt.class("oa-models-stat-label").children("Format"),
                                  h.dd.class("oa-models-stat-value").children("BEP 52 v2")
                                )
                              ),
                              h.div.class("flex flex-wrap items-center gap-2").children(
                                h.a
                                  .class("oa-landing-btn-secondary")
                                  .attrs({
                                    href: entry.playgroundHref,
                                    "aria-label":
                                      "primaryActionLabel" in entry &&
                                      typeof entry.primaryActionLabel === "string"
                                        ? `${entry.primaryActionLabel}: ${entry.name}`
                                        : `Try ${entry.name} in Playground`,
                                    "data-testid": `swarm-try-playground-${entry.id}`
                                  })
                                  .children(
                                    "primaryActionLabel" in entry &&
                                      typeof entry.primaryActionLabel === "string"
                                      ? entry.primaryActionLabel
                                      : swarmContent.catalog.tryPlaygroundLabel
                                  ),
                                h.a
                                  .class("oa-landing-btn-secondary")
                                  .attrs({
                                    href: entry.seedHref,
                                    "data-native-nav": "true",
                                    "aria-label": `Seed ${entry.name} in Desktop`,
                                    "data-testid": `swarm-seed-desktop-${entry.id}`
                                  })
                                  .children(swarmContent.catalog.seedDesktopLabel)
                              )
                            )
                          )
                      })
                    )
              )
          )
        ),
        LandingFooter(h, {
          brandName: landerContent.brandName,
          footerMission: landerContent.footerMission,
          footerBottomNote: landerContent.footerBottomNote,
          footerColumns: landerContent.footerColumns,
          footerCopy: landerContent.footerCopy,
          footerLinks: landerContent.footerLinks,
          footerAriaLabel: landerContent.footerAriaLabel,
          currentPath: "/swarm"
        })
      )
  }
})
