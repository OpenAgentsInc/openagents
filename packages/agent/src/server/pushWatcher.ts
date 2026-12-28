/**
 * `SessionHost` Push Notification Watcher (`#15036`).
 *
 * Subscribes to `EventFeed` (`"session.log"`) and `SessionHost` public methods (`0` internal
 * `sessionHost.ts` mutations, `0` interior `Effect.run*` calls, `0` cloud URL literals):
 * - Suppresses remote push wakes when local TUI/Desktop input occurred within `<= 30,000 ms`.
 * - Dispatches `high`-priority `approval_required` / `question` E2EE wakes when a turn blocks.
 * - Dispatches `normal`-priority `turn_complete` / `turn_error` E2EE wakes when no paired mobile
 *   SSE stream is actively viewing that session.
 * - Dispatches silent `content-available: 1` `clear` tombstones (`collapseId: <sessionID>:<itemID>`)
 *   immediately when an approval is settled from TUI/Desktop (`409` race prevented) or after a
 *   session has been viewed idle for `viewedAfter >= 5,000 ms`.
 */
import crypto from "node:crypto"
import os from "node:os"
import {
  encryptPushPayloadV2,
  shouldEmitViewedClearTombstone,
  shouldSuppressRemoteNotification,
  validateDevicePushPublicKey,
  VIEWED_AFTER_CLEAR_GRACE_MS,
  type PushEnvelopeWireKind,
  type PushNotificationPayloadV2,
  type PushPriority
} from "@openagentsinc/shared/notify-relay.ts"
import { withoutParentSpan } from "@openagentsinc/shared/effect"
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import type { ApprovalRequestSnapshot, SessionLogEntry } from "../protocol/events.ts"
import type { LocalModelJobProgressEvent } from "../protocol/localModelsSchemas.ts"
import type { EventFeedShape } from "./eventFeed.ts"
import {
  isAdmittedPushNotifyUrl,
  sanitizePairingHostName,
  type HostPairingCoordinator,
  type PairedDeviceRecord
} from "./pairingAuth.ts"
import type { SessionHostShape } from "./sessionTypes.ts"

export { shouldSuppressRemoteNotification }

const MAX_TRACKED_TERMINAL_LOCAL_JOBS = 256

function shortenHostForPush(rawHostName: string): string {
  const clean = sanitizePairingHostName(rawHostName).replace(/\.local$/iu, "").trim()
  if (!clean) return "your computer"
  const words = clean.split(/\s+/u).filter(Boolean).slice(0, 3)
  return words.join(" ").slice(0, 28).trim() || "your computer"
}

function classifyLocalPackLabel(packId: string): string {
  const lower = packId.trim().toLowerCase()
  if (lower.includes("pq4a") || lower.includes("qwen4") || lower.includes("zeratul")) {
    return "PQ4A"
  }
  if (lower.includes("zealot")) {
    return "Zealot"
  }
  if (lower.includes("dragoon")) {
    return "Dragoon"
  }
  return "Local model"
}

/**
 * Formats a crisp single-sentence push summary strictly `<= 10` words (`DESIGN-BIBLE.md` §8)
 * with zero raw job IDs or hashes.
 */
export function formatLocalModelJobPushSummary(input: {
  readonly stage: "completed" | "failed"
  readonly packId: string
  readonly hostName: string
}): string {
  const label = classifyLocalPackLabel(input.packId)
  const host = shortenHostForPush(input.hostName)
  if (input.stage === "failed") {
    return `${label} setup failed on ${host}.`
  }
  return `${label} ready on ${host}.`
}

export interface SessionPushWatcherOptions {
  readonly host: SessionHostShape
  readonly feed: EventFeedShape
  readonly coordinator: HostPairingCoordinator
  readonly hostName?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly pushRequestTimeoutMs?: number | undefined
  readonly viewedClearGraceMs?: number | undefined
  readonly focusSuppressWindowMs?: number | undefined
  readonly getLastLocalActivityAtMs?: (() => number | undefined) | undefined
}

export interface SessionPushWatcherHandle {
  readonly recordLocalActivity: (atMs?: number) => void
  readonly getLastLocalActivityAtMs: () => number | undefined
  readonly onMobileSessionViewOpened: (
    sessionID: string,
    viewerId: string
  ) => Effect.Effect<void>
  readonly onMobileSessionViewClosed: (
    sessionID: string,
    viewerId: string
  ) => Effect.Effect<void>
  readonly activeMobileViewerCount: (sessionID: string) => number
}

