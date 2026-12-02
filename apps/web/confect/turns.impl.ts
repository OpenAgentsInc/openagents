import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  findAccessibleConversationDoc,
  findAccessibleTurnDoc,
} from "./shared/conversationAccess";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  CHECKPOINT_INLINE_CAP_BYTES,
  DEFAULT_MAX_RESUME_ATTEMPTS,
  DEFAULT_RESUME_COOLDOWN_MS,
  DEFAULT_RESUME_MAX_AGE_MS,
  isComputeCostValid,
  TURN_STATE_RUNNING,
  utf8ByteLength,
} from "./shared/schemas";
import turnsSpec, {
  CheckpointPayloadTooLargeError,
  InvalidComputeCostError,
  TurnConversationNotFoundError,
  TurnNotFoundError,
} from "./turns.spec";

const recordStart = FunctionImpl.make(
  schema,
  turnsSpec,
  "recordStart",
  ({
    compute,
    conversationId,
    costMsat,
    digest,
    model,
    operation,
    ordinal,
    request,
    turnId,
    workspace,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const resolvedCostMsat = costMsat ?? 0;

      if (!isComputeCostValid(compute, resolvedCostMsat)) {
        return yield* InvalidComputeCostError.make({
          compute,
          costMsat: resolvedCostMsat,
          reason:
            compute === "local"
              ? "local compute must strictly carry costMsat === 0"
              : "costMsat must be a non-negative integer",
        });
      }

      const conv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        true,
      );

      if (conv === null) {
        return yield* TurnConversationNotFoundError.make({ conversationId });
      }

      const ownerAccountId = conv.accountId;

      const existing = yield* reader
        .table("turns")
        .index("by_account_turnId", (q) =>
          q.eq("accountId", ownerAccountId).eq("turnId", turnId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return existing.value;
      }

      let resolvedOrdinal = ordinal;
      if (resolvedOrdinal === undefined) {
        const lastTurn = yield* reader
          .table("turns")
          .index(
            "by_conv_ordinal",
            (q) =>
              q
                .eq("accountId", ownerAccountId)
                .eq("conversationId", conversationId),
            "desc",
          )
          .first()
          .pipe(Effect.orDie);
        resolvedOrdinal = Option.isSome(lastTurn)
          ? lastTurn.value.ordinal + 1
          : 1;
      }

      const now = Date.now();
      const id = yield* writer
        .table("turns")
        .insert({
          accountId: ownerAccountId,
          turnId,
          conversationId,
          ordinal: resolvedOrdinal,
          ...(operation !== undefined ? { operation } : {}),
          ...(digest !== undefined ? { digest } : {}),
          state: TURN_STATE_RUNNING,
          stopRequested: false,
          request,
          snapshot: { resumeAttempts: 0 },
          model,
          compute,
          costMsat: resolvedCostMsat,
          workspace: workspace ?? request.cwd,
          stopReason: "",
          error: "",
          createdMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("conversations")
        .patch(conv._id, {
          activeTurnId: turnId,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      yield* scheduleNotificationTransition({
        accountId: ownerAccountId,
        conversationId,
        ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
        turnId,
        threadTitle: conv.title || request.task.slice(0, 80) || "OpenAgents",
        triggerKind: "turn_started",
        detail: request.task.slice(0, 120),
        nowMs: now,
      });

      return yield* reader.table("turns").get(id).pipe(Effect.orDie);
    }),
);

const get = FunctionImpl.make(schema, turnsSpec, "get", ({ turnId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* findAccessibleTurnDoc(account.accountId, turnId, false);
  }),
);

const listByConversation = FunctionImpl.make(
  schema,
  turnsSpec,
  "listByConversation",
  ({ conversationId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const conv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        false,
      );
      if (conv === null) {
        return [];
      }

      return yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q
              .eq("accountId", conv.accountId)
              .eq("conversationId", conversationId),
          "asc",
        )
        .collect()
        .pipe(Effect.orDie);
    }),
);

const requestStop = FunctionImpl.make(
  schema,
  turnsSpec,
  "requestStop",
  ({ reason, turnId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleTurnDoc(
        account.accountId,
        turnId,
        true,
      );

      if (existing === null) {
        return yield* TurnNotFoundError.make({ turnId });
      }

      const now = Date.now();
      yield* writer
        .table("turns")
        .patch(existing._id, {
          stopRequested: true,
          ...(reason !== undefined ? { stopReason: reason } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("turns")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const updateCheckpoint = FunctionImpl.make(
  schema,
  turnsSpec,
  "updateCheckpoint",
  ({ checkpointRef, checkpointStorageId, gitCheckpoint, turnId, workspace }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleTurnDoc(
        account.accountId,
        turnId,
        true,
      );

      if (existing === null) {
        return yield* TurnNotFoundError.make({ turnId });
      }

      if (workspace !== undefined) {
        const byteLength = utf8ByteLength(JSON.stringify(workspace));
        if (
          byteLength > CHECKPOINT_INLINE_CAP_BYTES &&
          checkpointStorageId === undefined
        ) {
          return yield* CheckpointPayloadTooLargeError.make({
            byteLength,
            maxBytes: CHECKPOINT_INLINE_CAP_BYTES,
          });
        }
      }

      const nextSnapshot = {
        ...existing.snapshot,
        ...(workspace !== undefined ? { workspace } : {}),
        ...(gitCheckpoint !== undefined ? { gitCheckpoint } : {}),
      };
      const resolvedRef = checkpointRef ?? gitCheckpoint?.ref;

      yield* writer
        .table("turns")
        .patch(existing._id, {
          snapshot: nextSnapshot,
          ...(resolvedRef !== undefined ? { checkpointRef: resolvedRef } : {}),
          ...(checkpointStorageId !== undefined ? { checkpointStorageId } : {}),
          updatedMs: Date.now(),
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("turns")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const isLocalComputeTurn = (turn: {
  readonly compute: string;
  readonly request: { readonly local?: boolean | undefined };
}): boolean => turn.compute === "local" || turn.request.local === true;

const listRecoverable = FunctionImpl.make(
  schema,
  turnsSpec,
  "listRecoverable",
  ({ maxAgeMs, maxAttempts }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const now = Date.now();
      const effectiveMaxAgeMs = maxAgeMs ?? DEFAULT_RESUME_MAX_AGE_MS;
      const effectiveMaxAttempts = maxAttempts ?? DEFAULT_MAX_RESUME_ATTEMPTS;
      const minUpdatedMs = now - effectiveMaxAgeMs;

      const candidates = yield* reader
        .table("turns")
        .index(
          "by_recovery",
          (q) =>
            q
              .eq("state", TURN_STATE_RUNNING)
              .eq("stopRequested", false)
              .gte("updatedMs", minUpdatedMs),
          "desc",
        )
        .take(500)
        .pipe(Effect.orDie);

      return candidates
        .filter(
          (turn) =>
            turn.accountId === account.accountId &&
            !isLocalComputeTurn(turn) &&
            turn.snapshot.resumeAttempts < effectiveMaxAttempts,
        )
        .slice(0, 200);
    }),
);

const performClaimTurnForResume = (params: {
  readonly accountId: string;
  readonly turnId: string;
  readonly reason: string | undefined;
  readonly maxAttempts: number | undefined;
  readonly cooldownMs: number | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();
    const effectiveMaxAttempts =
      params.maxAttempts ?? DEFAULT_MAX_RESUME_ATTEMPTS;
    const effectiveCooldownMs = params.cooldownMs ?? DEFAULT_RESUME_COOLDOWN_MS;

    const turn = yield* findAccessibleTurnDoc(
      params.accountId,
      params.turnId,
      true,
    );

    if (turn === null) {
      return {
        claimed: false,
        reason: "not_found" as const,
        attempt: 0,
        turn: null,
      };
    }
    if (turn.stopRequested) {
      return {
        claimed: false,
        reason: "stop_requested" as const,
        attempt: turn.snapshot.resumeAttempts,
        turn,
      };
    }

    if (turn.state !== TURN_STATE_RUNNING) {
      return {
        claimed: false,
        reason: "not_running" as const,
        attempt: turn.snapshot.resumeAttempts,
        turn,
      };
    }

    if (isLocalComputeTurn(turn)) {
      return {
        claimed: false,
        reason: "local_compute" as const,
        attempt: turn.snapshot.resumeAttempts,
        turn,
      };
    }

    if (turn.snapshot.resumeAttempts >= effectiveMaxAttempts) {
      return {
        claimed: false,
        reason: "max_attempts_reached" as const,
        attempt: turn.snapshot.resumeAttempts,
        turn,
      };
    }

    if (
      turn.snapshot.lastResumeAtMs !== undefined &&
      now - turn.snapshot.lastResumeAtMs < effectiveCooldownMs
    ) {
      return {
        claimed: false,
        reason: "cooldown_active" as const,
        attempt: turn.snapshot.resumeAttempts,
        turn,
      };
    }

    const nextAttempt = turn.snapshot.resumeAttempts + 1;
    const nextSnapshot = {
      ...turn.snapshot,
      resumeAttempts: nextAttempt,
      lastResumeAtMs: now,
      lastResumeReason: params.reason ?? "auto_recovery",
    };

    yield* writer
      .table("turns")
      .patch(turn._id, {
        snapshot: nextSnapshot,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const updated = yield* reader
      .table("turns")
      .get(turn._id)
      .pipe(Effect.orDie);

    return {
      claimed: true,
      reason: "claimed" as const,
      attempt: nextAttempt,
      turn: updated,
    };
  });

const claimTurnForResume = FunctionImpl.make(
  schema,
  turnsSpec,
  "claimTurnForResume",
  ({ cooldownMs, maxAttempts, reason, turnId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* performClaimTurnForResume({
        accountId: account.accountId,
        turnId,
        reason,
        maxAttempts,
        cooldownMs,
      });
    }),
);

const listRecoverableInternal = FunctionImpl.make(
  schema,
  turnsSpec,
  "listRecoverableInternal",
  ({ limit, maxAgeMs, maxAttempts }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = Date.now();
      const effectiveMaxAgeMs = maxAgeMs ?? DEFAULT_RESUME_MAX_AGE_MS;
      const effectiveMaxAttempts = maxAttempts ?? DEFAULT_MAX_RESUME_ATTEMPTS;
      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), 500)
          : 100;
      const minUpdatedMs = now - effectiveMaxAgeMs;

      const scanLimit = Math.min(maxItems * 4, 1000);

      const candidates = yield* reader
        .table("turns")
        .index(
          "by_recovery",
          (q) =>
            q
              .eq("state", TURN_STATE_RUNNING)
              .eq("stopRequested", false)
              .gte("updatedMs", minUpdatedMs),
          "desc",
        )
        .take(scanLimit)
        .pipe(Effect.orDie);

      return candidates
        .filter(
          (turn) =>
            !isLocalComputeTurn(turn) &&
            turn.snapshot.resumeAttempts < effectiveMaxAttempts,
        )
        .slice(0, maxItems);
    }),
);

const claimTurnForResumeInternal = FunctionImpl.make(
  schema,
  turnsSpec,
  "claimTurnForResumeInternal",
  ({ accountId, cooldownMs, maxAttempts, reason, turnId }) =>
    performClaimTurnForResume({
      accountId,
      turnId,
      reason,
      maxAttempts,
      cooldownMs,
    }),
);

export default GroupImpl.make(schema, turnsSpec).pipe(
  Layer.provide(recordStart),
  Layer.provide(get),
  Layer.provide(listByConversation),
  Layer.provide(requestStop),
  Layer.provide(updateCheckpoint),
  Layer.provide(listRecoverable),
  Layer.provide(claimTurnForResume),
  Layer.provide(listRecoverableInternal),
  Layer.provide(claimTurnForResumeInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
