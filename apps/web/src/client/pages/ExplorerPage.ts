/**
 * Public `/explorer*` Transaction Explorer Live Surface (`#15024` `EX-07`, `#15126` `M5`).
 *
 * Combines Darklit v2 (`--oa-void`, `Psionic Sans` `tabular-nums`,
 * `Psionic Mono` copyable IDs, `RingGlyph`, `BentoGrid`, `RowList`, `RedactedText`)
 * with Coalesce SSR/SPA `ExplorerPage`, Tier-1 WebGPU `<GpuCanvas>` topology,
 * Unit-ported 2D MIMO `DataflowGraph` (`openagents.dataflow-graph.v1`), and
 * radial `SplineGraph`, backed by `/api/v1/explorer/*` REST + SSE updates.
 */
import {
  readEmbeddedCoalescePage
} from "@openagentsinc/coalesce"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  EXPLORER_DISCLOSURE_LEVELS,
  EXPLORER_RAILS,
  EXPLORER_TX_FAMILIES,
  ExplorerActorSummarySchema,
  ExplorerArtifactSummarySchema,
  ExplorerRollupBucketSchema,
  ExplorerStatsSnapshotSchema,
  ExplorerTransactionLegSchema,
  ExplorerTransactionV1Schema,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerRail,
  type ExplorerRollupBucket,
  type ExplorerStatsSnapshot,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerTxFamily
} from "@openagentsinc/shared/explorer.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  Advanced,
  Button,
  EmptyMessage,
  ExplorerActorSurface,
  ExplorerArtifactSurface,
  ExplorerOverviewSurface,
  ExplorerTxDetailSurface,
  GpuCanvas,
  InlinePair,
  Input,
  InspectorCard,
  RingGlyph,
  Row,
  RowList,
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraphState,
  TextLink,
  ThemeSwitcher,
  UiColorThemeId,
  WordSwitcher,
  applyColorTheme,
  type CoaxWgslArtifact,
  type DataflowGraphState,
  type ExplorerDetailViewMode,
  type ExplorerFamilyTab,
  type ExplorerViewMode
} from "@openagentsinc/ui"
import { Effect, Option, Queue, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"

// ---------------------------------------------------------------------------
// State & Wire Decoding Schemas
// ---------------------------------------------------------------------------

const DataflowGraphStateSchema = Schema.Struct({
  view: Schema.Literals(["graph", "list"]),
  selectedId: Schema.NullOr(Schema.String),
  focusedId: Schema.NullOr(Schema.String)
})

const INITIAL_DATAFLOW_STATE: DataflowGraphState = {
  view: "graph",
  selectedId: null,
  focusedId: null
}

const ExplorerViewModeSchema = Schema.Literals(["dataflow", "topology", "list"])
const ExplorerDetailViewModeSchema = Schema.Literals(["dataflow", "list"])
const ExplorerFamilyTabSchema = Schema.Literals([
  "all",
  "wallet_p2p",
  "sovereign_commerce",
  "earn_lanes",
  "modular_royalties",
  "cloud_credits"
])

const ExplorerTransactionsPageSchema = Schema.Struct({
  items: Schema.Array(ExplorerTransactionV1Schema),
  rollups: Schema.optional(Schema.Array(ExplorerRollupBucketSchema)),
  nextCursor: Schema.NullOr(Schema.String)
})

const ExplorerRollupsResponseSchema = Schema.Struct({
  items: Schema.Array(ExplorerRollupBucketSchema)
})

const ExplorerActorDetailResponseSchema = Schema.Struct({
  actor: ExplorerActorSummarySchema,
  recentTransactions: Schema.optional(Schema.Array(ExplorerTransactionV1Schema)),
  recentLegs: Schema.Array(ExplorerTransactionLegSchema)
})

export interface ExplorerOverviewSeed {
  readonly stats?: ExplorerStatsSnapshot | undefined
  readonly transactions: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups?: ReadonlyArray<ExplorerRollupBucket> | undefined
  readonly actors?: ReadonlyArray<ExplorerActorSummary> | undefined
  readonly nextCursor?: string | null | undefined
}

const CANONICAL_ACTOR_NAMES: Readonly<Record<string, string>> = (() => {
  const map: Record<string, string> = {}
  for (const agent of CANONICAL_SOVEREIGN_AGENTS) {
    map[agent.actorKey] = agent.displayName
    map[agent.npub] = agent.displayName
    map[agent.slug] = agent.displayName
  }
  return map
})()

const parseFamilyTab = (raw: string | undefined): ExplorerFamilyTab => {
  if (!raw) return "all"
  const trimmed = raw.trim()
  if ((EXPLORER_TX_FAMILIES as ReadonlyArray<string>).includes(trimmed)) {
    return trimmed as ExplorerTxFamily
  }
  return "all"
}

const parseRailFilter = (raw: string | undefined): ExplorerRail | null => {
  if (!raw) return null
  const trimmed = raw.trim()
  if ((EXPLORER_RAILS as ReadonlyArray<string>).includes(trimmed)) {
    return trimmed as ExplorerRail
  }
  return null
}

// ---------------------------------------------------------------------------
// Browser Fetch & Live SSE Helpers
// ---------------------------------------------------------------------------

interface OverviewFetchPayload {
  readonly stats: ExplorerStatsSnapshot | null
  readonly transactions: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups: ReadonlyArray<ExplorerRollupBucket>
  readonly nextCursor: string | null
}

const getExplorerJson = <A>(
  url: string,
  schema: Schema.Decoder<A, never>
): Effect.Effect<A | null> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const res = yield* client.execute(
      HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson)
    )
    if (res.status < 200 || res.status >= 300) return null
    const body: unknown = yield* res.json
    const decoded = Schema.decodeUnknownOption(schema)(body)
    return decoded._tag === "Some" ? decoded.value : null
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.orElseSucceed(() => null)
  )

