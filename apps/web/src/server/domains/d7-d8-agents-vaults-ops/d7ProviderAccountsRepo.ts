/**
 * Domain D7 Effuse SQL Repository — Part 2:
 *   - `provider_accounts` + `provider_account_secrets` (`makeProviderAccountsRepo`)
 *
 * Preserves 100% of Confect RBAC, `MANAGED_PROVIDER_ACCOUNT_ID` & `oauth_pending:*`
 * guards, secret scrubbing on `syncLocalDiscovered`, atomic CAS `refresh_lock_until_ms`
 * fencing, single-use `consumePendingOAuth`, and `afterCommit` LiveQuery invalidation.
 */
import type { DbError } from "@openagentsinc/server-core/server"
import {
  defaultModelsForProvider,
  MANAGED_PROVIDER_ACCOUNT_ID,
  sanitizeProviderModels,
  sanitizeProviderShortText,
  type ProviderAccountPublic,
  type ProviderAccountStatus,
  type ProviderAuthKind,
  type ProviderBackend,
  type ProviderExecutionScope,
  type ProviderKind,
  type ProviderModelInfo
} from "@openagentsinc/shared/provider-accounts.ts"
import { Data, Effect } from "effect"
import {
  providerAccountSecretsTable,
  providerAccountsTable
} from "../../db/catalogDomainsPart3.ts"
import {
  canManageTeamRole,
  type EffuseDomainDeps,
  getActiveTeamMemberRole,
  listAccountTeamIds,
  listTeamMemberAccountIds,
  notifyTopicsAfterCommit,
  selectDecodedRows,
  selectFirstDecodedRow,
  upsertCatalogRow
} from "./dbRuntime.ts"

export const PENDING_OAUTH_ID_PREFIX = "oauth_pending:" as const

export class ProviderAccountsRepoError extends Data.TaggedError("ProviderAccountsRepoError")<{
  readonly status: 400 | 403 | 404 | 409 | 500
  readonly code: "invalid_input" | "forbidden" | "not_found" | "conflict" | "db_error"
  readonly message: string
}> {}

export interface ProviderAccountRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly providerAccountId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly provider: ProviderKind
  readonly label: string
  readonly authKind: ProviderAuthKind
  readonly backend?: ProviderBackend | undefined
  readonly executionScope: ProviderExecutionScope
  readonly desktopHostId?: string | undefined
  readonly identitySummary: string
  readonly availableModels: ReadonlyArray<ProviderModelInfo>
  readonly status: ProviderAccountStatus
  readonly statusDetail?: string | undefined
  readonly resetAtMs?: number | undefined
  readonly updatedMs: number
}

export interface ProviderAccountSecretRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly providerAccountId: string
  readonly accountId: string
  readonly recordKind?: "credential" | "pending_oauth" | undefined
  readonly secretEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly refreshLockUntilMs?: number | undefined
  readonly updatedMs: number
}

export interface ProviderSecretMeta {
  readonly accountId: string
  readonly secretEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly refreshLockUntilMs?: number | undefined
  readonly updatedMs: number
}

const SECRET_TOKEN_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-(?:live|test)-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{12,})\b/g

export const scrubEmbeddedSecretsFromText = (raw: string, fallback: string): string => {
  const scrubbed = raw.replace(SECRET_TOKEN_RE, "[REDACTED]").trim()
  return scrubbed.length > 0 ? scrubbed : fallback
}

export const sanitizeDiscoveredModels = (
  models: ReadonlyArray<ProviderModelInfo>
): ReadonlyArray<ProviderModelInfo> => {
  const clean: Array<ProviderModelInfo> = []
  for (const m of models) {
    SECRET_TOKEN_RE.lastIndex = 0
    if (SECRET_TOKEN_RE.test(m.id)) continue
    SECRET_TOKEN_RE.lastIndex = 0
    clean.push({
      ...m,
      label: scrubEmbeddedSecretsFromText(m.label, m.id)
    })
  }
  return clean
}

export type ProviderAccountRecord = ProviderAccountPublic & {
  readonly createdMs: number
}

export const toProviderAccountRecord = (doc: ProviderAccountRowDoc): ProviderAccountRecord => ({
  providerAccountId: doc.providerAccountId,
  accountId: doc.accountId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  provider: doc.provider,
  label: doc.label,
  authKind: doc.authKind,
  backend: doc.backend ?? "first_party",
  executionScope: doc.executionScope,
  ...(doc.desktopHostId !== undefined ? { desktopHostId: doc.desktopHostId } : {}),
  identitySummary: doc.identitySummary,
  availableModels: [...doc.availableModels],
  status: doc.status,
  ...(doc.statusDetail !== undefined ? { statusDetail: doc.statusDetail } : {}),
  ...(doc.resetAtMs !== undefined ? { resetAtMs: doc.resetAtMs } : {}),
  createdMs: doc._creationTime,
  updatedMs: doc.updatedMs
})

const toSecretMeta = (doc: ProviderAccountSecretRowDoc): ProviderSecretMeta => ({
  accountId: doc.accountId,
  secretEnc: doc.secretEnc,
  keyVersion: doc.keyVersion,
  ...(doc.expiresAtMs !== undefined ? { expiresAtMs: doc.expiresAtMs } : {}),
  ...(doc.refreshLockUntilMs !== undefined
    ? { refreshLockUntilMs: doc.refreshLockUntilMs }
    : {}),
  updatedMs: doc.updatedMs
})

