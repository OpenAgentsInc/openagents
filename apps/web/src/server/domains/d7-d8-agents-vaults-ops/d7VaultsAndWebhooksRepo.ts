/**
 * Domain D7 Effuse SQL Repositories — Part 3:
 *   - `github_status` + `github_tokens` (`makeGitHubVaultRepo`)
 *   - `mcp_credentials` (`makeMcpCredentialsRepo`)
 *   - `browser_sessions` (`makeBrowserSessionsRepo`)
 *   - `webhook_deliveries` + `pr_fix_iterations` (`makeWebhookStateRepo`)
 */
import type { DbError } from "@openagentsinc/server-core/server"
import type {
  BrowserHostKind,
  BrowserSessionStatus,
  BrowserStorageMode
} from "@openagentsinc/shared/browser-policy.ts"
import { Effect } from "effect"
import {
  browserSessionsTable,
  githubStatusTable,
  githubTokensTable,
  mcpCredentialsTable,
  prFixIterationsTable,
  webhookDeliveriesTable
} from "../../db/catalogDomainsPart3.ts"
import {
  type EffuseDomainDeps,
  notifyTopicsAfterCommit,
  selectDecodedRows,
  selectFirstDecodedRow,
  upsertCatalogRow
} from "./dbRuntime.ts"

// ---------------------------------------------------------------------------
// 1. `github_status` + `github_tokens`
// ---------------------------------------------------------------------------

export interface GitHubStatusRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly connected: boolean
  readonly login?: string | undefined
  readonly scopes: ReadonlyArray<string>
  readonly needsReauth: boolean
  readonly updatedMs: number
}

export interface GitHubTokenRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly tokenEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly updatedMs: number
}

export const makeGitHubVaultRepo = (deps: EffuseDomainDeps) => {
  const { db, liveQueryInvalidator } = deps
  const q = db.quoteIdent

  const getStatus = (
    accountId: string
  ): Effect.Effect<
    {
      readonly connected: boolean
      readonly login: string
      readonly scopes: ReadonlyArray<string>
      readonly needsReauth: boolean
      readonly updatedMs: number
    },
    DbError
  > =>
    selectFirstDecodedRow<GitHubStatusRowDoc>(
      db,
      githubStatusTable,
      `WHERE ${q("account_id")} = ? ORDER BY ${q("updated_ms")} DESC`,
      [accountId]
    ).pipe(
      Effect.map((doc) =>
        doc
          ? {
              connected: Boolean(doc.connected),
              login: doc.login ?? "",
              scopes: [...doc.scopes],
              needsReauth: Boolean(doc.needsReauth),
              updatedMs: doc.updatedMs
            }
          : {
              connected: false,
              login: "",
              scopes: [],
              needsReauth: false,
              updatedMs: 0
            }
      )
    )

  const getTokenAndStatus = (
    accountId: string
  ): Effect.Effect<
    {
      readonly tokenDoc: GitHubTokenRowDoc | null
      readonly statusDoc: GitHubStatusRowDoc | null
    },
    DbError
  > =>
    Effect.all({
      tokenDoc: selectFirstDecodedRow<GitHubTokenRowDoc>(
        db,
        githubTokensTable,
        `WHERE ${q("account_id")} = ? ORDER BY ${q("updated_ms")} DESC`,
        [accountId]
      ),
      statusDoc: selectFirstDecodedRow<GitHubStatusRowDoc>(
        db,
        githubStatusTable,
        `WHERE ${q("account_id")} = ? ORDER BY ${q("updated_ms")} DESC`,
        [accountId]
      )
    })

  const setConnection = (input: {
    readonly accountId: string
    readonly connected: boolean
    readonly login: string
    readonly scopes: ReadonlyArray<string>
    readonly needsReauth: boolean
    readonly tokenEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly nowMs: number
  }): Effect.Effect<void, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existingStatus = yield* selectFirstDecodedRow<GitHubStatusRowDoc>(
          db,
          githubStatusTable,
          `WHERE ${q("account_id")} = ?`,
          [input.accountId]
        )
        yield* upsertCatalogRow(
          db,
          githubStatusTable,
          {
            ...(existingStatus
              ? { _id: existingStatus._id, _creationTime: existingStatus._creationTime }
              : {}),
            accountId: input.accountId,
            connected: input.connected,
            ...(input.login.length > 0 ? { login: input.login } : {}),
            scopes: [...input.scopes],
            needsReauth: input.needsReauth,
            updatedMs: input.nowMs
          },
          input.nowMs
        )

        const existingToken = yield* selectFirstDecodedRow<GitHubTokenRowDoc>(
          db,
          githubTokensTable,
          `WHERE ${q("account_id")} = ?`,
          [input.accountId]
        )
        yield* upsertCatalogRow(
          db,
          githubTokensTable,
          {
            ...(existingToken
              ? { _id: existingToken._id, _creationTime: existingToken._creationTime }
              : {}),
            accountId: input.accountId,
            tokenEnc: input.tokenEnc,
            keyVersion: input.keyVersion,
            ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
            updatedMs: input.nowMs
          },
          input.nowMs
        )

        yield* notifyTopicsAfterCommit(db, liveQueryInvalidator, [
          `github:status:${input.accountId}`
        ])
      })
    )

  const disconnect = (accountId: string): Effect.Effect<boolean, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const tokRes = yield* db.exec(
          `DELETE FROM ${q("github_tokens")} WHERE ${q("account_id")} = ?`,
          [accountId],
          { role: "write" }
        )
        const stRes = yield* db.exec(
          `DELETE FROM ${q("github_status")} WHERE ${q("account_id")} = ?`,
          [accountId],
          { role: "write" }
        )
        const removed = tokRes.rowCount > 0 || stRes.rowCount > 0
        if (removed) {
          yield* notifyTopicsAfterCommit(db, liveQueryInvalidator, [`github:status:${accountId}`])
        }
        return removed
      })
    )

  return {
    getStatus,
    getTokenAndStatus,
    setConnection,
    disconnect
  }
}

