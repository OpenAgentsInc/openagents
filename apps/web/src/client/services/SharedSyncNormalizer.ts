import { settleMessageActivity } from "@openagentsinc/shared/activity-fold.ts"
import {
  CC_EVENT_SCHEMA,
  type CloudChatEvent,
  type ConversationSummary,
  foldCloudEventsToSnapshot
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  DEFAULT_ENV_ID,
  DEFAULT_PREBAKED_REPOS,
  EMPTY_ENV_ID,
  ensureBuiltInEnvironments,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  isNonEmptyConversation,
  isTurnActivityStale,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  type ActivityItem,
  ATTACHMENTS_TOOL_NAME,
  decodeAttachmentsToolArgs,
  type ImageAttachment,
  type SessionSnapshot
} from "@openagentsinc/shared/wire.ts"

export const DEFAULT_EFFUSE_SYNC_URL = "https://openagents.com"
export const DEFAULT_CONVEX_URL = DEFAULT_EFFUSE_SYNC_URL
export const REMOTE_ACTIVE_TURN_STALE_MS = 15 * 60_000

export interface SyncTokenResponse {
  readonly token: string
  readonly expiresAtMs: number
  readonly issuer: string
  readonly audience: string
  readonly accountId: string
  readonly sid: string
  readonly convexUrl: string | null
  readonly syncUrl?: string | null | undefined
}

export const normalizeConvexDeploymentUrl = (
  raw: string | null | undefined
): string | null => {
  const trimmed = (raw ?? "").trim().replace(/\/+$/, "")
  return trimmed.length > 0 && /^https?:\/\//i.test(trimmed) ? trimmed : null
}

export const normalizeEffuseSyncUrl = normalizeConvexDeploymentUrl

export const readViteSyncUrl = (): string | null => {
  try {
    const env = (import.meta as unknown as {
      readonly env?: Record<string, string | undefined>
    }).env
    return normalizeEffuseSyncUrl(env?.["VITE_SYNC_URL"] ?? env?.["VITE_API_URL"])
  } catch {
    return null
  }
}

export const readViteConvexUrl = readViteSyncUrl

export const readBrowserSyncOrigin = (): string | null => {
  try {
    if (typeof window !== "undefined" && typeof window.location?.origin === "string") {
      return normalizeEffuseSyncUrl(window.location.origin)
    }
    return null
  } catch {
    return null
  }
}

export const toEffuseWebSocketUrl = (baseUrl: string): string => {
  const clean = baseUrl.trim().replace(/\/+$/, "")
  if (clean.startsWith("wss://") || clean.startsWith("ws://")) {
    return clean.endsWith("/_effuse/ws") ? clean : `${clean}/_effuse/ws`
  }
  if (clean.startsWith("https://")) {
    return `wss://${clean.slice("https://".length)}/_effuse/ws`
  }
  if (clean.startsWith("http://")) {
    return `ws://${clean.slice("http://".length)}/_effuse/ws`
  }
  return `wss://${clean}/_effuse/ws`
}

export const parseSyncTokenResponse = (raw: unknown): SyncTokenResponse | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const token = rec["token"]
  const expiresAtMs = rec["expiresAtMs"]
  const accountId = rec["accountId"]
  const sid = rec["sid"]
  if (
    typeof token !== "string" ||
    token.length === 0 ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    typeof accountId !== "string" ||
    accountId.length === 0
  ) {
    return null
  }
  const resolvedUrl = normalizeEffuseSyncUrl(
    typeof rec["syncUrl"] === "string"
      ? rec["syncUrl"]
      : typeof rec["convexUrl"] === "string"
        ? rec["convexUrl"]
        : null
  )
  return {
    token,
    expiresAtMs,
    issuer: typeof rec["issuer"] === "string" ? rec["issuer"] : "",
    audience: typeof rec["audience"] === "string" ? rec["audience"] : "",
    accountId,
    sid: typeof sid === "string" ? sid : "",
    convexUrl: resolvedUrl,
    syncUrl: resolvedUrl
  }
}

export interface ConvexTurnEventWire {
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly sequence?: number | undefined
  readonly kind?: string | undefined
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly diff?: string | undefined
  readonly failed?: boolean | undefined
  readonly stopReason?: string | undefined
  readonly createdMs?: number | undefined
}

export interface ConvexStreamDeltaWire {
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly deltaSeq?: number | undefined
  readonly kind?: string | undefined
  readonly text?: string | undefined
  readonly createdMs?: number | undefined
}

export interface ConvexLatestTurnWire {
  readonly turnId?: string | undefined
  readonly state?: number | undefined
  readonly createdMs?: number | undefined
  readonly updatedMs?: number | undefined
}

export interface ConvexConversationSummary {
  readonly externalId?: string | undefined
  readonly title?: string | undefined
  readonly workspace?: string | undefined
  readonly sourceDevice?: string | undefined
  readonly lastEventSeq?: number | undefined
  readonly updatedMs?: number | undefined
  readonly createdMs?: number | undefined
  readonly archived?: boolean | undefined
  readonly pinned?: boolean | undefined
  readonly projectId?: string | undefined
  readonly isSideChat?: boolean | undefined
  readonly deleting?: boolean | undefined
  readonly activeTurnId?: string | undefined
}

export interface ConvexSessionSnapshotWire {
  readonly conversation?: ConvexConversationSummary | null | undefined
  readonly events?: ReadonlyArray<ConvexTurnEventWire> | undefined
  readonly streamDeltas?: ReadonlyArray<ConvexStreamDeltaWire> | undefined
  readonly latestTurn?: ConvexLatestTurnWire | null | undefined
}