const fetchExplorerOverview = (opts: {
  readonly family: ExplorerFamilyTab
  readonly rail: ExplorerRail | null
  readonly includeUnconfirmed: boolean
}): Effect.Effect<OverviewFetchPayload | null> =>
  Effect.gen(function* () {
    const txParams = new URLSearchParams({ limit: "50", includeRollups: "1" })
    const rollupParams = new URLSearchParams()
    if (opts.family !== "all") {
      txParams.set("family", opts.family)
      rollupParams.set("family", opts.family)
    }
    if (opts.rail !== null) {
      txParams.set("rail", opts.rail)
      rollupParams.set("rail", opts.rail)
    }
    if (opts.includeUnconfirmed) {
      txParams.set("includeUnconfirmed", "1")
    }
    const rollupQs = rollupParams.toString()
    const [stats, txPage, rollupsRes] = yield* Effect.all(
      [
        getExplorerJson("/api/v1/explorer/stats", ExplorerStatsSnapshotSchema),
        getExplorerJson(
          `/api/v1/explorer/transactions?${txParams.toString()}`,
          ExplorerTransactionsPageSchema
        ),
        getExplorerJson(
          `/api/v1/explorer/rollups${rollupQs ? `?${rollupQs}` : ""}`,
          ExplorerRollupsResponseSchema
        )
      ],
      { concurrency: 3 }
    )
    if (txPage === null) return null
    const rollups =
      rollupsRes !== null && rollupsRes.items.length > 0
        ? rollupsRes.items
        : (txPage.rollups ?? [])
    return {
      stats,
      transactions: txPage.items,
      rollups,
      nextCursor: txPage.nextCursor
    }
  })

const fetchMoreExplorerTransactions = (opts: {
  readonly cursor: string
  readonly family: ExplorerFamilyTab
  readonly rail: ExplorerRail | null
  readonly includeUnconfirmed: boolean
}): Effect.Effect<{
  readonly items: ReadonlyArray<ExplorerTransactionV1>
  readonly nextCursor: string | null
} | null> =>
  Effect.gen(function* () {
    const params = new URLSearchParams({
      limit: "50",
      cursor: opts.cursor
    })
    if (opts.family !== "all") params.set("family", opts.family)
    if (opts.rail !== null) params.set("rail", opts.rail)
    if (opts.includeUnconfirmed) params.set("includeUnconfirmed", "1")
    const page = yield* getExplorerJson(
      `/api/v1/explorer/transactions?${params.toString()}`,
      ExplorerTransactionsPageSchema
    )
    if (page === null) return null
    return {
      items: page.items,
      nextCursor: page.nextCursor
    }
  })

// ---------------------------------------------------------------------------
// 1. `/explorer` Overview Page
// ---------------------------------------------------------------------------

const ExplorerOverviewModel = Schema.Struct({
  viewMode: ExplorerViewModeSchema,
  family: ExplorerFamilyTabSchema,
  rail: Schema.NullOr(Schema.Literals(EXPLORER_RAILS)),
  includeUnconfirmed: Schema.Boolean,
  searchQuery: Schema.String,
  loading: Schema.Boolean,
  loadingMore: Schema.Boolean,
  pendingCursor: Schema.NullOr(Schema.String),
  nextCursor: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  stats: Schema.NullOr(ExplorerStatsSnapshotSchema),
  transactions: Schema.Array(ExplorerTransactionV1Schema),
  rollups: Schema.Array(ExplorerRollupBucketSchema),
  actors: Schema.Array(ExplorerActorSummarySchema),
  dataflowState: DataflowGraphStateSchema,
  topologyState: SplineGraphState,
  inspectorAdvancedOpen: Schema.Boolean
})

const ExplorerOverviewMsg = UiSchema.TaggedEnum({
  SetViewMode: { mode: ExplorerViewModeSchema },
  SetFamily: { family: ExplorerFamilyTabSchema },
  SetSearchQuery: { query: Schema.String },
  SetDataflowState: { state: DataflowGraphStateSchema },
  SetTopologyState: { state: SplineGraphState },
  SetInspectorAdvancedOpen: { open: Schema.Boolean },
  RequestLoadMore: {},
  ReceivedOverview: {
    stats: Schema.NullOr(ExplorerStatsSnapshotSchema),
    transactions: Schema.Array(ExplorerTransactionV1Schema),
    rollups: Schema.Array(ExplorerRollupBucketSchema),
    nextCursor: Schema.NullOr(Schema.String)
  },
  ReceivedMoreTransactions: {
    items: Schema.Array(ExplorerTransactionV1Schema),
    nextCursor: Schema.NullOr(Schema.String)
  },
  FailedOverview: { message: Schema.String },
  StreamTxSettled: { tx: ExplorerTransactionV1Schema },
  StreamRollupClosed: { bucket: ExplorerRollupBucketSchema }
})
type ExplorerOverviewMsg = typeof ExplorerOverviewMsg.Type

const subscribeExplorerSse = (): Subscription.Subscription<ExplorerOverviewMsg> =>
  Subscription.make(
    "explorer-page/sse",
    Stream.callback<ExplorerOverviewMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof EventSource === "undefined") {
            return () => {}
          }
          const es = new EventSource("/api/v1/explorer/stream")
          const onTxSettled = (ev: MessageEvent) => {
            try {
              const parsed = JSON.parse(String(ev.data)) as { tx?: unknown }
              const txCandidate =
                parsed && typeof parsed === "object" && "tx" in parsed ? parsed.tx : parsed
              const decoded = Schema.decodeUnknownOption(ExplorerTransactionV1Schema)(txCandidate)
              if (
                decoded._tag === "Some" &&
                decoded.value.isPublicRowVisible &&
                decoded.value.disclosureLevel !== "L3_aggregate_only"
              ) {
                Queue.offerUnsafe(queue, ExplorerOverviewMsg.StreamTxSettled({ tx: decoded.value }))
              }
            } catch (err) {
              recordNonFatalError("web/explorer-page", err, "parse explorer.tx.settled SSE frame")
            }
          }
          const onRollupClosed = (ev: MessageEvent) => {
            try {
              const parsed = JSON.parse(String(ev.data)) as { bucket?: unknown }
              const bucketCandidate =
                parsed && typeof parsed === "object" && "bucket" in parsed ? parsed.bucket : parsed
              const decoded = Schema.decodeUnknownOption(ExplorerRollupBucketSchema)(bucketCandidate)
              if (decoded._tag === "Some" && decoded.value.isPrivateRollupPublished) {
                Queue.offerUnsafe(
                  queue,
                  ExplorerOverviewMsg.StreamRollupClosed({ bucket: decoded.value })
                )
              }
            } catch (err) {
              recordNonFatalError(
                "web/explorer-page",
                err,
                "parse explorer.rollup.closed SSE frame"
              )
            }
          }
          es.addEventListener("explorer.tx.settled", onTxSettled as EventListener)
          es.addEventListener("explorer.rollup.closed", onRollupClosed as EventListener)
          return () => {
            es.removeEventListener("explorer.tx.settled", onTxSettled as EventListener)
            es.removeEventListener("explorer.rollup.closed", onRollupClosed as EventListener)
            es.close()
          }
        }),
        (close) => Effect.sync(close)
      )
    )
  )

