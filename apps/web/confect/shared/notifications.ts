import * as Schema from "effect/Schema";

export const MobilePushPlatformSchema = Schema.Literals(["ios", "android"]);
export type MobilePushPlatform = typeof MobilePushPlatformSchema.Type;

export const ApsEnvironmentSchema = Schema.Literals(["sandbox", "production"]);
export type ApsEnvironment = typeof ApsEnvironmentSchema.Type;

export const NotificationTriggerKindSchema = Schema.Literals([
  "approval_pending",
  "waiting_on_user",
  "ready_for_review",
  "turn_completed",
  "turn_failed",
  "turn_started",
  "turn_cancelled",
  "resolved",
]);
export type NotificationTriggerKind = typeof NotificationTriggerKindSchema.Type;

export const NotificationActivityPhaseSchema = Schema.Literals([
  "running",
  "waiting_for_approval",
  "waiting_on_user",
  "ready_for_review",
  "completed",
  "failed",
  "cancelled",
  "resolved",
]);
export type NotificationActivityPhase =
  typeof NotificationActivityPhaseSchema.Type;

export const NotificationDispatchStatusSchema = Schema.Literals([
  "coalescing",
  "queued",
  "dispatched",
  "suppressed",
  "failed",
]);
export type NotificationDispatchStatus =
  typeof NotificationDispatchStatusSchema.Type;

export const NotificationPreferencesSchema = Schema.Struct({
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
  timezone: Schema.optional(Schema.String),
});
export type NotificationPreferences = typeof NotificationPreferencesSchema.Type;

export const NotificationPreferencesPatchSchema = Schema.Struct({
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
  timezone: Schema.optional(Schema.NullOr(Schema.String)),
});
export type NotificationPreferencesPatch =
  typeof NotificationPreferencesPatchSchema.Type;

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
  utcOffsetMinutes: 0,
};

export const NOTIFICATION_COALESCE_WINDOW_MS = 1_500;
export const NOTIFICATION_DEDUPE_WINDOW_MS = 5 * 60 * 1_000;
export const NOTIFICATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
export const MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS = 15_000;
export const LIVE_ACTIVITY_FRESHLY_ARMED_GRACE_MS = 2 * 60 * 1_000;
export const LIVE_ACTIVITY_RUNNING_TTL_MS = 2 * 60 * 60 * 1_000;
export const LIVE_ACTIVITY_WAITING_TTL_MS = 24 * 60 * 60 * 1_000;
export const LIVE_ACTIVITY_TERMINAL_RETENTION_MS = 15 * 60 * 1_000;
export const LIVE_ACTIVITY_STALE_AFTER_SECONDS = 10 * 60;
export const LIVE_ACTIVITY_DISMISS_AFTER_SECONDS = 5 * 60;
export const LIVE_ACTIVITY_CONTENTLESS_DISMISS_SECONDS = 15;
export const MAX_LIVE_ACTIVITY_ROWS = 5;
export const MAX_LIVE_ACTIVITY_PAYLOAD_BYTES = 4_096;
export const MAX_NOTIFICATION_TEXT_LENGTH = 120;
export const MAX_NOTIFICATION_DETAIL_LENGTH = 160;
export const DEFAULT_IOS_BUNDLE_ID = "com.openagents.ios";
export const LIVE_ACTIVITY_ATTRIBUTES_TYPE = "OpenAgentsActivityAttributes";

export const PERMANENT_APNS_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

export interface LiveActivityRow {
  readonly conversationId: string;
  readonly projectId: string | null;
  readonly threadTitle: string;
  readonly projectTitle: string | null;
  readonly phase: NotificationActivityPhase;
  readonly status: string;
  readonly detail: string | null;
  readonly deepLink: string;
  readonly updatedAtMs: number;
}

export interface LiveActivityAggregateState {
  readonly title: string;
  readonly subtitle: string;
  readonly activeCount: number;
  readonly waitingCount: number;
  readonly activities: ReadonlyArray<LiveActivityRow>;
  readonly updatedAtMs: number;
}

export const clampMinuteOfDay = (
  raw: number | undefined,
  fallback: number,
): number => {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  const floored = Math.floor(raw);
  return ((floored % 1440) + 1440) % 1440;
};

