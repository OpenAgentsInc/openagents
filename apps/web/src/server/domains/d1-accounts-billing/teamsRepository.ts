/**
 * Domain D1 Teams, Members, Invitations & Public Projects SQL Repository (`teamsRepository.ts`).
 */
import { randomUUID } from "node:crypto"
import type {
  TeamDetails,
  TeamInvitationStatus,
  TeamInvitationSummary,
  TeamMemberSummary,
  TeamRole,
  TeamsListResponse,
  TeamSummary
} from "@openagentsinc/shared/teams-projects.ts"
import {
  type DbApi,
  type DbError,
  type LiveQueryInvalidatorApi,
  Policy
} from "@openagentsinc/server-core/server"
import { Clock, Effect } from "effect"
import {
  accountsTable,
  teamInvitationsTable,
  teamMembersTable,
  teamsTable
} from "../../db/catalogDomainsPart1.ts"
import { publicProjectsTable } from "../../db/catalogDomainsPart3.ts"
import { buildUpsertRowSql, encodeRowForSql } from "../../db/sqlCodec.ts"
import {
  INVITATION_TTL_MS,
  isValidEmail,
  normalizeEmail,
  slugify,
  TeamProjectStoreError,
  type ActorIdentity,
  type TeamProjectStoreApi
} from "../../lib/teamProjectStoreTypes.ts"
import {
  d1Topics,
  decodeCatalogRow,
  scheduleAfterCommitInvalidation
} from "./dbRuntime.ts"
import { TeamPolicy, toD1PolicyActor } from "./policies.ts"
import {
  makeD1ProjectsMethods,
  mapTeamsDbErr,
  parseTeamsIntCount,
  type TeamSqlDoc
} from "./projectsRepository.ts"

interface TeamMemberSqlDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly teamId: string
  readonly accountId: string
  readonly role: TeamRole
  readonly email?: string | undefined
  readonly displayName?: string | undefined
  readonly joinedMs: number
  readonly updatedMs: number
}

interface TeamInviteSqlDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly inviteId: string
  readonly teamId: string
  readonly email: string
  readonly role: TeamRole
  readonly invitedByAccountId: string
  readonly status: TeamInvitationStatus
  readonly createdMs: number
  readonly expiresMs: number
  readonly acceptedMs?: number | undefined
}

const toMemberSummary = (doc: TeamMemberSqlDoc): TeamMemberSummary => ({
  teamId: doc.teamId,
  accountId: doc.accountId,
  role: doc.role,
  email: doc.email ?? null,
  displayName: doc.displayName ?? null,
  joinedAtMs: doc.joinedMs
})

const toInvitationSummary = (doc: TeamInviteSqlDoc, teamName?: string): TeamInvitationSummary => ({
  id: doc.inviteId,
  teamId: doc.teamId,
  ...(teamName !== undefined ? { teamName } : {}),
  email: doc.email,
  role: doc.role,
  invitedByAccountId: doc.invitedByAccountId,
  status: doc.status,
  createdAtMs: doc.createdMs,
  expiresAtMs: doc.expiresMs,
  acceptedAtMs: doc.acceptedMs ?? null
})

