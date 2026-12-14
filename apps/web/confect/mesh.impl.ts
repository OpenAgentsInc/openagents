import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import meshSpec from "./mesh.spec";
import { meshRolloutsAndFleetLayer } from "./shared/meshRolloutsAndFleet";
import { meshSettlementAndPylonsLayer } from "./shared/meshSettlementAndPylons";

const getEarnPreferencesInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getEarnPreferencesInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("meshEarnPreferences")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertEarnPreferencesInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "upsertEarnPreferencesInternal",
  ({ accountId, enabled, mode, classes, updatedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("meshEarnPreferences")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("meshEarnPreferences")
          .patch(existing.value._id, {
            enabled,
            mode,
            classes,
            updatedAtMs,
          })
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("meshEarnPreferences")
          .get(existing.value._id)
          .pipe(Effect.orDie);
        return updated;
      }

      const id = yield* writer
        .table("meshEarnPreferences")
        .insert({
          accountId,
          enabled,
          mode,
          classes,
          updatedAtMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("meshEarnPreferences")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const listApiKeysByAccountInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "listApiKeysByAccountInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("meshApiKeys")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      return [...rows].sort((a, b) => b.createdAtMs - a.createdAtMs);
    }),
);

const getApiKeyByHashInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getApiKeyByHashInternal",
  ({ keyHashSha256 }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("meshApiKeys")
        .index("by_keyHash", (q) => q.eq("keyHashSha256", keyHashSha256))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const getApiKeyByIdInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getApiKeyByIdInternal",
  ({ keyId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("meshApiKeys")
        .index("by_keyId", (q) => q.eq("keyId", keyId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const createApiKeyInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "createApiKeyInternal",
  ({
    keyId,
    accountId,
    teamId,
    workspaceName,
    createdByName,
    label,
    prefix,
    keyHashSha256,
    minTier,
    scopes,
    whiteLabel,
    promptCacheMode,
    expiresAtMs,
    createdAtMs,
    rotateKeyId,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      let rotatedKeyId: string | null = null;
      if (rotateKeyId !== undefined && rotateKeyId.trim().length > 0) {
        const prior = yield* reader
          .table("meshApiKeys")
          .index("by_keyId", (q) => q.eq("keyId", rotateKeyId.trim()))
          .first()
          .pipe(Effect.orDie);
        if (Option.isNone(prior)) {
          return {
            ok: false,
            code: "rotate_key_not_found",
            rotatedKeyId: null,
            key: null,
          };
        }
        if (prior.value.accountId !== accountId) {
          return {
            ok: false,
            code: "forbidden",
            rotatedKeyId: null,
            key: null,
          };
        }
        if (prior.value.revokedAtMs === null) {
          yield* writer
            .table("meshApiKeys")
            .patch(prior.value._id, { revokedAtMs: createdAtMs })
            .pipe(Effect.orDie);
        }
        rotatedKeyId = prior.value.keyId;
      }

      const id = yield* writer
        .table("meshApiKeys")
        .insert({
          keyId,
          accountId,
          ...(teamId !== undefined ? { teamId } : {}),
          ...(workspaceName !== undefined ? { workspaceName } : {}),
          ...(createdByName !== undefined ? { createdByName } : {}),
          label,
          prefix,
          keyHashSha256,
          minTier,
          scopes,
          ...(whiteLabel !== undefined ? { whiteLabel } : {}),
          ...(promptCacheMode !== undefined ? { promptCacheMode } : {}),
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
          createdAtMs,
          lastUsedAtMs: null,
          revokedAtMs: null,
        })
        .pipe(Effect.orDie);

      const inserted = yield* reader
        .table("meshApiKeys")
        .get(id)
        .pipe(Effect.orDie);

      return {
        ok: true,
        rotatedKeyId,
        key: inserted,
      };
    }),
);

const updateApiKeyInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "updateApiKeyInternal",
  ({ accountId, keyId, label, minTier, whiteLabel, promptCacheMode, expiresAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const found = yield* reader
        .table("meshApiKeys")
        .index("by_keyId", (q) => q.eq("keyId", keyId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(found)) {
        return { ok: false, code: "not_found", key: null };
      }
      if (found.value.accountId !== accountId) {
        return { ok: false, code: "forbidden", key: null };
      }
      if (found.value.revokedAtMs !== null) {
        return { ok: false, code: "key_revoked", key: null };
      }

      yield* writer
        .table("meshApiKeys")
        .patch(found.value._id, {
          ...(label !== undefined ? { label } : {}),
          ...(minTier !== undefined ? { minTier } : {}),
          ...(whiteLabel !== undefined ? { whiteLabel } : {}),
          ...(promptCacheMode !== undefined ? { promptCacheMode } : {}),
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("meshApiKeys")
        .get(found.value._id)
        .pipe(Effect.orDie);

      return { ok: true, key: updated };
    }),
);

const revokeApiKeyInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "revokeApiKeyInternal",
  ({ accountId, keyId, revokedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const found = yield* reader
        .table("meshApiKeys")
        .index("by_keyId", (q) => q.eq("keyId", keyId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(found)) {
        return { ok: false, code: "not_found", key: null };
      }
      if (found.value.accountId !== accountId) {
        return { ok: false, code: "forbidden", key: null };
      }

      const effectiveRevokedAt = found.value.revokedAtMs ?? revokedAtMs;
      if (found.value.revokedAtMs === null) {
        yield* writer
          .table("meshApiKeys")
          .patch(found.value._id, { revokedAtMs: effectiveRevokedAt })
          .pipe(Effect.orDie);
      }

      const updated = yield* reader
        .table("meshApiKeys")
        .get(found.value._id)
        .pipe(Effect.orDie);

      return { ok: true, key: updated };
    }),
);

const touchApiKeyLastUsedInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "touchApiKeyLastUsedInternal",
  ({ keyId, lastUsedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const found = yield* reader
        .table("meshApiKeys")
        .index("by_keyId", (q) => q.eq("keyId", keyId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(found)) {
        return { ok: false };
      }

      yield* writer
        .table("meshApiKeys")
        .patch(found.value._id, { lastUsedAtMs })
        .pipe(Effect.orDie);
      return { ok: true };
    }),
);

const listForgeJobsByAccountInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "listForgeJobsByAccountInternal",
  ({ accountId, status }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("meshForgeJobs")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      const filtered =
        status !== undefined
          ? rows.filter((row) => row.status === status)
          : rows;
      return [...filtered].sort((a, b) => b.createdAtMs - a.createdAtMs);
    }),
);

const getForgeJobByIdInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "getForgeJobByIdInternal",
  ({ jobId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("meshForgeJobs")
        .index("by_jobId", (q) => q.eq("jobId", jobId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const createForgeJobInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "createForgeJobInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const id = yield* writer
        .table("meshForgeJobs")
        .insert({
          jobId: args.jobId,
          accountId: args.accountId,
          name: args.name,
          baseModel: args.baseModel,
          mode: args.mode,
          status: args.status,
          trainedTokens: args.trainedTokens,
          epochs: args.epochs,
          manifestName: args.manifestName,
          adapterSha256: args.adapterSha256,
          surgeryJobId: args.surgeryJobId,
          events: args.events,
          createdAtMs: args.createdAtMs,
          updatedAtMs: args.updatedAtMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("meshForgeJobs")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const updateForgeJobInternal = FunctionImpl.make(
  schema,
  meshSpec,
  "updateForgeJobInternal",
  ({ jobId, accountId, status, trainedTokens, adapterSha256, events, updatedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const found = yield* reader
        .table("meshForgeJobs")
        .index("by_jobId", (q) => q.eq("jobId", jobId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(found) || found.value.accountId !== accountId) {
        return { ok: false, job: null };
      }

      yield* writer
        .table("meshForgeJobs")
        .patch(found.value._id, {
          ...(status !== undefined ? { status } : {}),
          ...(trainedTokens !== undefined ? { trainedTokens } : {}),
          ...(adapterSha256 !== undefined ? { adapterSha256 } : {}),
          ...(events !== undefined ? { events } : {}),
          updatedAtMs,
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("meshForgeJobs")
        .get(found.value._id)
        .pipe(Effect.orDie);
      return { ok: true, job: updated };
    }),
);

export default GroupImpl.make(schema, meshSpec).pipe(
  Layer.provide(
    Layer.mergeAll(
      getEarnPreferencesInternal,
      upsertEarnPreferencesInternal,
      listApiKeysByAccountInternal,
      getApiKeyByHashInternal,
      getApiKeyByIdInternal,
      createApiKeyInternal,
      updateApiKeyInternal,
      revokeApiKeyInternal,
      touchApiKeyLastUsedInternal,
      listForgeJobsByAccountInternal,
      getForgeJobByIdInternal,
      createForgeJobInternal,
      updateForgeJobInternal,
      meshSettlementAndPylonsLayer,
      meshRolloutsAndFleetLayer,
    ),
  ),
  GroupImpl.finalize,
);
