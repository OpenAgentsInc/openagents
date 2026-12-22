/**
 * Composable Darklit v2 + Unit-ported `DataflowGraph` Explorer UI kit
 * (`@openagentsinc/ui/explorer`, `#15023` `EX-06`).
 *
 * Stateless `@effect/ui` views ready for `apps/web/src/client/pages/ExplorerPage.ts`
 * (`EX-07`) and `/library` Storybook stories:
 *  - `ExplorerOverviewSurface` (`Dataflow | Topology | List` `SegmentedControl`,
 *    4-card `BentoGrid` pulse strip, search `Input`, 6-tab family filter,
 *    Unit `DataflowGraph` / radial `SplineGraph` + `<= 35w` Layer-1 inspector +
 *    closed `Advanced` fold with `Psionic Mono` IDs + `CopyButton`, and
 *    `RowList` feed with `RedactedText` on `L2` actors and `◎` nested phase
 *    `RingGlyph` on `L3` `Confidential rollup` rows)
 *  - `ExplorerTxDetailSurface` (Header + pin-level `DataflowGraph` split +
 *    `"Who paid whom"` `RowList` with clickable actor & artifact links +
 *    closed `Advanced` fold with exact conservation equation & `Raw JSON` `CodeBlock`)
 *  - `ExplorerActorSurface`
 *  - `ExplorerArtifactSurface`
 */
import {
  EXPLORER_TX_KIND_LABELS,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerRollupBucket,
  type ExplorerStatsSnapshot,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerTxFamily
} from "@openagentsinc/shared/explorer.ts"
import type { Html } from "effect/ui/html"
import { Advanced } from "../Advanced.ts"
import { BentoCard, BentoMetricSpark } from "../BentoCard.ts"
import { BentoGrid } from "../BentoGrid.ts"
import { Button, ButtonLink, CopyButton } from "../Button.ts"
import { CodeBlock } from "../CodeBlock.ts"
import {
  DataflowGraph,
  DataflowGraphInspector,
  dataflowInspectorRing,
  type DataflowGraphSpec,
  type DataflowGraphState,
  type DataflowUnit
} from "../DataflowGraph.ts"
import { EmptyMessage } from "../EmptyMessage.ts"
import { Icon } from "../Icon.ts"
import { InlinePair } from "../InlinePair.ts"
import { Input } from "../Input.ts"
import { RedactedText } from "../RedactedText.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"
import { SegmentedControl } from "../SegmentedControl.ts"
import {
  SplineGraph,
  SplineGraphInspector,
  splineGraphInspectorRing,
  type SplineGraphNode,
  type SplineGraphState
} from "../SplineGraph.ts"
import { Tabs } from "../Tabs.ts"
import type { UiSlot } from "../types.ts"
import { formatSats, formatWalletRelativeTime } from "../wallet/contracts.ts"
import { WordSwitcher } from "../WordSwitcher.ts"
import {
  formatBpsPercent,
  formatExplorerActorLabel,
  formatExplorerAmount,
  formatExplorerArtifactShortLabel,
  formatExplorerConservationEquation,
  formatExplorerRailLabel,
  formatExplorerRoleLabel,
  formatExplorerTxAmount,
  formatMsat,
  formatUsdMicros,
  isVerifiedExplorerTier,
  projectExplorerActorToDataflowGraph,
  projectExplorerArtifactToDataflowGraph,
  projectExplorerOverviewToDataflowGraph,
  projectExplorerToSplineTopology,
  projectExplorerTxToDataflowGraph,
  type ExplorerSplineTopology
} from "./explorerDataflowProjection.ts"

// ---------------------------------------------------------------------------
// Shared Surface Modes & Filter Tabs
// ---------------------------------------------------------------------------

export const EXPLORER_VIEW_MODES = ["dataflow", "topology", "list"] as const
export type ExplorerViewMode = (typeof EXPLORER_VIEW_MODES)[number]

export const EXPLORER_DETAIL_VIEW_MODES = ["dataflow", "list"] as const
export type ExplorerDetailViewMode = (typeof EXPLORER_DETAIL_VIEW_MODES)[number]

export type ExplorerFamilyTab = "all" | ExplorerTxFamily

export const EXPLORER_FAMILY_TAB_ITEMS: ReadonlyArray<{
  readonly value: ExplorerFamilyTab
  readonly label: string
}> = [
  { value: "all", label: "All" },
  { value: "wallet_p2p", label: "Peers" },
  { value: "sovereign_commerce", label: "Agents" },
  { value: "earn_lanes", label: "Earn" },
  { value: "modular_royalties", label: "Royalties" },
  { value: "cloud_credits", label: "Cloud" }
]

export interface ExplorerSparkSeries {
  readonly settled?: ReadonlyArray<number> | undefined
  readonly royalties?: ReadonlyArray<number> | undefined
  readonly cloud?: ReadonlyArray<number> | undefined
  readonly actors?: ReadonlyArray<number> | undefined
}

// ---------------------------------------------------------------------------
// Internal Budget-Safe Formatting Helpers
// ---------------------------------------------------------------------------

const clampWords = (text: string, maxWords: number): string => {
  const words = text.trim().split(/\s+/).filter((w) => w.length > 0)
  if (words.length <= maxWords) return words.join(" ")
  return words.slice(0, maxWords).join(" ")
}

const singleMidDotSafe = (text: string): string => text.replace(/·/g, "—")

type UpTo4Bullets =
  | readonly []
  | readonly [string]
  | readonly [string, string]
  | readonly [string, string, string]
  | readonly [string, string, string, string]

const toInspectorBullets = (lines: ReadonlyArray<string>): UpTo4Bullets => {
  const cleaned = lines
    .map((line) => clampWords(singleMidDotSafe(line), 5))
    .filter((line) => line.length > 0)
    .slice(0, 4)
  return cleaned as unknown as UpTo4Bullets
}

const txStatusRing = (tx: ExplorerTransactionV1): RingGlyphOptions => {
  if (tx.status === "slashed_strike" || tx.status === "refunded") {
    return { state: "semantic", tone: "alert", label: "Failed" }
  }
  if (tx.status === "escrowed_k3_quarantine") {
    return { state: "working", label: "Working" }
  }
  if (tx.verificationTier === "tier_1_unilateral_signed_claim" || tx.status === "pending") {
    return { state: "semantic", tone: "warn", label: "Unconfirmed" }
  }
  if (isVerifiedExplorerTier(tx.verificationTier)) {
    return { state: "semantic", tone: "ok", label: "Verified" }
  }
  return { state: "idle", label: "Idle" }
}

const legStatusRing = (
  tx: Pick<ExplorerTransactionV1, "verificationTier">,
  leg: ExplorerTransactionLeg
): RingGlyphOptions => {
  if (leg.status === "withheld_strike" || leg.status === "refunded") {
    return { state: "semantic", tone: "alert", label: "Blocked" }
  }
  if (leg.status === "escrowed") {
    return { state: "working", label: "Quarantined" }
  }
  if (tx.verificationTier === "tier_1_unilateral_signed_claim" || leg.status === "pending") {
    return { state: "semantic", tone: "warn", label: "Unconfirmed" }
  }
  if (
    leg.role === "cartridge_author" ||
    leg.role === "trace_contributor" ||
    leg.role === "dependency_author"
  ) {
    return { state: "semantic", tone: "info", label: "Royalty" }
  }
  if (leg.status === "settled" && isVerifiedExplorerTier(tx.verificationTier)) {
    return { state: "semantic", tone: "ok", label: "Settled" }
  }
  return { state: "idle", label: "Idle" }
}