const ExplorerOverviewSeedSchema = Schema.Struct({
  stats: Schema.optional(ExplorerStatsSnapshotSchema),
  transactions: Schema.Array(ExplorerTransactionV1Schema),
  rollups: Schema.optional(Schema.Array(ExplorerRollupBucketSchema)),
  actors: Schema.optional(Schema.Array(ExplorerActorSummarySchema)),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String))
})

export const ExplorerOverviewPage = Html.component({
  name: "ExplorerOverviewPage",
  props: Schema.Struct({
    initialQuery: Schema.optional(Schema.String),
    initialFamily: Schema.optional(Schema.String),
    initialRail: Schema.optional(Schema.String),
    initialUnconfirmed: Schema.optional(Schema.String),
    seed: Schema.optional(ExplorerOverviewSeedSchema),
    disableLiveFetch: Schema.optional(Schema.Boolean)
  }),
  model: ExplorerOverviewModel,
  message: ExplorerOverviewMsg
}).make({
  init: ({ props }) => {
    const seeded = props.seed
    return {
      viewMode: "dataflow" as const,
      family: parseFamilyTab(props.initialFamily),
      rail: parseRailFilter(props.initialRail),
      includeUnconfirmed: props.initialUnconfirmed === "1" || props.initialUnconfirmed === "true",
      searchQuery: props.initialQuery?.trim() ?? "",
      loading: seeded === undefined,
      loadingMore: false,
      pendingCursor: null,
      nextCursor: seeded?.nextCursor ?? null,
      error: null,
      stats: seeded?.stats ?? null,
      transactions: seeded ? [...seeded.transactions] : [],
      rollups: seeded?.rollups ? [...seeded.rollups] : [],
      actors: seeded?.actors ? [...seeded.actors] : [],
      dataflowState: INITIAL_DATAFLOW_STATE,
      topologyState: SPLINE_GRAPH_INITIAL_STATE,
      inspectorAdvancedOpen: false
    }
  },

  subscriptions: ({ props, model }) => {
    if (typeof window === "undefined" || props.disableLiveFetch === true) return []
    const subs: Array<Subscription.Subscription<ExplorerOverviewMsg>> = [
      Subscription.make(
        `explorer-page/overview:${model.family}:${model.rail ?? "all"}:${model.includeUnconfirmed ? "1" : "0"}`,
        Stream.fromEffect(
          fetchExplorerOverview({
            family: model.family,
            rail: model.rail,
            includeUnconfirmed: model.includeUnconfirmed
          })
        ).pipe(
          Stream.map((payload) =>
            payload !== null
              ? ExplorerOverviewMsg.ReceivedOverview({
                  stats: payload.stats,
                  transactions: [...payload.transactions],
                  rollups: [...payload.rollups],
                  nextCursor: payload.nextCursor
                })
              : ExplorerOverviewMsg.FailedOverview({ message: "Explorer ledger unavailable." })
          )
        )
      ),
      subscribeExplorerSse()
    ]
    if (model.pendingCursor !== null) {
      const cursor = model.pendingCursor
      subs.push(
        Subscription.make(
          `explorer-page/more:${cursor}`,
          Stream.fromEffect(
            fetchMoreExplorerTransactions({
              cursor,
              family: model.family,
              rail: model.rail,
              includeUnconfirmed: model.includeUnconfirmed
            })
          ).pipe(
            Stream.map((res) =>
              res !== null
                ? ExplorerOverviewMsg.ReceivedMoreTransactions({
                    items: [...res.items],
                    nextCursor: res.nextCursor
                  })
                : ExplorerOverviewMsg.ReceivedMoreTransactions({
                    items: [],
                    nextCursor: null
                  })
            )
          )
        )
      )
    }
    return subs
  },

  update: {
    SetViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),
    SetFamily: ($, { family }) =>
      $.evolve({
        family,
        pendingCursor: null,
        inspectorAdvancedOpen: false
      }),
    SetSearchQuery: ($, { query }) => $.evolve({ searchQuery: query }),
    SetDataflowState: ($, { state }) =>
      $.evolve({
        dataflowState: state,
        inspectorAdvancedOpen:
          state.selectedId === $.model.dataflowState.selectedId
            ? $.model.inspectorAdvancedOpen
            : false
      }),
    SetTopologyState: ($, { state }) =>
      $.evolve({
        topologyState: state,
        inspectorAdvancedOpen:
          state.selectedId === $.model.topologyState.selectedId
            ? $.model.inspectorAdvancedOpen
            : false
      }),
    SetInspectorAdvancedOpen: ($, { open }) => $.evolve({ inspectorAdvancedOpen: open }),
    RequestLoadMore: ($) =>
      $.model.nextCursor !== null && !$.model.loadingMore
        ? $.evolve({ loadingMore: true, pendingCursor: $.model.nextCursor })
        : $.model,
    ReceivedOverview: ($, { stats, transactions, rollups, nextCursor }) =>
      $.evolve({
        loading: false,
        error: null,
        stats: stats ?? $.model.stats,
        transactions,
        rollups,
        nextCursor
      }),
    ReceivedMoreTransactions: ($, { items, nextCursor }) => {
      const existingIds = new Set($.model.transactions.map((t) => t.txId))
      const merged = [
        ...$.model.transactions,
        ...items.filter((t) => !existingIds.has(t.txId))
      ]
      return $.evolve({
        loadingMore: false,
        pendingCursor: null,
        transactions: merged,
        nextCursor
      })
    },
    FailedOverview: ($, { message }) =>
      $.evolve({
        loading: false,
        error: $.model.transactions.length === 0 ? message : null
      }),
    StreamTxSettled: ($, { tx }) => {
      const rest = $.model.transactions.filter((existing) => existing.txId !== tx.txId)
      return $.evolve({
        loading: false,
        transactions: [tx, ...rest]
      })
    },
    StreamRollupClosed: ($, { bucket }) => {
      const rest = $.model.rollups.filter((existing) => existing.bucketKey !== bucket.bucketKey)
      return $.evolve({
        rollups: [bucket, ...rest]
      })
    }
  },

  view: (h, model) =>
    h.div
      .class("oa-explorer-shell")
      .attrs({ "data-testid": "explorer-shell" })
      .children(
        SiteHeader(h, "/explorer"),
        h.main
          .class("oa-explorer-main")
          .attrs({ "data-testid": "explorer-page" })
          .children(
            model.viewMode === "topology"
              ? GpuCanvas(h, {
                  key: "explorer-overview-topology-gpu",
                  decorative: true,
                  mode: "webgpu",
                  redraw: "on-change",
                  maxFps: 60,
                  shader: EXPLORER_TOPOLOGY_WGSL_ARTIFACT,
                  testId: "explorer-overview-topology-gpu",
                  fallback: h.span.children("Topology active")
                })
              : h.span(),
            model.loading && model.transactions.length === 0
              ? h.div
                  .class("oa-explorer-loading")
                  .attrs({ "data-testid": "explorer-loading" })
                  .children(
                    RingGlyph(h, { state: "working", size: 14, decorative: true }),
                    h.span.children("Loading explorer")
                  )
              : ExplorerOverviewSurface(h, {
                  viewMode: model.viewMode,
                  onViewModeChange: (mode: ExplorerViewMode) =>
                    ExplorerOverviewMsg.SetViewMode({ mode }),
                  family: model.family,
                  onFamilyChange: (family: ExplorerFamilyTab) =>
                    ExplorerOverviewMsg.SetFamily({ family }),
                  searchQuery: model.searchQuery,
                  onSearchInput: (query: string) =>
                    ExplorerOverviewMsg.SetSearchQuery({ query }),
                  transactions: model.transactions,
                  rollups: model.rollups,
                  actors: model.actors,
                  actorNames: CANONICAL_ACTOR_NAMES,
                  ...(model.stats !== null ? { stats: model.stats } : {}),
                  dataflowState: model.dataflowState,
                  onDataflowState: (state: DataflowGraphState) =>
                    ExplorerOverviewMsg.SetDataflowState({ state }),
                  topologyState: model.topologyState,
                  onTopologyState: (state: SplineGraphState) =>
                    ExplorerOverviewMsg.SetTopologyState({ state }),
                  inspectorAdvancedOpen: model.inspectorAdvancedOpen,
                  onInspectorAdvancedOpenChange: (open: boolean) =>
                    ExplorerOverviewMsg.SetInspectorAdvancedOpen({ open }),
                  hasMore: model.nextCursor !== null,
                  loadingMore: model.loadingMore,
                  onLoadMore: ExplorerOverviewMsg.RequestLoadMore(),
                  markdownHref: "/explorer.md",
                  testId: "explorer-overview"
                })
          ),
        SiteFooter(h, "/explorer")
      )
})

