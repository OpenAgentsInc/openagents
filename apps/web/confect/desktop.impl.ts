import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import desktopSpec, { DesktopRefusalError } from "./desktop.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import { desktopExecInternalLayer } from "./shared/desktopExecInternal";
import { desktopHostsInternalLayer } from "./shared/desktopHostsInternal";
import {
  DESKTOP_DEFAULT_GRANT_TTL_MS,
  DESKTOP_DEFAULT_TIMEOUT_MS,
  DESKTOP_MAX_GRANT_TTL_MS,
  DESKTOP_MAX_TIMEOUT_MS,
  DESKTOP_PRESENCE_TTL_MS,
  DESKTOP_STDOUT_INLINE_CAP_BYTES,
  isPathWithinWorkspaceRoots,
  isValidHostId,
  normalizePosixPath,
  normalizeWorkspaceRoots,
  resolveFleetTelemetryPatch,
  utf8ByteLength,
} from "./shared/schemas";

const registerHost = FunctionImpl.make(
  schema,
  desktopSpec,
  "registerHost",
  ({
    activeRuns,
    arch,
    capabilities,
    daemonVersion,
    diskFreeGb,
    drainState,
    generation,
    hostId,
    hostname,
    label,
    lastCrashSummary,
    maxRuns,
    platform,
    stagedVersion,
    swarmSummary,
    updateStatus,
    uptimeMs,
    workerVersion,
    workspaceRoots,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const trimmedHostId = hostId.trim();
      if (!isValidHostId(trimmedHostId)) {
        return yield* DesktopRefusalError.make({
          code: "malformed",
          reason: `Invalid desktop hostId "${trimmedHostId}".`,
        });
      }

      const normalizedRoots = normalizeWorkspaceRoots(workspaceRoots);
      if (workspaceRoots.length > 0 && normalizedRoots.length === 0) {
        return yield* DesktopRefusalError.make({
          code: "outside_workspace",
          reason:
            "workspaceRoots must contain valid non-root absolute POSIX paths.",
        });
      }

      const telemetryPatch = resolveFleetTelemetryPatch({
        capabilities,
        daemonVersion,
        workerVersion,
        stagedVersion,
        drainState,
        diskFreeGb,
        uptimeMs,
        lastCrashSummary,
        updateStatus,
        activeRuns,
        maxRuns,
        swarmSummary,
      });

      const now = Date.now();
      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", account.accountId).eq("hostId", trimmedHostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("desktopHosts")
          .patch(existing.value._id, {
            label: label ?? existing.value.label,
            hostname: hostname ?? existing.value.hostname,
            platform: platform ?? existing.value.platform,
            arch: arch ?? existing.value.arch,
            generation: generation ?? existing.value.generation + 1,
            workspaceRoots: [...normalizedRoots],
            capabilities:
              capabilities !== undefined
                ? [...capabilities]
                : existing.value.capabilities,
            ...telemetryPatch,
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        return yield* reader
          .table("desktopHosts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("desktopHosts")
        .insert({
          accountId: account.accountId,
          hostId: trimmedHostId,
          label: label ?? trimmedHostId,
          hostname: hostname ?? "",
          platform: platform ?? "unknown",
          arch: arch ?? "unknown",
          generation: generation ?? 1,
          epoch: 1,
          workspaceRoots: [...normalizedRoots],
          capabilities: capabilities !== undefined ? [...capabilities] : [],
          ...telemetryPatch,
          lastSeenMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("desktopHosts")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const heartbeatHost = FunctionImpl.make(
  schema,
  desktopSpec,
  "heartbeatHost",
  ({
    activeRuns,
    capabilities,
    daemonVersion,
    diskFreeGb,
    drainState,
    hostId,
    lastCrashSummary,
    maxRuns,
    stagedVersion,
    swarmSummary,
    updateStatus,
    uptimeMs,
    workerVersion,
    workspaceRoots,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", account.accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Desktop host "${hostId}" is not registered.`,
        });
      }

      const telemetryPatch = resolveFleetTelemetryPatch({
        capabilities,
        daemonVersion,
        workerVersion,
        stagedVersion,
        drainState,
        diskFreeGb,
        uptimeMs,
        lastCrashSummary,
        updateStatus,
        activeRuns,
        maxRuns,
        swarmSummary,
      });

      const now = Date.now();
      yield* writer
        .table("desktopHosts")
        .patch(existing.value._id, {
          ...(workspaceRoots !== undefined
            ? { workspaceRoots: [...normalizeWorkspaceRoots(workspaceRoots)] }
            : {}),
          ...(capabilities !== undefined
            ? { capabilities: [...capabilities] }
            : {}),
          ...telemetryPatch,
          lastSeenMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("desktopHosts")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const listHosts = FunctionImpl.make(schema, desktopSpec, "listHosts", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;
    const now = Date.now();

    const hosts = yield* reader
      .table("desktopHosts")
      .index(
        "by_account_seen",
        (q) => q.eq("accountId", account.accountId),
        "desc",
      )
      .collect()
      .pipe(Effect.orDie);

    const summaries = [];
    for (const host of hosts) {
      const grants = yield* reader
        .table("desktopGrants")
        .index("by_account_host_epoch", (q) =>
          q
            .eq("accountId", account.accountId)
            .eq("hostId", host.hostId)
            .eq("epoch", host.epoch),
        )
        .collect()
        .pipe(Effect.orDie);

      const activeGrants = grants.filter(
        (g) => g.revokedMs === undefined && g.expiresMs > now,
      );

      summaries.push({
        host,
        online: now - host.lastSeenMs <= DESKTOP_PRESENCE_TTL_MS,
        activeGrants,
      });
    }

    return summaries;
  }),
);

const issueGrant = FunctionImpl.make(
  schema,
  desktopSpec,
  "issueGrant",
  ({ grantId, hostId, rights, ttlSeconds, workspaceRoots }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", account.accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Desktop host "${hostId}" not found.`,
        });
      }

      const resolvedRights =
        rights !== undefined && rights.length > 0
          ? [...rights]
          : (["observe", "operate", "terminal"] as const);

      const candidateRoots =
        workspaceRoots !== undefined && workspaceRoots.length > 0
          ? normalizeWorkspaceRoots(workspaceRoots)
          : host.value.workspaceRoots;

      if (candidateRoots.length === 0) {
        return yield* DesktopRefusalError.make({
          code: "outside_workspace",
          reason: "Grant must specify at least one admitted workspace root.",
        });
      }

      for (const root of candidateRoots) {
        if (!isPathWithinWorkspaceRoots(root, host.value.workspaceRoots)) {
          return yield* DesktopRefusalError.make({
            code: "outside_workspace",
            reason: `Requested grant root "${root}" is outside host admitted workspaceRoots.`,
          });
        }
      }

      const now = Date.now();
      const rawTtlMs =
        ttlSeconds !== undefined && Number.isFinite(ttlSeconds)
          ? Math.floor(ttlSeconds * 1000)
          : DESKTOP_DEFAULT_GRANT_TTL_MS;
      const clampedTtlMs = Math.max(
        60_000,
        Math.min(rawTtlMs, DESKTOP_MAX_GRANT_TTL_MS),
      );

      const resolvedGrantId =
        grantId && grantId.trim().length > 0
          ? grantId.trim()
          : globalThis.crypto.randomUUID();

      const id = yield* writer
        .table("desktopGrants")
        .insert({
          accountId: account.accountId,
          hostId,
          grantId: resolvedGrantId,
          epoch: host.value.epoch,
          rights: [...resolvedRights],
          workspaceRoots: [...candidateRoots],
          issuedMs: now,
          expiresMs: now + clampedTtlMs,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId: account.accountId,
          hostId,
          grantId: resolvedGrantId,
          execId: "",
          action: "grant_issued",
          command: "",
          cwd: candidateRoots[0] ?? "",
          outcome: "ok",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("desktopGrants")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const revokeHost = FunctionImpl.make(
  schema,
  desktopSpec,
  "revokeHost",
  ({ grantId, hostId, reason }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", account.accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Desktop host "${hostId}" not found.`,
        });
      }

      const now = Date.now();
      const prevEpoch = host.value.epoch;
      const nextEpoch = prevEpoch + 1;

      yield* writer
        .table("desktopHosts")
        .patch(host.value._id, {
          epoch: nextEpoch,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const activeGrants = yield* reader
        .table("desktopGrants")
        .index("by_account_host_epoch", (q) =>
          q
            .eq("accountId", account.accountId)
            .eq("hostId", hostId)
            .eq("epoch", prevEpoch),
        )
        .collect()
        .pipe(Effect.orDie);

      let revokedCount = 0;
      for (const grant of activeGrants) {
        if (grant.revokedMs === undefined) {
          yield* writer
            .table("desktopGrants")
            .patch(grant._id, { revokedMs: now })
            .pipe(Effect.orDie);
          revokedCount += 1;
        }
      }

      if (grantId !== undefined) {
        const specific = yield* reader
          .table("desktopGrants")
          .index("by_grantId", (q) => q.eq("grantId", grantId))
          .first()
          .pipe(Effect.orDie);

        if (
          Option.isSome(specific) &&
          specific.value.accountId === account.accountId &&
          specific.value.revokedMs === undefined
        ) {
          yield* writer
            .table("desktopGrants")
            .patch(specific.value._id, { revokedMs: now })
            .pipe(Effect.orDie);
          revokedCount += 1;
        }
      }

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId: account.accountId,
          hostId,
          grantId: grantId ?? "",
          execId: "",
          action: "host_revoked",
          command: reason ?? "",
          cwd: "",
          outcome: `epoch:${nextEpoch}`,
          refusalCode: "revoked",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return {
        hostId,
        epoch: nextEpoch,
        revokedCount,
      };
    }),
);

const enqueueExec = FunctionImpl.make(
  schema,
  desktopSpec,
  "enqueueExec",
  ({ command, cwd, epoch, execId, grantId, hostId, timeoutMs }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const trimmedCmd = command.trim();
      if (trimmedCmd.length === 0) {
        return yield* DesktopRefusalError.make({
          code: "malformed",
          reason: "command must be non-empty.",
        });
      }

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", account.accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Desktop host "${hostId}" not found.`,
        });
      }

      const grant = yield* reader
        .table("desktopGrants")
        .index("by_grantId", (q) => q.eq("grantId", grantId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(grant)) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Grant "${grantId}" not found.`,
        });
      }

      if (
        grant.value.accountId !== account.accountId ||
        grant.value.hostId !== hostId
      ) {
        return yield* DesktopRefusalError.make({
          code: "forbidden",
          reason: "Grant does not match the caller account or target host.",
        });
      }

      // Check monotonic epoch BEFORE generic revocation so stale grants surface `stale_epoch`
      if (
        grant.value.epoch !== host.value.epoch ||
        (epoch !== undefined && epoch !== host.value.epoch)
      ) {
        return yield* DesktopRefusalError.make({
          code: "stale_epoch",
          reason: `Grant epoch ${grant.value.epoch} does not match current host epoch ${host.value.epoch}.`,
        });
      }

      if (grant.value.revokedMs !== undefined) {
        return yield* DesktopRefusalError.make({
          code: "revoked",
          reason: `Grant "${grantId}" has been revoked.`,
        });
      }

      const now = Date.now();
      if (grant.value.expiresMs <= now) {
        return yield* DesktopRefusalError.make({
          code: "expired",
          reason: `Grant "${grantId}" has expired.`,
        });
      }

      if (
        !grant.value.rights.includes("terminal") &&
        !grant.value.rights.includes("operate")
      ) {
        return yield* DesktopRefusalError.make({
          code: "missing_right",
          reason: 'Grant lacks "terminal" or "operate" right.',
        });
      }

      const rawCwd =
        cwd && cwd.trim().length > 0
          ? cwd.trim()
          : (grant.value.workspaceRoots[0] ?? "");
      const normCwd = normalizePosixPath(rawCwd);

      if (
        normCwd === null ||
        !isPathWithinWorkspaceRoots(normCwd, grant.value.workspaceRoots) ||
        !isPathWithinWorkspaceRoots(normCwd, host.value.workspaceRoots)
      ) {
        return yield* DesktopRefusalError.make({
          code: "outside_workspace",
          reason: `Working directory "${rawCwd}" is outside admitted workspace roots.`,
        });
      }

      const clampedTimeoutMs = Math.max(
        1_000,
        Math.min(
          timeoutMs !== undefined && Number.isFinite(timeoutMs)
            ? Math.floor(timeoutMs)
            : DESKTOP_DEFAULT_TIMEOUT_MS,
          DESKTOP_MAX_TIMEOUT_MS,
        ),
      );

      const resolvedExecId =
        execId && execId.trim().length > 0
          ? execId.trim()
          : globalThis.crypto.randomUUID();

      const id = yield* writer
        .table("desktopExecs")
        .insert({
          accountId: account.accountId,
          hostId,
          execId: resolvedExecId,
          grantId,
          epoch: host.value.epoch,
          status: "pending",
          command: trimmedCmd,
          cwd: normCwd,
          timeoutMs: clampedTimeoutMs,
          exitCode: null,
          signal: null,
          stdout: "",
          stderr: "",
          truncated: false,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId: account.accountId,
          hostId,
          grantId,
          execId: resolvedExecId,
          action: "exec_enqueued",
          command: trimmedCmd,
          cwd: normCwd,
          outcome: "pending",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("desktopExecs")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const pendingForHost = FunctionImpl.make(
  schema,
  desktopSpec,
  "pendingForHost",
  ({ hostId, limit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", account.accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(host) ||
        host.value.drainState === "draining" ||
        host.value.drainState === "drained"
      ) {
        return [];
      }

      const maxItems =
        limit !== undefined && Number.isFinite(limit) && limit > 0
          ? Math.min(Math.floor(limit), 100)
          : 50;

      const pending = yield* reader
        .table("desktopExecs")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", account.accountId)
              .eq("hostId", hostId)
              .eq("status", "pending"),
          "asc",
        )
        .take(maxItems)
        .pipe(Effect.orDie);

      return pending.filter((exec) => exec.epoch === host.value.epoch);
    }),
);

const claimExec = FunctionImpl.make(
  schema,
  desktopSpec,
  "claimExec",
  ({ claimedBy, execId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(exec) ||
        exec.value.accountId !== account.accountId
      ) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Exec "${execId}" not found.`,
        });
      }

      const host = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q
            .eq("accountId", account.accountId)
            .eq("hostId", exec.value.hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(host)) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Desktop host "${exec.value.hostId}" not found.`,
        });
      }

      if (exec.value.epoch !== host.value.epoch) {
        return yield* DesktopRefusalError.make({
          code: "stale_epoch",
          reason: `Exec epoch ${exec.value.epoch} is stale (current host epoch ${host.value.epoch}).`,
        });
      }

      if (exec.value.status !== "pending") {
        return yield* DesktopRefusalError.make({
          code: "forbidden",
          reason: `Exec "${execId}" is already in status "${exec.value.status}".`,
        });
      }

      const now = Date.now();
      yield* writer
        .table("desktopExecs")
        .patch(exec.value._id, {
          status: "claimed",
          claimedBy: claimedBy ?? exec.value.hostId,
          claimedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("desktopExecs")
        .get(exec.value._id)
        .pipe(Effect.orDie);
    }),
);

const completeExec = FunctionImpl.make(
  schema,
  desktopSpec,
  "completeExec",
  ({
    durationMs,
    error,
    execId,
    exitCode,
    refusalCode,
    signal,
    status,
    stderr,
    stdout,
    stdoutStorageId,
    truncated,
  }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const exec = yield* reader
        .table("desktopExecs")
        .index("by_execId", (q) => q.eq("execId", execId))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(exec) ||
        exec.value.accountId !== account.accountId
      ) {
        return yield* DesktopRefusalError.make({
          code: "not_found",
          reason: `Exec "${execId}" not found.`,
        });
      }

      const inlineStdout = stdout ?? "";
      const inlineStdoutBytes = utf8ByteLength(inlineStdout);
      if (inlineStdoutBytes > DESKTOP_STDOUT_INLINE_CAP_BYTES) {
        return yield* DesktopRefusalError.make({
          code: "malformed",
          reason: `stdout (${inlineStdoutBytes} bytes) exceeds ${DESKTOP_STDOUT_INLINE_CAP_BYTES} byte inline cap; offload to stdoutStorageId.`,
        });
      }

      const inlineStderr = stderr ?? "";
      const inlineStderrBytes = utf8ByteLength(inlineStderr);
      if (inlineStderrBytes > DESKTOP_STDOUT_INLINE_CAP_BYTES) {
        return yield* DesktopRefusalError.make({
          code: "malformed",
          reason: `stderr (${inlineStderrBytes} bytes) exceeds ${DESKTOP_STDOUT_INLINE_CAP_BYTES} byte inline cap.`,
        });
      }

      const now = Date.now();
      const resolvedExitCode = exitCode ?? null;
      const resolvedSignal = signal ?? null;
      const resolvedDurationMs =
        durationMs ??
        (exec.value.claimedMs !== undefined
          ? Math.max(0, now - exec.value.claimedMs)
          : Math.max(0, now - exec.value.createdMs));

      yield* writer
        .table("desktopExecs")
        .patch(exec.value._id, {
          status,
          exitCode: resolvedExitCode,
          signal: resolvedSignal,
          stdout: inlineStdout,
          ...(stdoutStorageId !== undefined ? { stdoutStorageId } : {}),
          stderr: inlineStderr,
          truncated: truncated ?? false,
          durationMs: resolvedDurationMs,
          ...(refusalCode !== undefined ? { refusalCode } : {}),
          ...(error !== undefined ? { error } : {}),
          completedMs: now,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId: account.accountId,
          hostId: exec.value.hostId,
          grantId: exec.value.grantId,
          execId: exec.value.execId,
          action: "exec_completed",
          command: exec.value.command,
          cwd: exec.value.cwd,
          outcome: status,
          refusalCode: refusalCode ?? "",
          exitCode: resolvedExitCode,
          durationMs: resolvedDurationMs,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("desktopExecs")
        .get(exec.value._id)
        .pipe(Effect.orDie);
    }),
);

const watchExec = FunctionImpl.make(schema, desktopSpec, "watchExec", ({ execId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const exec = yield* reader
      .table("desktopExecs")
      .index("by_execId", (q) => q.eq("execId", execId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(exec) || exec.value.accountId !== account.accountId) {
      return null;
    }

    return exec.value;
  }),
);

const listAudit = FunctionImpl.make(schema, desktopSpec, "listAudit", ({ limit }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;
    const maxItems =
      limit !== undefined && Number.isFinite(limit) && limit > 0
        ? Math.min(Math.floor(limit), 200)
        : 50;

    return yield* reader
      .table("desktopAudit")
      .index(
        "by_account_time",
        (q) => q.eq("accountId", account.accountId),
        "desc",
      )
      .take(maxItems)
      .pipe(Effect.orDie);
  }),
);

export default GroupImpl.make(schema, desktopSpec).pipe(
  Layer.provide(registerHost),
  Layer.provide(heartbeatHost),
  Layer.provide(listHosts),
  Layer.provide(issueGrant),
  Layer.provide(revokeHost),
  Layer.provide(enqueueExec),
  Layer.provide(pendingForHost),
  Layer.provide(claimExec),
  Layer.provide(completeExec),
  Layer.provide(watchExec),
  Layer.provide(listAudit),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);

export const snapshotsDesktopInternalLayer = Layer.mergeAll(
  desktopHostsInternalLayer,
  desktopExecInternalLayer,
);
