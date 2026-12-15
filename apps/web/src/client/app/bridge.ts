import { IMAGE_ATTACHMENT_MIME_TYPES } from "@openagentsinc/shared/wire.ts"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import { type AssistantTextScan } from "@openagentsinc/ui/dom"
import {
  getActiveColorTheme,
  isUiColorThemeId,
  readStoredColorTheme
} from "@openagentsinc/ui/tokens"
import { type UiColorThemeId } from "@openagentsinc/ui/contracts"
import {
  AppConvexLiveConnection,
  AppConvexSyncClient,
  type AppConvexSyncToken,
  type AppLiveAccountProfile,
  type AppLiveCreditStatus,
  type AppLiveGitHubStatus,
  type AppLiveTeamDetails,
  type AppLiveTeamsBundle,
  DEFAULT_CONVEX_URL
} from "../services/AppConvexSync.ts"
import {
  asNumber,
  asString,
  type AppConversationItem,
  type AppConversationSyncPayload,
  type AppWorkerEvent,
  parseAppWorkerEvent
} from "./schemas.ts"
import { toAppMessages } from "./helpers.ts"
import { syncConvexRsiLoopsToClientStore } from "../components/rsiSidebarBridge.ts"

export const IMAGE_ACCEPT_ATTR = IMAGE_ATTACHMENT_MIME_TYPES.join(",")

export interface NativeDesktopMessageHandler {
  readonly postMessage: (payload: unknown) => void
}

export interface IdeHostBridge {
  readonly platform?: "electron" | "ios" | "android" | "web" | undefined
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
}

export interface DesktopIdeExternalPrefsPatch {
  readonly selectedModel?: string | undefined
  readonly interactiveApprovals?: boolean | undefined
  readonly colorTheme?: string | undefined
}

export interface NativeDesktopWindow {
  readonly __oaDesktopPostMessage?: ((payload: unknown) => void) | undefined
  readonly __oaIdeBridge?: IdeHostBridge | undefined
  readonly electron?: IdeHostBridge | undefined
  readonly OpenAgentsDesktop?: {
    readonly agent?: { readonly postMessage?: (payload: unknown) => void } | undefined
    readonly ide?: {
      readonly invoke?: <T = Record<string, unknown>>(
        method: string,
        params?: Record<string, unknown>
      ) => Promise<T>
      readonly onEvent?: (listener: (event: unknown) => void) => () => void
    } | undefined
  } | undefined
  readonly webkit?: {
    readonly messageHandlers?: {
      // iOS WKWebView app-session message handler (`MobileBridgeHost.bareHandlerName`).
      readonly oaDesktop?: NativeDesktopMessageHandler | undefined
    } | undefined
  } | undefined
  readonly __OA_DESKTOP_INIT__?: Record<string, unknown> | undefined
  readonly __OA_MOBILE_INIT__?: Record<string, unknown> | undefined
  __oaAppAck?: ((id: string, accepted: boolean) => void) | undefined
  __oaAppRpc?: ((id: string, result: unknown) => void) | undefined
  __oaAppEvent?: ((raw: unknown) => void) | undefined
  __oaAppFocus?: (() => void) | undefined
  __oaAppInitialCwd?: unknown
  __oaAppInitialAppVersion?: string | undefined
  __oaAppInitialColorTheme?: string | undefined
}

export const getAppIdeBridge = (): IdeHostBridge | null => {
  if (typeof window === "undefined") return null
  const w = window as unknown as NativeDesktopWindow
  if (typeof w.__oaIdeBridge?.invokeIde === "function") return w.__oaIdeBridge
  if (typeof w.electron?.invokeIde === "function") return w.electron
  const desktopIde = w.OpenAgentsDesktop?.ide
  if (desktopIde && typeof desktopIde.invoke === "function") {
    return {
      platform: "electron",
      invokeIde: desktopIde.invoke,
      ...(desktopIde.onEvent ? { onIdeEvent: desktopIde.onEvent } : {})
    }
  }
  return null
}

export const hasElectronIdeBridge = (): boolean => getAppIdeBridge() !== null

