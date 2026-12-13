import { Command, Component, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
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
  MeshTopologySchema,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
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
import { SPLINE_GRAPH_INITIAL_STATE, SplineGraphState } from "@openagentsinc/ui"
import {
  renderSwarmReadOnlyMonitor,
  type SwarmMonitorHostEntry
} from "../app/views/swarmReadOnlyView.ts"
import { SwarmShowcasePage } from "./SwarmShowcasePage.ts"
import {
  ClaimMeshSwarmXpCmd,
  CreateCreditsCheckoutCmd,
  CreateMeshApiKeyCmd,
  CreateMeshForgeJobCmd,
  DispatchRemoteSwarmControlCmd,
  FetchMeshApiKeysCmd,
  FetchMeshCreditsCmd,
  FetchMeshEarnStatusCmd,
  FetchMeshForgeJobDetailCmd,
  FetchMeshForgeJobsCmd,
  FetchMeshOverviewCmd,
  FetchMeshTopologyCmd,
  FetchPirateFacePyramidCmd,
  InitDesktopPairCmd,
  MeshCreditLedgerEntrySchema,
  PublishForgeJobCmd,
  RevokeMeshApiKeyCmd,
  SearchPirateFaceCmd,
  ToggleDesktopSwarmSeedCmd,
  UpdateMeshApiKeyCmd,
  UpdateMeshEarnPrefsCmd,
  WalletExportExitCmd,
  WalletPayCmd,
  WalletQuoteCmd,
  WalletReceiveCmd,
  WalletRefreshCmd,
  WalletVerifyP2mrCmd,
  buildPlaygroundDeepLink,
  forgeModeToApi,
  isMeshPlaygroundAlias,
  meshEarnModeSummary,
  meshRouteForTab,
  microsToCents,
  normalizeMeshTab,
  projectApiKeyToUi,
  projectEarnActivity,
  projectEarnClasses,
  projectForgeJobToUi,
  projectLedgerEntryToUi,
  projectOverviewToUi,
  projectSupportedModelsToOptions,
  projectTopologyToUi,
  streamPlaygroundCompletion
} from "../slices/MeshSlice.ts"

const MeshTabLiteral = Schema.Literals([
  "earn",
  "network",
  "playground",
  "forge",
  "api",
  "credits",
  "wallet"
])

const MeshNetworkSubViewLiteral = Schema.Literals(["graph", "dataflow", "swarm", "fleets"])
const MeshForgeFilterLiteral = Schema.Literals(["all", "running", "done", "failed"])
const MeshForgeModeLiteral = Schema.Literals(["Surgical LoRA", "JSONL Fine-Tune"])
const WalletRailLiteral = Schema.Literals(["lightning", "spark", "bitcoin"])
const WalletBusyLiteral = Schema.Literals([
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

const clampNotice = (raw: string): string => {
  const cleaned = raw.replaceAll("!", "").replace(/\s+/g, " ").trim()
  const words = cleaned.split(" ").filter((w) => w.length > 0)
  return words.slice(0, 10).join(" ")
}

const parseOptionalPositiveInt = (raw: string): number | undefined => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

const commandsForTab = (tab: MeshWorkspaceTab, authenticated: boolean) => {
  const overviewCmd = Command.map(FetchMeshOverviewCmd.make({}), (res) =>
    MeshPageMessage.SettledOverview(res)
  )
  if (!authenticated) return [overviewCmd]

  const creditsCmd = Command.map(FetchMeshCreditsCmd.make({}), (res) =>
    MeshPageMessage.SettledCredits(res)
  )
  switch (tab) {
    case "earn":
      return [
        overviewCmd,
        creditsCmd,
        Command.map(FetchMeshEarnStatusCmd.make({}), (res) =>
          MeshPageMessage.SettledEarnStatus(res)
        )
      ]
    case "network":
      return [
        overviewCmd,
        Command.map(FetchMeshTopologyCmd.make({}), (res) =>
          MeshPageMessage.SettledTopology(res)
        ),
        Command.map(FetchPirateFacePyramidCmd.make({}), (res) =>
          MeshPageMessage.SettledPirateFacePyramid(res)
        ),
        Command.map(SearchPirateFaceCmd.make({ query: "" }), (res) =>
          MeshPageMessage.SettledPfSearch({
            ok: res.ok,
            results: [...res.results],
            error: res.error
          })
        )
      ]
    case "playground":
      return [overviewCmd, creditsCmd]
    case "forge":
      return [
        overviewCmd,
        Command.map(FetchMeshForgeJobsCmd.make({}), (res) =>
          MeshPageMessage.SettledForgeJobs(res)
        )
      ]
    case "api":
      return [
        overviewCmd,
        Command.map(FetchMeshApiKeysCmd.make({}), (res) =>
          MeshPageMessage.SettledApiKeys(res)
        )
      ]
    case "credits":
      return [overviewCmd, creditsCmd]
    case "wallet":
      return isDevWalletUiEnabled()
        ? [
            overviewCmd,
            Command.map(WalletRefreshCmd.make({}), (res) =>
              MeshPageMessage.SettledWalletRefresh(res)
            )
          ]
        : [overviewCmd, creditsCmd]
  }
}

type MeshNavCommand<R> = Command.Issued<
  Component.Noop,
  R,
  "blocked" | "navigated",
  "Effect",
  never
>

const makeMeshPageComponent = <RPush, RReplace = RPush>(
  name: string,
  nav: {
    readonly pushTab: (tab: MeshWorkspaceTab) => MeshNavCommand<RPush> | null
    readonly replaceTab: (tab: MeshWorkspaceTab) => MeshNavCommand<RReplace> | null
    readonly pushChatIndex: () => MeshNavCommand<RPush> | null
  }
) =>
  Html.component({
    name,
    props: MeshPageProps,
    model: MeshPageModel,
    message: MeshPageMessage
  }).make({
  init: ($) => {
    const resolved = normalizeMeshTab($.props.routeTab, isDevWalletUiEnabled())
    const isNarrowViewport =
      typeof window !== "undefined" && typeof window.innerWidth === "number"
        ? window.innerWidth <= 960
        : false
    return {
      tab: resolved.tab,
      leftOpen: !isNarrowViewport,
      overview: null,
      earnStatus: null,
      topology: null,
      forgeJobs: [],
      apiKeys: [],
      creditsBalanceMicros: null,
      creditLedger: [],
      notice: null,

      expandedActivityId: null,
      togglingEarning: false,
      updatingClassId: null,
      claimingRewards: false,

      networkSubView: $.props.initialNetworkSubView ?? "graph",
      graphState: SPLINE_GRAPH_INITIAL_STATE,
      graphDetailsOpen: false,
      seedingBusyId: null,
      syncingFleet: false,
      fleetSynced: false,
      pairing: false,
      pairingCode: null,
      pfPyramid: null,
      pfPyramidLoading: false,
      pfSearchQuery: "",
      pfSearchResults: [],
      pfSearchBusy: false,
      pfSearchError: null,
      remoteSwarmBusyId: null,
      remoteSwarmHostId: null,
      remoteSwarmExpandedIds: [],

      pgModel: "confidential/psionic-qwen4",
      pgTier: "auto",
      pgTemperature: 0.7,
      pgMaxTokens: 1024,
      pgPrompt: "",
      pgOutput: "",
      pgRunning: false,
      pgRunId: 0,
      pgError: null,
      pgTelemetry: null,
      pgCodeOpen: false,

      forgeFilter: "all",
      forgeSelectedJobId: null,
      forgeNewJobOpen: false,
      forgeNewJobName: "",
      forgeNewJobMode: "Surgical LoRA",
      forgeNewJobBaseModel: "confidential/psionic-qwen4",
      forgeCreating: false,
      forgePublishingJobId: null,
      forgePublishedByJobId: {},

      apiDefaultMinTier: "private",
      apiCreating: false,
      apiRotatingKeyId: null,
      apiRevokingKeyId: null,
      apiUpdatingKeyId: null,
      apiNewlyMinted: null,

      creditsAddingCents: null,

      walletStatus: null,
      walletReceipts: [],
      walletBackup: null,
      walletBusy: null,
      walletNotice: null,
      walletError: null,
      walletReceiveRail: "spark",
      walletReceiveAmount: "",
      walletReceiveResult: null,
      walletSendDest: "",
      walletSendAmount: "",
      walletPendingQuote: null,
      walletLastPay: null,
      walletExpandedReceiptId: null,
      walletAdvancedOpen: false,
      walletExitExport: null,
      walletP2mrDest: "",
      walletP2mrResult: null
    }
  },
  subscriptions: ({ props, model }) => {
    const subs: Array<Subscription.Subscription<MeshPageMessage>> = []
    if (typeof window !== "undefined") {
      subs.push(
        Subscription.make(
          `mesh/sync:${props.routeTab}:${props.authenticated ? "1" : "0"}`,
          Stream.fromEffect(
            Effect.succeed(
              MeshPageMessage.SyncedProps({
                routeTab: props.routeTab,
                authenticated: props.authenticated
              })
            )
          )
        )
      )
      if (model.pgRunning && model.pgRunId > 0) {
        subs.push(
          Subscription.make(
            `mesh/pg-stream:${model.pgRunId}`,
            streamPlaygroundCompletion({
              model: model.pgModel,
              tier: model.pgTier,
              temperature: model.pgTemperature,
              maxTokens: model.pgMaxTokens,
              prompt: model.pgPrompt
            }).pipe(
              Stream.map((ev) => {
                if (ev._tag === "Delta") {
                  return MeshPageMessage.ReceivedPgDelta({
                    text: ev.text,
                    tokensPerSec: ev.tokensPerSec
                  })
                }
                if (ev._tag === "Done") {
                  return MeshPageMessage.CompletedPgStream({
                    telemetrySummary: ev.telemetrySummary
                  })
                }
                return MeshPageMessage.FailedPgStream({ message: ev.message })
              })
            )
          )
        )
      }
    }
    return subs
  },
  update: {
    SyncedProps: ($, { routeTab, authenticated }) => {
      if (isMeshPlaygroundAlias(routeTab) && $.props.embedded !== true) {
        if (typeof window !== "undefined") {
          window.location.replace(buildPlaygroundDeepLink({ currentSearch: window.location.search }))
        }
        return $.model
      }
      const resolved = normalizeMeshTab(routeTab, isDevWalletUiEnabled())
      const embedded = $.props.embedded === true
      const effectiveTab = embedded
        ? normalizeMeshTab($.model.tab, isDevWalletUiEnabled()).tab
        : resolved.tab
      const cmds = commandsForTab(effectiveTab, authenticated)
      const basePatch = {
        tab: effectiveTab,
        ...(!authenticated ? { notice: null } : {})
      }
      if (!embedded && resolved.redirectedFromWallet) {
        const replaceCmd = nav.replaceTab("credits")
        return replaceCmd !== null
          ? $.evolve(basePatch).run(replaceCmd, ...cmds)
          : $.evolve(basePatch).run(...cmds)
      }
      return $.evolve(basePatch).run(...cmds)
    },

    ClickedTab: ($, { tab }) => {
      if (isMeshPlaygroundAlias(tab) && $.props.embedded !== true) {
        if (typeof window !== "undefined") {
          window.location.assign(buildPlaygroundDeepLink({ currentSearch: window.location.search }))
        }
        return $.model
      }
      const resolved = normalizeMeshTab(tab, isDevWalletUiEnabled())
      const tabCmds = commandsForTab(resolved.tab, $.props.authenticated)
      if ($.props.embedded === true) {
        return $.evolve({ tab: resolved.tab, notice: null }).run(...tabCmds)
      }
      const pushCmd = nav.pushTab(resolved.tab)
      return pushCmd !== null
        ? $.evolve({ tab: resolved.tab, notice: null }).run(pushCmd, ...tabCmds)
        : $.evolve({ tab: resolved.tab, notice: null }).run(...tabCmds)
    },

    ToggledLeftRail: ($) => $.evolve({ leftOpen: !$.model.leftOpen }),

    ClickedBackToChat: ($) => {
      if ($.props.embedded === true) return $.model
      const backCmd = nav.pushChatIndex()
      return backCmd !== null ? $.run(backCmd) : $.model
    },

    DismissedNotice: ($) => $.evolve({ notice: null }),

    SettledOverview: ($, { ok, overview }) => {
      if (!ok || overview === null) return $.model
      const defaultModel = overview.supportedModels[0]?.id ?? $.model.pgModel
      const hasCurrentPgModel = overview.supportedModels.some((m) => m.id === $.model.pgModel)
      return $.evolve({
        overview,
        ...(hasCurrentPgModel ? {} : { pgModel: defaultModel, forgeNewJobBaseModel: defaultModel })
      })
    },

    // --- Earn ---
    SettledEarnStatus: ($, { ok, status, error }) =>
      ok && status !== null
        ? $.evolve({ earnStatus: status, creditsBalanceMicros: status.balanceUsdMicros })
        : error !== null
          ? $.evolve({ notice: { tone: "danger", text: clampNotice(error) } })
          : $.model,

    ClickedToggleEarning: ($) => {
      const nextEnabled = !($.model.earnStatus?.earning ?? $.model.overview?.account?.earning ?? true)
      return $.evolve({ togglingEarning: true, notice: null }).run(
        Command.map(UpdateMeshEarnPrefsCmd.make({ enabled: nextEnabled }), (res) =>
          MeshPageMessage.SettledEarnPrefs({
            ok: res.ok,
            enabled: res.preferences?.enabled ?? null,
            error: res.error
          })
        )
      )
    },

    ToggledEarnClass: ($, { classId, enabled }) =>
      $.evolve({ updatingClassId: classId, notice: null }).run(
        Command.map(UpdateMeshEarnPrefsCmd.make({ classId, classEnabled: enabled }), (res) =>
          MeshPageMessage.SettledEarnPrefs({
            ok: res.ok,
            enabled: res.preferences?.enabled ?? null,
            error: res.error
          })
        )
      ),

    SettledEarnPrefs: ($, { ok, enabled, error }) => {
      const nextNotice = ok
        ? enabled === false
          ? { tone: "info" as const, text: "Earn mode paused." }
          : { tone: "success" as const, text: "Earn preferences saved." }
        : { tone: "danger" as const, text: clampNotice(error ?? "Could not save preferences.") }
      return $.evolve({
        togglingEarning: false,
        updatingClassId: null,
        notice: nextNotice
      }).run(
        Command.map(FetchMeshEarnStatusCmd.make({}), (res) =>
          MeshPageMessage.SettledEarnStatus(res)
        ),
        Command.map(FetchMeshOverviewCmd.make({}), (res) =>
          MeshPageMessage.SettledOverview(res)
        )
      )
    },

    ClickedClaimRewards: ($) =>
      $.evolve({ claimingRewards: true, notice: null }).run(
        Command.map(ClaimMeshSwarmXpCmd.make({}), (res) =>
          MeshPageMessage.SettledClaimRewards({
            ok: res.ok,
            claimedCents: res.claimedCents,
            error: res.error
          })
        )
      ),

    SettledClaimRewards: ($, { ok, claimedCents, error }) =>
      $.evolve({
        claimingRewards: false,
        notice: ok
          ? {
              tone: "success",
              text:
                claimedCents > 0
                  ? `Claimed $${(claimedCents / 100).toFixed(2)} in credits.`
                  : "Rewards synced."
            }
          : { tone: "danger", text: clampNotice(error ?? "Could not claim rewards.") }
      }).run(
        Command.map(FetchMeshEarnStatusCmd.make({}), (res) =>
          MeshPageMessage.SettledEarnStatus(res)
        ),
        Command.map(FetchMeshCreditsCmd.make({}), (res) =>
          MeshPageMessage.SettledCredits(res)
        )
      ),

    ToggledActivityItem: ($, { id }) =>
      $.evolve({
        expandedActivityId: $.model.expandedActivityId === id ? null : id
      }),

    // --- Network ---
    SettledTopology: ($, { ok, topology, error }) => {
      if (!ok || topology === null) {
        return error !== null
          ? $.evolve({ notice: { tone: "danger", text: clampNotice(error) } })
          : $.model
      }
      const nextSelected =
        $.model.graphState.selectedId !== null &&
        topology.nodes.some((n) => n.id === $.model.graphState.selectedId)
          ? $.model.graphState.selectedId
          : (topology.nodes.find((n) => n.role !== "hub")?.id ?? topology.nodes[0]?.id ?? null)
      return $.evolve({
        topology,
        graphState: { ...$.model.graphState, selectedId: nextSelected }
      })
    },

    SelectedNetworkSubView: ($, { sub }) => $.evolve({ networkSubView: sub }),
    ChangedGraphState: ($, { state }) => $.evolve({ graphState: state }),
    ChangedGraphDetailsOpen: ($, { open }) => $.evolve({ graphDetailsOpen: open }),

    ClickedNodeAction: ($, { id }) => {
      const node = $.model.topology?.nodes.find((n) => n.id === id)
      const nextTier: MeshPrivacyTier = node?.privacyTier ?? $.model.pgTier
      if (typeof window !== "undefined" && $.props.embedded !== true) {
        window.location.assign(buildPlaygroundDeepLink({ tier: nextTier }))
        return $.model
      }
      const tr = $.evolve({
        tab: "playground",
        pgTier: nextTier,
        notice: { tone: "info", text: `Routed Playground to ${node?.label ?? "node"}.` }
      })
      if ($.props.embedded === true) {
        return tr.run(...commandsForTab("playground", $.props.authenticated))
      }
      const pushCmd = nav.pushTab("playground")
      return pushCmd !== null ? tr.run(pushCmd) : tr
    },

    ClickedToggleSwarmSeed: ($, { modelId }) => {
      const current = $.model.topology?.swarmModels.find((m) => m.id === modelId)
      return $.evolve({ seedingBusyId: modelId, notice: null }).run(
        Command.map(
          ToggleDesktopSwarmSeedCmd.make({
            modelId,
            currentlySeeding: current?.seeding === true
          }),
          (res) => MeshPageMessage.SettledToggleSwarmSeed(res)
        )
      )
    },

    SettledToggleSwarmSeed: ($, { ok, seeding, error }) =>
      $.evolve({
        seedingBusyId: null,
        notice: ok
          ? { tone: "success", text: seeding ? "Model seeding started." : "Model seeding paused." }
          : { tone: "warning", text: clampNotice(error ?? "Desktop seeder unavailable.") }
      }).run(
        Command.map(FetchMeshTopologyCmd.make({}), (res) =>
          MeshPageMessage.SettledTopology(res)
        )
      ),

    ClickedSyncFleet: ($) =>
      $.evolve({ syncingFleet: true, notice: null }).run(
        Command.map(UpdateMeshEarnPrefsCmd.make({}), (res) =>
          MeshPageMessage.SettledSyncFleet({ ok: res.ok, error: res.error })
        )
      ),

    SettledSyncFleet: ($, { ok, error }) =>
      $.evolve({
        syncingFleet: false,
        fleetSynced: ok,
        notice: ok
          ? { tone: "success", text: "Fleet preferences synced." }
          : { tone: "danger", text: clampNotice(error ?? "Fleet sync failed.") }
      }).run(
        Command.map(FetchMeshTopologyCmd.make({}), (res) =>
          MeshPageMessage.SettledTopology(res)
        )
      ),

    ClickedPairDevice: ($) =>
      $.evolve({ pairing: true, notice: null }).run(
        Command.map(InitDesktopPairCmd.make({}), (res) =>
          MeshPageMessage.SettledPairDevice(res)
        )
      ),

    SettledPairDevice: ($, { ok, code, error }) =>
      $.evolve({
        pairing: false,
        pairingCode: ok && code !== null ? code : $.model.pairingCode,
        notice: ok
          ? { tone: "success", text: "Pairing code ready." }
          : { tone: "danger", text: clampNotice(error ?? "Could not create pairing code.") }
      }),

    DismissedPairingCode: ($) => $.evolve({ pairingCode: null }),

    SettledPirateFacePyramid: ($, { ok, pyramid }) =>
      ok && pyramid !== null
        ? $.evolve({ pfPyramid: pyramid, pfPyramidLoading: false })
        : $.evolve({ pfPyramidLoading: false }),

    ChangedPfSearchQuery: ($, { value }) => $.evolve({ pfSearchQuery: value }),

    ClickedPfSearch: ($) =>
      $.evolve({ pfSearchBusy: true, pfSearchError: null }).run(
        Command.map(SearchPirateFaceCmd.make({ query: $.model.pfSearchQuery }), (res) =>
          MeshPageMessage.SettledPfSearch({
            ok: res.ok,
            results: [...res.results],
            error: res.error
          })
        )
      ),

    SettledPfSearch: ($, { ok, results, error }) =>
      $.evolve({
        pfSearchBusy: false,
        pfSearchResults: ok ? [...results] : $.model.pfSearchResults,
        pfSearchError: ok ? null : error
      }),

    SelectedRemoteSwarmHost: ($, { hostId }) => $.evolve({ remoteSwarmHostId: hostId }),

    ToggledRemoteSwarmRow: ($, { rowId }) => {
      const cur = $.model.remoteSwarmExpandedIds
      const next = cur.includes(rowId) ? cur.filter((id) => id !== rowId) : [...cur, rowId]
      return $.evolve({ remoteSwarmExpandedIds: next })
    },

    ClickedRemoteSwarmControl: ($, { hostId, op, torrentId, btmh, magnet, name }) =>
      $.evolve({ remoteSwarmBusyId: torrentId ?? btmh ?? hostId, notice: null }).run(
        Command.map(
          DispatchRemoteSwarmControlCmd.make({
            hostId,
            op,
            ...(torrentId !== undefined ? { torrentId } : {}),
            ...(btmh !== undefined ? { btmh } : {}),
            ...(magnet !== undefined ? { magnet } : {}),
            ...(name !== undefined ? { name } : {})
          }),
          (res) =>
            MeshPageMessage.SettledRemoteSwarmControl({
              ok: res.ok,
              hostId: res.hostId,
              op: res.op,
              error: res.error
            })
        )
      ),

    SettledRemoteSwarmControl: ($, { ok, op, error }) =>
      $.evolve({
        remoteSwarmBusyId: null,
        notice: ok
          ? {
              tone: "success",
              text:
                op === "pause"
                  ? "Remote seeder paused."
                  : op === "resume"
                    ? "Remote seeder resumed."
                    : "Remote seed queued."
            }
          : { tone: "warning", text: clampNotice(error ?? "Remote swarm command failed.") }
      }).run(
        Command.map(FetchMeshTopologyCmd.make({}), (res) =>
          MeshPageMessage.SettledTopology(res)
        )
      ),

    // --- Playground ---
    ChangedPgModel: ($, { value }) => $.evolve({ pgModel: value }),
    ChangedPgTier: ($, { value }) => $.evolve({ pgTier: value }),
    ChangedPgTemperature: ($, { value }) => $.evolve({ pgTemperature: value }),
    ChangedPgMaxTokens: ($, { value }) => $.evolve({ pgMaxTokens: value }),
    ChangedPgPrompt: ($, { value }) => $.evolve({ pgPrompt: value }),
    ToggledPgCode: ($) => $.evolve({ pgCodeOpen: !$.model.pgCodeOpen }),

    ClickedRunPlayground: ($) => {
      if ($.model.pgPrompt.trim().length === 0 || $.model.pgRunning) return $.model
      return $.evolve({
        pgRunning: true,
        pgRunId: $.model.pgRunId + 1,
        pgOutput: "",
        pgError: null,
        pgTelemetry: "Connecting"
      })
    },

    ReceivedPgDelta: ($, { text, tokensPerSec }) =>
      $.evolve({
        pgOutput: $.model.pgOutput + text,
        pgTelemetry: `${tokensPerSec} tok/s`
      }),

    CompletedPgStream: ($, { telemetrySummary }) =>
      $.evolve({
        pgRunning: false,
        pgTelemetry: telemetrySummary
      }).run(
        Command.map(FetchMeshCreditsCmd.make({}), (res) =>
          MeshPageMessage.SettledCredits(res)
        )
      ),

    FailedPgStream: ($, { message }) =>
      $.evolve({
        pgRunning: false,
        pgError: clampNotice(message),
        pgTelemetry: null
      }),

    // --- Forge ---
    SettledForgeJobs: ($, { ok, jobs, error }) => {
      if (!ok) {
        return error !== null
          ? $.evolve({ notice: { tone: "danger", text: clampNotice(error) } })
          : $.model
      }
      const nextSelected =
        $.model.forgeSelectedJobId !== null &&
        jobs.some((j) => j.jobId === $.model.forgeSelectedJobId)
          ? $.model.forgeSelectedJobId
          : (jobs[0]?.jobId ?? null)
      return $.evolve({ forgeJobs: [...jobs], forgeSelectedJobId: nextSelected })
    },

    SelectedForgeFilter: ($, { filter }) => $.evolve({ forgeFilter: filter }),

    SelectedForgeJob: ($, { id }) =>
      $.evolve({ forgeSelectedJobId: id }).run(
        Command.map(FetchMeshForgeJobDetailCmd.make({ jobId: id }), (res) =>
          MeshPageMessage.SettledForgeJobDetail(res)
        )
      ),

    SettledForgeJobDetail: ($, { ok, job }) => {
      if (!ok || job === null) return $.model
      const exists = $.model.forgeJobs.some((j) => j.jobId === job.jobId)
      const nextJobs = exists
        ? $.model.forgeJobs.map((j) => (j.jobId === job.jobId ? job : j))
        : [job, ...$.model.forgeJobs]
      return $.evolve({ forgeJobs: nextJobs })
    },

    ToggledForgeNewJob: ($) =>
      $.evolve({ forgeNewJobOpen: !$.model.forgeNewJobOpen, notice: null }),

    ChangedForgeNewJobName: ($, { value }) => $.evolve({ forgeNewJobName: value }),
    ChangedForgeNewJobMode: ($, { mode }) => $.evolve({ forgeNewJobMode: mode }),
    ChangedForgeNewJobBaseModel: ($, { value }) => $.evolve({ forgeNewJobBaseModel: value }),

    ClickedCreateForgeJob: ($) => {
      const name = $.model.forgeNewJobName.trim()
      if (name.length === 0) {
        return $.evolve({ notice: { tone: "warning", text: "Enter an adapter name first." } })
      }
      return $.evolve({ forgeCreating: true, notice: null }).run(
        Command.map(
          CreateMeshForgeJobCmd.make({
            name,
            baseModel: $.model.forgeNewJobBaseModel,
            mode: forgeModeToApi($.model.forgeNewJobMode)
          }),
          (res) => MeshPageMessage.SettledCreateForgeJob(res)
        )
      )
    },

    SettledCreateForgeJob: ($, { ok, job, error }) =>
      ok && job !== null
        ? $.evolve({
            forgeCreating: false,
            forgeNewJobOpen: false,
            forgeNewJobName: "",
            forgeSelectedJobId: job.jobId,
            forgeJobs: [job, ...$.model.forgeJobs.filter((j) => j.jobId !== job.jobId)],
            notice: { tone: "success", text: "Forge job queued." }
          })
        : $.evolve({
            forgeCreating: false,
            notice: { tone: "danger", text: clampNotice(error ?? "Could not queue Forge job.") }
          }),

    ClickedTestForgeJob: ($, { id }) => {
      const job = $.model.forgeJobs.find((j) => j.jobId === id)
      const checkpointHref = buildPlaygroundDeepLink({
        model: job?.status === "done" ? `ckpt:${id}` : (job?.baseModel ?? $.model.pgModel)
      })
      if (typeof window !== "undefined" && $.props.embedded !== true) {
        window.location.assign(checkpointHref)
        return $.model
      }
      const targetModel = job?.status === "done" ? `ckpt:${id}` : (job?.baseModel ?? $.model.pgModel)
      const prompt = job
        ? `Evaluate adapter ${job.name} on a concise test task.`
        : $.model.pgPrompt
      const tr = $.evolve({
        tab: "playground",
        pgModel: targetModel,
        pgPrompt: prompt,
        notice: { tone: "info", text: `Loaded ${job?.name ?? "adapter"} in Playground.` }
      })
      if ($.props.embedded === true) {
        return tr.run(...commandsForTab("playground", $.props.authenticated))
      }
      const pushCmd = nav.pushTab("playground")
      return pushCmd !== null ? tr.run(pushCmd) : tr
    },

    ClickedPublishForgeJob: ($, { id }) =>
      $.evolve({ forgePublishingJobId: id, notice: null }).run(
        Command.map(PublishForgeJobCmd.make({ jobId: id }), (res) =>
          MeshPageMessage.SettledPublishForgeJob(res)
        )
      ),

    SettledPublishForgeJob: ($, { ok, published, error }) =>
      ok && published !== null
        ? $.evolve({
            forgePublishingJobId: null,
            forgePublishedByJobId: {
              ...$.model.forgePublishedByJobId,
              [published.jobId]: published
            },
            notice: { tone: "success", text: "Published adapter to PirateFace." }
          })
        : $.evolve({
            forgePublishingJobId: null,
            notice: { tone: "warning", text: clampNotice(error ?? "Could not publish adapter.") }
          }),

    // --- API Keys ---
    SettledApiKeys: ($, { ok, keys, error }) =>
      ok
        ? $.evolve({ apiKeys: [...keys] })
        : error !== null
          ? $.evolve({ notice: { tone: "danger", text: clampNotice(error) } })
          : $.model,

    ChangedApiDefaultMinTier: ($, { tier }) => $.evolve({ apiDefaultMinTier: tier }),

    ClickedCreateApiKey: ($) => {
      const nextNum = $.model.apiKeys.filter((k) => k.revokedAtMs === null).length + 1
      return $.evolve({ apiCreating: true, notice: null }).run(
        Command.map(
          CreateMeshApiKeyCmd.make({
            label: `Mesh Key ${nextNum}`,
            minTier: $.model.apiDefaultMinTier
          }),
          (res) => MeshPageMessage.SettledCreateApiKey(res)
        )
      )
    },

    ClickedRotateApiKey: ($, { keyId }) => {
      const existing = $.model.apiKeys.find((k) => k.keyId === keyId)
      return $.evolve({ apiRotatingKeyId: keyId, notice: null }).run(
        Command.map(
          CreateMeshApiKeyCmd.make({
            label: existing?.label ?? "Mesh Key",
            minTier: existing?.minTier ?? $.model.apiDefaultMinTier,
            rotateKeyId: keyId
          }),
          (res) => MeshPageMessage.SettledCreateApiKey(res)
        )
      )
    },

    SettledCreateApiKey: ($, { ok, key, secret, rotatedKeyId, error }) =>
      ok && key !== null && secret !== null
        ? $.evolve({
            apiCreating: false,
            apiRotatingKeyId: null,
            apiNewlyMinted: { secret, label: key.label },
            apiKeys: [
              key,
              ...$.model.apiKeys.map((existing) =>
                rotatedKeyId !== null && existing.keyId === rotatedKeyId
                  ? { ...existing, revokedAtMs: Date.now() }
                  : existing
              )
            ],
            notice: {
              tone: "success",
              text: rotatedKeyId !== null ? "API key rotated." : "API key created."
            }
          })
        : $.evolve({
            apiCreating: false,
            apiRotatingKeyId: null,
            notice: { tone: "danger", text: clampNotice(error ?? "Could not create API key.") }
          }),

    ChangedApiKeyMinTier: ($, { keyId, tier }) =>
      $.evolve({ apiUpdatingKeyId: keyId, notice: null }).run(
        Command.map(UpdateMeshApiKeyCmd.make({ keyId, minTier: tier }), (res) =>
          MeshPageMessage.SettledUpdateApiKey(res)
        )
      ),

    SettledUpdateApiKey: ($, { ok, key, error }) =>
      ok && key !== null
        ? $.evolve({
            apiUpdatingKeyId: null,
            apiKeys: $.model.apiKeys.map((existing) =>
              existing.keyId === key.keyId ? key : existing
            ),
            notice: { tone: "success", text: "Key privacy tier updated." }
          })
        : $.evolve({
            apiUpdatingKeyId: null,
            notice: { tone: "danger", text: clampNotice(error ?? "Could not update key.") }
          }),

    ClickedRevokeApiKey: ($, { keyId }) =>
      $.evolve({ apiRevokingKeyId: keyId, notice: null }).run(
        Command.map(RevokeMeshApiKeyCmd.make({ keyId }), (res) =>
          MeshPageMessage.SettledRevokeApiKey(res)
        )
      ),

    SettledRevokeApiKey: ($, { ok, key, error }) =>
      ok && key !== null
        ? $.evolve({
            apiRevokingKeyId: null,
            apiKeys: $.model.apiKeys.map((existing) =>
              existing.keyId === key.keyId ? key : existing
            ),
            notice: { tone: "info", text: "API key revoked." }
          })
        : $.evolve({
            apiRevokingKeyId: null,
            notice: { tone: "danger", text: clampNotice(error ?? "Could not revoke key.") }
          }),

    DismissedNewlyMintedKey: ($) => $.evolve({ apiNewlyMinted: null }),

    // --- Credits ---
    SettledCredits: ($, { ok, balanceUsdMicros, entries, error }) =>
      ok
        ? $.evolve({
            creditsBalanceMicros: balanceUsdMicros,
            creditLedger: [...entries]
          })
        : error !== null
          ? $.evolve({ notice: { tone: "danger", text: clampNotice(error) } })
          : $.model,

    ClickedAddCredits: ($, { cents }) =>
      $.evolve({ creditsAddingCents: cents, notice: null }).run(
        Command.map(CreateCreditsCheckoutCmd.make({ cents }), (res) =>
          MeshPageMessage.SettledAddCredits({ ok: res.ok, error: res.error })
        )
      ),

    SettledAddCredits: ($, { ok, error }) =>
      $.evolve({
        creditsAddingCents: null,
        notice: ok
          ? { tone: "info", text: "Opening checkout." }
          : { tone: "warning", text: clampNotice(error ?? "Stripe checkout not configured.") }
      }),

    // --- Feature-flagged Dev Wallet ---
    ClickedWalletRefresh: ($) =>
      $.evolve({ walletBusy: "refresh", walletError: null, walletNotice: null }).run(
        Command.map(WalletRefreshCmd.make({}), (res) =>
          MeshPageMessage.SettledWalletRefresh(res)
        )
      ),

    SettledWalletRefresh: ($, { ok, status, receipts, backup, error }) =>
      $.evolve({
        walletBusy: null,
        walletStatus: status,
        walletReceipts: [...receipts],
        walletBackup: backup,
        walletError: ok ? null : error
      }),

    SelectedWalletReceiveRail: ($, { rail }) => $.evolve({ walletReceiveRail: rail }),
    ChangedWalletReceiveAmount: ($, { value }) => $.evolve({ walletReceiveAmount: value }),

    ClickedWalletCreateReceive: ($) =>
      $.evolve({ walletBusy: "receive", walletError: null, walletNotice: null }).run(
        Command.map(
          WalletReceiveCmd.make({
            kind: $.model.walletReceiveRail,
            amountSats: parseOptionalPositiveInt($.model.walletReceiveAmount)
          }),
          (res) => MeshPageMessage.SettledWalletReceive(res)
        )
      ),

    SettledWalletReceive: ($, { ok, result, error }) =>
      $.evolve({
        walletBusy: null,
        walletReceiveResult: result,
        walletNotice: ok ? "Receive request ready." : null,
        walletError: ok ? null : error
      }),

    ChangedWalletSendDest: ($, { value }) => $.evolve({ walletSendDest: value }),
    ChangedWalletSendAmount: ($, { value }) => $.evolve({ walletSendAmount: value }),

    ClickedWalletQuote: ($) => {
      const destination = $.model.walletSendDest.trim()
      if (destination.length === 0) {
        return $.evolve({ walletError: "Enter a payment destination." })
      }
      return $.evolve({ walletBusy: "quote", walletError: null, walletNotice: null }).run(
        Command.map(
          WalletQuoteCmd.make({
            destination,
            amountSats: parseOptionalPositiveInt($.model.walletSendAmount)
          }),
          (res) => MeshPageMessage.SettledWalletQuote(res)
        )
      )
    },

    SettledWalletQuote: ($, { ok, quote, error }) =>
      $.evolve({
        walletBusy: null,
        walletPendingQuote: ok ? quote : null,
        walletError: ok ? null : error
      }),

    ClickedWalletConfirmSend: ($) => {
      const destination = $.model.walletSendDest.trim()
      if (destination.length === 0) return $.model
      return $.evolve({ walletBusy: "pay", walletError: null, walletNotice: null }).run(
        Command.map(
          WalletPayCmd.make({
            destination,
            amountSats: parseOptionalPositiveInt($.model.walletSendAmount)
          }),
          (res) => MeshPageMessage.SettledWalletPay(res)
        )
      )
    },

    ClickedWalletCancelQuote: ($) => $.evolve({ walletPendingQuote: null }),

    SettledWalletPay: ($, { ok, pay, error }) =>
      $.evolve({
        walletBusy: null,
        walletPendingQuote: null,
        walletLastPay: pay,
        walletNotice: ok ? "Payment submitted." : null,
        walletError: ok ? null : error
      }).run(
        Command.map(WalletRefreshCmd.make({}), (res) =>
          MeshPageMessage.SettledWalletRefresh(res)
        )
      ),

    ToggledWalletReceipt: ($, { id, expanded }) =>
      $.evolve({ walletExpandedReceiptId: expanded ? id : null }),

    ToggledWalletAdvanced: ($, { open }) => $.evolve({ walletAdvancedOpen: open }),

    ClickedWalletExportExit: ($) =>
      $.evolve({ walletBusy: "export-exit", walletError: null }).run(
        Command.map(WalletExportExitCmd.make({}), (res) =>
          MeshPageMessage.SettledWalletExportExit(res)
        )
      ),

    SettledWalletExportExit: ($, { ok, result, error }) =>
      $.evolve({
        walletBusy: null,
        walletExitExport: result,
        walletError: ok ? null : error
      }),

    ChangedWalletP2mrDest: ($, { value }) => $.evolve({ walletP2mrDest: value }),

    ClickedWalletVerifyP2mr: ($) => {
      const destAddress = $.model.walletP2mrDest.trim()
      if (destAddress.length === 0) {
        return $.evolve({ walletError: "Enter a destination address." })
      }
      const status = $.model.walletStatus as DevWalletStatus | null
      return $.evolve({ walletBusy: "p2mr", walletError: null }).run(
        Command.map(
          WalletVerifyP2mrCmd.make({
            destAddress,
            balanceSat: status?.balanceSats ?? 10_000
          }),
          (res) => MeshPageMessage.SettledWalletVerifyP2mr(res)
        )
      )
    },

    SettledWalletVerifyP2mr: ($, { ok, result, error }) =>
      $.evolve({
        walletBusy: null,
        walletP2mrResult: result,
        walletError: ok ? null : error
      })
  },
  view: (h, model) => {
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
            onToggleSwarmSeed: (modelId) =>
              MeshPageMessage.ClickedToggleSwarmSeed({ modelId }),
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
            onToggleSwarmSeed: (modelId) =>
              MeshPageMessage.ClickedToggleSwarmSeed({ modelId }),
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
        keys: model.apiKeys.map((k) =>
          projectApiKeyToUi(k, Date.now(), model.apiUpdatingKeyId)
        ),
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
        onKeyMinTierChange: (keyId, tier) =>
          MeshPageMessage.ChangedApiKeyMinTier({ keyId, tier }),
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
})

export const EmbeddedMeshPage = makeMeshPageComponent<never>("EmbeddedMeshPage", {
  pushTab: () => null,
  replaceTab: () => null,
  pushChatIndex: () => null
})

export const MeshPage = makeMeshPageComponent("MeshPage", {
  pushTab: (tab) => Command.map(Router.push(AppRoute, meshRouteForTab(tab)), () => Component.noop),
  replaceTab: (tab) =>
    Command.map(Router.replace(AppRoute, meshRouteForTab(tab)), () => Component.noop),
  pushChatIndex: () => Command.map(Router.push(AppRoute, AppRoute.ChatIndex()), () => Component.noop)
})
