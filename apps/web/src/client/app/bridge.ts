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
  BareConvexLiveConnection,
  BareConvexSyncClient,
  type BareConvexSyncToken,
  type BareLiveAccountProfile,
  type BareLiveCreditStatus,
  type BareLiveGitHubStatus,
  type BareLiveTeamDetails,
  type BareLiveTeamsBundle,
  DEFAULT_CONVEX_URL
} from "../services/BareConvexSync.ts"
import {
  asNumber,
  asString,
  type BareConversationItem,
  type BareConversationSyncPayload,
  type BareWorkerEvent,
  parseBareWorkerEvent
} from "./schemas.ts"
import { toBareMessages } from "./helpers.ts"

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
      // iOS WKWebView bare-session message handler (`MobileBridgeHost.bareHandlerName`).
      readonly oaDesktop?: NativeDesktopMessageHandler | undefined
    } | undefined
  } | undefined
  readonly __OA_DESKTOP_INIT__?: Record<string, unknown> | undefined
  readonly __OA_MOBILE_INIT__?: Record<string, unknown> | undefined
  __oaBareAck?: ((id: string, accepted: boolean) => void) | undefined
  __oaBareRpc?: ((id: string, result: unknown) => void) | undefined
  __oaBareEvent?: ((raw: unknown) => void) | undefined
  __oaBareFocus?: (() => void) | undefined
  __oaBareInitialCwd?: unknown
  __oaBareInitialAppVersion?: string | undefined
  __oaBareInitialColorTheme?: string | undefined
}