const isNavigableActorKey = (actorKey: string): boolean => {
  const clean = actorKey.trim()
  return (
    clean.length > 0 &&
    clean !== "redacted" &&
    !clean.startsWith("anon_") &&
    !clean.startsWith("pool:")
  )
}

const deriveStatsFromTransactions = (
  transactions: ReadonlyArray<ExplorerTransactionV1>,
  rollups: ReadonlyArray<ExplorerRollupBucket>
): ExplorerStatsSnapshot => {
  let itemizedTxCount = 0
  let itemizedBitcoinSats = 0
  let itemizedCloudUsdMicros = 0
  let royaltyMsatAccrued = 0
  let tracesPurchasedCount = 0
  const actors = new Set<string>()
  const sovereigns = new Set<string>()
  const perFamilyCounts: Record<string, number> = {}

  for (const tx of transactions) {
    if (!isVerifiedExplorerTier(tx.verificationTier)) continue
    itemizedTxCount += 1
    perFamilyCounts[tx.family] = (perFamilyCounts[tx.family] ?? 0) + 1
    if (tx.realBitcoinMoved && tx.conservation) {
      itemizedBitcoinSats += Math.floor(tx.conservation.grossInMsat / 1000)
    }
    if (tx.conservation) {
      itemizedCloudUsdMicros += tx.conservation.grossInUsdMicros
    }
    if (tx.txKind === "earn_trace_sale") tracesPurchasedCount += 1
    if (tx.family === "modular_royalties" && tx.conservation) {
      royaltyMsatAccrued += tx.conservation.settledPayeesMsat
    }
    for (const leg of tx.legs) {
      if (isNavigableActorKey(leg.actorKey)) actors.add(leg.actorKey)
      if (
        leg.actorKey.includes("jg8sl67") ||
        leg.actorKey.includes("gkkqfh6") ||
        leg.actorKey.includes("lgxxngt") ||
        leg.actorKey.includes("5eg9g6v") ||
        leg.actorKey === "alice" ||
        leg.actorKey === "bob" ||
        leg.actorKey === "carol" ||
        leg.actorKey === "dave"
      ) {
        sovereigns.add(leg.actorKey)
      }
    }
  }

  const publishedRollups = rollups.filter((r) => r.isPrivateRollupPublished)
  const privateRollupTxCount = publishedRollups.reduce((s, r) => s + r.privateRollupTxCount, 0)
  const privateRollupBitcoinSats = publishedRollups.reduce((s, r) => s + r.privateRollupSats, 0)
  const privateRollupCloudUsdMicros = publishedRollups.reduce(
    (s, r) => s + r.privateRollupUsdMicros,
    0
  )

  return {
    generatedAtMs: 0,
    settledTxCount: itemizedTxCount + privateRollupTxCount,
    itemizedTxCount,
    privateRollupTxCount,
    settledBitcoinSats: itemizedBitcoinSats + privateRollupBitcoinSats,
    itemizedBitcoinSats,
    privateRollupBitcoinSats,
    settledCloudUsdMicros: itemizedCloudUsdMicros + privateRollupCloudUsdMicros,
    itemizedCloudUsdMicros,
    privateRollupCloudUsdMicros,
    royaltyMsatAccrued,
    tracesPurchasedCount,
    activeNpubs24h: actors.size,
    activeSovereignAgents: sovereigns.size,
    perFamilyCounts
  }
}

interface MetaCodeItem {
  readonly label: string
  readonly value: string
  readonly copyable?: boolean | undefined
}

const renderInspectorAdvancedMeta = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly keyPrefix: string
    readonly open: boolean
    readonly onOpenChange: (open: boolean) => Msg | undefined
    readonly items: ReadonlyArray<MetaCodeItem>
    readonly testId: string
  }
) => {
  if (options.items.length === 0) return null
  return Advanced(h, {
    key: `${options.keyPrefix}-adv`,
    open: options.open,
    onOpenChange: options.onOpenChange,
    label: "Advanced",
    testId: options.testId,
    children: h.dl.class("oa-explorer-meta-list").children(
      ...options.items.map((item, idx) =>
        h.div.key(`meta-${idx}`).class("oa-explorer-meta-row").children(
          h.dt.class("oa-explorer-meta-label").children(clampWords(item.label, 3)),
          h.dd.class("oa-explorer-meta-value").children(
            h.code.class("oa-explorer-code").children(item.value),
            item.copyable !== false
              ? CopyButton(h, {
                  key: `${options.keyPrefix}-copy-${idx}`,
                  props: {
                    copyValue: item.value,
                    size: "2xs",
                    variant: "ghost",
                    color: "secondary",
                    ariaLabel: `Copy ${item.label.toLowerCase()}`,
                    testId: `${options.testId}-copy-${idx}`
                  }
                })
              : null
          )
        )
      )
    )
  })
}

const buildUnitInspectorPanel = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly keyPrefix: string
    readonly unit: DataflowUnit
    readonly advancedOpen: boolean
    readonly onAdvancedOpenChange: (open: boolean) => Msg | undefined
    readonly action?: { readonly label: string; readonly onPress?: Msg | undefined } | undefined
    readonly link?: { readonly label: string; readonly href: string } | undefined
    readonly testId: string
  }
) => {
  const unit = opts.unit
  const bulletCandidates: Array<string> = []
  if (unit.subtitle) bulletCandidates.push(unit.subtitle)
  for (const d of unit.datum ?? []) {
    const line = d.unit ? `${d.label} ${d.value} ${d.unit}` : `${d.label} ${d.value}`
    if (!bulletCandidates.includes(line)) bulletCandidates.push(line)
  }
  if (bulletCandidates.length === 0) {
    bulletCandidates.push(unit.kind ?? "Unit")
  }

  const metaItems: Array<MetaCodeItem> = [{ label: "Unit ID", value: unit.id }]
  if (unit.inputs && unit.inputs.length > 0) {
    metaItems.push({
      label: "Inputs",
      value: unit.inputs.map((p) => `${p.id}:${p.type}`).join(", "),
      copyable: false
    })
  }
  if (unit.outputs && unit.outputs.length > 0) {
    metaItems.push({
      label: "Outputs",
      value: unit.outputs.map((p) => `${p.id}:${p.type}`).join(", "),
      copyable: false
    })
  }
  for (const ref of (unit.evidenceRefs ?? []).slice(0, 2)) {
    metaItems.push({ label: "Receipt", value: ref })
  }
  for (const blocker of (unit.blockerRefs ?? []).slice(0, 1)) {
    metaItems.push({ label: "Blocker", value: blocker })
  }

  return h.div.class("oa-explorer-inspector-stack").children(
    DataflowGraphInspector(h, {
      key: `${opts.keyPrefix}-${unit.id}`,
      card: {
        name: clampWords(unit.label, 3),
        ring: dataflowInspectorRing(unit),
        bullets: toInspectorBullets(bulletCandidates),
        ...(opts.action
          ? {
              action: {
                label: clampWords(opts.action.label, 3),
                onPress: opts.action.onPress,
                testId: `${opts.testId}-action`
              }
            }
          : {})
      },
      ...(opts.link
        ? {
            link: {
              label: clampWords(opts.link.label, 3),
              href: opts.link.href,
              testId: `${opts.testId}-link`
            }
          }
        : {}),
      testId: opts.testId
    }),
    renderInspectorAdvancedMeta(h, {
      keyPrefix: `${opts.keyPrefix}-${unit.id}`,
      open: opts.advancedOpen,
      onOpenChange: opts.onAdvancedOpenChange,
      items: metaItems,
      testId: `${opts.testId}-advanced`
    })
  )
}

