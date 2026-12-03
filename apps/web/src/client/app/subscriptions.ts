import { Command, Mount, Subscription } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { VoiceThinkingLevel } from "@openagentsinc/voice"
import {
  BareProjectItem,
  BareTeamInvitationItem,
  BareTeamItem,
  callBareCloudApi,
  parseBareInvitationItem,
  parseBareProjectItem,
  parseBareProjectWorkspace,
  parseBareTeamItem,
  parseBareTeamMemberItem
} from "../components/BareTeamsProjects.ts"
import { bareVoiceRuntime } from "../components/BareVoiceScreen.ts"
import {
  type VoiceAccountContextInput,
  voiceActionsToActivityItems
} from "../services/BareVoiceTools.ts"
import {
  type BareLiveAccountProfile,
  type BareLiveCreditStatus,
  type BareLiveGitHubStatus,
  type BareLiveTeamDetails,
  type BareLiveTeamsBundle,
  deriveBareTitle,
  generateBareUuid
} from "../services/BareConvexSync.ts"
import {
  type BareConversationItem,
  type BareConversationSyncPayload,
  type BareModel,
  type BareWorkerEvent,
  isBareInteractiveAuth,
  parseClaudeDelegatePrefs,
  parseClaudeDelegateStatus,
  parseErgoEndpointStatus,
  parseFireworksEndpointStatus,
  parseSubqEndpointStatus
} from "./schemas.ts"
import {
  isAnyPsionicModel,
  parseLocalModelSnapshot
} from "./helpers.ts"
import { getDesktopComposer } from "./composerHost.ts"
import { BareMsg } from "./msg.ts"
import {
  clampRightPaneWidthPx,
  defaultConvexSync,
  ensureNativeDispatchers,
  eventListeners,
  getBareIdeBridge,
  getLastBridgeEvents,
  getLiveConvexConnection,
  hasElectronIdeBridge,
  invokeNativeRpc,
  isElectronLocalModelHost,
  liveAccountProfileListeners,
  liveCachedReposListeners,
  liveConversationsListeners,
  liveCreditsListeners,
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
  requestBareLiveRefresh,
  requestNativeAuth,
  requestNativeCwd,
  requestNativeUpdateState,
  RIGHT_PANE_DEFAULT_WIDTH_PX,
  sidebarToggleListeners
} from "./bridge.ts"
import { parseBareModelOptionsArray } from "./commands.ts"

