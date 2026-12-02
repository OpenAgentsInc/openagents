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
import { findAccessibleConversationDoc } from "./shared/conversationAccess";
import {
  INLINE_PAYLOAD_CAP_BYTES,
  isComputeCostValid,
  resolveCompletedTurnState,
  sha256Hex,
  TURN_STATE_CANCELLED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  utf8ByteLength,
} from "./shared/schemas";
import syncSpec, {
  CloudSyncReplySchema,
  InvalidSyncRequestError,
  SyncConflictError,
} from "./sync.spec";

const CC_SYNC_REPLY_SCHEMA = "openagents.chat.sync-reply.v2";

const canonicalSyncDigest = (args: {
  readonly operation: string;
  readonly conversation: string;
  readonly turn?: string | undefined;
  readonly title?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
  readonly compute?: string | undefined;
  readonly model?: string | undefined;
  readonly costMsat?: number | undefined;
  readonly sourceDevice?: string | undefined;
  readonly workspace?: string | undefined;
  readonly userText?: string | undefined;
  readonly output?: string | undefined;
  readonly stopReason?: string | undefined;
  readonly error?: string | undefined;
  readonly events?: ReadonlyArray<unknown> | undefined;
}): string =>
  sha256Hex(
    JSON.stringify({
      operation: args.operation,
      conversation: args.conversation,
      turn: args.turn ?? null,
      title: args.title ?? null,
      pinned: args.pinned ?? null,
      archived: args.archived ?? null,
      compute: args.compute ?? "cloud",
      model: args.model ?? "",
      costMsat: args.costMsat ?? 0,
      sourceDevice: args.sourceDevice ?? "",
      workspace: args.workspace ?? "",
      userText: args.userText ?? null,
      output: args.output ?? null,
      stopReason: args.stopReason ?? null,
      error: args.error ?? null,
      events: args.events ?? [],
    }),
  );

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

    const digest = canonicalSyncDigest(args);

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
        utf8ByteLength(ev.text ?? "") + utf8ByteLength(ev.diff ?? "");
      if (bytes > INLINE_PAYLOAD_CAP_BYTES) {
        return yield* InvalidSyncRequestError.make({
          reason: `event payload (${bytes} bytes) exceeds ${INLINE_PAYLOAD_CAP_BYTES} byte inline cap; offload to blobStorageId`,
        });
      }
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
      readonly createdMs: number;
    }> = [];

    if (rawEvents.length > 0) {
      for (const ev of rawEvents) {
        syntheticEvents.push({
          kind: ev.kind,
          text: ev.text ?? "",
          ...(ev.blobStorageId !== undefined
            ? { blobStorageId: ev.blobStorageId }
            : {}),
          ...(ev.blobByteLength !== undefined
            ? { blobByteLength: ev.blobByteLength }
            : {}),
          toolId: ev.toolId ?? "",
          toolName: ev.toolName ?? "",
          toolArgs: ev.toolArgs ?? "",
          diff: ev.diff ?? "",
          failed: ev.failed ?? false,
          approvalStatus: ev.approvalStatus ?? "",
          ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
          ...(ev.question !== undefined ? { question: ev.question } : {}),
          ...(ev.options !== undefined ? { options: ev.options } : {}),
          usage: ev.usage ?? null,
          stopReason: ev.stopReason ?? "",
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
    for (const ev of syntheticEvents) {
      lastEventSeq += 1;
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
        sourceDevice,
        workspace,
        revision,
        lastEventSeq,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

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
