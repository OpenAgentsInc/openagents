import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import refs from "./_generated/refs";
import schema from "./_generated/schema";
import {
  DatabaseReader,
  DatabaseWriter,
  Scheduler,
  Storage,
} from "./_generated/services";
import conversationsSpec, {
  ConversationNotFoundError,
} from "./conversations.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  canListConversationInScope,
  type ConversationTeamRole,
  findAccessibleConversationDoc,
  resolveEffectiveTeamId,
  sanitizeConversationMembersForTeam,
} from "./shared/conversationAccess";
import {
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  canWriteTeamRole,
  CASCADE_DELETE_BATCH_SIZE,
  SIDEBAR_DEFAULT_LIMIT,
  SIDEBAR_MAX_LIMIT,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
} from "./shared/schemas";

const DAY_MS = 24 * 60 * 60 * 1000;

const checkTeamMember = (accountId: string, teamId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    return yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);
  });

const list = FunctionImpl.make(
  schema,
  conversationsSpec,
  "list",
  ({ archived, limit, projectId, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const targetArchived = archived ?? false;
      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), SIDEBAR_MAX_LIMIT)
          : SIDEBAR_DEFAULT_LIMIT;
      const targetTeam = teamId?.trim() ?? "";
      const targetProject = projectId?.trim() ?? "";

      if (targetTeam.length > 0) {
        const membership = yield* checkTeamMember(account.accountId, targetTeam);
        if (Option.isNone(membership)) {
          return [];
        }
        const scanCap = Math.min(maxItems * 4, SIDEBAR_MAX_LIMIT);
        const rows = yield* reader
          .table("conversations")
          .index(
            "by_team_sidebar",
            (q) => q.eq("teamId", targetTeam).eq("archived", targetArchived),
            "desc",
          )
          .take(scanCap)
          .pipe(Effect.orDie);

        const role = membership.value.role as ConversationTeamRole;
        return rows
          .filter(
            (doc) =>
              doc.deleting !== true &&
              (targetProject.length === 0 || doc.projectId === targetProject) &&
              canListConversationInScope(
                {
                  accountId: doc.accountId,
                  teamId: targetTeam,
                  access: doc.access,
                  memberAccountIds: doc.memberAccountIds,
                  isShared: doc.isShared,
                  deleting: doc.deleting,
                },
                account.accountId,
                role,
              ),
          )
          .slice(0, maxItems);
      }

      if (targetProject.length > 0) {
        const proj = yield* reader
          .table("projects")
          .index("by_projectId", (q) => q.eq("projectId", targetProject))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(proj) && proj.value.teamId && proj.value.teamId.length > 0) {
          const membership = yield* checkTeamMember(
            account.accountId,
            proj.value.teamId,
          );
          if (Option.isNone(membership)) return [];
          const role = membership.value.role as ConversationTeamRole;
          const scanCap = Math.min(maxItems * 4, SIDEBAR_MAX_LIMIT);
          const projRows = yield* reader
            .table("conversations")
            .index("by_project", (q) => q.eq("projectId", targetProject), "desc")
            .take(scanCap)
            .pipe(Effect.orDie);
          return projRows
            .filter(
              (doc) =>
                doc.deleting !== true &&
                doc.archived === targetArchived &&
                canListConversationInScope(
                  {
                    accountId: doc.accountId,
                    teamId: doc.teamId ?? proj.value.teamId,
                    access: doc.access,
                    memberAccountIds: doc.memberAccountIds,
                    isShared: doc.isShared,
                    deleting: doc.deleting,
                  },
                  account.accountId,
                  role,
                ),
            )
            .slice(0, maxItems);
        }
      }

      // Personal context: strictly isolate personal conversations (teamId unset)
      const rows = yield* reader
        .table("conversations")
        .index(
          "by_account_sidebar",
          (q) =>
            q.eq("accountId", account.accountId).eq("archived", targetArchived),
          "desc",
        )
        .take(maxItems)
        .pipe(Effect.orDie);

      return rows.filter(
        (doc) =>
          doc.deleting !== true &&
          (doc.teamId === undefined || doc.teamId.length === 0) &&
          (targetProject.length === 0 || doc.projectId === targetProject),
      );
    }),
);