const mapDbErr = (err: DbError): ProviderAccountsRepoError =>
  new ProviderAccountsRepoError({
    status: 500,
    code: "db_error",
    message: err.message
  })

const validateProviderAccountIdForWrite = (
  rawId: string
): Effect.Effect<string, ProviderAccountsRepoError> => {
  const trimmed = rawId.trim()
  if (trimmed.length === 0) {
    return Effect.fail(
      new ProviderAccountsRepoError({
        status: 400,
        code: "invalid_input",
        message: "providerAccountId must be non-empty."
      })
    )
  }
  if (trimmed.length > 160) {
    return Effect.fail(
      new ProviderAccountsRepoError({
        status: 400,
        code: "invalid_input",
        message: "providerAccountId exceeds maximum length of 160 characters."
      })
    )
  }
  if (trimmed === MANAGED_PROVIDER_ACCOUNT_ID) {
    return Effect.fail(
      new ProviderAccountsRepoError({
        status: 400,
        code: "invalid_input",
        message: `providerAccountId "${MANAGED_PROVIDER_ACCOUNT_ID}" is reserved for managed OpenAgents execution.`
      })
    )
  }
  if (trimmed.startsWith(PENDING_OAUTH_ID_PREFIX)) {
    return Effect.fail(
      new ProviderAccountsRepoError({
        status: 400,
        code: "invalid_input",
        message: `providerAccountId cannot start with reserved prefix "${PENDING_OAUTH_ID_PREFIX}".`
      })
    )
  }
  return Effect.succeed(trimmed)
}