function extractCommandAndDiffPreview(rawArgs: string): {
  readonly commandPreview?: string | undefined
  readonly diffPreview?: string | undefined
} {
  const trimmed = rawArgs.trim()
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { commandPreview: trimmed }
    }
    const cmd =
      typeof parsed["command"] === "string"
        ? parsed["command"]
        : typeof parsed["CommandLine"] === "string"
          ? parsed["CommandLine"]
          : typeof parsed["cmd"] === "string"
            ? parsed["cmd"]
            : undefined
    let diff: string | undefined
    if (typeof parsed["diff"] === "string") {
      diff = parsed["diff"]
    } else if (typeof parsed["patch"] === "string") {
      diff = parsed["patch"]
    } else if (
      typeof parsed["old_string"] === "string" ||
      typeof parsed["new_string"] === "string"
    ) {
      const oldPart = typeof parsed["old_string"] === "string" ? `- ${parsed["old_string"]}` : ""
      const newPart = typeof parsed["new_string"] === "string" ? `+ ${parsed["new_string"]}` : ""
      diff = [oldPart, newPart].filter(Boolean).join("\n")
    } else if (typeof parsed["content"] === "string") {
      diff = parsed["content"]
    }
    return {
      ...(cmd ? { commandPreview: cmd } : !diff ? { commandPreview: trimmed } : {}),
      ...(diff ? { diffPreview: diff } : {})
    }
  } catch {
    return { commandPreview: trimmed }
  }
}