export const getBareIdeBridge = (): IdeHostBridge | null => {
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

export const hasElectronIdeBridge = (): boolean => getBareIdeBridge() !== null

export const syncDesktopIdePreferences = (patch: DesktopIdeExternalPrefsPatch): void => {
  const bridge = getBareIdeBridge()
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

export const previewDesktopIdeTheme = (colorTheme: string): void => {
  const bridge = getBareIdeBridge()
  if (bridge?.invokeIde) {
    void bridge.invokeIde("idePreviewTheme", { colorTheme }).catch(() => undefined)
  }
}

export const focusBareInput = (force = true): void => {
  if (typeof document === "undefined") return
  const focusNow = () => {
    if (!force && typeof window !== "undefined") {
      const sel = window.getSelection()
      if (sel && sel.toString().length > 0) return
    }
    const el =
      document.querySelector<HTMLElement>('.oa-composer-pm-editor[contenteditable="true"]') ??
      document.querySelector<HTMLTextAreaElement>('[data-testid="bare-input"]') ??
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
export const eventListeners = new Set<(event: BareWorkerEvent, at: number) => void>()
export const sidebarToggleListeners = new Set<() => void>()
export const newChatListeners = new Set<() => void>()
export const modelPickerListeners = new Set<() => void>()
export const openSettingsListeners = new Set<() => void>()
export const openEnvironmentsListeners = new Set<() => void>()
export const liveConversationsListeners = new Set<
  (accountId: string, conversations: ReadonlyArray<BareConversationItem>) => void
>()
export const liveSnapshotListeners = new Set<(snapshot: BareConversationSyncPayload) => void>()
export const liveCreditsListeners = new Set<
  (accountId: string, credits: BareLiveCreditStatus) => void
>()
export const liveTeamsListeners = new Set<
  (accountId: string, bundle: BareLiveTeamsBundle) => void
>()
export const liveTeamDetailsListeners = new Set<
  (accountId: string, details: BareLiveTeamDetails) => void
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
  (accountId: string, status: BareLiveGitHubStatus) => void
>()
export const liveAccountProfileListeners = new Set<
  (accountId: string, profile: BareLiveAccountProfile) => void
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

let liveConvexConnection: BareConvexLiveConnection | null = null
let liveSyncStreamDeltasEnabled = false
let liveStreamSyncClient: BareConvexSyncClient | null = null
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

export const clearBareStreamDeltaBuffer = (conversationId?: string): void => {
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

export const queueBareStreamDelta = (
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
    clearBareStreamDeltaBuffer(conversationId)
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

export const dispatchBareLiveConversations = (
  accountId: string,
  conversations: ReadonlyArray<BareConversationItem>
): void => {
  for (const listener of liveConversationsListeners) {
    listener(accountId, conversations)
  }
}

export const dispatchBareLiveSnapshot = (snapshot: BareConversationSyncPayload): void => {
  for (const listener of liveSnapshotListeners) {
    listener(snapshot)
  }
}

export const dispatchBareLiveCredits = (
  accountId: string,
  credits: BareLiveCreditStatus
): void => {
  for (const listener of liveCreditsListeners) {
    listener(accountId, credits)
  }
}

export const dispatchBareLiveTeams = (
  accountId: string,
  bundle: BareLiveTeamsBundle
): void => {
  for (const listener of liveTeamsListeners) {
    listener(accountId, bundle)
  }
}

export const dispatchBareLiveTeamDetails = (
  accountId: string,
  details: BareLiveTeamDetails
): void => {
  for (const listener of liveTeamDetailsListeners) {
    listener(accountId, details)
  }
}

export const dispatchBareLiveProjects = (
  accountId: string,
  teamId: string | null,
  projects: ReadonlyArray<unknown>
): void => {
  for (const listener of liveProjectsListeners) {
    listener(accountId, teamId, projects)
  }
}

export const dispatchBareLiveCachedRepos = (
  accountId: string,
  repos: ReadonlyArray<string>
): void => {
  for (const listener of liveCachedReposListeners) {
    listener(accountId, repos)
  }
}

export const dispatchBareLiveProjectWorkspace = (
  accountId: string,
  projectId: string,
  rawWorkspace: unknown
): void => {
  for (const listener of liveProjectWorkspaceListeners) {
    listener(accountId, projectId, rawWorkspace)
  }
}

export const dispatchBareLiveGitHubStatus = (
  accountId: string,
  status: BareLiveGitHubStatus
): void => {
  for (const listener of liveGitHubStatusListeners) {
    listener(accountId, status)
  }
}

export const dispatchBareLiveAccountProfile = (
  accountId: string,
  profile: BareLiveAccountProfile
): void => {
  for (const listener of liveAccountProfileListeners) {
    listener(accountId, profile)
  }
}

export const requestBareLiveRefresh = (force = false): void => {
  if (liveConvexConnection === null) return
  const now = Date.now()
  if (!force && now - lastFocusRefreshAt < 1_000) return
  lastFocusRefreshAt = now
  void liveConvexConnection.refreshNow()
}

export const enableBareLiveConvexSync = (opts?: {
  readonly syncClient?: BareConvexSyncClient | undefined
  readonly streamDeltas?: boolean | undefined
}): void => {
  const client = opts?.syncClient ?? defaultConvexSync
  liveStreamSyncClient = client
  liveSyncStreamDeltasEnabled = opts?.streamDeltas === true
  if (liveConvexConnection !== null) {
    liveConvexConnection.stop()
  }
  liveConvexConnection = new BareConvexLiveConnection({
    syncClient: client,
    onConversations: (accountId, conversations) => {
      dispatchBareLiveConversations(accountId, [...conversations])
    },
    onSnapshot: (accountId, snapshot) => {
      dispatchBareLiveSnapshot({
        accountId,
        conversationId: snapshot.conversationId,
        lastEventSeq: snapshot.lastEventSeq,
        updatedMs: snapshot.updatedMs,
        messages: toBareMessages(snapshot.messages, snapshot.conversationId),
        remoteStreaming: snapshot.remoteStreaming
      })
    },
    onCreditsStatus: (accountId, credits) => {
      dispatchBareLiveCredits(accountId, credits)
    },
    onTeams: (accountId, bundle) => {
      dispatchBareLiveTeams(accountId, bundle)
    },
    onTeamDetails: (accountId, details) => {
      dispatchBareLiveTeamDetails(accountId, details)
    },
    onProjects: (accountId, teamId, projects) => {
      dispatchBareLiveProjects(accountId, teamId, projects)
    },
    onCachedRepos: (accountId, repos) => {
      dispatchBareLiveCachedRepos(accountId, repos)
    },
    onProjectWorkspace: (accountId, projectId, rawWorkspace) => {
      dispatchBareLiveProjectWorkspace(accountId, projectId, rawWorkspace)
    },
    onGitHubStatus: (accountId, status) => {
      dispatchBareLiveGitHubStatus(accountId, status)
    },
    onAccountProfile: (accountId, profile) => {
      dispatchBareLiveAccountProfile(accountId, profile)
    }
  })
}

export const dispatchBareToggleSidebar = (): void => {
  for (const listener of sidebarToggleListeners) {
    listener()
  }
}

export const dispatchBareNewChat = (): void => {
  for (const listener of newChatListeners) {
    listener()
  }
}

export const dispatchBareOpenModelPicker = (): void => {
  for (const listener of modelPickerListeners) {
    listener()
  }
}

export const dispatchBareOpenSettings = (): void => {
  for (const listener of openSettingsListeners) {
    listener()
  }
}

export const dispatchBareOpenEnvironments = (): void => {
  for (const listener of openEnvironmentsListeners) {
    listener()
  }
}

export type BareAuthEvent = Extract<BareWorkerEvent, { readonly kind: "auth" }>
export type BareCwdEvent = Extract<BareWorkerEvent, { readonly kind: "cwd" }>
export type BareUpdateEvent = Extract<BareWorkerEvent, { readonly kind: "update" }>
export type BareAppVersionEvent = Extract<BareWorkerEvent, { readonly kind: "appVersion" }>
export type BareColorThemeEvent = Extract<BareWorkerEvent, { readonly kind: "colorTheme" }>
let lastAuthEvent: { readonly event: BareAuthEvent; readonly at: number } | null = null
let lastCwdEvent: { readonly event: BareCwdEvent; readonly at: number } | null = null
let lastUpdateEvent: { readonly event: BareUpdateEvent; readonly at: number } | null = null
let lastAppVersionEvent: { readonly event: BareAppVersionEvent; readonly at: number } | null = null
let lastColorThemeEvent: { readonly event: BareColorThemeEvent; readonly at: number } | null = null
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
  event: BareCwdEvent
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
    if (win.__oaBareInitialCwd !== undefined) {
      const parsed = parseBareWorkerEvent(win.__oaBareInitialCwd)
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
      typeof win.__oaBareInitialAppVersion === "string" &&
      win.__oaBareInitialAppVersion.trim().length > 0
    ) {
      return win.__oaBareInitialAppVersion.trim()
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
    if (isUiColorThemeId(win.__oaBareInitialColorTheme)) {
      return win.__oaBareInitialColorTheme
    }
  }
  if (lastColorThemeEvent !== null) {
    return lastColorThemeEvent.event.colorTheme
  }
  const stored = readStoredColorTheme()
  if (stored !== null) return stored
  return getActiveColorTheme()
}

export const resetBareNativeBridgeForTests = (): void => {
  lastAuthEvent = null
  lastCwdEvent = null
  lastUpdateEvent = null
  lastAppVersionEvent = null
  lastColorThemeEvent = null
  pendingAcks.clear()
  pendingRpcs.clear()
  clearBareStreamDeltaBuffer()
  if (liveConvexConnection !== null) {
    liveConvexConnection.stop()
    liveConvexConnection = null
  }
  liveSyncStreamDeltasEnabled = false
  liveStreamSyncClient = null
  lastFocusRefreshAt = 0
  if (typeof window !== "undefined") {
    const win = window as unknown as NativeDesktopWindow
    delete win.__oaBareInitialCwd
    delete win.__oaBareInitialAppVersion
    delete win.__oaBareInitialColorTheme
  }
}

export const dispatchBareWorkerEvent = (raw: unknown, at = Date.now()): void => {
  const ev = parseBareWorkerEvent(raw)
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

export const dispatchBareAck = (id: string, accepted: boolean): void => {
  const resolve = pendingAcks.get(id)
  if (resolve) {
    pendingAcks.delete(id)
    resolve(accepted)
  }
}

export const dispatchBareRpc = (id: string, result: unknown): void => {
  const resolve = pendingRpcs.get(id)
  if (resolve) {
    pendingRpcs.delete(id)
    resolve(result)
  }
}

export const ensureNativeDispatchers = (): void => {
  if (typeof window === "undefined") return
  const win = window as unknown as NativeDesktopWindow
  if (win.__oaBareAck === undefined) {
    win.__oaBareAck = dispatchBareAck
  }
  if (win.__oaBareRpc === undefined) {
    win.__oaBareRpc = dispatchBareRpc
  }
  if (win.__oaBareEvent === undefined) {
    win.__oaBareEvent = (raw: unknown) => {
      dispatchBareWorkerEvent(raw)
    }
  }
  if (win.__oaBareFocus === undefined) {
    win.__oaBareFocus = () => {
      focusBareInput(false)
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

export const defaultConvexSync = new BareConvexSyncClient({
  getSyncToken: async (forceRefresh): Promise<BareConvexSyncToken | null> => {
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
  }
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
    dispatchBareWorkerEvent({ kind: "auth", state: "signed_out", accountId: "", email: "", label: "" })
  }
}

export type BareIdeBridgeApi = IdeHostBridge

export const isElectronLocalModelHost = (): boolean => {
  if (typeof window === "undefined") return false
  const w = window as unknown as {
    readonly electron?: BareIdeBridgeApi | undefined
    readonly __oaIdeBridge?: BareIdeBridgeApi | undefined
  }
  const bridge = getBareIdeBridge()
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
      if (target instanceof HTMLElement && target.dataset.testid === "bare-thread") {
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
    const el = document.querySelector<HTMLElement>('[data-testid="bare-thread"]')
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

export const nextBareRequestId = (prefix: string): string => `${prefix}_${++nextRequestSeq}`

export const getLastBridgeEvents = () => ({
  lastAuthEvent,
  lastCwdEvent,
  lastUpdateEvent,
  lastAppVersionEvent,
  lastColorThemeEvent
})

export const getLiveConvexConnection = (): BareConvexLiveConnection | null => liveConvexConnection
