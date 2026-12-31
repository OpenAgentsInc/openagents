/**
 * Domain D7 Effuse SQL Repositories — Agents (`EC-M2d`, `#15134`):
 *   - `agent_device_codes` (`makeAgentDeviceCodesRepo`)
 *   - `agent_registrations` (`makeAgentRegistrationsRepo`)
 */
import type { DbError } from "@openagentsinc/server-core/server"
import type { ConversationAccess } from "@openagentsinc/shared/conversation-access.ts"
import { Effect } from "effect"
import { accountsTable, revokedSessionsTable } from "../../db/catalogDomainsPart1.ts"
import {
  agentDeviceCodesTable,
  agentRegistrationsTable
} from "../../db/catalogDomainsPart3.ts"
import {
  type EffuseDomainDeps,
  selectDecodedRows,
  selectFirstDecodedRow,
  upsertCatalogRow
} from "./dbRuntime.ts"

// ---------------------------------------------------------------------------
// 1. `agent_device_codes` (RFC 8628 Device Authorization Grant)
// ---------------------------------------------------------------------------

export interface AgentDeviceCodeRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly deviceCodeHash: string
  readonly userCode: string
  readonly clientName: string
  readonly requestedScopes: ReadonlyArray<string>
  readonly teamHint?: string | undefined
  readonly projectHint?: string | undefined
  readonly accessHint?: ConversationAccess | undefined
  readonly status: "pending" | "approved" | "denied" | "consumed" | "expired" | "revoked"
  readonly approvedByAccountId?: string | undefined
  readonly approvedTeamId?: string | undefined
  readonly approvedProjectId?: string | undefined
  readonly approvedDefaultAccess?: ConversationAccess | undefined
  readonly approvedScopes?: ReadonlyArray<string> | undefined
  readonly tokenSessionId?: string | undefined
  readonly encryptedToken?: string | undefined
  readonly tokenExpiresAtMs?: number | undefined
  readonly approvedAtMs?: number | undefined
  readonly consumedAtMs?: number | undefined
  readonly revokedAtMs?: number | undefined
  readonly lastPolledAtMs?: number | undefined
  readonly createdMs: number
  readonly expiresAtMs: number
}

export interface AgentDeviceTokenRowSummary {
  readonly tokenSessionId: string
  readonly clientName: string
  readonly scopes: ReadonlyArray<string>
  readonly approvedTeamId?: string | undefined
  readonly approvedProjectId?: string | undefined
  readonly approvedDefaultAccess?: ConversationAccess | undefined
  readonly status: string
  readonly createdMs: number
  readonly approvedAtMs?: number | undefined
  readonly tokenExpiresAtMs?: number | undefined
  readonly revokedAtMs?: number | undefined
}