export const clampUtcOffsetMinutes = (
  raw: number | undefined,
  fallback: number,
): number => {
  if (raw === undefined || !Number.isFinite(raw)) return fallback;
  return Math.max(-720, Math.min(840, Math.trunc(raw)));
};

export const normalizeNotificationPreferences = (
  base: NotificationPreferences,
  patch?: NotificationPreferencesPatch | undefined,
): NotificationPreferences => {
  const nextTimezone =
    patch?.timezone === null
      ? undefined
      : typeof patch?.timezone === "string" && patch.timezone.trim().length > 0
        ? patch.timezone.trim().slice(0, 80)
        : base.timezone;
  return {
    notificationsEnabled:
      patch?.notificationsEnabled ?? base.notificationsEnabled,
    liveActivitiesEnabled:
      patch?.liveActivitiesEnabled ?? base.liveActivitiesEnabled,
    notifyOnApproval: patch?.notifyOnApproval ?? base.notifyOnApproval,
    notifyOnQuestion: patch?.notifyOnQuestion ?? base.notifyOnQuestion,
    notifyOnCompletion: patch?.notifyOnCompletion ?? base.notifyOnCompletion,
    notifyOnFailure: patch?.notifyOnFailure ?? base.notifyOnFailure,
    quietHoursEnabled: patch?.quietHoursEnabled ?? base.quietHoursEnabled,
    quietHoursStartMinute: clampMinuteOfDay(
      patch?.quietHoursStartMinute,
      base.quietHoursStartMinute,
    ),
    quietHoursEndMinute: clampMinuteOfDay(
      patch?.quietHoursEndMinute,
      base.quietHoursEndMinute,
    ),
    utcOffsetMinutes: clampUtcOffsetMinutes(
      patch?.utcOffsetMinutes,
      base.utcOffsetMinutes,
    ),
    ...(nextTimezone !== undefined ? { timezone: nextTimezone } : {}),
  };
};

export const truncateNotificationText = (
  value: string,
  maxLength: number,
): string => {
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length <= maxLength) return trimmed;
  if (maxLength <= 3) return trimmed.slice(0, Math.max(0, maxLength));
  return (
    trimmed
      .slice(0, maxLength - 3)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd() + "..."
  );
};

export const buildDeepLink = (input: {
  readonly conversationId: string;
  readonly projectId?: string | null | undefined;
}): string => {
  const convId = input.conversationId.trim();
  const projId = (input.projectId ?? "").trim();
  if (projId.length > 0 && convId.length > 0) {
    return `openagents://projects/${encodeURIComponent(projId)}/threads/${encodeURIComponent(convId)}`;
  }
  if (convId.length > 0) {
    return `openagents://chat/${encodeURIComponent(convId)}`;
  }
  return "openagents://";
};

export const triggerPriority = (trigger: NotificationTriggerKind): number => {
  switch (trigger) {
    case "approval_pending":
      return 100;
    case "waiting_on_user":
      return 90;
    case "turn_failed":
      return 80;
    case "ready_for_review":
      return 70;
    case "turn_completed":
      return 60;
    case "turn_cancelled":
      return 40;
    case "resolved":
      return 30;
    case "turn_started":
      return 10;
  }
};

export const phaseForTrigger = (
  trigger: NotificationTriggerKind,
): NotificationActivityPhase => {
  switch (trigger) {
    case "approval_pending":
      return "waiting_for_approval";
    case "waiting_on_user":
      return "waiting_on_user";
    case "ready_for_review":
      return "ready_for_review";
    case "turn_completed":
      return "completed";
    case "turn_failed":
      return "failed";
    case "turn_cancelled":
      return "cancelled";
    case "resolved":
      return "resolved";
    case "turn_started":
      return "running";
  }
};

export const statusLabelForPhase = (
  phase: NotificationActivityPhase,
): string => {
  switch (phase) {
    case "waiting_for_approval":
      return "Approval required";
    case "waiting_on_user":
      return "Needs your input";
    case "ready_for_review":
      return "Ready for review";
    case "completed":
      return "Finished";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "resolved":
      return "Resolved";
    case "running":
      return "Working";
  }
};