// ---------------------------------------------------------------------------
// 1. ExplorerOverviewSurface
// ---------------------------------------------------------------------------

export interface ExplorerOverviewSurfaceOptions<Msg> {
  readonly keyPrefix?: string | undefined
  readonly viewMode: ExplorerViewMode
  readonly onViewModeChange: (mode: ExplorerViewMode) => Msg | undefined
  readonly family: ExplorerFamilyTab
  readonly onFamilyChange: (family: ExplorerFamilyTab) => Msg
  readonly searchQuery: string
  readonly onSearchInput: (query: string) => Msg
  readonly transactions: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups?: ReadonlyArray<ExplorerRollupBucket> | undefined
  readonly actors?: ReadonlyArray<ExplorerActorSummary> | undefined
  readonly actorNames?: Readonly<Record<string, string>> | undefined
  readonly stats?: ExplorerStatsSnapshot | undefined
  readonly sparkSeries?: ExplorerSparkSeries | undefined
  readonly dataflowSpec?: DataflowGraphSpec | undefined
  readonly dataflowState: DataflowGraphState
  readonly onDataflowState: (state: DataflowGraphState) => Msg
  readonly topology?: ExplorerSplineTopology | undefined
  readonly topologyState: SplineGraphState
  readonly onTopologyState: (state: SplineGraphState) => Msg
  readonly inspectorAdvancedOpen?: boolean | undefined
  readonly onInspectorAdvancedOpenChange?: ((open: boolean) => Msg | undefined) | undefined
  readonly onSelectTx?: ((txId: string) => Msg) | undefined
  readonly onSelectActor?: ((actorKey: string) => Msg) | undefined
  readonly txHref?: ((txId: string) => string) | undefined
  readonly actorHref?: ((actorKey: string) => string) | undefined
  readonly hasMore?: boolean | undefined
  readonly loadingMore?: boolean | undefined
  readonly onLoadMore?: Msg | undefined
  readonly markdownHref?: string | undefined
  readonly nowMs?: number | undefined
  readonly compact?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ExplorerOverviewSurface = <Msg>(
  h: Html.H<Msg>,
  options: ExplorerOverviewSurfaceOptions<Msg>
) => {
  const prefix = options.testId ?? "explorer-overview"
  const keyPrefix = options.keyPrefix ?? prefix
  const rollups = options.rollups ?? []
  const actorNames: Record<string, string> = { ...(options.actorNames ?? {}) }
  for (const actor of options.actors ?? []) {
    actorNames[actor.actorKey] = actor.displayName
    if (actor.npub) actorNames[actor.npub] = actor.displayName
  }

  const q = options.searchQuery.trim().toLowerCase()
  const filteredTransactions = options.transactions.filter((tx) => {
    if (!tx.isPublicRowVisible && tx.disclosureLevel === "L3_aggregate_only") {
      return false
    }
    if (options.family !== "all" && tx.family !== options.family) {
      return false
    }
    if (q.length === 0) return true
    if (tx.txId.toLowerCase().includes(q)) return true
    if (tx.settlementAnchorKey.toLowerCase().includes(q)) return true
    if (tx.summary.toLowerCase().includes(q)) return true
    if (tx.work?.primaryArtifactKey?.toLowerCase().includes(q)) return true
    return tx.legs.some(
      (l) =>
        l.actorKey.toLowerCase().includes(q) ||
        formatExplorerActorLabel(l.actorKey, actorNames).toLowerCase().includes(q) ||
        (l.artifactKey?.toLowerCase().includes(q) ?? false)
    )
  })

  const filteredRollups = rollups.filter(
    (r) =>
      r.isPrivateRollupPublished &&
      r.privateRollupTxCount > 0 &&
      (options.family === "all" || r.family === options.family)
  )

  const stats = options.stats ?? deriveStatsFromTransactions(options.transactions, rollups)
  const dataflowSpec =
    options.dataflowSpec ??
    projectExplorerOverviewToDataflowGraph({
      transactions: filteredTransactions,
      rollups: filteredRollups,
      actors: options.actors
    })
  const topology =
    options.topology ??
    projectExplorerToSplineTopology(filteredTransactions, actorNames, filteredRollups)

  const selectedUnit = dataflowSpec.units.find(
    (u) => u.id === options.dataflowState.selectedId
  )
  const selectedTopoNode: SplineGraphNode | undefined = topology.nodes.find(
    (n) => n.id === options.topologyState.selectedId
  )

  const pulseGrid = BentoGrid(h, {
    preset: "dense-metrics",
    gap: "tight",
    maxWidth: "full",
    testId: `${prefix}-pulse`,
    children: [
      BentoCard(h, {
        key: `${keyPrefix}-pulse-settled`,
        title: "Settled",
        ring: { state: "semantic", tone: "ok", decorative: true },
        padding: "compact",
        metric: {
          value: formatSats(stats.settledBitcoinSats),
          delta: `${stats.settledTxCount.toLocaleString("en-US")} tx`,
          tone: "ok"
        },
        media: BentoMetricSpark(h, {
          points: options.sparkSeries?.settled ?? [18, 32, 44, 52, 68, 84, 96],
          tone: "ok",
          testId: `${prefix}-spark-settled`
        }),
        testId: `${prefix}-card-settled`
      }),
      BentoCard(h, {
        key: `${keyPrefix}-pulse-royalties`,
        title: "Royalties",
        ring: { state: "semantic", tone: "info", decorative: true },
        padding: "compact",
        metric: {
          value: formatMsat(stats.royaltyMsatAccrued),
          delta: `${stats.tracesPurchasedCount.toLocaleString("en-US")} traces`,
          tone: "info"
        },
        media: BentoMetricSpark(h, {
          points: options.sparkSeries?.royalties ?? [12, 24, 30, 48, 62, 74, 88],
          tone: "info",
          testId: `${prefix}-spark-royalties`
        }),
        testId: `${prefix}-card-royalties`
      }),
      BentoCard(h, {
        key: `${keyPrefix}-pulse-cloud`,
        title: "Cloud",
        ring: { state: "idle", settled: true, decorative: true },
        padding: "compact",
        metric: {
          value: formatUsdMicros(stats.settledCloudUsdMicros),
          ...(stats.privateRollupTxCount > 0
            ? { delta: `${stats.privateRollupTxCount.toLocaleString("en-US")} private` }
            : {})
        },
        media: BentoMetricSpark(h, {
          points: options.sparkSeries?.cloud ?? [22, 35, 42, 55, 64, 78, 90],
          testId: `${prefix}-spark-cloud`
        }),
        testId: `${prefix}-card-cloud`
      }),
      BentoCard(h, {
        key: `${keyPrefix}-pulse-actors`,
        title: "Actors",
        ring: { state: "person", decorative: true },
        padding: "compact",
        metric: {
          value: `${stats.activeNpubs24h.toLocaleString("en-US")} npubs`,
          delta: `${stats.activeSovereignAgents} agents`
        },
        media: BentoMetricSpark(h, {
          points: options.sparkSeries?.actors ?? [20, 40, 50, 60, 75, 85, 100],
          kind: "bars",
          testId: `${prefix}-spark-actors`
        }),
        testId: `${prefix}-card-actors`
      })
    ]
  })

  const resolveUnitActorKey = (unit: DataflowUnit): string | null => {
    if (unit.id.startsWith("source:") && !unit.id.includes("private") && !unit.id.includes("cloud")) {
      return unit.id.slice("source:".length)
    }
    if (unit.id.startsWith("sink:") && !unit.id.startsWith("sink:art:") && !unit.id.includes("redacted") && !unit.id.includes("private") && !unit.id.includes("l3-")) {
      const rest = unit.id.slice("sink:".length)
      return rest.split(":")[0] ?? null
    }
    return null
  }

  const dataflowStage = DataflowGraph(h, {
    label: "Network dataflow",
    spec: dataflowSpec,
    state: options.dataflowState,
    compact: options.compact,
    allowListToggle: true,
    onState: options.onDataflowState,
    inspector:
      selectedUnit !== undefined
        ? (() => {
            const actorSlug = resolveUnitActorKey(selectedUnit)
            const href =
              actorSlug !== null
                ? (options.actorHref?.(actorSlug) ?? `/explorer/actor/${encodeURIComponent(actorSlug)}`)
                : undefined
            return buildUnitInspectorPanel(h, {
              keyPrefix: `${keyPrefix}-df-inspect`,
              unit: selectedUnit,
              advancedOpen: options.inspectorAdvancedOpen === true,
              onAdvancedOpenChange:
                options.onInspectorAdvancedOpenChange ?? (() => undefined),
              ...(actorSlug !== null && options.onSelectActor
                ? {
                    action: {
                      label: "View actor",
                      onPress: options.onSelectActor(actorSlug)
                    }
                  }
                : href !== undefined
                  ? { link: { label: "View actor", href } }
                  : {}),
              testId: `${prefix}-dataflow-inspect`
            })
          })()
        : undefined,
    testId: `${prefix}-dataflow`
  })

  const topologyStage = SplineGraph(h, {
    label: "Peer topology",
    nodes: topology.nodes,
    edges: topology.edges,
    rootId: topology.rootId,
    state: options.topologyState,
    compact: options.compact,
    onState: options.onTopologyState,
    inspector:
      selectedTopoNode !== undefined
        ? h.div.class("oa-explorer-inspector-stack").children(
            SplineGraphInspector(h, {
              key: `${keyPrefix}-topo-inspect-${selectedTopoNode.id}`,
              card: {
                name: clampWords(selectedTopoNode.label, 3),
                ring: splineGraphInspectorRing(selectedTopoNode),
                bullets: toInspectorBullets([
                  selectedTopoNode.group === "sovereign"
                    ? "Sovereign agent"
                    : selectedTopoNode.group === "private"
                      ? "Aggregated privacy tier"
                      : "Network peer"
                ])
              },
              testId: `${prefix}-topology-inspect`
            }),
            renderInspectorAdvancedMeta(h, {
              keyPrefix: `${keyPrefix}-topo-${selectedTopoNode.id}`,
              open: options.inspectorAdvancedOpen === true,
              onOpenChange:
                options.onInspectorAdvancedOpenChange ?? (() => undefined),
              items: [{ label: "Node ID", value: selectedTopoNode.id }],
              testId: `${prefix}-topology-inspect-advanced`
            })
          )
        : undefined,
    testId: `${prefix}-topology`
  })

  const compactCorridorParty = (label: string): string => {
    switch (label) {
      case "Genesis pool":
        return "Genesis"
      case "Training pool":
        return "Training"
      case "Sponsorship pool":
        return "Sponsor"
      case "Protocol pool":
        return "Pool"
      case "Redacted party":
        return "Redacted"
      case "Private peers":
        return "Private"
      default:
        return clampWords(label, 1)
    }
  }

  const txRows: Array<UiSlot<Msg>> = filteredTransactions.map((tx) => {
    const debits = tx.legs.filter((l) => l.direction === "debit")
    const credits = tx.legs.filter((l) => l.direction !== "debit" && l.direction !== "fee")
    const payerLabel =
      debits[0] !== undefined
        ? compactCorridorParty(formatExplorerActorLabel(debits[0].actorKey, actorNames))
        : "Payer"
    const payeeSummary =
      credits.length === 0
        ? "Network"
        : credits.length === 1
          ? compactCorridorParty(formatExplorerActorLabel(credits[0]!.actorKey, actorNames))
          : `${credits.length} payees`

    const hasRedactedActor =
      tx.disclosureLevel === "L2_public_redacted" ||
      tx.legs.some(
        (l) => l.actorKey === "redacted" || l.legDisclosureLevel === "L2_public_redacted"
      )

    const cleanSummary = singleMidDotSafe(tx.summary)
    const subtitle =
      cleanSummary.length > 0
        ? `${EXPLORER_TX_KIND_LABELS[tx.txKind]} · ${cleanSummary}`
        : EXPLORER_TX_KIND_LABELS[tx.txKind]

    const controlSlot: UiSlot<Msg> | undefined = hasRedactedActor
      ? RedactedText(h, {
          key: `${keyPrefix}-redacted-${tx.txId}`,
          props: {
            value: "redacted_party",
            ariaLabel: "Redacted counterparty",
            testId: `${prefix}-redacted-${tx.txId}`
          }
        })
      : options.nowMs !== undefined && tx.settledAtMs > 0
        ? h.span
            .class("oa-explorer-time")
            .children(formatWalletRelativeTime(Math.floor(tx.settledAtMs / 1000), options.nowMs))
        : undefined

    const href = options.txHref
      ? options.txHref(tx.txId)
      : `/explorer/tx/${encodeURIComponent(tx.txId)}`

    return Row(h, {
      key: `tx-${tx.txId}`,
      ring: txStatusRing(tx),
      pair: {
        primary: `${payerLabel} → ${payeeSummary}`,
        muted: `${formatExplorerTxAmount(tx)} · ${formatExplorerRailLabel(tx.rail)}`
      },
      subtitle,
      href,
      ...(options.onSelectTx ? { onSelect: options.onSelectTx(tx.txId) } : {}),
      ...(controlSlot !== undefined ? { control: controlSlot } : {}),
      testId: `${prefix}-tx-${tx.txId}`,
      mainTestId: `${prefix}-tx-link-${tx.txId}`
    })
  })

  const rollupRows: Array<UiSlot<Msg>> = filteredRollups.map((bucket) => {
    const rollupUnit =
      bucket.privateRollupUsdMicros > 0 && bucket.privateRollupSats === 0
        ? "usd_micros"
        : "sats"
    const rollupAmount = formatExplorerAmount({
      amountSats: bucket.privateRollupSats,
      amountMsat: bucket.privateRollupMsat,
      amountUsdMicros: bucket.privateRollupUsdMicros,
      primaryUnit: rollupUnit
    })
    return Row(h, {
      key: `rollup-${bucket.bucketKey}`,
      ring: {
        state: "phase",
        phases: 2,
        label: "Confidential rollup",
        testId: `${prefix}-rollup-ring-${bucket.bucketKey}`
      },
      pair: {
        primary: "Confidential rollup",
        muted: `${bucket.privateRollupTxCount.toLocaleString("en-US")} turns`
      },
      subtitle: `${rollupAmount} · ${formatExplorerRailLabel(bucket.rail)}`,
      testId: `${prefix}-rollup-${bucket.bucketKey}`
    })
  })

  const allFeedRows = [...txRows, ...rollupRows]

  return h.section
    .class(
      options.className
        ? `oa-explorer-surface ${options.className}`
        : "oa-explorer-surface"
    )
    .attrs({
      "data-view-mode": options.viewMode,
      "data-family": options.family,
      "data-testid": prefix
    })
    .children(
      h.header.class("oa-explorer-header").children(
        h.h1.class("oa-explorer-title").children("Explorer"),
        SegmentedControl(h, {
          key: `${keyPrefix}-mode`,
          value: options.viewMode,
          ariaLabel: "Explorer view",
          size: "sm",
          testId: `${prefix}-mode`,
          onChange: (next) => options.onViewModeChange(next as ExplorerViewMode),
          options: [
            { value: "dataflow", label: "Dataflow" },
            { value: "topology", label: "Topology" },
            { value: "list", label: "List" }
          ]
        })
      ),
      pulseGrid,
      h.div.class("oa-explorer-toolbar").children(
        Input(h, {
          value: options.searchQuery,
          placeholder: "npub, tx, or module",
          startAdornment: Icon(h, { name: "search", size: 14 }),
          size: "sm",
          ariaLabel: "Search transactions",
          onInput: options.onSearchInput,
          testId: `${prefix}-search`
        }),
        Tabs(h, {
          key: `${keyPrefix}-family-tabs`,
          value: options.family,
          size: "sm",
          className: "oa-explorer-tabs",
          testId: `${prefix}-family`,
          onSelect: (next) => options.onFamilyChange(next as ExplorerFamilyTab),
          tabs: EXPLORER_FAMILY_TAB_ITEMS.map((item) => ({
            value: item.value,
            label: item.label,
            panel: () => null
          }))
        })
      ),
      options.viewMode === "dataflow"
        ? h.div
            .class("oa-explorer-stage-frame")
            .attrs({ "data-testid": `${prefix}-stage-dataflow` })
            .children(dataflowStage)
        : options.viewMode === "topology"
          ? h.div
              .class("oa-explorer-stage-frame")
              .attrs({ "data-testid": `${prefix}-stage-topology` })
              .children(topologyStage)
          : null,
      h.div.class("oa-explorer-feed").children(
        h.h2.class("oa-explorer-section-title").children("Transactions"),
        allFeedRows.length === 0
          ? EmptyMessage(h, {
              title: "No transactions",
              attrs: { "data-testid": `${prefix}-empty` }
            })
          : RowList(h, {
              label: "Transactions",
              testId: `${prefix}-feed`,
              children: allFeedRows
            }),
        options.hasMore || options.markdownHref
          ? h.footer.class("oa-explorer-footer").children(
              options.hasMore
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    loading: options.loadingMore === true,
                    onClick: options.onLoadMore,
                    attrs: { "data-testid": `${prefix}-load-more` },
                    children: "Load more"
                  })
                : h.span(),
              options.markdownHref
                ? ButtonLink(h, {
                    href: options.markdownHref,
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    attrs: { "data-testid": `${prefix}-markdown-link` },
                    children: "Markdown"
                  })
                : null
            )
          : null
      )
    )
}

