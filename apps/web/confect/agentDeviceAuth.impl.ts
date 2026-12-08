import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import agentDeviceAuthSpec from "./agentDeviceAuth.spec";

const DEFAULT_MIN_POLL_INTERVAL_MS = 2_000;

const createDeviceCodeInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "createDeviceCodeInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("agentDeviceCodes")
        .insert({
          deviceCodeHash: args.deviceCodeHash,
          userCode: args.userCode,
          clientName: args.clientName,
          requestedScopes: [...args.requestedScopes],
          ...(args.teamHint !== undefined ? { teamHint: args.teamHint } : {}),
          ...(args.projectHint !== undefined
            ? { projectHint: args.projectHint }
            : {}),
          ...(args.accessHint !== undefined
            ? { accessHint: args.accessHint }
            : {}),
          status: "pending",
          createdMs: args.createdMs,
          expiresAtMs: args.expiresAtMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("agentDeviceCodes")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const getDeviceCodeByUserCodeInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "getDeviceCodeByUserCodeInternal",
  ({ userCode }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("agentDeviceCodes")
        .index(
          "by_userCode",
          (q) => q.eq("userCode", userCode.trim().toUpperCase()),
          "desc",
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const approveDeviceCodeInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "approveDeviceCodeInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const cleanCode = args.userCode.trim().toUpperCase();
      const found = yield* reader
        .table("agentDeviceCodes")
        .index("by_userCode", (q) => q.eq("userCode", cleanCode), "desc")
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) {
        return { ok: false, reason: "not_found", doc: null };
      }
      const doc = found.value;
      if (args.nowMs >= doc.expiresAtMs || doc.status === "expired") {
        if (doc.status === "pending") {
          yield* writer
            .table("agentDeviceCodes")
            .patch(doc._id, { status: "expired" })
            .pipe(Effect.orDie);
        }
        return { ok: false, reason: "expired", doc };
      }
      if (doc.status !== "pending") {
        return { ok: false, reason: `already_${doc.status}`, doc };
      }

      if (args.approvedTeamId !== undefined && args.approvedTeamId.length > 0) {
        const m = yield* reader
          .table("teamMembers")
          .index("by_team_account", (q) =>
            q
              .eq("teamId", args.approvedTeamId!)
              .eq("accountId", args.approvedByAccountId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(m)) {
          return { ok: false, reason: "not_team_member", doc };
        }
      }

      yield* writer
        .table("agentDeviceCodes")
        .patch(doc._id, {
          status: "approved",
          approvedByAccountId: args.approvedByAccountId,
          ...(args.approvedTeamId !== undefined
            ? { approvedTeamId: args.approvedTeamId }
            : {}),
          ...(args.approvedProjectId !== undefined
            ? { approvedProjectId: args.approvedProjectId }
            : {}),
          ...(args.approvedDefaultAccess !== undefined
            ? { approvedDefaultAccess: args.approvedDefaultAccess }
            : {}),
          approvedScopes: [...args.approvedScopes],
          tokenSessionId: args.tokenSessionId,
          encryptedToken: args.encryptedToken,
          tokenExpiresAtMs: args.tokenExpiresAtMs,
          approvedAtMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("agentDeviceCodes")
        .get(doc._id)
        .pipe(Effect.orDie);
      return { ok: true, doc: updated };
    }),
);

const denyDeviceCodeInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "denyDeviceCodeInternal",
  ({ userCode, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("agentDeviceCodes")
        .index(
          "by_userCode",
          (q) => q.eq("userCode", userCode.trim().toUpperCase()),
          "desc",
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found) || found.value.status !== "pending") {
        return { ok: false };
      }
      yield* writer
        .table("agentDeviceCodes")
        .patch(found.value._id, {
          status: "denied",
          approvedAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      return { ok: true };
    }),
);

const pollDeviceCodeInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "pollDeviceCodeInternal",
  ({ deviceCodeHash, minIntervalMs, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("agentDeviceCodes")
        .index("by_deviceCodeHash", (q) =>
          q.eq("deviceCodeHash", deviceCodeHash),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) {
        return { outcome: "not_found" as const, doc: null };
      }
      const doc = found.value;
      if (
        (doc.status === "pending" || doc.status === "approved") &&
        nowMs >= doc.expiresAtMs
      ) {
        yield* writer
          .table("agentDeviceCodes")
          .patch(doc._id, {
            status: "expired",
            encryptedToken: undefined,
          })
          .pipe(Effect.orDie);
        const expiredDoc = yield* reader
          .table("agentDeviceCodes")
          .get(doc._id)
          .pipe(Effect.orDie);
        return { outcome: "expired_token" as const, doc: expiredDoc };
      }
      if (doc.status === "expired" || doc.status === "consumed" || doc.status === "revoked") {
        return { outcome: "expired_token" as const, doc };
      }
      if (doc.status === "denied") {
        return { outcome: "access_denied" as const, doc };
      }
      if (doc.status === "pending") {
        const minGap = minIntervalMs ?? DEFAULT_MIN_POLL_INTERVAL_MS;
        const tooFast =
          doc.lastPolledAtMs !== undefined &&
          nowMs - doc.lastPolledAtMs < minGap;
        yield* writer
          .table("agentDeviceCodes")
          .patch(doc._id, { lastPolledAtMs: nowMs })
          .pipe(Effect.orDie);
        return {
          outcome: tooFast
            ? ("slow_down" as const)
            : ("authorization_pending" as const),
          doc,
        };
      }

      // status === "approved": atomically consume and wipe `encryptedToken` so it can never be replayed
      const tokenCiphertext = doc.encryptedToken;
      yield* writer
        .table("agentDeviceCodes")
        .patch(doc._id, {
          status: "consumed",
          encryptedToken: undefined,
          consumedAtMs: nowMs,
          lastPolledAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      const consumedDoc = yield* reader
        .table("agentDeviceCodes")
        .get(doc._id)
        .pipe(Effect.orDie);
      return {
        outcome: "approved" as const,
        doc: consumedDoc,
        ...(tokenCiphertext !== undefined
          ? { encryptedToken: tokenCiphertext }
          : {}),
      };
    }),
);

const recordIssuedAgentTokenInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "recordIssuedAgentTokenInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("agentDeviceCodes")
        .insert({
          deviceCodeHash: args.deviceCodeHash,
          userCode: args.userCode,
          clientName: args.clientName,
          requestedScopes: [...args.approvedScopes],
          status: "consumed",
          approvedByAccountId: args.approvedByAccountId,
          ...(args.approvedTeamId !== undefined
            ? { approvedTeamId: args.approvedTeamId }
            : {}),
          ...(args.approvedProjectId !== undefined
            ? { approvedProjectId: args.approvedProjectId }
            : {}),
          ...(args.approvedDefaultAccess !== undefined
            ? { approvedDefaultAccess: args.approvedDefaultAccess }
            : {}),
          approvedScopes: [...args.approvedScopes],
          tokenSessionId: args.tokenSessionId,
          tokenExpiresAtMs: args.tokenExpiresAtMs,
          approvedAtMs: args.nowMs,
          consumedAtMs: args.nowMs,
          createdMs: args.nowMs,
          expiresAtMs: args.tokenExpiresAtMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("agentDeviceCodes")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const listAgentTokensByAccountInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "listAgentTokensByAccountInternal",
  ({ accountId, teamId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        limit !== undefined && Number.isFinite(limit)
          ? Math.max(1, Math.min(200, Math.floor(limit)))
          : 50;
      const rows = yield* reader
        .table("agentDeviceCodes")
        .index(
          "by_account_created",
          (q) => q.eq("approvedByAccountId", accountId),
          "desc",
        )
        .take(cap * 2)
        .pipe(Effect.orDie);
      const cleanTeam = teamId?.trim() ?? "";
      const out = [];
      for (const r of rows) {
        if (!r.tokenSessionId) continue;
        if (cleanTeam.length > 0 && r.approvedTeamId !== cleanTeam) continue;
        out.push({
          tokenSessionId: r.tokenSessionId,
          clientName: r.clientName,
          scopes: [...(r.approvedScopes ?? r.requestedScopes)],
          ...(r.approvedTeamId !== undefined
            ? { approvedTeamId: r.approvedTeamId }
            : {}),
          ...(r.approvedProjectId !== undefined
            ? { approvedProjectId: r.approvedProjectId }
            : {}),
          ...(r.approvedDefaultAccess !== undefined
            ? { approvedDefaultAccess: r.approvedDefaultAccess }
            : {}),
          status: r.status,
          createdMs: r.createdMs,
          ...(r.approvedAtMs !== undefined
            ? { approvedAtMs: r.approvedAtMs }
            : {}),
          ...(r.tokenExpiresAtMs !== undefined
            ? { tokenExpiresAtMs: r.tokenExpiresAtMs }
            : {}),
          ...(r.revokedAtMs !== undefined ? { revokedAtMs: r.revokedAtMs } : {}),
        });
        if (out.length >= cap) break;
      }
      return out;
    }),
);

const revokeAgentTokenInternal = FunctionImpl.make(
  schema,
  agentDeviceAuthSpec,
  "revokeAgentTokenInternal",
  ({ accountId, tokenSessionId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("agentDeviceCodes")
        .index("by_tokenSessionId", (q) =>
          q.eq("tokenSessionId", tokenSessionId),
        )
        .first()
        .pipe(Effect.orDie);
      if (
        Option.isNone(existing) ||
        existing.value.approvedByAccountId !== accountId
      ) {
        return { ok: false };
      }
      yield* writer
        .table("agentDeviceCodes")
        .patch(existing.value._id, {
          status: "revoked",
          encryptedToken: undefined,
          revokedAtMs: nowMs,
        })
        .pipe(Effect.orDie);

      const alreadyRevoked = yield* reader
        .table("revokedSessions")
        .index("by_sid", (q) => q.eq("sid", tokenSessionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(alreadyRevoked)) {
        yield* writer
          .table("revokedSessions")
          .insert({
            sid: tokenSessionId,
            accountId,
            revokedAtMs: nowMs,
            reason: "agent_token_revoked",
            ...(existing.value.tokenExpiresAtMs !== undefined
              ? { expiresAtMs: existing.value.tokenExpiresAtMs }
              : {}),
          })
          .pipe(Effect.orDie);
      }
      return { ok: true };
    }),
);

export default GroupImpl.make(schema, agentDeviceAuthSpec).pipe(
  Layer.provide(createDeviceCodeInternal),
  Layer.provide(getDeviceCodeByUserCodeInternal),
  Layer.provide(approveDeviceCodeInternal),
  Layer.provide(denyDeviceCodeInternal),
  Layer.provide(pollDeviceCodeInternal),
  Layer.provide(recordIssuedAgentTokenInternal),
  Layer.provide(listAgentTokensByAccountInternal),
  Layer.provide(revokeAgentTokenInternal),
  GroupImpl.finalize,
);
