import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter, Storage } from "./_generated/services";
import eventsSpec, {
  EventConversationNotFoundError,
  InvalidEventComputeCostError,
  PayloadTooLargeError,
} from "./events.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  findAccessibleConversationDoc,
  findAccessibleTurnDoc,
} from "./shared/conversationAccess";
import {
  computeInferenceCostMicros,
  deductManagedCloudTurnCreditsInTx,
  isManagedProviderAccountId,
  resolveConversationBillingTeamIdInTx,
  usdMicrosToCostMsat,
} from "./shared/credits";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  EVENTS_DEFAULT_PAGE_LIMIT,
  EVENTS_MAX_PAGE_LIMIT,
  INLINE_PAYLOAD_CAP_BYTES,
  isComputeCostValid,
  resolveCompletedTurnState,
  STREAM_DELTAS_MAX_ROWS,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  utf8ByteLength,
} from "./shared/schemas";

const splitUtf8ByCap = (text: string, capBytes: number): Array<string> => {
  if (utf8ByteLength(text) <= capBytes) {
    return [text];
  }
  const chunks: Array<string> = [];
  let start = 0;
  // Conservative char step then trim to exact UTF-8 byte boundary
  while (start < text.length) {
    let end = Math.min(text.length, start + Math.max(1, Math.floor(capBytes / 2)));
    while (end < text.length && utf8ByteLength(text.slice(start, end)) < capBytes) {
      const next = Math.min(text.length, end + 4096);
      if (utf8ByteLength(text.slice(start, next)) > capBytes) break;
      end = next;
    }
    while (end > start + 1 && utf8ByteLength(text.slice(start, end)) > capBytes) {
      end -= 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
};

const generateUploadUrl = FunctionImpl.make(
  schema,
  eventsSpec,
  "generateUploadUrl",
  () =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      const url = yield* storage.generateUploadUrl;
      return url.toString();
    }),
);

const getBlobUrl = FunctionImpl.make(
  schema,
  eventsSpec,
  "getBlobUrl",
  ({ storageId }) =>
    Effect.gen(function* () {
      const storage = yield* Storage;
      return yield* storage.getUrl(storageId).pipe(
        Effect.map((url) => url.toString()),
        Effect.catchTag("BlobNotFoundError", () => Effect.succeed(null)),
      );
    }),
);