export const syncDesktopIdePreferences = (patch: DesktopIdeExternalPrefsPatch): void => {
  const bridge = getAppIdeBridge()
  if (!bridge?.invokeIde) return
  const params: Record<string, unknown> = {}
  if (patch.selectedModel !== undefined) params["selectedModel"] = patch.selectedModel
  if (patch.interactiveApprovals !== undefined) {
    params["interactiveApprovals"] = patch.interactiveApprovals
  }
  if (patch.colorTheme !== undefined) params["colorTheme"] = patch.colorTheme
  if (Object.keys(params).length > 0) {
    void bridge.invokeIde("ideSetPreferences", params).catch(() => undefined)
  }
}

export const focusAppInput = (force = true): void => {
  if (typeof document === "undefined") return
  const focusNow = () => {
    if (!force && typeof window !== "undefined") {
      const sel = window.getSelection()
      if (sel && sel.toString().length > 0) return
    }
    const el =
      document.querySelector<HTMLElement>('.oa-composer-pm-editor[contenteditable="true"]') ??
      document.querySelector<HTMLTextAreaElement>('[data-testid="app-input"]') ??
      document.querySelector<HTMLInputElement>('[data-testid="login-code-input"]') ??
      document.querySelector<HTMLInputElement>('[data-testid="login-email-input"]')
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true })
    }
  }
  focusNow()
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(focusNow)
  }
}

export const focusLoginField = (testId: "login-email-input" | "login-code-input"): void => {
  if (typeof document === "undefined") return
  const run = () => {
    const el = document.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)
    if (el) el.focus({ preventScroll: true })
  }
  run()
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run)
  }
}

export const pendingAcks = new Map<string, (accepted: boolean) => void>()
export const pendingRpcs = new Map<string, (result: unknown) => void>()
export const eventListeners = new Set<(event: AppWorkerEvent, at: number) => void>()
export const sidebarToggleListeners = new Set<() => void>()
export const sidebarSearchListeners = new Set<() => void>()
export const commandPaletteListeners = new Set<() => void>()
export const newChatListeners = new Set<() => void>()
export const modelPickerListeners = new Set<() => void>()
export const openSettingsListeners = new Set<() => void>()
export const openEnvironmentsListeners = new Set<() => void>()
export const liveConversationsListeners = new Set<
  (accountId: string, conversations: ReadonlyArray<AppConversationItem>) => void
>()
export const liveSnapshotListeners = new Set<(snapshot: AppConversationSyncPayload) => void>()
export const liveCreditsListeners = new Set<
  (accountId: string, credits: AppLiveCreditStatus) => void
>()
export const liveTeamsListeners = new Set<
  (accountId: string, bundle: AppLiveTeamsBundle) => void
>()
export const liveTeamDetailsListeners = new Set<
  (accountId: string, details: AppLiveTeamDetails) => void
