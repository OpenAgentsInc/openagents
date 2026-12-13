import { FunctionImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "../_generated/schema";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import snapshotsSpec from "../snapshots.spec";
import {
  DESKTOP_PRESENCE_TTL_MS,
  isPathWithinWorkspaceRoots,
  normalizeWorkspaceRoots,
  resolveFleetTelemetryPatch,
} from "./schemas";

const registerDesktopHostInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "registerDesktopHostInternal",
  ({
    accountId,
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
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const normalizedRoots = [...normalizeWorkspaceRoots(workspaceRoots)];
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

      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      let hostDoc;
      if (Option.isSome(existing)) {
        yield* writer
          .table("desktopHosts")
          .patch(existing.value._id, {
            label,
            hostname,
            platform,
            arch,
            generation: Math.max(existing.value.generation, generation),
            workspaceRoots: normalizedRoots,
            capabilities: [...capabilities],
            ...telemetryPatch,
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        hostDoc = yield* reader
          .table("desktopHosts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      } else {
        const id = yield* writer
          .table("desktopHosts")
          .insert({
            accountId,
            hostId,
            label,
            hostname,
            platform,
            arch,
            generation,
            epoch: 0,
            workspaceRoots: normalizedRoots,
            capabilities: [...capabilities],
            ...telemetryPatch,
            lastSeenMs: now,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        hostDoc = yield* reader
          .table("desktopHosts")
          .get(id)
          .pipe(Effect.orDie);
      }

      const grants = yield* reader
        .table("desktopGrants")
        .index("by_account_host_epoch", (q) =>
          q
            .eq("accountId", accountId)
            .eq("hostId", hostId)
            .eq("epoch", hostDoc.epoch),
        )
        .collect()
        .pipe(Effect.orDie);

      const activeGrants = grants
        .filter((g) => g.revokedMs === undefined && g.expiresMs > now)
        .sort((a, b) => b.issuedMs - a.issuedMs);

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId: "",
          execId: "",
          action: "register",
          command: "",
          cwd: normalizedRoots[0] ?? "",
          outcome: "ok",
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return {
        host: hostDoc,
        online: true,
        activeGrants,
      };
    }),
);

const heartbeatDesktopHostInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "heartbeatDesktopHostInternal",
  ({
    accountId,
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
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("desktopHosts")
        .index("by_account_hostId", (q) =>
          q.eq("accountId", accountId).eq("hostId", hostId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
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
            epoch: 0,
            host: null,
            control: null,
          };
        }
        return {
          ok: false,
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          epoch: 0,
          host: null,
          control: null,
        };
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

      const normalizedRoots =
        workspaceRoots !== undefined && workspaceRoots.length > 0
          ? [...normalizeWorkspaceRoots(workspaceRoots)]
          : undefined;

      yield* writer
        .table("desktopHosts")
        .patch(existing.value._id, {
          ...(label !== undefined && label.trim().length > 0
            ? { label: label.trim().slice(0, 80) }
            : {}),
          ...(hostname !== undefined && hostname.trim().length > 0
            ? { hostname: hostname.trim().slice(0, 128) }
            : {}),
          ...(platform !== undefined && platform.trim().length > 0
            ? { platform: platform.trim().slice(0, 32) }
            : {}),
          ...(arch !== undefined && arch.trim().length > 0
            ? { arch: arch.trim().slice(0, 32) }
            : {}),
          ...(generation !== undefined && Number.isFinite(generation)
            ? { generation: Math.max(existing.value.generation, Math.floor(generation)) }
            : {}),
          ...(normalizedRoots !== undefined && normalizedRoots.length > 0
            ? { workspaceRoots: normalizedRoots }
            : {}),
          ...(capabilities !== undefined && capabilities.length > 0
            ? { capabilities: [...capabilities] }
            : {}),
          ...telemetryPatch,
          lastSeenMs: now,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      const updatedHost = yield* reader
        .table("desktopHosts")
        .get(existing.value._id)
        .pipe(Effect.orDie);

      const queuedControl = yield* reader
        .table("desktopControlCommands")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("status", "queued"),
          "asc",
        )
        .first()
        .pipe(Effect.orDie);

      let control = null;
      if (Option.isSome(queuedControl)) {
        yield* writer
          .table("desktopControlCommands")
          .patch(queuedControl.value._id, {
            status: "dispatched",
            dispatchedAt: now,
          })
          .pipe(Effect.orDie);
        control = yield* reader
          .table("desktopControlCommands")
          .get(queuedControl.value._id)
          .pipe(Effect.orDie);
      }

      return {
        ok: true,
        status: 200,
        message: "",
        epoch: updatedHost.epoch,
        host: updatedHost,
        control,
      };
    }),
);

const issueDesktopGrantInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "issueDesktopGrantInternal",
  ({ accountId, grantId, hostId, rights, ttlMs, workspaceRoots }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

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
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          grant: null,
        };
      }

      const requestedRoots =
        workspaceRoots !== undefined && workspaceRoots.length > 0
          ? [...normalizeWorkspaceRoots(workspaceRoots)]
          : [...host.value.workspaceRoots];

      for (const r of requestedRoots) {
        if (!isPathWithinWorkspaceRoots(r, host.value.workspaceRoots)) {
          return {
            ok: false,
            code: "outside_workspace" as const,
            status: 403,
            message: `Grant root '${r}' is outside host workspace roots.`,
            grant: null,
          };
        }
      }

      const now = Date.now();
      const id = yield* writer
        .table("desktopGrants")
        .insert({
          accountId,
          hostId,
          grantId,
          epoch: host.value.epoch,
          rights: [...rights],
          workspaceRoots: requestedRoots,
          issuedMs: now,
          expiresMs: now + ttlMs,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("desktopAudit")
        .insert({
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
          createdMs: now,
        })
        .pipe(Effect.orDie);

      const grant = yield* reader
        .table("desktopGrants")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 201,
        message: "",
        grant,
      };
    }),
);

const revokeDesktopHostInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "revokeDesktopHostInternal",
  ({ accountId, grantId, hostId, reason }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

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
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          hostId,
          epoch: 0,
          revokedCount: 0,
        };
      }

      const now = Date.now();
      let epoch = host.value.epoch;
      let revokedCount = 0;

      if (grantId !== undefined && grantId.trim().length > 0) {
        const specific = yield* reader
          .table("desktopGrants")
          .index("by_grantId", (q) => q.eq("grantId", grantId.trim()))
          .first()
          .pipe(Effect.orDie);

        if (
          Option.isSome(specific) &&
          specific.value.accountId === accountId &&
          specific.value.hostId === hostId &&
          specific.value.revokedMs === undefined
        ) {
          yield* writer
            .table("desktopGrants")
            .patch(specific.value._id, { revokedMs: now })
            .pipe(Effect.orDie);
          revokedCount += 1;
        }
      } else {
        const prevEpoch = host.value.epoch;
        epoch = prevEpoch + 1;
        yield* writer
          .table("desktopHosts")
          .patch(host.value._id, { epoch, updatedMs: now })
          .pipe(Effect.orDie);

        const activeGrants = yield* reader
          .table("desktopGrants")
          .index("by_account_host_epoch", (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("epoch", prevEpoch),
          )
          .collect()
          .pipe(Effect.orDie);

        for (const grant of activeGrants) {
          if (grant.revokedMs === undefined) {
            yield* writer
              .table("desktopGrants")
              .patch(grant._id, { revokedMs: now })
              .pipe(Effect.orDie);
            revokedCount += 1;
          }
        }
      }

      yield* writer
        .table("desktopAudit")
        .insert({
          accountId,
          hostId,
          grantId: grantId ?? "",
          execId: "",
          action: "revoke",
          command: reason ?? "",
          cwd: "",
          outcome: `epoch:${epoch}`,
          refusalCode: "",
          exitCode: null,
          durationMs: null,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return {
        ok: true,
        status: 200,
        message: "",
        hostId,
        epoch,
        revokedCount,
      };
    }),
);

const listDesktopHostsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listDesktopHostsInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = Date.now();

      const hosts = yield* reader
        .table("desktopHosts")
        .index(
          "by_account_seen",
          (q) => q.eq("accountId", accountId),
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
              .eq("accountId", accountId)
              .eq("hostId", host.hostId)
              .eq("epoch", host.epoch),
          )
          .collect()
          .pipe(Effect.orDie);

        const activeGrants = grants
          .filter((g) => g.revokedMs === undefined && g.expiresMs > now)
          .sort((a, b) => b.issuedMs - a.issuedMs);

        summaries.push({
          host,
          online: now - host.lastSeenMs <= DESKTOP_PRESENCE_TTL_MS,
          activeGrants,
        });
      }

      const audit = yield* reader
        .table("desktopAudit")
        .index(
          "by_account_time",
          (q) => q.eq("accountId", accountId),
          "desc",
        )
        .take(50)
        .pipe(Effect.orDie);

      return { hosts: summaries, audit };
    }),
);

const claimNextDesktopExecInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "claimNextDesktopExecInternal",
  ({ accountId, draining, hostId }) =>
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
          code: "not_found" as const,
          status: 404,
          message: "Desktop host not registered.",
          request: null,
          execOp: null,
          control: null,
          epoch: 0,
        };
      }

      yield* writer
        .table("desktopHosts")
        .patch(host.value._id, { lastSeenMs: now })
        .pipe(Effect.orDie);

      const isDraining =
        Boolean(draining) ||
        host.value.drainState === "draining" ||
        host.value.drainState === "drained";

      const queuedControl = yield* reader
        .table("desktopControlCommands")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("status", "queued"),
          "asc",
        )
        .first()
        .pipe(Effect.orDie);

      let claimedControl = null;
      if (Option.isSome(queuedControl)) {
        yield* writer
          .table("desktopControlCommands")
          .patch(queuedControl.value._id, {
            status: "dispatched",
            dispatchedAt: now,
          })
          .pipe(Effect.orDie);
        claimedControl = yield* reader
          .table("desktopControlCommands")
          .get(queuedControl.value._id)
          .pipe(Effect.orDie);
      }

      const blockNewWork =
        isDraining ||
        (claimedControl !== null &&
          (claimedControl.action === "drain" ||
            claimedControl.action === "upgrade_now" ||
            claimedControl.action === "rollback" ||
            claimedControl.action === "restart_daemon"));

      const pendingOps = yield* reader
        .table("desktopExecOps")
        .index(
          "by_host_status",
          (q) =>
            q
              .eq("accountId", accountId)
              .eq("hostId", hostId)
              .eq("status", "pending"),
          "asc",
        )
        .take(25)
        .pipe(Effect.orDie);

      let claimedExecOp = null;
      for (const op of pendingOps) {
        if (blockNewWork && op.op === "start_exec") {
          continue;
        }
        yield* writer
          .table("desktopExecOps")
          .patch(op._id, {
            status: "claimed",
            claimedMs: now,
          })
          .pipe(Effect.orDie);
        claimedExecOp = yield* reader
          .table("desktopExecOps")
          .get(op._id)
          .pipe(Effect.orDie);
        break;
      }

      let claimedExec = null;
      if (!blockNewWork) {
        const pending = yield* reader
          .table("desktopExecs")
          .index(
            "by_host_status",
            (q) =>
              q
                .eq("accountId", accountId)
                .eq("hostId", hostId)
                .eq("status", "pending"),
            "asc",
          )
          .take(20)
          .pipe(Effect.orDie);

        for (const exec of pending) {
          const grant = yield* reader
            .table("desktopGrants")
            .index("by_grantId", (q) => q.eq("grantId", exec.grantId))
            .first()
            .pipe(Effect.orDie);

          let refusalCode:
            | "forbidden"
            | "revoked"
            | "expired"
            | "stale_epoch"
            | "missing_right"
            | "outside_workspace"
            | null = null;
          let refusalMsg = "";

          if (
            Option.isNone(grant) ||
            grant.value.accountId !== accountId ||
            grant.value.hostId !== hostId
          ) {
            refusalCode = "forbidden";
            refusalMsg = "No matching NIP-HOST grant found for this desktop host.";
          } else if (grant.value.revokedMs !== undefined) {
            refusalCode = "revoked";
            refusalMsg = "NIP-HOST grant has been revoked.";
          } else if (now > grant.value.expiresMs) {
            refusalCode = "expired";
            refusalMsg = "NIP-HOST grant has expired.";
          } else if (
            grant.value.epoch !== host.value.epoch ||
            exec.epoch !== host.value.epoch
          ) {
            refusalCode = "stale_epoch";
            refusalMsg = `Stale NIP-HOST epoch (host epoch ${host.value.epoch}, grant epoch ${grant.value.epoch}).`;
          } else if (!grant.value.rights.includes("terminal")) {
            refusalCode = "missing_right";
            refusalMsg = "NIP-HOST grant lacks required 'terminal' right.";
          } else if (
            !isPathWithinWorkspaceRoots(exec.cwd, grant.value.workspaceRoots) ||
            !isPathWithinWorkspaceRoots(exec.cwd, host.value.workspaceRoots)
          ) {
            refusalCode = "outside_workspace";
            refusalMsg = `Working directory '${exec.cwd}' is outside admitted NIP-WS workspace roots.`;
          }

          if (refusalCode !== null) {
            yield* writer
              .table("desktopExecs")
              .patch(exec._id, {
                status: "refused",
                refusalCode,
                error: refusalMsg,
                completedMs: now,
              })
              .pipe(Effect.orDie);
            continue;
          }

          yield* writer
            .table("desktopExecs")
            .patch(exec._id, {
              status: "claimed",
              claimedBy: hostId,
              claimedMs: now,
            })
            .pipe(Effect.orDie);

          claimedExec = yield* reader
            .table("desktopExecs")
            .get(exec._id)
            .pipe(Effect.orDie);
          break;
        }
      }

      return {
        ok: true,
        status: 200,
        message: "",
        request: claimedExec,
        execOp: claimedExecOp,
        control: claimedControl,
        epoch: host.value.epoch,
      };
    }),
);

const listAllDesktopHostsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listAllDesktopHostsInternal",
  ({ limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = Date.now();
      const cap =
        typeof limit === "number" && Number.isFinite(limit) && limit > 0
          ? Math.min(512, Math.trunc(limit))
          : 256;

      const hosts = yield* reader
        .table("desktopHosts")
        .index("by_lastSeenMs", (q) => q, "desc")
        .take(cap)
        .pipe(Effect.orDie);

      const summaries = [];
      for (const host of hosts) {
        const grants = yield* reader
          .table("desktopGrants")
          .index("by_account_host_epoch", (q) =>
            q
              .eq("accountId", host.accountId)
              .eq("hostId", host.hostId)
              .eq("epoch", host.epoch),
          )
          .collect()
          .pipe(Effect.orDie);

        const activeGrants = grants
          .filter((g) => g.revokedMs === undefined && g.expiresMs > now)
          .sort((a, b) => b.issuedMs - a.issuedMs);

        summaries.push({
          host,
          online: now - host.lastSeenMs <= DESKTOP_PRESENCE_TTL_MS,
          activeGrants,
        });
      }
      return summaries;
    }),
);

export const desktopHostsInternalLayer = Layer.mergeAll(
  registerDesktopHostInternal,
  heartbeatDesktopHostInternal,
  issueDesktopGrantInternal,
  revokeDesktopHostInternal,
  listDesktopHostsInternal,
  listAllDesktopHostsInternal,
  claimNextDesktopExecInternal,
);
