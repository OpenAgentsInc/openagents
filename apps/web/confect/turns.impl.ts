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
  resolveConversationDocForTurn,
} from "./shared/conversationAccess";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  CHECKPOINT_INLINE_CAP_BYTES,
  DEFAULT_MAX_RESUME_ATTEMPTS,
  DEFAULT_RESUME_COOLDOWN_MS,
  DEFAULT_RESUME_MAX_AGE_MS,
  isComputeCostValid,
  sha256Hex,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_ROLLED_BACK,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  utf8ByteLength,
} from "./shared/schemas";
import snapshotsSpec from "./snapshots.spec";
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

    if (
      turn.compute === "cloud" &&
      now >= turn.updatedMs &&
      now - turn.updatedMs < 90_000
    ) {
      return {
        claimed: false,
        reason: "cooldown_active" as const,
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

// ---- Delegated snapshotsSpec Turn & Rewind Internal Procedures ----

const recordTurnStartInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "recordTurnStartInternal",
  ({
    accountId,
    compute,
    conversationId,
    createdMs,
    model,
    request,
    sourceDevice,
    turnId,
    workspace,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const conv = yield* resolveConversationDocForTurn({
        accountId,
        externalId: conversationId,
        turnId,
        workspace: workspace ?? request.cwd,
        sourceDevice: sourceDevice ?? "web",
      });

      const ownerAccountId = conv.accountId;
      const resolvedConversationId = conv.externalId;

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

      const lastTurn = yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q.eq("accountId", ownerAccountId).eq("conversationId", resolvedConversationId),
          "desc",
        )
        .first()
        .pipe(Effect.orDie);
      const ordinal = Option.isSome(lastTurn) ? lastTurn.value.ordinal + 1 : 1;
      const now = createdMs ?? Date.now();

      const id = yield* writer
        .table("turns")
        .insert({
          accountId: ownerAccountId,
          turnId,
          conversationId: resolvedConversationId,
          ordinal,
          operation: `turn_${turnId}`,
          digest: sha256Hex(JSON.stringify(request)),
          state: TURN_STATE_RUNNING,
          stopRequested: false,
          request,
          snapshot: { resumeAttempts: 0 },
          model,
          compute,
          costMsat: 0,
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
          updatedMs: Math.max(conv.updatedMs, now),
        })
        .pipe(Effect.orDie);

      return yield* reader.table("turns").get(id).pipe(Effect.orDie);
    }),
);

const markTurnStopRequestedInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "markTurnStopRequestedInternal",
  ({ accountId, conversationId, turnId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const conv = yield* findAccessibleConversationDoc(
        accountId,
        conversationId,
        true,
      );
      if (conv === null) return false;
      const ownerAccountId = conv.accountId;

      if (turnId !== undefined && turnId.length > 0) {
        const existing = yield* reader
          .table("turns")
          .index("by_account_turnId", (q) =>
            q.eq("accountId", ownerAccountId).eq("turnId", turnId),
          )
          .first()
          .pipe(Effect.orDie);
        if (
          Option.isNone(existing) ||
          existing.value.conversationId !== conversationId
        ) {
          return false;
        }
        yield* writer
          .table("turns")
          .patch(existing.value._id, { stopRequested: true, updatedMs: now })
          .pipe(Effect.orDie);
        return true;
      }

      const turns = yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q.eq("accountId", ownerAccountId).eq("conversationId", conversationId),
          "desc",
        )
        .take(20)
        .pipe(Effect.orDie);

      const target = turns.find(
        (t) =>
          t.state === TURN_STATE_RUNNING ||
          t.state === TURN_STATE_WAITING_APPROVAL,
      );
      if (!target) return false;
      yield* writer
        .table("turns")
        .patch(target._id, { stopRequested: true, updatedMs: now })
        .pipe(Effect.orDie);
      return true;
    }),
);

const saveTurnCheckpointInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "saveTurnCheckpointInternal",
  ({ accountId, turnId, workspace }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleTurnDoc(accountId, turnId, true);
      if (existing === null) return false;
      const st = existing.state;
      const canAcceptCompleted = workspace.reason === "pre_exit";
      if (
        st !== TURN_STATE_RUNNING &&
        st !== TURN_STATE_WAITING_APPROVAL &&
        !(canAcceptCompleted && st === TURN_STATE_COMPLETED)
      ) {
        return false;
      }

      yield* writer
        .table("turns")
        .patch(existing._id, {
          snapshot: {
            ...existing.snapshot,
            workspace,
          },
          updatedMs: Math.max(existing.updatedMs, workspace.capturedAtMs),
        })
        .pipe(Effect.orDie);
      return true;
    }),
);

const updateTurnStateInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "updateTurnStateInternal",
  ({ accountId, error, state, stopReason, turnId, updatedMs }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleTurnDoc(accountId, turnId, true);
      if (existing === null) return false;

      const now = updatedMs ?? Date.now();
      yield* writer
        .table("turns")
        .patch(existing._id, {
          ...(state !== undefined ? { state } : {}),
          ...(stopReason !== undefined ? { stopReason } : {}),
          ...(error !== undefined ? { error } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      if (
        state === TURN_STATE_COMPLETED ||
        state === TURN_STATE_FAILED ||
        state === TURN_STATE_CANCELLED
      ) {
        const conv = yield* findAccessibleConversationDoc(
          existing.accountId,
          existing.conversationId,
          false,
        );
        if (conv !== null && conv.activeTurnId === existing.turnId) {
          yield* writer
            .table("conversations")
            .patch(conv._id, {
              activeTurnId: undefined,
              updatedMs: Math.max(conv.updatedMs, now),
            })
            .pipe(Effect.orDie);
        }
      }
      return true;
    }),
);

const getTurnInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getTurnInternal",
  ({ accountId, turnId }) => findAccessibleTurnDoc(accountId, turnId, false),
);

const getLatestTurnInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getLatestTurnInternal",
  ({ accountId, conversationId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const conv = yield* findAccessibleConversationDoc(
        accountId,
        conversationId,
        false,
      );
      if (conv === null) return null;
      const latest = yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q.eq("accountId", conv.accountId).eq("conversationId", conversationId),
          "desc",
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(latest);
    }),
);

const listTurnsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listTurnsInternal",
  ({ accountId, conversationId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const conv = yield* findAccessibleConversationDoc(
        accountId,
        conversationId,
        false,
      );
      if (conv === null) return [];
      return yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q.eq("accountId", conv.accountId).eq("conversationId", conversationId),
          "asc",
        )
        .collect()
        .pipe(Effect.orDie);
    }),
);

const saveTurnGitCheckpointInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "saveTurnGitCheckpointInternal",
  ({ accountId, checkpointRef, gitCheckpoint, turnId }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      const existing = yield* findAccessibleTurnDoc(accountId, turnId, true);
      if (existing === null) return false;
      if (existing.state === TURN_STATE_ROLLED_BACK) return false;
      yield* writer
        .table("turns")
        .patch(existing._id, {
          checkpointRef,
          snapshot: {
            ...existing.snapshot,
            gitCheckpoint,
          },
          updatedMs: Math.max(existing.updatedMs, gitCheckpoint.capturedAtMs),
        })
        .pipe(Effect.orDie);
      return true;
    }),
);

const rewindConversationInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "rewindConversationInternal",
  ({ accountId, conversationId, targetOrdinal }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const conv = yield* findAccessibleConversationDoc(
        accountId,
        conversationId,
        true,
      );
      if (conv === null) {
        return {
          ok: false,
          rolledBackTurnIds: [],
          removedEventCount: 0,
          lastEventSeq: 0,
        };
      }
      const turns = yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q.eq("accountId", conv.accountId).eq("conversationId", conversationId),
          "asc",
        )
        .collect()
        .pipe(Effect.orDie);

      const now = Date.now();
      const rolledBackTurnIds: Array<string> = [];
      let removedEventCount = 0;

      for (const turn of turns) {
        if (turn.ordinal <= targetOrdinal) continue;
        rolledBackTurnIds.push(turn.turnId);
        const staleGit =
          turn.snapshot.gitCheckpoint !== undefined
            ? {
                ...turn.snapshot.gitCheckpoint,
                status: "stale" as const,
              }
            : undefined;
        yield* writer
          .table("turns")
          .patch(turn._id, {
            state: TURN_STATE_ROLLED_BACK,
            stopReason: "rolled_back",
            snapshot: {
              ...turn.snapshot,
              ...(staleGit !== undefined ? { gitCheckpoint: staleGit } : {}),
            },
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        const turnEvents = yield* reader
          .table("turnEvents")
          .index("by_turn_seq", (q) =>
            q.eq("accountId", conv.accountId).eq("turnId", turn.turnId),
          )
          .collect()
          .pipe(Effect.orDie);
        for (const ev of turnEvents) {
          yield* writer.table("turnEvents").delete(ev._id).pipe(Effect.orDie);
          removedEventCount += 1;
        }
      }

      const lastSurviving = yield* reader
        .table("turnEvents")
        .index(
          "by_conv_seq",
          (q) =>
            q.eq("accountId", conv.accountId).eq("conversationId", conversationId),
          "desc",
        )
        .first()
        .pipe(Effect.orDie);
      const lastEventSeq = Option.isSome(lastSurviving)
        ? lastSurviving.value.sequence
        : 0;

      yield* writer
        .table("conversations")
        .patch(conv._id, {
          activeTurnId: undefined,
          lastEventSeq,
          revision: conv.revision + 1,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return {
        ok: true,
        rolledBackTurnIds,
        removedEventCount,
        lastEventSeq,
      };
    }),
);

const pruneEmptyShadowConversationInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "pruneEmptyShadowConversationInternal",
  ({ accountId, externalId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const own = yield* reader
        .table("conversations")
        .index("by_account_externalId", (q) =>
          q.eq("accountId", accountId).eq("externalId", externalId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(own)) {
        return { deleted: false, reason: "not_found" };
      }

      const doc = own.value;
      if (
        doc.lastEventSeq > 0 ||
        doc.title.trim().length > 0 ||
        (doc.teamId !== undefined && doc.teamId.length > 0) ||
        (doc.projectId !== undefined && doc.projectId.length > 0)
      ) {
        return { deleted: false, reason: "not_empty_shadow" };
      }

      const ownEvents = yield* reader
        .table("turnEvents")
        .index("by_conv_seq", (q) =>
          q.eq("accountId", accountId).eq("conversationId", externalId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(ownEvents)) {
        return { deleted: false, reason: "has_events" };
      }

      const accessible = yield* findAccessibleConversationDoc(
        accountId,
        externalId,
        false,
      );
      if (accessible === null || accessible._id === doc._id) {
        return { deleted: false, reason: "no_shared_target" };
      }

      yield* writer.table("conversations").delete(doc._id);
      return { deleted: true, reason: "pruned" };
    }),
);

export const snapshotsTurnsInternalLayer = Layer.mergeAll(
  recordTurnStartInternal,
  markTurnStopRequestedInternal,
  saveTurnCheckpointInternal,
  updateTurnStateInternal,
  getTurnInternal,
  getLatestTurnInternal,
  listTurnsInternal,
  saveTurnGitCheckpointInternal,
  rewindConversationInternal,
  pruneEmptyShadowConversationInternal,
);