const appendEvent = FunctionImpl.make(
  schema,
  eventsSpec,
  "appendEvent",
  ({
    approvalStatus,
    blobByteLength,
    blobStorageId,
    compute,
    conversationId,
    costMsat,
    createdMs,
    diff,
    failed,
    kind,
    model,
    options,
    question,
    sourceDevice,
    stopReason,
    text,
    ticket,
    toolArgs,
    toolId,
    toolName,
    turnId,
    usage,
    workspace,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const resolvedCompute = compute ?? "cloud";
      const resolvedCostMsat = costMsat ?? 0;
      if (!isComputeCostValid(resolvedCompute, resolvedCostMsat)) {
        return yield* InvalidEventComputeCostError.make({
          compute: resolvedCompute,
          costMsat: resolvedCostMsat,
        });
      }

      const inlineText = text ?? "";
      const inlineDiff = diff ?? "";
      const inlineBytes =
        utf8ByteLength(inlineText) + utf8ByteLength(inlineDiff);

      if (inlineBytes > INLINE_PAYLOAD_CAP_BYTES) {
        return yield* PayloadTooLargeError.make({
          field: "text+diff",
          byteLength: inlineBytes,
          maxBytes: INLINE_PAYLOAD_CAP_BYTES,
        });
      }

      let conv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        true,
      );

      if (conv === null && turnId.trim().length > 0) {
        const existingTurn = yield* findAccessibleTurnDoc(
          account.accountId,
          turnId.trim(),
          true,
        );
        if (
          existingTurn !== null &&
          existingTurn.conversationId !== conversationId
        ) {
          conv = yield* findAccessibleConversationDoc(
            account.accountId,
            existingTurn.conversationId,
            true,
          );
        }
      }

      if (conv === null) {
        return yield* EventConversationNotFoundError.make({ conversationId });
      }

      const resolvedConversationId = conv.externalId;
      const ownerAccountId = conv.accountId;
      const now = createdMs ?? Date.now();
      let nextSeq = conv.lastEventSeq + 1;
      const resolvedApprovalStatus = approvalStatus ?? "";
      const resolvedStopReason = stopReason ?? "";

      // Load turn doc early so managed credit billing and usage cost attribution
      // have full provider/model/prompt context inside the same transaction.
      const turn = yield* reader
        .table("turns")
        .index("by_account_turnId", (q) =>
          q.eq("accountId", ownerAccountId).eq("turnId", turnId),
        )
        .first()
        .pipe(Effect.orDie);

      const effectiveProviderAccountId =
        (Option.isSome(turn) ? turn.value.request.providerAccountId : undefined) ??
        conv.providerAccountId;
      const effectiveModel =
        (model && model.trim().length > 0 ? model.trim() : undefined) ??
        (Option.isSome(turn) && turn.value.model.trim().length > 0
          ? turn.value.model.trim()
          : undefined) ??
        conv.threadModel ??
        "google/gemini-4-neon";

      let finalEventCostMsat = resolvedCostMsat;
      let finalUsage = usage ?? null;

      if (
        kind === "usage" &&
        finalUsage !== null &&
        resolvedCompute !== "local" &&
        isManagedProviderAccountId(effectiveProviderAccountId)
      ) {
        const computedStepMicros =
          typeof finalUsage.costUsdMicros === "number" &&
          Number.isFinite(finalUsage.costUsdMicros) &&
          finalUsage.costUsdMicros > 0
            ? Math.trunc(finalUsage.costUsdMicros)
            : computeInferenceCostMicros({
                model: effectiveModel,
                inputTokens: finalUsage.input,
                outputTokens: finalUsage.output + finalUsage.reasoning,
                cachedInputTokens: finalUsage.cacheRead,
              });
        if (finalUsage.costUsdMicros === undefined && computedStepMicros > 0) {
          finalUsage = { ...finalUsage, costUsdMicros: computedStepMicros };
        }
        if (finalEventCostMsat === 0 && computedStepMicros > 0) {
          finalEventCostMsat = usdMicrosToCostMsat(computedStepMicros);
        }
      }

      const shouldDeductManagedTurn =
        (kind === "completed" && failed !== true) || kind === "cancelled";
      const priorTurnEventsForBilling =
        shouldDeductManagedTurn &&
        (resolvedCompute === "sandbox" || resolvedCompute === "cloud") &&
        turnId.trim().length > 0
          ? yield* reader
              .table("turnEvents")
              .index("by_turn_seq", (q) =>
                q.eq("accountId", ownerAccountId).eq("turnId", turnId),
              )
              .collect()
              .pipe(Effect.orDie)
          : [];

      const turnAlreadyTerminal =
        Option.isSome(turn) &&
        (turn.value.state === TURN_STATE_COMPLETED ||
          turn.value.state === TURN_STATE_CANCELLED);

      let deductedCostMsat = 0;
      if (shouldDeductManagedTurn) {
        const userPromptChars = Option.isSome(turn)
          ? turn.value.request.task.length
          : 0;
        const billingTeamId = yield* resolveConversationBillingTeamIdInTx(conv);
        const deduction = yield* deductManagedCloudTurnCreditsInTx({
          accountId: ownerAccountId,
          ...(billingTeamId !== undefined ? { teamId: billingTeamId } : {}),
          actorAccountId: account.accountId,
          conversationId: resolvedConversationId,
          turnId,
          compute: resolvedCompute,
          providerAccountId: effectiveProviderAccountId,
          model: effectiveModel,
          turnAlreadyTerminal,
          priorTurnEvents: priorTurnEventsForBilling,
          currentEvents: [
            {
              kind,
              text: inlineText,
              failed: failed ?? false,
              stopReason: resolvedStopReason,
              usage: finalUsage,
            },
          ],
          userPromptChars,
          nowMs: now,
        });
        deductedCostMsat = deduction.costMsat;
        if (deduction.deductedMicros > 0 && !deduction.breakdown.hadUsageEvents) {
          // Guarantee zero silent credit debits: emit an auditable `usage` event
          // immediately before the terminal event whenever a turn (especially a
          // cancelled turn) incurs a credit charge without a prior usage event.
          yield* writer
            .table("turnEvents")
            .insert({
              accountId: ownerAccountId,
              conversationId: resolvedConversationId,
              turnId,
              sequence: nextSeq,
              kind: "usage",
              text: "",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: resolvedCompute,
              model: model ?? effectiveModel,
              costMsat: deduction.costMsat,
              sourceDevice: sourceDevice ?? conv.sourceDevice,
              workspace: workspace ?? conv.workspace,
              usage: {
                input: deduction.breakdown.inputTokens,
                output: deduction.breakdown.outputTokens,
                cacheRead: deduction.breakdown.cachedTokens,
                cacheWrite: 0,
                reasoning: deduction.breakdown.reasoningTokens,
                costUsdMicros: deduction.deductedMicros,
              },
              stopReason:
                kind === "cancelled"
                  ? resolvedStopReason || "stopped"
                  : resolvedStopReason,
              createdMs: now,
            })
            .pipe(Effect.orDie);
          nextSeq += 1;
        }
        if (finalEventCostMsat === 0 && deductedCostMsat > 0) {
          finalEventCostMsat = deductedCostMsat;
        }
      }

      const eventDocId = yield* writer
        .table("turnEvents")
        .insert({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          turnId,
          sequence: nextSeq,
          kind,
          text: inlineText,
          ...(blobStorageId !== undefined ? { blobStorageId } : {}),
          ...(blobByteLength !== undefined ? { blobByteLength } : {}),
          toolId: toolId ?? "",
          toolName: toolName ?? "",
          toolArgs: toolArgs ?? "",
          diff: inlineDiff,
          failed: failed ?? false,
          approvalStatus: resolvedApprovalStatus,
          ...(ticket !== undefined ? { ticket } : {}),
          ...(question !== undefined ? { question } : {}),
          ...(options !== undefined ? { options } : {}),
          compute: resolvedCompute,
          model: model ?? "",
          costMsat: finalEventCostMsat,
          sourceDevice: sourceDevice ?? conv.sourceDevice,
          workspace: workspace ?? conv.workspace,
          usage: finalUsage,
          stopReason: resolvedStopReason,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const isTerminal =
        kind === "completed" || kind === "failed" || kind === "cancelled";
      const shouldWakeSnooze =
        kind === "user_message" ||
        kind === "failed" ||
        (kind === "approval" && resolvedApprovalStatus === "requested") ||
        (failed === true && kind === "completed");
      const shouldUnsettle = kind === "user_message";
      const shouldMarkUnread =
        kind === "completed" ||
        kind === "failed" ||
        (kind === "approval" && resolvedApprovalStatus === "requested");

      yield* writer
        .table("conversations")
        .patch(conv._id, {
          lastEventSeq: nextSeq,
          updatedMs: now,
          ...(shouldWakeSnooze && conv.snoozedUntilMs !== undefined
            ? { snoozedUntilMs: undefined }
            : {}),
          ...(shouldUnsettle && conv.settledAtMs !== undefined
            ? { settledAtMs: undefined }
            : {}),
          ...(shouldMarkUnread ? { unread: true } : {}),
          ...(isTerminal ? { activeTurnId: undefined } : {}),
        })
        .pipe(Effect.orDie);

      if (Option.isSome(turn)) {
        if (kind === "approval") {
          const nextState =
            resolvedApprovalStatus === "requested"
              ? TURN_STATE_WAITING_APPROVAL
              : TURN_STATE_RUNNING;
          yield* writer
            .table("turns")
            .patch(turn.value._id, { state: nextState, updatedMs: now })
            .pipe(Effect.orDie);
        } else if (kind === "completed") {
          const resolvedState = resolveCompletedTurnState(resolvedStopReason);
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              state: resolvedState,
              stopReason: resolvedStopReason || "finished",
              ...(resolvedState === TURN_STATE_FAILED
                ? { error: inlineText || resolvedStopReason || "error" }
                : {}),
              costMsat:
                finalEventCostMsat > 0 ? finalEventCostMsat : turn.value.costMsat,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        } else if (kind === "failed") {
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              state: TURN_STATE_FAILED,
              stopReason: resolvedStopReason || "failed",
              error: inlineText || resolvedStopReason || "failed",
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        } else if (kind === "cancelled") {
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              state: TURN_STATE_CANCELLED,
              stopReason: resolvedStopReason || "cancelled",
              costMsat:
                finalEventCostMsat > 0 ? finalEventCostMsat : turn.value.costMsat,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        }
      }

      // Trigger Convex-driven mobile push & Live Activity dispatch on key event transitions
      if (kind === "approval" && resolvedApprovalStatus === "requested") {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          ...(ticket !== undefined ? { ticket } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "approval_pending",
          detail:
            inlineText ||
            (toolName && toolName.trim().length > 0
              ? `Approve ${toolName.trim()}`
              : question === true
                ? "Agent has a question"
                : "Approval required"),
          ...(conv.snoozedUntilMs !== undefined
            ? { snoozedUntilMs: conv.snoozedUntilMs }
            : {}),
          nowMs: now,
        });
      } else if (
        kind === "approval" &&
        (resolvedApprovalStatus === "approved" ||
          resolvedApprovalStatus === "denied" ||
          resolvedApprovalStatus === "steered")
      ) {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "turn_started",
          detail: "Resuming run",
          nowMs: now,
        });
      } else if (kind === "started") {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "turn_started",
          detail: inlineText || undefined,
          nowMs: now,
        });
      } else if (kind === "completed") {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "turn_completed",
          detail: inlineText || undefined,
          ...(conv.snoozedUntilMs !== undefined
            ? { snoozedUntilMs: conv.snoozedUntilMs }
            : {}),
          nowMs: now,
        });
      } else if (kind === "failed") {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "turn_failed",
          detail: inlineText || resolvedStopReason || "failed",
          ...(conv.snoozedUntilMs !== undefined
            ? { snoozedUntilMs: conv.snoozedUntilMs }
            : {}),
          nowMs: now,
        });
      } else if (kind === "cancelled") {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "turn_cancelled",
          nowMs: now,
        });
      }

      return yield* reader
        .table("turnEvents")
        .get(eventDocId)
        .pipe(Effect.orDie);
    }),
);

