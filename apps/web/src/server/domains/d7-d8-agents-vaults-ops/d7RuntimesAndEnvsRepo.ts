/**
 * Domain D7 Effuse SQL Repositories — Runtimes & Environments (`EC-M2d`, `#15134`):
 *   - `agent_runtimes` (`makeAgentRuntimesRepo`)
 *   - `environments` (`makeEnvironmentsRepo`)
 */
import type { DbError } from "@openagentsinc/server-core/server"
import type {
  AgentRuntimeCapabilities,
  AgentRuntimeHostScope,
  AgentRuntimeKind,
  AgentRuntimeRecord,
  AgentRuntimeStatus,
  AgentRuntimeTransportConfig
} from "@openagentsinc/shared/agent-runtimes.ts"
import { DEFAULT_ENV_ID, type EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import { Effect } from "effect"
import {
  agentRuntimesTable,
  environmentsTable,
  providerAccountSecretsTable
} from "../../db/catalogDomainsPart3.ts"
import {
  asBool,
  canManageTeamRole,
  type EffuseDomainDeps,
  getActiveTeamMemberRole,
  listAccountTeamIds,
  listTeamMemberAccountIds,
  notifyTopicsAfterCommit,
  selectDecodedRows,
  selectFirstDecodedRow,
  sqlBool,
  upsertCatalogRow
} from "./dbRuntime.ts"

// ---------------------------------------------------------------------------
// 1. `agent_runtimes` (ACP / Local / Remote Agent Runtime Registry)
// ---------------------------------------------------------------------------

export interface AgentRuntimeRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly runtimeId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly displayName: string
  readonly kind: AgentRuntimeKind
  readonly registryAgentId?: string | undefined
  readonly transportConfig: AgentRuntimeTransportConfig
  readonly hostScope: AgentRuntimeHostScope
  readonly desktopHostId?: string | undefined
  readonly capabilities: AgentRuntimeCapabilities
  readonly status: AgentRuntimeStatus
  readonly version?: string | undefined
  readonly managedPolicyLocked: boolean
  readonly providerAccountId?: string | undefined
  readonly lastCheckedAtMs?: number | undefined
  readonly lastError?: string | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export const toAgentRuntimeRecord = (doc: AgentRuntimeRowDoc): AgentRuntimeRecord => ({
  runtimeId: doc.runtimeId,
  accountId: doc.accountId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  displayName: doc.displayName,
  kind: doc.kind,
  ...(doc.registryAgentId !== undefined ? { registryAgentId: doc.registryAgentId } : {}),
  transportConfig: doc.transportConfig,
  hostScope: doc.hostScope,
  ...(doc.desktopHostId !== undefined ? { desktopHostId: doc.desktopHostId } : {}),
  capabilities: doc.capabilities,
  status: doc.status,
  ...(doc.version !== undefined ? { version: doc.version } : {}),
  managedPolicyLocked: Boolean(doc.managedPolicyLocked),
  ...(doc.providerAccountId !== undefined ? { providerAccountId: doc.providerAccountId } : {}),
  ...(doc.lastCheckedAtMs !== undefined ? { lastCheckedAtMs: doc.lastCheckedAtMs } : {}),
  ...(doc.lastError !== undefined ? { lastError: doc.lastError } : {}),
  createdAtMs: doc.createdAtMs,
  updatedAtMs: doc.updatedAtMs
})

export const makeAgentRuntimesRepo = (deps: EffuseDomainDeps) => {
  const { db, liveQueryInvalidator } = deps
  const q = db.quoteIdent

  const notifyRuntimeTopics = (accountId: string, teamId?: string | undefined) =>
    Effect.gen(function* () {
      const topics: Array<string> = [`runtimes:list:${accountId}`]
      if (teamId && teamId.trim().length > 0) {
        const cleanTeam = teamId.trim()
        topics.push(`runtimes:team:${cleanTeam}`)
        const members = yield* listTeamMemberAccountIds(db, cleanTeam).pipe(
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
        )
        for (const m of members) topics.push(`runtimes:list:${m}`)
      }
      yield* notifyTopicsAfterCommit(db, liveQueryInvalidator, topics)
    })

  const list = (
    accountId: string,
    options?: {
      readonly teamId?: string | undefined
      readonly desktopHostId?: string | undefined
    }
  ): Effect.Effect<ReadonlyArray<AgentRuntimeRecord>, DbError> =>
    Effect.gen(function* () {
      const cleanTeam = options?.teamId?.trim()
      let docs: ReadonlyArray<AgentRuntimeRowDoc>
      if (cleanTeam && cleanTeam.length > 0) {
        const role = yield* getActiveTeamMemberRole(db, cleanTeam, accountId)
        let teamDocs: ReadonlyArray<AgentRuntimeRowDoc> = []
        if (role) {
          teamDocs = yield* selectDecodedRows<AgentRuntimeRowDoc>(
            db,
            agentRuntimesTable,
            `WHERE ${q("team_id")} = ? ORDER BY ${q("updated_at_ms")} DESC`,
            [cleanTeam]
          )
        } else {
          teamDocs = yield* selectDecodedRows<AgentRuntimeRowDoc>(
            db,
            agentRuntimesTable,
            `WHERE ${q("account_id")} = ? AND ${q("team_id")} = ? ORDER BY ${q("updated_at_ms")} DESC`,
            [accountId, cleanTeam]
          )
        }
        docs = teamDocs
      } else {
        const personal = yield* selectDecodedRows<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("account_id")} = ? ORDER BY ${q("updated_at_ms")} DESC`,
          [accountId]
        )
        const teamIds = yield* listAccountTeamIds(db, accountId)
        if (teamIds.length === 0) {
          docs = personal
        } else {
          const placeholders = teamIds.map(() => "?").join(", ")
          const teamDocs = yield* selectDecodedRows<AgentRuntimeRowDoc>(
            db,
            agentRuntimesTable,
            `WHERE ${q("team_id")} IN (${placeholders}) ORDER BY ${q("updated_at_ms")} DESC`,
            teamIds
          )
          const byId = new Map<string, AgentRuntimeRowDoc>()
          for (const d of personal) byId.set(d.runtimeId, d)
          for (const d of teamDocs) {
            if (!byId.has(d.runtimeId)) byId.set(d.runtimeId, d)
          }
          docs = [...byId.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        }
      }

      const hostFilter = options?.desktopHostId?.trim()
      const filtered =
        hostFilter && hostFilter.length > 0
          ? docs.filter((d) => d.desktopHostId === hostFilter)
          : docs
      return filtered.map(toAgentRuntimeRecord)
    })

  const get = (
    accountId: string,
    runtimeId: string
  ): Effect.Effect<AgentRuntimeRecord | null, DbError> =>
    Effect.gen(function* () {
      const doc = yield* selectFirstDecodedRow<AgentRuntimeRowDoc>(
        db,
        agentRuntimesTable,
        `WHERE ${q("runtime_id")} = ?`,
        [runtimeId.trim()]
      )
      if (!doc) return null
      if (doc.accountId === accountId) {
        return toAgentRuntimeRecord(doc)
      }
      if (doc.teamId) {
        const role = yield* getActiveTeamMemberRole(db, doc.teamId, accountId)
        if (role) return toAgentRuntimeRecord(doc)
      }
      return null
    })

  const upsert = (
    accountId: string,
    record: AgentRuntimeRecord
  ): Effect.Effect<
    | { readonly ok: true; readonly record: AgentRuntimeRecord }
    | { readonly ok: false; readonly status: 403; readonly reason: string },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* selectFirstDecodedRow<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("runtime_id")} = ?`,
          [record.runtimeId]
        )
        const targetTeamId = record.teamId?.trim() || existing?.teamId

        if (existing) {
          if (existing.teamId) {
            if (existing.accountId !== accountId) {
              const role = yield* getActiveTeamMemberRole(db, existing.teamId, accountId)
              if (!canManageTeamRole(role)) {
                return {
                  ok: false as const,
                  status: 403 as const,
                  reason: "Only team owners and admins can modify team-scoped agent runtimes."
                }
              }
            }
            if (record.teamId !== undefined && record.teamId.trim() !== existing.teamId) {
              return {
                ok: false as const,
                status: 403 as const,
                reason: "Cannot transfer an existing team runtime to a different team."
              }
            }
          } else {
            if (existing.accountId !== accountId) {
              return {
                ok: false as const,
                status: 403 as const,
                reason: "You do not have permission to modify this agent runtime."
              }
            }
            if (targetTeamId) {
              return {
                ok: false as const,
                status: 403 as const,
                reason: "Cannot convert a personal agent runtime into a team runtime."
              }
            }
          }
        }

        const nextDoc: Record<string, unknown> = {
          ...(existing ? { _id: existing._id, _creationTime: existing._creationTime } : {}),
          runtimeId: record.runtimeId,
          accountId: existing ? existing.accountId : accountId,
          ...(targetTeamId ? { teamId: targetTeamId } : {}),
          displayName: record.displayName,
          kind: record.kind,
          ...(record.registryAgentId !== undefined
            ? { registryAgentId: record.registryAgentId }
            : {}),
          transportConfig: record.transportConfig,
          hostScope: record.hostScope,
          ...(record.desktopHostId !== undefined ? { desktopHostId: record.desktopHostId } : {}),
          capabilities: record.capabilities,
          status: record.status,
          ...(record.version !== undefined ? { version: record.version } : {}),
          managedPolicyLocked: record.managedPolicyLocked,
          ...(record.providerAccountId !== undefined
            ? { providerAccountId: record.providerAccountId }
            : {}),
          ...(record.lastCheckedAtMs !== undefined
            ? { lastCheckedAtMs: record.lastCheckedAtMs }
            : {}),
          ...(record.lastError !== undefined ? { lastError: record.lastError } : {}),
          createdAtMs: existing ? existing.createdAtMs : record.createdAtMs,
          updatedAtMs: record.updatedAtMs
        }
        yield* upsertCatalogRow(db, agentRuntimesTable, nextDoc, record.updatedAtMs)
        yield* notifyRuntimeTopics(accountId, targetTeamId)

        const saved = yield* selectFirstDecodedRow<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("runtime_id")} = ?`,
          [record.runtimeId]
        )
        return {
          ok: true as const,
          record: saved ? toAgentRuntimeRecord(saved) : record
        }
      })
    )

  const updateStatus = (
    accountId: string,
    input: {
      readonly runtimeId: string
      readonly status: AgentRuntimeStatus
      readonly version?: string | undefined
      readonly capabilities?: AgentRuntimeCapabilities | undefined
      readonly lastCheckedAtMs: number
      readonly lastError?: string | undefined
      readonly clearLastError?: boolean | undefined
      readonly nowMs: number
    }
  ): Effect.Effect<
    | { readonly status: "not_found" }
    | { readonly status: "forbidden"; readonly reason: string }
    | { readonly status: "ok"; readonly record: AgentRuntimeRecord },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* selectFirstDecodedRow<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("runtime_id")} = ?`,
          [input.runtimeId]
        )
        if (!existing) return { status: "not_found" as const }
        if (existing.accountId !== accountId) {
          if (existing.teamId) {
            const role = yield* getActiveTeamMemberRole(db, existing.teamId, accountId)
            if (!role) {
              return {
                status: "forbidden" as const,
                reason: "You do not have permission to update this agent runtime."
              }
            }
          } else {
            return {
              status: "forbidden" as const,
              reason: "You do not have permission to update this agent runtime."
            }
          }
        }

        const updated: Record<string, unknown> = {
          ...existing,
          status: input.status,
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.capabilities !== undefined ? { capabilities: input.capabilities } : {}),
          lastCheckedAtMs: input.lastCheckedAtMs,
          updatedAtMs: input.nowMs
        }
        if (input.clearLastError) {
          delete updated["lastError"]
        } else if (input.lastError !== undefined) {
          updated["lastError"] = input.lastError
        }
        yield* upsertCatalogRow(db, agentRuntimesTable, updated, input.nowMs)
        yield* notifyRuntimeTopics(accountId, existing.teamId)

        const reloaded = yield* selectFirstDecodedRow<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("runtime_id")} = ?`,
          [input.runtimeId]
        )
        return reloaded
          ? { status: "ok" as const, record: toAgentRuntimeRecord(reloaded) }
          : { status: "not_found" as const }
      })
    )

  const remove = (
    accountId: string,
    runtimeId: string
  ): Effect.Effect<
    | { readonly ok: true; readonly deleted: boolean }
    | {
        readonly ok: false
        readonly status: 403
        readonly code: "forbidden" | "policy_blocked"
        readonly reason: string
      },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const existing = yield* selectFirstDecodedRow<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("runtime_id")} = ?`,
          [runtimeId.trim()]
        )
        if (!existing) return { ok: true as const, deleted: false }
        if (existing.teamId) {
          if (existing.accountId !== accountId) {
            const role = yield* getActiveTeamMemberRole(db, existing.teamId, accountId)
            if (!canManageTeamRole(role)) {
              return {
                ok: false as const,
                status: 403 as const,
                code: "forbidden" as const,
                reason: "Only team owners and admins can delete team-scoped agent runtimes."
              }
            }
          }
        } else if (existing.accountId !== accountId) {
          return {
            ok: false as const,
            status: 403 as const,
            code: "forbidden" as const,
            reason: "You do not have permission to remove this agent runtime."
          }
        }
        if (existing.managedPolicyLocked) {
          return {
            ok: false as const,
            status: 403 as const,
            code: "policy_blocked" as const,
            reason: "This agent runtime is locked by enterprise policy and cannot be removed."
          }
        }
        yield* db.exec(
          `DELETE FROM ${q("agent_runtimes")} WHERE ${q("id")} = ?`,
          [existing._id],
          { role: "write" }
        )
        yield* notifyRuntimeTopics(accountId, existing.teamId)
        return { ok: true as const, deleted: true }
      })
    )

  const syncDesktopDetected = (
    accountId: string,
    desktopHostId: string,
    records: ReadonlyArray<AgentRuntimeRecord>,
    nowMs: number
  ): Effect.Effect<ReadonlyArray<AgentRuntimeRecord>, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const existingHostRows = yield* selectDecodedRows<AgentRuntimeRowDoc>(
          db,
          agentRuntimesTable,
          `WHERE ${q("account_id")} = ? AND ${q("desktop_host_id")} = ?`,
          [accountId, desktopHostId]
        )
        const existingByRuntimeId = new Map(existingHostRows.map((r) => [r.runtimeId, r]))
        const incomingIds = new Set(records.map((r) => r.runtimeId))

        for (const oldRow of existingHostRows) {
          if (oldRow.hostScope === "desktop" && !incomingIds.has(oldRow.runtimeId)) {
            yield* db.exec(
              `DELETE FROM ${q("agent_runtimes")} WHERE ${q("id")} = ?`,
              [oldRow._id],
              { role: "write" }
            )
          }
        }

        const out: Array<AgentRuntimeRecord> = []
        for (const rec of records) {
          const prev = existingByRuntimeId.get(rec.runtimeId)
          const createdAtMs = prev ? prev.createdAtMs : nowMs
          const docToWrite: Record<string, unknown> = {
            ...(prev ? { _id: prev._id, _creationTime: prev._creationTime } : {}),
            runtimeId: rec.runtimeId,
            accountId,
            displayName: rec.displayName,
            kind: rec.kind,
            ...(rec.registryAgentId !== undefined
              ? { registryAgentId: rec.registryAgentId }
              : {}),
            transportConfig: rec.transportConfig,
            hostScope: "desktop",
            desktopHostId,
            capabilities: rec.capabilities,
            status: rec.status,
            ...(rec.version !== undefined ? { version: rec.version } : {}),
            managedPolicyLocked: rec.managedPolicyLocked,
            ...(rec.providerAccountId !== undefined
              ? { providerAccountId: rec.providerAccountId }
              : {}),
            lastCheckedAtMs: rec.lastCheckedAtMs ?? nowMs,
            ...(rec.lastError !== undefined ? { lastError: rec.lastError } : {}),
            createdAtMs,
            updatedAtMs: nowMs
          }
          yield* upsertCatalogRow(db, agentRuntimesTable, docToWrite, nowMs)
          out.push({
            ...rec,
            accountId,
            hostScope: "desktop",
            desktopHostId,
            createdAtMs,
            updatedAtMs: nowMs
          })
        }

        yield* notifyRuntimeTopics(accountId)
        return out
      })
    )

  const saveEndpointSecret = (input: {
    readonly accountId: string
    readonly runtimeId: string
    readonly secretEnc: string
    readonly keyVersion: string
    readonly nowMs: number
  }): Effect.Effect<void, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const lookupId = `runtime_endpoint:${input.runtimeId}`
        const existing = yield* selectFirstDecodedRow<Record<string, unknown>>(
          db,
          providerAccountSecretsTable,
          `WHERE ${q("account_id")} = ? AND ${q("provider_account_id")} = ?`,
          [input.accountId, lookupId]
        )
        yield* upsertCatalogRow(
          db,
          providerAccountSecretsTable,
          {
            ...(existing
              ? { _id: existing["_id"], _creationTime: existing["_creationTime"] }
              : {}),
            providerAccountId: lookupId,
            accountId: input.accountId,
            recordKind: "credential",
            secretEnc: input.secretEnc,
            keyVersion: input.keyVersion,
            updatedMs: input.nowMs
          },
          input.nowMs
        )
      })
    )

  return {
    list,
    get,
    upsert,
    updateStatus,
    remove,
    syncDesktopDetected,
    saveEndpointSecret
  }
}

