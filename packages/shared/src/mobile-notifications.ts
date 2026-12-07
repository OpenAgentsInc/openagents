import { Schema } from "effect"

export const MobilePushPlatform = Schema.Literals(["ios", "android"])
export type MobilePushPlatform = typeof MobilePushPlatform.Type

export const ApsEnvironment = Schema.Literals(["sandbox", "production"])
export type ApsEnvironment = typeof ApsEnvironment.Type

export const NotificationTriggerKind = Schema.Literals([
  "approval_pending",
  "waiting_on_user",
  "ready_for_review",
  "turn_completed",
  "turn_failed",
  "turn_started",
  "turn_cancelled",
  "resolved"
])
export type NotificationTriggerKind = typeof NotificationTriggerKind.Type

export const NotificationActivityPhase = Schema.Literals([
  "running",
  "waiting_for_approval",
  "waiting_on_user",
  "ready_for_review",
  "completed",
  "failed",
  "cancelled",
  "resolved"
])
export type NotificationActivityPhase = typeof NotificationActivityPhase.Type

export const NotificationPreferences = Schema.Struct({
  notificationsEnabled: Schema.Boolean,
  liveActivitiesEnabled: Schema.Boolean,
  notifyOnApproval: Schema.Boolean,
  notifyOnQuestion: Schema.Boolean,
  notifyOnCompletion: Schema.Boolean,
  notifyOnFailure: Schema.Boolean,
  quietHoursEnabled: Schema.Boolean,
  quietHoursStartMinute: Schema.Number,
  quietHoursEndMinute: Schema.Number,
  utcOffsetMinutes: Schema.Number,
  timezone: Schema.optional(Schema.String)
})
export type NotificationPreferences = typeof NotificationPreferences.Type

export const NotificationPreferencesPatch = Schema.Struct({
  notificationsEnabled: Schema.optional(Schema.Boolean),
  liveActivitiesEnabled: Schema.optional(Schema.Boolean),
  notifyOnApproval: Schema.optional(Schema.Boolean),
  notifyOnQuestion: Schema.optional(Schema.Boolean),
  notifyOnCompletion: Schema.optional(Schema.Boolean),
  notifyOnFailure: Schema.optional(Schema.Boolean),
  quietHoursEnabled: Schema.optional(Schema.Boolean),
  quietHoursStartMinute: Schema.optional(Schema.Number),
  quietHoursEndMinute: Schema.optional(Schema.Number),
  utcOffsetMinutes: Schema.optional(Schema.Number),
  timezone: Schema.optional(Schema.NullOr(Schema.String))
})
export type NotificationPreferencesPatch = typeof NotificationPreferencesPatch.Type

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  notificationsEnabled: true,
  liveActivitiesEnabled: true,
  notifyOnApproval: true,
  notifyOnQuestion: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
  quietHoursEnabled: false,
  quietHoursStartMinute: 22 * 60,
  quietHoursEndMinute: 7 * 60,
  utcOffsetMinutes: 0
}

export const MobilePushDevicePublic = Schema.Struct({
  deviceId: Schema.String,
  platform: MobilePushPlatform,
  deviceName: Schema.NullOr(Schema.String),
  appVersion: Schema.NullOr(Schema.String),
  bundleId: Schema.NullOr(Schema.String),
  apsEnvironment: Schema.NullOr(ApsEnvironment),
  hasPushToken: Schema.Boolean,
  pushTokenSuffix: Schema.NullOr(Schema.String),
  hasLiveActivityPushToStartToken: Schema.Boolean,
  hasLiveActivityUpdateToken: Schema.Boolean,
  liveActivityId: Schema.NullOr(Schema.String),
  preferences: NotificationPreferences,
  lastSeenMs: Schema.Number,
  updatedMs: Schema.Number
})
export type MobilePushDevicePublic = typeof MobilePushDevicePublic.Type