// ---------------------------------------------------------------------------
// 2. `/explorer/tx/:txId` Multi-Leg Conservation Detail Page
// ---------------------------------------------------------------------------

const ExplorerTxModel = Schema.Struct({
  loading: Schema.Boolean,
  notFound: Schema.Boolean,
  tx: Schema.NullOr(ExplorerTransactionV1Schema),
  viewMode: ExplorerDetailViewModeSchema,
  dataflowState: DataflowGraphStateSchema,
  inspectorAdvancedOpen: Schema.Boolean,
  advancedOpen: Schema.Boolean
})

const ExplorerTxMsg = UiSchema.TaggedEnum({
  Loaded: { tx: Schema.NullOr(ExplorerTransactionV1Schema) },
  SetViewMode: { mode: ExplorerDetailViewModeSchema },
  SetDataflowState: { state: DataflowGraphStateSchema },
  SetInspectorAdvancedOpen: { open: Schema.Boolean },
  SetAdvancedOpen: { open: Schema.Boolean }
})
type ExplorerTxMsg = typeof ExplorerTxMsg.Type

const fetchExplorerTx = (txId: string): Effect.Effect<ExplorerTransactionV1 | null> =>
  getExplorerJson(
    `/api/v1/explorer/transactions/${encodeURIComponent(txId)}?includeUnconfirmed=1`,
    ExplorerTransactionV1Schema
  )

export const ExplorerTxPage = Html.component({
  name: "ExplorerTxPage",
  props: Schema.Struct({
    txId: Schema.String,
    seedTx: Schema.optional(ExplorerTransactionV1Schema)
  }),
  model: ExplorerTxModel,
  message: ExplorerTxMsg
}).make({
  init: ({ props }) => ({
    loading: props.seedTx === undefined,
    notFound: false,
    tx: props.seedTx ?? null,
    viewMode: "dataflow" as const,
    dataflowState: INITIAL_DATAFLOW_STATE,
    inspectorAdvancedOpen: false,
    advancedOpen: false
  }),

  subscriptions: ({ props }) => {
    if (typeof window === "undefined" || props.seedTx !== undefined) return []
    return [
      Subscription.make(
        `explorer-tx/fetch:${props.txId}`,
        Stream.fromEffect(fetchExplorerTx(props.txId)).pipe(
          Stream.map((tx) => ExplorerTxMsg.Loaded({ tx }))
        )
      )
    ]
  },

  update: {
    Loaded: ($, { tx }) =>
      $.evolve({
        loading: false,
        notFound: tx === null,
        tx
      }),
    SetViewMode: ($, { mode }) => $.evolve({ viewMode: mode }),
    SetDataflowState: ($, { state }) =>
      $.evolve({
        dataflowState: state,
        inspectorAdvancedOpen:
          state.selectedId === $.model.dataflowState.selectedId
            ? $.model.inspectorAdvancedOpen
            : false
      }),
    SetInspectorAdvancedOpen: ($, { open }) => $.evolve({ inspectorAdvancedOpen: open }),
    SetAdvancedOpen: ($, { open }) => $.evolve({ advancedOpen: open })
  },

  view: (h, model) => {
    const path = `/explorer/tx/${encodeURIComponent(h.props.txId)}`
    return h.div
      .class("oa-explorer-shell")
      .attrs({ "data-testid": "explorer-tx-shell" })
      .children(
        SiteHeader(h, path),
        h.main
          .class("oa-explorer-main")
          .attrs({ "data-testid": "explorer-tx-page" })
          .children(
            h.nav.class("oa-explorer-nav-row").attrs({ "aria-label": "Breadcrumb" }).children(
              TextLink(h, {
                href: "/explorer",
                attrs: { "data-testid": "explorer-back-link" },
                children: "← Explorer"
              }),
              model.tx !== null
                ? TextLink(h, {
                    href: `${path}.md`,
                    attrs: { "data-testid": "explorer-markdown-link" },
                    children: "Markdown"
                  })
                : h.span()
            ),
            model.loading
              ? h.div
                  .class("oa-explorer-loading")
                  .attrs({ "data-testid": "explorer-loading" })
                  .children(
                    RingGlyph(h, { state: "working", size: 14, decorative: true }),
                    h.span.children("Loading transaction")
                  )
              : model.tx === null || model.notFound
                ? EmptyMessage(h, {
                    title: "Transaction not found",
                    attrs: { "data-testid": "explorer-not-found" }
                  })
                : ExplorerTxDetailSurface(h, {
                    tx: model.tx,
                    actorNames: CANONICAL_ACTOR_NAMES,
                    viewMode: model.viewMode,
                    onViewModeChange: (mode: ExplorerDetailViewMode) =>
                      ExplorerTxMsg.SetViewMode({ mode }),
                    dataflowState: model.dataflowState,
                    onDataflowState: (state: DataflowGraphState) =>
                      ExplorerTxMsg.SetDataflowState({ state }),
                    inspectorAdvancedOpen: model.inspectorAdvancedOpen,
                    onInspectorAdvancedOpenChange: (open: boolean) =>
                      ExplorerTxMsg.SetInspectorAdvancedOpen({ open }),
                    advancedOpen: model.advancedOpen,
                    onAdvancedOpenChange: (open: boolean) =>
                      ExplorerTxMsg.SetAdvancedOpen({ open }),
                    testId: "explorer-tx-detail"
                  })
          ),
        SiteFooter(h, path)
      )
  }
})

