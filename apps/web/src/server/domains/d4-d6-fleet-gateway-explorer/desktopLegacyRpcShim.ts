/**
 * Structural legacy RPC shim for `@deprecated DesktopHostHub.makeConvex` so
 * unowned tests (`WorkspaceProxy.test.ts`, `WebConvexMigration.test.ts`) keep
 * compiling until `EC-M2b`/`EC-M2d` land.
 */
import { randomUUID } from "node:crypto"
import {
  DESKTOP_CONSULT_READ_COMMAND_PREFIX,
  isPathWithinWorkspaceRoots,
  NIP_REACH_PRESENCE_TTL_MS,
  NIP_TERM_DEFAULT_TIMEOUT_MS,
  NIP_TERM_MAX_TIMEOUT_MS,
  normalizePosixPath,
  resolveDesktopHostSelector,
  type DesktopAuditEntry,
  type DesktopExecResult,
  type DesktopGrantRecord,
  type DesktopHostPresence,
  type DesktopHostRight,
  type DesktopRefusalCode
} from "@openagentsinc/shared/desktop-host.ts"
import { Clock, Effect } from "effect"
import type { DesktopHostError } from "../../DesktopHostHub.ts"
import type { CoreDesktopHostHubMethods } from "./desktopHostSqlStore.ts"

export interface LegacyDesktopRpcError {
  readonly message: string
  readonly status?: number | undefined
}

export interface LegacyDesktopRpcClient {
  readonly query: <A = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<A, LegacyDesktopRpcError>
  readonly mutation: <A = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<A, LegacyDesktopRpcError>
  readonly watchDesktopExec?: (opts: {
    readonly accountId: string
    readonly execId: string
    readonly timeoutMs: number
  }) => Effect.Effect<object | null, LegacyDesktopRpcError>
}

