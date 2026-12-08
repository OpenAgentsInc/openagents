import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import type turnEventsTable from "./_generated/tables/turnEvents";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  clampUtf8,
  findAccessibleConversationDoc,
  resolveConversationDocForTurn,
} from "./shared/conversationAccess";
import {
  computeInferenceCostMicros,
  deductManagedCloudTurnCreditsInTx,
  isManagedProviderAccountId,
  resolveConversationBillingTeamIdInTx,
  usdMicrosToCostMsat,
} from "./shared/credits";
import {
  checkE2eeSyncPreconditionsInTx,
  computeSyncOperationDigest,
  recordCommittedDeviceOpSeqInTx,
} from "./shared/e2eeSync";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  type EncryptionTier,
  INLINE_PAYLOAD_CAP_BYTES,
  isComputeCostValid,
  resolveCompletedTurnState,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  utf8ByteLength,
} from "./shared/schemas";
import snapshotsSpec, { InternalSyncReplySchema } from "./snapshots.spec";
import syncSpec, {
  CloudSyncReplySchema,
  DeviceRevokedError,
  EpochStaleError,
  InvalidSyncRequestError,
  SyncConflictError,
} from "./sync.spec";

const CC_SYNC_REPLY_SCHEMA = "openagents.chat.sync-reply.v2";