export const makeAgentDeviceCodesRepo = (deps: EffuseDomainDeps) => {
  const { db } = deps
  const q = db.quoteIdent

  const createCode = (input: {
    readonly deviceCodeHash: string
    readonly userCode: string
    readonly clientName: string
    readonly requestedScopes: ReadonlyArray<string>
    readonly teamHint?: string | undefined
    readonly projectHint?: string | undefined
    readonly accessHint?: ConversationAccess | undefined
    readonly createdMs: number
    readonly expiresAtMs: number
  }): Effect.Effect<{ readonly collision: boolean }, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("id")} FROM ${q("agent_device_codes")} WHERE ${q("user_code")} = ? AND ${q("status")} = ? AND ${q("expires_at_ms")} > ? LIMIT 1`,
          [input.userCode, "pending", input.createdMs]
        )
        if (existing.length > 0) {
          return { collision: true }
        }
        yield* upsertCatalogRow(
          db,
          agentDeviceCodesTable,
          {
            deviceCodeHash: input.deviceCodeHash,
            userCode: input.userCode,
            clientName: input.clientName,
            requestedScopes: [...input.requestedScopes],
            ...(input.teamHint !== undefined ? { teamHint: input.teamHint } : {}),
            ...(input.projectHint !== undefined ? { projectHint: input.projectHint } : {}),
            ...(input.accessHint !== undefined ? { accessHint: input.accessHint } : {}),
            status: "pending",
            createdMs: input.createdMs,
            expiresAtMs: input.expiresAtMs
          },
          input.createdMs
        )
        return { collision: false }
      })
    )

  const getLatestByUserCode = (
    userCode: string
  ): Effect.Effect<AgentDeviceCodeRowDoc | null, DbError> =>
    selectFirstDecodedRow<AgentDeviceCodeRowDoc>(
      db,
      agentDeviceCodesTable,
      `WHERE ${q("user_code")} = ? ORDER BY ${q("created_ms")} DESC`,
      [userCode]
    )

  const getByUserCode = (
    userCode: string,
    nowMs: number
  ): Effect.Effect<AgentDeviceCodeRowDoc | null, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* getLatestByUserCode(userCode)
        if (!doc) return null
        if (doc.status === "pending" && nowMs >= doc.expiresAtMs) {
          const next: AgentDeviceCodeRowDoc = { ...doc, status: "expired" }
          yield* upsertCatalogRow(db, agentDeviceCodesTable, next, nowMs)
          return next
        }
        return doc
      })
    )

  const approveByUserCode = (input: {
    readonly accountId: string
    readonly userCode: string
    readonly approvedTeamId?: string | undefined
    readonly approvedProjectId?: string | undefined
    readonly approvedDefaultAccess?: ConversationAccess | undefined
    readonly approvedScopes: ReadonlyArray<string>
    readonly tokenSessionId: string
    readonly encryptedToken: string
    readonly tokenExpiresAtMs: number
    readonly nowMs: number
  }): Effect.Effect<
    | {
        readonly status: "approved"
        readonly clientName: string
        readonly approvedScopes: ReadonlyArray<string>
        readonly tokenSessionId: string
        readonly expiresAtMs: number
      }
    | {
        readonly status: "not_found" | "expired" | "already_processed"
        readonly currentStatus?: string | undefined
      },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* getLatestByUserCode(input.userCode)
        if (!doc) return { status: "not_found" as const }
        if (doc.status === "pending" && input.nowMs >= doc.expiresAtMs) {
          yield* upsertCatalogRow(
            db,
            agentDeviceCodesTable,
            { ...doc, status: "expired" },
            input.nowMs
          )
          return { status: "expired" as const }
        }
        if (doc.status !== "pending") {
          return {
            status:
              doc.status === "expired" ? ("expired" as const) : ("already_processed" as const),
            currentStatus: doc.status
          }
        }
        const updated: AgentDeviceCodeRowDoc = {
          ...doc,
          status: "approved",
          approvedByAccountId: input.accountId,
          ...(input.approvedTeamId !== undefined ? { approvedTeamId: input.approvedTeamId } : {}),
          ...(input.approvedProjectId !== undefined
            ? { approvedProjectId: input.approvedProjectId }
            : {}),
          ...(input.approvedDefaultAccess !== undefined
            ? { approvedDefaultAccess: input.approvedDefaultAccess }
            : {}),
          approvedScopes: [...input.approvedScopes],
          tokenSessionId: input.tokenSessionId,
          encryptedToken: input.encryptedToken,
          tokenExpiresAtMs: input.tokenExpiresAtMs,
          approvedAtMs: input.nowMs
        }
        yield* upsertCatalogRow(db, agentDeviceCodesTable, updated, input.nowMs)
        return {
          status: "approved" as const,
          clientName: doc.clientName,
          approvedScopes: [...input.approvedScopes],
          tokenSessionId: input.tokenSessionId,
          expiresAtMs: input.tokenExpiresAtMs
        }
      })
    )

  const denyByUserCode = (input: {
    readonly accountId: string
    readonly userCode: string
    readonly nowMs: number
  }): Effect.Effect<
    | { readonly status: "denied"; readonly clientName: string }
    | { readonly status: "not_found" | "expired" | "already_processed" },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* getLatestByUserCode(input.userCode)
        if (!doc) return { status: "not_found" as const }
        if (doc.status === "pending" && input.nowMs >= doc.expiresAtMs) {
          yield* upsertCatalogRow(
            db,
            agentDeviceCodesTable,
            { ...doc, status: "expired" },
            input.nowMs
          )
          return { status: "expired" as const }
        }
        if (doc.status !== "pending") {
          return {
            status:
              doc.status === "expired" ? ("expired" as const) : ("already_processed" as const)
          }
        }
        yield* upsertCatalogRow(
          db,
          agentDeviceCodesTable,
          {
            ...doc,
            status: "denied",
            approvedByAccountId: input.accountId,
            approvedAtMs: input.nowMs,
            revokedAtMs: input.nowMs
          },
          input.nowMs
        )
        return { status: "denied" as const, clientName: doc.clientName }
      })
    )

  const pollByDeviceCodeHash = (
    deviceCodeHash: string,
    nowMs: number,
    minIntervalMs = 0
  ): Effect.Effect<
    | {
        readonly status:
          | "not_found"
          | "pending"
          | "slow_down"
          | "denied"
          | "consumed"
          | "expired"
          | "revoked"
      }
    | {
        readonly status: "approved"
        readonly encryptedToken: string
        readonly accountId: string
        readonly tokenSessionId: string
        readonly tokenExpiresAtMs: number
        readonly approvedTeamId?: string | undefined
        readonly approvedProjectId?: string | undefined
        readonly approvedDefaultAccess?: ConversationAccess | undefined
        readonly scopes: ReadonlyArray<string>
      },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* selectFirstDecodedRow<AgentDeviceCodeRowDoc>(
          db,
          agentDeviceCodesTable,
          `WHERE ${q("device_code_hash")} = ? ORDER BY ${q("created_ms")} DESC`,
          [deviceCodeHash]
        )
        if (!doc) return { status: "not_found" as const }
        if (doc.status === "revoked") return { status: "revoked" as const }
        if (doc.status === "denied") return { status: "denied" as const }
        if (doc.status === "consumed") return { status: "consumed" as const }

        if ((doc.status === "pending" || doc.status === "approved") && nowMs >= doc.expiresAtMs) {
          const expiredDoc: Record<string, unknown> = { ...doc, status: "expired" }
          delete expiredDoc["encryptedToken"]
          yield* upsertCatalogRow(db, agentDeviceCodesTable, expiredDoc, nowMs)
          return { status: "expired" as const }
        }
        if (doc.status === "expired") return { status: "expired" as const }

        if (doc.status === "pending") {
          const tooFast =
            minIntervalMs > 0 &&
            doc.lastPolledAtMs !== undefined &&
            nowMs - doc.lastPolledAtMs < minIntervalMs
          yield* upsertCatalogRow(
            db,
            agentDeviceCodesTable,
            { ...doc, lastPolledAtMs: nowMs },
            nowMs
          )
          return { status: tooFast ? ("slow_down" as const) : ("pending" as const) }
        }

        if (
          !doc.encryptedToken ||
          !doc.approvedByAccountId ||
          !doc.tokenSessionId ||
          !doc.tokenExpiresAtMs
        ) {
          return { status: "consumed" as const }
        }

        const consumedDoc: Record<string, unknown> = {
          ...doc,
          status: "consumed",
          consumedAtMs: nowMs,
          lastPolledAtMs: nowMs
        }
        delete consumedDoc["encryptedToken"]
        yield* upsertCatalogRow(db, agentDeviceCodesTable, consumedDoc, nowMs)

        return {
          status: "approved" as const,
          encryptedToken: doc.encryptedToken,
          accountId: doc.approvedByAccountId,
          tokenSessionId: doc.tokenSessionId,
          tokenExpiresAtMs: doc.tokenExpiresAtMs,
          ...(doc.approvedTeamId !== undefined ? { approvedTeamId: doc.approvedTeamId } : {}),
          ...(doc.approvedProjectId !== undefined
            ? { approvedProjectId: doc.approvedProjectId }
            : {}),
          ...(doc.approvedDefaultAccess !== undefined
            ? { approvedDefaultAccess: doc.approvedDefaultAccess }
            : {}),
          scopes: [...(doc.approvedScopes ?? doc.requestedScopes)]
        }
      })
    )

  const recordDirectToken = (input: {
    readonly deviceCodeHash: string
    readonly userCode: string
    readonly clientName: string
    readonly approvedByAccountId: string
    readonly approvedTeamId?: string | undefined
    readonly approvedProjectId?: string | undefined
    readonly approvedDefaultAccess?: ConversationAccess | undefined
    readonly approvedScopes: ReadonlyArray<string>
    readonly tokenSessionId: string
    readonly tokenExpiresAtMs: number
    readonly nowMs: number
  }): Effect.Effect<void, DbError> =>
    upsertCatalogRow(
      db,
      agentDeviceCodesTable,
      {
        deviceCodeHash: input.deviceCodeHash,
        userCode: input.userCode,
        clientName: input.clientName,
        requestedScopes: [...input.approvedScopes],
        status: "consumed",
        approvedByAccountId: input.approvedByAccountId,
        ...(input.approvedTeamId !== undefined ? { approvedTeamId: input.approvedTeamId } : {}),
        ...(input.approvedProjectId !== undefined
          ? { approvedProjectId: input.approvedProjectId }
          : {}),
        ...(input.approvedDefaultAccess !== undefined
          ? { approvedDefaultAccess: input.approvedDefaultAccess }
          : {}),
        approvedScopes: [...input.approvedScopes],
        tokenSessionId: input.tokenSessionId,
        tokenExpiresAtMs: input.tokenExpiresAtMs,
        approvedAtMs: input.nowMs,
        consumedAtMs: input.nowMs,
        createdMs: input.nowMs,
        expiresAtMs: input.tokenExpiresAtMs
      },
      input.nowMs
    ).pipe(Effect.asVoid)

  const listTokensForAccount = (
    accountId: string,
    teamId?: string | undefined,
    limit = 50
  ): Effect.Effect<ReadonlyArray<AgentDeviceTokenRowSummary>, DbError> => {
    const cleanTeam = teamId?.trim() ?? ""
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
    return selectDecodedRows<AgentDeviceCodeRowDoc>(
      db,
      agentDeviceCodesTable,
      cleanTeam.length > 0
        ? `WHERE ${q("approved_by_account_id")} = ? AND ${q("approved_team_id")} = ? AND ${q("token_session_id")} IS NOT NULL ORDER BY ${q("created_ms")} DESC LIMIT ?`
        : `WHERE ${q("approved_by_account_id")} = ? AND ${q("token_session_id")} IS NOT NULL ORDER BY ${q("created_ms")} DESC LIMIT ?`,
      cleanTeam.length > 0 ? [accountId, cleanTeam, safeLimit] : [accountId, safeLimit]
    ).pipe(
      Effect.map((rows) =>
        rows
          .filter((r) => Boolean(r.tokenSessionId))
          .map(
            (r): AgentDeviceTokenRowSummary => ({
              tokenSessionId: r.tokenSessionId!,
              clientName: r.clientName,
              scopes: [...(r.approvedScopes ?? r.requestedScopes)],
              ...(r.approvedTeamId !== undefined ? { approvedTeamId: r.approvedTeamId } : {}),
              ...(r.approvedProjectId !== undefined
                ? { approvedProjectId: r.approvedProjectId }
                : {}),
              ...(r.approvedDefaultAccess !== undefined
                ? { approvedDefaultAccess: r.approvedDefaultAccess }
                : {}),
              status: r.status,
              createdMs: r.createdMs,
              ...(r.approvedAtMs !== undefined ? { approvedAtMs: r.approvedAtMs } : {}),
              ...(r.tokenExpiresAtMs !== undefined ? { tokenExpiresAtMs: r.tokenExpiresAtMs } : {}),
              ...(r.revokedAtMs !== undefined ? { revokedAtMs: r.revokedAtMs } : {})
            })
          )
      )
    )
  }

  const revokeToken = (
    accountId: string,
    tokenSessionId: string,
    nowMs: number
  ): Effect.Effect<
    { readonly ok: true } | { readonly ok: false; readonly reason: string },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* selectFirstDecodedRow<AgentDeviceCodeRowDoc>(
          db,
          agentDeviceCodesTable,
          `WHERE ${q("token_session_id")} = ?`,
          [tokenSessionId]
        )
        if (!doc || doc.approvedByAccountId !== accountId) {
          return { ok: false as const, reason: "not_found" }
        }
        const updatedDoc: Record<string, unknown> = {
          ...doc,
          status: "revoked",
          revokedAtMs: nowMs
        }
        delete updatedDoc["encryptedToken"]
        yield* upsertCatalogRow(db, agentDeviceCodesTable, updatedDoc, nowMs)

        const existingRevoked = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("id")} FROM ${q("revoked_sessions")} WHERE ${q("sid")} = ? LIMIT 1`,
          [tokenSessionId]
        )
        if (existingRevoked.length === 0) {
          yield* upsertCatalogRow(
            db,
            revokedSessionsTable,
            {
              sid: tokenSessionId,
              accountId,
              revokedAtMs: nowMs,
              reason: "agent_token_revoked",
              ...(doc.tokenExpiresAtMs !== undefined ? { expiresAtMs: doc.tokenExpiresAtMs } : {})
            },
            nowMs
          )
        }
        return { ok: true as const }
      })
    )

  return {
    createCode,
    getByUserCode,
    approveByUserCode,
    denyByUserCode,
    pollByDeviceCodeHash,
    recordDirectToken,
    listTokensForAccount,
    revokeToken
  }
}