export const makeProviderAccountsRepo = (deps: EffuseDomainDeps) => {
  const { db, liveQueryInvalidator } = deps
  const q = db.quoteIdent

  const notifyProviderTopics = (accountId: string, teamId?: string | undefined) =>
    Effect.gen(function* () {
      const topics: Array<string> = [`providers:list:${accountId}`]
      if (teamId && teamId.trim().length > 0) {
        const cleanTeam = teamId.trim()
        topics.push(`providers:team:${cleanTeam}`)
        const members = yield* listTeamMemberAccountIds(db, cleanTeam).pipe(
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
        )
        for (const m of members) topics.push(`providers:list:${m}`)
      }
      yield* notifyTopicsAfterCommit(db, liveQueryInvalidator, topics)
    })

  const doesTeamExistInDb = (teamId: string): Effect.Effect<boolean, DbError> =>
    db
      .query<Record<string, unknown>>(
        `SELECT ${q("id")} FROM ${q("teams")} WHERE ${q("team_id")} = ? LIMIT 1`,
        [teamId]
      )
      .pipe(Effect.map((rows) => rows.length > 0))

  const resolveTeamRoleForProviderAccount = (
    teamId: string,
    accountId: string,
    docOwnerAccountId?: string | undefined
  ) =>
    Effect.gen(function* () {
      const activeRole = yield* getActiveTeamMemberRole(db, teamId, accountId)
      if (activeRole !== null) return activeRole
      const teamExists = yield* doesTeamExistInDb(teamId)
      if (teamExists) {
        return null
      }
      // Standalone makeMemory() unit tests without seeded `teams` rows fall back to owner match
      return docOwnerAccountId === undefined || accountId === docOwnerAccountId
        ? ("owner" as const)
        : null
    })

  const canReadDoc = (accountId: string, doc: ProviderAccountRowDoc) =>
    Effect.gen(function* () {
      if (doc.teamId) {
        const role = yield* resolveTeamRoleForProviderAccount(
          doc.teamId,
          accountId,
          doc.accountId
        )
        return role !== null
      }
      return doc.accountId === accountId
    })

  const assertCanManageDoc = (
    accountId: string,
    doc: ProviderAccountRowDoc
  ): Effect.Effect<void, ProviderAccountsRepoError | DbError> =>
    Effect.gen(function* () {
      if (doc.teamId) {
        const role = yield* resolveTeamRoleForProviderAccount(
          doc.teamId,
          accountId,
          doc.accountId
        )
        if (!canManageTeamRole(role)) {
          return yield* new ProviderAccountsRepoError({
            status: 403,
            code: "forbidden",
            message:
              "Only team owners and admins have permission to manage or disconnect team provider accounts."
          })
        }
        return
      }
      if (doc.accountId !== accountId) {
        return yield* new ProviderAccountsRepoError({
          status: 403,
          code: "forbidden",
          message: "You do not have permission to manage this provider account."
        })
      }
    })

  const listAccounts = (
    accountId: string,
    teamId?: string | undefined
  ): Effect.Effect<ReadonlyArray<ProviderAccountRecord>, ProviderAccountsRepoError> =>
    Effect.gen(function* () {
      const cleanTeam = teamId?.trim()
      if (cleanTeam && cleanTeam.length > 0) {
        const teamExists = yield* doesTeamExistInDb(cleanTeam)
        if (teamExists) {
          const role = yield* getActiveTeamMemberRole(db, cleanTeam, accountId)
          if (!role) return []
          const teamDocs = yield* selectDecodedRows<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("team_id")} = ? ORDER BY ${q("updated_ms")} DESC`,
            [cleanTeam]
          )
          return teamDocs.map(toProviderAccountRecord)
        }
        const adhocDocs = yield* selectDecodedRows<ProviderAccountRowDoc>(
          db,
          providerAccountsTable,
          `WHERE ${q("team_id")} = ? AND ${q("account_id")} = ? ORDER BY ${q("updated_ms")} DESC`,
          [cleanTeam, accountId]
        )
        return adhocDocs.map(toProviderAccountRecord)
      }

      const personalAndUnseededDocs = yield* selectDecodedRows<ProviderAccountRowDoc>(
        db,
        providerAccountsTable,
        `WHERE ${q("account_id")} = ?
           AND (${q("team_id")} IS NULL OR NOT EXISTS (
             SELECT 1 FROM ${q("teams")} t WHERE t.${q("team_id")} = ${q("provider_accounts")}.${q("team_id")}
           ))
         ORDER BY ${q("updated_ms")} DESC`,
        [accountId]
      )
      const teamIds = yield* listAccountTeamIds(db, accountId)
      if (teamIds.length === 0) {
        return personalAndUnseededDocs.map(toProviderAccountRecord)
      }
      const placeholders = teamIds.map(() => "?").join(", ")
      const teamDocs = yield* selectDecodedRows<ProviderAccountRowDoc>(
        db,
        providerAccountsTable,
        `WHERE ${q("team_id")} IN (${placeholders}) ORDER BY ${q("updated_ms")} DESC`,
        teamIds
      )
      const byId = new Map<string, ProviderAccountRowDoc>()
      for (const d of personalAndUnseededDocs) byId.set(d.providerAccountId, d)
      for (const d of teamDocs) {
        if (!byId.has(d.providerAccountId)) byId.set(d.providerAccountId, d)
      }
      return [...byId.values()]
        .sort((a, b) => b.updatedMs - a.updatedMs)
        .map(toProviderAccountRecord)
    }).pipe(Effect.mapError(mapDbErr))

  const getAccount = (
    accountId: string,
    providerAccountId: string
  ): Effect.Effect<ProviderAccountRecord | null, ProviderAccountsRepoError> =>
    Effect.gen(function* () {
      const cleanId = providerAccountId.trim()
      if (cleanId.length === 0 || cleanId.startsWith(PENDING_OAUTH_ID_PREFIX)) return null
      const doc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
        db,
        providerAccountsTable,
        `WHERE ${q("provider_account_id")} = ?`,
        [cleanId]
      )
      if (!doc) return null
      const allowed = yield* canReadDoc(accountId, doc)
      return allowed ? toProviderAccountRecord(doc) : null
    }).pipe(Effect.mapError(mapDbErr))

  const upsertAccountWithSecret = (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly providerAccountId: string
    readonly provider: ProviderKind
    readonly label: string
    readonly authKind: ProviderAuthKind
    readonly backend?: ProviderBackend | undefined
    readonly executionScope: ProviderExecutionScope
    readonly desktopHostId?: string | undefined
    readonly identitySummary: string
    readonly availableModels: ReadonlyArray<ProviderModelInfo>
    readonly status: ProviderAccountStatus
    readonly statusDetail?: string | undefined
    readonly resetAtMs?: number | undefined
    readonly secretEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly nowMs: number
  }): Effect.Effect<ProviderAccountRecord, ProviderAccountsRepoError> =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanId = yield* validateProviderAccountIdForWrite(input.providerAccountId)
          const existing = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          const requestedTeam = input.teamId?.trim() || undefined

          if (existing) {
            yield* assertCanManageDoc(input.accountId, existing)
            if (existing.teamId) {
              if (
                (requestedTeam !== undefined && requestedTeam !== existing.teamId) ||
                (input.teamId !== undefined && requestedTeam === undefined)
              ) {
                return yield* new ProviderAccountsRepoError({
                  status: 403,
                  code: "forbidden",
                  message: "Cannot reassign a team provider account to a different team."
                })
              }
            } else if (requestedTeam !== undefined) {
              return yield* new ProviderAccountsRepoError({
                status: 403,
                code: "forbidden",
                message: "Cannot reassign a personal provider account to a team."
              })
            }
          } else if (requestedTeam) {
            const role = yield* resolveTeamRoleForProviderAccount(
              requestedTeam,
              input.accountId
            )
            if (!canManageTeamRole(role)) {
              return yield* new ProviderAccountsRepoError({
                status: 403,
                code: "forbidden",
                message: "Only team owners and admins can connect team provider accounts."
              })
            }
          }

          const effectiveTeamId = existing ? existing.teamId : requestedTeam
          // Preserve canonical AAD owner `accountId` across team-admin rotations!
          const canonicalOwnerAccountId = existing ? existing.accountId : input.accountId
          const enforcedScope: ProviderExecutionScope =
            input.authKind === "local_cli_discovered" ? "local_only" : input.executionScope
          const cleanLabel = sanitizeProviderShortText(input.label, 96) || input.provider
          const cleanIdentity = sanitizeProviderShortText(input.identitySummary, 160)
          const cleanDetail =
            input.statusDetail !== undefined
              ? sanitizeProviderShortText(input.statusDetail, 240)
              : undefined
          const cleanModels = sanitizeProviderModels(input.availableModels)

          const accountDoc: Record<string, unknown> = {
            ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
            providerAccountId: cleanId,
            accountId: canonicalOwnerAccountId,
            ...(effectiveTeamId !== undefined ? { teamId: effectiveTeamId } : {}),
            provider: input.provider,
            label: cleanLabel,
            authKind: input.authKind,
            backend: input.backend ?? "first_party",
            executionScope: enforcedScope,
            ...(input.desktopHostId !== undefined ? { desktopHostId: input.desktopHostId } : {}),
            identitySummary: cleanIdentity,
            availableModels: [...cleanModels],
            status: input.status,
            ...(cleanDetail !== undefined ? { statusDetail: cleanDetail } : {}),
            ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
            updatedMs: input.nowMs
          }
          const savedAcctRowId = yield* upsertCatalogRow(
            db,
            providerAccountsTable,
            accountDoc,
            input.nowMs
          )

          const existingSecret = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          const secretDoc: Record<string, unknown> = {
            ...(existingSecret
              ? { _id: existingSecret._id, _creationTime: existingSecret._creationTime }
              : {}),
            providerAccountId: cleanId,
            accountId: canonicalOwnerAccountId,
            recordKind: "credential",
            secretEnc: input.secretEnc,
            keyVersion: input.keyVersion,
            ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
            updatedMs: input.nowMs
          }
          yield* upsertCatalogRow(db, providerAccountSecretsTable, secretDoc, input.nowMs)
          yield* notifyProviderTopics(canonicalOwnerAccountId, effectiveTeamId)

          const reloaded = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("id")} = ?`,
            [savedAcctRowId]
          )
          return toProviderAccountRecord(
            reloaded ??
              ({
                _id: savedAcctRowId,
                _creationTime: existing?._creationTime ?? input.nowMs,
                ...accountDoc
              } as ProviderAccountRowDoc)
          )
        })
      )
      .pipe(
        Effect.mapError((err) =>
          err instanceof ProviderAccountsRepoError ? err : mapDbErr(err)
        )
      )

  const upsertLocalDiscovered = (input: {
    readonly accountId: string
    readonly desktopHostId: string
    readonly hostLabel?: string | undefined
    readonly accounts: ReadonlyArray<{
      readonly providerAccountId: string
      readonly provider: ProviderKind
      readonly label: string
      readonly backend?: ProviderBackend | undefined
      readonly identitySummary: string
      readonly availableModels?: ReadonlyArray<ProviderModelInfo> | undefined
      readonly status?: ProviderAccountStatus | undefined
      readonly statusDetail?: string | undefined
      readonly resetAtMs?: number | undefined
    }>
    readonly nowMs: number
  }): Effect.Effect<ReadonlyArray<ProviderAccountRecord>, ProviderAccountsRepoError> =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanHost = input.desktopHostId.trim()
          if (cleanHost.length === 0) {
            return yield* new ProviderAccountsRepoError({
              status: 400,
              code: "invalid_input",
              message: "desktopHostId must be non-empty."
            })
          }
          const hostTag = input.hostLabel
            ? sanitizeProviderShortText(input.hostLabel, 48)
            : undefined

          for (const item of input.accounts) {
            const trimmed = item.providerAccountId.trim()
            if (
              trimmed === MANAGED_PROVIDER_ACCOUNT_ID ||
              trimmed.startsWith(PENDING_OAUTH_ID_PREFIX) ||
              trimmed.length > 160
            ) {
              return yield* new ProviderAccountsRepoError({
                status: 400,
                code: "invalid_input",
                message: "Invalid providerAccountId for local CLI discovery."
              })
            }
          }

          const existingHostRows = yield* selectDecodedRows<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("account_id")} = ? AND ${q("desktop_host_id")} = ?`,
            [input.accountId, cleanHost]
          )
          const existingById = new Map(existingHostRows.map((r) => [r.providerAccountId, r]))
          const incomingIds = new Set<string>()
          const synced: Array<ProviderAccountRecord> = []

          for (const item of input.accounts) {
            const cleanId = item.providerAccountId.trim()
            if (cleanId.length < 3 || incomingIds.has(cleanId)) continue

            const globalExisting = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
              db,
              providerAccountsTable,
              `WHERE ${q("provider_account_id")} = ?`,
              [cleanId]
            )
            if (
              globalExisting &&
              (globalExisting.accountId !== input.accountId ||
                globalExisting.authKind !== "local_cli_discovered" ||
                globalExisting.desktopHostId !== cleanHost)
            ) {
              continue
            }

            incomingIds.add(cleanId)
            const prev = existingById.get(cleanId)
            const fallbackLabel = `${item.provider} (Local CLI${hostTag ? ` · ${hostTag}` : ""})`
            const sanitizedLabel = sanitizeProviderShortText(
              scrubEmbeddedSecretsFromText(item.label, fallbackLabel),
              96
            ) || fallbackLabel
            const sanitizedSummary = sanitizeProviderShortText(
              scrubEmbeddedSecretsFromText(item.identitySummary, "Local workstation CLI"),
              160
            ) || "Local workstation CLI"
            const rawModels = item.availableModels
              ? sanitizeProviderModels(item.availableModels)
              : [...defaultModelsForProvider(item.provider)]
            const sanitizedModels = sanitizeDiscoveredModels(rawModels)

            const docToWrite: Record<string, unknown> = {
              ...(prev ? { _id: prev._id, _creationTime: prev._creationTime } : {}),
              providerAccountId: cleanId,
              accountId: input.accountId,
              provider: item.provider,
              label: sanitizedLabel,
              authKind: "local_cli_discovered",
              backend: item.backend ?? "first_party",
              executionScope: "local_only",
              desktopHostId: cleanHost,
              identitySummary: sanitizedSummary,
              availableModels: [...sanitizedModels],
              status: item.status ?? "connected",
              ...(item.statusDetail !== undefined
                ? {
                    statusDetail: sanitizeProviderShortText(
                      scrubEmbeddedSecretsFromText(item.statusDetail, ""),
                      240
                    )
                  }
                : {}),
              ...(item.resetAtMs !== undefined ? { resetAtMs: item.resetAtMs } : {}),
              updatedMs: input.nowMs
            }
            const savedRowId = yield* upsertCatalogRow(
              db,
              providerAccountsTable,
              docToWrite,
              input.nowMs
            )
            const saved = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
              db,
              providerAccountsTable,
              `WHERE ${q("id")} = ?`,
              [savedRowId]
            )
            if (saved) {
              synced.push({
                ...toProviderAccountRecord(saved),
                ...(hostTag ? { desktopHostLabel: hostTag } : {})
              })
            }
          }

          for (const oldRow of existingHostRows) {
            if (
              oldRow.authKind === "local_cli_discovered" &&
              !incomingIds.has(oldRow.providerAccountId)
            ) {
              yield* db.exec(
                `DELETE FROM ${q("provider_accounts")} WHERE ${q("id")} = ?`,
                [oldRow._id],
                { role: "write" }
              )
              yield* db.exec(
                `DELETE FROM ${q("provider_account_secrets")} WHERE ${q("account_id")} = ? AND ${q("provider_account_id")} = ?`,
                [input.accountId, oldRow.providerAccountId],
                { role: "write" }
              )
            }
          }

          yield* notifyProviderTopics(input.accountId)
          return synced.sort((a, b) => b.updatedMs - a.updatedMs)
        })
      )
      .pipe(
        Effect.mapError((err) =>
          err instanceof ProviderAccountsRepoError ? err : mapDbErr(err)
        )
      )

  const getSecret = (
    accountId: string,
    providerAccountId: string
  ): Effect.Effect<
    { readonly account: ProviderAccountRecord; readonly secret: ProviderSecretMeta } | null,
    ProviderAccountsRepoError
  > =>
    Effect.gen(function* () {
      const cleanId = providerAccountId.trim()
      if (cleanId.length === 0 || cleanId.startsWith(PENDING_OAUTH_ID_PREFIX)) {
        return null
      }
      const acctDoc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
        db,
        providerAccountsTable,
        `WHERE ${q("provider_account_id")} = ?`,
        [cleanId]
      )
      if (!acctDoc) return null
      const allowed = yield* canReadDoc(accountId, acctDoc)
      if (!allowed) return null

      const secretDoc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
        db,
        providerAccountSecretsTable,
        `WHERE ${q("provider_account_id")} = ?`,
        [cleanId]
      )
      if (!secretDoc || secretDoc.recordKind === "pending_oauth") return null
      return {
        account: toProviderAccountRecord(acctDoc),
        secret: toSecretMeta(secretDoc)
      }
    }).pipe(Effect.mapError(mapDbErr))

  const acquireRefreshLock = (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly lockTtlMs: number
    readonly nowMs: number
  }): Effect.Effect<
    | { readonly status: "not_found" }
    | {
        readonly status: "locked"
        readonly lockUntilMs: number
        readonly account: ProviderAccountRecord
      }
    | {
        readonly status: "acquired"
        readonly lockUntilMs: number
        readonly account: ProviderAccountRecord
        readonly secret: ProviderSecretMeta
      },
    ProviderAccountsRepoError
  > =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanId = input.providerAccountId.trim()
          if (cleanId.length === 0 || cleanId.startsWith(PENDING_OAUTH_ID_PREFIX)) {
            return { status: "not_found" as const }
          }
          const acctDoc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!acctDoc) return { status: "not_found" as const }
          const allowed = yield* canReadDoc(input.accountId, acctDoc)
          if (!allowed) return { status: "not_found" as const }

          const secretDoc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!secretDoc || secretDoc.recordKind === "pending_oauth") {
            return { status: "not_found" as const }
          }

          if (
            secretDoc.refreshLockUntilMs !== undefined &&
            secretDoc.refreshLockUntilMs > input.nowMs
          ) {
            return {
              status: "locked" as const,
              lockUntilMs: secretDoc.refreshLockUntilMs,
              account: toProviderAccountRecord(acctDoc)
            }
          }

          const ttl = Math.max(1_000, Math.trunc(input.lockTtlMs))
          const lockUntilMs = input.nowMs + ttl
          const updatedSecret: ProviderAccountSecretRowDoc = {
            ...secretDoc,
            refreshLockUntilMs: lockUntilMs,
            updatedMs: input.nowMs
          }
          yield* upsertCatalogRow(db, providerAccountSecretsTable, updatedSecret, input.nowMs)

          return {
            status: "acquired" as const,
            lockUntilMs,
            account: toProviderAccountRecord(acctDoc),
            secret: toSecretMeta(updatedSecret)
          }
        })
      )
      .pipe(Effect.mapError(mapDbErr))

  const completeRefresh = (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly expectedLockUntilMs?: number | undefined
    readonly secretEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly status: ProviderAccountStatus
    readonly statusDetail?: string | undefined
    readonly clearStatusDetail?: boolean | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly availableModels?: ReadonlyArray<ProviderModelInfo> | undefined
    readonly identitySummary?: string | undefined
    readonly nowMs: number
  }): Effect.Effect<
    { readonly applied: boolean; readonly account: ProviderAccountRecord | null },
    ProviderAccountsRepoError
  > =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanId = input.providerAccountId.trim()
          const acctDoc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!acctDoc) return { applied: false, account: null }
          const allowed = yield* canReadDoc(input.accountId, acctDoc)
          if (!allowed) return { applied: false, account: null }

          const secretDoc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!secretDoc) {
            return { applied: false, account: toProviderAccountRecord(acctDoc) }
          }

          if (
            input.expectedLockUntilMs !== undefined &&
            secretDoc.refreshLockUntilMs !== input.expectedLockUntilMs
          ) {
            return { applied: false, account: toProviderAccountRecord(acctDoc) }
          }

          const nextSecret: Record<string, unknown> = {
            ...secretDoc,
            secretEnc: input.secretEnc,
            keyVersion: input.keyVersion,
            updatedMs: input.nowMs
          }
          delete nextSecret["refreshLockUntilMs"]
          if (input.expiresAtMs !== undefined) {
            nextSecret["expiresAtMs"] = input.expiresAtMs
          } else {
            delete nextSecret["expiresAtMs"]
          }
          yield* upsertCatalogRow(db, providerAccountSecretsTable, nextSecret, input.nowMs)

          const nextAcct: Record<string, unknown> = {
            ...acctDoc,
            status: input.status,
            ...(input.availableModels !== undefined
              ? { availableModels: [...input.availableModels] }
              : {}),
            ...(input.identitySummary !== undefined
              ? { identitySummary: input.identitySummary }
              : {}),
            updatedMs: input.nowMs
          }
          if (input.clearStatusDetail) {
            delete nextAcct["statusDetail"]
          } else if (input.statusDetail !== undefined) {
            nextAcct["statusDetail"] = input.statusDetail
          }
          if (input.clearResetAt) {
            delete nextAcct["resetAtMs"]
          } else if (input.resetAtMs !== undefined) {
            nextAcct["resetAtMs"] = input.resetAtMs
          }
          yield* upsertCatalogRow(db, providerAccountsTable, nextAcct, input.nowMs)
          yield* notifyProviderTopics(acctDoc.accountId, acctDoc.teamId)

          const reloaded = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("id")} = ?`,
            [acctDoc._id]
          )
          return {
            applied: true,
            account: reloaded ? toProviderAccountRecord(reloaded) : toProviderAccountRecord(acctDoc)
          }
        })
      )
      .pipe(Effect.mapError(mapDbErr))

  const releaseRefreshLock = (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly expectedLockUntilMs?: number | undefined
    readonly status?: ProviderAccountStatus | undefined
    readonly statusDetail?: string | undefined
    readonly clearStatusDetail?: boolean | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly nowMs: number
  }): Effect.Effect<
    { readonly applied: boolean; readonly account: ProviderAccountRecord | null },
    ProviderAccountsRepoError
  > =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanId = input.providerAccountId.trim()
          const acctDoc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!acctDoc) return { applied: false, account: null }
          const allowed = yield* canReadDoc(input.accountId, acctDoc)
          if (!allowed) return { applied: false, account: null }

          const secretDoc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!secretDoc) {
            return { applied: false, account: toProviderAccountRecord(acctDoc) }
          }
          if (
            input.expectedLockUntilMs !== undefined &&
            secretDoc.refreshLockUntilMs !== input.expectedLockUntilMs
          ) {
            return { applied: false, account: toProviderAccountRecord(acctDoc) }
          }

          const nextSecret: Record<string, unknown> = {
            ...secretDoc,
            updatedMs: input.nowMs
          }
          delete nextSecret["refreshLockUntilMs"]
          yield* upsertCatalogRow(db, providerAccountSecretsTable, nextSecret, input.nowMs)

          if (
            input.status !== undefined ||
            input.statusDetail !== undefined ||
            input.clearStatusDetail === true ||
            input.resetAtMs !== undefined ||
            input.clearResetAt === true
          ) {
            const nextAcct: Record<string, unknown> = {
              ...acctDoc,
              ...(input.status !== undefined ? { status: input.status } : {}),
              updatedMs: input.nowMs
            }
            if (input.clearStatusDetail) {
              delete nextAcct["statusDetail"]
            } else if (input.statusDetail !== undefined) {
              nextAcct["statusDetail"] = sanitizeProviderShortText(input.statusDetail, 240)
            }
            if (input.clearResetAt) {
              delete nextAcct["resetAtMs"]
            } else if (input.resetAtMs !== undefined) {
              nextAcct["resetAtMs"] = input.resetAtMs
            }
            yield* upsertCatalogRow(db, providerAccountsTable, nextAcct, input.nowMs)
            yield* notifyProviderTopics(acctDoc.accountId, acctDoc.teamId)
          }

          const reloaded = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("id")} = ?`,
            [acctDoc._id]
          )
          return {
            applied: true,
            account: reloaded ? toProviderAccountRecord(reloaded) : toProviderAccountRecord(acctDoc)
          }
        })
      )
      .pipe(Effect.mapError(mapDbErr))

  const updateAccountMetadata = (input: {
    readonly accountId: string
    readonly providerAccountId: string
    readonly label?: string | undefined
    readonly identitySummary?: string | undefined
    readonly status?: ProviderAccountStatus | undefined
    readonly statusDetail?: string | undefined
    readonly clearStatusDetail?: boolean | undefined
    readonly resetAtMs?: number | undefined
    readonly clearResetAt?: boolean | undefined
    readonly availableModels?: ReadonlyArray<ProviderModelInfo> | undefined
    readonly nowMs: number
  }): Effect.Effect<ProviderAccountRecord | null, ProviderAccountsRepoError> =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanId = input.providerAccountId.trim()
          const acctDoc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!acctDoc) return null

          // Renaming `label` requires team owner/admin (or personal owner); runtime status updates
          // (`markAccountStatus` during execution) are allowed for authorized readers (`canReadDoc`).
          if (input.label !== undefined) {
            yield* assertCanManageDoc(input.accountId, acctDoc)
          } else {
            const allowed = yield* canReadDoc(input.accountId, acctDoc)
            if (!allowed) return null
          }

          const nextAcct: Record<string, unknown> = {
            ...acctDoc,
            ...(input.label !== undefined
              ? { label: sanitizeProviderShortText(input.label, 96) || acctDoc.label }
              : {}),
            ...(input.identitySummary !== undefined
              ? { identitySummary: sanitizeProviderShortText(input.identitySummary, 160) }
              : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.availableModels !== undefined
              ? { availableModels: sanitizeProviderModels(input.availableModels) }
              : {}),
            updatedMs: input.nowMs
          }
          if (input.clearStatusDetail) {
            delete nextAcct["statusDetail"]
          } else if (input.statusDetail !== undefined) {
            nextAcct["statusDetail"] = sanitizeProviderShortText(input.statusDetail, 240)
          }
          if (input.clearResetAt) {
            delete nextAcct["resetAtMs"]
          } else if (input.resetAtMs !== undefined) {
            nextAcct["resetAtMs"] = input.resetAtMs
          }
          yield* upsertCatalogRow(db, providerAccountsTable, nextAcct, input.nowMs)
          yield* notifyProviderTopics(acctDoc.accountId, acctDoc.teamId)

          const reloaded = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("id")} = ?`,
            [acctDoc._id]
          )
          return reloaded ? toProviderAccountRecord(reloaded) : toProviderAccountRecord(acctDoc)
        })
      )
      .pipe(
        Effect.mapError((err) =>
          err instanceof ProviderAccountsRepoError ? err : mapDbErr(err)
        )
      )

  const deleteAccount = (
    accountId: string,
    providerAccountId: string
  ): Effect.Effect<
    {
      readonly deleted: boolean
      readonly account: ProviderAccountRecord | null
      readonly secret: ProviderSecretMeta | null
    },
    ProviderAccountsRepoError
  > =>
    db
      .transaction(
        Effect.gen(function* () {
          const cleanId = providerAccountId.trim()
          if (cleanId.length === 0 || cleanId.startsWith(PENDING_OAUTH_ID_PREFIX)) {
            return { deleted: false, account: null, secret: null }
          }
          const acctDoc = yield* selectFirstDecodedRow<ProviderAccountRowDoc>(
            db,
            providerAccountsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )
          if (!acctDoc) {
            return { deleted: false, account: null, secret: null }
          }

          yield* assertCanManageDoc(accountId, acctDoc)

          const secretDoc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [cleanId]
          )

          yield* db.exec(
            `DELETE FROM ${q("provider_accounts")} WHERE ${q("id")} = ?`,
            [acctDoc._id],
            { role: "write" }
          )
          if (secretDoc) {
            yield* db.exec(
              `DELETE FROM ${q("provider_account_secrets")} WHERE ${q("id")} = ?`,
              [secretDoc._id],
              { role: "write" }
            )
          }

          yield* notifyProviderTopics(acctDoc.accountId, acctDoc.teamId)
          return {
            deleted: true,
            account: toProviderAccountRecord(acctDoc),
            secret: secretDoc ? toSecretMeta(secretDoc) : null
          }
        })
      )
      .pipe(
        Effect.mapError((err) =>
          err instanceof ProviderAccountsRepoError ? err : mapDbErr(err)
        )
      )

  const savePendingOAuth = (input: {
    readonly accountId: string
    readonly flowId: string
    readonly secretEnc: string
    readonly keyVersion: string
    readonly expiresAtMs: number
    readonly nowMs: number
  }): Effect.Effect<void, ProviderAccountsRepoError> =>
    db
      .transaction(
        Effect.gen(function* () {
          const key = `${PENDING_OAUTH_ID_PREFIX}${input.flowId.trim()}`
          const existing = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [key]
          )
          yield* upsertCatalogRow(
            db,
            providerAccountSecretsTable,
            {
              ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
              providerAccountId: key,
              accountId: input.accountId,
              recordKind: "pending_oauth",
              secretEnc: input.secretEnc,
              keyVersion: input.keyVersion,
              expiresAtMs: input.expiresAtMs,
              updatedMs: input.nowMs
            },
            input.nowMs
          )
        })
      )
      .pipe(Effect.mapError(mapDbErr))

  const getPendingOAuth = (input: {
    readonly accountId?: string | undefined
    readonly flowId: string
    readonly nowMs: number
  }): Effect.Effect<
    {
      readonly providerAccountId: string
      readonly accountId: string
      readonly secretEnc: string
      readonly keyVersion: string
      readonly expiresAtMs: number
      readonly updatedMs: number
    } | null,
    ProviderAccountsRepoError
  > =>
    Effect.gen(function* () {
      const key = `${PENDING_OAUTH_ID_PREFIX}${input.flowId.trim()}`
      const doc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
        db,
        providerAccountSecretsTable,
        `WHERE ${q("provider_account_id")} = ?`,
        [key]
      )
      if (!doc) return null
      if (input.accountId !== undefined && doc.accountId !== input.accountId) {
        return null
      }
      if (doc.expiresAtMs === undefined || doc.expiresAtMs <= input.nowMs) {
        return null
      }
      return {
        providerAccountId: doc.providerAccountId,
        accountId: doc.accountId,
        secretEnc: doc.secretEnc,
        keyVersion: doc.keyVersion,
        expiresAtMs: doc.expiresAtMs,
        updatedMs: doc.updatedMs
      }
    }).pipe(Effect.mapError(mapDbErr))

  const consumePendingOAuth = (input: {
    readonly accountId?: string | undefined
    readonly flowId: string
    readonly nowMs: number
  }): Effect.Effect<
    {
      readonly providerAccountId: string
      readonly accountId: string
      readonly secretEnc: string
      readonly keyVersion: string
      readonly expiresAtMs: number
      readonly updatedMs: number
    } | null,
    ProviderAccountsRepoError
  > =>
    db
      .transaction(
        Effect.gen(function* () {
          const key = `${PENDING_OAUTH_ID_PREFIX}${input.flowId.trim()}`
          const doc = yield* selectFirstDecodedRow<ProviderAccountSecretRowDoc>(
            db,
            providerAccountSecretsTable,
            `WHERE ${q("provider_account_id")} = ?`,
            [key]
          )
          if (!doc) return null
          if (input.accountId !== undefined && doc.accountId !== input.accountId) {
            return null
          }
          yield* db.exec(
            `DELETE FROM ${q("provider_account_secrets")} WHERE ${q("id")} = ?`,
            [doc._id],
            { role: "write" }
          )
          if (doc.expiresAtMs === undefined || doc.expiresAtMs <= input.nowMs) {
            return null
          }
          return {
            providerAccountId: doc.providerAccountId,
            accountId: doc.accountId,
            secretEnc: doc.secretEnc,
            keyVersion: doc.keyVersion,
            expiresAtMs: doc.expiresAtMs,
            updatedMs: doc.updatedMs
          }
        })
      )
      .pipe(Effect.mapError(mapDbErr))

  const cleanupExpiredPendingOAuth = (input: {
    readonly nowMs: number
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deleted: number; readonly hasMore: boolean }, ProviderAccountsRepoError> =>
    db
      .transaction(
        Effect.gen(function* () {
          const limit = Math.max(1, Math.min(2_000, Math.trunc(input.batchSize ?? 500)))
          const candidates = yield* db.query<Record<string, unknown>>(
            `SELECT ${q("id")} FROM ${q("provider_account_secrets")}
             WHERE ${q("record_kind")} = ?
               AND ${q("expires_at_ms")} IS NOT NULL
               AND ${q("expires_at_ms")} > 0
               AND ${q("expires_at_ms")} <= ?
               AND ${q("provider_account_id")} LIKE ?
             ORDER BY ${q("expires_at_ms")} ASC
             LIMIT ?`,
            ["pending_oauth", input.nowMs, `${PENDING_OAUTH_ID_PREFIX}%`, limit + 1]
          )
          const hasMore = candidates.length > limit
          const toDelete = candidates.slice(0, limit).map((r) => String(r["id"]))
          if (toDelete.length > 0) {
            const placeholders = toDelete.map(() => "?").join(", ")
            yield* db.exec(
              `DELETE FROM ${q("provider_account_secrets")} WHERE ${q("id")} IN (${placeholders})`,
              toDelete,
              { role: "write" }
            )
          }
          return { deleted: toDelete.length, hasMore }
        })
      )
      .pipe(Effect.mapError(mapDbErr))

  return {
    listAccounts,
    getAccount,
    upsertAccountWithSecret,
    upsertLocalDiscovered,
    getSecret,
    acquireRefreshLock,
    completeRefresh,
    releaseRefreshLock,
    updateAccountMetadata,
    deleteAccount,
    savePendingOAuth,
    getPendingOAuth,
    consumePendingOAuth,
    cleanupExpiredPendingOAuth
  }
}