const applySync = FunctionImpl.make(schema, syncSpec, "applySync", (args) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const operation = args.operation.trim();
    const conversationId = args.conversation.trim();
    if (operation.length === 0 || conversationId.length === 0) {
      return yield* InvalidSyncRequestError.make({
        reason: "operation and conversation must be non-empty",
      });
    }

    const digest = computeSyncOperationDigest(args);
    const hasCiphertextEnvelope =
      (args.ciphertextEnvelope !== undefined &&
        args.ciphertextEnvelope.length > 0) ||
      (args.events ?? []).some(
        (ev) =>
          ev.ciphertextEnvelope !== undefined &&
          ev.ciphertextEnvelope.length > 0,
      );

    // 0. E2EE device revocation, permanent deviceOpSeq deduplication, and epoch freshness gate
    const e2eeCheck = yield* checkE2eeSyncPreconditionsInTx({
      accountId: account.accountId,
      deviceId: args.deviceId,
      deviceOpSeq: args.deviceOpSeq,
      keyEpoch: args.keyEpoch,
      encryptionTier: args.encryptionTier,
      hasCiphertextEnvelope,
    });
    if (e2eeCheck.kind === "device_revoked") {
      return yield* DeviceRevokedError.make({
        code: "DEVICE_REVOKED",
        deviceId: e2eeCheck.deviceId,
        reason: `Device ${e2eeCheck.deviceId} has been revoked`,
      });
    }
    if (e2eeCheck.kind === "epoch_stale") {
      return yield* EpochStaleError.make({
        code: "EPOCH_STALE",
        providedEpoch: e2eeCheck.providedEpoch,
        minWriteEpoch: e2eeCheck.minWriteEpoch,
        currentEpoch: e2eeCheck.currentEpoch,
      });
    }
    if (e2eeCheck.kind === "replayed_op_seq") {
      const replayConv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        false,
      );
      return {
        schema: CC_SYNC_REPLY_SCHEMA,
        conversation: conversationId,
        turn: args.turn?.trim() ?? "",
        revision: replayConv?.revision ?? 0,
        lastEventSeq: replayConv?.lastEventSeq ?? 0,
        replayed: true,
      };
    }

    // 1. Check idempotency receipt in `syncOperations`
    const existingOp = yield* reader
      .table("syncOperations")
      .index("by_account_op", (q) =>
        q.eq("accountId", account.accountId).eq("operation", operation),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existingOp)) {
      if (existingOp.value.digest !== digest) {
        return yield* SyncConflictError.make({
          operation,
          expectedDigest: existingOp.value.digest,
          actualDigest: digest,
        });
      }

      const decoded = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(CloudSyncReplySchema),
      )(existingOp.value.responseJson).pipe(Effect.orDie);

      return { ...decoded, replayed: true };
    }

    // 2. Validate compute/cost invariant and inline payload limits
    const compute = args.compute ?? "cloud";
    const costMsat = args.costMsat ?? 0;
    if (!isComputeCostValid(compute, costMsat)) {
      return yield* InvalidSyncRequestError.make({
        reason:
          compute === "local"
            ? "local compute must strictly carry costMsat === 0"
            : "costMsat must be a non-negative integer",
      });
    }

    const rawEvents = args.events ?? [];
    for (const ev of rawEvents) {
      const bytes =
        utf8ByteLength(ev.text ?? "") +
        utf8ByteLength(ev.diff ?? "") +
        utf8ByteLength(ev.ciphertextEnvelope ?? "");
      if (bytes > INLINE_PAYLOAD_CAP_BYTES) {
        return yield* InvalidSyncRequestError.make({
          reason: `event payload (${bytes} bytes) exceeds ${INLINE_PAYLOAD_CAP_BYTES} byte inline cap; offload to blobStorageId`,
        });
      }
    }
    if (
      args.ciphertextEnvelope !== undefined &&
      utf8ByteLength(args.ciphertextEnvelope) > INLINE_PAYLOAD_CAP_BYTES
    ) {
      return yield* InvalidSyncRequestError.make({
        reason: `ciphertextEnvelope exceeds ${INLINE_PAYLOAD_CAP_BYTES} byte inline cap`,
      });
    }

    if (
      args.userText !== undefined &&
      utf8ByteLength(args.userText) > INLINE_PAYLOAD_CAP_BYTES
    ) {
      return yield* InvalidSyncRequestError.make({
        reason: `userText exceeds ${INLINE_PAYLOAD_CAP_BYTES} byte inline cap`,
      });
    }
    if (
      args.output !== undefined &&
      utf8ByteLength(args.output) > INLINE_PAYLOAD_CAP_BYTES
    ) {
      return yield* InvalidSyncRequestError.make({
        reason: `output exceeds ${INLINE_PAYLOAD_CAP_BYTES} byte inline cap`,
      });
    }

    // 3. Ensure or update conversation (supports creator-agnostic team conversations)
    const now = Date.now();
    const existingConv = yield* findAccessibleConversationDoc(
      account.accountId,
      conversationId,
      true,
    );

    let convDocId;
    let ownerAccountId: string;
    let revision: number;
    let lastEventSeq: number;
    let sourceDevice = args.sourceDevice ?? "";
    let workspace = args.workspace ?? "";

    if (existingConv !== null) {
      convDocId = existingConv._id;
      ownerAccountId = existingConv.accountId;
      revision = existingConv.revision + 1;
      lastEventSeq = existingConv.lastEventSeq;
      sourceDevice = args.sourceDevice ?? existingConv.sourceDevice;
      workspace = args.workspace ?? existingConv.workspace;
    } else {
      ownerAccountId = account.accountId;
      revision = 1;
      lastEventSeq = 0;
      convDocId = yield* writer
        .table("conversations")
        .insert({
          accountId: ownerAccountId,
          externalId: conversationId,
          title: args.title ?? "",
          pinned: args.pinned ?? false,
          archived: args.archived ?? false,
          revision,
          sourceDevice,
          workspace,
          lastEventSeq: 0,
          ...(args.encryptionTier !== undefined
            ? { encryptionTier: args.encryptionTier }
            : {}),
          ...(args.keyEpoch !== undefined ? { keyEpoch: args.keyEpoch } : {}),
          ...(args.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: args.ciphertextEnvelope }
            : {}),
          ...(args.deviceId !== undefined ? { deviceId: args.deviceId } : {}),
          createdMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    }

    // 4. Record turn & events if present
    const turnId =
      args.turn && args.turn.trim().length > 0 ? args.turn.trim() : "";
    const model = args.model ?? "";

    const syntheticEvents: Array<{
      readonly kind:
        | "user_message"
        | "completed"
        | "failed"
        | "cancelled"
        | "started"
        | "text_delta"
        | "thinking_delta"
        | "tool_call"
        | "tool_progress"
        | "tool_result"
        | "approval"
        | "usage"
        | "unknown";
      readonly text: string;
      readonly blobStorageId?: typeof turnEventsTable.Fields.Type.blobStorageId;
      readonly blobByteLength?: number;
      readonly toolId: string;
      readonly toolName: string;
      readonly toolArgs: string;
      readonly diff: string;
      readonly failed: boolean;
      readonly approvalStatus: "" | "requested" | "approved" | "denied" | "steered";
      readonly ticket?: number;
      readonly question?: boolean;
      readonly options?: ReadonlyArray<string>;
      readonly usage: typeof turnEventsTable.Fields.Type.usage;
      readonly stopReason: string;
      readonly encryptionTier?: EncryptionTier;
      readonly keyEpoch?: number;
      readonly ciphertextEnvelope?: string;
      readonly deviceId?: string;
      readonly deviceOpSeq?: number;
      readonly createdMs: number;
    }> = [];

    if (rawEvents.length > 0) {
      for (const ev of rawEvents) {
        const evTier = ev.encryptionTier ?? args.encryptionTier;
        const evEpoch = ev.keyEpoch ?? args.keyEpoch;
        const evDeviceId = ev.deviceId ?? args.deviceId;
        const evDeviceOpSeq = ev.deviceOpSeq ?? args.deviceOpSeq;
        syntheticEvents.push({
          kind: ev.kind,
          text: ev.ciphertextEnvelope !== undefined ? "" : (ev.text ?? ""),
          ...(ev.blobStorageId !== undefined
            ? { blobStorageId: ev.blobStorageId }
            : {}),
          ...(ev.blobByteLength !== undefined
            ? { blobByteLength: ev.blobByteLength }
            : {}),
          toolId: ev.toolId ?? "",
          toolName: ev.ciphertextEnvelope !== undefined ? "" : (ev.toolName ?? ""),
          toolArgs: ev.ciphertextEnvelope !== undefined ? "" : (ev.toolArgs ?? ""),
          diff: ev.ciphertextEnvelope !== undefined ? "" : (ev.diff ?? ""),
          failed: ev.failed ?? false,
          approvalStatus: ev.approvalStatus ?? "",
          ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
          ...(ev.question !== undefined ? { question: ev.question } : {}),
          ...(ev.options !== undefined ? { options: ev.options } : {}),
          usage: ev.usage ?? null,
          stopReason: ev.stopReason ?? "",
          ...(evTier !== undefined ? { encryptionTier: evTier } : {}),
          ...(evEpoch !== undefined ? { keyEpoch: evEpoch } : {}),
          ...(ev.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: ev.ciphertextEnvelope }
            : {}),
          ...(evDeviceId !== undefined ? { deviceId: evDeviceId } : {}),
          ...(evDeviceOpSeq !== undefined ? { deviceOpSeq: evDeviceOpSeq } : {}),
          createdMs: ev.createdMs ?? now,
        });
      }
    } else if (turnId.length > 0) {
      if (args.userText !== undefined && args.userText.length > 0) {
        syntheticEvents.push({
          kind: "user_message",
          text: args.userText,
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed: false,
          approvalStatus: "",
          usage: null,
          stopReason: "",
          createdMs: now,
        });
      }
      if (args.error !== undefined && args.error.length > 0) {
        syntheticEvents.push({
          kind: "failed",
          text: args.error,
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed: true,
          approvalStatus: "",
          usage: null,
          stopReason: args.stopReason ?? "failed",
          createdMs: now,
        });
      } else if (args.output !== undefined) {
        syntheticEvents.push({
          kind: "completed",
          text: args.output,
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed: false,
          approvalStatus: "",
          usage: null,
          stopReason: args.stopReason ?? "finished",
          createdMs: now,
        });
      }
    }

    let terminalState: number = TURN_STATE_RUNNING;
    let derivedError: string | undefined = undefined;
    const insertedEventSeqs: Array<number> = [];
    for (const ev of syntheticEvents) {
      lastEventSeq += 1;
      insertedEventSeqs.push(lastEventSeq);
      if (ev.kind === "completed") {
        terminalState = resolveCompletedTurnState(ev.stopReason);
        if (terminalState === TURN_STATE_FAILED) {
          derivedError = ev.text || ev.stopReason || "error";
        }
      } else if (ev.kind === "failed") {
        terminalState = TURN_STATE_FAILED;
        derivedError = ev.text || ev.stopReason || "failed";
      } else if (ev.kind === "cancelled") {
        terminalState = TURN_STATE_CANCELLED;
      }

      yield* writer
        .table("turnEvents")
        .insert({
          accountId: ownerAccountId,
          conversationId,
          turnId,
          sequence: lastEventSeq,
          kind: ev.kind,
          text: ev.text,
          ...(ev.blobStorageId !== undefined
            ? { blobStorageId: ev.blobStorageId }
            : {}),
          ...(ev.blobByteLength !== undefined
            ? { blobByteLength: ev.blobByteLength }
            : {}),
          toolId: ev.toolId,
          toolName: ev.toolName,
          toolArgs: ev.toolArgs,
          diff: ev.diff,
          failed: ev.failed,
          approvalStatus: ev.approvalStatus,
          ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
          ...(ev.question !== undefined ? { question: ev.question } : {}),
          ...(ev.options !== undefined ? { options: ev.options } : {}),
          compute,
          model,
          costMsat,
          sourceDevice,
          workspace,
          usage: ev.usage,
          stopReason: ev.stopReason,
          ...(ev.encryptionTier !== undefined
            ? { encryptionTier: ev.encryptionTier }
            : {}),
          ...(ev.keyEpoch !== undefined ? { keyEpoch: ev.keyEpoch } : {}),
          ...(ev.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: ev.ciphertextEnvelope }
            : {}),
          ...(ev.deviceId !== undefined ? { deviceId: ev.deviceId } : {}),
          ...(ev.deviceOpSeq !== undefined
            ? { deviceOpSeq: ev.deviceOpSeq }
            : {}),
          createdMs: ev.createdMs,
        })
        .pipe(Effect.orDie);
    }

    if (turnId.length > 0) {
      const existingTurn = yield* reader
        .table("turns")
        .index("by_account_turnId", (q) =>
          q.eq("accountId", ownerAccountId).eq("turnId", turnId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existingTurn)) {
        const startsLocalUserTurn =
          compute === "local" &&
          syntheticEvents.some((ev) => ev.kind === "user_message");
        const recentTurns = yield* reader
          .table("turns")
          .index(
            "by_conv_ordinal",
            (q) =>
              q
                .eq("accountId", ownerAccountId)
                .eq("conversationId", conversationId),
            "desc",
          )
          .take(startsLocalUserTurn ? 25 : 1)
          .pipe(Effect.orDie);
        const lastTurn = recentTurns[0];
        const ordinal = lastTurn !== undefined ? lastTurn.ordinal + 1 : 1;

        if (startsLocalUserTurn) {
          for (const prior of recentTurns) {
            if (
              prior.turnId !== turnId &&
              prior.state === TURN_STATE_RUNNING &&
              (prior.compute === "local" || prior.request.local === true)
            ) {
              yield* writer
                .table("turns")
                .patch(prior._id, {
                  state: TURN_STATE_CANCELLED,
                  stopReason: prior.stopReason || "interrupted",
                  updatedMs: now,
                })
                .pipe(Effect.orDie);
            }
          }
        }

        yield* writer
          .table("turns")
          .insert({
            accountId: ownerAccountId,
            turnId,
            conversationId,
            ordinal,
            operation,
            digest,
            state: terminalState,
            stopRequested: false,
            request: {
              task: args.userText ?? "",
              cwd: workspace,
              ...(compute === "local" ? { local: true } : {}),
              ...(model.length > 0 ? { model } : {}),
            },
            snapshot: { resumeAttempts: 0 },
            model,
            compute,
            costMsat,
            workspace,
            stopReason: args.stopReason ?? "",
            error: args.error ?? derivedError ?? "",
            ...(args.encryptionTier !== undefined
              ? { encryptionTier: args.encryptionTier }
              : {}),
            ...(args.keyEpoch !== undefined ? { keyEpoch: args.keyEpoch } : {}),
            ...(args.ciphertextEnvelope !== undefined
              ? { ciphertextEnvelope: args.ciphertextEnvelope }
              : {}),
            ...(args.deviceId !== undefined ? { deviceId: args.deviceId } : {}),
            ...(args.deviceOpSeq !== undefined
              ? { deviceOpSeq: args.deviceOpSeq }
              : {}),
            createdMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("turns")
          .patch(existingTurn.value._id, {
            state:
              terminalState !== TURN_STATE_RUNNING
                ? terminalState
                : existingTurn.value.state,
            costMsat: costMsat > 0 ? costMsat : existingTurn.value.costMsat,
            stopReason: args.stopReason ?? existingTurn.value.stopReason,
            error: args.error ?? derivedError ?? existingTurn.value.error,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }
    }

    yield* writer
      .table("conversations")
      .patch(convDocId, {
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
        ...(args.archived !== undefined ? { archived: args.archived } : {}),
        ...(args.encryptionTier !== undefined
          ? { encryptionTier: args.encryptionTier }
          : {}),
        ...(args.keyEpoch !== undefined ? { keyEpoch: args.keyEpoch } : {}),
        ...(args.ciphertextEnvelope !== undefined
          ? { ciphertextEnvelope: args.ciphertextEnvelope }
          : {}),
        ...(args.deviceId !== undefined ? { deviceId: args.deviceId } : {}),
        sourceDevice,
        workspace,
        revision,
        lastEventSeq,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordCommittedDeviceOpSeqInTx({
      accountId: account.accountId,
      deviceId: args.deviceId,
      deviceOpSeq: args.deviceOpSeq,
      nowMs: now,
    });

    const reply = {
      schema: CC_SYNC_REPLY_SCHEMA,
      conversation: conversationId,
      turn: turnId,
      revision,
      lastEventSeq,
      replayed: false,
    };

    yield* writer
      .table("syncOperations")
      .insert({
        accountId: account.accountId,
        operation,
        digest,
        responseJson: JSON.stringify(reply),
        createdMs: now,
      })
      .pipe(Effect.orDie);

    const isOpaqueWakeSync =
      args.encryptionTier === "e2ee_pq" || hasCiphertextEnvelope;
    if (isOpaqueWakeSync) {
      for (let i = 0; i < syntheticEvents.length; i++) {
        const ev = syntheticEvents[i]!;
        const evSeq = insertedEventSeqs[i] ?? lastEventSeq;
        if (ev.kind === "approval" && ev.approvalStatus === "requested") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId,
            ...(turnId.length > 0 ? { turnId } : {}),
            ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
            threadTitle: "",
            triggerKind: "approval_pending",
            opaqueWake: true,
            eventSeq: evSeq,
            nowMs: ev.createdMs,
          });
        } else if (ev.kind === "completed") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId,
            ...(turnId.length > 0 ? { turnId } : {}),
            threadTitle: "",
            triggerKind: "turn_completed",
            opaqueWake: true,
            eventSeq: evSeq,
            nowMs: ev.createdMs,
          });
        } else if (ev.kind === "failed") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId,
            ...(turnId.length > 0 ? { turnId } : {}),
            threadTitle: "",
            triggerKind: "turn_failed",
            opaqueWake: true,
            eventSeq: evSeq,
            nowMs: ev.createdMs,
          });
        }
      }
    }

    return reply;
  }),
);

