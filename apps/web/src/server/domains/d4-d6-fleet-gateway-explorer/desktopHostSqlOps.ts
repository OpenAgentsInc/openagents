/**
 * Domain D4 Detached Exec-Ops & Fleet Control SQL Operations (`#15133`).
 */
import { randomUUID } from "node:crypto"
import type { DbApi } from "@openagentsinc/server-core/server"
import {
  NIP_REACH_PRESENCE_TTL_MS,
  NIP_TERM_MAX_OUTPUT_BYTES,
  normalizePosixPath,
  redactFleetSecrets,
  type DesktopExecOpKind,
  type DesktopExecOpResult,
  type DesktopGrantRecord,
  type DesktopHostControlAction,
  type DesktopHostControlStatus,
  type DesktopRefusalCode
} from "@openagentsinc/shared/desktop-host.ts"
import { Clock, Effect, Option } from "effect"
import {
  decodeRowFromSql,
  desktopControlCommandsTable,
  desktopExecOpsTable,
  desktopHostsTable
} from "../../db/index.ts"
import { upsertDomainDoc } from "./dbBootstrap.ts"
import type { DesktopHostError } from "../../DesktopHostHub.ts"
import {
  desktopControlTopic,
  desktopExecOpTopic,
  desktopHostPendingTopic,
  desktopHostsAccountTopic,
  type DesktopRealtimeCoordinator
} from "./d4LiveQueries.ts"
import {
  clampDetachedTimeoutMs,
  clampText,
  CONTROL_LOGS_MAX_BYTES,
  decodeControlDoc,
  decodeGrantDoc,
  docToControlAudit,
  docToControlCommand,
  docToControlResult,
  normalizeRefusalCode,
  validateGrantAdmission,
  type CoreDesktopHostHubMethods,
  type HostDoc
} from "./desktopHostSqlCodecs.ts"

export type DesktopHostExecAndControlOps = Pick<
  CoreDesktopHostHubMethods,
  | "startExecOp"
  | "pollExecOp"
  | "killExecOp"
  | "submitExecOpResult"
  | "dispatchControlCommand"
  | "submitControlResult"
  | "listControlAudit"
>

export interface DesktopHostSqlOpsContext {
  readonly db: DbApi
  readonly coordinator: DesktopRealtimeCoordinator
  readonly ensureReady: Effect.Effect<void, DesktopHostError>
  readonly mapSqlErr: (err: unknown) => DesktopHostError
  readonly makeHostError: (
    code: DesktopRefusalCode,
    message: string,
    status?: number
  ) => DesktopHostError
  readonly getHostRow: (accountId: string, hostId: string) => Effect.Effect<HostDoc | null>
  readonly requireOwnedHost: (
    accountId: string,
    hostId: string
  ) => Effect.Effect<HostDoc, DesktopHostError>
  readonly loadActiveGrantsForHost: (
    accountId: string,
    hostId: string,
    epoch: number,
    nowMs: number
  ) => Effect.Effect<ReadonlyArray<DesktopGrantRecord>>
  readonly recordAudit: (entry: {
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
  }) => Effect.Effect<void>
}