export const isAlertableTrigger = (
  trigger: NotificationTriggerKind,
): boolean =>
  trigger === "approval_pending" ||
  trigger === "waiting_on_user" ||
  trigger === "ready_for_review" ||
  trigger === "turn_completed" ||
  trigger === "turn_failed";

export const isAttentionPhase = (phase: NotificationActivityPhase): boolean =>
  phase === "waiting_for_approval" || phase === "waiting_on_user";

export const isTriggerAllowedByPreferences = (
  prefs: NotificationPreferences,
  trigger: NotificationTriggerKind,
): boolean => {
  if (!prefs.notificationsEnabled) return false;
  switch (trigger) {
    case "approval_pending":
      return prefs.notifyOnApproval;
    case "waiting_on_user":
      return prefs.notifyOnQuestion;
    case "ready_for_review":
    case "turn_completed":
      return prefs.notifyOnCompletion;
    case "turn_failed":
      return prefs.notifyOnFailure;
    case "turn_started":
    case "turn_cancelled":
    case "resolved":
      return false;
  }
};

const localMinuteOfDay = (
  nowMs: number,
  prefs: Pick<NotificationPreferences, "utcOffsetMinutes" | "timezone">,
): number => {
  if (prefs.timezone && prefs.timezone.trim().length > 0) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: prefs.timezone.trim(),
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(nowMs));
      const hourStr = parts.find((p) => p.type === "hour")?.value;
      const minStr = parts.find((p) => p.type === "minute")?.value;
      const hour = hourStr !== undefined ? Number(hourStr) : Number.NaN;
      const minute = minStr !== undefined ? Number(minStr) : Number.NaN;
      if (Number.isFinite(hour) && Number.isFinite(minute)) {
        return clampMinuteOfDay((hour % 24) * 60 + minute, 0);
      }
    } catch {
      // Fallback to explicit numeric UTC offset when timezone string is unrecognized
    }
  }
  const shifted = new Date(
    nowMs + clampUtcOffsetMinutes(prefs.utcOffsetMinutes, 0) * 60_000,
  );
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
};

/**
 * Evaluates whether `nowMs` falls inside the device's configured quiet hours.
 * Handles both overnight ranges (e.g., 22:00 -> 07:00) and same-day ranges (e.g., 13:00 -> 15:00).
 */
export const isWithinQuietHours = (
  prefs: NotificationPreferences,
  nowMs: number,
): boolean => {
  if (!prefs.quietHoursEnabled) return false;
  const start = clampMinuteOfDay(prefs.quietHoursStartMinute, 22 * 60);
  const end = clampMinuteOfDay(prefs.quietHoursEndMinute, 7 * 60);
  if (start === end) return false;
  const current = localMinuteOfDay(nowMs, prefs);
  if (start < end) {
    return current >= start && current < end;
  }
  return current >= start || current < end;
};

/** A push body stays under 10 words. */
export const MAX_NOTIFICATION_BODY_WORDS = 9;

const NOTIFICATION_ID_PATTERN =
  /`?\b(?:[a-z][a-z0-9]{1,11}_[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})\b`?/g;