export interface SessionSnapshotConversationPayload {
  readonly externalId: string; readonly accountId: string; readonly revision?: number | undefined
  readonly title: string; readonly sourceDevice: string; readonly workspace: string
  readonly teamId?: string | undefined; readonly projectId?: string | undefined
  readonly pinned?: boolean | undefined; readonly archived?: boolean | undefined
  readonly lastEventSeq: number; readonly activeTurnId?: string | undefined
  readonly createdMs: number; readonly updatedMs: number
}
export interface SessionSnapshotTurnEventPayload {
  readonly conversationId: string; readonly turnId: string; readonly sequence: number
  readonly kind: CloudChatEvent["kind"]; readonly text: string; readonly toolId: string
  readonly toolName: string; readonly toolArgs: string; readonly diff: string
  readonly failed: boolean; readonly approvalStatus: CloudChatEvent["approvalStatus"]
  readonly ticket?: number | undefined; readonly question?: boolean | undefined
  readonly options?: ReadonlyArray<string> | undefined; readonly compute: CloudChatEvent["compute"]
  readonly model: string; readonly costMsat: number; readonly sourceDevice: string
  readonly workspace: string; readonly usage: CloudChatEvent["usage"]
  readonly stopReason: string; readonly createdMs: number
}
export interface SessionSnapshotStreamDeltaPayload {
  readonly conversationId: string; readonly turnId: string; readonly deltaSeq: number
  readonly kind: "thinking_delta" | "text_delta"; readonly text: string; readonly createdMs: number
}
export interface SessionSnapshotLatestTurnPayload {
  readonly turnId: string; readonly state: number; readonly compute?: CloudChatEvent["compute"] | undefined
  readonly model?: string | undefined; readonly workspace?: string | undefined
  readonly createdMs: number; readonly updatedMs: number
}
export interface SessionSnapshotPayload {
  readonly conversation: SessionSnapshotConversationPayload | null
  readonly events: ReadonlyArray<SessionSnapshotTurnEventPayload>
  readonly streamDeltas: ReadonlyArray<SessionSnapshotStreamDeltaPayload>
  readonly latestTurn: SessionSnapshotLatestTurnPayload | null
}

export interface AppSavedMessage {
  readonly id: string
  readonly role: "user" | "assistant"
  readonly text: string
  readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
  readonly activity: ReadonlyArray<ActivityItem>
  readonly errorText: string
  readonly createdMs: number
  readonly streaming?: boolean | undefined
}

export interface AppConversationSummary {
  readonly id: string
  readonly title: string
  readonly workspace: string
  readonly sourceDevice: string
  readonly updatedMs: number
  readonly pinned?: boolean | undefined
  readonly projectId?: string | undefined
}

export interface AppConversationSnapshot {
  readonly conversationId: string
  readonly lastEventSeq: number
  readonly updatedMs: number
  readonly messages: ReadonlyArray<AppSavedMessage>
  readonly remoteStreaming: boolean
}

export interface AppLiveCreditStatus {
  readonly balanceUsdMicros: number
  readonly starterClaimed: boolean
  readonly starterClaimsUsed: number
  readonly starterClaimsCap: number
  readonly starterClaimsRemaining: number
  readonly starterCapReached: boolean
  readonly nearestExpiryMs: number | null
  readonly expired: boolean
  readonly githubLogin: string | null
}

export interface AppLiveGitHubStatus {
  readonly connected: boolean
  readonly login: string | null
  readonly needsReauth: boolean
}

export interface AppLiveAccountProfile {
  readonly accountId: string
  readonly email: string | null
  readonly displayName: string | null
}

export interface AppLiveTeamsBundle {
  readonly teams: ReadonlyArray<unknown>
  readonly pendingInvitations: ReadonlyArray<unknown>
}

export interface AppLiveTeamDetails {
  readonly teamId: string
  readonly members: ReadonlyArray<unknown>
  readonly invitations: ReadonlyArray<unknown>
}

export interface ConvexConversationDoc {
  readonly externalId: string
  readonly accountId: string
  readonly revision: number
  readonly title: string
  readonly sourceDevice: string
  readonly workspace: string
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly isShared?: boolean | undefined
  readonly branchName?: string | undefined
  readonly pinned: boolean
  readonly archived: boolean
  readonly archivedAtMs?: number | undefined
  readonly settledAtMs?: number | undefined
  readonly snoozedUntilMs?: number | undefined
  readonly autoSettleOptOut?: boolean | undefined
  readonly forkedFromConversationId?: string | undefined
  readonly forkedAtTurnId?: string | undefined
  readonly lastReadAtMs?: number | undefined
  readonly unread?: boolean | undefined
  readonly parentSessionId?: string | undefined
  readonly isSideChat?: boolean | undefined
  readonly lastEventSeq: number
  readonly activeTurnId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

const isBuiltInEnvId = (id: string): boolean => id === DEFAULT_ENV_ID || id === EMPTY_ENV_ID

export const mapConvexEnvironments = (
  docs: ReadonlyArray<{
    readonly envId: string
    readonly teamId?: string | undefined
    readonly name: string
    readonly description: string
    readonly image: string
    readonly repos: ReadonlyArray<{
      readonly slug: string
      readonly ref?: string | undefined
      readonly dir?: string | undefined
    }>
    readonly setupCommand: string
    readonly isDefault: boolean
    readonly updatedMs: number
  }>
): {
  readonly environments: Array<SandboxEnvironment>
  readonly cachedRepos: Array<string>
} => {
  const mapped: Array<SandboxEnvironment> = docs.map((doc) => ({
    id: doc.envId,
    ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
    name: doc.name,
    description: doc.description,
    image: doc.image,
    repos: doc.repos.map((r) => ({
      slug: r.slug,
      ...(r.ref !== undefined ? { ref: r.ref } : {}),
      ...(r.dir !== undefined ? { dir: r.dir } : {})
    })),
    setupCommand: doc.setupCommand,
    isDefault: doc.isDefault,
    builtIn: isBuiltInEnvId(doc.envId),
    updatedAtMs: doc.updatedMs
  }))
  return {
    environments: [...ensureBuiltInEnvironments(mapped)],
    cachedRepos: DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
  }
}

export const extractConvexEnvironmentRepos = (raw: unknown): ReadonlyArray<string> => {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const env of raw) {
    if (typeof env !== "object" || env === null || Array.isArray(env)) continue
    const repos = (env as Record<string, unknown>)["repos"]
    if (!Array.isArray(repos)) continue
    for (const entry of repos) {
      let slug = ""
      if (typeof entry === "string") {
        slug = entry.trim()
      } else if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
        const ref = entry as Record<string, unknown>
        const candidate =
          typeof ref["repo"] === "string"
            ? ref["repo"]
            : typeof ref["slug"] === "string"
              ? ref["slug"]
              : ""
        slug = candidate.trim()
      }
      if (slug.length > 0 && !seen.has(slug)) {
        seen.add(slug)
        out.push(slug)
      }
    }
  }
  return out
}

export const normalizeConvexTeamsBundle = (raw: unknown): AppLiveTeamsBundle | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  return {
    teams: Array.isArray(rec["teams"]) ? rec["teams"] : [],
    pendingInvitations: Array.isArray(rec["pendingInvitations"]) ? rec["pendingInvitations"] : []
  }
}