// ---------------------------------------------------------------------------
// 3. `/explorer/actor/:actorId` Actor Ego-Pipeline Page
// ---------------------------------------------------------------------------

const ExplorerActorModel = Schema.Struct({
  loading: Schema.Boolean,
  notFound: Schema.Boolean,
  actor: Schema.NullOr(ExplorerActorSummarySchema),
  legs: Schema.Array(ExplorerTransactionLegSchema),
  dataflowState: DataflowGraphStateSchema,
  inspectorAdvancedOpen: Schema.Boolean,
  advancedOpen: Schema.Boolean
})

const ExplorerActorMsg = UiSchema.TaggedEnum({
  Loaded: {
    actor: Schema.NullOr(ExplorerActorSummarySchema),
    legs: Schema.Array(ExplorerTransactionLegSchema)
  },
  SetDataflowState: { state: DataflowGraphStateSchema },
  SetInspectorAdvancedOpen: { open: Schema.Boolean },
  SetAdvancedOpen: { open: Schema.Boolean }
})
type ExplorerActorMsg = typeof ExplorerActorMsg.Type

const fetchExplorerActor = (
  actorId: string
): Effect.Effect<{
  readonly actor: ExplorerActorSummary
  readonly legs: ReadonlyArray<ExplorerTransactionLeg>
} | null> =>
  Effect.gen(function* () {
    const detail = yield* getExplorerJson(
      `/api/v1/explorer/actors/${encodeURIComponent(actorId)}`,
      ExplorerActorDetailResponseSchema
    )
    if (detail === null) return null
    return {
      actor: detail.actor,
      legs: detail.recentLegs
    }
  })

export const ExplorerActorPage = Html.component({
  name: "ExplorerActorPage",
  props: Schema.Struct({
    actorId: Schema.String,
    seedActor: Schema.optional(ExplorerActorSummarySchema),
    seedLegs: Schema.optional(Schema.Array(ExplorerTransactionLegSchema))
  }),
  model: ExplorerActorModel,
  message: ExplorerActorMsg
}).make({
  init: ({ props }) => ({
    loading: props.seedActor === undefined,
    notFound: false,
    actor: props.seedActor ?? null,
    legs: props.seedLegs ? [...props.seedLegs] : [],
    dataflowState: INITIAL_DATAFLOW_STATE,
    inspectorAdvancedOpen: false,
    advancedOpen: false
  }),

  subscriptions: ({ props }) => {
    if (typeof window === "undefined" || props.seedActor !== undefined) return []
    return [
      Subscription.make(
        `explorer-actor/fetch:${props.actorId}`,
        Stream.fromEffect(fetchExplorerActor(props.actorId)).pipe(
          Stream.map((res) =>
            ExplorerActorMsg.Loaded({
              actor: res ? res.actor : null,
              legs: res ? [...res.legs] : []
            })
          )
        )
      )
    ]
  },

  update: {
    Loaded: ($, { actor, legs }) =>
      $.evolve({
        loading: false,
        notFound: actor === null,
        actor,
        legs
      }),
    SetDataflowState: ($, { state }) =>
      $.evolve({
        dataflowState: state,
        inspectorAdvancedOpen:
          state.selectedId === $.model.dataflowState.selectedId
            ? $.model.inspectorAdvancedOpen
            : false
      }),
    SetInspectorAdvancedOpen: ($, { open }) => $.evolve({ inspectorAdvancedOpen: open }),
    SetAdvancedOpen: ($, { open }) => $.evolve({ advancedOpen: open })
  },

  view: (h, model) => {
    const path = `/explorer/actor/${encodeURIComponent(h.props.actorId)}`
    return h.div
      .class("oa-explorer-shell")
      .attrs({ "data-testid": "explorer-actor-shell" })
      .children(
        SiteHeader(h, path),
        h.main
          .class("oa-explorer-main")
          .attrs({ "data-testid": "explorer-actor-page" })
          .children(
            h.nav.class("oa-explorer-nav-row").attrs({ "aria-label": "Breadcrumb" }).children(
              TextLink(h, {
                href: "/explorer",
                attrs: { "data-testid": "explorer-back-link" },
                children: "← Explorer"
              }),
              model.actor !== null
                ? TextLink(h, {
                    href: `${path}.md`,
                    attrs: { "data-testid": "explorer-markdown-link" },
                    children: "Markdown"
                  })
                : h.span()
            ),
            model.loading
              ? h.div
                  .class("oa-explorer-loading")
                  .attrs({ "data-testid": "explorer-loading" })
                  .children(
                    RingGlyph(h, { state: "working", size: 14, decorative: true }),
                    h.span.children("Loading actor")
                  )
              : model.actor === null || model.notFound
                ? EmptyMessage(h, {
                    title: "Actor not found",
                    attrs: { "data-testid": "explorer-not-found" }
                  })
                : ExplorerActorSurface(h, {
                    actor: model.actor,
                    legs: model.legs,
                    actorNames: CANONICAL_ACTOR_NAMES,
                    dataflowState: model.dataflowState,
                    onDataflowState: (state: DataflowGraphState) =>
                      ExplorerActorMsg.SetDataflowState({ state }),
                    inspectorAdvancedOpen: model.inspectorAdvancedOpen,
                    onInspectorAdvancedOpenChange: (open: boolean) =>
                      ExplorerActorMsg.SetInspectorAdvancedOpen({ open }),
                    advancedOpen: model.advancedOpen,
                    onAdvancedOpenChange: (open: boolean) =>
                      ExplorerActorMsg.SetAdvancedOpen({ open }),
                    testId: "explorer-actor"
                  })
          ),
        SiteFooter(h, path)
      )
  }
})