export const bareWorkerEventsSubscription = Subscription.make(
  "openagents/BareWorkerEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        ensureNativeDispatchers()
        const listener = (event: BareWorkerEvent, at: number) => {
          Queue.offerUnsafe(queue, BareMsg.WorkerEvent({ event, at }))
        }
        const onToggleSidebar = () => {
          Queue.offerUnsafe(queue, BareMsg.ToggledSidebar())
        }
        const onNewChat = () => {
          Queue.offerUnsafe(queue, BareMsg.StartedNewConversation())
        }
        const onOpenModelPicker = () => {
          Queue.offerUnsafe(queue, BareMsg.OpenedModelPicker())
        }
        const onOpenSettings = () => {
          Queue.offerUnsafe(queue, BareMsg.RequestedOpenSettings())
        }
        const onOpenEnvironments = () => {
          Queue.offerUnsafe(queue, BareMsg.EnvOpenedEnvironments())
        }
        const onWindowKeyDown = (ev: KeyboardEvent) => {
          if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key === "'") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, BareMsg.OpenedModelPicker())
          } else if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key === ",") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, BareMsg.ToggledSettings())
          }
        }
        const onLiveConversations = (
          accountId: string,
          conversations: ReadonlyArray<BareConversationItem>
        ) => {
          Queue.offerUnsafe(
            queue,
            BareMsg.ConversationsSynced({ accountId, conversations: [...conversations] })
          )
        }
        const onLiveSnapshot = (snapshot: BareConversationSyncPayload) => {
          Queue.offerUnsafe(queue, BareMsg.ConversationSynced({ snapshot }))
        }
        const onLiveCredits = (accountId: string, credits: BareLiveCreditStatus) => {
          Queue.offerUnsafe(queue, BareMsg.CreditsLiveSynced({ accountId, credits }))
        }
        const onLiveTeams = (accountId: string, bundle: BareLiveTeamsBundle) => {
          const teams = bundle.teams
            .map(parseBareTeamItem)
            .filter((t): t is BareTeamItem => t !== null)
          const pendingInvitations = bundle.pendingInvitations
            .map(parseBareInvitationItem)
            .filter((i): i is BareTeamInvitationItem => i !== null)
          Queue.offerUnsafe(
            queue,
            BareMsg.TpTeamsLiveSynced({ accountId, teams, pendingInvitations })
          )
        }
        const onLiveTeamDetails = (accountId: string, details: BareLiveTeamDetails) => {
          const members = details.members
            .map(parseBareTeamMemberItem)
            .filter(
              (m): m is NonNullable<ReturnType<typeof parseBareTeamMemberItem>> => m !== null
            )
          const invitations = details.invitations
            .map(parseBareInvitationItem)
            .filter((i): i is BareTeamInvitationItem => i !== null)
          Queue.offerUnsafe(
            queue,
            BareMsg.TpTeamDetailsLiveSynced({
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
            .map(parseBareProjectItem)
            .filter((p): p is BareProjectItem => p !== null)
          Queue.offerUnsafe(queue, BareMsg.TpProjectsLiveSynced({ accountId, teamId, projects }))
        }
        const onLiveCachedRepos = (accountId: string, repos: ReadonlyArray<string>) => {
          Queue.offerUnsafe(
            queue,
            BareMsg.TpCachedReposLiveSynced({ accountId, cachedRepos: [...repos] })
          )
        }
        const onLiveProjectWorkspace = (
          accountId: string,
          projectId: string,
          rawWorkspace: unknown
        ) => {
          const workspace = parseBareProjectWorkspace(rawWorkspace)
          if (!workspace) return
          Queue.offerUnsafe(
            queue,
            BareMsg.TpProjectWorkspaceLiveSynced({ accountId, projectId, workspace })
          )
        }
        const onLiveGitHubStatus = (accountId: string, status: BareLiveGitHubStatus) => {
          Queue.offerUnsafe(
            queue,
            BareMsg.GitHubStatusLiveSynced({
              accountId,
              connected: status.connected,
              login: status.login,
              needsReauth: status.needsReauth
            })
          )
        }
        const onLiveAccountProfile = (accountId: string, profile: BareLiveAccountProfile) => {
          Queue.offerUnsafe(
            queue,
            BareMsg.AccountProfileLiveSynced({
              accountId,
              email: profile.email,
              displayName: profile.displayName
            })
          )
        }
        eventListeners.add(listener)
        sidebarToggleListeners.add(onToggleSidebar)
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
        const onWindowOnline = () => {
          postNativeMessage({ method: "networkOnline" })
        }
        if (typeof window !== "undefined") {
          window.addEventListener("keydown", onWindowKeyDown)
          window.addEventListener("online", onWindowOnline)
        }
        const ideBridge = getBareIdeBridge()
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
              const models = parseBareModelOptionsArray(res["models"])
              if (selectedModel.length > 0 || models.length > 0) {
                Queue.offerUnsafe(
                  queue,
                  BareMsg.IdePreferencesSynced({
                    selectedModel: selectedModel || "google/gemini-4-neon",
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
            BareMsg.WorkerEvent({ event: lastAuthEvent.event, at: lastAuthEvent.at })
          )
        }
        if (lastCwdEvent !== null) {
          Queue.offerUnsafe(
            queue,
            BareMsg.WorkerEvent({ event: lastCwdEvent.event, at: lastCwdEvent.at })
          )
        }
        if (lastUpdateEvent !== null) {
          Queue.offerUnsafe(
            queue,
            BareMsg.WorkerEvent({ event: lastUpdateEvent.event, at: lastUpdateEvent.at })
          )
        }
        if (lastAppVersionEvent !== null) {
          Queue.offerUnsafe(
            queue,
            BareMsg.WorkerEvent({ event: lastAppVersionEvent.event, at: lastAppVersionEvent.at })
          )
        }
        if (lastColorThemeEvent !== null) {
          Queue.offerUnsafe(
            queue,
            BareMsg.WorkerEvent({ event: lastColorThemeEvent.event, at: lastColorThemeEvent.at })
          )
        }
        requestNativeAuth()
        requestNativeCwd()
        requestNativeUpdateState()
        return {
          listener,
          onToggleSidebar,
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
          onLiveAccountProfile
        }
      }),
      ({
        listener,
        onToggleSidebar,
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
        onLiveAccountProfile
      }) =>
        Effect.sync(() => {
          eventListeners.delete(listener)
          sidebarToggleListeners.delete(onToggleSidebar)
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
          if (typeof window !== "undefined") {
            window.removeEventListener("keydown", onWindowKeyDown)
            window.removeEventListener("online", onWindowOnline)
          }
        })
    )
  )
)