const getOperation = FunctionImpl.make(
  schema,
  syncSpec,
  "getOperation",
  ({ operation }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const existing = yield* reader
        .table("syncOperations")
        .index("by_account_op", (q) =>
          q.eq("accountId", account.accountId).eq("operation", operation),
        )
        .first()
        .pipe(Effect.orDie);

      return Option.getOrNull(existing);
    }),
);

export default GroupImpl.make(schema, syncSpec).pipe(
  Layer.provide(applySync),
  Layer.provide(getOperation),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);

// ---- Delegated snapshotsSpec Internal Sync Procedure ----

const applySyncInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "applySyncInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const operation = args.operation.trim();
      const conversationId = args.conversation.trim();
      if (operation.length === 0 || conversationId.length === 0) {
        return {
          ok: false,
          status: 400,
          message: "sync operation and conversation must be non-empty",
          reply: null,
          events: [],
        };
      }

      const compute = args.compute ?? "cloud";
      const costMsat = args.costMsat ?? 0;
      if (!isComputeCostValid(compute, costMsat)) {
        return {
          ok: false,
          status: 400,
          message: `Invalid compute/cost provenance: compute=${compute}, costMsat=${costMsat}`,
          reply: null,
          events: [],
        };
      }

      const digest = computeSyncOperationDigest(args);
      const hasCiphertextEnvelope =
        (args.ciphertextEnvelope !== undefined &&
          args.ciphertextEnvelope.length > 0) ||
        (args.events ?? []).some(
          (ev) =>
            ev.ciphertextEnvelope !== undefined &&
            ev.ciphertextEnvelope.length > 0,
        );

      const e2eeCheck = yield* checkE2eeSyncPreconditionsInTx({
        accountId: args.accountId,
        deviceId: args.deviceId,
        deviceOpSeq: args.deviceOpSeq,
        keyEpoch: args.keyEpoch,
        encryptionTier: args.encryptionTier,
        hasCiphertextEnvelope,
      });
      if (e2eeCheck.kind === "device_revoked") {
        return {
          ok: false,
          status: 401,
          code: "DEVICE_REVOKED" as const,
          message: `Device ${e2eeCheck.deviceId} has been revoked`,
          reply: null,
          events: [],
        };
      }
      if (e2eeCheck.kind === "epoch_stale") {
        return {
          ok: false,
          status: 409,
          code: "EPOCH_STALE" as const,
          minWriteEpoch: e2eeCheck.minWriteEpoch,
          currentEpoch: e2eeCheck.currentEpoch,
          message: `Key epoch ${e2eeCheck.providedEpoch} is stale (minWriteEpoch=${e2eeCheck.minWriteEpoch}, currentEpoch=${e2eeCheck.currentEpoch})`,
          reply: null,
          events: [],
        };
      }
      if (e2eeCheck.kind === "replayed_op_seq") {
        const replayConv = yield* findAccessibleConversationDoc(
          args.accountId,
          conversationId,
          false,
        );
        return {
          ok: true,
          status: 200,
          message: "",
          reply: {
            schema: CC_SYNC_REPLY_SCHEMA,
            conversation: replayConv?.externalId ?? conversationId,
            turn: args.turn?.trim() ?? "",
            revision: replayConv?.revision ?? 0,
            lastEventSeq: replayConv?.lastEventSeq ?? 0,
            replayed: true,
          },
          events: [],
        };
      }

      const existingOp = yield* reader
        .table("syncOperations")
        .index("by_account_op", (q) =>
          q.eq("accountId", args.accountId).eq("operation", operation),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingOp)) {
        if (existingOp.value.digest !== digest) {
          return {
            ok: false,
            status: 409,
            message: `Idempotency conflict for operation ${operation}: payload digest mismatch`,
            reply: null,
            events: [],
          };
        }
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(InternalSyncReplySchema),
        )(existingOp.value.responseJson).pipe(Effect.orDie);
        return {
          ok: true,
          status: 200,
          message: "",
          reply: { ...decoded, replayed: true },
          events: [],
        };
      }

      const now = Date.now();
      const conv = yield* resolveConversationDocForTurn({
        accountId: args.accountId,
        externalId: conversationId,
        turnId: args.turn,
        title: args.title,
        workspace: args.workspace,
        sourceDevice: args.sourceDevice,
      });
      const resolvedConversationId = conv.externalId;

      const metaChanged =
        args.title !== undefined ||
        args.pinned !== undefined ||
        args.archived !== undefined;
      const nextRevision = metaChanged ? conv.revision + 1 : conv.revision;
      const sourceDevice = args.sourceDevice ?? (conv.sourceDevice || "web");
      const workspace = args.workspace ?? conv.workspace;
      const turnId =
        args.turn && args.turn.trim().length > 0 ? args.turn.trim() : "";
      const model = args.model ?? "";

      const items: Array<{
        readonly kind: typeof turnEventsTable.Fields.Type.kind;
        text: string;
        readonly toolId: string;
        readonly toolName: string;
        readonly toolArgs: string;
        readonly diff: string;
        readonly failed: boolean;
        readonly approvalStatus: typeof turnEventsTable.Fields.Type.approvalStatus;
        readonly ticket?: number;
        readonly question?: boolean;
        readonly options?: ReadonlyArray<string>;
        usage: typeof turnEventsTable.Fields.Type.usage;
        costMsat: number;
        readonly stopReason: string;
        readonly encryptionTier?: EncryptionTier;
        readonly keyEpoch?: number;
        readonly ciphertextEnvelope?: string;
        readonly deviceId?: string;
        readonly deviceOpSeq?: number;
        readonly createdMs: number;
      }> = [];
      const effectiveEncryptionTier = args.encryptionTier ?? conv.encryptionTier;

      if (args.userText && args.userText.length > 0) {
        items.push({
          kind: "user_message",
          text: clampUtf8(args.userText, INLINE_PAYLOAD_CAP_BYTES).text,
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed: false,
          approvalStatus: "",
          usage: null,
          costMsat,
          stopReason: "",
          createdMs: now,
        });
      }

      for (const ev of args.events ?? []) {
        const t = clampUtf8(ev.text ?? "", INLINE_PAYLOAD_CAP_BYTES).text;
        const rem = Math.max(0, INLINE_PAYLOAD_CAP_BYTES - utf8ByteLength(t));
        const d = clampUtf8(ev.diff ?? "", rem).text;
        const evCostMsat =
          compute === "local"
            ? 0
            : typeof ev.costMsat === "number" &&
                Number.isInteger(ev.costMsat) &&
                ev.costMsat >= 0
              ? ev.costMsat
              : costMsat;
        const isEncryptedEvent =
          ev.ciphertextEnvelope !== undefined ||
          ev.encryptionTier === "e2ee_pq" ||
          effectiveEncryptionTier === "e2ee_pq" ||
          t.startsWith("oa_v2:");
        const prevItem = items[items.length - 1];
        if (
          !isEncryptedEvent &&
          (ev.kind === "text_delta" || ev.kind === "thinking_delta") &&
          prevItem !== undefined &&
          prevItem.ciphertextEnvelope === undefined &&
          !prevItem.text.startsWith("oa_v2:") &&
          prevItem.kind === ev.kind &&
          prevItem.costMsat === evCostMsat &&
          d.length === 0 &&
          prevItem.diff.length === 0 &&
          utf8ByteLength(prevItem.text) + utf8ByteLength(t) <= INLINE_PAYLOAD_CAP_BYTES
        ) {
          prevItem.text = `${prevItem.text}${t}`;
          continue;
        }
        const evTier = ev.encryptionTier ?? effectiveEncryptionTier;
        const evEpoch = ev.keyEpoch ?? args.keyEpoch;
        const evDeviceId = ev.deviceId ?? args.deviceId;
        const evDeviceOpSeq = ev.deviceOpSeq ?? args.deviceOpSeq;
        items.push({
          kind: ev.kind,
          text: ev.ciphertextEnvelope !== undefined ? "" : t,
          toolId: ev.toolId ?? "",
          toolName: ev.ciphertextEnvelope !== undefined ? "" : (ev.toolName ?? ""),
          toolArgs: ev.ciphertextEnvelope !== undefined ? "" : (ev.toolArgs ?? ""),
          diff: ev.ciphertextEnvelope !== undefined ? "" : d,
          failed: ev.failed ?? false,
          approvalStatus: ev.approvalStatus ?? "",
          ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
          ...(ev.question !== undefined ? { question: ev.question } : {}),
          ...(ev.options !== undefined ? { options: ev.options } : {}),
          usage: ev.usage ?? null,
          costMsat: evCostMsat,
          stopReason: ev.stopReason ?? "",
          ...(evTier !== undefined ? { encryptionTier: evTier } : {}),
          ...(evEpoch !== undefined ? { keyEpoch: evEpoch } : {}),
          ...(ev.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: ev.ciphertextEnvelope }
            : {}),
          ...(evDeviceId !== undefined ? { deviceId: evDeviceId } : {}),
          ...(evDeviceOpSeq !== undefined ? { deviceOpSeq: evDeviceOpSeq } : {}),
          createdMs: ev.createdMs ?? now,
        });
      }

      if (
        args.output &&
        args.output.length > 0 &&
        !(args.events ?? []).some((e) => e.kind === "completed")
      ) {
        items.push({
          kind: "completed",
          text: clampUtf8(args.output, INLINE_PAYLOAD_CAP_BYTES).text,
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed: false,
          approvalStatus: "",
          usage: null,
          costMsat,
          stopReason: args.stopReason ?? "finished",
          createdMs: now,
        });
      }

      let lastEventSeq = conv.lastEventSeq;
      let latestTs = conv.updatedMs;
      let terminalState: number | undefined;
      let terminalStopReason: string | undefined;
      let terminalError: string | undefined;
      const insertedEvents = [];

      const ownerAccountId = conv.accountId;
      const existingTurn =
        turnId.length > 0
          ? yield* reader
              .table("turns")
              .index("by_account_turnId", (q) =>
                q.eq("accountId", ownerAccountId).eq("turnId", turnId),
              )
              .first()
              .pipe(Effect.orDie)
          : Option.none();

      const turnAlreadyTerminalForBilling =
        Option.isSome(existingTurn) &&
        (existingTurn.value.state === TURN_STATE_COMPLETED ||
          existingTurn.value.state === TURN_STATE_CANCELLED);
      const turnProviderAccountIdForBilling = Option.isSome(existingTurn)
        ? existingTurn.value.request.providerAccountId
        : undefined;
      const turnModelForBilling =
        Option.isSome(existingTurn) && existingTurn.value.model.trim().length > 0
          ? existingTurn.value.model.trim()
          : undefined;
      const turnUserPromptCharsForBilling = Option.isSome(existingTurn)
        ? existingTurn.value.request.task.length
        : 0;

      const effectiveProviderAccountId =
        turnProviderAccountIdForBilling ?? conv.providerAccountId;
      const effectiveModelForBilling =
        (model.trim().length > 0 ? model.trim() : undefined) ??
        turnModelForBilling ??
        conv.threadModel ??
        "google/gemini-4-neon";

      if (
        compute !== "local" &&
        isManagedProviderAccountId(effectiveProviderAccountId)
      ) {
        for (const item of items) {
          if (item.kind !== "usage" || item.usage === null) continue;
          const stepMicros =
            typeof item.usage.costUsdMicros === "number" &&
            Number.isFinite(item.usage.costUsdMicros) &&
            item.usage.costUsdMicros > 0
              ? Math.trunc(item.usage.costUsdMicros)
              : computeInferenceCostMicros({
                  model: effectiveModelForBilling,
                  inputTokens: item.usage.input,
                  outputTokens: item.usage.output + item.usage.reasoning,
                  cachedInputTokens: item.usage.cacheRead,
                });
          if (item.usage.costUsdMicros === undefined && stepMicros > 0) {
            item.usage = { ...item.usage, costUsdMicros: stepMicros };
          }
          if (item.costMsat === 0 && stepMicros > 0) {
            item.costMsat = usdMicrosToCostMsat(stepMicros);
          }
        }
      }

      const batchHasBillableTerminal = items.some(
        (ev) =>
          (ev.kind === "completed" && ev.failed !== true) ||
          ev.kind === "cancelled",
      );
      const priorTurnEventsForBilling =
        batchHasBillableTerminal &&
        (compute === "sandbox" || compute === "cloud") &&
        turnId.length > 0
          ? yield* reader
              .table("turnEvents")
              .index("by_turn_seq", (q) =>
                q.eq("accountId", ownerAccountId).eq("turnId", turnId),
              )
              .collect()
              .pipe(Effect.orDie)
          : [];

      let deductedCostMsat = 0;
      if (batchHasBillableTerminal) {
        const billingTeamId = yield* resolveConversationBillingTeamIdInTx(conv);
        const deduction = yield* deductManagedCloudTurnCreditsInTx({
          accountId: ownerAccountId,
          ...(billingTeamId !== undefined ? { teamId: billingTeamId } : {}),
          actorAccountId: args.accountId,
          conversationId: resolvedConversationId,
          turnId,
          compute,
          providerAccountId: effectiveProviderAccountId,
          model: effectiveModelForBilling,
          turnAlreadyTerminal: turnAlreadyTerminalForBilling,
          priorTurnEvents: priorTurnEventsForBilling,
          currentEvents: items,
          userPromptChars: turnUserPromptCharsForBilling,
          nowMs: now,
        });
        deductedCostMsat = deduction.costMsat;
        const termIdx = items.findIndex(
          (ev) =>
            (ev.kind === "completed" && ev.failed !== true) ||
            ev.kind === "cancelled",
        );
        if (deduction.deductedMicros > 0 && termIdx >= 0) {
          const termEv = items[termIdx]!;
          if (termEv.costMsat === 0) {
            termEv.costMsat = deduction.costMsat;
          }
          if (!deduction.breakdown.hadUsageEvents) {
            items.splice(termIdx, 0, {
              kind: "usage",
              text: "",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              usage: {
                input: deduction.breakdown.inputTokens,
                output: deduction.breakdown.outputTokens,
                cacheRead: deduction.breakdown.cachedTokens,
                cacheWrite: 0,
                reasoning: deduction.breakdown.reasoningTokens,
                costUsdMicros: deduction.deductedMicros,
              },
              costMsat: deduction.costMsat,
              stopReason:
                termEv.kind === "cancelled"
                  ? termEv.stopReason || "stopped"
                  : termEv.stopReason,
              createdMs: termEv.createdMs,
            });
          }
        }
      }

      for (const ev of items) {
        lastEventSeq += 1;
        if (ev.createdMs > latestTs) latestTs = ev.createdMs;
        if (ev.kind === "approval") {
          if (ev.approvalStatus === "requested") {
            terminalState = TURN_STATE_WAITING_APPROVAL;
          } else if (
            ev.approvalStatus === "approved" ||
            ev.approvalStatus === "denied"
          ) {
            terminalState = TURN_STATE_RUNNING;
          }
        } else if (ev.kind === "completed") {
          terminalState = resolveCompletedTurnState(ev.stopReason);
          terminalStopReason = ev.stopReason || "finished";
          if (terminalState === TURN_STATE_FAILED) {
            terminalError = ev.text || ev.stopReason || "error";
          }
        } else if (ev.kind === "failed") {
          terminalState = TURN_STATE_FAILED;
          terminalStopReason = ev.stopReason || "failed";
          terminalError = ev.text || ev.stopReason || "failed";
        } else if (ev.kind === "cancelled") {
          terminalState = TURN_STATE_CANCELLED;
          terminalStopReason = ev.stopReason || "cancelled";
        }

        const docId = yield* writer
          .table("turnEvents")
          .insert({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            turnId,
            sequence: lastEventSeq,
            kind: ev.kind,
            text: ev.text,
            toolId: ev.toolId,
            toolName: ev.toolName,
            toolArgs: ev.toolArgs,
            diff: ev.diff,
            failed: ev.failed,
            approvalStatus: ev.approvalStatus,
            ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
            ...(ev.question !== undefined ? { question: ev.question } : {}),
            ...(ev.options !== undefined ? { options: ev.options } : {}),
            compute,
            model: model || effectiveModelForBilling,
            costMsat: ev.costMsat,
            sourceDevice,
            workspace,
            usage: ev.usage,
            stopReason: ev.stopReason,
            ...(ev.encryptionTier !== undefined
              ? { encryptionTier: ev.encryptionTier }
              : {}),
            ...(ev.keyEpoch !== undefined ? { keyEpoch: ev.keyEpoch } : {}),
            ...(ev.ciphertextEnvelope !== undefined
              ? { ciphertextEnvelope: ev.ciphertextEnvelope }
              : {}),
            ...(ev.deviceId !== undefined ? { deviceId: ev.deviceId } : {}),
            ...(ev.deviceOpSeq !== undefined
              ? { deviceOpSeq: ev.deviceOpSeq }
              : {}),
            createdMs: ev.createdMs,
          })
          .pipe(Effect.orDie);

        const doc = yield* reader.table("turnEvents").get(docId).pipe(Effect.orDie);
        insertedEvents.push(doc);
      }

      if (Option.isSome(existingTurn)) {
        const curState = existingTurn.value.state;
        const alreadyTerminal =
          curState === TURN_STATE_COMPLETED ||
          curState === TURN_STATE_FAILED ||
          curState === TURN_STATE_CANCELLED;
        const shouldPatchState =
          terminalState !== undefined &&
          (!alreadyTerminal ||
            terminalState === TURN_STATE_COMPLETED ||
            terminalState === TURN_STATE_FAILED ||
            terminalState === TURN_STATE_CANCELLED);

        yield* writer
          .table("turns")
          .patch(existingTurn.value._id, {
            ...(shouldPatchState && terminalState !== undefined
              ? { state: terminalState }
              : {}),
            ...(terminalStopReason !== undefined
              ? { stopReason: terminalStopReason }
              : args.stopReason !== undefined
                ? { stopReason: args.stopReason }
                : {}),
            ...(terminalError !== undefined
              ? { error: terminalError }
              : args.error !== undefined
                ? { error: args.error }
                : {}),
            ...(deductedCostMsat > 0
              ? { costMsat: deductedCostMsat }
              : costMsat > 0 && existingTurn.value.costMsat === 0
                ? { costMsat }
                : {}),
            updatedMs: Math.max(existingTurn.value.updatedMs, latestTs, now),
          })
          .pipe(Effect.orDie);
      }

      const endedTurn =
        terminalState === TURN_STATE_COMPLETED ||
        terminalState === TURN_STATE_FAILED ||
        terminalState === TURN_STATE_CANCELLED;

      yield* writer
        .table("conversations")
        .patch(conv._id, {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
          ...(args.archived !== undefined ? { archived: args.archived } : {}),
          ...(args.encryptionTier !== undefined
            ? { encryptionTier: args.encryptionTier }
            : {}),
          ...(args.keyEpoch !== undefined ? { keyEpoch: args.keyEpoch } : {}),
          ...(args.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: args.ciphertextEnvelope }
            : {}),
          ...(args.deviceId !== undefined ? { deviceId: args.deviceId } : {}),
          sourceDevice,
          workspace,
          revision: nextRevision,
          lastEventSeq,
          ...(endedTurn ? { activeTurnId: undefined } : {}),
          updatedMs: Math.max(latestTs, now),
        })
        .pipe(Effect.orDie);

      yield* recordCommittedDeviceOpSeqInTx({
        accountId: args.accountId,
        deviceId: args.deviceId,
        deviceOpSeq: args.deviceOpSeq,
        nowMs: now,
      });

      const reply = {
        schema: CC_SYNC_REPLY_SCHEMA,
        conversation: resolvedConversationId,
        turn: turnId,
        revision: nextRevision,
        lastEventSeq,
        replayed: false,
      };

      yield* writer
        .table("syncOperations")
        .insert({
          accountId: args.accountId,
          operation,
          digest,
          responseJson: JSON.stringify(reply),
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const threadTitle = args.title ?? conv.title ?? "OpenAgents";
      for (let i = 0; i < items.length; i++) {
        const ev = items[i]!;
        const evSeq = insertedEvents[i]?.sequence ?? lastEventSeq;
        const isOpaqueWake =
          effectiveEncryptionTier === "e2ee_pq" ||
          hasCiphertextEnvelope ||
          ev.ciphertextEnvelope !== undefined;

        if (ev.kind === "approval" && ev.approvalStatus === "requested") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            ...(conv.projectId !== undefined
              ? { projectId: conv.projectId }
              : {}),
            ...(turnId.length > 0 ? { turnId } : {}),
            ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
            threadTitle: isOpaqueWake ? "" : threadTitle,
            triggerKind: "approval_pending",
            ...(isOpaqueWake
              ? { opaqueWake: true, eventSeq: evSeq }
              : {
                  detail:
                    ev.text ||
                    (ev.toolName.trim().length > 0
                      ? `Approve ${ev.toolName.trim()}`
                      : ev.question === true
                        ? "Agent has a question"
                        : "Approval required"),
                }),
            ...(conv.snoozedUntilMs !== undefined
              ? { snoozedUntilMs: conv.snoozedUntilMs }
              : {}),
            nowMs: ev.createdMs,
          });
        } else if (ev.kind === "completed") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            ...(conv.projectId !== undefined
              ? { projectId: conv.projectId }
              : {}),
            ...(turnId.length > 0 ? { turnId } : {}),
            threadTitle: isOpaqueWake ? "" : threadTitle,
            triggerKind: "turn_completed",
            ...(isOpaqueWake
              ? { opaqueWake: true, eventSeq: evSeq }
              : { detail: ev.text || undefined }),
            ...(conv.snoozedUntilMs !== undefined
              ? { snoozedUntilMs: conv.snoozedUntilMs }
              : {}),
            nowMs: ev.createdMs,
          });
        } else if (ev.kind === "failed") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            ...(conv.projectId !== undefined
              ? { projectId: conv.projectId }
              : {}),
            ...(turnId.length > 0 ? { turnId } : {}),
            threadTitle: isOpaqueWake ? "" : threadTitle,
            triggerKind: "turn_failed",
            ...(isOpaqueWake
              ? { opaqueWake: true, eventSeq: evSeq }
              : { detail: ev.text || ev.stopReason || "failed" }),
            ...(conv.snoozedUntilMs !== undefined
              ? { snoozedUntilMs: conv.snoozedUntilMs }
              : {}),
            nowMs: ev.createdMs,
          });
        } else if (ev.kind === "cancelled") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            ...(conv.projectId !== undefined
              ? { projectId: conv.projectId }
              : {}),
            ...(turnId.length > 0 ? { turnId } : {}),
            threadTitle: isOpaqueWake ? "" : threadTitle,
            triggerKind: "turn_cancelled",
            ...(isOpaqueWake ? { opaqueWake: true, eventSeq: evSeq } : {}),
            nowMs: ev.createdMs,
          });
        }
      }

      return {
        ok: true,
        status: 200,
        message: "",
        reply,
        events: insertedEvents,
      };
    }),
);

export const snapshotsSyncInternalLayer = applySyncInternal;