const listEvents = FunctionImpl.make(
  schema,
  eventsSpec,
  "listEvents",
  ({ afterSeq, conversationId, limit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), EVENTS_MAX_PAGE_LIMIT)
          : EVENTS_DEFAULT_PAGE_LIMIT;

      const conv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        false,
      );
      if (conv === null) {
        return [];
      }

      return yield* reader
        .table("turnEvents")
        .index(
          "by_conv_seq",
          (q) => {
            const base = q
              .eq("accountId", conv.accountId)
              .eq("conversationId", conversationId);
            return afterSeq !== undefined ? base.gt("sequence", afterSeq) : base;
          },
          "asc",
        )
        .take(maxItems)
        .pipe(Effect.orDie);
    }),
);

const appendStreamDelta = FunctionImpl.make(
  schema,
  eventsSpec,
  "appendStreamDelta",
  ({
    ciphertextEnvelope,
    conversationId,
    deltaSeq,
    deviceId,
    deviceOpSeq,
    encryptionTier,
    keyEpoch,
    kind,
    text,
    turnId,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const byteLength =
        utf8ByteLength(text) + utf8ByteLength(ciphertextEnvelope ?? "");
      if (byteLength > INLINE_PAYLOAD_CAP_BYTES) {
        return yield* PayloadTooLargeError.make({
          field: ciphertextEnvelope !== undefined ? "ciphertextEnvelope" : "text",
          byteLength,
          maxBytes: INLINE_PAYLOAD_CAP_BYTES,
        });
      }

      let conv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        true,
      );
      if (conv === null && turnId.trim().length > 0) {
        const existingTurn = yield* findAccessibleTurnDoc(
          account.accountId,
          turnId.trim(),
          true,
        );
        if (
          existingTurn !== null &&
          existingTurn.conversationId !== conversationId
        ) {
          conv = yield* findAccessibleConversationDoc(
            account.accountId,
            existingTurn.conversationId,
            true,
          );
        }
      }
      const ownerAccountId = conv?.accountId ?? account.accountId;
      const resolvedConversationId = conv?.externalId ?? conversationId;

      let resolvedSeq = deltaSeq;
      if (resolvedSeq === undefined) {
        const last = yield* reader
          .table("streamDeltas")
          .index(
            "by_turn_deltaSeq",
            (q) => q.eq("accountId", ownerAccountId).eq("turnId", turnId),
            "desc",
          )
          .first()
          .pipe(Effect.orDie);
        resolvedSeq = Option.isSome(last) ? last.value.deltaSeq + 1 : 1;
      }

      const id = yield* writer
        .table("streamDeltas")
        .insert({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          turnId,
          deltaSeq: resolvedSeq,
          kind,
          text: ciphertextEnvelope !== undefined ? "" : text,
          ...(encryptionTier !== undefined ? { encryptionTier } : {}),
          ...(keyEpoch !== undefined ? { keyEpoch } : {}),
          ...(ciphertextEnvelope !== undefined ? { ciphertextEnvelope } : {}),
          ...(deviceId !== undefined ? { deviceId } : {}),
          ...(deviceOpSeq !== undefined ? { deviceOpSeq } : {}),
          createdMs: Date.now(),
        })
        .pipe(Effect.orDie);

      return yield* reader.table("streamDeltas").get(id).pipe(Effect.orDie);
    }),
);

