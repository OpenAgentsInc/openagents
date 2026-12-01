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
  findAccessibleConversationDoc,
  findAccessibleTurnDoc,
  resolveEffectiveTeamId,
} from "./shared/conversationAccess";
import {
  computeInferenceCostMicros,
  deductManagedCloudTurnCreditsInTx,
  isManagedProviderAccountId,
  usdMicrosToCostMsat,
} from "./shared/credits";
import { scheduleNotificationTransition } from "./shared/notificationTrigger";
import {
  DESKTOP_CONTROL_LOGS_MAX_BYTES,
  DESKTOP_PRESENCE_TTL_MS,
  DESKTOP_STDOUT_INLINE_CAP_BYTES,
  INLINE_PAYLOAD_CAP_BYTES,
  isComputeCostValid,
  isPathWithinWorkspaceRoots,
  normalizePosixPath,
  normalizeWorkspaceRoots,
  redactFleetSecrets,
  resolveCompletedTurnState,
  resolveFleetTelemetryPatch,
  sha256Hex,
  STREAM_DELTAS_MAX_ROWS,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_ROLLED_BACK,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  utf8ByteLength,
} from "./shared/schemas";
import snapshotsSpec, { InternalSyncReplySchema } from "./snapshots.spec";

const CC_SYNC_REPLY_SCHEMA = "openagents.chat.sync-reply.v2";

