import { Command, Component, Router, Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Stream } from "effect"
import type { MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { DevWalletStatus } from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import type { MeshWorkspaceTab } from "@openagentsinc/ui/desktop-kit"
import { SPLINE_GRAPH_INITIAL_STATE } from "@openagentsinc/ui"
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
  meshRouteForTab,
  normalizeMeshTab,
  streamPlaygroundCompletion
} from "../slices/MeshSlice.ts"
import {
  MeshPageMessage,
  MeshPageModel,
  MeshPageProps,
  renderMeshPageView
} from "./meshPageView.ts"

export { MeshPageMessage, MeshPageModel, MeshPageProps }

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

      pgModel: "openagents/pq4a-confidential",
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
      forgeNewJobBaseModel: "openagents/pq4a-confidential",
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
  view: (h, model) => renderMeshPageView(h, model)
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