/** Removes record IDs, UUIDs and long hashes from text shown on a lock screen. */
export const stripNotificationIds = (value: string): string =>
  value
    .replace(NOTIFICATION_ID_PATTERN, " ")
    .replace(/\s+([.,:;!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** Keeps the first `maxWords` words and marks a cut with an ellipsis. */
export const clampNotificationWords = (
  value: string,
  maxWords: number,
): string => {
  const words = value.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return (
    words
      .slice(0, maxWords)
      .join(" ")
      .replace(/[\s.,:;·-]+$/, "") + "…"
  );
};

export const formatNotificationCopy = (input: {
  readonly triggerKind: NotificationTriggerKind;
  readonly threadTitle: string;
  readonly projectTitle?: string | null | undefined;
  readonly detail?: string | null | undefined;
}): { readonly title: string; readonly body: string } => {
  const cleanThread =
    truncateNotificationText(input.threadTitle, MAX_NOTIFICATION_TEXT_LENGTH) ||
    "OpenAgents";
  const cleanProject =
    input.projectTitle && input.projectTitle.trim().length > 0
      ? truncateNotificationText(input.projectTitle, 64)
      : null;
  const phase = phaseForTrigger(input.triggerKind);
  const status = statusLabelForPhase(phase);

  // A push body is one sentence under 10 words with no IDs. A failure never
  // carries the raw error, so stacks and paths stay off the lock screen.
  const cleanDetail =
    input.triggerKind === "turn_failed"
      ? "The run failed."
      : input.detail && input.detail.trim().length > 0
        ? clampNotificationWords(
            stripNotificationIds(input.detail),
            MAX_NOTIFICATION_BODY_WORDS,
          )
        : "";

  const body =
    cleanDetail.length > 0
      ? truncateNotificationText(cleanDetail, MAX_NOTIFICATION_DETAIL_LENGTH)
      : cleanProject
        ? clampNotificationWords(
            `${status}: ${cleanProject}`,
            MAX_NOTIFICATION_BODY_WORDS,
          )
        : status;

  return { title: cleanThread, body };
};

const phaseSortWeight = (phase: NotificationActivityPhase): number => {
  switch (phase) {
    case "waiting_for_approval":
      return 0;
    case "waiting_on_user":
      return 1;
    case "running":
      return 2;
    case "failed":
      return 3;
    case "ready_for_review":
      return 4;
    case "completed":
      return 5;
    case "cancelled":
    case "resolved":
      return 6;
  }
};

export const isActivityExpired = (
  phase: NotificationActivityPhase,
  updatedAtMs: number,
  nowMs: number,
): boolean => {
  if (phase === "resolved" || phase === "cancelled") return true;
  const age = Math.max(0, nowMs - updatedAtMs);
  if (phase === "running") return age > LIVE_ACTIVITY_RUNNING_TTL_MS;
  if (phase === "waiting_for_approval" || phase === "waiting_on_user") {
    return age > LIVE_ACTIVITY_WAITING_TTL_MS;
  }
  return age > LIVE_ACTIVITY_TERMINAL_RETENTION_MS;
};

export const buildLiveActivityAggregate = (
  rows: ReadonlyArray<LiveActivityRow>,
  nowMs: number,
): LiveActivityAggregateState | null => {
  const visible = rows
    .filter((row) => !isActivityExpired(row.phase, row.updatedAtMs, nowMs))
    .map((row) => ({
      ...row,
      threadTitle: truncateNotificationText(
        row.threadTitle || "OpenAgents",
        MAX_NOTIFICATION_TEXT_LENGTH,
      ),
      projectTitle:
        row.projectTitle !== null
          ? truncateNotificationText(row.projectTitle, MAX_NOTIFICATION_TEXT_LENGTH)
          : null,
      status: truncateNotificationText(row.status, 40),
      detail:
        row.detail !== null
          ? truncateNotificationText(row.detail, MAX_NOTIFICATION_DETAIL_LENGTH)
          : null,
    }))
    .sort((a, b) => {
      const diff = phaseSortWeight(a.phase) - phaseSortWeight(b.phase);
      if (diff !== 0) return diff;
      return b.updatedAtMs - a.updatedAtMs;
    })
    .slice(0, MAX_LIVE_ACTIVITY_ROWS);

  if (visible.length === 0) return null;

  const activeCount = visible.filter(
    (r) =>
      r.phase === "running" ||
      r.phase === "waiting_for_approval" ||
      r.phase === "waiting_on_user",
  ).length;
  const waitingCount = visible.filter((r) => isAttentionPhase(r.phase)).length;
  const top = visible[0]!;

  const title =
    waitingCount > 1
      ? `${waitingCount} agents need attention`
      : waitingCount === 1
        ? top.threadTitle
        : activeCount > 1
          ? `${activeCount} agents working`
          : top.threadTitle;

  const subtitle =
    waitingCount > 1
      ? visible
          .filter((r) => isAttentionPhase(r.phase))
          .map((r) => r.threadTitle)
          .slice(0, 3)
          .join(", ")
      : top.projectTitle
        ? `${top.status} · ${top.projectTitle}`
        : top.status;

  return {
    title: truncateNotificationText(title, MAX_NOTIFICATION_TEXT_LENGTH),
    subtitle: truncateNotificationText(subtitle, MAX_NOTIFICATION_TEXT_LENGTH),
    activeCount,
    waitingCount,
    activities: visible,
    updatedAtMs: nowMs,
  };
};

export const shouldUpdateLiveActivity = (input: {
  readonly previousAggregate: LiveActivityAggregateState | null;
  readonly nextAggregate: LiveActivityAggregateState;
  readonly lastDeliveryMs: number | null;
  readonly nowMs: number;
}): boolean => {
  if (!input.previousAggregate) return true;
  if (
    input.previousAggregate.activeCount !== input.nextAggregate.activeCount ||
    input.previousAggregate.waitingCount !== input.nextAggregate.waitingCount
  ) {
    return true;
  }
  if (
    input.previousAggregate.activities.length !==
    input.nextAggregate.activities.length
  ) {
    return true;
  }
  const prevPhases = new Map(
    input.previousAggregate.activities.map((r) => [r.conversationId, r.phase]),
  );
  for (const row of input.nextAggregate.activities) {
    if (prevPhases.get(row.conversationId) !== row.phase) {
      return true;
    }
  }
  if (input.nextAggregate.waitingCount > 0) {
    // Only bypass interval if payload content actually changed
    const prevKey = JSON.stringify(
      input.previousAggregate.activities.map((r) => [
        r.conversationId,
        r.phase,
        r.status,
        r.detail,
      ]),
    );
    const nextKey = JSON.stringify(
      input.nextAggregate.activities.map((r) => [
        r.conversationId,
        r.phase,
        r.status,
        r.detail,
      ]),
    );
    if (prevKey !== nextKey) return true;
    return false;
  }
  if (
    input.lastDeliveryMs === null ||
    input.nowMs - input.lastDeliveryMs >= MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS
  ) {
    const prevWithoutTs = { ...input.previousAggregate, updatedAtMs: 0 };
    const nextWithoutTs = { ...input.nextAggregate, updatedAtMs: 0 };
    return JSON.stringify(prevWithoutTs) !== JSON.stringify(nextWithoutTs);
  }
  return false;
};

const utf8Bytes = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

export interface ApnsLiveActivityAlert {
  readonly title: string;
  readonly body: string;
}

export const buildApnsLiveActivityPayload = (input: {
  readonly event: "start" | "update" | "end";
  readonly aggregate: LiveActivityAggregateState | null;
  readonly alert?: ApnsLiveActivityAlert | null | undefined;
  readonly nowEpochSeconds: number;
}): {
  readonly priority: "5" | "10";
  readonly payload: Record<string, unknown>;
} => {
  const make = (
    agg: LiveActivityAggregateState | null,
    alert: ApnsLiveActivityAlert | null,
  ): Record<string, unknown> => {
    const alertPart = alert
      ? {
          alert: {
            title: alert.title,
            body: alert.body,
            sound: "default",
          },
        }
      : {};

    if (input.event === "end") {
      return {
        aps: {
          timestamp: input.nowEpochSeconds,
          event: "end",
          ...(agg !== null ? { "content-state": agg } : {}),
          ...alertPart,
          "dismissal-date":
            input.nowEpochSeconds +
            (agg !== null
              ? LIVE_ACTIVITY_DISMISS_AFTER_SECONDS
              : LIVE_ACTIVITY_CONTENTLESS_DISMISS_SECONDS),
        },
      };
    }

    if (input.event === "start") {
      return {
        aps: {
          timestamp: input.nowEpochSeconds,
          event: "start",
          "attributes-type": LIVE_ACTIVITY_ATTRIBUTES_TYPE,
          attributes: {
            source: "openagents",
          },
          "content-state": agg,
          ...alertPart,
          "stale-date":
            input.nowEpochSeconds + LIVE_ACTIVITY_STALE_AFTER_SECONDS,
        },
      };
    }

    return {
      aps: {
        timestamp: input.nowEpochSeconds,
        event: "update",
        "content-state": agg,
        ...alertPart,
        "stale-date":
          input.nowEpochSeconds + LIVE_ACTIVITY_STALE_AFTER_SECONDS,
      },
    };
  };

  let currentAgg = input.aggregate;
  let currentAlert = input.alert ?? null;
  let payload = make(currentAgg, currentAlert);

  if (currentAgg !== null) {
    let rowCount = currentAgg.activities.length;
    let maxText = MAX_NOTIFICATION_TEXT_LENGTH;
    while (
      utf8Bytes(JSON.stringify(payload)) > MAX_LIVE_ACTIVITY_PAYLOAD_BYTES &&
      (rowCount > 0 || maxText > 8)
    ) {
      if (maxText > 8) {
        maxText = Math.max(8, Math.floor(maxText * 0.8));
      } else {
        rowCount -= 1;
        maxText = MAX_NOTIFICATION_TEXT_LENGTH;
      }
      currentAgg = {
        ...currentAgg,
        title: truncateNotificationText(currentAgg.title, maxText),
        subtitle: truncateNotificationText(currentAgg.subtitle, maxText),
        activities: currentAgg.activities.slice(0, rowCount).map((row) => ({
          ...row,
          threadTitle: truncateNotificationText(row.threadTitle, maxText),
          projectTitle:
            row.projectTitle !== null
              ? truncateNotificationText(row.projectTitle, maxText)
              : null,
          detail:
            row.detail !== null
              ? truncateNotificationText(row.detail, maxText)
              : null,
        })),
      };
      if (currentAlert !== null) {
        currentAlert = {
          title: truncateNotificationText(currentAlert.title, maxText),
          body: truncateNotificationText(currentAlert.body, maxText),
        };
      }
      payload = make(currentAgg, currentAlert);
    }
  }

  const priority: "5" | "10" =
    input.event === "update" && currentAlert === null ? "5" : "10";
  return { priority, payload };
};

export const buildApnsAlertPayload = (input: {
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  readonly projectId: string | null;
  readonly turnId: string | null;
  readonly triggerKind: NotificationTriggerKind;
  readonly phase: NotificationActivityPhase;
  readonly deepLink: string;
  readonly ticket?: number | undefined;
}): Record<string, unknown> => ({
  aps: {
    alert: {
      title: truncateNotificationText(input.title, MAX_NOTIFICATION_TEXT_LENGTH),
      body: truncateNotificationText(input.body, MAX_NOTIFICATION_DETAIL_LENGTH),
    },
    sound: "default",
    "thread-id": input.conversationId,
    "interruption-level":
      input.triggerKind === "approval_pending" ||
      input.triggerKind === "waiting_on_user"
        ? "time-sensitive"
        : "active",
  },
  openagents: {
    conversationId: input.conversationId,
    projectId: input.projectId,
    turnId: input.turnId,
    triggerKind: input.triggerKind,
    phase: input.phase,
    deepLink: input.deepLink,
    ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
  },
});

export const buildFcmMessagePayload = (input: {
  readonly token: string;
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  readonly projectId: string | null;
  readonly turnId: string | null;
  readonly triggerKind: NotificationTriggerKind;
  readonly phase: NotificationActivityPhase;
  readonly deepLink: string;
  readonly alert: boolean;
  readonly aggregate: LiveActivityAggregateState | null;
  readonly nowMs: number;
}): Record<string, unknown> => ({
  message: {
    token: input.token,
    ...(input.alert
      ? {
          notification: {
            title: truncateNotificationText(
              input.title,
              MAX_NOTIFICATION_TEXT_LENGTH,
            ),
            body: truncateNotificationText(
              input.body,
              MAX_NOTIFICATION_DETAIL_LENGTH,
            ),
          },
        }
      : {}),
    android: {
      priority: input.alert ? "HIGH" : "NORMAL",
      collapse_key: `oa_${input.conversationId.slice(0, 48)}`,
    },
    data: {
      openagents_kind: "agent_activity",
      conversation_id: input.conversationId,
      project_id: input.projectId ?? "",
      turn_id: input.turnId ?? "",
      trigger_kind: input.triggerKind,
      phase: input.phase,
      deep_link: input.deepLink,
      updated_at_ms: String(input.nowMs),
      active_count: String(input.aggregate?.activeCount ?? 0),
      waiting_count: String(input.aggregate?.waitingCount ?? 0),
    },
  },
});

export interface OpaqueWakePushPayload {
  readonly mode: "opaque_wake";
  readonly conversationId: string;
  readonly eventSeq: number;
  readonly triggerKind: NotificationTriggerKind;
}

/**
 * Builds the strictly zero-plaintext opaque wake payload for `e2ee_pq` conversations
 * and `ciphertextEnvelope` events. Never includes `threadTitle`, `ev.text`, or `ev.toolName`.
 */
export const buildOpaqueWakePayload = (input: {
  readonly conversationId: string;
  readonly eventSeq: number;
  readonly triggerKind: NotificationTriggerKind;
}): OpaqueWakePushPayload => ({
  mode: "opaque_wake",
  conversationId: input.conversationId,
  eventSeq: input.eventSeq,
  triggerKind: input.triggerKind,
});

export const buildApnsOpaqueWakePayload = (input: {
  readonly conversationId: string;
  readonly eventSeq: number;
  readonly triggerKind: NotificationTriggerKind;
}): Record<string, unknown> => ({
  aps: {
    "content-available": 1,
    "mutable-content": 1,
    "thread-id": input.conversationId,
  },
  openagents: buildOpaqueWakePayload(input),
});

export const buildFcmOpaqueWakePayload = (input: {
  readonly token: string;
  readonly conversationId: string;
  readonly eventSeq: number;
  readonly triggerKind: NotificationTriggerKind;
}): Record<string, unknown> => ({
  message: {
    token: input.token,
    android: {
      priority: "HIGH",
      collapse_key: `oa_${input.conversationId.slice(0, 48)}`,
    },
    data: {
      mode: "opaque_wake",
      conversationId: input.conversationId,
      eventSeq: String(input.eventSeq),
      triggerKind: input.triggerKind,
    },
  },
});

export const buildResolvedApnsAlertPayload = (input: {
  readonly deliveryMode?: "standard" | "opaque_wake" | undefined;
  readonly eventSeq?: number | null | undefined;
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  readonly projectId: string | null;
  readonly turnId: string | null;
  readonly triggerKind: NotificationTriggerKind;
  readonly phase: NotificationActivityPhase;
  readonly deepLink: string;
  readonly ticket?: number | undefined;
}): {
  readonly pushType: "alert" | "background";
  readonly priority: "5" | "10";
  readonly payload: Record<string, unknown>;
} => {
  if (input.deliveryMode === "opaque_wake") {
    return {
      pushType: "background",
      priority: "5",
      payload: buildApnsOpaqueWakePayload({
        conversationId: input.conversationId,
        eventSeq: input.eventSeq ?? 0,
        triggerKind: input.triggerKind,
      }),
    };
  }
  return {
    pushType: "alert",
    priority: "10",
    payload: buildApnsAlertPayload(input),
  };
};

export const buildResolvedFcmMessagePayload = (input: {
  readonly deliveryMode?: "standard" | "opaque_wake" | undefined;
  readonly eventSeq?: number | null | undefined;
  readonly token: string;
  readonly title: string;
  readonly body: string;
  readonly conversationId: string;
  readonly projectId: string | null;
  readonly turnId: string | null;
  readonly triggerKind: NotificationTriggerKind;
  readonly phase: NotificationActivityPhase;
  readonly deepLink: string;
  readonly alert: boolean;
  readonly aggregate: LiveActivityAggregateState | null;
  readonly nowMs: number;
}): Record<string, unknown> => {
  if (input.deliveryMode === "opaque_wake") {
    return buildFcmOpaqueWakePayload({
      token: input.token,
      conversationId: input.conversationId,
      eventSeq: input.eventSeq ?? 0,
      triggerKind: input.triggerKind,
    });
  }
  return buildFcmMessagePayload(input);
};

export const maskTokenSuffix = (token: string | undefined): string | null => {
  if (!token) return null;
  const trimmed = token.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= 8 ? trimmed : `…${trimmed.slice(-8)}`;
};