// ---------------------------------------------------------------------------
// 4. `/explorer/artifact/:artifactKey` Artifact Attribution Page
// ---------------------------------------------------------------------------

const ExplorerArtifactModel = Schema.Struct({
  loading: Schema.Boolean,
  notFound: Schema.Boolean,
  artifact: Schema.NullOr(ExplorerArtifactSummarySchema),
  dataflowState: DataflowGraphStateSchema,
  inspectorAdvancedOpen: Schema.Boolean,
  advancedOpen: Schema.Boolean
})

const ExplorerArtifactMsg = UiSchema.TaggedEnum({
  Loaded: { artifact: Schema.NullOr(ExplorerArtifactSummarySchema) },
  SetDataflowState: { state: DataflowGraphStateSchema },
  SetInspectorAdvancedOpen: { open: Schema.Boolean },
  SetAdvancedOpen: { open: Schema.Boolean }
})
type ExplorerArtifactMsg = typeof ExplorerArtifactMsg.Type

const fetchExplorerArtifact = (
  artifactKey: string
): Effect.Effect<ExplorerArtifactSummary | null> =>
  getExplorerJson(
    `/api/v1/explorer/artifacts/${encodeURIComponent(artifactKey)}`,
    ExplorerArtifactSummarySchema
  )

export const ExplorerArtifactPage = Html.component({
  name: "ExplorerArtifactPage",
  props: Schema.Struct({
    artifactKey: Schema.String,
    seedArtifact: Schema.optional(ExplorerArtifactSummarySchema)
  }),
  model: ExplorerArtifactModel,
  message: ExplorerArtifactMsg
}).make({
  init: ({ props }) => ({
    loading: props.seedArtifact === undefined,
    notFound: false,
    artifact: props.seedArtifact ?? null,
    dataflowState: INITIAL_DATAFLOW_STATE,
    inspectorAdvancedOpen: false,
    advancedOpen: false
  }),

  subscriptions: ({ props }) => {
    if (typeof window === "undefined" || props.seedArtifact !== undefined) return []
    return [
      Subscription.make(
        `explorer-artifact/fetch:${props.artifactKey}`,
        Stream.fromEffect(fetchExplorerArtifact(props.artifactKey)).pipe(
          Stream.map((artifact) => ExplorerArtifactMsg.Loaded({ artifact }))
        )
      )
    ]
  },

  update: {
    Loaded: ($, { artifact }) =>
      $.evolve({
        loading: false,
        notFound: artifact === null,
        artifact
      }),
    SetDataflowState: ($, { state }) =>
      $.evolve({
        dataflowState: state,
        inspectorAdvancedOpen:
          state.selectedId === $.model.dataflowState.selectedId
            ? $.model.inspectorAdvancedOpen
            : false
      }),
    SetInspectorAdvancedOpen: ($, { open }) => $.evolve({ inspectorAdvancedOpen: open }),
    SetAdvancedOpen: ($, { open }) => $.evolve({ advancedOpen: open })
  },

  view: (h, model) => {
    const path = `/explorer/artifact/${encodeURIComponent(h.props.artifactKey)}`
    return h.div
      .class("oa-explorer-shell")
      .attrs({ "data-testid": "explorer-artifact-shell" })
      .children(
        SiteHeader(h, path),
        h.main
          .class("oa-explorer-main")
          .attrs({ "data-testid": "explorer-artifact-page" })
          .children(
            h.nav.class("oa-explorer-nav-row").attrs({ "aria-label": "Breadcrumb" }).children(
              TextLink(h, {
                href: "/explorer",
                attrs: { "data-testid": "explorer-back-link" },
                children: "← Explorer"
              }),
              model.artifact !== null
                ? TextLink(h, {
                    href: `${path}.md`,
                    attrs: { "data-testid": "explorer-markdown-link" },
                    children: "Markdown"
                  })
                : h.span()
            ),
            model.loading
              ? h.div
                  .class("oa-explorer-loading")
                  .attrs({ "data-testid": "explorer-loading" })
                  .children(
                    RingGlyph(h, { state: "working", size: 14, decorative: true }),
                    h.span.children("Loading artifact")
                  )
              : model.artifact === null || model.notFound
                ? EmptyMessage(h, {
                    title: "Artifact not found",
                    attrs: { "data-testid": "explorer-not-found" }
                  })
                : ExplorerArtifactSurface(h, {
                    artifact: model.artifact,
                    dataflowState: model.dataflowState,
                    onDataflowState: (state: DataflowGraphState) =>
                      ExplorerArtifactMsg.SetDataflowState({ state }),
                    inspectorAdvancedOpen: model.inspectorAdvancedOpen,
                    onInspectorAdvancedOpenChange: (open: boolean) =>
                      ExplorerArtifactMsg.SetInspectorAdvancedOpen({ open }),
                    advancedOpen: model.advancedOpen,
                    onAdvancedOpenChange: (open: boolean) =>
                      ExplorerArtifactMsg.SetAdvancedOpen({ open }),
                    testId: "explorer-artifact"
                  })
          ),
        SiteFooter(h, path)
      )
  }
})

// ---------------------------------------------------------------------------
// 5. Coalesce `ExplorerPage` + Tier-1 WebGPU `<GpuCanvas>` Topology (`#15126`)
// ---------------------------------------------------------------------------

