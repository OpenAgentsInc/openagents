import { createHash } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import type { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import {
  buildNotificationDeepLink,
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationPreferences,
  type ApsEnvironment,
  type MobilePushDevicePublic,
  type MobilePushPlatform,
  type MobilePushSettingsResult,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
  type NotificationTriggerKind,
  type RegisterMobilePushDeviceRequest,
  type RotateMobilePushTokensRequest
} from "@openagentsinc/shared/mobile-notifications.ts"
import {
  ConvexAdminClient,
  ConvexAdminError,
  resolveConvexAdminEnv,
  type ConvexAdminClientApi
} from "./ConvexAdminClient.ts"
import {
  shouldDeliverUserPushNotification,
  type WorkingHoursSchedule
} from "./slack/SlackObjectLinksAndAnalytics.ts"

export { shouldDeliverUserPushNotification, type WorkingHoursSchedule }

export class MobilePushError {
  readonly _tag = "MobilePushError"
  readonly message: string
  readonly status: number
  readonly code: string
  constructor(message: string, status = 500, code = "mobile_push_error") {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface MobilePushTransitionInput {
  readonly accountId: string
  readonly conversationId: string
  readonly projectId?: string | undefined
  readonly turnId?: string | undefined
  readonly ticket?: number | undefined
  readonly threadTitle: string
  readonly projectTitle?: string | undefined
  readonly triggerKind: NotificationTriggerKind
  readonly detail?: string | undefined
  readonly discriminator?: string | undefined
  readonly nowMs?: number | undefined
  readonly coalesceWindowMs?: number | undefined
}

export interface MobilePushTransitionResult {
  readonly action: "queued" | "coalesced" | "deduped" | "no_devices"
  readonly dispatchId: string | null
  readonly coalescedCount: number
}

export interface RecordedMobilePushTransition {
  readonly dispatchId: string
  readonly accountId: string
  readonly conversationId: string
  readonly projectId: string | null
  readonly turnId: string | null
  readonly ticket: number | null
  readonly threadTitle: string
  readonly triggerKind: NotificationTriggerKind
  readonly detail: string | null
  readonly deepLink: string
  readonly createdAtMs: number
}

export interface MobilePushServiceApi {
  readonly mode: "convex" | "memory"
  readonly getSettings: (
    accountId: string
  ) => Effect.Effect<MobilePushSettingsResult, MobilePushError>
  readonly registerDevice: (
    accountId: string,
    input: RegisterMobilePushDeviceRequest
  ) => Effect.Effect<MobilePushDevicePublic, MobilePushError>
  readonly rotateTokens: (
    accountId: string,
    deviceId: string,
    input: RotateMobilePushTokensRequest
  ) => Effect.Effect<MobilePushDevicePublic, MobilePushError>
  readonly updatePreferences: (
    accountId: string,
    input: {
      readonly deviceId?: string | undefined
      readonly preferences: NotificationPreferencesPatch
    }
  ) => Effect.Effect<MobilePushSettingsResult, MobilePushError>
  readonly unregisterDevice: (
    accountId: string,
    deviceId: string
  ) => Effect.Effect<{ readonly removed: boolean }, MobilePushError>
  readonly notifyStateTransition: (
    input: MobilePushTransitionInput
  ) => Effect.Effect<MobilePushTransitionResult, MobilePushError>
  readonly listRecordedTransitions: (
    accountId: string,
    opts?: { readonly conversationId?: string | undefined; readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<RecordedMobilePushTransition>, MobilePushError>
}

interface MemoryDeviceRecord {
  readonly accountId: string
  readonly deviceId: string
  readonly platform: MobilePushPlatform
  readonly deviceName?: string | undefined
  readonly appVersion?: string | undefined
  readonly bundleId?: string | undefined
  readonly apsEnvironment?: ApsEnvironment | undefined
  readonly pushToken?: string | undefined
  readonly liveActivityPushToStartToken?: string | undefined
  readonly liveActivityUpdateToken?: string | undefined
  readonly liveActivityId?: string | undefined
  readonly preferences: NotificationPreferences
  readonly lastSeenMs: number
  readonly updatedMs: number
}

const maskSuffix = (token: string | undefined): string | null => {
  if (!token || token.trim().length === 0) return null
  const trimmed = token.trim()
  return trimmed.length <= 8 ? trimmed : `…${trimmed.slice(-8)}`
}

const toPublicMemoryDevice = (rec: MemoryDeviceRecord): MobilePushDevicePublic => ({
  deviceId: rec.deviceId,
  platform: rec.platform,
  deviceName: rec.deviceName ?? null,
  appVersion: rec.appVersion ?? null,
  bundleId: rec.bundleId ?? null,
  apsEnvironment: rec.apsEnvironment ?? null,
  hasPushToken: Boolean(rec.pushToken && rec.pushToken.length > 0),
  pushTokenSuffix: maskSuffix(rec.pushToken),
  hasLiveActivityPushToStartToken: Boolean(
    rec.liveActivityPushToStartToken && rec.liveActivityPushToStartToken.length > 0
  ),
  hasLiveActivityUpdateToken: Boolean(
    rec.liveActivityUpdateToken && rec.liveActivityUpdateToken.length > 0
  ),
  liveActivityId: rec.liveActivityId ?? null,
  preferences: rec.preferences,
  lastSeenMs: rec.lastSeenMs,
  updatedMs: rec.updatedMs
})

const mapConvexErr = (err: unknown): MobilePushError => {
  if (err instanceof MobilePushError) return err
  if (err instanceof ConvexAdminError) {
    const isClientErr =
      err.status >= 400 && err.status < 500
        ? true
        : /InvalidPushRegistrationError|not registered|deviceId/i.test(err.message)
    return new MobilePushError(
      err.message,
      isClientErr ? 400 : err.status >= 500 ? 503 : err.status,
      isClientErr ? "invalid_input" : "storage_unavailable"
    )
  }
  return new MobilePushError(
    err instanceof Error ? err.message : String(err),
    500,
    "internal_error"
  )
}

const isTriggerAllowedByPreferences = (
  prefs: NotificationPreferences,
  triggerKind: NotificationTriggerKind
): boolean => {
  if (!prefs.notificationsEnabled) return false
  switch (triggerKind) {
    case "approval_pending":
      return prefs.notifyOnApproval
    case "waiting_on_user":
      return prefs.notifyOnQuestion
    case "ready_for_review":
    case "turn_completed":
      return prefs.notifyOnCompletion
    case "turn_failed":
      return prefs.notifyOnFailure
    case "turn_started":
    case "turn_cancelled":
    case "resolved":
      return prefs.liveActivitiesEnabled
  }
}

const makeMemoryService = (): MobilePushServiceApi => {
  const devicesByKey = new Map<string, MemoryDeviceRecord>()
  const prefsByAccount = new Map<string, NotificationPreferences>()
  const transitions: Array<RecordedMobilePushTransition> = []
  const dedupeSeen = new Map<string, number>()
  const coalesceBuckets = new Map<
    string,
    { dispatchId: string; lastMs: number; count: number; transitionIndex: number }
  >()

  const keyFor = (accountId: string, deviceId: string) => `${accountId}\u0000${deviceId}`

  const listForAccount = (accountId: string): ReadonlyArray<MemoryDeviceRecord> =>
    Array.from(devicesByKey.values())
      .filter((d) => d.accountId === accountId)
      .sort((a, b) => b.updatedMs - a.updatedMs)

  const getSettingsSync = (accountId: string): MobilePushSettingsResult => {
    const list = listForAccount(accountId)
    const prefs =
      list[0]?.preferences ?? prefsByAccount.get(accountId) ?? DEFAULT_NOTIFICATION_PREFERENCES
    return {
      preferences: normalizeNotificationPreferences(prefs),
      devices: list.map(toPublicMemoryDevice),
      updatedAtMs: list[0]?.updatedMs ?? Date.now()
    }
  }

  return MobilePushService.of({
    mode: "memory",
    getSettings: (accountId) => Effect.sync(() => getSettingsSync(accountId)),
    registerDevice: (accountId, input) =>
      Effect.suspend(() => {
        const cleanDeviceId = input.deviceId.trim()
        if (cleanDeviceId.length === 0 || cleanDeviceId.length > 160) {
          return Effect.fail(
            new MobilePushError("deviceId must be between 1 and 160 characters.", 400, "invalid_input")
          )
        }
        const now = Date.now()
        const key = keyFor(accountId, cleanDeviceId)
        const existing = devicesByKey.get(key)
        const accountDefaults =
          prefsByAccount.get(accountId) ?? DEFAULT_NOTIFICATION_PREFERENCES
        const pushToken =
          input.pushToken === null
            ? undefined
            : input.pushToken !== undefined
              ? input.pushToken.trim() || undefined
              : existing?.pushToken
        const liveActivityPushToStartToken =
          input.liveActivityPushToStartToken === null
            ? undefined
            : input.liveActivityPushToStartToken !== undefined
              ? input.liveActivityPushToStartToken.trim() || undefined
              : existing?.liveActivityPushToStartToken
        const liveActivityUpdateToken =
          input.liveActivityUpdateToken === null
            ? undefined
            : input.liveActivityUpdateToken !== undefined
              ? input.liveActivityUpdateToken.trim() || undefined
              : existing?.liveActivityUpdateToken
        const liveActivityId =
          input.liveActivityId === null
            ? undefined
            : input.liveActivityId !== undefined
              ? input.liveActivityId.trim() || undefined
              : existing?.liveActivityId

        if (pushToken) {
          for (const [k, rec] of devicesByKey) {
            if (k !== key && rec.pushToken === pushToken) {
              devicesByKey.set(k, { ...rec, pushToken: undefined, updatedMs: now })
            }
          }
        }

        const next: MemoryDeviceRecord = {
          accountId,
          deviceId: cleanDeviceId,
          platform: input.platform,
          deviceName: input.deviceName?.trim() || existing?.deviceName,
          appVersion: input.appVersion?.trim() || existing?.appVersion,
          bundleId: input.bundleId?.trim() || existing?.bundleId,
          apsEnvironment: input.apsEnvironment ?? existing?.apsEnvironment,
          pushToken,
          liveActivityPushToStartToken,
          liveActivityUpdateToken,
          liveActivityId,
          preferences: normalizeNotificationPreferences(
            existing?.preferences ?? accountDefaults,
            input.preferences
          ),
          lastSeenMs: now,
          updatedMs: now
        }
        devicesByKey.set(key, next)
        return Effect.succeed(toPublicMemoryDevice(next))
      }),
    rotateTokens: (accountId, deviceId, input) =>
      Effect.suspend(() => {
        const cleanDeviceId = deviceId.trim()
        const key = keyFor(accountId, cleanDeviceId)
        const existing = devicesByKey.get(key)
        if (!existing) {
          return Effect.fail(
            new MobilePushError(`Device '${cleanDeviceId}' is not registered.`, 404, "not_found")
          )
        }
        const now = Date.now()
        const next: MemoryDeviceRecord = {
          ...existing,
          ...(input.appVersion !== undefined ? { appVersion: input.appVersion.trim() || undefined } : {}),
          ...(input.bundleId !== undefined ? { bundleId: input.bundleId.trim() || undefined } : {}),
          ...(input.apsEnvironment !== undefined ? { apsEnvironment: input.apsEnvironment } : {}),
          ...(input.pushToken !== undefined
            ? { pushToken: input.pushToken === null ? undefined : input.pushToken.trim() || undefined }
            : {}),
          ...(input.liveActivityPushToStartToken !== undefined
            ? {
                liveActivityPushToStartToken:
                  input.liveActivityPushToStartToken === null
                    ? undefined
                    : input.liveActivityPushToStartToken.trim() || undefined
              }
            : {}),
          ...(input.liveActivityUpdateToken !== undefined
            ? {
                liveActivityUpdateToken:
                  input.liveActivityUpdateToken === null
                    ? undefined
                    : input.liveActivityUpdateToken.trim() || undefined
              }
            : {}),
          ...(input.liveActivityId !== undefined
            ? {
                liveActivityId:
                  input.liveActivityId === null
                    ? undefined
                    : input.liveActivityId.trim() || undefined
              }
            : {}),
          lastSeenMs: now,
          updatedMs: now
        }
        devicesByKey.set(key, next)
        return Effect.succeed(toPublicMemoryDevice(next))
      }),
    updatePreferences: (accountId, input) =>
      Effect.sync(() => {
        const now = Date.now()
        const targetDeviceId = input.deviceId?.trim() || undefined
        if (targetDeviceId) {
          const key = keyFor(accountId, targetDeviceId)
          const existing = devicesByKey.get(key)
          if (existing) {
            devicesByKey.set(key, {
              ...existing,
              preferences: normalizeNotificationPreferences(existing.preferences, input.preferences),
              updatedMs: now
            })
          }
        } else {
          const base = prefsByAccount.get(accountId) ?? DEFAULT_NOTIFICATION_PREFERENCES
          const merged = normalizeNotificationPreferences(base, input.preferences)
          prefsByAccount.set(accountId, merged)
          for (const [k, rec] of devicesByKey) {
            if (rec.accountId === accountId) {
              devicesByKey.set(k, {
                ...rec,
                preferences: normalizeNotificationPreferences(rec.preferences, input.preferences),
                updatedMs: now
              })
            }
          }
        }
        return getSettingsSync(accountId)
      }),
    unregisterDevice: (accountId, deviceId) =>
      Effect.sync(() => {
        const removed = devicesByKey.delete(keyFor(accountId, deviceId.trim()))
        return { removed }
      }),
    notifyStateTransition: (input) =>
      Effect.sync(() => {
        const now = input.nowMs ?? Date.now()
        const cleanAcct = input.accountId.trim()
        const cleanConv = input.conversationId.trim()
        if (cleanAcct.length === 0 || cleanConv.length === 0) {
          return { action: "no_devices" as const, dispatchId: null, coalescedCount: 0 }
        }
        const devices = listForAccount(cleanAcct)
        const reachable = devices.filter(
          (d) =>
            (d.pushToken !== undefined && d.pushToken.length > 0) ||
            (d.liveActivityPushToStartToken !== undefined &&
              d.liveActivityPushToStartToken.length > 0) ||
            (d.liveActivityUpdateToken !== undefined && d.liveActivityUpdateToken.length > 0)
        )
        if (reachable.length === 0) {
          return { action: "no_devices" as const, dispatchId: null, coalescedCount: 0 }
        }
        const effectivePrefs =
          reachable[0]?.preferences ?? prefsByAccount.get(cleanAcct) ?? DEFAULT_NOTIFICATION_PREFERENCES
        if (!isTriggerAllowedByPreferences(effectivePrefs, input.triggerKind)) {
          return { action: "deduped" as const, dispatchId: null, coalescedCount: 0 }
        }
        const dedupeKey = `${cleanAcct}:${cleanConv}:${input.triggerKind}:${input.discriminator ?? input.turnId ?? input.ticket ?? "0"}`
        const lastMs = dedupeSeen.get(dedupeKey)
        if (lastMs !== undefined && now - lastMs < 60_000) {
          return { action: "deduped" as const, dispatchId: null, coalescedCount: 0 }
        }
        dedupeSeen.set(dedupeKey, now)

        const coalesceWindowMs =
          typeof input.coalesceWindowMs === "number" && input.coalesceWindowMs > 0
            ? input.coalesceWindowMs
            : 0
        const coalesceKey = `${cleanAcct}:${cleanConv}:${input.triggerKind}`
        if (coalesceWindowMs > 0) {
          const existingBucket = coalesceBuckets.get(coalesceKey)
          if (existingBucket !== undefined && now - existingBucket.lastMs <= coalesceWindowMs) {
            existingBucket.count += 1
            existingBucket.lastMs = now
            const prevRec = transitions[existingBucket.transitionIndex]
            if (prevRec && prevRec.dispatchId === existingBucket.dispatchId) {
              const latestDetail = input.detail?.trim() || prevRec.detail
              transitions[existingBucket.transitionIndex] = {
                ...prevRec,
                ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
                ...(latestDetail !== null ? { detail: latestDetail } : {}),
                createdAtMs: now
              }
            }
            return {
              action: "coalesced" as const,
              dispatchId: existingBucket.dispatchId,
              coalescedCount: existingBucket.count
            }
          }
        }

        const dispatchId = `ndsp_${createHash("sha256").update(`${dedupeKey}:${now}`).digest("hex").slice(0, 24)}`
        const rec: RecordedMobilePushTransition = {
          dispatchId,
          accountId: cleanAcct,
          conversationId: cleanConv,
          projectId: input.projectId?.trim() || null,
          turnId: input.turnId?.trim() || null,
          ticket: input.ticket ?? null,
          threadTitle: input.threadTitle.trim() || "OpenAgents",
          triggerKind: input.triggerKind,
          detail: input.detail?.trim() || null,
          deepLink: buildNotificationDeepLink({
            conversationId: cleanConv,
            projectId: input.projectId
          }),
          createdAtMs: now
        }
        transitions.push(rec)
        if (transitions.length > 1000) {
          transitions.splice(0, transitions.length - 1000)
        }
        if (coalesceWindowMs > 0) {
          coalesceBuckets.set(coalesceKey, {
            dispatchId,
            lastMs: now,
            count: 1,
            transitionIndex: transitions.length - 1
          })
        }
        return { action: "queued" as const, dispatchId, coalescedCount: 1 }
      }),
    listRecordedTransitions: (accountId, opts) =>
      Effect.sync(() => {
        const cleanAcct = accountId.trim()
        const cleanConv = opts?.conversationId?.trim() || undefined
        const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 500)
        return transitions
          .filter(
            (t) =>
              t.accountId === cleanAcct &&
              (cleanConv === undefined || t.conversationId === cleanConv)
          )
          .slice(-limit)
      })
  })
}

const makeConvexService = (client: ConvexAdminClientApi): MobilePushServiceApi =>
  MobilePushService.of({
    mode: "convex",
    getSettings: (accountId) =>
      client
        .query<MobilePushSettingsResult>("notifications:getSettingsInternal", { accountId })
        .pipe(Effect.mapError(mapConvexErr)),
    registerDevice: (accountId, input) =>
      client
        .mutation<MobilePushDevicePublic>("notifications:registerDeviceInternal", {
          accountId,
          ...input
        })
        .pipe(Effect.mapError(mapConvexErr)),
    rotateTokens: (accountId, deviceId, input) =>
      client
        .mutation<MobilePushDevicePublic>("notifications:rotateTokensInternal", {
          accountId,
          deviceId,
          ...input
        })
        .pipe(Effect.mapError(mapConvexErr)),
    updatePreferences: (accountId, input) =>
      client
        .mutation<MobilePushSettingsResult>("notifications:updatePreferencesInternal", {
          accountId,
          ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
          preferences: input.preferences
        })
        .pipe(Effect.mapError(mapConvexErr)),
    unregisterDevice: (accountId, deviceId) =>
      client
        .mutation<{ readonly removed: boolean }>("notifications:unregisterDeviceInternal", {
          accountId,
          deviceId
        })
        .pipe(Effect.mapError(mapConvexErr)),
    notifyStateTransition: (input) =>
      client
        .mutation<MobilePushTransitionResult>("notifications:enqueueStateTransitionInternal", {
          accountId: input.accountId,
          conversationId: input.conversationId,
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
          ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
          threadTitle: input.threadTitle,
          ...(input.projectTitle !== undefined ? { projectTitle: input.projectTitle } : {}),
          triggerKind: input.triggerKind,
          ...(input.detail !== undefined ? { detail: input.detail } : {}),
          ...(input.discriminator !== undefined ? { discriminator: input.discriminator } : {}),
          ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
          ...(input.coalesceWindowMs !== undefined
            ? { coalesceWindowMs: input.coalesceWindowMs }
            : {})
        })
        .pipe(Effect.mapError(mapConvexErr)),
    listRecordedTransitions: (accountId, opts) =>
      client
        .query<
          ReadonlyArray<{
            readonly dispatchId: string
            readonly accountId: string
            readonly conversationId: string
            readonly projectId: string | null
            readonly turnId: string | null
            readonly triggerKind: NotificationTriggerKind
            readonly deepLink: string
            readonly title: string
            readonly body: string
            readonly createdMs: number
          }>
        >("notifications:listDispatchesInternal", {
          accountId,
          ...(opts?.conversationId !== undefined ? { conversationId: opts.conversationId } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
        })
        .pipe(
          Effect.map((rows) =>
            rows.map((r) => ({
              dispatchId: r.dispatchId,
              accountId: r.accountId,
              conversationId: r.conversationId,
              projectId: r.projectId,
              turnId: r.turnId,
              ticket: null,
              threadTitle: r.title,
              triggerKind: r.triggerKind,
              detail: r.body,
              deepLink: r.deepLink,
              createdAtMs: r.createdMs
            }))
          ),
          Effect.mapError(mapConvexErr)
        )
  })

export class MobilePushService extends Context.Service<
  MobilePushService,
  MobilePushServiceApi
>()("openagents/MobilePushService") {
  static readonly makeMemory = makeMemoryService
  static readonly makeConvex = (opts: { readonly client: ConvexAdminClientApi }) =>
    makeConvexService(opts.client)

  static readonly layerMemory: Layer.Layer<MobilePushService> = Layer.sync(
    MobilePushService,
    () => makeMemoryService()
  )

  static readonly layerConvex = (
    client: ConvexAdminClientApi
  ): Layer.Layer<MobilePushService> =>
    Layer.sync(MobilePushService, () => makeConvexService(client))

  static readonly layerFromEnv: Layer.Layer<MobilePushService> = Layer.sync(
    MobilePushService,
    () => {
      const env = resolveConvexAdminEnv()
      if (env === null) {
        return makeMemoryService()
      }
      return makeConvexService(ConvexAdminClient.make(env))
    }
  )
}

// ---- Unified ACP & Remote Runtime Supervision Bridge (#47 / ACP-6) ----

export interface RuntimeSupervisionEventBase {
  readonly accountId: string
  readonly conversationId: string
  readonly projectId?: string | undefined
  readonly turnId?: string | undefined
  readonly threadTitle: string
  readonly projectTitle?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeLabel?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly discriminator?: string | undefined
  readonly nowMs?: number | undefined
  readonly coalesceWindowMs?: number | undefined
}

export type RuntimeSupervisionEvent =
  | (RuntimeSupervisionEventBase & {
      readonly kind: "approval"
      readonly ticket?: number | undefined
      readonly title?: string | undefined
      readonly command?: string | undefined
      readonly detail?: string | undefined
    })
  | (RuntimeSupervisionEventBase & {
      readonly kind: "elicitation"
      readonly mode: "form" | "url"
      readonly elicitationId?: string | undefined
      readonly message?: string | undefined
      readonly host?: string | undefined
      readonly containsSensitiveFields?: boolean | undefined
    })
  | (RuntimeSupervisionEventBase & {
      readonly kind: "question"
      readonly ticket?: number | undefined
      readonly question?: string | undefined
      readonly detail?: string | undefined
    })
  | (RuntimeSupervisionEventBase & {
      readonly kind: "completed"
      readonly summary?: string | undefined
    })
  | (RuntimeSupervisionEventBase & {
      readonly kind: "failed"
      readonly error?: string | undefined
    })
  | (RuntimeSupervisionEventBase & {
      readonly kind: "started"
      readonly detail?: string | undefined
    })
  | (RuntimeSupervisionEventBase & {
      readonly kind: "cancelled"
      readonly reason?: string | undefined
    })

const DEFAULT_SUPERVISION_COALESCE_WINDOW_MS = 3_000

const formatSupervisionDetail = (
  runtimeLabel: string | undefined,
  body: string
): string => {
  const cleanBody = body.replace(/\s+/g, " ").trim().slice(0, 220)
  const cleanRuntime = runtimeLabel?.trim()
  if (cleanRuntime && cleanRuntime.length > 0) {
    return `${cleanRuntime} · ${cleanBody}`.slice(0, 240)
  }
  return cleanBody
}

/**
 * Normalizes blocking approvals, ACP `elicitation/create` (`form` / `url`),
 * questions, failures, and completions from ANY native, ACP, or remote runtime
 * into coalesced Mobile Push + iOS Live Activity transitions.
 *
 * Security invariant: secret field values are never accepted or forwarded.
 */
export const notifyRuntimeSupervisionEvent = (
  mobilePush: MobilePushServiceApi,
  event: RuntimeSupervisionEvent
): Effect.Effect<MobilePushTransitionResult, MobilePushError> => {
  const runtimeTag = event.runtimeLabel?.trim() || event.runtimeId?.trim() || undefined
  const coalesceWindowMs = event.coalesceWindowMs ?? DEFAULT_SUPERVISION_COALESCE_WINDOW_MS

  let triggerKind: NotificationTriggerKind
  let detail: string
  let ticket: number | undefined = undefined
  let discriminator = event.discriminator

  switch (event.kind) {
    case "approval": {
      triggerKind = "approval_pending"
      ticket = event.ticket
      const actionDesc = event.detail || event.command || event.title || "Approval required"
      detail = formatSupervisionDetail(runtimeTag, `Approval needed: ${actionDesc}`)
      discriminator = discriminator ?? `approval:${event.ticket ?? event.turnId ?? actionDesc.slice(0, 32)}`
      break
    }
    case "elicitation": {
      triggerKind = "waiting_on_user"
      const summary =
        event.mode === "url"
          ? event.host
            ? `Action required on ${event.host}`
            : event.message || "Out-of-band sign-in or confirmation required"
          : event.containsSensitiveFields
            ? "Secure input required"
            : event.message || "Form input required"
      detail = formatSupervisionDetail(runtimeTag, summary)
      discriminator =
        discriminator ?? `elicitation:${event.mode}:${event.elicitationId ?? event.turnId ?? "req"}`
      break
    }
    case "question": {
      triggerKind = "waiting_on_user"
      ticket = event.ticket
      const q = event.question || event.detail || "Agent is waiting for your input"
      detail = formatSupervisionDetail(runtimeTag, q)
      discriminator = discriminator ?? `question:${event.ticket ?? event.turnId ?? q.slice(0, 32)}`
      break
    }
    case "completed": {
      triggerKind = "turn_completed"
      detail = formatSupervisionDetail(runtimeTag, event.summary || "Turn completed")
      discriminator = discriminator ?? `completed:${event.turnId ?? "done"}`
      break
    }
    case "failed": {
      triggerKind = "turn_failed"
      detail = formatSupervisionDetail(runtimeTag, event.error || "Turn failed")
      discriminator = discriminator ?? `failed:${event.turnId ?? "err"}`
      break
    }
    case "started": {
      triggerKind = "turn_started"
      detail = formatSupervisionDetail(runtimeTag, event.detail || "Turn started")
      discriminator = discriminator ?? `started:${event.turnId ?? "run"}`
      break
    }
    case "cancelled": {
      triggerKind = "turn_cancelled"
      detail = formatSupervisionDetail(runtimeTag, event.reason || "Turn cancelled")
      discriminator = discriminator ?? `cancelled:${event.turnId ?? "cancel"}`
      break
    }
  }

  return mobilePush.notifyStateTransition({
    accountId: event.accountId,
    conversationId: event.conversationId,
    ...(event.projectId !== undefined ? { projectId: event.projectId } : {}),
    ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
    ...(ticket !== undefined ? { ticket } : {}),
    threadTitle: event.threadTitle,
    ...(event.projectTitle !== undefined ? { projectTitle: event.projectTitle } : {}),
    triggerKind,
    detail,
    ...(discriminator !== undefined ? { discriminator } : {}),
    ...(event.nowMs !== undefined ? { nowMs: event.nowMs } : {}),
    coalesceWindowMs
  })
}

export interface AcpSupervisionPushObserverOptions {
  readonly mobilePush: MobilePushServiceApi
  readonly accountId: string
  readonly conversationId: string
  readonly threadTitle: string
  readonly projectId?: string | undefined
  readonly runtimeId?: string | undefined
  readonly runtimeLabel?: string | undefined
  readonly runtimeKind?: AgentRuntimeKind | undefined
  readonly coalesceWindowMs?: number | undefined
  readonly now?: (() => number) | undefined
}

/**
 * Creates a ready-to-wire `onSupervisionEvent` observer for `attachAcpClientCapabilities`,
 * forwarding ACP `session/request_permission` and `elicitation/create` (`form` & `url`)
 * straight into `MobilePushService` + iOS Live Activity transitions.
 */
export const createAcpSupervisionPushObserver = (
  opts: AcpSupervisionPushObserverOptions
) => {
  return (event: {
    readonly kind: "approval" | "elicitation"
    readonly mode?: "form" | "url" | undefined
    readonly elicitationId?: string | undefined
    readonly toolTitle?: string | undefined
    readonly command?: string | undefined
    readonly message?: string | undefined
    readonly host?: string | undefined
    readonly containsSensitiveFields?: boolean | undefined
    readonly discriminator?: string | undefined
  }): Effect.Effect<void> => {
    const base: RuntimeSupervisionEventBase = {
      accountId: opts.accountId,
      conversationId: opts.conversationId,
      threadTitle: opts.threadTitle,
      ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}),
      ...(opts.runtimeId !== undefined ? { runtimeId: opts.runtimeId } : {}),
      ...(opts.runtimeLabel !== undefined ? { runtimeLabel: opts.runtimeLabel } : {}),
      ...(opts.runtimeKind !== undefined ? { runtimeKind: opts.runtimeKind } : {}),
      ...(opts.coalesceWindowMs !== undefined ? { coalesceWindowMs: opts.coalesceWindowMs } : {}),
      ...(opts.now !== undefined ? { nowMs: opts.now() } : {}),
      ...(event.discriminator !== undefined ? { discriminator: event.discriminator } : {})
    }
    const supervisionEvent: RuntimeSupervisionEvent =
      event.kind === "elicitation"
        ? {
            ...base,
            kind: "elicitation",
            mode: event.mode ?? "form",
            ...(event.elicitationId !== undefined ? { elicitationId: event.elicitationId } : {}),
            ...(event.message !== undefined ? { message: event.message } : {}),
            ...(event.host !== undefined ? { host: event.host } : {}),
            ...(event.containsSensitiveFields !== undefined
              ? { containsSensitiveFields: event.containsSensitiveFields }
              : {})
          }
        : {
            ...base,
            kind: "approval",
            ...(event.toolTitle !== undefined ? { title: event.toolTitle } : {}),
            ...(event.command !== undefined ? { command: event.command } : {}),
            ...(event.message !== undefined ? { detail: event.message } : {})
          }
    return notifyRuntimeSupervisionEvent(opts.mobilePush, supervisionEvent).pipe(Effect.ignore)
  }
}

/**
 * Evaluates Slack DND (`dnd:read`) + IANA working-hours schedule hygiene before
 * dispatching a runtime supervision or inbox push notification.
 */
export const notifyRuntimeSupervisionWithSlackSchedule = (opts: {
  readonly mobilePush: MobilePushServiceApi
  readonly event: RuntimeSupervisionEvent
  readonly isSlackThreadConversation: boolean
  readonly notificationKind?: "reply" | "assigned_inbox_question" | "broadcast_notice" | undefined
  readonly hasOpenQuestionWaitingOnUser?: boolean | undefined
  readonly startedByProviderEvent?: boolean | undefined
  readonly slackSnoozeActive?: boolean | undefined
  readonly schedule?: WorkingHoursSchedule | undefined
}): Effect.Effect<{ readonly delivered: boolean; readonly reason: string }> =>
  Effect.gen(function* () {
    const gate = shouldDeliverUserPushNotification({
      isSlackThreadConversation: opts.isSlackThreadConversation,
      notificationKind: opts.notificationKind ?? "assigned_inbox_question",
      hasOpenQuestionWaitingOnUser: opts.hasOpenQuestionWaitingOnUser ?? false,
      startedByProviderEvent: opts.startedByProviderEvent ?? false,
      slackSnoozeActive: opts.slackSnoozeActive,
      schedule: opts.schedule,
      nowMs: opts.event.nowMs
    })
    if (!gate.deliver) {
      return { delivered: false, reason: gate.reason }
    }
    yield* notifyRuntimeSupervisionEvent(opts.mobilePush, opts.event).pipe(Effect.ignore)
    return { delivered: true, reason: gate.reason }
  })
