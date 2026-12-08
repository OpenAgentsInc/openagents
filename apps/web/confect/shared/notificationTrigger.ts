import { Ref } from "@confect/core";
import { type OnCompleteArgs, Workpool } from "@convex-dev/workpool";
import type { FunctionReference } from "convex/server";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { components } from "../_generated/components";
import refs from "../_generated/refs";
import {
  DatabaseReader,
  DatabaseWriter,
  MutationCtx,
} from "../_generated/services";
import type {
  DispatchExecutionOutcome,
  DispatchWorkCompleteContext,
} from "../notifications.spec";
import {
  buildDeepLink,
  buildOpaqueWakePayload,
  formatNotificationCopy,
  NOTIFICATION_COALESCE_WINDOW_MS,
  NOTIFICATION_DEDUPE_WINDOW_MS,
  type NotificationTriggerKind,
  phaseForTrigger,
  statusLabelForPhase,
  triggerPriority,
} from "./notifications";
import { sha256Hex } from "./schemas";

const notificationWorkpool = new Workpool(components.workpool, {
  maxParallelism: 10,
  retryActionsByDefault: true,
  defaultRetryBehavior: {
    maxAttempts: 3,
    initialBackoffMs: 1_000,
    base: 2,
  },
  logLevel: "WARN",
});

type DispatchActionArgs = {
  readonly dispatchId: string;
  readonly nowMs?: number;
};

const getDispatchActionRef = () =>
  Ref.getFunctionReference(
    refs.internal.notifications.dispatchNotificationActionInternal,
  ) as FunctionReference<
    "action",
    "internal",
    DispatchActionArgs,
    DispatchExecutionOutcome
  >;

const getOnDispatchCompleteRef = () =>
  Ref.getFunctionReference(
    refs.internal.notifications.onDispatchWorkCompleteInternal,
  ) as FunctionReference<
    "mutation",
    "internal",
    OnCompleteArgs<DispatchWorkCompleteContext, DispatchExecutionOutcome>,
    null
  >;

export interface NotificationTransitionInput {
  readonly accountId: string;
  readonly conversationId: string;
  readonly projectId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly ticket?: number | undefined;
  readonly threadTitle: string;
  readonly projectTitle?: string | undefined;
  readonly triggerKind: NotificationTriggerKind;
  readonly detail?: string | undefined;
  readonly discriminator?: string | undefined;
  readonly snoozedUntilMs?: number | undefined;
  readonly nowMs?: number | undefined;
  readonly coalesceWindowMs?: number | undefined;
  /** When true (e2ee_pq conversation or ciphertextEnvelope event), strip all plaintext copy and emit opaque wake only. */
  readonly opaqueWake?: boolean | undefined;
  readonly eventSeq?: number | undefined;
}

export interface NotificationTransitionResult {
  readonly action: "queued" | "coalesced" | "deduped" | "no_devices";
  readonly dispatchId: string | null;
  readonly coalescedCount: number;
}

const buildDedupeKey = (
  input: NotificationTransitionInput,
  nowMs: number,
): string => {
  const cleanAcct = input.accountId.trim();
  const cleanConv = input.conversationId.trim();
  switch (input.triggerKind) {
    case "approval_pending": {
      const disc =
        input.ticket !== undefined
          ? `ticket:${input.ticket}`
          : input.turnId && input.turnId.trim().length > 0
            ? `turn:${input.turnId.trim()}`
            : (input.discriminator ?? "0");
      return `${cleanAcct}:${cleanConv}:approval_pending:${disc}`;
    }
    case "waiting_on_user": {
      const disc =
        input.discriminator && input.discriminator.trim().length > 0
          ? input.discriminator.trim()
          : sha256Hex((input.detail ?? "").trim()).slice(0, 16);
      return `${cleanAcct}:${cleanConv}:waiting_on_user:${disc}`;
    }
    case "ready_for_review": {
      const disc =
        input.discriminator && input.discriminator.trim().length > 0
          ? input.discriminator.trim()
          : input.turnId && input.turnId.trim().length > 0
            ? input.turnId.trim()
            : "ready";
      return `${cleanAcct}:${cleanConv}:ready_for_review:${disc}`;
    }
    case "turn_completed":
    case "turn_failed": {
      const disc =
        input.turnId && input.turnId.trim().length > 0
          ? input.turnId.trim()
          : input.discriminator && input.discriminator.trim().length > 0
            ? input.discriminator.trim()
            : String(Math.floor(nowMs / 15_000));
      return `${cleanAcct}:${cleanConv}:${input.triggerKind}:${disc}`;
    }
    case "turn_started":
    case "turn_cancelled":
    case "resolved": {
      const disc =
        input.turnId && input.turnId.trim().length > 0
          ? input.turnId.trim()
          : input.discriminator && input.discriminator.trim().length > 0
            ? input.discriminator.trim()
            : String(Math.floor(nowMs / 15_000));
      return `${cleanAcct}:${cleanConv}:${input.triggerKind}:${disc}`;
    }
  }
};