export const makeDesktopHostExecAndControlOps = (
  ctx: DesktopHostSqlOpsContext
): DesktopHostExecAndControlOps => {
  const {
    db,
    coordinator,
    ensureReady,
    mapSqlErr,
    makeHostError,
    getHostRow,
    requireOwnedHost,
    loadActiveGrantsForHost,
    recordAudit
  } = ctx
  const q = db.quoteIdent

  const readCompletedExecOp = (
    accountId: string,
    requestId: string
  ): Effect.Effect<DesktopExecOpResult | null> =>
    Effect.gen(function* () {
      const rows = yield* db
        .query<Record<string, unknown>>(
          `SELECT * FROM ${q("desktop_exec_ops")} WHERE ${q("request_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
          [requestId, accountId],
          { role: "write" }
        )
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
      const raw = rows[0]
      if (!raw) return null
      const d = decodeRowFromSql<Record<string, unknown>>(desktopExecOpsTable, raw)
      if (d["status"] !== "completed") return null
      return {
        ok: Boolean(d["resultOk"]),
        requestId,
        hostId: String(d["hostId"]),
        op: d["op"] as DesktopExecOpKind,
        handle: String(d["resultHandle"] ?? d["handle"] ?? ""),
        status: String(d["resultStatus"] ?? "failed"),
        running: Boolean(d["resultRunning"]),
        exitCode:
          d["resultExitCode"] === null || d["resultExitCode"] === undefined
            ? null
            : Number(d["resultExitCode"]),
        stdout: String(d["resultStdout"] ?? ""),
        stderr: String(d["resultStderr"] ?? ""),
        cursor: Number(d["resultCursor"] ?? 0),
        stderrCursor: Number(d["resultStderrCursor"] ?? 0),
        logHead: Number(d["resultLogHead"] ?? 0),
        stderrHead: Number(d["resultStderrHead"] ?? 0),
        hasMore: Boolean(d["resultHasMore"]),
        eof: Boolean(d["resultEof"]),
        reset: Boolean(d["resultReset"]),
        pid: Number(d["resultPid"] ?? 0),
        startedAtMs: Number(d["resultStartedAtMs"] ?? 0),
        endedAtMs: Number(d["resultEndedAtMs"] ?? 0),
        durationMs: Number(d["resultDurationMs"] ?? 0),
        ...(d["resultRefusalCode"] !== undefined && d["resultRefusalCode"] !== null
          ? { refusalCode: String(d["resultRefusalCode"]) }
          : {}),
        ...(d["resultError"] !== undefined && d["resultError"] !== null
          ? { error: String(d["resultError"]) }
          : {})
      }
    })

  return {
    startExecOp: (accountId, hostId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const host = yield* requireOwnedHost(accountId, hostId)
        const command = req.command.trim()
        if (command.length === 0 || command.length > 16_384) {
          return yield* Effect.fail(
            makeHostError("malformed", "Command must be 1..16384 characters.", 400)
          )
        }
        if (host.drainState === "draining" || host.drainState === "drained") {
          return yield* Effect.fail(
            makeHostError("draining", "Desktop host is draining; not accepting new runs.", 409)
          )
        }
        const now = Math.round(yield* Effect.map(Clock.currentTimeMillis, (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))))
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
          grant = active.find((g) => g.rights.includes("terminal")) ?? null
        }

        const resolvedCwdRaw =
          req.cwd && req.cwd.trim().length > 0
            ? req.cwd.trim()
            : (grant?.workspaceRoots[0] ?? host.workspaceRoots[0] ?? "")
        const normCwd = normalizePosixPath(resolvedCwdRaw)
        if (!normCwd) {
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
          nowMs: now
        })
        if (!check.ok) {
          return yield* Effect.fail(makeHostError(check.code, check.message, check.status))
        }

        const requestId = randomUUID()
        const timeoutMs = clampDetachedTimeoutMs(req.timeoutMs)
        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(
                db,
                desktopExecOpsTable,
                {
                  _id: `dxop_${requestId}`,
                  _creationTime: now,
                  accountId,
                  hostId: host.hostId,
                  requestId,
                  op: "start_exec",
                  grantId: grant!.id,
                  epoch: host.epoch,
                  status: "pending",
                  command,
                  cwd: normCwd,
                  ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                  ...(req.handle !== undefined && req.handle.trim().length > 0
                    ? { handle: req.handle.trim() }
                    : {}),
                  createdMs: now
                },
                { nowMs: now }
              )
              yield* coordinator.invalidateTopics([desktopHostPendingTopic(accountId, host.hostId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
        if (waitMs === 0) {
          return {
            queued: true as const,
            ok: true as const,
            requestId,
            hostId: host.hostId,
            op: "start_exec" as const
          }
        }
        const resOpt = yield* coordinator.waitForTopicWakeup(
          desktopExecOpTopic(accountId, requestId),
          waitMs,
          readCompletedExecOp(accountId, requestId)
        )
        const res = Option.getOrNull(resOpt)
        if (res === null) {
          return yield* Effect.fail(
            makeHostError("timeout", `Desktop start_exec timed out after ${waitMs}ms.`, 504)
          )
        }
        if (res.status === "refused") {
          const code = normalizeRefusalCode(res.refusalCode)
          return yield* Effect.fail(
            makeHostError(
              code,
              res.error || "Desktop host refused start_exec.",
              code === "draining" ? 409 : 403
            )
          )
        }
        return res
      }),

    pollExecOp: (accountId, hostId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const host = yield* requireOwnedHost(accountId, hostId)
        const handle = req.handle.trim()
        if (handle.length === 0) {
          return yield* Effect.fail(makeHostError("malformed", "handle is required.", 400))
        }
        const now = Math.round(yield* Effect.map(Clock.currentTimeMillis, (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))))
        if (now - host.lastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
          return yield* Effect.fail(
            makeHostError("offline", "Desktop host presence is stale / offline.", 503)
          )
        }
        const opKind: DesktopExecOpKind = req.stream ? "stream_exec" : "poll_exec"
        const requestId = randomUUID()
        const activeGrants = yield* loadActiveGrantsForHost(accountId, host.hostId, host.epoch, now)
        const grantId =
          req.grantId && req.grantId.trim().length > 0
            ? req.grantId.trim()
            : (activeGrants[0]?.id ?? "")

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(
                db,
                desktopExecOpsTable,
                {
                  _id: `dxop_${requestId}`,
                  _creationTime: now,
                  accountId,
                  hostId: host.hostId,
                  requestId,
                  op: opKind,
                  grantId,
                  epoch: req.epoch ?? host.epoch,
                  status: "pending",
                  handle,
                  ...(req.cursor !== undefined && Number.isFinite(req.cursor)
                    ? { cursor: Math.max(0, Math.floor(req.cursor)) }
                    : {}),
                  ...(req.stderrCursor !== undefined && Number.isFinite(req.stderrCursor)
                    ? { stderrCursor: Math.max(0, Math.floor(req.stderrCursor)) }
                    : {}),
                  ...(req.maxBytes !== undefined && Number.isFinite(req.maxBytes) && req.maxBytes > 0
                    ? { maxBytes: Math.min(NIP_TERM_MAX_OUTPUT_BYTES, Math.floor(req.maxBytes)) }
                    : {}),
                  createdMs: now
                },
                { nowMs: now }
              )
              yield* coordinator.invalidateTopics([desktopHostPendingTopic(accountId, host.hostId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
        if (waitMs === 0) {
          return {
            queued: true as const,
            ok: true as const,
            requestId,
            hostId: host.hostId,
            op: opKind
          }
        }
        const resOpt = yield* coordinator.waitForTopicWakeup(
          desktopExecOpTopic(accountId, requestId),
          waitMs,
          readCompletedExecOp(accountId, requestId)
        )
        const res = Option.getOrNull(resOpt)
        if (res === null) {
          return yield* Effect.fail(
            makeHostError("timeout", `Desktop ${opKind} timed out after ${waitMs}ms.`, 504)
          )
        }
        return res
      }),

    killExecOp: (accountId, hostId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const host = yield* requireOwnedHost(accountId, hostId)
        const handle = req.handle.trim()
        if (handle.length === 0) {
          return yield* Effect.fail(makeHostError("malformed", "handle is required.", 400))
        }
        const now = Math.round(yield* Effect.map(Clock.currentTimeMillis, (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))))
        if (now - host.lastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
          return yield* Effect.fail(
            makeHostError("offline", "Desktop host presence is stale / offline.", 503)
          )
        }
        const requestId = randomUUID()
        const activeGrants = yield* loadActiveGrantsForHost(accountId, host.hostId, host.epoch, now)
        const grantId =
          req.grantId && req.grantId.trim().length > 0
            ? req.grantId.trim()
            : (activeGrants[0]?.id ?? "")

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(
                db,
                desktopExecOpsTable,
                {
                  _id: `dxop_${requestId}`,
                  _creationTime: now,
                  accountId,
                  hostId: host.hostId,
                  requestId,
                  op: "kill_exec",
                  grantId,
                  epoch: req.epoch ?? host.epoch,
                  status: "pending",
                  handle,
                  createdMs: now
                },
                { nowMs: now }
              )
              yield* coordinator.invalidateTopics([desktopHostPendingTopic(accountId, host.hostId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const waitMs = Math.max(0, Math.min(60_000, Math.floor(req.waitMs ?? 15_000)))
        if (waitMs === 0) {
          return {
            queued: true as const,
            ok: true as const,
            requestId,
            hostId: host.hostId,
            op: "kill_exec" as const
          }
        }
        const resOpt = yield* coordinator.waitForTopicWakeup(
          desktopExecOpTopic(accountId, requestId),
          waitMs,
          readCompletedExecOp(accountId, requestId)
        )
        const res = Option.getOrNull(resOpt)
        if (res === null) {
          return yield* Effect.fail(
            makeHostError("timeout", `Desktop kill_exec timed out after ${waitMs}ms.`, 504)
          )
        }
        return res
      }),

    submitExecOpResult: (accountId, hostId, requestId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const rows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_exec_ops")} WHERE ${q("request_id")} = ? LIMIT 1`,
            [requestId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const raw = rows[0]
        if (!raw) {
          return yield* Effect.fail(
            makeHostError("not_found", "Detached exec request not found.", 404)
          )
        }
        const existing = decodeRowFromSql<Record<string, unknown>>(desktopExecOpsTable, raw)
        if (existing["accountId"] !== accountId || existing["hostId"] !== hostId) {
          return yield* Effect.fail(
            makeHostError("not_found", "Detached exec request not found.", 404)
          )
        }

        const now = Math.round(yield* Effect.map(Clock.currentTimeMillis, (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))))
        const out = clampText(req.stdout)
        const err = clampText(req.stderr)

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
                desktopExecOpsTable,
                {
                  ...existing,
                  status: "completed",
                  completedMs: now,
                  resultOk: req.ok,
                  resultHandle: req.handle ?? String(existing["handle"] ?? ""),
                  resultStatus: req.status,
                  resultRunning: req.running ?? req.status === "running",
                  resultExitCode: req.exitCode ?? null,
                  resultStdout: out.text,
                  resultStderr: err.text,
                  resultCursor: req.cursor ?? 0,
                  resultStderrCursor: req.stderrCursor ?? 0,
                  resultLogHead: req.logHead ?? 0,
                  resultStderrHead: req.stderrHead ?? 0,
                  resultHasMore: req.hasMore ?? false,
                  resultEof: req.eof ?? false,
                  resultReset: req.reset ?? false,
                  resultPid: req.pid ?? 0,
                  resultStartedAtMs: req.startedAtMs ?? 0,
                  resultEndedAtMs: req.endedAtMs ?? 0,
                  resultDurationMs: req.durationMs ?? 0,
                  ...(req.refusalCode !== undefined ? { resultRefusalCode: req.refusalCode } : {}),
                  ...(req.error !== undefined ? { resultError: req.error } : {})
                },
                { nowMs: now }
              )
              yield* coordinator.invalidateTopics([desktopExecOpTopic(accountId, requestId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        return { ok: true as const }
      }),

    dispatchControlCommand: (accountId, hostId, actor, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        yield* requireOwnedHost(accountId, hostId)
        const now = Math.round(yield* Effect.map(Clock.currentTimeMillis, (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))))
        const commandId = randomUUID()
        const cleanActor = actor.trim().slice(0, 128) || accountId
        const cleanReason = redactFleetSecrets((req.reason ?? "").trim()).slice(0, 512)
        const manifestJson =
          req.manifest !== undefined
            ? typeof req.manifest === "string"
              ? req.manifest
              : JSON.stringify(req.manifest)
            : undefined
        const manifestIsString =
          req.manifest !== undefined ? typeof req.manifest === "string" : undefined
        const cappedMaxBytes =
          req.maxBytes !== undefined && Number.isFinite(req.maxBytes) && req.maxBytes > 0
            ? Math.min(CONTROL_LOGS_MAX_BYTES, Math.floor(req.maxBytes))
            : undefined
        const cappedDrainTimeout =
          req.drainTimeoutMs !== undefined &&
          Number.isFinite(req.drainTimeoutMs) &&
          req.drainTimeoutMs >= 0
            ? Math.floor(req.drainTimeoutMs)
            : undefined

        const commandDoc: Record<string, unknown> = {
          _id: `dccm_${commandId}`,
          _creationTime: now,
          accountId,
          hostId,
          commandId,
          actor: cleanActor,
          action: req.action,
          reason: cleanReason,
          ...(manifestJson !== undefined ? { manifestJson } : {}),
          ...(manifestIsString !== undefined ? { manifestIsString } : {}),
          ...(req.manifestUrl !== undefined ? { manifestUrl: req.manifestUrl } : {}),
          ...(cappedMaxBytes !== undefined ? { maxBytes: cappedMaxBytes } : {}),
          ...(cappedDrainTimeout !== undefined ? { drainTimeoutMs: cappedDrainTimeout } : {}),
          status: "queued",
          requestedAt: now
        }

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertDomainDoc(db, desktopControlCommandsTable, commandDoc, { nowMs: now })
              yield* recordAudit({
                accountId,
                hostId,
                grantId: "",
                execId: commandId,
                action: `control_${req.action}`,
                command: cleanReason.slice(0, 240),
                cwd: cleanActor,
                outcome: "queued",
                refusalCode: "",
                exitCode: null,
                durationMs: null,
                createdMs: now
              })
              yield* coordinator.invalidateTopics([desktopHostPendingTopic(accountId, hostId)])
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        const initialCommand = docToControlCommand(commandDoc)
        const waitMs =
          req.waitMs !== undefined && Number.isFinite(req.waitMs) && req.waitMs > 0
            ? Math.min(30_000, Math.floor(req.waitMs))
            : 0

        if (waitMs === 0) {
          return {
            ok: true,
            commandId,
            status: "queued" as const,
            command: initialCommand,
            audit: docToControlAudit(commandDoc)
          }
        }

        const readTerminalCtrl = Effect.gen(function* () {
          const rows = yield* db
            .query<Record<string, unknown>>(
              `SELECT * FROM ${q("desktop_control_commands")} WHERE ${q("command_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
              [commandId, accountId],
              { role: "write" }
            )
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
          if (!rows[0]) return null
          const d = decodeControlDoc(rows[0])
          if (d["status"] === "completed" || d["status"] === "failed") {
            return {
              status: d["status"] as DesktopHostControlStatus,
              audit: docToControlAudit(d),
              result: docToControlResult(d)
            }
          }
          return null
        })

        const terminalOpt = yield* coordinator.waitForTopicWakeup(
          desktopControlTopic(accountId, commandId),
          waitMs,
          readTerminalCtrl
        )

        if (Option.isSome(terminalOpt)) {
          const t = terminalOpt.value
          return {
            ok: t.result.ok,
            commandId,
            status: t.status,
            command: initialCommand,
            audit: t.audit,
            result: t.result
          }
        }

        const latestRows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_control_commands")} WHERE ${q("command_id")} = ? LIMIT 1`,
            [commandId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        const latestDoc = latestRows[0] ? decodeControlDoc(latestRows[0]) : commandDoc
        return {
          ok: true,
          commandId,
          status: latestDoc["status"] as DesktopHostControlStatus,
          command: initialCommand,
          audit: docToControlAudit(latestDoc)
        }
      }),

    submitControlResult: (accountId, hostId, commandId, req) =>
      Effect.gen(function* () {
        yield* ensureReady
        const rows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_control_commands")} WHERE ${q("command_id")} = ? LIMIT 1`,
            [commandId],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        if (!rows[0]) {
          return yield* Effect.fail(
            makeHostError("not_found", `Control command '${commandId}' not found.`, 404)
          )
        }
        const existing = decodeControlDoc(rows[0])
        if (existing["accountId"] !== accountId || existing["hostId"] !== hostId) {
          return yield* Effect.fail(
            makeHostError("not_found", `Control command '${commandId}' not found.`, 404)
          )
        }

        const now = Math.round(yield* Effect.map(Clock.currentTimeMillis, (ms) => (ms < 1_000_000_000 ? Date.now() : Math.round(ms))))
        const redactedLogs =
          req.logs !== undefined
            ? clampText(redactFleetSecrets(req.logs), CONTROL_LOGS_MAX_BYTES).text
            : undefined
        const redactedCrash =
          req.lastCrashSummary !== undefined
            ? redactFleetSecrets(req.lastCrashSummary.trim()).slice(0, 2048)
            : undefined
        const redactedError =
          req.error !== undefined ? redactFleetSecrets(req.error.trim()).slice(0, 1024) : undefined

        const out = yield* db
          .transaction(
            Effect.gen(function* () {
              const host = yield* getHostRow(accountId, hostId)
              if (host) {
                yield* upsertDomainDoc(
                  db,
                  desktopHostsTable,
                  {
                    ...host,
                    ...(req.daemonVersion !== undefined && req.daemonVersion.trim().length > 0
                      ? { daemonVersion: req.daemonVersion.trim().slice(0, 64) }
                      : {}),
                    ...(req.stagedVersion !== undefined
                      ? { stagedVersion: req.stagedVersion.trim().slice(0, 64) }
                      : {}),
                    ...(req.drainState !== undefined ? { drainState: req.drainState } : {}),
                    ...(req.updateStatus !== undefined ? { updateStatus: req.updateStatus } : {}),
                    ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
                    lastSeenMs: now,
                    updatedMs: now
                  },
                  { nowMs: now }
                )
              }

              const alreadyTerminal =
                existing["status"] === "completed" || existing["status"] === "failed"
              if (alreadyTerminal) {
                return {
                  ok: true as const,
                  audit: docToControlAudit(existing),
                  result: docToControlResult(existing)
                }
              }

              const finalStatus: DesktopHostControlStatus = req.ok ? "completed" : "failed"
              const finalAction = (req.action ?? existing["action"]) as DesktopHostControlAction
              const updatedDoc: Record<string, unknown> = {
                ...existing,
                action: finalAction,
                status: finalStatus,
                completedAt: now,
                ok: req.ok,
                ...(req.outcome !== undefined ? { outcome: req.outcome.slice(0, 256) } : {}),
                ...(req.daemonVersion !== undefined && req.daemonVersion.trim().length > 0
                  ? { daemonVersion: req.daemonVersion.trim().slice(0, 64) }
                  : {}),
                ...(req.stagedVersion !== undefined
                  ? { stagedVersion: req.stagedVersion.trim().slice(0, 64) }
                  : {}),
                ...(req.drainState !== undefined ? { drainState: req.drainState } : {}),
                ...(req.updateStatus !== undefined ? { updateStatus: req.updateStatus } : {}),
                ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
                ...(redactedLogs !== undefined ? { logs: redactedLogs } : {}),
                ...(redactedError !== undefined ? { error: redactedError } : {}),
                ...(req.auditTs !== undefined ? { auditTs: req.auditTs } : {})
              }
              yield* upsertDomainDoc(db, desktopControlCommandsTable, updatedDoc, { nowMs: now })
              yield* recordAudit({
                accountId,
                hostId,
                grantId: "",
                execId: commandId,
                action: `control_${finalAction}`,
                command: String(existing["reason"] ?? "").slice(0, 240),
                cwd: String(existing["actor"] ?? ""),
                outcome:
                  typeof updatedDoc["outcome"] === "string" ? updatedDoc["outcome"] : finalStatus,
                refusalCode: req.ok ? "" : "failed",
                exitCode: req.ok ? 0 : 1,
                durationMs: Math.max(0, now - Number(existing["requestedAt"])),
                createdMs: now
              })
              yield* coordinator.invalidateTopics([
                desktopControlTopic(accountId, commandId),
                desktopHostsAccountTopic(accountId)
              ])
              return {
                ok: true as const,
                audit: docToControlAudit(updatedDoc),
                result: docToControlResult(updatedDoc)
              }
            })
          )
          .pipe(Effect.mapError(mapSqlErr))

        return out
      }),

    listControlAudit: (accountId, hostId, opts) =>
      Effect.gen(function* () {
        yield* ensureReady
        yield* requireOwnedHost(accountId, hostId)
        const limit =
          opts?.limit !== undefined && Number.isFinite(opts.limit) && opts.limit > 0
            ? Math.min(200, Math.floor(opts.limit))
            : 50
        const rows = yield* db
          .query<Record<string, unknown>>(
            `SELECT * FROM ${q("desktop_control_commands")}
             WHERE ${q("account_id")} = ? AND ${q("host_id")} = ?
             ORDER BY ${q("requested_at")} DESC, ${q("id")} DESC LIMIT ?`,
            [accountId, hostId, limit],
            { role: "write" }
          )
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Record<string, unknown>>))
        return {
          hostId,
          entries: rows.map((r) => docToControlAudit(decodeControlDoc(r)))
        }
      })
  }
}