// ---------------------------------------------------------------------------
// 2. `mcp_credentials` (SEP-2352 Encrypted MCP Vault)
// ---------------------------------------------------------------------------

export type McpCredentialKind =
  | "connector"
  | "oauth_token"
  | "client_registration"
  | "pkce_state"

export interface McpCredentialRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly lookupKey: string
  readonly kind: McpCredentialKind
  readonly accountId: string
  readonly projectId: string
  readonly connectorId: string
  readonly issuer: string
  readonly resourceUri: string
  readonly tokenEnc: string
  readonly keyVersion: string
  readonly expiresAtMs?: number | undefined
  readonly updatedMs: number
}

export const makeMcpCredentialsRepo = (deps: EffuseDomainDeps) => {
  const { db } = deps
  const q = db.quoteIdent

  const getByLookupKey = (
    lookupKey: string
  ): Effect.Effect<McpCredentialRowDoc | null, DbError> =>
    selectFirstDecodedRow<McpCredentialRowDoc>(
      db,
      mcpCredentialsTable,
      `WHERE ${q("lookup_key")} = ?`,
      [lookupKey]
    )

  const listByAccountProjectKind = (
    accountId: string,
    projectId: string,
    kind: McpCredentialKind
  ): Effect.Effect<ReadonlyArray<McpCredentialRowDoc>, DbError> =>
    selectDecodedRows<McpCredentialRowDoc>(
      db,
      mcpCredentialsTable,
      `WHERE ${q("account_id")} = ? AND ${q("project_id")} = ? AND ${q("kind")} = ? ORDER BY ${q("created_at_ms")} ASC`,
      [accountId, projectId, kind]
    )

  const listAll = (): Effect.Effect<ReadonlyArray<McpCredentialRowDoc>, DbError> =>
    selectDecodedRows<McpCredentialRowDoc>(
      db,
      mcpCredentialsTable,
      `ORDER BY ${q("created_at_ms")} ASC`
    )

  const upsert = (input: {
    readonly lookupKey: string
    readonly kind: McpCredentialKind
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly issuer: string
    readonly resourceUri: string
    readonly tokenEnc: string
    readonly keyVersion: string
    readonly expiresAtMs?: number | undefined
    readonly updatedMs: number
  }): Effect.Effect<void, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* getByLookupKey(input.lookupKey)
        const docToWrite: Record<string, unknown> = {
          ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
          lookupKey: input.lookupKey,
          kind: input.kind,
          accountId: input.accountId,
          projectId: input.projectId,
          connectorId: input.connectorId,
          issuer: input.issuer,
          resourceUri: input.resourceUri,
          tokenEnc: input.tokenEnc,
          keyVersion: input.keyVersion,
          updatedMs: input.updatedMs
        }
        if (input.expiresAtMs !== undefined && Number.isFinite(input.expiresAtMs)) {
          docToWrite["expiresAtMs"] = Math.round(input.expiresAtMs)
        }
        yield* upsertCatalogRow(db, mcpCredentialsTable, docToWrite, input.updatedMs)
      })
    )

  const deleteByLookupKey = (lookupKey: string): Effect.Effect<boolean, DbError> =>
    db
      .exec(`DELETE FROM ${q("mcp_credentials")} WHERE ${q("lookup_key")} = ?`, [lookupKey], {
        role: "write"
      })
      .pipe(Effect.map((r) => r.rowCount > 0))

  const consumePendingAuth = (
    lookupKey: string
  ): Effect.Effect<McpCredentialRowDoc | null, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const doc = yield* getByLookupKey(lookupKey)
        if (!doc || doc.kind !== "pkce_state") {
          return null
        }
        yield* db.exec(
          `DELETE FROM ${q("mcp_credentials")} WHERE ${q("id")} = ?`,
          [doc._id],
          { role: "write" }
        )
        return doc
      })
    )

  const deleteConnectorCascade = (input: {
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly connectorLookupKey: string
  }): Effect.Effect<{ readonly deleted: boolean; readonly purgedCount: number }, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const connectorDoc = yield* getByLookupKey(input.connectorLookupKey)
        if (!connectorDoc || connectorDoc.kind !== "connector") {
          return { deleted: false, purgedCount: 0 }
        }
        const delConn = yield* db.exec(
          `DELETE FROM ${q("mcp_credentials")} WHERE ${q("id")} = ?`,
          [connectorDoc._id],
          { role: "write" }
        )
        let purged = delConn.rowCount
        if (connectorDoc.resourceUri.length > 0) {
          const related = yield* db.exec(
            `DELETE FROM ${q("mcp_credentials")}
             WHERE ${q("account_id")} = ?
               AND ${q("project_id")} = ?
               AND ${q("resource_uri")} = ?
               AND (${q("kind")} = ? OR ${q("kind")} = ?)`,
            [
              input.accountId,
              input.projectId,
              connectorDoc.resourceUri,
              "oauth_token",
              "client_registration"
            ],
            { role: "write" }
          )
          purged += related.rowCount
        }
        return { deleted: true, purgedCount: purged }
      })
    )

  return {
    getByLookupKey,
    listByAccountProjectKind,
    listAll,
    upsert,
    deleteByLookupKey,
    consumePendingAuth,
    deleteConnectorCascade
  }
}