>()
export const liveProjectsListeners = new Set<
  (accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void
>()
export const liveCachedReposListeners = new Set<
  (accountId: string, repos: ReadonlyArray<string>) => void
>()
export const liveProjectWorkspaceListeners = new Set<
  (accountId: string, projectId: string, rawWorkspace: unknown) => void
>()
export const liveGitHubStatusListeners = new Set<
  (accountId: string, status: AppLiveGitHubStatus) => void
>()
export const liveAccountProfileListeners = new Set<
  (accountId: string, profile: AppLiveAccountProfile) => void
>()
export const liveDesktopHostsListeners = new Set<
  (accountId: string, rawHosts: ReadonlyArray<unknown>) => void
>()
export const scanByMessageId = new Map<string, AssistantTextScan>()

export const RIGHT_PANE_MIN_WIDTH_PX = 340
export const RIGHT_PANE_DEFAULT_WIDTH_PX = 460
export const RIGHT_PANE_MAX_WIDTH_PX = 900

export const clampRightPaneWidthPx = (widthPx: number, viewportWidthPx = 0): number => {
  const maxByViewport =
    viewportWidthPx > 0
      ? Math.max(RIGHT_PANE_MIN_WIDTH_PX, Math.floor(viewportWidthPx * 0.6))
      : RIGHT_PANE_MAX_WIDTH_PX
  const upper = Math.min(RIGHT_PANE_MAX_WIDTH_PX, maxByViewport)
  const raw = Number.isFinite(widthPx) ? Math.round(widthPx) : RIGHT_PANE_DEFAULT_WIDTH_PX
  return Math.max(RIGHT_PANE_MIN_WIDTH_PX, Math.min(upper, raw))
}

let liveConvexConnection: AppConvexLiveConnection | null = null
let liveSyncStreamDeltasEnabled = false
let liveStreamSyncClient: AppConvexSyncClient | null = null
let lastFocusRefreshAt = 0

export interface PendingStreamDeltaBuffer {
  conversationId: string
  turnId: string
  thoughtText: string
  replyText: string
  nextDeltaSeq: number
  timer: ReturnType<typeof setTimeout> | null
}

export const streamBuffersByConv = new Map<string, PendingStreamDeltaBuffer>()

export const flushStreamBuffer = (conversationId: string): void => {
  const buf = streamBuffersByConv.get(conversationId)
  const client = liveStreamSyncClient
  if (!buf || !client || !liveSyncStreamDeltasEnabled) return
  if (buf.timer !== null) {
    clearTimeout(buf.timer)
    buf.timer = null
  }
  const thought = buf.thoughtText
  const reply = buf.replyText
  buf.thoughtText = ""
  buf.replyText = ""
  if (thought.length > 0) {
    const seq = buf.nextDeltaSeq
    buf.nextDeltaSeq += 1
    void client.appendStreamDelta({
      conversationId: buf.conversationId,
      turnId: buf.turnId,
      kind: "thinking_delta",
      text: thought,
      deltaSeq: seq
    })
  }
  if (reply.length > 0) {
    const seq = buf.nextDeltaSeq
    buf.nextDeltaSeq += 1
    void client.appendStreamDelta({
      conversationId: buf.conversationId,
      turnId: buf.turnId,
      kind: "text_delta",
      text: reply,
      deltaSeq: seq
    })
  }
}

export const clearAppStreamDeltaBuffer = (conversationId?: string): void => {
  if (conversationId !== undefined && conversationId.length > 0) {
    const buf = streamBuffersByConv.get(conversationId)
    if (buf?.timer !== null && buf?.timer !== undefined) {
      clearTimeout(buf.timer)
    }
    streamBuffersByConv.delete(conversationId)
    return
  }
  for (const buf of streamBuffersByConv.values()) {
    if (buf.timer !== null) {
      clearTimeout(buf.timer)
    }
  }
  streamBuffersByConv.clear()
}

export const queueAppStreamDelta = (
  conversationId: string,
  turnId: string,
  kind: "thinking_delta" | "text_delta",
  text: string
): void => {
  if (
    !liveSyncStreamDeltasEnabled ||
    liveStreamSyncClient === null ||
    conversationId.length === 0 ||
    turnId.length === 0 ||
    text.length === 0
  ) {
    return
  }
  let buf = streamBuffersByConv.get(conversationId)
  if (!buf || buf.turnId !== turnId) {
    clearAppStreamDeltaBuffer(conversationId)
    buf = {
      conversationId,
      turnId,
      thoughtText: "",
      replyText: "",
      nextDeltaSeq: 1,
      timer: null
    }
    streamBuffersByConv.set(conversationId, buf)
  }
  if (kind === "thinking_delta") {
    buf.thoughtText += text
  } else {
    buf.replyText += text
  }
  const bufferedLen = buf.thoughtText.length + buf.replyText.length
  if (bufferedLen >= 2048) {
    flushStreamBuffer(conversationId)
    return
  }
  if (buf.timer === null && typeof setTimeout === "function") {
    buf.timer = setTimeout(() => {
      flushStreamBuffer(conversationId)
    }, 750)
  }
}

export const dispatchAppLiveConversations = (
  accountId: string,
  conversations: ReadonlyArray<AppConversationItem>
): void => {
  for (const listener of liveConversationsListeners) {
    listener(accountId, conversations)
  }
}

export const dispatchAppLiveSnapshot = (snapshot: AppConversationSyncPayload): void => {
  for (const listener of liveSnapshotListeners) {
    listener(snapshot)
  }
}

export const dispatchAppLiveCredits = (
  accountId: string,
  credits: AppLiveCreditStatus
): void => {
  for (const listener of liveCreditsListeners) {
    listener(accountId, credits)
  }
}

export const dispatchAppLiveTeams = (
  accountId: string,
  bundle: AppLiveTeamsBundle
): void => {
  for (const listener of liveTeamsListeners) {
    listener(accountId, bundle)
  }
}

export const dispatchAppLiveTeamDetails = (
  accountId: string,
  details: AppLiveTeamDetails
): void => {
  for (const listener of liveTeamDetailsListeners) {
    listener(accountId, details)
  }
}

export const dispatchAppLiveProjects = (
  accountId: string,
  teamId: string | null,
  projects: ReadonlyArray<unknown>
): void => {
  for (const listener of liveProjectsListeners) {
    listener(accountId, teamId, projects)
  }
}

export const dispatchAppLiveCachedRepos = (
  accountId: string,
  repos: ReadonlyArray<string>
): void => {
  for (const listener of liveCachedReposListeners) {
    listener(accountId, repos)
  }
}

export const dispatchAppLiveProjectWorkspace = (
  accountId: string,
  projectId: string,
  rawWorkspace: unknown
): void => {
  for (const listener of liveProjectWorkspaceListeners) {
    listener(accountId, projectId, rawWorkspace)
  }
}

export const dispatchAppLiveGitHubStatus = (
  accountId: string,
  status: AppLiveGitHubStatus
): void => {
  for (const listener of liveGitHubStatusListeners) {
    listener(accountId, status)
  }
}

export const dispatchAppLiveAccountProfile = (
  accountId: string,
  profile: AppLiveAccountProfile
): void => {
  for (const listener of liveAccountProfileListeners) {
    listener(accountId, profile)
  }
}

export const dispatchAppLiveDesktopHosts = (
  accountId: string,
  rawHosts: ReadonlyArray<unknown>
): void => {
  for (const listener of liveDesktopHostsListeners) {
    listener(accountId, rawHosts)
  }
}

export const requestAppLiveRefresh = (force = false): void => {
  if (liveConvexConnection === null) return
  const now = Date.now()
  if (!force && now - lastFocusRefreshAt < 1_000) return
  lastFocusRefreshAt = now
  void liveConvexConnection.refreshNow()
}

export const enableAppLiveConvexSync = (opts?: {
  readonly syncClient?: AppConvexSyncClient | undefined
  readonly streamDeltas?: boolean | undefined
}): void => {
  const client = opts?.syncClient ?? defaultConvexSync
  liveStreamSyncClient = client
  liveSyncStreamDeltasEnabled = opts?.streamDeltas === true
  if (liveConvexConnection !== null) {
    liveConvexConnection.stop()
  }
  liveConvexConnection = new AppConvexLiveConnection({
    syncClient: client,
    onConversations: (accountId, conversations) => {
      dispatchAppLiveConversations(accountId, [...conversations])
    },
    onSnapshot: (accountId, snapshot) => {
      dispatchAppLiveSnapshot({
        accountId,
        conversationId: snapshot.conversationId,
        lastEventSeq: snapshot.lastEventSeq,
        updatedMs: snapshot.updatedMs,
        messages: toAppMessages(snapshot.messages, snapshot.conversationId),
        remoteStreaming: snapshot.remoteStreaming
      })
    },
    onCreditsStatus: (accountId, credits) => {
      dispatchAppLiveCredits(accountId, credits)
    },
    onTeams: (accountId, bundle) => {
      dispatchAppLiveTeams(accountId, bundle)
    },
    onTeamDetails: (accountId, details) => {
      dispatchAppLiveTeamDetails(accountId, details)
    },
    onProjects: (accountId, teamId, projects) => {
      dispatchAppLiveProjects(accountId, teamId, projects)
    },
    onCachedRepos: (accountId, repos) => {
      dispatchAppLiveCachedRepos(accountId, repos)
    },
    onProjectWorkspace: (accountId, projectId, rawWorkspace) => {
      dispatchAppLiveProjectWorkspace(accountId, projectId, rawWorkspace)
    },
    onGitHubStatus: (accountId, status) => {
      dispatchAppLiveGitHubStatus(accountId, status)
    },
    onAccountProfile: (accountId, profile) => {
      dispatchAppLiveAccountProfile(accountId, profile)
    },
    onDesktopHosts: (accountId, rawHosts) => {
      dispatchAppLiveDesktopHosts(accountId, rawHosts)
    },
    onRsiLoops: (_accountId, rawPayload) => {
      syncConvexRsiLoopsToClientStore(rawPayload)
    }
  })
}

export const dispatchAppToggleSidebar = (): void => {
  for (const listener of sidebarToggleListeners) {
    listener()
  }
}

export const dispatchAppFocusSidebarSearch = (): void => {
  for (const listener of sidebarSearchListeners) {
    listener()
  }
}

export const dispatchAppToggleCommandPalette = (): void => {
  for (const listener of commandPaletteListeners) {
    listener()
  }
}

export const dispatchAppNewChat = (): void => {
  for (const listener of newChatListeners) {
    listener()
  }
}

export const dispatchAppOpenModelPicker = (): void => {
  for (const listener of modelPickerListeners) {
    listener()
  }
}

export const dispatchAppOpenSettings = (): void => {
  for (const listener of openSettingsListeners) {
    listener()
  }
}

export const dispatchAppOpenEnvironments = (): void => {
  for (const listener of openEnvironmentsListeners) {
    listener()
  }
}

export type AppAuthEvent = Extract<AppWorkerEvent, { readonly kind: "auth" }>
export type AppCwdEvent = Extract<AppWorkerEvent, { readonly kind: "cwd" }>
export type AppUpdateEvent = Extract<AppWorkerEvent, { readonly kind: "update" }>
export type AppAppVersionEvent = Extract<AppWorkerEvent, { readonly kind: "appVersion" }>
export type AppColorThemeEvent = Extract<AppWorkerEvent, { readonly kind: "colorTheme" }>
let lastAuthEvent: { readonly event: AppAuthEvent; readonly at: number } | null = null
let lastCwdEvent: { readonly event: AppCwdEvent; readonly at: number } | null = null
let lastUpdateEvent: { readonly event: AppUpdateEvent; readonly at: number } | null = null
let lastAppVersionEvent: { readonly event: AppAppVersionEvent; readonly at: number } | null = null
let lastColorThemeEvent: { readonly event: AppColorThemeEvent; readonly at: number } | null = null
let nextRequestSeq = 0

export const postNativeMessage = (payload: unknown): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as NativeDesktopWindow
  if (typeof win.OpenAgentsDesktop?.agent?.postMessage === "function") {
    win.OpenAgentsDesktop.agent.postMessage(payload)
    return true
  }
  if (typeof win.__oaDesktopPostMessage === "function") {
    win.__oaDesktopPostMessage(payload)
    return true
  }
  const wk = win.webkit?.messageHandlers?.oaDesktop
  if (wk) {
    wk.postMessage(payload)
    return true
  }
  return false
}

