import {
  canListConversationInScope,
  conversationPermission,
  effectiveConversationAccess,
  normalizeConversationMembers,
  type ConversationAccess,
  type ConversationTeamRole,
} from "@openagentsinc/shared/conversation-access";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import type conversationsTable from "../_generated/tables/conversations";
import type turnsTable from "../_generated/tables/turns";
import { type EncryptionTier, utf8ByteLength } from "./schemas";

export {
  canListConversationInScope,
  conversationPermission,
  effectiveConversationAccess,
  normalizeConversationMembers,
  type ConversationAccess,
  type ConversationTeamRole,
};

export const clampUtf8 = (
  value: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } => {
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

type ConversationDoc = typeof conversationsTable.Doc.Type;
type TurnDoc = typeof turnsTable.Doc.Type;

export const filterVisibleProjectConversations = (
  docs: ReadonlyArray<ConversationDoc>,
  callerAccountId: string,
  callerRole: string | null | undefined,
  fallbackTeamId?: string | undefined,
): Array<ConversationDoc> => {
  const role = (callerRole as ConversationTeamRole | null | undefined) ?? null;
  return docs.filter(
    (c) =>
      c.deleting !== true &&
      c.archived !== true &&
      canListConversationInScope(
        {
          accountId: c.accountId,
          teamId: c.teamId ?? fallbackTeamId,
          access: c.access,
          memberAccountIds: c.memberAccountIds,
          isShared: c.isShared,
          deleting: c.deleting,
        },
        callerAccountId,
        role,
      ),
  );
};

export const checkTeamMembership = (accountId: string, teamId: string) =>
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

export const resolveTeamRoleForAccount = (
  accountId: string,
  teamId?: string | undefined,
): Effect.Effect<ConversationTeamRole | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const clean = teamId?.trim() ?? "";
    if (clean.length === 0) return null;
    const m = yield* checkTeamMembership(accountId, clean);
    return Option.isSome(m) ? (m.value.role as ConversationTeamRole) : null;
  });

/**
 * Validates and normalizes `memberAccountIds` for a conversation or trace:
 * - Empty for `"team"` or `"private"` access.
 * - For `"people"` inside `teamId`, retains only active members of `teamId` (always
 *   starting with `ownerAccountId`).
 */
export const sanitizeConversationMembersForTeam = (params: {
  readonly teamId?: string | undefined;
  readonly access?: ConversationAccess | undefined;
  readonly memberAccountIds?: ReadonlyArray<string> | undefined;
  readonly ownerAccountId: string;
}): Effect.Effect<
  {
    readonly access?: ConversationAccess | undefined;
    readonly memberAccountIds?: Array<string> | undefined;
  },
  never,
  DatabaseReader
> =>
  Effect.gen(function* () {
    const cleanTeam = params.teamId?.trim() ?? "";
    if (cleanTeam.length === 0) {
      return {
        ...(params.access !== undefined ? { access: "private" as const } : {}),
      };
    }
    const resolvedAccess: ConversationAccess = params.access ?? "team";
    if (resolvedAccess !== "people") {
      return { access: resolvedAccess, memberAccountIds: [] };
    }
    const candidateIds = normalizeConversationMembers(
      "people",
      params.memberAccountIds,
      params.ownerAccountId,
    );
    const verified: Array<string> = [];
    for (const candidateId of candidateIds) {
      if (candidateId === params.ownerAccountId) {
        verified.push(candidateId);
        continue;
      }
      const m = yield* checkTeamMembership(candidateId, cleanTeam);
      if (Option.isSome(m)) {
        verified.push(candidateId);
      }
    }
    return { access: "people", memberAccountIds: verified };
  });

/**
 * Authoritatively resolves `(teamId, projectId)` for `accountId`, returning whether
 * the caller is permitted to create/import into that scope AND the exact effective
 * `teamId` (including inheriting `project.teamId` when only `projectId` was supplied).
 */
export const resolveConversationTenantAuthorization = (params: {
  readonly accountId: string;
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly requireWrite?: boolean | undefined;
}): Effect.Effect<
  {
    readonly authorized: boolean;
    readonly effectiveTeamId: string | null;
    readonly reason?: string;
  },
  never,
  DatabaseReader
> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const cleanTeam = params.teamId?.trim() ?? "";
    const cleanProject = params.projectId?.trim() ?? "";
    const needWrite = params.requireWrite ?? true;

    let effectiveTeam = cleanTeam;

    if (cleanProject.length > 0) {
      const proj = yield* reader
        .table("projects")
        .index("by_projectId", (q) => q.eq("projectId", cleanProject))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(proj)) {
        return {
          authorized: false,
          effectiveTeamId: null,
          reason: `Project "${cleanProject}" not found.`,
        };
      }
      const projTeam = proj.value.teamId?.trim() ?? "";
      if (projTeam.length > 0) {
        if (cleanTeam.length > 0 && cleanTeam !== projTeam) {
          return {
            authorized: false,
            effectiveTeamId: null,
            reason: "Project belongs to a different team.",
          };
        }
        effectiveTeam = projTeam;
      } else if (proj.value.accountId !== params.accountId) {
        return {
          authorized: false,
          effectiveTeamId: null,
          reason: "Not authorized to access this personal project.",
        };
      }
    }

    if (effectiveTeam.length > 0) {
      const m = yield* checkTeamMembership(params.accountId, effectiveTeam);
      if (Option.isNone(m)) {
        return {
          authorized: false,
          effectiveTeamId: null,
          reason: "Caller is not a member of the target team.",
        };
      }
      if (needWrite && m.value.role === "viewer") {
        return {
          authorized: false,
          effectiveTeamId: effectiveTeam,
          reason: "Team viewers have read-only access.",
        };
      }
      return { authorized: true, effectiveTeamId: effectiveTeam };
    }

    return { authorized: true, effectiveTeamId: null };
  });

/**
 * Resolves the effective `teamId` for a conversation given optional explicit `teamId`
 * and optional `projectId` — ensuring chats created under a team project ALWAYS inherit
 * the project's `teamId` (if the caller is a member of that team).
 */
export const resolveEffectiveTeamId = (
  accountId: string,
  teamId?: string | undefined,
  projectId?: string | undefined,
): Effect.Effect<string | undefined, never, DatabaseReader> =>
  Effect.gen(function* () {
    const cleanTeam = teamId?.trim() ?? "";
    if (cleanTeam.length > 0) {
      const m = yield* checkTeamMembership(accountId, cleanTeam);
      if (Option.isSome(m)) {
        return cleanTeam;
      }
    }

    const cleanProject = projectId?.trim() ?? "";
    if (cleanProject.length > 0) {
      const reader = yield* DatabaseReader;
      const proj = yield* reader
        .table("projects")
        .index("by_projectId", (q) => q.eq("projectId", cleanProject))
        .first()
        .pipe(Effect.orDie);
      if (
        Option.isSome(proj) &&
        proj.value.teamId &&
        proj.value.teamId.length > 0
      ) {
        const m = yield* checkTeamMembership(accountId, proj.value.teamId);
        if (Option.isSome(m)) {
          return proj.value.teamId;
        }
      }
    }

    return undefined;
  });

const checkConversationCandidateAccess = (
  accountId: string,
  doc: ConversationDoc,
  requireWrite: boolean,
): Effect.Effect<boolean, never, DatabaseReader> =>
  Effect.gen(function* () {
    if (doc.deleting === true) return false;

    const reader = yield* DatabaseReader;

    let effectiveTeamId =
      doc.teamId !== undefined && doc.teamId.length > 0 ? doc.teamId : "";

    if (
      effectiveTeamId.length === 0 &&
      doc.projectId !== undefined &&
      doc.projectId.length > 0
    ) {
      const proj = yield* reader
        .table("projects")
        .index("by_projectId", (q) => q.eq("projectId", doc.projectId!))
        .first()
        .pipe(Effect.orDie);
      if (
        Option.isSome(proj) &&
        proj.value.teamId &&
        proj.value.teamId.length > 0
      ) {
        effectiveTeamId = proj.value.teamId;
      }
    }

    const role =
      effectiveTeamId.length > 0
        ? yield* resolveTeamRoleForAccount(accountId, effectiveTeamId)
        : null;

    const perm = conversationPermission(
      {
        accountId: doc.accountId,
        teamId: effectiveTeamId,
        access: doc.access,
        memberAccountIds: doc.memberAccountIds,
        isShared: doc.isShared,
        deleting: doc.deleting,
      },
      accountId,
      role,
    );

    return requireWrite ? perm.canWrite : perm.canRead;
  });

const rankAccessibleCandidate = (
  accountId: string,
  a: ConversationDoc,
  b: ConversationDoc,
): number => {
  const aHasEvents = a.lastEventSeq > 0 ? 1 : 0;
  const bHasEvents = b.lastEventSeq > 0 ? 1 : 0;
  if (aHasEvents !== bHasEvents) return bHasEvents - aHasEvents;

  const aScoped =
    (a.teamId !== undefined && a.teamId.length > 0) ||
    (a.projectId !== undefined && a.projectId.length > 0)
      ? 1
      : 0;
  const bScoped =
    (b.teamId !== undefined && b.teamId.length > 0) ||
    (b.projectId !== undefined && b.projectId.length > 0)
      ? 1
      : 0;
  if (aScoped !== bScoped) return bScoped - aScoped;

  if (a.lastEventSeq !== b.lastEventSeq) return b.lastEventSeq - a.lastEventSeq;

  const aOwn = a.accountId === accountId ? 1 : 0;
  const bOwn = b.accountId === accountId ? 1 : 0;
  if (aOwn !== bOwn) return bOwn - aOwn;

  return b.updatedMs - a.updatedMs;
};

