import { UiSchema } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  MeshApiKeySummarySchema,
  MeshEarnStatusSchema,
  MeshForgeJobSchema,
  MeshForgePublishResponseSchema,
  MeshOverviewSchema,
  MeshPirateFacePyramidResponseSchema,
  MeshPirateFaceSearchItemSchema,
  MeshPrivacyTierSchema,
  MeshRemoteSwarmControlOpSchema,
  MeshTopologySchema
} from "@openagentsinc/shared/mesh.ts"
import type {
  DevWalletBackupStatus,
  DevWalletExitExport,
  DevWalletP2mrSweepResult,
  DevWalletPayResponse,
  DevWalletQuoteResponse,
  DevWalletReceiptItem,
  DevWalletReceiveResponse,
  DevWalletStatus
} from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import {
  MeshWalletView,
  MeshWorkspaceView,
  type MeshForgeFilter,
  type MeshForgeMode,
  type MeshNetworkSubView,
  type MeshWalletBusyAction,
  type MeshWorkspaceTab
} from "@openagentsinc/ui/desktop-kit"
import { SplineGraphState } from "@openagentsinc/ui"
import {
  renderSwarmReadOnlyMonitor,
  type SwarmMonitorHostEntry
} from "../app/views/swarmReadOnlyView.ts"
import { SwarmShowcasePage } from "./SwarmShowcasePage.ts"
import {
  buildPlaygroundDeepLink,
  MeshCreditLedgerEntrySchema,
  meshEarnModeSummary,
  microsToCents,
  projectApiKeyToUi,
  projectEarnActivity,
  projectEarnClasses,
  projectForgeJobToUi,
  projectLedgerEntryToUi,
  projectOverviewToUi,
  projectSupportedModelsToOptions,
  projectTopologyToUi
} from "../slices/MeshSlice.ts"

export const MeshTabLiteral = Schema.Literals([
  "earn",
  "network",
  "playground",
  "forge",
  "api",
  "credits",
  "wallet"
])

export const MeshNetworkSubViewLiteral = Schema.Literals(["graph", "dataflow", "swarm", "fleets"])
export const MeshForgeFilterLiteral = Schema.Literals(["all", "running", "done", "failed"])
export const MeshForgeModeLiteral = Schema.Literals(["Surgical LoRA", "JSONL Fine-Tune"])
export const WalletRailLiteral = Schema.Literals(["lightning", "spark", "bitcoin"])
export const WalletBusyLiteral = Schema.Literals([
  "refresh",
  "receive",
  "quote",
  "pay",
  "export-exit",
  "p2mr"
])

const NoticeSchema = Schema.Struct({
  tone: Schema.Literals(["success", "warning", "danger", "info", "primary"]),
  text: Schema.String
})

const NewlyMintedKeySchema = Schema.Struct({
  secret: Schema.String,
  label: Schema.String
})

export const MeshPageProps = Schema.Struct({
  routeTab: Schema.String,
  authenticated: Schema.Boolean,
  authChecked: Schema.Boolean,
  isDesktop: Schema.Boolean,
  embedded: Schema.optional(Schema.Boolean),
  initialNetworkSubView: Schema.optional(MeshNetworkSubViewLiteral)
})
export type MeshPageProps = typeof MeshPageProps.Type

