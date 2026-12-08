import { Command, Mount, Subscription } from "effect/ui"
import { Effect, Option, Queue, Schema, Stream } from "effect"
import {
  decodeQwen4TelemetryFrameOption,
  parseQwen4ViewerPrefs
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { VoiceThinkingLevel } from "@openagentsinc/voice"
import {
  type AppDesktopHostItem,
  parseAppDesktopHostItem
} from "./environmentsState.ts"
import {
  AppTeamInvitationItem,
  AppTeamItem,
  callAppCloudApi,
  parseAppInvitationItem,
  parseAppTeamItem,
  parseAppTeamMemberItem
} from "./teamsProjectsState.ts"
import {
  AppProjectItem,
  parseAppProjectItem,
  parseAppProjectWorkspace
} from "../pages/appProjectData.ts"
import { bareVoiceRuntime } from "../components/AppVoiceScreen.ts"
import {
  mapDictationIdeEventToMsg,
  parseDictationStatusPayload,
  setLocalDictationLevelSink
} from "./dictationCommands.ts"
import {
  type VoiceAccountContextInput,
  voiceActionsToActivityItems
} from "../services/AppVoiceTools.ts"
import {
  type AppLiveAccountProfile,
  type AppLiveCreditStatus,
  type AppLiveGitHubStatus,
  type AppLiveTeamDetails,
  type AppLiveTeamsBundle,
  deriveAppTitle,
  generateAppUuid
} from "../services/AppConvexSync.ts"
import {
  type AppConversationItem,
  type AppConversationSyncPayload,
  type AppModel,
  type AppWorkerEvent,
  isAppInteractiveAuth,
  parseAppPendingQuestion,
  parseAppPendingQuestionsArray,
  parseClaudeDelegatePrefs,
  parseClaudeDelegateStatus,
  parseErgoEndpointStatus,
  parseFireworksEndpointStatus,
  parseSubqEndpointStatus,
  parseTBenchTaskOptionsArray
} from "./schemas.ts"
import {
  isAnyPsionicModel,
  parseLocalModelSnapshot
} from "./helpers.ts"
import {
  parseAntigravityDelegatePrefs,
  parseAntigravityDelegateStatus,
  parseMcpStateSnapshot
} from "./antigravityAndMcpSchemas.ts"
import { AppMsg } from "./msg.ts"
import { isAppQwen4InferenceVizEligible } from "./qwen4VizHelpers.ts"
import {
  clampRightPaneWidthPx,
  defaultConvexSync,
  ensureNativeDispatchers,
  eventListeners,
  getAppIdeBridge,
  getLastBridgeEvents,
  getLiveConvexConnection,
  hasElectronIdeBridge,
  invokeNativeRpc,
  isElectronLocalModelHost,
  liveAccountProfileListeners,
  liveCachedReposListeners,
  liveConversationsListeners,
  liveCreditsListeners,
  liveDesktopHostsListeners,
  liveGitHubStatusListeners,
  liveProjectsListeners,
  liveProjectWorkspaceListeners,
  liveSnapshotListeners,
  liveTeamDetailsListeners,
  liveTeamsListeners,
  modelPickerListeners,
  type NativeDesktopWindow,
  newChatListeners,
  openEnvironmentsListeners,
  openSettingsListeners,
  postNativeMessage,
  requestAppLiveRefresh,
  requestNativeAuth,
  requestNativeCwd,
  requestNativeUpdateState,
  RIGHT_PANE_DEFAULT_WIDTH_PX,
  sidebarSearchListeners,
  sidebarToggleListeners
} from "./bridge.ts"
import { parseAppModelOptionsArray } from "./commands.ts"

export const bareWorkerEventsSubscription = Subscription.make(
  "openagents/AppWorkerEvents",
  Stream.callback<AppMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        ensureNativeDispatchers()
        const listener = (event: AppWorkerEvent, at: number) => {
          Queue.offerUnsafe(queue, AppMsg.WorkerEvent({ event, at }))
        }
        const onToggleSidebar = () => {
          Queue.offerUnsafe(queue, AppMsg.ToggledSidebar())
        }
        const onFocusSidebarSearch = () => {
          Queue.offerUnsafe(queue, AppMsg.FocusedSidebarSearch())
        }
        const onNewChat = () => {
          Queue.offerUnsafe(queue, AppMsg.StartedNewConversation())
        }
        const onOpenModelPicker = () => {
          Queue.offerUnsafe(queue, AppMsg.OpenedModelPicker())
        }
        const onOpenSettings = () => {
          Queue.offerUnsafe(queue, AppMsg.RequestedOpenSettings())
        }
        const onOpenEnvironments = () => {
          Queue.offerUnsafe(queue, AppMsg.EnvOpenedEnvironments())
        }
        const onWindowKeyDown = (ev: KeyboardEvent) => {
          if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "k") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, AppMsg.FocusedSidebarSearch())
          } else if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key === "'") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, AppMsg.OpenedModelPicker())
          } else if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key === ",") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, AppMsg.ToggledSettings())
          } else if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key === ".") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, AppMsg.ToggledFocusMode())
          } else if (
            (ev.metaKey || ev.ctrlKey) &&
            !ev.shiftKey &&
            !ev.altKey &&
            ev.key.toLowerCase() === "i"
          ) {
            ev.preventDefault()
            Queue.offerUnsafe(queue, AppMsg.ToggledChatInfoSidebar())
          } else if (
            (ev.metaKey || ev.ctrlKey) &&
            ev.shiftKey &&
            !ev.altKey &&
            ev.key.toLowerCase() === "i" &&
            latestAppVoiceModel !== null &&
            isAppQwen4InferenceVizEligible(latestAppVoiceModel)
          ) {
            ev.preventDefault()
            Queue.offerUnsafe(queue, AppMsg.ToggledQwen4InferenceViz())
          }
        }
        const onLiveConversations = (
          accountId: string,
          conversations: ReadonlyArray<AppConversationItem>
        ) => {
          Queue.offerUnsafe(
            queue,
            AppMsg.ConversationsSynced({ accountId, conversations: [...conversations] })
          )
        }
        const onLiveSnapshot = (snapshot: AppConversationSyncPayload) => {
          Queue.offerUnsafe(queue, AppMsg.ConversationSynced({ snapshot }))
        }
        const onLiveCredits = (accountId: string, credits: AppLiveCreditStatus) => {
          Queue.offerUnsafe(queue, AppMsg.CreditsLiveSynced({ accountId, credits }))
        }
        const onLiveTeams = (accountId: string, bundle: AppLiveTeamsBundle) => {
          const teams = bundle.teams
            .map(parseAppTeamItem)
            .filter((t): t is AppTeamItem => t !== null)
          const pendingInvitations = bundle.pendingInvitations
            .map(parseAppInvitationItem)
            .filter((i): i is AppTeamInvitationItem => i !== null)
          Queue.offerUnsafe(
            queue,
            AppMsg.TpTeamsLiveSynced({ accountId, teams, pendingInvitations })
          )
        }
        const onLiveTeamDetails = (accountId: string, details: AppLiveTeamDetails) => {
          const members = details.members
            .map(parseAppTeamMemberItem)
            .filter(
              (m): m is NonNullable<ReturnType<typeof parseAppTeamMemberItem>> => m !== null
            )
          const invitations = details.invitations
            .map(parseAppInvitationItem)
            .filter((i): i is AppTeamInvitationItem => i !== null)
          Queue.offerUnsafe(
            queue,
            AppMsg.TpTeamDetailsLiveSynced({
              accountId,
              details: { teamId: details.teamId, members, invitations }
            })
          )
        }
        const onLiveProjects = (
          accountId: string,
          teamId: string | null,
          rawProjects: ReadonlyArray<unknown>
        ) => {
          const projects = rawProjects
            .map(parseAppProjectItem)
            .filter((p): p is AppProjectItem => p !== null)
          Queue.offerUnsafe(queue, AppMsg.TpProjectsLiveSynced({ accountId, teamId, projects }))
        }
        const onLiveCachedRepos = (accountId: string, repos: ReadonlyArray<string>) => {
          Queue.offerUnsafe(
            queue,
            AppMsg.TpCachedReposLiveSynced({ accountId, cachedRepos: [...repos] })
          )
        }
        const onLiveProjectWorkspace = (
          accountId: string,
          projectId: string,
          rawWorkspace: unknown
        ) => {
          const workspace = parseAppProjectWorkspace(rawWorkspace)
          if (!workspace) return
          Queue.offerUnsafe(
            queue,
            AppMsg.TpProjectWorkspaceLiveSynced({ accountId, projectId, workspace })
          )
        }
        const onLiveGitHubStatus = (accountId: string, status: AppLiveGitHubStatus) => {
          Queue.offerUnsafe(
            queue,
            AppMsg.GitHubStatusLiveSynced({
              accountId,
              connected: status.connected,
              login: status.login,
              needsReauth: status.needsReauth
            })
          )
        }
        const onLiveAccountProfile = (accountId: string, profile: AppLiveAccountProfile) => {
          Queue.offerUnsafe(
            queue,
            AppMsg.AccountProfileLiveSynced({
              accountId,
              email: profile.email,
              displayName: profile.displayName
            })
          )
        }
        const onLiveDesktopHosts = (accountId: string, rawHosts: ReadonlyArray<unknown>) => {
          const hosts = rawHosts
            .map(parseAppDesktopHostItem)
            .filter((h): h is AppDesktopHostItem => h !== null)
          Queue.offerUnsafe(queue, AppMsg.DesktopHostsLiveSynced({ accountId, hosts }))
        }
        eventListeners.add(listener)
        sidebarToggleListeners.add(onToggleSidebar)
        sidebarSearchListeners.add(onFocusSidebarSearch)
        newChatListeners.add(onNewChat)
        modelPickerListeners.add(onOpenModelPicker)
        openSettingsListeners.add(onOpenSettings)
        openEnvironmentsListeners.add(onOpenEnvironments)
        liveConversationsListeners.add(onLiveConversations)
        liveSnapshotListeners.add(onLiveSnapshot)
        liveCreditsListeners.add(onLiveCredits)
        liveTeamsListeners.add(onLiveTeams)
        liveTeamDetailsListeners.add(onLiveTeamDetails)
        liveProjectsListeners.add(onLiveProjects)
        liveCachedReposListeners.add(onLiveCachedRepos)
        liveProjectWorkspaceListeners.add(onLiveProjectWorkspace)
        liveGitHubStatusListeners.add(onLiveGitHubStatus)
        liveAccountProfileListeners.add(onLiveAccountProfile)
        liveDesktopHostsListeners.add(onLiveDesktopHosts)
        const onWindowOnline = () => {
          postNativeMessage({ method: "networkOnline" })
        }
        if (typeof window !== "undefined") {
          window.addEventListener("keydown", onWindowKeyDown)
          window.addEventListener("online", onWindowOnline)
        }
        const ideBridge = getAppIdeBridge()
        if (ideBridge?.invokeIde) {
          void ideBridge
            .invokeIde<Record<string, unknown>>("ideGetState")
            .then((res) => {
              if (!res || typeof res !== "object") return
              const prefs = (res["prefs"] ?? res) as Record<string, unknown>
              const selectedModel =
                typeof prefs["selectedModel"] === "string"
                  ? prefs["selectedModel"]
                  : typeof res["selectedModel"] === "string"
                    ? res["selectedModel"]
                    : ""
              const interactiveApprovals =
                typeof prefs["interactiveApprovals"] === "boolean"
                  ? prefs["interactiveApprovals"]
                  : Boolean(res["interactiveApprovals"])
              const models = parseAppModelOptionsArray(res["models"])
              if (selectedModel.length > 0 || models.length > 0) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.IdePreferencesSynced({
                    selectedModel: "agent-q/agent-q",
                    interactiveApprovals,
                    models: [...models]
                  })
                )
              }
            })
            .catch(() => undefined)
        }
        const { lastAuthEvent, lastCwdEvent, lastUpdateEvent, lastAppVersionEvent, lastColorThemeEvent } = getLastBridgeEvents()
        if (lastAuthEvent !== null) {
          Queue.offerUnsafe(
            queue,
            AppMsg.WorkerEvent({ event: lastAuthEvent.event, at: lastAuthEvent.at })
          )
        }
        if (lastCwdEvent !== null) {
          Queue.offerUnsafe(
            queue,
            AppMsg.WorkerEvent({ event: lastCwdEvent.event, at: lastCwdEvent.at })
          )
        }
        if (lastUpdateEvent !== null) {
          Queue.offerUnsafe(
            queue,
            AppMsg.WorkerEvent({ event: lastUpdateEvent.event, at: lastUpdateEvent.at })
          )
        }
        if (lastAppVersionEvent !== null) {
          Queue.offerUnsafe(
            queue,
            AppMsg.WorkerEvent({ event: lastAppVersionEvent.event, at: lastAppVersionEvent.at })
          )
        }
        if (lastColorThemeEvent !== null) {
          Queue.offerUnsafe(
            queue,
            AppMsg.WorkerEvent({ event: lastColorThemeEvent.event, at: lastColorThemeEvent.at })
          )
        }
        requestNativeAuth()
        requestNativeCwd()
        requestNativeUpdateState()
        return {
          listener,
          onToggleSidebar,
          onFocusSidebarSearch,
          onNewChat,
          onOpenModelPicker,
          onOpenSettings,
          onOpenEnvironments,
          onWindowKeyDown,
          onWindowOnline,
          onLiveConversations,
          onLiveSnapshot,
          onLiveCredits,
          onLiveTeams,
          onLiveTeamDetails,
          onLiveProjects,
          onLiveCachedRepos,
          onLiveProjectWorkspace,
          onLiveGitHubStatus,
          onLiveAccountProfile,
          onLiveDesktopHosts
        }
      }),
      ({
        listener,
        onToggleSidebar,
        onFocusSidebarSearch,
        onNewChat,
        onOpenModelPicker,
        onOpenSettings,
        onOpenEnvironments,
        onWindowKeyDown,
        onWindowOnline,
        onLiveConversations,
        onLiveSnapshot,
        onLiveCredits,
        onLiveTeams,
        onLiveTeamDetails,
        onLiveProjects,
        onLiveCachedRepos,
        onLiveProjectWorkspace,
        onLiveGitHubStatus,
        onLiveAccountProfile,
        onLiveDesktopHosts
      }) =>
        Effect.sync(() => {
          eventListeners.delete(listener)
          sidebarToggleListeners.delete(onToggleSidebar)
          sidebarSearchListeners.delete(onFocusSidebarSearch)
          newChatListeners.delete(onNewChat)
          modelPickerListeners.delete(onOpenModelPicker)
          openSettingsListeners.delete(onOpenSettings)
          openEnvironmentsListeners.delete(onOpenEnvironments)
          liveConversationsListeners.delete(onLiveConversations)
          liveSnapshotListeners.delete(onLiveSnapshot)
          liveCreditsListeners.delete(onLiveCredits)
          liveTeamsListeners.delete(onLiveTeams)
          liveTeamDetailsListeners.delete(onLiveTeamDetails)
          liveProjectsListeners.delete(onLiveProjects)
          liveCachedReposListeners.delete(onLiveCachedRepos)
          liveProjectWorkspaceListeners.delete(onLiveProjectWorkspace)
          liveGitHubStatusListeners.delete(onLiveGitHubStatus)
          liveAccountProfileListeners.delete(onLiveAccountProfile)
          liveDesktopHostsListeners.delete(onLiveDesktopHosts)
          if (typeof window !== "undefined") {
            window.removeEventListener("keydown", onWindowKeyDown)
            window.removeEventListener("online", onWindowOnline)
          }
        })
    )
  )
)