export const startSessionPushWatcher = Effect.fn("PsionicServer.PushWatcher.start")(function* (
  options: SessionPushWatcherOptions
) {
  const scope = yield* Scope.Scope
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = Math.max(1_000, options.pushRequestTimeoutMs ?? 8_000)
  const viewedGraceMs = Math.max(50, options.viewedClearGraceMs ?? VIEWED_AFTER_CLEAR_GRACE_MS)
  const hostDisplayName = sanitizePairingHostName(options.hostName ?? os.hostname())

  let recordedLocalActivityAtMs: number | undefined
  const activeViewers = new Map<string, Map<string, number>>()
  const sessionIdleAtMs = new Map<string, number>()
  const pushedApprovalIdsBySession = new Map<string, Set<string>>()
  const unreadCollapseIdsBySession = new Map<string, Set<string>>()
  const viewedClearTimers = new Map<string, Fiber.Fiber<void, never>>()
  const pushedTerminalLocalJobs = new Set<string>()

  const getEffectiveLastLocalActivityMs = (): number | undefined => {
    const external = options.getLastLocalActivityAtMs?.()
    if (external === undefined) return recordedLocalActivityAtMs
    if (recordedLocalActivityAtMs === undefined) return external
    return Math.max(external, recordedLocalActivityAtMs)
  }

  const listPushCapableDevices = (): ReadonlyArray<
    PairedDeviceRecord & { readonly pushNotifyUrl: string; readonly pushPublicKey: string }
  > =>
    options.coordinator
      .listPairedDevices()
      .filter(
        (
          d
        ): d is PairedDeviceRecord & {
          readonly pushNotifyUrl: string
          readonly pushPublicKey: string
        } =>
          Boolean(d.pushNotifyUrl && d.pushPublicKey) &&
          isAdmittedPushNotifyUrl(d.pushNotifyUrl!) &&
          validateDevicePushPublicKey(d.pushPublicKey!)
      )

  const addUnreadCollapseId = (sessionID: string, collapseId: string): void => {
    let set = unreadCollapseIdsBySession.get(sessionID)
    if (!set) {
      set = new Set()
      unreadCollapseIdsBySession.set(sessionID, set)
    }
    set.add(collapseId)
  }

  const removeUnreadCollapseId = (sessionID: string, collapseId: string): void => {
    const set = unreadCollapseIdsBySession.get(sessionID)
    if (!set) return
    set.delete(collapseId)
    if (set.size === 0) {
      unreadCollapseIdsBySession.delete(sessionID)
    }
  }

  const cancelViewedTimer = (sessionID: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const existing = viewedClearTimers.get(sessionID)
      if (!existing) return
      viewedClearTimers.delete(sessionID)
      yield* Fiber.interrupt(existing).pipe(Effect.ignore)
    })

  const dispatchEncryptedPush = (input: {
    readonly payload: Omit<PushNotificationPayloadV2, "truncated"> & {
      readonly truncated?: boolean | undefined
    }
    readonly collapseId: string
    readonly priority: PushPriority
    readonly envelopeKind: PushEnvelopeWireKind
  }): Effect.Effect<void> =>
    Effect.gen(function* () {
      const devices = listPushCapableDevices()
      if (devices.length === 0) return

      yield* Effect.forEach(
        devices,
        (device) =>
          Effect.tryPromise({
            try: async () => {
              if (!isAdmittedPushNotifyUrl(device.pushNotifyUrl)) {
                return
              }
              const encrypted = encryptPushPayloadV2({
                recipientPublicKeySpkiBase64Url: device.pushPublicKey,
                payload: input.payload,
                collapseId: input.collapseId,
                priority: input.priority,
                envelopeKind: input.envelopeKind
              })
              const res = await fetchFn(device.pushNotifyUrl, {
                method: "POST",
                redirect: "manual",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(encrypted.envelope),
                signal: AbortSignal.timeout(timeoutMs)
              })
              if (res.status === 410) {
                options.coordinator.clearDevicePushNotifyUrl(device.deviceId)
              }
            },
            catch: () => undefined
          }).pipe(Effect.ignore),
        { concurrency: 4, discard: true }
      )
    })

  const emitClearTombstone = (
    sessionID: string,
    collapseId: string,
    nowMs: number,
    approvalID?: string
  ): Effect.Effect<void> =>
    dispatchEncryptedPush({
      payload: {
        v: 2,
        kind: "clear",
        hostId: options.host.serverId,
        hostName: hostDisplayName,
        sessionId: sessionID,
        ...(approvalID ? { approvalId: approvalID } : {}),
        collapseId,
        createdAtMs: nowMs
      },
      collapseId,
      priority: "normal",
      envelopeKind: "clear"
    })

  const maybeScheduleViewedIdleClear = (sessionID: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const idleAtMs = sessionIdleAtMs.get(sessionID)
      const viewers = activeViewers.get(sessionID)
      const unread = unreadCollapseIdsBySession.get(sessionID)
      if (idleAtMs === undefined || !viewers || viewers.size === 0 || !unread || unread.size === 0) {
        return
      }
      if (viewedClearTimers.has(sessionID)) {
        return
      }
      const openMs = yield* Clock.currentTimeMillis
      const viewedStartedAtMs = Math.max(idleAtMs, Math.min(...viewers.values(), openMs))
      const fiber = yield* Effect.gen(function* () {
        yield* Effect.sleep(Duration.millis(viewedGraceMs))
        const checkMs = yield* Clock.currentTimeMillis
        const currentViewers = activeViewers.get(sessionID)
        const currentIdleMs = sessionIdleAtMs.get(sessionID)
        const currentUnread = unreadCollapseIdsBySession.get(sessionID)
        viewedClearTimers.delete(sessionID)
        if (
          !currentViewers ||
          currentViewers.size === 0 ||
          currentIdleMs === undefined ||
          !currentUnread ||
          currentUnread.size === 0
        ) {
          return
        }
        if (
          !shouldEmitViewedClearTombstone({
            turnIdleAtMs: currentIdleMs,
            viewedStartedAtMs: Math.max(currentIdleMs, viewedStartedAtMs),
            nowMs:
              viewedGraceMs < VIEWED_AFTER_CLEAR_GRACE_MS
                ? Math.max(currentIdleMs, viewedStartedAtMs) + VIEWED_AFTER_CLEAR_GRACE_MS
                : checkMs
          })
        ) {
          return
        }
        const toClear = [...currentUnread]
        unreadCollapseIdsBySession.delete(sessionID)
        yield* Effect.forEach(
          toClear,
          (collapseId) => emitClearTombstone(sessionID, collapseId, checkMs),
          { discard: true }
        )
      }).pipe(withoutParentSpan, Effect.forkIn(scope))

      viewedClearTimers.set(sessionID, fiber)
    })

  const resolveSessionTitle = (sessionID: string): Effect.Effect<string | undefined> =>
    options.host.getSession(sessionID).pipe(
      Effect.map((s) => s.title),
      Effect.orElseSucceed(() => undefined)
    )

  const handleApprovalRequired = (
    sessionID: string,
    approval: ApprovalRequestSnapshot,
    nowMs: number
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (
        shouldSuppressRemoteNotification({
          lastDesktopInputAtMs: getEffectiveLastLocalActivityMs(),
          nowMs,
          windowMs: options.focusSuppressWindowMs
        })
      ) {
        return
      }
      if (listPushCapableDevices().length === 0) return

      const sessionTitle = yield* resolveSessionTitle(sessionID)
      const isQuestion = approval.kind === "question" || approval.toolName === "ask_question"
      const collapseId = `${sessionID}:${approval.approvalID}`
      const previews = extractCommandAndDiffPreview(approval.rawArgs)

      let aprSet = pushedApprovalIdsBySession.get(sessionID)
      if (!aprSet) {
        aprSet = new Set()
        pushedApprovalIdsBySession.set(sessionID, aprSet)
      }
      aprSet.add(approval.approvalID)
      addUnreadCollapseId(sessionID, collapseId)

      yield* dispatchEncryptedPush({
        payload: {
          v: 2,
          kind: isQuestion ? "question" : "approval",
          approvalKind: approval.kind ?? (isQuestion ? "question" : "permission"),
          hostId: options.host.serverId,
          hostName: hostDisplayName,
          sessionId: sessionID,
          approvalId: approval.approvalID,
          collapseId,
          ...(sessionTitle ? { title: sessionTitle } : {}),
          summary: approval.summary,
          toolName: approval.toolName,
          ...previews,
          createdAtMs: nowMs
        },
        collapseId,
        priority: "high",
        envelopeKind: isQuestion ? "question" : "approval_required"
      })
    })

  const handleSessionLogEntry = (entry: SessionLogEntry, eventCreatedAtMs: number): Effect.Effect<void> =>
    Effect.gen(function* () {
      const sessionID = entry.sessionID
      if (!sessionID) return

      switch (entry.type) {
        case "turn_start": {
          sessionIdleAtMs.delete(sessionID)
          yield* cancelViewedTimer(sessionID)
          return
        }

        case "approval_required": {
          if (entry.approval) {
            yield* handleApprovalRequired(sessionID, entry.approval, eventCreatedAtMs)
          }
          return
        }

        case "approval_resolved": {
          const approvalID = entry.approvalID ?? entry.approval?.approvalID
          if (!approvalID) return
          const collapseId = `${sessionID}:${approvalID}`
          const pushedApprovals = pushedApprovalIdsBySession.get(sessionID)
          const wasPushed = pushedApprovals?.delete(approvalID) === true
          if (pushedApprovals && pushedApprovals.size === 0) {
            pushedApprovalIdsBySession.delete(sessionID)
          }
          removeUnreadCollapseId(sessionID, collapseId)

          const settledFromMobilePush = entry.decisionSource === "mobile-push"
          if (!settledFromMobilePush && (wasPushed || listPushCapableDevices().length > 0)) {
            yield* emitClearTombstone(sessionID, collapseId, eventCreatedAtMs, approvalID)
          }
          return
        }

        case "turn_aborted": {
          sessionIdleAtMs.set(sessionID, eventCreatedAtMs)
          const pushedApprovals = pushedApprovalIdsBySession.get(sessionID)
          if (pushedApprovals && pushedApprovals.size > 0) {
            const ids = [...pushedApprovals]
            pushedApprovalIdsBySession.delete(sessionID)
            yield* Effect.forEach(
              ids,
              (approvalID) => {
                const collapseId = `${sessionID}:${approvalID}`
                removeUnreadCollapseId(sessionID, collapseId)
                return emitClearTombstone(sessionID, collapseId, eventCreatedAtMs, approvalID)
              },
              { discard: true }
            )
          }
          return
        }

        case "turn_complete":
        case "turn_error": {
          sessionIdleAtMs.set(sessionID, eventCreatedAtMs)
          const viewers = activeViewers.get(sessionID)
          if (viewers && viewers.size > 0) {
            yield* maybeScheduleViewedIdleClear(sessionID)
            return
          }
          if (
            shouldSuppressRemoteNotification({
              lastDesktopInputAtMs: getEffectiveLastLocalActivityMs(),
              nowMs: eventCreatedAtMs,
              windowMs: options.focusSuppressWindowMs
            })
          ) {
            return
          }
          if (listPushCapableDevices().length === 0) return

          const sessionTitle = yield* resolveSessionTitle(sessionID)
          const itemSuffix = `turn_${entry.turnNumber ?? entry.seq}`
          const collapseId = `${sessionID}:${itemSuffix}`
          addUnreadCollapseId(sessionID, collapseId)

          const isErr = entry.type === "turn_error"
          yield* dispatchEncryptedPush({
            payload: {
              v: 2,
              kind: isErr ? "error" : "ready",
              hostId: options.host.serverId,
              hostName: hostDisplayName,
              sessionId: sessionID,
              collapseId,
              ...(sessionTitle ? { title: sessionTitle } : {}),
              summary: isErr ? entry.error || "Turn ended with an error" : "Turn completed",
              createdAtMs: eventCreatedAtMs
            },
            collapseId,
            priority: "normal",
            envelopeKind: isErr ? "turn_error" : "turn_complete"
          })
          return
        }

        default:
          return
      }
    })

  const handleLocalModelJobEvent = (
    job: LocalModelJobProgressEvent,
    eventCreatedAtMs: number
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (!job || typeof job.jobId !== "string" || job.jobId.trim().length === 0) {
        return
      }
      if (job.stage !== "completed" && job.stage !== "failed") {
        return
      }
      const dedupeKey = `${job.jobId.trim()}:${job.stage}`
      if (pushedTerminalLocalJobs.has(dedupeKey)) {
        return
      }
      if (pushedTerminalLocalJobs.size >= MAX_TRACKED_TERMINAL_LOCAL_JOBS) {
        const oldest = pushedTerminalLocalJobs.values().next().value
        if (oldest !== undefined) {
          pushedTerminalLocalJobs.delete(oldest)
        }
      }
      pushedTerminalLocalJobs.add(dedupeKey)

      if (listPushCapableDevices().length === 0) {
        return
      }

      const isErr = job.stage === "failed"
      const collapseId = `local_models:${job.jobId.trim()}`
      const wireCollapseId = crypto
        .createHash("sha256")
        .update(collapseId, "utf8")
        .digest("hex")
        .slice(0, 32)
      const summary = formatLocalModelJobPushSummary({
        stage: job.stage,
        packId: typeof job.packId === "string" ? job.packId : "",
        hostName: hostDisplayName
      })

      yield* dispatchEncryptedPush({
        payload: {
          v: 2,
          kind: isErr ? "error" : "ready",
          hostId: options.host.serverId,
          hostName: hostDisplayName,
          sessionId: "local-models",
          collapseId,
          title: isErr ? "Model setup failed" : "Model ready",
          summary,
          createdAtMs: eventCreatedAtMs
        },
        collapseId: wireCollapseId,
        priority: "normal",
        envelopeKind: isErr ? "error" : "ready"
      })
    })

  const sub = yield* options.feed.subscribe(["session.log", "local_models.job"])
  yield* Stream.runForEach(sub.events, (ev) =>
    ev.type === "local_models.job"
      ? handleLocalModelJobEvent(ev.data as unknown as LocalModelJobProgressEvent, ev.createdAt)
      : handleSessionLogEntry(ev.data as unknown as SessionLogEntry, ev.createdAt)
  ).pipe(
    Effect.catchTag("SubscriberOverflowError", () => Effect.void),
    withoutParentSpan,
    Effect.forkIn(scope)
  )

  const onMobileSessionViewOpened = Effect.fn("PsionicServer.PushWatcher.viewOpened")(function* (
    sessionID: string,
    viewerId: string
  ) {
    const nowMs = yield* Clock.currentTimeMillis
    let viewers = activeViewers.get(sessionID)
    if (!viewers) {
      viewers = new Map()
      activeViewers.set(sessionID, viewers)
    }
    if (!viewers.has(viewerId)) {
      viewers.set(viewerId, nowMs)
    }
    yield* maybeScheduleViewedIdleClear(sessionID)
  })

  const onMobileSessionViewClosed = Effect.fn("PsionicServer.PushWatcher.viewClosed")(function* (
    sessionID: string,
    viewerId: string
  ) {
    const viewers = activeViewers.get(sessionID)
    if (!viewers) return
    viewers.delete(viewerId)
    if (viewers.size === 0) {
      activeViewers.delete(sessionID)
      yield* cancelViewedTimer(sessionID)
    }
  })

  return {
    recordLocalActivity: (atMs = Date.now()) => {
      recordedLocalActivityAtMs =
        recordedLocalActivityAtMs === undefined ? atMs : Math.max(recordedLocalActivityAtMs, atMs)
    },
    getLastLocalActivityAtMs: getEffectiveLastLocalActivityMs,
    onMobileSessionViewOpened,
    onMobileSessionViewClosed,
    activeMobileViewerCount: (sessionID: string) => activeViewers.get(sessionID)?.size ?? 0
  } satisfies SessionPushWatcherHandle
})