export function makeD1TeamsRepository(options: {
  readonly db: DbApi
  readonly mode?: TeamProjectStoreApi["mode"] | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}): TeamProjectStoreApi {
  const { db, liveQueryInvalidator } = options
  const q = db.quoteIdent
  const teamsSql = q(teamsTable.sqlName)
  const membersSql = q(teamMembersTable.sqlName)
  const invitesSql = q(teamInvitationsTable.sqlName)
  const projectsSql = q(publicProjectsTable.sqlName)
  const accountsSql = q(accountsTable.sqlName)

  const readTeamById = (teamId: string): Effect.Effect<TeamSqlDoc | null, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${teamsSql} WHERE ${q("team_id")} = ? LIMIT 1`,
        [teamId]
      )
      .pipe(
        Effect.map((rows) => (rows[0] ? decodeCatalogRow<TeamSqlDoc>(teamsTable, rows[0]) : null))
      )

  const readMembership = (
    teamId: string,
    accountId: string
  ): Effect.Effect<TeamMemberSqlDoc | null, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${membersSql} WHERE ${q("team_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
        [teamId, accountId]
      )
      .pipe(
        Effect.map((rows) =>
          rows[0] ? decodeCatalogRow<TeamMemberSqlDoc>(teamMembersTable, rows[0]) : null
        )
      )

  const recordKnownActorInTx = (
    accountId: string,
    actor: ActorIdentity | undefined,
    nowMs: number
  ): Effect.Effect<void, DbError> => {
    if (!actor?.email || !isValidEmail(actor.email)) return Effect.void
    const normEmail = normalizeEmail(actor.email)
    const display = actor.displayName?.trim()
    return Effect.gen(function* () {
      const existingRows = yield* db.query<Record<string, unknown>>(
        `SELECT * FROM ${accountsSql} WHERE ${q("account_id")} = ? LIMIT 1`,
        [accountId]
      )
      const existing = existingRows[0]
        ? decodeCatalogRow<Record<string, unknown>>(accountsTable, existingRows[0])
        : null
      const encoded = encodeRowForSql(
        accountsTable,
        {
          ...(existing ?? {}),
          _id: existing ? String(existing["_id"]) : `acct:${accountId}`,
          _creationTime: existing ? Number(existing["_creationTime"] ?? nowMs) : nowMs,
          accountId,
          email: normEmail,
          ...(display && display.length > 0
            ? { displayName: display }
            : existing?.["displayName"] !== undefined
              ? { displayName: existing["displayName"] }
              : {}),
          plan: (existing?.["plan"] as string | undefined) ?? "free",
          updatedMs: nowMs
        },
        { dialect: db.dialect, nowMs }
      )
      const stmt = buildUpsertRowSql(accountsTable, encoded, db.dialect)
      yield* db.exec(stmt.sql, stmt.params, { role: "write" })
    })
  }

  const buildTeamSummary = (
    team: TeamSqlDoc,
    role: TeamRole
  ): Effect.Effect<TeamSummary, DbError> =>
    Effect.gen(function* () {
      const [mCountRows, pCountRows] = yield* Effect.all([
        db.query<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt FROM ${membersSql} WHERE ${q("team_id")} = ?`,
          [team.teamId]
        ),
        db.query<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt FROM ${projectsSql} WHERE ${q("team_id")} = ? AND (${q("archived")} IS NULL OR ${q("archived")} = ?)`,
          [team.teamId, db.dialect === "sqlite" ? 0 : false]
        )
      ])
      const memberCount = parseTeamsIntCount(mCountRows[0]?.["cnt"])
      const projectCount = parseTeamsIntCount(pCountRows[0]?.["cnt"])
      const publicDesc = team.publicDescription ?? ""
      const publicLinks = team.publicLinks ?? []
      return {
        id: team.teamId,
        name: team.name,
        slug: team.slug,
        description: team.description ?? "",
        visibility: team.visibility ?? "private",
        ...(publicDesc.length > 0 ? { publicDescription: publicDesc } : {}),
        ...(publicLinks.length > 0 ? { publicLinks: [...publicLinks] } : {}),
        plan: team.plan,
        status: team.status,
        ownerAccountId: team.ownerAccountId,
        role,
        memberCount,
        projectCount,
        defaultModel: team.settings?.defaultModel || null,
        defaultEnvironmentId: team.settings?.defaultEnvironmentId || null,
        allowGuestAccess: team.settings?.allowGuestAccess ?? false,
        ...(team.settings !== undefined ? { settings: team.settings } : {}),
        createdAtMs: team.createdMs,
        updatedAtMs: team.updatedMs
      }
    })

  const projectsMethods = makeD1ProjectsMethods({
    db,
    liveQueryInvalidator,
    readTeamById,
    readMemberRole: (teamId, accountId) =>
      readMembership(teamId, accountId).pipe(Effect.map((m) => m?.role ?? null))
  })

  return {
    mode: options.mode ?? "effuse_db",

    listTeams: (accountId, email) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        if (email && isValidEmail(email)) {
          yield* db.transaction(recordKnownActorInTx(accountId, { email }, nowMs), {
            isolationLevel: "serializable",
            maxConflictRetries: 5
          })
        }

        const memberRows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${membersSql} WHERE ${q("account_id")} = ?`,
          [accountId]
        )
        const memberships = memberRows.map((r) =>
          decodeCatalogRow<TeamMemberSqlDoc>(teamMembersTable, r)
        )

        const summaries: Array<TeamSummary> = []
        for (const m of memberships) {
          const team = yield* readTeamById(m.teamId)
          if (team && team.status !== "archived") {
            summaries.push(yield* buildTeamSummary(team, m.role))
          }
        }
        summaries.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name))

        const pendingInvitations: Array<TeamInvitationSummary> = []
        const normEmail = email ? normalizeEmail(email) : null
        if (normEmail) {
          const invRows = yield* db.query<Record<string, unknown>>(
            `SELECT * FROM ${invitesSql} WHERE ${q("email")} = ? AND ${q("status")} = 'pending'`,
            [normEmail]
          )
          for (const r of invRows) {
            const inv = decodeCatalogRow<TeamInviteSqlDoc>(teamInvitationsTable, r)
            if (inv.expiresMs > nowMs) {
              const team = yield* readTeamById(inv.teamId)
              pendingInvitations.push(toInvitationSummary(inv, team?.name))
            }
          }
        }

        return { teams: summaries, pendingInvitations } satisfies TeamsListResponse
      }).pipe(Effect.mapError(mapTeamsDbErr)),

    getTeam: (accountId, teamId) =>
      Effect.gen(function* () {
        const membership = yield* readMembership(teamId, accountId)
        const team = yield* readTeamById(teamId)
        if (!team || !membership) return null
        const canViewTeam = yield* Policy.allows(toD1PolicyActor(accountId), TeamPolicy, "view", {
          teamId,
          status: team.status,
          visibility: team.visibility ?? "private",
          memberRole: membership.role
        })
        if (!canViewTeam) {
          return null
        }

        const nowMs = yield* Clock.currentTimeMillis
        const [summary, mRows, invRows] = yield* Effect.all([
          buildTeamSummary(team, membership.role),
          db.query<Record<string, unknown>>(
            `SELECT * FROM ${membersSql} WHERE ${q("team_id")} = ? ORDER BY ${q("joined_ms")} ASC`,
            [teamId]
          ),
          db.query<Record<string, unknown>>(
            `SELECT * FROM ${invitesSql} WHERE ${q("team_id")} = ? AND ${q("status")} = 'pending'`,
            [teamId]
          )
        ])

        const members = mRows.map((r) =>
          toMemberSummary(decodeCatalogRow<TeamMemberSqlDoc>(teamMembersTable, r))
        )
        const invitations = invRows
          .map((r) => decodeCatalogRow<TeamInviteSqlDoc>(teamInvitationsTable, r))
          .filter((inv) => inv.expiresMs > nowMs)
          .map((inv) => toInvitationSummary(inv, team.name))

        return {
          team: summary,
          members,
          invitations,
          currentUserRole: membership.role
        } satisfies TeamDetails
      }).pipe(Effect.mapError(mapTeamsDbErr)),

    createTeam: (accountId, req, actor) =>
      Effect.gen(function* () {
        const name = req.name.trim()
        if (name.length === 0 || name.length > 80) {
          return yield* Effect.fail(
            new TeamProjectStoreError("Team name must be between 1 and 80 characters.", 400)
          )
        }
        const nowMs = yield* Clock.currentTimeMillis
        const teamId = randomUUID()
        const baseSlug = slugify(name, "team")

        return yield* db
          .transaction(
            Effect.gen(function* () {
              yield* recordKnownActorInTx(accountId, actor, nowMs)
              const slugRows = yield* db.query<Record<string, unknown>>(
                `SELECT ${q("id")} FROM ${teamsSql} WHERE ${q("slug")} = ? LIMIT 1`,
                [baseSlug]
              )
              const slug = slugRows[0] ? `${baseSlug}-${teamId.slice(-6)}` : baseSlug
              const desc = (req.description ?? "").trim()
              const pubDesc = (req.publicDescription ?? "").trim().slice(0, 2000)

              const teamDoc: TeamSqlDoc = {
                _id: `team:${teamId}`,
                _creationTime: nowMs,
                teamId,
                name,
                slug,
                ...(desc.length > 0 ? { description: desc } : {}),
                ...(pubDesc.length > 0 ? { publicDescription: pubDesc } : {}),
                ...(req.publicLinks && req.publicLinks.length > 0
                  ? { publicLinks: [...req.publicLinks] }
                  : {}),
                plan: req.plan ?? "free",
                status: "active",
                visibility: req.visibility ?? "private",
                ownerAccountId: accountId,
                ...(req.settings !== undefined ? { settings: req.settings } : {}),
                createdMs: nowMs,
                updatedMs: nowMs
              }

              const encodedTeam = encodeRowForSql(
                teamsTable,
                teamDoc as unknown as Record<string, unknown>,
                { dialect: db.dialect, nowMs }
              )
              const teamStmt = buildUpsertRowSql(teamsTable, encodedTeam, db.dialect)
              yield* db.exec(teamStmt.sql, teamStmt.params, { role: "write" })

              const encodedMember = encodeRowForSql(
                teamMembersTable,
                {
                  _id: `tmbr:${teamId}:${accountId}`,
                  _creationTime: nowMs,
                  teamId,
                  accountId,
                  role: "owner",
                  ...(actor?.email ? { email: normalizeEmail(actor.email) } : {}),
                  ...(actor?.displayName && actor.displayName.trim().length > 0
                    ? { displayName: actor.displayName.trim() }
                    : {}),
                  joinedMs: nowMs,
                  updatedMs: nowMs
                },
                { dialect: db.dialect, nowMs }
              )
              const memberStmt = buildUpsertRowSql(teamMembersTable, encodedMember, db.dialect)
              yield* db.exec(memberStmt.sql, memberStmt.params, { role: "write" })

              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.teamsForAccount(accountId),
                d1Topics.team(teamId),
                d1Topics.publicProjectsAll
              ])

              return yield* buildTeamSummary(teamDoc, "owner")
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    updateTeam: (accountId, teamId, req) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const team = yield* readTeamById(teamId)
              if (!team) {
                return yield* Effect.fail(new TeamProjectStoreError("Team not found.", 404))
              }
              const membership = yield* readMembership(teamId, accountId)
              const canManage = yield* Policy.allows(
                toD1PolicyActor(accountId),
                TeamPolicy,
                "manage",
                {
                  teamId,
                  status: team.status,
                  visibility: team.visibility ?? "private",
                  memberRole: membership?.role ?? null
                }
              )
              if (!membership || !canManage) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only team owners and admins can update team settings.",
                    403
                  )
                )
              }

              let name = team.name
              if (req.name !== undefined) {
                const trimmed = req.name.trim()
                if (trimmed.length === 0 || trimmed.length > 80) {
                  return yield* Effect.fail(
                    new TeamProjectStoreError(
                      "Team name must be between 1 and 80 characters.",
                      400
                    )
                  )
                }
                name = trimmed
              }

              const nextDesc =
                req.description !== undefined ? req.description.trim() : (team.description ?? "")
              const nextPubDesc =
                req.publicDescription !== undefined
                  ? req.publicDescription.trim().slice(0, 2000)
                  : (team.publicDescription ?? "")
              const nextLinks =
                req.publicLinks !== undefined ? [...req.publicLinks] : team.publicLinks
              const nextSettings =
                req.settings !== undefined
                  ? {
                      ...(team.settings ?? {}),
                      ...req.settings,
                      ...(req.settings.defaultModel !== undefined
                        ? { defaultModel: req.settings.defaultModel.trim() }
                        : {}),
                      ...(req.settings.defaultEnvironmentId !== undefined
                        ? { defaultEnvironmentId: req.settings.defaultEnvironmentId.trim() }
                        : {})
                    }
                  : team.settings

              const updated: TeamSqlDoc = {
                _id: team._id,
                _creationTime: team._creationTime,
                teamId: team.teamId,
                name,
                slug: team.slug,
                ...(nextDesc.length > 0 ? { description: nextDesc } : {}),
                ...(nextPubDesc.length > 0 ? { publicDescription: nextPubDesc } : {}),
                ...(nextLinks && nextLinks.length > 0 ? { publicLinks: nextLinks } : {}),
                ...(team.logoUrl !== undefined ? { logoUrl: team.logoUrl } : {}),
                plan: req.plan ?? team.plan,
                status: req.status ?? team.status,
                visibility: req.visibility ?? team.visibility ?? "private",
                ownerAccountId: team.ownerAccountId,
                ...(team.workosOrgId !== undefined ? { workosOrgId: team.workosOrgId } : {}),
                ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
                createdMs: team.createdMs,
                updatedMs: nowMs
              }

              const encoded = encodeRowForSql(
                teamsTable,
                updated as unknown as Record<string, unknown>,
                { dialect: db.dialect, nowMs }
              )
              const stmt = buildUpsertRowSql(teamsTable, encoded, db.dialect)
              yield* db.exec(stmt.sql, stmt.params, { role: "write" })

              const mRows = yield* db.query<Record<string, unknown>>(
                `SELECT ${q("account_id")} FROM ${membersSql} WHERE ${q("team_id")} = ?`,
                [teamId]
              )
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.team(teamId),
                d1Topics.publicProjectsAll,
                ...mRows.map((r) => d1Topics.teamsForAccount(String(r["account_id"] ?? "")))
              ])

              return yield* buildTeamSummary(updated, membership.role)
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    inviteMember: (accountId, teamId, req, resolvedTarget) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const team = yield* readTeamById(teamId)
              if (!team) {
                return yield* Effect.fail(new TeamProjectStoreError("Team not found.", 404))
              }
              const actor = yield* readMembership(teamId, accountId)
              const canInvite =
                actor !== null
                  ? yield* Policy.allows(toD1PolicyActor(accountId), TeamPolicy, "manage", {
                      teamId,
                      status: team.status,
                      visibility: team.visibility ?? "private",
                      memberRole: actor.role
                    })
                  : false
              if (!actor || !canInvite) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only team owners and admins can invite members.",
                    403
                  )
                )
              }
              if (!isValidEmail(req.email)) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Enter a valid member email address.", 400)
                )
              }
              const email = normalizeEmail(req.email)
              const role: TeamRole = req.role ?? "member"
              if (role === "owner" && actor.role !== "owner") {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only a team owner can grant the owner role.",
                    403
                  )
                )
              }

              let known: {
                readonly accountId: string
                readonly displayName: string | null
              } | null =
                resolvedTarget !== undefined
                  ? {
                      accountId: resolvedTarget.accountId,
                      displayName: resolvedTarget.displayName ?? null
                    }
                  : null

              if (!known) {
                const acctRows = yield* db.query<Record<string, unknown>>(
                  `SELECT * FROM ${accountsSql} WHERE ${q("email")} = ? LIMIT 1`,
                  [email]
                )
                if (acctRows[0]) {
                  const acctDoc = decodeCatalogRow<{
                    readonly accountId: string
                    readonly displayName?: string | undefined
                  }>(accountsTable, acctRows[0])
                  known = {
                    accountId: acctDoc.accountId,
                    displayName: acctDoc.displayName ?? null
                  }
                }
              }

              if (known) {
                const existingMember = yield* readMembership(teamId, known.accountId)
                if (existingMember) {
                  return yield* Effect.fail(
                    new TeamProjectStoreError(`${email} is already a member of this team.`, 400)
                  )
                }
                const encodedMember = encodeRowForSql(
                  teamMembersTable,
                  {
                    _id: `tmbr:${teamId}:${known.accountId}`,
                    _creationTime: nowMs,
                    teamId,
                    accountId: known.accountId,
                    role,
                    email,
                    ...(known.displayName ? { displayName: known.displayName } : {}),
                    joinedMs: nowMs,
                    updatedMs: nowMs
                  },
                  { dialect: db.dialect, nowMs }
                )
                const mStmt = buildUpsertRowSql(teamMembersTable, encodedMember, db.dialect)
                yield* db.exec(mStmt.sql, mStmt.params, { role: "write" })

                const encodedTeam = encodeRowForSql(
                  teamsTable,
                  { ...(team as unknown as Record<string, unknown>), updatedMs: nowMs },
                  { dialect: db.dialect, nowMs }
                )
                const tStmt = buildUpsertRowSql(teamsTable, encodedTeam, db.dialect)
                yield* db.exec(tStmt.sql, tStmt.params, { role: "write" })

                yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                  d1Topics.team(teamId),
                  d1Topics.teamsForAccount(known.accountId)
                ])

                return {
                  kind: "added" as const,
                  member: {
                    teamId,
                    accountId: known.accountId,
                    role,
                    email,
                    displayName: known.displayName,
                    joinedAtMs: nowMs
                  },
                  invitation: null
                }
              }

              const existingInvRows = yield* db.query<Record<string, unknown>>(
                `SELECT * FROM ${invitesSql} WHERE ${q("team_id")} = ? AND ${q("status")} = 'pending'`,
                [teamId]
              )
              const matchingPending = existingInvRows
                .map((r) => decodeCatalogRow<TeamInviteSqlDoc>(teamInvitationsTable, r))
                .find((inv) => inv.email === email && inv.expiresMs > nowMs)

              if (matchingPending) {
                const expiresMs = nowMs + INVITATION_TTL_MS
                const encoded = encodeRowForSql(
                  teamInvitationsTable,
                  {
                    ...(matchingPending as unknown as Record<string, unknown>),
                    role,
                    expiresMs
                  },
                  { dialect: db.dialect, nowMs }
                )
                const stmt = buildUpsertRowSql(teamInvitationsTable, encoded, db.dialect)
                yield* db.exec(stmt.sql, stmt.params, { role: "write" })
                yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                  d1Topics.team(teamId)
                ])
                return {
                  kind: "invited" as const,
                  member: null,
                  invitation: toInvitationSummary(
                    { ...matchingPending, role, expiresMs },
                    team.name
                  )
                }
              }

              const inviteId = randomUUID()
              const expiresMs = nowMs + INVITATION_TTL_MS
              const invDoc: TeamInviteSqlDoc = {
                _id: `tinv:${inviteId}`,
                _creationTime: nowMs,
                inviteId,
                teamId,
                email,
                role,
                invitedByAccountId: accountId,
                status: "pending",
                createdMs: nowMs,
                expiresMs
              }
              const encoded = encodeRowForSql(
                teamInvitationsTable,
                invDoc as unknown as Record<string, unknown>,
                { dialect: db.dialect, nowMs }
              )
              const stmt = buildUpsertRowSql(teamInvitationsTable, encoded, db.dialect)
              yield* db.exec(stmt.sql, stmt.params, { role: "write" })
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.team(teamId)
              ])

              return {
                kind: "invited" as const,
                member: null,
                invitation: toInvitationSummary(invDoc, team.name)
              }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    acceptInvitation: (accountId, inviteId, actor) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* db
          .transaction(
            Effect.gen(function* () {
              yield* recordKnownActorInTx(accountId, actor, nowMs)
              const invRows = yield* db.query<Record<string, unknown>>(
                `SELECT * FROM ${invitesSql} WHERE ${q("invite_id")} = ? LIMIT 1`,
                [inviteId]
              )
              if (!invRows[0]) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Invitation not found.", 404)
                )
              }
              const inv = decodeCatalogRow<TeamInviteSqlDoc>(teamInvitationsTable, invRows[0])
              if (inv.status !== "pending" || inv.expiresMs <= nowMs) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "This invitation is expired or no longer pending.",
                    400
                  )
                )
              }
              if (actor?.email && normalizeEmail(actor.email) !== inv.email) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "This invitation is addressed to a different email.",
                    403
                  )
                )
              }

              const existing = yield* readMembership(inv.teamId, accountId)
              if (!existing) {
                const encodedMember = encodeRowForSql(
                  teamMembersTable,
                  {
                    _id: `tmbr:${inv.teamId}:${accountId}`,
                    _creationTime: nowMs,
                    teamId: inv.teamId,
                    accountId,
                    role: inv.role,
                    email: inv.email,
                    ...(actor?.displayName && actor.displayName.trim().length > 0
                      ? { displayName: actor.displayName.trim() }
                      : {}),
                    joinedMs: nowMs,
                    updatedMs: nowMs
                  },
                  { dialect: db.dialect, nowMs }
                )
                const mStmt = buildUpsertRowSql(teamMembersTable, encodedMember, db.dialect)
                yield* db.exec(mStmt.sql, mStmt.params, { role: "write" })
              }

              const encodedInv = encodeRowForSql(
                teamInvitationsTable,
                {
                  ...(inv as unknown as Record<string, unknown>),
                  status: "accepted",
                  acceptedMs: nowMs
                },
                { dialect: db.dialect, nowMs }
              )
              const invStmt = buildUpsertRowSql(teamInvitationsTable, encodedInv, db.dialect)
              yield* db.exec(invStmt.sql, invStmt.params, { role: "write" })

              const team = yield* readTeamById(inv.teamId)
              if (!team) {
                return yield* Effect.fail(new TeamProjectStoreError("Team not found.", 404))
              }

              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.team(inv.teamId),
                d1Topics.teamsForAccount(accountId)
              ])

              return yield* buildTeamSummary(team, existing?.role ?? inv.role)
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    revokeInvitation: (accountId, inviteId) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const invRows = yield* db.query<Record<string, unknown>>(
                `SELECT * FROM ${invitesSql} WHERE ${q("invite_id")} = ? LIMIT 1`,
                [inviteId]
              )
              if (!invRows[0]) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Invitation not found.", 404)
                )
              }
              const inv = decodeCatalogRow<TeamInviteSqlDoc>(teamInvitationsTable, invRows[0])
              const actor = yield* readMembership(inv.teamId, accountId)
              const canRevoke =
                actor !== null
                  ? yield* Policy.allows(toD1PolicyActor(accountId), TeamPolicy, "manage", {
                      teamId: inv.teamId,
                      status: "active",
                      visibility: "private",
                      memberRole: actor.role
                    })
                  : false
              if (!actor || !canRevoke) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only team owners and admins can revoke invitations.",
                    403
                  )
                )
              }
              const encoded = encodeRowForSql(
                teamInvitationsTable,
                {
                  ...(inv as unknown as Record<string, unknown>),
                  status: "revoked"
                },
                { dialect: db.dialect, nowMs }
              )
              const stmt = buildUpsertRowSql(teamInvitationsTable, encoded, db.dialect)
              yield* db.exec(stmt.sql, stmt.params, { role: "write" })
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.team(inv.teamId)
              ])
              return true
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    updateMemberRole: (accountId, teamId, memberAccountId, role) =>
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const actor = yield* readMembership(teamId, accountId)
              const canChangeRole =
                actor !== null
                  ? yield* Policy.allows(toD1PolicyActor(accountId), TeamPolicy, "manage", {
                      teamId,
                      status: "active",
                      visibility: "private",
                      memberRole: actor.role
                    })
                  : false
              if (!actor || !canChangeRole) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only team owners and admins can change member roles.",
                    403
                  )
                )
              }
              const target = yield* readMembership(teamId, memberAccountId)
              if (!target) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Team member not found.", 404)
                )
              }
              if ((target.role === "owner" || role === "owner") && actor.role !== "owner") {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only a team owner can promote or demote an owner.",
                    403
                  )
                )
              }
              if (target.role === "owner" && role !== "owner") {
                const ownerRows = yield* db.query<Record<string, unknown>>(
                  `SELECT COUNT(*) AS cnt FROM ${membersSql} WHERE ${q("team_id")} = ? AND ${q("role")} = 'owner'`,
                  [teamId]
                )
                if (parseTeamsIntCount(ownerRows[0]?.["cnt"]) <= 1) {
                  return yield* Effect.fail(
                    new TeamProjectStoreError("Cannot demote the last owner of a team.", 400)
                  )
                }
              }
              const updated: TeamMemberSqlDoc = {
                ...target,
                role,
                updatedMs: nowMs
              }
              const encoded = encodeRowForSql(
                teamMembersTable,
                updated as unknown as Record<string, unknown>,
                { dialect: db.dialect, nowMs }
              )
              const stmt = buildUpsertRowSql(teamMembersTable, encoded, db.dialect)
              yield* db.exec(stmt.sql, stmt.params, { role: "write" })
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.team(teamId),
                d1Topics.teamsForAccount(memberAccountId)
              ])
              return toMemberSummary(updated)
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    removeMember: (accountId, teamId, memberAccountId) =>
      Effect.gen(function* () {
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const actor = yield* readMembership(teamId, accountId)
              if (!actor) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Not a member of this team.", 403)
                )
              }
              const isSelf = accountId === memberAccountId
              const canManage = yield* Policy.allows(
                toD1PolicyActor(accountId),
                TeamPolicy,
                "manage",
                {
                  teamId,
                  status: "active",
                  visibility: "private",
                  memberRole: actor.role
                }
              )
              if (!isSelf && !canManage) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Only team owners and admins can remove other members.",
                    403
                  )
                )
              }
              const target = yield* readMembership(teamId, memberAccountId)
              if (!target) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Team member not found.", 404)
                )
              }
              if (target.role === "owner") {
                if (!isSelf && actor.role !== "owner") {
                  return yield* Effect.fail(
                    new TeamProjectStoreError("Only an owner can remove another owner.", 403)
                  )
                }
                const ownerRows = yield* db.query<Record<string, unknown>>(
                  `SELECT COUNT(*) AS cnt FROM ${membersSql} WHERE ${q("team_id")} = ? AND ${q("role")} = 'owner'`,
                  [teamId]
                )
                if (parseTeamsIntCount(ownerRows[0]?.["cnt"]) <= 1) {
                  return yield* Effect.fail(
                    new TeamProjectStoreError("Cannot remove the last owner of a team.", 400)
                  )
                }
              }
              yield* db.exec(
                `DELETE FROM ${membersSql} WHERE ${q("id")} = ?`,
                [target._id],
                { role: "write" }
              )
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, [
                d1Topics.team(teamId),
                d1Topics.teamsForAccount(memberAccountId)
              ])
              return true
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    ...projectsMethods
  }
}