// ---------------------------------------------------------------------------
// 3. `browser_sessions` (Encrypted Browser Cookie/Storage State Vault)
// ---------------------------------------------------------------------------

export interface BrowserSessionRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly sessionId: string
  readonly accountId: string
  readonly origin: string
  readonly label: string
  readonly status: BrowserSessionStatus
  readonly storageMode: BrowserStorageMode
  readonly hostKind: BrowserHostKind
  readonly grantedOrigins: ReadonlyArray<string>
  readonly previewSessionId?: string | undefined
  readonly cookieCount: number
  readonly ciphertextEnc?: string | undefined
  readonly keyVersion?: string | undefined
  readonly lastUsedAtMs: number
  readonly createdAtMs: number
  readonly expiresAtMs?: number | undefined
  readonly updatedAtMs: number
}

export const makeBrowserSessionsRepo = (deps: EffuseDomainDeps) => {
  const { db } = deps
  const q = db.quoteIdent

  const listByAccount = (
    accountId: string
  ): Effect.Effect<ReadonlyArray<BrowserSessionRowDoc>, DbError> =>
    selectDecodedRows<BrowserSessionRowDoc>(
      db,
      browserSessionsTable,
      `WHERE ${q("account_id")} = ? ORDER BY ${q("last_used_at_ms")} DESC`,
      [accountId]
    )

  const getByAccountAndSessionId = (
    accountId: string,
    sessionId: string
  ): Effect.Effect<BrowserSessionRowDoc | null, DbError> =>
    selectFirstDecodedRow<BrowserSessionRowDoc>(
      db,
      browserSessionsTable,
      `WHERE ${q("account_id")} = ? AND ${q("session_id")} = ?`,
      [accountId, sessionId]
    )

  const findActiveByOrigin = (
    accountId: string,
    origin: string,
    nowMs: number
  ): Effect.Effect<BrowserSessionRowDoc | null, DbError> =>
    selectDecodedRows<BrowserSessionRowDoc>(
      db,
      browserSessionsTable,
      `WHERE ${q("account_id")} = ? AND ${q("origin")} = ? AND ${q("status")} = ? ORDER BY ${q("last_used_at_ms")} DESC`,
      [accountId, origin, "active"]
    ).pipe(
      Effect.map(
        (rows) =>
          rows.find((r) => r.expiresAtMs === undefined || r.expiresAtMs > nowMs) ?? null
      )
    )

  const upsertEncrypted = (input: {
    readonly sessionId: string
    readonly accountId: string
    readonly origin: string
    readonly label: string
    readonly status: BrowserSessionStatus
    readonly storageMode: BrowserStorageMode
    readonly hostKind: BrowserHostKind
    readonly grantedOrigins: ReadonlyArray<string>
    readonly previewSessionId?: string | undefined
    readonly cookieCount: number
    readonly ciphertextEnc?: string | undefined
    readonly keyVersion?: string | undefined
    readonly expiresAtMs?: number | undefined
    readonly nowMs: number
  }): Effect.Effect<BrowserSessionRowDoc, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* getByAccountAndSessionId(input.accountId, input.sessionId)
        const createdAtMs = existing ? existing.createdAtMs : input.nowMs
        const docToWrite: Record<string, unknown> = {
          ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
          sessionId: input.sessionId,
          accountId: input.accountId,
          origin: input.origin,
          label: input.label,
          status: input.status,
          storageMode: input.storageMode,
          hostKind: input.hostKind,
          grantedOrigins: [...input.grantedOrigins],
          ...(input.previewSessionId !== undefined
            ? { previewSessionId: input.previewSessionId }
            : {}),
          cookieCount: input.cookieCount,
          ...(input.ciphertextEnc !== undefined ? { ciphertextEnc: input.ciphertextEnc } : {}),
          ...(input.keyVersion !== undefined ? { keyVersion: input.keyVersion } : {}),
          lastUsedAtMs: input.nowMs,
          createdAtMs,
          ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
          updatedAtMs: input.nowMs
        }
        const rowId = yield* upsertCatalogRow(db, browserSessionsTable, docToWrite, input.nowMs)
        const saved = yield* selectFirstDecodedRow<BrowserSessionRowDoc>(
          db,
          browserSessionsTable,
          `WHERE ${q("id")} = ?`,
          [rowId]
        )
        return (saved ?? {
          _id: rowId,
          _creationTime: createdAtMs,
          ...docToWrite
        }) as BrowserSessionRowDoc
      })
    )

  const revoke = (
    accountId: string,
    sessionId: string,
    nowMs: number
  ): Effect.Effect<{ readonly revoked: boolean }, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* getByAccountAndSessionId(accountId, sessionId)
        if (!existing) return { revoked: false }
        const wipedDoc: Record<string, unknown> = {
          ...existing,
          status: "revoked",
          cookieCount: 0,
          updatedAtMs: nowMs
        }
        delete wipedDoc["ciphertextEnc"]
        delete wipedDoc["keyVersion"]
        yield* upsertCatalogRow(db, browserSessionsTable, wipedDoc, nowMs)
        return { revoked: true }
      })
    )

  const touchLastUsed = (
    accountId: string,
    sessionId: string,
    nowMs: number
  ): Effect.Effect<void, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* getByAccountAndSessionId(accountId, sessionId)
        if (!existing || existing.status !== "active") return
        yield* upsertCatalogRow(
          db,
          browserSessionsTable,
          { ...existing, lastUsedAtMs: nowMs, updatedAtMs: nowMs },
          nowMs
        )
      })
    )

  const wipeAllForAccount = (
    accountId: string
  ): Effect.Effect<{ readonly deletedCount: number }, DbError> =>
    db
      .exec(`DELETE FROM ${q("browser_sessions")} WHERE ${q("account_id")} = ?`, [accountId], {
        role: "write"
      })
      .pipe(Effect.map((r) => ({ deletedCount: r.rowCount })))

  return {
    listByAccount,
    getByAccountAndSessionId,
    findActiveByOrigin,
    upsertEncrypted,
    revoke,
    touchLastUsed,
    wipeAllForAccount
  }
}