export const normalizeCwdPayload = (
  event: AppCwdEvent
): { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> } => {
  const cwd = event.cwd.trim()
  const recentCwds: Array<string> = []
  if (cwd.length > 0) {
    recentCwds.push(cwd)
  }
  for (const entry of event.recentCwds) {
    const trimmed = entry.trim()
    if (trimmed.length > 0 && !recentCwds.includes(trimmed)) {
      recentCwds.push(trimmed)
    }
  }
  return { cwd, recentCwds }
}

export const readInitialCwdState = (): { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> } => {
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    if (win.__oaAppInitialCwd !== undefined) {
      const parsed = parseAppWorkerEvent(win.__oaAppInitialCwd)
      if (parsed !== null && parsed.kind === "cwd") {
        return normalizeCwdPayload(parsed)
      }
    }
  }
  if (lastCwdEvent !== null) {
    return normalizeCwdPayload(lastCwdEvent.event)
  }
  return { cwd: "", recentCwds: [] }
}

export const readBakedBuildVersionLabel = (): string | null => {
  const env = (import.meta as unknown as { readonly env?: Record<string, unknown> }).env
  if (!env) return null
  const version =
    typeof env["VITE_OA_BUILD_VERSION"] === "string" && env["VITE_OA_BUILD_VERSION"].trim().length > 0
      ? env["VITE_OA_BUILD_VERSION"].trim()
      : typeof env["OA_VERSION"] === "string" && env["OA_VERSION"].trim().length > 0
        ? env["OA_VERSION"].trim()
        : ""
  const commit =
    typeof env["VITE_OA_BUILD_COMMIT"] === "string" && env["VITE_OA_BUILD_COMMIT"].trim().length > 0
      ? env["VITE_OA_BUILD_COMMIT"].trim()
      : typeof env["OA_COMMIT"] === "string" && env["OA_COMMIT"].trim().length > 0
        ? env["OA_COMMIT"].trim()
        : ""
  const channel =
    typeof env["VITE_OA_BUILD_CHANNEL"] === "string" && env["VITE_OA_BUILD_CHANNEL"].trim().length > 0
      ? env["VITE_OA_BUILD_CHANNEL"].trim()
      : typeof env["VITE_OA_CHANNEL"] === "string" && env["VITE_OA_CHANNEL"].trim().length > 0
        ? env["VITE_OA_CHANNEL"].trim()
        : ""
  const isTestEnv = env["MODE"] === "test" || env["VITEST"] === true
  const isDevBuild =
    env["OA_IS_DEV_BUILD"] === "true" ||
    env["VITE_OA_IS_DEV_BUILD"] === "true" ||
    (!isTestEnv && env["DEV"] === true)
  return formatAppVersionLabel({ version, channel, commit, isDevBuild })
}

