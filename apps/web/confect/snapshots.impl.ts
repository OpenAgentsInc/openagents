import { canonicalSyncDigest } from "@openagentsinc/shared/sync-digest";
import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import { snapshotsDesktopInternalLayer } from "./desktop.impl";
import { snapshotsEnvironmentsInternalLayer } from "./environments.impl";
import { snapshotsGitHubInternalLayer } from "./github.impl";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  canListConversationInScope,
  clampUtf8,
  type ConversationTeamRole,
  ensureConversationDoc,
  findAccessibleConversationDoc,
  resolveConversationDocForTurn,
  resolveConversationTenantAuthorization,
  resolveEffectiveTeamId,
  sanitizeConversationMembersForTeam,
} from "./shared/conversationAccess";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  INLINE_PAYLOAD_CAP_BYTES,
  resolveCompletedTurnState,
  STREAM_DELTAS_MAX_ROWS,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  utf8ByteLength,
} from "./shared/schemas";
import snapshotsSpec from "./snapshots.spec";
import { snapshotsSyncInternalLayer } from "./sync.impl";
import { snapshotsTurnsInternalLayer } from "./turns.impl";

export { canonicalSyncDigest };

// ---- Public Reactive Session Snapshot Query ----

const getSessionSnapshot = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getSessionSnapshot",
  ({ conversationId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const conversation = yield* findAccessibleConversationDoc(
        account.accountId,
        conversationId,
        false,
      );

      if (conversation === null) {
        return {
          conversation: null,
          events: [],
          streamDeltas: [],
          latestTurn: null,
        };
      }

      const ownerAccountId = conversation.accountId;

      const events = yield* reader
        .table("turnEvents")
        .index(
          "by_conv_seq",
          (q) =>
            q
              .eq("accountId", ownerAccountId)
              .eq("conversationId", conversationId),
          "asc",
        )
        .take(4096)
        .pipe(Effect.orDie);

      const latestTurnOpt = yield* reader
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

      const latestTurn = Option.getOrNull(latestTurnOpt);

      const activeTurnId =
        conversation.activeTurnId ??
        (latestTurn !== null &&
        (latestTurn.state === TURN_STATE_RUNNING ||
          latestTurn.state === TURN_STATE_WAITING_APPROVAL)
          ? latestTurn.turnId
          : undefined);

      const streamDeltas =
        activeTurnId !== undefined && activeTurnId.length > 0
          ? yield* reader
              .table("streamDeltas")
              .index(
                "by_turn_deltaSeq",
                (q) =>
                  q
                    .eq("accountId", ownerAccountId)
                    .eq("turnId", activeTurnId),
                "asc",
              )
              .take(STREAM_DELTAS_MAX_ROWS)
              .pipe(Effect.orDie)
          : [];

      return {
        conversation,
        events,
        streamDeltas,
        latestTurn,
      };
    }),
);

// ---- Internal Server Bridge: Conversations & Events ----

const ensureConversationInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "ensureConversationInternal",
  ({
    access,
    accountId,
    blockedQuestion,
    ciphertextEnvelope,
    deviceId,
    encryptionTier,
    externalId,
    forkedAtTurnId,
    forkedFromConversationId,
    isShared,
    isSideChat,
    keyEpoch,
    memberAccountIds,
    parentSessionId,
    projectId,
    sourceDevice,
    teamId,
    title,
    triageSummary,
    workspace,
  }) =>
    ensureConversationDoc({
      accountId,
      externalId,
      title,
      triageSummary,
      blockedQuestion,
      encryptionTier,
      keyEpoch,
      ciphertextEnvelope,
      deviceId,
      workspace,
      sourceDevice,
      teamId,
      projectId,
      access,
      memberAccountIds,
      isShared,
      forkedFromConversationId,
      forkedAtTurnId,
      parentSessionId,
      isSideChat,
    }),
);

const listConversationsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listConversationsInternal",
  ({ accountId, includeArchived, limit, projectId, teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), 250)
          : 100;
      const targetTeamId = teamId?.trim() ?? "";
      const targetProjectId = projectId?.trim() ?? "";
      const fetchLimit =
        targetProjectId.length > 0 ? Math.min(maxItems * 4, 500) : maxItems;

      if (targetTeamId.length > 0) {
        const membership = yield* reader
          .table("teamMembers")
          .index("by_team_account", (q) =>
            q.eq("teamId", targetTeamId).eq("accountId", accountId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(membership)) {
          return [];
        }

        const rawDocs =
          includeArchived === true
            ? (
                yield* Effect.all([
                  reader
                    .table("conversations")
                    .index(
                      "by_team_sidebar",
                      (q) => q.eq("teamId", targetTeamId).eq("archived", false),
                      "desc",
                    )
                    .take(fetchLimit)
                    .pipe(Effect.orDie),
                  reader
                    .table("conversations")
                    .index(
                      "by_team_sidebar",
                      (q) => q.eq("teamId", targetTeamId).eq("archived", true),
                      "desc",
                    )
                    .take(fetchLimit)
                    .pipe(Effect.orDie),
                ])
              ).flat()
            : yield* reader
                .table("conversations")
                .index(
                  "by_team_sidebar",
                  (q) => q.eq("teamId", targetTeamId).eq("archived", false),
                  "desc",
                )
                .take(fetchLimit)
                .pipe(Effect.orDie);

        const role = membership.value.role as ConversationTeamRole;
        return rawDocs
          .filter(
            (doc) =>
              doc.deleting !== true &&
              (targetProjectId.length === 0 || doc.projectId === targetProjectId) &&
              canListConversationInScope(
                {
                  accountId: doc.accountId,
                  teamId: targetTeamId,
                  access: doc.access,
                  memberAccountIds: doc.memberAccountIds,
                  isShared: doc.isShared,
                  deleting: doc.deleting,
                },
                accountId,
                role,
              ),
          )
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
            return a.externalId.localeCompare(b.externalId);
          })
          .slice(0, maxItems);
      }

      if (targetTeamId.length === 0 && targetProjectId.length > 0) {
        const proj = yield* reader
          .table("projects")
          .index("by_projectId", (q) => q.eq("projectId", targetProjectId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(proj) && proj.value.teamId && proj.value.teamId.length > 0) {
          const membership = yield* reader
            .table("teamMembers")
            .index("by_team_account", (q) =>
              q.eq("teamId", proj.value.teamId!).eq("accountId", accountId),
            )
            .first()
            .pipe(Effect.orDie);
          if (Option.isNone(membership)) {
            return [];
          }
          const role = membership.value.role as ConversationTeamRole;
          const projRows = yield* reader
            .table("conversations")
            .index("by_project", (q) => q.eq("projectId", targetProjectId), "desc")
            .take(fetchLimit)
            .pipe(Effect.orDie);
          return projRows
            .filter(
              (doc) =>
                doc.deleting !== true &&
                (includeArchived === true || doc.archived === false) &&
                canListConversationInScope(
                  {
                    accountId: doc.accountId,
                    teamId: doc.teamId ?? proj.value.teamId,
                    access: doc.access,
                    memberAccountIds: doc.memberAccountIds,
                    isShared: doc.isShared,
                    deleting: doc.deleting,
                  },
                  accountId,
                  role,
                ),
            )
            .sort((a, b) => {
              if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
              if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
              return a.externalId.localeCompare(b.externalId);
            })
            .slice(0, maxItems);
        }
      }

      if (includeArchived === true) {
        const [active, archived] = yield* Effect.all([
          reader
            .table("conversations")
            .index(
              "by_account_sidebar",
              (q) => q.eq("accountId", accountId).eq("archived", false),
              "desc",
            )
            .take(fetchLimit)
            .pipe(Effect.orDie),
          reader
            .table("conversations")
            .index(
              "by_account_sidebar",
              (q) => q.eq("accountId", accountId).eq("archived", true),
              "desc",
            )
            .take(fetchLimit)
            .pipe(Effect.orDie),
        ]);
        return [...active, ...archived]
          .filter(
            (doc) =>
              doc.deleting !== true &&
              (doc.teamId === undefined || doc.teamId.length === 0) &&
              (targetProjectId.length === 0 || doc.projectId === targetProjectId),
          )
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
            if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
            return a.externalId.localeCompare(b.externalId);
          })
          .slice(0, maxItems);
      }

      const rows = yield* reader
        .table("conversations")
        .index(
          "by_account_sidebar",
          (q) => q.eq("accountId", accountId).eq("archived", false),
          "desc",
        )
        .take(fetchLimit)
        .pipe(Effect.orDie);

      return rows
        .filter(
          (doc) =>
            doc.deleting !== true &&
            (doc.teamId === undefined || doc.teamId.length === 0) &&
            (targetProjectId.length === 0 || doc.projectId === targetProjectId),
        )
        .slice(0, maxItems);
    }),
);

const getConversationInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getConversationInternal",
  ({ accountId, externalId }) =>
    findAccessibleConversationDoc(accountId, externalId, false),
);

const updateConversationMetaInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "updateConversationMetaInternal",
  ({
    access,
    accountId,
    archived,
    archivedAtMs,
    autoSettleOptOut,
    blockedQuestion,
    branchName,
    ciphertextEnvelope,
    desktopHostId,
    deviceId,
    encryptionTier,
    executionTarget,
    externalId,
    isShared,
    isSideChat,
    keyEpoch,
    lastReadAtMs,
    memberAccountIds,
    parentSessionId,
    pinned,
    projectId,
    settledAtMs,
    snoozedUntilMs,
    teamId,
    title,
    triageSummary,
    unread,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* findAccessibleConversationDoc(
        accountId,
        externalId,
        true,
      );
      if (existing === null) {
        return null;
      }
      const nextTeamResolved =
        teamId !== undefined
          ? teamId === null || teamId.trim().length === 0
            ? undefined
            : (yield* resolveEffectiveTeamId(accountId, teamId, undefined))
          : existing.teamId;
      const sanitizedAcl =
        access !== undefined || memberAccountIds !== undefined
          ? yield* sanitizeConversationMembersForTeam({
              teamId: nextTeamResolved,
              access: access ?? existing.access,
              memberAccountIds: memberAccountIds ?? existing.memberAccountIds,
              ownerAccountId: existing.accountId,
            })
          : undefined;
      const now = Date.now();
      const computedArchivedAt =
        archivedAtMs !== undefined
          ? archivedAtMs === null
            ? undefined
            : archivedAtMs
          : archived === true
            ? existing.archivedAtMs ?? now
            : archived === false
              ? undefined
              : undefined;

      yield* writer
        .table("conversations")
        .patch(existing._id, {
          ...(title !== undefined ? { title } : {}),
          ...(pinned !== undefined ? { pinned } : {}),
          ...(archived !== undefined ? { archived } : {}),
          ...(archived !== undefined || archivedAtMs !== undefined
            ? { archivedAtMs: computedArchivedAt }
            : {}),
          ...(settledAtMs !== undefined
            ? { settledAtMs: settledAtMs === null ? undefined : settledAtMs }
            : {}),
          ...(snoozedUntilMs !== undefined
            ? { snoozedUntilMs: snoozedUntilMs === null ? undefined : snoozedUntilMs }
            : {}),
          ...(autoSettleOptOut !== undefined ? { autoSettleOptOut } : {}),
          ...(lastReadAtMs !== undefined ? { lastReadAtMs } : {}),
          ...(unread !== undefined ? { unread } : {}),
          ...(isSideChat !== undefined ? { isSideChat } : {}),
          ...(parentSessionId !== undefined
            ? {
                parentSessionId:
                  parentSessionId === null || parentSessionId.trim().length === 0
                    ? undefined
                    : parentSessionId.trim(),
              }
            : {}),
          ...(teamId !== undefined ? { teamId: nextTeamResolved } : {}),
          ...(projectId !== undefined
            ? {
                projectId:
                  projectId === null || projectId.trim().length === 0
                    ? undefined
                    : projectId.trim(),
              }
            : {}),
          ...(sanitizedAcl?.access !== undefined
            ? { access: sanitizedAcl.access }
            : {}),
          ...(sanitizedAcl?.memberAccountIds !== undefined
            ? { memberAccountIds: sanitizedAcl.memberAccountIds }
            : {}),
          ...(isShared !== undefined ? { isShared } : {}),
          ...(executionTarget !== undefined ? { executionTarget } : {}),
          ...(desktopHostId !== undefined
            ? {
                desktopHostId:
                  desktopHostId === null || desktopHostId.trim().length === 0
                    ? undefined
                    : desktopHostId.trim(),
              }
            : {}),
          ...(branchName !== undefined
            ? {
                branchName:
                  branchName === null || branchName.trim().length === 0
                    ? undefined
                    : branchName.trim(),
              }
            : {}),
          ...(triageSummary !== undefined
            ? {
                triageSummary:
                  triageSummary === null ? undefined : triageSummary,
              }
            : {}),
          ...(blockedQuestion !== undefined
            ? {
                blockedQuestion:
                  blockedQuestion === null ? undefined : blockedQuestion,
              }
            : {}),
          ...(encryptionTier !== undefined ? { encryptionTier } : {}),
          ...(keyEpoch !== undefined ? { keyEpoch } : {}),
          ...(ciphertextEnvelope !== undefined ? { ciphertextEnvelope } : {}),
          ...(deviceId !== undefined ? { deviceId } : {}),
          revision: existing.revision + 1,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("conversations")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const appendEventInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "appendEventInternal",
  ({
    accountId,
    approvalStatus,
    ciphertextEnvelope,
    compute,
    conversationId,
    costMsat,
    createdMs,
    deviceId,
    deviceOpSeq,
    diff,
    encryptionTier,
    failed,
    keyEpoch,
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
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const conv = yield* resolveConversationDocForTurn({
        accountId,
        externalId: conversationId,
        turnId,
        workspace,
        sourceDevice,
      });

      const resolvedConversationId = conv.externalId;
      const resolvedCompute = compute ?? "cloud";
      const resolvedCostMsat =
        resolvedCompute === "local" ? 0 : Math.max(0, Math.floor(costMsat ?? 0));
      const clampedText = clampUtf8(text ?? "", INLINE_PAYLOAD_CAP_BYTES).text;
      const remainingCap = Math.max(
        0,
        INLINE_PAYLOAD_CAP_BYTES - utf8ByteLength(clampedText),
      );
      const clampedDiff = clampUtf8(diff ?? "", remainingCap).text;
      const now = createdMs ?? Date.now();
      const nextSeq = conv.lastEventSeq + 1;
      const resolvedApprovalStatus = approvalStatus ?? "";
      const resolvedStopReason = stopReason ?? "";

      const ownerAccountId = conv.accountId;

      const eventDocId = yield* writer
        .table("turnEvents")
        .insert({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          turnId,
          sequence: nextSeq,
          kind,
          text: clampedText,
          toolId: toolId ?? "",
          toolName: toolName ?? "",
          toolArgs: toolArgs ?? "",
          diff: clampedDiff,
          failed: failed ?? false,
          approvalStatus: resolvedApprovalStatus,
          ...(ticket !== undefined ? { ticket } : {}),
          ...(question !== undefined ? { question } : {}),
          ...(options !== undefined ? { options: options } : {}),
          compute: resolvedCompute,
          model: model ?? "",
          costMsat: resolvedCostMsat,
          sourceDevice: sourceDevice ?? (conv.sourceDevice || "web"),
          workspace: workspace ?? conv.workspace,
          usage: usage ?? null,
          stopReason: resolvedStopReason,
          ...(encryptionTier !== undefined ? { encryptionTier } : {}),
          ...(keyEpoch !== undefined ? { keyEpoch } : {}),
          ...(ciphertextEnvelope !== undefined ? { ciphertextEnvelope } : {}),
          ...(deviceId !== undefined ? { deviceId } : {}),
          ...(deviceOpSeq !== undefined ? { deviceOpSeq } : {}),
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const isTerminal =
        kind === "completed" || kind === "failed" || kind === "cancelled";
      const isTurnStart =
        kind === "started" && !resolvedStopReason.startsWith("phase:");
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
          updatedMs: Math.max(conv.updatedMs, now),
          ...(sourceDevice && sourceDevice.length > 0 ? { sourceDevice } : {}),
          ...(workspace && workspace.length > 0 ? { workspace } : {}),
          ...(shouldWakeSnooze && conv.snoozedUntilMs !== undefined
            ? { snoozedUntilMs: undefined }
            : {}),
          ...(shouldUnsettle && conv.settledAtMs !== undefined
            ? { settledAtMs: undefined }
            : {}),
          ...(shouldMarkUnread ? { unread: true } : {}),
          ...(isTerminal
            ? { activeTurnId: undefined }
            : isTurnStart
              ? { activeTurnId: turnId }
              : {}),
        })
        .pipe(Effect.orDie);

      const turn = yield* reader
        .table("turns")
        .index("by_account_turnId", (q) =>
          q.eq("accountId", ownerAccountId).eq("turnId", turnId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(turn)) {
        const alreadyTerminal =
          turn.value.state === TURN_STATE_COMPLETED ||
          turn.value.state === TURN_STATE_FAILED ||
          turn.value.state === TURN_STATE_CANCELLED;
        if (kind === "approval") {
          if (!alreadyTerminal) {
            const nextState =
              resolvedApprovalStatus === "requested"
                ? TURN_STATE_WAITING_APPROVAL
                : resolvedApprovalStatus === "approved" ||
                    resolvedApprovalStatus === "denied"
                  ? TURN_STATE_RUNNING
                  : turn.value.state;
            yield* writer
              .table("turns")
              .patch(turn.value._id, {
                state: nextState,
                updatedMs: Math.max(turn.value.updatedMs, now),
              })
              .pipe(Effect.orDie);
          }
        } else if (kind === "completed") {
          const resolvedState = resolveCompletedTurnState(resolvedStopReason);
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              state: resolvedState,
              stopReason: resolvedStopReason || "finished",
              ...(resolvedState === TURN_STATE_FAILED
                ? { error: clampedText || resolvedStopReason || "error" }
                : {}),
              costMsat:
                resolvedCostMsat > 0 ? resolvedCostMsat : turn.value.costMsat,
              updatedMs: Math.max(turn.value.updatedMs, now),
            })
            .pipe(Effect.orDie);
        } else if (kind === "failed") {
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              state: TURN_STATE_FAILED,
              stopReason: resolvedStopReason || "failed",
              error: clampedText || resolvedStopReason || "failed",
              updatedMs: Math.max(turn.value.updatedMs, now),
            })
            .pipe(Effect.orDie);
        } else if (kind === "cancelled") {
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              state: TURN_STATE_CANCELLED,
              stopReason: resolvedStopReason || "cancelled",
              updatedMs: Math.max(turn.value.updatedMs, now),
            })
            .pipe(Effect.orDie);
        } else if (!alreadyTerminal) {
          yield* writer
            .table("turns")
            .patch(turn.value._id, {
              updatedMs: Math.max(turn.value.updatedMs, now),
            })
            .pipe(Effect.orDie);
        }
      }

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
            clampedText ||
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
      } else if (kind === "completed") {
        yield* scheduleNotificationTransition({
          accountId: ownerAccountId,
          conversationId: resolvedConversationId,
          ...(conv.projectId !== undefined ? { projectId: conv.projectId } : {}),
          ...(turnId.length > 0 ? { turnId } : {}),
          threadTitle: conv.title || "OpenAgents",
          triggerKind: "turn_completed",
          detail: clampedText || undefined,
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
          detail: clampedText || resolvedStopReason || "failed",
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

const listEventsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listEventsInternal",
  ({ accountId, afterSeq, conversationId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), 2000)
          : 512;

      const conv = yield* findAccessibleConversationDoc(
        accountId,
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
            return afterSeq !== undefined && afterSeq > 0
              ? base.gt("sequence", afterSeq)
              : base;
          },
          "asc",
        )
        .take(maxItems)
        .pipe(Effect.orDie);
    }),
);

const resolveConversationTenantInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "resolveConversationTenantInternal",
  ({ accountId, projectId, requireWrite, teamId }) =>
    resolveConversationTenantAuthorization({
      accountId,
      teamId,
      projectId,
      requireWrite,
    }),
);

const importEventsBatchInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "importEventsBatchInternal",
  ({ accountId, conversationId, events, sourceDevice, workspace }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      const conv = yield* findAccessibleConversationDoc(
        accountId,
        conversationId,
        true,
      );
      if (conv === null || events.length === 0) {
        return {
          appendedCount: 0,
          lastEventSeq: conv?.lastEventSeq ?? 0,
        };
      }

      const capped = events.slice(0, 300);
      const ownerAccountId = conv.accountId;
      const resolvedConversationId = conv.externalId;
      let seq = conv.lastEventSeq;
      let maxUpdatedMs = conv.updatedMs;

      for (const ev of capped) {
        seq += 1;
        const resolvedCompute = ev.compute ?? "cloud";
        const resolvedCostMsat =
          resolvedCompute === "local"
            ? 0
            : Math.max(0, Math.floor(ev.costMsat ?? 0));
        const clampedText = clampUtf8(
          ev.text ?? "",
          INLINE_PAYLOAD_CAP_BYTES,
        ).text;
        const remainingCap = Math.max(
          0,
          INLINE_PAYLOAD_CAP_BYTES - utf8ByteLength(clampedText),
        );
        const clampedDiff = clampUtf8(ev.diff ?? "", remainingCap).text;
        const evNow = ev.createdMs ?? Date.now();
        if (evNow > maxUpdatedMs) maxUpdatedMs = evNow;

        yield* writer
          .table("turnEvents")
          .insert({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            turnId: ev.turnId,
            sequence: seq,
            kind: ev.kind,
            text: clampedText,
            toolId: ev.toolId ?? "",
            toolName: ev.toolName ?? "",
            toolArgs: ev.toolArgs ?? "",
            diff: clampedDiff,
            failed: ev.failed ?? false,
            approvalStatus: ev.approvalStatus ?? "",
            ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
            ...(ev.question !== undefined ? { question: ev.question } : {}),
            ...(ev.options !== undefined ? { options: ev.options } : {}),
            compute: resolvedCompute,
            model: ev.model ?? "",
            costMsat: resolvedCostMsat,
            sourceDevice:
              ev.sourceDevice ?? sourceDevice ?? (conv.sourceDevice || "web"),
            workspace: ev.workspace ?? workspace ?? conv.workspace,
            usage: ev.usage ?? null,
            stopReason: ev.stopReason ?? "",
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
            createdMs: evNow,
          })
          .pipe(Effect.orDie);
      }

      yield* writer
        .table("conversations")
        .patch(conv._id, {
          lastEventSeq: seq,
          updatedMs: Math.max(maxUpdatedMs, Date.now()),
          activeTurnId: undefined,
          ...(sourceDevice && sourceDevice.length > 0 ? { sourceDevice } : {}),
          ...(workspace && workspace.length > 0 ? { workspace } : {}),
        })
        .pipe(Effect.orDie);

      return {
        appendedCount: capped.length,
        lastEventSeq: seq,
      };
    }),
);

export default GroupImpl.make(schema, snapshotsSpec).pipe(
  Layer.provide(
    Layer.mergeAll(
      getSessionSnapshot,
      ensureConversationInternal,
      listConversationsInternal,
      getConversationInternal,
      updateConversationMetaInternal,
      appendEventInternal,
      listEventsInternal,
      resolveConversationTenantInternal,
      importEventsBatchInternal,
      snapshotsSyncInternalLayer,
      snapshotsTurnsInternalLayer,
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      snapshotsEnvironmentsInternalLayer,
      snapshotsGitHubInternalLayer,
    ),
  ),
  Layer.provide(snapshotsDesktopInternalLayer),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
