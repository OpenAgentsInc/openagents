import { Command, type Component, Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Duration, Effect, Queue, Schema, Stream } from "effect"
import {
  ActivityItem,
  defaultImagePrompt,
  IMAGE_ATTACHMENT_MIME_TYPES,
  ImageAttachment,
  MAX_IMAGE_ATTACHMENTS,
  sanitizeImageAttachments
} from "@openagentsinc/shared/wire.ts"
import {
  type AppUpdateApplyMode,
  type AppUpdateChannel,
  AppUpdateState,
  type AppUpdateStatus,
  formatAppVersionLabel
} from "@openagentsinc/shared/app-update.ts"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_MAX_CLAIMS
} from "@openagentsinc/shared/credits.ts"
import { OLDER_CHATS_PAGE_SIZE, partitionRecentChats } from "@openagentsinc/shared/workspace-flags.ts"
import { ActivityGroup, formatElapsedSeconds } from "@openagentsinc/ui/ai/ActivityGroup.ts"
import {
  attachmentPreviewUrl,
  ImageAttachmentActionButton,
  ImageFilePickerControl,
  MessageAttachmentGallery,
  processImageFiles
} from "@openagentsinc/ui/ai/ImageAttachments.ts"
import { formatTurnInfoText, MessageCopyAction, WorkingRow } from "@openagentsinc/ui/ai/Message.ts"
import { Alert } from "@openagentsinc/ui/Alert.ts"
import { Badge } from "@openagentsinc/ui/Badge.ts"
import { Button } from "@openagentsinc/ui/Button.ts"
import { EmptyMessage } from "@openagentsinc/ui/EmptyMessage.ts"
import { Icon } from "@openagentsinc/ui/Icon.ts"
import { LoadingIndicator } from "@openagentsinc/ui/Indicator.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle
} from "@openagentsinc/ui/ai/Confirmation.ts"
import { Select } from "@openagentsinc/ui/Select.ts"
import { Switch } from "@openagentsinc/ui/Switch.ts"
import { Input } from "@openagentsinc/ui/Input.ts"
import { MarkdownView } from "@openagentsinc/ui/Markdown.ts"
import {
  SidebarAccountMenu,
  SidebarBackdrop,
  SidebarGroup,
  SidebarIconButton,
  SidebarPrimaryAction,
  SidebarSessionRow
} from "@openagentsinc/ui/Sidebar.ts"
import {
  advanceAssistantTextScan,
  ASSISTANT_DELIVERY_THROTTLE_MS,
  ASSISTANT_IDLE_FLUSH_MS,
  type AssistantTextScan,
  EMPTY_ASSISTANT_TEXT_SCAN,
  readyAssistantBoundary,
  STREAM_FADE_SETTLE_MS
} from "@openagentsinc/ui/streamingMarkdown.ts"
import { Textarea } from "@openagentsinc/ui/Textarea.ts"
import {
  AppearanceThemeSection,
  applyColorTheme,
  getActiveColorTheme,
  isUiColorThemeId,
  readStoredColorTheme
} from "@openagentsinc/ui/Theme.ts"
import { UiColorThemeId } from "@openagentsinc/ui/types.ts"

const IMAGE_ACCEPT_ATTR = IMAGE_ATTACHMENT_MIME_TYPES.join(",")
import {
  MODEL_PICKER_FAVORITES_STORAGE_KEY,
  MODEL_PICKER_RECENT_STORAGE_KEY,
  ModelPicker,
  type ModelPickerOption,
  pushRecentModelId,
  readStoredModelIds,
  toggleFavoriteModelId,
  writeStoredModelIds
} from "@openagentsinc/ui/ModelPicker.ts"
import { WorkingDirPicker } from "@openagentsinc/ui/WorkingDirPicker.ts"
import {
  DesktopIdeWorkbench,
  hasElectronIdeBridge,
  previewDesktopIdeTheme,
  syncDesktopIdePreferences
} from "./components/DesktopIdeWorkbench.ts"
import {
  BARE_PERSONAL_TEAM_VALUE,
  BareProjectItem,
  BareProjectWorkspaceData,
  BareTeamDetails,
  BareTeamInvitationItem,
  BareTeamItem,
  BareTeamsProjectsState,
  BareWorkspaceView,
  callBareCloudApi,
  INITIAL_BARE_TEAMS_PROJECTS_STATE,
  normalizeRepoSlug,
  parseBareInvitationItem,
  parseBareProjectItem,
  parseBareProjectWorkspace,
  parseBareTeamItem,
  parseBareTeamMemberItem,
  renderBareProjectsPane,
  renderBareProjectWorkspacePane,
  renderBareTeamsPane
} from "./components/BareTeamsProjects.ts"
import {
  BareVoiceState,
  bareVoiceRuntime,
  makeInitialBareVoiceState,
  renderBareVoiceMiniPill,
  renderBareVoiceScreen
} from "./components/BareVoiceScreen.ts"
import {
  type VoiceAccountContextInput,
  voiceActionsToActivityItems,
  writeStoredVoicePrefs
} from "./services/BareVoiceTools.ts"
import {
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceKeySource,
  VoiceThinkingLevel,
  VoiceTranscriptEntry
} from "@openagentsinc/voice"
import {
  BareConvexLiveConnection,
  BareConvexSyncClient,
  type BareConvexSyncToken,
  type BareLiveAccountProfile,
  type BareLiveCreditStatus,
  type BareLiveGitHubStatus,
  type BareLiveTeamDetails,
  type BareLiveTeamsBundle,
  DEFAULT_CONVEX_URL,
  deriveBareTitle,
  detectBareSourceDevice,
  generateBareUuid
} from "./services/BareConvexSync.ts"

interface NativeDesktopMessageHandler {
  readonly postMessage: (payload: unknown) => void
}

interface NativeDesktopWindow {
  readonly __oaDesktopPostMessage?: ((payload: unknown) => void) | undefined
  readonly webkit?: {
    readonly messageHandlers?: {
      readonly oaDesktop?: NativeDesktopMessageHandler | undefined
    } | undefined
  } | undefined
  readonly chrome?: {
    readonly webview?: NativeDesktopMessageHandler | undefined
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

export const focusBareInput = (force = true): void => {
  if (typeof document === "undefined") return
  const focusNow = () => {
    if (!force && typeof window !== "undefined") {
      const sel = window.getSelection()
      if (sel && sel.toString().length > 0) return
    }
    const el =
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

const focusLoginField = (testId: "login-email-input" | "login-code-input"): void => {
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

const pendingAcks = new Map<string, (accepted: boolean) => void>()
const pendingRpcs = new Map<string, (result: unknown) => void>()
const eventListeners = new Set<(event: BareWorkerEvent, at: number) => void>()
const sidebarToggleListeners = new Set<() => void>()
const newChatListeners = new Set<() => void>()
const modelPickerListeners = new Set<() => void>()
const liveConversationsListeners = new Set<
  (accountId: string, conversations: ReadonlyArray<BareConversationItem>) => void
>()
const liveSnapshotListeners = new Set<(snapshot: BareConversationSyncPayload) => void>()
const liveCreditsListeners = new Set<
  (accountId: string, credits: BareLiveCreditStatus) => void
>()
const liveTeamsListeners = new Set<
  (accountId: string, bundle: BareLiveTeamsBundle) => void
>()
const liveTeamDetailsListeners = new Set<
  (accountId: string, details: BareLiveTeamDetails) => void
>()
const liveProjectsListeners = new Set<
  (accountId: string, teamId: string | null, projects: ReadonlyArray<unknown>) => void
>()
const liveCachedReposListeners = new Set<
  (accountId: string, repos: ReadonlyArray<string>) => void
>()
const liveProjectWorkspaceListeners = new Set<
  (accountId: string, projectId: string, rawWorkspace: unknown) => void
>()
const liveGitHubStatusListeners = new Set<
  (accountId: string, status: BareLiveGitHubStatus) => void
>()
const liveAccountProfileListeners = new Set<
  (accountId: string, profile: BareLiveAccountProfile) => void
>()
const scanByMessageId = new Map<string, AssistantTextScan>()

const RIGHT_PANE_MIN_WIDTH_PX = 340
const RIGHT_PANE_DEFAULT_WIDTH_PX = 460
const RIGHT_PANE_MAX_WIDTH_PX = 900

const clampRightPaneWidthPx = (widthPx: number, viewportWidthPx = 0): number => {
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

interface PendingStreamDeltaBuffer {
  conversationId: string
  turnId: string
  thoughtText: string
  replyText: string
  nextDeltaSeq: number
  timer: ReturnType<typeof setTimeout> | null
}

const streamBuffersByConv = new Map<string, PendingStreamDeltaBuffer>()

const flushStreamBuffer = (conversationId: string): void => {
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

const clearBareStreamDeltaBuffer = (conversationId?: string): void => {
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

const queueBareStreamDelta = (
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

type BareAuthEvent = Extract<BareWorkerEvent, { readonly kind: "auth" }>
type BareCwdEvent = Extract<BareWorkerEvent, { readonly kind: "cwd" }>
type BareUpdateEvent = Extract<BareWorkerEvent, { readonly kind: "update" }>
type BareAppVersionEvent = Extract<BareWorkerEvent, { readonly kind: "appVersion" }>
type BareColorThemeEvent = Extract<BareWorkerEvent, { readonly kind: "colorTheme" }>
let lastAuthEvent: { readonly event: BareAuthEvent; readonly at: number } | null = null
let lastCwdEvent: { readonly event: BareCwdEvent; readonly at: number } | null = null
let lastUpdateEvent: { readonly event: BareUpdateEvent; readonly at: number } | null = null
let lastAppVersionEvent: { readonly event: BareAppVersionEvent; readonly at: number } | null = null
let lastColorThemeEvent: { readonly event: BareColorThemeEvent; readonly at: number } | null = null
let nextRequestSeq = 0

export const postNativeMessage = (payload: unknown): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as NativeDesktopWindow
  if (typeof win.__oaDesktopPostMessage === "function") {
    win.__oaDesktopPostMessage(payload)
    return true
  }
  const wk = win.webkit?.messageHandlers?.oaDesktop
  if (wk) {
    wk.postMessage(payload)
    return true
  }
  const wv2 = win.chrome?.webview
  if (wv2) {
    wv2.postMessage(payload)
    return true
  }
  return false
}

const asString = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const asNumber = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
const asBool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback)

export const BareAuthState = Schema.Literals(["checking", "signed_out", "signed_in", "local_only"])
export type BareAuthState = typeof BareAuthState.Type

const isBareInteractiveAuth = (state: BareAuthState): boolean =>
  state === "signed_in" || state === "local_only"

export const BareOAuthProvider = Schema.Literals(["GoogleOAuth", "AppleOAuth"])
export type BareOAuthProvider = typeof BareOAuthProvider.Type

export const BareSubagentStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type BareSubagentStatus = typeof BareSubagentStatus.Type

export const BareSubagentState = Schema.Struct({
  id: Schema.String,
  parentSessionId: Schema.String,
  agent: Schema.String,
  title: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  directory: Schema.String,
  status: BareSubagentStatus,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  toolCount: Schema.Number,
  currentAction: Schema.String,
  waitingPermission: Schema.Boolean,
  reply: Schema.String,
  errorText: Schema.String,
  activity: Schema.Array(ActivityItem)
})
export type BareSubagentState = typeof BareSubagentState.Type

export const BareSubagentSnapshot = Schema.Struct({
  id: Schema.String,
  parentSessionId: Schema.String,
  agent: Schema.String,
  title: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  directory: Schema.String,
  status: BareSubagentStatus,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  toolCount: Schema.Number,
  currentAction: Schema.String,
  waitingPermission: Schema.Boolean,
  reply: Schema.String,
  errorText: Schema.String
})
export type BareSubagentSnapshot = typeof BareSubagentSnapshot.Type

export const BareSubagentActivityDelta = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thought"), text: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("ask"),
    id: Schema.String,
    command: Schema.String,
    filePath: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("command"),
    id: Schema.String,
    command: Schema.String,
    exit: Schema.Number,
    timedOut: Schema.Boolean,
    output: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    id: Schema.String,
    path: Schema.String,
    found: Schema.Boolean
  }),
  Schema.Struct({ kind: Schema.Literal("reply"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("moved"), directory: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("status"),
    status: BareSubagentStatus,
    errorText: Schema.optional(Schema.String)
  })
])
export type BareSubagentActivityDelta = typeof BareSubagentActivityDelta.Type

const parseBareSubagentStatus = (raw: unknown): BareSubagentStatus => {
  if (raw === "completed" || raw === "failed" || raw === "stopped") return raw
  if (raw === "error") return "failed"
  if (raw === "cancelled" || raw === "interrupted") return "stopped"
  return "running"
}

const parseBareActivityItem = (raw: unknown, fallbackId: string): ActivityItem | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const kind = r["kind"]
  if (
    kind !== "thought" &&
    kind !== "said" &&
    kind !== "command" &&
    kind !== "view" &&
    kind !== "subagent"
  ) {
    return null
  }
  const id = asString(r["id"], fallbackId) || fallbackId
  return {
    id,
    kind,
    ...(typeof r["text"] === "string" ? { text: r["text"] } : {}),
    ...(typeof r["command"] === "string" ? { command: r["command"] } : {}),
    ...(typeof r["path"] === "string" ? { path: r["path"] } : {}),
    ...(typeof r["found"] === "boolean" ? { found: r["found"] } : {}),
    ...(typeof r["exit"] === "number" || r["exit"] === null ? { exit: r["exit"] as number | null } : {}),
    ...(typeof r["timedOut"] === "boolean" ? { timedOut: r["timedOut"] } : {}),
    ...(typeof r["output"] === "string" ? { output: r["output"] } : {}),
    ...(typeof r["running"] === "boolean" ? { running: r["running"] } : {}),
    ...(typeof r["interrupted"] === "boolean" ? { interrupted: r["interrupted"] } : {}),
    ...(typeof r["startedAtMs"] === "number" ? { startedAtMs: r["startedAtMs"] } : {}),
    ...(typeof r["durationMs"] === "number" ? { durationMs: r["durationMs"] } : {}),
    ...(typeof r["subagentId"] === "string" ? { subagentId: r["subagentId"] } : {}),
    ...(typeof r["agent"] === "string" ? { agent: r["agent"] } : {}),
    ...(typeof r["description"] === "string" ? { description: r["description"] } : {}),
    ...(typeof r["directory"] === "string" ? { directory: r["directory"] } : {}),
    ...(typeof r["status"] === "string" ? { status: r["status"] } : {}),
    ...(typeof r["toolCount"] === "number" ? { toolCount: r["toolCount"] } : {}),
    ...(typeof r["currentAction"] === "string" ? { currentAction: r["currentAction"] } : {}),
    ...(typeof r["waitingPermission"] === "boolean"
      ? { waitingPermission: r["waitingPermission"] }
      : {})
  }
}

const parseBareSubagentSnapshot = (raw: unknown): BareSubagentSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const endedRaw = r["endedAtMs"]
  const endedAtMs =
    typeof endedRaw === "number" && Number.isFinite(endedRaw) && endedRaw > 0 ? endedRaw : null
  const title = asString(r["title"]).trim()
  const description = asString(r["description"]).trim() || title || "Subagent"
  return {
    id,
    parentSessionId: asString(r["parentSessionId"]).trim(),
    agent: asString(r["agent"], "general").trim() || "general",
    title: title || description,
    description,
    prompt: asString(r["prompt"]),
    directory: asString(r["directory"]),
    status: parseBareSubagentStatus(r["status"]),
    startedAtMs: asNumber(r["startedAtMs"], 0),
    endedAtMs,
    toolCount: Math.max(0, Math.trunc(asNumber(r["toolCount"], 0))),
    currentAction: asString(r["currentAction"]),
    waitingPermission: asBool(r["waitingPermission"]),
    reply: asString(r["reply"]),
    errorText: asString(r["errorText"])
  }
}

const parseBareSubagentDetail = (raw: unknown): BareSubagentState | null => {
  const snap = parseBareSubagentSnapshot(raw)
  if (!snap) return null
  const r = raw as Record<string, unknown>
  const rawActivity = Array.isArray(r["activity"]) ? r["activity"] : []
  const activity: Array<ActivityItem> = []
  for (let i = 0; i < rawActivity.length; i += 1) {
    const parsed = parseBareActivityItem(rawActivity[i], `${snap.id}-act-${i + 1}`)
    if (parsed) activity.push(parsed)
  }
  return { ...snap, activity }
}

export const BareBackgroundJobKind = Schema.Literals(["shell", "image", "video", "codemode"])
export type BareBackgroundJobKind = typeof BareBackgroundJobKind.Type

export const BareBackgroundJobStatus = Schema.Literals(["running", "completed", "failed", "stopped"])
export type BareBackgroundJobStatus = typeof BareBackgroundJobStatus.Type

export const BareBackgroundJobSnapshot = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  conversationId: Schema.String,
  kind: BareBackgroundJobKind,
  status: BareBackgroundJobStatus,
  title: Schema.String,
  command: Schema.String,
  shellId: Schema.String,
  cwd: Schema.String,
  outputPath: Schema.String,
  pid: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.String,
  path: Schema.String,
  model: Schema.String,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  outputPreview: Schema.String
})
export type BareBackgroundJobSnapshot = typeof BareBackgroundJobSnapshot.Type

export const BareBackgroundJobState = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  conversationId: Schema.String,
  kind: BareBackgroundJobKind,
  status: BareBackgroundJobStatus,
  title: Schema.String,
  command: Schema.String,
  shellId: Schema.String,
  cwd: Schema.String,
  outputPath: Schema.String,
  pid: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
  signal: Schema.String,
  path: Schema.String,
  model: Schema.String,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  outputPreview: Schema.String,
  output: Schema.String,
  outputBytes: Schema.Number,
  outputTruncated: Schema.Boolean,
  detailLoaded: Schema.Boolean
})
export type BareBackgroundJobState = typeof BareBackgroundJobState.Type

const parseBareBackgroundJobKind = (raw: unknown): BareBackgroundJobKind => {
  if (raw === "image" || raw === "video" || raw === "codemode") return raw
  return "shell"
}

const parseBareBackgroundJobStatus = (raw: unknown): BareBackgroundJobStatus => {
  if (raw === "completed" || raw === "failed" || raw === "stopped") return raw
  if (raw === "error") return "failed"
  if (raw === "cancelled" || raw === "interrupted" || raw === "killed") return "stopped"
  return "running"
}

const parseBareBackgroundJobSnapshot = (raw: unknown): BareBackgroundJobSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const kind = parseBareBackgroundJobKind(r["kind"])
  const pidRaw = r["pid"]
  const pid = typeof pidRaw === "number" && Number.isFinite(pidRaw) ? Math.trunc(pidRaw) : null
  const exitRaw = r["exitCode"]
  const exitCode =
    typeof exitRaw === "number" && Number.isFinite(exitRaw) ? Math.trunc(exitRaw) : null
  const endedRaw = r["endedAtMs"]
  const endedAtMs =
    typeof endedRaw === "number" && Number.isFinite(endedRaw) && endedRaw > 0 ? endedRaw : null
  const command = asString(r["command"])
  const path = asString(r["path"])
  const title =
    asString(r["title"]).trim() ||
    command.trim() ||
    path.trim() ||
    (kind === "shell"
      ? "Background shell"
      : kind === "image"
        ? "Image generation"
        : kind === "video"
          ? "Video generation"
          : "Code task")
  return {
    id,
    sessionId: asString(r["sessionId"]).trim(),
    conversationId: asString(r["conversationId"]).trim(),
    kind,
    status: parseBareBackgroundJobStatus(r["status"]),
    title,
    command,
    shellId: asString(r["shellId"]).trim(),
    cwd: asString(r["cwd"]),
    outputPath: asString(r["outputPath"]),
    pid,
    exitCode,
    signal: asString(r["signal"]),
    path,
    model: asString(r["model"]),
    startedAtMs: asNumber(r["startedAtMs"], 0),
    endedAtMs,
    outputPreview: asString(r["outputPreview"])
  }
}

const parseBareBackgroundJobDetail = (raw: unknown): BareBackgroundJobState | null => {
  const snap = parseBareBackgroundJobSnapshot(raw)
  if (!snap) return null
  const r = raw as Record<string, unknown>
  return {
    ...snap,
    output: asString(r["output"]),
    outputBytes: Math.max(0, Math.trunc(asNumber(r["outputBytes"], 0))),
    outputTruncated: asBool(r["outputTruncated"]),
    detailLoaded: true
  }
}

const BareAutonomousWakeup = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  activity: Schema.Array(ActivityItem),
  errorText: Schema.String,
  ending: Schema.String,
  acknowledgedQuietly: Schema.optional(Schema.Boolean),
  createdMs: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number)
})
type BareAutonomousWakeup = typeof BareAutonomousWakeup.Type

const parseBareAutonomousWakeup = (raw: unknown): BareAutonomousWakeup | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = asString(r["id"]).trim()
  if (id.length === 0) return null
  const rawActivity = Array.isArray(r["activity"]) ? r["activity"] : []
  const activity: Array<ActivityItem> = []
  for (let i = 0; i < rawActivity.length; i += 1) {
    const parsed = parseBareActivityItem(rawActivity[i], `wakeup-${id}-act-${i + 1}`)
    if (parsed) activity.push(parsed)
  }
  const durRaw = r["durationMs"]
  const durationMs =
    typeof durRaw === "number" && Number.isFinite(durRaw) && durRaw >= 0 ? durRaw : null
  const ending = asString(r["ending"], "finished")
  const acknowledgedQuietly = r["acknowledgedQuietly"] === true || ending === "acknowledged"
  return {
    id,
    text: asString(r["text"]),
    activity,
    errorText: asString(r["errorText"]),
    ending,
    ...(acknowledgedQuietly ? { acknowledgedQuietly: true } : {}),
    createdMs: asNumber(r["createdMs"], 0),
    durationMs
  }
}

const parseBareSubagentDelta = (raw: unknown): BareSubagentActivityDelta | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  switch (r["kind"]) {
    case "thought":
      return { kind: "thought", text: asString(r["text"]) }
    case "ask":
      return {
        kind: "ask",
        id: asString(r["id"]),
        command: asString(r["command"]),
        filePath: asString(r["filePath"])
      }
    case "command":
      return {
        kind: "command",
        id: asString(r["id"]),
        command: asString(r["command"]),
        exit: asNumber(r["exit"]),
        timedOut: asBool(r["timed_out"] ?? r["timedOut"]),
        output: asString(r["output"])
      }
    case "view":
      return {
        kind: "view",
        id: asString(r["id"]),
        path: asString(r["path"]),
        found: asBool(r["found"])
      }
    case "reply":
      return { kind: "reply", text: asString(r["text"]) }
    case "moved":
      return { kind: "moved", directory: asString(r["directory"]) }
    case "status": {
      const err = asString(r["errorText"])
      return {
        kind: "status",
        status: parseBareSubagentStatus(r["status"]),
        ...(err.length > 0 ? { errorText: err } : {})
      }
    }
    default:
      return null
  }
}

export const BareTurnStats = Schema.Struct({
  model: Schema.String,
  ttftMs: Schema.Number,
  decodeMs: Schema.Number,
  outputTokens: Schema.Number,
  reasoningTokens: Schema.optional(Schema.Number),
  promptTokens: Schema.optional(Schema.Number),
  cachedTokens: Schema.optional(Schema.Number),
  tokPerSec: Schema.Number,
  dsparkActive: Schema.optional(Schema.Boolean),
  avgAccept: Schema.optional(Schema.Number)
})
export type BareTurnStats = typeof BareTurnStats.Type

const parseBareTurnStats = (raw: unknown): BareTurnStats | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const ttftMs = Math.max(0, Math.round(asNumber(obj["ttftMs"], 0)))
  const decodeMs = Math.max(0, Math.round(asNumber(obj["decodeMs"], 0)))
  const outputTokens = Math.max(0, Math.round(asNumber(obj["outputTokens"], 0)))
  const tokPerSecRaw = asNumber(obj["tokPerSec"], 0)
  const tokPerSec =
    tokPerSecRaw > 0
      ? Math.round(tokPerSecRaw * 10) / 10
      : decodeMs > 0 && outputTokens > 0
        ? Math.round((outputTokens / (decodeMs / 1000)) * 10) / 10
        : 0
  if (ttftMs <= 0 && tokPerSec <= 0 && outputTokens <= 0) return undefined
  const reasoningTokens = Math.max(0, Math.round(asNumber(obj["reasoningTokens"], 0)))
  const promptTokens = Math.max(0, Math.round(asNumber(obj["promptTokens"], 0)))
  const cachedTokens = Math.max(0, Math.round(asNumber(obj["cachedTokens"], 0)))
  const avgAcceptRaw = asNumber(obj["avgAccept"], -1)
  return {
    model: asString(obj["model"]),
    ttftMs,
    decodeMs,
    outputTokens,
    tokPerSec,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    ...(promptTokens > 0 ? { promptTokens } : {}),
    ...(cachedTokens > 0 ? { cachedTokens } : {}),
    ...(obj["dsparkActive"] === true ? { dsparkActive: true } : {}),
    ...(avgAcceptRaw >= 0 ? { avgAccept: Math.round(avgAcceptRaw * 100) / 100 } : {})
  }
}

export const BareWorkerEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("auth"),
    state: BareAuthState,
    accountId: Schema.String,
    email: Schema.String,
    label: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("turn_started"),
    sessionId: Schema.String,
    autonomous: Schema.Boolean,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("thought"),
    text: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("ask"),
    command: Schema.String,
    ticket: Schema.Number,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("command"),
    command: Schema.String,
    exit: Schema.Number,
    timedOut: Schema.Boolean,
    output: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    path: Schema.String,
    found: Schema.Boolean,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("reply"),
    text: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("ended"),
    ending: Schema.String,
    text: Schema.String,
    stats: Schema.optional(BareTurnStats),
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("fire_loop_halted"),
    sessionId: Schema.String,
    triggerKind: Schema.String,
    reason: Schema.String,
    summary: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_spawned"),
    ticket: Schema.Number,
    id: Schema.String,
    parentSessionId: Schema.String,
    agent: Schema.String,
    description: Schema.String,
    prompt: Schema.String,
    directory: Schema.String,
    status: BareSubagentStatus,
    output: Schema.String,
    conversationId: Schema.optional(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_update"),
    subagent: BareSubagentSnapshot
  }),
  Schema.Struct({
    kind: Schema.Literal("subagent_activity"),
    subagentId: Schema.String,
    delta: BareSubagentActivityDelta
  }),
  Schema.Struct({
    kind: Schema.Literal("subagents_sync"),
    parentSessionId: Schema.String,
    subagents: Schema.Array(BareSubagentState)
  }),
  Schema.Struct({
    kind: Schema.Literal("job_update"),
    job: BareBackgroundJobSnapshot
  }),
  Schema.Struct({
    kind: Schema.Literal("jobs_sync"),
    parentSessionId: Schema.String,
    jobs: Schema.Array(BareBackgroundJobSnapshot)
  }),
  Schema.Struct({
    kind: Schema.Literal("session_wakeups_sync"),
    conversationId: Schema.String,
    sessionId: Schema.String,
    wakeups: Schema.Array(BareAutonomousWakeup),
    notify: Schema.Boolean
  }),
  Schema.Struct({
    kind: Schema.Literal("cwd"),
    cwd: Schema.String,
    recentCwds: Schema.Array(Schema.String)
  }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    state: AppUpdateState
  }),
  Schema.Struct({
    kind: Schema.Literal("appVersion"),
    version: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("colorTheme"),
    colorTheme: UiColorThemeId
  }),
  Schema.Struct({
    kind: Schema.Literal("creditsRefresh"),
    autoClaim: Schema.Boolean
  })
])
export type BareWorkerEvent = typeof BareWorkerEvent.Type

export const parseBareWorkerEvent = (raw: unknown): BareWorkerEvent | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const convId = asString(obj["conversationId"]).trim()
  const convField = convId.length > 0 ? { conversationId: convId } : {}
  switch (obj["kind"]) {
    case "auth": {
      const rawState = asString(obj["state"], "signed_out")
      const state: BareAuthState =
        rawState === "signed_in" || rawState === "checking" || rawState === "local_only"
          ? rawState
          : "signed_out"
      return {
        kind: "auth",
        state,
        accountId: asString(obj["accountId"]),
        email: asString(obj["email"]),
        label: asString(obj["label"])
      }
    }
    case "turn_started":
      return {
        kind: "turn_started",
        sessionId: asString(obj["sessionId"]),
        autonomous: asBool(obj["autonomous"]),
        ...convField
      }
    case "thought":
      return { kind: "thought", text: asString(obj["text"]), ...convField }
    case "ask":
      return { kind: "ask", command: asString(obj["command"]), ticket: asNumber(obj["ticket"]), ...convField }
    case "command":
      return {
        kind: "command",
        command: asString(obj["command"]),
        exit: asNumber(obj["exit"]),
        timedOut: asBool(obj["timed_out"] ?? obj["timedOut"]),
        output: asString(obj["output"]),
        ...convField
      }
    case "view":
      return {
        kind: "view",
        path: asString(obj["path"]),
        found: asBool(obj["found"]),
        ...convField
      }
    case "reply":
      return { kind: "reply", text: asString(obj["text"]), ...convField }
    case "ended": {
      const stats = parseBareTurnStats(obj["stats"])
      return {
        kind: "ended",
        ending: asString(obj["ending"], "finished"),
        text: asString(obj["text"]),
        ...(stats !== undefined ? { stats } : {}),
        ...convField
      }
    }
    case "fire_loop_halted":
      return {
        kind: "fire_loop_halted",
        sessionId: asString(obj["sessionId"]),
        triggerKind: asString(obj["triggerKind"]),
        reason: asString(obj["reason"]),
        summary: asString(obj["summary"]),
        ...convField
      }
    case "subagent_spawned":
      return {
        kind: "subagent_spawned",
        ticket: asNumber(obj["ticket"]),
        id: asString(obj["id"]),
        parentSessionId: asString(obj["parentSessionId"]),
        agent: asString(obj["agent"], "general"),
        description: asString(obj["description"], "Subagent"),
        prompt: asString(obj["prompt"]),
        directory: asString(obj["directory"]),
        status: parseBareSubagentStatus(obj["status"]),
        output: asString(obj["output"]),
        ...convField
      }
    case "subagent_update": {
      const subagent = parseBareSubagentSnapshot(obj["subagent"])
      if (!subagent) return null
      return { kind: "subagent_update", subagent }
    }
    case "subagent_activity": {
      const subagentId = asString(obj["subagentId"]).trim()
      const delta = parseBareSubagentDelta(obj["delta"])
      if (subagentId.length === 0 || !delta) return null
      return { kind: "subagent_activity", subagentId, delta }
    }
    case "subagents_sync": {
      const rawList = Array.isArray(obj["subagents"]) ? obj["subagents"] : []
      const subagents: Array<BareSubagentState> = []
      for (const item of rawList) {
        const parsed = parseBareSubagentDetail(item)
        if (parsed) subagents.push(parsed)
      }
      return {
        kind: "subagents_sync",
        parentSessionId: asString(obj["parentSessionId"]),
        subagents
      }
    }
    case "job_update": {
      const job = parseBareBackgroundJobSnapshot(obj["job"])
      if (!job) return null
      return { kind: "job_update", job }
    }
    case "jobs_sync": {
      const rawList = Array.isArray(obj["jobs"]) ? obj["jobs"] : []
      const jobs: Array<BareBackgroundJobSnapshot> = []
      for (const item of rawList) {
        const parsed = parseBareBackgroundJobSnapshot(item)
        if (parsed) jobs.push(parsed)
      }
      return {
        kind: "jobs_sync",
        parentSessionId: asString(obj["parentSessionId"]),
        jobs
      }
    }
    case "session_wakeups_sync": {
      const rawList = Array.isArray(obj["wakeups"]) ? obj["wakeups"] : []
      const wakeups: Array<BareAutonomousWakeup> = []
      for (const item of rawList) {
        const parsed = parseBareAutonomousWakeup(item)
        if (parsed) wakeups.push(parsed)
      }
      return {
        kind: "session_wakeups_sync",
        conversationId: asString(obj["conversationId"]),
        sessionId: asString(obj["sessionId"]),
        wakeups,
        notify: asBool(obj["notify"])
      }
    }
    case "cwd": {
      const rawRecent = Array.isArray(obj["recentCwds"]) ? obj["recentCwds"] : []
      const recentCwds = rawRecent.filter((item): item is string => typeof item === "string")
      return {
        kind: "cwd",
        cwd: asString(obj["cwd"]),
        recentCwds
      }
    }
    case "update": {
      const rawStatus = asString(obj["status"], "idle")
      const status: AppUpdateStatus =
        rawStatus === "checking" ||
        rawStatus === "up_to_date" ||
        rawStatus === "available" ||
        rawStatus === "updating" ||
        rawStatus === "ready" ||
        rawStatus === "error"
          ? rawStatus
          : "idle"
      const rawChannel = asString(obj["channel"], "dev")
      const channel: AppUpdateChannel = rawChannel === "production" ? "production" : "dev"
      const rawMode = asString(obj["autoApplyMode"], "none")
      const autoApplyMode: AppUpdateApplyMode =
        rawMode === "rebuild" ||
        rawMode === "download" ||
        rawMode === "reload" ||
        rawMode === "external_store"
          ? rawMode
          : "none"
      return {
        kind: "update",
        state: {
          status,
          channel,
          currentVersion: asString(obj["currentVersion"]),
          currentBuild: asNumber(obj["currentBuild"], 0),
          currentCommit: asString(obj["currentCommit"]),
          latestVersion: asString(obj["latestVersion"]),
          latestBuild: asNumber(obj["latestBuild"], 0),
          latestCommit: asString(obj["latestCommit"]),
          summary: asString(obj["summary"]),
          canAutoApply: asBool(obj["canAutoApply"]),
          autoApplyMode,
          detail: asString(obj["detail"])
        }
      }
    }
    case "appVersion": {
      const version = asString(obj["version"]).trim()
      if (version.length === 0) return null
      return {
        kind: "appVersion",
        version
      }
    }
    case "colorTheme": {
      const rawTheme = asString(obj["colorTheme"]).trim()
      if (!isUiColorThemeId(rawTheme)) return null
      return {
        kind: "colorTheme",
        colorTheme: rawTheme
      }
    }
    case "creditsRefresh":
      return {
        kind: "creditsRefresh",
        autoClaim: asBool(obj["autoClaim"])
      }
    default:
      return null
  }
}

const normalizeCwdPayload = (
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

const readInitialCwdState = (): { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> } => {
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

const readBakedBuildVersionLabel = (): string | null => {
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

const readNativeInitVersionLabel = (): string | null => {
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

const readExplicitInitialAppVersion = (): string | null => {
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

const readInitialColorTheme = (): UiColorThemeId => {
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

export const ensureNativeDispatchers = (): void => {
  if (typeof window === "undefined") return
  const win = window as unknown as NativeDesktopWindow
  if (win.__oaBareAck === undefined) {
    win.__oaBareAck = (id: string, accepted: boolean) => {
      const resolve = pendingAcks.get(id)
      if (resolve) {
        pendingAcks.delete(id)
        resolve(accepted)
      }
    }
  }
  if (win.__oaBareRpc === undefined) {
    win.__oaBareRpc = (id: string, result: unknown) => {
      const resolve = pendingRpcs.get(id)
      if (resolve) {
        pendingRpcs.delete(id)
        resolve(result)
      }
    }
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

const defaultConvexSync = new BareConvexSyncClient({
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

export const BareMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  rawText: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  activity: Schema.Array(ActivityItem),
  errorText: Schema.String,
  startedAtMs: Schema.Number,
  firstTokenAtMs: Schema.optional(Schema.Number),
  durationMs: Schema.NullOr(Schema.Number),
  model: Schema.optional(Schema.String),
  stats: Schema.optional(BareTurnStats),
  streaming: Schema.Boolean,
  fadeActive: Schema.Boolean
})
export type BareMessage = typeof BareMessage.Type

export const BareAuthRpcAck = Schema.Struct({
  ok: Schema.Boolean,
  cancelled: Schema.optional(Schema.Boolean),
  message: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String)
})
export type BareAuthRpcAck = typeof BareAuthRpcAck.Type

export const BareConversationItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspace: Schema.String,
  sourceDevice: Schema.String,
  updatedMs: Schema.Number
})
export type BareConversationItem = typeof BareConversationItem.Type

export const BareConvexHydrateResult = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  lastEventSeq: Schema.optional(Schema.Number),
  conversations: Schema.optional(Schema.Array(BareConversationItem)),
  messages: Schema.Array(BareMessage)
})
export type BareConvexHydrateResult = typeof BareConvexHydrateResult.Type

export const BareConversationLoadResult = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  gen: Schema.Number,
  ok: Schema.Boolean,
  lastEventSeq: Schema.optional(Schema.Number),
  messages: Schema.Array(BareMessage)
})
export type BareConversationLoadResult = typeof BareConversationLoadResult.Type

export const BareConversationSyncPayload = Schema.Struct({
  accountId: Schema.String,
  conversationId: Schema.String,
  lastEventSeq: Schema.Number,
  updatedMs: Schema.Number,
  messages: Schema.Array(BareMessage),
  remoteStreaming: Schema.Boolean
})
export type BareConversationSyncPayload = typeof BareConversationSyncPayload.Type

export const BareCreditsSnapshot = Schema.Struct({
  loaded: Schema.Boolean,
  balanceUsdMicros: Schema.Number,
  starterClaimed: Schema.Boolean,
  eligibleToClaim: Schema.Boolean,
  starterClaimsUsed: Schema.Number,
  starterClaimsCap: Schema.Number,
  starterClaimsRemaining: Schema.Number,
  starterCapReached: Schema.Boolean,
  githubConnected: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String),
  githubAlreadyClaimedByOther: Schema.Boolean,
  githubAccountTooNew: Schema.Boolean,
  githubAccountAgeDays: Schema.NullOr(Schema.Number),
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  expired: Schema.Boolean
})
export type BareCreditsSnapshot = typeof BareCreditsSnapshot.Type

const BareLiveCreditsPayload = Schema.Struct({
  balanceUsdMicros: Schema.Number,
  starterClaimed: Schema.Boolean,
  starterClaimsUsed: Schema.Number,
  starterClaimsCap: Schema.Number,
  starterClaimsRemaining: Schema.Number,
  starterCapReached: Schema.Boolean,
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  expired: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String)
})

const EMPTY_BARE_CREDITS: BareCreditsSnapshot = {
  loaded: false,
  balanceUsdMicros: 0,
  starterClaimed: false,
  eligibleToClaim: false,
  starterClaimsUsed: 0,
  starterClaimsCap: STARTER_MAX_CLAIMS,
  starterClaimsRemaining: STARTER_MAX_CLAIMS,
  starterCapReached: false,
  githubConnected: false,
  githubLogin: null,
  githubAlreadyClaimedByOther: false,
  githubAccountTooNew: false,
  githubAccountAgeDays: null,
  nearestExpiryMs: null,
  expired: false
}

const parseBareCreditsPayload = (raw: unknown): BareCreditsSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (rec["ok"] === false && rec["status"] === undefined && rec["balanceUsdMicros"] === undefined) {
    return null
  }
  const source =
    typeof rec["status"] === "object" && rec["status"] !== null && !Array.isArray(rec["status"])
      ? (rec["status"] as Record<string, unknown>)
      : rec
  if (typeof source["balanceUsdMicros"] !== "number") return null
  const starterGrant =
    typeof source["starterGrant"] === "object" &&
    source["starterGrant"] !== null &&
    !Array.isArray(source["starterGrant"])
      ? (source["starterGrant"] as Record<string, unknown>)
      : null
  const starterClaimsCap =
    typeof source["starterClaimsCap"] === "number" &&
    Number.isFinite(source["starterClaimsCap"]) &&
    source["starterClaimsCap"] > 0
      ? Math.trunc(source["starterClaimsCap"])
      : STARTER_MAX_CLAIMS
  const starterClaimsUsed =
    typeof source["starterClaimsUsed"] === "number" && Number.isFinite(source["starterClaimsUsed"])
      ? Math.max(0, Math.trunc(source["starterClaimsUsed"]))
      : 0
  const starterClaimsRemaining =
    typeof source["starterClaimsRemaining"] === "number" &&
    Number.isFinite(source["starterClaimsRemaining"])
      ? Math.max(0, Math.trunc(source["starterClaimsRemaining"]))
      : Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    source["starterCapReached"] === true || starterClaimsUsed >= starterClaimsCap
  return {
    loaded: true,
    balanceUsdMicros: Math.max(0, Math.trunc(source["balanceUsdMicros"])),
    starterClaimed: source["starterClaimed"] === true,
    eligibleToClaim: source["eligibleToClaim"] === true && !starterCapReached,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
    githubConnected: source["githubConnected"] === true,
    githubLogin:
      typeof source["githubLogin"] === "string" && source["githubLogin"].trim().length > 0
        ? source["githubLogin"].trim()
        : null,
    githubAlreadyClaimedByOther: source["githubAlreadyClaimedByOther"] === true,
    githubAccountTooNew: source["githubAccountTooNew"] === true,
    githubAccountAgeDays:
      typeof source["githubAccountAgeDays"] === "number" &&
      Number.isFinite(source["githubAccountAgeDays"])
        ? source["githubAccountAgeDays"]
        : null,
    nearestExpiryMs:
      typeof source["nearestExpiryMs"] === "number" && Number.isFinite(source["nearestExpiryMs"])
        ? source["nearestExpiryMs"]
        : null,
    expired: starterGrant?.["expired"] === true
  }
}

const LOCAL_MODEL_TEXT_ONLY_TOOLTIP =
  "Inkling 2 Mini is text-only. Switch to Gemini 4 Neon to attach images."
const ERGO_MODEL_TEXT_ONLY_TOOLTIP =
  "Amazon Ergo 1.1T is text-only. Switch to Gemini 4 Neon to attach images."
const ERGO_MODEL_ID = "psionic/ergo-1.1t"
const SUBQ_MODEL_ID = "subq/subq-savant-latest"
const DEFAULT_ERGO_URL_PLACEHOLDER = "http://127.0.0.1:8091/v1"
const FIREWORKS_DEEPSEEK_MODEL_ID = "fireworks/deepseek-v4p1-flash-1017-ultrafast"
const FIREWORKS_DEEPSEEK_WIRE_MODEL =
  "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast"
const BARE_MSG_STATS_STORAGE_KEY = "oa.bare.msgStats.v1"

const isSubqModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return (
    lower === "subq" ||
    lower === "savant" ||
    lower === "oa:savant" ||
    lower === "subq-savant" ||
    lower === "subq-savant-latest" ||
    lower === "subq-savant-1.4" ||
    lower.startsWith("subq/") ||
    lower.startsWith("subq-savant-")
  )
}

const isFireworksModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return (
    lower === FIREWORKS_DEEPSEEK_MODEL_ID ||
    lower === "deepseek-v4p1-flash-1017-ultrafast" ||
    lower === FIREWORKS_DEEPSEEK_WIRE_MODEL ||
    lower.startsWith("fireworks/") ||
    lower.startsWith("accounts/fireworks/")
  )
}

const isPsionicErgoModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  return (
    lower === "ergo-1.1t" ||
    lower === "psionic/ergo-1.1t" ||
    lower === "ergo" ||
    lower === "oa:ergo" ||
    lower === "amazon-fmr/ergo"
  )
}

const isLocalPsionicModel = (modelId: string): boolean => {
  const lower = modelId.trim().toLowerCase()
  if (isPsionicErgoModel(lower)) return false
  return (
    lower === "local" ||
    lower === "oa:local" ||
    lower === "inkling" ||
    lower === "inkling-2-mini" ||
    lower.startsWith("inkling-2-mini-") ||
    lower.startsWith("psionic/")
  )
}

const isAnyPsionicModel = (modelId: string): boolean =>
  isLocalPsionicModel(modelId) || isPsionicErgoModel(modelId)

const isCloudAuthBypassModel = (modelId: string): boolean =>
  isAnyPsionicModel(modelId) || isSubqModel(modelId) || isFireworksModel(modelId)

const formatBareModelDisplayName = (rawModel: string | undefined): string | undefined => {
  const clean = rawModel?.trim() ?? ""
  if (clean.length === 0) return undefined
  if (isSubqModel(clean)) return "SubQ Savant"
  if (isFireworksModel(clean)) {
    const lowerFw = clean.toLowerCase()
    if (lowerFw.includes("deepseek-v4p1-flash")) return "DeepSeek V4.1 Flash Ultra-fast"
    const slashFw = clean.lastIndexOf("/")
    return slashFw >= 0 ? clean.slice(slashFw + 1) : clean
  }
  if (isPsionicErgoModel(clean)) return "Ergo 1.1T"
  if (isLocalPsionicModel(clean)) return "Inkling 2 Mini"
  const lower = clean.toLowerCase()
  if (lower.endsWith("gemini-4-neon")) return "Gemini 4 Neon"
  if (lower.endsWith("gemini-4-carbon")) return "Gemini 4 Carbon"
  if (lower.endsWith("gemini-4-hydrogen")) return "Gemini 4 Hydrogen"
  if (lower.endsWith("gemini-4-argon")) return "Gemini 4 Argon"
  if (lower.endsWith("gemini-3.8-flash")) return "Gemini 3.8 Flash"
  const slash = clean.lastIndexOf("/")
  return slash >= 0 ? clean.slice(slash + 1) : clean
}

const bareMsgStatsCacheKey = (conversationId: string, text: string): string => {
  const norm = text.trim().slice(0, 120)
  return `${conversationId.trim()}|${norm.length}|${norm}`
}

const readCachedBareMsgStats = (
  conversationId: string,
  text: string
): BareTurnStats | undefined => {
  if (typeof window === "undefined" || conversationId.trim().length === 0 || text.trim().length === 0) {
    return undefined
  }
  try {
    const raw = window.localStorage.getItem(BARE_MSG_STATS_STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const key = bareMsgStatsCacheKey(conversationId, text)
    return parseBareTurnStats(parsed[key])
  } catch {
    return undefined
  }
}

const writeCachedBareMsgStats = (
  conversationId: string,
  text: string,
  stats: BareTurnStats | undefined
): void => {
  if (
    !stats ||
    typeof window === "undefined" ||
    conversationId.trim().length === 0 ||
    text.trim().length === 0
  ) {
    return
  }
  try {
    const raw = window.localStorage.getItem(BARE_MSG_STATS_STORAGE_KEY)
    const parsed: Record<string, BareTurnStats> =
      raw && raw.trim().startsWith("{") ? (JSON.parse(raw) as Record<string, BareTurnStats>) : {}
    const key = bareMsgStatsCacheKey(conversationId, text)
    parsed[key] = stats
    const keys = Object.keys(parsed)
    if (keys.length > 200) {
      for (const oldKey of keys.slice(0, keys.length - 200)) {
        delete parsed[oldKey]
      }
    }
    window.localStorage.setItem(BARE_MSG_STATS_STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // Ignore localStorage quota errors.
  }
}

export const formatBareMessageMetricsText = (msg: BareMessage): string | undefined => {
  const stats = msg.stats
  const rawModel = stats?.model || msg.model
  const modelLabel = formatBareModelDisplayName(rawModel)
  const providerLabel =
    rawModel && isSubqModel(rawModel)
      ? "SubQ"
      : rawModel && isFireworksModel(rawModel)
        ? "Fireworks"
        : rawModel && isPsionicErgoModel(rawModel)
          ? "Psionic"
          : rawModel && isLocalPsionicModel(rawModel)
            ? "Psionic Local"
            : undefined

  if (!stats) return undefined

  // Reuse formatTurnInfoText from src/ui/ai/Message.ts; ensure tok/s uses exact measured rate
  // when available (e.g. (N-1)/decodeSec or server-measured decodeTokPerSec).
  const syntheticDecodeMs =
    stats.tokPerSec > 0 && stats.outputTokens > 0
      ? Math.max(1, Math.round((stats.outputTokens / stats.tokPerSec) * 1000))
      : stats.decodeMs
  const base = formatTurnInfoText({
    ...(providerLabel ? { providerLabel } : {}),
    ...(modelLabel ? { modelLabel } : {}),
    stats: {
      ttftMs: stats.ttftMs,
      decodeMs: syntheticDecodeMs,
      outputTokens: stats.outputTokens > 0 ? stats.outputTokens : stats.tokPerSec > 0 ? 1 : 0
    }
  })
  if (!base) return undefined
  if (stats.dsparkActive) {
    return `${base} · DSpark`
  }
  return base
}

const formatBareMessageMetricsTooltip = (msg: BareMessage): string | undefined => {
  const stats = msg.stats
  if (!stats) return undefined
  const parts: Array<string> = []
  if (stats.model) parts.push(`Model: ${stats.model}`)
  if (stats.tokPerSec > 0) parts.push(`Decode: ${stats.tokPerSec.toFixed(1)} tok/s`)
  if (stats.ttftMs > 0) parts.push(`TTFT: ${stats.ttftMs} ms`)
  if (stats.outputTokens > 0) parts.push(`Output: ${stats.outputTokens} tok`)
  if (stats.reasoningTokens && stats.reasoningTokens > 0) {
    parts.push(`Reasoning: ${stats.reasoningTokens} tok`)
  }
  if (stats.promptTokens && stats.promptTokens > 0) {
    parts.push(`Prompt: ${stats.promptTokens} tok`)
  }
  if (stats.cachedTokens && stats.cachedTokens > 0) {
    parts.push(`Cached: ${stats.cachedTokens} tok`)
  }
  if (stats.dsparkActive) {
    parts.push(
      stats.avgAccept !== undefined
        ? `DSpark avg accept: ${stats.avgAccept.toFixed(2)}`
        : "DSpark speculative decode"
    )
  }
  return parts.length > 0 ? parts.join(" · ") : undefined
}

const BareErgoEndpointStatus = Schema.Struct({
  url: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.NullOr(Schema.String),
  backend: Schema.NullOr(Schema.String),
  gpus: Schema.NullOr(Schema.Number),
  specK: Schema.NullOr(Schema.Number),
  maxCtx: Schema.NullOr(Schema.Number),
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  checkedAtMs: Schema.Number
})
type BareErgoEndpointStatus = typeof BareErgoEndpointStatus.Type

const parseErgoEndpointStatus = (raw: unknown): BareErgoEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["url"] !== "string" && typeof r["configured"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  return {
    url: asString(r["url"]).trim(),
    configured: asBool(r["configured"]),
    reachable: asBool(r["reachable"]),
    model: strOrNull(r["model"]),
    backend: strOrNull(r["backend"]),
    gpus: numOrNull(r["gpus"]),
    specK: numOrNull(r["specK"]),
    maxCtx: numOrNull(r["maxCtx"]),
    latencyMs: numOrNull(r["latencyMs"]),
    error: strOrNull(r["error"]),
    hasApiKey: asBool(r["hasApiKey"]),
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

const BareSubqEndpointStatus = Schema.Struct({
  baseUrl: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.String,
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  checkedAtMs: Schema.Number
})
type BareSubqEndpointStatus = typeof BareSubqEndpointStatus.Type

const parseSubqEndpointStatus = (raw: unknown): BareSubqEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["configured"] !== "boolean" && typeof r["baseUrl"] !== "string") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  return {
    baseUrl: asString(r["baseUrl"], "https://api.subq.ai/v1").trim() || "https://api.subq.ai/v1",
    configured: asBool(r["configured"]),
    reachable: asBool(r["reachable"]),
    model: asString(r["model"], "subq-savant-latest").trim() || "subq-savant-latest",
    latencyMs: numOrNull(r["latencyMs"]),
    error: strOrNull(r["error"]),
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

const BareFireworksEndpointStatus = Schema.Struct({
  baseUrl: Schema.String,
  configured: Schema.Boolean,
  reachable: Schema.Boolean,
  model: Schema.String,
  wireModel: Schema.String,
  maxCtx: Schema.Number,
  latencyMs: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  keySource: Schema.Literals(["desktop_secret", "env", "opencode_auth", "none"]),
  checkedAtMs: Schema.Number
})
type BareFireworksEndpointStatus = typeof BareFireworksEndpointStatus.Type

const parseFireworksEndpointStatus = (raw: unknown): BareFireworksEndpointStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r["configured"] !== "boolean" && typeof r["hasApiKey"] !== "boolean") return null
  const strOrNull = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null
  const rawSource = asString(r["keySource"]).trim()
  const keySource: BareFireworksEndpointStatus["keySource"] =
    rawSource === "desktop_secret" || rawSource === "env" || rawSource === "opencode_auth"
      ? rawSource
      : "none"
  return {
    baseUrl: asString(r["baseUrl"], "https://api.fireworks.ai/inference/v1").trim(),
    configured: asBool(r["configured"]),
    reachable: asBool(r["reachable"]),
    model: asString(r["model"], "deepseek-v4p1-flash-1017-ultrafast").trim(),
    wireModel: asString(r["wireModel"], FIREWORKS_DEEPSEEK_WIRE_MODEL).trim(),
    maxCtx: asNumber(r["maxCtx"], 1_048_576),
    latencyMs: numOrNull(r["latencyMs"]),
    error: strOrNull(r["error"]),
    hasApiKey: asBool(r["hasApiKey"]),
    keySource,
    checkedAtMs: asNumber(r["checkedAtMs"], 0)
  }
}

interface BareIdeBridgeApi {
  readonly platform?: string | undefined
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
}

const getBareIdeBridge = (): BareIdeBridgeApi | null => {
  if (typeof window === "undefined") return null
  const w = window as unknown as {
    readonly electron?: BareIdeBridgeApi | undefined
    readonly __oaIdeBridge?: BareIdeBridgeApi | undefined
  }
  const bridge = w.__oaIdeBridge ?? w.electron
  if (!bridge || typeof bridge.invokeIde !== "function") return null
  return bridge
}

const isElectronLocalModelHost = (): boolean => {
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

const BareLocalModelHardware = Schema.Struct({
  probed: Schema.Boolean,
  supported: Schema.Boolean,
  verdict: Schema.String,
  reason: Schema.String,
  backend: Schema.Literals(["metal", "cuda", "none"]),
  deviceName: Schema.String,
  unifiedMemory: Schema.Boolean,
  systemRamGB: Schema.Number,
  gpuVramTotalGB: Schema.Number,
  appleFamily: Schema.Number,
  smMajor: Schema.Number,
  smMinor: Schema.Number,
  recommendedCtx: Schema.Number,
  recommendedVariantId: Schema.String,
  freeDiskBytes: Schema.Number,
  binaryAvailable: Schema.Boolean,
  probeError: Schema.NullOr(Schema.String)
})
type BareLocalModelHardware = typeof BareLocalModelHardware.Type

const BareLocalModelVariant = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  shortLabel: Schema.String,
  quantization: Schema.String,
  fileName: Schema.String,
  expectedBytes: Schema.Number,
  minRamGB: Schema.Number,
  minVramGB: Schema.Number,
  isCustom: Schema.Boolean,
  baseVariantId: Schema.NullOr(Schema.String),
  requiresHFToken: Schema.Boolean,
  overlayKind: Schema.NullOr(Schema.Literals(["lora", "maple"])),
  state: Schema.Literals([
    "not_installed",
    "downloading",
    "paused",
    "verifying",
    "ready",
    "error"
  ]),
  installed: Schema.Boolean,
  supportedOnHardware: Schema.Boolean,
  hardwareReason: Schema.String,
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  verifyPct: Schema.Number,
  error: Schema.NullOr(Schema.String)
})
type BareLocalModelVariant = typeof BareLocalModelVariant.Type

const BareLocalModelDownload = Schema.Struct({
  active: Schema.Boolean,
  variantId: Schema.NullOr(Schema.String),
  phase: Schema.Literals(["idle", "downloading", "verifying", "paused"]),
  downloadedBytes: Schema.Number,
  totalBytes: Schema.Number,
  pct: Schema.Number,
  bytesPerSec: Schema.Number,
  etaSeconds: Schema.NullOr(Schema.Number),
  verifyPct: Schema.Number
})

const BareLocalModelDspark = Schema.Struct({
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  active: Schema.optional(Schema.Boolean),
  state: Schema.optional(
    Schema.Literals(["not_installed", "downloading", "paused", "verifying", "ready", "error"])
  ),
  fileName: Schema.String,
  expectedBytes: Schema.optional(Schema.Number),
  downloadedBytes: Schema.optional(Schema.Number),
  verifyPct: Schema.optional(Schema.Number),
  sha256: Schema.optional(Schema.String),
  description: Schema.String,
  error: Schema.optional(Schema.NullOr(Schema.String))
})

const BareLocalModelTelemetry = Schema.Struct({
  decodeTokPerSec: Schema.Number,
  promptTokens: Schema.Number,
  cachedTokens: Schema.Number,
  cacheHitRate: Schema.Number,
  completionTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  prefillMs: Schema.Number,
  decodeMs: Schema.Number,
  elapsedMs: Schema.Number,
  dsparkActive: Schema.Boolean,
  costUsd: Schema.Number,
  atMs: Schema.Number
})

const BareLocalModelServer = Schema.Struct({
  state: Schema.Literals(["idle", "starting", "ready", "failed"]),
  port: Schema.NullOr(Schema.Number),
  baseUrl: Schema.NullOr(Schema.String),
  engine: Schema.NullOr(Schema.String),
  ctx: Schema.NullOr(Schema.Number),
  modelId: Schema.NullOr(Schema.String),
  modelFile: Schema.NullOr(Schema.String),
  loraFile: Schema.String,
  dsparkActive: Schema.optional(Schema.Boolean),
  error: Schema.NullOr(Schema.String)
})

export const BareLocalModelSnapshot = Schema.Struct({
  hardware: BareLocalModelHardware,
  activeVariantId: Schema.String,
  selectedVariantId: Schema.String,
  contextTokens: Schema.Number,
  effectiveContextTokens: Schema.Number,
  reasoningEffort: Schema.Literals(["low", "medium", "high"]),
  prewarm: Schema.Boolean,
  variants: Schema.Array(BareLocalModelVariant),
  download: BareLocalModelDownload,
  verifyPct: Schema.Number,
  dspark: BareLocalModelDspark,
  server: BareLocalModelServer,
  telemetry: Schema.optional(Schema.NullOr(BareLocalModelTelemetry)),
  logPath: Schema.String,
  modelsRootDir: Schema.String,
  hfTokenConfigured: Schema.Boolean
})
export type BareLocalModelSnapshot = typeof BareLocalModelSnapshot.Type

const parseLocalModelSnapshot = (raw: unknown): BareLocalModelSnapshot | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const outer = raw as Record<string, unknown>
  const src =
    typeof outer["snapshot"] === "object" &&
    outer["snapshot"] !== null &&
    !Array.isArray(outer["snapshot"])
      ? (outer["snapshot"] as Record<string, unknown>)
      : outer
  if (
    typeof src["hardware"] !== "object" ||
    src["hardware"] === null ||
    !Array.isArray(src["variants"])
  ) {
    return null
  }
  const hw = src["hardware"] as Record<string, unknown>
  const rawBackend = String(hw["backend"] ?? "none")
  const backend: "metal" | "cuda" | "none" =
    rawBackend === "metal" || rawBackend === "cuda" ? rawBackend : "none"
  const variants: Array<BareLocalModelVariant> = src["variants"]
    .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
    .map((v) => {
      const rawState = String(v["state"] ?? "not_installed")
      const state: BareLocalModelVariant["state"] =
        rawState === "downloading" ||
        rawState === "paused" ||
        rawState === "verifying" ||
        rawState === "ready" ||
        rawState === "error"
          ? rawState
          : "not_installed"
      const rawOverlay = v["overlayKind"]
      const overlayKind: "lora" | "maple" | null =
        rawOverlay === "lora" || rawOverlay === "maple" ? rawOverlay : null
      return {
        id: String(v["id"] ?? ""),
        name: String(v["name"] ?? ""),
        shortLabel: String(v["shortLabel"] ?? v["name"] ?? ""),
        quantization: String(v["quantization"] ?? ""),
        fileName: String(v["fileName"] ?? ""),
        expectedBytes: Number(v["expectedBytes"] ?? 0) || 0,
        minRamGB: Number(v["minRamGB"] ?? 12) || 12,
        minVramGB: Number(v["minVramGB"] ?? 8) || 8,
        isCustom: v["isCustom"] === true,
        baseVariantId: typeof v["baseVariantId"] === "string" ? v["baseVariantId"] : null,
        requiresHFToken: v["requiresHFToken"] === true,
        overlayKind,
        state,
        installed: v["installed"] === true,
        supportedOnHardware: v["supportedOnHardware"] !== false,
        hardwareReason: String(v["hardwareReason"] ?? ""),
        downloadedBytes: Number(v["downloadedBytes"] ?? 0) || 0,
        totalBytes: Number(v["totalBytes"] ?? 0) || 0,
        verifyPct: Number(v["verifyPct"] ?? 0) || 0,
        error: typeof v["error"] === "string" && v["error"].length > 0 ? v["error"] : null
      }
    })
    .filter((v) => v.id.length > 0)

  const dl = (typeof src["download"] === "object" && src["download"] !== null
    ? src["download"]
    : {}) as Record<string, unknown>
  const rawPhase = String(dl["phase"] ?? "idle")
  const phase: "idle" | "downloading" | "verifying" | "paused" =
    rawPhase === "downloading" || rawPhase === "verifying" || rawPhase === "paused"
      ? rawPhase
      : "idle"

  const dspark = (typeof src["dspark"] === "object" && src["dspark"] !== null
    ? src["dspark"]
    : {}) as Record<string, unknown>
  const srv = (typeof src["server"] === "object" && src["server"] !== null
    ? src["server"]
    : {}) as Record<string, unknown>
  const rawSrvState = String(srv["state"] ?? "idle")
  const srvState: "idle" | "starting" | "ready" | "failed" =
    rawSrvState === "starting" || rawSrvState === "ready" || rawSrvState === "failed"
      ? rawSrvState
      : "idle"
  const rawEffort = String(src["reasoningEffort"] ?? "medium")
  const reasoningEffort: "low" | "medium" | "high" =
    rawEffort === "low" || rawEffort === "high" ? rawEffort : "medium"
  const rawDsparkState = String(dspark["state"] ?? (dspark["installed"] === true ? "ready" : "not_installed"))
  const dsparkState: BareLocalModelVariant["state"] =
    rawDsparkState === "downloading" ||
    rawDsparkState === "paused" ||
    rawDsparkState === "verifying" ||
    rawDsparkState === "ready" ||
    rawDsparkState === "error"
      ? rawDsparkState
      : "not_installed"
  const rawTel =
    typeof src["telemetry"] === "object" && src["telemetry"] !== null && !Array.isArray(src["telemetry"])
      ? (src["telemetry"] as Record<string, unknown>)
      : null
  const telemetry =
    rawTel !== null && typeof rawTel["decodeTokPerSec"] === "number"
      ? {
          decodeTokPerSec: Number(rawTel["decodeTokPerSec"]) || 0,
          promptTokens: Number(rawTel["promptTokens"] ?? 0) || 0,
          cachedTokens: Number(rawTel["cachedTokens"] ?? 0) || 0,
          cacheHitRate: Math.max(0, Math.min(1, Number(rawTel["cacheHitRate"] ?? 0) || 0)),
          completionTokens: Number(rawTel["completionTokens"] ?? 0) || 0,
          reasoningTokens: Number(rawTel["reasoningTokens"] ?? 0) || 0,
          prefillMs: Number(rawTel["prefillMs"] ?? 0) || 0,
          decodeMs: Number(rawTel["decodeMs"] ?? 0) || 0,
          elapsedMs: Number(rawTel["elapsedMs"] ?? 0) || 0,
          dsparkActive: rawTel["dsparkActive"] === true,
          costUsd: 0,
          atMs: Number(rawTel["atMs"] ?? 0) || 0
        }
      : null

  return {
    hardware: {
      probed: hw["probed"] !== false,
      supported: hw["supported"] === true || hw["ok"] === true,
      verdict: String(hw["verdict"] ?? "LM_HW_NO_GPU"),
      reason: String(hw["reason"] ?? ""),
      backend,
      deviceName: String(hw["deviceName"] ?? ""),
      unifiedMemory: hw["unifiedMemory"] === true,
      systemRamGB: Number(hw["systemRamGB"] ?? 0) || 0,
      gpuVramTotalGB: Number(hw["gpuVramTotalGB"] ?? 0) || 0,
      appleFamily: Number(hw["appleFamily"] ?? 0) || 0,
      smMajor: Number(hw["smMajor"] ?? 0) || 0,
      smMinor: Number(hw["smMinor"] ?? 0) || 0,
      recommendedCtx: Number(hw["recommendedCtx"] ?? 32768) || 32768,
      recommendedVariantId: String(hw["recommendedVariantId"] ?? variants[0]?.id ?? "inkling-2-mini"),
      freeDiskBytes: Number(hw["freeDiskBytes"] ?? 0) || 0,
      binaryAvailable: hw["binaryAvailable"] !== false,
      probeError:
        typeof hw["probeError"] === "string" && hw["probeError"].length > 0
          ? hw["probeError"]
          : null
    },
    activeVariantId: String(src["activeVariantId"] ?? variants[0]?.id ?? "inkling-2-mini"),
    selectedVariantId: String(src["selectedVariantId"] ?? ""),
    contextTokens: Number(src["contextTokens"] ?? 0) || 0,
    effectiveContextTokens: Number(src["effectiveContextTokens"] ?? 32768) || 32768,
    reasoningEffort,
    prewarm: src["prewarm"] !== false,
    variants,
    download: {
      active: dl["active"] === true,
      variantId: typeof dl["variantId"] === "string" ? dl["variantId"] : null,
      phase,
      downloadedBytes: Number(dl["downloadedBytes"] ?? 0) || 0,
      totalBytes: Number(dl["totalBytes"] ?? 0) || 0,
      pct: Math.max(0, Math.min(100, Number(dl["pct"] ?? 0) || 0)),
      bytesPerSec: Number(dl["bytesPerSec"] ?? 0) || 0,
      etaSeconds:
        typeof dl["etaSeconds"] === "number" && Number.isFinite(dl["etaSeconds"])
          ? Math.max(0, Math.round(dl["etaSeconds"]))
          : null,
      verifyPct: Math.max(0, Math.min(100, Number(dl["verifyPct"] ?? 0) || 0))
    },
    verifyPct: Math.max(0, Math.min(100, Number(src["verifyPct"] ?? dl["verifyPct"] ?? 0) || 0)),
    dspark: {
      enabled: dspark["enabled"] !== false,
      installed: dspark["installed"] === true,
      active: dspark["active"] === true,
      state: dsparkState,
      fileName: String(dspark["fileName"] ?? "mtp.safetensors"),
      expectedBytes: Number(dspark["expectedBytes"] ?? 635_801_416) || 635_801_416,
      downloadedBytes: Number(dspark["downloadedBytes"] ?? 0) || 0,
      verifyPct: Math.max(0, Math.min(100, Number(dspark["verifyPct"] ?? 0) || 0)),
      sha256: String(dspark["sha256"] ?? ""),
      description: String(
        dspark["description"] ?? "Optional DSpark MTP speculative draft head for Inkling 2 Mini"
      ),
      error: typeof dspark["error"] === "string" && dspark["error"].length > 0 ? dspark["error"] : null
    },
    server: {
      state: srvState,
      port: typeof srv["port"] === "number" && Number.isFinite(srv["port"]) ? srv["port"] : null,
      baseUrl: typeof srv["baseUrl"] === "string" ? srv["baseUrl"] : null,
      engine: typeof srv["engine"] === "string" ? srv["engine"] : null,
      ctx: typeof srv["ctx"] === "number" && Number.isFinite(srv["ctx"]) ? srv["ctx"] : null,
      modelId: typeof srv["modelId"] === "string" ? srv["modelId"] : null,
      modelFile: typeof srv["modelFile"] === "string" ? srv["modelFile"] : null,
      loraFile: String(srv["loraFile"] ?? ""),
      dsparkActive: srv["dsparkActive"] === true,
      error: typeof srv["error"] === "string" && srv["error"].length > 0 ? srv["error"] : null
    },
    telemetry,
    logPath: String(src["logPath"] ?? ""),
    modelsRootDir: String(src["modelsRootDir"] ?? ""),
    hfTokenConfigured: src["hfTokenConfigured"] === true
  }
}

const formatLocalBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`
  return `${Math.round(bytes)} B`
}

const formatLocalSpeed = (bytesPerSec: number): string => {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0 MB/s"
  if (bytesPerSec >= 1_000_000) return `${(bytesPerSec / 1_000_000).toFixed(1)} MB/s`
  return `${Math.round(bytesPerSec / 1_000)} KB/s`
}

const formatLocalEta = (etaSeconds: number | null): string => {
  if (etaSeconds === null || !Number.isFinite(etaSeconds) || etaSeconds <= 0) return ""
  const total = Math.ceil(etaSeconds)
  const hours = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

const formatLocalHardwareSummary = (hw: BareLocalModelHardware): string => {
  if (hw.backend === "metal") {
    const dev = hw.deviceName || "Apple Silicon"
    const mem = hw.systemRamGB > 0 ? `${hw.systemRamGB} GB unified` : "Unified memory"
    return `${dev} · ${mem} · Psionic Metal`
  }
  if (hw.backend === "cuda") {
    const dev = hw.deviceName || "NVIDIA GPU"
    const vram = hw.gpuVramTotalGB > 0 ? `${hw.gpuVramTotalGB} GB VRAM` : "CUDA GPU"
    return `${dev} · ${vram} · Psionic CUDA`
  }
  return hw.reason || "No supported local GPU detected."
}

const formatServerEngineLabel = (engine: string | null, backend: string): string => {
  if (engine === "psionic-metal" || backend === "metal") return "Psionic Metal"
  if (engine === "psionic-cuda" || backend === "cuda") return "Psionic CUDA"
  return "Psionic"
}

const formatContextK = (ctx: number | null): string => {
  if (!ctx || !Number.isFinite(ctx) || ctx <= 0) return ""
  return `${Math.round(ctx / 1024)}K ctx`
}

const BareModelOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextLimit: Schema.optional(Schema.Number),
  outputLimit: Schema.optional(Schema.Number),
  local: Schema.optional(Schema.Boolean),
  ready: Schema.optional(Schema.Boolean)
})
type BareModelOption = typeof BareModelOption.Type

const DEFAULT_BARE_MODELS: ReadonlyArray<BareModelOption> = [
  { id: "google/gemini-4-neon", name: "Gemini 4 Neon", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-carbon", name: "Gemini 4 Carbon", contextLimit: 1_000_000, outputLimit: 65_536 },
  { id: "google/gemini-4-hydrogen", name: "Gemini 4 Hydrogen", contextLimit: 1_000_000, outputLimit: 65_536 }
]

const syncAvailableModelsWithLocalSnapshot = (
  models: ReadonlyArray<BareModelOption>,
  lm: BareLocalModelSnapshot | null,
  ergoStatus?: BareErgoEndpointStatus | null,
  subqStatus?: BareSubqEndpointStatus | null,
  fireworksStatus?: BareFireworksEndpointStatus | null
): Array<BareModelOption> => {
  const base = models.length > 0 ? [...models] : [...DEFAULT_BARE_MODELS]
  if (fireworksStatus !== undefined && fireworksStatus !== null) {
    const fwCtx =
      fireworksStatus.maxCtx && fireworksStatus.maxCtx >= 4096
        ? fireworksStatus.maxCtx
        : 1_048_576
    const fwEntry: BareModelOption = {
      id: FIREWORKS_DEEPSEEK_MODEL_ID,
      name: "DeepSeek V4.1 Flash Ultra-fast (Fireworks)",
      contextLimit: fwCtx,
      outputLimit: 16_000,
      local: false,
      ready: Boolean(
        fireworksStatus.reachable ||
          (fireworksStatus.hasApiKey && fireworksStatus.checkedAtMs === 0)
      )
    }
    const existingFwIdx = base.findIndex((m) => isFireworksModel(m.id))
    if (existingFwIdx >= 0) {
      base[existingFwIdx] = { ...base[existingFwIdx]!, ...fwEntry }
    } else {
      base.push(fwEntry)
    }
  }
  if (lm !== null) {
    const activeVariant = lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
    const ready = Boolean(
      lm.hardware.supported && activeVariant && activeVariant.installed && activeVariant.supportedOnHardware
    )
    const ctx = Math.max(4096, lm.effectiveContextTokens || 32768)
    const out = Math.min(8192, Math.floor(ctx / 4))
    const localEntry: BareModelOption = {
      id: "psionic/inkling-2-mini",
      name: "Inkling 2 Mini (Local · $0)",
      contextLimit: ctx,
      outputLimit: out,
      local: true,
      ready
    }
    const existingIdx = base.findIndex((m) => isLocalPsionicModel(m.id))
    if (existingIdx >= 0) {
      base[existingIdx] = { ...base[existingIdx]!, ...localEntry }
    } else {
      base.push(localEntry)
    }
  }
  if (ergoStatus !== undefined && ergoStatus !== null) {
    const ergoCtx = ergoStatus.maxCtx && ergoStatus.maxCtx >= 4096 ? ergoStatus.maxCtx : 131_072
    const ergoEntry: BareModelOption = {
      id: ERGO_MODEL_ID,
      name: "Amazon Ergo 1.1T (Psionic)",
      contextLimit: ergoCtx,
      outputLimit: Math.min(16_384, Math.floor(ergoCtx / 2)),
      local: false,
      ready: ergoStatus.reachable
    }
    const existingErgoIdx = base.findIndex((m) => isPsionicErgoModel(m.id))
    if (existingErgoIdx >= 0) {
      base[existingErgoIdx] = { ...base[existingErgoIdx]!, ...ergoEntry }
    } else {
      base.push(ergoEntry)
    }
  }
  if (subqStatus !== undefined && subqStatus !== null) {
    const subqEntry: BareModelOption = {
      id: SUBQ_MODEL_ID,
      name: "SubQ Savant",
      contextLimit: 4_000_000,
      outputLimit: 128_000,
      local: false,
      ready: subqStatus.configured
    }
    const existingSubqIdx = base.findIndex((m) => isSubqModel(m.id))
    if (existingSubqIdx >= 0) {
      base[existingSubqIdx] = { ...base[existingSubqIdx]!, ...subqEntry }
    } else {
      base.push(subqEntry)
    }
  }
  return base
}

const buildBareModelPickerOptions = (model: BareModel): Array<ModelPickerOption> => {
  const source = syncAvailableModelsWithLocalSnapshot(
    model.availableModels.length > 0 ? model.availableModels : DEFAULT_BARE_MODELS,
    model.localModel,
    model.ergoStatus,
    model.subqStatus,
    model.fireworksStatus
  )
  const lm = model.localModel
  const ergo = model.ergoStatus
  const subq = model.subqStatus
  const fw = model.fireworksStatus
  const activeVariant = lm
    ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null
    : null

  return source.map((m): ModelPickerOption => {
    if (isSubqModel(m.id)) {
      const configured = Boolean(subq?.configured ?? m.ready)
      const reachable = Boolean(subq?.reachable)
      const statusBadge = reachable
        ? "Connected"
        : configured
          ? "API Key Set"
          : "Add API Key"
      const statusTone: ModelPickerOption["statusTone"] = reachable
        ? "success"
        : configured
          ? "info"
          : "warning"
      return {
        id: m.id,
        name: m.name || "SubQ Savant",
        providerId: "subq",
        providerName: "SubQ",
        contextLimit: m.contextLimit ?? 4_000_000,
        outputLimit: m.outputLimit ?? 128_000,
        local: false,
        ready: configured,
        supported: true,
        costBadge: "BYOK",
        statusBadge,
        statusTone,
        detailNote: "4M context · SubQ API (BYOK)",
        supportsImages: true,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: ["subq", "savant", "4m", "byok", "openai-compatible"]
      }
    }
    if (isFireworksModel(m.id)) {
      const reachable = Boolean(fw?.reachable ?? m.ready)
      const configured = Boolean(fw?.hasApiKey || fw?.configured)
      const statusBadge = reachable
        ? "Connected"
        : configured
          ? fw?.error
            ? "Auth error"
            : "Checking"
          : "Add API key"
      const statusTone: ModelPickerOption["statusTone"] = reachable
        ? "success"
        : configured
          ? "warning"
          : "info"
      const detailParts = ["DeepSeek V4.1 Flash Ultra-fast"]
      if (configured) detailParts.push("Fireworks API · BYOK")
      else detailParts.push("Add Fireworks API key in Settings")
      return {
        id: m.id,
        name: m.name,
        providerId: "fireworks",
        providerName: "Fireworks AI",
        contextLimit: m.contextLimit ?? fw?.maxCtx ?? 1_048_576,
        outputLimit: m.outputLimit ?? 16_000,
        local: false,
        ready: reachable,
        supported: true,
        costBadge: "BYOK",
        statusBadge,
        statusTone,
        detailNote: detailParts.join(" · "),
        supportsImages: true,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: [
          "fireworks",
          "deepseek",
          "v4.1",
          "v4p1",
          "flash",
          "1017",
          "ultrafast",
          "ultra-fast",
          "byok",
          "fast"
        ]
      }
    }
    if (isPsionicErgoModel(m.id)) {
      const reachable = Boolean(ergo?.reachable ?? m.ready)
      const configured = Boolean(ergo?.configured)
      const gpusLabel = ergo?.gpus ? `${ergo.gpus}× GPU` : "Psionic"
      const statusBadge = reachable
        ? `Connected · ${gpusLabel}`
        : configured
          ? "Offline"
          : "Configure URL"
      const statusTone: ModelPickerOption["statusTone"] = reachable
        ? "success"
        : configured
          ? "warning"
          : "info"
      const detailParts = ["1.1T MoE · DSpark"]
      if (ergo?.url) detailParts.push(ergo.url)
      else detailParts.push("Connect Psionic Ergo server in Settings")
      return {
        id: m.id,
        name: m.name,
        providerId: "psionic",
        providerName: "Psionic · Ergo 1.1T",
        contextLimit: m.contextLimit ?? ergo?.maxCtx ?? 131_072,
        outputLimit: m.outputLimit ?? 16_384,
        local: false,
        ready: reachable,
        supported: true,
        costBadge: "$0",
        statusBadge,
        statusTone,
        detailNote: detailParts.join(" · "),
        supportsImages: false,
        supportsTools: true,
        supportsReasoning: true,
        searchTokens: ["ergo", "amazon", "1.1t", "psionic", "dspark", "moe", "a100", "tpu"]
      }
    }

    const isLocal = m.local === true || isLocalPsionicModel(m.id)
    if (!isLocal) {
      return {
        id: m.id,
        name: m.name,
        providerId: "google",
        providerName: "OpenAgents Cloud",
        contextLimit: m.contextLimit ?? 1_000_000,
        outputLimit: m.outputLimit ?? 65_536,
        local: false,
        ready: true,
        supported: true,
        supportsImages: true,
        supportsTools: true,
        supportsReasoning: true,
        detailNote: "OpenAgents Cloud · USD credits"
      }
    }

    const hwSupported = lm ? lm.hardware.supported : true
    const dl = lm?.download ?? null
    const isDownloading = dl?.phase === "downloading"
    const isVerifying = dl?.phase === "verifying"
    const isPaused = dl?.phase === "paused"
    const isRunning = lm?.server.state === "ready"
    const isStarting = lm?.server.state === "starting"
    const installed = Boolean(activeVariant?.installed ?? m.ready)

    let statusBadge: string | undefined
    let statusTone: ModelPickerOption["statusTone"] = "neutral"
    if (lm && !hwSupported) {
      statusBadge = "Unsupported"
      statusTone = "warning"
    } else if (isDownloading && dl) {
      statusBadge = `Downloading ${Math.round(dl.pct)}%`
      statusTone = "info"
    } else if (isVerifying && dl) {
      statusBadge = `Verifying ${Math.round(dl.verifyPct)}%`
      statusTone = "info"
    } else if (isPaused) {
      statusBadge = "Paused"
      statusTone = "warning"
    } else if (isStarting) {
      statusBadge = "Starting…"
      statusTone = "info"
    } else if (isRunning) {
      statusBadge = "Running"
      statusTone = "success"
    } else if (installed) {
      statusBadge = "Ready"
      statusTone = "success"
    } else if (lm !== null) {
      statusBadge = "Download"
      statusTone = "info"
    }

    const variantDetail = activeVariant
      ? `${activeVariant.name}${activeVariant.expectedBytes > 0 ? ` (${formatLocalBytes(activeVariant.expectedBytes)})` : ""}`
      : "Local weights"
    const hardwareSummary = lm && lm.hardware.probed ? formatLocalHardwareSummary(lm.hardware) : undefined

    return {
      id: m.id,
      name: m.name,
      providerId: "psionic",
      providerName: "Local · Psionic",
      contextLimit: m.contextLimit ?? lm?.effectiveContextTokens ?? 32_768,
      outputLimit: m.outputLimit ?? 8_192,
      local: true,
      ready: installed && hwSupported,
      supported: hwSupported,
      costBadge: "$0",
      ...(statusBadge !== undefined ? { statusBadge, statusTone } : {}),
      ...(hardwareSummary !== undefined ? { hardwareSummary } : {}),
      detailNote: `${variantDetail} · Text-only`,
      supportsImages: false,
      supportsTools: true,
      supportsReasoning: true,
      searchTokens: [
        "inkling",
        "psionic",
        "local",
        "offline",
        "free",
        "$0",
        ...(activeVariant ? [activeVariant.id, activeVariant.name] : [])
      ]
    }
  })
}

export const BareMsg = UiSchema.TaggedEnum({
  LoginEmailChanged: { value: Schema.String },
  LoginCodeChanged: { value: Schema.String },
  LoginSubmittedEmail: {},
  LoginClickedResend: {},
  LoginMagicStartSettled: { result: BareAuthRpcAck },
  LoginSubmittedCode: {},
  LoginClickedChangeEmail: {},
  LoginClickedOAuth: { provider: BareOAuthProvider },
  LoginClickedUseLocally: {},
  LoginAuthSettled: { result: BareAuthRpcAck },
  RequestedSignInFromLocalOnly: {},
  CreditsStatusLoaded: {
    credits: Schema.NullOr(BareCreditsSnapshot),
    autoClaim: Schema.Boolean
  },
  CreditsLiveSynced: {
    accountId: Schema.String,
    credits: BareLiveCreditsPayload
  },
  GitHubStatusLiveSynced: {
    accountId: Schema.String,
    connected: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    needsReauth: Schema.Boolean
  },
  AccountProfileLiveSynced: {
    accountId: Schema.String,
    email: Schema.NullOr(Schema.String),
    displayName: Schema.NullOr(Schema.String)
  },
  TpTeamsLiveSynced: {
    accountId: Schema.String,
    teams: Schema.Array(BareTeamItem),
    pendingInvitations: Schema.Array(BareTeamInvitationItem)
  },
  TpTeamDetailsLiveSynced: {
    accountId: Schema.String,
    details: BareTeamDetails
  },
  TpProjectsLiveSynced: {
    accountId: Schema.String,
    teamId: Schema.NullOr(Schema.String),
    projects: Schema.Array(BareProjectItem)
  },
  TpCachedReposLiveSynced: {
    accountId: Schema.String,
    cachedRepos: Schema.Array(Schema.String)
  },
  TpProjectWorkspaceLiveSynced: {
    accountId: Schema.String,
    projectId: Schema.String,
    workspace: BareProjectWorkspaceData
  },
  CreditsClickedConnectGitHub: {},
  CreditsGitHubConnectSettled: {
    ok: Schema.Boolean,
    message: Schema.NullOr(Schema.String)
  },
  CreditsClickedClaim: {},
  CreditsClaimSettled: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    credits: Schema.NullOr(BareCreditsSnapshot)
  },
  CreditsClickedRefresh: {},
  CreditsClickedSkip: {},
  CreditsClickedOpenClaim: {},
  ConvexHydrated: { result: BareConvexHydrateResult },
  ConversationsSynced: {
    accountId: Schema.String,
    conversations: Schema.Array(BareConversationItem)
  },
  ConversationSynced: { snapshot: BareConversationSyncPayload },
  SelectedConversation: { id: Schema.String },
  ConversationLoaded: { result: BareConversationLoadResult },
  StartedNewConversation: {},
  ToggledSidebar: {},
  ClosedSidebar: {},
  ToggledRecentGroup: {},
  ClickedLoadMoreConversations: {},
  DraftChanged: { value: Schema.String },
  AddedImageFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ProcessedImages: {
    gen: Schema.Number,
    attachments: Schema.Array(ImageAttachment),
    error: Schema.NullOr(Schema.String)
  },
  RemovedAttachment: { id: Schema.String },
  DismissedAttachmentError: {},
  DraggingImagesChanged: { dragging: Schema.Boolean },
  Submit: {},
  SubmitAck: { accepted: Schema.Boolean, conversationId: Schema.optional(Schema.String) },
  Interrupt: {},
  WorkerEvent: { event: BareWorkerEvent, at: Schema.Number },
  IdleFlushElapsed: { gen: Schema.Number, at: Schema.Number },
  FadeSettled: { messageId: Schema.String },
  RequestedPickCwd: {},
  SelectedCwd: { path: Schema.String },
  RequestedCheckForUpdate: {},
  RequestedApplyUpdate: {},
  RequestedOpenSettings: {},
  RequestedOpenLocalModelsSettings: {},
  ToggledSettings: {},
  ClosedSettings: {},
  OpenedModelPicker: {},
  ClosedModelPicker: {},
  ToggledFavoriteModel: { modelId: Schema.String },
  ModelPickerRequestedDownloadLocal: {},
  SettingsSelectedModel: { model: Schema.String },
  SettingsToggledApprovals: { enabled: Schema.Boolean },
  SettingsSelectedColorTheme: { themeId: UiColorThemeId },
  SettingsHoveredColorTheme: { themeId: Schema.NullOr(UiColorThemeId) },
  SettingsToggledPinPreviewColorTheme: { themeId: UiColorThemeId },
  SettingsClearedColorThemePreview: {},
  IdePreferencesSynced: {
    selectedModel: Schema.String,
    interactiveApprovals: Schema.Boolean,
    models: Schema.Array(BareModelOption)
  },
  ErgoStatusReceived: {
    status: BareErgoEndpointStatus,
    models: Schema.optional(Schema.Array(BareModelOption))
  },
  ErgoUrlDraftChanged: { value: Schema.String },
  ErgoApiKeyDraftChanged: { value: Schema.String },
  ErgoClickedSaveAndTest: {},
  ErgoClickedTest: {},
  ErgoActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareErgoEndpointStatus),
    models: Schema.optional(Schema.Array(BareModelOption)),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenErgoSettings: {},
  SubqStatusReceived: {
    status: BareSubqEndpointStatus,
    models: Schema.optional(Schema.Array(BareModelOption))
  },
  SubqApiKeyDraftChanged: { value: Schema.String },
  SubqClickedSaveAndTest: {},
  SubqClickedClearKey: {},
  SubqClickedTest: {},
  SubqActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareSubqEndpointStatus),
    models: Schema.optional(Schema.Array(BareModelOption)),
    error: Schema.NullOr(Schema.String),
    clearDraft: Schema.optional(Schema.Boolean)
  },
  RequestedOpenSubqSettings: {},
  FireworksStatusReceived: {
    status: BareFireworksEndpointStatus,
    models: Schema.optional(Schema.Array(BareModelOption))
  },
  FireworksApiKeyDraftChanged: { value: Schema.String },
  FireworksClickedSaveAndTest: {},
  FireworksClickedTest: {},
  FireworksClickedClearApiKey: {},
  FireworksActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareFireworksEndpointStatus),
    models: Schema.optional(Schema.Array(BareModelOption)),
    clearDraft: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenFireworksSettings: {},
  RequestedLogout: {},
  InsertedMentionText: { text: Schema.String },

  // Teams & Projects navigation and CRUD
  TpOpenedTeams: {},
  TpOpenedProjects: {},
  TpOpenedProject: { projectId: Schema.String },
  TpBackToChat: {},

  // Cloud Voice (Sarah · Sulafat via @openagentsinc/voice)
  ToggledVoiceView: {},
  VoiceSnapshotReceived: {
    status: VoiceConnectionStatus,
    activity: VoiceActivityState,
    model: Schema.String,
    voiceName: Schema.String,
    thinkingLevel: VoiceThinkingLevel,
    muted: Schema.Boolean,
    micActive: Schema.Boolean,
    micNotice: Schema.NullOr(Schema.String),
    inputLevel: Schema.Number,
    outputLevel: Schema.Number,
    ttfaMs: Schema.NullOr(Schema.Number),
    connectedAtMs: Schema.NullOr(Schema.Number),
    error: Schema.NullOr(Schema.String),
    transcripts: Schema.Array(VoiceTranscriptEntry),
    actions: Schema.Array(VoiceActionRecord),
    voiceConversationId: Schema.NullOr(Schema.String),
    savedTurnCount: Schema.Number
  },
  VoiceConfigLoaded: {
    configured: Schema.Boolean,
    source: VoiceKeySource,
    model: Schema.String,
    voiceName: Schema.String,
    micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"])
  },
  VoiceConnectRequested: {},
  VoiceConnectSettled: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    configured: Schema.Boolean,
    source: VoiceKeySource,
    micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"])
  },
  VoiceDisconnectRequested: {},
  VoiceDisconnectSettled: {},
  VoiceToggledMute: {},
  VoiceInterrupted: {},
  VoicePresetSelected: { voiceName: Schema.String },
  VoiceThinkingLevelSelected: { thinkingLevel: VoiceThinkingLevel },
  VoicePromptDraftChanged: { value: Schema.String },
  VoicePromptSent: {},
  VoiceQuickPromptSent: { text: Schema.String },
  VoiceKeyPanelToggled: {},
  VoiceApiKeyDraftChanged: { value: Schema.String },
  VoiceApiKeySaveRequested: {},
  VoiceApiKeyClearRequested: {},
  VoiceKeyActionSettled: {
    configured: Schema.Boolean,
    source: VoiceKeySource,
    micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"]),
    autoConnect: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  VoiceOpenTargetRequested: {
    view: Schema.NullOr(Schema.String),
    projectId: Schema.NullOr(Schema.String),
    conversationId: Schema.NullOr(Schema.String)
  },
  VoiceStartedCodingChat: {
    conversationId: Schema.String,
    turnId: Schema.String,
    prompt: Schema.String,
    openOnScreen: Schema.Boolean
  },
  TpToggledProjectsGroup: {},
  TpPickedTeamContext: { value: Schema.String },
  TpRefreshedAll: {},
  TpWorkspaceDataLoaded: {
    teams: Schema.Array(BareTeamItem),
    pendingInvitations: Schema.Array(BareTeamInvitationItem),
    projects: Schema.Array(BareProjectItem),
    cachedRepos: Schema.Array(Schema.String),
    activeTeamId: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  TpTeamsTabSelected: { tab: Schema.Literals(["teams", "members", "invitations"]) },
  TpInspectedTeam: { teamId: Schema.String },
  TpTeamDetailsLoaded: {
    details: Schema.NullOr(BareTeamDetails),
    error: Schema.NullOr(Schema.String)
  },
  TpStartedCreateTeam: {},
  TpStartedEditTeam: { teamId: Schema.String },
  TpCancelledTeamForm: {},
  TpTeamDraftChanged: {
    field: Schema.Literals(["name", "description", "plan"]),
    value: Schema.String
  },
  TpSubmittedTeamForm: {},
  TpArchivedTeam: { teamId: Schema.String },
  TpInviteFieldChanged: {
    field: Schema.Literals(["email", "role"]),
    value: Schema.String
  },
  TpSentTeamInvite: {},
  TpChangedMemberRole: { memberAccountId: Schema.String, role: Schema.String },
  TpRemovedMember: { memberAccountId: Schema.String },
  TpAcceptedInvite: { inviteId: Schema.String },
  TpRevokedInvite: { inviteId: Schema.String },
  TpTeamMutationSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    selectTeamId: Schema.optional(Schema.NullOr(Schema.String)),
    reloadTeamId: Schema.optional(Schema.String)
  },
  TpProjectSearchChanged: { value: Schema.String },
  TpToggledShowArchived: { checked: Schema.Boolean },
  TpStartedNewProject: {},
  TpStartedEditProject: { projectId: Schema.String },
  TpCancelledProjectForm: {},
  TpProjectDraftChanged: {
    field: Schema.Literals([
      "name",
      "goal",
      "description",
      "instructions",
      "repoInput",
      "visibility"
    ]),
    value: Schema.String
  },
  TpProjectPinnedToggled: { checked: Schema.Boolean },
  TpProjectRepoAdded: { slug: Schema.optional(Schema.String) },
  TpProjectRepoRemoved: { slug: Schema.String },
  TpSavedProject: {},
  TpToggledArchiveProject: { projectId: Schema.String, archived: Schema.Boolean },
  TpDeletedProject: { projectId: Schema.String },
  TpProjectMutationSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    openProjectId: Schema.optional(Schema.String),
    closedProject: Schema.optional(Schema.Boolean)
  },
  TpWorkspaceTabSelected: { tab: Schema.Literals(["coordinator", "threads", "settings"]) },
  TpRefreshedProjectWorkspace: {},
  TpProjectWorkspaceLoaded: {
    workspace: Schema.NullOr(BareProjectWorkspaceData),
    error: Schema.NullOr(Schema.String)
  },
  TpCoordinatorDraftChanged: { value: Schema.String },
  TpSentCoordinatorMessage: {},
  TpCoordinatorMessageSettled: {
    ok: Schema.Boolean,
    summary: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    openConversationId: Schema.optional(Schema.String)
  },
  TpThreadDraftChanged: {
    field: Schema.Literals(["title", "prompt"]),
    value: Schema.String
  },
  TpSpawnedProjectThread: {},
  TpSpawnedThreadSettled: {
    ok: Schema.Boolean,
    conversationId: Schema.optional(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  OpenedSubagent: { id: Schema.String },
  ClosedSubagentPane: {},
  ToggledSubagentPane: {},
  ToggledSubagentsStrip: {},
  SubagentDetailLoaded: { subagent: Schema.NullOr(BareSubagentState) },
  RequestedStopSubagent: { id: Schema.String },
  StopSubagentSettled: { id: Schema.String, ok: Schema.Boolean },
  SubagentDraftChanged: { value: Schema.String },
  SubmittedSubagentMessage: {},
  SubagentMessageSettled: { id: Schema.String, ok: Schema.Boolean },
  SubagentClockTick: { now: Schema.Number },

  // Background jobs (shell, image, video, codemode)
  OpenedJob: { id: Schema.String },
  ClosedJobPane: {},
  ToggledJobPane: {},
  ToggledJobsStrip: {},
  RefreshedJobDetail: { id: Schema.String },
  JobDetailLoaded: {
    job: Schema.NullOr(BareBackgroundJobState),
    requestedId: Schema.String
  },
  RequestedStopJob: { id: Schema.String },
  StopJobSettled: { id: Schema.String, ok: Schema.Boolean },
  JobPollTick: { jobId: Schema.String },

  // Electron-only Psionic Local Models management
  LocalModelSnapshotReceived: { snapshot: BareLocalModelSnapshot },
  LocalModelActionSettled: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(BareLocalModelSnapshot),
    error: Schema.NullOr(Schema.String),
    clearHfDraft: Schema.optional(Schema.Boolean)
  },
  LocalModelSelectedVariant: { variantId: Schema.String },
  LocalModelClickedDownload: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedPause: {},
  LocalModelClickedResume: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedCancel: {},
  LocalModelClickedVerify: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedDelete: { variantId: Schema.String },
  LocalModelClickedImportGguf: {},
  LocalModelClickedServerStart: {},
  LocalModelClickedServerStop: {},
  LocalModelClickedServerRestart: {},
  LocalModelClickedRevealDir: {},
  LocalModelClickedOpenLog: {},
  LocalModelToggledAdvanced: {},
  LocalModelSelectedContext: { value: Schema.String },
  LocalModelSelectedReasoningEffort: { value: Schema.String },
  LocalModelToggledPrewarm: { enabled: Schema.Boolean },
  LocalModelToggledDspark: { enabled: Schema.Boolean },
  LocalModelClickedInstallDspark: {},
  LocalModelClickedRemoveDspark: {},
  LocalModelHfTokenDraftChanged: { value: Schema.String },
  LocalModelClickedSaveHfToken: {},
  LocalModelClickedClearHfToken: {},
  LocalModelDismissedError: {},

  // Unified right split pane
  SwitchedRightPaneMode: { mode: Schema.Literals(["subagent", "jobs"]) },
  ToggledRightPaneExpanded: {},
  RightPaneResized: { widthPx: Schema.Number, commit: Schema.Boolean }
})
export type BareMsg = typeof BareMsg.Type

const extractKnownSubagentIdsFromMessages = (
  messages: ReadonlyArray<{
    readonly text: string
    readonly activity: ReadonlyArray<ActivityItem>
  }>
): ReadonlyArray<string> => {
  const ids: Array<string> = []
  const seen = new Set<string>()
  const add = (raw: string) => {
    const clean = raw.trim()
    if (clean.startsWith("ses_") && !seen.has(clean)) {
      seen.add(clean)
      ids.push(clean)
    }
  }
  const sessionRe = /\bses_[a-zA-Z0-9_-]{8,}\b/g
  for (const msg of messages) {
    for (const item of msg.activity) {
      if (item.subagentId) add(item.subagentId)
      if (item.output) {
        for (const m of item.output.matchAll(sessionRe)) {
          if (m[0]) add(m[0])
        }
      }
    }
    if (msg.text) {
      for (const m of msg.text.matchAll(sessionRe)) {
        if (m[0]) add(m[0])
      }
    }
  }
  return ids
}

const fetchBareSubagentDetailCmd = Command.make(
  "openagents/FetchBareSubagentDetail",
  { args: { subagentId: Schema.String } },
  ({ subagentId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "getSubagentDetail",
        { subagentId },
        15_000
      )
      const parsed = res?.["ok"] === true ? parseBareSubagentDetail(res["subagent"]) : null
      return BareMsg.SubagentDetailLoaded({ subagent: parsed })
    })
)

const stopBareSubagentCmd = Command.make(
  "openagents/StopBareSubagent",
  { args: { subagentId: Schema.String } },
  ({ subagentId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "stopSubagent",
        { subagentId },
        15_000
      )
      return BareMsg.StopSubagentSettled({ id: subagentId, ok: res?.["ok"] === true })
    })
)

const sendBareSubagentMessageCmd = Command.make(
  "openagents/SendBareSubagentMessage",
  { args: { subagentId: Schema.String, text: Schema.String } },
  ({ subagentId, text }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "sendSubagentMessage",
        { subagentId, text },
        15_000
      )
      return BareMsg.SubagentMessageSettled({ id: subagentId, ok: res?.["ok"] === true })
    })
)

const fetchBareJobDetailCmd = Command.make(
  "openagents/FetchBareJobDetail",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "getJobDetail",
        { jobId },
        15_000
      )
      const parsed = res?.["ok"] === true ? parseBareBackgroundJobDetail(res["job"]) : null
      return BareMsg.JobDetailLoaded({ job: parsed, requestedId: jobId })
    })
)

const stopBareJobCmd = Command.make(
  "openagents/StopBareJob",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "stopJob",
        { jobId },
        15_000
      )
      return BareMsg.StopJobSettled({ id: jobId, ok: res?.["ok"] === true })
    })
)

const saveErgoEndpointCmd = Command.make(
  "openagents/SaveErgoEndpoint",
  {
    args: {
      url: Schema.String,
      apiKey: Schema.optional(Schema.String)
    }
  },
  ({ url, apiKey }) =>
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.ErgoActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("ergoSetEndpoint", {
          url,
          ...(apiKey !== undefined ? { apiKey } : {})
        })
        const status = parseErgoEndpointStatus(res?.["ergoStatus"])
        const rawModels = Array.isArray(res?.["models"]) ? res["models"] : []
        const models: Array<BareModelOption> = []
        for (const item of rawModels) {
          if (typeof item === "object" && item !== null && !Array.isArray(item)) {
            const m = item as Record<string, unknown>
            const id = asString(m["id"]).trim()
            if (id.length > 0) {
              models.push({
                id,
                name: asString(m["name"], id),
                ...(typeof m["contextLimit"] === "number" ? { contextLimit: m["contextLimit"] } : {}),
                ...(typeof m["outputLimit"] === "number" ? { outputLimit: m["outputLimit"] } : {}),
                ...(typeof m["local"] === "boolean" ? { local: m["local"] } : {}),
                ...(typeof m["ready"] === "boolean" ? { ready: m["ready"] } : {})
              })
            }
          }
        }
        return BareMsg.ErgoActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.ErgoActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const probeErgoEndpointCmd = Command.make("openagents/ProbeErgoEndpoint", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.ErgoActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("ergoGetStatus")
      const status = parseErgoEndpointStatus(res?.["ergoStatus"])
      return BareMsg.ErgoActionSettled({
        ok: res?.["ok"] !== false,
        status,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.ErgoActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

const parseBareModelOptionsArray = (raw: unknown): Array<BareModelOption> => {
  const rawModels = Array.isArray(raw) ? raw : []
  const models: Array<BareModelOption> = []
  for (const item of rawModels) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const m = item as Record<string, unknown>
      const id = asString(m["id"]).trim()
      if (id.length > 0) {
        models.push({
          id,
          name: asString(m["name"], id),
          ...(typeof m["contextLimit"] === "number" ? { contextLimit: m["contextLimit"] } : {}),
          ...(typeof m["outputLimit"] === "number" ? { outputLimit: m["outputLimit"] } : {}),
          ...(typeof m["local"] === "boolean" ? { local: m["local"] } : {}),
          ...(typeof m["ready"] === "boolean" ? { ready: m["ready"] } : {})
        })
      }
    }
  }
  return models
}

const saveSubqConfigCmd = Command.make(
  "openagents/SaveSubqConfig",
  {
    args: {
      apiKey: Schema.String
    }
  },
  ({ apiKey }) =>
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.SubqActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("subqSetConfig", {
          apiKey
        })
        const status = parseSubqEndpointStatus(res?.["subqStatus"])
        const models = parseBareModelOptionsArray(res?.["models"])
        return BareMsg.SubqActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          error: status?.error ?? null,
          clearDraft: true
        })
      } catch (err) {
        return BareMsg.SubqActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const probeSubqEndpointCmd = Command.make("openagents/ProbeSubqEndpoint", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.SubqActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("subqGetStatus")
      const status = parseSubqEndpointStatus(res?.["subqStatus"])
      return BareMsg.SubqActionSettled({
        ok: res?.["ok"] !== false,
        status,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.SubqActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

const saveFireworksApiKeyCmd = Command.make(
  "openagents/SaveFireworksApiKey",
  {
    args: {
      apiKey: Schema.String
    }
  },
  ({ apiKey }) =>
    Effect.promise<BareMsg>(async () => {
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.FireworksActionSettled({
          ok: false,
          status: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("fireworksSetApiKey", {
          apiKey
        })
        const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
        const models = parseBareModelOptionsArray(res?.["models"])
        return BareMsg.FireworksActionSettled({
          ok: res?.["ok"] !== false,
          status,
          ...(models.length > 0 ? { models } : {}),
          clearDraft: Boolean(status?.hasApiKey),
          error: status?.error ?? null
        })
      } catch (err) {
        return BareMsg.FireworksActionSettled({
          ok: false,
          status: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const clearFireworksApiKeyCmd = Command.make("openagents/ClearFireworksApiKey", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("fireworksClearApiKey")
      const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
      const models = parseBareModelOptionsArray(res?.["models"])
      return BareMsg.FireworksActionSettled({
        ok: res?.["ok"] !== false,
        status,
        ...(models.length > 0 ? { models } : {}),
        clearDraft: true,
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

const probeFireworksEndpointCmd = Command.make("openagents/ProbeFireworksEndpoint", {}, () =>
  Effect.promise<BareMsg>(async () => {
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: "Electron desktop bridge is not available."
      })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("fireworksGetStatus")
      const status = parseFireworksEndpointStatus(res?.["fireworksStatus"])
      const models = parseBareModelOptionsArray(res?.["models"])
      return BareMsg.FireworksActionSettled({
        ok: res?.["ok"] !== false,
        status,
        ...(models.length > 0 ? { models } : {}),
        error: status?.error ?? null
      })
    } catch (err) {
      return BareMsg.FireworksActionSettled({
        ok: false,
        status: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

const fetchLocalModelStateCmd = Command.make("openagents/FetchLocalModelState", {}, () =>
  Effect.promise<BareMsg>(async () => {
    if (!isElectronLocalModelHost()) {
      return BareMsg.LocalModelActionSettled({ ok: true, snapshot: null, error: null })
    }
    const bridge = getBareIdeBridge()
    if (!bridge?.invokeIde) {
      return BareMsg.LocalModelActionSettled({ ok: true, snapshot: null, error: null })
    }
    try {
      const res = await bridge.invokeIde<Record<string, unknown>>("localModelGetState")
      const direct = parseLocalModelSnapshot(res)
      if (direct) {
        return BareMsg.LocalModelActionSettled({ ok: true, snapshot: direct, error: null })
      }
      const ideRes = await bridge.invokeIde<Record<string, unknown>>("ideGetState")
      const fromIde = parseLocalModelSnapshot(ideRes?.["localModel"])
      return BareMsg.LocalModelActionSettled({ ok: true, snapshot: fromIde, error: null })
    } catch (err) {
      return BareMsg.LocalModelActionSettled({
        ok: false,
        snapshot: null,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })
)

const runLocalModelActionCmd = Command.make(
  "openagents/RunLocalModelAction",
  {
    args: {
      method: Schema.String,
      paramsJson: Schema.String,
      clearHfDraft: Schema.optional(Schema.Boolean)
    }
  },
  ({ clearHfDraft, method, paramsJson }) =>
    Effect.promise<BareMsg>(async () => {
      if (!isElectronLocalModelHost()) {
        return BareMsg.LocalModelActionSettled({ ok: false, snapshot: null, error: null })
      }
      const bridge = getBareIdeBridge()
      if (!bridge?.invokeIde) {
        return BareMsg.LocalModelActionSettled({
          ok: false,
          snapshot: null,
          error: "Electron desktop bridge is not available."
        })
      }
      try {
        const parsedParams =
          paramsJson.trim().length > 0
            ? (JSON.parse(paramsJson) as Record<string, unknown>)
            : undefined
        const res = await bridge.invokeIde<Record<string, unknown>>(method, parsedParams)
        const snapshot =
          parseLocalModelSnapshot(res) ?? parseLocalModelSnapshot(res?.["localModel"])
        const ok = res?.["ok"] !== false
        const canceled = res?.["canceled"] === true
        const error =
          !ok && !canceled && typeof res?.["error"] === "string" && res["error"].trim().length > 0
            ? res["error"].trim()
            : !ok && !canceled
              ? `Local model action "${method}" failed.`
              : null
        return BareMsg.LocalModelActionSettled({
          ok: ok || canceled,
          snapshot,
          error,
          ...(clearHfDraft && ok ? { clearHfDraft: true } : {})
        })
      } catch (err) {
        return BareMsg.LocalModelActionSettled({
          ok: false,
          snapshot: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const fetchBareCreditsCmd = Command.make(
  "openagents/FetchBareCredits",
  { args: { autoClaim: Schema.Boolean } },
  ({ autoClaim }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("creditsStatus", {}, 15_000)
      const parsed = parseBareCreditsPayload(res)
      return BareMsg.CreditsStatusLoaded({ credits: parsed, autoClaim })
    })
)

const claimBareCreditsCmd = Command.make(
  "openagents/ClaimBareCredits",
  {},
  () =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("creditsClaim", {}, 20_000)
      if (!res) {
        return BareMsg.CreditsClaimSettled({
          ok: false,
          error: "Could not reach OpenAgents credits service. Try again.",
          credits: null
        })
      }
      const credits = parseBareCreditsPayload(res)
      const ok = res["ok"] === true
      const error =
        !ok && typeof res["error"] === "string" && res["error"].trim().length > 0
          ? res["error"].trim()
          : !ok && typeof res["message"] === "string" && res["message"].trim().length > 0
            ? res["message"].trim()
            : !ok
              ? `Unable to claim $${STARTER_CREDIT_DOLLARS} starter credits.`
              : null
      return BareMsg.CreditsClaimSettled({ ok, error, credits })
    })
)

const connectBareGitHubCmd = Command.make(
  "openagents/ConnectBareGitHub",
  {},
  () =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("connectGitHub", {}, 20_000)
      if (!res || res["ok"] !== true) {
        return BareMsg.CreditsGitHubConnectSettled({
          ok: false,
          message:
            typeof res?.["message"] === "string" && res["message"].trim().length > 0
              ? res["message"].trim()
              : "Could not start GitHub connection. Try again or visit openagents.com/claim."
        })
      }
      return BareMsg.CreditsGitHubConnectSettled({
        ok: true,
        message: "Finish connecting GitHub in your browser, then return here."
      })
    })
)

const ACTIVE_TEAM_STORAGE_KEY = "oa_bare_active_team_id"

const readStoredBareTeamId = (): string | null => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null
    const raw = window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY)
    return raw && raw.trim().length > 0 ? raw.trim() : null
  } catch {
    return null
  }
}

const persistBareTeamId = (teamId: string | null): void => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    if (teamId && teamId.trim().length > 0) {
      window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, teamId.trim())
    } else {
      window.localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY)
    }
  } catch {
    // ignore storage failures
  }
}

const fetchBareTeamsProjectsCmd = Command.make(
  "openagents/FetchBareTeamsProjects",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      initialAutoPick: Schema.Boolean
    }
  },
  ({ initialAutoPick, teamId }) =>
    Effect.promise<BareMsg>(async () => {
      const [teamsRes, envsRes] = await Promise.all([
        callBareCloudApi(invokeNativeRpc, "GET", "/api/teams"),
        callBareCloudApi(invokeNativeRpc, "GET", "/api/environments")
      ])
      if (!teamsRes.ok) {
        return BareMsg.TpWorkspaceDataLoaded({
          teams: [],
          pendingInvitations: [],
          projects: [],
          cachedRepos: [],
          activeTeamId: teamId,
          error: teamsRes.error
        })
      }
      const rawTeams = Array.isArray(teamsRes.data?.["teams"])
        ? (teamsRes.data?.["teams"] as ReadonlyArray<unknown>)
        : []
      const teams = rawTeams
        .map(parseBareTeamItem)
        .filter((t): t is BareTeamItem => t !== null)
      const rawInvites = Array.isArray(teamsRes.data?.["pendingInvitations"])
        ? (teamsRes.data?.["pendingInvitations"] as ReadonlyArray<unknown>)
        : []
      const pendingInvitations = rawInvites
        .map(parseBareInvitationItem)
        .filter((i): i is BareTeamInvitationItem => i !== null)
      const rawCachedRepos = Array.isArray(envsRes.data?.["cachedRepos"])
        ? (envsRes.data?.["cachedRepos"] as ReadonlyArray<unknown>)
        : []
      const cachedRepos = rawCachedRepos.filter(
        (r): r is string => typeof r === "string" && r.trim().length > 0
      )

      const activeTeams = teams.filter((t) => t.status !== "archived")
      let resolvedTeamId = teamId
      if (initialAutoPick) {
        const stored = readStoredBareTeamId()
        if (stored && activeTeams.some((t) => t.id === stored)) {
          resolvedTeamId = stored
        } else if (resolvedTeamId === null) {
          const teamWithProjects = activeTeams.find((t) => t.projectCount > 0)
          if (teamWithProjects) {
            resolvedTeamId = teamWithProjects.id
          }
        }
      } else if (resolvedTeamId !== null && !activeTeams.some((t) => t.id === resolvedTeamId)) {
        resolvedTeamId = null
      }

      const projQuery =
        resolvedTeamId !== null
          ? `/api/projects?teamId=${encodeURIComponent(resolvedTeamId)}&includeArchived=true`
          : "/api/projects?includeArchived=true"
      const projRes = await callBareCloudApi(invokeNativeRpc, "GET", projQuery)
      const rawProjects = Array.isArray(projRes.data?.["projects"])
        ? (projRes.data?.["projects"] as ReadonlyArray<unknown>)
        : []
      const projects = rawProjects
        .map(parseBareProjectItem)
        .filter((p): p is BareProjectItem => p !== null)

      return BareMsg.TpWorkspaceDataLoaded({
        teams,
        pendingInvitations,
        projects,
        cachedRepos,
        activeTeamId: resolvedTeamId,
        error: projRes.ok ? null : projRes.error
      })
    })
)

const fetchBareTeamDetailsCmd = Command.make(
  "openagents/FetchBareTeamDetails",
  { args: { teamId: Schema.String } },
  ({ teamId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "GET",
        `/api/teams/${encodeURIComponent(teamId)}`
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpTeamDetailsLoaded({ details: null, error: res.error })
      }
      const rawMembers = Array.isArray(res.data["members"])
        ? (res.data["members"] as ReadonlyArray<unknown>)
        : []
      const rawInvites = Array.isArray(res.data["invitations"])
        ? (res.data["invitations"] as ReadonlyArray<unknown>)
        : []
      return BareMsg.TpTeamDetailsLoaded({
        details: {
          teamId,
          members: rawMembers
            .map(parseBareTeamMemberItem)
            .filter((m): m is NonNullable<ReturnType<typeof parseBareTeamMemberItem>> => m !== null),
          invitations: rawInvites
            .map(parseBareInvitationItem)
            .filter((i): i is BareTeamInvitationItem => i !== null)
        },
        error: null
      })
    })
)

const fetchBareProjectWorkspaceCmd = Command.make(
  "openagents/FetchBareProjectWorkspace",
  { args: { projectId: Schema.String } },
  ({ projectId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "GET",
        `/api/projects/${encodeURIComponent(projectId)}/workspace`
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpProjectWorkspaceLoaded({ workspace: null, error: res.error })
      }
      const workspace = parseBareProjectWorkspace(res.data)
      return BareMsg.TpProjectWorkspaceLoaded({
        workspace,
        error: workspace ? null : "Could not load project workspace."
      })
    })
)

const runBareTeamMutationCmd = Command.make(
  "openagents/RunBareTeamMutation",
  {
    args: {
      method: Schema.Literals(["POST", "PATCH", "DELETE"]),
      path: Schema.String,
      bodyJson: Schema.String,
      successNotice: Schema.String,
      selectCreatedTeam: Schema.Boolean,
      reloadTeamId: Schema.optional(Schema.String)
    }
  },
  ({ bodyJson, method, path, reloadTeamId, selectCreatedTeam, successNotice }) =>
    Effect.promise<BareMsg>(async () => {
      const body =
        bodyJson.length > 0 ? (JSON.parse(bodyJson) as Record<string, unknown>) : undefined
      const res = await callBareCloudApi(invokeNativeRpc, method, path, body)
      if (!res.ok) {
        return BareMsg.TpTeamMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Team action failed."
        })
      }
      const createdTeam = parseBareTeamItem(res.data?.["team"])
      return BareMsg.TpTeamMutationSettled({
        ok: true,
        notice: successNotice,
        error: null,
        ...(selectCreatedTeam && createdTeam ? { selectTeamId: createdTeam.id } : {}),
        ...(reloadTeamId ? { reloadTeamId } : {})
      })
    })
)

const runBareProjectMutationCmd = Command.make(
  "openagents/RunBareProjectMutation",
  {
    args: {
      method: Schema.Literals(["POST", "PATCH", "DELETE"]),
      path: Schema.String,
      bodyJson: Schema.String,
      successNotice: Schema.String,
      openReturnedProject: Schema.Boolean,
      closedProject: Schema.Boolean
    }
  },
  ({ bodyJson, closedProject, method, openReturnedProject, path, successNotice }) =>
    Effect.promise<BareMsg>(async () => {
      const body =
        bodyJson.length > 0 ? (JSON.parse(bodyJson) as Record<string, unknown>) : undefined
      const res = await callBareCloudApi(invokeNativeRpc, method, path, body)
      if (!res.ok) {
        return BareMsg.TpProjectMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Project action failed."
        })
      }
      const savedProject = parseBareProjectItem(res.data?.["project"])
      return BareMsg.TpProjectMutationSettled({
        ok: true,
        notice: successNotice,
        error: null,
        ...(openReturnedProject && savedProject ? { openProjectId: savedProject.id } : {}),
        ...(closedProject ? { closedProject: true } : {})
      })
    })
)

const sendBareCoordinatorMessageCmd = Command.make(
  "openagents/SendBareCoordinatorMessage",
  { args: { projectId: Schema.String, text: Schema.String } },
  ({ projectId, text }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/coordinator/message`,
        { text }
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpCoordinatorMessageSettled({
          ok: false,
          summary: null,
          error: res.error ?? "Could not send message to coordinator."
        })
      }
      const summary =
        typeof res.data["summary"] === "string" && res.data["summary"].trim().length > 0
          ? res.data["summary"].trim()
          : "Coordinator processed your request."
      const spawned = Array.isArray(res.data["spawnedThreadIds"])
        ? (res.data["spawnedThreadIds"] as ReadonlyArray<unknown>).filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0
          )
        : []
      const coordId =
        typeof res.data["coordinatorConversationId"] === "string"
          ? res.data["coordinatorConversationId"].trim()
          : ""
      return BareMsg.TpCoordinatorMessageSettled({
        ok: true,
        summary,
        error: null,
        ...(spawned.length > 0
          ? { openConversationId: spawned[0] }
          : coordId.length > 0
            ? { openConversationId: coordId }
            : {})
      })
    })
)

const spawnBareProjectThreadCmd = Command.make(
  "openagents/SpawnBareProjectThread",
  { args: { projectId: Schema.String, title: Schema.String, prompt: Schema.String } },
  ({ projectId, prompt, title }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/threads`,
        {
          title: title.trim() || prompt.trim().slice(0, 64) || "Project thread",
          prompt: prompt.trim() || title.trim()
        }
      )
      if (!res.ok || !res.data) {
        return BareMsg.TpSpawnedThreadSettled({
          ok: false,
          error: res.error ?? "Could not start project thread."
        })
      }
      const threadObj =
        typeof res.data["thread"] === "object" && res.data["thread"] !== null
          ? (res.data["thread"] as Record<string, unknown>)
          : null
      const convId =
        (typeof threadObj?.["conversationId"] === "string"
          ? threadObj["conversationId"].trim()
          : "") ||
        (typeof res.data["conversationId"] === "string"
          ? res.data["conversationId"].trim()
          : "")
      return BareMsg.TpSpawnedThreadSettled({
        ok: true,
        ...(convId.length > 0 ? { conversationId: convId } : {}),
        error: null
      })
    })
)

export class StartBareMagicAuth extends Command.Service<StartBareMagicAuth>()(
  "openagents/StartBareMagicAuth",
  {
    args: { email: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ email }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>("authMagicStart", { email }, 30_000)
      if (!res) {
        return BareMsg.LoginMagicStartSettled({
          result: { ok: false, message: "Could not reach OpenAgents login service." }
        })
      }
      return BareMsg.LoginMagicStartSettled({
        result: {
          ok: res["ok"] === true,
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {})
        }
      })
    })
  )
}

export class VerifyBareMagicAuth extends Command.Service<VerifyBareMagicAuth>()(
  "openagents/VerifyBareMagicAuth",
  {
    args: { email: Schema.String, code: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ email, code }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "authMagicVerify",
        { email, code },
        30_000
      )
      if (!res) {
        return BareMsg.LoginAuthSettled({
          result: { ok: false, message: "Could not verify code. Try again." }
        })
      }
      return BareMsg.LoginAuthSettled({
        result: {
          ok: res["ok"] === true,
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {}),
          ...(typeof res["accountId"] === "string" ? { accountId: res["accountId"] } : {}),
          ...(typeof res["email"] === "string" ? { email: res["email"] } : {}),
          ...(typeof res["label"] === "string" ? { label: res["label"] } : {})
        }
      })
    })
  )
}

export class StartBareOAuth extends Command.Service<StartBareOAuth>()(
  "openagents/StartBareOAuth",
  {
    args: { provider: BareOAuthProvider, emailHint: Schema.optional(Schema.String) },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ provider, emailHint }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await invokeNativeRpc<Record<string, unknown>>(
        "authOAuth",
        { provider, ...(emailHint ? { emailHint } : {}) },
        180_000
      )
      if (!res) {
        return BareMsg.LoginAuthSettled({
          result: { ok: false, message: "Sign-in did not finish. Try again." }
        })
      }
      return BareMsg.LoginAuthSettled({
        result: {
          ok: res["ok"] === true,
          ...(res["cancelled"] === true ? { cancelled: true } : {}),
          ...(typeof res["message"] === "string" ? { message: res["message"] } : {}),
          ...(typeof res["accountId"] === "string" ? { accountId: res["accountId"] } : {}),
          ...(typeof res["email"] === "string" ? { email: res["email"] } : {}),
          ...(typeof res["label"] === "string" ? { label: res["label"] } : {})
        }
      })
    })
  )
}

const toBareMessages = (
  saved: ReadonlyArray<{
    readonly id: string
    readonly role: "user" | "assistant"
    readonly text: string
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
    readonly activity: ReadonlyArray<ActivityItem>
    readonly errorText: string
    readonly createdMs: number
    readonly streaming?: boolean | undefined
  }>,
  conversationId = ""
): ReadonlyArray<BareMessage> =>
  saved.map((m) => {
    const cachedStats =
      m.role === "assistant" && conversationId.length > 0
        ? readCachedBareMsgStats(conversationId, m.text)
        : undefined
    return {
      id: m.id,
      role: m.role,
      text: m.text,
      rawText: m.text,
      ...(m.attachments && m.attachments.length > 0 ? { attachments: [...m.attachments] } : {}),
      activity: [...m.activity],
      errorText: m.errorText,
      startedAtMs: m.createdMs,
      durationMs: null,
      ...(cachedStats?.model ? { model: cachedStats.model } : {}),
      ...(cachedStats !== undefined ? { stats: cachedStats } : {}),
      streaming: m.streaming === true,
      fadeActive: false
    }
  })

const mergeBareMessageClientMetadata = (
  existing: ReadonlyArray<BareMessage>,
  incoming: ReadonlyArray<BareMessage>,
  conversationId: string
): ReadonlyArray<BareMessage> => {
  const byId = new Map<string, BareMessage>()
  const assistantByNormText = new Map<string, Array<BareMessage>>()
  for (const msg of existing) {
    byId.set(msg.id, msg)
    if (msg.role === "assistant" && (msg.stats !== undefined || msg.model !== undefined)) {
      const norm = msg.text.trim()
      if (norm.length > 0) {
        const bucket = assistantByNormText.get(norm)
        if (bucket) bucket.push(msg)
        else assistantByNormText.set(norm, [msg])
      }
    }
  }
  const usedExisting = new Set<BareMessage>()
  return incoming.map((msg, idx) => {
    if (msg.role !== "assistant") return msg
    const idMatch = byId.get(msg.id)
    const idxCandidate = existing[idx]
    const norm = msg.text.trim()
    let prev: BareMessage | undefined
    if (idMatch && idMatch.role === "assistant" && !usedExisting.has(idMatch)) {
      prev = idMatch
    } else if (
      idxCandidate &&
      idxCandidate.role === "assistant" &&
      !usedExisting.has(idxCandidate) &&
      (idxCandidate.stats !== undefined || idxCandidate.model !== undefined) &&
      (norm.length === 0 || idxCandidate.text.trim() === norm)
    ) {
      prev = idxCandidate
    } else if (norm.length > 0) {
      const bucket = assistantByNormText.get(norm)
      prev = bucket?.find((candidate) => !usedExisting.has(candidate))
    }
    if (prev) usedExisting.add(prev)

    const stats =
      msg.stats ??
      prev?.stats ??
      (conversationId.length > 0 ? readCachedBareMsgStats(conversationId, msg.text) : undefined)
    if (msg.stats === undefined && prev?.stats !== undefined && conversationId.length > 0) {
      writeCachedBareMsgStats(conversationId, msg.text, prev.stats)
    }
    const model = msg.model ?? prev?.model ?? stats?.model
    const durationMs = msg.durationMs ?? prev?.durationMs ?? null
    const firstTokenAtMs = msg.firstTokenAtMs ?? prev?.firstTokenAtMs
    if (
      stats === msg.stats &&
      model === msg.model &&
      durationMs === msg.durationMs &&
      firstTokenAtMs === msg.firstTokenAtMs
    ) {
      return msg
    }
    return {
      ...msg,
      durationMs,
      ...(firstTokenAtMs !== undefined ? { firstTokenAtMs } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(stats !== undefined ? { stats } : {})
    }
  })
}

export class HydrateBareConvex extends Command.Service<HydrateBareConvex>()(
  "openagents/HydrateBareConvex",
  {
    args: { accountId: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ accountId }) =>
    Effect.promise<BareMsg>(async () => {
      const loaded = await defaultConvexSync.loadLatestConversation()
      if (!loaded) {
        return BareMsg.ConvexHydrated({
          result: { accountId, conversationId: "", lastEventSeq: 0, conversations: [], messages: [] }
        })
      }
      const bareMessages = toBareMessages(loaded.messages, loaded.conversationId)
      if (loaded.conversationId.length > 0) {
        const knownChildIds = extractKnownSubagentIdsFromMessages(bareMessages)
        postNativeMessage({
          method: "setConversation",
          conversationId: loaded.conversationId,
          ...(knownChildIds.length > 0 ? { knownChildIds } : {})
        })
      }
      return BareMsg.ConvexHydrated({
        result: {
          accountId,
          conversationId: loaded.conversationId,
          lastEventSeq: loaded.lastEventSeq,
          conversations: [...loaded.conversations],
          messages: bareMessages
        }
      })
    })
  )
}

export class LoadBareConversation extends Command.Service<LoadBareConversation>()(
  "openagents/LoadBareConversation",
  {
    args: {
      accountId: Schema.String,
      conversationId: Schema.String,
      gen: Schema.Number
    },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ accountId, conversationId, gen }) =>
    Effect.promise<BareMsg>(async () => {
      const loaded = await defaultConvexSync.loadConversationSnapshot(conversationId)
      if (loaded === null) {
        return BareMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: false, lastEventSeq: 0, messages: [] }
        })
      }
      return BareMsg.ConversationLoaded({
        result: {
          accountId,
          conversationId,
          gen,
          ok: true,
          lastEventSeq: loaded.lastEventSeq,
          messages: toBareMessages(loaded.messages, conversationId)
        }
      })
    })
  )
}

export class SetBareConversation extends Command.Service<SetBareConversation>()(
  "openagents/SetBareConversation",
  {
    args: {
      conversationId: Schema.String,
      knownChildIds: Schema.optional(Schema.Array(Schema.String))
    }
  }
) {
  static readonly layer = this.toLayer(({ conversationId, knownChildIds }) =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({
        method: "setConversation",
        conversationId,
        ...(knownChildIds && knownChildIds.length > 0 ? { knownChildIds: [...knownChildIds] } : {})
      })
    })
  )
}

export class SaveBareUserMessage extends Command.Service<SaveBareUserMessage>()(
  "openagents/SaveBareUserMessage",
  {
    args: {
      conversationId: Schema.String,
      turnId: Schema.String,
      text: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment)),
      cwd: Schema.String,
      isFirstMessage: Schema.Boolean,
      model: Schema.optional(Schema.String)
    }
  }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.promise(async () => {
      await defaultConvexSync.saveUserMessage(args)
    })
  )
}

export class ProcessBareImages extends Command.Service<ProcessBareImages>()(
  "openagents/ProcessBareImages",
  {
    args: {
      gen: Schema.Number,
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number
    },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ existingCount, files, gen }) =>
    Effect.promise<BareMsg>(async () => {
      const result = await processImageFiles(files, existingCount)
      return BareMsg.ProcessedImages({
        gen,
        attachments: [...result.attachments],
        error: result.error
      })
    })
  )
}

export class SaveBareAssistantTurn extends Command.Service<SaveBareAssistantTurn>()(
  "openagents/SaveBareAssistantTurn",
  {
    args: {
      conversationId: Schema.String,
      turnId: Schema.String,
      text: Schema.String,
      activity: Schema.Array(ActivityItem),
      errorText: Schema.String,
      ending: Schema.String,
      cwd: Schema.String,
      model: Schema.optional(Schema.String)
    }
  }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.promise(async () => {
      await defaultConvexSync.saveAssistantTurn(args)
    })
  )
}

export class SubmitBarePrompt extends Command.Service<SubmitBarePrompt>()(
  "openagents/SubmitBarePrompt",
  {
    args: {
      conversationId: Schema.optional(Schema.String),
      text: Schema.String,
      attachments: Schema.optional(Schema.Array(ImageAttachment))
    },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ attachments, conversationId, text }) =>
    Effect.promise<BareMsg>(
      () =>
        new Promise((resolve) => {
          const convId = conversationId?.trim() ?? ""
          const ackConv = convId.length > 0 ? { conversationId: convId } : {}
          const sanitizedAttachments =
            attachments && attachments.length > 0 ? sanitizeImageAttachments(attachments) : []
          const trimmed = text.trim()
          const effectiveText =
            trimmed.length > 0
              ? trimmed
              : sanitizedAttachments.length > 0
                ? defaultImagePrompt(sanitizedAttachments.length)
                : ""
          if (effectiveText.length === 0) {
            resolve(BareMsg.SubmitAck({ accepted: false, ...ackConv }))
            return
          }
          ensureNativeDispatchers()
          const id = `bare_${++nextRequestSeq}`
          pendingAcks.set(id, (accepted) => resolve(BareMsg.SubmitAck({ accepted, ...ackConv })))
          const payload: Record<string, unknown> = {
            id,
            method: "submit",
            ...(convId.length > 0 ? { conversationId: convId } : {}),
            text: effectiveText
          }
          if (sanitizedAttachments.length > 0) {
            payload["attachments"] = sanitizedAttachments.map((att) => ({
              id: att.id,
              name: att.name,
              mimeType: att.mimeType,
              mime_type: att.mimeType,
              data: att.data
            }))
          }
          if (!postNativeMessage(payload)) {
            pendingAcks.delete(id)
            // Never process inference without an authenticated native host.
            resolve(BareMsg.SubmitAck({ accepted: false, ...ackConv }))
          }
        })
    )
  )
}

export class InterruptBareTurn extends Command.Service<InterruptBareTurn>()(
  "openagents/InterruptBareTurn",
  {
    args: {
      conversationId: Schema.optional(Schema.String)
    }
  }
) {
  static readonly layer = this.toLayer(({ conversationId }) =>
    Effect.sync(() => {
      const convId = conversationId?.trim() ?? ""
      postNativeMessage({
        method: "interrupt",
        ...(convId.length > 0 ? { conversationId: convId } : {})
      })
    })
  )
}

export class PickBareCwd extends Command.Service<PickBareCwd>()("openagents/PickBareCwd", {}) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "pickCwd" })
    })
  )
}

export class SetBareCwd extends Command.Service<SetBareCwd>()("openagents/SetBareCwd", {
  args: { path: Schema.String }
}) {
  static readonly layer = this.toLayer(({ path }) =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "setCwd", path })
    })
  )
}

export class CheckBareUpdate extends Command.Service<CheckBareUpdate>()(
  "openagents/CheckBareUpdate",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "checkForUpdate" })
    })
  )
}

export class ApplyBareUpdate extends Command.Service<ApplyBareUpdate>()(
  "openagents/ApplyBareUpdate",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      ensureNativeDispatchers()
      postNativeMessage({ method: "applyUpdate" })
    })
  )
}

export class ScheduleBareStreamFlush extends Command.Service<ScheduleBareStreamFlush>()(
  "openagents/ScheduleBareStreamFlush",
  {
    args: { gen: Schema.Number, delayMs: Schema.Number, wakeAt: Schema.Number },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ gen, delayMs, wakeAt }) =>
    Effect.sleep(Duration.millis(Math.max(0, delayMs))).pipe(
      Effect.as(BareMsg.IdleFlushElapsed({ gen, at: wakeAt }))
    )
  )
}

export class ScheduleBareFadeSettle extends Command.Service<ScheduleBareFadeSettle>()(
  "openagents/ScheduleBareFadeSettle",
  {
    args: { messageId: Schema.String },
    success: BareMsg
  }
) {
  static readonly layer = this.toLayer(({ messageId }) =>
    Effect.sleep(Duration.millis(STREAM_FADE_SETTLE_MS)).pipe(
      Effect.as(BareMsg.FadeSettled({ messageId }))
    )
  )
}

const bareWorkerEventsSubscription = Subscription.make(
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
        const onWindowKeyDown = (ev: KeyboardEvent) => {
          if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key === "'") {
            ev.preventDefault()
            Queue.offerUnsafe(queue, BareMsg.OpenedModelPicker())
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
        if (typeof window !== "undefined") {
          window.addEventListener("keydown", onWindowKeyDown)
        }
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
          onWindowKeyDown,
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
        onWindowKeyDown,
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
          }
        })
    )
  )
)

const makeBareConvexAccountLiveSubscription = (accountId: string) =>
  Subscription.make("openagents/BareConvexAccountLive", accountId, (acct) =>
    Stream.callback<BareMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (liveConvexConnection !== null) {
            liveConvexConnection.start(acct)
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
            if (liveConvexConnection !== null) {
              liveConvexConnection.stop()
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const makeBareConvexConversationLiveSubscription = (accountId: string, conversationId: string) =>
  Subscription.make("openagents/BareConvexConversationLive", [accountId, conversationId] as const, ([, convId]) =>
    Stream.callback<BareMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (liveConvexConnection !== null) {
            liveConvexConnection.watchConversation(convId)
          }
          return () => {
            if (liveConvexConnection !== null) {
              liveConvexConnection.unwatchConversation(convId)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const makeBareConvexProjectsTeamLiveSubscription = (accountId: string, teamId: string | null) =>
  Subscription.make("openagents/BareConvexProjectsTeamLive", [accountId, teamId] as const, ([, activeTeam]) =>
    Stream.callback<BareMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (liveConvexConnection !== null) {
            liveConvexConnection.watchProjectsTeam(activeTeam)
          }
          return () => undefined
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const makeBareConvexTeamDetailsLiveSubscription = (accountId: string, teamId: string) =>
  Subscription.make("openagents/BareConvexTeamDetailsLive", [accountId, teamId] as const, ([, tid]) =>
    Stream.callback<BareMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (liveConvexConnection !== null) {
            liveConvexConnection.watchTeamDetails(tid)
          }
          return () => {
            if (liveConvexConnection !== null) {
              liveConvexConnection.unwatchTeamDetails(tid)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const makeBareConvexProjectWorkspaceLiveSubscription = (accountId: string, projectId: string) =>
  Subscription.make("openagents/BareConvexProjectWorkspaceLive", [accountId, projectId] as const, ([, pid]) =>
    Stream.callback<BareMsg>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (liveConvexConnection !== null) {
            liveConvexConnection.watchProjectWorkspace(pid)
          }
          return () => {
            if (liveConvexConnection !== null) {
              liveConvexConnection.unwatchProjectWorkspace(pid)
            }
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
  )

const extractClipboardImageFiles = (dt: DataTransfer | null): ReadonlyArray<File> => {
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

const hasFileTransfer = (dt: DataTransfer | null): boolean => {
  if (!dt) return false
  if (dt.types) {
    for (let i = 0; i < dt.types.length; i += 1) {
      if (dt.types[i] === "Files") return true
    }
  }
  return Boolean(dt.files && dt.files.length > 0)
}

const bareImageEventsSubscription = Subscription.make(
  "openagents/BareImageEvents",
  Stream.callback<BareMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") {
          return () => {}
        }
        let dragDepth = 0
        const onPaste = (ev: ClipboardEvent) => {
          const files = extractClipboardImageFiles(ev.clipboardData)
          if (files.length === 0) return
          ev.preventDefault()
          Queue.offerUnsafe(queue, BareMsg.AddedImageFiles({ files }))
        }
        const onDragEnter = (ev: DragEvent) => {
          if (!hasFileTransfer(ev.dataTransfer)) return
          ev.preventDefault()
          dragDepth += 1
          if (dragDepth === 1) {
            Queue.offerUnsafe(queue, BareMsg.DraggingImagesChanged({ dragging: true }))
          }
        }
        const onDragOver = (ev: DragEvent) => {
          if (!hasFileTransfer(ev.dataTransfer)) return
          ev.preventDefault()
          if (ev.dataTransfer) {
            ev.dataTransfer.dropEffect = "copy"
          }
        }
        const onDragLeave = (ev: DragEvent) => {
          if (dragDepth <= 0) return
          ev.preventDefault()
          dragDepth = Math.max(0, dragDepth - 1)
          if (dragDepth === 0) {
            Queue.offerUnsafe(queue, BareMsg.DraggingImagesChanged({ dragging: false }))
          }
        }
        const onDrop = (ev: DragEvent) => {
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

const bareSubagentClockSubscription = Subscription.make(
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

const makeBareJobPollSubscription = (jobId: string) =>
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
const voiceDispatchedConvIds = new Set<string>()

const hasNativeMessageBridge = (): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as NativeDesktopWindow
  return (
    typeof win.__oaDesktopPostMessage === "function" ||
    Boolean(win.webkit?.messageHandlers?.oaDesktop) ||
    Boolean(win.chrome?.webview)
  )
}

const notifyVoiceDispatchedOutcome = (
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

const formatBareMessageForVoicePreview = (m: {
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

const buildLiveVoiceContextFromModel = (model: BareModel | null): VoiceAccountContextInput => {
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

const ensureBareVoiceHostHooks = (): void => {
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

const voiceConnectCmd = Command.make(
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

const voiceDisconnectCmd = Command.make("openagents/VoiceDisconnect", {}, () =>
  Effect.promise<BareMsg>(async () => {
    await bareVoiceRuntime.disconnect()
    return BareMsg.VoiceDisconnectSettled()
  })
)

const voiceSaveApiKeyCmd = Command.make(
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

const voiceClearApiKeyCmd = Command.make("openagents/VoiceClearApiKey", {}, () =>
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

const bareVoiceEventsSubscription = Subscription.make(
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

const bareLocalModelSubscription = Subscription.make(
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
            } catch {
              // Ignore probe errors; live events or manual settings refresh will populate state.
            }
          })
        )
      }
    })
  )
)

type RightPaneResizeSignal = {
  readonly widthPx: number
  readonly commit: boolean
}

const AttachRightPaneResize = Mount.makeStream(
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

export const BareLoginPendingAction = Schema.Literals([
  "none",
  "google",
  "apple",
  "email",
  "verify",
  "resend"
])
export type BareLoginPendingAction = typeof BareLoginPendingAction.Type

export const BareThreadSnapshot = Schema.Struct({
  conversationId: Schema.String,
  activeTurnId: Schema.String,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  cwd: Schema.String,
  lastSyncedSeq: Schema.Number,
  messages: Schema.Array(BareMessage)
})
export type BareThreadSnapshot = typeof BareThreadSnapshot.Type

export const BareModel = Schema.Struct({
  authState: BareAuthState,
  authAccountId: Schema.String,
  authEmail: Schema.String,
  authLabel: Schema.String,
  loginScreen: Schema.Literals(["email", "code"]),
  loginEmail: Schema.String,
  loginSentEmail: Schema.String,
  loginCode: Schema.String,
  loginPendingAction: BareLoginPendingAction,
  loginError: Schema.NullOr(Schema.String),
  loginInfo: Schema.NullOr(Schema.String),
  credits: BareCreditsSnapshot,
  creditsClaimBusy: Schema.Boolean,
  creditsClaimError: Schema.NullOr(Schema.String),
  creditsClaimInfo: Schema.NullOr(Schema.String),
  creditsClaimDismissed: Schema.Boolean,
  creditsClaimModalOpen: Schema.Boolean,
  conversationId: Schema.String,
  activeTurnId: Schema.String,
  hydratedAccountId: Schema.String,
  lastSyncedSeq: Schema.Number,
  conversations: Schema.Array(BareConversationItem),
  conversationsLoading: Schema.Boolean,
  loadingConversationId: Schema.String,
  conversationLoadGen: Schema.Number,
  sidebarOpen: Schema.Boolean,
  recentCollapsed: Schema.Boolean,
  olderConversationsRevealed: Schema.Number,
  settingsOpen: Schema.Boolean,
  activeView: BareWorkspaceView,
  tp: BareTeamsProjectsState,
  voice: BareVoiceState,
  colorTheme: UiColorThemeId,
  previewColorTheme: Schema.NullOr(UiColorThemeId),
  pinnedPreviewColorTheme: Schema.Boolean,
  selectedModel: Schema.String,
  interactiveApprovals: Schema.Boolean,
  availableModels: Schema.Array(BareModelOption),
  modelPickerOpen: Schema.Boolean,
  favoriteModels: Schema.Array(Schema.String),
  recentModels: Schema.Array(Schema.String),
  localModel: Schema.NullOr(BareLocalModelSnapshot),
  localModelActionBusy: Schema.Boolean,
  localModelError: Schema.NullOr(Schema.String),
  localModelAdvancedOpen: Schema.Boolean,
  localModelHighlight: Schema.Boolean,
  localModelHfTokenDraft: Schema.String,
  ergoStatus: Schema.NullOr(BareErgoEndpointStatus),
  ergoUrlDraft: Schema.String,
  ergoApiKeyDraft: Schema.String,
  ergoActionBusy: Schema.Boolean,
  ergoError: Schema.NullOr(Schema.String),
  subqStatus: Schema.NullOr(BareSubqEndpointStatus),
  subqApiKeyDraft: Schema.String,
  subqActionBusy: Schema.Boolean,
  subqError: Schema.NullOr(Schema.String),
  fireworksStatus: Schema.NullOr(BareFireworksEndpointStatus),
  fireworksApiKeyDraft: Schema.String,
  fireworksActionBusy: Schema.Boolean,
  fireworksError: Schema.NullOr(Schema.String),
  draft: Schema.String,
  attachments: Schema.Array(ImageAttachment),
  processingImages: Schema.Boolean,
  attachmentError: Schema.NullOr(Schema.String),
  attachmentGen: Schema.Number,
  draggingImages: Schema.Boolean,
  submitting: Schema.Boolean,
  streaming: Schema.Boolean,
  cwd: Schema.String,
  recentCwds: Schema.Array(Schema.String),
  updateState: Schema.NullOr(AppUpdateState),
  appVersion: Schema.NullOr(Schema.String),
  nextSeq: Schema.Number,
  lastDeliveryAt: Schema.Number,
  flushGen: Schema.Number,
  idleTimerArmed: Schema.Boolean,
  idleFlushDueAt: Schema.Number,
  messages: Schema.Array(BareMessage),
  backgroundThreads: Schema.Record(Schema.String, BareThreadSnapshot),
  subagents: Schema.Array(BareSubagentState),
  activeSubagentId: Schema.NullOr(Schema.String),
  jobs: Schema.Array(BareBackgroundJobState),
  activeJobId: Schema.NullOr(Schema.String),
  jobsStripExpanded: Schema.NullOr(Schema.Boolean),
  jobStoppingId: Schema.NullOr(Schema.String),
  jobLoadingId: Schema.NullOr(Schema.String),
  rightPaneMode: Schema.Literals(["closed", "subagent", "jobs"]),
  rightPaneExpanded: Schema.Boolean,
  rightPaneWidthPx: Schema.Number,
  subagentsStripExpanded: Schema.NullOr(Schema.Boolean),
  subagentDraft: Schema.String,
  subagentSubmitting: Schema.Boolean,
  subagentStoppingId: Schema.NullOr(Schema.String),
  subagentClockMs: Schema.Number,
  pendingWakeups: Schema.NullOr(
    Schema.Struct({
      conversationId: Schema.String,
      wakeups: Schema.Array(BareAutonomousWakeup)
    })
  )
})
export type BareModel = typeof BareModel.Type

const defaultSidebarOpen = (): boolean => {
  if (typeof document !== "undefined") {
    const mobileOs = document.documentElement?.getAttribute("data-mobile-os")
    if (mobileOs === "ios" || mobileOs === "android") return false
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return window.innerWidth >= 768
  }
  return true
}

const isNarrowViewport = (): boolean => {
  if (typeof document !== "undefined") {
    const mobileOs = document.documentElement?.getAttribute("data-mobile-os")
    if (mobileOs === "ios" || mobileOs === "android") return true
  }
  if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
    return window.innerWidth < 768
  }
  return false
}

const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_ID_SEG_RE = /^(?:cnv|conv|ses|sess|trn|s)[_-][a-z0-9_-]{6,}$/i
const HEX_HASH_SEG_RE = /^[0-9a-f]{16,}$/i

const meaningfulWorkspaceLabel = (workspace: string, convId: string): string => {
  const cleaned = workspace.trim().replace(/[\\/]+$/, "")
  if (cleaned.length === 0) return ""
  const parts = cleaned.split(/[\\/]/).filter((part) => part.length > 0)
  const leaf = parts[parts.length - 1] ?? ""
  const lower = leaf.toLowerCase()
  if (
    leaf.length === 0 ||
    leaf === convId ||
    lower === "workspace" ||
    lower === "tmp" ||
    lower === "cloud" ||
    UUID_SEG_RE.test(leaf) ||
    OPAQUE_ID_SEG_RE.test(leaf) ||
    HEX_HASH_SEG_RE.test(leaf)
  ) {
    return ""
  }
  return leaf
}

const formatRelativeAge = (updatedMs: number): string => {
  if (updatedMs < 1_700_000_000_000) return ""
  const minuteBucketNow = Math.floor(Date.now() / 60_000) * 60_000
  const diffMs = Math.max(0, minuteBucketNow - updatedMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return "now"
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  return `${months}mo`
}

const formatBareConversationTitle = (conv: BareConversationItem): string => {
  const trimmed = conv.title.trim()
  if (trimmed.length > 0) return trimmed
  return "New chat"
}

const formatBareConversationMeta = (conv: BareConversationItem): string => {
  const parts: Array<string> = []
  const age = formatRelativeAge(conv.updatedMs)
  if (age.length > 0) parts.push(age)
  const ws = meaningfulWorkspaceLabel(conv.workspace, conv.id)
  if (ws.length > 0) parts.push(ws)
  return parts.join(" · ")
}

const upsertConversationChronological = (
  list: ReadonlyArray<BareConversationItem>,
  item: BareConversationItem
): ReadonlyArray<BareConversationItem> => {
  const rest = list.filter((c) => c.id !== item.id)
  return [item, ...rest].sort((a, b) => b.updatedMs - a.updatedMs)
}

const mergeConversationsChronological = (
  remote: ReadonlyArray<BareConversationItem>,
  local: ReadonlyArray<BareConversationItem>
): ReadonlyArray<BareConversationItem> => {
  const byId = new Map<string, BareConversationItem>()
  for (const item of remote) {
    byId.set(item.id, item)
  }
  for (const item of local) {
    const existing = byId.get(item.id)
    if (!existing || item.updatedMs > existing.updatedMs) {
      byId.set(item.id, item)
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedMs - a.updatedMs)
}

const isValidEmail = (raw: string): boolean => {
  const em = raw.trim()
  if (em.length < 5 || em.length > 250) return false
  const at = em.indexOf("@")
  if (at <= 0 || em.indexOf("@", at + 1) !== -1) return false
  const dot = em.lastIndexOf(".")
  if (dot <= at + 1 || dot >= em.length - 1) return false
  return !/[\s"\\]/.test(em)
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

const prefersReducedMotion = (): boolean =>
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

type BareStreamCommand =
  | Command.Command<BareMsg, ScheduleBareStreamFlush | ScheduleBareFadeSettle | HydrateBareConvex>
  | Command.Command<Component.Noop, SaveBareAssistantTurn>

interface WorkerUpdateResult {
  readonly model: BareModel
  readonly commands: ReadonlyArray<BareStreamCommand>
}

const durationBetween = (
  startedAtMs: number | undefined,
  endedAtMs: number
): number | undefined => {
  if (startedAtMs === undefined || startedAtMs <= 0 || endedAtMs < startedAtMs) {
    return undefined
  }
  return endedAtMs - startedAtMs
}

const scrollSubagentPaneToBottom = (): void => {
  if (typeof document === "undefined") return
  const run = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="bare-subagent-scroll"]')
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    if (dist < 140) {
      el.scrollTop = el.scrollHeight
    }
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run)
  } else {
    run()
  }
}

const scrollJobPaneToBottom = (): void => {
  if (typeof document === "undefined") return
  const run = () => {
    const el = document.querySelector<HTMLElement>('[data-testid="bare-job-scroll"]')
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    if (dist < 160) {
      el.scrollTop = el.scrollHeight
    }
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run)
  } else {
    run()
  }
}

const sortBareBackgroundJobs = (
  list: ReadonlyArray<BareBackgroundJobState>
): ReadonlyArray<BareBackgroundJobState> =>
  [...list].sort((a, b) => {
    if (a.status === "running" && b.status !== "running") return -1
    if (a.status !== "running" && b.status === "running") return 1
    return b.startedAtMs - a.startedAtMs
  })

const upsertBareBackgroundJobSnapshot = (
  list: ReadonlyArray<BareBackgroundJobState>,
  snap: BareBackgroundJobSnapshot
): ReadonlyArray<BareBackgroundJobState> => {
  const idx = list.findIndex((j) => j.id === snap.id)
  if (idx === -1) {
    return sortBareBackgroundJobs([
      ...list,
      {
        ...snap,
        output: "",
        outputBytes: 0,
        outputTruncated: false,
        detailLoaded: false
      }
    ])
  }
  const prev = list[idx]!
  const next = [...list]
  next[idx] = {
    ...prev,
    ...snap,
    title: snap.title || prev.title,
    command: snap.command || prev.command,
    shellId: snap.shellId || prev.shellId,
    cwd: snap.cwd || prev.cwd,
    outputPath: snap.outputPath || prev.outputPath,
    pid: snap.pid ?? prev.pid,
    exitCode: snap.exitCode ?? prev.exitCode,
    signal: snap.signal || prev.signal,
    path: snap.path || prev.path,
    model: snap.model || prev.model,
    startedAtMs: snap.startedAtMs > 0 ? snap.startedAtMs : prev.startedAtMs,
    endedAtMs: snap.endedAtMs ?? prev.endedAtMs,
    outputPreview: snap.outputPreview || prev.outputPreview,
    output: prev.output,
    outputBytes: prev.outputBytes,
    outputTruncated: prev.outputTruncated,
    detailLoaded: prev.detailLoaded
  }
  return sortBareBackgroundJobs(next)
}

const upsertBareBackgroundJobDetail = (
  list: ReadonlyArray<BareBackgroundJobState>,
  detail: BareBackgroundJobState
): ReadonlyArray<BareBackgroundJobState> => {
  const idx = list.findIndex((j) => j.id === detail.id)
  if (idx === -1) {
    return sortBareBackgroundJobs([...list, detail])
  }
  const prev = list[idx]!
  const next = [...list]
  next[idx] = {
    ...prev,
    ...detail,
    title: detail.title || prev.title,
    command: detail.command || prev.command,
    cwd: detail.cwd || prev.cwd,
    outputPath: detail.outputPath || prev.outputPath,
    outputPreview: detail.outputPreview || prev.outputPreview,
    output: detail.output.length > 0 || detail.outputBytes === 0 ? detail.output : prev.output,
    detailLoaded: true
  }
  return sortBareBackgroundJobs(next)
}

const mergeBareBackgroundJobsSync = (
  existing: ReadonlyArray<BareBackgroundJobState>,
  incoming: ReadonlyArray<BareBackgroundJobSnapshot>
): ReadonlyArray<BareBackgroundJobState> => {
  const prevById = new Map<string, BareBackgroundJobState>()
  for (const item of existing) prevById.set(item.id, item)
  const merged = incoming.map((snap) => {
    const prev = prevById.get(snap.id)
    if (!prev) {
      return {
        ...snap,
        output: "",
        outputBytes: 0,
        outputTruncated: false,
        detailLoaded: false
      }
    }
    return {
      ...prev,
      ...snap,
      title: snap.title || prev.title,
      command: snap.command || prev.command,
      shellId: snap.shellId || prev.shellId,
      cwd: snap.cwd || prev.cwd,
      outputPath: snap.outputPath || prev.outputPath,
      pid: snap.pid ?? prev.pid,
      exitCode: snap.exitCode ?? prev.exitCode,
      signal: snap.signal || prev.signal,
      outputPreview: snap.outputPreview || prev.outputPreview,
      output: prev.output,
      outputBytes: prev.outputBytes,
      outputTruncated: prev.outputTruncated,
      detailLoaded: prev.detailLoaded
    }
  })
  return sortBareBackgroundJobs(merged)
}

const upsertBareSubagentSnapshot = (
  list: ReadonlyArray<BareSubagentState>,
  snap: BareSubagentSnapshot
): ReadonlyArray<BareSubagentState> => {
  const idx = list.findIndex((s) => s.id === snap.id)
  if (idx === -1) {
    return [
      ...list,
      {
        ...snap,
        activity: []
      }
    ].sort((a, b) => a.startedAtMs - b.startedAtMs)
  }
  const existing = list[idx]!
  const merged: BareSubagentState = {
    ...existing,
    ...snap,
    prompt: snap.prompt.length > 0 ? snap.prompt : existing.prompt,
    reply: snap.reply.length > 0 ? snap.reply : existing.reply,
    directory: snap.directory.length > 0 ? snap.directory : existing.directory,
    startedAtMs:
      existing.startedAtMs > 0 && snap.startedAtMs > 0
        ? Math.min(existing.startedAtMs, snap.startedAtMs)
        : snap.startedAtMs || existing.startedAtMs,
    toolCount: Math.max(existing.toolCount, snap.toolCount),
    activity: existing.activity
  }
  const next = [...list]
  next[idx] = merged
  return next
}

const upsertBareSubagentDetail = (
  list: ReadonlyArray<BareSubagentState>,
  detail: BareSubagentState
): ReadonlyArray<BareSubagentState> => {
  const idx = list.findIndex((s) => s.id === detail.id)
  if (idx === -1) {
    return [...list, detail].sort((a, b) => a.startedAtMs - b.startedAtMs)
  }
  const existing = list[idx]!
  const next = [...list]
  next[idx] = {
    ...existing,
    ...detail,
    prompt: detail.prompt.length > 0 ? detail.prompt : existing.prompt,
    reply: detail.reply.length > 0 ? detail.reply : existing.reply,
    activity: detail.activity.length > 0 ? [...detail.activity] : existing.activity
  }
  return next
}

const applyDeltaToSubagent = (
  sub: BareSubagentState,
  delta: BareSubagentActivityDelta,
  at: number
): BareSubagentState => {
  const activity = [...sub.activity]
  let reply = sub.reply
  let directory = sub.directory
  let status = sub.status
  let errorText = sub.errorText
  let currentAction = sub.currentAction
  let toolCount = sub.toolCount
  let endedAtMs = sub.endedAtMs
  let waitingPermission = sub.waitingPermission

  const promoteSubReply = () => {
    const trimmed = reply.trim()
    if (trimmed.length > 0) {
      activity.push({
        id: `${sub.id}-said-${activity.length + 1}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    reply = ""
  }

  switch (delta.kind) {
    case "thought": {
      if (delta.text.length === 0) return sub
      if (reply.length > 0) promoteSubReply()
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${delta.text}`
        }
      } else {
        activity.push({
          id: `${sub.id}-th-${activity.length + 1}`,
          kind: "thought",
          text: delta.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      currentAction = "Thinking…"
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (reply.length > 0) promoteSubReply()
      const id = delta.id || `${sub.id}-cmd-${activity.length + 1}`
      activity.push({
        id,
        kind: "command",
        command: delta.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      toolCount += 1
      currentAction = delta.command || "Working…"
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      const id = delta.id
      let matched = id.length > 0 ? activity.findIndex((it) => it.id === id) : -1
      if (matched === -1) {
        for (let i = activity.length - 1; i >= 0; i -= 1) {
          const it = activity[i]
          if (it && it.kind === "command" && it.running === true) {
            matched = i
            if (it.command === delta.command) break
          }
        }
      }
      if (matched >= 0) {
        const cur = activity[matched]!
        const dur = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: delta.command || cur.command || "command",
          exit: delta.exit,
          timedOut: delta.timedOut,
          output: delta.output,
          running: false,
          ...(dur !== undefined ? { durationMs: dur } : {})
        }
      } else {
        activity.push({
          id: id || `${sub.id}-cmd-${activity.length + 1}`,
          kind: "command",
          command: delta.command || "command",
          exit: delta.exit,
          timedOut: delta.timedOut,
          output: delta.output,
          running: false
        })
      }
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (reply.length > 0) promoteSubReply()
      activity.push({
        id: delta.id || `${sub.id}-view-${activity.length + 1}`,
        kind: "view",
        path: delta.path,
        found: delta.found,
        running: false
      })
      toolCount += 1
      break
    }
    case "reply": {
      if (delta.text.length === 0) return sub
      closeRunningThoughts(activity, at)
      reply += delta.text
      currentAction = "Responding…"
      break
    }
    case "moved": {
      if (delta.directory.length > 0) directory = delta.directory
      break
    }
    case "status": {
      status = delta.status
      if (delta.status === "running") {
        endedAtMs = null
        if (!currentAction) currentAction = "Working…"
      } else {
        closeRunningThoughts(activity, at)
        const interrupted = delta.status === "stopped"
        for (let i = 0; i < activity.length; i += 1) {
          const it = activity[i]
          if (it && it.running === true) {
            activity[i] = {
              ...it,
              running: false,
              ...(interrupted ? { interrupted: true } : {})
            }
          }
        }
        endedAtMs = at > 0 ? at : Date.now()
        currentAction = ""
        waitingPermission = false
        if (delta.errorText && delta.errorText.length > 0) {
          errorText = delta.errorText
        }
      }
      break
    }
  }

  return {
    ...sub,
    directory,
    status,
    errorText,
    currentAction,
    toolCount,
    endedAtMs,
    waitingPermission,
    reply,
    activity
  }
}

const syncSubagentsOntoMessages = (
  messages: ReadonlyArray<BareMessage>,
  subagents: ReadonlyArray<BareSubagentState>,
  nowMs: number
): ReadonlyArray<BareMessage> => {
  if (subagents.length === 0 || messages.length === 0) return messages
  const byId = new Map<string, BareSubagentState>()
  for (const s of subagents) byId.set(s.id, s)

  let anyChanged = false
  const nextMessages = messages.map((msg) => {
    if (msg.role !== "assistant" || msg.activity.length === 0) return msg
    let msgChanged = false
    const nextActivity = msg.activity.map((item) => {
      if (item.kind !== "subagent" || !item.subagentId) return item
      const live = byId.get(item.subagentId)
      if (!live) return item
      const isRunning = live.status === "running"
      const endRef = live.endedAtMs ?? (isRunning ? nowMs : null)
      const dur =
        live.startedAtMs > 0 && endRef !== null && endRef >= live.startedAtMs
          ? endRef - live.startedAtMs
          : item.durationMs
      if (
        item.running === isRunning &&
        item.status === live.status &&
        item.directory === live.directory &&
        item.toolCount === live.toolCount &&
        item.currentAction === live.currentAction &&
        item.waitingPermission === live.waitingPermission &&
        item.durationMs === dur
      ) {
        return item
      }
      msgChanged = true
      return {
        ...item,
        agent: live.agent || item.agent,
        description: live.description || item.description,
        directory: live.directory || item.directory,
        status: live.status,
        running: isRunning,
        interrupted: live.status === "stopped",
        toolCount: live.toolCount,
        currentAction: live.currentAction,
        waitingPermission: live.waitingPermission,
        ...(live.startedAtMs > 0 ? { startedAtMs: live.startedAtMs } : {}),
        ...(dur !== undefined ? { durationMs: dur } : {})
      }
    })
    if (!msgChanged) return msg
    anyChanged = true
    return { ...msg, activity: nextActivity }
  })
  return anyChanged ? nextMessages : messages
}

const closeRunningThoughts = (items: Array<ActivityItem>, at: number): void => {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (item && item.kind === "thought" && item.running === true) {
      const durationMs = durationBetween(item.startedAtMs, at)
      items[i] = {
        ...item,
        running: false,
        ...(durationMs !== undefined ? { durationMs } : {})
      }
    }
  }
}

const flushMessagesForStash = (
  messages: ReadonlyArray<BareMessage>
): ReadonlyArray<BareMessage> => {
  if (messages.length === 0) return messages
  const lastIdx = messages.length - 1
  const last = messages[lastIdx]
  if (!last || last.role !== "assistant") return messages
  scanByMessageId.delete(last.id)
  if (last.text === last.rawText) return messages
  const next = [...messages]
  next[lastIdx] = { ...last, text: last.rawText }
  return next
}

const stashForegroundIfBusy = (
  model: BareModel
): Readonly<Record<string, BareThreadSnapshot>> => {
  const preserveOfflineThread =
    model.authState === "local_only" && model.messages.length > 0
  if (
    model.conversationId.length === 0 ||
    (!model.submitting && !model.streaming && !preserveOfflineThread)
  ) {
    return model.backgroundThreads
  }
  return {
    ...model.backgroundThreads,
    [model.conversationId]: {
      conversationId: model.conversationId,
      activeTurnId: model.activeTurnId,
      submitting: model.submitting,
      streaming: model.streaming,
      cwd: model.cwd,
      lastSyncedSeq: model.lastSyncedSeq,
      messages: flushMessagesForStash(model.messages)
    }
  }
}

const omitBackgroundThread = (
  threads: Readonly<Record<string, BareThreadSnapshot>>,
  conversationId: string
): Readonly<Record<string, BareThreadSnapshot>> => {
  if (!(conversationId in threads)) return threads
  const next: Record<string, BareThreadSnapshot> = {}
  for (const [key, val] of Object.entries(threads)) {
    if (key !== conversationId) next[key] = val
  }
  return next
}

type BareTurnWorkerEvent = Extract<
  BareWorkerEvent,
  {
    readonly kind:
      | "turn_started"
      | "thought"
      | "ask"
      | "command"
      | "view"
      | "reply"
      | "subagent_spawned"
      | "fire_loop_halted"
      | "ended"
  }
>

const applyBackgroundWorkerEvent = (
  model: BareModel,
  targetConvId: string,
  event: BareTurnWorkerEvent,
  at: number
): WorkerUpdateResult => {
  let bg = model.backgroundThreads[targetConvId]
  if (event.kind === "turn_started") {
    if (bg?.streaming) return { model, commands: [] }
    const assistantSeq = model.nextSeq + 1
    const turnId = generateBareUuid()
    const baseMessages = bg ? bg.messages : []
    const nextBg: BareThreadSnapshot = {
      conversationId: targetConvId,
      activeTurnId: turnId,
      submitting: false,
      streaming: true,
      cwd: bg?.cwd ?? model.cwd,
      lastSyncedSeq: bg?.lastSyncedSeq ?? 0,
      messages: [
        ...baseMessages,
        {
          id: `msg-${assistantSeq}`,
          role: "assistant",
          text: "",
          rawText: "",
          activity: [],
          errorText: "",
          startedAtMs: at > 0 ? at : Date.now(),
          durationMs: null,
          streaming: true,
          fadeActive: false
        }
      ]
    }
    return {
      model: {
        ...model,
        nextSeq: assistantSeq,
        backgroundThreads: {
          ...model.backgroundThreads,
          [targetConvId]: nextBg
        }
      },
      commands: []
    }
  }
  if (!bg || bg.messages.length === 0) return { model, commands: [] }
  const lastIdx = bg.messages.length - 1
  const last = bg.messages[lastIdx]
  if (!last || last.role !== "assistant") return { model, commands: [] }

  let nextSeq = model.nextSeq
  const activity = [...last.activity]
  let replyText = last.text
  let replyRawText = last.rawText
  let errorText = last.errorText
  const startedAtMs = last.startedAtMs > 0 ? last.startedAtMs : at
  let firstTokenAtMs = last.firstTokenAtMs
  let durationMs = last.durationMs
  let messageModel = last.model
  let messageStats = last.stats
  let streaming = last.streaming
  let submitting = bg.submitting
  let activeTurnId = bg.activeTurnId
  const commands: Array<BareStreamCommand> = []

  const promoteInterimReply = () => {
    const trimmed = replyRawText.trim()
    if (trimmed.length > 0) {
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    replyText = ""
    replyRawText = ""
  }

  switch (event.kind) {
    case "thought": {
      if (event.text.length === 0) return { model, commands: [] }
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (model.authState === "signed_in") {
        queueBareStreamDelta(bg.conversationId, bg.activeTurnId, "thinking_delta", event.text)
      }
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${event.text}`
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "thought",
          text: event.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "command",
        command: event.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      let matched = -1
      for (let i = activity.length - 1; i >= 0; i -= 1) {
        const item = activity[i]
        if (item && item.kind === "command" && item.running === true) {
          if (item.command === event.command || matched === -1) {
            matched = i
            if (item.command === event.command) break
          }
        }
      }
      if (matched !== -1) {
        const cur = activity[matched]!
        const itemDuration = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: event.command || cur.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false,
          ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "command",
          command: event.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false
        })
      }
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "view",
        path: event.path,
        found: event.found,
        running: false
      })
      break
    }
    case "subagent_spawned": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const ticketItemId = `act-sub-t${event.ticket}`
      const isRealSession = event.id.startsWith("ses_")
      const isRunning = event.status === "running"
      let existingIdx = activity.findIndex(
        (it) =>
          it.kind === "subagent" &&
          (it.id === ticketItemId || (isRealSession && it.subagentId === event.id))
      )
      const nextItem: ActivityItem = {
        id: existingIdx >= 0 ? activity[existingIdx]!.id : ticketItemId,
        kind: "subagent",
        ...(isRealSession ? { subagentId: event.id } : {}),
        agent: event.agent,
        description: event.description,
        directory: event.directory,
        status: event.status,
        running: isRunning,
        ...(event.output.length > 0 ? { output: event.output } : {}),
        ...(at > 0
          ? {
              startedAtMs:
                existingIdx >= 0 && activity[existingIdx]!.startedAtMs
                  ? activity[existingIdx]!.startedAtMs
                  : at
            }
          : {})
      }
      if (existingIdx >= 0) {
        activity[existingIdx] = { ...activity[existingIdx]!, ...nextItem }
      } else {
        activity.push(nextItem)
      }
      break
    }
    case "reply": {
      if (event.text.length === 0) return { model, commands: [] }
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (model.authState === "signed_in") {
        queueBareStreamDelta(bg.conversationId, bg.activeTurnId, "text_delta", event.text)
      }
      closeRunningThoughts(activity, at)
      replyRawText += event.text
      replyText = replyRawText
      break
    }
    case "fire_loop_halted": {
      closeRunningThoughts(activity, at)
      break
    }
    case "ended": {
      clearBareStreamDeltaBuffer(bg.conversationId)
      closeRunningThoughts(activity, at)
      replyText = replyRawText
      streaming = false
      submitting = false
      const interrupted = event.ending === "interrupted" || event.ending === "stopped"
      for (let i = 0; i < activity.length; i += 1) {
        const item = activity[i]
        if (item && item.running === true && item.kind !== "subagent") {
          const itemDuration = durationBetween(item.startedAtMs, at)
          activity[i] = {
            ...item,
            running: false,
            ...(interrupted ? { interrupted: true } : {}),
            ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
          }
        }
      }
      const turnDuration = durationBetween(startedAtMs, at)
      if (turnDuration !== undefined) {
        durationMs = turnDuration
      }
      const fallbackTtftMs =
        firstTokenAtMs !== undefined && startedAtMs > 0 && firstTokenAtMs >= startedAtMs
          ? Math.round(firstTokenAtMs - startedAtMs)
          : 0
      const resolvedModel = event.stats?.model || messageModel || model.selectedModel
      messageModel = resolvedModel
      if (event.stats !== undefined) {
        messageStats = {
          ...event.stats,
          model: resolvedModel,
          ttftMs: event.stats.ttftMs > 0 ? event.stats.ttftMs : fallbackTtftMs
        }
      } else if (fallbackTtftMs > 0) {
        messageStats = {
          model: resolvedModel,
          ttftMs: fallbackTtftMs,
          decodeMs: Math.max(1, turnDuration ?? 1),
          outputTokens: 0,
          tokPerSec: 0
        }
      }
      writeCachedBareMsgStats(bg.conversationId, replyText, messageStats)
      const isErr =
        event.ending === "error" ||
        event.ending === "failed" ||
        event.ending === "usage_limit" ||
        event.ending === "auth_required"
      const endedNote = event.text.trim()
      if (isErr && endedNote.length > 0) {
        errorText = endedNote
      } else if (interrupted && endedNote.length > 0 && replyText.trim().length === 0) {
        errorText = endedNote
      }
      const isQuietAckBg =
        event.ending === "acknowledged" &&
        replyText.trim().length === 0 &&
        errorText.trim().length === 0 &&
        !activity.some((item) => item.kind !== "thought")
      if (isQuietAckBg) {
        activeTurnId = ""
        return {
          model: {
            ...model,
            nextSeq,
            backgroundThreads: {
              ...model.backgroundThreads,
              [targetConvId]: {
                ...bg,
                activeTurnId: "",
                submitting: false,
                streaming: false,
                messages: bg.messages.slice(0, lastIdx)
              }
            }
          },
          commands
        }
      }
      if (model.authState === "signed_in" && bg.conversationId.length > 0 && bg.activeTurnId.length > 0) {
        commands.push(
          SaveBareAssistantTurn.make({
            conversationId: bg.conversationId,
            turnId: bg.activeTurnId,
            text: replyText,
            activity,
            errorText,
            ending: event.ending,
            cwd: bg.cwd,
            model: model.selectedModel
          })
        )
      }
      notifyVoiceDispatchedOutcome(bg.conversationId, {
        ending: event.ending,
        replyText,
        errorText
      })
      activeTurnId = ""
      break
    }
  }

  const nextMessages = [...bg.messages]
  nextMessages[lastIdx] = {
    ...last,
    text: replyText,
    rawText: replyRawText,
    activity,
    errorText,
    startedAtMs,
    ...(firstTokenAtMs !== undefined ? { firstTokenAtMs } : {}),
    durationMs,
    ...(messageModel !== undefined ? { model: messageModel } : {}),
    ...(messageStats !== undefined ? { stats: messageStats } : {}),
    streaming,
    fadeActive: false
  }

  const nextConversations =
    event.kind === "ended" && bg.conversationId.length > 0
      ? (() => {
          const existing = model.conversations.find((c) => c.id === bg.conversationId)
          if (!existing) return model.conversations
          return upsertConversationChronological(model.conversations, {
            ...existing,
            updatedMs: at > 0 ? at : Date.now()
          })
        })()
      : model.conversations

  return {
    model: {
      ...model,
      conversations: nextConversations,
      nextSeq,
      backgroundThreads: {
        ...model.backgroundThreads,
        [targetConvId]: {
          ...bg,
          activeTurnId,
          submitting,
          streaming,
          messages: nextMessages
        }
      }
    },
    commands
  }
}

const normalizeWakeupTextForMatch = (raw: string): string =>
  raw.replace(/\s+/g, " ").trim()

const reconcileAutonomousWakeups = (
  model: BareModel,
  conversationId: string,
  wakeups: ReadonlyArray<BareAutonomousWakeup>,
  at: number
): WorkerUpdateResult => {
  if (wakeups.length === 0) {
    return { model, commands: [] }
  }
  const nextMessages = [...model.messages]
  const commands: Array<BareStreamCommand> = []
  let addedAny = false
  let latestMs = 0

  for (const w of wakeups) {
    if (
      (w.acknowledgedQuietly === true || w.ending === "acknowledged") &&
      w.text.trim().length === 0 &&
      w.errorText.trim().length === 0 &&
      !w.activity.some((item) => item.kind !== "thought")
    ) {
      continue
    }
    const turnId = `oc-wakeup-${w.id}`
    const convexMsgId = `convex-a-${turnId}`
    const localMsgId = `msg-wakeup-${w.id}`
    const normText = normalizeWakeupTextForMatch(w.text)
    const normErr = normalizeWakeupTextForMatch(w.errorText)
    const alreadyPresent = nextMessages.some((m) => {
      if (m.role !== "assistant") return false
      if (m.id === convexMsgId || m.id === localMsgId) return true
      if (normText.length > 0 && normalizeWakeupTextForMatch(m.text) === normText) return true
      if (
        normText.length === 0 &&
        normErr.length > 0 &&
        normalizeWakeupTextForMatch(m.errorText) === normErr
      ) {
        return true
      }
      return false
    })
    if (alreadyPresent) continue

    nextMessages.push({
      id: localMsgId,
      role: "assistant",
      text: w.text,
      rawText: w.text,
      activity: [...w.activity],
      errorText: w.errorText,
      startedAtMs: w.createdMs > 0 ? w.createdMs : at > 0 ? at : Date.now(),
      durationMs: w.durationMs,
      streaming: false,
      fadeActive: false
    })
    addedAny = true
    if (w.createdMs > latestMs) latestMs = w.createdMs

    if (model.authState === "signed_in" && conversationId.length > 0) {
      commands.push(
        SaveBareAssistantTurn.make({
          conversationId,
          turnId,
          text: w.text,
          activity: w.activity,
          errorText: w.errorText,
          ending: w.ending || "finished",
          cwd: model.cwd,
          model: model.selectedModel
        })
      )
    }
  }

  if (!addedAny) {
    return { model: { ...model, pendingWakeups: null }, commands: [] }
  }

  scrollThreadToBottom(false, true)
  const nextConversations =
    conversationId.length > 0
      ? (() => {
          const existing = model.conversations.find((c) => c.id === conversationId)
          if (!existing) return model.conversations
          const nextUpdated = Math.max(existing.updatedMs, latestMs > 0 ? latestMs : at > 0 ? at : Date.now())
          if (nextUpdated <= existing.updatedMs) return model.conversations
          return upsertConversationChronological(model.conversations, {
            ...existing,
            updatedMs: nextUpdated
          })
        })()
      : model.conversations

  return {
    model: {
      ...model,
      messages: syncSubagentsOntoMessages(nextMessages, model.subagents, at),
      nextSeq: Math.max(model.nextSeq, nextMessages.length + 1),
      conversations: nextConversations,
      pendingWakeups: null
    },
    commands
  }
}

const openAutonomousAssistantTurn = (model: BareModel, at: number): BareModel => {
  const assistantSeq = model.nextSeq + 1
  const turnId = generateBareUuid()
  const nextMessages: ReadonlyArray<BareMessage> = [
    ...model.messages,
    {
      id: `msg-${assistantSeq}`,
      role: "assistant",
      text: "",
      rawText: "",
      activity: [],
      errorText: "",
      startedAtMs: at > 0 ? at : Date.now(),
      durationMs: null,
      streaming: true,
      fadeActive: true
    }
  ]
  scrollThreadToBottom(false, true)
  return {
    ...model,
    activeTurnId: turnId,
    streaming: true,
    nextSeq: assistantSeq,
    lastDeliveryAt: -1,
    idleTimerArmed: false,
    idleFlushDueAt: 0,
    flushGen: model.flushGen + 1,
    messages: nextMessages
  }
}
const applyWorkerEvent = (
  model: BareModel,
  event: BareWorkerEvent,
  at: number
): WorkerUpdateResult => {
  if (event.kind === "creditsRefresh") {
    return { model, commands: [] }
  }
  if (event.kind === "auth") {
    if (event.state === "signed_in") {
      const changedAccount =
        event.accountId.length > 0 && event.accountId !== model.hydratedAccountId
      const shouldHydrate =
        changedAccount && model.messages.length === 0 && !model.streaming && !model.submitting
      const nextModel: BareModel = {
        ...model,
        authState: "signed_in",
        authAccountId: event.accountId,
        authEmail: event.email,
        authLabel: event.label,
        loginPendingAction: "none" as const,
        loginError: null,
        loginInfo: null,
        loginCode: "",
        ...(changedAccount
          ? {
              hydratedAccountId: event.accountId,
              conversationsLoading: shouldHydrate
            }
          : {})
      }
      queueMicrotask(() => focusBareInput(true))
      return {
        model: nextModel,
        commands: shouldHydrate ? [HydrateBareConvex.make({ accountId: event.accountId })] : []
      }
    }

    if (event.state === "local_only") {
      if (!isElectronLocalModelHost()) {
        return { model, commands: [] }
      }
      const nextSelected = isLocalPsionicModel(model.selectedModel)
        ? model.selectedModel
        : "psionic/inkling-2-mini"
      const hasLocalOption = model.availableModels.some((m) => isLocalPsionicModel(m.id))
      const nextModels = hasLocalOption
        ? model.availableModels
        : [
            ...model.availableModels,
            {
              id: "psionic/inkling-2-mini",
              name: "Inkling 2 Mini (Local · $0)",
              contextLimit: model.localModel?.effectiveContextTokens ?? 32768,
              outputLimit: Math.min(
                8192,
                Math.floor((model.localModel?.effectiveContextTokens ?? 32768) / 4)
              )
            }
          ]
      queueMicrotask(() => focusBareInput(true))
      return {
        model: {
          ...model,
          authState: "local_only",
          authAccountId: "",
          authEmail: "",
          authLabel: event.label || "Local Mode",
          selectedModel: nextSelected,
          availableModels: nextModels,
          loginPendingAction: "none" as const,
          loginError: null,
          loginInfo: null,
          loginCode: "",
          credits: EMPTY_BARE_CREDITS,
          creditsClaimModalOpen: false,
          conversationsLoading: false
        },
        commands: []
      }
    }

    if (event.state === "checking") {
      if (model.authState === "local_only") {
        return { model, commands: [] }
      }
      return {
        model: { ...model, authState: "checking" },
        commands: []
      }
    }

    // Never evict an active local-only offline session on background WorkOS sign-out notices.
    if (model.authState === "local_only") {
      return { model, commands: [] }
    }

    // Signed out: wipe live session state and strictly re-lock to the WorkOS Login Gate.
    clearBareStreamDeltaBuffer()
    defaultConvexSync.clearToken()
    scanByMessageId.clear()
    queueMicrotask(() => focusLoginField("login-email-input"))
    return {
      model: {
        ...model,
        authState: "signed_out",
        authAccountId: "",
        authEmail: "",
        authLabel: "",
        loginScreen: "email",
        loginCode: "",
        loginPendingAction: "none" as const,
        loginError: null,
        loginInfo: null,
        credits: EMPTY_BARE_CREDITS,
        creditsClaimBusy: false,
        creditsClaimError: null,
        creditsClaimInfo: null,
        creditsClaimDismissed: false,
        creditsClaimModalOpen: false,
        conversationId: "",
        activeTurnId: "",
        hydratedAccountId: "",
        lastSyncedSeq: 0,
        conversations: [],
        conversationsLoading: false,
        loadingConversationId: "",
        conversationLoadGen: model.conversationLoadGen + 1,
        draft: "",
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: model.attachmentGen + 1,
        draggingImages: false,
        submitting: false,
        streaming: false,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: model.flushGen + 1,
        messages: [],
        backgroundThreads: {},
        subagents: [],
        activeSubagentId: null,
        jobs: [],
        activeJobId: null,
        jobsStripExpanded: null,
        jobStoppingId: null,
        jobLoadingId: null,
        rightPaneMode: "closed" as const,
        rightPaneExpanded: false,
        subagentsStripExpanded: null,
        subagentDraft: "",
        subagentSubmitting: false,
        subagentStoppingId: null,
        subagentClockMs: 0,
        pendingWakeups: null
      },
      commands: []
    }
  }

  if (event.kind === "cwd") {
    const nextCwd = event.cwd.trim()
    const nextRecent = event.recentCwds.filter((p) => p.trim().length > 0)
    return {
      model: {
        ...model,
        cwd: nextCwd.length > 0 ? nextCwd : model.cwd,
        recentCwds:
          nextRecent.length > 0
            ? nextRecent
            : nextCwd.length > 0
              ? [nextCwd]
              : model.recentCwds
      },
      commands: []
    }
  }

  if (event.kind === "update") {
    return {
      model: {
        ...model,
        updateState: event.state
      },
      commands: []
    }
  }

  if (event.kind === "appVersion") {
    return {
      model: {
        ...model,
        appVersion: event.version
      },
      commands: []
    }
  }

  if (event.kind === "colorTheme") {
    if (model.previewColorTheme === null && !model.pinnedPreviewColorTheme) {
      applyColorTheme(event.colorTheme, { persist: true })
    }
    return {
      model: {
        ...model,
        colorTheme: event.colorTheme
      },
      commands: []
    }
  }

  // Strict auth gate: never process or display inference/worker events while unauthenticated.
  if (!isBareInteractiveAuth(model.authState)) {
    return { model, commands: [] }
  }

  if (event.kind === "subagent_update") {
    const nextSubagents = upsertBareSubagentSnapshot(model.subagents, event.subagent)
    const nextMessages = syncSubagentsOntoMessages(model.messages, nextSubagents, at > 0 ? at : Date.now())
    return {
      model: {
        ...model,
        subagents: nextSubagents,
        messages: nextMessages,
        ...(model.subagentStoppingId === event.subagent.id && event.subagent.status !== "running"
          ? { subagentStoppingId: null }
          : {})
      },
      commands: []
    }
  }

  if (event.kind === "subagent_activity") {
    const idx = model.subagents.findIndex((s) => s.id === event.subagentId)
    if (idx === -1) return { model, commands: [] }
    const updated = applyDeltaToSubagent(model.subagents[idx]!, event.delta, at)
    const nextSubagents = [...model.subagents]
    nextSubagents[idx] = updated
    const nextMessages = syncSubagentsOntoMessages(model.messages, nextSubagents, at > 0 ? at : Date.now())
    if (model.activeSubagentId === event.subagentId) {
      scrollSubagentPaneToBottom()
    }
    return {
      model: {
        ...model,
        subagents: nextSubagents,
        messages: nextMessages
      },
      commands: []
    }
  }

  if (event.kind === "subagents_sync") {
    const nextSubagents = [...event.subagents].sort((a, b) => a.startedAtMs - b.startedAtMs)
    const nextMessages = syncSubagentsOntoMessages(model.messages, nextSubagents, at > 0 ? at : Date.now())
    const activeStillPresent =
      model.activeSubagentId !== null &&
      nextSubagents.some((s) => s.id === model.activeSubagentId)
    return {
      model: {
        ...model,
        subagents: nextSubagents,
        activeSubagentId: activeStillPresent ? model.activeSubagentId : null,
        rightPaneMode:
          !activeStillPresent && model.rightPaneMode === "subagent"
            ? ("closed" as const)
            : model.rightPaneMode,
        messages: nextMessages
      },
      commands: []
    }
  }

  if (event.kind === "job_update") {
    const prevJob = model.jobs.find((j) => j.id === event.job.id)
    const nextJobs = upsertBareBackgroundJobSnapshot(model.jobs, event.job)
    const isViewingThisJob =
      model.rightPaneMode === "jobs" && model.activeJobId === event.job.id
    const transitionedToTerminal =
      prevJob?.status === "running" && event.job.status !== "running"
    const previewChanged =
      event.job.outputPreview.length > 0 &&
      event.job.outputPreview !== (prevJob?.outputPreview ?? "")
    const shouldRefreshDetail = isViewingThisJob && (transitionedToTerminal || previewChanged)
    return {
      model: {
        ...model,
        jobs: nextJobs,
        ...(model.jobStoppingId === event.job.id && event.job.status !== "running"
          ? { jobStoppingId: null }
          : {})
      },
      commands: shouldRefreshDetail
        ? [fetchBareJobDetailCmd.make({ jobId: event.job.id })]
        : []
    }
  }

  if (event.kind === "jobs_sync") {
    const nextJobs = mergeBareBackgroundJobsSync(model.jobs, event.jobs)
    const activeStillPresent =
      model.activeJobId !== null && nextJobs.some((j) => j.id === model.activeJobId)
    return {
      model: {
        ...model,
        jobs: nextJobs,
        activeJobId: activeStillPresent ? model.activeJobId : null,
        rightPaneMode:
          !activeStillPresent && model.rightPaneMode === "jobs"
            ? ("closed" as const)
            : model.rightPaneMode
      },
      commands: []
    }
  }

  if (event.kind === "session_wakeups_sync") {
    if (event.wakeups.length === 0) {
      return { model, commands: [] }
    }
    const targetConvId = event.conversationId.trim()
    // Background wakeup for a different conversation: persist to Convex without touching the visible thread.
    if (
      targetConvId.length > 0 &&
      model.conversationId.length > 0 &&
      targetConvId !== model.conversationId
    ) {
      const nonQuietWakeups = event.wakeups.filter(
        (w) =>
          !(
            (w.acknowledgedQuietly === true || w.ending === "acknowledged") &&
            w.text.trim().length === 0 &&
            w.errorText.trim().length === 0 &&
            !w.activity.some((item) => item.kind !== "thought")
          )
      )
      if (nonQuietWakeups.length === 0) {
        return { model, commands: [] }
      }
      const commands: Array<BareStreamCommand> =
        model.authState === "signed_in"
          ? nonQuietWakeups.map((w) =>
              SaveBareAssistantTurn.make({
                conversationId: targetConvId,
                turnId: `oc-wakeup-${w.id}`,
                text: w.text,
                activity: w.activity,
                errorText: w.errorText,
                ending: w.ending || "finished",
                cwd: model.cwd,
                model: model.selectedModel
              })
            )
          : []
      const latestMs = nonQuietWakeups.reduce((acc, w) => Math.max(acc, w.createdMs), 0)
      const existing = model.conversations.find((c) => c.id === targetConvId)
      const nextConversations =
        existing !== undefined
          ? upsertConversationChronological(model.conversations, {
              ...existing,
              updatedMs: Math.max(existing.updatedMs, latestMs > 0 ? latestMs : at > 0 ? at : Date.now())
            })
          : model.conversations
      return {
        model: { ...model, conversations: nextConversations },
        commands
      }
    }
    const activeConvId = targetConvId || model.conversationId
    // Wait until Convex history finishes loading so we deduplicate accurately against saved messages.
    if (
      model.loadingConversationId.length > 0 ||
      (model.messages.length === 0 && activeConvId.length > 0)
    ) {
      return {
        model: {
          ...model,
          pendingWakeups: {
            conversationId: activeConvId,
            wakeups: [...event.wakeups]
          }
        },
        commands: []
      }
    }
    if (model.streaming || model.submitting) {
      return { model, commands: [] }
    }
    return reconcileAutonomousWakeups(model, activeConvId, event.wakeups, at)
  }

  const evConvId = event.conversationId?.trim() ?? ""
  if (evConvId.length > 0 && evConvId !== model.conversationId) {
    return applyBackgroundWorkerEvent(model, evConvId, event, at)
  }
  if (
    evConvId.length === 0 &&
    event.kind !== "turn_started" &&
    !model.streaming &&
    !model.submitting
  ) {
    const activeBg = Object.values(model.backgroundThreads).find(
      (thread) => thread.streaming || thread.submitting
    )
    if (activeBg) {
      return applyBackgroundWorkerEvent(model, activeBg.conversationId, event, at)
    }
  }

  if (event.kind === "turn_started") {
    if (model.streaming) {
      return { model, commands: [] }
    }
    return {
      model: openAutonomousAssistantTurn(model, at),
      commands: []
    }
  }

  // Belt-and-suspenders: if an autonomous parent wakeup streams content without a preceding
  // `turn_started` event, open a fresh streaming assistant turn with a fresh `activeTurnId` so it
  // never mutates a finished message or skips Convex persistence on `ended`.
  const workingModel =
    !model.streaming &&
    (event.kind === "thought" ||
      event.kind === "reply" ||
      event.kind === "ask" ||
      event.kind === "subagent_spawned")
      ? openAutonomousAssistantTurn(model, at)
      : model

  if (workingModel.messages.length === 0) return { model: workingModel, commands: [] }
  const lastIdx = workingModel.messages.length - 1
  const last = workingModel.messages[lastIdx]
  if (!last || last.role !== "assistant") return { model: workingModel, commands: [] }

  let nextSeq = workingModel.nextSeq
  let lastDeliveryAt = workingModel.lastDeliveryAt
  let flushGen = workingModel.flushGen
  let idleTimerArmed = workingModel.idleTimerArmed
  let idleFlushDueAt = workingModel.idleFlushDueAt
  const activity = [...last.activity]
  let nextSubagents: ReadonlyArray<BareSubagentState> = workingModel.subagents
  let replyText = last.text
  let replyRawText = last.rawText
  let errorText = last.errorText
  const startedAtMs = last.startedAtMs > 0 ? last.startedAtMs : at
  let firstTokenAtMs = last.firstTokenAtMs
  let durationMs = last.durationMs
  let messageModel = last.model
  let messageStats = last.stats
  let streaming = last.streaming
  let fadeActive = last.fadeActive
  const commands: Array<BareStreamCommand> = []
  let shouldScroll = false
  let smoothScroll = false

  const promoteInterimReply = () => {
    const trimmed = replyRawText.trim()
    if (trimmed.length > 0) {
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    replyText = ""
    replyRawText = ""
    scanByMessageId.delete(last.id)
    lastDeliveryAt = -1
    idleFlushDueAt = 0
  }

  switch (event.kind) {
    case "thought": {
      if (event.text.length === 0) return { model: workingModel, commands: [] }
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (workingModel.authState === "signed_in") {
        queueBareStreamDelta(
          workingModel.conversationId,
          workingModel.activeTurnId,
          "thinking_delta",
          event.text
        )
      }
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const tail = activity[activity.length - 1]
      if (tail && tail.kind === "thought" && tail.running === true) {
        activity[activity.length - 1] = {
          ...tail,
          text: `${tail.text ?? ""}${event.text}`
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "thought",
          text: event.text,
          running: true,
          ...(at > 0 ? { startedAtMs: at } : {})
        })
      }
      shouldScroll = true
      break
    }
    case "ask": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "command",
        command: event.command || "command",
        output: "",
        running: true,
        ...(at > 0 ? { startedAtMs: at } : {})
      })
      shouldScroll = true
      break
    }
    case "command": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      let matched = -1
      for (let i = activity.length - 1; i >= 0; i -= 1) {
        const item = activity[i]
        if (item && item.kind === "command" && item.running === true) {
          if (item.command === event.command || matched === -1) {
            matched = i
            if (item.command === event.command) break
          }
        }
      }
      if (matched !== -1) {
        const cur = activity[matched]!
        const itemDuration = durationBetween(cur.startedAtMs, at)
        activity[matched] = {
          ...cur,
          command: event.command || cur.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false,
          ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
        }
      } else {
        nextSeq += 1
        activity.push({
          id: `act-${nextSeq}`,
          kind: "command",
          command: event.command || "command",
          exit: event.exit,
          timedOut: event.timedOut,
          output: event.output,
          running: false
        })
      }
      shouldScroll = true
      break
    }
    case "view": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      nextSeq += 1
      activity.push({
        id: `act-${nextSeq}`,
        kind: "view",
        path: event.path,
        found: event.found,
        running: false
      })
      shouldScroll = true
      break
    }
    case "reply": {
      if (event.text.length === 0) return { model: workingModel, commands: [] }
      if (firstTokenAtMs === undefined && at > 0) firstTokenAtMs = at
      if (workingModel.authState === "signed_in") {
        queueBareStreamDelta(
          workingModel.conversationId,
          workingModel.activeTurnId,
          "text_delta",
          event.text
        )
      }
      closeRunningThoughts(activity, at)
      replyRawText += event.text

      const throttled =
        lastDeliveryAt >= 0 && at - lastDeliveryAt < ASSISTANT_DELIVERY_THROTTLE_MS
      if (!throttled) {
        const prevScan = scanByMessageId.get(last.id) ?? EMPTY_ASSISTANT_TEXT_SCAN
        const scan = advanceAssistantTextScan(prevScan, replyRawText)
        scanByMessageId.set(last.id, scan)
        const boundary = readyAssistantBoundary(scan)
        const ready = boundary === -1 ? "" : replyRawText.slice(0, boundary)
        if (ready.length > 0 && !replyText.startsWith(ready)) {
          replyText = ready
          lastDeliveryAt = at
          shouldScroll = true
          smoothScroll = true
        }
      }

      if (replyText !== replyRawText) {
        idleFlushDueAt = at + ASSISTANT_IDLE_FLUSH_MS
        if (!idleTimerArmed) {
          flushGen += 1
          idleTimerArmed = true
          commands.push(
            ScheduleBareStreamFlush.make({
              gen: flushGen,
              delayMs: ASSISTANT_IDLE_FLUSH_MS,
              wakeAt: idleFlushDueAt
            })
          )
        }
      } else {
        idleFlushDueAt = 0
      }
      break
    }
    case "subagent_spawned": {
      closeRunningThoughts(activity, at)
      if (replyRawText.length > 0) {
        promoteInterimReply()
      }
      const ticketItemId = `act-sub-t${event.ticket}`
      const isRealSession = event.id.startsWith("ses_")
      const isRunning = event.status === "running"
      let existingIdx = activity.findIndex(
        (it) =>
          it.kind === "subagent" &&
          (it.id === ticketItemId || (isRealSession && it.subagentId === event.id))
      )
      if (existingIdx === -1 && isRealSession) {
        existingIdx = activity.findIndex(
          (it) =>
            it.kind === "subagent" &&
            (!it.subagentId || it.subagentId.startsWith("pending:")) &&
            it.description === event.description
        )
      }
      const nextItem: ActivityItem = {
        id: existingIdx >= 0 ? activity[existingIdx]!.id : ticketItemId,
        kind: "subagent",
        ...(isRealSession ? { subagentId: event.id } : {}),
        agent: event.agent,
        description: event.description,
        directory: event.directory,
        status: event.status,
        running: isRunning,
        ...(event.output.length > 0 ? { output: event.output } : {}),
        ...(at > 0
          ? {
              startedAtMs:
                existingIdx >= 0 && activity[existingIdx]!.startedAtMs
                  ? activity[existingIdx]!.startedAtMs
                  : at
            }
          : {})
      }
      if (existingIdx >= 0) {
        activity[existingIdx] = { ...activity[existingIdx]!, ...nextItem }
      } else {
        activity.push(nextItem)
      }
      if (isRealSession) {
        nextSubagents = upsertBareSubagentSnapshot(nextSubagents, {
          id: event.id,
          parentSessionId: event.parentSessionId,
          agent: event.agent,
          title: event.description,
          description: event.description,
          prompt: event.prompt,
          directory: event.directory,
          status: event.status,
          startedAtMs: at > 0 ? at : Date.now(),
          endedAtMs: isRunning ? null : at > 0 ? at : Date.now(),
          toolCount: 0,
          currentAction: isRunning ? "Working…" : "",
          waitingPermission: false,
          reply: "",
          errorText: event.status === "failed" ? event.output : ""
        })
      }
      shouldScroll = true
      break
    }
    case "fire_loop_halted": {
      closeRunningThoughts(activity, at)
      shouldScroll = true
      break
    }
    case "ended": {
      clearBareStreamDeltaBuffer(model.conversationId)
      closeRunningThoughts(activity, at)
      const flushed = replyText !== replyRawText
      replyText = replyRawText
      scanByMessageId.delete(last.id)
      streaming = false
      lastDeliveryAt = -1
      idleFlushDueAt = 0
      idleTimerArmed = false
      flushGen += 1
      const interrupted = event.ending === "interrupted" || event.ending === "stopped"
      for (let i = 0; i < activity.length; i += 1) {
        const item = activity[i]
        // Background subagents continue running independently after the parent turn finishes.
        if (item && item.running === true && item.kind !== "subagent") {
          const itemDuration = durationBetween(item.startedAtMs, at)
          activity[i] = {
            ...item,
            running: false,
            ...(interrupted ? { interrupted: true } : {}),
            ...(itemDuration !== undefined ? { durationMs: itemDuration } : {})
          }
        }
      }
      const turnDuration = durationBetween(startedAtMs, at)
      if (turnDuration !== undefined) {
        durationMs = turnDuration
      }
      const fallbackTtftMs =
        firstTokenAtMs !== undefined && startedAtMs > 0 && firstTokenAtMs >= startedAtMs
          ? Math.round(firstTokenAtMs - startedAtMs)
          : 0
      const resolvedModel = event.stats?.model || messageModel || workingModel.selectedModel
      messageModel = resolvedModel
      if (event.stats !== undefined) {
        messageStats = {
          ...event.stats,
          model: resolvedModel,
          ttftMs: event.stats.ttftMs > 0 ? event.stats.ttftMs : fallbackTtftMs
        }
      } else if (fallbackTtftMs > 0) {
        messageStats = {
          model: resolvedModel,
          ttftMs: fallbackTtftMs,
          decodeMs: Math.max(1, turnDuration ?? 1),
          outputTokens: 0,
          tokPerSec: 0
        }
      }
      writeCachedBareMsgStats(workingModel.conversationId, replyText, messageStats)
      const isErr =
        event.ending === "error" ||
        event.ending === "failed" ||
        event.ending === "usage_limit" ||
        event.ending === "auth_required"
      const endedNote = event.text.trim()
      if (isErr && endedNote.length > 0) {
        errorText = endedNote
      } else if (interrupted && endedNote.length > 0 && replyText.trim().length === 0) {
        errorText = endedNote
      }
      const isQuietAck =
        event.ending === "acknowledged" &&
        replyText.trim().length === 0 &&
        errorText.trim().length === 0 &&
        !activity.some((item) => item.kind !== "thought")
      if (isQuietAck) {
        return {
          model: {
            ...workingModel,
            nextSeq,
            lastDeliveryAt,
            flushGen,
            idleTimerArmed,
            idleFlushDueAt,
            streaming: false,
            activeTurnId: "",
            submitting: false,
            messages: workingModel.messages.slice(0, lastIdx)
          },
          commands
        }
      }
      if (replyText.length > 0) {
        fadeActive = true
        commands.push(ScheduleBareFadeSettle.make({ messageId: last.id }))
      } else {
        fadeActive = false
      }
      if (
        workingModel.authState === "signed_in" &&
        workingModel.conversationId.length > 0 &&
        workingModel.activeTurnId.length > 0
      ) {
        commands.push(
          SaveBareAssistantTurn.make({
            conversationId: workingModel.conversationId,
            turnId: workingModel.activeTurnId,
            text: replyText,
            activity,
            errorText,
            ending: event.ending,
            cwd: workingModel.cwd,
            model: workingModel.selectedModel
          })
        )
      }
      notifyVoiceDispatchedOutcome(workingModel.conversationId, {
        ending: event.ending,
        replyText,
        errorText
      })
      shouldScroll = true
      smoothScroll = flushed
      break
    }
  }

  const nextMessages = [...workingModel.messages]
  nextMessages[lastIdx] = {
    ...last,
    text: replyText,
    rawText: replyRawText,
    activity,
    errorText,
    startedAtMs,
    ...(firstTokenAtMs !== undefined ? { firstTokenAtMs } : {}),
    durationMs,
    ...(messageModel !== undefined ? { model: messageModel } : {}),
    ...(messageStats !== undefined ? { stats: messageStats } : {}),
    streaming,
    fadeActive
  }
  if (shouldScroll) {
    scrollThreadToBottom(false, smoothScroll)
  }

  const nextConversations =
    event.kind === "ended" && workingModel.conversationId.length > 0
      ? (() => {
          const existing = workingModel.conversations.find(
            (c) => c.id === workingModel.conversationId
          )
          if (!existing) return workingModel.conversations
          return upsertConversationChronological(workingModel.conversations, {
            ...existing,
            updatedMs: at > 0 ? at : Date.now()
          })
        })()
      : workingModel.conversations

  return {
    model: {
      ...workingModel,
      conversations: nextConversations,
      nextSeq,
      lastDeliveryAt,
      flushGen,
      idleTimerArmed,
      idleFlushDueAt,
      streaming,
      activeTurnId: streaming ? workingModel.activeTurnId : "",
      ...(event.kind === "ended"
        ? {
            inferenceDismissedTurnId: null,
            inferenceLiveActive: false,
            inferenceLivePhase: "idle" as const,
            inferenceLiveTokPerSec: 0
          }
        : {}),
      messages: nextMessages,
      subagents: nextSubagents
    },
    commands
  }
}

const OpenAgentsMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("lw-mark")
    .attrs({
      viewBox: "0 0 64 64",
      width: "22",
      height: "22",
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.rect.attrs({ width: "64", height: "64", rx: "14", fill: "#000000" }),
      h.path.attrs({
        d: "M22 18a18 18 0 1 0 20 0",
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": "5",
        "stroke-linecap": "round"
      }),
      h.path.attrs({
        d: "M32 10v22",
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": "5",
        "stroke-linecap": "round"
      })
    )

const GoogleMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.g.attr("transform", "translate(1.575 2) scale(1.25)").children(
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M16.18 8.1818C16.18 7.61453 16.1291 7.06908 16.0345 6.54544H8.5V9.63999H12.8055C12.62 10.64 12.0564 11.4873 11.2091 12.0545V14.0618H13.7945C15.3073 12.6691 16.18 10.6182 16.18 8.1818Z",
          fill: "#4285F4"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M8.49992 16C10.6599 16 12.4708 15.2836 13.7945 14.0618L11.209 12.0545C10.4926 12.5345 9.57629 12.8182 8.49992 12.8182C6.41629 12.8182 4.65265 11.4109 4.02356 9.51999H1.35083V11.5927C2.66719 14.2073 5.37265 16 8.49992 16Z",
          fill: "#34A853"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M4.02364 9.52001C3.86364 9.04001 3.77273 8.52729 3.77273 8.00001C3.77273 7.47274 3.86364 6.96001 4.02364 6.48001V4.40729H1.35091C0.809091 5.48729 0.5 6.70911 0.5 8.00001C0.5 9.29092 0.809091 10.5127 1.35091 11.5927L4.02364 9.52001Z",
          fill: "#FBBC05"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M8.49992 3.18182C9.67447 3.18182 10.729 3.58545 11.5581 4.37818L13.8526 2.08364C12.4672 0.792727 10.6563 0 8.49992 0C5.37265 0 2.66719 1.79273 1.35083 4.40727L4.02356 6.48C4.65265 4.58909 6.41629 3.18182 8.49992 3.18182Z",
          fill: "#EA4335"
        })
      )
    )

const AppleMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.g.attr("transform", "translate(3.86 0) scale(0.02)").children(
        h.path.attr(
          "d",
          "M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z"
        )
      )
    )

const getBareAccountInitials = (who: string): string => {
  const cleaned = who.trim()
  if (cleaned.length === 0) return "OA"
  const parts = cleaned.split(/[\s@._-]+/).filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

const renderClaimCreditsGate = (h: Html.H<BareMsg>, model: BareModel) => {
  const cr = model.credits
  const expiryText = formatCreditExpiryRemaining(cr.nearestExpiryMs)
  const busy = model.creditsClaimBusy

  return h.main
    .class("lw-page")
    .attrs({ "data-testid": "bare-claim-credits-gate" })
    .children(
      h.div.class("lw-card").children(
        h.div.class("lw-brand").children(
          OpenAgentsMark(h),
          h.span.class("lw-brand-name").children("OpenAgents")
        ),
        h.h1
          .class("m-0 text-[22px] font-semibold tracking-tight text-primary")
          .attrs({ "data-testid": "bare-claim-heading" })
          .children(`Claim $${STARTER_CREDIT_DOLLARS} of credits`),
        h.p.class("m-0 text-[13px] leading-relaxed text-secondary").children(
          `Connect your GitHub account to claim $${STARTER_CREDIT_DOLLARS} in OpenAgents credits (limited to the first ${cr.starterClaimsCap} open beta testers). One $${STARTER_CREDIT_DOLLARS} batch per GitHub account (accounts must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old). Credits expire after ${STARTER_CREDIT_EXPIRY_DAYS} days.`
        ),
        !cr.starterClaimed
          ? h.div
              .class("flex items-center justify-between rounded-lg border border-subtle px-3 py-1.5 text-xs text-secondary")
              .attrs({ "data-testid": "bare-claim-spots-status" })
              .children(
                h.span.children("Open beta grant pool"),
                h.span.class("font-mono text-primary tabular-nums").children(
                  cr.starterCapReached
                    ? `0 of ${cr.starterClaimsCap} spots left`
                    : `${cr.starterClaimsRemaining} of ${cr.starterClaimsCap} spots left`
                )
              )
          : null,

        model.creditsClaimError !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Cannot claim credits",
              description: model.creditsClaimError,
              attrs: { "data-testid": "bare-claim-error" }
            })
          : model.creditsClaimInfo !== null
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Credits",
                description: model.creditsClaimInfo,
                attrs: { "data-testid": "bare-claim-info" }
              })
            : null,

        cr.starterClaimed && cr.balanceUsdMicros > 0
          ? h.div.class("flex flex-col gap-2.5").children(
              h.div.class("flex items-center justify-between rounded-lg border border-subtle px-3 py-2.5").children(
                h.span.class("font-mono text-[18px] font-semibold text-primary tabular-nums").children(
                  formatUsdCredits(cr.balanceUsdMicros)
                ),
                expiryText
                  ? h.span.class("text-xs text-tertiary").children(`Expires · ${expiryText}`)
                  : null
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                className: "lw-primary",
                attrs: { "data-testid": "bare-claim-continue-btn" },
                onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                children: "Start coding"
              })
            )
          : cr.starterCapReached
            ? h.div.class("flex flex-col gap-2").children(
                Alert(h, {
                  color: "warning",
                  variant: "soft",
                  title: `All ${cr.starterClaimsCap} open beta spots claimed`,
                  description: `The first ${cr.starterClaimsCap} testers have claimed this $${STARTER_CREDIT_DOLLARS} open beta batch. Follow @OpenAgentsInc for the next batch.`,
                  attrs: { "data-testid": "bare-claim-cap-reached" }
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  block: true,
                  className: "lw-primary",
                  attrs: { "data-testid": "bare-claim-skip-btn" },
                  onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                  children: "Continue to app"
                })
              )
          : !cr.githubConnected
            ? h.div.class("flex flex-col gap-2").children(
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  block: true,
                  disabled: busy,
                  className: "lw-primary",
                  attrs: { "data-testid": "bare-claim-connect-github-btn" },
                  onClick: BareMsg.CreditsClickedConnectGitHub() as BareMsg,
                  children: busy
                    ? "Opening GitHub…"
                    : `Connect GitHub to claim $${STARTER_CREDIT_DOLLARS}`
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "md",
                  block: true,
                  disabled: busy,
                  attrs: { "data-testid": "bare-claim-refresh-btn" },
                  onClick: BareMsg.CreditsClickedRefresh() as BareMsg,
                  children: "I connected GitHub — Refresh"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  block: true,
                  attrs: { "data-testid": "bare-claim-skip-btn" },
                  onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                  children: "Skip for now"
                })
              )
            : cr.githubAlreadyClaimedByOther
              ? h.div.class("flex flex-col gap-2").children(
                  Alert(h, {
                    color: "warning",
                    variant: "soft",
                    title: "GitHub account already claimed",
                    description: `GitHub account @${cr.githubLogin ?? "connected"} has already claimed its $${STARTER_CREDIT_DOLLARS} credit batch.`,
                    attrs: { "data-testid": "bare-claim-already-used" }
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "md",
                    block: true,
                    disabled: busy,
                    attrs: { "data-testid": "bare-claim-refresh-btn" },
                    onClick: BareMsg.CreditsClickedRefresh() as BareMsg,
                    children: "Refresh status"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    block: true,
                    attrs: { "data-testid": "bare-claim-skip-btn" },
                    onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                    children: "Continue to app"
                  })
                )
              : cr.githubAccountTooNew
                ? h.div.class("flex flex-col gap-2").children(
                    Alert(h, {
                      color: "warning",
                      variant: "soft",
                      title: `GitHub account must be ${STARTER_GITHUB_MIN_AGE_DAYS}+ days old`,
                      description:
                        cr.githubAccountAgeDays !== null
                          ? `GitHub account @${cr.githubLogin ?? ""} is ${cr.githubAccountAgeDays} day${cr.githubAccountAgeDays === 1 ? "" : "s"} old. Starter credits require an account at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old.`
                          : `Starter credits require a GitHub account at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old.`,
                      attrs: { "data-testid": "bare-claim-too-new" }
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      block: true,
                      attrs: { "data-testid": "bare-claim-skip-btn" },
                      onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                      children: "Continue to app"
                    })
                  )
                : h.div.class("flex flex-col gap-2").children(
                    h.div.class("flex items-center justify-between rounded-lg border border-subtle px-3 py-2 text-xs text-secondary").children(
                      h.span.children(`GitHub: @${cr.githubLogin ?? "connected"}`),
                      h.span.class("font-mono text-primary").children(`$${STARTER_CREDIT_DOLLARS}.00 · ${STARTER_CREDIT_EXPIRY_DAYS}d`)
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "lg",
                      block: true,
                      disabled: busy,
                      className: "lw-primary",
                      attrs: { "data-testid": "bare-claim-submit-btn" },
                      onClick: BareMsg.CreditsClickedClaim() as BareMsg,
                      children: busy
                        ? "Claiming credits…"
                        : `Claim $${STARTER_CREDIT_DOLLARS} of credits`
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      block: true,
                      attrs: { "data-testid": "bare-claim-skip-btn" },
                      onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                      children: "Skip for now"
                    })
                  )
      )
    )
}

const renderLoginGate = (h: Html.H<BareMsg>, model: BareModel) => {
  const pending = model.loginPendingAction
  const anyBusy = pending !== "none"
  const subtitle =
    model.loginScreen === "code"
      ? "Enter the 6-digit code we sent to your email"
      : "Log in or create an account"
  const showLocalOnlyOption = isElectronLocalModelHost()

  return h.main
    .class("lw-page")
    .attrs({ "data-testid": "bare-login-gate" })
    .children(
      h.section.class("lw-box").children(
        h.header.class("lw-head").children(
          h.div
            .class("lw-brand")
            .attrs({ "data-testid": "login-brand" })
            .children(OpenAgentsMark(h), h.span("OpenAgents")),
          h.p.class("lw-sub").children(subtitle)
        ),

        model.loginError !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Could not log in",
              description: model.loginError,
              attrs: { "data-testid": "login-error" }
            })
          : model.loginInfo !== null
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Code sent",
                description: model.loginInfo,
                attrs: { "data-testid": "login-info" }
              })
            : null,

        model.loginScreen === "code"
          ? h.div.class("flex flex-col gap-[10px]").children(
              model.loginSentEmail.length > 0
                ? h.p.class("lw-sub").children(`Sent to ${model.loginSentEmail}`)
                : null,
              Input(h, {
                value: model.loginCode,
                placeholder: "6-digit code",
                type: "text",
                name: "code",
                variant: "outline",
                size: "lg",
                invalid: model.loginError !== null,
                disabled: anyBusy,
                className: "lw-input",
                ariaLabel: "6-digit code",
                testId: "login-code-input",
                attrs: {
                  autocomplete: "one-time-code",
                  inputmode: "numeric",
                  maxlength: "6"
                },
                onInput: (value) => BareMsg.LoginCodeChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? BareMsg.LoginSubmittedCode()
                    : undefined
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                disabled: anyBusy,
                className: "lw-primary",
                attrs: { "data-testid": "login-submit-code" },
                onClick: BareMsg.LoginSubmittedCode(),
                children:
                  pending === "verify"
                    ? [LoadingIndicator(h, { size: 14 }), h.span("Verifying…")]
                    : h.span("Verify code")
              }),
              h.div.class("lw-aux").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: anyBusy,
                  className: "lw-ghost-btn",
                  attrs: { "data-testid": "login-resend-btn" },
                  onClick: BareMsg.LoginClickedResend(),
                  children: pending === "resend" ? "Sending…" : "Resend code"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: anyBusy,
                  className: "lw-ghost-btn",
                  attrs: { "data-testid": "login-change-email-btn" },
                  onClick: BareMsg.LoginClickedChangeEmail(),
                  children: "Change email"
                })
              )
            )
          : h.div.class("flex flex-col gap-[10px]").children(
              h.div.class("lw-oauth").children(
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  disabled: anyBusy,
                  className: "lw-oauth-btn",
                  attrs: { "data-testid": "login-oauth-google" },
                  onClick: BareMsg.LoginClickedOAuth({ provider: "GoogleOAuth" }),
                  children:
                    pending === "google"
                      ? [LoadingIndicator(h, { size: 14 }), h.span("Continue with Google")]
                      : [GoogleMark(h), h.span("Continue with Google")]
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  disabled: anyBusy,
                  className: "lw-oauth-btn",
                  attrs: { "data-testid": "login-oauth-apple" },
                  onClick: BareMsg.LoginClickedOAuth({ provider: "AppleOAuth" }),
                  children:
                    pending === "apple"
                      ? [LoadingIndicator(h, { size: 14 }), h.span("Continue with Apple")]
                      : [AppleMark(h), h.span("Continue with Apple")]
                })
              ),
              h.div.class("lw-or").children("OR"),
              Input(h, {
                value: model.loginEmail,
                placeholder: "Email address",
                type: "email",
                name: "email",
                variant: "outline",
                size: "lg",
                invalid: model.loginError !== null,
                disabled: anyBusy,
                className: "lw-input",
                ariaLabel: "Email address",
                testId: "login-email-input",
                attrs: {
                  autocomplete: "email",
                  inputmode: "email"
                },
                onInput: (value) => BareMsg.LoginEmailChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? BareMsg.LoginSubmittedEmail()
                    : undefined
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                disabled: anyBusy,
                className: "lw-primary",
                attrs: { "data-testid": "login-submit-email" },
                onClick: BareMsg.LoginSubmittedEmail(),
                children:
                  pending === "email"
                    ? [LoadingIndicator(h, { size: 14 }), h.span("Sending code…")]
                    : h.span("Continue")
              })
            ),
        showLocalOnlyOption
          ? h.div.class("lw-local-only-wrap").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: anyBusy,
                className: "lw-local-only-link",
                attrs: { "data-testid": "bare-local-only-btn" },
                onClick: BareMsg.LoginClickedUseLocally(),
                children: "Skip sign-in and use local only"
              })
            )
          : null
      )
    )
}

const renderLocalOnlyHomeWidget = (h: Html.H<BareMsg>, model: BareModel) => {
  const lm = model.localModel
  const hw = lm?.hardware ?? null
  const activeVariant =
    lm !== null
      ? (lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null)
      : null
  const dlMatchesActive = lm !== null && activeVariant !== null && lm.download.variantId === activeVariant.id
  const isDownloading =
    activeVariant?.state === "downloading" ||
    (dlMatchesActive && lm !== null && lm.download.phase === "downloading")
  const isVerifying =
    activeVariant?.state === "verifying" ||
    (dlMatchesActive && lm !== null && lm.download.phase === "verifying")
  const isPaused =
    !isDownloading &&
    !isVerifying &&
    (activeVariant?.state === "paused" ||
      (dlMatchesActive && lm !== null && lm.download.phase === "paused"))
  const showProgress = isDownloading || isVerifying || isPaused
  const dsparkBusy =
    lm !== null &&
    (lm.dspark.state === "downloading" ||
      lm.dspark.state === "verifying" ||
      (lm.download.variantId === "dspark-mtp" &&
        (lm.download.phase === "downloading" || lm.download.phase === "verifying")))

  const variantDownloadedBytes =
    dlMatchesActive && lm !== null
      ? lm.download.downloadedBytes
      : (activeVariant?.downloadedBytes ?? 0)
  const variantTotalBytes =
    dlMatchesActive && lm !== null
      ? lm.download.totalBytes
      : (activeVariant?.expectedBytes ?? 0)
  const progressPct =
    dlMatchesActive && lm !== null
      ? Math.max(
          0,
          Math.min(100, Math.round(isVerifying ? lm.download.verifyPct : lm.download.pct))
        )
      : variantTotalBytes > 0
        ? Math.max(0, Math.min(100, Math.round((variantDownloadedBytes / variantTotalBytes) * 100)))
        : 0
  const etaText = dlMatchesActive && lm !== null ? formatLocalEta(lm.download.etaSeconds) : ""
  const progressMeta = isVerifying
    ? `Checking SHA-256 integrity… ${progressPct}%`
    : isPaused
      ? `${formatLocalBytes(variantDownloadedBytes)} of ${formatLocalBytes(variantTotalBytes)} downloaded · resumable`
      : `${formatLocalBytes(variantDownloadedBytes)} / ${formatLocalBytes(variantTotalBytes)}${lm && lm.download.bytesPerSec > 0 ? ` · ${formatLocalSpeed(lm.download.bytesPerSec)}` : ""}${etaText ? ` · ETA ${etaText}` : ""}`

  const hwProbed = hw !== null && hw.probed
  const hwSupported = hwProbed && hw.supported
  const activeError = model.localModelError ?? activeVariant?.error ?? null
  const needsHfToken =
    lm !== null &&
    activeVariant !== null &&
    activeVariant.requiresHFToken &&
    !lm.hfTokenConfigured &&
    !activeVariant.installed
  const downloadDisabled =
    !hwSupported ||
    activeVariant === null ||
    !activeVariant.supportedOnHardware ||
    activeVariant.isCustom ||
    needsHfToken ||
    dsparkBusy ||
    model.localModelActionBusy

  const step1State: "done" | "active" | "pending" = hwSupported ? "done" : "active"
  const step2State: "done" | "active" | "pending" = hwSupported ? "active" : "pending"
  const step3State: "done" | "active" | "pending" = "pending"

  const variantItems =
    lm !== null
      ? lm.variants.map((v) => {
          const sizeText = v.expectedBytes > 0 ? formatLocalBytes(v.expectedBytes) : "Local file"
          const floorText = `${v.minRamGB} GB Mac / ${v.minVramGB} GB CUDA`
          const readySuffix = v.installed ? " · Ready" : ""
          return {
            value: v.id,
            label: `${v.name} · ${sizeText} · ${floorText}${readySuffix}`
          }
        })
      : []

  const heading = !hwProbed
    ? "Checking local hardware…"
    : !hwSupported
      ? "Local model unavailable on this device"
      : isVerifying
        ? "Verifying model weights…"
        : isDownloading
          ? "Downloading local weights"
          : isPaused
            ? "Download paused"
            : "Set up local Inkling 2 Mini"

  const subtitle = !hwProbed
    ? "Detecting your GPU, memory, and available disk space."
    : !hwSupported
      ? "Local inference requires Apple Silicon with ≥ 12 GB unified memory or an NVIDIA GPU with ≥ 8 GB VRAM."
      : isVerifying
        ? "Confirming SHA-256 integrity before starting the local inference engine."
        : isDownloading
          ? "Weights are downloaded once and cached locally. You can pause and resume anytime."
          : isPaused
            ? "Progress is saved on disk. Resume whenever you're ready to finish setup."
            : "Download the weights once to code privately and offline on your machine."

  const freeDiskLabel =
    hw !== null && hw.freeDiskBytes > 0 ? `${formatLocalBytes(hw.freeDiskBytes)} free` : null
  const ctxLabel = lm !== null ? formatContextK(lm.effectiveContextTokens) : "32K ctx"
  const sizeLabel =
    activeVariant && activeVariant.expectedBytes > 0
      ? formatLocalBytes(activeVariant.expectedBytes)
      : null
  const shortVariantName =
    activeVariant !== null
      ? activeVariant.name.replace(/\s*\([^)]*\)\s*$/, "").trim() || activeVariant.name
      : "Inkling 2 Mini"

  const renderStep = (
    num: string,
    label: string,
    state: "done" | "active" | "pending"
  ) =>
    h.div
      .class("oa-bare-local-setup-step")
      .attrs({ "data-step-state": state })
      .children(
        h.span
          .class("oa-bare-local-setup-step-dot")
          .children(state === "done" ? Icon(h, { name: "check", size: 11 }) : num),
        h.span(label)
      )

  return h.div
    .key("bare-home-local-stage")
    .class("oa-bare-home-stage")
    .attrs({ "data-testid": "bare-home-local-stage" })
    .children(
      h.section
        .class("oa-bare-local-setup")
        .attrs({
          "data-testid": "bare-home-local-setup",
          "data-setup-phase": !hwProbed
            ? "probing"
            : !hwSupported
              ? "unsupported"
              : isVerifying
                ? "verifying"
                : isDownloading
                  ? "downloading"
                  : isPaused
                    ? "paused"
                    : "ready_to_download"
        })
        .children(
          // Guided 3-step progress rail
          h.div
            .class("oa-bare-local-setup-steps")
            .attrs({ "data-testid": "bare-home-local-steps", "aria-label": "Local setup steps" })
            .children(
              renderStep("1", "Hardware", step1State),
              h.span
                .class("oa-bare-local-setup-step-line")
                .attrs({ "data-done": step1State === "done" ? "true" : "false", "aria-hidden": "true" }),
              renderStep("2", "Download", step2State),
              h.span
                .class("oa-bare-local-setup-step-line")
                .attrs({ "data-done": "false", "aria-hidden": "true" }),
              renderStep("3", "Start coding", step3State)
            ),

          // Title + cost badge + concise guidance
          h.div.class("oa-bare-local-setup-head").children(
            h.div.class("oa-bare-local-setup-title-row").children(
              h.h2
                .class("oa-bare-local-setup-title")
                .attrs({ "data-testid": "bare-home-local-title" })
                .children(heading),
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-home-local-cost-badge" },
                children: "$0.00 Local"
              })
            ),
            h.p.class("oa-bare-local-setup-sub").children(subtitle)
          ),

          // Hardware summary row
          !hwProbed
            ? h.div
                .class("oa-bare-local-hw-row")
                .attrs({ "data-testid": "bare-home-local-hardware" })
                .children(
                  h.div.class("flex items-center gap-2 min-w-0").children(
                    LoadingIndicator(h, { size: 13, label: "Checking hardware" }),
                    h.span.class("text-xs text-secondary").children("Probing GPU and unified memory…")
                  )
                )
            : hwSupported && hw !== null
              ? h.div
                  .class("oa-bare-local-hw-row")
                  .attrs({ "data-testid": "bare-home-local-hardware" })
                  .children(
                    h.div.class("flex items-center gap-2 min-w-0").children(
                      Icon(h, { name: "laptop", size: 14 }),
                      h.span
                        .class("text-xs text-primary truncate")
                        .children(formatLocalHardwareSummary(hw))
                    ),
                    Badge(h, {
                      color: "success",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      children: "Compatible"
                    })
                  )
              : Alert(h, {
                  color: "warning",
                  variant: "soft",
                  title: hw && hw.deviceName ? `Detected: ${hw.deviceName}` : "Hardware requirement not met",
                  description:
                    hw?.reason && hw.reason.trim().length > 0
                      ? hw.reason
                      : "Sign in to use cloud models, or import a compatible local .gguf file.",
                  attrs: { "data-testid": "bare-home-local-unsupported" }
                }),

          // Active download / verify / paused progress panel OR model details & variant selector
          hwSupported && showProgress
            ? h.div
                .class("oa-bare-local-setup-panel")
                .attrs({ "data-testid": "bare-home-local-progress" })
                .children(
                  h.div.class("oa-bare-local-setup-progress-head").children(
                    h.div.class("flex items-center gap-2 text-xs font-medium text-primary").children(
                      isPaused
                        ? Icon(h, { name: "download", size: 13 })
                        : LoadingIndicator(h, {
                            size: 13,
                            label: isVerifying ? "Verifying weights" : "Downloading weights"
                          }),
                      h.span(
                        isVerifying
                          ? "Verifying SHA-256"
                          : isPaused
                            ? "Paused"
                            : activeVariant?.name ?? "Inkling 2 Mini"
                      )
                    ),
                    h.span
                      .class("oa-bare-local-setup-progress-pct")
                      .attrs({ "data-testid": "bare-home-local-progress-pct" })
                      .children(`${progressPct}%`)
                  ),
                  h.div
                    .class("oa-bare-local-setup-progress-track")
                    .attrs({
                      role: "progressbar",
                      "aria-valuemin": "0",
                      "aria-valuemax": "100",
                      "aria-valuenow": String(progressPct),
                      "aria-label": isVerifying ? "Verification progress" : "Download progress"
                    })
                    .children(
                      h.div
                        .class("oa-bare-local-progress-fill")
                        .style({ width: `${progressPct}%` })
                    ),
                  h.div
                    .class("oa-bare-local-progress-meta")
                    .attrs({ "data-testid": "bare-home-local-progress-meta" })
                    .children(progressMeta)
                )
            : hwSupported && activeVariant !== null && lm !== null
              ? h.div
                  .class("oa-bare-local-setup-panel")
                  .attrs({ "data-testid": "bare-home-local-model-card" })
                  .children(
                    h.div.class("oa-bare-local-setup-meta-row").children(
                      h.span.class("text-xs font-medium text-primary").children(activeVariant.name),
                      sizeLabel !== null
                        ? h.span.class("font-mono text-xs text-secondary tabular-nums").children(sizeLabel)
                        : null
                    ),
                    h.div.class("oa-bare-local-setup-specs").children(
                      h.span(activeVariant.quantization || "GGUF"),
                      h.span("·"),
                      h.span(ctxLabel || "32K ctx"),
                      ...(freeDiskLabel !== null ? [h.span("·"), h.span(freeDiskLabel)] : []),
                      h.span("·"),
                      h.span("SHA-256 verified")
                    ),
                    variantItems.length > 1
                      ? Select(h, {
                          key: "bare-home-local-variant-select",
                          props: {
                            value: lm.activeVariantId,
                            items: variantItems,
                            size: "sm",
                            variant: "outline",
                            block: true,
                            ariaLabel: "Choose local model variant",
                            testId: "bare-home-local-variant-select"
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              BareMsg.LocalModelSelectedVariant({ variantId: value })
                          }
                        })
                      : null,
                    !activeVariant.supportedOnHardware && activeVariant.hardwareReason.length > 0
                      ? h.p.class("text-xs text-tertiary").children(activeVariant.hardwareReason)
                      : null
                  )
              : null,

          // Inline Hugging Face token prompt if a gated variant is selected
          hwSupported && needsHfToken
            ? h.div
                .class("oa-bare-local-setup-hf")
                .attrs({ "data-testid": "bare-home-local-hf-prompt" })
                .children(
                  h.span
                    .class("text-xs text-secondary")
                    .children("This variant requires a Hugging Face read token:"),
                  h.div.class("oa-bare-local-setup-hf-row").children(
                    h.div.class("flex-1 min-w-0").children(
                      Input(h, {
                        value: model.localModelHfTokenDraft,
                        placeholder: "hf_…",
                        type: "password",
                        size: "sm",
                        variant: "outline",
                        ariaLabel: "Hugging Face read token",
                        testId: "bare-home-local-hf-input",
                        onInput: (value) => BareMsg.LocalModelHfTokenDraftChanged({ value })
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      disabled:
                        model.localModelActionBusy || model.localModelHfTokenDraft.trim().length === 0,
                      attrs: { "data-testid": "bare-home-local-hf-save" },
                      onClick: BareMsg.LocalModelClickedSaveHfToken(),
                      children: "Save token"
                    })
                  )
                )
            : null,

          // Error notice if a download or verification failed
          activeError !== null
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Download interrupted",
                description: activeError,
                actions: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  onClick: BareMsg.LocalModelDismissedError(),
                  children: "Dismiss"
                }),
                attrs: { "data-testid": "bare-home-local-error" }
              })
            : null,

          // Primary CTA row
          !hwProbed
            ? null
            : !hwSupported
              ? h.div.class("oa-bare-local-setup-actions").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "md",
                    block: true,
                    attrs: { "data-testid": "bare-home-local-signin-primary-btn" },
                    onClick: BareMsg.RequestedSignInFromLocalOnly(),
                    children: "Sign in for cloud models"
                  })
                )
              : isDownloading
                ? h.div.class("oa-bare-local-setup-actions").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "md",
                      attrs: { "data-testid": "bare-home-local-pause-btn" },
                      onClick: BareMsg.LocalModelClickedPause(),
                      children: "Pause download"
                    }),
                    Button(h, {
                      color: "danger",
                      variant: "outline",
                      size: "md",
                      attrs: { "data-testid": "bare-home-local-cancel-btn" },
                      onClick: BareMsg.LocalModelClickedCancel(),
                      children: "Cancel"
                    })
                  )
                : isVerifying
                  ? h.div.class("oa-bare-local-setup-actions").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "md",
                        block: true,
                        disabled: true,
                        attrs: { "data-testid": "bare-home-local-verifying-btn" },
                        children: [
                          LoadingIndicator(h, { size: 13, label: "Verifying weights" }),
                          h.span("Verifying SHA-256…")
                        ]
                      })
                    )
                  : isPaused
                    ? h.div.class("oa-bare-local-setup-actions").children(
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "md",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-home-local-resume-btn" },
                          onClick: BareMsg.LocalModelClickedResume({
                            variantId: activeVariant?.id
                          }),
                          children: "Resume download"
                        }),
                        Button(h, {
                          color: "danger",
                          variant: "outline",
                          size: "md",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-home-local-cancel-btn" },
                          onClick: BareMsg.LocalModelClickedCancel(),
                          children: "Cancel"
                        })
                      )
                    : activeVariant?.isCustom
                      ? h.div.class("oa-bare-local-setup-actions").children(
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "md",
                            block: true,
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "bare-home-local-import-primary-btn" },
                            onClick: BareMsg.LocalModelClickedImportGguf(),
                            children: [
                              Icon(h, { name: "upload", size: 14 }),
                              h.span("Import local .gguf…")
                            ]
                          })
                        )
                      : h.div.class("oa-bare-local-setup-actions").children(
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "md",
                            block: true,
                            disabled: downloadDisabled,
                            attrs: { "data-testid": "bare-home-local-download-btn" },
                            onClick: BareMsg.LocalModelClickedDownload({
                              variantId: activeVariant?.id
                            }),
                            children: [
                              Icon(h, { name: "download", size: 14 }),
                              h.span(
                                sizeLabel !== null
                                  ? `Download ${shortVariantName} (${sizeLabel})`
                                  : `Download ${shortVariantName}`
                              )
                            ]
                          })
                        ),

          // Quiet footer text links
          h.div.class("oa-bare-local-setup-foot").children(
            !showProgress
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: model.localModelActionBusy,
                  className: "oa-bare-local-setup-link",
                  attrs: { "data-testid": "bare-home-local-import-link" },
                  onClick: BareMsg.LocalModelClickedImportGguf(),
                  children: "Import .gguf"
                })
              : null,
            !showProgress
              ? h.span.class("oa-bare-local-setup-sep").attrs({ "aria-hidden": "true" }).children("·")
              : null,
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              className: "oa-bare-local-setup-link",
              attrs: { "data-testid": "bare-home-local-settings-link" },
              onClick: BareMsg.RequestedOpenLocalModelsSettings(),
              children: "Local settings"
            }),
            h.span.class("oa-bare-local-setup-sep").attrs({ "aria-hidden": "true" }).children("·"),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              className: "oa-bare-local-setup-link",
              attrs: { "data-testid": "bare-home-local-signin-link" },
              onClick: BareMsg.RequestedSignInFromLocalOnly(),
              children: "Sign in instead"
            })
          )
        )
    )
}

const renderLocalModelsSettingsCard = (
  h: Html.H<BareMsg>,
  model: BareModel,
  lm: BareLocalModelSnapshot
) => {
  const hw = lm.hardware
  const activeVariant =
    lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null
  const dlMatchesActive = activeVariant !== null && lm.download.variantId === activeVariant.id
  const isDownloading =
    activeVariant?.state === "downloading" ||
    (dlMatchesActive && lm.download.phase === "downloading")
  const isVerifying =
    activeVariant?.state === "verifying" ||
    (dlMatchesActive && lm.download.phase === "verifying")
  const isPaused =
    !isDownloading &&
    !isVerifying &&
    (activeVariant?.state === "paused" || (dlMatchesActive && lm.download.phase === "paused"))
  const showProgress = isDownloading || isVerifying || isPaused
  const variantDownloadedBytes = dlMatchesActive
    ? lm.download.downloadedBytes
    : activeVariant?.downloadedBytes ?? 0
  const variantTotalBytes = dlMatchesActive
    ? lm.download.totalBytes
    : activeVariant?.expectedBytes ?? 0
  const progressPct = dlMatchesActive
    ? isVerifying
      ? lm.download.verifyPct
      : lm.download.pct
    : variantTotalBytes > 0
      ? Math.min(100, Math.round((variantDownloadedBytes / variantTotalBytes) * 100))
      : 0
  const etaText = dlMatchesActive ? formatLocalEta(lm.download.etaSeconds) : ""
  const progressLabel = isVerifying
    ? `Verifying SHA-256… ${progressPct}%`
    : isPaused
      ? `Paused · ${formatLocalBytes(variantDownloadedBytes)} / ${formatLocalBytes(variantTotalBytes)} (${progressPct}%)`
      : `${formatLocalBytes(variantDownloadedBytes)} / ${formatLocalBytes(variantTotalBytes)} · ${formatLocalSpeed(lm.download.bytesPerSec)}${etaText ? ` · ETA ${etaText}` : ""}`

  const variantItems = lm.variants.map((v) => {
    const sizeText = v.expectedBytes > 0 ? formatLocalBytes(v.expectedBytes) : "Local file"
    const floorText = `${v.minRamGB} GB Mac / ${v.minVramGB} GB CUDA`
    const readySuffix = v.installed ? " · Ready" : ""
    return {
      value: v.id,
      label: `${v.name} · ${sizeText} · ${floorText}${readySuffix}`
    }
  })

  const variantBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } =
    activeVariant === null
      ? { label: "Unavailable", color: "secondary" }
      : activeVariant.state === "ready" || activeVariant.installed
        ? { label: "Ready", color: "success" }
        : activeVariant.state === "downloading"
          ? { label: "Downloading", color: "info" }
          : activeVariant.state === "verifying"
            ? { label: "Verifying", color: "info" }
            : activeVariant.state === "paused"
              ? { label: "Paused", color: "warning" }
              : activeVariant.state === "error"
                ? { label: "Error", color: "danger" }
                : { label: "Not downloaded", color: "secondary" }

  const engineLabel = formatServerEngineLabel(lm.server.engine, hw.backend)
  const ctxLabel = formatContextK(lm.server.ctx ?? lm.effectiveContextTokens)
  const portSuffix = lm.server.port !== null ? ` · :${lm.server.port}` : ""
  const serverBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "danger" | "info"
  } =
    lm.server.state === "ready"
      ? {
          label: `Running · ${engineLabel}${ctxLabel ? ` · ${ctxLabel}` : ""}${portSuffix}`,
          color: "success"
        }
      : lm.server.state === "starting"
        ? { label: "Loading model…", color: "info" }
        : lm.server.state === "failed"
          ? { label: "Error", color: "danger" }
          : { label: "Idle", color: "secondary" }

  const activeError = model.localModelError ?? activeVariant?.error ?? lm.dspark.error ?? null
  const dsparkState = lm.dspark.state ?? (lm.dspark.installed ? "ready" : "not_installed")
  const dsparkDownloading =
    dsparkState === "downloading" ||
    (lm.download.variantId === "dspark-mtp" && lm.download.phase === "downloading")
  const dsparkVerifying =
    dsparkState === "verifying" ||
    (lm.download.variantId === "dspark-mtp" && lm.download.phase === "verifying")
  const dsparkBusy = dsparkDownloading || dsparkVerifying
  const dsparkActive = lm.dspark.active === true || lm.server.dsparkActive === true
  const dsparkSizeLabel = formatLocalBytes(lm.dspark.expectedBytes ?? 635_801_416)
  const dsparkDlActive = lm.download.variantId === "dspark-mtp"
  const dsparkDownloadedBytes = dsparkDlActive
    ? lm.download.downloadedBytes
    : (lm.dspark.downloadedBytes ?? 0)
  const dsparkTotalBytes = dsparkDlActive
    ? lm.download.totalBytes
    : (lm.dspark.expectedBytes ?? 635_801_416)
  const dsparkProgressPct = dsparkVerifying
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(dsparkDlActive ? lm.download.verifyPct : (lm.dspark.verifyPct ?? 0))
        )
      )
    : dsparkDlActive
      ? Math.max(0, Math.min(100, Math.round(lm.download.pct)))
      : dsparkTotalBytes > 0
        ? Math.min(100, Math.round((dsparkDownloadedBytes / dsparkTotalBytes) * 100))
        : 0
  const dsparkEtaText = dsparkDlActive ? formatLocalEta(lm.download.etaSeconds) : ""
  const dsparkProgressLabel = dsparkVerifying
    ? `Verifying DSpark SHA-256… ${dsparkProgressPct}%`
    : `${formatLocalBytes(dsparkDownloadedBytes)} / ${formatLocalBytes(dsparkTotalBytes)}${dsparkDlActive && lm.download.bytesPerSec > 0 ? ` · ${formatLocalSpeed(lm.download.bytesPerSec)}` : ""}${dsparkEtaText ? ` · ETA ${dsparkEtaText}` : ""}`
  const dsparkBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } = dsparkDownloading
    ? { label: "Downloading", color: "info" }
    : dsparkVerifying
      ? { label: "Verifying", color: "info" }
      : dsparkActive
        ? { label: "Active", color: "success" }
        : lm.dspark.installed
          ? lm.dspark.enabled
            ? { label: "Installed", color: "success" }
            : { label: "Installed (Off)", color: "secondary" }
          : { label: "Not installed", color: "secondary" }
  const telemetry = lm.telemetry ?? null
  const telemetryLine =
    telemetry !== null
      ? `Last turn: ${telemetry.decodeTokPerSec.toFixed(1)} tok/s · ${Math.round(telemetry.cacheHitRate * 100)}% prefix cache hit · $0.00${telemetry.dsparkActive ? " · DSpark" : ""}`
      : null
  const downloadDisabled =
    !hw.supported ||
    !activeVariant ||
    !activeVariant.supportedOnHardware ||
    activeVariant.isCustom ||
    dsparkBusy ||
    model.localModelActionBusy
  const serverStartDisabled =
    !hw.supported ||
    !activeVariant ||
    !activeVariant.installed ||
    !activeVariant.supportedOnHardware ||
    model.localModelActionBusy

  const ctxItems = [
    { value: "0", label: `Auto (${Math.round(hw.recommendedCtx / 1024)}K)` },
    { value: "8192", label: "8K" },
    { value: "16384", label: "16K" },
    { value: "32768", label: "32K" }
  ]
  const effortItems = [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" }
  ]

  const freeDiskHint =
    hw.freeDiskBytes > 0 ? ` · ${formatLocalBytes(hw.freeDiskBytes)} free` : ""

  return h.section
    .key("bare-settings-local-models")
    .class("oa-bare-local-card")
    .attrs({
      "data-testid": "bare-settings-local-models",
      "data-highlighted": model.localModelHighlight ? "true" : "false"
    })
    .children(
      // Header
      h.div.class("oa-bare-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex items-center gap-2").children(
            h.h3.class("text-sm font-semibold text-primary").children("Local Models (Psionic)"),
            Badge(h, {
              color: "secondary",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "bare-local-model-cost-badge" },
              children: "$0.00 (Local)"
            })
          ),
          h.p
            .class("text-xs text-secondary")
            .children("Run Inkling 2 Mini locally on your GPU with zero cloud inference cost.")
        )
      ),

      // Hardware row
      !hw.probed
        ? h.div
            .class("oa-bare-local-hw-row")
            .attrs({ "data-testid": "bare-local-model-hardware" })
            .children(
              LoadingIndicator(h, { size: 12, label: "Probing hardware" }),
              h.span.class("text-xs text-secondary").children("Checking local GPU and memory…")
            )
        : hw.supported
          ? h.div
              .class("oa-bare-local-hw-row")
              .attrs({ "data-testid": "bare-local-model-hardware" })
              .children(
                h.div.class("flex items-center gap-2 min-w-0").children(
                  Icon(h, { name: "laptop", size: 14 }),
                  h.span
                    .class("text-xs text-primary truncate")
                    .children(`${formatLocalHardwareSummary(hw)}${freeDiskHint}`)
                ),
                Badge(h, {
                  color: "success",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: "Supported"
                })
              )
          : Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Local inference unavailable on this device",
              description:
                "Requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM. OpenAgents Cloud remains available.",
              attrs: { "data-testid": "bare-local-model-unsupported" }
            }),

      // Highlight callout when user picks local model before weights are downloaded
      model.localModelHighlight && activeVariant && !activeVariant.installed && hw.supported
        ? Alert(h, {
            color: "info",
            variant: "soft",
            title: "Download required for local inference",
            description: `Download ${activeVariant.name} (${formatLocalBytes(activeVariant.expectedBytes)}) below to run Inkling 2 Mini locally at $0.00.`,
            attrs: { "data-testid": "bare-local-model-download-callout" }
          })
        : null,

      // Variant selector + primary action buttons
      h.div
        .class("oa-bare-local-section")
        .attrs({ "data-testid": "bare-local-model-variant-row" })
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("text-xs font-medium text-secondary").children("Model Variant"),
            Badge(h, {
              color: variantBadge.color,
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "bare-local-model-variant-badge" },
              children: variantBadge.label
            })
          ),
          h.div.class("oa-bare-local-controls").children(
            h.div.class("min-w-0 flex-1").children(
              Select(h, {
                key: "bare-local-model-variant-select",
                props: {
                  value: lm.activeVariantId,
                  items: variantItems,
                  size: "sm",
                  variant: "outline",
                  block: true,
                  disabled: isDownloading || isVerifying,
                  ariaLabel: "Local model variant",
                  testId: "bare-local-model-variant-select"
                },
                onEmit: {
                  Picked: ({ value }) => BareMsg.LocalModelSelectedVariant({ variantId: value })
                }
              })
            ),
            h.div.class("flex items-center gap-1.5 shrink-0").children(
              isDownloading
                ? [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      attrs: { "data-testid": "bare-local-model-pause-btn" },
                      onClick: BareMsg.LocalModelClickedPause(),
                      children: "Pause"
                    }),
                    Button(h, {
                      color: "danger",
                      variant: "ghost",
                      size: "xs",
                      attrs: { "data-testid": "bare-local-model-cancel-btn" },
                      onClick: BareMsg.LocalModelClickedCancel(),
                      children: "Cancel"
                    })
                  ]
                : isVerifying
                  ? [
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        disabled: true,
                        attrs: { "data-testid": "bare-local-model-verifying-btn" },
                        children: [
                          LoadingIndicator(h, { size: 12, label: "Verifying" }),
                          h.span("Verifying…")
                        ]
                      })
                    ]
                  : isPaused
                    ? [
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "xs",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-local-model-resume-btn" },
                          onClick: BareMsg.LocalModelClickedResume({
                            variantId: activeVariant?.id
                          }),
                          children: "Resume"
                        }),
                        Button(h, {
                          color: "danger",
                          variant: "ghost",
                          size: "xs",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-local-model-cancel-btn" },
                          onClick: BareMsg.LocalModelClickedCancel(),
                          children: "Cancel"
                        })
                      ]
                    : activeVariant?.installed
                      ? [
                          Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "xs",
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "bare-local-model-verify-btn" },
                            onClick: BareMsg.LocalModelClickedVerify({
                              variantId: activeVariant.id
                            }),
                            children: "Verify SHA-256"
                          }),
                          Button(h, {
                            color: "danger",
                            variant: "ghost",
                            size: "xs",
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "bare-local-model-delete-btn" },
                            onClick: BareMsg.LocalModelClickedDelete({
                              variantId: activeVariant.id
                            }),
                            children: "Delete"
                          })
                        ]
                      : activeVariant?.isCustom
                        ? [
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: !hw.supported || model.localModelActionBusy,
                              attrs: { "data-testid": "bare-local-model-import-primary-btn" },
                              onClick: BareMsg.LocalModelClickedImportGguf(),
                              children: "Import .gguf…"
                            })
                          ]
                        : [
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: downloadDisabled,
                              attrs: { "data-testid": "bare-local-model-download-btn" },
                              onClick: BareMsg.LocalModelClickedDownload({
                                variantId: activeVariant?.id
                              }),
                              children: [
                                Icon(h, { name: "download", size: 12 }),
                                h.span(
                                  activeVariant && activeVariant.expectedBytes > 0
                                    ? `Download (${formatLocalBytes(activeVariant.expectedBytes)})`
                                    : "Download"
                                )
                              ]
                            })
                          ]
            )
          ),

          activeVariant &&
          hw.supported &&
          !activeVariant.supportedOnHardware &&
          activeVariant.hardwareReason.length > 0
            ? h.p.class("text-xs text-tertiary").children(activeVariant.hardwareReason)
            : null,

          activeVariant && activeVariant.requiresHFToken && !lm.hfTokenConfigured && !activeVariant.installed
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Hugging Face token required",
                description:
                  "This gated variant requires a Hugging Face read token. Open Advanced below to save your token.",
                attrs: { "data-testid": "bare-local-model-hf-notice" }
              })
            : null,

          // Live download / verify progress bar
          showProgress
            ? h.div
                .class("oa-bare-local-progress")
                .attrs({ "data-testid": "bare-local-model-progress" })
                .children(
                  h.div
                    .class("oa-bare-local-progress-track")
                    .attrs({
                      role: "progressbar",
                      "aria-valuemin": "0",
                      "aria-valuemax": "100",
                      "aria-valuenow": String(progressPct),
                      "aria-label": isVerifying ? "Verification progress" : "Download progress"
                    })
                    .children(
                      h.div
                        .class("oa-bare-local-progress-fill")
                        .style({ width: `${progressPct}%` })
                    ),
                  h.div
                    .class("oa-bare-local-progress-meta")
                    .attrs({ "data-testid": "bare-local-model-progress-text" })
                    .children(progressLabel)
                )
            : null,

          activeError !== null
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Local model notice",
                description: activeError,
                actions: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  onClick: BareMsg.LocalModelDismissedError(),
                  children: "Dismiss"
                }),
                attrs: { "data-testid": "bare-local-model-error" }
              })
            : null
        ),

      // Fast Decode (DSpark, +640 MB) 1-click companion control row
      h.div
        .class("oa-bare-local-dspark-row")
        .attrs({ "data-testid": "bare-local-model-dspark" })
        .children(
          h.div.class("flex flex-col gap-1 min-w-0 flex-1").children(
            h.div.class("flex items-center gap-2 flex-wrap").children(
              Icon(h, { name: "zap", size: 13 }),
              h.span
                .class("text-xs font-medium text-primary")
                .children("Fast Decode (DSpark, +640 MB)"),
              Badge(h, {
                color: dsparkBadge.color,
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-local-model-dspark-badge" },
                children: dsparkBadge.label
              })
            ),
            h.span.class("text-xs text-tertiary").children(
              dsparkActive
                ? `${lm.dspark.fileName} active for bit-exact speculative code decoding.`
                : lm.dspark.installed
                  ? lm.dspark.enabled
                    ? `${lm.dspark.fileName} (${dsparkSizeLabel}) verified alongside base weights.`
                    : `${lm.dspark.fileName} installed on disk (disabled via INK_DSPARK=0).`
                  : `Downloads ${lm.dspark.fileName} (${dsparkSizeLabel}) with SHA-256 verification for 1.5–2.6× faster decode.`
            ),
            dsparkBusy
              ? h.div
                  .class("oa-bare-local-progress")
                  .attrs({ "data-testid": "bare-local-model-dspark-progress" })
                  .children(
                    h.div
                      .class("oa-bare-local-progress-track")
                      .attrs({
                        role: "progressbar",
                        "aria-valuemin": "0",
                        "aria-valuemax": "100",
                        "aria-valuenow": String(dsparkProgressPct),
                        "aria-label": dsparkVerifying
                          ? "DSpark verification progress"
                          : "DSpark download progress"
                      })
                      .children(
                        h.div
                          .class("oa-bare-local-progress-fill")
                          .style({ width: `${dsparkProgressPct}%` })
                      ),
                    h.div
                      .class("oa-bare-local-progress-meta")
                      .attrs({ "data-testid": "bare-local-model-dspark-progress-text" })
                      .children(dsparkProgressLabel)
                  )
              : null
          ),
          h.div.class("flex items-center gap-2 shrink-0").children(
            dsparkBusy
              ? Button(h, {
                  color: "danger",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "bare-local-model-dspark-cancel-btn" },
                  onClick: BareMsg.LocalModelClickedCancel(),
                  children: "Cancel"
                })
              : lm.dspark.installed
                ? Button(h, {
                    color: "danger",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-dspark-remove-btn" },
                    onClick: BareMsg.LocalModelClickedRemoveDspark(),
                    children: "Remove DSpark"
                  })
                : Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: !hw.supported || isDownloading || isVerifying || model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-dspark-install-btn" },
                    onClick: BareMsg.LocalModelClickedInstallDspark(),
                    children: [Icon(h, { name: "download", size: 12 }), h.span("Install DSpark")]
                  }),
            Switch(h, {
              checked: lm.dspark.installed && lm.dspark.enabled,
              disabled: !hw.supported || model.localModelActionBusy || lm.server.state === "starting",
              ariaLabel: "Enable Fast Decode (DSpark)",
              testId: "bare-local-model-dspark-switch",
              onCheckedChange: (checked) => BareMsg.LocalModelToggledDspark({ enabled: checked })
            })
          )
        ),

      // Server status row
      h.div
        .class("oa-bare-local-server-row")
        .attrs({ "data-testid": "bare-local-model-server" })
        .children(
          h.div.class("flex flex-col gap-1 min-w-0").children(
            h.div.class("flex items-center gap-2 flex-wrap").children(
              h.span.class("text-xs font-medium text-primary").children("Inference Server"),
              Badge(h, {
                color: serverBadge.color,
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-local-model-server-badge" },
                children: serverBadge.label
              })
            ),
            telemetryLine !== null
              ? h.span
                  .class("oa-bare-local-telemetry")
                  .attrs({ "data-testid": "bare-local-model-telemetry" })
                  .children(telemetryLine)
              : null,
            lm.server.state === "failed" && lm.server.error
              ? h.span
                  .class("text-xs text-tertiary break-words")
                  .attrs({ "data-testid": "bare-local-model-server-error" })
                  .children(lm.server.error)
              : null
          ),
          h.div.class("flex items-center gap-1.5 shrink-0").children(
            lm.server.state === "ready" || lm.server.state === "starting"
              ? [
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-server-stop" },
                    onClick: BareMsg.LocalModelClickedServerStop(),
                    children: "Stop"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-server-restart" },
                    onClick: BareMsg.LocalModelClickedServerRestart(),
                    children: "Restart"
                  })
                ]
              : lm.server.state === "failed"
                ? [
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled: serverStartDisabled,
                      attrs: { "data-testid": "bare-local-model-server-retry" },
                      onClick: BareMsg.LocalModelClickedServerRestart(),
                      children: "Retry"
                    })
                  ]
                : [
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: serverStartDisabled,
                      attrs: { "data-testid": "bare-local-model-server-start" },
                      onClick: BareMsg.LocalModelClickedServerStart(),
                      children: "Start"
                    })
                  ],
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "bare-local-model-open-log" },
              onClick: BareMsg.LocalModelClickedOpenLog(),
              children: "Open Log"
            })
          )
        ),

      // Collapsible Advanced drawer
      h.div.class("oa-bare-local-advanced-wrap").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          attrs: {
            "data-testid": "bare-local-model-advanced-toggle",
            "aria-expanded": model.localModelAdvancedOpen ? "true" : "false"
          },
          onClick: BareMsg.LocalModelToggledAdvanced(),
          children: [
            Icon(h, {
              name: model.localModelAdvancedOpen ? "chevron-up" : "chevron-down",
              size: 13
            }),
            h.span("Advanced")
          ]
        }),
        model.localModelAdvancedOpen
          ? h.div
              .class("oa-bare-local-advanced")
              .attrs({ "data-testid": "bare-local-model-advanced" })
              .children(
                // Context window
                h.div.class("oa-bare-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Context Window"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Tokens allocated to KV cache for local Inkling 2 Mini.")
                  ),
                  Select(h, {
                    key: "bare-local-model-ctx-select",
                    props: {
                      value: String(lm.contextTokens),
                      items: ctxItems,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Local context window",
                      testId: "bare-local-model-ctx-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => BareMsg.LocalModelSelectedContext({ value })
                    }
                  })
                ),

                // Reasoning effort
                h.div.class("oa-bare-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Reasoning Effort"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Controls thinking depth on local turns.")
                  ),
                  Select(h, {
                    key: "bare-local-model-effort-select",
                    props: {
                      value: lm.reasoningEffort,
                      items: effortItems,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Local reasoning effort",
                      testId: "bare-local-model-effort-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => BareMsg.LocalModelSelectedReasoningEffort({ value })
                    }
                  })
                ),

                // Prewarm on startup
                h.div.class("oa-bare-local-adv-row").children(
                  h.div.class("flex flex-col gap-0.5 min-w-0").children(
                    h.span.class("text-xs font-medium text-primary").children("Prewarm Server"),
                    h.span
                      .class("text-xs text-tertiary")
                      .children("Warm Inkling 2 Mini in the background when local mode is selected.")
                  ),
                  Switch(h, {
                    checked: lm.prewarm,
                    ariaLabel: "Prewarm local model server",
                    testId: "bare-local-model-prewarm-switch",
                    onCheckedChange: (checked) =>
                      BareMsg.LocalModelToggledPrewarm({ enabled: checked })
                  })
                ),

                // Hugging Face token
                h.div.class("flex flex-col gap-1.5").children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span
                      .class("text-xs font-medium text-primary")
                      .children("Hugging Face Token"),
                    lm.hfTokenConfigured
                      ? Badge(h, {
                          color: "success",
                          variant: "soft",
                          size: "sm",
                          pill: true,
                          attrs: { "data-testid": "bare-local-model-hf-saved-badge" },
                          children: "Configured"
                        })
                      : null
                  ),
                  h.div.class("flex items-center gap-1.5").children(
                    h.div.class("min-w-0 flex-1").children(
                      Input(h, {
                        type: "password",
                        size: "xs",
                        value: model.localModelHfTokenDraft,
                        placeholder: lm.hfTokenConfigured
                          ? "Token configured (paste new token to replace)"
                          : "hf_… (optional, for gated variants)",
                        ariaLabel: "Hugging Face token",
                        testId: "bare-local-model-hf-input",
                        onInput: (value) => BareMsg.LocalModelHfTokenDraftChanged({ value })
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      disabled:
                        model.localModelHfTokenDraft.trim().length === 0 ||
                        model.localModelActionBusy,
                      attrs: { "data-testid": "bare-local-model-hf-save" },
                      onClick: BareMsg.LocalModelClickedSaveHfToken(),
                      children: "Save"
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: !lm.hfTokenConfigured || model.localModelActionBusy,
                      attrs: { "data-testid": "bare-local-model-hf-clear" },
                      onClick: BareMsg.LocalModelClickedClearHfToken(),
                      children: "Clear"
                    })
                  )
                ),

                // Import & Folder actions
                h.div.class("flex items-center gap-2 flex-wrap pt-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.localModelActionBusy,
                    attrs: { "data-testid": "bare-local-model-import-btn" },
                    onClick: BareMsg.LocalModelClickedImportGguf(),
                    children: [Icon(h, { name: "upload", size: 12 }), h.span("Import Local .gguf…")]
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "bare-local-model-reveal-btn" },
                    onClick: BareMsg.LocalModelClickedRevealDir(),
                    children: [Icon(h, { name: "folder", size: 12 }), h.span("Reveal Models Folder")]
                  })
                )
              )
          : null
      )
    )
}

const renderBareSettingsPane = (
  h: Html.H<BareMsg>,
  model: BareModel,
  opts: {
    readonly accountLabel: string
    readonly accountEmail: string | null
    readonly accountInitials: string
  }
) => {
  const isLocalOnly = model.authState === "local_only"
  const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
  const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
  const activeModelIsSubq = isSubqModel(model.selectedModel)
  const activeModelIsFireworks = isFireworksModel(model.selectedModel)
  const activeModelIsPsionic = activeModelIsLocal || activeModelIsErgo
  const activeModelBypassesCloudCredits =
    activeModelIsPsionic || activeModelIsSubq || activeModelIsFireworks
  const showLocalModelsCard = isElectronLocalModelHost() && model.localModel !== null
  const showErgoServerCard = isElectronLocalModelHost()
  const showSubqCard = isElectronLocalModelHost()
  const showFireworksCard = isElectronLocalModelHost()
  const credits = model.credits
  const byokOrLocalBadge = activeModelIsSubq
    ? "BYOK (SubQ)"
    : activeModelIsFireworks
      ? "BYOK (Fireworks)"
      : `$0.00 (${activeModelIsErgo ? "Ergo" : "Local"})`
  const balanceText =
    activeModelBypassesCloudCredits || isLocalOnly
      ? !isLocalOnly && credits.loaded && credits.balanceUsdMicros > 0
        ? `${formatUsdCredits(credits.balanceUsdMicros)} · ${byokOrLocalBadge}`
        : byokOrLocalBadge
      : credits.loaded
        ? formatUsdCredits(credits.balanceUsdMicros)
        : "—"
  const canClaim =
    !isLocalOnly &&
    !activeModelBypassesCloudCredits &&
    credits.loaded &&
    !credits.starterClaimed &&
    !credits.starterCapReached &&
    credits.balanceUsdMicros <= 0
  const expiryHint =
    !isLocalOnly && credits.loaded && credits.balanceUsdMicros > 0 && credits.nearestExpiryMs !== null
      ? formatCreditExpiryRemaining(credits.nearestExpiryMs)
      : null
  const creditsDescription =
    activeModelIsSubq
      ? "SubQ Savant uses your own SubQ API key directly (https://api.subq.ai/v1) and does not consume OpenAgents cloud credits."
      : activeModelIsFireworks
        ? "DeepSeek V4.1 Flash Ultra-fast runs directly via your Fireworks AI API key at $0.00 OpenAgents cloud credit cost."
      : activeModelIsErgo
        ? "Amazon Ergo 1.1T runs on your configured Psionic GPU/TPU server at $0.00 OpenAgents cloud credit cost."
        : activeModelIsLocal || isLocalOnly
          ? "Local Inkling 2 Mini runs on your GPU at $0.00 per turn. Cloud credits apply only to OpenAgents Cloud models."
        : !credits.loaded
          ? "Live USD credit balance will appear once synced."
          : credits.balanceUsdMicros > 0
            ? expiryHint
              ? `Available for cloud & desktop inference · ${expiryHint}`
              : "Available for cloud & desktop inference."
            : canClaim
              ? `Connect GitHub to claim $${STARTER_CREDIT_DOLLARS} in starter credits.`
              : "No USD credits currently remaining on this account."

  const modelItems = (model.availableModels.length > 0
    ? model.availableModels
    : DEFAULT_BARE_MODELS
  ).map((m) => ({
    value: m.id,
    label: m.name
  }))

  return h.main
    .key("bare-settings-view")
    .class("oa-bare-settings-scroll")
    .attrs({ "data-testid": "bare-settings-view" })
    .children(
      h.div.class("oa-bare-settings-inner").children(
        h.div.class("flex flex-col gap-1").children(
          h.h2.class("text-lg font-semibold text-primary").children("Settings"),
          h.p
            .class("text-xs text-secondary")
            .children("Manage your account, appearance, credits, default model, and tool approvals.")
        ),

        h.div.class("flex flex-col gap-3").children(
          // 1. Account
          Item(h, { variant: "outline" }).children(
            h.span.class("oa-sidebar-avatar").children(opts.accountInitials),
            ItemContent(h, [
              ItemTitle(h, opts.accountLabel),
              ItemDescription(
                h,
                opts.accountEmail ??
                  (isLocalOnly
                    ? "Offline · Inkling 2 Mini ($0.00)"
                    : "Signed in to OpenAgents")
              )
            ]),
            ItemActions(h, [
              isLocalOnly
                ? Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-signin-btn" },
                    onClick: BareMsg.RequestedSignInFromLocalOnly(),
                    children: [
                      Icon(h, { name: "cloud", size: 12 }),
                      h.span("Sign in for Cloud Models & Sync")
                    ]
                  })
                : Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-signout" },
                    onClick: BareMsg.RequestedLogout(),
                    children: [Icon(h, { name: "log-out", size: 12 }), h.span("Sign out")]
                  })
            ])
          ),

          // 2. Appearance (7 selectable, live-previewable workspace themes)
          AppearanceThemeSection(h, {
            testId: "bare-settings-appearance",
            selectedTheme: model.colorTheme,
            previewTheme: model.previewColorTheme,
            pinnedPreview: model.pinnedPreviewColorTheme,
            onSelectTheme: (themeId) => BareMsg.SettingsSelectedColorTheme({ themeId }),
            onHoverPreviewTheme: (themeId) => BareMsg.SettingsHoveredColorTheme({ themeId }),
            onTogglePinPreviewTheme: (themeId) =>
              BareMsg.SettingsToggledPinPreviewColorTheme({ themeId }),
            onClearPreview: () => BareMsg.SettingsClearedColorThemePreview()
          }),

          // 3. Usage & Credits (USD only)
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Usage & Credits"),
              ItemDescription(h, creditsDescription)
            ]),
            ItemActions(h, [
              h.span
                .class("font-mono text-sm font-semibold text-primary tabular-nums")
                .attrs({ "data-testid": "bare-settings-credits-amount" })
                .children(balanceText),
              canClaim
                ? Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-claim-btn" },
                    onClick: BareMsg.CreditsClickedOpenClaim(),
                    children: `Claim $${STARTER_CREDIT_DOLLARS}`
                  })
                : null,
              !isLocalOnly
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: {
                      "data-testid": "bare-settings-credits-refresh",
                      "aria-label": "Refresh credit balance"
                    },
                    onClick: BareMsg.CreditsClickedRefresh(),
                    children: "Refresh"
                  })
                : null
            ])
          ),

          // 3. Default Model
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Default Model"),
              ItemDescription(h, "Model used for new prompts and edits.")
            ]),
            ItemActions(h, [
              Select(h, {
                key: "bare-settings-model-select",
                props: {
                  value: model.selectedModel,
                  items: modelItems,
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Default model",
                  testId: "bare-settings-model-select"
                },
                onEmit: {
                  Picked: ({ value }) => BareMsg.SettingsSelectedModel({ model: value })
                }
              })
            ])
          ),

          // 3b. Local Models (Psionic) — strictly Electron-only
          showLocalModelsCard && model.localModel !== null
            ? renderLocalModelsSettingsCard(h, model, model.localModel)
            : null,

          // 3b-i. Fireworks AI (DeepSeek V4.1 Flash Ultra-fast) — Electron-only
          showFireworksCard
            ? (() => {
                const fw = model.fireworksStatus
                const statusBadge: {
                  readonly label: string
                  readonly color: "secondary" | "success" | "warning" | "danger" | "info"
                } = model.fireworksActionBusy
                  ? { label: "Checking…", color: "info" }
                  : fw?.reachable
                    ? { label: "Connected", color: "success" }
                    : fw?.hasApiKey
                      ? { label: fw.error ? "Auth Error" : "Saved", color: "warning" }
                      : { label: "Not configured", color: "secondary" }
                const connectedMetaParts: Array<string> = []
                if (fw?.reachable) {
                  connectedMetaParts.push(fw.wireModel)
                  if (fw.maxCtx) {
                    const mCtx = fw.maxCtx / 1_048_576
                    connectedMetaParts.push(
                      mCtx >= 1 ? `${Number.isInteger(mCtx) ? mCtx : mCtx.toFixed(1)}M ctx` : `${Math.round(fw.maxCtx / 1024)}K ctx`
                    )
                  }
                  if (fw.latencyMs !== null) connectedMetaParts.push(`${fw.latencyMs}ms`)
                  if (fw.keySource === "env") connectedMetaParts.push("via FIREWORKS_API_KEY")
                  else if (fw.keySource === "opencode_auth") connectedMetaParts.push("via OpenCode auth")
                }
                const errLine = model.fireworksError ?? fw?.error ?? null
                return h.section
                  .key("bare-settings-fireworks")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-fireworks" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          h.h3
                            .class("text-sm font-semibold text-primary")
                            .children("Fireworks AI (DeepSeek V4.1 Flash Ultra-fast)"),
                          Badge(h, {
                            color: statusBadge.color,
                            variant: "soft",
                            size: "sm",
                            pill: true,
                            attrs: { "data-testid": "bare-fireworks-status-badge" },
                            children: statusBadge.label
                          })
                        ),
                        h.p
                          .class("text-xs text-secondary")
                          .children(
                            "Stream DeepSeek V4.1 Flash 1017 Ultra-fast (1M ctx) directly through Fireworks AI using your API key."
                          )
                      )
                    ),
                    h.div.class("flex flex-col gap-2 pt-1").children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("flex-1 min-w-0").children(
                          Input(h, {
                            value: model.fireworksApiKeyDraft,
                            placeholder: fw?.hasApiKey
                              ? "API key saved — paste a new key to replace"
                              : "fw_...",
                            type: "password",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Fireworks AI API key",
                            testId: "bare-fireworks-key-input",
                            onInput: (value) => BareMsg.FireworksApiKeyDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          disabled:
                            model.fireworksActionBusy || model.fireworksApiKeyDraft.trim().length === 0,
                          attrs: { "data-testid": "bare-fireworks-save-btn" },
                          onClick: BareMsg.FireworksClickedSaveAndTest(),
                          children: model.fireworksActionBusy ? "Testing…" : "Save & Test"
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.fireworksActionBusy || !fw?.hasApiKey,
                          attrs: { "data-testid": "bare-fireworks-test-btn" },
                          onClick: BareMsg.FireworksClickedTest(),
                          children: "Test"
                        }),
                        fw?.keySource === "desktop_secret"
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              disabled: model.fireworksActionBusy,
                              attrs: { "data-testid": "bare-fireworks-clear-btn" },
                              onClick: BareMsg.FireworksClickedClearApiKey(),
                              children: "Clear"
                            })
                          : null
                      ),
                      connectedMetaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-fireworks-meta" })
                            .children(`Ready: ${connectedMetaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-fireworks-error" })
                            .children(errLine)
                        : null
                    )
                  )
              })()
            : null,

          // 3b-ii. Amazon Ergo 1.1T (Psionic GPU/TPU Server) — Electron-only
          showErgoServerCard
            ? (() => {
                const es = model.ergoStatus
                const statusBadge: {
                  readonly label: string
                  readonly color: "secondary" | "success" | "warning" | "danger" | "info"
                } = model.ergoActionBusy
                  ? { label: "Checking…", color: "info" }
                  : es?.reachable
                    ? { label: "Connected", color: "success" }
                    : es?.configured
                      ? { label: "Offline", color: "warning" }
                      : { label: "Not configured", color: "secondary" }
                const connectedMetaParts: Array<string> = []
                if (es?.reachable) {
                  if (es.gpus) connectedMetaParts.push(`${es.gpus}× GPU`)
                  if (es.backend) connectedMetaParts.push(es.backend)
                  if (es.specK) connectedMetaParts.push(`DSpark K=${es.specK}`)
                  if (es.maxCtx) connectedMetaParts.push(`${Math.round(es.maxCtx / 1024)}K ctx`)
                  if (es.latencyMs !== null) connectedMetaParts.push(`${es.latencyMs}ms`)
                }
                const errLine = model.ergoError ?? es?.error ?? null
                return h.section
                  .key("bare-settings-ergo-server")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-ergo-server" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          h.h3
                            .class("text-sm font-semibold text-primary")
                            .children("Amazon Ergo 1.1T (Psionic Server)"),
                          Badge(h, {
                            color: statusBadge.color,
                            variant: "soft",
                            size: "sm",
                            pill: true,
                            attrs: { "data-testid": "bare-ergo-status-badge" },
                            children: statusBadge.label
                          })
                        ),
                        h.p
                          .class("text-xs text-secondary")
                          .children(
                            "Connect OpenAgents Desktop to a running psionic-ergo-tp16-dspark --serve endpoint (SSH tunnel or remote URL)."
                          )
                      )
                    ),
                    h.div.class("flex flex-col gap-2 pt-1").children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("flex-1 min-w-0").children(
                          Input(h, {
                            value: model.ergoUrlDraft,
                            placeholder: DEFAULT_ERGO_URL_PLACEHOLDER,
                            type: "url",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Psionic Ergo server URL",
                            testId: "bare-ergo-url-input",
                            onInput: (value) => BareMsg.ErgoUrlDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          disabled: model.ergoActionBusy,
                          attrs: { "data-testid": "bare-ergo-save-btn" },
                          onClick: BareMsg.ErgoClickedSaveAndTest(),
                          children: model.ergoActionBusy ? "Testing…" : "Save & Test"
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.ergoActionBusy || !es?.configured,
                          attrs: { "data-testid": "bare-ergo-test-btn" },
                          onClick: BareMsg.ErgoClickedTest(),
                          children: "Ping"
                        })
                      ),
                      connectedMetaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-ergo-meta" })
                            .children(`Ready: ${connectedMetaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-ergo-error" })
                            .children(errLine)
                        : null
                    )
                  )
              })()
            : null,

          // 3b-iii. SubQ Savant (4M Context · BYOK) — Electron-only
          showSubqCard
            ? (() => {
                const sq = model.subqStatus
                const statusBadge: {
                  readonly label: string
                  readonly color: "secondary" | "success" | "warning" | "danger" | "info"
                } = model.subqActionBusy
                  ? { label: "Checking…", color: "info" }
                  : sq?.reachable
                    ? { label: "Connected", color: "success" }
                    : sq?.configured
                      ? { label: "API Key Set", color: "info" }
                      : { label: "Not configured", color: "secondary" }
                const metaParts: Array<string> = []
                if (sq?.reachable) {
                  metaParts.push(sq.model)
                  metaParts.push("4M ctx")
                  if (sq.latencyMs !== null) metaParts.push(`${sq.latencyMs}ms`)
                }
                const errLine = model.subqError ?? sq?.error ?? null
                return h.section
                  .key("bare-settings-subq")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-subq" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          h.h3
                            .class("text-sm font-semibold text-primary")
                            .children("SubQ Savant (4M Context · BYOK)"),
                          Badge(h, {
                            color: statusBadge.color,
                            variant: "soft",
                            size: "sm",
                            pill: true,
                            attrs: { "data-testid": "bare-subq-status-badge" },
                            children: statusBadge.label
                          })
                        ),
                        h.p
                          .class("text-xs text-secondary")
                          .children(
                            "Connect OpenAgents Desktop directly to SubQ Savant (https://api.subq.ai/v1) using your SubQ API key."
                          )
                      )
                    ),
                    h.div.class("flex flex-col gap-2 pt-1").children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("flex-1 min-w-0").children(
                          Input(h, {
                            value: model.subqApiKeyDraft,
                            placeholder: sq?.configured
                              ? "SubQ API key saved (enter new key to replace)"
                              : "Enter SubQ API key (sk-proj-...)",
                            type: "password",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "SubQ API key",
                            testId: "bare-subq-apikey-input",
                            onInput: (value) => BareMsg.SubqApiKeyDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          disabled: model.subqActionBusy || model.subqApiKeyDraft.trim().length === 0,
                          attrs: { "data-testid": "bare-subq-save-btn" },
                          onClick: BareMsg.SubqClickedSaveAndTest(),
                          children: model.subqActionBusy ? "Testing…" : "Save & Test"
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.subqActionBusy || !sq?.configured,
                          attrs: { "data-testid": "bare-subq-test-btn" },
                          onClick: BareMsg.SubqClickedTest(),
                          children: "Test"
                        }),
                        sq?.configured
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              disabled: model.subqActionBusy,
                              attrs: { "data-testid": "bare-subq-clear-btn" },
                              onClick: BareMsg.SubqClickedClearKey(),
                              children: "Clear"
                            })
                          : null
                      ),
                      metaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-subq-meta" })
                            .children(`Ready: ${metaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-subq-error" })
                            .children(errLine)
                        : null
                    )
                  )
              })()
            : null,

          // 4. Tool Approvals
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Tool Approvals"),
              ItemDescription(
                h,
                model.interactiveApprovals
                  ? "Ask for confirmation before running shell commands or editing files."
                  : "Run safe workspace tools automatically without interruption."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: model.interactiveApprovals,
                ariaLabel: "Require tool approvals",
                testId: "bare-settings-approvals-switch",
                onCheckedChange: (checked) =>
                  BareMsg.SettingsToggledApprovals({ enabled: checked })
              })
            ])
          )
        )
      )
    )
}

const bareMessagesEquivalent = (
  a: ReadonlyArray<BareMessage>,
  b: ReadonlyArray<BareMessage>
): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id ||
      left.role !== right.role ||
      left.text !== right.text ||
      left.errorText !== right.errorText ||
      left.streaming !== right.streaming ||
      (left.stats !== undefined) !== (right.stats !== undefined) ||
      (left.stats?.tokPerSec ?? 0) !== (right.stats?.tokPerSec ?? 0) ||
      (left.stats?.ttftMs ?? 0) !== (right.stats?.ttftMs ?? 0) ||
      (left.attachments?.length ?? 0) !== (right.attachments?.length ?? 0) ||
      left.activity.length !== right.activity.length
    ) {
      return false
    }
    if (left.activity.length > 0) {
      const lTail = left.activity[left.activity.length - 1]!
      const rTail = right.activity[right.activity.length - 1]!
      if (
        lTail.kind !== rTail.kind ||
        lTail.running !== rTail.running ||
        (lTail.text ?? "") !== (rTail.text ?? "") ||
        (lTail.output ?? "") !== (rTail.output ?? "")
      ) {
        return false
      }
    }
  }
  return true
}

const subagentWorktreeLeaf = (dir: string): string => {
  const clean = dir.trim().replace(/[\\/]+$/, "")
  if (clean.length === 0) return ""
  const parts = clean.split(/[\\/]/).filter((p) => p.length > 0)
  return parts[parts.length - 1] ?? ""
}

const formatSubagentElapsed = (sub: BareSubagentState, nowMs: number): string => {
  if (sub.startedAtMs <= 0) return ""
  const end = sub.status === "running" ? Math.max(nowMs, sub.startedAtMs) : (sub.endedAtMs ?? sub.startedAtMs)
  const secs = Math.floor(Math.max(0, end - sub.startedAtMs) / 1000)
  if (secs < 1) return sub.status === "running" ? "0s" : ""
  return formatElapsedSeconds(secs)
}

const formatSubagentStatusLabel = (sub: BareSubagentState): string => {
  if (sub.waitingPermission) return "Waiting for approval"
  switch (sub.status) {
    case "running":
      return "Running"
    case "completed":
      return "Done"
    case "failed":
      return "Failed"
    case "stopped":
      return "Stopped"
  }
}

const renderSubagentGlyph = <Msg>(
  h: Html.H<Msg>,
  sub: BareSubagentState,
  size = 13
) => {
  if (sub.status === "running") {
    return Icon(h, { name: "loader", size, className: "oa-ai-spin" })
  }
  if (sub.status === "failed") {
    return Icon(h, { name: "alert-circle", size })
  }
  if (sub.status === "stopped") {
    return Icon(h, { name: "square", size: Math.max(10, size - 2) })
  }
  return Icon(h, { name: "check-circle", size })
}

const renderSubagentsLiveStrip = (h: Html.H<BareMsg>, model: BareModel) => {
  if (model.subagents.length === 0) return null
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const runningCount = model.subagents.filter((s) => s.status === "running").length
  const failedCount = model.subagents.filter((s) => s.status === "failed").length
  const expanded =
    model.subagentsStripExpanded !== null ? model.subagentsStripExpanded : runningCount > 0

  const summaryText =
    runningCount > 0
      ? `${runningCount} of ${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"} running`
      : failedCount > 0
        ? `${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"} · ${failedCount} failed`
        : `${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"} completed`

  return h.section
    .key("bare-subagents-strip")
    .class("oa-subagents-strip")
    .attrs({
      "data-testid": "bare-subagents-strip",
      "data-running": runningCount > 0 ? "true" : "false",
      "data-expanded": expanded ? "true" : "false",
      "aria-label": "Subagents"
    })
    .children(
      h.div.class("oa-subagents-strip-head").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "sm",
          className: "oa-subagents-strip-toggle",
          attrs: {
            "aria-expanded": String(expanded),
            "data-testid": "bare-subagents-strip-toggle"
          },
          onClick: BareMsg.ToggledSubagentsStrip(),
          children: [
            h.span
              .class("oa-subagents-strip-icon")
              .attrs({ "aria-hidden": "true" })
              .children(
                runningCount > 0
                  ? Icon(h, { name: "loader", size: 13, className: "oa-ai-spin" })
                  : Icon(h, { name: "bot", size: 13 })
              ),
            h.span.class("oa-subagents-strip-title").children(summaryText),
            h.span
              .class("oa-subagents-strip-chevron")
              .attrs({ "data-open": expanded ? "true" : undefined, "aria-hidden": "true" })
              .children(Icon(h, { name: "chevron-right", size: 12 }))
          ]
        }),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          className: "oa-subagents-strip-inspect",
          attrs: {
            "data-testid": "bare-subagents-strip-open-pane"
          },
          onClick: BareMsg.ToggledSubagentPane(),
          children: h.span(
            model.rightPaneMode === "subagent" && model.activeSubagentId !== null
              ? "Hide pane"
              : "Inspect"
          )
        })
      ),
      expanded
        ? h.div.class("oa-subagents-strip-list").children(
            ...model.subagents.map((sub) => {
              const isSelected =
                model.rightPaneMode === "subagent" && model.activeSubagentId === sub.id
              const wt = subagentWorktreeLeaf(sub.directory)
              const showWt = wt.length > 0 && sub.directory !== model.cwd
              const elapsed = formatSubagentElapsed(sub, nowMs)
              const stopping = model.subagentStoppingId === sub.id
              const liveAction = sub.waitingPermission
                ? "Waiting for approval"
                : sub.status === "running"
                  ? sub.currentAction || "Working…"
                  : sub.status === "failed"
                    ? sub.errorText || "Failed"
                    : sub.status === "stopped"
                      ? "Stopped"
                      : "Completed"

              return h.div
                .key(sub.id)
                .class("oa-subagent-card")
                .attrs({
                  "data-testid": `bare-subagent-card-${sub.id}`,
                  "data-status": sub.status,
                  "data-selected": isSelected ? "true" : undefined
                })
                .children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    className: "oa-subagent-card-main",
                    attrs: {
                      "data-testid": `bare-subagent-open-${sub.id}`
                    },
                    onClick: BareMsg.OpenedSubagent({ id: sub.id }),
                    children: [
                      h.span
                        .class("oa-subagent-card-glyph")
                        .attrs({
                          "data-status": sub.status,
                          "aria-hidden": "true"
                        })
                        .children(renderSubagentGlyph(h, sub, 13)),
                      h.div.class("oa-subagent-card-body").children(
                        h.div.class("oa-subagent-card-top").children(
                          h.span
                            .class("oa-subagent-card-name")
                            .attrs({ title: sub.description || sub.title })
                            .children(sub.description || sub.title),
                          showWt
                            ? h.span
                                .class("oa-subagent-card-wt")
                                .attrs({ title: sub.directory })
                                .children(wt)
                            : null
                        ),
                        h.div.class("oa-subagent-card-meta").children(
                          h.span
                            .class("oa-subagent-card-action")
                            .attrs({ title: liveAction })
                            .children(liveAction),
                          sub.toolCount > 0
                            ? h.span.class("oa-subagent-card-stat").children(
                                `${sub.toolCount} ${sub.toolCount === 1 ? "tool" : "tools"}`
                              )
                            : null,
                          elapsed.length > 0
                            ? h.span.class("oa-subagent-card-stat").children(elapsed)
                            : null
                        )
                      )
                    ]
                  }),
                  sub.status === "running"
                    ? Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        uniform: true,
                        disabled: stopping,
                        className: "oa-subagent-card-stop",
                        attrs: {
                          title: "Stop subagent",
                          "aria-label": `Stop ${sub.description || sub.title}`,
                          "data-testid": `bare-subagent-stop-${sub.id}`
                        },
                        onClick: BareMsg.RequestedStopSubagent({ id: sub.id }),
                        children: Icon(h, { name: "square", size: 10 })
                      })
                    : null
                )
            })
          )
        : null
    )
}

const renderSubagentTranscriptPane = (
  h: Html.H<BareMsg>,
  model: BareModel,
  sub: BareSubagentState,
  showExpandAction: boolean
) => {
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const elapsed = formatSubagentElapsed(sub, nowMs)
  const wt = subagentWorktreeLeaf(sub.directory)
  const agentBadge =
    sub.agent.length > 0 ? sub.agent[0]!.toUpperCase() + sub.agent.slice(1) : "Subagent"
  const statusLabel = formatSubagentStatusLabel(sub)
  const stopping = model.subagentStoppingId === sub.id
  const canSendFollowUp = !model.subagentSubmitting && model.subagentDraft.trim().length > 0
  const durationMs =
    sub.startedAtMs > 0 && sub.endedAtMs !== null && sub.endedAtMs >= sub.startedAtMs
      ? sub.endedAtMs - sub.startedAtMs
      : undefined

  return h.div
    .key("bare-subagent-pane")
    .class("oa-subagent-pane")
    .attrs({
      "data-testid": "bare-subagent-pane",
      "data-status": sub.status,
      "aria-label": `Subagent ${sub.description || sub.title}`
    })
    .children(
      model.subagents.length > 1
        ? h.div
            .class("oa-subagent-tabs")
            .attrs({ "data-testid": "bare-subagent-tabs", role: "tablist" })
            .children(
              ...model.subagents.map((item) => {
                const active = item.id === sub.id
                return Button(h, {
                  key: `tab-${item.id}`,
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  selected: active,
                  className: "oa-subagent-tab",
                  attrs: {
                    role: "tab",
                    "aria-selected": String(active),
                    "data-active": active ? "true" : undefined,
                    "data-status": item.status,
                    "data-testid": `bare-subagent-tab-${item.id}`,
                    title: item.description || item.title
                  },
                  onClick: BareMsg.OpenedSubagent({ id: item.id }),
                  children: [
                    h.span
                      .class("oa-subagent-tab-glyph")
                      .attrs({ "data-status": item.status, "aria-hidden": "true" })
                      .children(renderSubagentGlyph(h, item, 11)),
                    h.span.class("oa-subagent-tab-label").children(item.description || item.title)
                  ]
                })
              })
            )
        : null,
      h.header.class("oa-subagent-pane-head").children(
        h.div.class("oa-subagent-pane-title-row").children(
          h.span
            .class("oa-subagent-pane-glyph")
            .attrs({ "data-status": sub.status, "aria-hidden": "true" })
            .children(renderSubagentGlyph(h, sub, 14)),
          h.div
            .class("oa-subagent-pane-title")
            .attrs({ title: sub.description || sub.title })
            .children(sub.description || sub.title),
          h.div.class("oa-subagent-pane-actions").children(
            sub.status === "running"
              ? Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  disabled: stopping,
                  attrs: { "data-testid": "bare-subagent-pane-stop" },
                  onClick: BareMsg.RequestedStopSubagent({ id: sub.id }),
                  children: [
                    Icon(h, { name: "square", size: 10 }),
                    h.span(stopping ? "Stopping…" : "Stop")
                  ]
                })
              : null,
            showExpandAction
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: {
                    "aria-label": model.rightPaneExpanded
                      ? "Restore right pane width"
                      : "Expand right pane",
                    title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
                    "data-expanded": model.rightPaneExpanded ? "true" : "false",
                    "data-testid": "bare-right-pane-expand"
                  },
                  onClick: BareMsg.ToggledRightPaneExpanded(),
                  children: Icon(h, {
                    name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
                    size: 13
                  })
                })
              : null,
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: {
                "aria-label": "Close subagent pane",
                "data-testid": "bare-subagent-pane-close"
              },
              onClick: BareMsg.ClosedSubagentPane(),
              children: Icon(h, { name: "x", size: 14 })
            })
          )
        ),
        h.div.class("oa-subagent-pane-meta").children(
          h.span
            .class("oa-subagent-badge")
            .attrs({ "data-status": sub.status })
            .children(statusLabel),
          h.span.class("oa-subagent-meta-chip").children(
            Icon(h, { name: "bot", size: 11 }),
            h.span(agentBadge)
          ),
          wt.length > 0
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ title: sub.directory })
                .children(Icon(h, { name: "git-branch", size: 11 }), h.span(wt))
            : null,
          sub.toolCount > 0
            ? h.span.class("oa-subagent-meta-text").children(
                `${sub.toolCount} ${sub.toolCount === 1 ? "tool" : "tools"}`
              )
            : null,
          elapsed.length > 0
            ? h.span.class("oa-subagent-meta-text").children(elapsed)
            : null
        )
      ),
      h.div
        .key(`sub-scroll-${sub.id}`)
        .class("oa-subagent-pane-scroll")
        .attrs({ "data-testid": "bare-subagent-scroll" })
        .children(
          sub.prompt.trim().length > 0
            ? h.div
                .class("oa-subagent-prompt-bubble")
                .attrs({ "data-testid": "bare-subagent-prompt" })
                .children(sub.prompt)
            : null,
          sub.activity.length > 0
            ? ActivityGroup(h, {
                key: `sub-act-${sub.id}`,
                props: {
                  items: [...sub.activity],
                  streaming: sub.status === "running",
                  defaultOpen: true,
                  openableSubagents: true,
                  ...(durationMs !== undefined ? { durationMs } : {})
                },
                onEmit: {
                  SelectedSubagent: ({ id }) => BareMsg.OpenedSubagent({ id }),
                  StopSubagent: ({ id }) => BareMsg.RequestedStopSubagent({ id })
                }
              })
            : null,
          sub.reply.trim().length > 0
            ? h.div
                .key(`sub-reply-${sub.id}`)
                .attrs({ "data-testid": "bare-subagent-reply" })
                .children(
                  MarkdownView(h, {
                    content: sub.reply,
                    className: "oa-bare-reply",
                    streaming: sub.status === "running"
                  })
                )
            : null,
          sub.errorText.trim().length > 0
            ? h.div
                .class("oa-bare-error")
                .attrs({ "data-testid": "bare-subagent-error" })
                .children(sub.errorText)
            : null,
          sub.status === "running"
            ? WorkingRow(h, { label: sub.currentAction || "Working…" })
            : sub.status === "stopped"
              ? h.div.class("oa-subagent-stopped-note").children("Subagent stopped.")
              : sub.activity.length === 0 && sub.reply.trim().length === 0 && sub.errorText.trim().length === 0
                ? h.div.class("oa-subagent-stopped-note").children("No activity recorded yet.")
                : null
        ),
      h.form
        .class("oa-subagent-composer")
        .attrs({ "data-testid": "bare-subagent-composer" })
        .on("submit", () => BareMsg.SubmittedSubagentMessage(), { preventDefault: true })
        .children(
          Textarea(h, {
            value: model.subagentDraft,
            placeholder:
              sub.status === "running"
                ? "Steer this subagent…"
                : "Send a follow-up to this subagent…",
            rows: 1,
            maxRows: 4,
            autoResize: true,
            variant: "outline",
            attrs: {
              "aria-label": "Message subagent",
              "data-testid": "bare-subagent-input"
            },
            onInput: (value): BareMsg => BareMsg.SubagentDraftChanged({ value }),
            onKeyDown: (evt): BareMsg | undefined => {
              if (evt.key === "Enter" && !evt.shift && !evt.composing) {
                return BareMsg.SubmittedSubagentMessage()
              }
              return undefined
            }
          }),
          Button(h, {
            type: "submit",
            color: "primary",
            variant: "solid",
            size: "xs",
            pill: true,
            uniform: true,
            disabled: !canSendFollowUp,
            attrs: {
              "aria-label": "Send message to subagent",
              "data-testid": "bare-subagent-send"
            },
            children: Icon(h, { name: "arrow-up", size: 13 })
          })
        )
    )
}

const formatBackgroundJobElapsed = (job: BareBackgroundJobState, nowMs: number): string => {
  if (job.startedAtMs <= 0) return ""
  const end =
    job.status === "running"
      ? Math.max(nowMs, job.startedAtMs)
      : (job.endedAtMs ?? job.startedAtMs)
  const secs = Math.floor(Math.max(0, end - job.startedAtMs) / 1000)
  if (secs < 1) return job.status === "running" ? "0s" : ""
  return formatElapsedSeconds(secs)
}

const formatBackgroundJobKindLabel = (kind: BareBackgroundJobKind): string => {
  switch (kind) {
    case "shell":
      return "Shell"
    case "image":
      return "Image"
    case "video":
      return "Video"
    case "codemode":
      return "Code"
  }
}

const formatBackgroundJobStatusLabel = (job: BareBackgroundJobState): string => {
  switch (job.status) {
    case "running":
      return "Running"
    case "completed":
      return job.exitCode !== null && job.exitCode !== 0 ? `Exit ${job.exitCode}` : "Done"
    case "failed":
      return job.exitCode !== null ? `Failed (exit ${job.exitCode})` : "Failed"
    case "stopped":
      return job.signal.length > 0 ? `Stopped (${job.signal})` : "Stopped"
  }
}

const renderBackgroundJobKindIcon = <Msg>(
  h: Html.H<Msg>,
  kind: BareBackgroundJobKind,
  size = 11
) => {
  switch (kind) {
    case "shell":
      return Icon(h, { name: "terminal", size })
    case "image":
      return Icon(h, { name: "image", size })
    case "video":
      return Icon(h, { name: "camera", size })
    case "codemode":
      return Icon(h, { name: "code", size })
  }
}

const renderBackgroundJobGlyph = <Msg>(
  h: Html.H<Msg>,
  job: BareBackgroundJobState,
  size = 13
) => {
  if (job.status === "running") {
    return Icon(h, { name: "loader", size, className: "oa-ai-spin" })
  }
  if (job.status === "failed") {
    return Icon(h, { name: "alert-circle", size })
  }
  if (job.status === "stopped") {
    return Icon(h, { name: "square", size: Math.max(10, size - 2) })
  }
  return Icon(h, { name: "check-circle", size })
}

const renderBackgroundJobsLiveStrip = (h: Html.H<BareMsg>, model: BareModel) => {
  if (model.jobs.length === 0) return null
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const runningCount = model.jobs.filter((j) => j.status === "running").length
  const failedCount = model.jobs.filter((j) => j.status === "failed").length
  const expanded =
    model.jobsStripExpanded !== null ? model.jobsStripExpanded : runningCount > 0

  const summaryText =
    runningCount > 0
      ? runningCount === model.jobs.length
        ? `${runningCount} background ${runningCount === 1 ? "job" : "jobs"} running`
        : `${runningCount} of ${model.jobs.length} background jobs running`
      : failedCount > 0
        ? `${model.jobs.length} background ${model.jobs.length === 1 ? "job" : "jobs"} · ${failedCount} failed`
        : `${model.jobs.length} background ${model.jobs.length === 1 ? "job" : "jobs"} completed`

  return h.section
    .key("bare-jobs-strip")
    .class("oa-subagents-strip oa-jobs-strip")
    .attrs({
      "data-testid": "bare-jobs-strip",
      "data-running": runningCount > 0 ? "true" : "false",
      "data-expanded": expanded ? "true" : "false",
      "aria-label": "Background jobs"
    })
    .children(
      h.div.class("oa-subagents-strip-head").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "sm",
          className: "oa-subagents-strip-toggle",
          attrs: {
            "aria-expanded": String(expanded),
            "data-testid": "bare-jobs-strip-toggle"
          },
          onClick: BareMsg.ToggledJobsStrip(),
          children: [
            h.span
              .class("oa-subagents-strip-icon")
              .attrs({ "aria-hidden": "true" })
              .children(
                runningCount > 0
                  ? Icon(h, { name: "loader", size: 13, className: "oa-ai-spin" })
                  : Icon(h, { name: "terminal", size: 13 })
              ),
            h.span.class("oa-subagents-strip-title").children(summaryText),
            h.span
              .class("oa-subagents-strip-chevron")
              .attrs({ "data-open": expanded ? "true" : undefined, "aria-hidden": "true" })
              .children(Icon(h, { name: "chevron-right", size: 12 }))
          ]
        }),
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          className: "oa-subagents-strip-inspect",
          attrs: {
            "data-testid": "bare-jobs-strip-open-pane"
          },
          onClick: BareMsg.ToggledJobPane(),
          children: h.span(
            model.rightPaneMode === "jobs" && model.activeJobId !== null
              ? "Hide output"
              : "Live output"
          )
        })
      ),
      expanded
        ? h.div.class("oa-subagents-strip-list").children(
            ...model.jobs.map((job) => {
              const isSelected =
                model.rightPaneMode === "jobs" && model.activeJobId === job.id
              const cwdLeaf = subagentWorktreeLeaf(job.cwd)
              const showCwd =
                model.cwd.trim().length > 0 && cwdLeaf.length > 0 && job.cwd !== model.cwd
              const elapsed = formatBackgroundJobElapsed(job, nowMs)
              const stopping = model.jobStoppingId === job.id
              const previewText =
                job.outputPreview.trim().length > 0
                  ? job.outputPreview.trim()
                  : job.status === "running"
                    ? "Running in background…"
                    : formatBackgroundJobStatusLabel(job)
              const displayTitle = job.title || job.command || "Background job"

              return h.div
                .key(job.id)
                .class("oa-subagent-card oa-job-card")
                .attrs({
                  "data-testid": `bare-job-card-${job.id}`,
                  "data-status": job.status,
                  "data-job-kind": job.kind,
                  "data-selected": isSelected ? "true" : undefined
                })
                .children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    className: "oa-subagent-card-main",
                    attrs: {
                      "data-testid": `bare-job-open-${job.id}`
                    },
                    onClick: BareMsg.OpenedJob({ id: job.id }),
                    children: [
                      h.span
                        .class("oa-subagent-card-glyph")
                        .attrs({
                          "data-status": job.status,
                          "aria-hidden": "true"
                        })
                        .children(renderBackgroundJobGlyph(h, job, 13)),
                      h.div.class("oa-subagent-card-body").children(
                        h.div.class("oa-subagent-card-top").children(
                          h.span
                            .class("oa-subagent-card-name oa-job-card-name")
                            .attrs({ title: job.command || displayTitle })
                            .children(displayTitle),
                          h.span
                            .class("oa-subagent-card-wt oa-job-card-chip oa-job-card-kind")
                            .children(formatBackgroundJobKindLabel(job.kind)),
                          job.pid !== null && job.status === "running"
                            ? h.span
                                .class("oa-subagent-card-wt oa-job-card-chip")
                                .attrs({ title: `Process ID ${job.pid}` })
                                .children(`PID ${job.pid}`)
                            : null,
                          showCwd
                            ? h.span
                                .class("oa-subagent-card-wt")
                                .attrs({ title: job.cwd })
                                .children(cwdLeaf)
                            : null
                        ),
                        h.div.class("oa-subagent-card-meta").children(
                          h.span
                            .class("oa-subagent-card-action")
                            .attrs({ title: previewText })
                            .children(previewText),
                          job.status !== "running" && job.exitCode !== null
                            ? h.span
                                .class("oa-subagent-card-stat")
                                .attrs({ "data-exit": String(job.exitCode) })
                                .children(`exit ${job.exitCode}`)
                            : null,
                          elapsed.length > 0
                            ? h.span.class("oa-subagent-card-stat").children(elapsed)
                            : null
                        )
                      )
                    ]
                  }),
                  job.status === "running"
                    ? Button(h, {
                        color: "danger",
                        variant: "ghost",
                        size: "xs",
                        uniform: true,
                        disabled: stopping,
                        className: "oa-subagent-card-stop",
                        attrs: {
                          title: "Stop background job",
                          "aria-label": `Stop ${displayTitle}`,
                          "data-testid": `bare-job-stop-${job.id}`
                        },
                        onClick: BareMsg.RequestedStopJob({ id: job.id }),
                        children: Icon(h, { name: "square", size: 10 })
                      })
                    : null
                )
            })
          )
        : null
    )
}

const renderBackgroundJobPane = (
  h: Html.H<BareMsg>,
  model: BareModel,
  job: BareBackgroundJobState,
  showExpandAction: boolean
) => {
  const nowMs = model.subagentClockMs > 0 ? model.subagentClockMs : Date.now()
  const elapsed = formatBackgroundJobElapsed(job, nowMs)
  const cwdLeaf = subagentWorktreeLeaf(job.cwd)
  const statusLabel = formatBackgroundJobStatusLabel(job)
  const stopping = model.jobStoppingId === job.id
  const refreshing = model.jobLoadingId === job.id
  const displayTitle = job.title || job.command || "Background job"
  const outputBody =
    job.output.length > 0
      ? job.output
      : job.outputPreview.length > 0
        ? job.outputPreview
        : ""

  return h.div
    .key("bare-job-pane")
    .class("oa-subagent-pane oa-job-pane")
    .attrs({
      "data-testid": "bare-job-pane",
      "data-status": job.status,
      "data-job-kind": job.kind,
      "aria-label": `Background job ${displayTitle}`
    })
    .children(
      model.jobs.length > 1
        ? h.div
            .class("oa-subagent-tabs")
            .attrs({ "data-testid": "bare-job-tabs", role: "tablist" })
            .children(
              ...model.jobs.map((item) => {
                const active = item.id === job.id
                const tabLabel = item.title || item.command || "Job"
                return Button(h, {
                  key: `job-tab-${item.id}`,
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  selected: active,
                  className: "oa-subagent-tab",
                  attrs: {
                    role: "tab",
                    "aria-selected": String(active),
                    "data-active": active ? "true" : undefined,
                    "data-status": item.status,
                    "data-testid": `bare-job-tab-${item.id}`,
                    title: item.command || tabLabel
                  },
                  onClick: BareMsg.OpenedJob({ id: item.id }),
                  children: [
                    h.span
                      .class("oa-subagent-tab-glyph")
                      .attrs({ "data-status": item.status, "aria-hidden": "true" })
                      .children(renderBackgroundJobGlyph(h, item, 11)),
                    h.span.class("oa-subagent-tab-label").children(tabLabel)
                  ]
                })
              })
            )
        : null,
      h.header.class("oa-subagent-pane-head").children(
        h.div.class("oa-subagent-pane-title-row").children(
          h.span
            .class("oa-subagent-pane-glyph")
            .attrs({ "data-status": job.status, "aria-hidden": "true" })
            .children(renderBackgroundJobGlyph(h, job, 14)),
          h.div
            .class("oa-subagent-pane-title")
            .attrs({ title: job.command || displayTitle })
            .children(displayTitle),
          h.div.class("oa-subagent-pane-actions").children(
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              disabled: refreshing,
              attrs: {
                "aria-label": "Refresh job output",
                title: "Refresh live output",
                "data-testid": "bare-job-pane-refresh"
              },
              onClick: BareMsg.RefreshedJobDetail({ id: job.id }),
              children: Icon(h, {
                name: "refresh",
                size: 12,
                ...(refreshing ? { className: "oa-ai-spin" } : {})
              })
            }),
            job.status === "running"
              ? Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  disabled: stopping,
                  attrs: { "data-testid": "bare-job-pane-stop" },
                  onClick: BareMsg.RequestedStopJob({ id: job.id }),
                  children: [
                    Icon(h, { name: "square", size: 10 }),
                    h.span(stopping ? "Stopping…" : "Stop")
                  ]
                })
              : null,
            showExpandAction
              ? Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: {
                    "aria-label": model.rightPaneExpanded
                      ? "Restore right pane width"
                      : "Expand right pane",
                    title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
                    "data-expanded": model.rightPaneExpanded ? "true" : "false",
                    "data-testid": "bare-right-pane-expand"
                  },
                  onClick: BareMsg.ToggledRightPaneExpanded(),
                  children: Icon(h, {
                    name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
                    size: 13
                  })
                })
              : null,
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              attrs: {
                "aria-label": "Close background jobs pane",
                "data-testid": "bare-job-pane-close"
              },
              onClick: BareMsg.ClosedJobPane(),
              children: Icon(h, { name: "x", size: 14 })
            })
          )
        ),
        h.div.class("oa-subagent-pane-meta").children(
          h.span
            .class("oa-subagent-badge")
            .attrs({ "data-status": job.status })
            .children(statusLabel),
          h.span.class("oa-subagent-meta-chip").children(
            renderBackgroundJobKindIcon(h, job.kind, 11),
            h.span(formatBackgroundJobKindLabel(job.kind))
          ),
          job.pid !== null
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ title: `Process ID ${job.pid}` })
                .children(`PID ${job.pid}`)
            : null,
          cwdLeaf.length > 0
            ? h.span
                .class("oa-subagent-meta-chip")
                .attrs({ title: job.cwd })
                .children(Icon(h, { name: "folder", size: 11 }), h.span(cwdLeaf))
            : null,
          elapsed.length > 0
            ? h.span.class("oa-subagent-meta-text").children(elapsed)
            : null
        )
      ),
      h.div.class("oa-job-pane-body").children(
        job.command.trim().length > 0
          ? h.div
              .class("oa-job-command-block")
              .attrs({ "data-testid": "bare-job-command" })
              .children(
                h.span.class("oa-job-command-prompt").children("$"),
                h.code.class("oa-job-command-code").children(job.command)
              )
          : null,
        job.path.trim().length > 0
          ? h.div.class("oa-job-asset-row").children(
              h.span.class("oa-job-asset-label").children("Output"),
              h.code.class("oa-job-asset-path").children(job.path),
              job.model.trim().length > 0
                ? h.span.class("oa-subagent-meta-chip").children(job.model)
                : null
            )
          : null,
        job.outputTruncated
          ? h.div
              .class("oa-job-truncated-note")
              .attrs({ "data-testid": "bare-job-truncated" })
              .children(
                `Showing latest tail (${formatLocalBytes(job.outputBytes)} total)`
              )
          : null,
        h.div
          .key(`job-scroll-${job.id}`)
          .class("oa-job-output-scroll")
          .attrs({ "data-testid": "bare-job-scroll" })
          .children(
            outputBody.length > 0
              ? h.pre
                  .class("oa-job-output-pre")
                  .attrs({ "data-testid": "bare-job-output" })
                  .children(outputBody)
              : h.div
                  .class("oa-job-output-empty")
                  .attrs({ "data-testid": "bare-job-output-empty" })
                  .children(
                    refreshing && !job.detailLoaded
                      ? "Loading output…"
                      : job.status === "running"
                        ? "Waiting for output…"
                        : "No output captured."
                  )
          )
      ),
      h.footer.class("oa-job-pane-foot").children(
        h.span.class("oa-job-pane-foot-live").children(
          job.status === "running"
            ? "Live · auto-refreshing every 2s"
            : job.exitCode !== null
              ? `Exited with code ${job.exitCode}`
              : statusLabel
        ),
        h.div.class("oa-job-pane-foot-right").children(
          job.outputBytes > 0
            ? h.span.class("oa-job-pane-foot-bytes").children(formatLocalBytes(job.outputBytes))
            : null,
          job.outputPath.length > 0
            ? h.span
                .class("oa-job-pane-foot-path")
                .attrs({ title: job.outputPath })
                .children(subagentWorktreeLeaf(job.outputPath))
            : null
        )
      )
    )
}

const renderRightSplitPane = (
  h: Html.H<BareMsg>,
  model: BareModel,
  opts: {
    readonly effectiveMode: "subagent" | "jobs"
    readonly activeSubagent: BareSubagentState | null
    readonly activeJob: BareBackgroundJobState | null
  }
) => {
  const { activeJob, activeSubagent, effectiveMode } = opts
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
  const clampedWidthPx = clampRightPaneWidthPx(model.rightPaneWidthPx, viewportW)
  const paneStyle = model.rightPaneExpanded
    ? { flexBasis: "75%", width: "75%", maxWidth: "75%" }
    : { flexBasis: `${clampedWidthPx}px`, width: `${clampedWidthPx}px` }
  const hasJobs = model.jobs.length > 0
  const hasSubagents = model.subagents.length > 0
  const availableModesCount = (hasJobs ? 1 : 0) + (hasSubagents ? 1 : 0)
  const showModeStrip = availableModesCount >= 2

  const expandButton = Button(h, {
    key: "bare-right-pane-expand",
    size: "xs",
    variant: "ghost",
    color: "secondary",
    uniform: true,
    className: "oa-right-pane-strip-btn",
    attrs: {
      "aria-label": model.rightPaneExpanded ? "Restore right pane width" : "Expand right pane",
      title: model.rightPaneExpanded ? "Restore width" : "Expand to 75%",
      "data-expanded": model.rightPaneExpanded ? "true" : "false",
      "data-testid": "bare-right-pane-expand"
    },
    onClick: BareMsg.ToggledRightPaneExpanded(),
    children: Icon(h, {
      name: model.rightPaneExpanded ? "minimize-2" : "maximize-2",
      size: 12
    })
  })

  return h.aside
    .key("bare-right-pane")
    .class("oa-right-pane")
    .style(paneStyle)
    .attrs({
      "data-testid": "bare-right-pane",
      "data-pane-mode": effectiveMode,
      "data-expanded": model.rightPaneExpanded ? "true" : "false",
      "data-width-px": String(clampedWidthPx),
      "aria-label": effectiveMode === "jobs" ? "Background jobs" : "Subagent transcript"
    })
    .children(
      h.div
        .key("bare-right-pane-splitter")
        .class("oa-right-pane-splitter")
        .attrs({
          role: "separator",
          "aria-orientation": "vertical",
          "aria-label": "Resize right pane",
          "aria-valuemin": String(RIGHT_PANE_MIN_WIDTH_PX),
          "aria-valuenow": String(clampedWidthPx),
          tabindex: "0",
          "data-width-px": String(clampedWidthPx),
          "data-testid": "bare-right-pane-splitter"
        })
        .onMount(
          AttachRightPaneResize({}).pipe(
            Mount.map(({ commit, widthPx }) => BareMsg.RightPaneResized({ widthPx, commit }))
          )
        ),
      showModeStrip
        ? h.div
            .key("bare-right-pane-mode-strip")
            .class("oa-right-pane-mode-strip")
            .attrs({
              "data-testid": "bare-right-pane-mode-strip",
              role: "tablist",
              "aria-label": "Right pane mode"
            })
            .children(
              h.div.class("oa-right-pane-mode-tabs").children(
                hasJobs
                  ? Button(h, {
                      key: "right-pane-tab-jobs",
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      selected: effectiveMode === "jobs",
                      className: "oa-right-pane-mode-tab",
                      attrs: {
                        role: "tab",
                        "aria-selected": String(effectiveMode === "jobs"),
                        "data-active": effectiveMode === "jobs" ? "true" : undefined,
                        "data-testid": "bare-right-pane-tab-jobs"
                      },
                      onClick: BareMsg.SwitchedRightPaneMode({ mode: "jobs" }),
                      children: [
                        Icon(h, { name: "terminal", size: 11 }),
                        h.span(`Jobs (${model.jobs.length})`)
                      ]
                    })
                  : null,
                hasSubagents
                  ? Button(h, {
                      key: "right-pane-tab-subagent",
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      selected: effectiveMode === "subagent",
                      className: "oa-right-pane-mode-tab",
                      attrs: {
                        role: "tab",
                        "aria-selected": String(effectiveMode === "subagent"),
                        "data-active": effectiveMode === "subagent" ? "true" : undefined,
                        "data-testid": "bare-right-pane-tab-subagent"
                      },
                      onClick: BareMsg.SwitchedRightPaneMode({ mode: "subagent" }),
                      children: [
                        Icon(h, { name: "bot", size: 11 }),
                        h.span(`Subagents (${model.subagents.length})`)
                      ]
                    })
                  : null
              ),
              h.div.class("oa-right-pane-strip-actions").children(expandButton)
            )
        : null,
      effectiveMode === "jobs" && activeJob !== null
        ? renderBackgroundJobPane(h, model, activeJob, !showModeStrip)
        : activeSubagent !== null
          ? renderSubagentTranscriptPane(h, model, activeSubagent, !showModeStrip)
          : null
    )
}

export const BareApp = Html.component({
  name: "BareApp",
  model: BareModel,
  message: BareMsg,
  restore: false
}).make({
  init: () => {
    const initialCwd = readInitialCwdState()
    const initialColorTheme = readInitialColorTheme()
    applyColorTheme(initialColorTheme, { persist: false })
    return {
      authState: "checking" as const,
      authAccountId: "",
      authEmail: "",
      authLabel: "",
      loginScreen: "email" as const,
      loginEmail: "",
      loginSentEmail: "",
      loginCode: "",
      loginPendingAction: "none" as const,
      loginError: null,
      loginInfo: null,
      credits: EMPTY_BARE_CREDITS,
      creditsClaimBusy: false,
      creditsClaimError: null,
      creditsClaimInfo: null,
      creditsClaimDismissed: false,
      creditsClaimModalOpen: false,
      conversationId: "",
      activeTurnId: "",
      hydratedAccountId: "",
      lastSyncedSeq: 0,
      conversations: [],
      conversationsLoading: false,
      loadingConversationId: "",
      conversationLoadGen: 0,
      sidebarOpen: defaultSidebarOpen(),
      recentCollapsed: false,
      olderConversationsRevealed: 0,
      settingsOpen: false,
      activeView: "chat" as const,
      tp: INITIAL_BARE_TEAMS_PROJECTS_STATE,
      voice: makeInitialBareVoiceState(),
      colorTheme: initialColorTheme,
      previewColorTheme: null,
      pinnedPreviewColorTheme: false,
      selectedModel: "google/gemini-4-neon",
      interactiveApprovals: false,
      availableModels: [...DEFAULT_BARE_MODELS],
      modelPickerOpen: false,
      favoriteModels: [...readStoredModelIds(MODEL_PICKER_FAVORITES_STORAGE_KEY)],
      recentModels: [...readStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY)],
      localModel: null,
      localModelActionBusy: false,
      localModelError: null,
      localModelAdvancedOpen: false,
      localModelHighlight: false,
      localModelHfTokenDraft: "",
      ergoStatus: null,
      ergoUrlDraft: "",
      ergoApiKeyDraft: "",
      ergoActionBusy: false,
      ergoError: null,
      subqStatus: null,
      subqApiKeyDraft: "",
      subqActionBusy: false,
      subqError: null,
      fireworksStatus: null,
      fireworksApiKeyDraft: "",
      fireworksActionBusy: false,
      fireworksError: null,
      draft: "",
      attachments: [],
      processingImages: false,
      attachmentError: null,
      attachmentGen: 0,
      draggingImages: false,
      submitting: false,
      streaming: false,
      cwd: initialCwd.cwd,
      recentCwds: [...initialCwd.recentCwds],
      updateState: null,
      appVersion: readExplicitInitialAppVersion(),
      nextSeq: 0,
      lastDeliveryAt: -1,
      flushGen: 0,
      idleTimerArmed: false,
      idleFlushDueAt: 0,
      messages: [],
      backgroundThreads: {},
      subagents: [],
      activeSubagentId: null,
      jobs: [],
      activeJobId: null,
      jobsStripExpanded: null,
      jobStoppingId: null,
      jobLoadingId: null,
      rightPaneMode: "closed" as const,
      rightPaneExpanded: false,
      rightPaneWidthPx: RIGHT_PANE_DEFAULT_WIDTH_PX,
      subagentsStripExpanded: null,
      subagentDraft: "",
      subagentSubmitting: false,
      subagentStoppingId: null,
      subagentClockMs: 0,
      pendingWakeups: null
    }
  },
  subscriptions: ({ model }) => {
    const activeRunningJob =
      model.rightPaneMode === "jobs" && model.activeJobId !== null
        ? (model.jobs.find((j) => j.id === model.activeJobId && j.status === "running") ?? null)
        : null
    return [
      bareWorkerEventsSubscription,
      bareImageEventsSubscription,
      ...(model.subagents.some((s) => s.status === "running") ||
      model.jobs.some((j) => j.status === "running")
        ? [bareSubagentClockSubscription]
        : []),
      ...(activeRunningJob !== null ? [makeBareJobPollSubscription(activeRunningJob.id)] : []),
      ...(isElectronLocalModelHost() ? [bareLocalModelSubscription] : []),
      ...(model.activeView === "voice" ||
      model.voice.status === "connecting" ||
      model.voice.status === "connected"
        ? [bareVoiceEventsSubscription]
        : []),
      ...(model.authState === "signed_in" && model.authAccountId.length > 0
        ? [
            makeBareConvexAccountLiveSubscription(model.authAccountId),
            makeBareConvexProjectsTeamLiveSubscription(model.authAccountId, model.tp.activeTeamId),
            ...(model.conversationId.length > 0
              ? [makeBareConvexConversationLiveSubscription(model.authAccountId, model.conversationId)]
              : []),
            ...(model.tp.inspectedTeamId && model.tp.inspectedTeamId.length > 0
              ? [makeBareConvexTeamDetailsLiveSubscription(model.authAccountId, model.tp.inspectedTeamId)]
              : []),
            ...(model.tp.activeProjectId && model.tp.activeProjectId.length > 0
              ? [
                  makeBareConvexProjectWorkspaceLiveSubscription(
                    model.authAccountId,
                    model.tp.activeProjectId
                  )
                ]
              : [])
          ]
        : [])
    ]
  },
  update: {
    LoginEmailChanged: ($, msg) =>
      $.evolve({ loginEmail: msg.value, loginError: null }),

    LoginCodeChanged: ($, msg) =>
      $.evolve({ loginCode: msg.value, loginError: null }),

    LoginSubmittedEmail: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const email = $.model.loginEmail.trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({ loginError: "Enter a valid email address.", loginInfo: null })
      }
      return $.evolve({
        loginPendingAction: "email" as const,
        loginSentEmail: email,
        loginError: null,
        loginInfo: null
      }).run(StartBareMagicAuth.make({ email }))
    },

    LoginClickedResend: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const email = ($.model.loginSentEmail || $.model.loginEmail).trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({
          loginScreen: "email" as const,
          loginError: "Enter a valid email address.",
          loginInfo: null
        })
      }
      return $.evolve({
        loginPendingAction: "resend" as const,
        loginError: null,
        loginInfo: null
      }).run(StartBareMagicAuth.make({ email }))
    },

    LoginMagicStartSettled: ($, { result }) => {
      if (result.ok) {
        queueMicrotask(() => focusLoginField("login-code-input"))
        return $.evolve({
          loginPendingAction: "none" as const,
          loginScreen: "code" as const,
          loginCode: "",
          loginError: null,
          loginInfo: "Enter the 6-digit code we emailed you."
        })
      }
      return $.evolve({
        loginPendingAction: "none" as const,
        loginError: result.message || "Could not send log-in code. Try again.",
        loginInfo: null
      })
    },

    LoginSubmittedCode: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const digits = $.model.loginCode.replace(/\D/g, "")
      if (digits.length < 4) {
        return $.evolve({
          loginError: "Enter the 6-digit verification code from your email.",
          loginInfo: null
        })
      }
      const email = ($.model.loginSentEmail || $.model.loginEmail).trim().toLowerCase()
      return $.evolve({
        loginPendingAction: "verify" as const,
        loginError: null,
        loginInfo: null
      }).run(VerifyBareMagicAuth.make({ email, code: digits }))
    },

    LoginClickedChangeEmail: ($) => {
      if ($.model.loginPendingAction !== "none") return $.model
      queueMicrotask(() => focusLoginField("login-email-input"))
      return $.evolve({
        loginScreen: "email" as const,
        loginCode: "",
        loginError: null,
        loginInfo: null
      })
    },

    LoginClickedOAuth: ($, { provider }) => {
      if ($.model.loginPendingAction !== "none") return $.model
      const emailHint = $.model.loginEmail.trim()
      const pendingAction = provider === "AppleOAuth" ? ("apple" as const) : ("google" as const)
      return $.evolve({
        loginPendingAction: pendingAction,
        loginError: null,
        loginInfo: null
      }).run(
        StartBareOAuth.make({
          provider,
          ...(emailHint.length > 0 ? { emailHint } : {})
        })
      )
    },

    LoginClickedUseLocally: ($) => {
      if (!isElectronLocalModelHost()) return $.model
      const lm = $.model.localModel
      const localModelId = "psionic/inkling-2-mini"
      const activeVar = lm
        ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
        : null
      const anyInstalled = Boolean(activeVar?.installed || lm?.variants.some((v) => v.installed))
      syncDesktopIdePreferences({ selectedModel: localModelId })
      postNativeMessage({ method: "setModel", model: localModelId, id: `model_${Date.now()}` })
      postNativeMessage({ method: "enterLocalOnly", id: `local_only_${Date.now()}` })
      const hasLocalOption = $.model.availableModels.some((m) => isLocalPsionicModel(m.id))
      const nextModels = hasLocalOption
        ? $.model.availableModels
        : [
            ...$.model.availableModels,
            {
              id: localModelId,
              name: "Inkling 2 Mini (Local · $0)",
              contextLimit: lm?.effectiveContextTokens ?? 32768,
              outputLimit: Math.min(8192, Math.floor((lm?.effectiveContextTokens ?? 32768) / 4))
            }
          ]
      if (anyInstalled) {
        queueMicrotask(() => focusBareInput(true))
      }
      return $.evolve({
        authState: "local_only" as const,
        authAccountId: "",
        authEmail: "",
        authLabel: "Local Mode",
        loginPendingAction: "none" as const,
        loginError: null,
        loginInfo: null,
        loginCode: "",
        credits: EMPTY_BARE_CREDITS,
        creditsClaimModalOpen: false,
        conversationsLoading: false,
        selectedModel: localModelId,
        availableModels: nextModels,
        settingsOpen: false,
        activeView: "chat" as const,
        localModelHighlight: false,
        attachments: [],
        draggingImages: false,
        attachmentError: null
      }).run(fetchLocalModelStateCmd.make())
    },

    RequestedSignInFromLocalOnly: ($) => {
      postNativeMessage({ method: "exitLocalOnly", id: `exit_local_${Date.now()}` })
      queueMicrotask(() => focusLoginField("login-email-input"))
      return $.evolve({
        authState: "signed_out" as const,
        settingsOpen: false,
        activeView: "chat" as const,
        loginScreen: "email" as const,
        loginCode: "",
        loginPendingAction: "none" as const,
        loginError: null,
        loginInfo: null
      })
    },

    LoginAuthSettled: ($, { result }) => {
      if (result.ok) {
        const accountId = result.accountId ?? $.model.authAccountId
        const shouldHydrate =
          accountId.length > 0 &&
          accountId !== $.model.hydratedAccountId &&
          $.model.messages.length === 0
        queueMicrotask(() => focusBareInput(true))
        const next = $.evolve({
          authState: "signed_in" as const,
          authAccountId: accountId,
          authEmail: result.email ?? $.model.authEmail,
          authLabel: result.label ?? $.model.authLabel,
          loginPendingAction: "none" as const,
          loginError: null,
          loginInfo: null,
          loginCode: "",
          ...(accountId.length > 0
            ? {
                hydratedAccountId: accountId,
                conversationsLoading: shouldHydrate
              }
            : {})
        })
        return shouldHydrate
          ? next.run(
              HydrateBareConvex.make({ accountId }),
              fetchBareTeamsProjectsCmd.make({ teamId: null, initialAutoPick: true })
            )
          : next.run(fetchBareTeamsProjectsCmd.make({ teamId: null, initialAutoPick: true }))
      }
      if (result.cancelled === true) {
        return $.evolve({
          loginPendingAction: "none" as const,
          loginError: null,
          loginInfo: null
        })
      }
      return $.evolve({
        loginPendingAction: "none" as const,
        loginError: result.message || "Log-in did not finish. Try again.",
        loginInfo: null
      })
    },

    ConvexHydrated: ($, { result }) => {
      if ($.model.authState !== "signed_in") return $.model
      if (result.accountId !== $.model.authAccountId) return $.model
      const mergedConversations = mergeConversationsChronological(
        result.conversations ?? [],
        $.model.conversations
      )
      const hydratedSeq = result.lastEventSeq ?? 0
      if (
        $.model.messages.length > 0 ||
        $.model.loadingConversationId.length > 0 ||
        $.model.submitting ||
        $.model.streaming ||
        Object.keys($.model.backgroundThreads).length > 0
      ) {
        return $.evolve({
          conversations: mergedConversations,
          conversationsLoading: false,
          ...(result.conversationId.length > 0 && $.model.conversationId.length === 0
            ? { conversationId: result.conversationId, lastSyncedSeq: hydratedSeq }
            : {})
        })
      }
      if (result.messages.length === 0) {
        return $.evolve({
          conversations: mergedConversations,
          conversationsLoading: false,
          ...(result.conversationId.length > 0 && $.model.conversationId.length === 0
            ? { conversationId: result.conversationId, lastSyncedSeq: hydratedSeq }
            : {})
        })
      }
      scrollThreadToBottom(true)
      queueMicrotask(() => scrollThreadToBottom(true))
      const hydratedMessages =
        result.conversationId === $.model.conversationId
          ? mergeBareMessageClientMetadata($.model.messages, result.messages, result.conversationId)
          : mergeBareMessageClientMetadata([], result.messages, result.conversationId)
      const hydratedModel: BareModel = {
        ...$.model,
        conversations: mergedConversations,
        conversationsLoading: false,
        conversationId: result.conversationId,
        lastSyncedSeq: hydratedSeq,
        nextSeq: Math.max($.model.nextSeq, hydratedMessages.length + 1),
        messages: syncSubagentsOntoMessages(hydratedMessages, $.model.subagents, Date.now())
      }
      if (
        $.model.pendingWakeups &&
        ($.model.pendingWakeups.conversationId === "" ||
          $.model.pendingWakeups.conversationId === result.conversationId)
      ) {
        const reconciled = reconcileAutonomousWakeups(
          hydratedModel,
          result.conversationId,
          $.model.pendingWakeups.wakeups,
          Date.now()
        )
        return reconciled.commands.length > 0
          ? $.set(reconciled.model).run(...reconciled.commands)
          : $.set(reconciled.model)
      }
      return $.set(hydratedModel)
    },

    ConversationsSynced: ($, { accountId, conversations }) => {
      if ($.model.authState !== "signed_in" || accountId !== $.model.authAccountId) {
        return $.model
      }
      const mergedConversations = mergeConversationsChronological(
        conversations,
        $.model.conversations
      )
      return $.evolve({
        conversations: mergedConversations,
        conversationsLoading: false
      })
    },

    ConversationSynced: ($, { snapshot }) => {
      if (
        $.model.authState !== "signed_in" ||
        snapshot.accountId !== $.model.authAccountId ||
        snapshot.conversationId.length === 0 ||
        snapshot.conversationId !== $.model.conversationId ||
        $.model.submitting ||
        $.model.streaming ||
        $.model.loadingConversationId.length > 0
      ) {
        return $.model
      }
      if (
        snapshot.lastEventSeq > 0 &&
        $.model.lastSyncedSeq > 0 &&
        snapshot.lastEventSeq < $.model.lastSyncedSeq
      ) {
        return $.model
      }
      const hasUnsavedLocal = $.model.messages.some((m) => m.id.startsWith("msg-"))
      if (hasUnsavedLocal && snapshot.messages.length < $.model.messages.length) {
        return $.model
      }
      const localTail = $.model.messages[$.model.messages.length - 1]
      const remoteTail = snapshot.messages[snapshot.messages.length - 1]
      if (
        hasUnsavedLocal &&
        snapshot.messages.length === $.model.messages.length &&
        localTail?.id.startsWith("msg-") &&
        localTail.role === "assistant" &&
        !localTail.streaming &&
        remoteTail?.role === "assistant" &&
        remoteTail.streaming
      ) {
        return $.model
      }

      const nextSyncedSeq = Math.max($.model.lastSyncedSeq, snapshot.lastEventSeq)
      const nextConversations =
        snapshot.updatedMs > 0
          ? (() => {
              const existing = $.model.conversations.find((c) => c.id === snapshot.conversationId)
              if (!existing || snapshot.updatedMs <= existing.updatedMs) {
                return $.model.conversations
              }
              return upsertConversationChronological($.model.conversations, {
                ...existing,
                updatedMs: snapshot.updatedMs
              })
            })()
          : $.model.conversations

      const mergedSnapshotMessages = mergeBareMessageClientMetadata(
        $.model.messages,
        snapshot.messages,
        snapshot.conversationId
      )
      if (bareMessagesEquivalent($.model.messages, mergedSnapshotMessages)) {
        if (nextSyncedSeq === $.model.lastSyncedSeq && nextConversations === $.model.conversations) {
          return $.model
        }
        return $.evolve({
          lastSyncedSeq: nextSyncedSeq,
          conversations: nextConversations
        })
      }

      const grew =
        mergedSnapshotMessages.length > $.model.messages.length ||
        (remoteTail !== undefined &&
          (localTail === undefined ||
            remoteTail.text.length > localTail.text.length ||
            remoteTail.activity.length > localTail.activity.length ||
            (localTail.streaming && !remoteTail.streaming)))
      if (grew) {
        scrollThreadToBottom(false, true)
        queueMicrotask(() => scrollThreadToBottom(false, true))
      }

      return $.evolve({
        lastSyncedSeq: nextSyncedSeq,
        conversations: nextConversations,
        nextSeq: Math.max($.model.nextSeq, mergedSnapshotMessages.length + 1),
        messages: syncSubagentsOntoMessages(mergedSnapshotMessages, $.model.subagents, Date.now())
      })
    },

    SelectedConversation: ($, { id }) => {
      const targetId = id.trim()
      if (targetId.length === 0 || !isBareInteractiveAuth($.model.authState)) {
        return $.model
      }
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const isSignedIn = $.model.authState === "signed_in"
      const closeAfter = isNarrowViewport()
      if (targetId === $.model.conversationId && $.model.loadingConversationId.length === 0) {
        if (!isSignedIn || $.model.submitting || $.model.streaming) {
          queueMicrotask(() => focusBareInput(true))
          return $.evolve({
            settingsOpen: false,
            activeView: "chat" as const,
            previewColorTheme: null,
            pinnedPreviewColorTheme: false,
            ...(closeAfter ? { sidebarOpen: false } : {})
          })
        }
        const nextGen = $.model.conversationLoadGen + 1
        requestBareLiveRefresh(true)
        queueMicrotask(() => focusBareInput(true))
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          previewColorTheme: null,
          pinnedPreviewColorTheme: false,
          conversationLoadGen: nextGen,
          ...(closeAfter ? { sidebarOpen: false } : {})
        }).run(
          LoadBareConversation.make({
            accountId: $.model.authAccountId,
            conversationId: targetId,
            gen: nextGen
          })
        )
      }
      const nextGen = $.model.conversationLoadGen + 1
      const stashed = stashForegroundIfBusy($.model)
      const cached = stashed[targetId]
      if (cached !== undefined) {
        const nextBackgroundThreads = omitBackgroundThread(stashed, targetId)
        const isCachedBusy = cached.submitting || cached.streaming
        scrollThreadToBottom(true)
        queueMicrotask(() => {
          scrollThreadToBottom(true)
          focusBareInput(true)
        })
        const next = $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          previewColorTheme: null,
          pinnedPreviewColorTheme: false,
          conversationId: targetId,
          activeTurnId: cached.activeTurnId,
          submitting: cached.submitting,
          streaming: cached.streaming,
          lastSyncedSeq: cached.lastSyncedSeq,
          loadingConversationId: "",
          conversationLoadGen: nextGen,
          attachments: [],
          processingImages: false,
          attachmentError: null,
          attachmentGen: $.model.attachmentGen + 1,
          draggingImages: false,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: cached.messages,
          backgroundThreads: nextBackgroundThreads,
          subagents: [],
          activeSubagentId: null,
          rightPaneMode:
            $.model.rightPaneMode === "subagent" ? ("closed" as const) : $.model.rightPaneMode,
          subagentsStripExpanded: null,
          subagentDraft: "",
          subagentSubmitting: false,
          subagentStoppingId: null,
          pendingWakeups: null,
          ...(closeAfter ? { sidebarOpen: false } : {})
        })
        const cachedKnownChildIds = extractKnownSubagentIdsFromMessages(cached.messages)
        const setConvCmd = SetBareConversation.make({
          conversationId: targetId,
          ...(cachedKnownChildIds.length > 0 ? { knownChildIds: [...cachedKnownChildIds] } : {})
        })
        return !isSignedIn || isCachedBusy
          ? next.run(setConvCmd)
          : next.run(
              setConvCmd,
              LoadBareConversation.make({
                accountId: $.model.authAccountId,
                conversationId: targetId,
                gen: nextGen
              })
            )
      }
      if (!isSignedIn) {
        queueMicrotask(() => focusBareInput(true))
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          previewColorTheme: null,
          pinnedPreviewColorTheme: false,
          conversationId: targetId,
          activeTurnId: "",
          submitting: false,
          streaming: false,
          lastSyncedSeq: 0,
          loadingConversationId: "",
          conversationLoadGen: nextGen,
          attachments: [],
          processingImages: false,
          attachmentError: null,
          attachmentGen: $.model.attachmentGen + 1,
          draggingImages: false,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: [],
          backgroundThreads: stashed,
          subagents: [],
          activeSubagentId: null,
          rightPaneMode:
            $.model.rightPaneMode === "subagent" ? ("closed" as const) : $.model.rightPaneMode,
          subagentsStripExpanded: null,
          subagentDraft: "",
          subagentSubmitting: false,
          subagentStoppingId: null,
          pendingWakeups: null,
          ...(closeAfter ? { sidebarOpen: false } : {})
        }).run(SetBareConversation.make({ conversationId: targetId }))
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false,
        conversationId: targetId,
        activeTurnId: "",
        submitting: false,
        streaming: false,
        lastSyncedSeq: 0,
        loadingConversationId: targetId,
        conversationLoadGen: nextGen,
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: $.model.attachmentGen + 1,
        draggingImages: false,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        messages: [],
        backgroundThreads: stashed,
        subagents: [],
        activeSubagentId: null,
        rightPaneMode:
          $.model.rightPaneMode === "subagent" ? ("closed" as const) : $.model.rightPaneMode,
        subagentsStripExpanded: null,
        subagentDraft: "",
        subagentSubmitting: false,
        subagentStoppingId: null,
        pendingWakeups: null,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(
        SetBareConversation.make({ conversationId: targetId }),
        LoadBareConversation.make({
          accountId: $.model.authAccountId,
          conversationId: targetId,
          gen: nextGen
        })
      )
    },

    ConversationLoaded: ($, { result }) => {
      if ($.model.authState !== "signed_in" || $.model.submitting || $.model.streaming) {
        return $.model
      }
      if (
        result.accountId !== $.model.authAccountId ||
        result.gen !== $.model.conversationLoadGen ||
        result.conversationId !== $.model.conversationId
      ) {
        return $.model
      }
      const isBackgroundRefresh = $.model.loadingConversationId.length === 0
      const knownChildIds = extractKnownSubagentIdsFromMessages(result.messages)
      if (isBackgroundRefresh) {
        if (!result.ok) return $.model
        const hasUnsavedLocal = $.model.messages.some((m) => m.id.startsWith("msg-"))
        if (hasUnsavedLocal && result.messages.length < $.model.messages.length) {
          return $.model
        }
        const nextSyncedSeq = Math.max($.model.lastSyncedSeq, result.lastEventSeq ?? 0)
        const mergedLoadedMessages = mergeBareMessageClientMetadata(
          $.model.messages,
          result.messages,
          result.conversationId
        )
        if (bareMessagesEquivalent($.model.messages, mergedLoadedMessages)) {
          return nextSyncedSeq !== $.model.lastSyncedSeq
            ? $.evolve({ lastSyncedSeq: nextSyncedSeq })
            : $.model
        }
        scrollThreadToBottom(false, true)
        queueMicrotask(() => scrollThreadToBottom(false, true))
        return $.evolve({
          lastSyncedSeq: nextSyncedSeq,
          nextSeq: Math.max($.model.nextSeq, mergedLoadedMessages.length + 1),
          messages: syncSubagentsOntoMessages(mergedLoadedMessages, $.model.subagents, Date.now())
        })
      }
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusBareInput(true)
      })
      const loadedMessages = mergeBareMessageClientMetadata(
        [],
        result.messages,
        result.conversationId
      )
      const loadedModel: BareModel = {
        ...$.model,
        loadingConversationId: "",
        lastSyncedSeq: Math.max($.model.lastSyncedSeq, result.lastEventSeq ?? 0),
        nextSeq: Math.max($.model.nextSeq, loadedMessages.length + 1),
        messages: syncSubagentsOntoMessages(loadedMessages, $.model.subagents, Date.now())
      }
      const pending =
        $.model.pendingWakeups &&
        ($.model.pendingWakeups.conversationId === "" ||
          $.model.pendingWakeups.conversationId === result.conversationId)
          ? $.model.pendingWakeups.wakeups
          : null
      const reconciled = pending
        ? reconcileAutonomousWakeups(loadedModel, result.conversationId, pending, Date.now())
        : { model: loadedModel, commands: [] as ReadonlyArray<BareStreamCommand> }
      const cmds: Array<
        BareStreamCommand | Command.Command<Component.Noop, SetBareConversation>
      > = [...reconciled.commands]
      if (knownChildIds.length > 0) {
        cmds.push(
          SetBareConversation.make({
            conversationId: result.conversationId,
            knownChildIds: [...knownChildIds]
          })
        )
      }
      return cmds.length > 0 ? $.set(reconciled.model).run(...cmds) : $.set(reconciled.model)
    },

    StartedNewConversation: ($) => {
      if (!isBareInteractiveAuth($.model.authState)) {
        return $.model
      }
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const closeAfter = isNarrowViewport()
      const stashed = stashForegroundIfBusy($.model)
      if (!$.model.streaming && !$.model.submitting && $.model.conversationId.length > 0) {
        clearBareStreamDeltaBuffer($.model.conversationId)
      }
      queueMicrotask(() => focusBareInput(true))
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false,
        conversationId: "",
        activeTurnId: "",
        submitting: false,
        streaming: false,
        lastSyncedSeq: 0,
        loadingConversationId: "",
        conversationLoadGen: $.model.conversationLoadGen + 1,
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: $.model.attachmentGen + 1,
        draggingImages: false,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        messages: [],
        backgroundThreads: stashed,
        subagents: [],
        activeSubagentId: null,
        rightPaneMode:
          $.model.rightPaneMode === "subagent" ? ("closed" as const) : $.model.rightPaneMode,
        subagentsStripExpanded: null,
        subagentDraft: "",
        subagentSubmitting: false,
        subagentStoppingId: null,
        pendingWakeups: null,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(SetBareConversation.make({ conversationId: "" }))
    },

    ToggledSidebar: ($) => {
      if (!isBareInteractiveAuth($.model.authState)) return $.model
      return $.evolve({ sidebarOpen: !$.model.sidebarOpen })
    },

    ClosedSidebar: ($) =>
      $.model.sidebarOpen ? $.evolve({ sidebarOpen: false }) : $.model,

    ToggledRecentGroup: ($) => $.evolve({ recentCollapsed: !$.model.recentCollapsed }),

    ClickedLoadMoreConversations: ($) =>
      $.evolve({
        olderConversationsRevealed: $.model.olderConversationsRevealed + OLDER_CHATS_PAGE_SIZE
      }),

    DraftChanged: ($, msg) =>
      !isBareInteractiveAuth($.model.authState) || $.model.submitting
        ? $.model
        : $.evolve({ draft: msg.value }),

    AddedImageFiles: ($, { files }) => {
      if (
        !isBareInteractiveAuth($.model.authState) ||
        $.model.submitting ||
        $.model.streaming ||
        $.model.loadingConversationId.length > 0 ||
        files.length === 0
      ) {
        return $.model.draggingImages ? $.evolve({ draggingImages: false }) : $.model
      }
      if (isAnyPsionicModel($.model.selectedModel)) {
        return $.evolve({
          draggingImages: false,
          attachmentError: isPsionicErgoModel($.model.selectedModel)
            ? ERGO_MODEL_TEXT_ONLY_TOOLTIP
            : LOCAL_MODEL_TEXT_ONLY_TOOLTIP
        })
      }
      const nextGen = $.model.attachmentGen
      return $.evolve({
        processingImages: true,
        attachmentError: null,
        draggingImages: false
      }).run(
        ProcessBareImages.make({
          gen: nextGen,
          files: [...files],
          existingCount: $.model.attachments.length
        })
      )
    },

    ProcessedImages: ($, { attachments, error, gen }) => {
      if (!isBareInteractiveAuth($.model.authState) || gen !== $.model.attachmentGen) {
        return $.model
      }
      const nextAttachments = [...$.model.attachments, ...attachments].slice(
        0,
        MAX_IMAGE_ATTACHMENTS
      )
      return $.evolve({
        attachments: nextAttachments,
        processingImages: false,
        attachmentError: error
      })
    },

    RemovedAttachment: ($, { id }) =>
      $.evolve({
        attachments: $.model.attachments.filter((att) => att.id !== id),
        attachmentError: null
      }),

    DismissedAttachmentError: ($) =>
      $.model.attachmentError !== null ? $.evolve({ attachmentError: null }) : $.model,

    DraggingImagesChanged: ($, { dragging }) => {
      if (!isBareInteractiveAuth($.model.authState) || isAnyPsionicModel($.model.selectedModel)) {
        return $.model.draggingImages ? $.evolve({ draggingImages: false }) : $.model
      }
      return $.model.draggingImages === dragging
        ? $.model
        : $.evolve({ draggingImages: dragging })
    },

    Submit: ($) => {
      // Strict client-side guard: never allow submitting prompts unless authenticated or local_only.
      if (
        !isBareInteractiveAuth($.model.authState) ||
        $.model.submitting ||
        $.model.streaming ||
        $.model.processingImages ||
        $.model.loadingConversationId.length > 0
      ) {
        return $.model
      }
      const trimmed = $.model.draft.trim()
      const stagedAttachments = sanitizeImageAttachments($.model.attachments)
      if (trimmed.length === 0 && stagedAttachments.length === 0) {
        return $.model
      }
      if (trimmed.toLowerCase() === "/model" && stagedAttachments.length === 0) {
        if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur()
        }
        const cmds =
          isElectronLocalModelHost() && $.model.localModel === null
            ? [fetchLocalModelStateCmd.make()]
            : []
        const tr = $.evolve({
          draft: "",
          modelPickerOpen: true
        })
        return cmds.length > 0 ? tr.run(...cmds) : tr
      }
      // In signed-out Local Mode, never silently black-hole a prompt sent to a cloud model.
      // Keep the user's draft intact so the inline sign-in / switch-to-local banner handles it cleanly.
      if ($.model.authState === "local_only" && !isCloudAuthBypassModel($.model.selectedModel)) {
        return $.model
      }
      const workerPrompt =
        trimmed.length > 0 ? trimmed : defaultImagePrompt(stagedAttachments.length)
      const titleSource =
        trimmed.length > 0
          ? trimmed
          : stagedAttachments.length === 1
            ? stagedAttachments[0]?.name || "Image"
            : `${stagedAttachments.length} images`
      const isFirstMessage = $.model.messages.length === 0
      const conversationId =
        $.model.conversationId.length > 0 ? $.model.conversationId : generateBareUuid()
      const turnId = generateBareUuid()
      const now = Date.now()
      const existingConv = $.model.conversations.find((c) => c.id === conversationId)
      const nextConversations = upsertConversationChronological($.model.conversations, {
        id: conversationId,
        title:
          existingConv && existingConv.title.trim().length > 0
            ? existingConv.title
            : deriveBareTitle(titleSource),
        workspace: $.model.cwd || existingConv?.workspace || "",
        sourceDevice: existingConv?.sourceDevice || detectBareSourceDevice(),
        updatedMs: now
      })
      const userSeq = $.model.nextSeq + 1
      const assistantSeq = userSeq + 1
      const nextMessages: ReadonlyArray<BareMessage> = [
        ...$.model.messages,
        {
          id: `msg-${userSeq}`,
          role: "user",
          text: trimmed,
          rawText: trimmed,
          ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
          activity: [],
          errorText: "",
          startedAtMs: 0,
          durationMs: null,
          streaming: false,
          fadeActive: false
        },
        {
          id: `msg-${assistantSeq}`,
          role: "assistant",
          text: "",
          rawText: "",
          activity: [],
          errorText: "",
          startedAtMs: 0,
          durationMs: null,
          model: $.model.selectedModel,
          streaming: true,
          fadeActive: true
        }
      ]
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusBareInput(true)
      })
      const submitCmd = SubmitBarePrompt.make({
        conversationId,
        text: workerPrompt,
        ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {})
      })
      const nextTransition = $.evolve({
        conversationId,
        conversations: nextConversations,
        activeTurnId: turnId,
        draft: "",
        attachments: [],
        processingImages: false,
        attachmentError: null,
        attachmentGen: $.model.attachmentGen + 1,
        draggingImages: false,
        submitting: true,
        streaming: true,
        nextSeq: assistantSeq,
        lastDeliveryAt: -1,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1,
        messages: nextMessages,
        backgroundThreads: omitBackgroundThread($.model.backgroundThreads, conversationId)
      })
      if ($.model.authState === "signed_in") {
        return nextTransition.run(
          submitCmd,
          SaveBareUserMessage.make({
            conversationId,
            turnId,
            text: trimmed,
            ...(stagedAttachments.length > 0 ? { attachments: [...stagedAttachments] } : {}),
            cwd: $.model.cwd,
            isFirstMessage,
            model: $.model.selectedModel
          })
        )
      }
      return nextTransition.run(submitCmd)
    },

    SubmitAck: ($, msg) => {
      const ackConvId = msg.conversationId?.trim() ?? ""
      if (ackConvId.length > 0 && ackConvId !== $.model.conversationId) {
        const bg = $.model.backgroundThreads[ackConvId]
        if (!bg) return $.model
        if (msg.accepted) {
          return $.evolve({
            backgroundThreads: {
              ...$.model.backgroundThreads,
              [ackConvId]: { ...bg, submitting: false }
            }
          })
        }
        const prev = bg.messages
        const last = prev[prev.length - 1]
        const nextBgMessages =
          last && last.role === "assistant" && last.activity.length === 0 && last.rawText.length === 0
            ? prev.slice(0, -1)
            : prev
        return $.evolve({
          backgroundThreads: {
            ...$.model.backgroundThreads,
            [ackConvId]: {
              ...bg,
              submitting: false,
              streaming: false,
              activeTurnId: "",
              messages: nextBgMessages
            }
          }
        })
      }
      scrollThreadToBottom(true)
      queueMicrotask(() => {
        scrollThreadToBottom(true)
        focusBareInput(true)
      })
      if (msg.accepted) {
        return $.evolve({ submitting: false })
      }
      const prev = $.model.messages
      const last = prev[prev.length - 1]
      if (last && last.role === "assistant" && last.activity.length === 0 && last.rawText.length === 0) {
        return $.evolve({
          submitting: false,
          streaming: false,
          activeTurnId: "",
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: prev.slice(0, -1)
        })
      }
      return $.evolve({
        submitting: false,
        streaming: false,
        activeTurnId: "",
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        flushGen: $.model.flushGen + 1
      })
    },

    Interrupt: ($) => {
      if (!isBareInteractiveAuth($.model.authState) || !$.model.streaming) return $.model
      return $.run(
        InterruptBareTurn.make({
          ...($.model.conversationId.length > 0 ? { conversationId: $.model.conversationId } : {})
        })
      )
    },

    WorkerEvent: ($, msg) => {
      if (msg.event.kind === "creditsRefresh") {
        if ($.model.authState !== "signed_in") return $.model
        return $.evolve({
          creditsClaimBusy: true,
          creditsClaimError: null
        }).run(fetchBareCreditsCmd.make({ autoClaim: msg.event.autoClaim }))
      }
      const prevAuthState = $.model.authState
      const prevAccountId = $.model.authAccountId
      const result = applyWorkerEvent($.model, msg.event, msg.at)
      const justSignedIn =
        msg.event.kind === "auth" &&
        msg.event.state === "signed_in" &&
        (prevAuthState !== "signed_in" || prevAccountId !== msg.event.accountId)
      const shouldFetchCredits =
        justSignedIn ||
        (msg.event.kind === "ended" && result.model.authState === "signed_in")
      const shouldFetchLocalModel =
        msg.event.kind === "auth" &&
        isElectronLocalModelHost() &&
        result.model.localModel === null
      const nextCommands = [
        ...result.commands,
        ...(shouldFetchLocalModel ? [fetchLocalModelStateCmd.make()] : []),
        ...(shouldFetchCredits ? [fetchBareCreditsCmd.make({ autoClaim: false })] : []),
        ...(justSignedIn
          ? [fetchBareTeamsProjectsCmd.make({ teamId: null, initialAutoPick: true })]
          : [])
      ]
      return nextCommands.length > 0
        ? $.set(result.model).run(...nextCommands)
        : result.model
    },

    CreditsStatusLoaded: ($, { autoClaim, credits }) => {
      if (!credits) {
        return $.evolve({ creditsClaimBusy: false })
      }
      if (autoClaim && credits.eligibleToClaim && !credits.starterClaimed) {
        return $.evolve({
          credits,
          creditsClaimBusy: true,
          creditsClaimError: null,
          creditsClaimInfo: null
        }).run(claimBareCreditsCmd.make())
      }
      return $.evolve({
        credits,
        creditsClaimBusy: false,
        ...(credits.starterClaimed && credits.balanceUsdMicros > 0
          ? { creditsClaimModalOpen: false }
          : {})
      })
    },

    CreditsLiveSynced: ($, { accountId, credits }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const prev = $.model.credits
      const nextCredits: BareCreditsSnapshot = {
        ...prev,
        loaded: true,
        balanceUsdMicros: credits.balanceUsdMicros,
        starterClaimed: credits.starterClaimed,
        eligibleToClaim:
          prev.eligibleToClaim && !credits.starterClaimed && !credits.starterCapReached,
        starterClaimsUsed: credits.starterClaimsUsed,
        starterClaimsCap: credits.starterClaimsCap,
        starterClaimsRemaining: credits.starterClaimsRemaining,
        starterCapReached: credits.starterCapReached,
        githubConnected: prev.githubConnected || credits.githubLogin !== null,
        githubLogin: prev.githubLogin ?? credits.githubLogin,
        nearestExpiryMs: credits.nearestExpiryMs,
        expired: credits.expired
      }
      return $.evolve({
        credits: nextCredits,
        ...(nextCredits.starterClaimed && nextCredits.balanceUsdMicros > 0
          ? { creditsClaimModalOpen: false }
          : {})
      })
    },

    GitHubStatusLiveSynced: ($, { accountId, connected, login }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const prev = $.model.credits
      const becameConnected = !prev.githubConnected && connected
      const nextCredits: BareCreditsSnapshot = {
        ...prev,
        githubConnected: connected,
        githubLogin: connected ? login ?? prev.githubLogin : null,
        ...(!connected ? { eligibleToClaim: false } : {})
      }
      const next = $.evolve({ credits: nextCredits })
      if (becameConnected && !nextCredits.starterClaimed) {
        return next.run(fetchBareCreditsCmd.make({ autoClaim: false }))
      }
      return next
    },

    AccountProfileLiveSynced: ($, { accountId, displayName, email }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const nextEmail = email ?? $.model.authEmail
      const nextLabel =
        displayName ??
        ($.model.authLabel.length === 0 || $.model.authLabel === $.model.authEmail
          ? nextEmail
          : $.model.authLabel)
      if (nextEmail === $.model.authEmail && nextLabel === $.model.authLabel) {
        return $.model
      }
      return $.evolve({
        authEmail: nextEmail,
        authLabel: nextLabel
      })
    },

    TpTeamsLiveSynced: ($, { accountId, pendingInvitations, teams }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      const activeTeams = teams.filter((t) => t.status !== "archived")
      let nextActiveTeamId = $.model.tp.activeTeamId
      if (nextActiveTeamId !== null && !activeTeams.some((t) => t.id === nextActiveTeamId)) {
        nextActiveTeamId = null
        persistBareTeamId(null)
      } else if (($.model.tp.teams.length === 0 || !$.model.tp.loaded) && nextActiveTeamId === null) {
        const stored = readStoredBareTeamId()
        if (stored && activeTeams.some((t) => t.id === stored)) {
          nextActiveTeamId = stored
        } else {
          const teamWithProjects = activeTeams.find((t) => t.projectCount > 0)
          if (teamWithProjects) nextActiveTeamId = teamWithProjects.id
        }
      }
      const nextInspected =
        $.model.tp.inspectedTeamId &&
        activeTeams.some((t) => t.id === $.model.tp.inspectedTeamId)
          ? $.model.tp.inspectedTeamId
          : nextActiveTeamId ?? activeTeams[0]?.id ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          loaded: true,
          loading: false,
          teams: [...teams],
          pendingInvitations: [...pendingInvitations],
          activeTeamId: nextActiveTeamId,
          inspectedTeamId: nextInspected
        }
      })
    },

    TpTeamDetailsLiveSynced: ($, { accountId, details }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      if ($.model.tp.inspectedTeamId && $.model.tp.inspectedTeamId !== details.teamId) {
        return $.model
      }
      return $.evolve({
        tp: {
          ...$.model.tp,
          teamDetails: details
        }
      })
    },

    TpProjectsLiveSynced: ($, { accountId, projects, teamId }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      if (teamId !== $.model.tp.activeTeamId) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          loaded: true,
          loading: false,
          projects: [...projects]
        }
      })
    },

    TpCachedReposLiveSynced: ($, { accountId, cachedRepos }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          cachedRepos: [...cachedRepos]
        }
      })
    },

    TpProjectWorkspaceLiveSynced: ($, { accountId, projectId, workspace }) => {
      if ($.model.authState !== "signed_in") return $.model
      if ($.model.authAccountId && $.model.authAccountId !== accountId) return $.model
      if ($.model.tp.activeProjectId !== projectId) return $.model
      const proj = workspace.project
      const preserveDrafts = $.model.tp.projectFormMode === "edit"
      return $.evolve({
        tp: {
          ...$.model.tp,
          workspaceLoading: false,
          workspace,
          ...(!preserveDrafts
            ? {
                projectEditingId: proj.id,
                projectDraftName: proj.name,
                projectDraftGoal: proj.goal,
                projectDraftDescription: proj.description,
                projectDraftInstructions: proj.instructions,
                projectDraftRepos: [...proj.repos],
                projectDraftVisibility: proj.visibility,
                projectDraftPinned: proj.pinned
              }
            : {})
        }
      })
    },

    CreditsClickedConnectGitHub: ($) =>
      $.evolve({
        creditsClaimBusy: true,
        creditsClaimError: null,
        creditsClaimInfo: null
      }).run(connectBareGitHubCmd.make()),

    CreditsGitHubConnectSettled: ($, { message, ok }) =>
      $.evolve({
        creditsClaimBusy: false,
        creditsClaimError: ok ? null : message,
        creditsClaimInfo: ok ? message : null
      }),

    CreditsClickedClaim: ($) =>
      $.evolve({
        creditsClaimBusy: true,
        creditsClaimError: null,
        creditsClaimInfo: null
      }).run(claimBareCreditsCmd.make()),

    CreditsClaimSettled: ($, { credits, error, ok }) =>
      $.evolve({
        ...(credits ? { credits } : {}),
        creditsClaimBusy: false,
        creditsClaimError: ok ? null : error,
        creditsClaimInfo: ok
          ? `$${STARTER_CREDIT_DOLLARS}.00 in credits added (valid for ${STARTER_CREDIT_EXPIRY_DAYS} days).`
          : null,
        ...(ok ? { creditsClaimModalOpen: false, creditsClaimDismissed: true } : {})
      }),

    CreditsClickedRefresh: ($) =>
      $.evolve({
        creditsClaimBusy: true,
        creditsClaimError: null
      }).run(fetchBareCreditsCmd.make({ autoClaim: false })),

    CreditsClickedSkip: ($) =>
      $.evolve({
        creditsClaimDismissed: true,
        creditsClaimModalOpen: false,
        creditsClaimError: null
      }),

    CreditsClickedOpenClaim: ($) =>
      $.evolve({
        creditsClaimModalOpen: true,
        creditsClaimError: null,
        creditsClaimBusy: true
      }).run(fetchBareCreditsCmd.make({ autoClaim: false })),

    IdleFlushElapsed: ($, msg) => {
      if (msg.gen !== $.model.flushGen) {
        return $.model
      }
      if (!$.model.streaming || $.model.idleFlushDueAt <= 0) {
        return $.model.idleTimerArmed ? $.evolve({ idleTimerArmed: false }) : $.model
      }
      const remaining = $.model.idleFlushDueAt - msg.at
      if (remaining > 0) {
        return $.run(
          ScheduleBareStreamFlush.make({
            gen: msg.gen,
            delayMs: remaining,
            wakeAt: $.model.idleFlushDueAt
          })
        )
      }
      const lastIdx = $.model.messages.length - 1
      const last = $.model.messages[lastIdx]
      if (!last || last.role !== "assistant") {
        return $.evolve({ idleTimerArmed: false, idleFlushDueAt: 0 })
      }
      const changed = last.text !== last.rawText
      const nextMessages = [...$.model.messages]
      if (changed) {
        nextMessages[lastIdx] = { ...last, text: last.rawText }
        scrollThreadToBottom(false, true)
      }
      return $.evolve({
        lastDeliveryAt: changed ? msg.at : $.model.lastDeliveryAt,
        idleTimerArmed: false,
        idleFlushDueAt: 0,
        messages: nextMessages
      })
    },

    FadeSettled: ($, msg) => {
      let changed = false
      const nextMessages = $.model.messages.map((item) => {
        if (item.id === msg.messageId && !item.streaming && item.fadeActive) {
          changed = true
          return { ...item, fadeActive: false }
        }
        return item
      })
      return changed ? $.evolve({ messages: nextMessages }) : $.model
    },

    RequestedPickCwd: ($) => {
      if (!isBareInteractiveAuth($.model.authState) || $.model.submitting || $.model.streaming) {
        return $.model
      }
      return $.run(PickBareCwd.make())
    },

    SelectedCwd: ($, msg) => {
      if (!isBareInteractiveAuth($.model.authState) || $.model.submitting || $.model.streaming) {
        return $.model
      }
      const next = msg.path.trim()
      if (next.length === 0 || next === $.model.cwd) return $.model
      const updatedRecent = [next, ...$.model.recentCwds.filter((p) => p !== next)].slice(0, 8)
      return $.evolve({ cwd: next, recentCwds: updatedRecent }).run(
        SetBareCwd.make({ path: next })
      )
    },

    RequestedCheckForUpdate: ($) => $.run(CheckBareUpdate.make()),

    RequestedApplyUpdate: ($) => $.run(ApplyBareUpdate.make()),

    RequestedOpenSettings: ($) => {
      const closeAfter = isNarrowViewport()
      const cmds = [
        ...($.model.authState === "signed_in"
          ? [fetchBareCreditsCmd.make({ autoClaim: false })]
          : []),
        ...(isElectronLocalModelHost() ? [fetchLocalModelStateCmd.make()] : [])
      ]
      const tr = $.evolve({
        settingsOpen: true,
        activeView: "settings" as const,
        modelPickerOpen: false,
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    RequestedOpenLocalModelsSettings: ($) => {
      const closeAfter = isNarrowViewport()
      const lm = $.model.localModel
      const activeVariant = lm
        ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
        : null
      const shouldHighlight = lm !== null && (!activeVariant || !activeVariant.installed)
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="bare-settings-local-models"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      const cmds = [
        ...($.model.authState === "signed_in"
          ? [fetchBareCreditsCmd.make({ autoClaim: false })]
          : []),
        ...(isElectronLocalModelHost() ? [fetchLocalModelStateCmd.make()] : [])
      ]
      const tr = $.evolve({
        settingsOpen: true,
        activeView: "settings" as const,
        modelPickerOpen: false,
        localModelHighlight: shouldHighlight,
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    ToggledSettings: ($) => {
      const nextOpen = $.model.activeView !== "settings"
      if (!nextOpen && ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme)) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const closeAfter = nextOpen && isNarrowViewport()
      const tr = $.evolve({
        settingsOpen: nextOpen,
        activeView: nextOpen ? ("settings" as const) : ("chat" as const),
        ...(!nextOpen ? { previewColorTheme: null, pinnedPreviewColorTheme: false } : {}),
        ...(nextOpen ? { modelPickerOpen: false } : {}),
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      if (!nextOpen) return tr
      const cmds = [
        ...($.model.authState === "signed_in"
          ? [fetchBareCreditsCmd.make({ autoClaim: false })]
          : []),
        ...(isElectronLocalModelHost() ? [fetchLocalModelStateCmd.make()] : [])
      ]
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    ClosedSettings: ($) => {
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        localModelHighlight: false,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    OpenedModelPicker: ($) => {
      if (!isBareInteractiveAuth($.model.authState) || $.model.submitting || $.model.streaming) {
        return $.model
      }
      if (
        $.model.activeView === "settings" &&
        ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme)
      ) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      if (typeof document !== "undefined") {
        // Blur composer textarea before Dialog marks background main aria-hidden="true".
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur()
        }
        const tryFocus = () => {
          const input = document.querySelector<HTMLInputElement>('[data-testid="model-picker-search"]')
          input?.focus({ preventScroll: true })
        }
        queueMicrotask(tryFocus)
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(tryFocus)
        }
      }
      const cmds =
        isElectronLocalModelHost() && $.model.localModel === null
          ? [fetchLocalModelStateCmd.make()]
          : []
      const tr = $.evolve({
        modelPickerOpen: true,
        ...($.model.activeView === "settings"
          ? {
              settingsOpen: false,
              activeView: "chat" as const,
              previewColorTheme: null,
              pinnedPreviewColorTheme: false
            }
          : {})
      })
      return cmds.length > 0 ? tr.run(...cmds) : tr
    },

    ClosedModelPicker: ($) => {
      if (!$.model.modelPickerOpen) return $.model
      queueMicrotask(() => focusBareInput(true))
      return $.evolve({ modelPickerOpen: false })
    },

    ToggledFavoriteModel: ($, { modelId }) => {
      const next = toggleFavoriteModelId($.model.favoriteModels, modelId)
      writeStoredModelIds(MODEL_PICKER_FAVORITES_STORAGE_KEY, next)
      return $.evolve({ favoriteModels: [...next] })
    },

    ModelPickerRequestedDownloadLocal: ($) => {
      const localId = "psionic/inkling-2-mini"
      syncDesktopIdePreferences({ selectedModel: localId })
      postNativeMessage({ method: "setModel", model: localId, id: `model_${Date.now()}` })
      const nextRecent = pushRecentModelId($.model.recentModels, localId)
      writeStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY, nextRecent)
      queueMicrotask(() => focusBareInput(true))
      return $.evolve({
        selectedModel: localId,
        modelPickerOpen: false,
        recentModels: [...nextRecent],
        localModelActionBusy: true,
        localModelError: null,
        attachments: [],
        draggingImages: false,
        attachmentError: null,
        attachmentGen: $.model.attachmentGen + 1
      }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartDownload",
          paramsJson: JSON.stringify({
            includeDspark: $.model.localModel?.dspark.enabled ?? true
          })
        })
      )
    },

    SettingsSelectedModel: ($, { model }) => {
      const next = model.trim()
      if (next.length === 0) return $.model
      syncDesktopIdePreferences({ selectedModel: next })
      postNativeMessage({ method: "setModel", model: next, id: `model_${Date.now()}` })
      const nextRecent = pushRecentModelId($.model.recentModels, next)
      writeStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY, nextRecent)
      const selectingLocal = isLocalPsionicModel(next)
      const selectingErgo = isPsionicErgoModel(next)
      const selectingSubq = isSubqModel(next)
      const selectingFireworks = isFireworksModel(next)
      const selectingPsionic = selectingLocal || selectingErgo
      const lm = $.model.localModel
      const activeVariant = lm
        ? lm.variants.find((v) => v.id === lm.activeVariantId) ?? null
        : null
      const needsDownloadHighlight =
        selectingLocal && lm !== null && (!activeVariant || !activeVariant.installed)
      if (needsDownloadHighlight && $.model.settingsOpen && typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="bare-settings-local-models"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      if ($.model.modelPickerOpen && !$.model.settingsOpen) {
        queueMicrotask(() => focusBareInput(true))
      }
      const tr = $.evolve({
        selectedModel: next,
        modelPickerOpen: false,
        recentModels: [...nextRecent],
        localModelHighlight: needsDownloadHighlight,
        ...(selectingPsionic
          ? {
              attachments: [],
              draggingImages: false,
              attachmentError: null,
              attachmentGen: $.model.attachmentGen + 1
            }
          : {})
      })
      if (selectingErgo && isElectronLocalModelHost() && !$.model.ergoActionBusy) {
        return tr.run(probeErgoEndpointCmd.make())
      }
      if (selectingSubq && isElectronLocalModelHost() && !$.model.subqActionBusy) {
        return tr.run(probeSubqEndpointCmd.make())
      }
      if (selectingFireworks && isElectronLocalModelHost() && !$.model.fireworksActionBusy) {
        return tr.run(probeFireworksEndpointCmd.make())
      }
      return tr
    },

    SettingsToggledApprovals: ($, { enabled }) => {
      syncDesktopIdePreferences({ interactiveApprovals: enabled })
      return $.evolve({ interactiveApprovals: enabled })
    },

    SettingsSelectedColorTheme: ($, { themeId }) => {
      applyColorTheme(themeId, { persist: true })
      syncDesktopIdePreferences({ colorTheme: themeId })
      postNativeMessage({ method: "setColorTheme", colorTheme: themeId, id: `theme_${Date.now()}` })
      return $.evolve({
        colorTheme: themeId,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    SettingsHoveredColorTheme: ($, { themeId }) => {
      if ($.model.pinnedPreviewColorTheme) {
        return $.model
      }
      if (themeId !== null) {
        applyColorTheme(themeId, { persist: false })
        previewDesktopIdeTheme(themeId)
        return $.evolve({
          previewColorTheme: themeId === $.model.colorTheme ? null : themeId
        })
      }
      if ($.model.previewColorTheme !== null) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
        return $.evolve({ previewColorTheme: null })
      }
      return $.model
    },

    SettingsToggledPinPreviewColorTheme: ($, { themeId }) => {
      const alreadyPinnedToThis =
        $.model.pinnedPreviewColorTheme && $.model.previewColorTheme === themeId
      if (alreadyPinnedToThis || themeId === $.model.colorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
        return $.evolve({
          previewColorTheme: null,
          pinnedPreviewColorTheme: false
        })
      }
      applyColorTheme(themeId, { persist: false })
      previewDesktopIdeTheme(themeId)
      return $.evolve({
        previewColorTheme: themeId,
        pinnedPreviewColorTheme: true
      })
    },

    SettingsClearedColorThemePreview: ($) => {
      applyColorTheme($.model.colorTheme, { persist: false })
      previewDesktopIdeTheme($.model.colorTheme)
      return $.evolve({
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    IdePreferencesSynced: ($, msg) => {
      const keepLocalModel =
        $.model.authState === "local_only" &&
        isCloudAuthBypassModel($.model.selectedModel) &&
        msg.selectedModel.length > 0 &&
        !isCloudAuthBypassModel(msg.selectedModel)
      return $.evolve({
        selectedModel: keepLocalModel
          ? $.model.selectedModel
          : msg.selectedModel || $.model.selectedModel,
        interactiveApprovals: msg.interactiveApprovals,
        ...(msg.models.length > 0
          ? {
              availableModels: syncAvailableModelsWithLocalSnapshot(
                msg.models,
                $.model.localModel,
                $.model.ergoStatus,
                $.model.subqStatus,
                $.model.fireworksStatus
              )
            }
          : {})
      })
    },

    ErgoStatusReceived: ($, { status, models }) =>
      $.evolve({
        ergoStatus: status,
        ergoUrlDraft: $.model.ergoUrlDraft.length > 0 ? $.model.ergoUrlDraft : status.url,
        ergoError: status.error,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          models && models.length > 0 ? models : $.model.availableModels,
          $.model.localModel,
          status,
          $.model.subqStatus,
          $.model.fireworksStatus
        )
      }),

    ErgoUrlDraftChanged: ($, { value }) =>
      $.evolve({
        ergoUrlDraft: value,
        ergoError: null
      }),

    ErgoApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        ergoApiKeyDraft: value
      }),

    ErgoClickedSaveAndTest: ($) => {
      const rawUrl = $.model.ergoUrlDraft.trim() || DEFAULT_ERGO_URL_PLACEHOLDER
      return $.evolve({
        ergoUrlDraft: rawUrl,
        ergoActionBusy: true,
        ergoError: null
      }).run(
        saveErgoEndpointCmd.make({
          url: rawUrl,
          ...($.model.ergoApiKeyDraft.trim().length > 0
            ? { apiKey: $.model.ergoApiKeyDraft.trim() }
            : {})
        })
      )
    },

    ErgoClickedTest: ($) =>
      $.evolve({
        ergoActionBusy: true,
        ergoError: null
      }).run(probeErgoEndpointCmd.make()),

    ErgoActionSettled: ($, { status, models, error }) =>
      $.evolve({
        ergoActionBusy: false,
        ergoError: error,
        ...(status !== null
          ? {
              ergoStatus: status,
              ergoUrlDraft: status.url || $.model.ergoUrlDraft,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                models && models.length > 0 ? models : $.model.availableModels,
                $.model.localModel,
                status,
                $.model.subqStatus,
                $.model.fireworksStatus
              )
            }
          : {})
      }),

    RequestedOpenErgoSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="bare-settings-ergo-server"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    SubqStatusReceived: ($, { status, models }) =>
      $.evolve({
        subqStatus: status,
        subqError: status.error,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          models && models.length > 0 ? models : $.model.availableModels,
          $.model.localModel,
          $.model.ergoStatus,
          status,
          $.model.fireworksStatus
        )
      }),

    SubqApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        subqApiKeyDraft: value,
        subqError: null
      }),

    SubqClickedSaveAndTest: ($) => {
      const trimmed = $.model.subqApiKeyDraft.trim()
      if (trimmed.length === 0) return $.model
      return $.evolve({
        subqActionBusy: true,
        subqError: null
      }).run(saveSubqConfigCmd.make({ apiKey: trimmed }))
    },

    SubqClickedClearKey: ($) =>
      $.evolve({
        subqActionBusy: true,
        subqError: null
      }).run(saveSubqConfigCmd.make({ apiKey: "" })),

    SubqClickedTest: ($) =>
      $.evolve({
        subqActionBusy: true,
        subqError: null
      }).run(probeSubqEndpointCmd.make()),

    SubqActionSettled: ($, { status, models, error, clearDraft }) =>
      $.evolve({
        subqActionBusy: false,
        subqError: error,
        ...(clearDraft ? { subqApiKeyDraft: "" } : {}),
        ...(status !== null
          ? {
              subqStatus: status,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                models && models.length > 0 ? models : $.model.availableModels,
                $.model.localModel,
                $.model.ergoStatus,
                status,
                $.model.fireworksStatus
              )
            }
          : {})
      }),

    RequestedOpenSubqSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="bare-settings-subq"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    FireworksStatusReceived: ($, { status, models }) =>
      $.evolve({
        fireworksStatus: status,
        fireworksError: status.error,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          models && models.length > 0 ? models : $.model.availableModels,
          $.model.localModel,
          $.model.ergoStatus,
          $.model.subqStatus,
          status
        )
      }),

    FireworksApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        fireworksApiKeyDraft: value,
        fireworksError: null
      }),

    FireworksClickedSaveAndTest: ($) => {
      const apiKey = $.model.fireworksApiKeyDraft.trim()
      if (apiKey.length === 0) return $.model
      return $.evolve({
        fireworksActionBusy: true,
        fireworksError: null
      }).run(saveFireworksApiKeyCmd.make({ apiKey }))
    },

    FireworksClickedTest: ($) =>
      $.evolve({
        fireworksActionBusy: true,
        fireworksError: null
      }).run(probeFireworksEndpointCmd.make()),

    FireworksClickedClearApiKey: ($) =>
      $.evolve({
        fireworksActionBusy: true,
        fireworksError: null
      }).run(clearFireworksApiKeyCmd.make()),

    FireworksActionSettled: ($, { status, models, clearDraft, error }) =>
      $.evolve({
        fireworksActionBusy: false,
        fireworksError: error,
        ...(clearDraft ? { fireworksApiKeyDraft: "" } : {}),
        ...(status !== null
          ? {
              fireworksStatus: status,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                models && models.length > 0 ? models : $.model.availableModels,
                $.model.localModel,
                $.model.ergoStatus,
                $.model.subqStatus,
                status
              )
            }
          : {})
      }),

    RequestedOpenFireworksSettings: ($) => {
      if (typeof document !== "undefined") {
        queueMicrotask(() => {
          const el = document.querySelector<HTMLElement>('[data-testid="bare-settings-fireworks"]')
          if (el && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ behavior: "smooth", block: "nearest" })
          }
        })
      }
      return $.evolve({
        settingsOpen: true,
        modelPickerOpen: false
      })
    },

    RequestedLogout: ($) => {
      const sent = postNativeMessage({ method: "authLogout", id: `logout_${Date.now()}` })
      if (!sent && typeof fetch === "function") {
        void fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" })
          .catch(() => undefined)
          .finally(() => {
            if (typeof window !== "undefined") window.location.reload()
          })
      }
      return $.model
    },

    InsertedMentionText: ($, { text }) => {
      const current = $.model.draft
      const sep = current.length > 0 && !current.endsWith(" ") && !current.endsWith("\n") ? " " : ""
      queueMicrotask(() => focusBareInput(true))
      return $.evolve({ draft: `${current}${sep}${text}` })
    },

    TpOpenedTeams: ($) => {
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const closeAfter = isNarrowViewport()
      const nextInspected =
        $.model.tp.inspectedTeamId ??
        $.model.tp.activeTeamId ??
        $.model.tp.teams.find((t) => t.status !== "archived")?.id ??
        null
      const nextTp: BareTeamsProjectsState = {
        ...$.model.tp,
        loading: true,
        error: null,
        notice: null,
        inspectedTeamId: nextInspected
      }
      const cmds = [
        fetchBareTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: !$.model.tp.loaded
        }),
        ...(nextInspected ? [fetchBareTeamDetailsCmd.make({ teamId: nextInspected })] : [])
      ]
      return $.evolve({
        settingsOpen: false,
        activeView: "teams" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false,
        tp: nextTp,
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(...cmds)
    },

    TpOpenedProjects: ($) => {
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const closeAfter = isNarrowViewport()
      return $.evolve({
        settingsOpen: false,
        activeView: "projects" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false,
        tp: {
          ...$.model.tp,
          loading: true,
          error: null,
          notice: null,
          projectFormMode: "none" as const
        },
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(
        fetchBareTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: !$.model.tp.loaded
        })
      )
    },

    TpOpenedProject: ($, { projectId }) => {
      const pid = projectId.trim()
      if (pid.length === 0) return $.model
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      const closeAfter = isNarrowViewport()
      const proj = $.model.tp.projects.find((p) => p.id === pid) ?? null
      return $.evolve({
        settingsOpen: false,
        activeView: "project" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false,
        tp: {
          ...$.model.tp,
          activeProjectId: pid,
          workspaceTab: "coordinator" as const,
          workspaceLoading: true,
          workspace: $.model.tp.workspace?.project.id === pid ? $.model.tp.workspace : null,
          error: null,
          notice: null,
          coordinatorReply: null,
          projectEditingId: pid,
          projectDraftName: proj?.name ?? "",
          projectDraftGoal: proj?.goal ?? "",
          projectDraftDescription: proj?.description ?? "",
          projectDraftInstructions: proj?.instructions ?? "",
          projectDraftRepos: proj ? [...proj.repos] : [],
          projectRepoInput: "",
          projectDraftVisibility: proj?.visibility ?? "team",
          projectDraftPinned: proj?.pinned ?? false
        },
        ...(closeAfter ? { sidebarOpen: false } : {})
      }).run(fetchBareProjectWorkspaceCmd.make({ projectId: pid }))
    },

    TpBackToChat: ($) => {
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false
      })
    },

    ToggledVoiceView: ($) => {
      latestBareVoiceModel = $.model
      if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
        applyColorTheme($.model.colorTheme, { persist: false })
        previewDesktopIdeTheme($.model.colorTheme)
      }
      if ($.model.activeView === "voice") {
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          previewColorTheme: null,
          pinnedPreviewColorTheme: false
        })
      }
      const closeAfter = isNarrowViewport()
      const shouldAutoConnect =
        $.model.voice.status === "idle" || $.model.voice.status === "error"
      const nextVoice: BareVoiceState = {
        ...$.model.voice,
        ...(shouldAutoConnect
          ? { status: "connecting" as const, error: null }
          : {})
      }
      const evolved = $.evolve({
        settingsOpen: false,
        activeView: "voice" as const,
        previewColorTheme: null,
        pinnedPreviewColorTheme: false,
        voice: nextVoice,
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
      return shouldAutoConnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: $.model.voice.voiceName,
              thinkingLevel: $.model.voice.thinkingLevel
            })
          )
        : evolved
    },

    VoiceSnapshotReceived: ($, msg) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          status: msg.status,
          activity: msg.activity,
          model: msg.model,
          voiceName: msg.voiceName,
          thinkingLevel: msg.thinkingLevel,
          muted: msg.muted,
          micActive: msg.micActive,
          micNotice: msg.micNotice,
          inputLevel: msg.inputLevel,
          outputLevel: msg.outputLevel,
          ttfaMs: msg.ttfaMs,
          connectedAtMs: msg.connectedAtMs,
          error: msg.error,
          transcripts: msg.transcripts,
          actions: msg.actions,
          voiceConversationId: msg.voiceConversationId,
          savedTurnCount: msg.savedTurnCount
        }
      }),

    VoiceConfigLoaded: ($, msg) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          configured: msg.configured,
          configLoaded: true,
          keySource: msg.source,
          model: msg.model,
          micPermission: msg.micPermission
        }
      }),

    VoiceConnectRequested: ($) => {
      latestBareVoiceModel = $.model
      return $.evolve({
        voice: {
          ...$.model.voice,
          status: "connecting" as const,
          error: null
        }
      }).run(
        voiceConnectCmd.make({
          voiceName: $.model.voice.voiceName,
          thinkingLevel: $.model.voice.thinkingLevel
        })
      )
    },

    VoiceConnectSettled: ($, msg) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          configured: msg.configured,
          configLoaded: true,
          keySource: msg.source,
          micPermission: msg.micPermission,
          ...(msg.ok
            ? { error: null, keyPanelOpen: false }
            : {
                status: "error" as const,
                activity: "idle" as const,
                error: msg.error ?? "Could not connect to Gemini 4 Live.",
                ...(msg.configured ? {} : { keyPanelOpen: true })
              })
        }
      }),

    VoiceDisconnectRequested: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          status: "idle" as const,
          activity: "idle" as const,
          micActive: false,
          inputLevel: 0,
          outputLevel: 0,
          error: null
        }
      }).run(voiceDisconnectCmd.make()),

    VoiceDisconnectSettled: ($) => $.model,

    VoiceToggledMute: ($) => {
      const nextMuted = !$.model.voice.muted
      bareVoiceRuntime.setMuted(nextMuted)
      return $.evolve({
        voice: {
          ...$.model.voice,
          muted: nextMuted,
          ...(nextMuted ? { inputLevel: 0 } : {})
        }
      })
    },

    VoiceInterrupted: ($) => {
      bareVoiceRuntime.interrupt()
      return $.evolve({
        voice: {
          ...$.model.voice,
          activity: $.model.voice.status === "connected" ? ("listening" as const) : ("idle" as const),
          outputLevel: 0
        }
      })
    },

    VoicePresetSelected: ($, { voiceName }) => {
      const clean = voiceName.trim()
      if (!clean || clean === $.model.voice.voiceName) return $.model
      writeStoredVoicePrefs({
        voiceName: clean,
        thinkingLevel: $.model.voice.thinkingLevel
      })
      latestBareVoiceModel = $.model
      const shouldReconnect =
        $.model.voice.status === "connected" || $.model.voice.status === "connecting"
      const evolved = $.evolve({
        voice: {
          ...$.model.voice,
          voiceName: clean,
          ...(shouldReconnect ? { status: "connecting" as const, error: null } : {})
        }
      })
      return shouldReconnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: clean,
              thinkingLevel: $.model.voice.thinkingLevel,
              preserveConversation: true
            })
          )
        : evolved
    },

    VoiceThinkingLevelSelected: ($, { thinkingLevel }) => {
      if (thinkingLevel === $.model.voice.thinkingLevel) return $.model
      writeStoredVoicePrefs({
        voiceName: $.model.voice.voiceName,
        thinkingLevel
      })
      latestBareVoiceModel = $.model
      const shouldReconnect =
        $.model.voice.status === "connected" || $.model.voice.status === "connecting"
      const evolved = $.evolve({
        voice: {
          ...$.model.voice,
          thinkingLevel,
          ...(shouldReconnect ? { status: "connecting" as const, error: null } : {})
        }
      })
      return shouldReconnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: $.model.voice.voiceName,
              thinkingLevel,
              preserveConversation: true
            })
          )
        : evolved
    },

    VoicePromptDraftChanged: ($, { value }) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          promptDraft: value
        }
      }),

    VoicePromptSent: ($) => {
      const text = $.model.voice.promptDraft.trim()
      if (!text || $.model.voice.status !== "connected") return $.model
      bareVoiceRuntime.sendText(text)
      return $.evolve({
        voice: {
          ...$.model.voice,
          promptDraft: ""
        }
      })
    },

    VoiceQuickPromptSent: ($, { text }) => {
      const trimmed = text.trim()
      if (!trimmed || $.model.voice.status !== "connected") return $.model
      bareVoiceRuntime.sendText(trimmed)
      return $.model
    },

    VoiceKeyPanelToggled: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          keyPanelOpen: !$.model.voice.keyPanelOpen
        }
      }),

    VoiceApiKeyDraftChanged: ($, { value }) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          apiKeyDraft: value
        }
      }),

    VoiceApiKeySaveRequested: ($) => {
      const key = $.model.voice.apiKeyDraft.trim()
      if (!key) return $.model
      return $.evolve({
        voice: {
          ...$.model.voice,
          keyBusy: true,
          error: null
        }
      }).run(voiceSaveApiKeyCmd.make({ apiKey: key }))
    },

    VoiceApiKeyClearRequested: ($) =>
      $.evolve({
        voice: {
          ...$.model.voice,
          keyBusy: true,
          error: null
        }
      }).run(voiceClearApiKeyCmd.make()),

    VoiceKeyActionSettled: ($, msg) => {
      const evolved = $.evolve({
        voice: {
          ...$.model.voice,
          configured: msg.configured,
          configLoaded: true,
          keySource: msg.source,
          micPermission: msg.micPermission,
          keyBusy: false,
          apiKeyDraft: "",
          keyPanelOpen: msg.configured ? false : $.model.voice.keyPanelOpen,
          error: msg.error,
          ...(msg.autoConnect ? { status: "connecting" as const } : {})
        }
      })
      return msg.autoConnect
        ? evolved.run(
            voiceConnectCmd.make({
              voiceName: $.model.voice.voiceName,
              thinkingLevel: $.model.voice.thinkingLevel
            })
          )
        : evolved
    },

    VoiceOpenTargetRequested: ($, { conversationId, projectId, view }) => {
      const cleanConvId = conversationId?.trim() ?? ""
      const cleanProjId = projectId?.trim() ?? ""
      if (cleanConvId.length > 0 && (view === "conversation" || !view || view === "chat")) {
        if (!isBareInteractiveAuth($.model.authState)) return $.model
        const isSignedIn = $.model.authState === "signed_in"
        const closeAfter = isNarrowViewport()
        if (cleanConvId === $.model.conversationId && $.model.loadingConversationId.length === 0) {
          if (!isSignedIn || $.model.submitting || $.model.streaming) {
            queueMicrotask(() => focusBareInput(true))
            return $.evolve({
              settingsOpen: false,
              activeView: "chat" as const,
              ...(closeAfter ? { sidebarOpen: false } : {})
            })
          }
          const nextGen = $.model.conversationLoadGen + 1
          requestBareLiveRefresh(true)
          queueMicrotask(() => focusBareInput(true))
          return $.evolve({
            settingsOpen: false,
            activeView: "chat" as const,
            conversationLoadGen: nextGen,
            ...(closeAfter ? { sidebarOpen: false } : {})
          }).run(
            LoadBareConversation.make({
              accountId: $.model.authAccountId,
              conversationId: cleanConvId,
              gen: nextGen
            })
          )
        }
        const nextGen = $.model.conversationLoadGen + 1
        const stashed = stashForegroundIfBusy($.model)
        const cached = stashed[cleanConvId]
        if (cached !== undefined) {
          const nextBackgroundThreads = omitBackgroundThread(stashed, cleanConvId)
          const isCachedBusy = cached.submitting || cached.streaming
          scrollThreadToBottom(true)
          queueMicrotask(() => {
            scrollThreadToBottom(true)
            focusBareInput(true)
          })
          const next = $.evolve({
            settingsOpen: false,
            activeView: "chat" as const,
            conversationId: cleanConvId,
            activeTurnId: cached.activeTurnId,
            submitting: cached.submitting,
            streaming: cached.streaming,
            lastSyncedSeq: cached.lastSyncedSeq,
            loadingConversationId: "",
            conversationLoadGen: nextGen,
            attachments: [],
            processingImages: false,
            attachmentError: null,
            attachmentGen: $.model.attachmentGen + 1,
            draggingImages: false,
            lastDeliveryAt: -1,
            idleTimerArmed: false,
            idleFlushDueAt: 0,
            flushGen: $.model.flushGen + 1,
            messages: cached.messages,
            backgroundThreads: nextBackgroundThreads,
            subagents: [],
            activeSubagentId: null,
            rightPaneMode:
              $.model.rightPaneMode === "subagent" ? ("closed" as const) : $.model.rightPaneMode,
            subagentsStripExpanded: null,
            subagentDraft: "",
            subagentSubmitting: false,
            subagentStoppingId: null,
            pendingWakeups: null,
            ...(closeAfter ? { sidebarOpen: false } : {})
          })
          const cachedKnownChildIds = extractKnownSubagentIdsFromMessages(cached.messages)
          const setConvCmd = SetBareConversation.make({
            conversationId: cleanConvId,
            ...(cachedKnownChildIds.length > 0 ? { knownChildIds: [...cachedKnownChildIds] } : {})
          })
          return !isSignedIn || isCachedBusy
            ? next.run(setConvCmd)
            : next.run(
                setConvCmd,
                LoadBareConversation.make({
                  accountId: $.model.authAccountId,
                  conversationId: cleanConvId,
                  gen: nextGen
                })
              )
        }
        const switched = $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          conversationId: cleanConvId,
          activeTurnId: "",
          submitting: false,
          streaming: false,
          lastSyncedSeq: 0,
          loadingConversationId: isSignedIn ? cleanConvId : "",
          conversationLoadGen: nextGen,
          attachments: [],
          processingImages: false,
          attachmentError: null,
          attachmentGen: $.model.attachmentGen + 1,
          draggingImages: false,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: [],
          backgroundThreads: stashed,
          subagents: [],
          activeSubagentId: null,
          rightPaneMode:
            $.model.rightPaneMode === "subagent" ? ("closed" as const) : $.model.rightPaneMode,
          subagentsStripExpanded: null,
          subagentDraft: "",
          subagentSubmitting: false,
          subagentStoppingId: null,
          pendingWakeups: null,
          ...(closeAfter ? { sidebarOpen: false } : {})
        })
        if (!isSignedIn) {
          queueMicrotask(() => focusBareInput(true))
          return switched.run(SetBareConversation.make({ conversationId: cleanConvId }))
        }
        return switched.run(
          SetBareConversation.make({ conversationId: cleanConvId }),
          LoadBareConversation.make({
            accountId: $.model.authAccountId,
            conversationId: cleanConvId,
            gen: nextGen
          })
        )
      }
      if (cleanProjId.length > 0 && (view === "project" || !view)) {
        const proj = $.model.tp.projects.find((p) => p.id === cleanProjId) ?? null
        return $.evolve({
          settingsOpen: false,
          activeView: "project" as const,
          tp: {
            ...$.model.tp,
            activeProjectId: cleanProjId,
            workspaceTab: "coordinator" as const,
            workspaceLoading: true,
            workspace:
              $.model.tp.workspace?.project.id === cleanProjId ? $.model.tp.workspace : null,
            error: null,
            notice: null,
            projectEditingId: cleanProjId,
            projectDraftName: proj?.name ?? "",
            projectDraftGoal: proj?.goal ?? "",
            projectDraftDescription: proj?.description ?? "",
            projectDraftInstructions: proj?.instructions ?? "",
            projectDraftRepos: proj ? [...proj.repos] : []
          }
        }).run(fetchBareProjectWorkspaceCmd.make({ projectId: cleanProjId }))
      }
      if (view === "projects") {
        return $.evolve({
          settingsOpen: false,
          activeView: "projects" as const
        }).run(
          fetchBareTeamsProjectsCmd.make({
            teamId: $.model.tp.activeTeamId,
            initialAutoPick: !$.model.tp.loaded
          })
        )
      }
      if (view === "teams") {
        return $.evolve({
          settingsOpen: false,
          activeView: "teams" as const
        })
      }
      if (view === "settings") {
        return $.evolve({
          settingsOpen: true,
          activeView: "settings" as const
        })
      }
      if (view === "voice") {
        return $.evolve({
          settingsOpen: false,
          activeView: "voice" as const
        })
      }
      return $.evolve({
        settingsOpen: false,
        activeView: "chat" as const
      })
    },

    VoiceStartedCodingChat: ($, { conversationId, openOnScreen, prompt, turnId }) => {
      const convId = conversationId.trim()
      const trimmed = prompt.trim()
      if (!convId || !trimmed || !isBareInteractiveAuth($.model.authState)) {
        return $.model
      }
      if ($.model.authState === "local_only" && !isAnyPsionicModel($.model.selectedModel)) {
        return $.model
      }
      const isForeground = convId === $.model.conversationId
      const existingBg = $.model.backgroundThreads[convId]
      const existingConv = $.model.conversations.find((c) => c.id === convId)
      const baseMessages = isForeground ? $.model.messages : (existingBg?.messages ?? [])
      const isFirstMessage = baseMessages.length === 0 && !existingConv
      const now = Date.now()
      const nextConversations = upsertConversationChronological($.model.conversations, {
        id: convId,
        title:
          existingConv && existingConv.title.trim().length > 0
            ? existingConv.title
            : deriveBareTitle(trimmed),
        workspace: $.model.cwd || existingConv?.workspace || "",
        sourceDevice: existingConv?.sourceDevice || detectBareSourceDevice(),
        updatedMs: now
      })
      const userSeq = $.model.nextSeq + 1
      const assistantSeq = userSeq + 1
      const nextMessages: ReadonlyArray<BareMessage> = [
        ...baseMessages,
        {
          id: `msg-${userSeq}`,
          role: "user",
          text: trimmed,
          rawText: trimmed,
          activity: [],
          errorText: "",
          startedAtMs: 0,
          durationMs: null,
          streaming: false,
          fadeActive: false
        },
        {
          id: `msg-${assistantSeq}`,
          role: "assistant",
          text: "",
          rawText: "",
          activity: [],
          errorText: "",
          startedAtMs: 0,
          durationMs: null,
          model: $.model.selectedModel,
          streaming: true,
          fadeActive: openOnScreen || isForeground
        }
      ]
      const submitCmd = SubmitBarePrompt.make({
        conversationId: convId,
        text: trimmed
      })
      const saveUserCmd =
        $.model.authState === "signed_in"
          ? SaveBareUserMessage.make({
              conversationId: convId,
              turnId,
              text: trimmed,
              cwd: $.model.cwd,
              isFirstMessage,
              model: $.model.selectedModel
            })
          : null

      if (openOnScreen || isForeground) {
        const stashed = isForeground ? $.model.backgroundThreads : stashForegroundIfBusy($.model)
        const nextBg = omitBackgroundThread(stashed, convId)
        const nextGen = $.model.conversationLoadGen + 1
        scrollThreadToBottom(true)
        queueMicrotask(() => {
          scrollThreadToBottom(true)
          if (openOnScreen) focusBareInput(true)
        })
        const nextTransition = $.evolve({
          ...(openOnScreen ? { settingsOpen: false, activeView: "chat" as const } : {}),
          conversationId: convId,
          conversations: nextConversations,
          activeTurnId: turnId,
          submitting: true,
          streaming: true,
          loadingConversationId: "",
          conversationLoadGen: nextGen,
          nextSeq: assistantSeq,
          lastDeliveryAt: -1,
          idleTimerArmed: false,
          idleFlushDueAt: 0,
          flushGen: $.model.flushGen + 1,
          messages: nextMessages,
          backgroundThreads: nextBg
        })
        const setConvCmd = SetBareConversation.make({ conversationId: convId })
        if (saveUserCmd) {
          return nextTransition.run(setConvCmd, submitCmd, saveUserCmd)
        }
        return nextTransition.run(setConvCmd, submitCmd)
      }

      const nextBgEntry: BareThreadSnapshot = {
        conversationId: convId,
        activeTurnId: turnId,
        submitting: true,
        streaming: true,
        cwd: existingBg?.cwd ?? $.model.cwd,
        lastSyncedSeq: existingBg?.lastSyncedSeq ?? 0,
        messages: nextMessages
      }
      const nextTransition = $.evolve({
        conversations: nextConversations,
        nextSeq: assistantSeq,
        backgroundThreads: {
          ...$.model.backgroundThreads,
          [convId]: nextBgEntry
        }
      })
      if (saveUserCmd) {
        return nextTransition.run(submitCmd, saveUserCmd)
      }
      return nextTransition.run(submitCmd)
    },

    TpToggledProjectsGroup: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          projectsCollapsed: !$.model.tp.projectsCollapsed
        }
      }),

    TpPickedTeamContext: ($, { value }) => {
      const nextTeamId = value === BARE_PERSONAL_TEAM_VALUE ? null : value.trim() || null
      persistBareTeamId(nextTeamId)
      const nextView =
        $.model.activeView === "project" ? ("projects" as const) : $.model.activeView
      return $.evolve({
        activeView: nextView,
        tp: {
          ...$.model.tp,
          activeTeamId: nextTeamId,
          activeProjectId: null,
          workspace: null,
          loading: true,
          error: null,
          notice: null
        }
      }).run(fetchBareTeamsProjectsCmd.make({ teamId: nextTeamId, initialAutoPick: false }))
    },

    TpRefreshedAll: ($) =>
      $.evolve({
        tp: { ...$.model.tp, loading: true, error: null, notice: null }
      }).run(
        fetchBareTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: false
        })
      ),

    TpWorkspaceDataLoaded: ($, msg) => {
      persistBareTeamId(msg.activeTeamId)
      const activeTeams = msg.teams.filter((t) => t.status !== "archived")
      const nextInspected =
        $.model.tp.inspectedTeamId &&
        activeTeams.some((t) => t.id === $.model.tp.inspectedTeamId)
          ? $.model.tp.inspectedTeamId
          : msg.activeTeamId ?? activeTeams[0]?.id ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          loaded: true,
          loading: false,
          teams: [...msg.teams],
          pendingInvitations: [...msg.pendingInvitations],
          projects: [...msg.projects],
          cachedRepos: [...msg.cachedRepos],
          activeTeamId: msg.activeTeamId,
          inspectedTeamId: nextInspected,
          ...(msg.error ? { error: msg.error } : {})
        }
      })
    },

    TpTeamsTabSelected: ($, { tab }) => {
      const activeTeams = $.model.tp.teams.filter((t) => t.status !== "archived")
      const targetTeamId =
        $.model.tp.inspectedTeamId ?? $.model.tp.activeTeamId ?? activeTeams[0]?.id ?? null
      const tr = $.evolve({
        tp: {
          ...$.model.tp,
          teamsTab: tab,
          inspectedTeamId: targetTeamId,
          error: null,
          notice: null
        }
      })
      if (tab === "members" && targetTeamId) {
        return tr.run(fetchBareTeamDetailsCmd.make({ teamId: targetTeamId }))
      }
      return tr
    },

    TpInspectedTeam: ($, { teamId }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          teamsTab: "members" as const,
          inspectedTeamId: teamId,
          teamDetails: $.model.tp.teamDetails?.teamId === teamId ? $.model.tp.teamDetails : null,
          error: null,
          notice: null
        }
      }).run(fetchBareTeamDetailsCmd.make({ teamId })),

    TpTeamDetailsLoaded: ($, { details, error }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(details ? { teamDetails: details } : {}),
          ...(error ? { error } : {})
        }
      }),

    TpStartedCreateTeam: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          teamFormMode: "create" as const,
          teamEditingId: null,
          teamDraftName: "",
          teamDraftDescription: "",
          teamDraftPlan: "free",
          error: null,
          notice: null
        }
      }),

    TpStartedEditTeam: ($, { teamId }) => {
      const team = $.model.tp.teams.find((t) => t.id === teamId)
      if (!team) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          teamFormMode: "edit" as const,
          teamEditingId: team.id,
          teamDraftName: team.name,
          teamDraftDescription: team.description,
          teamDraftPlan: team.plan || "free",
          error: null,
          notice: null
        }
      })
    },

    TpCancelledTeamForm: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          teamFormMode: "none" as const,
          teamEditingId: null,
          error: null
        }
      }),

    TpTeamDraftChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "name" ? { teamDraftName: value } : {}),
          ...(field === "description" ? { teamDraftDescription: value } : {}),
          ...(field === "plan" ? { teamDraftPlan: value } : {})
        }
      }),

    TpSubmittedTeamForm: ($) => {
      const name = $.model.tp.teamDraftName.trim()
      if (name.length === 0 || $.model.tp.busy) return $.model
      const isEdit = $.model.tp.teamFormMode === "edit" && $.model.tp.teamEditingId !== null
      const method = isEdit ? ("PATCH" as const) : ("POST" as const)
      const path = isEdit
        ? `/api/teams/${encodeURIComponent($.model.tp.teamEditingId!)}`
        : "/api/teams"
      const body = {
        name,
        description: $.model.tp.teamDraftDescription.trim(),
        plan: $.model.tp.teamDraftPlan || "free"
      }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method,
          path,
          bodyJson: JSON.stringify(body),
          successNotice: isEdit ? `Updated team "${name}".` : `Created team "${name}".`,
          selectCreatedTeam: !isEdit
        })
      )
    },

    TpArchivedTeam: ($, { teamId }) => {
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method: "PATCH",
          path: `/api/teams/${encodeURIComponent(teamId)}`,
          bodyJson: JSON.stringify({ status: "archived" }),
          successNotice: "Team archived.",
          selectCreatedTeam: false
        })
      )
    },

    TpInviteFieldChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "email" ? { teamInviteEmail: value } : {}),
          ...(field === "role" ? { teamInviteRole: value } : {})
        }
      }),

    TpSentTeamInvite: ($) => {
      const email = $.model.tp.teamInviteEmail.trim()
      const teamId = $.model.tp.inspectedTeamId
      if (!teamId || !email.includes("@") || $.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method: "POST",
          path: `/api/teams/${encodeURIComponent(teamId)}/members`,
          bodyJson: JSON.stringify({ email, role: $.model.tp.teamInviteRole || "member" }),
          successNotice: `Invited ${email}.`,
          selectCreatedTeam: false,
          reloadTeamId: teamId
        })
      )
    },

    TpChangedMemberRole: ($, { memberAccountId, role }) => {
      const teamId = $.model.tp.inspectedTeamId
      if (!teamId || $.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method: "PATCH",
          path: `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberAccountId)}`,
          bodyJson: JSON.stringify({ role }),
          successNotice: "Updated member role.",
          selectCreatedTeam: false,
          reloadTeamId: teamId
        })
      )
    },

    TpRemovedMember: ($, { memberAccountId }) => {
      const teamId = $.model.tp.inspectedTeamId
      if (!teamId || $.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method: "DELETE",
          path: `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberAccountId)}`,
          bodyJson: "",
          successNotice: "Member removed.",
          selectCreatedTeam: false,
          reloadTeamId: teamId
        })
      )
    },

    TpAcceptedInvite: ($, { inviteId }) => {
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method: "POST",
          path: `/api/teams/invitations/${encodeURIComponent(inviteId)}/accept`,
          bodyJson: "{}",
          successNotice: "Invitation accepted.",
          selectCreatedTeam: true
        })
      )
    },

    TpRevokedInvite: ($, { inviteId }) => {
      const teamId = $.model.tp.inspectedTeamId
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareTeamMutationCmd.make({
          method: "DELETE",
          path: `/api/teams/invitations/${encodeURIComponent(inviteId)}`,
          bodyJson: "",
          successNotice: "Invitation revoked.",
          selectCreatedTeam: false,
          ...(teamId ? { reloadTeamId: teamId } : {})
        })
      )
    },

    TpTeamMutationSettled: ($, msg) => {
      const nextTeamId =
        msg.ok && msg.selectTeamId !== undefined ? msg.selectTeamId : $.model.tp.activeTeamId
      if (msg.ok && msg.selectTeamId !== undefined) {
        persistBareTeamId(nextTeamId)
      }
      const nextTp: BareTeamsProjectsState = {
        ...$.model.tp,
        busy: false,
        error: msg.error,
        notice: msg.notice,
        ...(msg.ok
          ? {
              teamFormMode: "none" as const,
              teamEditingId: null,
              teamInviteEmail: "",
              activeTeamId: nextTeamId
            }
          : {})
      }
      if (!msg.ok) {
        return $.evolve({ tp: nextTp })
      }
      const cmds = [
        fetchBareTeamsProjectsCmd.make({ teamId: nextTeamId, initialAutoPick: false }),
        ...(msg.reloadTeamId ? [fetchBareTeamDetailsCmd.make({ teamId: msg.reloadTeamId })] : [])
      ]
      return $.evolve({ tp: nextTp }).run(...cmds)
    },

    TpProjectSearchChanged: ($, { value }) =>
      $.evolve({ tp: { ...$.model.tp, projectSearch: value } }),

    TpToggledShowArchived: ($, { checked }) =>
      $.evolve({ tp: { ...$.model.tp, showArchivedProjects: checked } }),

    TpStartedNewProject: ($) => {
      const closeAfter = isNarrowViewport()
      return $.evolve({
        settingsOpen: false,
        activeView: "projects" as const,
        tp: {
          ...$.model.tp,
          projectFormMode: "create" as const,
          projectEditingId: null,
          projectDraftName: "",
          projectDraftGoal: "",
          projectDraftDescription: "",
          projectDraftInstructions: "",
          projectDraftRepos: [],
          projectRepoInput: "",
          projectDraftVisibility: $.model.tp.activeTeamId ? "team" : "private",
          projectDraftPinned: false,
          error: null,
          notice: null
        },
        ...(closeAfter ? { sidebarOpen: false } : {})
      })
    },

    TpStartedEditProject: ($, { projectId }) => {
      const proj = $.model.tp.projects.find((p) => p.id === projectId)
      if (!proj) return $.model
      return $.evolve({
        tp: {
          ...$.model.tp,
          projectFormMode: "edit" as const,
          projectEditingId: proj.id,
          projectDraftName: proj.name,
          projectDraftGoal: proj.goal,
          projectDraftDescription: proj.description,
          projectDraftInstructions: proj.instructions,
          projectDraftRepos: [...proj.repos],
          projectRepoInput: "",
          projectDraftVisibility: proj.visibility,
          projectDraftPinned: proj.pinned,
          error: null,
          notice: null
        }
      })
    },

    TpCancelledProjectForm: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          projectFormMode: "none" as const,
          projectEditingId: null,
          error: null
        }
      }),

    TpProjectDraftChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "name" ? { projectDraftName: value } : {}),
          ...(field === "goal" ? { projectDraftGoal: value } : {}),
          ...(field === "description" ? { projectDraftDescription: value } : {}),
          ...(field === "instructions" ? { projectDraftInstructions: value } : {}),
          ...(field === "repoInput" ? { projectRepoInput: value } : {}),
          ...(field === "visibility" ? { projectDraftVisibility: value } : {})
        }
      }),

    TpProjectPinnedToggled: ($, { checked }) =>
      $.evolve({ tp: { ...$.model.tp, projectDraftPinned: checked } }),

    TpProjectRepoAdded: ($, { slug }) => {
      const raw = slug ?? $.model.tp.projectRepoInput
      const normalized = normalizeRepoSlug(raw)
      if (!normalized) {
        return $.evolve({
          tp: { ...$.model.tp, error: "Enter a GitHub repo like owner/repo." }
        })
      }
      if ($.model.tp.projectDraftRepos.includes(normalized)) {
        return $.evolve({ tp: { ...$.model.tp, projectRepoInput: "", error: null } })
      }
      return $.evolve({
        tp: {
          ...$.model.tp,
          projectDraftRepos: [...$.model.tp.projectDraftRepos, normalized],
          projectRepoInput: "",
          error: null
        }
      })
    },

    TpProjectRepoRemoved: ($, { slug }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          projectDraftRepos: $.model.tp.projectDraftRepos.filter((r) => r !== slug)
        }
      }),

    TpSavedProject: ($) => {
      const name = $.model.tp.projectDraftName.trim()
      if (name.length === 0 || $.model.tp.busy) return $.model
      const inWorkspace = $.model.activeView === "project" && $.model.tp.activeProjectId !== null
      const editingId = inWorkspace
        ? $.model.tp.activeProjectId
        : $.model.tp.projectFormMode === "edit"
          ? $.model.tp.projectEditingId
          : null
      const reposPayload = $.model.tp.projectDraftRepos.map((repo) => ({ repo }))
      const method = editingId ? ("PATCH" as const) : ("POST" as const)
      const path = editingId
        ? `/api/projects/${encodeURIComponent(editingId)}`
        : "/api/projects"
      const body: Record<string, unknown> = {
        name,
        goal: $.model.tp.projectDraftGoal.trim(),
        description: $.model.tp.projectDraftDescription.trim(),
        instructions: $.model.tp.projectDraftInstructions.trim(),
        repos: reposPayload,
        ...(reposPayload.length > 0 ? { githubRepo: reposPayload[0]!.repo } : {}),
        visibility: $.model.tp.projectDraftVisibility || "team",
        pinned: $.model.tp.projectDraftPinned,
        ...(!editingId ? { teamId: $.model.tp.activeTeamId } : {})
      }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareProjectMutationCmd.make({
          method,
          path,
          bodyJson: JSON.stringify(body),
          successNotice: editingId ? `Saved "${name}".` : `Created project "${name}".`,
          openReturnedProject: !editingId,
          closedProject: false
        })
      )
    },

    TpToggledArchiveProject: ($, { archived, projectId }) => {
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareProjectMutationCmd.make({
          method: "PATCH",
          path: `/api/projects/${encodeURIComponent(projectId)}`,
          bodyJson: JSON.stringify({ archived }),
          successNotice: archived ? "Project archived." : "Project restored.",
          openReturnedProject: false,
          closedProject: archived && $.model.activeView === "project"
        })
      )
    },

    TpDeletedProject: ($, { projectId }) => {
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runBareProjectMutationCmd.make({
          method: "DELETE",
          path: `/api/projects/${encodeURIComponent(projectId)}`,
          bodyJson: "",
          successNotice: "Project deleted.",
          openReturnedProject: false,
          closedProject: $.model.activeView === "project" && $.model.tp.activeProjectId === projectId
        })
      )
    },

    TpProjectMutationSettled: ($, msg) => {
      if (!msg.ok) {
        return $.evolve({
          tp: { ...$.model.tp, busy: false, error: msg.error, notice: null }
        })
      }
      const nextActiveProjectId = msg.closedProject
        ? null
        : msg.openProjectId ?? $.model.tp.activeProjectId
      const nextView = msg.closedProject
        ? ("projects" as const)
        : msg.openProjectId
          ? ("project" as const)
          : $.model.activeView
      const cmds = [
        fetchBareTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: false
        }),
        ...(nextView === "project" && nextActiveProjectId
          ? [fetchBareProjectWorkspaceCmd.make({ projectId: nextActiveProjectId })]
          : [])
      ]
      return $.evolve({
        activeView: nextView,
        tp: {
          ...$.model.tp,
          busy: false,
          error: null,
          notice: msg.notice,
          projectFormMode: "none" as const,
          projectEditingId: nextActiveProjectId,
          activeProjectId: nextActiveProjectId,
          ...(msg.closedProject ? { workspace: null } : {})
        }
      }).run(...cmds)
    },

    TpWorkspaceTabSelected: ($, { tab }) => {
      const proj = $.model.tp.workspace?.project ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          workspaceTab: tab,
          error: null,
          notice: null,
          ...(tab === "settings" && proj
            ? {
                projectEditingId: proj.id,
                projectDraftName: proj.name,
                projectDraftGoal: proj.goal,
                projectDraftDescription: proj.description,
                projectDraftInstructions: proj.instructions,
                projectDraftRepos: [...proj.repos],
                projectRepoInput: "",
                projectDraftVisibility: proj.visibility,
                projectDraftPinned: proj.pinned
              }
            : {})
        }
      })
    },

    TpRefreshedProjectWorkspace: ($) => {
      const pid = $.model.tp.activeProjectId
      if (!pid) return $.model
      return $.evolve({
        tp: { ...$.model.tp, workspaceLoading: true, error: null }
      }).run(fetchBareProjectWorkspaceCmd.make({ projectId: pid }))
    },

    TpProjectWorkspaceLoaded: ($, { error, workspace }) => {
      const proj = workspace?.project ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          workspaceLoading: false,
          ...(workspace ? { workspace } : {}),
          ...(error ? { error } : {}),
          ...(proj
            ? {
                projectEditingId: proj.id,
                projectDraftName: proj.name,
                projectDraftGoal: proj.goal,
                projectDraftDescription: proj.description,
                projectDraftInstructions: proj.instructions,
                projectDraftRepos: [...proj.repos],
                projectDraftVisibility: proj.visibility,
                projectDraftPinned: proj.pinned
              }
            : {})
        }
      })
    },

    TpCoordinatorDraftChanged: ($, { value }) =>
      $.evolve({ tp: { ...$.model.tp, coordinatorDraft: value } }),

    TpSentCoordinatorMessage: ($) => {
      const pid = $.model.tp.activeProjectId
      const text = $.model.tp.coordinatorDraft.trim()
      if (!pid || text.length === 0 || $.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(sendBareCoordinatorMessageCmd.make({ projectId: pid, text }))
    },

    TpCoordinatorMessageSettled: ($, msg) => {
      const pid = $.model.tp.activeProjectId
      const tr = $.evolve({
        tp: {
          ...$.model.tp,
          busy: false,
          error: msg.error,
          coordinatorReply: msg.summary,
          ...(msg.ok ? { coordinatorDraft: "" } : {})
        }
      })
      return msg.ok && pid
        ? tr.run(fetchBareProjectWorkspaceCmd.make({ projectId: pid }))
        : tr
    },

    TpThreadDraftChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "title" ? { threadDraftTitle: value } : {}),
          ...(field === "prompt" ? { threadDraftPrompt: value } : {})
        }
      }),

    TpSpawnedProjectThread: ($) => {
      const pid = $.model.tp.activeProjectId
      const title = $.model.tp.threadDraftTitle.trim()
      const prompt = $.model.tp.threadDraftPrompt.trim()
      if (!pid || (title.length === 0 && prompt.length === 0) || $.model.tp.busy) {
        return $.model
      }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(spawnBareProjectThreadCmd.make({ projectId: pid, title, prompt }))
    },

    TpSpawnedThreadSettled: ($, msg) => {
      if (!msg.ok) {
        return $.evolve({
          tp: { ...$.model.tp, busy: false, error: msg.error }
        })
      }
      const nextGen = $.model.conversationLoadGen + 1
      const convId = msg.conversationId?.trim() ?? ""
      const pid = $.model.tp.activeProjectId
      if (convId.length > 0) {
        const stashed = stashForegroundIfBusy($.model)
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          conversationId: convId,
          activeTurnId: "",
          submitting: false,
          streaming: false,
          lastSyncedSeq: 0,
          loadingConversationId: convId,
          conversationLoadGen: nextGen,
          messages: [],
          backgroundThreads: stashed,
          tp: {
            ...$.model.tp,
            busy: false,
            error: null,
            threadDraftTitle: "",
            threadDraftPrompt: ""
          }
        }).run(
          SetBareConversation.make({ conversationId: convId }),
          LoadBareConversation.make({
            accountId: $.model.authAccountId,
            conversationId: convId,
            gen: nextGen
          }),
          ...(pid ? [fetchBareProjectWorkspaceCmd.make({ projectId: pid })] : [])
        )
      }
      const tr = $.evolve({
        tp: {
          ...$.model.tp,
          busy: false,
          error: null,
          notice: "Thread started.",
          threadDraftTitle: "",
          threadDraftPrompt: ""
        }
      })
      return pid ? tr.run(fetchBareProjectWorkspaceCmd.make({ projectId: pid })) : tr
    },

    OpenedSubagent: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0) return $.model
      const hasExisting = $.model.subagents.some((s) => s.id === cleanId)
      const nextSubagents = hasExisting
        ? $.model.subagents
        : upsertBareSubagentSnapshot($.model.subagents, {
            id: cleanId,
            parentSessionId: "",
            agent: "general",
            title: "Subagent",
            description: "Loading subagent…",
            prompt: "",
            directory: $.model.cwd,
            status: "running",
            startedAtMs: Date.now(),
            endedAtMs: null,
            toolCount: 0,
            currentAction: "Loading…",
            waitingPermission: false,
            reply: "",
            errorText: ""
          })
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeSubagentId: cleanId,
        rightPaneMode: "subagent" as const,
        subagents: nextSubagents,
        subagentDraft: ""
      }).run(fetchBareSubagentDetailCmd.make({ subagentId: cleanId }))
    },

    ClosedSubagentPane: ($) =>
      $.model.activeSubagentId !== null || $.model.rightPaneMode === "subagent"
        ? $.evolve({
            activeSubagentId: null,
            ...( $.model.rightPaneMode === "subagent"
              ? { rightPaneMode: "closed" as const }
              : {} )
          })
        : $.model,

    ToggledSubagentPane: ($) => {
      if ($.model.rightPaneMode === "subagent" && $.model.activeSubagentId !== null) {
        return $.evolve({
          activeSubagentId: null,
          rightPaneMode: "closed" as const
        })
      }
      const target =
        ($.model.activeSubagentId !== null
          ? $.model.subagents.find((s) => s.id === $.model.activeSubagentId)
          : undefined) ??
        $.model.subagents.find((s) => s.status === "running") ??
        $.model.subagents[$.model.subagents.length - 1]
      if (!target) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeSubagentId: target.id,
        rightPaneMode: "subagent" as const,
        subagentDraft: ""
      }).run(fetchBareSubagentDetailCmd.make({ subagentId: target.id }))
    },

    ToggledSubagentsStrip: ($) => {
      const runningCount = $.model.subagents.filter((s) => s.status === "running").length
      const currentlyExpanded =
        $.model.subagentsStripExpanded !== null
          ? $.model.subagentsStripExpanded
          : runningCount > 0
      return $.evolve({ subagentsStripExpanded: !currentlyExpanded })
    },

    SubagentDetailLoaded: ($, { subagent }) => {
      if (!subagent) return $.model
      const nextSubagents = upsertBareSubagentDetail($.model.subagents, subagent)
      const nextMessages = syncSubagentsOntoMessages($.model.messages, nextSubagents, Date.now())
      if ($.model.activeSubagentId === subagent.id) {
        scrollSubagentPaneToBottom()
      }
      return $.evolve({
        subagents: nextSubagents,
        messages: nextMessages
      })
    },

    RequestedStopSubagent: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0 || $.model.subagentStoppingId === cleanId) return $.model
      return $.evolve({ subagentStoppingId: cleanId }).run(
        stopBareSubagentCmd.make({ subagentId: cleanId })
      )
    },

    StopSubagentSettled: ($, { id, ok }) => {
      const nextSubagents = ok
        ? $.model.subagents.map((s) =>
            s.id === id
              ? {
                  ...s,
                  status: "stopped" as const,
                  endedAtMs: Date.now(),
                  currentAction: "",
                  waitingPermission: false
                }
              : s
          )
        : $.model.subagents
      return $.evolve({
        subagents: nextSubagents,
        messages: syncSubagentsOntoMessages($.model.messages, nextSubagents, Date.now()),
        subagentStoppingId: $.model.subagentStoppingId === id ? null : $.model.subagentStoppingId
      })
    },

    SubagentDraftChanged: ($, { value }) => $.evolve({ subagentDraft: value }),

    SubmittedSubagentMessage: ($) => {
      const subId = $.model.activeSubagentId
      const text = $.model.subagentDraft.trim()
      if (!subId || text.length === 0 || $.model.subagentSubmitting) return $.model
      return $.evolve({
        subagentDraft: "",
        subagentSubmitting: true
      }).run(sendBareSubagentMessageCmd.make({ subagentId: subId, text }))
    },

    SubagentMessageSettled: ($) => $.evolve({ subagentSubmitting: false }),

    SubagentClockTick: ($, { now }) =>
      $.evolve({
        subagentClockMs: now,
        messages: syncSubagentsOntoMessages($.model.messages, $.model.subagents, now)
      }),

    OpenedJob: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeJobId: cleanId,
        rightPaneMode: "jobs" as const,
        jobLoadingId: cleanId
      }).run(fetchBareJobDetailCmd.make({ jobId: cleanId }))
    },

    ClosedJobPane: ($) =>
      $.model.activeJobId !== null || $.model.rightPaneMode === "jobs"
        ? $.evolve({
            activeJobId: null,
            ...($.model.rightPaneMode === "jobs" ? { rightPaneMode: "closed" as const } : {})
          })
        : $.model,

    ToggledJobPane: ($) => {
      if ($.model.rightPaneMode === "jobs" && $.model.activeJobId !== null) {
        return $.evolve({
          activeJobId: null,
          rightPaneMode: "closed" as const
        })
      }
      const target =
        ($.model.activeJobId !== null
          ? $.model.jobs.find((j) => j.id === $.model.activeJobId)
          : undefined) ??
        $.model.jobs.find((j) => j.status === "running") ??
        $.model.jobs[0]
      if (!target) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeJobId: target.id,
        rightPaneMode: "jobs" as const,
        jobLoadingId: target.id
      }).run(fetchBareJobDetailCmd.make({ jobId: target.id }))
    },

    ToggledJobsStrip: ($) => {
      const runningCount = $.model.jobs.filter((j) => j.status === "running").length
      const currentlyExpanded =
        $.model.jobsStripExpanded !== null ? $.model.jobsStripExpanded : runningCount > 0
      return $.evolve({ jobsStripExpanded: !currentlyExpanded })
    },

    RefreshedJobDetail: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0) return $.model
      return $.evolve({ jobLoadingId: cleanId }).run(
        fetchBareJobDetailCmd.make({ jobId: cleanId })
      )
    },

    JobDetailLoaded: ($, { job, requestedId }) => {
      const nextLoadingId = $.model.jobLoadingId === requestedId ? null : $.model.jobLoadingId
      if (!job) {
        return nextLoadingId !== $.model.jobLoadingId
          ? $.evolve({ jobLoadingId: nextLoadingId })
          : $.model
      }
      const nextJobs = upsertBareBackgroundJobDetail($.model.jobs, job)
      if ($.model.activeJobId === job.id) {
        scrollJobPaneToBottom()
      }
      return $.evolve({
        jobs: nextJobs,
        jobLoadingId: nextLoadingId,
        ...($.model.jobStoppingId === job.id && job.status !== "running"
          ? { jobStoppingId: null }
          : {})
      })
    },

    RequestedStopJob: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0 || $.model.jobStoppingId === cleanId) return $.model
      return $.evolve({ jobStoppingId: cleanId }).run(stopBareJobCmd.make({ jobId: cleanId }))
    },

    StopJobSettled: ($, { id, ok }) => {
      const nextJobs = ok
        ? $.model.jobs.map((j) =>
            j.id === id
              ? {
                  ...j,
                  status: "stopped" as const,
                  endedAtMs: j.endedAtMs ?? Date.now()
                }
              : j
          )
        : $.model.jobs
      const tr = $.evolve({
        jobs: nextJobs,
        jobStoppingId: $.model.jobStoppingId === id ? null : $.model.jobStoppingId
      })
      return ok && $.model.rightPaneMode === "jobs" && $.model.activeJobId === id
        ? tr.run(fetchBareJobDetailCmd.make({ jobId: id }))
        : tr
    },

    JobPollTick: ($, { jobId }) => {
      if ($.model.rightPaneMode !== "jobs" || $.model.activeJobId !== jobId) return $.model
      const current = $.model.jobs.find((j) => j.id === jobId)
      if (!current || current.status !== "running") return $.model
      return $.run(fetchBareJobDetailCmd.make({ jobId }))
    },

    // Electron-only Psionic Local Models update handlers
    LocalModelSnapshotReceived: ($, { snapshot }) => {
      const activeVar = snapshot.variants.find((v) => v.id === snapshot.activeVariantId) ?? null
      return $.evolve({
        localModel: snapshot,
        availableModels: syncAvailableModelsWithLocalSnapshot(
          $.model.availableModels,
          snapshot,
          $.model.ergoStatus,
          $.model.subqStatus,
          $.model.fireworksStatus
        ),
        ...(activeVar?.installed ? { localModelHighlight: false } : {})
      })
    },

    LocalModelActionSettled: ($, { clearHfDraft, error, snapshot }) => {
      const nextLm = snapshot ?? $.model.localModel
      const activeVar = nextLm
        ? nextLm.variants.find((v) => v.id === nextLm.activeVariantId) ?? null
        : null
      return $.evolve({
        localModelActionBusy: false,
        ...(snapshot !== null
          ? {
              localModel: snapshot,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                $.model.availableModels,
                snapshot,
                $.model.ergoStatus,
                $.model.subqStatus,
                $.model.fireworksStatus
              )
            }
          : {}),
        localModelError: error,
        ...(activeVar?.installed ? { localModelHighlight: false } : {}),
        ...(clearHfDraft ? { localModelHfTokenDraft: "" } : {})
      })
    },

    LocalModelSelectedVariant: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSelectVariant",
          paramsJson: JSON.stringify({ variantId })
        })
      ),

    LocalModelClickedDownload: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartDownload",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {}),
            includeDspark: $.model.localModel?.dspark.enabled ?? true
          })
        })
      ),

    LocalModelClickedPause: ($) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelPauseDownload",
          paramsJson: ""
        })
      ),

    LocalModelClickedResume: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartDownload",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {})
          })
        })
      ),

    LocalModelClickedCancel: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelCancelDownload",
          paramsJson: ""
        })
      ),

    LocalModelClickedVerify: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelVerify",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {})
          })
        })
      ),

    LocalModelClickedDelete: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDelete",
          paramsJson: JSON.stringify({ variantId })
        })
      ),

    LocalModelClickedImportGguf: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelImportGguf",
          paramsJson: ""
        })
      ),

    LocalModelClickedServerStart: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelServerStart",
          paramsJson: ""
        })
      ),

    LocalModelClickedServerStop: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelServerStop",
          paramsJson: ""
        })
      ),

    LocalModelClickedServerRestart: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelServerRestart",
          paramsJson: ""
        })
      ),

    LocalModelClickedRevealDir: ($) =>
      $.run(
        runLocalModelActionCmd.make({
          method: "localModelRevealDir",
          paramsJson: ""
        })
      ),

    LocalModelClickedOpenLog: ($) =>
      $.run(
        runLocalModelActionCmd.make({
          method: "localModelOpenLog",
          paramsJson: ""
        })
      ),

    LocalModelToggledAdvanced: ($) =>
      $.evolve({ localModelAdvancedOpen: !$.model.localModelAdvancedOpen }),

    LocalModelSelectedContext: ($, { value }) => {
      const parsed = Number.parseInt(value, 10)
      const tokens = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
      return $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelContextTokens: tokens })
        })
      )
    },

    LocalModelSelectedReasoningEffort: ($, { value }) => {
      const effort = value === "low" || value === "high" ? value : "medium"
      return $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelReasoningEffort: effort })
        })
      )
    },

    LocalModelToggledPrewarm: ($, { enabled }) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelPrewarm: enabled })
        })
      ),

    LocalModelToggledDspark: ($, { enabled }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelToggleDspark",
          paramsJson: JSON.stringify({ enabled, autoDownload: true })
        })
      ),

    LocalModelClickedInstallDspark: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDownloadDspark",
          paramsJson: ""
        })
      ),

    LocalModelClickedRemoveDspark: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDeleteDspark",
          paramsJson: ""
        })
      ),

    LocalModelHfTokenDraftChanged: ($, { value }) =>
      $.evolve({ localModelHfTokenDraft: value }),

    LocalModelClickedSaveHfToken: ($) => {
      const token = $.model.localModelHfTokenDraft.trim()
      if (token.length === 0) return $.model
      return $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetHfToken",
          paramsJson: JSON.stringify({ token }),
          clearHfDraft: true
        })
      )
    },

    LocalModelClickedClearHfToken: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelClearHfToken",
          paramsJson: "",
          clearHfDraft: true
        })
      ),

    LocalModelDismissedError: ($) => $.evolve({ localModelError: null }),

    // Unified right split pane update handlers
    SwitchedRightPaneMode: ($, { mode }) => {
      if (mode === "jobs") {
        const target =
          ($.model.activeJobId !== null
            ? $.model.jobs.find((j) => j.id === $.model.activeJobId)
            : undefined) ??
          $.model.jobs.find((j) => j.status === "running") ??
          $.model.jobs[0]
        if (!target) return $.model
        return $.evolve({
          activeView: "chat" as const,
          settingsOpen: false,
          activeJobId: target.id,
          rightPaneMode: "jobs" as const,
          jobLoadingId: target.id
        }).run(fetchBareJobDetailCmd.make({ jobId: target.id }))
      }
      const target =
        ($.model.activeSubagentId !== null
          ? $.model.subagents.find((s) => s.id === $.model.activeSubagentId)
          : undefined) ??
        $.model.subagents.find((s) => s.status === "running") ??
        $.model.subagents[$.model.subagents.length - 1]
      if (!target) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeSubagentId: target.id,
        rightPaneMode: "subagent" as const,
        subagentDraft: ""
      }).run(fetchBareSubagentDetailCmd.make({ subagentId: target.id }))
    },

    ToggledRightPaneExpanded: ($) =>
      $.evolve({ rightPaneExpanded: !$.model.rightPaneExpanded }),

    RightPaneResized: ($, { widthPx }) => {
      const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
      const clamped = clampRightPaneWidthPx(widthPx, viewportW)
      return $.evolve({
        rightPaneWidthPx: clamped,
        ...($.model.rightPaneExpanded ? { rightPaneExpanded: false } : {})
      })
    }
  },
  view: (h, model) => {
    latestBareVoiceModel = model
    if (model.authState === "checking") {
      return h.main
        .class("lw-page")
        .attrs({ "data-testid": "bare-auth-checking" })
        .children(LoadingIndicator(h, { size: 18 }))
    }

    if (!isBareInteractiveAuth(model.authState)) {
      return renderLoginGate(h, model)
    }

    const isLocalOnly = model.authState === "local_only"
    const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
    const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
    const activeModelIsSubq = isSubqModel(model.selectedModel)
    const activeModelIsFireworks = isFireworksModel(model.selectedModel)
    const activeModelIsPsionic = activeModelIsLocal || activeModelIsErgo
    const activeModelBypassesCloudCredits =
      activeModelIsPsionic || activeModelIsSubq || activeModelIsFireworks
    const shouldShowClaimGate =
      !isLocalOnly &&
      (model.creditsClaimModalOpen ||
        (!activeModelBypassesCloudCredits &&
          model.credits.loaded &&
          !model.credits.starterClaimed &&
          !model.credits.starterCapReached &&
          model.credits.balanceUsdMicros <= 0 &&
          !model.creditsClaimDismissed))
    if (shouldShowClaimGate) {
      return renderClaimCreditsGate(h, model)
    }

    const ideBridgeAvailable = hasElectronIdeBridge()
    const accountLabel = isLocalOnly
      ? "Local Mode"
      : model.authLabel.trim() || model.authEmail.trim() || "Account"
    const accountEmail = isLocalOnly
      ? activeModelIsSubq
        ? "SubQ Savant · 4M Context (BYOK)"
        : activeModelIsFireworks
          ? "Fireworks AI · DeepSeek V4.1 Flash Ultra-fast"
          : activeModelIsErgo
            ? "Psionic · Amazon Ergo 1.1T ($0.00)"
            : "Offline · Inkling 2 Mini ($0.00)"
      : model.authEmail.trim() || null
    const accountInitials = isLocalOnly ? "LO" : getBareAccountInitials(accountLabel)
    const sidebarCreditsBadge =
      activeModelIsSubq
        ? "BYOK (SubQ)"
        : activeModelIsFireworks
          ? "BYOK (Fireworks)"
          : activeModelIsErgo
            ? "$0.00 (Ergo)"
            : activeModelIsLocal || isLocalOnly
              ? "$0.00 (Local)"
              : model.credits.loaded
                ? formatUsdCredits(model.credits.balanceUsdMicros)
                : null

    const hasMessages = model.messages.length > 0
    const isLoadingConv = model.loadingConversationId.length > 0
    const localActiveVariant =
      model.localModel !== null
        ? (model.localModel.variants.find((v) => v.id === model.localModel?.activeVariantId) ??
            model.localModel.variants[0] ??
            null)
        : null
    const showLocalOnlyHomeWidget =
      isElectronLocalModelHost() &&
      isLocalOnly &&
      activeModelIsLocal &&
      !hasMessages &&
      !isLoadingConv &&
      !Boolean(localActiveVariant?.installed)
    const isBusy = model.submitting || model.streaming
    const localCloudBlocked = isLocalOnly && !activeModelBypassesCloudCredits
    const canSubmit =
      !isBusy &&
      !isLoadingConv &&
      !model.processingImages &&
      !localCloudBlocked &&
      (model.draft.trim().length > 0 || (!activeModelIsPsionic && model.attachments.length > 0))
    const atAttachmentLimit = model.attachments.length >= MAX_IMAGE_ATTACHMENTS
    const attachDisabled =
      activeModelIsLocal || isBusy || isLoadingConv || model.processingImages || atAttachmentLimit

    const runningSubagents = model.subagents.filter((s) => s.status === "running").length
    const hasSubagents = model.subagents.length > 0
    const runningJobs = model.jobs.filter((j) => j.status === "running").length
    const hasJobs = model.jobs.length > 0

    return h.div
      .class("oa-bare-workspace")
      .attrs({ "data-sidebar-open": model.sidebarOpen ? "true" : "false" })
      .children(
        h.header
          .class("oa-bare-header")
          .attrs({
            "data-slot": "bare-header",
            "data-testid": "bare-header",
            "data-sidebar-open": model.sidebarOpen ? "true" : "false"
          })
          .children(
            h.div.class("oa-bare-header-left").children(
              SidebarIconButton(h, {
                icon: "panel-left",
                label: model.sidebarOpen ? "Hide sidebar" : "Show sidebar",
                title: model.sidebarOpen ? "Hide sidebar (⌘B)" : "Show sidebar (⌘B)",
                className: "oa-bare-sidebar-toggle",
                testId: "bare-sidebar-toggle",
                onClick: BareMsg.ToggledSidebar()
              }),
              SidebarIconButton(h, {
                icon: "mic",
                label:
                  model.activeView === "voice"
                    ? "Close Voice"
                    : `Voice (${model.voice.voiceName})`,
                title:
                  model.voice.status === "connected"
                    ? `Live Voice connected (${model.voice.voiceName} · ${model.voice.model})`
                    : `Start Live Voice with Sarah (${model.voice.voiceName} · ${model.voice.model})`,
                active:
                  model.activeView === "voice" ||
                  model.voice.status === "connected" ||
                  model.voice.status === "connecting",
                className:
                  model.voice.status === "connected"
                    ? "oa-bare-voice-toggle oa-bare-voice-toggle-live"
                    : "oa-bare-voice-toggle",
                testId: "bare-header-voice-btn",
                onClick: BareMsg.ToggledVoiceView()
              }),
              model.activeView === "project"
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    attrs: { "data-testid": "bare-project-back" },
                    onClick: BareMsg.TpOpenedProjects(),
                    children: [
                      Icon(h, { name: "arrow-left", size: 13 }),
                      h.span("Projects")
                    ]
                  })
                : model.activeView !== "chat"
                  ? Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      attrs: { "data-testid": "bare-settings-back" },
                      onClick:
                        model.activeView === "settings"
                          ? BareMsg.ClosedSettings()
                          : BareMsg.TpBackToChat(),
                      children: [
                        Icon(h, { name: "arrow-left", size: 13 }),
                        h.span("Back to chat")
                      ]
                    })
                  : null
            ),
            (model.activeView !== "voice" &&
              (model.voice.status === "connected" || model.voice.status === "connecting")) ||
            (model.activeView === "chat" && (hasJobs || hasSubagents))
              ? h.div.class("oa-bare-header-right").children(
                  model.voice.status === "connected" || model.voice.status === "connecting"
                    ? renderBareVoiceMiniPill(h, model.voice, {
                        onExpand: () =>
                          BareMsg.VoiceOpenTargetRequested({
                            view: "voice",
                            projectId: null,
                            conversationId: null
                          }),
                        onToggleMute: () => BareMsg.VoiceToggledMute(),
                        onDisconnect: () => BareMsg.VoiceDisconnectRequested()
                      })
                    : null,
                  model.activeView === "chat" && hasJobs
                    ? Button(h, {
                        key: "bare-header-jobs-btn",
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        pill: true,
                        selected:
                          model.rightPaneMode === "jobs" && model.activeJobId !== null,
                        className: "oa-subagents-header-pill oa-jobs-header-pill",
                        attrs: {
                          "data-active":
                            model.rightPaneMode === "jobs" && model.activeJobId !== null
                              ? "true"
                              : undefined,
                          "data-running": runningJobs > 0 ? "true" : undefined,
                          "data-testid": "bare-header-jobs-btn",
                          title: "Toggle background jobs output pane"
                        },
                        onClick: BareMsg.ToggledJobPane(),
                        children: [
                          runningJobs > 0
                            ? Icon(h, { name: "loader", size: 12, className: "oa-ai-spin" })
                            : Icon(h, { name: "terminal", size: 12 }),
                          h.span(
                            runningJobs > 0
                              ? `${runningJobs} ${runningJobs === 1 ? "job" : "jobs"} running`
                              : `${model.jobs.length} ${model.jobs.length === 1 ? "job" : "jobs"}`
                          )
                        ]
                      })
                    : null,
                  model.activeView === "chat" && hasSubagents
                    ? Button(h, {
                        key: "bare-header-subagents-btn",
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        pill: true,
                        selected:
                          model.rightPaneMode === "subagent" &&
                          model.activeSubagentId !== null,
                        className: "oa-subagents-header-pill",
                        attrs: {
                          "data-active":
                            model.rightPaneMode === "subagent" &&
                            model.activeSubagentId !== null
                              ? "true"
                              : undefined,
                          "data-running": runningSubagents > 0 ? "true" : undefined,
                          "data-testid": "bare-header-subagents-btn",
                          title: "Toggle subagents transcript pane"
                        },
                        onClick: BareMsg.ToggledSubagentPane(),
                        children: [
                          runningSubagents > 0
                            ? Icon(h, { name: "loader", size: 12, className: "oa-ai-spin" })
                            : Icon(h, { name: "bot", size: 12 }),
                          h.span(
                            runningSubagents > 0
                              ? `${runningSubagents} ${runningSubagents === 1 ? "subagent" : "subagents"} running`
                              : `${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"}`
                          )
                        ]
                      })
                    : null
                )
              : null
          ),
        h.div.class("oa-bare-body").children(
          model.sidebarOpen
            ? SidebarBackdrop(h, {
                testId: "bare-sidebar-backdrop",
                onClose: BareMsg.ClosedSidebar()
              })
            : null,
          model.sidebarOpen
            ? h.aside
                .key("bare-sidebar")
                .class("overflow-x-hidden")
                .attrs({
                  "data-slot": "sidebar",
                  "aria-label": "Chats",
                  "data-testid": "bare-sidebar"
                })
                .children(
                  h.div.attrs({ "data-slot": "sidebar-header" }).children(
                    h.div.attrs({ "data-slot": "sidebar-title-bar" }).children(
                      isLocalOnly
                        ? h.div
                            .class("min-w-0 flex-1 pr-1 flex items-center gap-1.5 text-xs font-medium text-primary")
                            .attrs({ "data-testid": "bare-sidebar-local-mode-badge" })
                            .children(
                              Icon(h, { name: "laptop", size: 13 }),
                              h.span.class("truncate").children("Local Mode")
                            )
                        : (() => {
                            const activeTeams = model.tp.teams.filter((t) => t.status !== "archived")
                            const teamSwitcherItems = [
                              { value: BARE_PERSONAL_TEAM_VALUE, label: "Personal" },
                              ...activeTeams.map((t) => ({ value: t.id, label: t.name }))
                            ]
                            return h.div.class("min-w-0 flex-1").children(
                              Select(h, {
                                key: "bare-team-switcher",
                                props: {
                                  value: model.tp.activeTeamId ?? BARE_PERSONAL_TEAM_VALUE,
                                  items: teamSwitcherItems,
                                  variant: "ghost",
                                  size: "xs",
                                  block: true,
                                  ariaLabel: "Workspace context",
                                  testId: "bare-team-switcher"
                                },
                                onEmit: {
                                  Picked: ({ value }) => BareMsg.TpPickedTeamContext({ value })
                                }
                              })
                            )
                          })()
                    ),
                  h.ul
                    .attrs({ "data-slot": "sidebar-menu", "data-density": "primary" })
                    .children(
                      SidebarPrimaryAction(h, {
                        icon: "square-pen",
                        label: "New chat",
                        shortcut: "⌃N",
                        active: model.activeView === "chat" && model.conversationId.length === 0,
                        testId: "bare-new-chat",
                        onClick: BareMsg.StartedNewConversation()
                      }),
                      !isLocalOnly
                        ? (() => {
                            const activeProjectsCount = model.tp.projects.filter(
                              (p) => !p.archived
                            ).length
                            return SidebarPrimaryAction(h, {
                              icon: "briefcase",
                              label: "Projects",
                              active:
                                model.activeView === "projects" || model.activeView === "project",
                              trailing:
                                activeProjectsCount > 0
                                  ? h.span
                                      .class("oa-text-12 font-mono text-tertiary")
                                      .children(String(activeProjectsCount))
                                  : undefined,
                              testId: "bare-sidebar-projects-btn",
                              onClick: BareMsg.TpOpenedProjects()
                            })
                          })()
                        : null
                    )
                ),
                h.div.attrs({ "data-slot": "sidebar-content-wrapper" }).children(
                  h.div.attrs({ "data-slot": "sidebar-fade-top", "aria-hidden": "true" }),
                  h.div.attrs({ "data-slot": "sidebar-content" }).children(
                    (() => {
                      const activeProjects = model.tp.projects
                        .filter((p) => !p.archived)
                        .slice()
                        .sort((a, b) => {
                          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
                          return b.updatedAtMs - a.updatedAtMs
                        })
                      if (activeProjects.length === 0) return null
                      return SidebarGroup(h, {
                        key: "group-bare-projects",
                        label: "Projects",
                        count: activeProjects.length,
                        collapsed: model.tp.projectsCollapsed,
                        onToggle: BareMsg.TpToggledProjectsGroup(),
                        actions: [
                          SidebarIconButton(h, {
                            icon: "plus",
                            size: "xs",
                            label: "New project",
                            title: "New project",
                            testId: "bare-sidebar-new-project-btn",
                            onClick: BareMsg.TpStartedNewProject()
                          })
                        ],
                        children: activeProjects.map((project) =>
                          SidebarSessionRow(h, {
                            key: `bare-proj-${project.id}`,
                            title: project.name,
                            meta:
                              project.repos.length > 0
                                ? `${project.repos.length} repo${project.repos.length === 1 ? "" : "s"}`
                                : project.visibility,
                            active:
                              model.activeView === "project" &&
                              model.tp.activeProjectId === project.id,
                            state: "idle",
                            testId: `bare-sidebar-project-${project.id}`,
                            onSelect: BareMsg.TpOpenedProject({ projectId: project.id })
                          })
                        )
                      })
                    })(),
                    model.conversationsLoading && model.conversations.length === 0
                      ? h.div
                          .attrs({ "data-testid": "bare-sidebar-loading" })
                          .class("flex items-center justify-center gap-2 py-6 text-xs text-tertiary")
                          .children(
                            LoadingIndicator(h, { size: 14, label: "Loading chats" }),
                            h.span("Loading chats…")
                          )
                      : model.conversations.length === 0
                        ? h.div.class("px-1 py-4").children(
                            EmptyMessage(h, {
                              icon: "inbox",
                              title: "No chats yet",
                              description: "Send a message to start a chat."
                            })
                          )
                        : (() => {
                            const recentPart = partitionRecentChats(model.conversations, {
                              nowMs: Date.now(),
                              olderRevealed: model.olderConversationsRevealed,
                              activeId: model.conversationId
                            })
                            return SidebarGroup(h, {
                              key: "group-recent",
                              label: "Recent",
                              count: recentPart.visible.length,
                              collapsed: model.recentCollapsed,
                              onToggle: BareMsg.ToggledRecentGroup(),
                              children: [
                                ...(recentPart.visible.length === 0 && recentPart.remainingOlder > 0
                                  ? [
                                      h.div
                                        .key("bare-recent-empty-12h")
                                        .class("px-2.5 py-2 text-xs text-tertiary")
                                        .children("No chats in the last 12 hours")
                                    ]
                                  : recentPart.visible.map((conv) =>
                                      SidebarSessionRow(h, {
                                        key: conv.id,
                                        title: formatBareConversationTitle(conv),
                                        meta: formatBareConversationMeta(conv),
                                        active: conv.id === model.conversationId,
                                        state:
                                          (conv.id === model.conversationId && isBusy) ||
                                          Boolean(
                                            model.backgroundThreads[conv.id]?.streaming ||
                                              model.backgroundThreads[conv.id]?.submitting
                                          ) ||
                                          model.jobs.some(
                                            (j) =>
                                              j.status === "running" && j.conversationId === conv.id
                                          )
                                            ? "running"
                                            : "idle",
                                        testId: `bare-sidebar-conv-${conv.id}`,
                                        onSelect: BareMsg.SelectedConversation({ id: conv.id })
                                      })
                                    )),
                                ...(recentPart.remainingOlder > 0
                                  ? [
                                      h.div
                                        .key("bare-load-more-older")
                                        .class("px-1 pt-1.5 pb-1")
                                        .children(
                                          Button(h, {
                                            color: "secondary",
                                            variant: "ghost",
                                            size: "xs",
                                            block: true,
                                            className:
                                              "!justify-start text-tertiary hover:text-primary",
                                            attrs: { "data-testid": "bare-load-more-btn" },
                                            onClick: BareMsg.ClickedLoadMoreConversations(),
                                            children:
                                              recentPart.remainingOlder > recentPart.nextLoadCount
                                                ? `Load ${recentPart.nextLoadCount} more (${recentPart.remainingOlder} older)`
                                                : `Load ${recentPart.remainingOlder} older`
                                          })
                                        )
                                    ]
                                  : [])
                              ]
                            })
                          })()
                  ),
                  h.div.attrs({ "data-slot": "sidebar-fade-bottom", "aria-hidden": "true" })
                ),
                (() => {
                  const upd = model.updateState
                  if (
                    upd === null ||
                    upd.status === "idle" ||
                    upd.status === "checking" ||
                    upd.status === "up_to_date"
                  ) {
                    return null
                  }
                  const targetLabel =
                    upd.channel === "dev" && upd.latestCommit.length > 0
                      ? upd.latestCommit.slice(0, 7)
                      : upd.latestVersion
                  const heading =
                    upd.status === "updating"
                      ? upd.detail || "Updating…"
                      : upd.status === "ready"
                        ? upd.detail || "Update ready"
                        : upd.status === "error"
                          ? "Update failed"
                          : targetLabel.length > 0
                            ? `Update available (${targetLabel})`
                            : "Update available"
                  const subtext =
                    upd.status === "error"
                      ? upd.detail
                      : upd.status === "available"
                        ? upd.summary
                        : ""
                  const actionLabel =
                    upd.status === "error"
                      ? "Retry"
                      : upd.autoApplyMode === "external_store"
                        ? "Open TestFlight"
                        : upd.autoApplyMode === "reload"
                          ? "Reload"
                          : "Update & Restart"
                  return h.div
                    .attrs({
                      "data-slot": "sidebar-footer",
                      "data-testid": "bare-update-banner",
                      "data-update-status": upd.status
                    })
                    .children(
                      h.div
                        .class(
                          "flex flex-col gap-1.5 rounded-lg border border-subtle bg-surface-elevated px-2.5 py-2 text-xs"
                        )
                        .children(
                          h.div.class("flex items-center gap-1.5 text-primary font-medium").children(
                            upd.status === "updating"
                              ? LoadingIndicator(h, { size: 12, label: "Updating" })
                              : Icon(h, {
                                  name: upd.status === "error" ? "alert-circle" : "download",
                                  size: 13
                                }),
                            h.span.class("truncate").children(heading)
                          ),
                          subtext.length > 0
                            ? h.div
                                .class("truncate text-tertiary")
                                .attrs({ title: subtext })
                                .children(subtext)
                            : null,
                          upd.status === "available" && upd.canAutoApply
                            ? Button(h, {
                                size: "xs",
                                variant: "soft",
                                color: "primary",
                                block: true,
                                attrs: { "data-testid": "bare-update-apply" },
                                onClick: BareMsg.RequestedApplyUpdate() as BareMsg,
                                children: actionLabel
                              })
                            : upd.status === "error"
                              ? Button(h, {
                                  size: "xs",
                                  variant: "soft",
                                  color: "primary",
                                  block: true,
                                  attrs: { "data-testid": "bare-update-retry" },
                                  onClick: (upd.canAutoApply
                                    ? BareMsg.RequestedApplyUpdate()
                                    : BareMsg.RequestedCheckForUpdate()) as BareMsg,
                                  children: actionLabel
                                })
                              : null
                        )
                    )
                })(),
                h.div
                  .attrs({
                    "data-slot": "sidebar-footer",
                    "data-testid": "bare-sidebar-account"
                  })
                  .children(
                    activeModelIsLocal || isLocalOnly
                      ? h.div
                          .attrs({
                            "data-slot": "sidebar-credits",
                            "data-testid": "bare-sidebar-credits"
                          })
                          .class("flex items-center justify-between gap-2 pb-1")
                          .children(
                            h.div
                              .class(
                                "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5 text-xs"
                              )
                              .children(
                                h.span.class("text-tertiary").children("Inference"),
                                h.span
                                  .class("font-mono font-medium text-primary tabular-nums")
                                  .attrs({ "data-testid": "bare-sidebar-credits-amount" })
                                  .children("$0.00 (Local)")
                              )
                          )
                      : model.credits.loaded
                        ? h.div
                            .attrs({
                              "data-slot": "sidebar-credits",
                              "data-testid": "bare-sidebar-credits"
                            })
                            .class("flex items-center justify-between gap-2 pb-1")
                            .children(
                              model.credits.balanceUsdMicros > 0
                                ? h.div
                                    .class("flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5 text-xs")
                                    .children(
                                      h.span.class("text-tertiary").children("Credits"),
                                      h.span
                                        .class("font-mono font-medium text-primary tabular-nums")
                                        .attrs({ "data-testid": "bare-sidebar-credits-amount" })
                                        .children(formatUsdCredits(model.credits.balanceUsdMicros))
                                    )
                                : !model.credits.starterClaimed && !model.credits.starterCapReached
                                  ? Button(h, {
                                      size: "xs",
                                      variant: "solid",
                                      color: "primary",
                                      block: true,
                                      attrs: { "data-testid": "bare-sidebar-claim-btn" },
                                      onClick: BareMsg.CreditsClickedOpenClaim() as BareMsg,
                                      children: `Claim $${STARTER_CREDIT_DOLLARS} of credits`
                                    })
                                  : h.div
                                      .class("flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5 text-xs")
                                      .children(
                                        h.span.class("text-tertiary").children("Credits"),
                                        h.span
                                          .class("font-mono text-secondary tabular-nums")
                                          .attrs({ "data-testid": "bare-sidebar-credits-amount" })
                                          .children("$0.00")
                                      )
                            )
                        : null,
                    SidebarAccountMenu(h, {
                      key: "bare-sidebar-account-menu",
                      props: {
                        userLabel: accountLabel,
                        userEmail: accountEmail,
                        initials: accountInitials,
                        creditsBadge: sidebarCreditsBadge,
                        appVersion:
                          model.appVersion ??
                          (model.updateState !== null
                            ? formatAppVersionLabel({
                                version: model.updateState.currentVersion,
                                channel: model.updateState.channel,
                                commit: model.updateState.currentCommit
                              })
                            : null) ??
                          readNativeInitVersionLabel() ??
                          readBakedBuildVersionLabel(),
                        showSettings: true,
                        showCredits: !isLocalOnly && model.credits.loaded,
                        showEnvironments: false,
                        showTeams: !isLocalOnly,
                        authAction: isLocalOnly ? "sign-in" : "sign-out",
                        testId: "bare-account-menu-trigger"
                      },
                      onEmit: {
                        Picked: ({ action }) => {
                          if (action === "sign-out") return BareMsg.RequestedLogout()
                          if (action === "sign-in") return BareMsg.RequestedSignInFromLocalOnly()
                          if (action === "credits") return BareMsg.CreditsClickedOpenClaim()
                          if (action === "settings") return BareMsg.RequestedOpenSettings()
                          if (action === "teams") return BareMsg.TpOpenedTeams()
                          return undefined
                        }
                      }
                    })
                  )
              )
          : null,
        h.div.class("oa-bare-main").children(
          model.activeView === "settings"
            ? renderBareSettingsPane(h, model, {
                accountLabel,
                accountEmail,
                accountInitials
              })
            : model.activeView === "teams"
              ? renderBareTeamsPane(h, model.tp, {
                  onRefresh: () => BareMsg.TpRefreshedAll(),
                  onSelectTab: (tab) => BareMsg.TpTeamsTabSelected({ tab }),
                  onSelectActiveTeam: (teamId) =>
                    BareMsg.TpPickedTeamContext({
                      value: teamId ?? BARE_PERSONAL_TEAM_VALUE
                    }),
                  onInspectTeam: (teamId) => BareMsg.TpInspectedTeam({ teamId }),
                  onStartCreateTeam: () => BareMsg.TpStartedCreateTeam(),
                  onStartEditTeam: (teamId) => BareMsg.TpStartedEditTeam({ teamId }),
                  onCancelTeamForm: () => BareMsg.TpCancelledTeamForm(),
                  onChangeTeamName: (value) =>
                    BareMsg.TpTeamDraftChanged({ field: "name", value }),
                  onChangeTeamDescription: (value) =>
                    BareMsg.TpTeamDraftChanged({ field: "description", value }),
                  onChangeTeamPlan: (value) =>
                    BareMsg.TpTeamDraftChanged({ field: "plan", value }),
                  onSubmitTeamForm: () => BareMsg.TpSubmittedTeamForm(),
                  onArchiveTeam: (teamId) => BareMsg.TpArchivedTeam({ teamId }),
                  onChangeInviteEmail: (value) =>
                    BareMsg.TpInviteFieldChanged({ field: "email", value }),
                  onChangeInviteRole: (value) =>
                    BareMsg.TpInviteFieldChanged({ field: "role", value }),
                  onSendInvite: () => BareMsg.TpSentTeamInvite(),
                  onChangeMemberRole: (memberAccountId, role) =>
                    BareMsg.TpChangedMemberRole({ memberAccountId, role }),
                  onRemoveMember: (memberAccountId) =>
                    BareMsg.TpRemovedMember({ memberAccountId }),
                  onAcceptInvite: (inviteId) => BareMsg.TpAcceptedInvite({ inviteId }),
                  onRevokeInvite: (inviteId) => BareMsg.TpRevokedInvite({ inviteId })
                })
              : model.activeView === "projects"
                ? renderBareProjectsPane(h, model.tp, {
                    onRefresh: () => BareMsg.TpRefreshedAll(),
                    onOpenTeams: () => BareMsg.TpOpenedTeams(),
                    onSearchChange: (value) => BareMsg.TpProjectSearchChanged({ value }),
                    onToggleShowArchived: (checked) =>
                      BareMsg.TpToggledShowArchived({ checked }),
                    onOpenProject: (projectId) => BareMsg.TpOpenedProject({ projectId }),
                    onStartNewProject: () => BareMsg.TpStartedNewProject(),
                    onStartEditProject: (projectId) =>
                      BareMsg.TpStartedEditProject({ projectId }),
                    onCancelProjectForm: () => BareMsg.TpCancelledProjectForm(),
                    onChangeName: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "name", value }),
                    onChangeGoal: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "goal", value }),
                    onChangeDescription: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "description", value }),
                    onChangeInstructions: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "instructions", value }),
                    onChangeRepoInput: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "repoInput", value }),
                    onAddRepo: () => BareMsg.TpProjectRepoAdded({}),
                    onQuickAddRepo: (slug) => BareMsg.TpProjectRepoAdded({ slug }),
                    onRemoveRepo: (slug) => BareMsg.TpProjectRepoRemoved({ slug }),
                    onChangeVisibility: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "visibility", value }),
                    onTogglePinned: (checked) =>
                      BareMsg.TpProjectPinnedToggled({ checked }),
                    onSaveProject: () => BareMsg.TpSavedProject(),
                    onToggleArchiveProject: (projectId, archived) =>
                      BareMsg.TpToggledArchiveProject({ projectId, archived }),
                    onDeleteProject: (projectId) => BareMsg.TpDeletedProject({ projectId })
                  })
                : model.activeView === "project"
                  ? renderBareProjectWorkspacePane(h, model.tp, {
                      onBackToProjects: () => BareMsg.TpOpenedProjects(),
                      onRefreshWorkspace: () => BareMsg.TpRefreshedProjectWorkspace(),
                      onSelectTab: (tab) => BareMsg.TpWorkspaceTabSelected({ tab }),
                      onOpenConversation: (conversationId) =>
                        BareMsg.SelectedConversation({ id: conversationId }),
                      onChangeCoordinatorDraft: (value) =>
                        BareMsg.TpCoordinatorDraftChanged({ value }),
                      onSendCoordinatorMessage: () => BareMsg.TpSentCoordinatorMessage(),
                      onChangeThreadTitle: (value) =>
                        BareMsg.TpThreadDraftChanged({ field: "title", value }),
                      onChangeThreadPrompt: (value) =>
                        BareMsg.TpThreadDraftChanged({ field: "prompt", value }),
                      onSpawnThread: () => BareMsg.TpSpawnedProjectThread(),
                      onChangeName: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "name", value }),
                      onChangeGoal: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "goal", value }),
                      onChangeDescription: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "description", value }),
                      onChangeInstructions: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "instructions", value }),
                      onChangeRepoInput: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "repoInput", value }),
                      onAddRepo: () => BareMsg.TpProjectRepoAdded({}),
                      onQuickAddRepo: (slug) => BareMsg.TpProjectRepoAdded({ slug }),
                      onRemoveRepo: (slug) => BareMsg.TpProjectRepoRemoved({ slug }),
                      onChangeVisibility: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "visibility", value }),
                      onTogglePinned: (checked) =>
                        BareMsg.TpProjectPinnedToggled({ checked }),
                      onSaveProject: () => BareMsg.TpSavedProject(),
                      onCancelProjectForm: () => BareMsg.TpCancelledProjectForm(),
                      onToggleArchiveProject: (projectId, archived) =>
                        BareMsg.TpToggledArchiveProject({ projectId, archived }),
                      onDeleteProject: (projectId) => BareMsg.TpDeletedProject({ projectId })
                    })
                  : model.activeView === "voice"
                    ? renderBareVoiceScreen(h, model.voice, {
                        onConnect: () => BareMsg.VoiceConnectRequested(),
                        onDisconnect: () => BareMsg.VoiceDisconnectRequested(),
                        onToggleMute: () => BareMsg.VoiceToggledMute(),
                        onInterrupt: () => BareMsg.VoiceInterrupted(),
                        onSelectVoice: (voiceName) =>
                          BareMsg.VoicePresetSelected({ voiceName }),
                        onSelectThinkingLevel: (thinkingLevel) =>
                          BareMsg.VoiceThinkingLevelSelected({ thinkingLevel }),
                        onChangePromptDraft: (value) =>
                          BareMsg.VoicePromptDraftChanged({ value }),
                        onSendPrompt: () => BareMsg.VoicePromptSent(),
                        onQuickPrompt: (text) => BareMsg.VoiceQuickPromptSent({ text }),
                        onToggleKeyPanel: () => BareMsg.VoiceKeyPanelToggled(),
                        onChangeApiKeyDraft: (value) =>
                          BareMsg.VoiceApiKeyDraftChanged({ value }),
                        onSaveApiKey: () => BareMsg.VoiceApiKeySaveRequested(),
                        onClearApiKey: () => BareMsg.VoiceApiKeyClearRequested(),
                        onOpenActionTarget: ({ conversationId, projectId, view }) =>
                          BareMsg.VoiceOpenTargetRequested({ view, projectId, conversationId }),
                        onOpenSavedConversation: (conversationId) =>
                          BareMsg.VoiceOpenTargetRequested({
                            view: "conversation",
                            projectId: null,
                            conversationId
                          })
                      })
                    : (() => {
                      const activeSubagent =
                        model.activeSubagentId !== null
                          ? (model.subagents.find((s) => s.id === model.activeSubagentId) ?? null)
                          : null
                      const activeJob =
                        model.activeJobId !== null
                          ? (model.jobs.find((j) => j.id === model.activeJobId) ?? null)
                          : null
                      const effectiveRightPaneMode: "closed" | "subagent" | "jobs" =
                        model.rightPaneMode === "jobs" && activeJob !== null
                          ? "jobs"
                          : model.rightPaneMode === "subagent" && activeSubagent !== null
                            ? "subagent"
                            : "closed"
                      return h.div
                        .class("oa-bare-content-split")
                        .attrs({
                          "data-right-pane-mode": effectiveRightPaneMode,
                          "data-subagent-pane-open":
                            effectiveRightPaneMode === "subagent" ? "true" : "false",
                          "data-job-pane-open":
                            effectiveRightPaneMode === "jobs" ? "true" : "false"
                        })
                        .children(
                          h.main
                            .key("bare-shell")
                            .class("oa-bare-shell")
                            .attrs({ "data-has-messages": hasMessages ? "true" : "false" })
                            .children(
              isLoadingConv && !hasMessages
                ? h.div
                    .key("bare-conv-loading")
                    .class("oa-bare-conv-loading")
                    .attrs({ "data-testid": "bare-conv-loading" })
                    .children(LoadingIndicator(h, { size: 16, label: "Loading chat" }))
                : hasMessages
                  ? h.div
                      .key("bare-thread")
                      .class("oa-bare-thread")
                      .attrs({ "data-testid": "bare-thread" })
                      .children(
                        h.div.class("oa-bare-thread-inner").children(
                          ...model.messages.map((msg) => {
                            if (msg.role === "user") {
                              const attachments = msg.attachments ?? []
                              const trimmedText = msg.text.trim()
                              const hideSyntheticCaption =
                                attachments.length > 0 &&
                                trimmedText === defaultImagePrompt(attachments.length)
                              const displayText = hideSyntheticCaption ? "" : msg.text
                              return h.div
                                .key(msg.id)
                                .class("oa-bare-msg")
                                .attrs({ "data-role": "user", "data-testid": "bare-user-msg" })
                                .children(
                                  h.div.class("oa-bare-user-bubble").children(
                                    attachments.length > 0
                                      ? MessageAttachmentGallery(h, {
                                          key: `att-${msg.id}`,
                                          props: { attachments: [...attachments] }
                                        })
                                      : null,
                                    displayText.trim().length > 0
                                      ? h.div.class("oa-bare-user-bubble-text").children(displayText)
                                      : null
                                  )
                                )
                            }
                            const hasActivity = msg.activity.length > 0
                            const hasReply = msg.text.length > 0
                            const hasRunningTool = msg.activity.some(
                              (item) =>
                                item.running === true &&
                                (item.kind === "command" || item.kind === "view")
                            )
                            const hasRunningThought = msg.activity.some(
                              (item) => item.running === true && item.kind === "thought"
                            )
                            const workingLabel = hasReply
                              ? "Responding…"
                              : hasRunningTool
                                ? "Working…"
                                : hasRunningThought
                                  ? "Thinking…"
                                  : "Working…"

                            return h.div
                              .key(msg.id)
                              .class("oa-bare-msg")
                              .attrs({
                                "data-role": "assistant",
                                "data-testid": "bare-assistant-msg"
                              })
                              .children(
                                h.div.class("oa-bare-assistant").children(
                                  hasActivity
                                    ? ActivityGroup(h, {
                                        key: `act-${msg.id}`,
                                        props: {
                                          items: [...msg.activity],
                                          streaming: msg.streaming,
                                          openableSubagents: true,
                                          ...(msg.durationMs !== null
                                            ? { durationMs: msg.durationMs }
                                            : {})
                                        },
                                        onEmit: {
                                          SelectedSubagent: ({ id }) =>
                                            BareMsg.OpenedSubagent({ id }),
                                          StopSubagent: ({ id }) =>
                                            BareMsg.RequestedStopSubagent({ id })
                                        }
                                      })
                                    : null,
                                  hasReply
                                    ? h.div
                                        .key(`reply-${msg.id}`)
                                        .attrs({ "data-testid": "bare-reply" })
                                        .children(
                                          MarkdownView(h, {
                                            content: msg.text,
                                            className: "oa-bare-reply",
                                            streaming: msg.fadeActive
                                          })
                                        )
                                    : null,
                                  msg.errorText.length > 0
                                    ? h.div
                                        .key(`err-${msg.id}`)
                                        .class("oa-bare-error")
                                        .attrs({ "data-testid": "bare-error" })
                                        .children(msg.errorText)
                                    : null,
                                  msg.streaming
                                    ? WorkingRow(h, {
                                        label: workingLabel
                                      })
                                    : (() => {
                                        const metricsText = formatBareMessageMetricsText(msg)
                                        const metricsTooltip = formatBareMessageMetricsTooltip(msg)
                                        const showFooter =
                                          hasReply || metricsText !== undefined
                                        if (!showFooter) return null
                                        return h.div
                                          .key(`footer-${msg.id}`)
                                          .class("oa-bare-msg-footer")
                                          .attrs({ "data-testid": "bare-msg-footer" })
                                          .children(
                                            hasReply
                                              ? MessageCopyAction(h, {
                                                  key: `copy-${msg.id}`,
                                                  text: msg.text,
                                                  ariaLabel: "Copy response"
                                                })
                                              : null,
                                            metricsText !== undefined
                                              ? h.span
                                                  .class("oa-bare-msg-metrics")
                                                  .attrs({
                                                    "data-testid": "bare-msg-metrics",
                                                    ...(metricsTooltip !== undefined
                                                      ? { title: metricsTooltip }
                                                      : {})
                                                  })
                                                  .children(metricsText)
                                              : null
                                          )
                                      })()
                                )
                              )
                          })
                        )
                      )
                  : showLocalOnlyHomeWidget
                    ? renderLocalOnlyHomeWidget(h, model)
                    : null,
              h.div.key("bare-composer").class("oa-bare-composer-wrap").children(
                h.div.class("oa-bare-composer-col").children(
                  renderBackgroundJobsLiveStrip(h, model),
                  renderSubagentsLiveStrip(h, model),
                  (() => {
                    if (localCloudBlocked) {
                      const selectedCloudName =
                        model.availableModels.find((m) => m.id === model.selectedModel)?.name ??
                        model.selectedModel
                      return h.div
                        .key("bare-local-cloud-auth-banner")
                        .class("oa-bare-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-cloud-auth-banner"
                        })
                        .children(
                          h.div.class("oa-bare-local-composer-banner-copy").children(
                            h.div.class("oa-bare-local-composer-banner-title").children(
                              Icon(h, { name: "lock", size: 13 }),
                              h.span(
                                `Sign in to run ${selectedCloudName} on OpenAgents Cloud, or switch back to Inkling 2 Mini ($0 Local).`
                              )
                            )
                          ),
                          h.div.class("oa-bare-local-composer-banner-actions").children(
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-cloud-signin-btn" },
                              onClick: BareMsg.RequestedSignInFromLocalOnly(),
                              children: "Sign in"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-cloud-switch-local-btn" },
                              onClick: BareMsg.SettingsSelectedModel({
                                model: "psionic/inkling-2-mini"
                              }),
                              children: "Use Inkling 2 Mini ($0)"
                            })
                          )
                        )
                    }
                    if (activeModelIsFireworks && isElectronLocalModelHost()) {
                      const fw = model.fireworksStatus
                      const readyOrPending = Boolean(
                        fw?.reachable || (fw?.hasApiKey && fw.checkedAtMs === 0)
                      )
                      if (!readyOrPending && !model.fireworksActionBusy) {
                        const titleText =
                          fw && fw.hasApiKey
                            ? `Fireworks AI authentication failed${fw.error ? ` (${fw.error})` : ""}.`
                            : "Add your Fireworks AI API key in Settings to chat with DeepSeek V4.1 Flash Ultra-fast."
                        return h.div
                          .key("bare-fireworks-setup-banner")
                          .class("oa-bare-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "bare-fireworks-setup-banner"
                          })
                          .children(
                            h.div.class("oa-bare-local-composer-banner-copy").children(
                              h.div.class("oa-bare-local-composer-banner-title").children(
                                Icon(h, { name: "sparkles", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-bare-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "bare-fireworks-configure-btn" },
                                onClick: BareMsg.RequestedOpenFireworksSettings(),
                                children: fw?.hasApiKey ? "Settings" : "Add API Key"
                              }),
                              fw?.hasApiKey
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.fireworksActionBusy,
                                    attrs: { "data-testid": "bare-fireworks-retry-btn" },
                                    onClick: BareMsg.FireworksClickedTest(),
                                    children: model.fireworksActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if (activeModelIsErgo && isElectronLocalModelHost()) {
                      const es = model.ergoStatus
                      if (!es || !es.reachable) {
                        const titleText =
                          es && es.configured
                            ? `Amazon Ergo 1.1T server unreachable at ${es.url}${es.error ? ` (${es.error})` : ""}.`
                            : "Configure your Psionic Ergo 1.1T server URL (e.g. http://127.0.0.1:8091/v1) to chat with Ergo 1.1T."
                        return h.div
                          .key("bare-ergo-setup-banner")
                          .class("oa-bare-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "bare-ergo-setup-banner"
                          })
                          .children(
                            h.div.class("oa-bare-local-composer-banner-copy").children(
                              h.div.class("oa-bare-local-composer-banner-title").children(
                                Icon(h, { name: "globe", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-bare-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "bare-ergo-configure-btn" },
                                onClick: BareMsg.RequestedOpenErgoSettings(),
                                children: es?.configured ? "Settings" : "Configure Server"
                              }),
                              es?.configured
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.ergoActionBusy,
                                    attrs: { "data-testid": "bare-ergo-retry-btn" },
                                    onClick: BareMsg.ErgoClickedTest(),
                                    children: model.ergoActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if (activeModelIsSubq && isElectronLocalModelHost()) {
                      const sq = model.subqStatus
                      if (!sq || !sq.configured || (sq.error && !sq.reachable)) {
                        const titleText =
                          sq && sq.configured
                            ? `SubQ Savant check failed (${sq.error ?? "unreachable"}).`
                            : "Add your SubQ API key in Settings to chat with SubQ Savant (4M context)."
                        return h.div
                          .key("bare-subq-setup-banner")
                          .class("oa-bare-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "bare-subq-setup-banner"
                          })
                          .children(
                            h.div.class("oa-bare-local-composer-banner-copy").children(
                              h.div.class("oa-bare-local-composer-banner-title").children(
                                Icon(h, { name: "key", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-bare-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "bare-subq-configure-btn" },
                                onClick: BareMsg.RequestedOpenSubqSettings(),
                                children: sq?.configured ? "Settings" : "Configure API Key"
                              }),
                              sq?.configured
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.subqActionBusy,
                                    attrs: { "data-testid": "bare-subq-retry-btn" },
                                    onClick: BareMsg.SubqClickedTest(),
                                    children: model.subqActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if (!activeModelIsLocal || model.localModel === null) return null
                    const lm = model.localModel
                    if (lm.server.state === "starting") {
                      return h.div
                        .key("bare-local-warmup")
                        .class("oa-bare-local-warmup")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-warmup-banner"
                        })
                        .children(
                          LoadingIndicator(h, { size: 12, label: "Loading Inkling 2 Mini" }),
                          h.span(
                            `Loading Inkling 2 Mini on ${formatServerEngineLabel(
                              lm.server.engine,
                              lm.hardware.backend
                            )}…`
                          )
                        )
                    }
                    const activeVariant =
                      lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null
                    const dl = lm.download
                    if (dl.phase === "downloading" || dl.phase === "verifying" || dl.phase === "paused") {
                      const isDsparkDl = dl.variantId === "dspark-mtp"
                      if (showLocalOnlyHomeWidget && !isDsparkDl) {
                        return null
                      }
                      const dlLabel = isDsparkDl
                        ? "Fast Decode (DSpark)"
                        : (lm.variants.find((v) => v.id === dl.variantId)?.name ?? "Inkling 2 Mini")
                      const pct =
                        dl.phase === "verifying"
                          ? Math.max(0, Math.min(100, Math.round(dl.verifyPct)))
                          : Math.max(0, Math.min(100, Math.round(dl.pct)))
                      const etaText = formatLocalEta(dl.etaSeconds)
                      const detail =
                        dl.phase === "verifying"
                          ? `Verifying ${dlLabel} SHA-256… ${pct}%`
                          : dl.phase === "paused"
                            ? `${dlLabel} paused at ${pct}% (${formatLocalBytes(dl.downloadedBytes)} / ${formatLocalBytes(dl.totalBytes)})`
                            : `Downloading ${dlLabel}… ${pct}% · ${formatLocalSpeed(dl.bytesPerSec)}${etaText ? ` · ${etaText} left` : ""}`
                      return h.div
                        .key("bare-local-download-banner")
                        .class("oa-bare-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-download-banner"
                        })
                        .children(
                          h.div.class("oa-bare-local-composer-banner-copy").children(
                            h.div.class("oa-bare-local-composer-banner-title").children(
                              dl.phase === "paused"
                                ? Icon(h, { name: "download", size: 13 })
                                : LoadingIndicator(h, { size: 12, label: `Downloading ${dlLabel}` }),
                              h.span(detail)
                            ),
                            h.div.class("oa-bare-local-progress-track").children(
                              h.div
                                .class("oa-bare-local-progress-fill")
                                .attrs({ style: `width: ${pct}%` })
                            )
                          ),
                          h.div.class("oa-bare-local-composer-banner-actions").children(
                            dl.phase === "downloading"
                              ? isDsparkDl
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    attrs: { "data-testid": "bare-local-composer-cancel-btn" },
                                    onClick: BareMsg.LocalModelClickedCancel(),
                                    children: "Cancel"
                                  })
                                : Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    attrs: { "data-testid": "bare-local-composer-pause-btn" },
                                    onClick: BareMsg.LocalModelClickedPause(),
                                    children: "Pause"
                                  })
                              : dl.phase === "paused"
                                ? Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "xs",
                                    attrs: { "data-testid": "bare-local-composer-resume-btn" },
                                    onClick: BareMsg.LocalModelClickedResume({
                                      variantId: dl.variantId || activeVariant?.id
                                    }),
                                    children: "Resume"
                                  })
                                : null,
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-composer-settings-btn" },
                              onClick: BareMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local Models"
                            })
                          )
                        )
                    }
                    if (activeVariant && !activeVariant.installed) {
                      if (showLocalOnlyHomeWidget) return null
                      const supported = lm.hardware.supported
                      return h.div
                        .key("bare-local-download-banner")
                        .class("oa-bare-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-download-banner"
                        })
                        .children(
                          h.div.class("oa-bare-local-composer-banner-copy").children(
                            h.div.class("oa-bare-local-composer-banner-title").children(
                              Icon(h, { name: supported ? "download" : "warning", size: 13 }),
                              h.span(
                                supported
                                  ? `Download ${activeVariant.name} (${formatLocalBytes(activeVariant.expectedBytes)}) to run locally at $0.`
                                  : "Local inference requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM."
                              )
                            )
                          ),
                          h.div.class("oa-bare-local-composer-banner-actions").children(
                            supported
                              ? Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  disabled: model.localModelActionBusy,
                                  attrs: { "data-testid": "bare-local-composer-download-btn" },
                                  onClick: BareMsg.LocalModelClickedDownload({
                                    variantId: activeVariant.id
                                  }),
                                  children: [
                                    Icon(h, { name: "download", size: 12 }),
                                    h.span("Download")
                                  ]
                                })
                              : null,
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-composer-settings-btn" },
                              onClick: BareMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local Models"
                            })
                          )
                        )
                    }
                    return null
                  })(),
                  h.form
                    .class("oa-bare-form")
                    .on("submit", () => (isBusy ? BareMsg.Interrupt() : BareMsg.Submit()), {
                      preventDefault: true
                    })
                    .children(
                    h.div
                      .class("oa-bare-bar")
                      .attrs({
                        "data-dragging": model.draggingImages ? "true" : "false",
                        "data-testid": "bare-composer-bar"
                      })
                      .children(
                        model.draggingImages
                          ? h.div
                              .key("bare-drop-banner")
                              .class("oa-bare-drop-banner")
                              .attrs({ "data-testid": "bare-drop-banner" })
                              .children(
                                Icon(h, { name: "image", size: 14 }),
                                h.span("Drop images to attach")
                              )
                          : null,
                        model.attachments.length > 0 || model.processingImages
                          ? h.div
                              .key("bare-attachments")
                              .class("oa-bare-attachments")
                              .attrs({ "data-testid": "bare-composer-attachments" })
                              .children(
                                ...model.attachments.map((att) => {
                                  const src = attachmentPreviewUrl(att)
                                  return h.div
                                    .key(att.id)
                                    .class("oa-bare-thumb")
                                    .attrs({
                                      title: att.name,
                                      "data-testid": "bare-composer-thumb"
                                    })
                                    .children(
                                      src.length > 0
                                        ? h.img.class("oa-bare-thumb-img").attrs({
                                            src,
                                            alt: att.name
                                          })
                                        : null,
                                      ImageAttachmentActionButton(h, {
                                        className: "oa-bare-thumb-remove",
                                        ariaLabel: `Remove ${att.name}`,
                                        testId: "bare-composer-thumb-remove",
                                        iconSize: 11,
                                        onClick: BareMsg.RemovedAttachment({ id: att.id })
                                      })
                                    )
                                }),
                                model.processingImages
                                  ? h.div
                                      .key("bare-att-processing")
                                      .class("oa-bare-att-processing")
                                      .attrs({ "data-testid": "bare-att-processing" })
                                      .children(
                                        LoadingIndicator(h, { size: 12, label: "Processing image" }),
                                        h.span("Optimizing…")
                                      )
                                  : null
                              )
                          : null,
                        model.attachmentError !== null
                          ? h.div
                              .key("bare-att-error")
                              .class("oa-bare-att-error")
                              .attrs({
                                role: "alert",
                                "data-testid": "bare-attachment-error"
                              })
                              .children(
                                h.span(model.attachmentError),
                                ImageAttachmentActionButton(h, {
                                  className: "oa-bare-att-error-close",
                                  ariaLabel: "Dismiss attachment error",
                                  iconSize: 13,
                                  onClick: BareMsg.DismissedAttachmentError()
                                })
                              )
                          : null,
                        h.div.class("oa-bare-bar-row").children(
                          h.label
                            .class("oa-bare-attach-btn")
                            .attrs({
                              "data-disabled": attachDisabled ? "true" : "false",
                              "data-testid": "bare-attach-image-btn",
                              title: activeModelIsLocal
                                ? LOCAL_MODEL_TEXT_ONLY_TOOLTIP
                                : atAttachmentLimit
                                  ? `Maximum ${MAX_IMAGE_ATTACHMENTS} images attached`
                                  : "Attach images (or paste / drag & drop)",
                              "aria-label": activeModelIsLocal
                                ? LOCAL_MODEL_TEXT_ONLY_TOOLTIP
                                : "Attach image"
                            })
                            .children(
                              Icon(h, { name: "image", size: 16 }),
                              ImageFilePickerControl(h, {
                                className: "oa-bare-attach-input",
                                accept: IMAGE_ACCEPT_ATTR,
                                disabled: attachDisabled,
                                ariaLabel: "Attach images",
                                testId: "bare-attach-image-input",
                                onFiles: (files): BareMsg | undefined =>
                                  files.length > 0 ? BareMsg.AddedImageFiles({ files }) : undefined
                              })
                            ),
                          Textarea(h, {
                            value: model.draft,
                            placeholder: showLocalOnlyHomeWidget
                              ? model.localModel?.hardware.probed && !model.localModel.hardware.supported
                                ? "Sign in or import a local model to chat"
                                : "Download Inkling 2 Mini above to start chatting locally"
                              : "Message OpenAgents",
                            rows: 1,
                            maxRows: 6,
                            autoResize: true,
                            autoFocus: true,
                            variant: "outline",
                            attrs: {
                              "aria-label": "Message",
                              "data-testid": "bare-input"
                            },
                            onInput: (value): BareMsg => BareMsg.DraftChanged({ value }),
                            onKeyDown: (evt): BareMsg | undefined => {
                              if (evt.key === "Enter" && !evt.shift && !evt.composing) {
                                return BareMsg.Submit()
                              }
                              return undefined
                            }
                          }),
                          isBusy
                            ? Button(h, {
                                type: "button",
                                color: "primary",
                                variant: "solid",
                                size: "sm",
                                pill: true,
                                uniform: true,
                                className: "oa-bare-submit",
                                onClick: BareMsg.Interrupt() as BareMsg,
                                attrs: {
                                  "aria-label": "Stop",
                                  "data-testid": "bare-stop"
                                },
                                children: Icon(h, { name: "stop", size: 14 })
                              })
                            : Button(h, {
                                type: "submit",
                                color: "primary",
                                variant: "solid",
                                size: "sm",
                                pill: true,
                                uniform: true,
                                disabled: !canSubmit,
                                className: "oa-bare-submit",
                                attrs: {
                                  "aria-label": "Submit",
                                  "data-testid": "bare-submit"
                                },
                                children: Icon(h, { name: "arrow-up", size: 16 })
                              })
                        )
                      ),
                    h.div
                      .class("oa-bare-context-strip")
                      .attrs({ "data-testid": "bare-context-strip" })
                      .children(
                        WorkingDirPicker(h, {
                          key: "bare-cwd-picker",
                          props: {
                            cwd: model.cwd,
                            recentCwds: [...model.recentCwds],
                            disabled: isBusy,
                            testId: "bare-cwd-trigger"
                          },
                          onEmit: {
                            RequestedBrowse: () => BareMsg.RequestedPickCwd(),
                            SelectedDirectory: ({ path }) => BareMsg.SelectedCwd({ path })
                          }
                        }),
                        h.span
                          .class("oa-bare-context-sep")
                          .attrs({ "aria-hidden": "true" }),
                        ModelPicker(h, {
                          key: "bare-model-picker",
                          props: {
                            open: model.modelPickerOpen,
                            selectedModel: model.selectedModel,
                            models: buildBareModelPickerOptions(model),
                            favoriteModels: [...model.favoriteModels],
                            recentModels: [...model.recentModels],
                            disabled: isBusy,
                            showManageButton: true,
                            manageLabel: isElectronLocalModelHost()
                              ? "Manage models & local weights"
                              : "Model settings",
                            canDownloadLocal:
                              isElectronLocalModelHost() &&
                              model.localModel !== null &&
                              model.localModel.hardware.supported,
                            testId: "bare-model-trigger"
                          },
                          onEmit: {
                            RequestedOpen: () => BareMsg.OpenedModelPicker(),
                            RequestedClose: () => BareMsg.ClosedModelPicker(),
                            SelectedModel: ({ modelId }) =>
                              BareMsg.SettingsSelectedModel({ model: modelId }),
                            ToggledFavorite: ({ modelId }) =>
                              BareMsg.ToggledFavoriteModel({ modelId }),
                            RequestedManage: () =>
                              isElectronLocalModelHost()
                                ? BareMsg.RequestedOpenLocalModelsSettings()
                                : BareMsg.RequestedOpenSettings(),
                            RequestedDownloadLocal: () =>
                              BareMsg.ModelPickerRequestedDownloadLocal()
                          }
                        })
                      )
                  )
                )
              )
            ),
            effectiveRightPaneMode !== "closed"
              ? renderRightSplitPane(h, model, {
                  effectiveMode: effectiveRightPaneMode,
                  activeSubagent,
                  activeJob
                })
              : null
          )
              })()
        ),
        ideBridgeAvailable
          ? DesktopIdeWorkbench(h, {
              key: "desktop-ide-workbench",
              props: {
                cwd: model.cwd,
                hideTopbar: model.settingsOpen
              },
              onEmit: {
                RequestedInsertMention: ({ text }) => BareMsg.InsertedMentionText({ text }),
                RequestedNewChat: () => BareMsg.StartedNewConversation(),
                RequestedPickFolder: () => BareMsg.RequestedPickCwd(),
                RequestedOpenSettings: () => BareMsg.ToggledSettings(),
                PreferencesSynced: ({ selectedModel, interactiveApprovals, models }) =>
                  BareMsg.IdePreferencesSynced({
                    selectedModel,
                    interactiveApprovals,
                    models: models.map((m) => ({
                      id: m.id,
                      name: m.name,
                      contextLimit: m.contextLimit,
                      outputLimit: m.outputLimit,
                      ...(m.local !== undefined ? { local: m.local } : {}),
                      ...(m.ready !== undefined ? { ready: m.ready } : {})
                    }))
                  })
              }
            })
          : null
        )
      )
  }
})