export const readNativeInitVersionLabel = (): string | null => {
  if (typeof window === "undefined") return null
  const win = window as unknown as NativeDesktopWindow
  const initMeta = win.__OA_DESKTOP_INIT__ ?? win.__OA_MOBILE_INIT__
  if (initMeta && typeof initMeta === "object") {
    const rec = initMeta as Record<string, unknown>
    return formatAppVersionLabel({
      version: typeof rec["appVersion"] === "string" ? rec["appVersion"] : undefined,
      channel: typeof rec["channel"] === "string" ? rec["channel"] : undefined,
      commit: typeof rec["commit"] === "string" ? rec["commit"] : undefined,
      isDevBuild: rec["isDevBuild"] === true
    })
  }
  return null
}

export const readExplicitInitialAppVersion = (): string | null => {
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    if (
      typeof win.__oaAppInitialAppVersion === "string" &&
      win.__oaAppInitialAppVersion.trim().length > 0
    ) {
      return win.__oaAppInitialAppVersion.trim()
    }
  }
  if (lastAppVersionEvent !== null && lastAppVersionEvent.event.version.trim().length > 0) {
    return lastAppVersionEvent.event.version.trim()
  }
  return null
}

export const readInitialColorTheme = (): UiColorThemeId => {
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    if (isUiColorThemeId(win.__oaAppInitialColorTheme)) {
      return win.__oaAppInitialColorTheme
    }
  }
  if (lastColorThemeEvent !== null) {
    return lastColorThemeEvent.event.colorTheme
  }
  const stored = readStoredColorTheme()
  if (stored !== null) return stored
  return getActiveColorTheme()
}