export const MobilePushSettingsResult = Schema.Struct({
  preferences: NotificationPreferences,
  devices: Schema.Array(MobilePushDevicePublic),
  updatedAtMs: Schema.Number
})
export type MobilePushSettingsResult = typeof MobilePushSettingsResult.Type

export const RegisterMobilePushDeviceRequest = Schema.Struct({
  deviceId: Schema.String,
  platform: MobilePushPlatform,
  deviceName: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.String),
  bundleId: Schema.optional(Schema.String),
  apsEnvironment: Schema.optional(ApsEnvironment),
  pushToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityPushToStartToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityUpdateToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityId: Schema.optional(Schema.NullOr(Schema.String)),
  preferences: Schema.optional(NotificationPreferencesPatch)
})
export type RegisterMobilePushDeviceRequest = typeof RegisterMobilePushDeviceRequest.Type

export const RotateMobilePushTokensRequest = Schema.Struct({
  pushToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityPushToStartToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityUpdateToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityId: Schema.optional(Schema.NullOr(Schema.String)),
  apsEnvironment: Schema.optional(ApsEnvironment),
  bundleId: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.String)
})
export type RotateMobilePushTokensRequest = typeof RotateMobilePushTokensRequest.Type

export const UpdateMobilePushPreferencesRequest = Schema.Struct({
  deviceId: Schema.optional(Schema.String),
  preferences: NotificationPreferencesPatch
})
export type UpdateMobilePushPreferencesRequest = typeof UpdateMobilePushPreferencesRequest.Type

export const LiveActivityRow = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  threadTitle: Schema.String,
  projectTitle: Schema.NullOr(Schema.String),
  phase: NotificationActivityPhase,
  status: Schema.String,
  detail: Schema.NullOr(Schema.String),
  deepLink: Schema.String,
  updatedAtMs: Schema.Number
})
export type LiveActivityRow = typeof LiveActivityRow.Type

export const LiveActivityAggregateState = Schema.Struct({
  title: Schema.String,
  subtitle: Schema.String,
  activeCount: Schema.Number,
  waitingCount: Schema.Number,
  activities: Schema.Array(LiveActivityRow),
  updatedAtMs: Schema.Number
})
export type LiveActivityAggregateState = typeof LiveActivityAggregateState.Type

export const clampMinuteOfDay = (raw: number | undefined, fallback: number): number => {
  if (raw === undefined || !Number.isFinite(raw)) return fallback
  const floored = Math.floor(raw)
  return ((floored % 1440) + 1440) % 1440
}

export const clampUtcOffsetMinutes = (raw: number | undefined, fallback: number): number => {
  if (raw === undefined || !Number.isFinite(raw)) return fallback
  return Math.max(-720, Math.min(840, Math.trunc(raw)))
}

export const normalizeNotificationPreferences = (
  base: NotificationPreferences,
  patch?: NotificationPreferencesPatch | undefined
): NotificationPreferences => {
  const nextTimezone =
    patch?.timezone === null
      ? undefined
      : typeof patch?.timezone === "string" && patch.timezone.trim().length > 0
        ? patch.timezone.trim().slice(0, 80)
        : base.timezone
  return {
    notificationsEnabled: patch?.notificationsEnabled ?? base.notificationsEnabled,
    liveActivitiesEnabled: patch?.liveActivitiesEnabled ?? base.liveActivitiesEnabled,
    notifyOnApproval: patch?.notifyOnApproval ?? base.notifyOnApproval,
    notifyOnQuestion: patch?.notifyOnQuestion ?? base.notifyOnQuestion,
    notifyOnCompletion: patch?.notifyOnCompletion ?? base.notifyOnCompletion,
    notifyOnFailure: patch?.notifyOnFailure ?? base.notifyOnFailure,
    quietHoursEnabled: patch?.quietHoursEnabled ?? base.quietHoursEnabled,
    quietHoursStartMinute: clampMinuteOfDay(
      patch?.quietHoursStartMinute,
      base.quietHoursStartMinute
    ),
    quietHoursEndMinute: clampMinuteOfDay(patch?.quietHoursEndMinute, base.quietHoursEndMinute),
    utcOffsetMinutes: clampUtcOffsetMinutes(patch?.utcOffsetMinutes, base.utcOffsetMinutes),
    ...(nextTimezone !== undefined ? { timezone: nextTimezone } : {})
  }
}

