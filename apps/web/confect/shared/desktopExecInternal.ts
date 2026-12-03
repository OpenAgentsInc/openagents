import { FunctionImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "../_generated/schema";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import snapshotsSpec from "../snapshots.spec";
import { clampUtf8 } from "./conversationAccess";
import {
  DESKTOP_CONTROL_LOGS_MAX_BYTES,
  DESKTOP_PRESENCE_TTL_MS,
  DESKTOP_STDOUT_INLINE_CAP_BYTES,
  isPathWithinWorkspaceRoots,
  normalizePosixPath,
  redactFleetSecrets,
} from "./schemas";

const enqueueDesktopExecOpInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "enqueueDesktopExecOpInternal",
  ({
    accountId,
    command,
    cursor,
    cwd,
    epoch,
    grantId,
    handle,
    hostId,
    maxBytes,
    op,
    requestId,
    stderrCursor,
    timeoutMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "Desktop host belongs to another account.",
            execOp: null,
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Desktop host '${hostId}' not found.`,
          execOp: null,
        };
      }

      if (now - host.value.lastSeenMs > DESKTOP_PRESENCE_TTL_MS) {
        return {
          ok: false,
          code: "offline" as const,
          status: 503,
          message: "Desktop host presence is stale / offline.",
          execOp: null,
        };
      }

      let resolvedGrantId = grantId;
      let resolvedCwd = cwd;

      if (op === "start_exec") {
        if (
          host.value.drainState === "draining" ||
          host.value.drainState === "drained"
        ) {
          return {
            ok: false,
            code: "draining" as const,
            status: 409,
            message: "Desktop host is draining; not accepting new runs.",
            execOp: null,
          };
        }

        const grant = yield* reader
          .table("desktopGrants")
          .index("by_grantId", (q) => q.eq("grantId", grantId))
          .first()
          .pipe(Effect.orDie);

        if (
          Option.isNone(grant) ||
          grant.value.accountId !== accountId ||
          grant.value.hostId !== hostId
        ) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "No matching NIP-HOST grant found for this desktop host.",
            execOp: null,
          };
        }
        if (grant.value.revokedMs !== undefined) {
          return {
            ok: false,
            code: "revoked" as const,
            status: 403,
            message: "NIP-HOST grant has been revoked.",
            execOp: null,
          };
        }
        if (now > grant.value.expiresMs) {
          return {
            ok: false,
            code: "expired" as const,
            status: 403,
            message: "NIP-HOST grant has expired.",
            execOp: null,
          };
        }
        if (
          grant.value.epoch !== host.value.epoch ||
          (epoch !== undefined && epoch !== host.value.epoch)
        ) {
          return {
            ok: false,
            code: "stale_epoch" as const,
            status: 403,
            message: `Stale NIP-HOST epoch (host epoch ${host.value.epoch}, grant epoch ${grant.value.epoch}).`,
            execOp: null,
          };
        }
        if (!grant.value.rights.includes("terminal")) {
          return {
            ok: false,
            code: "missing_right" as const,
            status: 403,
            message: "NIP-HOST grant lacks required 'terminal' right.",
            execOp: null,
          };
        }
        const rawCwd =
          cwd && cwd.trim().length > 0
            ? cwd.trim()
            : (grant.value.workspaceRoots[0] ?? host.value.workspaceRoots[0] ?? "");
        const normCwd = normalizePosixPath(rawCwd);
        const grantRoots =
          grant.value.workspaceRoots.length > 0
            ? grant.value.workspaceRoots
            : host.value.workspaceRoots;
        const effectiveRoots = grantRoots.filter((r) =>
          isPathWithinWorkspaceRoots(r, host.value.workspaceRoots),
        );
        if (
          normCwd === null ||
          effectiveRoots.length === 0 ||
          !isPathWithinWorkspaceRoots(normCwd, effectiveRoots)
        ) {
          return {
            ok: false,
            code: "outside_workspace" as const,
            status: 403,
            message: `Working directory '${rawCwd}' is outside admitted NIP-WS workspace roots.`,
            execOp: null,
          };
        }
        resolvedGrantId = grant.value.grantId;
        resolvedCwd = normCwd;
      }

      const id = yield* writer
        .table("desktopExecOps")
        .insert({
          accountId,
          hostId,
          requestId,
          op,
          grantId: resolvedGrantId,
          epoch: host.value.epoch,
          status: "pending",
          ...(command !== undefined ? { command } : {}),
          ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          ...(handle !== undefined ? { handle } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
          ...(stderrCursor !== undefined ? { stderrCursor } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const execOp = yield* reader
        .table("desktopExecOps")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        execOp,
      };
    }),
);

const completeDesktopExecOpInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "completeDesktopExecOpInternal",
  ({
    accountId,
    cursor,
    durationMs,
    endedAtMs,
    eof,
    error,
    exitCode,
    handle,
    hasMore,
    hostId,
    logHead,
    ok,
    pid,
    refusalCode,
    requestId,
    reset,
    running,
    startedAtMs,
    status,
    stderr,
    stderrCursor,
    stderrHead,
    stdout,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("desktopExecOps")
        .index("by_requestId", (q) => q.eq("requestId", requestId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(existing) ||
        existing.value.accountId !== accountId ||
        existing.value.hostId !== hostId
      ) {
        return false;
      }

      const out = clampUtf8(stdout ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);
      const err = clampUtf8(stderr ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);

      yield* writer
        .table("desktopExecOps")
        .patch(existing.value._id, {
          status: "completed",
          completedMs: now,
          resultOk: ok,
          resultHandle: handle ?? existing.value.handle ?? "",
          resultStatus: status,
          resultRunning: running ?? status === "running",
          resultExitCode: exitCode ?? null,
          resultStdout: out.text,
          resultStderr: err.text,
          resultCursor: cursor ?? 0,
          resultStderrCursor: stderrCursor ?? 0,
          resultLogHead: logHead ?? 0,
          resultStderrHead: stderrHead ?? 0,
          resultHasMore: hasMore ?? false,
          resultEof: eof ?? false,
          resultReset: reset ?? false,
          resultPid: pid ?? 0,
          resultStartedAtMs: startedAtMs ?? 0,
          resultEndedAtMs: endedAtMs ?? 0,
          resultDurationMs: durationMs ?? 0,
          ...(refusalCode !== undefined ? { resultRefusalCode: refusalCode } : {}),
          ...(error !== undefined ? { resultError: error } : {}),
        })
        .pipe(Effect.orDie);

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(host)) {
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, { lastSeenMs: now })
          .pipe(Effect.orDie);
      }

      return true;
    }),
);

const getDesktopExecOpInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getDesktopExecOpInternal",
  ({ accountId, requestId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const doc = yield* reader
        .table("desktopExecOps")
        .index("by_requestId", (q) => q.eq("requestId", requestId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(doc) || doc.value.accountId !== accountId) {
        return null;
      }
      return doc.value;
    }),
);

const enqueueDesktopControlInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "enqueueDesktopControlInternal",
  ({
    accountId,
    action,
    actor,
    commandId,
    drainTimeoutMs,
    hostId,
    manifestIsString,
    manifestJson,
    manifestUrl,
    maxBytes,
    reason,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "You do not own this desktop host.",
            command: null,
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Desktop host '${hostId}' not found.`,
          command: null,
        };
      }

      const cleanReason = redactFleetSecrets(reason.trim()).slice(0, 512);
      const id = yield* writer
        .table("desktopControlCommands")
        .insert({
          accountId,
          hostId,
          commandId,
          actor: actor.trim().slice(0, 128),
          action,
          reason: cleanReason,
          ...(manifestJson !== undefined ? { manifestJson } : {}),
          ...(manifestIsString !== undefined ? { manifestIsString } : {}),
          ...(manifestUrl !== undefined ? { manifestUrl } : {}),
          ...(maxBytes !== undefined ? { maxBytes } : {}),
          ...(drainTimeoutMs !== undefined ? { drainTimeoutMs } : {}),
          status: "queued",
          requestedAt: now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId: "",
          execId: commandId,
          action: `control_${action}`,
          command: cleanReason.slice(0, 240),
          cwd: actor.trim().slice(0, 128),
          outcome: "queued",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const command = yield* reader
        .table("desktopControlCommands")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 202,
        message: "",
        command,
      };
    }),
);

const completeDesktopControlInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "completeDesktopControlInternal",
  ({
    accountId,
    action,
    auditTs,
    commandId,
    daemonVersion,
    drainState,
    error,
    hostId,
    lastCrashSummary,
    logs,
    ok,
    outcome,
    stagedVersion,
    updateStatus,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("desktopControlCommands")
        .index("by_commandId", (q) => q.eq("commandId", commandId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(existing) ||
        existing.value.accountId !== accountId ||
        existing.value.hostId !== hostId
      ) {
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Control command '${commandId}' not found.`,
          command: null,
        };
      }

      const redactedLogs =
        logs !== undefined
          ? clampUtf8(redactFleetSecrets(logs), DESKTOP_CONTROL_LOGS_MAX_BYTES).text
          : undefined;
      const redactedCrash =
        lastCrashSummary !== undefined
          ? redactFleetSecrets(lastCrashSummary.trim()).slice(0, 2048)
          : undefined;
      const redactedError =
        error !== undefined
          ? redactFleetSecrets(error.trim()).slice(0, 1024)
          : undefined;

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(host)) {
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, {
            ...(daemonVersion !== undefined && daemonVersion.trim().length > 0
              ? { daemonVersion: daemonVersion.trim().slice(0, 64) }
              : {}),
            ...(stagedVersion !== undefined
              ? { stagedVersion: stagedVersion.trim().slice(0, 64) }
              : {}),
            ...(drainState !== undefined ? { drainState } : {}),
            ...(updateStatus !== undefined ? { updateStatus } : {}),
            ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const alreadyTerminal =
        existing.value.status === "completed" ||
        existing.value.status === "failed";

      if (!alreadyTerminal) {
        const finalStatus = ok ? ("completed" as const) : ("failed" as const);
        yield* writer
          .table("desktopControlCommands")
          .patch(existing.value._id, {
            status: finalStatus,
            completedAt: now,
            ok,
            ...(outcome !== undefined ? { outcome: outcome.slice(0, 256) } : {}),
            ...(daemonVersion !== undefined && daemonVersion.trim().length > 0
              ? { daemonVersion: daemonVersion.trim().slice(0, 64) }
              : {}),
            ...(stagedVersion !== undefined
              ? { stagedVersion: stagedVersion.trim().slice(0, 64) }
              : {}),
            ...(drainState !== undefined ? { drainState } : {}),
            ...(updateStatus !== undefined ? { updateStatus } : {}),
            ...(redactedCrash !== undefined ? { lastCrashSummary: redactedCrash } : {}),
            ...(redactedLogs !== undefined ? { logs: redactedLogs } : {}),
            ...(redactedError !== undefined ? { error: redactedError } : {}),
            ...(auditTs !== undefined ? { auditTs } : {}),
          })
          .pipe(Effect.orDie);

        yield* writer
          .table("desktopAudit")
          .insert({
            accountId,
            hostId,
            grantId: "",
            execId: commandId,
            action: `control_${action ?? existing.value.action}`,
            command: existing.value.reason.slice(0, 240),
            cwd: existing.value.actor.slice(0, 128),
            outcome: outcome ?? finalStatus,
            refusalCode: ok ? "" : "failed",
            exitCode: ok ? 0 : 1,
            durationMs: Math.max(0, now - existing.value.requestedAt),
            createdMs: now,
          })
          .pipe(Effect.orDie);
      }

      const updated = yield* reader
        .table("desktopControlCommands")
        .get(existing.value._id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        command: updated,
      };
    }),
);

const getDesktopControlInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getDesktopControlInternal",
  ({ accountId, commandId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const doc = yield* reader
        .table("desktopControlCommands")
        .index("by_commandId", (q) => q.eq("commandId", commandId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(doc) || doc.value.accountId !== accountId) {
        return null;
      }
      return doc.value;
    }),
);

const listDesktopControlAuditInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listDesktopControlAuditInternal",
  ({ accountId, hostId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        const other = yield* reader
          .table("desktopHosts")
          .index("by_hostId", (q) => q.eq("hostId", hostId))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(other)) {
          return {
            ok: false,
            code: "forbidden" as const,
            status: 403,
            message: "You do not own this desktop host.",
            entries: [],
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: `Desktop host '${hostId}' not found.`,
          entries: [],
        };
      }

      const maxEntries =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(200, Math.floor(limit))
          : 50;

      const entries = yield* reader
        .table("desktopControlCommands")
        .index(
          "by_host_requestedAt",
          (q) => q.eq("accountId", accountId).eq("hostId", hostId),
          "desc",
        )
        .take(maxEntries)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        entries,
      };
    }),
);

const completeDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "completeDesktopExecInternal",
  ({
    accountId,
    durationMs,
    error,
    execId,
    exitCode,
    hostId,
    refusalCode,
    signal,
    status,
    stderr,
    stdout,
    truncated,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(exec) ||
        exec.value.accountId !== accountId ||
        exec.value.hostId !== hostId
      ) {
        return false;
      }

      const out = clampUtf8(stdout ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);
      const err = clampUtf8(stderr ?? "", DESKTOP_STDOUT_INLINE_CAP_BYTES);

      yield* writer
        .table("desktopExecs")
        .patch(exec.value._id, {
          status,
          exitCode: exitCode ?? null,
          signal: signal ?? null,
          stdout: out.text,
          stderr: err.text,
          truncated: Boolean(truncated || out.truncated || err.truncated),
          durationMs:
            durationMs !== undefined
              ? Math.max(0, Math.floor(durationMs))
              : Math.max(0, now - exec.value.createdMs),
          ...(refusalCode !== undefined ? { refusalCode } : {}),
          ...(error !== undefined ? { error } : {}),
          completedMs: now,
        })
        .pipe(Effect.orDie);

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(host)) {
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, { lastSeenMs: now })
          .pipe(Effect.orDie);
      }

      return true;
    }),
);

const enqueueDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "enqueueDesktopExecInternal",
  ({
    accountId,
    command,
    cwd,
    epoch,
    execId,
    grantId,
    hostId,
    timeoutMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return {
          ok: false,
          code: "offline" as const,
          status: 503,
          message: `Desktop host '${hostId}' not found.`,
          exec: null,
        };
      }

      const grant = yield* reader
        .table("desktopGrants")
        .index("by_grantId", (q) => q.eq("grantId", grantId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(grant) ||
        grant.value.accountId !== accountId ||
        grant.value.hostId !== hostId
      ) {
        return {
          ok: false,
          code: "forbidden" as const,
          status: 403,
          message: "No matching NIP-HOST grant found for this desktop host.",
          exec: null,
        };
      }

      if (grant.value.revokedMs !== undefined) {
        return {
          ok: false,
          code: "revoked" as const,
          status: 403,
          message: "NIP-HOST grant has been revoked.",
          exec: null,
        };
      }

      if (now > grant.value.expiresMs) {
        return {
          ok: false,
          code: "expired" as const,
          status: 403,
          message: "NIP-HOST grant has expired.",
          exec: null,
        };
      }

      if (
        grant.value.epoch !== host.value.epoch ||
        (epoch !== undefined && epoch !== host.value.epoch)
      ) {
        return {
          ok: false,
          code: "stale_epoch" as const,
          status: 403,
          message: `Stale NIP-HOST epoch (host epoch ${host.value.epoch}, grant epoch ${grant.value.epoch}).`,
          exec: null,
        };
      }

      if (!grant.value.rights.includes("terminal")) {
        return {
          ok: false,
          code: "missing_right" as const,
          status: 403,
          message: "NIP-HOST grant lacks required 'terminal' right.",
          exec: null,
        };
      }

      const normCwd = normalizePosixPath(cwd);
      const grantRoots =
        grant.value.workspaceRoots.length > 0
          ? grant.value.workspaceRoots
          : host.value.workspaceRoots;
      const effectiveRoots = grantRoots.filter((r) =>
        isPathWithinWorkspaceRoots(r, host.value.workspaceRoots),
      );

      if (
        normCwd === null ||
        effectiveRoots.length === 0 ||
        !isPathWithinWorkspaceRoots(normCwd, effectiveRoots)
      ) {
        return {
          ok: false,
          code: "outside_workspace" as const,
          status: 403,
          message: `Working directory '${cwd}' is outside admitted NIP-WS workspace roots.`,
          exec: null,
        };
      }

      if (now - host.value.lastSeenMs > DESKTOP_PRESENCE_TTL_MS) {
        return {
          ok: false,
          code: "offline" as const,
          status: 503,
          message: "Desktop host presence is stale / offline.",
          exec: null,
        };
      }

      const id = yield* writer
        .table("desktopExecs")
        .insert({
          accountId,
          hostId,
          execId,
          grantId,
          epoch: host.value.epoch,
          status: "pending",
          command,
          cwd: normCwd,
          timeoutMs,
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: "",
          truncated: false,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const exec = yield* reader.table("desktopExecs").get(id).pipe(Effect.orDie);
      return {
        ok: true,
        status: 200,
        message: "",
        exec,
      };
    }),
);

const getDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getDesktopExecInternal",
  ({ accountId, execId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(exec) || exec.value.accountId !== accountId) {
        return null;
      }
      return exec.value;
    }),
);

const timeoutDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "timeoutDesktopExecInternal",
  ({ accountId, error, execId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(exec) ||
        exec.value.accountId !== accountId ||
        (exec.value.status !== "pending" && exec.value.status !== "claimed")
      ) {
        return false;
      }

      yield* writer
        .table("desktopExecs")
        .patch(exec.value._id, {
          status: "timeout",
          refusalCode: "timeout",
          error,
          durationMs: Math.max(0, now - exec.value.createdMs),
          completedMs: now,
        })
        .pipe(Effect.orDie);
      return true;
    }),
);

const recordDesktopAuditInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "recordDesktopAuditInternal",
  ({
    accountId,
    action,
    command,
    createdMs,
    cwd,
    durationMs,
    execId,
    exitCode,
    grantId,
    hostId,
    outcome,
    refusalCode,
  }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId,
          execId,
          action,
          command: command.slice(0, 240),
          cwd: cwd.slice(0, 512),
          outcome,
          refusalCode,
          exitCode,
          durationMs,
          createdMs: createdMs ?? Date.now(),
        })
        .pipe(Effect.orDie);
      return null;
    }),
);

export const desktopExecInternalLayer = Layer.mergeAll(
  enqueueDesktopExecOpInternal,
  completeDesktopExecOpInternal,
  getDesktopExecOpInternal,
  enqueueDesktopControlInternal,
  completeDesktopControlInternal,
  getDesktopControlInternal,
  listDesktopControlAuditInternal,
  completeDesktopExecInternal,
  enqueueDesktopExecInternal,
  getDesktopExecInternal,
  timeoutDesktopExecInternal,
  recordDesktopAuditInternal,
);