// ---------------------------------------------------------------------------
// 2. `environments` (Cloud Sandbox & Workspace Environments)
// ---------------------------------------------------------------------------

export interface EnvironmentRowDoc extends Record<string, unknown> {
  readonly _id: string
  readonly _creationTime: number
  readonly accountId: string
  readonly envId: string
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly envKind?: "cloud" | "self_hosted" | undefined
  readonly name: string
  readonly description: string
  readonly image: string
  readonly repos: ReadonlyArray<EnvironmentRepo>
  readonly setupCommand: string
  readonly networkingJson?: string | undefined
  readonly packagesJson?: string | undefined
  readonly envKeyDigest?: string | undefined
  readonly archivedAtMs?: number | undefined
  readonly isDefault: boolean
  readonly updatedMs: number
}

export interface EnvironmentSeedPreset {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly image: string
  readonly repos: ReadonlyArray<EnvironmentRepo>
  readonly setupCommand: string
  readonly isDefault: boolean
  readonly updatedMs: number
}

export const makeEnvironmentsRepo = (
  deps: EffuseDomainDeps,
  defaultPresets: ReadonlyArray<EnvironmentSeedPreset>
) => {
  const { db, liveQueryInvalidator } = deps
  const q = db.quoteIdent

  const notifyEnvTopics = (accountId: string, teamId?: string | undefined) =>
    Effect.gen(function* () {
      const topics: Array<string> = [`environments:list:${accountId}`]
      if (teamId && teamId.trim().length > 0) {
        const cleanTeam = teamId.trim()
        topics.push(`environments:team:${cleanTeam}`)
        const members = yield* listTeamMemberAccountIds(db, cleanTeam).pipe(
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
        )
        for (const m of members) topics.push(`environments:list:${m}`)
      }
      yield* notifyTopicsAfterCommit(db, liveQueryInvalidator, topics)
    })

  const ensurePersonalSeeded = (accountId: string): Effect.Effect<void, DbError> =>
    Effect.gen(function* () {
      const countRows = yield* db.query<Record<string, unknown>>(
        `SELECT COUNT(*) AS cnt FROM ${q("environments")} WHERE ${q("account_id")} = ? AND ${q("team_id")} IS NULL`,
        [accountId]
      )
      const count = Number(countRows[0]?.["cnt"] ?? 0)
      if (count > 0) return
      for (const preset of defaultPresets) {
        yield* upsertCatalogRow(
          db,
          environmentsTable,
          {
            accountId,
            envId: preset.id,
            name: preset.name,
            description: preset.description,
            image: preset.image,
            repos: preset.repos.map((r) => ({
              slug: r.slug,
              ...(r.ref !== undefined ? { ref: r.ref } : {}),
              ...(r.dir !== undefined ? { dir: r.dir } : {})
            })),
            setupCommand: preset.setupCommand,
            isDefault: preset.isDefault,
            updatedMs: preset.updatedMs
          },
          preset.updatedMs
        )
      }
    })

  const list = (
    accountId: string,
    options?: {
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
      readonly includeArchived?: boolean | undefined
    }
  ): Effect.Effect<ReadonlyArray<EnvironmentRowDoc>, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        yield* ensurePersonalSeeded(accountId)

        const cleanTeam = options?.teamId?.trim()
        let rows: Array<EnvironmentRowDoc> = []
        if (cleanTeam && cleanTeam.length > 0) {
          const role = yield* getActiveTeamMemberRole(db, cleanTeam, accountId)
          if (role) {
            const teamRows = yield* selectDecodedRows<EnvironmentRowDoc>(
              db,
              environmentsTable,
              `WHERE ${q("team_id")} = ?`,
              [cleanTeam]
            )
            rows = [...teamRows]
          } else {
            const ownedTeamRows = yield* selectDecodedRows<EnvironmentRowDoc>(
              db,
              environmentsTable,
              `WHERE ${q("account_id")} = ? AND ${q("team_id")} = ?`,
              [accountId, cleanTeam]
            )
            rows = [...ownedTeamRows]
          }
        } else {
          const personal = yield* selectDecodedRows<EnvironmentRowDoc>(
            db,
            environmentsTable,
            `WHERE ${q("account_id")} = ?`,
            [accountId]
          )
          const teamIds = yield* listAccountTeamIds(db, accountId)
          if (teamIds.length === 0) {
            rows = [...personal]
          } else {
            const placeholders = teamIds.map(() => "?").join(", ")
            const teamRows = yield* selectDecodedRows<EnvironmentRowDoc>(
              db,
              environmentsTable,
              `WHERE ${q("team_id")} IN (${placeholders})`,
              teamIds
            )
            const byKey = new Map<string, EnvironmentRowDoc>()
            for (const p of personal) byKey.set(`${p.teamId ?? ""}:${p.envId}`, p)
            for (const t of teamRows) {
              const k = `${t.teamId ?? ""}:${t.envId}`
              if (!byKey.has(k)) byKey.set(k, t)
            }
            rows = [...byKey.values()]
          }
        }

        const cleanProj = options?.projectId?.trim()
        const filtered = rows.filter((r) => {
          if (!options?.includeArchived && r.archivedAtMs !== undefined) return false
          if (cleanProj && cleanProj.length > 0 && r.projectId !== cleanProj) return false
          return true
        })

        filtered.sort((a, b) => {
          if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
          if (a.envId === DEFAULT_ENV_ID) return -1
          if (b.envId === DEFAULT_ENV_ID) return 1
          return b.updatedMs - a.updatedMs
        })
        return filtered
      })
    )

  const get = (
    accountId: string,
    envId: string
  ): Effect.Effect<EnvironmentRowDoc | null, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        yield* ensurePersonalSeeded(accountId)
        const personal = yield* selectFirstDecodedRow<EnvironmentRowDoc>(
          db,
          environmentsTable,
          `WHERE ${q("account_id")} = ? AND ${q("env_id")} = ?`,
          [accountId, envId]
        )
        if (personal) return personal
        const candidates = yield* selectDecodedRows<EnvironmentRowDoc>(
          db,
          environmentsTable,
          `WHERE ${q("env_id")} = ? AND ${q("team_id")} IS NOT NULL`,
          [envId]
        )
        for (const cand of candidates) {
          if (cand.teamId) {
            const role = yield* getActiveTeamMemberRole(db, cand.teamId, accountId)
            if (role) return cand
          }
        }
        return null
      })
    )

  const upsert = (
    accountId: string,
    input: {
      readonly envId: string
      readonly teamId?: string | null | undefined
      readonly projectId?: string | undefined
      readonly envKind?: "cloud" | "self_hosted" | undefined
      readonly name: string
      readonly description: string
      readonly image: string
      readonly repos: ReadonlyArray<EnvironmentRepo>
      readonly setupCommand: string
      readonly networkingJson?: string | undefined
      readonly packagesJson?: string | undefined
      readonly envKeyDigest?: string | undefined
      readonly archivedAtMs?: number | undefined
      readonly isDefault?: boolean | undefined
      readonly updatedMs: number
    }
  ): Effect.Effect<EnvironmentRowDoc, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        yield* ensurePersonalSeeded(accountId)
        const existingByOwner = yield* selectFirstDecodedRow<EnvironmentRowDoc>(
          db,
          environmentsTable,
          `WHERE ${q("account_id")} = ? AND ${q("env_id")} = ?`,
          [accountId, input.envId]
        )

        const resolvedTeamId: string | undefined =
          input.teamId === null
            ? undefined
            : input.teamId !== undefined && input.teamId.trim().length > 0
              ? input.teamId.trim()
              : existingByOwner?.teamId

        const scopeRows = resolvedTeamId
          ? yield* selectDecodedRows<EnvironmentRowDoc>(
              db,
              environmentsTable,
              `WHERE ${q("team_id")} = ?`,
              [resolvedTeamId]
            )
          : yield* selectDecodedRows<EnvironmentRowDoc>(
              db,
              environmentsTable,
              `WHERE ${q("account_id")} = ? AND ${q("team_id")} IS NULL`,
              [accountId]
            )

        const makeDefault =
          input.isDefault === true ||
          (input.isDefault === undefined && (existingByOwner?.isDefault ?? false))

        if (makeDefault) {
          for (const sib of scopeRows) {
            if (sib.envId !== input.envId && asBool(sib.isDefault)) {
              yield* upsertCatalogRow(
                db,
                environmentsTable,
                { ...sib, isDefault: false, updatedMs: input.updatedMs },
                input.updatedMs
              )
            }
          }
        }

        const nextDoc: Record<string, unknown> = {
          ...(existingByOwner
            ? { _id: existingByOwner._id, _creationTime: existingByOwner._creationTime }
            : {}),
          accountId: existingByOwner ? existingByOwner.accountId : accountId,
          envId: input.envId,
          ...(resolvedTeamId !== undefined ? { teamId: resolvedTeamId } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.envKind !== undefined ? { envKind: input.envKind } : {}),
          name: input.name,
          description: input.description,
          image: input.image,
          repos: input.repos.map((r) => ({
            slug: r.slug,
            ...(r.ref !== undefined ? { ref: r.ref } : {}),
            ...(r.dir !== undefined ? { dir: r.dir } : {})
          })),
          setupCommand: input.setupCommand,
          ...(input.networkingJson !== undefined ? { networkingJson: input.networkingJson } : {}),
          ...(input.packagesJson !== undefined ? { packagesJson: input.packagesJson } : {}),
          ...(input.envKeyDigest !== undefined ? { envKeyDigest: input.envKeyDigest } : {}),
          ...(input.archivedAtMs !== undefined ? { archivedAtMs: input.archivedAtMs } : {}),
          isDefault: makeDefault,
          updatedMs: input.updatedMs
        }
        const savedId = yield* upsertCatalogRow(db, environmentsTable, nextDoc, input.updatedMs)
        yield* notifyEnvTopics(accountId, resolvedTeamId)

        const saved = yield* selectFirstDecodedRow<EnvironmentRowDoc>(
          db,
          environmentsTable,
          `WHERE ${q("id")} = ?`,
          [savedId]
        )
        return (saved ?? {
          _id: savedId,
          _creationTime: input.updatedMs,
          ...nextDoc
        }) as EnvironmentRowDoc
      })
    )

  const remove = (
    accountId: string,
    envId: string,
    nowMs: number
  ): Effect.Effect<boolean, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        yield* ensurePersonalSeeded(accountId)
        let target = yield* selectFirstDecodedRow<EnvironmentRowDoc>(
          db,
          environmentsTable,
          `WHERE ${q("account_id")} = ? AND ${q("env_id")} = ?`,
          [accountId, envId]
        )
        if (!target) {
          const teamCands = yield* selectDecodedRows<EnvironmentRowDoc>(
            db,
            environmentsTable,
            `WHERE ${q("env_id")} = ? AND ${q("team_id")} IS NOT NULL`,
            [envId]
          )
          for (const cand of teamCands) {
            if (cand.teamId) {
              const role = yield* getActiveTeamMemberRole(db, cand.teamId, accountId)
              if (canManageTeamRole(role)) {
                target = cand
                break
              }
            }
          }
        }
        if (!target) return false

        yield* db.exec(
          `DELETE FROM ${q("environments")} WHERE ${q("id")} = ?`,
          [target._id],
          { role: "write" }
        )

        if (target.isDefault && !target.teamId) {
          const fallbackDefault = yield* selectFirstDecodedRow<EnvironmentRowDoc>(
            db,
            environmentsTable,
            `WHERE ${q("account_id")} = ? AND ${q("team_id")} IS NULL AND ${q("env_id")} = ?`,
            [target.accountId, DEFAULT_ENV_ID]
          )
          const replacement =
            fallbackDefault ??
            (yield* selectFirstDecodedRow<EnvironmentRowDoc>(
              db,
              environmentsTable,
              `WHERE ${q("account_id")} = ? AND ${q("team_id")} IS NULL AND ${q("archived_at_ms")} IS NULL ORDER BY ${q("updated_ms")} DESC`,
              [target.accountId]
            ))
          if (replacement) {
            yield* db.exec(
              `UPDATE ${q("environments")} SET ${q("is_default")} = ?, ${q("updated_ms")} = ? WHERE ${q("id")} = ?`,
              [sqlBool(db.dialect, true), nowMs, replacement._id],
              { role: "write" }
            )
          }
        }

        yield* notifyEnvTopics(accountId, target.teamId)
        return true
      })
    )

  return {
    list,
    get,
    upsert,
    remove
  }
}