// ---------------------------------------------------------------------------
// 2. `agent_registrations` (Self-Service Agent Signup)
// ---------------------------------------------------------------------------

export type AgentRegistrationSqlStatus =
  | "pending_github"
  | "completed"
  | "claimed"
  | "expired"

export type AgentCreditGrantSqlStatus =
  | "granted"
  | "already_claimed_for_github_user"
  | "failed"

export interface AgentRegistrationRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly registrationId: string
  readonly registrationTokenHash: string
  readonly claimCode: string
  readonly accountId: string
  readonly agentName: string
  readonly keyLabel: string
  readonly minTier: string
  readonly status: AgentRegistrationSqlStatus
  readonly githubUserId?: string | undefined
  readonly githubLogin?: string | undefined
  readonly githubName?: string | undefined
  readonly githubEmail?: string | undefined
  readonly apiKeyId?: string | undefined
  readonly apiKeyPrefix?: string | undefined
  readonly encryptedApiKey?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly creditGrantId?: string | undefined
  readonly creditGrantedMicros?: number | undefined
  readonly creditGrantStatus?: AgentCreditGrantSqlStatus | undefined
  readonly creditExpiresAtMs?: number | undefined
  readonly completedAtMs?: number | undefined
  readonly claimedAtMs?: number | undefined
  readonly lastPolledAtMs?: number | undefined
  readonly createdMs: number
  readonly expiresAtMs: number
}