export const resetAppNativeBridgeForTests = (): void => {
  lastAuthEvent = null
  lastCwdEvent = null
  lastUpdateEvent = null
  lastAppVersionEvent = null
  lastColorThemeEvent = null
  pendingAcks.clear()
  pendingRpcs.clear()
  clearAppStreamDeltaBuffer()
  if (liveConvexConnection !== null) {
    liveConvexConnection.stop()
    liveConvexConnection = null
  }
  liveSyncStreamDeltasEnabled = false
  liveStreamSyncClient = null
  lastFocusRefreshAt = 0
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    delete win.__oaAppInitialCwd
    delete win.__oaAppInitialAppVersion
    delete win.__oaAppInitialColorTheme
  }
}

export const dispatchAppWorkerEvent = (raw: unknown, at = Date.now()): void => {
  const ev = parseAppWorkerEvent(raw)
  if (ev === null) return
  if (ev.kind === "auth") {
    lastAuthEvent = { event: ev, at }
  }
  if (ev.kind === "cwd") {
    lastCwdEvent = { event: ev, at }
  }
  if (ev.kind === "update") {
    lastUpdateEvent = { event: ev, at }
  }
  if (ev.kind === "appVersion") {
    lastAppVersionEvent = { event: ev, at }
  }
  if (ev.kind === "colorTheme") {
    lastColorThemeEvent = { event: ev, at }
  }
  for (const listener of eventListeners) {
    listener(ev, at)
  }
}