export const MeshPageModel = Schema.Struct({
  tab: MeshTabLiteral,
  leftOpen: Schema.Boolean,
  overview: Schema.NullOr(MeshOverviewSchema),
  earnStatus: Schema.NullOr(MeshEarnStatusSchema),
  topology: Schema.NullOr(MeshTopologySchema),
  forgeJobs: Schema.Array(MeshForgeJobSchema),
  apiKeys: Schema.Array(MeshApiKeySummarySchema),
  creditsBalanceMicros: Schema.NullOr(Schema.Number),
  creditLedger: Schema.Array(MeshCreditLedgerEntrySchema),

  notice: Schema.NullOr(NoticeSchema),

  // Earn UI state
  expandedActivityId: Schema.NullOr(Schema.String),
  togglingEarning: Schema.Boolean,
  updatingClassId: Schema.NullOr(Schema.String),
  claimingRewards: Schema.Boolean,

  // Network & PirateFace UI state
  networkSubView: MeshNetworkSubViewLiteral,
  graphState: SplineGraphState,
  graphDetailsOpen: Schema.Boolean,
  seedingBusyId: Schema.NullOr(Schema.String),
  syncingFleet: Schema.Boolean,
  fleetSynced: Schema.Boolean,
  pairing: Schema.Boolean,
  pairingCode: Schema.NullOr(Schema.String),
  pfPyramid: Schema.NullOr(MeshPirateFacePyramidResponseSchema),
  pfPyramidLoading: Schema.Boolean,
  pfSearchQuery: Schema.String,
  pfSearchResults: Schema.Array(MeshPirateFaceSearchItemSchema),
  pfSearchBusy: Schema.Boolean,
  pfSearchError: Schema.NullOr(Schema.String),
  remoteSwarmBusyId: Schema.NullOr(Schema.String),
  remoteSwarmHostId: Schema.NullOr(Schema.String),
  remoteSwarmExpandedIds: Schema.Array(Schema.String),

  // Playground UI state
  pgModel: Schema.String,
  pgTier: MeshPrivacyTierSchema,
  pgTemperature: Schema.Number,
  pgMaxTokens: Schema.Number,
  pgPrompt: Schema.String,
  pgOutput: Schema.String,
  pgRunning: Schema.Boolean,
  pgRunId: Schema.Number,
  pgError: Schema.NullOr(Schema.String),
  pgTelemetry: Schema.NullOr(Schema.String),
  pgCodeOpen: Schema.Boolean,

  // Forge UI state
  forgeFilter: MeshForgeFilterLiteral,
  forgeSelectedJobId: Schema.NullOr(Schema.String),
  forgeNewJobOpen: Schema.Boolean,
  forgeNewJobName: Schema.String,
  forgeNewJobMode: MeshForgeModeLiteral,
  forgeNewJobBaseModel: Schema.String,
  forgeCreating: Schema.Boolean,
  forgePublishingJobId: Schema.NullOr(Schema.String),
  forgePublishedByJobId: Schema.Record(Schema.String, MeshForgePublishResponseSchema),

  // API keys UI state
  apiDefaultMinTier: MeshPrivacyTierSchema,
  apiCreating: Schema.Boolean,
  apiRotatingKeyId: Schema.NullOr(Schema.String),
  apiRevokingKeyId: Schema.NullOr(Schema.String),
  apiUpdatingKeyId: Schema.NullOr(Schema.String),
  apiNewlyMinted: Schema.NullOr(NewlyMintedKeySchema),

  // Credits UI state
  creditsAddingCents: Schema.NullOr(Schema.Number),

  // Feature-flagged dev wallet UI state (inactive when isDevWalletUiEnabled() === false)
  walletStatus: Schema.NullOr(Schema.Unknown),
  walletReceipts: Schema.Array(Schema.Unknown),
  walletBackup: Schema.NullOr(Schema.Unknown),
  walletBusy: Schema.NullOr(WalletBusyLiteral),
  walletNotice: Schema.NullOr(Schema.String),
  walletError: Schema.NullOr(Schema.String),
  walletReceiveRail: WalletRailLiteral,
  walletReceiveAmount: Schema.String,
  walletReceiveResult: Schema.NullOr(Schema.Unknown),
  walletSendDest: Schema.String,
  walletSendAmount: Schema.String,
  walletPendingQuote: Schema.NullOr(Schema.Unknown),
  walletLastPay: Schema.NullOr(Schema.Unknown),
  walletExpandedReceiptId: Schema.NullOr(Schema.String),
  walletAdvancedOpen: Schema.Boolean,
  walletExitExport: Schema.NullOr(Schema.Unknown),
  walletP2mrDest: Schema.String,
  walletP2mrResult: Schema.NullOr(Schema.Unknown)
})
export type MeshPageModel = typeof MeshPageModel.Type