const clampUtf8 = (value: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } => {
  if (utf8ByteLength(value) <= maxBytes) {
    return { text: value, truncated: false };
  }
  let lo = 0;
  let hi = value.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (utf8ByteLength(value.slice(0, mid)) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return { text: value.slice(0, lo), truncated: true };
};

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

// ---- Internal Server Bridge: Conversations, Events, Turns, Sync ----

const ensureConversationDoc = (params: {
  readonly accountId: string;
  readonly externalId: string;
  readonly title?: string | undefined;
  readonly workspace?: string | undefined;
  readonly sourceDevice?: string | undefined;
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly isShared?: boolean | undefined;
  readonly forkedFromConversationId?: string | undefined;
  readonly forkedAtTurnId?: string | undefined;
  readonly parentSessionId?: string | undefined;
  readonly isSideChat?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const accessible = yield* findAccessibleConversationDoc(
      params.accountId,
      params.externalId,
      false,
    );

    if (accessible !== null) {
      return accessible;
    }

    const now = Date.now();
    const cleanProjectId = params.projectId?.trim() ?? "";
    const resolvedTeamId = yield* resolveEffectiveTeamId(
      params.accountId,
      params.teamId,
      cleanProjectId.length > 0 ? cleanProjectId : undefined,
    );
    const id = yield* writer
      .table("conversations")
      .insert({
        accountId: params.accountId,
        externalId: params.externalId,
        title: params.title ?? "",
        pinned: false,
        archived: false,
        revision: 1,
        sourceDevice: params.sourceDevice ?? "web",
        workspace: params.workspace ?? "",
        lastEventSeq: 0,
        ...(resolvedTeamId !== undefined ? { teamId: resolvedTeamId } : {}),
        ...(cleanProjectId.length > 0 ? { projectId: cleanProjectId } : {}),
        ...(params.isShared !== undefined ? { isShared: params.isShared } : {}),
        ...(params.forkedFromConversationId !== undefined &&
        params.forkedFromConversationId.trim().length > 0
          ? { forkedFromConversationId: params.forkedFromConversationId.trim() }
          : {}),
        ...(params.forkedAtTurnId !== undefined &&
        params.forkedAtTurnId.trim().length > 0
          ? { forkedAtTurnId: params.forkedAtTurnId.trim() }
          : {}),
        ...(params.parentSessionId !== undefined &&
        params.parentSessionId.trim().length > 0
          ? { parentSessionId: params.parentSessionId.trim() }
          : {}),
        ...(params.isSideChat !== undefined ? { isSideChat: params.isSideChat } : {}),
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    return yield* reader.table("conversations").get(id).pipe(Effect.orDie);
  });

const resolveConversationDocForTurn = (params: {
  readonly accountId: string;
  readonly externalId: string;
  readonly turnId?: string | undefined;
  readonly title?: string | undefined;
  readonly workspace?: string | undefined;
  readonly sourceDevice?: string | undefined;
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly isShared?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const accessible = yield* findAccessibleConversationDoc(
      params.accountId,
      params.externalId,
      false,
    );
    if (accessible !== null) {
      return accessible;
    }

    // If the requested conversationId no longer exists (for example, an in-flight
    // worker still holds a pre-migration legacy ID while the conversation was
    // renamed to a UUID), follow the existing turn's canonical conversationId
    // instead of spawning a split-brain orphan thread mid-turn.
    const cleanTurnId = params.turnId?.trim() ?? "";
    if (cleanTurnId.length > 0) {
      const existingTurn = yield* reader
        .table("turns")
        .index("by_account_turnId", (q) =>
          q.eq("accountId", params.accountId).eq("turnId", cleanTurnId),
        )
        .first()
        .pipe(Effect.orDie);
      if (
        Option.isSome(existingTurn) &&
        existingTurn.value.conversationId.length > 0 &&
        existingTurn.value.conversationId !== params.externalId
      ) {
        const canonical = yield* findAccessibleConversationDoc(
          params.accountId,
          existingTurn.value.conversationId,
          false,
        );
        if (canonical !== null) {
          return canonical;
        }
      }
    }

    return yield* ensureConversationDoc({
      accountId: params.accountId,
      externalId: params.externalId,
      title: params.title,
      workspace: params.workspace,
      sourceDevice: params.sourceDevice,
      teamId: params.teamId,
      projectId: params.projectId,
      isShared: params.isShared,
    });
  });

const ensureConversationInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "ensureConversationInternal",
  ({
    accountId,
    externalId,
    forkedAtTurnId,
    forkedFromConversationId,
    isShared,
    isSideChat,
    parentSessionId,
    projectId,
    sourceDevice,
    teamId,
    title,
    workspace,
  }) =>
    ensureConversationDoc({
      accountId,
      externalId,
      title,
      workspace,
      sourceDevice,
      teamId,
      projectId,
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
      const fetchLimit = targetProjectId.length > 0 ? Math.min(maxItems * 4, 500) : maxItems;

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

        return rawDocs
          .filter(
            (doc) =>
              doc.deleting !== true &&
              (targetProjectId.length === 0 || doc.projectId === targetProjectId),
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
          const projRows = yield* reader
            .table("conversations")
            .index("by_project", (q) => q.eq("projectId", targetProjectId), "desc")
            .take(fetchLimit)
            .pipe(Effect.orDie);
          return projRows
            .filter(
              (doc) =>
                doc.deleting !== true &&
                (includeArchived === true || doc.archived === false),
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
    accountId,
    archived,
    archivedAtMs,
    autoSettleOptOut,
    branchName,
    desktopHostId,
    executionTarget,
    externalId,
    isShared,
    isSideChat,
    lastReadAtMs,
    parentSessionId,
    pinned,
    projectId,
    settledAtMs,
    snoozedUntilMs,
    teamId,
    title,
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
          ...(teamId !== undefined
            ? { teamId: teamId === null || teamId.trim().length === 0 ? undefined : teamId.trim() }
            : {}),
          ...(projectId !== undefined
            ? {
                projectId:
                  projectId === null || projectId.trim().length === 0
                    ? undefined
                    : projectId.trim(),
              }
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
          revision: existing.revision + 1,
          updatedMs: now,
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
          ...(options !== undefined ? { options } : {}),
          compute: resolvedCompute,
          model: model ?? "",
          costMsat: resolvedCostMsat,
          sourceDevice: sourceDevice ?? (conv.sourceDevice || "web"),
          workspace: workspace ?? conv.workspace,
          usage: usage ?? null,
          stopReason: resolvedStopReason,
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

      const digest = canonicalSyncDigest(args);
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
        readonly createdMs: number;
      }> = [];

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
        // Defense-in-depth coalescing (#14230 O1): merge consecutive same-kind
        // `text_delta`/`thinking_delta` rows in a single sync batch within the inline cap.
        const prevItem = items[items.length - 1];
        if (
          (ev.kind === "text_delta" || ev.kind === "thinking_delta") &&
          prevItem !== undefined &&
          prevItem.kind === ev.kind &&
          prevItem.costMsat === evCostMsat &&
          d.length === 0 &&
          prevItem.diff.length === 0 &&
          utf8ByteLength(prevItem.text) + utf8ByteLength(t) <= INLINE_PAYLOAD_CAP_BYTES
        ) {
          prevItem.text = `${prevItem.text}${t}`;
          continue;
        }
        items.push({
          kind: ev.kind,
          text: t,
          toolId: ev.toolId ?? "",
          toolName: ev.toolName ?? "",
          toolArgs: ev.toolArgs ?? "",
          diff: d,
          failed: ev.failed ?? false,
          approvalStatus: ev.approvalStatus ?? "",
          ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
          ...(ev.question !== undefined ? { question: ev.question } : {}),
          ...(ev.options !== undefined ? { options: ev.options } : {}),
          usage: ev.usage ?? null,
          costMsat: evCostMsat,
          stopReason: ev.stopReason ?? "",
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

      // Auto-populate per-step `costMsat` and `usage.costUsdMicros` on managed cloud/sandbox
      // `usage` events when not already supplied by the caller.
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
        const deduction = yield* deductManagedCloudTurnCreditsInTx({
          accountId: ownerAccountId,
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
          sourceDevice,
          workspace,
          revision: nextRevision,
          lastEventSeq,
          ...(endedTurn ? { activeTurnId: undefined } : {}),
          updatedMs: Math.max(latestTs, now),
        })
        .pipe(Effect.orDie);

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

      // Drive mobile push & Live Activity transitions for batched cloud sync events
      const threadTitle = args.title ?? conv.title ?? "OpenAgents";
      for (const ev of items) {
        if (ev.kind === "approval" && ev.approvalStatus === "requested") {
          yield* scheduleNotificationTransition({
            accountId: ownerAccountId,
            conversationId: resolvedConversationId,
            ...(conv.projectId !== undefined
              ? { projectId: conv.projectId }
              : {}),
            ...(turnId.length > 0 ? { turnId } : {}),
            ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
            threadTitle,
            triggerKind: "approval_pending",
            detail:
              ev.text ||
              (ev.toolName.trim().length > 0
                ? `Approve ${ev.toolName.trim()}`
                : ev.question === true
                  ? "Agent has a question"
                  : "Approval required"),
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
            threadTitle,
            triggerKind: "turn_completed",
            detail: ev.text || undefined,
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
            threadTitle,
            triggerKind: "turn_failed",
            detail: ev.text || ev.stopReason || "failed",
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
            threadTitle,
            triggerKind: "turn_cancelled",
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

// ---- Internal Server Bridge: Environments ----

const listEnvironmentsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listEnvironmentsInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const [ownDocs, memberships] = yield* Effect.all([
        reader
          .table("environments")
          .index("by_account_envId", (q) => q.eq("accountId", accountId))
          .collect()
          .pipe(Effect.orDie),
        reader
          .table("teamMembers")
          .index("by_account", (q) => q.eq("accountId", accountId))
          .collect()
          .pipe(Effect.orDie),
      ]);

      const seenEnvIds = new Set(ownDocs.map((d) => d.envId));
      const merged = [...ownDocs];
      for (const m of memberships) {
        const teamEnvs = yield* reader
          .table("environments")
          .index("by_team", (q) => q.eq("teamId", m.teamId))
          .collect()
          .pipe(Effect.orDie);
        for (const doc of teamEnvs) {
          if (!seenEnvIds.has(doc.envId)) {
            seenEnvIds.add(doc.envId);
            merged.push(doc);
          }
        }
      }

      return merged.sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
        return a.envId.localeCompare(b.envId);
      });
    }),
);

const getEnvironmentInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getEnvironmentInternal",
  ({ accountId, envId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existing)) {
        return existing.value;
      }

      const memberships = yield* reader
        .table("teamMembers")
        .index("by_account", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      for (const m of memberships) {
        const teamEnvs = yield* reader
          .table("environments")
          .index("by_team", (q) => q.eq("teamId", m.teamId))
          .collect()
          .pipe(Effect.orDie);
        const match = teamEnvs.find((d) => d.envId === envId);
        if (match) return match;
      }
      return null;
    }),
);

const upsertEnvironmentInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "upsertEnvironmentInternal",
  ({
    accountId,
    description,
    envId,
    image,
    isDefault,
    name,
    repos,
    setupCommand,
    teamId,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const clearTeamId = teamId !== undefined && teamId.trim().length === 0;
      const cleanTeamId = teamId?.trim() || undefined;

      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);

      const resolvedTeamId = clearTeamId
        ? undefined
        : cleanTeamId ?? (Option.isSome(existing) ? existing.value.teamId : undefined);
      const resolvedIsDefault =
        isDefault || (Option.isSome(existing) && existing.value.isDefault);

      if (resolvedIsDefault) {
        const currentDefaults = yield* reader
          .table("environments")
          .index("by_account_default", (q) =>
            q.eq("accountId", accountId).eq("isDefault", true),
          )
          .collect()
          .pipe(Effect.orDie);
        const targetScope = resolvedTeamId ?? "";
        for (const doc of currentDefaults) {
          if (doc.envId !== envId && (doc.teamId ?? "") === targetScope) {
            yield* writer
              .table("environments")
              .patch(doc._id, { isDefault: false })
              .pipe(Effect.orDie);
          }
        }
      }

      if (Option.isSome(existing)) {
        yield* writer
          .table("environments")
          .patch(existing.value._id, {
            name,
            description,
            image,
            repos,
            setupCommand,
            isDefault: resolvedIsDefault,
            ...(clearTeamId
              ? { teamId: undefined }
              : cleanTeamId !== undefined
                ? { teamId: cleanTeamId }
                : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("environments")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("environments")
        .insert({
          accountId,
          envId,
          ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
          name,
          description,
          image,
          repos,
          setupCommand,
          isDefault: resolvedIsDefault,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader.table("environments").get(id).pipe(Effect.orDie);
    }),
);

const removeEnvironmentInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "removeEnvironmentInternal",
  ({ accountId, envId, fallbackDefaultEnvId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) return false;

      const wasDefault = existing.value.isDefault;
      yield* writer.table("environments").delete(existing.value._id);

      if (wasDefault && fallbackDefaultEnvId !== undefined) {
        const fallback = yield* reader
          .table("environments")
          .index("by_account_envId", (q) =>
            q.eq("accountId", accountId).eq("envId", fallbackDefaultEnvId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(fallback)) {
          yield* writer
            .table("environments")
            .patch(fallback.value._id, { isDefault: true })
            .pipe(Effect.orDie);
        }
      }

      return true;
    }),
);

// ---- Internal Server Bridge: GitHub ----

const getGitHubStatusInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getGitHubStatusInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("githubStatus")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(existing);
    }),
);

const disconnectGitHubInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "disconnectGitHubInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const status = yield* reader
        .table("githubStatus")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(status)) {
        yield* writer
          .table("githubStatus")
          .patch(status.value._id, {
            connected: false,
            scopes: [],
            needsReauth: false,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const token = yield* reader
        .table("githubTokens")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(token)) {
        yield* writer.table("githubTokens").delete(token.value._id);
      }

      return null;
    }),
);

// ---- Internal Server Bridge: Desktop Host Relay ----

const registerDesktopHostInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "registerDesktopHostInternal",
  ({
    accountId,
    activeRuns,
    arch,
    capabilities,
    daemonVersion,
    diskFreeGb,
    drainState,
    generation,
    hostId,
    hostname,
    label,
    lastCrashSummary,
    maxRuns,
    platform,
    stagedVersion,
    updateStatus,
    uptimeMs,
    workerVersion,
    workspaceRoots,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const normalizedRoots = [...normalizeWorkspaceRoots(workspaceRoots)];
      const telemetryPatch = resolveFleetTelemetryPatch({
        capabilities,
        daemonVersion,
        workerVersion,
        stagedVersion,
        drainState,
        diskFreeGb,
        uptimeMs,
        lastCrashSummary,
        updateStatus,
        activeRuns,
        maxRuns,
      });

      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      let hostDoc;
      if (Option.isSome(existing)) {
        yield* writer
          .table("desktopHosts")
          .patch(existing.value._id, {
            label,
            hostname,
            platform,
            arch,
            generation: Math.max(existing.value.generation, generation),
            workspaceRoots: normalizedRoots,
            capabilities: [...capabilities],
            ...telemetryPatch,
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        hostDoc = yield* reader
          .table("desktopHosts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      } else {
        const id = yield* writer
          .table("desktopHosts")
          .insert({
            accountId,
            hostId,
            label,
            hostname,
            platform,
            arch,
            generation,
            epoch: 0,
            workspaceRoots: normalizedRoots,
            capabilities: [...capabilities],
            ...telemetryPatch,
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        hostDoc = yield* reader
          .table("desktopHosts")
          .get(id)
          .pipe(Effect.orDie);
      }

      const grants = yield* reader
        .table("desktopGrants")
        .index("by_account_host_epoch", (q) =>
          q
            .eq("accountId", accountId)
            .eq("hostId", hostId)
            .eq("epoch", hostDoc.epoch),
        )
        .collect()
        .pipe(Effect.orDie);

      const activeGrants = grants
        .filter((g) => g.revokedMs === undefined && g.expiresMs > now)
        .sort((a, b) => b.issuedMs - a.issuedMs);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId: "",
          execId: "",
          action: "register",
          command: "",
          cwd: normalizedRoots[0] ?? "",
          outcome: "ok",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return {
        host: hostDoc,
        online: true,
        activeGrants,
      };
    }),
);

const heartbeatDesktopHostInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "heartbeatDesktopHostInternal",
  ({
    accountId,
    activeRuns,
    arch,
    capabilities,
    daemonVersion,
    diskFreeGb,
    drainState,
    generation,
    hostId,
    hostname,
    label,
    lastCrashSummary,
    maxRuns,
    platform,
    stagedVersion,
    updateStatus,
    uptimeMs,
    workerVersion,
    workspaceRoots,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "Desktop host belongs to another account.",
            epoch: 0,
            host: null,
            control: null,
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          epoch: 0,
          host: null,
          control: null,
        };
      }

      const telemetryPatch = resolveFleetTelemetryPatch({
        capabilities,
        daemonVersion,
        workerVersion,
        stagedVersion,
        drainState,
        diskFreeGb,
        uptimeMs,
        lastCrashSummary,
        updateStatus,
        activeRuns,
        maxRuns,
      });

      const normalizedRoots =
        workspaceRoots !== undefined && workspaceRoots.length > 0
          ? [...normalizeWorkspaceRoots(workspaceRoots)]
          : undefined;

      yield* writer
        .table("desktopHosts")
        .patch(existing.value._id, {
          ...(label !== undefined && label.trim().length > 0
            ? { label: label.trim().slice(0, 80) }
            : {}),
          ...(hostname !== undefined && hostname.trim().length > 0
            ? { hostname: hostname.trim().slice(0, 128) }
            : {}),
          ...(platform !== undefined && platform.trim().length > 0
            ? { platform: platform.trim().slice(0, 32) }
            : {}),
          ...(arch !== undefined && arch.trim().length > 0
            ? { arch: arch.trim().slice(0, 32) }
            : {}),
          ...(generation !== undefined && Number.isFinite(generation)
            ? { generation: Math.max(existing.value.generation, Math.floor(generation)) }
            : {}),
          ...(normalizedRoots !== undefined && normalizedRoots.length > 0
            ? { workspaceRoots: normalizedRoots }
            : {}),
          ...(capabilities !== undefined && capabilities.length > 0
            ? { capabilities: [...capabilities] }
            : {}),
          ...telemetryPatch,
          lastSeenMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const updatedHost = yield* reader
        .table("desktopHosts")
        .get(existing.value._id)
        .pipe(Effect.orDie);

      const queuedControl = yield* reader
        .table("desktopControlCommands")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("status", "queued"),
          "asc",
        )
        .first()
        .pipe(Effect.orDie);

      let control = null;
      if (Option.isSome(queuedControl)) {
        yield* writer
          .table("desktopControlCommands")
          .patch(queuedControl.value._id, {
            status: "dispatched",
            dispatchedAt: now,
          })
          .pipe(Effect.orDie);
        control = yield* reader
          .table("desktopControlCommands")
          .get(queuedControl.value._id)
          .pipe(Effect.orDie);
      }

      return {
        ok: true,
        status: 200,
        message: "",
        epoch: updatedHost.epoch,
        host: updatedHost,
        control,
      };
    }),
);

const issueDesktopGrantInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "issueDesktopGrantInternal",
  ({ accountId, grantId, hostId, rights, ttlMs, workspaceRoots }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          grant: null,
        };
      }

      const requestedRoots =
        workspaceRoots !== undefined && workspaceRoots.length > 0
          ? [...normalizeWorkspaceRoots(workspaceRoots)]
          : [...host.value.workspaceRoots];

      for (const r of requestedRoots) {
        if (!isPathWithinWorkspaceRoots(r, host.value.workspaceRoots)) {
          return {
            ok: false,
            code: "outside_workspace" as const,
            status: 403,
            message: `Grant root '${r}' is outside host workspace roots.`,
            grant: null,
          };
        }
      }

      const now = Date.now();
      const id = yield* writer
        .table("desktopGrants")
        .insert({
          accountId,
          hostId,
          grantId,
          epoch: host.value.epoch,
          rights: [...rights],
          workspaceRoots: requestedRoots,
          issuedMs: now,
          expiresMs: now + ttlMs,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId,
          execId: "",
          action: "grant",
          command: rights.join(","),
          cwd: requestedRoots[0] ?? "",
          outcome: "ok",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const grant = yield* reader
        .table("desktopGrants")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 201,
        message: "",
        grant,
      };
    }),
);

const revokeDesktopHostInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "revokeDesktopHostInternal",
  ({ accountId, grantId, hostId, reason }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          hostId,
          epoch: 0,
          revokedCount: 0,
        };
      }

      const now = Date.now();
      let epoch = host.value.epoch;
      let revokedCount = 0;

      if (grantId !== undefined && grantId.trim().length > 0) {
        const specific = yield* reader
          .table("desktopGrants")
          .index("by_grantId", (q) => q.eq("grantId", grantId.trim()))
          .first()
          .pipe(Effect.orDie);

        if (
          Option.isSome(specific) &&
          specific.value.accountId === accountId &&
          specific.value.hostId === hostId &&
          specific.value.revokedMs === undefined
        ) {
          yield* writer
            .table("desktopGrants")
            .patch(specific.value._id, { revokedMs: now })
            .pipe(Effect.orDie);
          revokedCount += 1;
        }
      } else {
        const prevEpoch = host.value.epoch;
        epoch = prevEpoch + 1;
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, { epoch, updatedMs: now })
          .pipe(Effect.orDie);

        const activeGrants = yield* reader
          .table("desktopGrants")
          .index("by_account_host_epoch", (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("epoch", prevEpoch),
          )
          .collect()
          .pipe(Effect.orDie);

        for (const grant of activeGrants) {
          if (grant.revokedMs === undefined) {
            yield* writer
              .table("desktopGrants")
              .patch(grant._id, { revokedMs: now })
              .pipe(Effect.orDie);
            revokedCount += 1;
          }
        }
      }

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId: grantId ?? "",
          execId: "",
          action: "revoke",
          command: reason ?? "",
          cwd: "",
          outcome: `epoch:${epoch}`,
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        hostId,
        epoch,
        revokedCount,
      };
    }),
);

const listDesktopHostsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listDesktopHostsInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = Date.now();

      const hosts = yield* reader
        .table("desktopHosts")
        .index(
          "by_account_seen",
          (q) => q.eq("accountId", accountId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);

      const summaries = [];
      for (const host of hosts) {
        const grants = yield* reader
          .table("desktopGrants")
          .index("by_account_host_epoch", (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", host.hostId)
              .eq("epoch", host.epoch),
          )
          .collect()
          .pipe(Effect.orDie);

        const activeGrants = grants
          .filter((g) => g.revokedMs === undefined && g.expiresMs > now)
          .sort((a, b) => b.issuedMs - a.issuedMs);

        summaries.push({
          host,
          online: now - host.lastSeenMs <= DESKTOP_PRESENCE_TTL_MS,
          activeGrants,
        });
      }

      const audit = yield* reader
        .table("desktopAudit")
        .index(
          "by_account_time",
          (q) => q.eq("accountId", accountId),
          "desc",
        )
        .take(50)
        .pipe(Effect.orDie);

      return { hosts: summaries, audit };
    }),
);

const claimNextDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "claimNextDesktopExecInternal",
  ({ accountId, draining, hostId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          request: null,
          execOp: null,
          control: null,
          epoch: 0,
        };
      }

      yield* writer
        .table("desktopHosts")
        .patch(host.value._id, { lastSeenMs: now })
        .pipe(Effect.orDie);

      const isDraining =
        Boolean(draining) ||
        host.value.drainState === "draining" ||
        host.value.drainState === "drained";

      // 1. Always deliver queued control commands (even while draining!)
      const queuedControl = yield* reader
        .table("desktopControlCommands")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("status", "queued"),
          "asc",
        )
        .first()
        .pipe(Effect.orDie);

      let claimedControl = null;
      if (Option.isSome(queuedControl)) {
        yield* writer
          .table("desktopControlCommands")
          .patch(queuedControl.value._id, {
            status: "dispatched",
            dispatchedAt: now,
          })
          .pipe(Effect.orDie);
        claimedControl = yield* reader
          .table("desktopControlCommands")
          .get(queuedControl.value._id)
          .pipe(Effect.orDie);
      }

      const blockNewWork =
        isDraining ||
        (claimedControl !== null &&
          (claimedControl.action === "drain" ||
            claimedControl.action === "upgrade_now" ||
            claimedControl.action === "rollback" ||
            claimedControl.action === "restart_daemon"));

      // 2. Claim next eligible detached execOp (poll/stream/kill allowed while draining; start_exec gated)
      const pendingOps = yield* reader
        .table("desktopExecOps")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("status", "pending"),
          "asc",
        )
        .take(25)
        .pipe(Effect.orDie);

      let claimedExecOp = null;
      for (const op of pendingOps) {
        if (blockNewWork && op.op === "start_exec") {
          continue;
        }
        yield* writer
          .table("desktopExecOps")
          .patch(op._id, {
            status: "claimed",
            claimedMs: now,
          })
          .pipe(Effect.orDie);
        claimedExecOp = yield* reader
          .table("desktopExecOps")
          .get(op._id)
          .pipe(Effect.orDie);
        break;
      }

      // 3. Claim next legacy NIP-TERM exec ONLY when host is not draining
      let claimedExec = null;
      if (!blockNewWork) {
        const pending = yield* reader
          .table("desktopExecs")
          .index(
            "by_host_status",
            (q) =>
              q
                .eq("accountId", accountId)
                .eq("hostId", hostId)
                .eq("status", "pending"),
            "asc",
          )
          .take(20)
          .pipe(Effect.orDie);

        for (const exec of pending) {
          const grant = yield* reader
            .table("desktopGrants")
            .index("by_grantId", (q) => q.eq("grantId", exec.grantId))
            .first()
            .pipe(Effect.orDie);

          let refusalCode:
            | "forbidden"
            | "revoked"
            | "expired"
            | "stale_epoch"
            | "missing_right"
            | "outside_workspace"
            | null = null;
          let refusalMsg = "";

          if (
            Option.isNone(grant) ||
            grant.value.accountId !== accountId ||
            grant.value.hostId !== hostId
          ) {
            refusalCode = "forbidden";
            refusalMsg = "No matching NIP-HOST grant found for this desktop host.";
          } else if (grant.value.revokedMs !== undefined) {
            refusalCode = "revoked";
            refusalMsg = "NIP-HOST grant has been revoked.";
          } else if (now > grant.value.expiresMs) {
            refusalCode = "expired";
            refusalMsg = "NIP-HOST grant has expired.";
          } else if (
            grant.value.epoch !== host.value.epoch ||
            exec.epoch !== host.value.epoch
          ) {
            refusalCode = "stale_epoch";
            refusalMsg = `Stale NIP-HOST epoch (host epoch ${host.value.epoch}, grant epoch ${grant.value.epoch}).`;
          } else if (!grant.value.rights.includes("terminal")) {
            refusalCode = "missing_right";
            refusalMsg = "NIP-HOST grant lacks required 'terminal' right.";
          } else if (
            !isPathWithinWorkspaceRoots(exec.cwd, grant.value.workspaceRoots) ||
            !isPathWithinWorkspaceRoots(exec.cwd, host.value.workspaceRoots)
          ) {
            refusalCode = "outside_workspace";
            refusalMsg = `Working directory '${exec.cwd}' is outside admitted NIP-WS workspace roots.`;
          }

          if (refusalCode !== null) {
            yield* writer
              .table("desktopExecs")
              .patch(exec._id, {
                status: "refused",
                refusalCode,
                error: refusalMsg,
                completedMs: now,
              })
              .pipe(Effect.orDie);
            continue;
          }

          yield* writer
            .table("desktopExecs")
            .patch(exec._id, {
              status: "claimed",
              claimedBy: hostId,
              claimedMs: now,
            })
            .pipe(Effect.orDie);

          claimedExec = yield* reader
            .table("desktopExecs")
            .get(exec._id)
            .pipe(Effect.orDie);
          break;
        }
      }

      return {
        ok: true,
        status: 200,
        message: "",
        request: claimedExec,
        execOp: claimedExecOp,
        control: claimedControl,
        epoch: host.value.epoch,
      };
    }),
);

const enqueueDesktopExecOpInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "enqueueDesktopExecOpInternal",
  ({
    accountId,
    command,
    cursor,
    cwd,
    epoch,
    grantId,
    handle,
    hostId,
    maxBytes,
    op,
    requestId,
    stderrCursor,
    timeoutMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "Desktop host belongs to another account.",
            execOp: null,
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Desktop host '${hostId}' not found.`,
          execOp: null,
        };
      }

      if (now - host.value.lastSeenMs > DESKTOP_PRESENCE_TTL_MS) {
        return {
          ok: false,
          code: "offline" as const,
          status: 503,
          message: "Desktop host presence is stale / offline.",
          execOp: null,
        };
      }

      let resolvedGrantId = grantId;
      let resolvedCwd = cwd;

      if (op === "start_exec") {
        if (
          host.value.drainState === "draining" ||
          host.value.drainState === "drained"
        ) {
          return {
            ok: false,
            code: "draining" as const,
            status: 409,
            message: "Desktop host is draining; not accepting new runs.",
            execOp: null,
          };
        }

        const grant = yield* reader
          .table("desktopGrants")
          .index("by_grantId", (q) => q.eq("grantId", grantId))
          .first()
          .pipe(Effect.orDie);

        if (
          Option.isNone(grant) ||
          grant.value.accountId !== accountId ||
          grant.value.hostId !== hostId
        ) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "No matching NIP-HOST grant found for this desktop host.",
            execOp: null,
          };
        }
        if (grant.value.revokedMs !== undefined) {
          return {
            ok: false,
            code: "revoked" as const,
            status: 403,
            message: "NIP-HOST grant has been revoked.",
            execOp: null,
          };
        }
        if (now > grant.value.expiresMs) {
          return {
            ok: false,
            code: "expired" as const,
            status: 403,
            message: "NIP-HOST grant has expired.",
            execOp: null,
          };
        }
        if (
          grant.value.epoch !== host.value.epoch ||
          (epoch !== undefined && epoch !== host.value.epoch)
        ) {
          return {
            ok: false,
            code: "stale_epoch" as const,
            status: 403,
            message: `Stale NIP-HOST epoch (host epoch ${host.value.epoch}, grant epoch ${grant.value.epoch}).`,
            execOp: null,
          };
        }
        if (!grant.value.rights.includes("terminal")) {
          return {
            ok: false,
            code: "missing_right" as const,
            status: 403,
            message: "NIP-HOST grant lacks required 'terminal' right.",
            execOp: null,
          };
        }
        const rawCwd =
          cwd && cwd.trim().length > 0
            ? cwd.trim()
            : (grant.value.workspaceRoots[0] ?? host.value.workspaceRoots[0] ?? "");
        const normCwd = normalizePosixPath(rawCwd);
        const grantRoots =
          grant.value.workspaceRoots.length > 0
            ? grant.value.workspaceRoots
            : host.value.workspaceRoots;
        const effectiveRoots = grantRoots.filter((r) =>
          isPathWithinWorkspaceRoots(r, host.value.workspaceRoots),
        );
        if (
          normCwd === null ||
          effectiveRoots.length === 0 ||
          !isPathWithinWorkspaceRoots(normCwd, effectiveRoots)
        ) {
          return {
            ok: false,
            code: "outside_workspace" as const,
            status: 403,
            message: `Working directory '${rawCwd}' is outside admitted NIP-WS workspace roots.`,
            execOp: null,
          };
        }
        resolvedGrantId = grant.value.grantId;
        resolvedCwd = normCwd;
      }

      const id = yield* writer
        .table("desktopExecOps")
        .insert({
          accountId,
          hostId,
          requestId,
          op,
          grantId: resolvedGrantId,
          epoch: host.value.epoch,
          status: "pending",
          ...(command !== undefined ? { command } : {}),
          ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(handle !== undefined ? { handle } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
          ...(stderrCursor !== undefined ? { stderrCursor } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const execOp = yield* reader
        .table("desktopExecOps")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        execOp,
      };
    }),
);

const completeDesktopExecOpInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "completeDesktopExecOpInternal",
  ({
    accountId,
    cursor,
    durationMs,
    endedAtMs,
    eof,
    error,
    exitCode,
    handle,
    hasMore,
    hostId,
    logHead,
    ok,
    pid,
    refusalCode,
    requestId,
    reset,
    running,
    startedAtMs,
    status,
    stderr,
    stderrCursor,
    stderrHead,
    stdout,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("desktopExecOps")
        .index("by_requestId", (q) => q.eq("requestId", requestId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(existing) ||
        existing.value.accountId !== accountId ||
        existing.value.hostId !== hostId
      ) {
        return false;
      }

      const out = clampUtf8(stdout ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);
      const err = clampUtf8(stderr ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);

      yield* writer
        .table("desktopExecOps")
        .patch(existing.value._id, {
          status: "completed",
          completedMs: now,
          resultOk: ok,
          resultHandle: handle ?? existing.value.handle ?? "",
          resultStatus: status,
          resultRunning: running ?? status === "running",
          resultExitCode: exitCode ?? null,
          resultStdout: out.text,
          resultStderr: err.text,
          resultCursor: cursor ?? 0,
          resultStderrCursor: stderrCursor ?? 0,
          resultLogHead: logHead ?? 0,
          resultStderrHead: stderrHead ?? 0,
          resultHasMore: hasMore ?? false,
          resultEof: eof ?? false,
          resultReset: reset ?? false,
          resultPid: pid ?? 0,
          resultStartedAtMs: startedAtMs ?? 0,
          resultEndedAtMs: endedAtMs ?? 0,
          resultDurationMs: durationMs ?? 0,
          ...(refusalCode !== undefined ? { resultRefusalCode: refusalCode } : {}),
          ...(error !== undefined ? { resultError: error } : {}),
        })
        .pipe(Effect.orDie);

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(host)) {
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, { lastSeenMs: now })
          .pipe(Effect.orDie);
      }

      return true;
    }),
);

const getDesktopExecOpInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getDesktopExecOpInternal",
  ({ accountId, requestId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const doc = yield* reader
        .table("desktopExecOps")
        .index("by_requestId", (q) => q.eq("requestId", requestId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(doc) || doc.value.accountId !== accountId) {
        return null;
      }
      return doc.value;
    }),
);

const enqueueDesktopControlInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "enqueueDesktopControlInternal",
  ({
    accountId,
    action,
    actor,
    commandId,
    drainTimeoutMs,
    hostId,
    manifestIsString,
    manifestJson,
    manifestUrl,
    maxBytes,
    reason,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "You do not own this desktop host.",
            command: null,
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Desktop host '${hostId}' not found.`,
          command: null,
        };
      }

      const cleanReason = redactFleetSecrets(reason.trim()).slice(0, 512);
      const id = yield* writer
        .table("desktopControlCommands")
        .insert({
          accountId,
          hostId,
          commandId,
          actor: actor.trim().slice(0, 128),
          action,
          reason: cleanReason,
          ...(manifestJson !== undefined ? { manifestJson } : {}),
          ...(manifestIsString !== undefined ? { manifestIsString } : {}),
          ...(manifestUrl !== undefined ? { manifestUrl } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
          ...(drainTimeoutMs !== undefined ? { drainTimeoutMs } : {}),
          status: "queued",
          requestedAt: now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId: "",
          execId: commandId,
          action: `control_${action}`,
          command: cleanReason.slice(0, 240),
          cwd: actor.trim().slice(0, 128),
          outcome: "queued",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const command = yield* reader
        .table("desktopControlCommands")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 202,
        message: "",
        command,
      };
    }),
);

const completeDesktopControlInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "completeDesktopControlInternal",
  ({
    accountId,
    action,
    auditTs,
    commandId,
    daemonVersion,
    drainState,
    error,
    hostId,
    lastCrashSummary,
    logs,
    ok,
    outcome,
    stagedVersion,
    updateStatus,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("desktopControlCommands")
        .index("by_commandId", (q) => q.eq("commandId", commandId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(existing) ||
        existing.value.accountId !== accountId ||
        existing.value.hostId !== hostId
      ) {
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Control command '${commandId}' not found.`,
          command: null,
        };
      }

      const redactedLogs =
        logs !== undefined
          ? clampUtf8(redactFleetSecrets(logs), DESKTOP_CONTROL_LOGS_MAX_BYTES).text
          : undefined;
      const redactedCrash =
        lastCrashSummary !== undefined
          ? redactFleetSecrets(lastCrashSummary.trim()).slice(0, 2048)
          : undefined;
      const redactedError =
        error !== undefined
          ? redactFleetSecrets(error.trim()).slice(0, 1024)
          : undefined;

      // Always update host telemetry from control result
      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(host)) {
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, {
            ...(daemonVersion !== undefined && daemonVersion.trim().length > 0
              ? { daemonVersion: daemonVersion.trim().slice(0, 64) }
              : {}),
            ...(stagedVersion !== undefined
              ? { stagedVersion: stagedVersion.trim().slice(0, 64) }
              : {}),
            ...(drainState !== undefined ? { drainState } : {}),
            ...(updateStatus !== undefined ? { updateStatus } : {}),
            ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const alreadyTerminal =
        existing.value.status === "completed" ||
        existing.value.status === "failed";

      if (!alreadyTerminal) {
        const finalStatus = ok ? ("completed" as const) : ("failed" as const);
        yield* writer
          .table("desktopControlCommands")
          .patch(existing.value._id, {
            status: finalStatus,
            completedAt: now,
            ok,
            ...(outcome !== undefined ? { outcome: outcome.slice(0, 256) } : {}),
            ...(daemonVersion !== undefined && daemonVersion.trim().length > 0
              ? { daemonVersion: daemonVersion.trim().slice(0, 64) }
              : {}),
            ...(stagedVersion !== undefined
              ? { stagedVersion: stagedVersion.trim().slice(0, 64) }
              : {}),
            ...(drainState !== undefined ? { drainState } : {}),
            ...(updateStatus !== undefined ? { updateStatus } : {}),
            ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
            ...(redactedLogs !== undefined ? { logs: redactedLogs } : {}),
            ...(redactedError !== undefined ? { error: redactedError } : {}),
            ...(auditTs !== undefined ? { auditTs } : {}),
          })
          .pipe(Effect.orDie);

        yield* writer
          .table("desktopAudit")
          .insert({
            accountId,
            hostId,
            grantId: "",
            execId: commandId,
            action: `control_${action ?? existing.value.action}`,
            command: existing.value.reason.slice(0, 240),
            cwd: existing.value.actor.slice(0, 128),
            outcome: outcome ?? finalStatus,
            refusalCode: ok ? "" : "failed",
            exitCode: ok ? 0 : 1,
            durationMs: Math.max(0, now - existing.value.requestedAt),
            createdMs: now,
          })
          .pipe(Effect.orDie);
      }

      const updated = yield* reader
        .table("desktopControlCommands")
        .get(existing.value._id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        command: updated,
      };
    }),
);

const getDesktopControlInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getDesktopControlInternal",
  ({ accountId, commandId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const doc = yield* reader
        .table("desktopControlCommands")
        .index("by_commandId", (q) => q.eq("commandId", commandId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(doc) || doc.value.accountId !== accountId) {
        return null;
      }
      return doc.value;
    }),
);

const listDesktopControlAuditInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listDesktopControlAuditInternal",
  ({ accountId, hostId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "You do not own this desktop host.",
            entries: [],
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Desktop host '${hostId}' not found.`,
          entries: [],
        };
      }

      const maxEntries =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(200, Math.floor(limit))
          : 50;

      const entries = yield* reader
        .table("desktopControlCommands")
        .index(
          "by_host_requestedAt",
          (q) => q.eq("accountId", accountId).eq("hostId", hostId),
          "desc",
        )
        .take(maxEntries)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        entries,
      };
    }),
);

const completeDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "completeDesktopExecInternal",
  ({
    accountId,
    durationMs,
    error,
    execId,
    exitCode,
    hostId,
    refusalCode,
    signal,
    status,
    stderr,
    stdout,
    truncated,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(exec) ||
        exec.value.accountId !== accountId ||
        exec.value.hostId !== hostId
      ) {
        return false;
      }

      const out = clampUtf8(stdout ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);
      const err = clampUtf8(stderr ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);

      yield* writer
        .table("desktopExecs")
        .patch(exec.value._id, {
          status,
          exitCode: exitCode ?? null,
          signal: signal ?? null,
          stdout: out.text,
          stderr: err.text,
          truncated: Boolean(truncated || out.truncated || err.truncated),
          durationMs:
            durationMs !== undefined
              ? Math.max(0, Math.floor(durationMs))
              : Math.max(0, now - exec.value.createdMs),
          ...(refusalCode !== undefined ? { refusalCode } : {}),
          ...(error !== undefined ? { error } : {}),
          completedMs: now,
        })
        .pipe(Effect.orDie);

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(host)) {
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, { lastSeenMs: now })
          .pipe(Effect.orDie);
      }

      return true;
    }),
);

const enqueueDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "enqueueDesktopExecInternal",
  ({
    accountId,
    command,
    cwd,
    epoch,
    execId,
    grantId,
    hostId,
    timeoutMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return {
          ok: false,
          code: "offline" as const,
          status: 503,
          message: `Desktop host '${hostId}' not found.`,
          exec: null,
        };
      }

      const grant = yield* reader
        .table("desktopGrants")
        .index("by_grantId", (q) => q.eq("grantId", grantId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(grant) ||
        grant.value.accountId !== accountId ||
        grant.value.hostId !== hostId
      ) {
        return {
          ok: false,
          code: "forbidden" as const,
          status: 403,
          message: "No matching NIP-HOST grant found for this desktop host.",
          exec: null,
        };
      }

      if (grant.value.revokedMs !== undefined) {
        return {
          ok: false,
          code: "revoked" as const,
          status: 403,
          message: "NIP-HOST grant has been revoked.",
          exec: null,
        };
      }

      if (now > grant.value.expiresMs) {
        return {
          ok: false,
          code: "expired" as const,
          status: 403,
          message: "NIP-HOST grant has expired.",
          exec: null,
        };
      }

      if (
        grant.value.epoch !== host.value.epoch ||
        (epoch !== undefined && epoch !== host.value.epoch)
      ) {
        return {
          ok: false,
          code: "stale_epoch" as const,
          status: 403,
          message: `Stale NIP-HOST epoch (host epoch ${host.value.epoch}, grant epoch ${grant.value.epoch}).`,
          exec: null,
        };
      }

      if (!grant.value.rights.includes("terminal")) {
        return {
          ok: false,
          code: "missing_right" as const,
          status: 403,
          message: "NIP-HOST grant lacks required 'terminal' right.",
          exec: null,
        };
      }

      const normCwd = normalizePosixPath(cwd);
      const grantRoots =
        grant.value.workspaceRoots.length > 0
          ? grant.value.workspaceRoots
          : host.value.workspaceRoots;
      const effectiveRoots = grantRoots.filter((r) =>
        isPathWithinWorkspaceRoots(r, host.value.workspaceRoots),
      );

      if (
        normCwd === null ||
        effectiveRoots.length === 0 ||
        !isPathWithinWorkspaceRoots(normCwd, effectiveRoots)
      ) {
        return {
          ok: false,
          code: "outside_workspace" as const,
          status: 403,
          message: `Working directory '${cwd}' is outside admitted NIP-WS workspace roots.`,
          exec: null,
        };
      }

      if (now - host.value.lastSeenMs > DESKTOP_PRESENCE_TTL_MS) {
        return {
          ok: false,
          code: "offline" as const,
          status: 503,
          message: "Desktop host presence is stale / offline.",
          exec: null,
        };
      }

      const id = yield* writer
        .table("desktopExecs")
        .insert({
          accountId,
          hostId,
          execId,
          grantId,
          epoch: host.value.epoch,
          status: "pending",
          command,
          cwd: normCwd,
          timeoutMs,
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: "",
          truncated: false,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const exec = yield* reader.table("desktopExecs").get(id).pipe(Effect.orDie);
      return {
        ok: true,
        status: 200,
        message: "",
        exec,
      };
    }),
);

const getDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getDesktopExecInternal",
  ({ accountId, execId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(exec) || exec.value.accountId !== accountId) {
        return null;
      }
      return exec.value;
    }),
);

const timeoutDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "timeoutDesktopExecInternal",
  ({ accountId, error, execId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(exec) ||
        exec.value.accountId !== accountId ||
        (exec.value.status !== "pending" && exec.value.status !== "claimed")
      ) {
        return false;
      }

      yield* writer
        .table("desktopExecs")
        .patch(exec.value._id, {
          status: "timeout",
          refusalCode: "timeout",
          error,
          durationMs: Math.max(0, now - exec.value.createdMs),
          completedMs: now,
        })
        .pipe(Effect.orDie);
      return true;
    }),
);

const recordDesktopAuditInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "recordDesktopAuditInternal",
  ({
    accountId,
    action,
    command,
    createdMs,
    cwd,
    durationMs,
    execId,
    exitCode,
    grantId,
    hostId,
    outcome,
    refusalCode,
  }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId,
          execId,
          action,
          command: command.slice(0, 240),
          cwd: cwd.slice(0, 512),
          outcome,
          refusalCode,
          exitCode,
          durationMs,
          createdMs: createdMs ?? Date.now(),
        })
        .pipe(Effect.orDie);
      return null;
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
      applySyncInternal,
      recordTurnStartInternal,
      markTurnStopRequestedInternal,
      saveTurnCheckpointInternal,
      updateTurnStateInternal,
      getLatestTurnInternal,
      listTurnsInternal,
      saveTurnGitCheckpointInternal,
      rewindConversationInternal,
      pruneEmptyShadowConversationInternal,
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      listEnvironmentsInternal,
      getEnvironmentInternal,
      upsertEnvironmentInternal,
      removeEnvironmentInternal,
      getGitHubStatusInternal,
      disconnectGitHubInternal,
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      registerDesktopHostInternal,
      heartbeatDesktopHostInternal,
      issueDesktopGrantInternal,
      revokeDesktopHostInternal,
      listDesktopHostsInternal,
      claimNextDesktopExecInternal,
      completeDesktopExecInternal,
      enqueueDesktopExecInternal,
      getDesktopExecInternal,
      timeoutDesktopExecInternal,
      recordDesktopAuditInternal,
      enqueueDesktopExecOpInternal,
      completeDesktopExecOpInternal,
      getDesktopExecOpInternal,
      enqueueDesktopControlInternal,
      completeDesktopControlInternal,
      getDesktopControlInternal,
      listDesktopControlAuditInternal,
    ),
  ),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