export const dispatchAppAck = (id: string, accepted: boolean): void => {
  const resolve = pendingAcks.get(id)
  if (resolve) {
    pendingAcks.delete(id)
    resolve(accepted)
  }
}

export const dispatchAppRpc = (id: string, result: unknown): void => {
  const resolve = pendingRpcs.get(id)
  if (resolve) {
    pendingRpcs.delete(id)
    resolve(result)
  }
}

export const ensureNativeDispatchers = (): void => {
  if (typeof window === "undefined") return
  const win = window as unknown as NativeDesktopWindow
  if (win.__oaAppAck === undefined) {
    win.__oaAppAck = dispatchAppAck
  }
  if (win.__oaAppRpc === undefined) {
    win.__oaAppRpc = dispatchAppRpc
  }
  if (win.__oaAppEvent === undefined) {
    win.__oaAppEvent = (raw: unknown) => {
      dispatchAppWorkerEvent(raw)
    }
  }
  if (win.__oaAppFocus === undefined) {
    win.__oaAppFocus = () => {
      focusAppInput(false)
    }
  }
}

export const invokeNativeRpc = <T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 120_000
): Promise<T | null> =>
  new Promise((resolve) => {
    ensureNativeDispatchers()
    const id = `rpc_${++nextRequestSeq}`
    const timer = setTimeout(() => {
      if (pendingRpcs.delete(id)) {
        resolve(null)
      }
    }, timeoutMs)
    pendingRpcs.set(id, (result) => {
      clearTimeout(timer)
      resolve((result as T) ?? null)
    })
    if (!postNativeMessage({ id, method, ...params })) {
      clearTimeout(timer)
      pendingRpcs.delete(id)
      resolve(null)
    }
  })