export const normalizeConvexTeamDetails = (
  teamId: string,
  raw: unknown
): AppLiveTeamDetails | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  return {
    teamId,
    members: Array.isArray(rec["members"]) ? rec["members"] : [],
    invitations: Array.isArray(rec["invitations"]) ? rec["invitations"] : []
  }
}

export const normalizeConvexGitHubStatus = (raw: unknown): AppLiveGitHubStatus => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { connected: false, login: null, needsReauth: false }
  }
  const rec = raw as Record<string, unknown>
  const loginRaw = typeof rec["login"] === "string" ? rec["login"].trim() : ""
  return {
    connected: rec["connected"] === true,
    login: loginRaw.length > 0 ? loginRaw : null,
    needsReauth: rec["needsReauth"] === true
  }
}

export const normalizeConvexAccountProfile = (raw: unknown): AppLiveAccountProfile | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const accountId = typeof rec["accountId"] === "string" ? rec["accountId"].trim() : ""
  if (accountId.length === 0) return null
  const profile =
    typeof rec["profile"] === "object" && rec["profile"] !== null && !Array.isArray(rec["profile"])
      ? (rec["profile"] as Record<string, unknown>)
      : null
  const emailRaw =
    (typeof profile?.["email"] === "string" && profile["email"].trim()) ||
    (typeof rec["email"] === "string" && rec["email"].trim()) ||
    ""
  const displayNameRaw =
    (typeof profile?.["displayName"] === "string" && profile["displayName"].trim()) || ""
  return {
    accountId,
    email: emailRaw.length > 0 ? emailRaw : null,
    displayName: displayNameRaw.length > 0 ? displayNameRaw : null
  }
}

export const normalizeConvexCreditStatus = (raw: unknown): AppLiveCreditStatus | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec["balanceUsdMicros"] !== "number" || !Number.isFinite(rec["balanceUsdMicros"])) {
    return null
  }
  const starterGrant =
    typeof rec["starterGrant"] === "object" &&
    rec["starterGrant"] !== null &&
    !Array.isArray(rec["starterGrant"])
      ? (rec["starterGrant"] as Record<string, unknown>)
      : null
  const starterClaimsCap =
    typeof rec["starterClaimsCap"] === "number" &&
    Number.isFinite(rec["starterClaimsCap"]) &&
    rec["starterClaimsCap"] > 0
      ? Math.trunc(rec["starterClaimsCap"])
      : 50
  const starterClaimsUsed =
    typeof rec["starterClaimsUsed"] === "number" && Number.isFinite(rec["starterClaimsUsed"])
      ? Math.max(0, Math.trunc(rec["starterClaimsUsed"]))
      : 0
  const starterClaimsRemaining = Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    rec["starterCapReached"] === true || starterClaimsUsed >= starterClaimsCap
  const githubLoginRaw =
    typeof starterGrant?.["githubLogin"] === "string" ? starterGrant["githubLogin"].trim() : ""
  return {
    balanceUsdMicros: Math.max(0, Math.trunc(rec["balanceUsdMicros"])),
    starterClaimed: rec["starterClaimed"] === true,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
    nearestExpiryMs:
      typeof rec["nearestExpiryMs"] === "number" && Number.isFinite(rec["nearestExpiryMs"])
        ? rec["nearestExpiryMs"]
        : null,
    expired: starterGrant?.["expired"] === true,
    githubLogin: githubLoginRaw.length > 0 ? githubLoginRaw : null
  }
}

export const mapConvexConversations = (
  docs: ReadonlyArray<ConvexConversationDoc>
): {
  readonly conversations: Array<ConversationSummary>
  readonly confirmed: boolean
} => ({
  conversations: docs
    .map((doc) => ({
      id: doc.externalId,
      account: doc.accountId,
      revision: doc.revision,
      title: doc.title,
      sourceDevice: doc.sourceDevice,
      workspace: doc.workspace,
      ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
      ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
      ...(doc.isShared !== undefined ? { isShared: doc.isShared } : {}),
      ...(doc.branchName !== undefined && doc.branchName.length > 0
        ? { branchName: doc.branchName }
        : {}),
      pinned: doc.pinned,
      archived: doc.archived,
      ...(doc.archivedAtMs !== undefined ? { archivedAtMs: doc.archivedAtMs } : {}),
      ...(doc.settledAtMs !== undefined ? { settledAtMs: doc.settledAtMs } : {}),
      ...(doc.snoozedUntilMs !== undefined ? { snoozedUntilMs: doc.snoozedUntilMs } : {}),
      ...(doc.autoSettleOptOut !== undefined ? { autoSettleOptOut: doc.autoSettleOptOut } : {}),
      ...(doc.forkedFromConversationId !== undefined
        ? { forkedFromConversationId: doc.forkedFromConversationId }
        : {}),
      ...(doc.forkedAtTurnId !== undefined ? { forkedAtTurnId: doc.forkedAtTurnId } : {}),
      ...(doc.lastReadAtMs !== undefined ? { lastReadAtMs: doc.lastReadAtMs } : {}),
      ...(doc.unread !== undefined ? { unread: doc.unread } : {}),
      ...(doc.parentSessionId !== undefined ? { parentSessionId: doc.parentSessionId } : {}),
      ...(doc.isSideChat !== undefined ? { isSideChat: doc.isSideChat } : {}),
      lastEventId: doc.lastEventSeq,
      ...(doc.activeTurnId !== undefined && doc.activeTurnId.length > 0
        ? { activeTurnId: doc.activeTurnId }
        : {}),
      createdAtMs: doc.createdMs,
      updatedAtMs: doc.updatedMs
    }))
    .filter((conv) => isNonEmptyConversation(conv)),
  confirmed: true
})