// ---------------------------------------------------------------------------
// 2. ExplorerTxDetailSurface
// ---------------------------------------------------------------------------

export interface ExplorerTxDetailSurfaceOptions<Msg> {
  readonly keyPrefix?: string | undefined
  readonly tx: ExplorerTransactionV1
  readonly actorNames?: Readonly<Record<string, string>> | undefined
  readonly viewMode?: ExplorerDetailViewMode | undefined
  readonly onViewModeChange?: ((mode: ExplorerDetailViewMode) => Msg) | undefined
  readonly dataflowState: DataflowGraphState
  readonly onDataflowState: (state: DataflowGraphState) => Msg
  readonly inspectorAdvancedOpen?: boolean | undefined
  readonly onInspectorAdvancedOpenChange?: ((open: boolean) => Msg | undefined) | undefined
  readonly advancedOpen: boolean
  readonly onAdvancedOpenChange: (open: boolean) => Msg | undefined
  readonly onSelectActor?: ((actorKey: string) => Msg) | undefined
  readonly onSelectArtifact?: ((artifactKey: string) => Msg) | undefined
  readonly actorHref?: ((actorKey: string) => string) | undefined
  readonly artifactHref?: ((artifactKey: string) => string) | undefined
  readonly compact?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ExplorerTxDetailSurface = <Msg>(
  h: Html.H<Msg>,
  options: ExplorerTxDetailSurfaceOptions<Msg>
) => {
  const tx = options.tx
  const prefix = options.testId ?? "explorer-tx-detail"
  const keyPrefix = options.keyPrefix ?? `${prefix}-${tx.txId}`
  const viewMode = options.viewMode ?? "dataflow"
  const spec = projectExplorerTxToDataflowGraph(tx, options.actorNames)
  const selectedUnit = spec.units.find((u) => u.id === options.dataflowState.selectedId)
  const equation = formatExplorerConservationEquation(tx)

  const legRows: Array<UiSlot<Msg>> = tx.legs.map((leg) => {
    const actorDisplay = formatExplorerActorLabel(leg.actorKey, options.actorNames)
    const navigableActor = isNavigableActorKey(leg.actorKey)
    const actorUrl = navigableActor
      ? (options.actorHref?.(leg.actorKey) ??
          `/explorer/actor/${encodeURIComponent(leg.actorKey)}`)
      : undefined
    const legAmount = formatExplorerAmount({
      amountSats: leg.amountSats,
      amountMsat: leg.amountMsat,
      amountUsdMicros: leg.amountUsdMicros,
      amountBand: leg.amountBand ?? tx.amountBand,
      primaryUnit: tx.primaryUnit,
      sign:
        leg.direction === "debit"
          ? "-"
          : leg.status === "withheld_strike" || leg.amountBand
            ? ""
            : "+"
    })

    const isRedacted =
      leg.actorKey === "redacted" || leg.legDisclosureLevel === "L2_public_redacted"

    const controlSlot: UiSlot<Msg> | undefined = isRedacted
      ? RedactedText(h, {
          key: `${keyPrefix}-leg-redacted-${leg.legIdx}`,
          props: {
            value: "redacted_party",
            ariaLabel: "Redacted leg party",
            testId: `${prefix}-leg-redacted-${leg.legIdx}`
          }
        })
      : leg.artifactKey !== null
        ? ButtonLink(h, {
            href:
              options.artifactHref?.(leg.artifactKey) ??
              `/explorer/artifact/${encodeURIComponent(leg.artifactKey)}`,
            color: "secondary",
            variant: "ghost",
            size: "2xs",
            ...(options.onSelectArtifact
              ? { onClick: options.onSelectArtifact(leg.artifactKey) }
              : {}),
            attrs: { "data-testid": `${prefix}-leg-artifact-${leg.legIdx}` },
            children: "View artifact"
          })
        : undefined

    const subText = leg.artifactKey
      ? `${legAmount} · ${formatExplorerArtifactShortLabel(leg.artifactKey)}`
      : legAmount

    return Row(h, {
      key: `leg-${leg.legIdx}`,
      ring: legStatusRing(tx, leg),
      pair: {
        primary: actorDisplay,
        muted: `${formatExplorerRoleLabel(leg.role)} · ${formatBpsPercent(leg.shareBps)}`
      },
      subtitle: subText,
      ...(actorUrl !== undefined ? { href: actorUrl } : {}),
      ...(navigableActor && options.onSelectActor
        ? { onSelect: options.onSelectActor(leg.actorKey) }
        : {}),
      ...(controlSlot !== undefined ? { control: controlSlot } : {}),
      testId: `${prefix}-leg-${leg.legIdx}`,
      mainTestId: `${prefix}-leg-actor-${leg.legIdx}`
    })
  })

  return h.section
    .class(
      options.className
        ? `oa-explorer-detail ${options.className}`
        : "oa-explorer-detail"
    )
    .attrs({
      "data-view-mode": viewMode,
      "data-testid": prefix
    })
    .children(
      h.header.class("oa-explorer-header").children(
        h.div.class("oa-explorer-title-group").children(
          RingGlyph(h, txStatusRing(tx)),
          h.h1.class("oa-explorer-title").children(EXPLORER_TX_KIND_LABELS[tx.txKind]),
          InlinePair(h, {
            primary: formatExplorerTxAmount(tx),
            muted: formatExplorerRailLabel(tx.rail)
          })
        ),
        h.div.class("oa-explorer-header-controls").children(
          h.code.class("oa-explorer-code").children(tx.txId),
          CopyButton(h, {
            key: `${keyPrefix}-copy-txid`,
            props: {
              copyValue: tx.txId,
              label: "Copy ID",
              size: "xs",
              variant: "ghost",
              color: "secondary",
              testId: `${prefix}-copy-id`
            }
          }),
          options.onViewModeChange !== undefined
            ? WordSwitcher(h, {
                key: `${keyPrefix}-detail-switcher`,
                label: "Transaction view",
                value: viewMode,
                onSelect: options.onViewModeChange,
                words: [
                  { value: "dataflow", word: "Dataflow" },
                  { value: "list", word: "List" }
                ],
                testId: `${prefix}-switcher`
              })
            : null
        )
      ),
      viewMode === "dataflow"
        ? h.div.class("oa-explorer-stage-frame").children(
            DataflowGraph(h, {
              label: EXPLORER_TX_KIND_LABELS[tx.txKind],
              spec,
              state: options.dataflowState,
              compact: options.compact,
              allowListToggle: false,
              onState: options.onDataflowState,
              inspector:
                selectedUnit !== undefined
                  ? buildUnitInspectorPanel(h, {
                      keyPrefix: `${keyPrefix}-tx-inspect`,
                      unit: selectedUnit,
                      advancedOpen: options.inspectorAdvancedOpen === true,
                      onAdvancedOpenChange:
                        options.onInspectorAdvancedOpenChange ?? (() => undefined),
                      testId: `${prefix}-dataflow-inspect`
                    })
                  : undefined,
              testId: `${prefix}-dataflow`
            })
          )
        : null,
      h.div.class("oa-explorer-legs").children(
        h.h2.class("oa-explorer-section-title").children("Who paid whom"),
        RowList(h, {
          label: "Who paid whom",
          testId: `${prefix}-legs`,
          children: legRows
        }),
        Advanced(h, {
          key: `${keyPrefix}-tx-advanced`,
          open: options.advancedOpen,
          onOpenChange: options.onAdvancedOpenChange,
          label: "Advanced",
          testId: `${prefix}-advanced`,
          children: h.div.class("oa-explorer-advanced-body").children(
            h.dl.class("oa-explorer-meta-list").children(
              h.div.class("oa-explorer-meta-row").children(
                h.dt.class("oa-explorer-meta-label").children("Conservation"),
                h.dd.class("oa-explorer-meta-value").children(
                  h.code
                    .class("oa-explorer-code")
                    .attrs({ "data-testid": `${prefix}-conservation-eq` })
                    .children(equation)
                )
              ),
              h.div.class("oa-explorer-meta-row").children(
                h.dt.class("oa-explorer-meta-label").children("Anchor"),
                h.dd.class("oa-explorer-meta-value").children(
                  h.code.class("oa-explorer-code").children(tx.settlementAnchorKey),
                  CopyButton(h, {
                    key: `${keyPrefix}-copy-anchor`,
                    props: {
                      copyValue: tx.settlementAnchorKey,
                      size: "2xs",
                      variant: "ghost",
                      color: "secondary",
                      ariaLabel: "Copy settlement anchor",
                      testId: `${prefix}-copy-anchor`
                    }
                  })
                )
              ),
              ...tx.proofs.map((proof, idx) =>
                h.div.key(`proof-${idx}`).class("oa-explorer-meta-row").children(
                  h.dt.class("oa-explorer-meta-label").children("Proof"),
                  h.dd.class("oa-explorer-meta-value").children(
                    h.code.class("oa-explorer-code").children(proof.ref),
                    CopyButton(h, {
                      key: `${keyPrefix}-copy-proof-${idx}`,
                      props: {
                        copyValue: proof.ref,
                        size: "2xs",
                        variant: "ghost",
                        color: "secondary",
                        ariaLabel: "Copy proof reference",
                        testId: `${prefix}-copy-proof-${idx}`
                      }
                    })
                  )
                )
              )
            ),
            h.h3.class("oa-explorer-section-title").children("Raw JSON"),
            CodeBlock(h, {
              code: JSON.stringify(tx, null, 2),
              language: "json",
              keyPrefix: `${keyPrefix}-raw-json`,
              testId: `${prefix}-raw-json`
            })
          )
        })
      )
    )
}

// ---------------------------------------------------------------------------
// 3. ExplorerActorSurface
// ---------------------------------------------------------------------------

export interface ExplorerActorSurfaceOptions<Msg> {
  readonly keyPrefix?: string | undefined
  readonly actor: ExplorerActorSummary
  readonly legs: ReadonlyArray<ExplorerTransactionLeg>
  readonly actorNames?: Readonly<Record<string, string>> | undefined
  readonly dataflowState: DataflowGraphState
  readonly onDataflowState: (state: DataflowGraphState) => Msg
  readonly inspectorAdvancedOpen?: boolean | undefined
  readonly onInspectorAdvancedOpenChange?: ((open: boolean) => Msg | undefined) | undefined
  readonly advancedOpen: boolean
  readonly onAdvancedOpenChange: (open: boolean) => Msg | undefined
  readonly onSelectCounterparty?: ((actorKey: string) => Msg) | undefined
  readonly onSelectArtifact?: ((artifactKey: string) => Msg) | undefined
  readonly actorHref?: ((actorKey: string) => string) | undefined
  readonly artifactHref?: ((artifactKey: string) => string) | undefined
  readonly compact?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ExplorerActorSurface = <Msg>(
  h: Html.H<Msg>,
  options: ExplorerActorSurfaceOptions<Msg>
) => {
  const actor = options.actor
  const prefix = options.testId ?? "explorer-actor"
  const keyPrefix = options.keyPrefix ?? `${prefix}-${actor.actorKey}`
  const spec = projectExplorerActorToDataflowGraph(actor, options.legs, options.actorNames)
  const selectedUnit = spec.units.find((u) => u.id === options.dataflowState.selectedId)
  const primaryId = actor.npub ?? actor.actorKey

  const actorRing: RingGlyphOptions =
    actor.actorKind === "sovereign_agent"
      ? { state: "semantic", tone: "ok", label: "Sovereign agent" }
      : actor.actorKind === "developer_wallet"
        ? { state: "person", label: "Developer" }
        : { state: "idle", label: "Actor" }

  const metaItems: Array<MetaCodeItem> = [{ label: "Actor key", value: actor.actorKey }]
  if (actor.npub) metaItems.push({ label: "Npub", value: actor.npub })
  if (actor.taprootAddress) metaItems.push({ label: "Taproot", value: actor.taprootAddress })
  if (actor.sparkAddressPrefix) metaItems.push({ label: "Spark", value: actor.sparkAddressPrefix })

  return h.section
    .class(
      options.className
        ? `oa-explorer-detail ${options.className}`
        : "oa-explorer-detail"
    )
    .attrs({ "data-testid": prefix })
    .children(
      h.header.class("oa-explorer-header").children(
        h.div.class("oa-explorer-title-group").children(
          RingGlyph(h, actorRing),
          h.h1.class("oa-explorer-title").children(clampWords(actor.displayName, 4))
        ),
        h.div.class("oa-explorer-header-controls").children(
          h.code.class("oa-explorer-code").children(primaryId),
          CopyButton(h, {
            key: `${keyPrefix}-copy-npub`,
            props: {
              copyValue: primaryId,
              label: actor.npub ? "Copy npub" : "Copy ID",
              size: "xs",
              variant: "ghost",
              color: "secondary",
              testId: `${prefix}-copy-id`
            }
          })
        )
      ),
      BentoGrid(h, {
        preset: "dense-metrics",
        gap: "tight",
        maxWidth: "full",
        testId: `${prefix}-metrics`,
        children: [
          BentoCard(h, {
            key: `${keyPrefix}-treasury`,
            title: actor.treasuryBalanceSats !== null ? "Treasury" : "Received",
            padding: "compact",
            metric: {
              value: formatSats(actor.treasuryBalanceSats ?? actor.totalReceivedSats),
              tone: "ok"
            },
            testId: `${prefix}-card-treasury`
          }),
          BentoCard(h, {
            key: `${keyPrefix}-earned`,
            title: "Earned",
            padding: "compact",
            metric: { value: formatSats(actor.totalEarnedSats), tone: "info" },
            testId: `${prefix}-card-earned`
          }),
          BentoCard(h, {
            key: `${keyPrefix}-sent`,
            title: "Sent",
            padding: "compact",
            metric: { value: formatSats(actor.totalSentSats) },
            testId: `${prefix}-card-sent`
          }),
          BentoCard(h, {
            key: `${keyPrefix}-turns`,
            title: "Turns",
            padding: "compact",
            metric: { value: actor.txCount.toLocaleString("en-US") },
            testId: `${prefix}-card-turns`
          })
        ]
      }),
      h.div.class("oa-explorer-stage-frame").children(
        DataflowGraph(h, {
          label: actor.displayName,
          spec,
          state: options.dataflowState,
          compact: options.compact,
          allowListToggle: false,
          onState: options.onDataflowState,
          inspector:
            selectedUnit !== undefined
              ? buildUnitInspectorPanel(h, {
                  keyPrefix: `${keyPrefix}-actor-inspect`,
                  unit: selectedUnit,
                  advancedOpen: options.inspectorAdvancedOpen === true,
                  onAdvancedOpenChange:
                    options.onInspectorAdvancedOpenChange ?? (() => undefined),
                  testId: `${prefix}-dataflow-inspect`
                })
              : undefined,
          testId: `${prefix}-dataflow`
        })
      ),
      h.div.class("oa-explorer-legs").children(
        h.h2.class("oa-explorer-section-title").children("Activity"),
        options.legs.length === 0
          ? EmptyMessage(h, { title: "No activity", attrs: { "data-testid": `${prefix}-empty` } })
          : RowList(h, {
              label: "Activity",
              testId: `${prefix}-activity`,
              children: options.legs.map((leg) => {
                const cpKey = leg.counterpartyActorKey
                const cpLabel = cpKey
                  ? formatExplorerActorLabel(cpKey, options.actorNames)
                  : formatExplorerRoleLabel(leg.role)
                const amt = formatExplorerAmount({
                  amountSats: leg.amountSats,
                  amountMsat: leg.amountMsat,
                  amountUsdMicros: leg.amountUsdMicros,
                  amountBand: leg.amountBand,
                  sign: leg.direction === "credit" ? "+" : "-"
                })
                return Row(h, {
                  key: `actor-leg-${leg.legIdx}`,
                  ring: legStatusRing({ verificationTier: "tier_3_rail_or_share2_verified" }, leg),
                  pair: {
                    primary: cpLabel,
                    muted: `${formatExplorerRoleLabel(leg.role)} · ${amt}`
                  },
                  ...(cpKey && isNavigableActorKey(cpKey)
                    ? {
                        href:
                          options.actorHref?.(cpKey) ??
                          `/explorer/actor/${encodeURIComponent(cpKey)}`,
                        ...(options.onSelectCounterparty
                          ? { onSelect: options.onSelectCounterparty(cpKey) }
                          : {})
                      }
                    : {}),
                  ...(leg.artifactKey !== null
                    ? {
                        control: ButtonLink(h, {
                          href:
                            options.artifactHref?.(leg.artifactKey) ??
                            `/explorer/artifact/${encodeURIComponent(leg.artifactKey)}`,
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          ...(options.onSelectArtifact
                            ? { onClick: options.onSelectArtifact(leg.artifactKey) }
                            : {}),
                          children: "View artifact"
                        })
                      }
                    : {}),
                  testId: `${prefix}-leg-${leg.legIdx}`
                })
              })
            }),
        renderInspectorAdvancedMeta(h, {
          keyPrefix: `${keyPrefix}-actor-meta`,
          open: options.advancedOpen,
          onOpenChange: options.onAdvancedOpenChange,
          items: metaItems,
          testId: `${prefix}-advanced`
        })
      )
    )
}

// ---------------------------------------------------------------------------
// 4. ExplorerArtifactSurface
// ---------------------------------------------------------------------------

export interface ExplorerArtifactSurfaceOptions<Msg> {
  readonly keyPrefix?: string | undefined
  readonly artifact: ExplorerArtifactSummary
  readonly dataflowState: DataflowGraphState
  readonly onDataflowState: (state: DataflowGraphState) => Msg
  readonly inspectorAdvancedOpen?: boolean | undefined
  readonly onInspectorAdvancedOpenChange?: ((open: boolean) => Msg | undefined) | undefined
  readonly advancedOpen: boolean
  readonly onAdvancedOpenChange: (open: boolean) => Msg | undefined
  readonly onSelectActor?: ((actorKey: string) => Msg) | undefined
  readonly actorHref?: ((actorKey: string) => string) | undefined
  readonly compact?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const ExplorerArtifactSurface = <Msg>(
  h: Html.H<Msg>,
  options: ExplorerArtifactSurfaceOptions<Msg>
) => {
  const artifact = options.artifact
  const prefix = options.testId ?? "explorer-artifact"
  const keyPrefix = options.keyPrefix ?? `${prefix}-${artifact.artifactKey}`
  const spec = projectExplorerArtifactToDataflowGraph(artifact)
  const selectedUnit = spec.units.find((u) => u.id === options.dataflowState.selectedId)
  const totalShareBps = artifact.contributors.reduce((s, c) => s + c.shareBps, 0)

  return h.section
    .class(
      options.className
        ? `oa-explorer-detail ${options.className}`
        : "oa-explorer-detail"
    )
    .attrs({ "data-testid": prefix })
    .children(
      h.header.class("oa-explorer-header").children(
        h.div.class("oa-explorer-title-group").children(
          RingGlyph(h, { state: "semantic", tone: "info", label: "Artifact" }),
          h.h1.class("oa-explorer-title").children(clampWords(artifact.label, 4))
        ),
        h.div.class("oa-explorer-header-controls").children(
          h.code.class("oa-explorer-code").children(artifact.artifactKey),
          CopyButton(h, {
            key: `${keyPrefix}-copy-artifact`,
            props: {
              copyValue: artifact.artifactKey,
              label: "Copy ID",
              size: "xs",
              variant: "ghost",
              color: "secondary",
              testId: `${prefix}-copy-id`
            }
          })
        )
      ),
      BentoGrid(h, {
        preset: "dense-metrics",
        gap: "tight",
        maxWidth: "full",
        testId: `${prefix}-metrics`,
        children: [
          BentoCard(h, {
            key: `${keyPrefix}-sats`,
            title: "Earned",
            padding: "compact",
            metric: { value: formatSats(artifact.totalSats), tone: "ok" },
            testId: `${prefix}-card-sats`
          }),
          BentoCard(h, {
            key: `${keyPrefix}-msat`,
            title: "Royalties",
            padding: "compact",
            metric: { value: formatMsat(artifact.totalMsat), tone: "info" },
            testId: `${prefix}-card-msat`
          }),
          BentoCard(h, {
            key: `${keyPrefix}-usd`,
            title: "Cloud",
            padding: "compact",
            metric: { value: formatUsdMicros(artifact.totalUsdMicros) },
            testId: `${prefix}-card-usd`
          }),
          BentoCard(h, {
            key: `${keyPrefix}-uses`,
            title: "Uses",
            padding: "compact",
            metric: { value: artifact.txCount.toLocaleString("en-US") },
            testId: `${prefix}-card-uses`
          })
        ]
      }),
      h.div.class("oa-explorer-stage-frame").children(
        DataflowGraph(h, {
          label: artifact.label,
          spec,
          state: options.dataflowState,
          compact: options.compact,
          allowListToggle: false,
          onState: options.onDataflowState,
          inspector:
            selectedUnit !== undefined
              ? buildUnitInspectorPanel(h, {
                  keyPrefix: `${keyPrefix}-art-inspect`,
                  unit: selectedUnit,
                  advancedOpen: options.inspectorAdvancedOpen === true,
                  onAdvancedOpenChange:
                    options.onInspectorAdvancedOpenChange ?? (() => undefined),
                  testId: `${prefix}-dataflow-inspect`
                })
              : undefined,
          testId: `${prefix}-dataflow`
        })
      ),
      h.div.class("oa-explorer-legs").children(
        h.h2.class("oa-explorer-section-title").children("Contributors"),
        RowList(h, {
          label: "Contributors",
          testId: `${prefix}-contributors`,
          children: artifact.contributors.map((contributor, idx) => {
            const isRedacted = contributor.actorKey === "redacted"
            const navigable = isNavigableActorKey(contributor.actorKey)
            const earnedText = formatExplorerAmount({
              amountSats: contributor.earnedSats > 0 ? contributor.earnedSats : null,
              amountMsat: contributor.earnedMsat > 0 ? contributor.earnedMsat : null,
              amountUsdMicros:
                contributor.earnedUsdMicros > 0 ? contributor.earnedUsdMicros : null,
              primaryUnit:
                contributor.earnedUsdMicros > 0 && contributor.earnedMsat === 0
                  ? "usd_micros"
                  : contributor.earnedMsat > 0 && contributor.earnedSats === 0
                    ? "msat"
                    : "sats",
              sign: "+"
            })
            return Row(h, {
              key: `contrib-${idx}`,
              ring: {
                state: isRedacted ? "idle" : "semantic",
                tone:
                  contributor.role === "cartridge_author" ||
                  contributor.role === "trace_contributor"
                    ? "info"
                    : "ok",
                label: formatExplorerRoleLabel(contributor.role)
              },
              pair: {
                primary: isRedacted ? "Redacted party" : contributor.displayName,
                muted: `${formatExplorerRoleLabel(contributor.role)} · ${formatBpsPercent(contributor.shareBps)}`
              },
              subtitle: earnedText,
              ...(navigable
                ? {
                    href:
                      options.actorHref?.(contributor.actorKey) ??
                      `/explorer/actor/${encodeURIComponent(contributor.actorKey)}`,
                    ...(options.onSelectActor
                      ? { onSelect: options.onSelectActor(contributor.actorKey) }
                      : {})
                  }
                : {}),
              ...(isRedacted
                ? {
                    control: RedactedText(h, {
                      key: `${keyPrefix}-contrib-redacted-${idx}`,
                      props: {
                        value: "redacted_party",
                        ariaLabel: "Redacted contributor",
                        testId: `${prefix}-contrib-redacted-${idx}`
                      }
                    })
                  }
                : {}),
              testId: `${prefix}-contributor-${idx}`
            })
          })
        }),
        Advanced(h, {
          key: `${keyPrefix}-art-advanced`,
          open: options.advancedOpen,
          onOpenChange: options.onAdvancedOpenChange,
          label: "Advanced",
          testId: `${prefix}-advanced`,
          children: h.div.class("oa-explorer-advanced-body").children(
            h.dl.class("oa-explorer-meta-list").children(
              h.div.class("oa-explorer-meta-row").children(
                h.dt.class("oa-explorer-meta-label").children("Attribution"),
                h.dd.class("oa-explorer-meta-value").children(
                  h.code
                    .class("oa-explorer-code")
                    .children(`${totalShareBps.toLocaleString("en-US")} bps`)
                )
              )
            ),
            h.h3.class("oa-explorer-section-title").children("Raw JSON"),
            CodeBlock(h, {
              code: JSON.stringify(artifact, null, 2),
              language: "json",
              keyPrefix: `${keyPrefix}-art-json`,
              testId: `${prefix}-raw-json`
            })
          )
        })
      )
    )
}