export const findAccessibleConversationDoc = (
  accountId: string,
  externalId: string,
  requireWrite = false,
): Effect.Effect<ConversationDoc | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const candidates = yield* reader
      .table("conversations")
      .index("by_externalId", (q) => q.eq("externalId", externalId))
      .take(64)
      .pipe(Effect.orDie);

    if (candidates.length === 0) return null;

    const accessible: Array<ConversationDoc> = [];
    for (const doc of candidates) {
      const ok = yield* checkConversationCandidateAccess(
        accountId,
        doc,
        requireWrite,
      );
      if (ok) {
        accessible.push(doc);
      }
    }

    if (accessible.length === 0) return null;
    if (accessible.length === 1) return accessible[0]!;

    accessible.sort((a, b) => rankAccessibleCandidate(accountId, a, b));
    return accessible[0]!;
  });

export const findAccessibleTurnDoc = (
  accountId: string,
  turnId: string,
  requireWrite = false,
): Effect.Effect<TurnDoc | null, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;

    const byId = yield* reader
      .table("turns")
      .index("by_turnId", (q) => q.eq("turnId", turnId))
      .first()
      .pipe(Effect.orDie);

    const turnDoc = Option.isSome(byId)
      ? byId.value
      : Option.getOrNull(
          yield* reader
            .table("turns")
            .index("by_account_turnId", (q) =>
              q.eq("accountId", accountId).eq("turnId", turnId),
            )
            .first()
            .pipe(Effect.orDie),
        );

    if (turnDoc === null) return null;

    if (turnDoc.accountId === accountId && !requireWrite) {
      return turnDoc;
    }

    const conv = yield* findAccessibleConversationDoc(
      accountId,
      turnDoc.conversationId,
      requireWrite,
    );
    if (conv !== null && conv.accountId === turnDoc.accountId) {
      return turnDoc;
    }

    if (turnDoc.accountId === accountId && conv === null) {
      return turnDoc;
    }

    return null;
  });

export const ensureConversationDoc = (params: {
  readonly accountId: string;
  readonly externalId: string;
  readonly title?: string | undefined;
  readonly triageSummary?: string | undefined;
  readonly blockedQuestion?: string | undefined;
  readonly encryptionTier?: EncryptionTier | undefined;
  readonly keyEpoch?: number | undefined;
  readonly ciphertextEnvelope?: string | undefined;
  readonly deviceId?: string | undefined;
  readonly workspace?: string | undefined;
  readonly sourceDevice?: string | undefined;
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly access?: ConversationAccess | undefined;
  readonly memberAccountIds?: ReadonlyArray<string> | undefined;
  readonly isShared?: boolean | undefined;
  readonly forkedFromConversationId?: string | undefined;
  readonly forkedAtTurnId?: string | undefined;
  readonly parentSessionId?: string | undefined;
  readonly isSideChat?: boolean | undefined;
}): Effect.Effect<ConversationDoc, never, DatabaseReader | DatabaseWriter> =>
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
    const sanitizedAcl = yield* sanitizeConversationMembersForTeam({
      teamId: resolvedTeamId,
      access: params.access,
      memberAccountIds: params.memberAccountIds,
      ownerAccountId: params.accountId,
    });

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
        ...(params.triageSummary !== undefined
          ? { triageSummary: params.triageSummary }
          : {}),
        ...(params.blockedQuestion !== undefined
          ? { blockedQuestion: params.blockedQuestion }
          : {}),
        ...(params.encryptionTier !== undefined
          ? { encryptionTier: params.encryptionTier }
          : {}),
        ...(params.keyEpoch !== undefined ? { keyEpoch: params.keyEpoch } : {}),
        ...(params.ciphertextEnvelope !== undefined
          ? { ciphertextEnvelope: params.ciphertextEnvelope }
          : {}),
        ...(params.deviceId !== undefined ? { deviceId: params.deviceId } : {}),
        ...(resolvedTeamId !== undefined ? { teamId: resolvedTeamId } : {}),
        ...(cleanProjectId.length > 0 ? { projectId: cleanProjectId } : {}),
        ...(sanitizedAcl.access !== undefined
          ? { access: sanitizedAcl.access }
          : {}),
        ...(sanitizedAcl.memberAccountIds !== undefined
          ? { memberAccountIds: sanitizedAcl.memberAccountIds }
          : {}),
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
        ...(params.isSideChat !== undefined
          ? { isSideChat: params.isSideChat }
          : {}),
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    return yield* reader.table("conversations").get(id).pipe(Effect.orDie);
  });

export const resolveConversationDocForTurn = (params: {
  readonly accountId: string;
  readonly externalId: string;
  readonly turnId?: string | undefined;
  readonly title?: string | undefined;
  readonly workspace?: string | undefined;
  readonly sourceDevice?: string | undefined;
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
  readonly access?: ConversationAccess | undefined;
  readonly memberAccountIds?: ReadonlyArray<string> | undefined;
  readonly isShared?: boolean | undefined;
}): Effect.Effect<ConversationDoc, never, DatabaseReader | DatabaseWriter> =>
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
      access: params.access,
      memberAccountIds: params.memberAccountIds,
      isShared: params.isShared,
    });
  });