export const normalizeConvexConversations = (
  raw: ReadonlyArray<ConvexConversationSummary>
): ReadonlyArray<AppConversationSummary> => {
  const byId = new Map<string, AppConversationSummary>()
  for (const item of raw) {
    if (item.archived === true || item.deleting === true || item.isSideChat === true) continue
    const id = typeof item.externalId === "string" ? item.externalId.trim() : ""
    if (id.length === 0) continue
    const seq =
      typeof item.lastEventSeq === "number" && Number.isFinite(item.lastEventSeq)
        ? item.lastEventSeq
        : 0
    if (seq <= 0) continue
    const updatedMs =
      typeof item.updatedMs === "number" && Number.isFinite(item.updatedMs) && item.updatedMs > 0
        ? item.updatedMs
        : typeof item.createdMs === "number" && Number.isFinite(item.createdMs) && item.createdMs > 0
          ? item.createdMs
          : 0
    const next: AppConversationSummary = {
      id,
      title: typeof item.title === "string" ? item.title.trim() : "",
      workspace: typeof item.workspace === "string" ? item.workspace.trim() : "",
      sourceDevice: typeof item.sourceDevice === "string" ? item.sourceDevice.trim() : "",
      updatedMs,
      ...(item.pinned === true ? { pinned: true } : {}),
      ...(typeof item.projectId === "string" && item.projectId.trim().length > 0
        ? { projectId: item.projectId.trim() }
        : {})
    }
    const existing = byId.get(id)
    if (!existing || next.updatedMs >= existing.updatedMs) {
      byId.set(id, next)
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.updatedMs - a.updatedMs)
}

export interface AnalyzedConvexSnapshotTurnState {
  readonly conversationId: string
  readonly maxEventSeq: number
  readonly latestEventMs: number
  readonly effectiveActivityMs: number
  readonly activeTurnId: string
  readonly terminalTurnIds: ReadonlySet<string>
  readonly hasTerminalForActiveTurn: boolean
  readonly isTurnRunning: boolean
  readonly isWaitingApproval: boolean
}

export const isTerminalTurnEventKind = (kind: string): boolean =>
  kind === "completed" || kind === "failed" || kind === "cancelled"

export const analyzeConvexSnapshotTurnState = (
  snapshot: ConvexSessionSnapshotWire,
  fallbackConversationId = ""
): AnalyzedConvexSnapshotTurnState => {
  const events = Array.isArray(snapshot.events) ? snapshot.events : []
  const streamDeltas = Array.isArray(snapshot.streamDeltas) ? snapshot.streamDeltas : []
  const conversation = snapshot.conversation ?? null
  const latestTurn = snapshot.latestTurn ?? null

  const conversationId =
    (typeof conversation?.externalId === "string" && conversation.externalId.trim().length > 0
      ? conversation.externalId.trim()
      : fallbackConversationId.trim()) ?? ""

  let maxEventSeq =
    typeof conversation?.lastEventSeq === "number" && Number.isFinite(conversation.lastEventSeq)
      ? conversation.lastEventSeq
      : 0
  let latestEventMs =
    typeof conversation?.updatedMs === "number" && Number.isFinite(conversation.updatedMs)
      ? conversation.updatedMs
      : 0
  let lastDurableEventMs = 0

  const terminalTurnIds = new Set<string>()
  for (const ev of events) {
    if (typeof ev.sequence === "number" && Number.isFinite(ev.sequence) && ev.sequence > maxEventSeq) {
      maxEventSeq = ev.sequence
    }
    if (typeof ev.createdMs === "number" && Number.isFinite(ev.createdMs)) {
      if (ev.createdMs > latestEventMs) latestEventMs = ev.createdMs
      if (ev.createdMs > lastDurableEventMs) lastDurableEventMs = ev.createdMs
    }
    const kind = ev.kind ?? ""
    if (isTerminalTurnEventKind(kind) && typeof ev.turnId === "string" && ev.turnId.length > 0) {
      terminalTurnIds.add(ev.turnId)
    }
  }

  let lastDeltaMs = 0
  for (const delta of streamDeltas) {
    if (typeof delta.createdMs === "number" && Number.isFinite(delta.createdMs) && delta.createdMs > lastDeltaMs) {
      lastDeltaMs = delta.createdMs
    }
  }

  const latestTurnActivityMs = Math.max(
    lastDurableEventMs,
    lastDeltaMs,
    typeof latestTurn?.updatedMs === "number" && Number.isFinite(latestTurn.updatedMs)
      ? latestTurn.updatedMs
      : 0
  )
  const effectiveActivityMs =
    latestTurnActivityMs > 0
      ? latestTurnActivityMs
      : typeof conversation?.updatedMs === "number" && Number.isFinite(conversation.updatedMs)
        ? conversation.updatedMs
        : 0

  const activeTurnId =
    typeof latestTurn?.turnId === "string" && latestTurn.turnId.trim().length > 0
      ? latestTurn.turnId.trim()
      : typeof conversation?.activeTurnId === "string" && conversation.activeTurnId.trim().length > 0
        ? conversation.activeTurnId.trim()
        : ""

  const hasTerminalForActiveTurn =
    activeTurnId.length > 0 ? terminalTurnIds.has(activeTurnId) : false
  const isWaitingApproval =
    latestTurn !== null &&
    latestTurn.state === TURN_STATE_WAITING_APPROVAL &&
    activeTurnId.length > 0 &&
    !hasTerminalForActiveTurn
  const isTurnRunning =
    latestTurn !== null &&
    (latestTurn.state === TURN_STATE_RUNNING || latestTurn.state === TURN_STATE_WAITING_APPROVAL) &&
    activeTurnId.length > 0 &&
    !hasTerminalForActiveTurn

  return {
    conversationId,
    maxEventSeq,
    latestEventMs: Math.max(latestEventMs, latestTurnActivityMs),
    effectiveActivityMs,
    activeTurnId,
    terminalTurnIds,
    hasTerminalForActiveTurn,
    isTurnRunning,
    isWaitingApproval
  }
}

/**
 * Pure deterministic fold from Confect's reactive `snapshots:getSessionSnapshot` payload
 * (`conversation` + ordered `turnEvents` + live `streamDeltas` + `latestTurn`)
 * into a UI-ready `SessionSnapshot` for `App.ts`.
 */
export const foldConvexSnapshotToSessionSnapshot = (
  sessionId: string,
  payload: SessionSnapshotPayload,
  opts?: {
    readonly defaultModel?: string | undefined
    readonly nowMs?: number | undefined
  }
): SessionSnapshot => {
  const conv = payload.conversation
  const latestTurn = payload.latestTurn
  const defaultModel = latestTurn?.model || opts?.defaultModel || "google/gemini-4-neon"
  const turnAnalysis = analyzeConvexSnapshotTurnState(payload, sessionId)

  const durableEvents: Array<CloudChatEvent> = payload.events.map((doc) => ({
    schema: CC_EVENT_SCHEMA,
    eventId: doc.sequence,
    conversation: doc.conversationId,
    turn: doc.turnId,
    sequence: doc.sequence,
    kind: doc.kind,
    text: doc.text,
    toolId: doc.toolId,
    toolName: doc.toolName,
    toolArgs: doc.toolArgs,
    diff: doc.diff,
    failed: doc.failed,
    approvalStatus: doc.approvalStatus,
    ...(doc.ticket !== undefined ? { ticket: doc.ticket } : {}),
    ...(doc.question !== undefined ? { question: doc.question } : {}),
    ...(doc.options !== undefined ? { options: [...doc.options] } : {}),
    compute: doc.compute,
    model: doc.model,
    costMsat: doc.costMsat,
    sourceDevice: doc.sourceDevice,
    workspace: doc.workspace,
    usage: doc.usage,
    stopReason: doc.stopReason,
    createdAtMs: doc.createdMs
  }))

  const baseSeq =
    durableEvents.length > 0
      ? durableEvents[durableEvents.length - 1]!.eventId
      : (conv?.lastEventSeq ?? 0)

  const deltaEvents: Array<CloudChatEvent> = payload.streamDeltas.map((delta, idx) => ({
    schema: CC_EVENT_SCHEMA,
    eventId: baseSeq + idx + 1,
    conversation: delta.conversationId,
    turn: delta.turnId,
    sequence: baseSeq + idx + 1,
    kind: delta.kind,
    text: delta.text,
    toolId: "",
    toolName: "",
    toolArgs: "",
    diff: "",
    failed: false,
    approvalStatus: "",
    compute: latestTurn?.compute ?? "sandbox",
    model: latestTurn?.model ?? defaultModel,
    costMsat: 0,
    sourceDevice: conv?.sourceDevice ?? "web",
    workspace: conv?.workspace ?? latestTurn?.workspace ?? "",
    usage: null,
    stopReason: "",
    createdAtMs: delta.createdMs
  }))

  // Interleave ephemeral streamDeltas with same-turn durable events chronologically
  // by createdAtMs so live thinking traces render before/between tool calls rather
  // than being dumped at the tail after tool_result events.
  const mergedEvents: Array<CloudChatEvent> = []
  if (deltaEvents.length === 0) {
    mergedEvents.push(...durableEvents)
  } else {
    let di = 0
    let si = 0
    while (di < durableEvents.length && si < deltaEvents.length) {
      const durable = durableEvents[di]!
      const delta = deltaEvents[si]!
      const sameTurn = durable.turn === delta.turn
      const isTurnHeader =
        durable.kind === "user_message" || durable.kind === "started"
      if (
        sameTurn &&
        !isTurnHeader &&
        delta.createdAtMs > 0 &&
        durable.createdAtMs > 0 &&
        delta.createdAtMs < durable.createdAtMs
      ) {
        mergedEvents.push(delta)
        si += 1
      } else {
        mergedEvents.push(durable)
        di += 1
      }
    }
    while (di < durableEvents.length) {
      mergedEvents.push(durableEvents[di]!)
      di += 1
    }
    while (si < deltaEvents.length) {
      mergedEvents.push(deltaEvents[si]!)
      si += 1
    }
  }

  const effectiveActivityMs = turnAnalysis.effectiveActivityMs
  const effectiveNowMs = opts?.nowMs ?? Date.now()
  const folded = foldCloudEventsToSnapshot(
    sessionId,
    conv
      ? {
          title: conv.title,
          workspace: conv.workspace,
          lastEventId: conv.lastEventSeq,
          updatedAtMs: conv.updatedMs,
          ...(conv.teamId !== undefined ? { teamId: conv.teamId } : {}),
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {})
        }
      : null,
    mergedEvents,
    {
      defaultCwd: conv?.workspace || latestTurn?.workspace || "",
      defaultModel,
      workerPid: null,
      nowMs: effectiveNowMs
    }
  )

  const effectiveSeq = Math.max(
    folded.seq,
    (conv?.lastEventSeq ?? 0) + payload.streamDeltas.length
  )

  let effectiveStatus = folded.status
  if (latestTurn !== null && !turnAnalysis.hasTerminalForActiveTurn) {
    if (
      turnAnalysis.isWaitingApproval &&
      !isTurnActivityStale(effectiveActivityMs, {
        nowMs: opts?.nowMs,
        waitingApproval: true
      })
    ) {
      effectiveStatus = "waiting_approval"
    } else if (
      turnAnalysis.isTurnRunning &&
      effectiveStatus === "ready" &&
      !isTurnActivityStale(effectiveActivityMs, { nowMs: opts?.nowMs })
    ) {
      effectiveStatus = "running"
    }
  }

  if (
    (effectiveStatus === "running" || effectiveStatus === "waiting_approval") &&
    isTurnActivityStale(effectiveActivityMs, {
      nowMs: opts?.nowMs,
      waitingApproval: effectiveStatus === "waiting_approval"
    })
  ) {
    const settledMessages = folded.messages.map((m) =>
      m.streaming
        ? settleMessageActivity(m, {
            ending: m.ending ?? "interrupted",
            nowMs: effectiveActivityMs,
            markUnfinishedInterrupted: true
          })
        : m
    )
    return {
      ...folded,
      seq: effectiveSeq,
      status: "ready",
      messages: settledMessages,
      pendingPermit: null,
      phase: null,
      phaseDetail: null
    }
  }

  return {
    ...folded,
    seq: effectiveSeq,
    status: effectiveStatus
  }
}