const shouldReplacePendingTrigger = (
  existing: NotificationTriggerKind,
  incoming: NotificationTriggerKind,
): boolean => {
  // Settling/resolving or cancelling a thread during the coalesce window cancels pending completion noise
  if (
    (incoming === "resolved" || incoming === "turn_cancelled") &&
    (existing === "turn_started" ||
      existing === "turn_completed" ||
      existing === "ready_for_review")
  ) {
    return true;
  }
  return triggerPriority(incoming) >= triggerPriority(existing);
};

/**
 * Convex-mutation-safe state transition hook that:
 * 1. Mirrors the thread's latest activity phase into `mobileThreadActivities` (for iOS Live Activities).
 * 2. Suppresses snoozed non-urgent completions while still waking on approvals, questions, and failures.
 * 3. Deduplicates repeated identical transitions (`by_dedupeKey` within `NOTIFICATION_DEDUPE_WINDOW_MS`).
 * 4. Coalesces rapid bursts on the same thread into a single pending `@convex-dev/workpool` job.
 */
export const scheduleNotificationTransition = (
  input: NotificationTransitionInput,
): Effect.Effect<
  NotificationTransitionResult,
  never,
  DatabaseReader | DatabaseWriter | MutationCtx
> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const mutationCtx = yield* MutationCtx;

    const cleanAcct = input.accountId.trim();
    const cleanConv = input.conversationId.trim();
    if (cleanAcct.length === 0 || cleanConv.length === 0) {
      return { action: "no_devices", dispatchId: null, coalescedCount: 0 };
    }

    const now =
      input.nowMs !== undefined && Number.isFinite(input.nowMs)
        ? Math.floor(input.nowMs)
        : Date.now();
    const phase = phaseForTrigger(input.triggerKind);
    const status = statusLabelForPhase(phase);
    const cleanProjectId =
      input.projectId && input.projectId.trim().length > 0
        ? input.projectId.trim()
        : undefined;
    const deepLink = buildDeepLink({
      conversationId: cleanConv,
      projectId: cleanProjectId,
    });

    // Resolve projectTitle lazily if projectId was provided without title (skipped for opaque wake)
    const isOpaqueWake = input.opaqueWake === true;
    const resolvedEventSeq =
      input.eventSeq !== undefined && Number.isFinite(input.eventSeq)
        ? Math.max(0, Math.floor(input.eventSeq))
        : 0;
    let resolvedProjectTitle =
      !isOpaqueWake && input.projectTitle && input.projectTitle.trim().length > 0
        ? input.projectTitle.trim()
        : undefined;
    if (
      !isOpaqueWake &&
      resolvedProjectTitle === undefined &&
      cleanProjectId !== undefined
    ) {
      const projOpt = yield* reader
        .table("projects")
        .index("by_projectId", (q) => q.eq("projectId", cleanProjectId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(projOpt) && projOpt.value.name.trim().length > 0) {
        resolvedProjectTitle = projOpt.value.name.trim();
      }
    }

    // 1. Check whether the account has any registered mobile push/Live-Activity devices.
    //    Short-circuiting here guarantees zero overhead and zero Workpool calls for
    //    accounts without mobile devices (and keeps existing non-push tests fast).
    const devices = yield* reader
      .table("mobilePushDevices")
      .index("by_account", (q) => q.eq("accountId", cleanAcct))
      .collect()
      .pipe(Effect.orDie);

    const hasReachableDevice = devices.some(
      (d) =>
        (d.pushToken !== undefined && d.pushToken.length > 0) ||
        (d.liveActivityPushToStartToken !== undefined &&
          d.liveActivityPushToStartToken.length > 0) ||
        (d.liveActivityUpdateToken !== undefined &&
          d.liveActivityUpdateToken.length > 0),
    );
    if (!hasReachableDevice) {
      return { action: "no_devices", dispatchId: null, coalescedCount: 0 };
    }

    // 2. Upsert thread activity snapshot for Live Activities aggregation (zero plaintext when opaqueWake=true)
    const cleanThreadTitle = isOpaqueWake
      ? ""
      : input.threadTitle.trim().length > 0
        ? input.threadTitle.trim().slice(0, 160)
        : "OpenAgents";
    const cleanDetail = isOpaqueWake
      ? undefined
      : input.detail !== undefined && input.detail.trim().length > 0
        ? input.detail.trim().slice(0, 240)
        : undefined;
    const cleanTurnId =
      input.turnId !== undefined && input.turnId.trim().length > 0
        ? input.turnId.trim()
        : undefined;

    const existingActivity = yield* reader
      .table("mobileThreadActivities")
      .index("by_account_conv", (q) =>
        q.eq("accountId", cleanAcct).eq("conversationId", cleanConv),
      )
      .first()
      .pipe(Effect.orDie);

    if (phase === "resolved" || phase === "cancelled") {
      if (Option.isSome(existingActivity)) {
        yield* writer
          .table("mobileThreadActivities")
          .delete(existingActivity.value._id);
      }
    } else if (Option.isSome(existingActivity)) {
      yield* writer
        .table("mobileThreadActivities")
        .patch(existingActivity.value._id, {
          ...(cleanProjectId !== undefined
            ? { projectId: cleanProjectId }
            : {}),
          threadTitle: cleanThreadTitle,
          ...(resolvedProjectTitle !== undefined
            ? { projectTitle: resolvedProjectTitle }
            : {}),
          phase,
          status,
          ...(cleanDetail !== undefined ? { detail: cleanDetail } : {}),
          deepLink,
          ...(cleanTurnId !== undefined ? { turnId: cleanTurnId } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    } else {
      yield* writer
        .table("mobileThreadActivities")
        .insert({
          accountId: cleanAcct,
          conversationId: cleanConv,
          ...(cleanProjectId !== undefined
            ? { projectId: cleanProjectId }
            : {}),
          threadTitle: cleanThreadTitle,
          ...(resolvedProjectTitle !== undefined
            ? { projectTitle: resolvedProjectTitle }
            : {}),
          phase,
          status,
          ...(cleanDetail !== undefined ? { detail: cleanDetail } : {}),
          deepLink,
          ...(cleanTurnId !== undefined ? { turnId: cleanTurnId } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    }

    // 3. Respect thread snooze for routine completion/review events (still wake for approvals/questions/failures!)
    if (
      input.snoozedUntilMs !== undefined &&
      input.snoozedUntilMs > now &&
      (input.triggerKind === "turn_completed" ||
        input.triggerKind === "ready_for_review")
    ) {
      return { action: "deduped", dispatchId: null, coalescedCount: 0 };
    }

    // 4. Exact dedupe check against recent non-failed dispatches
    const dedupeKey = buildDedupeKey(input, now);
    const existingByDedupe = yield* reader
      .table("notificationDispatches")
      .index("by_dedupeKey", (q) => q.eq("dedupeKey", dedupeKey))
      .first()
      .pipe(Effect.orDie);

    if (
      Option.isSome(existingByDedupe) &&
      existingByDedupe.value.status !== "failed" &&
      now - existingByDedupe.value.updatedMs < NOTIFICATION_DEDUPE_WINDOW_MS
    ) {
      return {
        action: "deduped",
        dispatchId: existingByDedupe.value.dispatchId,
        coalescedCount: existingByDedupe.value.coalescedCount,
      };
    }

    const opaquePayloadJson = isOpaqueWake
      ? JSON.stringify(
          buildOpaqueWakePayload({
            conversationId: cleanConv,
            eventSeq: resolvedEventSeq,
            triggerKind: input.triggerKind,
          }),
        )
      : undefined;

    const copy = isOpaqueWake
      ? { title: "", body: "" }
      : formatNotificationCopy({
          triggerKind: input.triggerKind,
          threadTitle: cleanThreadTitle,
          projectTitle: resolvedProjectTitle,
          detail: cleanDetail,
        });

    // 5. Coalesce into an already-pending dispatch for the same thread before Workpool executes it
    const latestThreadDispatch = yield* reader
      .table("notificationDispatches")
      .index(
        "by_account_conv",
        (q) => q.eq("accountId", cleanAcct).eq("conversationId", cleanConv),
        "desc",
      )
      .first()
      .pipe(Effect.orDie);

    if (
      Option.isSome(latestThreadDispatch) &&
      (latestThreadDispatch.value.status === "coalescing" ||
        latestThreadDispatch.value.status === "queued")
    ) {
      const pending = latestThreadDispatch.value;
      const replace = shouldReplacePendingTrigger(
        pending.triggerKind,
        input.triggerKind,
      );
      const nextCount = pending.coalescedCount + 1;
      yield* writer
        .table("notificationDispatches")
        .patch(pending._id, {
          coalescedCount: nextCount,
          updatedMs: now,
          ...(replace
            ? {
                triggerKind: input.triggerKind,
                phase,
                dedupeKey,
                deepLink,
                title: copy.title,
                body: copy.body,
                ...(isOpaqueWake
                  ? {
                      deliveryMode: "opaque_wake" as const,
                      eventSeq: resolvedEventSeq,
                      ...(opaquePayloadJson !== undefined
                        ? { opaquePayloadJson }
                        : {}),
                    }
                  : {}),
                threadTitle: cleanThreadTitle,
                ...(cleanProjectId !== undefined
                  ? { projectId: cleanProjectId }
                  : {}),
                ...(resolvedProjectTitle !== undefined
                  ? { projectTitle: resolvedProjectTitle }
                  : {}),
                ...(cleanTurnId !== undefined ? { turnId: cleanTurnId } : {}),
                ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
              }
            : {}),
        })
        .pipe(Effect.orDie);

      return {
        action: "coalesced",
        dispatchId: pending.dispatchId,
        coalescedCount: nextCount,
      };
    }

    // 6. Create new dispatch record & enqueue into @convex-dev/workpool with coalescing delay
    const dispatchId = `ndsp_${sha256Hex(`${dedupeKey}:${now}:${devices.length}`).slice(0, 24)}`;
    const coalesceDelayMs =
      input.coalesceWindowMs !== undefined &&
      Number.isFinite(input.coalesceWindowMs) &&
      input.coalesceWindowMs >= 0
        ? Math.min(Math.floor(input.coalesceWindowMs), 30_000)
        : NOTIFICATION_COALESCE_WINDOW_MS;

    const docId = yield* writer
      .table("notificationDispatches")
      .insert({
        dispatchId,
        accountId: cleanAcct,
        conversationId: cleanConv,
        ...(cleanProjectId !== undefined ? { projectId: cleanProjectId } : {}),
        ...(cleanTurnId !== undefined ? { turnId: cleanTurnId } : {}),
        ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
        threadTitle: cleanThreadTitle,
        ...(resolvedProjectTitle !== undefined
          ? { projectTitle: resolvedProjectTitle }
          : {}),
        triggerKind: input.triggerKind,
        phase,
        dedupeKey,
        deepLink,
        title: copy.title,
        body: copy.body,
        ...(isOpaqueWake
          ? {
              deliveryMode: "opaque_wake" as const,
              eventSeq: resolvedEventSeq,
              ...(opaquePayloadJson !== undefined ? { opaquePayloadJson } : {}),
            }
          : { deliveryMode: "standard" as const }),
        status: coalesceDelayMs > 0 ? "coalescing" : "queued",
        coalescedCount: 1,
        alertCount: 0,
        liveActivityCount: 0,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const workId = yield* Effect.promise(() =>
      notificationWorkpool.enqueueAction(
        mutationCtx as Parameters<typeof notificationWorkpool.enqueueAction>[0],
        getDispatchActionRef(),
        { dispatchId, ...(input.nowMs !== undefined ? { nowMs: now } : {}) },
        {
          name: `notify:${cleanConv}`,
          ...(coalesceDelayMs > 0 ? { runAfter: coalesceDelayMs } : {}),
          retry: {
            maxAttempts: 3,
            initialBackoffMs: 1_000,
            base: 2,
          },
          onComplete: getOnDispatchCompleteRef(),
          context: {
            dispatchId,
            accountId: cleanAcct,
            conversationId: cleanConv,
          },
        },
      ),
    );

    yield* writer
      .table("notificationDispatches")
      .patch(docId, {
        workId: String(workId),
      })
      .pipe(Effect.orDie);

    return {
      action: "queued",
      dispatchId,
      coalescedCount: 1,
    };
  });
