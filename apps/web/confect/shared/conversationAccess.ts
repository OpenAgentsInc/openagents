import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import type conversationsTable from "../_generated/tables/conversations";
import type turnsTable from "../_generated/tables/turns";
import { canWriteTeamRole, type EncryptionTier, utf8ByteLength } from "./schemas";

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

const checkTeamMembership = (accountId: string, teamId: string) =>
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
      if (Option.isSome(proj) && proj.value.teamId && proj.value.teamId.length > 0) {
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

    // Resolve team scope either from doc.teamId or (fallback) doc.projectId -> project.teamId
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
      if (Option.isSome(proj) && proj.value.teamId && proj.value.teamId.length > 0) {
        effectiveTeamId = proj.value.teamId;
      }
    }

    if (doc.accountId === accountId) {
      if (effectiveTeamId.length > 0 && requireWrite) {
        const m = yield* checkTeamMembership(accountId, effectiveTeamId);
        if (Option.isSome(m) && !canWriteTeamRole(m.value.role)) {
          return false;
        }
      }
      return true;
    }

    if (effectiveTeamId.length > 0) {
      const m = yield* checkTeamMembership(accountId, effectiveTeamId);
      if (Option.isNone(m)) return false;
      if (requireWrite && !canWriteTeamRole(m.value.role)) return false;
      return true;
    }

    if (!requireWrite && doc.isShared === true) {
      return true;
    }

    return false;
  });

const rankAccessibleCandidate = (
  accountId: string,
  a: ConversationDoc,
  b: ConversationDoc,
): number => {
  // 1. Populated conversations (with actual messages/events) ALWAYS beat empty shadow docs
  const aHasEvents = a.lastEventSeq > 0 ? 1 : 0;
  const bHasEvents = b.lastEventSeq > 0 ? 1 : 0;
  if (aHasEvents !== bHasEvents) return bHasEvents - aHasEvents;

  // 2. Team/project-scoped conversations beat unscoped empty/legacy shadow rows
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

  // 3. Higher event count beats lower event count
  if (a.lastEventSeq !== b.lastEventSeq) return b.lastEventSeq - a.lastEventSeq;

  // 4. Caller-owned doc as tiebreaker
  const aOwn = a.accountId === accountId ? 1 : 0;
  const bOwn = b.accountId === accountId ? 1 : 0;
  if (aOwn !== bOwn) return bOwn - aOwn;

  // 5. Most recently updated
  return b.updatedMs - a.updatedMs;
};

/**
 * Finds the canonical accessible conversation document for `(accountId, externalId)`.
 *
 * Scans ALL documents sharing `externalId` (never `.first()`), checks direct ownership,
 * team membership (`teamId`), project-team membership (`projectId -> project.teamId`),
 * and public read-only sharing (`isShared`), and ranks accessible candidates so an
 * empty personal shadow row can NEVER mask a populated shared team/project conversation.
 */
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

/**
 * Finds an accessible turn document by `turnId`, authorizing either the turn owner
 * or any team member with read/write access to the turn's parent conversation.
 */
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

    // Fallback: if turn belongs directly to caller and has no team restriction blocking write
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

export const resolveConversationDocForTurn = (params: {
  readonly accountId: string;
  readonly externalId: string;
  readonly turnId?: string | undefined;
  readonly title?: string | undefined;
  readonly workspace?: string | undefined;
  readonly sourceDevice?: string | undefined;
  readonly teamId?: string | undefined;
  readonly projectId?: string | undefined;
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
      isShared: params.isShared,
    });
  });