export const EXPLORER_TOPOLOGY_WGSL_ARTIFACT: CoaxWgslArtifact = {
  kind: "coax-wgsl-v1",
  moduleId: "openagents/explorer-topology-v1",
  vertexEntry: "vs_main",
  fragmentEntry: "fs_main",
  uniformBytes: 64,
  wgsl: [
    "@vertex fn vs_main(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4<f32> {",
    "  var pos = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));",
    "  return vec4<f32>(pos[idx], 0.0, 1.0);",
    "}",
    "@fragment fn fs_main(@builtin(position) frag: vec4<f32>) -> @location(0) vec4<f32> {",
    "  let pulse = clamp(sin(frag.x * 0.025) * cos(frag.y * 0.025) * 0.12 + 0.08, 0.02, 0.22);",
    "  return vec4<f32>(pulse * 0.4, pulse * 0.75, pulse, 1.0);",
    "}"
  ].join("\n")
}

export const ExplorerCoalesceLaneSchema = Schema.Literals([
  "all",
  "earn_lanes",
  "modular_royalties",
  "sovereign_commerce"
])
export type ExplorerCoalesceLane = typeof ExplorerCoalesceLaneSchema.Type

export const ExplorerCoalesceRowSchema = Schema.Struct({
  txId: Schema.String,
  title: Schema.String,
  lane: ExplorerCoalesceLaneSchema,
  railLabel: Schema.String,
  amountLabel: Schema.String,
  actorLabel: Schema.String,
  realBitcoinMoved: Schema.Boolean,
  conserved: Schema.Boolean,
  disclosureLevel: Schema.Literals(EXPLORER_DISCLOSURE_LEVELS)
})
export type ExplorerCoalesceRow = typeof ExplorerCoalesceRowSchema.Type

export const ExplorerCoalescePropsSchema = Schema.Struct({
  activeTheme: UiColorThemeId,
  signedIn: Schema.Boolean,
  lane: ExplorerCoalesceLaneSchema,
  searchQuery: Schema.String,
  selectedTxId: Schema.NullOr(Schema.String),
  submitting: Schema.Boolean,
  advancedOpen: Schema.Boolean,
  rows: Schema.Array(ExplorerCoalesceRowSchema)
})
export type ExplorerCoalesceProps = typeof ExplorerCoalescePropsSchema.Type

export const DEFAULT_EXPLORER_COALESCE_ROWS: ReadonlyArray<ExplorerCoalesceRow> = [
  {
    txId: "tx_earn_diloco_seed_01",
    title: "Gradient round",
    lane: "earn_lanes",
    railLabel: "Spark",
    amountLabel: "2,400 sats",
    actorLabel: "Alice",
    realBitcoinMoved: true,
    conserved: true,
    disclosureLevel: "L0_public_full"
  },
  {
    txId: "tx_earn_bug_seed_02",
    title: "Bug bounty",
    lane: "earn_lanes",
    railLabel: "Spark",
    amountLabel: "250 sats",
    actorLabel: "Bob",
    realBitcoinMoved: true,
    conserved: true,
    disclosureLevel: "L0_public_full"
  },
  {
    txId: "tx_royalty_sweep_seed_03",
    title: "Royalty sweep",
    lane: "modular_royalties",
    railLabel: "Spark",
    amountLabel: "1,250 sats",
    actorLabel: "Carol",
    realBitcoinMoved: true,
    conserved: true,
    disclosureLevel: "L0_public_full"
  }
]

export const DEFAULT_EXPLORER_COALESCE_PROPS: ExplorerCoalesceProps = {
  activeTheme: "psionic",
  signedIn: false,
  lane: "all",
  searchQuery: "",
  selectedTxId: "tx_earn_diloco_seed_01",
  submitting: false,
  advancedOpen: false,
  rows: [...DEFAULT_EXPLORER_COALESCE_ROWS]
}

export type ExplorerCoalesceMsg =
  | { readonly _tag: "ThemeChanged"; readonly theme: UiColorThemeId }
  | { readonly _tag: "LaneSelected"; readonly lane: ExplorerCoalesceLane }
  | { readonly _tag: "QueryChanged"; readonly query: string }
  | { readonly _tag: "RowSelected"; readonly txId: string }
  | { readonly _tag: "ToggleAdvanced"; readonly open: boolean }
  | { readonly _tag: "SubmittedSearch" }

const ExplorerCoalesceMsgSchema = Schema.Union([
  Schema.TaggedStruct("ThemeChanged", { theme: UiColorThemeId }),
  Schema.TaggedStruct("LaneSelected", { lane: ExplorerCoalesceLaneSchema }),
  Schema.TaggedStruct("QueryChanged", { query: Schema.String }),
  Schema.TaggedStruct("RowSelected", { txId: Schema.String }),
  Schema.TaggedStruct("ToggleAdvanced", { open: Schema.Boolean }),
  Schema.TaggedStruct("SubmittedSearch", {})
])

const filterExplorerRows = (
  props: ExplorerCoalesceProps
): ReadonlyArray<ExplorerCoalesceRow> => {
  const q = props.searchQuery.trim().toLowerCase()
  return props.rows.filter((row) => {
    if (props.lane !== "all" && row.lane !== props.lane) return false
    if (!q) return true
    return (
      row.title.toLowerCase().includes(q) ||
      row.actorLabel.toLowerCase().includes(q) ||
      row.txId.toLowerCase().includes(q)
    )
  })
}