// ---------------------------------------------------------------------------
// 4. `webhook_deliveries` + `pr_fix_iterations` (GitHub Webhook Idempotency & Breaker)
// ---------------------------------------------------------------------------

export interface WebhookDeliveryRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly deliveryId: string
  readonly eventName?: string | undefined
  readonly receivedMs: number
  readonly expiresAtMs: number
}

export interface PrFixIterationRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly repoSlug: string
  readonly prNumber: number
  readonly iterations: number
  readonly projectId?: string | undefined
  readonly lastReason?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export const makeWebhookStateRepo = (deps: EffuseDomainDeps) => {
  const { db } = deps
  const q = db.quoteIdent

  const claimDelivery = (input: {
    readonly deliveryId: string
    readonly eventName?: string | undefined
    readonly receivedMs: number
    readonly expiresAtMs: number
    readonly maxEntries?: number | undefined
  }): Effect.Effect<
    {
      readonly claimed: boolean
      readonly duplicate: boolean
      readonly deliveryId: string
      readonly receivedMs: number
      readonly expiresAtMs: number
    },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* selectFirstDecodedRow<WebhookDeliveryRowDoc>(
          db,
          webhookDeliveriesTable,
          `WHERE ${q("delivery_id")} = ?`,
          [input.deliveryId]
        )
        if (existing && existing.expiresAtMs > input.receivedMs) {
          return {
            claimed: false,
            duplicate: true,
            deliveryId: input.deliveryId,
            receivedMs: existing.receivedMs,
            expiresAtMs: existing.expiresAtMs
          }
        }

        if (existing) {
          yield* db.exec(
            `DELETE FROM ${q("webhook_deliveries")} WHERE ${q("delivery_id")} = ?`,
            [input.deliveryId],
            { role: "write" }
          )
        }

        yield* upsertCatalogRow(
          db,
          webhookDeliveriesTable,
          {
            deliveryId: input.deliveryId,
            ...(input.eventName !== undefined ? { eventName: input.eventName } : {}),
            receivedMs: input.receivedMs,
            expiresAtMs: input.expiresAtMs
          },
          input.receivedMs
        )

        if (input.maxEntries !== undefined && input.maxEntries > 0) {
          const allIds = yield* db.query<Record<string, unknown>>(
            `SELECT ${q("id")} FROM ${q("webhook_deliveries")} ORDER BY ${q("received_ms")} ASC, ${q("id")} ASC`
          )
          if (allIds.length > input.maxEntries) {
            const excess = allIds
              .slice(0, allIds.length - input.maxEntries)
              .map((r) => String(r["id"]))
            const ph = excess.map(() => "?").join(", ")
            yield* db.exec(
              `DELETE FROM ${q("webhook_deliveries")} WHERE ${q("id")} IN (${ph})`,
              excess,
              { role: "write" }
            )
          }
        }

        return {
          claimed: true,
          duplicate: false,
          deliveryId: input.deliveryId,
          receivedMs: input.receivedMs,
          expiresAtMs: input.expiresAtMs
        }
      })
    )

  const hasDelivery = (deliveryId: string, nowMs: number): Effect.Effect<boolean, DbError> =>
    selectFirstDecodedRow<WebhookDeliveryRowDoc>(
      db,
      webhookDeliveriesTable,
      `WHERE ${q("delivery_id")} = ?`,
      [deliveryId]
    ).pipe(Effect.map((doc) => doc !== null && doc.expiresAtMs > nowMs))

  const tryIncrementPrFixIteration = (input: {
    readonly normalizedSlug: string
    readonly prNumber: number
    readonly limit: number
    readonly projectId?: string | undefined
    readonly reason?: string | undefined
    readonly nowMs: number
    readonly maxEntries?: number | undefined
  }): Effect.Effect<
    {
      readonly allowed: boolean
      readonly currentIterations: number
      readonly nextIteration: number
      readonly limit: number
    },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* selectFirstDecodedRow<PrFixIterationRowDoc>(
          db,
          prFixIterationsTable,
          `WHERE ${q("repo_slug")} = ? AND ${q("pr_number")} = ?`,
          [input.normalizedSlug, input.prNumber]
        )
        const currentIterations = existing?.iterations ?? 0
        if (currentIterations >= input.limit) {
          return {
            allowed: false,
            currentIterations,
            nextIteration: currentIterations,
            limit: input.limit
          }
        }
        const nextIteration = currentIterations + 1
        yield* upsertCatalogRow(
          db,
          prFixIterationsTable,
          {
            ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
            repoSlug: input.normalizedSlug,
            prNumber: input.prNumber,
            iterations: nextIteration,
            ...(input.projectId !== undefined
              ? { projectId: input.projectId }
              : existing?.projectId !== undefined
                ? { projectId: existing.projectId }
                : {}),
            ...(input.reason !== undefined
              ? { lastReason: input.reason }
              : existing?.lastReason !== undefined
                ? { lastReason: existing.lastReason }
                : {}),
            createdMs: existing ? existing.createdMs : input.nowMs,
            updatedMs: input.nowMs
          },
          input.nowMs
        )

        if (input.maxEntries !== undefined && input.maxEntries > 0) {
          const allIds = yield* db.query<Record<string, unknown>>(
            `SELECT ${q("id")} FROM ${q("pr_fix_iterations")} ORDER BY ${q("updated_ms")} ASC, ${q("id")} ASC`
          )
          if (allIds.length > input.maxEntries) {
            const excess = allIds
              .slice(0, allIds.length - input.maxEntries)
              .map((r) => String(r["id"]))
            const ph = excess.map(() => "?").join(", ")
            yield* db.exec(
              `DELETE FROM ${q("pr_fix_iterations")} WHERE ${q("id")} IN (${ph})`,
              excess,
              { role: "write" }
            )
          }
        }

        return {
          allowed: true,
          currentIterations,
          nextIteration,
          limit: input.limit
        }
      })
    )

  const getPrFixIteration = (
    normalizedSlug: string,
    prNumber: number
  ): Effect.Effect<number, DbError> =>
    selectFirstDecodedRow<PrFixIterationRowDoc>(
      db,
      prFixIterationsTable,
      `WHERE ${q("repo_slug")} = ? AND ${q("pr_number")} = ?`,
      [normalizedSlug, prNumber]
    ).pipe(Effect.map((doc) => doc?.iterations ?? 0))

  const resetPrFixIteration = (
    normalizedSlug: string,
    prNumber: number
  ): Effect.Effect<boolean, DbError> =>
    db
      .exec(
        `DELETE FROM ${q("pr_fix_iterations")} WHERE ${q("repo_slug")} = ? AND ${q("pr_number")} = ?`,
        [normalizedSlug, prNumber],
        { role: "write" }
      )
      .pipe(Effect.map((r) => r.rowCount > 0))

  return {
    claimDelivery,
    hasDelivery,
    tryIncrementPrFixIteration,
    getPrFixIteration,
    resetPrFixIteration
  }
}
