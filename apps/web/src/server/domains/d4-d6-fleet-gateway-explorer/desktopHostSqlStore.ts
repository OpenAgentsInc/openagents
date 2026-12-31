/**
 * Domain D4 SQL Store (`desktop_hosts`, `desktop_grants`, `desktop_execs`,
 * `desktop_exec_ops`, `desktop_control_commands`, `desktop_audit` — `#15133`).
 *
 * Pure Effuse SQL store with zero in-memory `Map` stores, zero polling loops,
 * `>256 KiB` `stdoutStorageId` blob offload via `BlobRegistryService`, and zero-hop
 * cross-replica wakeup over `BroadcastHub` / `BroadcastBackplane`.
 */
import { randomUUID } from "node:crypto"
import type {
  BroadcastHub,
  DbApi,
  LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
import {
  DESKTOP_CONSULT_READ_COMMAND_PREFIX,
  isPathWithinWorkspaceRoots,
  isValidHostId,
  NIP_REACH_PRESENCE_TTL_MS,
  NIP_TERM_MAX_OUTPUT_BYTES,
  normalizePosixPath,
  normalizeWorkspaceRoots,
  resolveDesktopHostSelector,
  resolveFleetTelemetryFields,
  type DesktopAuditEntry,
  type DesktopExecOpKind,
  type DesktopExecResult,
  type DesktopGrantRecord,
  type DesktopHostControlCommand,
  type DesktopHostRight,
  type DesktopPendingExec,
  type DesktopPendingExecOp,
  type DesktopRefusalCode
} from "@openagentsinc/shared/desktop-host.ts"
import { Clock, Effect, Option } from "effect"
import type { BlobRegistryApi } from "../../db/index.ts"
import {
  decodeRowFromSql,
  desktopAuditTable,
  desktopExecOpsTable,
  desktopExecsTable,
  desktopGrantsTable,
  desktopHostsTable,
  mintRowIdForTable
} from "../../db/index.ts"
import type {
  DesktopHostError,
  DesktopHostPollResponse
} from "../../DesktopHostHub.ts"
import {
  createDesktopRealtimeCoordinator,
  desktopExecTopic,
  desktopHostPendingTopic,
  desktopHostsAccountTopic
} from "./d4LiveQueries.ts"
import { D4_MIGRATIONS, ensureDomainMigrations, upsertDomainDoc } from "./dbBootstrap.ts"
import {
  canonicalizeRights,
  clampExecTimeoutMs,
  clampText,
  clampTtlMs,
  decodeControlDoc,
  decodeGrantDoc,
  docToControlCommand,
  hostDocToPresence,
  isDrainingControlAction,
  normalizeRefusalCode,
  validateGrantAdmission,
  type CoreDesktopHostHubMethods,
  type HostDoc
} from "./desktopHostSqlCodecs.ts"
import { makeDesktopHostExecAndControlOps } from "./desktopHostSqlOps.ts"

export type { CoreDesktopHostHubMethods } from "./desktopHostSqlCodecs.ts"

const currentEpochOrClockMs: Effect.Effect<number> = Effect.map(
  Clock.currentTimeMillis,
  (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))
)