export const makeAppConvexAccountLiveSubscription = (accountId: string) =>
  Subscription.make("openagents/AppConvexAccountLive", accountId, (acct) =>
    Stream.callback<AppMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const _liveConn = getLiveConvexConnection()
            if (_liveConn !== null) {
              _liveConn.start(acct)
          }
          const onFocus = () => requestAppLiveRefresh(false)
          const onVisibility = () => {
            if (typeof document !== "undefined" && document.visibilityState === "visible") {
              requestAppLiveRefresh(false)
            }
          }
          const onOnline = () => requestAppLiveRefresh(true)
          let lastInputPrewarmMs = 0
          const onFocusIn = (evt: FocusEvent) => {
            const target = evt.target
            if (!(target instanceof HTMLElement)) return
            if (target.getAttribute("data-testid") !== "app-input") return
            const now = Date.now()
            if (now - lastInputPrewarmMs < 60_000) return
            lastInputPrewarmMs = now
            postNativeMessage({ method: "prewarmInference" })
          }
          if (typeof window !== "undefined") {
            window.addEventListener("focus", onFocus)
            window.addEventListener("online", onOnline)
          }
          if (typeof document !== "undefined") {
            document.addEventListener("visibilitychange", onVisibility)
            document.addEventListener("focusin", onFocusIn)
          }
          return () => {
            if (typeof window !== "undefined") {
              window.removeEventListener("focus", onFocus)
              window.removeEventListener("online", onOnline)
            }
            if (typeof document !== "undefined") {
              document.removeEventListener("visibilitychange", onVisibility)
              document.removeEventListener("focusin", onFocusIn)
            }
            const _liveConn = getLiveConvexConnection()
              if (_liveConn !== null) {
                _liveConn.stop()
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const makeAppConvexConversationLiveSubscription = (accountId: string, conversationId: string) =>
  Subscription.make("openagents/AppConvexConversationLive", [accountId, conversationId] as const, ([, convId]) =>
    Stream.callback<AppMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const _liveConn = getLiveConvexConnection()
            if (_liveConn !== null) {
              _liveConn.watchConversation(convId)
          }
          return () => {
            const _liveConn = getLiveConvexConnection()
              if (_liveConn !== null) {
                _liveConn.unwatchConversation(convId)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const makeAppConvexProjectsTeamLiveSubscription = (accountId: string, teamId: string | null) =>
  Subscription.make("openagents/AppConvexProjectsTeamLive", [accountId, teamId] as const, ([, activeTeam]) =>
    Stream.callback<AppMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const _liveConn = getLiveConvexConnection()
            if (_liveConn !== null) {
              _liveConn.watchProjectsTeam(activeTeam)
          }
          return () => undefined
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const makeAppConvexTeamDetailsLiveSubscription = (accountId: string, teamId: string) =>
  Subscription.make("openagents/AppConvexTeamDetailsLive", [accountId, teamId] as const, ([, tid]) =>
    Stream.callback<AppMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const _liveConn = getLiveConvexConnection()
            if (_liveConn !== null) {
              _liveConn.watchTeamDetails(tid)
          }
          return () => {
            const _liveConn = getLiveConvexConnection()
              if (_liveConn !== null) {
                _liveConn.unwatchTeamDetails(tid)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const makeAppConvexProjectWorkspaceLiveSubscription = (accountId: string, projectId: string) =>
  Subscription.make("openagents/AppConvexProjectWorkspaceLive", [accountId, projectId] as const, ([, pid]) =>
    Stream.callback<AppMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const _liveConn = getLiveConvexConnection()
            if (_liveConn !== null) {
              _liveConn.watchProjectWorkspace(pid)
          }
          return () => {
            const _liveConn = getLiveConvexConnection()
              if (_liveConn !== null) {
                _liveConn.unwatchProjectWorkspace(pid)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

export const extractClipboardImageFiles = (dt: DataTransfer | null): ReadonlyArray<File> => {
  if (!dt) return []
  const files: Array<File> = []
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i]
      if (!item || item.kind !== "file") continue
      const file = item.getAsFile()
      if (file && file.type.toLowerCase().startsWith("image/")) {
        files.push(file)
      }
    }
  }
  if (files.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      const file = dt.files[i]
      if (file && file.type.toLowerCase().startsWith("image/")) {
        files.push(file)
      }
    }
  }
  return files
}

export const hasFileTransfer = (dt: DataTransfer | null): boolean => {
  if (!dt) return false
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i += 1) {
      if (dt.types[i] === "Files") return true
    }
  }
  return Boolean(dt.files && dt.files.length > 0)
}

export const bareImageEventsSubscription = Subscription.make(
  "openagents/AppImageEvents",
  Stream.callback<AppMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") {
          return () => {}
        }
        let dragDepth = 0
        const isHandledByDesktopComposer = (ev: Event): boolean => {
          const target = ev.target
          return target instanceof Element && target.closest(".oa-composer-shell") !== null
        }
        const onPaste = (ev: ClipboardEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          const files = extractClipboardImageFiles(ev.clipboardData)
          if (files.length === 0) return
          ev.preventDefault()
          Queue.offerUnsafe(queue, AppMsg.AddedImageFiles({ files }))
        }
        const onDragEnter = (ev: DragEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          if (!hasFileTransfer(ev.dataTransfer)) return
          ev.preventDefault()
          dragDepth += 1
          if (dragDepth === 1) {
            Queue.offerUnsafe(queue, AppMsg.DraggingImagesChanged({ dragging: true }))
          }
        }
        const onDragOver = (ev: DragEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          if (!hasFileTransfer(ev.dataTransfer)) return
          ev.preventDefault()
          if (ev.dataTransfer) {
            ev.dataTransfer.dropEffect = "copy"
          }
        }
        const onDragLeave = (ev: DragEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          if (dragDepth <= 0) return
          ev.preventDefault()
          dragDepth = Math.max(0, dragDepth - 1)
          if (dragDepth === 0) {
            Queue.offerUnsafe(queue, AppMsg.DraggingImagesChanged({ dragging: false }))
          }
        }
        const onDrop = (ev: DragEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          const hadFiles = hasFileTransfer(ev.dataTransfer)
          if (dragDepth > 0 || hadFiles) {
            ev.preventDefault()
          }
          dragDepth = 0
          Queue.offerUnsafe(queue, AppMsg.DraggingImagesChanged({ dragging: false }))
          const dt = ev.dataTransfer
          if (!dt || !dt.files || dt.files.length === 0) return
          const dropped = Array.from(dt.files)
          Queue.offerUnsafe(queue, AppMsg.AddedImageFiles({ files: dropped }))
        }
        window.addEventListener("paste", onPaste)
        window.addEventListener("dragenter", onDragEnter)
        window.addEventListener("dragover", onDragOver)
        window.addEventListener("dragleave", onDragLeave)
        window.addEventListener("drop", onDrop)
        return () => {
          window.removeEventListener("paste", onPaste)
          window.removeEventListener("dragenter", onDragEnter)
          window.removeEventListener("dragover", onDragOver)
          window.removeEventListener("dragleave", onDragLeave)
          window.removeEventListener("drop", onDrop)
        }
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

export const bareSubagentClockSubscription = Subscription.make(
  "openagents/AppSubagentClock",
  Stream.callback<AppMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof setInterval !== "function") return () => {}
        const timer = setInterval(() => {
          Queue.offerUnsafe(queue, AppMsg.SubagentClockTick({ now: Date.now() }))
        }, 1000)
        return () => clearInterval(timer)
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

export const makeAppJobPollSubscription = (jobId: string) =>
  Subscription.make(
    `openagents/AppJobPoll:${jobId}`,
    Stream.callback<AppMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof setInterval !== "function") return () => {}
          const timer = setInterval(() => {
            Queue.offerUnsafe(queue, AppMsg.JobPollTick({ jobId }))
          }, 2000)
          return () => clearInterval(timer)
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

let latestAppVoiceModel: AppModel | null = null
let activeAppVoiceMsgDispatch: ((msg: AppMsg) => void) | null = null
export const voiceDispatchedConvIds = new Set<string>()

export const hasNativeMessageBridge = (): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as NativeDesktopWindow
  return (
    typeof win.OpenAgentsDesktop?.agent?.postMessage === "function" ||
    typeof win.__oaDesktopPostMessage === "function" ||
    Boolean(win.webkit?.messageHandlers?.oaDesktop)
  )
}

export const notifyVoiceDispatchedOutcome = (
  conversationId: string,
  outcome: {
    readonly ending: string
    readonly replyText: string
    readonly errorText: string
  }
): void => {
  const id = conversationId.trim()
  if (!id || !voiceDispatchedConvIds.has(id)) return
  const isErr =
    outcome.ending === "error" ||
    outcome.ending === "failed" ||
    outcome.ending === "usage_limit" ||
    outcome.ending === "auth_required" ||
    outcome.errorText.trim().length > 0
  const title = latestAppVoiceModel?.conversations.find((c) => c.id === id)?.title || id
  const note = isErr
    ? `[Live Coding Chat Update] "${title}" [conversationId=${id}] hit an error (${outcome.ending}): ${outcome.errorText.trim().slice(0, 300) || "unknown error"}.`
    : `[Live Coding Chat Update] "${title}" [conversationId=${id}] finished (${outcome.ending}). Reply summary: ${outcome.replyText.trim().slice(0, 320) || "(completed with tool actions)"}.`
  bareVoiceRuntime.sendContextUpdate(note)
}

export const formatAppMessageForVoicePreview = (m: {
  readonly role: string
  readonly text: string
  readonly errorText: string
  readonly streaming?: boolean | undefined
  readonly activity: ReadonlyArray<{
    readonly kind: string
    readonly command?: string | undefined
    readonly description?: string | undefined
    readonly path?: string | undefined
  }>
}): { readonly role: string; readonly text: string } => {
  const main = m.text.trim()
  if (main.length > 0) {
    return { role: m.role, text: main }
  }
  if (m.errorText.trim().length > 0) {
    return { role: m.role, text: `[Error: ${m.errorText.trim()}]` }
  }
  if (m.activity.length > 0) {
    const summary = m.activity
      .slice(-4)
      .map((a) => a.description || a.command || a.path || a.kind)
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .join(", ")
    return {
      role: m.role,
      text: m.streaming
        ? `[Working in progress: ${summary || `${m.activity.length} steps`}]`
        : `[Completed steps: ${summary || `${m.activity.length} steps`}]`
    }
  }
  return { role: m.role, text: m.streaming ? "[Starting...]" : "" }
}

export const buildLiveVoiceContextFromModel = (model: AppModel | null): VoiceAccountContextInput => {
  if (!model) {
    return {
      userLabel: "User",
      userEmail: "",
      activeTeamId: null,
      teams: [],
      projects: [],
      activeProjectWorkspace: null,
      cwd: "",
      recentCwds: [],
      conversations: [],
      runningWork: [],
      creditsLabel: "$0.00",
      voiceName: "Sulafat",
      hasElectronDesktop: hasElectronIdeBridge(),
      hasCloudAuth: false
    }
  }
  const activeBgChats = Object.values(model.backgroundThreads)
    .filter((bg) => bg.streaming || bg.submitting)
    .map((bg) => {
      const meta = model.conversations.find((c) => c.id === bg.conversationId)
      return {
        id: bg.conversationId,
        title: meta?.title || bg.conversationId,
        status: bg.streaming ? "streaming" : "submitting",
        kind: "chat" as const,
        detail: bg.cwd || undefined
      }
    })
  const activeFgChat =
    (model.streaming || model.submitting) && model.conversationId.trim().length > 0
      ? [
          {
            id: model.conversationId,
            title:
              model.conversations.find((c) => c.id === model.conversationId)?.title ||
              model.conversationId,
            status: model.streaming ? "streaming" : "submitting",
            kind: "chat" as const,
            detail: model.cwd || undefined
          }
        ]
      : []
  const runningWork = [
    ...activeFgChat,
    ...activeBgChats,
    ...model.subagents
      .filter((s) => s.status === "running")
      .map((s) => ({
        id: s.id,
        title: s.description || s.agent || "Subagent",
        status: s.status,
        kind: "subagent" as const,
        detail: s.currentAction || undefined
      })),
    ...model.jobs
      .filter((j) => j.status === "running")
      .map((j) => ({
        id: j.id,
        title: j.title || j.command || "Background job",
        status: j.status,
        kind: "job" as const,
        detail: j.command || undefined
      }))
  ]
  return {
    userLabel: model.authLabel || model.authEmail || "User",
    userEmail: model.authEmail || "",
    activeTeamId: model.tp.activeTeamId,
    teams: model.tp.teams,
    projects: model.tp.projects,
    activeProjectWorkspace: model.tp.workspace,
    cwd: model.cwd,
    recentCwds: model.recentCwds,
    conversations: model.conversations.map((c) => ({
      id: c.id,
      title: c.title,
      cwd: c.workspace
    })),
    runningWork,
    creditsLabel: formatUsdCredits(model.credits.balanceUsdMicros),
    voiceName: model.voice.voiceName,
    hasElectronDesktop: hasElectronIdeBridge(),
    hasCloudAuth: model.authState === "signed_in"
  }
}

export const ensureAppVoiceHostHooks = (): void => {
  bareVoiceRuntime.setHostHooks({
    getContext: () => buildLiveVoiceContextFromModel(latestAppVoiceModel),
    callCloudApi: (method, path, body) =>
      callAppCloudApi(invokeNativeRpc, method, path, body),
    loadConversationPreview: async (conversationId) => {
      const cleanId = conversationId.trim()
      const model = latestAppVoiceModel
      const meta = model?.conversations.find((c) => c.id === cleanId)
      if (model && model.conversationId === cleanId && model.messages.length > 0) {
        const last = model.messages[model.messages.length - 1]
        return {
          ok: true,
          title: meta?.title || undefined,
          status: model.streaming ? "streaming" : model.submitting ? "submitting" : "idle",
          ...(last?.errorText?.trim() ? { errorText: last.errorText.trim() } : {}),
          messages: model.messages.map(formatAppMessageForVoicePreview)
        }
      }
      const bg = model?.backgroundThreads[cleanId]
      if (bg && bg.messages.length > 0) {
        const last = bg.messages[bg.messages.length - 1]
        return {
          ok: true,
          title: meta?.title || undefined,
          status: bg.streaming ? "streaming" : bg.submitting ? "submitting" : "idle",
          ...(last?.errorText?.trim() ? { errorText: last.errorText.trim() } : {}),
          messages: bg.messages.map(formatAppMessageForVoicePreview)
        }
      }
      try {
        const snap = await defaultConvexSync.loadConversationSnapshot(cleanId)
        if (!snap) {
          return { ok: false, messages: [], error: "Conversation not found in Convex." }
        }
        const lastSnap = snap.messages[snap.messages.length - 1]
        return {
          ok: true,
          title: meta?.title || undefined,
          status: "idle",
          ...(lastSnap?.errorText?.trim() ? { errorText: lastSnap.errorText.trim() } : {}),
          messages: snap.messages.map(formatAppMessageForVoicePreview)
        }
      } catch (err) {
        return {
          ok: false,
          messages: [],
          error: err instanceof Error ? err.message : String(err)
        }
      }
    },
    invokeElectronIde: async <T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>
    ) => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) return null
      try {
        return await bridge.invokeIde<T>(method, params)
      } catch {
        return null
      }
    },
    dispatchCodingChat: async ({ conversationId, openOnScreen, prompt }) => {
      const model = latestAppVoiceModel
      if (!model || !isAppInteractiveAuth(model.authState)) {
        return {
          ok: false,
          conversationId: conversationId?.trim() || "",
          error: "Log in to OpenAgents (or select a local model) to start a coding chat."
        }
      }
      if (model.authState === "local_only" && !isAnyPsionicModel(model.selectedModel)) {
        return {
          ok: false,
          conversationId: conversationId?.trim() || "",
          error: "Log in to run cloud models, or switch to a local model."
        }
      }
      if (!hasNativeMessageBridge() || !activeAppVoiceMsgDispatch) {
        return {
          ok: false,
          conversationId: conversationId?.trim() || "",
          error: "OpenAgents Desktop coding engine bridge is unavailable."
        }
      }
      const targetConvId = conversationId?.trim() || generateAppUuid()
      const turnId = generateAppUuid()
      const existingTitle = model.conversations.find((c) => c.id === targetConvId)?.title
      const title =
        existingTitle && existingTitle.trim().length > 0 ? existingTitle : deriveAppTitle(prompt)
      voiceDispatchedConvIds.add(targetConvId)
      activeAppVoiceMsgDispatch(
        AppMsg.VoiceStartedCodingChat({
          conversationId: targetConvId,
          turnId,
          prompt,
          openOnScreen: Boolean(openOnScreen)
        })
      )
      return { ok: true, conversationId: targetConvId, title }
    },
    navigate: ({ conversationId, projectId, view }) => {
      activeAppVoiceMsgDispatch?.(
        AppMsg.VoiceOpenTargetRequested({
          view,
          projectId: projectId ?? null,
          conversationId: conversationId ?? null
        })
      )
    },
    refreshProjects: () => {
      activeAppVoiceMsgDispatch?.(AppMsg.TpRefreshedAll())
    },
    generateConversationId: () => generateAppUuid(),
    saveVoiceTurn: async ({ conversationId, isFirstMessage, turn }) => {
      const model = latestAppVoiceModel
      if (!model || model.authState !== "signed_in") return false
      const userPrompt = turn.userText.trim()
      const assistantReply = turn.assistantText.trim()
      const activity = voiceActionsToActivityItems(turn.actions)
      if (!userPrompt && !assistantReply && activity.length === 0) return false
      const turnId = generateAppUuid()
      const cwd = model.cwd || ""
      const voiceModelId = `google/${model.voice.model || "gemini-4-live"}`
      let okUser = false
      if (userPrompt.length > 0) {
        okUser = await defaultConvexSync.saveUserMessage({
          conversationId,
          turnId,
          text: userPrompt,
          cwd,
          isFirstMessage,
          model: voiceModelId
        })
      }
      let okAssistant = false
      if (assistantReply.length > 0 || activity.length > 0) {
        okAssistant = await defaultConvexSync.saveAssistantTurn({
          conversationId,
          turnId,
          text: assistantReply,
          activity,
          errorText: "",
          ending: "finished",
          cwd,
          model: voiceModelId
        })
      }
      return okUser || okAssistant
    }
  })
}

export const voiceConnectCmd = Command.make(
  "openagents/VoiceConnect",
  {
    args: {
      voiceName: Schema.String,
      thinkingLevel: VoiceThinkingLevel,
      preserveConversation: Schema.optional(Schema.Boolean)
    }
  },
  ({ preserveConversation, thinkingLevel, voiceName }) =>
    Effect.promise<AppMsg>(async () => {
      ensureAppVoiceHostHooks()
      const result = await bareVoiceRuntime.connect({
        voiceName,
        thinkingLevel,
        preserveConversation
      })
      if (result.ok) {
        return AppMsg.VoiceConnectSettled({
          ok: true,
          error: null,
          configured: result.config.configured,
          source: result.config.source,
          micPermission: result.config.micPermission
        })
      }
      return AppMsg.VoiceConnectSettled({
        ok: false,
        error: result.error,
        configured: result.config?.configured ?? false,
        source: result.config?.source ?? "none",
        micPermission: result.config?.micPermission ?? "unknown"
      })
    })
)

export const voiceDisconnectCmd = Command.make("openagents/VoiceDisconnect", {}, () =>
  Effect.promise<AppMsg>(async () => {
    await bareVoiceRuntime.disconnect()
    return AppMsg.VoiceDisconnectSettled()
  })
)

export const voiceSaveApiKeyCmd = Command.make(
  "openagents/VoiceSaveApiKey",
  {
    args: {
      apiKey: Schema.String
    }
  },
  ({ apiKey }) =>
    Effect.promise<AppMsg>(async () => {
      try {
        const cfg = await bareVoiceRuntime.saveApiKey(apiKey)
        return AppMsg.VoiceKeyActionSettled({
          configured: cfg.configured,
          source: cfg.source,
          micPermission: cfg.micPermission,
          autoConnect: cfg.configured,
          error: null
        })
      } catch (err) {
        return AppMsg.VoiceKeyActionSettled({
          configured: false,
          source: "none",
          micPermission: "unknown",
          autoConnect: false,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const voiceClearApiKeyCmd = Command.make("openagents/VoiceClearApiKey", {}, () =>
  Effect.promise<AppMsg>(async () => {
    try {
      await bareVoiceRuntime.disconnect()
      const cfg = await bareVoiceRuntime.clearApiKey()
      return AppMsg.VoiceKeyActionSettled({
        configured: cfg.configured,
        source: cfg.source,
        micPermission: cfg.micPermission,
        autoConnect: false,
        error: null
      })
    } catch (err) {
      return AppMsg.VoiceKeyActionSettled({
        configured: false,
        source: "none",
        micPermission: "unknown",
        autoConnect: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

export const bareVoiceEventsSubscription = Subscription.make(
  "openagents/AppVoiceEvents",
  Stream.callback<AppMsg>((queue) =>
    Effect.gen(function* () {
      let disposed = false
      ensureAppVoiceHostHooks()
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          activeAppVoiceMsgDispatch = (msg) => {
            if (!disposed) Queue.offerUnsafe(queue, msg)
          }
          const unsub = bareVoiceRuntime.subscribe((snap) => {
            if (disposed) return
            Queue.offerUnsafe(
              queue,
              AppMsg.VoiceSnapshotReceived({
                status: snap.status,
                activity: snap.activity,
                model: snap.model,
                voiceName: snap.voiceName,
                thinkingLevel: snap.thinkingLevel,
                muted: snap.muted,
                micActive: snap.micActive,
                micNotice: snap.micNotice,
                inputLevel: snap.inputLevel,
                outputLevel: snap.outputLevel,
                ttfaMs: snap.ttfaMs,
                connectedAtMs: snap.connectedAtMs,
                error: snap.error,
                transcripts: [...snap.transcripts],
                actions: [...snap.actions],
                voiceConversationId: snap.voiceConversationId,
                savedTurnCount: snap.savedTurnCount
              })
            )
          })
          return () => {
            disposed = true
            activeAppVoiceMsgDispatch = null
            unsub()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )

      yield* Effect.forkScoped(
        Effect.promise(async () => {
          const cfg = await bareVoiceRuntime.fetchConfig()
          if (disposed) return
          Queue.offerUnsafe(
            queue,
            AppMsg.VoiceConfigLoaded({
              configured: cfg.configured,
              source: cfg.source,
              model: cfg.model,
              voiceName: cfg.voiceName,
              micPermission: cfg.micPermission
            })
          )
        })
      )
    })
  )
)

export const bareLocalModelSubscription = Subscription.make(
  "openagents/AppLocalModelEvents",
  Stream.callback<AppMsg>((queue) =>
    Effect.gen(function* () {
      if (!isElectronLocalModelHost()) return
      const bridge = getAppIdeBridge()
      if (!bridge) return

      let disposed = false
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const unsub = bridge.onIdeEvent?.((raw) => {
            if (disposed || typeof raw !== "object" || raw === null) return
            const ev = raw as Record<string, unknown>
            if (ev["kind"] === "local_model") {
              const parsed = parseLocalModelSnapshot(ev["snapshot"])
              if (parsed) {
                Queue.offerUnsafe(queue, AppMsg.LocalModelSnapshotReceived({ snapshot: parsed }))
              }
            }
            if (ev["kind"] === "ergo_status") {
              const parsedErgo = parseErgoEndpointStatus(ev["ergoStatus"])
              if (parsedErgo) {
                const parsedModels = parseAppModelOptionsArray(ev["models"])
                Queue.offerUnsafe(
                  queue,
                  AppMsg.ErgoStatusReceived({
                    status: parsedErgo,
                    ...(parsedModels.length > 0 ? { models: parsedModels } : {})
                  })
                )
              }
            }
            if (ev["kind"] === "fireworks_status") {
              const parsedFw = parseFireworksEndpointStatus(ev["fireworksStatus"])
              if (parsedFw) {
                const parsedModels = parseAppModelOptionsArray(ev["models"])
                Queue.offerUnsafe(
                  queue,
                  AppMsg.FireworksStatusReceived({
                    status: parsedFw,
                    ...(parsedModels.length > 0 ? { models: parsedModels } : {})
                  })
                )
              }
            }
            if (ev["kind"] === "subq_status") {
              const parsedSubq = parseSubqEndpointStatus(ev["subqStatus"])
              if (parsedSubq) {
                Queue.offerUnsafe(queue, AppMsg.SubqStatusReceived({ status: parsedSubq }))
              }
            }
            if (ev["kind"] === "tbench_catalog") {
              const parsedTBench = parseTBenchTaskOptionsArray(ev["tbenchTasks"])
              if (parsedTBench.length > 0) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.TBenchCatalogReceived({ tasks: [...parsedTBench] })
                )
              }
            }
            if (ev["kind"] === "claude_delegate_status") {
              const parsedDelegate = parseClaudeDelegateStatus(ev["claudeDelegateStatus"])
              const parsedPrefs = parseClaudeDelegatePrefs(ev["prefs"])
              if (parsedDelegate) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.ClaudeDelegateStatusReceived({
                    status: parsedDelegate,
                    prefs: parsedPrefs
                  })
                )
              }
            }
            if (ev["kind"] === "antigravity_delegate_status") {
              const parsedAgy = parseAntigravityDelegateStatus(ev["antigravityDelegateStatus"])
              const parsedAgyPrefs = parseAntigravityDelegatePrefs(ev["prefs"])
              if (parsedAgy) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.AntigravityStatusReceived({
                    status: parsedAgy,
                    prefs: parsedAgyPrefs
                  })
                )
              }
            }
            if (ev["kind"] === "mcp_state") {
              const parsedMcp = parseMcpStateSnapshot(ev["mcpState"])
              if (parsedMcp) {
                Queue.offerUnsafe(queue, AppMsg.McpStateReceived({ snapshot: parsedMcp }))
              }
            }
            if (ev["kind"] === "qwen4_inference_telemetry") {
              const decoded = decodeQwen4TelemetryFrameOption(ev["frame"])
              if (Option.isSome(decoded)) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.Qwen4VizTelemetryReceived({ frame: decoded.value })
                )
              }
            }
            if (ev["kind"] === "qwen4_inference_toggle") {
              Queue.offerUnsafe(queue, AppMsg.ToggledQwen4InferenceViz())
            }
            if (ev["kind"] === "qwen4_inference_popout") {
              Queue.offerUnsafe(
                queue,
                AppMsg.Qwen4VizPopoutSettled({ poppedOut: ev["poppedOut"] === true })
              )
            }
            if (ev["kind"] === "qwen4_inference_prefs") {
              const prefs = parseQwen4ViewerPrefs(ev["qwen4Viewer"])
              Queue.offerUnsafe(queue, AppMsg.Qwen4VizPrefsSynced(prefs))
            }
            if (ev["kind"] === "dictation_event") {
              const dm = mapDictationIdeEventToMsg(ev)
              if (dm) Queue.offerUnsafe(queue, dm)
            }
            if (ev["kind"] === "question_asked") {
              const parsedQuestion = parseAppPendingQuestion(ev["request"] ?? ev)
              if (parsedQuestion) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.QuestionAskedReceived({ question: parsedQuestion })
                )
              }
            }
            if (ev["kind"] === "question_resolved") {
              const qId = typeof ev["id"] === "string" ? ev["id"].trim() : ""
              if (qId.length > 0) {
                const status = ev["status"] === "cancelled" ? "cancelled" : "replied"
                Queue.offerUnsafe(queue, AppMsg.QuestionResolvedReceived({ id: qId, status }))
              }
            }
          })
          setLocalDictationLevelSink((level) => {
            if (!disposed) {
              Queue.offerUnsafe(queue, AppMsg.LocalDictationLevelChanged({ level }))
            }
          })
          return () => {
            disposed = true
            setLocalDictationLevelSink(null)
            unsub?.()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )

      if (bridge.invokeIde) {
        const invokeIde = bridge.invokeIde
        yield* Effect.forkScoped(
          Effect.promise(async () => {
            try {
              const [res, ideRes, dictRes] = await Promise.all([
                invokeIde<Record<string, unknown>>("localModelGetState").catch(() => null),
                invokeIde<Record<string, unknown>>("ideGetState").catch(() => null),
                invokeIde<Record<string, unknown>>("dictationGetStatus").catch(() => null)
              ])
              if (disposed) return
              const parsedDict = parseDictationStatusPayload(dictRes?.["status"])
              if (parsedDict) {
                Queue.offerUnsafe(queue, AppMsg.LocalDictationStatusReceived(parsedDict))
              }
              const parsed =
                parseLocalModelSnapshot(res) ?? parseLocalModelSnapshot(ideRes?.["localModel"])
              if (parsed) {
                Queue.offerUnsafe(queue, AppMsg.LocalModelSnapshotReceived({ snapshot: parsed }))
              }
              const parsedErgo = parseErgoEndpointStatus(ideRes?.["ergoStatus"])
              if (parsedErgo) {
                Queue.offerUnsafe(queue, AppMsg.ErgoStatusReceived({ status: parsedErgo }))
              }
              const parsedSubq = parseSubqEndpointStatus(ideRes?.["subqStatus"])
              if (parsedSubq) {
                Queue.offerUnsafe(queue, AppMsg.SubqStatusReceived({ status: parsedSubq }))
              }
              const parsedFw = parseFireworksEndpointStatus(ideRes?.["fireworksStatus"])
              if (parsedFw) {
                Queue.offerUnsafe(queue, AppMsg.FireworksStatusReceived({ status: parsedFw }))
              }
              const parsedDelegate = parseClaudeDelegateStatus(ideRes?.["claudeDelegateStatus"])
              const parsedDelegatePrefs = parseClaudeDelegatePrefs(ideRes?.["prefs"])
              if (parsedDelegate) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.ClaudeDelegateStatusReceived({
                    status: parsedDelegate,
                    prefs: parsedDelegatePrefs
                  })
                )
              }
              const parsedAgy = parseAntigravityDelegateStatus(
                ideRes?.["antigravityDelegateStatus"]
              )
              const parsedAgyPrefs = parseAntigravityDelegatePrefs(ideRes?.["prefs"])
              if (parsedAgy) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.AntigravityStatusReceived({
                    status: parsedAgy,
                    prefs: parsedAgyPrefs
                  })
                )
              }
              const parsedMcp = parseMcpStateSnapshot(ideRes?.["mcpState"])
              if (parsedMcp) {
                Queue.offerUnsafe(queue, AppMsg.McpStateReceived({ snapshot: parsedMcp }))
              }
              const parsedTBenchTasks = parseTBenchTaskOptionsArray(ideRes?.["tbenchTasks"])
              if (parsedTBenchTasks.length > 0) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.TBenchCatalogReceived({ tasks: [...parsedTBenchTasks] })
                )
              }
              const parsedQuestions = parseAppPendingQuestionsArray(ideRes?.["pendingQuestions"])
              if (parsedQuestions.length > 0) {
                Queue.offerUnsafe(
                  queue,
                  AppMsg.PendingQuestionsHydrated({ questions: [...parsedQuestions] })
                )
              }
            } catch {
              // Ignore probe errors; live events or manual settings refresh will populate state.
            }
          })
        )
      }
    })
  )
)