export const makeLegacyDesktopRpcCore = (
  client: LegacyDesktopRpcClient,
  makeHostError: (
    code: DesktopRefusalCode,
    message: string,
    status?: number
  ) => DesktopHostError
): CoreDesktopHostHubMethods => {
  const mapErr = (err: LegacyDesktopRpcError): DesktopHostError =>
    makeHostError("malformed", `DesktopHostHub RPC error: ${err.message}`, err.status ?? 502)

  const docToGrant = (doc: Record<string, unknown>): DesktopGrantRecord => ({
    id: String(doc["grantId"]),
    accountId: String(doc["accountId"]),
    hostId: String(doc["hostId"]),
    rights: Array.isArray(doc["rights"]) ? (doc["rights"] as ReadonlyArray<DesktopHostRight>) : [],
    workspaceRoots: Array.isArray(doc["workspaceRoots"])
      ? (doc["workspaceRoots"] as ReadonlyArray<string>)
      : [],
    epoch: Number(doc["epoch"]),
    issuedAtMs: Number(doc["issuedMs"]),
    expiresAtMs: Number(doc["expiresMs"]),
    revokedAtMs:
      doc["revokedMs"] === undefined || doc["revokedMs"] === null
        ? null
        : Number(doc["revokedMs"])
  })

  const summaryToPresence = (s: Record<string, unknown>): DesktopHostPresence => {
    const doc = (s["host"] ?? {}) as Record<string, unknown>
    const grants = Array.isArray(s["activeGrants"])
      ? (s["activeGrants"] as ReadonlyArray<Record<string, unknown>>).map(docToGrant)
      : []
    return {
      id: String(doc["hostId"]),
      accountId: String(doc["accountId"]),
      label: String(doc["label"] ?? ""),
      hostname: String(doc["hostname"] ?? ""),
      platform: String(doc["platform"] ?? ""),
      arch: String(doc["arch"] ?? ""),
      generation: Number(doc["generation"] ?? 1),
      epoch: Number(doc["epoch"] ?? 0),
      workspaceRoots: Array.isArray(doc["workspaceRoots"])
        ? (doc["workspaceRoots"] as ReadonlyArray<string>)
        : [],
      capabilities: Array.isArray(doc["capabilities"])
        ? (doc["capabilities"] as ReadonlyArray<string>)
        : [],
      online: Boolean(s["online"]),
      lastSeenMs: Number(doc["lastSeenMs"] ?? 0),
      updatedAtMs: Number(doc["updatedMs"] ?? 0),
      activeGrants: grants
    }
  }

  const listHosts: CoreDesktopHostHubMethods["listHosts"] = (accountId) =>
    client
      .query<{
        readonly hosts: ReadonlyArray<Record<string, unknown>>
        readonly audit: ReadonlyArray<Record<string, unknown>>
      }>("snapshots:listDesktopHostsInternal", { accountId })
      .pipe(
        Effect.map((res) => ({
          hosts: res.hosts.map(summaryToPresence),
          audit: res.audit.map(
            (a, i): DesktopAuditEntry => ({
              id: i + 1,
              accountId: String(a["accountId"] ?? accountId),
              hostId: String(a["hostId"] ?? ""),
              grantId: String(a["grantId"] ?? ""),
              requestId: String(a["execId"] ?? ""),
              action: String(a["action"] ?? ""),
              command: String(a["command"] ?? ""),
              cwd: String(a["cwd"] ?? ""),
              outcome: String(a["outcome"] ?? ""),
              refusalCode: String(a["refusalCode"] ?? ""),
              exitCode: a["exitCode"] === null || a["exitCode"] === undefined ? null : Number(a["exitCode"]),
              durationMs: a["durationMs"] === null || a["durationMs"] === undefined ? null : Number(a["durationMs"]),
              createdAtMs: Number(a["createdMs"] ?? 0)
            })
          )
        })),
        Effect.mapError(mapErr)
      )

  const recordAuditBestEffort = (entry: Record<string, unknown>) =>
    client.mutation("snapshots:recordDesktopAuditInternal", entry).pipe(Effect.ignore)

  const unsupported = (name: string) =>
    Effect.fail(
      makeHostError("malformed", `Legacy DesktopHostHub.makeConvex ${name} is retired.`, 501)
    )

  return {
    mode: "convex",
    registerHost: () => unsupported("registerHost"),
    heartbeatHost: () => unsupported("heartbeatHost"),
    issueGrant: () => unsupported("issueGrant"),
    revokeHost: () => unsupported("revokeHost"),
    listHosts,
    pollPendingExec: () => unsupported("pollPendingExec"),
    submitExecResult: () => unsupported("submitExecResult"),
    startExecOp: () => unsupported("startExecOp"),
    pollExecOp: () => unsupported("pollExecOp"),
    killExecOp: () => unsupported("killExecOp"),
    submitExecOpResult: () => unsupported("submitExecOpResult"),
    dispatchControlCommand: () => unsupported("dispatchControlCommand"),
    submitControlResult: () => unsupported("submitControlResult"),
    listControlAudit: () => unsupported("listControlAudit"),
    execCommand: (accountId, req) =>
      Effect.gen(function* () {
        const command = req.command.trim()
        if (command.length === 0 || command.length > 16_384) {
          return yield* Effect.fail(
            makeHostError("malformed", "Command must be 1..16384 characters.", 400)
          )
        }
        const now = Math.round(yield* Clock.currentTimeMillis)
        const listed = yield* listHosts(accountId)
        const resolved = resolveDesktopHostSelector(listed.hosts, req.hostId)
        if (!resolved.ok) {
          const isAmbiguous = resolved.reason === "ambiguous"
          return yield* Effect.fail(
            makeHostError(
              isAmbiguous ? "malformed" : "offline",
              isAmbiguous
                ? `Ambiguous desktop host selector '${req.hostId ?? ""}'.`
                : "No connected desktop host found for this account.",
              isAmbiguous ? 400 : 503
            )
          )
        }
        const host = resolved.host
        const isConsultRead = command.startsWith(DESKTOP_CONSULT_READ_COMMAND_PREFIX)
        const requiredRight: DesktopHostRight = isConsultRead ? "consult_read" : "terminal"
        const grant =
          host.activeGrants.find((g) =>
            req.grantId ? g.id === req.grantId.trim() : g.rights.includes(requiredRight)
          ) ?? null
        if (!grant) {
          return yield* Effect.fail(
            makeHostError("forbidden", "No matching NIP-HOST grant found for this desktop host.", 403)
          )
        }
        const rawCwd =
          req.cwd && req.cwd.trim().length > 0
            ? req.cwd.trim()
            : (grant.workspaceRoots[0] ?? host.workspaceRoots[0] ?? (isConsultRead ? "/" : ""))
        const normCwd = normalizePosixPath(rawCwd)
        if (!normCwd || (!isConsultRead && !isPathWithinWorkspaceRoots(normCwd, host.workspaceRoots))) {
          return yield* Effect.fail(
            makeHostError(
              "outside_workspace",
              `Working directory '${rawCwd}' is outside admitted NIP-WS workspace roots.`,
              403
            )
          )
        }
        if (now - host.lastSeenMs > NIP_REACH_PRESENCE_TTL_MS) {
          return yield* Effect.fail(
            makeHostError("offline", "Desktop host presence is stale / offline.", 503)
          )
        }
        const timeoutMs =
          req.timeoutMs !== undefined && Number.isFinite(req.timeoutMs)
            ? Math.max(1_000, Math.min(NIP_TERM_MAX_TIMEOUT_MS, Math.floor(req.timeoutMs)))
            : NIP_TERM_DEFAULT_TIMEOUT_MS
        const execId = randomUUID()
        yield* client
          .mutation("snapshots:enqueueDesktopExecInternal", {
            accountId,
            hostId: host.id,
            execId,
            grantId: grant.id,
            epoch: host.epoch,
            command,
            cwd: normCwd,
            timeoutMs
          })
          .pipe(Effect.mapError(mapErr))

        const watchedRaw = client.watchDesktopExec
          ? yield* client
              .watchDesktopExec({
                accountId,
                execId,
                timeoutMs: timeoutMs + 5_000
              })
              .pipe(Effect.mapError(mapErr))
          : null
        const watched = watchedRaw as Record<string, unknown> | null

        if (watched === null) {
          const timeoutMsg = `Desktop command timed out after ${timeoutMs}ms`
          yield* client
            .mutation("snapshots:timeoutDesktopExecInternal", {
              accountId,
              execId,
              error: timeoutMsg,
              durationMs: timeoutMs
            })
            .pipe(Effect.ignore)
          yield* recordAuditBestEffort({
            accountId,
            hostId: host.id,
            grantId: grant.id,
            execId,
            action: "exec",
            command: command.slice(0, 240),
            cwd: normCwd,
            outcome: "timeout",
            refusalCode: "timeout",
            exitCode: null,
            durationMs: timeoutMs
          })
          return yield* Effect.fail(makeHostError("timeout", timeoutMsg, 504))
        }

        const status = String(watched["status"] ?? "completed") as DesktopExecResult["status"]
        const res: DesktopExecResult = {
          requestId: execId,
          hostId: host.id,
          grantId: grant.id,
          epoch: host.epoch,
          status,
          exitCode:
            watched["exitCode"] === null || watched["exitCode"] === undefined
              ? null
              : Number(watched["exitCode"]),
          signal:
            watched["signal"] === null || watched["signal"] === undefined
              ? null
              : String(watched["signal"]),
          stdout: String(watched["stdout"] ?? ""),
          stderr: String(watched["stderr"] ?? ""),
          truncated: Boolean(watched["truncated"]),
          durationMs: Number(watched["durationMs"] ?? 0),
          refusalCode:
            typeof watched["refusalCode"] === "string"
              ? (watched["refusalCode"] as DesktopRefusalCode)
              : null,
          error: typeof watched["error"] === "string" ? watched["error"] : null
        }
        yield* recordAuditBestEffort({
          accountId,
          hostId: host.id,
          grantId: grant.id,
          execId,
          action: "exec",
          command: command.slice(0, 240),
          cwd: normCwd,
          outcome: res.status,
          refusalCode: res.refusalCode ?? "",
          exitCode: res.exitCode,
          durationMs: res.durationMs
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
        return res
      })
  }
}