export const makeBareConvexAccountLiveSubscription = (accountId: string) =>
  Subscription.make("openagents/BareConvexAccountLive", accountId, (acct) =>
    Stream.callback<BareMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const _liveConn = getLiveConvexConnection()
            if (_liveConn !== null) {
              _liveConn.start(acct)
          }
          const onFocus = () => requestBareLiveRefresh(false)
          const onVisibility = () => {
            if (typeof document !== "undefined" && document.visibilityState === "visible") {
              requestBareLiveRefresh(false)
            }
          }
          const onOnline = () => requestBareLiveRefresh(true)
          let lastInputPrewarmMs = 0
          const onFocusIn = (evt: FocusEvent) => {
            const target = evt.target
            if (!(target instanceof HTMLElement)) return
            if (target.getAttribute("data-testid") !== "bare-input") return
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

export const makeBareConvexConversationLiveSubscription = (accountId: string, conversationId: string) =>
  Subscription.make("openagents/BareConvexConversationLive", [accountId, conversationId] as const, ([, convId]) =>
    Stream.callback<BareMsg>(() =>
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

export const makeBareConvexProjectsTeamLiveSubscription = (accountId: string, teamId: string | null) =>
  Subscription.make("openagents/BareConvexProjectsTeamLive", [accountId, teamId] as const, ([, activeTeam]) =>
    Stream.callback<BareMsg>(() =>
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

export const makeBareConvexTeamDetailsLiveSubscription = (accountId: string, teamId: string) =>
  Subscription.make("openagents/BareConvexTeamDetailsLive", [accountId, teamId] as const, ([, tid]) =>
    Stream.callback<BareMsg>(() =>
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

export const makeBareConvexProjectWorkspaceLiveSubscription = (accountId: string, projectId: string) =>
  Subscription.make("openagents/BareConvexProjectWorkspaceLive", [accountId, projectId] as const, ([, pid]) =>
    Stream.callback<BareMsg>(() =>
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
  "openagents/BareImageEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") {
          return () => {}
        }
        let dragDepth = 0
        const isHandledByDesktopComposer = (ev: Event): boolean => {
          if (getDesktopComposer() === null) return false
          const target = ev.target
          return target instanceof Element && target.closest(".oa-composer-shell") !== null
        }
        const onPaste = (ev: ClipboardEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          const files = extractClipboardImageFiles(ev.clipboardData)
          if (files.length === 0) return
          ev.preventDefault()
          Queue.offerUnsafe(queue, BareMsg.AddedImageFiles({ files }))
        }
        const onDragEnter = (ev: DragEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          if (!hasFileTransfer(ev.dataTransfer)) return
          ev.preventDefault()
          dragDepth += 1
          if (dragDepth === 1) {
            Queue.offerUnsafe(queue, BareMsg.DraggingImagesChanged({ dragging: true }))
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
            Queue.offerUnsafe(queue, BareMsg.DraggingImagesChanged({ dragging: false }))
          }
        }
        const onDrop = (ev: DragEvent) => {
          if (isHandledByDesktopComposer(ev)) return
          const hadFiles = hasFileTransfer(ev.dataTransfer)
          if (dragDepth > 0 || hadFiles) {
            ev.preventDefault()
          }
          dragDepth = 0
          Queue.offerUnsafe(queue, BareMsg.DraggingImagesChanged({ dragging: false }))
          const dt = ev.dataTransfer
          if (!dt || !dt.files || dt.files.length === 0) return
          const dropped = Array.from(dt.files)
          Queue.offerUnsafe(queue, BareMsg.AddedImageFiles({ files: dropped }))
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
  "openagents/BareSubagentClock",
  Stream.callback<BareMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof setInterval !== "function") return () => {}
        const timer = setInterval(() => {
          Queue.offerUnsafe(queue, BareMsg.SubagentClockTick({ now: Date.now() }))
        }, 1000)
        return () => clearInterval(timer)
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

export const makeBareJobPollSubscription = (jobId: string) =>
  Subscription.make(
    `openagents/BareJobPoll:${jobId}`,
    Stream.callback<BareMsg>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof setInterval !== "function") return () => {}
          const timer = setInterval(() => {
            Queue.offerUnsafe(queue, BareMsg.JobPollTick({ jobId }))
          }, 2000)
          return () => clearInterval(timer)
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

let latestBareVoiceModel: BareModel | null = null
let activeBareVoiceMsgDispatch: ((msg: BareMsg) => void) | null = null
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
  const title = latestBareVoiceModel?.conversations.find((c) => c.id === id)?.title || id
  const note = isErr
    ? `[Live Coding Chat Update] "${title}" [conversationId=${id}] hit an error (${outcome.ending}): ${outcome.errorText.trim().slice(0, 300) || "unknown error"}.`
    : `[Live Coding Chat Update] "${title}" [conversationId=${id}] finished (${outcome.ending}). Reply summary: ${outcome.replyText.trim().slice(0, 320) || "(completed with tool actions)"}.`
  bareVoiceRuntime.sendContextUpdate(note)
}

export const formatBareMessageForVoicePreview = (m: {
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

export const buildLiveVoiceContextFromModel = (model: BareModel | null): VoiceAccountContextInput => {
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

export const ensureBareVoiceHostHooks = (): void => {
  bareVoiceRuntime.setHostHooks({
    getContext: () => buildLiveVoiceContextFromModel(latestBareVoiceModel),
    callCloudApi: (method, path, body) =>
      callBareCloudApi(invokeNativeRpc, method, path, body),
    loadConversationPreview: async (conversationId) => {
      const cleanId = conversationId.trim()
      const model = latestBareVoiceModel
      const meta = model?.conversations.find((c) => c.id === cleanId)
      if (model && model.conversationId === cleanId && model.messages.length > 0) {
        const last = model.messages[model.messages.length - 1]
        return {
          ok: true,
          title: meta?.title || undefined,
          status: model.streaming ? "streaming" : model.submitting ? "submitting" : "idle",
          ...(last?.errorText?.trim() ? { errorText: last.errorText.trim() } : {}),
          messages: model.messages.map(formatBareMessageForVoicePreview)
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
          messages: bg.messages.map(formatBareMessageForVoicePreview)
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
          messages: snap.messages.map(formatBareMessageForVoicePreview)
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
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) return null
      try {
        return await bridge.invokeIde<T>(method, params)
      } catch {
        return null
      }
    },
    dispatchCodingChat: async ({ conversationId, openOnScreen, prompt }) => {
      const model = latestBareVoiceModel
      if (!model || !isBareInteractiveAuth(model.authState)) {
        return {
          ok: false,
          conversationId: conversationId?.trim() || "",
          error: "Sign in to OpenAgents (or select a local model) to start a coding chat."
        }
      }
      if (model.authState === "local_only" && !isAnyPsionicModel(model.selectedModel)) {
        return {
          ok: false,
          conversationId: conversationId?.trim() || "",
          error: "Sign in to run cloud models, or switch to a local model."
        }
      }
      if (!hasNativeMessageBridge() || !activeBareVoiceMsgDispatch) {
        return {
          ok: false,
          conversationId: conversationId?.trim() || "",
          error: "OpenAgents Desktop coding engine bridge is unavailable."
        }
      }
      const targetConvId = conversationId?.trim() || generateBareUuid()
      const turnId = generateBareUuid()
      const existingTitle = model.conversations.find((c) => c.id === targetConvId)?.title
      const title =
        existingTitle && existingTitle.trim().length > 0 ? existingTitle : deriveBareTitle(prompt)
      voiceDispatchedConvIds.add(targetConvId)
      activeBareVoiceMsgDispatch(
        BareMsg.VoiceStartedCodingChat({
          conversationId: targetConvId,
          turnId,
          prompt,
          openOnScreen: Boolean(openOnScreen)
        })
      )
      return { ok: true, conversationId: targetConvId, title }
    },
    navigate: ({ conversationId, projectId, view }) => {
      activeBareVoiceMsgDispatch?.(
        BareMsg.VoiceOpenTargetRequested({
          view,
          projectId: projectId ?? null,
          conversationId: conversationId ?? null
        })
      )
    },
    refreshProjects: () => {
      activeBareVoiceMsgDispatch?.(BareMsg.TpRefreshedAll())
    },
    generateConversationId: () => generateBareUuid(),
    saveVoiceTurn: async ({ conversationId, isFirstMessage, turn }) => {
      const model = latestBareVoiceModel
      if (!model || model.authState !== "signed_in") return false
      const userPrompt = turn.userText.trim()
      const assistantReply = turn.assistantText.trim()
      const activity = voiceActionsToActivityItems(turn.actions)
      if (!userPrompt && !assistantReply && activity.length === 0) return false
      const turnId = generateBareUuid()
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
    Effect.promise<BareMsg>(async () => {
      ensureBareVoiceHostHooks()
      const result = await bareVoiceRuntime.connect({
        voiceName,
        thinkingLevel,
        preserveConversation
      })
      if (result.ok) {
        return BareMsg.VoiceConnectSettled({
          ok: true,
          error: null,
          configured: result.config.configured,
          source: result.config.source,
          micPermission: result.config.micPermission
        })
      }
      return BareMsg.VoiceConnectSettled({
        ok: false,
        error: result.error,
        configured: result.config?.configured ?? false,
        source: result.config?.source ?? "none",
        micPermission: result.config?.micPermission ?? "unknown"
      })
    })
)

export const voiceDisconnectCmd = Command.make("openagents/VoiceDisconnect", {}, () =>
  Effect.promise<BareMsg>(async () => {
    await bareVoiceRuntime.disconnect()
    return BareMsg.VoiceDisconnectSettled()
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
    Effect.promise<BareMsg>(async () => {
      try {
        const cfg = await bareVoiceRuntime.saveApiKey(apiKey)
        return BareMsg.VoiceKeyActionSettled({
          configured: cfg.configured,
          source: cfg.source,
          micPermission: cfg.micPermission,
          autoConnect: cfg.configured,
          error: null
        })
      } catch (err) {
        return BareMsg.VoiceKeyActionSettled({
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
  Effect.promise<BareMsg>(async () => {
    try {
      await bareVoiceRuntime.disconnect()
      const cfg = await bareVoiceRuntime.clearApiKey()
      return BareMsg.VoiceKeyActionSettled({
        configured: cfg.configured,
        source: cfg.source,
        micPermission: cfg.micPermission,
        autoConnect: false,
        error: null
      })
    } catch (err) {
      return BareMsg.VoiceKeyActionSettled({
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
  "openagents/BareVoiceEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.gen(function* () {
      let disposed = false
      ensureBareVoiceHostHooks()
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          activeBareVoiceMsgDispatch = (msg) => {
            if (!disposed) Queue.offerUnsafe(queue, msg)
          }
          const unsub = bareVoiceRuntime.subscribe((snap) => {
            if (disposed) return
            Queue.offerUnsafe(
              queue,
              BareMsg.VoiceSnapshotReceived({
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
            activeBareVoiceMsgDispatch = null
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
            BareMsg.VoiceConfigLoaded({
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
  "openagents/BareLocalModelEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.gen(function* () {
      if (!isElectronLocalModelHost()) return
      const bridge = getBareIdeBridge()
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
                Queue.offerUnsafe(queue, BareMsg.LocalModelSnapshotReceived({ snapshot: parsed }))
              }
            }
            if (ev["kind"] === "ergo_status") {
              const parsedErgo = parseErgoEndpointStatus(ev["ergoStatus"])
              if (parsedErgo) {
                const parsedModels = parseBareModelOptionsArray(ev["models"])
                Queue.offerUnsafe(
                  queue,
                  BareMsg.ErgoStatusReceived({
                    status: parsedErgo,
                    ...(parsedModels.length > 0 ? { models: parsedModels } : {})
                  })
                )
              }
            }
            if (ev["kind"] === "fireworks_status") {
              const parsedFw = parseFireworksEndpointStatus(ev["fireworksStatus"])
              if (parsedFw) {
                const parsedModels = parseBareModelOptionsArray(ev["models"])
                Queue.offerUnsafe(
                  queue,
                  BareMsg.FireworksStatusReceived({
                    status: parsedFw,
                    ...(parsedModels.length > 0 ? { models: parsedModels } : {})
                  })
                )
              }
            }
            if (ev["kind"] === "subq_status") {
              const parsedSubq = parseSubqEndpointStatus(ev["subqStatus"])
              if (parsedSubq) {
                Queue.offerUnsafe(queue, BareMsg.SubqStatusReceived({ status: parsedSubq }))
              }
            }
            if (ev["kind"] === "claude_delegate_status") {
              const parsedDelegate = parseClaudeDelegateStatus(ev["claudeDelegateStatus"])
              const parsedPrefs = parseClaudeDelegatePrefs(ev["prefs"])
              if (parsedDelegate) {
                Queue.offerUnsafe(
                  queue,
                  BareMsg.ClaudeDelegateStatusReceived({
                    status: parsedDelegate,
                    prefs: parsedPrefs
                  })
                )
              }
            }
          })
          return () => {
            disposed = true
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
              const [res, ideRes] = await Promise.all([
                invokeIde<Record<string, unknown>>("localModelGetState").catch(() => null),
                invokeIde<Record<string, unknown>>("ideGetState").catch(() => null)
              ])
              if (disposed) return
              const parsed =
                parseLocalModelSnapshot(res) ?? parseLocalModelSnapshot(ideRes?.["localModel"])
              if (parsed) {
                Queue.offerUnsafe(queue, BareMsg.LocalModelSnapshotReceived({ snapshot: parsed }))
              }
              const parsedErgo = parseErgoEndpointStatus(ideRes?.["ergoStatus"])
              if (parsedErgo) {
                Queue.offerUnsafe(queue, BareMsg.ErgoStatusReceived({ status: parsedErgo }))
              }
              const parsedSubq = parseSubqEndpointStatus(ideRes?.["subqStatus"])
              if (parsedSubq) {
                Queue.offerUnsafe(queue, BareMsg.SubqStatusReceived({ status: parsedSubq }))
              }
              const parsedFw = parseFireworksEndpointStatus(ideRes?.["fireworksStatus"])
              if (parsedFw) {
                Queue.offerUnsafe(queue, BareMsg.FireworksStatusReceived({ status: parsedFw }))
              }
              const parsedDelegate = parseClaudeDelegateStatus(ideRes?.["claudeDelegateStatus"])
              const parsedDelegatePrefs = parseClaudeDelegatePrefs(ideRes?.["prefs"])
              if (parsedDelegate) {
                Queue.offerUnsafe(
                  queue,
                  BareMsg.ClaudeDelegateStatusReceived({
                    status: parsedDelegate,
                    prefs: parsedDelegatePrefs
                  })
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

export const setLatestBareVoiceModel = (model: BareModel | null): void => {
  latestBareVoiceModel = model
}