export const formatMinuteOfDay = (minuteOfDay: number): string => {
  const safe = clampMinuteOfDay(minuteOfDay, 0)
  const hh = Math.floor(safe / 60)
  const mm = safe % 60
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
}

export const buildNotificationDeepLink = (input: {
  readonly conversationId: string
  readonly projectId?: string | null | undefined
}): string => {
  const convId = input.conversationId.trim()
  const projId = (input.projectId ?? "").trim()
  if (projId.length > 0 && convId.length > 0) {
    return `openagents://projects/${encodeURIComponent(projId)}/threads/${encodeURIComponent(convId)}`
  }
  if (convId.length > 0) {
    return `openagents://chat/${encodeURIComponent(convId)}`
  }
  return "openagents://"
}

export type ParsedOpenAgentsDeepLink =
  | { readonly kind: "conversation"; readonly conversationId: string }
  | { readonly kind: "project_thread"; readonly projectId: string; readonly conversationId: string }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "settings"; readonly section?: string | undefined }
  | { readonly kind: "environments" }
  | { readonly kind: "machine"; readonly hostId: string }
  | {
      readonly kind: "pair"
      readonly code?: string | undefined
      readonly localOrigin?: string | undefined
      readonly endpointId?: string | undefined
    }
  | { readonly kind: "unknown" }

export const parseOpenAgentsDeepLink = (rawUrl: string): ParsedOpenAgentsDeepLink => {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return { kind: "unknown" }
  const normalized = trimmed.startsWith("openagents://")
    ? trimmed
    : trimmed.startsWith("/")
      ? `openagents://${trimmed.replace(/^\/+/, "")}`
      : trimmed
  if (!normalized.toLowerCase().startsWith("openagents://")) {
    return { kind: "unknown" }
  }
  const rest = normalized.slice("openagents://".length).split(/[?#]/)[0] ?? ""
  const segments = rest
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (segments.length === 0) return { kind: "unknown" }

  const decodeSeg = (seg: string): string => {
    try {
      return decodeURIComponent(seg)
    } catch {
      return seg
    }
  }

  if (segments[0] === "chat" && segments.length >= 2) {
    return { kind: "conversation", conversationId: decodeSeg(segments[1]!) }
  }
  if (segments[0] === "projects" && segments.length >= 4 && segments[2] === "threads") {
    return {
      kind: "project_thread",
      projectId: decodeSeg(segments[1]!),
      conversationId: decodeSeg(segments[3]!)
    }
  }
  if (segments[0] === "projects" && segments.length >= 2) {
    return { kind: "project", projectId: decodeSeg(segments[1]!) }
  }
  if (segments[0] === "settings") {
    return {
      kind: "settings",
      ...(segments[1] ? { section: decodeSeg(segments[1]) } : {})
    }
  }
  if (segments[0] === "environments") {
    return { kind: "environments" }
  }
  if (segments[0] === "machines" && segments.length >= 2) {
    return { kind: "machine", hostId: decodeSeg(segments[1]!) }
  }
  if (segments[0] === "pair") {
    const queryPart = normalized.includes("?") ? normalized.slice(normalized.indexOf("?") + 1).split("#")[0] ?? "" : ""
    const params = new URLSearchParams(queryPart)
    const code = params.get("code")?.trim() || undefined
    const localOrigin = params.get("localOrigin")?.trim() || undefined
    const endpointId = params.get("endpointId")?.trim() || undefined
    return {
      kind: "pair",
      ...(code ? { code } : {}),
      ...(localOrigin ? { localOrigin } : {}),
      ...(endpointId ? { endpointId } : {})
    }
  }
  return { kind: "unknown" }
}