export const makeAgentRegistrationsRepo = (deps: EffuseDomainDeps) => {
  const { db } = deps
  const q = db.quoteIdent

  const createPending = (input: {
    readonly registrationId: string
    readonly registrationTokenHash: string
    readonly claimCode: string
    readonly accountId: string
    readonly agentName: string
    readonly keyLabel: string
    readonly minTier: string
    readonly createdMs: number
    readonly expiresAtMs: number
  }): Effect.Effect<{ readonly collision: boolean }, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("id")} FROM ${q("agent_registrations")} WHERE ${q("claim_code")} = ? AND ${q("status")} = ? AND ${q("expires_at_ms")} > ? LIMIT 1`,
          [input.claimCode, "pending_github", input.createdMs]
        )
        if (existing.length > 0) return { collision: true }
        yield* upsertCatalogRow(
          db,
          agentRegistrationsTable,
          {
            registrationId: input.registrationId,
            registrationTokenHash: input.registrationTokenHash,
            claimCode: input.claimCode,
            accountId: input.accountId,
            agentName: input.agentName,
            keyLabel: input.keyLabel,
            minTier: input.minTier,
            status: "pending_github",
            createdMs: input.createdMs,
            expiresAtMs: input.expiresAtMs
          },
          input.createdMs
        )
        return { collision: false }
      })
    )

  const getById = (
    registrationId: string,
    nowMs: number
  ): Effect.Effect<AgentRegistrationRowDoc | null, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* selectFirstDecodedRow<AgentRegistrationRowDoc>(
          db,
          agentRegistrationsTable,
          `WHERE ${q("registration_id")} = ?`,
          [registrationId]
        )
        if (!doc) return null
        if (doc.status === "pending_github" && nowMs >= doc.expiresAtMs) {
          const next: AgentRegistrationRowDoc = { ...doc, status: "expired" }
          yield* upsertCatalogRow(db, agentRegistrationsTable, next, nowMs)
          return next
        }
        return doc
      })
    )

  const getByClaimCode = (
    claimCode: string,
    nowMs: number
  ): Effect.Effect<AgentRegistrationRowDoc | null, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* selectFirstDecodedRow<AgentRegistrationRowDoc>(
          db,
          agentRegistrationsTable,
          `WHERE ${q("claim_code")} = ? ORDER BY ${q("created_ms")} DESC`,
          [claimCode]
        )
        if (!doc) return null
        if (doc.status === "pending_github" && nowMs >= doc.expiresAtMs) {
          const next: AgentRegistrationRowDoc = { ...doc, status: "expired" }
          yield* upsertCatalogRow(db, agentRegistrationsTable, next, nowMs)
          return next
        }
        return doc
      })
    )

  /**
   * Read-only lookup by `registration_token_hash` (does NOT consume `encryptedApiKey`).
   */
  const getByTokenHash = (
    registrationTokenHash: string
  ): Effect.Effect<AgentRegistrationRowDoc | null, DbError> =>
    selectFirstDecodedRow<AgentRegistrationRowDoc>(
      db,
      agentRegistrationsTable,
      `WHERE ${q("registration_token_hash")} = ? ORDER BY ${q("created_ms")} DESC`,
      [registrationTokenHash]
    )

  const hasExistingFreeGrantForGitHubUser = (
    githubUserId: string
  ): Effect.Effect<boolean, DbError> =>
    Effect.gen(function* () {
      const regHit = yield* db.query<Record<string, unknown>>(
        `SELECT ${q("id")} FROM ${q("agent_registrations")} WHERE ${q("github_user_id")} = ? AND ${q("credit_grant_status")} = ? LIMIT 1`,
        [githubUserId, "granted"]
      )
      if (regHit.length > 0) return true
      const grantHit = yield* db.query<Record<string, unknown>>(
        `SELECT ${q("id")} FROM ${q("credit_grants")} WHERE ${q("github_user_id")} = ? AND ${q("grant_type")} = ? LIMIT 1`,
        [githubUserId, "agent_signup_free_tier"]
      )
      return grantHit.length > 0
    })

  const completeRegistration = (input: {
    readonly registrationId: string
    readonly githubUserId: string
    readonly githubLogin: string
    readonly githubName?: string | undefined
    readonly githubEmail?: string | undefined
    readonly apiKeyId: string
    readonly apiKeyPrefix: string
    readonly encryptedApiKey: string
    readonly scopes: ReadonlyArray<string>
    readonly creditGrantId?: string | undefined
    readonly creditGrantedMicros: number
    readonly creditGrantStatus: AgentCreditGrantSqlStatus
    readonly creditExpiresAtMs?: number | undefined
    readonly nowMs: number
  }): Effect.Effect<
    { readonly status: "completed" | "not_found" | "expired" | "already_completed" },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* selectFirstDecodedRow<AgentRegistrationRowDoc>(
          db,
          agentRegistrationsTable,
          `WHERE ${q("registration_id")} = ?`,
          [input.registrationId]
        )
        if (!doc) return { status: "not_found" as const }
        if (doc.status === "pending_github" && input.nowMs >= doc.expiresAtMs) {
          yield* upsertCatalogRow(
            db,
            agentRegistrationsTable,
            { ...doc, status: "expired" },
            input.nowMs
          )
          return { status: "expired" as const }
        }
        if (doc.status !== "pending_github") {
          return {
            status:
              doc.status === "expired" ? ("expired" as const) : ("already_completed" as const)
          }
        }

        const updated: AgentRegistrationRowDoc = {
          ...doc,
          status: "completed",
          githubUserId: input.githubUserId,
          githubLogin: input.githubLogin,
          ...(input.githubName !== undefined ? { githubName: input.githubName } : {}),
          ...(input.githubEmail !== undefined ? { githubEmail: input.githubEmail } : {}),
          apiKeyId: input.apiKeyId,
          apiKeyPrefix: input.apiKeyPrefix,
          encryptedApiKey: input.encryptedApiKey,
          scopes: [...input.scopes],
          ...(input.creditGrantId !== undefined ? { creditGrantId: input.creditGrantId } : {}),
          creditGrantedMicros: input.creditGrantedMicros,
          creditGrantStatus: input.creditGrantStatus,
          ...(input.creditExpiresAtMs !== undefined
            ? { creditExpiresAtMs: input.creditExpiresAtMs }
            : {}),
          completedAtMs: input.nowMs
        }
        yield* upsertCatalogRow(db, agentRegistrationsTable, updated, input.nowMs)

        const existingAccount = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("id")} FROM ${q("accounts")} WHERE ${q("account_id")} = ? LIMIT 1`,
          [doc.accountId]
        )
        if (existingAccount.length === 0) {
          yield* upsertCatalogRow(
            db,
            accountsTable,
            {
              accountId: doc.accountId,
              displayName: `${doc.agentName} (@${input.githubLogin})`,
              ...(input.githubEmail !== undefined ? { email: input.githubEmail } : {}),
              plan: "local",
              updatedMs: input.nowMs
            },
            input.nowMs
          )
        }

        return { status: "completed" as const }
      })
    )

  const pollByTokenHash = (
    registrationTokenHash: string,
    nowMs: number
  ): Effect.Effect<
    | {
        readonly outcome: "not_found"
        readonly doc: null
      }
    | {
        readonly outcome: "pending_github" | "claimed" | "expired"
        readonly doc: AgentRegistrationRowDoc
      }
    | {
        readonly outcome: "completed"
        readonly doc: AgentRegistrationRowDoc
        readonly encryptedApiKey?: string | undefined
      },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* selectFirstDecodedRow<AgentRegistrationRowDoc>(
          db,
          agentRegistrationsTable,
          `WHERE ${q("registration_token_hash")} = ? ORDER BY ${q("created_ms")} DESC`,
          [registrationTokenHash]
        )
        if (!doc) return { outcome: "not_found" as const, doc: null }

        if (doc.status === "claimed") {
          return { outcome: "claimed" as const, doc }
        }
        if (doc.status === "pending_github" && nowMs >= doc.expiresAtMs) {
          const expiredDoc: Record<string, unknown> = {
            ...doc,
            status: "expired",
            lastPolledAtMs: nowMs
          }
          delete expiredDoc["encryptedApiKey"]
          yield* upsertCatalogRow(db, agentRegistrationsTable, expiredDoc, nowMs)
          return {
            outcome: "expired" as const,
            doc: expiredDoc as AgentRegistrationRowDoc
          }
        }
        if (doc.status === "expired") {
          return { outcome: "expired" as const, doc }
        }
        if (doc.status === "pending_github") {
          const nextDoc: AgentRegistrationRowDoc = { ...doc, lastPolledAtMs: nowMs }
          yield* upsertCatalogRow(db, agentRegistrationsTable, nextDoc, nowMs)
          return { outcome: "pending_github" as const, doc: nextDoc }
        }

        const encryptedApiKey = doc.encryptedApiKey
        const claimedDoc: Record<string, unknown> = {
          ...doc,
          status: "claimed",
          claimedAtMs: nowMs,
          lastPolledAtMs: nowMs
        }
        delete claimedDoc["encryptedApiKey"]
        yield* upsertCatalogRow(db, agentRegistrationsTable, claimedDoc, nowMs)

        if (!encryptedApiKey) {
          return {
            outcome: "claimed" as const,
            doc: claimedDoc as AgentRegistrationRowDoc
          }
        }

        return {
          outcome: "completed" as const,
          doc: claimedDoc as AgentRegistrationRowDoc,
          encryptedApiKey
        }
      })
    )

  return {
    createPending,
    getById,
    getByClaimCode,
    getByTokenHash,
    hasExistingFreeGrantForGitHubUser,
    completeRegistration,
    pollByTokenHash
  }
}