export const renderExplorerCoalesceView = <Msg extends ExplorerCoalesceMsg>(
  h: Html.H<Msg>,
  props: ExplorerCoalesceProps
) => {
  const visible = filterExplorerRows(props)
  const selected =
    visible.find((r) => r.txId === props.selectedTxId) ?? visible[0] ?? null

  return h.main
    .class("oa-page mx-auto flex max-w-[760px] flex-col gap-6 px-6 py-10")
    .attrs({
      "data-color-theme": props.activeTheme,
      "data-testid": "coalesce-explorer-page"
    })
    .children(
      h.header.class("flex items-center justify-between gap-4").children(
        h.div.class("flex items-center gap-3").children(
          RingGlyph(h, { state: "active", size: 12, decorative: true }),
          h.h1.class("text-[20px] leading-[26px] font-medium text-[var(--oa-ink-primary)]").children(
            "Explorer"
          )
        ),
        h.div.class("flex items-center gap-3").children(
          ThemeSwitcher(h, {
            key: "explorer-theme-switcher",
            value: props.activeTheme,
            size: "sm",
            syncDocument: true,
            persist: true,
            label: "Color theme",
            testId: "explorer-theme-switcher",
            onChange: (theme) => ({ _tag: "ThemeChanged", theme }) as Msg
          }),
          props.signedIn
            ? h.a
                .class("text-[13px] text-[var(--oa-ink-primary)] underline")
                .attrs({ href: "/chat", "data-testid": "explorer-open-chat" })
                .children("Open chat")
            : h.a
                .class("text-[13px] text-[var(--oa-ink-primary)] underline")
                .attrs({ href: "/login", "data-testid": "explorer-login" })
                .children("Log in")
        )
      ),
      GpuCanvas(h, {
        key: "explorer-coalesce-topology-gpu",
        decorative: true,
        mode: "webgpu",
        redraw: "on-change",
        maxFps: 60,
        shader: EXPLORER_TOPOLOGY_WGSL_ARTIFACT,
        className: "h-28 w-full rounded-[var(--oa-radius-md)] border border-[var(--oa-border-subtle)]",
        testId: "explorer-coalesce-gpu-canvas",
        fallback: InlinePair(h, {
          primary: "Topology",
          muted: "Conserved ledger"
        })
      }),
      h.div.class("flex items-center justify-between gap-4").children(
        WordSwitcher(h, {
          key: "explorer-lane-switcher",
          label: "Ledger lane",
          value: props.lane === "sovereign_commerce" ? "all" : props.lane,
          words: [
            { value: "all", word: "All" },
            { value: "earn_lanes", word: "Earn" },
            { value: "modular_royalties", word: "Royalties" }
          ],
          testId: "explorer-lane-switcher",
          onSelect: (lane) => ({ _tag: "LaneSelected", lane }) as Msg
        }),
        h.form
          .class("flex items-center gap-2")
          .attrs({
            method: "get",
            action: "/explorer",
            "data-testid": "explorer-filter-form"
          })
          .on("submit", () => ({ _tag: "SubmittedSearch" }) as Msg)
          .children(
            Input(h, {
              type: "search",
              name: "q",
              value: props.searchQuery,
              placeholder: "Search ledger",
              ariaLabel: "Search ledger",
              testId: "explorer-coalesce-search",
              size: "sm",
              onInput: (query) => ({ _tag: "QueryChanged", query }) as Msg
            }),
            Button(h, {
              type: "submit",
              loading: props.submitting,
              size: "sm",
              variant: "solid",
              color: "primary",
              attrs: { "data-testid": "explorer-filter-submit" },
              children: "Filter"
            })
          )
      ),
      RowList(h, {
        label: "Settled transactions",
        dividers: true,
        testId: "explorer-coalesce-list",
        children: visible.map((row) =>
          Row(h, {
            key: row.txId,
            size: "settings",
            selected: selected?.txId === row.txId,
            ring: row.conserved
              ? { state: "semantic", tone: "ok" }
              : { state: "idle" },
            pair: {
              primary: row.title,
              separator: "·",
              muted: row.railLabel
            },
            onSelect: ({ _tag: "RowSelected", txId: row.txId }) as Msg,
            control: InlinePair(h, {
              primary: row.amountLabel,
              muted: row.actorLabel
            }),
            testId: `explorer-coalesce-row-${row.txId}`
          })
        )
      }),
      selected
        ? InspectorCard(h, {
            name: selected.title,
            ring: selected.conserved
              ? { state: "semantic", tone: "ok" }
              : { state: "idle" },
            bullets: [
              selected.railLabel,
              selected.amountLabel,
              selected.realBitcoinMoved ? "Verified rail" : "Pending rail",
              selected.conserved ? "Conserved" : "Unbalanced"
            ],
            summary: "Conserved settlement leg.",
            action: {
              label: "Inspect",
              done: selected.conserved,
              onPress: ({ _tag: "RowSelected", txId: selected.txId }) as Msg,
              testId: "explorer-coalesce-inspect"
            },
            testId: "explorer-coalesce-inspector"
          })
        : null,
      Advanced(h, {
        open: props.advancedOpen,
        testId: "explorer-coalesce-advanced",
        onOpenChange: (open) => ({ _tag: "ToggleAdvanced", open }) as Msg,
        children: RowList(h, {
          label: "Verification details",
          dividers: true,
          children: [
            Row(h, {
              key: "adv-proof",
              size: "settings",
              label: "Rail proof",
              control: InlinePair(h, {
                primary: selected?.realBitcoinMoved ? "Verified" : "Pending",
                muted: selected?.railLabel ?? "Spark"
              })
            }),
            Row(h, {
              key: "adv-privacy",
              size: "settings",
              label: "Disclosure",
              control: InlinePair(h, {
                primary: selected?.disclosureLevel === "L0_public_full" ? "Public" : "Scoped",
                muted: "Conserved"
              })
            })
          ]
        })
      })
    )
}

export const ExplorerPage = Html.component({
  name: "ExplorerPage",
  props: Schema.Struct({
    initialTheme: Schema.optional(UiColorThemeId)
  }),
  model: ExplorerCoalescePropsSchema,
  message: ExplorerCoalesceMsgSchema
}).make({
  init: ({ props }) => {
    const embedded =
      typeof document !== "undefined" ? readEmbeddedCoalescePage(document) : Option.none()
    if (Option.isSome(embedded)) {
      const decoded = Schema.decodeUnknownOption(ExplorerCoalescePropsSchema)(embedded.value.props)
      if (Option.isSome(decoded)) {
        return decoded.value
      }
    }
    return {
      ...DEFAULT_EXPLORER_COALESCE_PROPS,
      activeTheme: props.initialTheme ?? "psionic"
    }
  },
  update: {
    ThemeChanged: (state, msg) => {
      applyColorTheme(msg.theme, { persist: true })
      return { ...state, activeTheme: msg.theme }
    },
    LaneSelected: (state, msg) => ({ ...state, lane: msg.lane }),
    QueryChanged: (state, msg) => ({ ...state, searchQuery: msg.query }),
    RowSelected: (state, msg) => ({ ...state, selectedTxId: msg.txId }),
    ToggleAdvanced: (state, msg) => ({ ...state, advancedOpen: msg.open }),
    SubmittedSearch: (state) => ({ ...state, submitting: false })
  },
  view: (h, model) => renderExplorerCoalesceView(h, model)
})