export const mapConvexEventsToAppMessages = (
  rawEvents: ReadonlyArray<ConvexTurnEventWire>
): ReadonlyArray<AppSavedMessage> => {
  const sorted = [...rawEvents].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
  const messages: Array<AppSavedMessage> = []
  let activeAssistant: {
    id: string
    turnId: string
    text: string
    activity: Array<ActivityItem>
    errorText: string
    createdMs: number
  } | null = null
  let lastUserMessageIndex = -1
  const userMessageIndexByTurn = new Map<string, number>()
  const attachmentToolIds = new Set<string>()

  const flushAssistant = () => {
    if (!activeAssistant) return
    if (
      activeAssistant.text.length > 0 ||
      activeAssistant.activity.length > 0 ||
      activeAssistant.errorText.length > 0
    ) {
      messages.push({
        id: activeAssistant.id,
        role: "assistant",
        text: activeAssistant.text,
        activity: activeAssistant.activity,
        errorText: activeAssistant.errorText,
        createdMs: activeAssistant.createdMs
      })
    }
    activeAssistant = null
  }

  const ensureAssistant = (turnId: string, createdMs: number, seq: number) => {
    if (activeAssistant && activeAssistant.turnId === turnId) {
      return activeAssistant
    }
    flushAssistant()
    activeAssistant = {
      id: `convex-a-${turnId || seq}`,
      turnId,
      text: "",
      activity: [],
      errorText: "",
      createdMs
    }
    return activeAssistant
  }

  for (let i = 0; i < sorted.length; i += 1) {
    const ev = sorted[i]!
    const kind = ev.kind ?? ""
    const turnId = ev.turnId ?? ""
    const seq = ev.sequence ?? i + 1
    const createdMs = ev.createdMs ?? 0
    const text = ev.text ?? ""

    if (kind === "user_message") {
      flushAssistant()
      if (text.trim().length > 0) {
        messages.push({
          id: `convex-u-${turnId || seq}`,
          role: "user",
          text,
          activity: [],
          errorText: "",
          createdMs
        })
        lastUserMessageIndex = messages.length - 1
        if (turnId.length > 0) {
          userMessageIndexByTurn.set(turnId, lastUserMessageIndex)
        }
      }
      continue
    }

    if (kind === "thinking_delta" && text.length > 0) {
      const a = ensureAssistant(turnId, createdMs, seq)
      const prev = a.activity[a.activity.length - 1]
      if (prev && prev.kind === "thought") {
        a.activity[a.activity.length - 1] = {
          ...prev,
          text: `${prev.text ?? ""}${text}`,
          running: false
        }
      } else {
        a.activity.push({
          id: `cx-thought-${seq}`,
          kind: "thought",
          text,
          running: false
        })
      }
      continue
    }

    if (kind === "tool_call") {
      const toolId = ev.toolId || `cx-tool-${seq}`
      if ((ev.toolName ?? "") === ATTACHMENTS_TOOL_NAME) {
        attachmentToolIds.add(toolId)
        const decoded = decodeAttachmentsToolArgs(ev.toolName ?? "", ev.toolArgs ?? "")
        if (decoded.length > 0) {
          const targetIdx =
            (turnId.length > 0 ? userMessageIndexByTurn.get(turnId) : undefined) ??
            lastUserMessageIndex
          if (targetIdx >= 0 && targetIdx < messages.length && messages[targetIdx]!.role === "user") {
            const existing = messages[targetIdx]!
            const prevAttachments = existing.attachments ?? []
            messages[targetIdx] = {
              ...existing,
              attachments: [...prevAttachments, ...decoded]
            }
          }
        }
        continue
      }
      const a = ensureAssistant(turnId, createdMs, seq)
      const lowerName = (ev.toolName ?? "").toLowerCase()
      const rawArgs = (ev.toolArgs ?? "").trim()
      if (lowerName === "read") {
        a.activity.push({
          id: toolId,
          kind: "view",
          path: ev.toolArgs ?? "",
          found: true,
          running: false
        })
      } else if (lowerName === "subagent" || rawArgs.startsWith("subagent ")) {
        let subagentId = ""
        let agent = ""
        let description = ""
        let directory = ""
        let status = "completed"
        if (rawArgs.startsWith("{")) {
          try {
            const parsed = JSON.parse(rawArgs) as Record<string, unknown>
            if (typeof parsed["sessionId"] === "string") subagentId = parsed["sessionId"].trim()
            if (typeof parsed["agent"] === "string") agent = parsed["agent"].trim()
            if (typeof parsed["description"] === "string") description = parsed["description"].trim()
            if (typeof parsed["directory"] === "string") directory = parsed["directory"].trim()
            if (typeof parsed["status"] === "string" && parsed["status"].trim().length > 0) {
              status = parsed["status"].trim()
            }
          } catch {
            // fall back to plain string description below
          }
        }
        if (description.length === 0) {
          description = rawArgs.startsWith("subagent ")
            ? rawArgs.slice("subagent ".length).trim()
            : rawArgs
        }
        a.activity.push({
          id: toolId,
          kind: "subagent",
          ...(subagentId.length > 0 ? { subagentId } : {}),
          ...(agent.length > 0 ? { agent } : {}),
          ...(description.length > 0 ? { description } : {}),
          ...(directory.length > 0 ? { directory } : {}),
          status,
          output: "",
          running: false
        })
      } else {
        a.activity.push({
          id: toolId,
          kind: "command",
          command: ev.toolArgs || ev.toolName || "command",
          output: "",
          running: false
        })
      }
      continue
    }

    if (kind === "tool_result") {
      const toolId = ev.toolId ?? ""
      if (toolId.length > 0 && attachmentToolIds.has(toolId)) continue
      const a = ensureAssistant(turnId, createdMs, seq)
      const idx =
        toolId.length > 0 ? a.activity.findIndex((item) => item.id === toolId) : -1
      if (idx >= 0) {
        const existing = a.activity[idx]!
        if (existing.kind === "command") {
          a.activity[idx] = {
            ...existing,
            output: text,
            exit: ev.failed ? 1 : 0,
            running: false
          }
        } else if (existing.kind === "view") {
          a.activity[idx] = {
            ...existing,
            found: !ev.failed,
            running: false
          }
        } else if (existing.kind === "subagent") {
          const sessionMatch = text.match(/sessionID:\s*(ses_[a-zA-Z0-9_-]+)/)
          const extractedId = existing.subagentId || sessionMatch?.[1] || ""
          a.activity[idx] = {
            ...existing,
            ...(extractedId.length > 0 ? { subagentId: extractedId } : {}),
            output: text,
            status: ev.failed ? "failed" : existing.status || "completed",
            running: false
          }
        }
      }
      continue
    }

    if (kind === "text_delta" && text.length > 0) {
      const a = ensureAssistant(turnId, createdMs, seq)
      a.text += text
      continue
    }

    if (kind === "completed" || kind === "cancelled") {
      const a = ensureAssistant(turnId, createdMs, seq)
      if (text.length > 0) a.text = text
      flushAssistant()
      continue
    }

    if (kind === "failed") {
      const a = ensureAssistant(turnId, createdMs, seq)
      a.errorText = text || "Turn failed"
      flushAssistant()
      continue
    }
  }

  flushAssistant()
  return messages
}