export type RightPaneResizeSignal = {
  readonly widthPx: number
  readonly commit: boolean
}

export const AttachRightPaneResize = Mount.makeStream(
  "openagents/AttachRightPaneResize",
  {},
  (el: HTMLElement) =>
    Stream.callback<RightPaneResizeSignal>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let activeDragCleanup: (() => void) | null = null

          const readCurrentWidth = (): number => {
            const paneEl = el.parentElement
            const measured = paneEl ? Math.round(paneEl.getBoundingClientRect().width) : 0
            if (measured > 0) return measured
            const attrWidth = Number.parseFloat(el.getAttribute("data-width-px") ?? "")
            return Number.isFinite(attrWidth) && attrWidth > 0
              ? attrWidth
              : RIGHT_PANE_DEFAULT_WIDTH_PX
          }

          const onPointerDown = (down: PointerEvent) => {
            if (down.button !== 0 && down.pointerType === "mouse") return
            down.preventDefault()
            activeDragCleanup?.()

            const paneEl = el.parentElement
            const startX = down.clientX
            const startWidth = readCurrentWidth()
            let lastWidth = startWidth

            el.setAttribute("data-dragging", "true")
            paneEl?.setAttribute("data-resizing", "true")

            const onMove = (move: PointerEvent) => {
              const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
              const delta = startX - move.clientX
              const next = clampRightPaneWidthPx(startWidth + delta, viewportW)
              lastWidth = next
              Queue.offerUnsafe(queue, { widthPx: next, commit: false })
            }

            const finish = () => {
              el.removeAttribute("data-dragging")
              paneEl?.removeAttribute("data-resizing")
              window.removeEventListener("pointermove", onMove)
              window.removeEventListener("pointerup", finish)
              window.removeEventListener("pointercancel", finish)
              activeDragCleanup = null
              Queue.offerUnsafe(queue, { widthPx: lastWidth, commit: true })
            }

            activeDragCleanup = () => {
              el.removeAttribute("data-dragging")
              paneEl?.removeAttribute("data-resizing")
              window.removeEventListener("pointermove", onMove)
              window.removeEventListener("pointerup", finish)
              window.removeEventListener("pointercancel", finish)
              activeDragCleanup = null
            }

            window.addEventListener("pointermove", onMove)
            window.addEventListener("pointerup", finish)
            window.addEventListener("pointercancel", finish)
          }

          const onKeyDown = (ev: KeyboardEvent) => {
            if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return
            ev.preventDefault()
            const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
            const step = ev.key === "ArrowLeft" ? 24 : -24
            const next = clampRightPaneWidthPx(readCurrentWidth() + step, viewportW)
            Queue.offerUnsafe(queue, { widthPx: next, commit: true })
          }

          if (!el || typeof el.addEventListener !== "function") {
            return () => {}
          }

          el.addEventListener("pointerdown", onPointerDown)
          el.addEventListener("keydown", onKeyDown)
          return () => {
            activeDragCleanup?.()
            el.removeEventListener("pointerdown", onPointerDown)
            el.removeEventListener("keydown", onKeyDown)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const setLatestAppVoiceModel = (model: AppModel | null): void => {
  latestAppVoiceModel = model
}