const cloudApiGetJsonViaNativeOrBrowser = async (
  path: string
): Promise<Record<string, unknown> | null> => {
  const rpcRes = await invokeNativeRpc<Record<string, unknown>>(
    "cloudApi",
    { httpMethod: "GET", path },
    25_000
  )
  if (rpcRes !== null) {
    if (rpcRes["ok"] !== true) return null
    const data = rpcRes["data"]
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null
  }
  if (typeof fetch !== "function") return null
  try {
    const res = await fetch(path, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" }
    })
    if (!res.ok) return null
    const json = (await res.json()) as unknown
    return typeof json === "object" && json !== null && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export const defaultConvexSync = new AppConvexSyncClient({
  getSyncToken: async (forceRefresh): Promise<AppConvexSyncToken | null> => {
    const res = await invokeNativeRpc<Record<string, unknown>>(
      "authSyncToken",
      { forceRefresh },
      20_000
    )
    if (!res || res["ok"] !== true) return null
    const token = asString(res["token"])
    const accountId = asString(res["accountId"])
    const expiresAtMs = asNumber(res["expiresAtMs"])
    if (token.length === 0 || accountId.length === 0 || expiresAtMs <= 0) return null
    return {
      token,
      expiresAtMs,
      accountId,
      convexUrl: asString(res["convexUrl"], DEFAULT_CONVEX_URL) || DEFAULT_CONVEX_URL
    }
  },
  cloudApiGetJson: cloudApiGetJsonViaNativeOrBrowser
})

export const startNativeWindowDrag = (): void => {
  postNativeMessage({ method: "drag" })
}

export const requestNativeCwd = (): void => {
  ensureNativeDispatchers()
  postNativeMessage({ method: "getCwd" })
}

export const requestNativeUpdateState = (): void => {
  ensureNativeDispatchers()
  postNativeMessage({ method: "getUpdateState" })
}

export const requestNativeAuth = (): void => {
  ensureNativeDispatchers()
  if (!postNativeMessage({ method: "getAuth" }) && lastAuthEvent === null) {
    // Without a native host bridge, stay strictly locked on the WorkOS Login Gate.
    dispatchAppWorkerEvent({ kind: "auth", state: "signed_out", accountId: "", email: "", label: "" })
  }
}

export type AppIdeBridgeApi = IdeHostBridge

export const isElectronLocalModelHost = (): boolean => {
  if (typeof window === "undefined") return false
  const w = window as unknown as {
    readonly electron?: AppIdeBridgeApi | undefined
    readonly __oaIdeBridge?: AppIdeBridgeApi | undefined
  }
  const bridge = getAppIdeBridge()
  if (!bridge) return false
  if (
    bridge.platform === "web" ||
    bridge.platform === "ios" ||
    bridge.platform === "android"
  ) {
    return false
  }
  if (typeof document !== "undefined") {
    const mobileOs = document.documentElement?.getAttribute("data-mobile-os")
    if (mobileOs === "ios" || mobileOs === "android") return false
    const desktopOs = document.documentElement?.getAttribute("data-desktop-os")
    if (desktopOs === "ios" || desktopOs === "android") return false
    if (document.documentElement?.getAttribute("data-desktop-host") === "electron") return true
  }
  if (bridge.platform === "electron") return true
  if (w.electron && bridge === w.electron) return true
  return false
}

let threadStickyBottom = true
let programmaticScroll = false
let lastThreadScrollTop = 0

export const installThreadScrollTracking = (): void => {
  if (typeof document === "undefined") return
  document.addEventListener(
    "scroll",
    (event) => {
      if (programmaticScroll) return
      const target = event.target
      if (target instanceof HTMLElement && target.dataset.testid === "app-thread") {
        const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight
        if (distanceFromBottom < 48) {
          threadStickyBottom = true
        } else if (target.scrollTop < lastThreadScrollTop - 1) {
          threadStickyBottom = false
        }
        lastThreadScrollTop = target.scrollTop
      }
    },
    { capture: true, passive: true }
  )
}

export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

export const scrollThreadToBottom = (force = false, smooth = false): void => {
  if (typeof document === "undefined") return
  if (force) {
    threadStickyBottom = true
  } else if (!threadStickyBottom) {
    return
  }
  const useSmooth = smooth && !force && !prefersReducedMotion()
  const applyScroll = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="app-thread"]')
    if (!el) return
    if (!force && !threadStickyBottom) return
    programmaticScroll = true
    if (useSmooth && typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
    } else {
      el.scrollTop = el.scrollHeight
    }
    lastThreadScrollTop = el.scrollTop
    queueMicrotask(() => {
      programmaticScroll = false
    })
  }
  if (useSmooth) {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(applyScroll)
    } else {
      applyScroll()
    }
    return
  }
  applyScroll()
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      applyScroll()
      requestAnimationFrame(applyScroll)
    })
  }
}

export const nextAppRequestId = (prefix: string): string => `${prefix}_${++nextRequestSeq}`

export const getLastBridgeEvents = () => ({
  lastAuthEvent,
  lastCwdEvent,
  lastUpdateEvent,
  lastAppVersionEvent,
  lastColorThemeEvent
})

export const getLiveConvexConnection = (): AppConvexLiveConnection | null => liveConvexConnection