/**
 * Pure deterministic fold from Convex `snapshots:getSessionSnapshot` wire payload
 * into `OpenAgentsApp.ts`'s `AppConversationSnapshot` (sharing `analyzeConvexSnapshotTurnState`
 * with `foldConvexSnapshotToSessionSnapshot`).
 */
export const mapConvexSnapshotToAppMessages = (
  snapshot: ConvexSessionSnapshotWire,
  opts?: {
    readonly conversationId?: string | undefined
    readonly nowMs?: number | undefined
  }
): AppConversationSnapshot => {
  const events = Array.isArray(snapshot.events) ? snapshot.events : []
  const streamDeltas = Array.isArray(snapshot.streamDeltas) ? snapshot.streamDeltas : []
  const latestTurn = snapshot.latestTurn ?? null
  const turnAnalysis = analyzeConvexSnapshotTurnState(snapshot, opts?.conversationId ?? "")

  const baseMessages = [...mapConvexEventsToAppMessages(events)]
  const nowMs = opts?.nowMs ?? Date.now()
  const activeTurnId = turnAnalysis.activeTurnId
  let latestEventMs = turnAnalysis.latestEventMs
  let remoteStreaming = false

  if (turnAnalysis.isTurnRunning && latestTurn !== null) {
    const turnDeltas = streamDeltas
      .filter((d) => !d.turnId || d.turnId === activeTurnId)
      .sort((a, b) => (a.deltaSeq ?? 0) - (b.deltaSeq ?? 0))
    let freshestMs =
      typeof latestTurn.updatedMs === "number" && latestTurn.updatedMs > 0
        ? latestTurn.updatedMs
        : typeof latestTurn.createdMs === "number" && latestTurn.createdMs > 0
          ? latestTurn.createdMs
          : latestEventMs
    for (const d of turnDeltas) {
      if (typeof d.createdMs === "number" && d.createdMs > freshestMs) {
        freshestMs = d.createdMs
      }
    }
    if (freshestMs > latestEventMs) {
      latestEventMs = freshestMs
    }
    const isStale =
      freshestMs > 0 &&
      nowMs > freshestMs &&
      nowMs - freshestMs > REMOTE_ACTIVE_TURN_STALE_MS

    if (!isStale) {
      remoteStreaming = true
      let deltaText = ""
      let deltaThought = ""
      for (const d of turnDeltas) {
        const chunk = typeof d.text === "string" ? d.text : ""
        if (chunk.length === 0) continue
        if (d.kind === "thinking_delta") {
          deltaThought += chunk
        } else if (d.kind === "text_delta") {
          deltaText += chunk
        }
      }

      const expectedId = `convex-a-${activeTurnId}`
      const last = baseMessages[baseMessages.length - 1]
      if (last && last.role === "assistant" && last.id === expectedId) {
        const nextActivity = [...last.activity]
        if (deltaThought.length > 0) {
          const prevAct = nextActivity[nextActivity.length - 1]
          if (prevAct && prevAct.kind === "thought") {
            nextActivity[nextActivity.length - 1] = {
              ...prevAct,
              text: `${prevAct.text ?? ""}${deltaThought}`,
              running: deltaText.length === 0
            }
          } else {
            nextActivity.push({
              id: `cx-stream-thought-${activeTurnId}`,
              kind: "thought",
              text: deltaThought,
              running: deltaText.length === 0
            })
          }
        }
        baseMessages[baseMessages.length - 1] = {
          ...last,
          text: deltaText.length > 0 ? `${last.text}${deltaText}` : last.text,
          activity: nextActivity,
          streaming: true
        }
      } else {
        const activity: Array<ActivityItem> = []
        if (deltaThought.length > 0) {
          activity.push({
            id: `cx-stream-thought-${activeTurnId}`,
            kind: "thought",
            text: deltaThought,
            running: deltaText.length === 0
          })
        }
        baseMessages.push({
          id: expectedId,
          role: "assistant",
          text: deltaText,
          activity,
          errorText: "",
          createdMs: latestTurn.createdMs ?? freshestMs,
          streaming: true
        })
      }
    }
  }

  return {
    conversationId: turnAnalysis.conversationId,
    lastEventSeq: turnAnalysis.maxEventSeq,
    updatedMs: latestEventMs,
    messages: baseMessages,
    remoteStreaming
  }
}