export const makeDesktopHostEffuseCore = (deps: {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | null | undefined
  readonly broadcastHub?: BroadcastHub | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly mode?: "effuse" | "memory" | undefined
  readonly makeHostError: (
    code: DesktopRefusalCode,
    message: string,
    status?: number
  ) => DesktopHostError
}): CoreDesktopHostHubMethods => {
  const { db, blobRegistry, makeHostError } = deps
  const q = db.quoteIdent
  const coordinator = createDesktopRealtimeCoordinator({
    broadcastHub: deps.broadcastHub,
    liveQueryInvalidator: deps.liveQueryInvalidator
  })
  const ensureReady = ensureDomainMigrations(db, D4_MIGRATIONS).pipe(
    Effect.mapError((err) => makeHostError("malformed", err.message, 500))
  )
  const mapSqlErr = (err: unknown): DesktopHostError =>
    err && typeof err === "object" && "_tag" in err && err._tag === "DesktopHostError"
      ? (err as DesktopHostError)
      : makeHostError("malformed", `Desktop SQL error: ${String(err)}`, 500)

  const getHostRow = (accountId: string, hostId: string): Effect.Effect<HostDoc | null> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("desktop_hosts")} WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? LIMIT 1`,
        [accountId, hostId],
        { role: "write" }
      )
      .pipe(
        Effect.map((rows) =>
          rows[0] ? decodeRowFromSql<HostDoc>(desktopHostsTable, rows[0]) : null
        ),
        Effect.orElseSucceed(() => null)
      )

  const requireOwnedHost = (
    accountId: string,
    hostId: string
  ): Effect.Effect<HostDoc, DesktopHostError> =>
    Effect.gen(function* () {
      const owned = yield* getHostRow(accountId, hostId)
      if (owned) return owned
      const otherRows = yield* db
        .query<Record<string, unknown>>(
          `SELECT ${q("account_id")} FROM ${q("desktop_hosts")} WHERE ${q("host_id")} = ? LIMIT 1`,
          [hostId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      if (otherRows.length > 0) {
        return yield* Effect.fail(
          makeHostError("forbidden", "You do not own this desktop host.", 403)
        )
      }
      return yield* Effect.fail(makeHostError("not_found", "Desktop host not registered.", 404))
    })

  const loadActiveGrantsForHost = (
    accountId: string,
    hostId: string,
    epoch: number,
    nowMs: number
  ): Effect.Effect<ReadonlyArray<DesktopGrantRecord>> =>
    db
      .query<Record<string, unknown>>(
        `SELECT * FROM ${q("desktop_grants")} WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("epoch")} = ?`,
        [accountId, hostId, epoch],
        { role: "write" }
      )
      .pipe(
        Effect.map((rows) =>
          rows
            .map(decodeGrantDoc)
            .filter((g) => g.revokedAtMs === null && g.expiresAtMs > nowMs)
            .sort((a, b) => b.issuedAtMs - a.issuedAtMs)
        ),
        Effect.orElseSucceed(() => [] as ReadonlyArray<DesktopGrantRecord>)
      )

  const recordAudit = (entry: {
    readonly accountId: string
    readonly hostId: string
    readonly grantId: string
    readonly execId: string
    readonly action: string
    readonly command: string
    readonly cwd: string
    readonly outcome: string
    readonly refusalCode: string
    readonly exitCode: number | null
    readonly durationMs: number | null
    readonly createdMs: number
  }): Effect.Effect<void> =>
    Effect.asVoid(
      upsertDomainDoc(
        db,
        desktopAuditTable,
        {
          _id: mintRowIdForTable(desktopAuditTable, entry.createdMs),
          _creationTime: entry.createdMs,
          ...entry
        },
        { nowMs: entry.createdMs }
      ).pipe(Effect.ignore)
    )

  const claimNextControlInTx = (
    accountId: string,
    hostId: string,
    nowMs: number
  ): Effect.Effect<DesktopHostControlCommand | null> =>
    Effect.gen(function* () {
      const queuedRows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("desktop_control_commands")}
           WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("status")} = 'queued'
           ORDER BY ${q("requested_at")} ASC, ${q("id")} ASC LIMIT 1`,
          [accountId, hostId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      const row = queuedRows[0]
      if (!row) return null
      const cmdId = String(row["command_id"])
      const updated = yield* db
        .query<Record<string, unknown>>(
          `UPDATE ${q("desktop_control_commands")}
           SET ${q("status")} = 'dispatched',
               ${q("dispatched_at")} = ?,
               ${q("updated_at_ms")} = ?
           WHERE ${q("command_id")} = ? AND ${q("status")} = 'queued'
           RETURNING *`,
          [nowMs, nowMs, cmdId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      if (!updated[0]) return null
      return docToControlCommand(decodeControlDoc(updated[0]))
    })

  const claimNextExecOpInTx = (
    accountId: string,
    hostId: string,
    blockStartExec: boolean,
    nowMs: number
  ): Effect.Effect<DesktopPendingExecOp | null> =>
    Effect.gen(function* () {
      const pendingRows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("desktop_exec_ops")}
           WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("status")} = 'pending'
           ORDER BY ${q("created_ms")} ASC, ${q("id")} ASC LIMIT 16`,
          [accountId, hostId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      for (const raw of pendingRows) {
        const d = decodeRowFromSql<Record<string, unknown>>(desktopExecOpsTable, raw)
        const op = d["op"] as DesktopExecOpKind
        if (blockStartExec && op === "start_exec") continue
        const reqId = String(d["requestId"])
        const claimed = yield* db
          .query<Record<string, unknown>>(
            `UPDATE ${q("desktop_exec_ops")}
             SET ${q("status")} = 'claimed',
                 ${q("claimed_ms")} = ?,
                 ${q("updated_at_ms")} = ?
             WHERE ${q("request_id")} = ? AND ${q("status")} = 'pending'
             RETURNING *`,
            [nowMs, nowMs, reqId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        if (!claimed[0]) continue
        return {
          requestId: reqId,
          op,
          grantId: String(d["grantId"]),
          epoch: Number(d["epoch"]),
          ...(typeof d["command"] === "string" ? { command: d["command"] } : {}),
          ...(typeof d["cwd"] === "string" ? { cwd: d["cwd"] } : {}),
          ...(typeof d["timeoutMs"] === "number" ? { timeoutMs: Number(d["timeoutMs"]) } : {}),
          ...(typeof d["handle"] === "string" ? { handle: d["handle"] } : {}),
          ...(typeof d["cursor"] === "number" ? { cursor: Number(d["cursor"]) } : {}),
          ...(typeof d["stderrCursor"] === "number"
            ? { stderrCursor: Number(d["stderrCursor"]) }
            : {}),
          ...(typeof d["maxBytes"] === "number" ? { maxBytes: Number(d["maxBytes"]) } : {})
        }
      }
      return null
    })

  const claimNextExecInTx = (
    host: HostDoc,
    nowMs: number
  ): Effect.Effect<{
    readonly claimed: DesktopPendingExec | null
    readonly refusedTopics: ReadonlyArray<string>
  }> =>
    Effect.gen(function* () {
      const refusedTopics: Array<string> = []
      const pendingRows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("desktop_execs")}
           WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("status")} = 'pending'
           ORDER BY ${q("created_ms")} ASC, ${q("id")} ASC LIMIT 16`,
          [host.accountId, host.hostId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))

      for (const raw of pendingRows) {
        const d = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, raw)
        const execId = String(d["execId"])
        const grantId = String(d["grantId"])
        const command = String(d["command"])
        const isConsultRead = command.startsWith(DESKTOP_CONSULT_READ_COMMAND_PREFIX)
        const grantRows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_grants")} WHERE ${q("grant_id")} = ? LIMIT 1`,
            [grantId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const grant = grantRows[0] ? decodeGrantDoc(grantRows[0]) : null
        const check = validateGrantAdmission({
          hostEpoch: host.epoch,
          hostLastSeenMs: nowMs,
          hostRoots: host.workspaceRoots,
          grant,
          requestedEpoch: Number(d["epoch"]),
          cwd: String(d["cwd"]),
          nowMs,
          requiredRight: isConsultRead ? "consult_read" : "terminal",
          skipWorkspaceRootCheck: isConsultRead
        })
        if (!check.ok) {
          yield* db
            .exec(
              `UPDATE ${q("desktop_execs")}
               SET ${q("status")} = 'refused',
                   ${q("stderr")} = ?,
                   ${q("refusal_code")} = ?,
                   ${q("error")} = ?,
                   ${q("duration_ms")} = 0,
                   ${q("completed_ms")} = ?,
                   ${q("updated_at_ms")} = ?
               WHERE ${q("exec_id")} = ? AND ${q("status")} = 'pending'`,
              [check.message, check.code, check.message, nowMs, nowMs, execId],
              { role: "write" }
            )
            .pipe(Effect.ignore)
          refusedTopics.push(desktopExecTopic(host.accountId, execId))
          continue
        }
        const claimed = yield* db
          .query<Record<string, unknown>>(
            `UPDATE ${q("desktop_execs")}
             SET ${q("status")} = 'claimed',
                 ${q("claimed_by")} = ?,
                 ${q("claimed_ms")} = ?,
                 ${q("updated_at_ms")} = ?
             WHERE ${q("exec_id")} = ? AND ${q("status")} = 'pending'
             RETURNING *`,
            [host.hostId, nowMs, nowMs, execId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        if (!claimed[0]) continue
        return {
          claimed: {
            requestId: execId,
            hostId: host.hostId,
            grantId,
            epoch: Number(d["epoch"]),
            command,
            cwd: String(d["cwd"]),
            timeoutMs: Number(d["timeoutMs"]),
            createdAtMs: Number(d["createdMs"])
          },
          refusedTopics
        }
      }
      return { claimed: null, refusedTopics }
    })

  const readCompletedExec = (
    accountId: string,
    execId: string
  ): Effect.Effect<DesktopExecResult | null> =>
    Effect.gen(function* () {
      const rows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("desktop_execs")} WHERE ${q("exec_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
          [execId, accountId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      const raw = rows[0]
      if (!raw) return null
      const d = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, raw)
      const status = String(d["status"])
      if (status === "pending" || status === "claimed") {
        return null
      }
      let stdout = String(d["stdout"] ?? "")
      const stdoutStorageId =
        typeof d["stdoutStorageId"] === "string" && d["stdoutStorageId"].length > 0
          ? d["stdoutStorageId"]
          : null
      if (stdoutStorageId !== null && stdout.length === 0 && blobRegistry) {
        stdout = yield* blobRegistry.getBlobBytes(stdoutStorageId).pipe(
          Effect.map((b) => Buffer.from(b.bytes).toString("utf8")),
          Effect.orElseSucceed(() => "")
        )
      }
      return {
        requestId: execId,
        hostId: String(d["hostId"]),
        grantId: String(d["grantId"]),
        epoch: Number(d["epoch"]),
        status: status as DesktopExecResult["status"],
        exitCode:
          d["exitCode"] === null || d["exitCode"] === undefined ? null : Number(d["exitCode"]),
        signal: d["signal"] === null || d["signal"] === undefined ? null : String(d["signal"]),
        stdout,
        stderr: String(d["stderr"] ?? ""),
        truncated: Boolean(d["truncated"]),
        durationMs: typeof d["durationMs"] === "number" ? Number(d["durationMs"]) : 0,
        refusalCode:
          typeof d["refusalCode"] === "string" && d["refusalCode"].length > 0
            ? normalizeRefusalCode(d["refusalCode"])
            : null,
        error: typeof d["error"] === "string" ? d["error"] : null
      }
    })

  const execAndControlOps = makeDesktopHostExecAndControlOps({
    db,
    coordinator,
    ensureReady,
    mapSqlErr,
    makeHostError,
    getHostRow,
    requireOwnedHost,
    loadActiveGrantsForHost,
    recordAudit
  })

  return {
    mode: deps.mode ?? "effuse",

    registerHost: (accountId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const id = req.hostId.trim()
        if (!isValidHostId(id)) {
          return yield* Effect.fail(makeHostError("malformed", "Invalid desktop hostId.", 400))
        }
        const roots = normalizeWorkspaceRoots(req.workspaceRoots)
        if (roots.length === 0) {
          return yield* Effect.fail(
            makeHostError("malformed", "At least one absolute workspace root is required.", 400)
          )
        }
        const now = Math.round(yield* currentEpochOrClockMs)
        const existing = yield* getHostRow(accountId, id)
        const nextGen = Math.max(
          existing?.generation ?? 0,
          Math.floor(req.generation ?? (existing ? existing.generation : 1))
        )
        const capabilities =
          req.capabilities && req.capabilities.length > 0 ? [...req.capabilities] : ["terminal"]
        const telemetryPatch = resolveFleetTelemetryFields({
          capabilities,
          daemonVersion: req.daemonVersion,
          workerVersion: req.workerVersion,
          stagedVersion: req.stagedVersion,
          drainState: req.drainState,
          diskFreeGb: req.diskFreeGb,
          uptimeMs: req.uptimeMs,
          lastCrashSummary: req.lastCrashSummary,
          updateStatus: req.updateStatus,
          activeRuns: req.activeRuns,
          maxRuns: req.maxRuns,
          swarmSummary: req.swarmSummary
        })

        const mergedDoc: Record<string, unknown> = {
          _id: existing?._id ?? `dhst_${accountId}_${id}`,
          _creationTime: existing?._creationTime ?? now,
          accountId,
          hostId: id,
          label: (req.label ?? req.hostname ?? existing?.label ?? id.slice(0, 12))
            .trim()
            .slice(0, 80),
          hostname: (req.hostname ?? existing?.hostname ?? "").trim().slice(0, 128),
          platform: (req.platform ?? existing?.platform ?? "").trim().slice(0, 32),
          arch: (req.arch ?? existing?.arch ?? "").trim().slice(0, 32),
          generation: nextGen,
          epoch: existing?.epoch ?? 0,
          workspaceRoots: [...roots],
          capabilities,
          lastSeenMs: now,
          updatedMs: now,
          ...(existing?.daemonVersion !== undefined
            ? { daemonVersion: existing.daemonVersion }
            : {}),
          ...(existing?.workerVersion !== undefined
            ? { workerVersion: existing.workerVersion }
            : {}),
          ...(existing?.stagedVersion !== undefined
            ? { stagedVersion: existing.stagedVersion }
            : {}),
          ...(existing?.drainState !== undefined ? { drainState: existing.drainState } : {}),
          ...(existing?.diskFreeGb !== undefined ? { diskFreeGb: existing.diskFreeGb } : {}),
          ...(existing?.uptimeMs !== undefined ? { uptimeMs: existing.uptimeMs } : {}),
          ...(existing?.lastCrashSummary !== undefined
            ? { lastCrashSummary: existing.lastCrashSummary }
            : {}),
          ...(existing?.updateStatus !== undefined ? { updateStatus: existing.updateStatus } : {}),
          ...(existing?.activeRuns !== undefined ? { activeRuns: existing.activeRuns } : {}),
          ...(existing?.maxRuns !== undefined ? { maxRuns: existing.maxRuns } : {}),
          ...(existing?.swarmSummary !== undefined ? { swarmSummary: existing.swarmSummary } : {}),
          ...telemetryPatch
        }

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(db, desktopHostsTable, mergedDoc, { nowMs: now })
              yield* recordAudit({
                accountId,
                hostId: id,
                grantId: "",
                execId: "",
                action: "register",
                command: "",
                cwd: roots[0] ?? "",
                outcome: "ok",
                refusalCode: "",
                exitCode: null,
                durationMs: null,
                createdMs: now
              })
              yield* coordinator.invalidateTopics([desktopHostsAccountTopic(accountId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const saved = (yield* getHostRow(accountId, id)) ?? (mergedDoc as unknown as HostDoc)
        const activeGrants = yield* loadActiveGrantsForHost(accountId, id, saved.epoch, now)
        return hostDocToPresence(saved, now, activeGrants)
      }),

    heartbeatHost: (accountId, hostId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const existing = yield* requireOwnedHost(accountId, hostId)
        const now = Math.round(yield* currentEpochOrClockMs)
        const nextRoots =
          req.workspaceRoots !== undefined && req.workspaceRoots.length > 0
            ? normalizeWorkspaceRoots(req.workspaceRoots)
            : existing.workspaceRoots
        const telemetryPatch = resolveFleetTelemetryFields({
          capabilities: req.capabilities,
          daemonVersion: req.daemonVersion,
          workerVersion: req.workerVersion,
          stagedVersion: req.stagedVersion,
          drainState: req.drainState,
          diskFreeGb: req.diskFreeGb,
          uptimeMs: req.uptimeMs,
          lastCrashSummary: req.lastCrashSummary,
          updateStatus: req.updateStatus,
          activeRuns: req.activeRuns,
          maxRuns: req.maxRuns,
          swarmSummary: req.swarmSummary
        })

        const updatedDoc: Record<string, unknown> = {
          ...existing,
          label:
            req.label !== undefined && req.label.trim().length > 0
              ? req.label.trim().slice(0, 80)
              : existing.label,
          hostname:
            req.hostname !== undefined && req.hostname.trim().length > 0
              ? req.hostname.trim().slice(0, 128)
              : existing.hostname,
          platform:
            req.platform !== undefined && req.platform.trim().length > 0
              ? req.platform.trim().slice(0, 32)
              : existing.platform,
          arch:
            req.arch !== undefined && req.arch.trim().length > 0
              ? req.arch.trim().slice(0, 32)
              : existing.arch,
          generation:
            req.generation !== undefined && Number.isFinite(req.generation)
              ? Math.max(existing.generation, Math.floor(req.generation))
              : existing.generation,
          workspaceRoots: nextRoots.length > 0 ? [...nextRoots] : [...existing.workspaceRoots],
          capabilities:
            req.capabilities !== undefined && req.capabilities.length > 0
              ? [...req.capabilities]
              : [...existing.capabilities],
          ...telemetryPatch,
          lastSeenMs: now,
          updatedMs: now
        }

        const control = yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(db, desktopHostsTable, updatedDoc, { nowMs: now })
              const claimedCtrl = yield* claimNextControlInTx(accountId, hostId, now)
              yield* coordinator.invalidateTopics([desktopHostsAccountTopic(accountId)])
              return claimedCtrl
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const saved = (yield* getHostRow(accountId, hostId)) ?? (updatedDoc as unknown as HostDoc)
        const activeGrants = yield* loadActiveGrantsForHost(accountId, hostId, saved.epoch, now)
        return {
          ok: true as const,
          epoch: saved.epoch,
          host: hostDocToPresence(saved, now, activeGrants),
          ...(control !== null ? { control } : {})
        }
      }),

    issueGrant: (accountId, hostId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const host = yield* getHostRow(accountId, hostId)
        if (!host) {
          return yield* Effect.fail(makeHostError("not_found", "Desktop host not registered.", 404))
        }
        const now = Math.round(yield* currentEpochOrClockMs)
        const rights = canonicalizeRights(req.rights)
        const requestedRoots =
          req.workspaceRoots && req.workspaceRoots.length > 0
            ? normalizeWorkspaceRoots(req.workspaceRoots)
            : host.workspaceRoots
        for (const r of requestedRoots) {
          if (!isPathWithinWorkspaceRoots(r, host.workspaceRoots)) {
            return yield* Effect.fail(
              makeHostError(
                "outside_workspace",
                `Grant root '${r}' is outside host workspace roots.`,
                403
              )
            )
          }
        }
        const grantId = randomUUID()
        const expiresMs = now + clampTtlMs(req.ttlSeconds)
        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(
                db,
                desktopGrantsTable,
                {
                  _id: `dgrt_${grantId}`,
                  _creationTime: now,
                  accountId,
                  hostId,
                  grantId,
                  epoch: host.epoch,
                  rights: [...rights],
                  workspaceRoots: [...requestedRoots],
                  issuedMs: now,
                  expiresMs
                },
                { nowMs: now }
              )
              yield* recordAudit({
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
                createdMs: now
              })
              yield* coordinator.invalidateTopics([desktopHostsAccountTopic(accountId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        return {
          id: grantId,
          accountId,
          hostId,
          rights: [...rights],
          workspaceRoots: [...requestedRoots],
          epoch: host.epoch,
          issuedAtMs: now,
          expiresAtMs: expiresMs,
          revokedAtMs: null
        }
      }),

    revokeHost: (accountId, hostId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const host = yield* getHostRow(accountId, hostId)
        if (!host) {
          return yield* Effect.fail(makeHostError("not_found", "Desktop host not registered.", 404))
        }
        const now = Math.round(yield* currentEpochOrClockMs)
        const outcome = yield* db
          .transaction(
            Effect.gen(function* () {
              let nextEpoch = host.epoch
              let revokedCount = 0
              if (req.grantId && req.grantId.trim().length > 0) {
                const res = yield* db.exec(
                  `UPDATE ${q("desktop_grants")}
                   SET ${q("revoked_ms")} = ?, ${q("updated_at_ms")} = ?
                   WHERE ${q("grant_id")} = ? AND ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("revoked_ms")} IS NULL`,
                  [now, now, req.grantId.trim(), accountId, hostId],
                  { role: "write" }
                )
                revokedCount = res.rowCount
              } else {
                nextEpoch = host.epoch + 1
                yield* db.exec(
                  `UPDATE ${q("desktop_hosts")}
                   SET ${q("epoch")} = ?, ${q("updated_ms")} = ?
                   WHERE ${q("account_id")} = ? AND ${q("host_id")} = ?`,
                  [nextEpoch, now, accountId, hostId],
                  { role: "write" }
                )
                const res = yield* db.exec(
                  `UPDATE ${q("desktop_grants")}
                   SET ${q("revoked_ms")} = ?, ${q("updated_at_ms")} = ?
                   WHERE ${q("account_id")} = ? AND ${q("host_id")} = ? AND ${q("revoked_ms")} IS NULL`,
                  [now, now, accountId, hostId],
                  { role: "write" }
                )
                revokedCount = res.rowCount
              }
              yield* recordAudit({
                accountId,
                hostId,
                grantId: req.grantId ?? "",
                execId: "",
                action: "revoke",
                command: req.reason ?? "",
                cwd: "",
                outcome: `epoch:${nextEpoch}`,
                refusalCode: "",
                exitCode: null,
                durationMs: null,
                createdMs: now
              })
              yield* coordinator.invalidateTopics([desktopHostsAccountTopic(accountId)])
              return { hostId, epoch: nextEpoch, revokedCount }
            }),
            { isolationLevel: "serializable", maxConflictRetries: 8 }
          )
          .pipe(Effect.mapError(mapSqlErr))
        return outcome
      }),

    listHosts: (accountId) =>
      Effect.gen(function* () {
        yield* ensureReady
        const now = Math.round(yield* currentEpochOrClockMs)
        const [hostRows, grantRows, auditRows] = yield* Effect.all([
          db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_hosts")} WHERE ${q("account_id")} = ? ORDER BY ${q("last_seen_ms")} DESC`,
              [accountId],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
          db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_grants")} WHERE ${q("account_id")} = ?`,
              [accountId],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
          db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_audit")} WHERE ${q("account_id")} = ? ORDER BY ${q("created_ms")} DESC, ${q("id")} DESC LIMIT 50`,
              [accountId],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        ])

        const allGrants = grantRows.map(decodeGrantDoc)
        const hosts = hostRows.map((r) => {
          const h = decodeRowFromSql<HostDoc>(desktopHostsTable, r)
          const active = allGrants
            .filter(
              (g) =>
                g.hostId === h.hostId &&
                g.epoch === h.epoch &&
                g.revokedAtMs === null &&
                g.expiresAtMs > now
            )
            .sort((a, b) => b.issuedAtMs - a.issuedAtMs)
          return hostDocToPresence(h, now, active)
        })

        const audit: ReadonlyArray<DesktopAuditEntry> = auditRows.map((r, idx) => {
          const d = decodeRowFromSql<Record<string, unknown>>(desktopAuditTable, r)
          return {
            id: idx + 1,
            accountId: String(d["accountId"]),
            hostId: String(d["hostId"]),
            grantId: String(d["grantId"]),
            requestId: String(d["execId"]),
            action: String(d["action"]),
            command: String(d["command"]),
            cwd: String(d["cwd"]),
            outcome: String(d["outcome"]),
            refusalCode: String(d["refusalCode"]),
            exitCode:
              d["exitCode"] === null || d["exitCode"] === undefined ? null : Number(d["exitCode"]),
            durationMs:
              d["durationMs"] === null || d["durationMs"] === undefined
                ? null
                : Number(d["durationMs"]),
            createdAtMs: Number(d["createdMs"])
          }
        })

        return { hosts, audit }
      }),

    listAllHostsSnapshot: () =>
      Effect.gen(function* () {
        yield* ensureReady
        const now = Math.round(yield* currentEpochOrClockMs)
        const [hostRows, grantRows] = yield* Effect.all([
          db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_hosts")} ORDER BY ${q("last_seen_ms")} DESC`,
              [],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>)),
          db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_grants")} WHERE ${q("revoked_ms")} IS NULL AND ${q("expires_ms")} > ?`,
              [now],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        ])
        const allGrants = grantRows.map(decodeGrantDoc)
        return hostRows.map((r) => {
          const h = decodeRowFromSql<HostDoc>(desktopHostsTable, r)
          const active = allGrants
            .filter(
              (g) => g.accountId === h.accountId && g.hostId === h.hostId && g.epoch === h.epoch
            )
            .sort((a, b) => b.issuedAtMs - a.issuedAtMs)
          return {
            accountId: h.accountId,
            host: hostDocToPresence(h, now, active)
          }
        })
      }),

    pollPendingExec: (accountId, hostId, opts) =>
      Effect.gen(function* () {
        yield* ensureReady
        const initialHost = yield* getHostRow(accountId, hostId)
        if (!initialHost) {
          return yield* Effect.fail(makeHostError("not_found", "Desktop host not registered.", 404))
        }

        const tryClaimOnce = Effect.gen(function* () {
          const curNow = Math.round(yield* currentEpochOrClockMs)
          return yield* db
            .transaction(
              Effect.gen(function* () {
                yield* db.exec(
                  `UPDATE ${q("desktop_hosts")} SET ${q("last_seen_ms")} = ?, ${q("updated_ms")} = ? WHERE ${q("account_id")} = ? AND ${q("host_id")} = ?`,
                  [curNow, curNow, accountId, hostId],
                  { role: "write" }
                )
                const host = (yield* getHostRow(accountId, hostId)) ?? initialHost
                const isDraining =
                  Boolean(opts?.draining) ||
                  host.drainState === "draining" ||
                  host.drainState === "drained"
                const control = yield* claimNextControlInTx(accountId, hostId, curNow)
                const blockNewWork =
                  isDraining || (control !== null && isDrainingControlAction(control.action))
                const execOp = yield* claimNextExecOpInTx(accountId, hostId, blockNewWork, curNow)
                const execOutcome = blockNewWork
                  ? { claimed: null, refusedTopics: [] as ReadonlyArray<string> }
                  : yield* claimNextExecInTx(host, curNow)
                if (execOutcome.refusedTopics.length > 0) {
                  yield* coordinator.invalidateTopics(execOutcome.refusedTopics)
                }
                if (control !== null || execOp !== null || execOutcome.claimed !== null) {
                  yield* coordinator.invalidateTopics([desktopHostPendingTopic(accountId, hostId)])
                  return {
                    request: execOutcome.claimed,
                    epoch: host.epoch,
                    ...(execOp !== null ? { execOp } : {}),
                    ...(control !== null ? { control } : {})
                  } satisfies DesktopHostPollResponse
                }
                return null
              })
            )
            .pipe(Effect.orElseSucceed(() => null))
        })

        const immediate = yield* tryClaimOnce
        if (immediate !== null) return immediate

        const waitMs = Math.max(0, Math.min(20_000, Math.floor(opts?.waitMs ?? 15_000)))
        if (waitMs === 0) {
          const curHost = (yield* getHostRow(accountId, hostId)) ?? initialHost
          return { request: null, epoch: curHost.epoch }
        }

        const woken = yield* coordinator.waitForTopicWakeup(
          desktopHostPendingTopic(accountId, hostId),
          waitMs,
          tryClaimOnce
        )
        if (Option.isSome(woken)) {
          return woken.value
        }

        const endNow = Math.round(yield* currentEpochOrClockMs)
        yield* db
          .exec(
            `UPDATE ${q("desktop_hosts")} SET ${q("last_seen_ms")} = ? WHERE ${q("account_id")} = ? AND ${q("host_id")} = ?`,
            [endNow, accountId, hostId],
            { role: "write" }
          )
          .pipe(Effect.ignore)
        const finalHost = (yield* getHostRow(accountId, hostId)) ?? initialHost
        return { request: null, epoch: finalHost.epoch }
      }),

    submitExecResult: (accountId, hostId, requestId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const existingRows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_execs")} WHERE ${q("exec_id")} = ? LIMIT 1`,
            [requestId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const existingRaw = existingRows[0]
        if (!existingRaw) {
          return yield* Effect.fail(makeHostError("not_found", "Execution request not found.", 404))
        }
        const existing = decodeRowFromSql<Record<string, unknown>>(desktopExecsTable, existingRaw)
        if (existing["accountId"] !== accountId || existing["hostId"] !== hostId) {
          return yield* Effect.fail(makeHostError("not_found", "Execution request not found.", 404))
        }

        const now = Math.round(yield* currentEpochOrClockMs)
        const rawStdout = req.stdout ?? ""
        const stdoutByteLen = Buffer.byteLength(rawStdout, "utf8")
        const errClamped = clampText(req.stderr)

        let inlineStdout = rawStdout
        let stdoutStorageId: string | undefined =
          (req as { readonly stdoutStorageId?: string | undefined }).stdoutStorageId?.trim() ||
          undefined
        let outTruncated = false

        if (stdoutByteLen > NIP_TERM_MAX_OUTPUT_BYTES && blobRegistry) {
          const blob = yield* blobRegistry
            .putBlob({
              accountId,
              contentType: "text/plain; charset=utf-8",
              bytes: Buffer.from(rawStdout, "utf8"),
              createdAtMs: now
            })
            .pipe(Effect.mapError(mapSqlErr))
          stdoutStorageId = blob.blobId
          inlineStdout = ""
        } else if (stdoutByteLen > NIP_TERM_MAX_OUTPUT_BYTES) {
          const clamped = clampText(rawStdout)
          inlineStdout = clamped.text
          outTruncated = clamped.truncated
        }

        const durationMs = Math.max(
          0,
          Math.floor(req.durationMs ?? now - Number(existing["createdMs"]))
        )
        const truncated = Boolean(req.truncated || outTruncated || errClamped.truncated)

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* db.exec(
                `UPDATE ${q("desktop_hosts")} SET ${q("last_seen_ms")} = ?, ${q("updated_ms")} = ? WHERE ${q("account_id")} = ? AND ${q("host_id")} = ?`,
                [now, now, accountId, hostId],
                { role: "write" }
              )
              yield* upsertDomainDoc(
                db,
                desktopExecsTable,
                {
                  ...existing,
                  status: req.status,
                  exitCode: req.exitCode ?? null,
                  signal: req.signal ?? null,
                  stdout: inlineStdout,
                  ...(stdoutStorageId !== undefined ? { stdoutStorageId } : {}),
                  stderr: errClamped.text,
                  truncated,
                  durationMs,
                  ...(req.refusalCode !== undefined && req.refusalCode !== null
                    ? { refusalCode: req.refusalCode }
                    : {}),
                  ...(req.error !== undefined && req.error !== null ? { error: req.error } : {}),
                  completedMs: now
                },
                { nowMs: now }
              )
              yield* coordinator.invalidateTopics([
                desktopExecTopic(accountId, requestId),
                desktopHostPendingTopic(accountId, hostId)
              ])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        return { ok: true }
      }),

    execCommand: (accountId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const command = req.command.trim()
        if (command.length === 0 || command.length > 16_384) {
          return yield* Effect.fail(
            makeHostError("malformed", "Command must be 1..16384 characters.", 400)
          )
        }
        const now = Math.round(yield* currentEpochOrClockMs)
        const hostRows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_hosts")} WHERE ${q("account_id")} = ?`,
            [accountId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const acctHosts = hostRows.map((r) => {
          const h = decodeRowFromSql<HostDoc>(desktopHostsTable, r)
          return {
            ...h,
            id: h.hostId,
            online: now - h.lastSeenMs <= NIP_REACH_PRESENCE_TTL_MS
          }
        })

        const resolved = resolveDesktopHostSelector(acctHosts, req.hostId)
        if (!resolved.ok) {
          const isAmbiguous = resolved.reason === "ambiguous"
          const names = resolved.candidates
            .map((c) => `${c.label || c.hostname || c.id.slice(0, 12)} (${c.id.slice(0, 12)})`)
            .join(", ")
          const code: DesktopRefusalCode = isAmbiguous ? "malformed" : "offline"
          const msg = isAmbiguous
            ? `Ambiguous desktop host selector '${req.hostId ?? ""}'. Matching hosts: ${names}.`
            : acctHosts.length > 0 && req.hostId
              ? `Desktop host '${req.hostId}' not found. Available hosts: ${names}.`
              : "No connected desktop host found for this account."
          yield* recordAudit({
            accountId,
            hostId: req.hostId ?? "",
            grantId: req.grantId ?? "",
            execId: "",
            action: "refuse",
            command: command.slice(0, 240),
            cwd: req.cwd ?? "",
            outcome: "refused",
            refusalCode: code,
            exitCode: null,
            durationMs: 0,
            createdMs: now
          })
          return yield* Effect.fail(makeHostError(code, msg, isAmbiguous ? 400 : 503))
        }

        const host = resolved.host
        const isConsultRead = command.startsWith(DESKTOP_CONSULT_READ_COMMAND_PREFIX)
        const requiredRight: DesktopHostRight = isConsultRead ? "consult_read" : "terminal"

        let grant: DesktopGrantRecord | null = null
        if (req.grantId && req.grantId.trim().length > 0) {
          const gRows = yield* db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_grants")} WHERE ${q("grant_id")} = ? LIMIT 1`,
              [req.grantId.trim()],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
          const found = gRows[0] ? decodeGrantDoc(gRows[0]) : null
          if (found && found.accountId === accountId && found.hostId === host.hostId) {
            grant = found
          }
        } else {
          const active = yield* loadActiveGrantsForHost(accountId, host.hostId, host.epoch, now)
          grant = active.find((g) => g.rights.includes(requiredRight)) ?? null
        }

        const resolvedCwdRaw =
          req.cwd && req.cwd.trim().length > 0
            ? req.cwd.trim()
            : (grant?.workspaceRoots[0] ?? host.workspaceRoots[0] ?? (isConsultRead ? "/" : ""))
        const normCwd = normalizePosixPath(resolvedCwdRaw)
        if (!normCwd) {
          yield* recordAudit({
            accountId,
            hostId: host.hostId,
            grantId: grant?.id ?? req.grantId ?? "",
            execId: "",
            action: "refuse",
            command: command.slice(0, 240),
            cwd: resolvedCwdRaw,
            outcome: "refused",
            refusalCode: "outside_workspace",
            exitCode: null,
            durationMs: 0,
            createdMs: now
          })
          return yield* Effect.fail(
            makeHostError(
              "outside_workspace",
              "Working directory must be an absolute path inside an admitted workspace root.",
              403
            )
          )
        }

        const check = validateGrantAdmission({
          hostEpoch: host.epoch,
          hostLastSeenMs: host.lastSeenMs,
          hostRoots: host.workspaceRoots,
          grant,
          requestedEpoch: req.epoch,
          cwd: normCwd,
          nowMs: now,
          requiredRight,
          skipWorkspaceRootCheck: isConsultRead
        })
        if (!check.ok) {
          yield* recordAudit({
            accountId,
            hostId: host.hostId,
            grantId: grant?.id ?? req.grantId ?? "",
            execId: "",
            action: "refuse",
            command: command.slice(0, 240),
            cwd: normCwd,
            outcome: "refused",
            refusalCode: check.code,
            exitCode: null,
            durationMs: 0,
            createdMs: now
          })
          return yield* Effect.fail(makeHostError(check.code, check.message, check.status))
        }

        const timeoutMs = clampExecTimeoutMs(req.timeoutMs)
        const requestId = randomUUID()

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(
                db,
                desktopExecsTable,
                {
                  _id: `dexc_${requestId}`,
                  _creationTime: now,
                  accountId,
                  hostId: host.hostId,
                  execId: requestId,
                  grantId: grant!.id,
                  epoch: host.epoch,
                  status: "pending",
                  command,
                  cwd: normCwd,
                  timeoutMs,
                  exitCode: null,
                  signal: null,
                  stdout: "",
                  stderr: "",
                  truncated: false,
                  createdMs: now
                },
                { nowMs: now }
              )
              yield* coordinator.invalidateTopics([desktopHostPendingTopic(accountId, host.hostId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const resOpt = yield* coordinator.waitForTopicWakeup(
          desktopExecTopic(accountId, requestId),
          timeoutMs + 5_000,
          readCompletedExec(accountId, requestId)
        )

        const finishNow = Math.round(yield* currentEpochOrClockMs)
        let res: DesktopExecResult
        if (Option.isSome(resOpt)) {
          res = resOpt.value
        } else {
          const timeoutMsg = `Desktop command timed out after ${timeoutMs}ms`
          yield* db
            .exec(
              `UPDATE ${q("desktop_execs")}
               SET ${q("status")} = 'timeout',
                   ${q("stderr")} = ?,
                   ${q("refusal_code")} = 'timeout',
                   ${q("error")} = ?,
                   ${q("duration_ms")} = ?,
                   ${q("completed_ms")} = ?,
                   ${q("updated_at_ms")} = ?
               WHERE ${q("exec_id")} = ?`,
              [timeoutMsg, timeoutMsg, Math.max(0, finishNow - now), finishNow, finishNow, requestId],
              { role: "write" }
            )
            .pipe(Effect.ignore)
          res = {
            requestId,
            hostId: host.hostId,
            grantId: grant!.id,
            epoch: host.epoch,
            status: "timeout",
            exitCode: null,
            signal: null,
            stdout: "",
            stderr: timeoutMsg,
            truncated: false,
            durationMs: Math.max(0, finishNow - now),
            refusalCode: "timeout",
            error: timeoutMsg
          }
        }

        yield* recordAudit({
          accountId,
          hostId: host.hostId,
          grantId: grant!.id,
          execId: requestId,
          action: "exec",
          command: command.slice(0, 240),
          cwd: normCwd,
          outcome: res.status,
          refusalCode: res.refusalCode ?? "",
          exitCode: res.exitCode,
          durationMs: res.durationMs,
          createdMs: finishNow
        })

        if (res.status === "refused") {
          return yield* Effect.fail(
            makeHostError(
              res.refusalCode ?? "forbidden",
              res.error || res.stderr || "Desktop host refused command.",
              403
            )
          )
        }
        if (res.status === "timeout") {
          return yield* Effect.fail(
            makeHostError("timeout", res.error || "Desktop command timed out.", 504)
          )
        }
        return res
      }),

    ...execAndControlOps
  }
}