const get = FunctionImpl.make(schema, conversationsSpec, "get", ({ externalId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* findAccessibleConversationDoc(account.accountId, externalId, false);
  }),
);

const ensure = FunctionImpl.make(
  schema,
  conversationsSpec,
  "ensure",
  ({
    access,
    externalId,
    forkedAtTurnId,
    forkedFromConversationId,
    harness,
    isShared,
    isSideChat,
    memberAccountIds,
    parentSessionId,
    projectId,
    providerAccountId,
    providerCapabilities,
    sourceDevice,
    teamId,
    title,
    workspace,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const targetExternalId =
        externalId && externalId.trim().length > 0
          ? externalId.trim()
          : globalThis.crypto.randomUUID();

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        targetExternalId,
        false,
      );

      if (existing !== null) {
        return existing;
      }

      const validTeamId = yield* resolveEffectiveTeamId(
        account.accountId,
        teamId,
        projectId,
      );
      const sanitizedAcl = yield* sanitizeConversationMembersForTeam({
        teamId: validTeamId,
        access,
        memberAccountIds,
        ownerAccountId: account.accountId,
      });

      const id = yield* writer
        .table("conversations")
        .insert({
          accountId: account.accountId,
          externalId: targetExternalId,
          ...(validTeamId !== undefined ? { teamId: validTeamId } : {}),
          ...(projectId !== undefined && projectId.trim().length > 0
            ? { projectId: projectId.trim() }
            : {}),
          ...(sanitizedAcl.access !== undefined
            ? { access: sanitizedAcl.access }
            : {}),
          ...(sanitizedAcl.memberAccountIds !== undefined
            ? { memberAccountIds: sanitizedAcl.memberAccountIds }
            : {}),
          ...(isShared !== undefined ? { isShared } : {}),
          ...(providerAccountId !== undefined && providerAccountId.trim().length > 0
            ? { providerAccountId: providerAccountId.trim() }
            : {}),
          ...(harness !== undefined ? { harness } : {}),
          ...(providerCapabilities !== undefined ? { providerCapabilities } : {}),
          ...(forkedFromConversationId !== undefined && forkedFromConversationId.trim().length > 0
            ? { forkedFromConversationId: forkedFromConversationId.trim() }
            : {}),
          ...(forkedAtTurnId !== undefined && forkedAtTurnId.trim().length > 0
            ? { forkedAtTurnId: forkedAtTurnId.trim() }
            : {}),
          ...(parentSessionId !== undefined && parentSessionId.trim().length > 0
            ? { parentSessionId: parentSessionId.trim() }
            : {}),
          ...(isSideChat !== undefined ? { isSideChat } : {}),
          title: title ?? "",
          pinned: false,
          archived: false,
          revision: 1,
          sourceDevice: sourceDevice ?? "",
          workspace: workspace ?? "",
          lastEventSeq: 0,
          createdMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("conversations")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const updateMeta = FunctionImpl.make(
  schema,
  conversationsSpec,
  "updateMeta",
  ({
    access,
    archived,
    archivedAtMs,
    autoSettleOptOut,
    externalId,
    harness,
    isShared,
    isSideChat,
    lastReadAtMs,
    memberAccountIds,
    parentSessionId,
    pinned,
    projectId,
    providerAccountId,
    providerCapabilities,
    settledAtMs,
    snoozedUntilMs,
    sourceDevice,
    teamId,
    title,
    unread,
    workspace,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        externalId,
        true,
      );

      if (existing === null) {
        return yield* ConversationNotFoundError.make({ externalId });
      }

      const nextTeamId = yield* resolveEffectiveTeamId(
        account.accountId,
        teamId,
        projectId,
      );
      const effectiveTeamForAcl = nextTeamId ?? existing.teamId;
      const sanitizedAcl =
        access !== undefined || memberAccountIds !== undefined
          ? yield* sanitizeConversationMembersForTeam({
              teamId: effectiveTeamForAcl,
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
          ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
          ...(projectId !== undefined ? { projectId } : {}),
          ...(sanitizedAcl?.access !== undefined
            ? { access: sanitizedAcl.access }
            : {}),
          ...(sanitizedAcl?.memberAccountIds !== undefined
            ? { memberAccountIds: sanitizedAcl.memberAccountIds }
            : {}),
          ...(isShared !== undefined ? { isShared } : {}),
          ...(workspace !== undefined ? { workspace } : {}),
          ...(sourceDevice !== undefined ? { sourceDevice } : {}),
          ...(providerAccountId !== undefined
            ? {
                providerAccountId:
                  providerAccountId.trim().length > 0
                    ? providerAccountId.trim()
                    : undefined,
              }
            : {}),
          ...(harness !== undefined ? { harness } : {}),
          ...(providerCapabilities !== undefined ? { providerCapabilities } : {}),
          revision: existing.revision + 1,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("conversations")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const forkConversation = FunctionImpl.make(
  schema,
  conversationsSpec,
  "forkConversation",
  ({ forkAtTurnId, newExternalId, sourceExternalId, title }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const source = yield* findAccessibleConversationDoc(
        account.accountId,
        sourceExternalId,
        false,
      );
      if (source === null) {
        return yield* ConversationNotFoundError.make({
          externalId: sourceExternalId,
        });
      }

      const ownerAccountId = source.accountId;
      const now = Date.now();
      const targetExternalId =
        newExternalId && newExternalId.trim().length > 0
          ? newExternalId.trim()
          : globalThis.crypto.randomUUID();

      const sourceTurns = yield* reader
        .table("turns")
        .index(
          "by_conv_ordinal",
          (q) =>
            q
              .eq("accountId", ownerAccountId)
              .eq("conversationId", source.externalId),
          "asc",
        )
        .take(500)
        .pipe(Effect.orDie);

      const sourceEvents = yield* reader
        .table("turnEvents")
        .index(
          "by_conv_seq",
          (q) =>
            q
              .eq("accountId", ownerAccountId)
              .eq("conversationId", source.externalId),
          "asc",
        )
        .take(2000)
        .pipe(Effect.orDie);

      const cleanForkTurnId = forkAtTurnId?.trim() ?? "";
      let cutoffOrdinal: number | null = null;
      let resolvedForkTurnId: string | null = null;

      if (cleanForkTurnId.length > 0) {
        const matchTurn = sourceTurns.find((t) => t.turnId === cleanForkTurnId);
        if (matchTurn) {
          cutoffOrdinal = matchTurn.ordinal;
          resolvedForkTurnId = matchTurn.turnId;
        } else if (sourceEvents.some((ev) => ev.turnId === cleanForkTurnId)) {
          resolvedForkTurnId = cleanForkTurnId;
        }
      } else if (sourceTurns.length > 0) {
        const lastTurn = sourceTurns[sourceTurns.length - 1]!;
        cutoffOrdinal = lastTurn.ordinal;
        resolvedForkTurnId = lastTurn.turnId;
      } else if (sourceEvents.length > 0) {
        resolvedForkTurnId = sourceEvents[sourceEvents.length - 1]!.turnId;
      }

      const turnsToCopy =
        cutoffOrdinal !== null
          ? sourceTurns.filter((t) => t.ordinal <= cutoffOrdinal!)
          : sourceTurns;

      let eventsToCopy = sourceEvents;
      if (resolvedForkTurnId !== null) {
        if (turnsToCopy.length > 0) {
          const allowedTurnIds = new Set(turnsToCopy.map((t) => t.turnId));
          allowedTurnIds.add(resolvedForkTurnId);
          eventsToCopy = sourceEvents.filter((ev) => allowedTurnIds.has(ev.turnId));
        } else {
          let lastMatchingIdx = -1;
          for (let i = 0; i < sourceEvents.length; i += 1) {
            if (sourceEvents[i]!.turnId === resolvedForkTurnId) {
              lastMatchingIdx = i;
            }
          }
          if (lastMatchingIdx >= 0) {
            eventsToCopy = sourceEvents.slice(0, lastMatchingIdx + 1);
          }
        }
      }

      const forkTitle =
        title && title.trim().length > 0
          ? title.trim()
          : source.title.trim().length > 0
            ? `${source.title.trim()} (Fork)`
            : "Forked chat";

      const convId = yield* writer
        .table("conversations")
        .insert({
          accountId: account.accountId,
          externalId: targetExternalId,
          ...(source.teamId !== undefined ? { teamId: source.teamId } : {}),
          ...(source.projectId !== undefined ? { projectId: source.projectId } : {}),
          ...(source.access !== undefined ? { access: source.access } : {}),
          ...(source.memberAccountIds !== undefined
            ? {
                memberAccountIds: Array.from(
                  new Set([account.accountId, ...source.memberAccountIds]),
                ),
              }
            : {}),
          ...(source.branchName !== undefined ? { branchName: source.branchName } : {}),
          ...(source.executionTarget !== undefined
            ? { executionTarget: source.executionTarget }
            : {}),
          ...(source.desktopHostId !== undefined
            ? { desktopHostId: source.desktopHostId }
            : {}),
          ...(source.threadModel !== undefined ? { threadModel: source.threadModel } : {}),
          ...(source.threadEffort !== undefined ? { threadEffort: source.threadEffort } : {}),
          ...(source.providerAccountId !== undefined
            ? { providerAccountId: source.providerAccountId }
            : {}),
          ...(source.harness !== undefined ? { harness: source.harness } : {}),
          ...(source.providerCapabilities !== undefined
            ? { providerCapabilities: source.providerCapabilities }
            : {}),
          forkedFromConversationId: source.externalId,
          ...(resolvedForkTurnId !== null ? { forkedAtTurnId: resolvedForkTurnId } : {}),
          title: forkTitle,
          pinned: false,
          archived: false,
          revision: 1,
          sourceDevice: source.sourceDevice,
          workspace: source.workspace,
          lastEventSeq: eventsToCopy.length,
          lastReadAtMs: now,
          unread: false,
          createdMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const turnIdMap = new Map<string, string>();
      for (const turn of turnsToCopy) {
        const nextTurnId = `trn_fork_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
        turnIdMap.set(turn.turnId, nextTurnId);
        yield* writer
          .table("turns")
          .insert({
            accountId: account.accountId,
            turnId: nextTurnId,
            conversationId: targetExternalId,
            ordinal: turn.ordinal,
            state: turn.state,
            stopRequested: false,
            request: turn.request,
            snapshot: turn.snapshot,
            ...(turn.checkpointRef !== undefined
              ? { checkpointRef: turn.checkpointRef }
              : {}),
            model: turn.model,
            compute: turn.compute,
            costMsat: turn.costMsat,
            workspace: turn.workspace,
            stopReason: turn.stopReason,
            error: turn.error,
            createdMs: turn.createdMs,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      let seq = 0;
      for (const ev of eventsToCopy) {
        seq += 1;
        const mappedTurnId = turnIdMap.get(ev.turnId) ?? ev.turnId;
        yield* writer
          .table("turnEvents")
          .insert({
            accountId: account.accountId,
            conversationId: targetExternalId,
            turnId: mappedTurnId,
            sequence: seq,
            kind: ev.kind,
            text: ev.text,
            ...(ev.blobStorageId !== undefined ? { blobStorageId: ev.blobStorageId } : {}),
            ...(ev.blobByteLength !== undefined ? { blobByteLength: ev.blobByteLength } : {}),
            toolId: ev.toolId,
            toolName: ev.toolName,
            toolArgs: ev.toolArgs,
            diff: ev.diff,
            failed: ev.failed,
            approvalStatus: ev.approvalStatus,
            ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
            ...(ev.question !== undefined ? { question: ev.question } : {}),
            ...(ev.options !== undefined ? { options: ev.options } : {}),
            compute: ev.compute,
            model: ev.model,
            costMsat: ev.costMsat,
            sourceDevice: ev.sourceDevice,
            workspace: ev.workspace,
            usage: ev.usage,
            stopReason: ev.stopReason,
            createdMs: ev.createdMs,
          })
          .pipe(Effect.orDie);
      }

      const conversation = yield* reader
        .table("conversations")
        .get(convId)
        .pipe(Effect.orDie);

      return {
        conversation,
        copiedTurns: turnsToCopy.length,
        copiedEvents: eventsToCopy.length,
        forkedAtTurnId: resolvedForkTurnId,
      };
    }),
);

const settleConversation = FunctionImpl.make(
  schema,
  conversationsSpec,
  "settleConversation",
  ({ autoSettleOptOut, externalId, nowMs, settled }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        externalId,
        true,
      );
      if (existing === null) {
        return yield* ConversationNotFoundError.make({ externalId });
      }

      const now = nowMs ?? Date.now();
      yield* writer
        .table("conversations")
        .patch(existing._id, {
          settledAtMs: settled ? now : undefined,
          ...(settled ? { snoozedUntilMs: undefined } : {}),
          ...(autoSettleOptOut !== undefined ? { autoSettleOptOut } : {}),
          revision: existing.revision + 1,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("conversations")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const snoozeConversation = FunctionImpl.make(
  schema,
  conversationsSpec,
  "snoozeConversation",
  ({ externalId, snoozedUntilMs }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        externalId,
        true,
      );
      if (existing === null) {
        return yield* ConversationNotFoundError.make({ externalId });
      }

      yield* writer
        .table("conversations")
        .patch(existing._id, {
          snoozedUntilMs: snoozedUntilMs === null ? undefined : snoozedUntilMs,
          revision: existing.revision + 1,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("conversations")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const markReadState = FunctionImpl.make(
  schema,
  conversationsSpec,
  "markReadState",
  ({ externalId, readAtMs, unread }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        externalId,
        true,
      );
      if (existing === null) {
        return yield* ConversationNotFoundError.make({ externalId });
      }

      const now = readAtMs ?? Date.now();
      yield* writer
        .table("conversations")
        .patch(existing._id, {
          unread,
          ...(unread ? {} : { lastReadAtMs: now }),
          revision: existing.revision + 1,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("conversations")
        .get(existing._id)
        .pipe(Effect.orDie);
    }),
);

const promoteSideChat = FunctionImpl.make(
  schema,
  conversationsSpec,
  "promoteSideChat",
  ({ externalId, title }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        externalId,
        true,
      );
      if (existing === null) {
        return yield* ConversationNotFoundError.make({ externalId });
      }

      const now = Date.now();
      const nextTitle =
        title && title.trim().length > 0
          ? title.trim()
          : existing.title.trim().length > 0
            ? existing.title.trim()
            : "Promoted side chat";

      yield* writer
        .table("conversations")
        .patch(existing._id, {
          isSideChat: false,
          ...(existing.parentSessionId && !existing.forkedFromConversationId
            ? { forkedFromConversationId: existing.parentSessionId }
            : {}),
          title: nextTitle,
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

const autoSettleInactiveInternal = FunctionImpl.make(
  schema,
  conversationsSpec,
  "autoSettleInactiveInternal",
  ({ accountId, inactiveDays, limit, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const days =
        inactiveDays !== undefined && Number.isFinite(inactiveDays) && inactiveDays >= 1
          ? Math.min(365, Math.floor(inactiveDays))
          : AUTO_SETTLE_DEFAULT_INACTIVE_DAYS;
      const thresholdMs = days * DAY_MS;
      const maxScan =
        limit !== undefined && Number.isFinite(limit) && limit >= 1
          ? Math.min(500, Math.floor(limit))
          : 250;

      const candidates =
        accountId && accountId.trim().length > 0
          ? yield* reader
              .table("conversations")
              .index(
                "by_account_sidebar",
                (q) => q.eq("accountId", accountId.trim()).eq("archived", false),
                "asc",
              )
              .take(maxScan)
              .pipe(Effect.orDie)
          : yield* reader
              .table("conversations")
              .index("by_creation_time")
              .take(maxScan)
              .pipe(Effect.orDie);

      const settledConversationIds: Array<string> = [];
      let skippedOptOutCount = 0;

      for (const doc of candidates) {
        if (doc.deleting === true || doc.archived === true) continue;
        if (doc.settledAtMs !== undefined && doc.settledAtMs > 0) continue;
        if (doc.autoSettleOptOut === true) {
          skippedOptOutCount += 1;
          continue;
        }
        if (doc.activeTurnId && doc.activeTurnId.length > 0) continue;
        if (now - doc.updatedMs < thresholdMs) continue;

        const latestTurnOpt = yield* reader
          .table("turns")
          .index(
            "by_conv_ordinal",
            (q) =>
              q
                .eq("accountId", doc.accountId)
                .eq("conversationId", doc.externalId),
            "desc",
          )
          .first()
          .pipe(Effect.orDie);
        if (
          Option.isSome(latestTurnOpt) &&
          (latestTurnOpt.value.state === TURN_STATE_RUNNING ||
            latestTurnOpt.value.state === TURN_STATE_WAITING_APPROVAL)
        ) {
          continue;
        }

        yield* writer
          .table("conversations")
          .patch(doc._id, {
            settledAtMs: now,
            snoozedUntilMs: undefined,
            revision: doc.revision + 1,
          })
          .pipe(Effect.orDie);
        settledConversationIds.push(doc.externalId);
      }

      return {
        settledCount: settledConversationIds.length,
        settledConversationIds,
        skippedOptOutCount,
      };
    }),
);

const autoSettleForMergedPrInternal = FunctionImpl.make(
  schema,
  conversationsSpec,
  "autoSettleForMergedPrInternal",
  ({ accountId, branchName, conversationId, nowMs, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const targetConvId = conversationId?.trim() ?? "";
      const targetBranch = branchName?.trim() ?? "";
      const targetProject = projectId?.trim() ?? "";

      const docs =
        targetConvId.length > 0
          ? yield* findAccessibleConversationDoc(accountId, targetConvId, true).pipe(
              Effect.map((doc) => (doc !== null ? [doc] : [])),
            )
          : targetProject.length > 0
            ? yield* Effect.gen(function* () {
                const proj = yield* reader
                  .table("projects")
                  .index("by_projectId", (q) => q.eq("projectId", targetProject))
                  .first()
                  .pipe(Effect.orDie);
                if (Option.isNone(proj)) return [];
                const p = proj.value;
                if (p.teamId && p.teamId.length > 0) {
                  const membership = yield* checkTeamMember(accountId, p.teamId);
                  if (Option.isNone(membership) || !canWriteTeamRole(membership.value.role)) {
                    return [];
                  }
                } else if (p.accountId !== accountId) {
                  return [];
                }
                return yield* reader
                  .table("conversations")
                  .index("by_project", (q) => q.eq("projectId", targetProject), "desc")
                  .take(200)
                  .pipe(Effect.orDie);
              })
            : yield* reader
                .table("conversations")
                .index(
                  "by_account_sidebar",
                  (q) => q.eq("accountId", accountId).eq("archived", false),
                  "desc",
                )
                .take(200)
                .pipe(Effect.orDie);

      const settledConversationIds: Array<string> = [];
      let skippedOptOutCount = 0;

      for (const doc of docs) {
        if (doc.deleting === true || doc.archived === true) continue;
        if (doc.settledAtMs !== undefined && doc.settledAtMs > 0) continue;
        if (
          targetConvId.length === 0 &&
          targetBranch.length > 0 &&
          doc.branchName !== targetBranch
        ) {
          continue;
        }
        if (doc.autoSettleOptOut === true) {
          skippedOptOutCount += 1;
          continue;
        }
        if (doc.activeTurnId && doc.activeTurnId.length > 0) continue;

        yield* writer
          .table("conversations")
          .patch(doc._id, {
            settledAtMs: now,
            snoozedUntilMs: undefined,
            revision: doc.revision + 1,
          })
          .pipe(Effect.orDie);
        settledConversationIds.push(doc.externalId);
      }

      return {
        settledCount: settledConversationIds.length,
        settledConversationIds,
        skippedOptOutCount,
      };
    }),
);

const deleteConversation = FunctionImpl.make(
  schema,
  conversationsSpec,
  "deleteConversation",
  ({ batchSize, externalId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;

      const existing = yield* findAccessibleConversationDoc(
        account.accountId,
        externalId,
        true,
      );

      if (existing === null) {
        return yield* ConversationNotFoundError.make({ externalId });
      }

      yield* writer
        .table("conversations")
        .patch(existing._id, {
          deleting: true,
          updatedMs: Date.now(),
        })
        .pipe(Effect.orDie);

      const safeBatchSize =
        batchSize !== undefined && Number.isFinite(batchSize) && batchSize >= 1
          ? Math.min(Math.floor(batchSize), 500)
          : CASCADE_DELETE_BATCH_SIZE;

      yield* scheduler.runAfter(
        Duration.zero,
        refs.internal.conversations.deleteCascadeBatch,
        {
          accountId: existing.accountId,
          externalId,
          batchSize: safeBatchSize,
        },
      );

      return { scheduled: true, externalId };
    }),
);

const deleteCascadeBatch = FunctionImpl.make(
  schema,
  conversationsSpec,
  "deleteCascadeBatch",
  ({ accountId, batchSize, externalId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;
      const storage = yield* Storage;

      const budget =
        batchSize !== undefined && Number.isFinite(batchSize) && batchSize >= 1
          ? Math.min(Math.floor(batchSize), 500)
          : CASCADE_DELETE_BATCH_SIZE;

      let deletedCount = 0;

      if (deletedCount < budget) {
        const deltas = yield* reader
          .table("streamDeltas")
          .index("by_conv", (q) =>
            q.eq("accountId", accountId).eq("conversationId", externalId),
          )
          .take(budget - deletedCount)
          .pipe(Effect.orDie);

        for (const delta of deltas) {
          yield* writer.table("streamDeltas").delete(delta._id);
          deletedCount += 1;
        }
      }

      if (deletedCount < budget) {
        const events = yield* reader
          .table("turnEvents")
          .index("by_conv_seq", (q) =>
            q.eq("accountId", accountId).eq("conversationId", externalId),
          )
          .take(budget - deletedCount)
          .pipe(Effect.orDie);

        for (const ev of events) {
          if (ev.blobStorageId !== undefined) {
            yield* storage.delete(ev.blobStorageId).pipe(Effect.ignore);
          }
          yield* writer.table("turnEvents").delete(ev._id);
          deletedCount += 1;
        }
      }

      if (deletedCount < budget) {
        const turns = yield* reader
          .table("turns")
          .index("by_conv_ordinal", (q) =>
            q.eq("accountId", accountId).eq("conversationId", externalId),
          )
          .take(budget - deletedCount)
          .pipe(Effect.orDie);

        for (const turn of turns) {
          if (turn.checkpointStorageId !== undefined) {
            yield* storage
              .delete(turn.checkpointStorageId)
              .pipe(Effect.ignore);
          }
          yield* writer.table("turns").delete(turn._id);
          deletedCount += 1;
        }
      }

      if (deletedCount >= budget) {
        yield* scheduler.runAfter(
          Duration.zero,
          refs.internal.conversations.deleteCascadeBatch,
          { accountId, externalId, batchSize: budget },
        );
        return { deletedCount, done: false };
      }

      const conv = yield* reader
        .table("conversations")
        .index("by_account_externalId", (q) =>
          q.eq("accountId", accountId).eq("externalId", externalId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(conv)) {
        yield* writer.table("conversations").delete(conv.value._id);
        deletedCount += 1;
      }

      return { deletedCount, done: true };
    }),
);

export default GroupImpl.make(schema, conversationsSpec).pipe(
  Layer.provide(list),
  Layer.provide(get),
  Layer.provide(ensure),
  Layer.provide(updateMeta),
  Layer.provide(forkConversation),
  Layer.provide(settleConversation),
  Layer.provide(snoozeConversation),
  Layer.provide(markReadState),
  Layer.provide(promoteSideChat),
  Layer.provide(deleteConversation),
  Layer.provide(autoSettleInactiveInternal),
  Layer.provide(autoSettleForMergedPrInternal),
  Layer.provide(deleteCascadeBatch),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