export const MeshPageMessage = UiSchema.TaggedEnum({
  SyncedProps: { routeTab: Schema.String, authenticated: Schema.Boolean },
  ClickedTab: { tab: MeshTabLiteral },
  ToggledLeftRail: {},
  ClickedBackToChat: {},
  DismissedNotice: {},

  SettledOverview: {
    ok: Schema.Boolean,
    overview: Schema.NullOr(MeshOverviewSchema),
    error: Schema.NullOr(Schema.String)
  },

  // Earn
  SettledEarnStatus: {
    ok: Schema.Boolean,
    status: Schema.NullOr(MeshEarnStatusSchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedToggleEarning: {},
  ToggledEarnClass: { classId: Schema.String, enabled: Schema.Boolean },
  SettledEarnPrefs: {
    ok: Schema.Boolean,
    enabled: Schema.NullOr(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  ClickedClaimRewards: {},
  SettledClaimRewards: {
    ok: Schema.Boolean,
    claimedCents: Schema.Number,
    error: Schema.NullOr(Schema.String)
  },
  ToggledActivityItem: { id: Schema.String },

  // Network
  SettledTopology: {
    ok: Schema.Boolean,
    topology: Schema.NullOr(MeshTopologySchema),
    error: Schema.NullOr(Schema.String)
  },
  SelectedNetworkSubView: { sub: MeshNetworkSubViewLiteral },
  ChangedGraphState: { state: SplineGraphState },
  ChangedGraphDetailsOpen: { open: Schema.Boolean },
  ClickedNodeAction: { id: Schema.String },
  ClickedToggleSwarmSeed: { modelId: Schema.String },
  SettledToggleSwarmSeed: {
    ok: Schema.Boolean,
    modelId: Schema.String,
    seeding: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  ClickedSyncFleet: {},
  SettledSyncFleet: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },
  ClickedPairDevice: {},
  SettledPairDevice: {
    ok: Schema.Boolean,
    code: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  DismissedPairingCode: {},
  SettledPirateFacePyramid: {
    ok: Schema.Boolean,
    pyramid: Schema.NullOr(MeshPirateFacePyramidResponseSchema),
    error: Schema.NullOr(Schema.String)
  },
  ChangedPfSearchQuery: { value: Schema.String },
  ClickedPfSearch: {},
  SettledPfSearch: {
    ok: Schema.Boolean,
    results: Schema.Array(MeshPirateFaceSearchItemSchema),
    error: Schema.NullOr(Schema.String)
  },
  SelectedRemoteSwarmHost: { hostId: Schema.String },
  ToggledRemoteSwarmRow: { rowId: Schema.String },
  ClickedRemoteSwarmControl: {
    hostId: Schema.String,
    op: MeshRemoteSwarmControlOpSchema,
    torrentId: Schema.optional(Schema.String),
    btmh: Schema.optional(Schema.String),
    magnet: Schema.optional(Schema.String),
    name: Schema.optional(Schema.String)
  },
  SettledRemoteSwarmControl: {
    ok: Schema.Boolean,
    hostId: Schema.String,
    op: MeshRemoteSwarmControlOpSchema,
    error: Schema.NullOr(Schema.String)
  },

  // Playground
  ChangedPgModel: { value: Schema.String },
  ChangedPgTier: { value: MeshPrivacyTierSchema },
  ChangedPgTemperature: { value: Schema.Number },
  ChangedPgMaxTokens: { value: Schema.Number },
  ChangedPgPrompt: { value: Schema.String },
  ToggledPgCode: {},
  ClickedRunPlayground: {},
  ReceivedPgDelta: { text: Schema.String, tokensPerSec: Schema.Number },
  CompletedPgStream: { telemetrySummary: Schema.String },
  FailedPgStream: { message: Schema.String },

  // Forge
  SettledForgeJobs: {
    ok: Schema.Boolean,
    jobs: Schema.Array(MeshForgeJobSchema),
    error: Schema.NullOr(Schema.String)
  },
  SelectedForgeFilter: { filter: MeshForgeFilterLiteral },
  SelectedForgeJob: { id: Schema.String },
  SettledForgeJobDetail: {
    ok: Schema.Boolean,
    job: Schema.NullOr(MeshForgeJobSchema),
    error: Schema.NullOr(Schema.String)
  },
  ToggledForgeNewJob: {},
  ChangedForgeNewJobName: { value: Schema.String },
  ChangedForgeNewJobMode: { mode: MeshForgeModeLiteral },
  ChangedForgeNewJobBaseModel: { value: Schema.String },
  ClickedCreateForgeJob: {},
  SettledCreateForgeJob: {
    ok: Schema.Boolean,
    job: Schema.NullOr(MeshForgeJobSchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedTestForgeJob: { id: Schema.String },
  ClickedPublishForgeJob: { id: Schema.String },
  SettledPublishForgeJob: {
    ok: Schema.Boolean,
    published: Schema.NullOr(MeshForgePublishResponseSchema),
    error: Schema.NullOr(Schema.String)
  },

  // API Keys
  SettledApiKeys: {
    ok: Schema.Boolean,
    keys: Schema.Array(MeshApiKeySummarySchema),
    error: Schema.NullOr(Schema.String)
  },
  ChangedApiDefaultMinTier: { tier: MeshPrivacyTierSchema },
  ClickedCreateApiKey: {},
  ClickedRotateApiKey: { keyId: Schema.String },
  SettledCreateApiKey: {
    ok: Schema.Boolean,
    key: Schema.NullOr(MeshApiKeySummarySchema),
    secret: Schema.NullOr(Schema.String),
    rotatedKeyId: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  ChangedApiKeyMinTier: { keyId: Schema.String, tier: MeshPrivacyTierSchema },
  SettledUpdateApiKey: {
    ok: Schema.Boolean,
    key: Schema.NullOr(MeshApiKeySummarySchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedRevokeApiKey: { keyId: Schema.String },
  SettledRevokeApiKey: {
    ok: Schema.Boolean,
    key: Schema.NullOr(MeshApiKeySummarySchema),
    error: Schema.NullOr(Schema.String)
  },
  DismissedNewlyMintedKey: {},

  // Credits
  SettledCredits: {
    ok: Schema.Boolean,
    balanceUsdMicros: Schema.NullOr(Schema.Number),
    entries: Schema.Array(MeshCreditLedgerEntrySchema),
    error: Schema.NullOr(Schema.String)
  },
  ClickedAddCredits: { cents: Schema.Number },
  SettledAddCredits: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },

  // Feature-flagged Dev Wallet
  ClickedWalletRefresh: {},
  SettledWalletRefresh: {
    ok: Schema.Boolean,
    status: Schema.NullOr(Schema.Unknown),
    receipts: Schema.Array(Schema.Unknown),
    backup: Schema.NullOr(Schema.Unknown),
    error: Schema.NullOr(Schema.String)
  },
  SelectedWalletReceiveRail: { rail: WalletRailLiteral },
  ChangedWalletReceiveAmount: { value: Schema.String },
  ClickedWalletCreateReceive: {},
  SettledWalletReceive: {
    ok: Schema.Boolean,
    result: Schema.NullOr(Schema.Unknown),
    error: Schema.NullOr(Schema.String)
  },
  ChangedWalletSendDest: { value: Schema.String },
  ChangedWalletSendAmount: { value: Schema.String },
  ClickedWalletQuote: {},
  SettledWalletQuote: {
    ok: Schema.Boolean,
    quote: Schema.NullOr(Schema.Unknown),
    error: Schema.NullOr(Schema.String)
  },
  ClickedWalletConfirmSend: {},
  ClickedWalletCancelQuote: {},
  SettledWalletPay: {
    ok: Schema.Boolean,
    pay: Schema.NullOr(Schema.Unknown),
    error: Schema.NullOr(Schema.String)
  },
  ToggledWalletReceipt: { id: Schema.String, expanded: Schema.Boolean },
  ToggledWalletAdvanced: { open: Schema.Boolean },
  ClickedWalletExportExit: {},
  SettledWalletExportExit: {
    ok: Schema.Boolean,
    result: Schema.NullOr(Schema.Unknown),
    error: Schema.NullOr(Schema.String)
  },
  ChangedWalletP2mrDest: { value: Schema.String },
  ClickedWalletVerifyP2mr: {},
  SettledWalletVerifyP2mr: {
    ok: Schema.Boolean,
    result: Schema.NullOr(Schema.Unknown),
    error: Schema.NullOr(Schema.String)
  }
})
export type MeshPageMessage = typeof MeshPageMessage.Type

export const renderMeshPageView = (
  h: Html.H<MeshPageMessage> & { readonly props: MeshPageProps },
  model: MeshPageModel
) => {
  if (!h.props.authenticated && h.props.embedded !== true) {
    return SwarmShowcasePage(h, {
      key: "mesh-unauthenticated-swarm-showcase",
      props: {}
    })
  }

  const walletEnabled = isDevWalletUiEnabled()
  const onlineNodes = model.overview?.onlineNodes ?? model.earnStatus?.onlineHostsCount ?? 0
  const balanceCents =
    model.creditsBalanceMicros !== null
      ? microsToCents(model.creditsBalanceMicros)
      : (model.earnStatus?.balanceCents ?? model.overview?.account?.balanceCents ?? 0)
  const earning = model.earnStatus?.earning ?? model.overview?.account?.earning ?? false
  const supportedModels = projectSupportedModelsToOptions(model.overview)
  const baseUrl =
    typeof window !== "undefined" &&
    window.location?.origin &&
    (window.location.protocol === "http:" || window.location.protocol === "https:")
      ? `${window.location.origin}/api/v1`
      : "https://openagents.com/api/v1"

  const earn = model.earnStatus
  const activeClasses = earn ? earn.classes.filter((c) => c.enabled).length : 0
  const topologyProjection = model.topology
    ? projectTopologyToUi(model.topology, model.seedingBusyId)
    : null

  const pairedSwarmHosts: ReadonlyArray<SwarmMonitorHostEntry> = (model.topology?.hosts ?? []).map(
    (host) => ({
      id: host.hostId,
      label: host.label,
      hostname: host.label,
      platform: host.platform,
      arch: host.hardware,
      online: host.online,
      lastSeenMs: host.lastHeartbeatMs,
      swarmSummary: {
        enabled: true,
        pausedOnBattery: false,
        pausedAll: false,
        activeTorrents: host.seededCount,
        downloadingCount: 0,
        seedingCount: host.seededCount,
        connectedPeers: host.online ? Math.max(1, host.seededCount * 3) : 0,
        lanPeers: 0,
        downloadBytesPerSec: 0,
        uploadBytesPerSec: host.online && host.seededCount > 0 ? 12_582_912 : 0,
        uploadedBytesTotal: host.seededCount * 1_073_741_824,
        listenPort: 51413,
        dhtNodes: host.online ? 128 : 0,
        lsdPeerHits: 0,
        trackersOk: host.online ? 2 : 0,
        trackersTotal: 2,
        updatedAtMs: host.lastHeartbeatMs,
        torrents: (model.topology?.swarmModels ?? [])
          .filter((m) => m.seeding)
          .map((m) => ({
            id: m.id,
            displayName: m.name,
            edition: "v2" as const,
            state: "seeding" as const,
            totalBytes: m.expectedBytes,
            verifiedBytes: m.expectedBytes,
            downloadBytesPerSec: 0,
            uploadBytesPerSec: host.online ? 4_194_304 : 0,
            uploadedBytes: 1_073_741_824,
            seeders: m.seeders,
            connectedPeers: Math.min(8, m.seeders),
            sourceMix: "swarm" as const,
            btmh: m.btmh,
            merkleVerified: true
          }))
      }
    })
  )

  const piratefaceSlot = renderSwarmReadOnlyMonitor(h, {
    hosts: pairedSwarmHosts,
    selectedHostId: model.remoteSwarmHostId,
    expandedIds: model.remoteSwarmExpandedIds,
    onSelectHost: (hostId) => MeshPageMessage.SelectedRemoteSwarmHost({ hostId }),
    onToggleRow: (rowId) => MeshPageMessage.ToggledRemoteSwarmRow({ rowId }),
    pyramidView: model.pfPyramid,
    pyramidLoading: model.pfPyramidLoading,
    catalogQuery: model.pfSearchQuery,
    catalogResults: model.pfSearchResults,
    catalogBusy: model.pfSearchBusy,
    catalogError: model.pfSearchError,
    onCatalogQueryChange: (value) => MeshPageMessage.ChangedPfSearchQuery({ value }),
    onCatalogSearch: MeshPageMessage.ClickedPfSearch(),
    onPairDevice: MeshPageMessage.ClickedPairDevice(),
    remoteControlBusyId: model.remoteSwarmBusyId,
    onRemoteControl: (ctrl) => MeshPageMessage.ClickedRemoteSwarmControl(ctrl)
  })

  const walletSlot = walletEnabled
    ? MeshWalletView(h, {
        status: model.walletStatus as DevWalletStatus | null,
        loading: model.walletBusy === "refresh",
        busyAction: model.walletBusy as MeshWalletBusyAction | null,
        notice: model.walletNotice,
        error: model.walletError,
        receiveRail: model.walletReceiveRail,
        receiveAmountDraft: model.walletReceiveAmount,
        receiveResult: model.walletReceiveResult as DevWalletReceiveResponse | null,
        sendDestDraft: model.walletSendDest,
        sendAmountDraft: model.walletSendAmount,
        pendingQuote: model.walletPendingQuote as DevWalletQuoteResponse | null,
        lastPay: model.walletLastPay as DevWalletPayResponse | null,
        receipts: model.walletReceipts as ReadonlyArray<DevWalletReceiptItem>,
        expandedReceiptId: model.walletExpandedReceiptId,
        advancedOpen: model.walletAdvancedOpen,
        backup: model.walletBackup as DevWalletBackupStatus | null,
        exitExport: model.walletExitExport as DevWalletExitExport | null,
        p2mrDestDraft: model.walletP2mrDest,
        p2mrResult: model.walletP2mrResult as DevWalletP2mrSweepResult | null,
        onRefresh: MeshPageMessage.ClickedWalletRefresh(),
        onSelectReceiveRail: (rail) => MeshPageMessage.SelectedWalletReceiveRail({ rail }),
        onChangeReceiveAmount: (value) => MeshPageMessage.ChangedWalletReceiveAmount({ value }),
        onCreateReceive: MeshPageMessage.ClickedWalletCreateReceive(),
        onChangeSendDest: (value) => MeshPageMessage.ChangedWalletSendDest({ value }),
        onChangeSendAmount: (value) => MeshPageMessage.ChangedWalletSendAmount({ value }),
        onRequestQuote: MeshPageMessage.ClickedWalletQuote(),
        onConfirmSend: MeshPageMessage.ClickedWalletConfirmSend(),
        onCancelQuote: MeshPageMessage.ClickedWalletCancelQuote(),
        onToggleReceipt: (id, expanded) =>
          MeshPageMessage.ToggledWalletReceipt({ id, expanded }),
        onToggleAdvanced: (open) => MeshPageMessage.ToggledWalletAdvanced({ open }),
        onExportExit: MeshPageMessage.ClickedWalletExportExit(),
        onChangeP2mrDest: (value) => MeshPageMessage.ChangedWalletP2mrDest({ value }),
        onVerifyP2mr: MeshPageMessage.ClickedWalletVerifyP2mr()
      })
    : undefined

  return MeshWorkspaceView(h, {
    authenticated: h.props.authenticated,
    tab: model.tab as MeshWorkspaceTab,
    onTabChange: (tab) => MeshPageMessage.ClickedTab({ tab }),
    leftOpen: model.leftOpen,
    onToggleLeft: MeshPageMessage.ToggledLeftRail(),
    playgroundHref: "/playground",
    onBack:
      h.props.authenticated && h.props.embedded !== true
        ? MeshPageMessage.ClickedBackToChat()
        : undefined,
    overview: model.overview ? projectOverviewToUi(model.overview) : undefined,
    loginHref: "/login?next=/mesh",
    onlineNodes,
    balanceCents,
    earning,
    notice: model.notice,
    onDismissNotice: MeshPageMessage.DismissedNotice(),
    walletSlot,
    piratefaceSlot,
    forgeActions: {
      publishingJobId: model.forgePublishingJobId,
      publishedByJobId: model.forgePublishedByJobId,
      onPublishJob: (id) => MeshPageMessage.ClickedPublishForgeJob({ id }),
      testJobHref: (id) => buildPlaygroundDeepLink({ model: `ckpt:${id}` })
    },
    earn: earn
      ? {
          earning: earn.earning,
          modeSummary: meshEarnModeSummary(earn.preferences.mode, activeClasses),
          todayCents: microsToCents(earn.monthlyEarnedMicros),
          tierLabel: earn.onlineHostsCount > 0 ? "Paired host" : "Cloud mesh",
          claimableCents: earn.claimableCents,
          overallLevel: earn.overallLevel,
          totalXp: earn.totalXp,
          seedingModelsCount: earn.linkedSeederCount,
          onlineNodes: earn.onlineHostsCount > 0 ? earn.onlineHostsCount : onlineNodes,
          classes: projectEarnClasses(earn, model.updatingClassId),
          activity: projectEarnActivity(earn),
          expandedActivityId: model.expandedActivityId,
          togglingEarning: model.togglingEarning,
          claiming: model.claimingRewards,
          onToggleEarning: MeshPageMessage.ClickedToggleEarning(),
          onClaimRewards: MeshPageMessage.ClickedClaimRewards(),
          onToggleClass: (id, checked) =>
            MeshPageMessage.ToggledEarnClass({ classId: id, enabled: checked }),
          onToggleActivity: (id) => MeshPageMessage.ToggledActivityItem({ id })
        }
      : undefined,
    network: topologyProjection
      ? {
          subView: model.networkSubView as MeshNetworkSubView,
          onSubViewChange: (sub) => MeshPageMessage.SelectedNetworkSubView({ sub }),
          summaryPrimary: topologyProjection.summaryPrimary,
          summaryMuted: topologyProjection.summaryMuted,
          nodes: topologyProjection.nodes,
          edges: topologyProjection.edges,
          rootId: topologyProjection.rootId,
          running: earning,
          graphState: model.graphState,
          graphDetailsOpen: model.graphDetailsOpen,
          nodeMeta: topologyProjection.nodeMeta,
          onGraphStateChange: (state) => MeshPageMessage.ChangedGraphState({ state }),
          onGraphDetailsOpenChange: (open) => MeshPageMessage.ChangedGraphDetailsOpen({ open }),
          onNodeAction: (id) => MeshPageMessage.ClickedNodeAction({ id }),
          swarm: topologyProjection.swarm,
          swarmCanSeed: h.props.isDesktop,
          onToggleSwarmSeed: (modelId) => MeshPageMessage.ClickedToggleSwarmSeed({ modelId }),
          installDesktopHref: "/download",
          fleetTitle: topologyProjection.fleetTitle,
          fleetStatusMuted: topologyProjection.fleetStatusMuted,
          fleetSynced: model.fleetSynced,
          syncingFleet: model.syncingFleet,
          onSyncFleet: MeshPageMessage.ClickedSyncFleet(),
          fleetDevices: topologyProjection.fleetDevices,
          pairing: model.pairing,
          pairingCode: model.pairingCode,
          onPairDevice: MeshPageMessage.ClickedPairDevice(),
          onDismissPairingCode: MeshPageMessage.DismissedPairingCode()
        }
      : {
          subView: model.networkSubView as MeshNetworkSubView,
          onSubViewChange: (sub) => MeshPageMessage.SelectedNetworkSubView({ sub }),
          summaryPrimary: `${onlineNodes} online`,
          summaryMuted: "4-Plane swarm",
          nodes: [],
          edges: [],
          rootId: null,
          running: earning,
          graphState: model.graphState,
          graphDetailsOpen: model.graphDetailsOpen,
          nodeMeta: {},
          onGraphStateChange: (state) => MeshPageMessage.ChangedGraphState({ state }),
          onGraphDetailsOpenChange: (open) => MeshPageMessage.ChangedGraphDetailsOpen({ open }),
          onNodeAction: (id) => MeshPageMessage.ClickedNodeAction({ id }),
          swarm: [],
          swarmCanSeed: h.props.isDesktop,
          onToggleSwarmSeed: (modelId) => MeshPageMessage.ClickedToggleSwarmSeed({ modelId }),
          installDesktopHref: "/download",
          fleetTitle: "Private fleet",
          fleetStatusMuted: "No paired workstations",
          fleetSynced: model.fleetSynced,
          syncingFleet: model.syncingFleet,
          onSyncFleet: MeshPageMessage.ClickedSyncFleet(),
          fleetDevices: [],
          pairing: model.pairing,
          pairingCode: model.pairingCode,
          onPairDevice: MeshPageMessage.ClickedPairDevice(),
          onDismissPairingCode: MeshPageMessage.DismissedPairingCode()
        },
    playground: {
      models: supportedModels,
      model: model.pgModel,
      tier: model.pgTier,
      temperature: model.pgTemperature,
      maxTokens: model.pgMaxTokens,
      prompt: model.pgPrompt,
      output: model.pgOutput,
      running: model.pgRunning,
      error: model.pgError,
      telemetrySummary: model.pgTelemetry ?? undefined,
      codeOpen: model.pgCodeOpen,
      onModelChange: (value) => MeshPageMessage.ChangedPgModel({ value }),
      onTierChange: (value) => MeshPageMessage.ChangedPgTier({ value }),
      onTemperatureChange: (value) => MeshPageMessage.ChangedPgTemperature({ value }),
      onMaxTokensChange: (value) => MeshPageMessage.ChangedPgMaxTokens({ value }),
      onPromptChange: (value) => MeshPageMessage.ChangedPgPrompt({ value }),
      onRun: MeshPageMessage.ClickedRunPlayground(),
      onToggleCode: MeshPageMessage.ToggledPgCode()
    },
    forge: {
      filter: model.forgeFilter as MeshForgeFilter,
      jobs: model.forgeJobs.map((j) => projectForgeJobToUi(j)),
      selectedJobId: model.forgeSelectedJobId,
      newJobOpen: model.forgeNewJobOpen,
      newJobName: model.forgeNewJobName,
      newJobMode: model.forgeNewJobMode as MeshForgeMode,
      newJobBaseModel: model.forgeNewJobBaseModel,
      baseModels: supportedModels,
      creating: model.forgeCreating,
      onFilterChange: (filter) => MeshPageMessage.SelectedForgeFilter({ filter }),
      onSelectJob: (id) => MeshPageMessage.SelectedForgeJob({ id }),
      onToggleNewJob: MeshPageMessage.ToggledForgeNewJob(),
      onNewJobNameChange: (value) => MeshPageMessage.ChangedForgeNewJobName({ value }),
      onNewJobModeChange: (mode) => MeshPageMessage.ChangedForgeNewJobMode({ mode }),
      onNewJobBaseModelChange: (value) => MeshPageMessage.ChangedForgeNewJobBaseModel({ value }),
      onCreateJob: MeshPageMessage.ClickedCreateForgeJob(),
      onTestJob: (id) => MeshPageMessage.ClickedTestForgeJob({ id })
    },
    api: {
      baseUrl,
      keys: model.apiKeys.map((k) => projectApiKeyToUi(k, Date.now(), model.apiUpdatingKeyId)),
      newlyMintedKey: model.apiNewlyMinted,
      defaultMinTier: model.apiDefaultMinTier,
      creatingKey: model.apiCreating,
      rotatingKeyId: model.apiRotatingKeyId,
      revokingKeyId: model.apiRevokingKeyId,
      sdkModelId: model.pgModel,
      onCreateKey: MeshPageMessage.ClickedCreateApiKey(),
      onRotateKey: (keyId) => MeshPageMessage.ClickedRotateApiKey({ keyId }),
      onRevokeKey: (keyId) => MeshPageMessage.ClickedRevokeApiKey({ keyId }),
      onDefaultMinTierChange: (tier) => MeshPageMessage.ChangedApiDefaultMinTier({ tier }),
      onKeyMinTierChange: (keyId, tier) => MeshPageMessage.ChangedApiKeyMinTier({ keyId, tier }),
      onDismissNewlyMintedKey: MeshPageMessage.DismissedNewlyMintedKey()
    },
    credits: {
      balanceCents,
      ledger: model.creditLedger.map((e) => projectLedgerEntryToUi(e)),
      addingCents: model.creditsAddingCents,
      topUpPresets: [1000, 10000],
      onAddCredits: (cents) => MeshPageMessage.ClickedAddCredits({ cents })
    }
  })
}