const MAX_INLINE_TEXT_BYTES = 110 * 1024
const MAX_SYNC_EVENTS_TOTAL_BYTES = 512 * 1024
const MAX_SYNC_ACTIVITY_ITEMS = 250

const syncTextEncoder = new TextEncoder()

const syncUtf8ByteLength = (text: string): number =>
  text.length === 0 ? 0 : syncTextEncoder.encode(text).byteLength

export const clipUtf8Bytes = (text: string, maxBytes = MAX_INLINE_TEXT_BYTES): string => {
  if (text.length === 0 || maxBytes <= 0) return ""
  if (syncTextEncoder.encode(text).byteLength <= maxBytes) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (syncTextEncoder.encode(text.slice(0, mid)).byteLength <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return text.slice(0, lo)
}

export interface SyncEventPayload {
  readonly kind:
    | "user_message"
    | "thinking_delta"
    | "tool_call"
    | "tool_result"
    | "completed"
    | "failed"
    | "cancelled"
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly failed?: boolean | undefined
  readonly stopReason?: string | undefined
  readonly createdMs?: number | undefined
}

const estimateSyncEventBytes = (ev: SyncEventPayload): number =>
  128 +
  syncUtf8ByteLength(ev.text ?? "") +
  syncUtf8ByteLength(ev.toolId ?? "") +
  syncUtf8ByteLength(ev.toolName ?? "") +
  syncUtf8ByteLength(ev.toolArgs ?? "")

const buildTerminalSyncEvent = (params: {
  readonly text: string
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
}): SyncEventPayload => {
  const normalizedEnding = params.ending.trim().toLowerCase()
  if (
    normalizedEnding === "interrupted" ||
    normalizedEnding === "cancelled" ||
    normalizedEnding === "stopped"
  ) {
    const persistedText = params.text.trim().length > 0 ? params.text : params.errorText
    return {
      kind: "cancelled",
      text: clipUtf8Bytes(persistedText),
      stopReason: "cancelled",
      createdMs: params.createdMs
    }
  }
  if (
    params.errorText.length > 0 ||
    normalizedEnding === "error" ||
    normalizedEnding === "failed" ||
    normalizedEnding === "auth_required" ||
    normalizedEnding === "usage_limit" ||
    normalizedEnding === "dispatch_failed" ||
    normalizedEnding === "timeout" ||
    normalizedEnding === "bad_replies" ||
    normalizedEnding === "no_capacity"
  ) {
    return {
      kind: "failed",
      text: clipUtf8Bytes(params.errorText || params.text || "Turn failed"),
      failed: true,
      stopReason:
        normalizedEnding.length > 0 && normalizedEnding !== "finished"
          ? normalizedEnding
          : "failed",
      createdMs: params.createdMs
    }
  }
  return {
    kind: "completed",
    text: clipUtf8Bytes(params.text),
    stopReason: "finished",
    createdMs: params.createdMs
  }
}

export const buildMinimalAssistantTurnSyncEvents = (params: {
  readonly text: string
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
}): ReadonlyArray<SyncEventPayload> => [buildTerminalSyncEvent(params)]

export const buildAssistantTurnSyncEvents = (params: {
  readonly text: string
  readonly activity: ReadonlyArray<ActivityItem>
  readonly errorText: string
  readonly ending: string
  readonly createdMs: number
  readonly maxTotalBytes?: number | undefined
}): ReadonlyArray<SyncEventPayload> => {
  const totalBudget = Math.max(128 * 1024, params.maxTotalBytes ?? MAX_SYNC_EVENTS_TOTAL_BYTES)
  const items =
    params.activity.length > MAX_SYNC_ACTIVITY_ITEMS
      ? params.activity.slice(params.activity.length - MAX_SYNC_ACTIVITY_ITEMS)
      : params.activity

  const terminalEvent = buildTerminalSyncEvent({
    text: params.text,
    errorText: params.errorText,
    ending: params.ending,
    createdMs: params.createdMs + items.length + 1
  })
  const terminalBytes = estimateSyncEventBytes(terminalEvent)
  const activityBudget = Math.max(0, totalBudget - terminalBytes - 8 * 1024)

  const itemCount = Math.max(1, items.length)
  const perThoughtCap = Math.min(
    MAX_INLINE_TEXT_BYTES,
    Math.max(1024, Math.floor(activityBudget / itemCount))
  )
  const perCommandOutputCap = Math.min(
    32 * 1024,
    Math.max(512, Math.floor(activityBudget / (itemCount * 2)))
  )

  const events: Array<SyncEventPayload> = []
  let usedBytes = 0
  let seqIdx = 0

  for (const item of items) {
    seqIdx += 1
    const remaining = activityBudget - usedBytes
    if (remaining < 256) break

    if (item.kind === "thought") {
      const cap = Math.min(perThoughtCap, Math.max(0, remaining - 160))
      const thoughtText = clipUtf8Bytes(item.text ?? "", cap)
      if (thoughtText.length > 0) {
        const ev: SyncEventPayload = {
          kind: "thinking_delta",
          text: thoughtText,
          createdMs: params.createdMs + seqIdx
        }
        const evBytes = estimateSyncEventBytes(ev)
        if (usedBytes + evBytes <= activityBudget) {
          events.push(ev)
          usedBytes += evBytes
        }
      }
    } else if (item.kind === "command") {
      const toolId = item.id || `cmd-${seqIdx}`
      const cmdCap = Math.min(16 * 1024, Math.max(128, Math.floor(remaining / 4)))
      const cmd = clipUtf8Bytes(item.command ?? "", cmdCap)
      const callEv: SyncEventPayload = {
        kind: "tool_call",
        toolId,
        toolName: "Bash",
        toolArgs: cmd,
        createdMs: params.createdMs + seqIdx
      }
      const callBytes = estimateSyncEventBytes(callEv)
      const outputRemaining = Math.max(0, activityBudget - usedBytes - callBytes - 256)
      const outCap = Math.min(perCommandOutputCap, outputRemaining)
      const resultEv: SyncEventPayload = {
        kind: "tool_result",
        toolId,
        toolName: "Bash",
        text: clipUtf8Bytes(item.output ?? "", outCap),
        failed: Boolean(item.timedOut) || (typeof item.exit === "number" && item.exit !== 0),
        createdMs: params.createdMs + seqIdx
      }
      const pairBytes = callBytes + estimateSyncEventBytes(resultEv)
      if (usedBytes + pairBytes <= activityBudget) {
        events.push(callEv, resultEv)
        usedBytes += pairBytes
      }
    } else if (item.kind === "view") {
      const toolId = item.id || `view-${seqIdx}`
      const pathCap = Math.min(8 * 1024, Math.max(128, Math.floor(remaining / 4)))
      const path = clipUtf8Bytes(item.path ?? "", pathCap)
      const callEv: SyncEventPayload = {
        kind: "tool_call",
        toolId,
        toolName: "Read",
        toolArgs: path,
        createdMs: params.createdMs + seqIdx
      }
      const resultEv: SyncEventPayload = {
        kind: "tool_result",
        toolId,
        toolName: "Read",
        text: path,
        failed: item.found === false,
        createdMs: params.createdMs + seqIdx
      }
      const pairBytes = estimateSyncEventBytes(callEv) + estimateSyncEventBytes(resultEv)
      if (usedBytes + pairBytes <= activityBudget) {
        events.push(callEv, resultEv)
        usedBytes += pairBytes
      }
    } else if (item.kind === "subagent") {
      const toolId = item.id || `subagent-${seqIdx}`
      const argsPayload = JSON.stringify({
        ...(item.subagentId ? { sessionId: item.subagentId } : {}),
        ...(item.agent ? { agent: item.agent } : {}),
        ...(item.description ? { description: item.description } : {}),
        ...(item.directory ? { directory: item.directory } : {}),
        ...(item.status ? { status: item.status } : {})
      })
      const callEv: SyncEventPayload = {
        kind: "tool_call",
        toolId,
        toolName: "subagent",
        toolArgs: clipUtf8Bytes(argsPayload, 4 * 1024),
        createdMs: params.createdMs + seqIdx
      }
      const outCap = Math.min(perCommandOutputCap, Math.max(512, remaining - 512))
      const resultEv: SyncEventPayload = {
        kind: "tool_result",
        toolId,
        toolName: "subagent",
        text: clipUtf8Bytes(item.output ?? "", outCap),
        failed: item.status === "failed" || item.status === "error",
        createdMs: params.createdMs + seqIdx
      }
      const pairBytes = estimateSyncEventBytes(callEv) + estimateSyncEventBytes(resultEv)
      if (usedBytes + pairBytes <= activityBudget) {
        events.push(callEv, resultEv)
        usedBytes += pairBytes
      }
    }
  }

  events.push(terminalEvent)
  return events
}
