import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import encryptionKeysSpec from "./encryptionKeys.spec";

const getActiveTenantKeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getActiveTenantKeyInternal",
  ({ tenantScope, tenantId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const activeRows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_status", (q) =>
          q
            .eq("tenantScope", tenantScope)
            .eq("tenantId", tenantId)
            .eq("status", "active"),
        )
        .collect()
        .pipe(Effect.orDie);
      if (activeRows.length === 0) return null;
      return [...activeRows].sort((a, b) => b.keyEpoch - a.keyEpoch)[0] ?? null;
    }),
);

const getTenantKeyByEpochInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getTenantKeyByEpochInternal",
  ({ tenantScope, tenantId, keyEpoch }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q
            .eq("tenantScope", tenantScope)
            .eq("tenantId", tenantId)
            .eq("keyEpoch", keyEpoch),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const listTenantKeysInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listTenantKeysInternal",
  ({ tenantScope, tenantId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q.eq("tenantScope", tenantScope).eq("tenantId", tenantId),
        )
        .collect()
        .pipe(Effect.orDie);
      return [...rows].sort((a, b) => b.keyEpoch - a.keyEpoch);
    }),
);

const listKeysNeedingRekeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "listKeysNeedingRekeyInternal",
  ({ targetKmsKeyVersion, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = Math.min(Math.max(1, Math.floor(limit ?? 100)), 500);
      const rows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_kmsKeyVersion")
        .collect()
        .pipe(Effect.orDie);
      return rows
        .filter(
          (r) =>
            r.status !== "revoked" &&
            r.kmsKeyVersion !== targetKmsKeyVersion,
        )
        .slice(0, maxRows);
    }),
);

const upsertTenantKeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "upsertTenantKeyInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q
            .eq("tenantScope", args.tenantScope)
            .eq("tenantId", args.tenantId)
            .eq("keyEpoch", args.keyEpoch),
        )
        .first()
        .pipe(Effect.orDie);

      const doc = {
        tenantScope: args.tenantScope,
        tenantId: args.tenantId,
        keyEpoch: args.keyEpoch,
        kmsProvider: args.kmsProvider,
        kmsKeyResource: args.kmsKeyResource,
        kmsKeyVersion: args.kmsKeyVersion,
        ...(args.hkdfSaltKeyVersion !== undefined
          ? { hkdfSaltKeyVersion: args.hkdfSaltKeyVersion }
          : {}),
        wrappedDekB64: args.wrappedDekB64,
        ...(args.cmkConfigId !== undefined
          ? { cmkConfigId: args.cmkConfigId }
          : {}),
        status: args.status,
        writeCountEstimate: args.writeCountEstimate,
        createdMs: Option.isSome(existing)
          ? existing.value.createdMs
          : args.createdMs,
        ...(args.rotatedAtMs !== undefined
          ? { rotatedAtMs: args.rotatedAtMs }
          : {}),
        ...(args.revokedAtMs !== undefined
          ? { revokedAtMs: args.revokedAtMs }
          : {}),
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("tenantEncryptionKeys")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("tenantEncryptionKeys")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("tenantEncryptionKeys")
        .insert(doc)
        .pipe(Effect.orDie);
      return yield* reader
        .table("tenantEncryptionKeys")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const rotateTenantKeyInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "rotateTenantKeyInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const rows = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q.eq("tenantScope", args.tenantScope).eq("tenantId", args.tenantId),
        )
        .collect()
        .pipe(Effect.orDie);

      let maxEpoch = 0;
      for (const row of rows) {
        if (row.keyEpoch > maxEpoch) maxEpoch = row.keyEpoch;
        if (row.status === "active") {
          yield* writer
            .table("tenantEncryptionKeys")
            .patch(row._id, {
              status: "decrypt_only",
              rotatedAtMs: args.nowMs,
            })
            .pipe(Effect.orDie);
        }
      }

      const nextEpoch = maxEpoch + 1;
      const id = yield* writer
        .table("tenantEncryptionKeys")
        .insert({
          tenantScope: args.tenantScope,
          tenantId: args.tenantId,
          keyEpoch: nextEpoch,
          kmsProvider: args.kmsProvider,
          kmsKeyResource: args.kmsKeyResource,
          kmsKeyVersion: args.kmsKeyVersion,
          hkdfSaltKeyVersion: args.kmsKeyVersion,
          wrappedDekB64: args.wrappedDekB64,
          ...(args.cmkConfigId !== undefined
            ? { cmkConfigId: args.cmkConfigId }
            : {}),
          status: "active",
          writeCountEstimate: 0,
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("tenantEncryptionKeys")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const rekeyWrappedDekInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "rekeyWrappedDekInternal",
  ({ tenantScope, tenantId, keyEpoch, kmsKeyVersion, wrappedDekB64 }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("tenantEncryptionKeys")
        .index("by_tenant_epoch", (q) =>
          q
            .eq("tenantScope", tenantScope)
            .eq("tenantId", tenantId)
            .eq("keyEpoch", keyEpoch),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) return null;

      yield* writer
        .table("tenantEncryptionKeys")
        .patch(existing.value._id, {
          kmsKeyVersion,
          hkdfSaltKeyVersion:
            existing.value.hkdfSaltKeyVersion ?? existing.value.kmsKeyVersion,
          wrappedDekB64,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("tenantEncryptionKeys")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const getTeamCmkConfigInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getTeamCmkConfigInternal",
  ({ teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("cmkConfigurations")
        .index("by_teamId", (q) => q.eq("teamId", teamId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const getCmkConfigByIdInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "getCmkConfigByIdInternal",
  ({ cmkKeyId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("cmkConfigurations")
        .index("by_cmkKeyId", (q) => q.eq("cmkKeyId", cmkKeyId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertCmkConfigInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "upsertCmkConfigInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("cmkConfigurations")
        .index("by_teamId", (q) => q.eq("teamId", args.teamId))
        .first()
        .pipe(Effect.orDie);

      const doc = {
        teamId: args.teamId,
        cmkKeyId: args.cmkKeyId,
        kmsProvider: args.kmsProvider,
        kmsKeyResource: args.kmsKeyResource,
        serviceAccountEmail: args.serviceAccountEmail,
        status: args.status,
        lastVerifiedMs: args.lastVerifiedMs,
        createdMs: Option.isSome(existing)
          ? existing.value.createdMs
          : args.createdMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("cmkConfigurations")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("cmkConfigurations")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("cmkConfigurations")
        .insert(doc)
        .pipe(Effect.orDie);
      return yield* reader
        .table("cmkConfigurations")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const updateCmkConfigStatusInternal = FunctionImpl.make(
  schema,
  encryptionKeysSpec,
  "updateCmkConfigStatusInternal",
  ({ teamId, status, lastVerifiedMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("cmkConfigurations")
        .index("by_teamId", (q) => q.eq("teamId", teamId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) return null;

      yield* writer
        .table("cmkConfigurations")
        .patch(existing.value._id, {
          status,
          ...(lastVerifiedMs !== undefined ? { lastVerifiedMs } : {}),
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("cmkConfigurations")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

export default GroupImpl.make(schema, encryptionKeysSpec).pipe(
  Layer.provide(getActiveTenantKeyInternal),
  Layer.provide(getTenantKeyByEpochInternal),
  Layer.provide(listTenantKeysInternal),
  Layer.provide(listKeysNeedingRekeyInternal),
  Layer.provide(upsertTenantKeyInternal),
  Layer.provide(rotateTenantKeyInternal),
  Layer.provide(rekeyWrappedDekInternal),
  Layer.provide(getTeamCmkConfigInternal),
  Layer.provide(getCmkConfigByIdInternal),
  Layer.provide(upsertCmkConfigInternal),
  Layer.provide(updateCmkConfigStatusInternal),
  GroupImpl.finalize,
);