const listStreamDeltas = FunctionImpl.make(
  schema,
  eventsSpec,
  "listStreamDeltas",
  ({ afterDeltaSeq, turnId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const turn = yield* findAccessibleTurnDoc(account.accountId, turnId, false);
      const ownerAccountId = turn?.accountId ?? account.accountId;

      return yield* reader
        .table("streamDeltas")
        .index(
          "by_turn_deltaSeq",
          (q) => {
            const base = q
              .eq("accountId", ownerAccountId)
              .eq("turnId", turnId);
            return afterDeltaSeq !== undefined
              ? base.gt("deltaSeq", afterDeltaSeq)
              : base;
          },
          "asc",
        )
        .take(STREAM_DELTAS_MAX_ROWS)
        .pipe(Effect.orDie);
    }),
);

const compactStreamDeltas = FunctionImpl.make(
  schema,
  eventsSpec,
  "compactStreamDeltas",
  ({ compute, conversationId, model, sourceDevice, turnId, workspace }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const conv = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        true,
      );

      if (conv === null) {
        return yield* EventConversationNotFoundError.make({ conversationId });
      }

      const ownerAccountId = conv.accountId;

      const deltas = yield* reader
        .table("streamDeltas")
        .index(
          "by_turn_deltaSeq",
          (q) => q.eq("accountId", ownerAccountId).eq("turnId", turnId),
          "asc",
        )
        .take(STREAM_DELTAS_MAX_ROWS)
        .pipe(Effect.orDie);

      if (deltas.length === 0) {
        return {
          compactedDeltas: 0,
          createdEvents: 0,
          lastEventSeq: conv.lastEventSeq,
        };
      }

      // Coalesce contiguous plaintext runs only; NEVER concatenate AEAD ciphertext envelopes!
      const runs: Array<{
        readonly kind: "text_delta" | "thinking_delta";
        text: string;
        readonly encryptionTier?: "e2ee_pq" | "pro_cloud_cmek" | "pro_tee";
        readonly keyEpoch?: number;
        readonly ciphertextEnvelope?: string;
        readonly deviceId?: string;
        readonly deviceOpSeq?: number;
        readonly createdMs: number;
      }> = [];
      for (const delta of deltas) {
        const isEncryptedDelta =
          delta.ciphertextEnvelope !== undefined ||
          delta.encryptionTier === "e2ee_pq" ||
          conv.encryptionTier === "e2ee_pq";
        const tail = runs[runs.length - 1];
        if (
          !isEncryptedDelta &&
          tail &&
          tail.ciphertextEnvelope === undefined &&
          tail.kind === delta.kind
        ) {
          tail.text += delta.text;
        } else {
          runs.push({
            kind: delta.kind,
            text: delta.ciphertextEnvelope !== undefined ? "" : delta.text,
            ...(delta.encryptionTier !== undefined
              ? { encryptionTier: delta.encryptionTier }
              : conv.encryptionTier !== undefined
                ? { encryptionTier: conv.encryptionTier }
                : {}),
            ...(delta.keyEpoch !== undefined ? { keyEpoch: delta.keyEpoch } : {}),
            ...(delta.ciphertextEnvelope !== undefined
              ? { ciphertextEnvelope: delta.ciphertextEnvelope }
              : {}),
            ...(delta.deviceId !== undefined ? { deviceId: delta.deviceId } : {}),
            ...(delta.deviceOpSeq !== undefined
              ? { deviceOpSeq: delta.deviceOpSeq }
              : {}),
            createdMs: delta.createdMs,
          });
        }
      }

      const now = Date.now();
      let seq = conv.lastEventSeq;
      let createdEvents = 0;

      for (const run of runs) {
        if (run.ciphertextEnvelope !== undefined) {
          // Discrete framed OA3E ciphertext — never split or concatenate
          seq += 1;
          createdEvents += 1;
          yield* writer
            .table("turnEvents")
            .insert({
              accountId: ownerAccountId,
              conversationId,
              turnId,
              sequence: seq,
              kind: run.kind,
              text: "",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: compute ?? "local",
              model: model ?? "",
              costMsat: 0,
              sourceDevice: sourceDevice ?? conv.sourceDevice,
              workspace: workspace ?? conv.workspace,
              usage: null,
              stopReason: "",
              ...(run.encryptionTier !== undefined
                ? { encryptionTier: run.encryptionTier }
                : {}),
              ...(run.keyEpoch !== undefined ? { keyEpoch: run.keyEpoch } : {}),
              ciphertextEnvelope: run.ciphertextEnvelope,
              ...(run.deviceId !== undefined ? { deviceId: run.deviceId } : {}),
              ...(run.deviceOpSeq !== undefined
                ? { deviceOpSeq: run.deviceOpSeq }
                : {}),
              createdMs: run.createdMs,
            })
            .pipe(Effect.orDie);
          continue;
        }
        const chunks = splitUtf8ByCap(run.text, INLINE_PAYLOAD_CAP_BYTES);
        for (const chunk of chunks) {
          seq += 1;
          createdEvents += 1;
          yield* writer
            .table("turnEvents")
            .insert({
              accountId: ownerAccountId,
              conversationId,
              turnId,
              sequence: seq,
              kind: run.kind,
              text: chunk,
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: compute ?? "cloud",
              model: model ?? "",
              costMsat: 0,
              sourceDevice: sourceDevice ?? conv.sourceDevice,
              workspace: workspace ?? conv.workspace,
              usage: null,
              stopReason: "",
              createdMs: run.createdMs,
            })
            .pipe(Effect.orDie);
        }
      }

      // Delete ephemeral deltas now that durable turnEvents are committed
      for (const delta of deltas) {
        yield* writer.table("streamDeltas").delete(delta._id);
      }

      yield* writer
        .table("conversations")
        .patch(conv._id, {
          lastEventSeq: seq,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return {
        compactedDeltas: deltas.length,
        createdEvents,
        lastEventSeq: seq,
      };
    }),
);

export default GroupImpl.make(schema, eventsSpec).pipe(
  Layer.provide(generateUploadUrl),
  Layer.provide(getBlobUrl),
  Layer.provide(appendEvent),
  Layer.provide(listEvents),
  Layer.provide(appendStreamDelta),
  Layer.provide(listStreamDeltas),
  Layer.provide(compactStreamDeltas),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
