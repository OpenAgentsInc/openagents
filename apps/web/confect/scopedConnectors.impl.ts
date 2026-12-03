import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import scopedConnectorsSpec from "./scopedConnectors.spec";

const getConnectionInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "getConnectionInternal",
  ({ connectionId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("oauthConnections")
        .index("by_connectionId", (q) => q.eq("connectionId", connectionId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(existing);
    }),
);

const listConnectionsByOwnerInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "listConnectionsByOwnerInternal",
  ({ ownerScope, ownerId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("oauthConnections")
        .index("by_owner", (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertConnectionInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "upsertConnectionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const doc = {
        connectionId: args.connectionId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        createdByAccountId: args.createdByAccountId,
        provider: args.provider,
        authKind: args.authKind,
        displayName: args.displayName,
        accountLabel: args.accountLabel,
        ...(args.externalAccountId !== undefined
          ? { externalAccountId: args.externalAccountId }
          : {}),
        grantedScopes: args.grantedScopes,
        status: args.status,
        tokenEnc: args.tokenEnc,
        keyVersion: args.keyVersion,
        ...(args.expiresAtMs !== undefined ? { expiresAtMs: args.expiresAtMs } : {}),
        ...(args.lastError !== undefined ? { lastError: args.lastError } : {}),
        connectedMs: args.connectedMs,
        updatedMs: args.updatedMs,
      };
      const existing = yield* reader
        .table("oauthConnections")
        .index("by_connectionId", (q) => q.eq("connectionId", args.connectionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existing)) {
        yield* writer
          .table("oauthConnections")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("oauthConnections")
          .get(existing.value._id)
          .pipe(Effect.orDie);
        return updated;
      }
      const insertedId = yield* writer
        .table("oauthConnections")
        .insert(doc)
        .pipe(Effect.orDie);
      const inserted = yield* reader
        .table("oauthConnections")
        .get(insertedId)
        .pipe(Effect.orDie);
      return inserted;
    }),
);

const revokeConnectionCascadeInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "revokeConnectionCascadeInternal",
  ({ connectionId, updatedMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("oauthConnections")
        .index("by_connectionId", (q) => q.eq("connectionId", connectionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) {
        return { revoked: false, disabledMountCount: 0 };
      }
      const row = existing.value;
      yield* writer
        .table("oauthConnections")
        .replace(row._id, {
          connectionId: row.connectionId,
          ownerScope: row.ownerScope,
          ownerId: row.ownerId,
          createdByAccountId: row.createdByAccountId,
          provider: row.provider,
          authKind: row.authKind,
          displayName: row.displayName,
          accountLabel: row.accountLabel,
          ...(row.externalAccountId !== undefined
            ? { externalAccountId: row.externalAccountId }
            : {}),
          grantedScopes: [],
          status: "revoked",
          tokenEnc: "",
          keyVersion: "",
          connectedMs: row.connectedMs,
          updatedMs,
        })
        .pipe(Effect.orDie);

      const mounts = yield* reader
        .table("connectorMounts")
        .index("by_connectionId", (q) => q.eq("connectionId", connectionId))
        .collect()
        .pipe(Effect.orDie);
      let disabledMountCount = 0;
      for (const m of mounts) {
        if (m.enabled) {
          yield* writer
            .table("connectorMounts")
            .patch(m._id, { enabled: false, updatedMs })
            .pipe(Effect.orDie);
          disabledMountCount += 1;
        }
      }
      return { revoked: true, disabledMountCount };
    }),
);

const getMountInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "getMountInternal",
  ({ mountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("connectorMounts")
        .index("by_mountId", (q) => q.eq("mountId", mountId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(existing);
    }),
);

const listMountsByTargetInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "listMountsByTargetInternal",
  ({ targetScope, targetId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("connectorMounts")
        .index("by_target", (q) => q.eq("targetScope", targetScope).eq("targetId", targetId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const listMountsByConnectionInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "listMountsByConnectionInternal",
  ({ connectionId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("connectorMounts")
        .index("by_connectionId", (q) => q.eq("connectionId", connectionId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertMountInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "upsertMountInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const doc = {
        mountId: args.mountId,
        targetScope: args.targetScope,
        targetId: args.targetId,
        connectionId: args.connectionId,
        provider: args.provider,
        alias: args.alias,
        displayName: args.displayName,
        visibility: args.visibility,
        accessMode: args.accessMode,
        enabled: args.enabled,
        resourceFilterJson: args.resourceFilterJson,
        ...(args.syncCursor !== undefined ? { syncCursor: args.syncCursor } : {}),
        ...(args.syncStatus !== undefined ? { syncStatus: args.syncStatus } : {}),
        ...(args.lastSyncedMs !== undefined ? { lastSyncedMs: args.lastSyncedMs } : {}),
        ...(args.syncedFileCount !== undefined ? { syncedFileCount: args.syncedFileCount } : {}),
        ...(args.syncError !== undefined ? { syncError: args.syncError } : {}),
        createdByAccountId: args.createdByAccountId,
        createdMs: args.createdMs,
        updatedMs: args.updatedMs,
      };
      const existing = yield* reader
        .table("connectorMounts")
        .index("by_mountId", (q) => q.eq("mountId", args.mountId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existing)) {
        yield* writer
          .table("connectorMounts")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("connectorMounts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
        return updated;
      }
      const insertedId = yield* writer
        .table("connectorMounts")
        .insert(doc)
        .pipe(Effect.orDie);
      const inserted = yield* reader
        .table("connectorMounts")
        .get(insertedId)
        .pipe(Effect.orDie);
      return inserted;
    }),
);

const deleteMountInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "deleteMountInternal",
  ({ mountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("connectorMounts")
        .index("by_mountId", (q) => q.eq("mountId", mountId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) {
        return { deleted: false, purgedSyncedFiles: 0 };
      }
      yield* writer.table("connectorMounts").delete(existing.value._id).pipe(Effect.orDie);
      const syncedFiles = yield* reader
        .table("connectorSyncedFiles")
        .index("by_mount", (q) => q.eq("mountId", mountId))
        .collect()
        .pipe(Effect.orDie);
      for (const f of syncedFiles) {
        yield* writer.table("connectorSyncedFiles").delete(f._id).pipe(Effect.orDie);
      }
      return { deleted: true, purgedSyncedFiles: syncedFiles.length };
    }),
);

const listProjectOverridesInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "listProjectOverridesInternal",
  ({ projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("projectConnectorOverrides")
        .index("by_project", (q) => q.eq("projectId", projectId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertProjectOverrideInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "upsertProjectOverrideInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("projectConnectorOverrides")
        .index("by_project_mount", (q) =>
          q.eq("projectId", args.projectId).eq("teamMountId", args.teamMountId),
        )
        .first()
        .pipe(Effect.orDie);
      const doc = {
        projectId: args.projectId,
        teamMountId: args.teamMountId,
        enabled: args.enabled,
        updatedByAccountId: args.updatedByAccountId,
        updatedMs: args.updatedMs,
      };
      if (Option.isSome(existing)) {
        yield* writer
          .table("projectConnectorOverrides")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        const updated = yield* reader
          .table("projectConnectorOverrides")
          .get(existing.value._id)
          .pipe(Effect.orDie);
        return updated;
      }
      const insertedId = yield* writer
        .table("projectConnectorOverrides")
        .insert(doc)
        .pipe(Effect.orDie);
      const inserted = yield* reader
        .table("projectConnectorOverrides")
        .get(insertedId)
        .pipe(Effect.orDie);
      return inserted;
    }),
);

const listSyncedFilesByMountInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "listSyncedFilesByMountInternal",
  ({ mountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("connectorSyncedFiles")
        .index("by_mount", (q) => q.eq("mountId", mountId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertSyncedFilesBatchInternal = FunctionImpl.make(
  schema,
  scopedConnectorsSpec,
  "upsertSyncedFilesBatchInternal",
  ({ mountId, files }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      let upsertedCount = 0;
      for (const file of files) {
        const syncKey = `${mountId}::${file.externalFileId}`;
        const doc = {
          syncKey,
          mountId,
          externalFileId: file.externalFileId,
          ...(file.parentExternalId !== undefined
            ? { parentExternalId: file.parentExternalId }
            : {}),
          name: file.name,
          relativePath: file.relativePath,
          mimeType: file.mimeType,
          ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes } : {}),
          ...(file.modifiedTime !== undefined ? { modifiedTime: file.modifiedTime } : {}),
          ...(file.md5Checksum !== undefined ? { md5Checksum: file.md5Checksum } : {}),
          ...(file.webViewLink !== undefined ? { webViewLink: file.webViewLink } : {}),
          isFolder: file.isFolder,
          ...(file.contentPreview !== undefined ? { contentPreview: file.contentPreview } : {}),
          deleted: file.deleted,
          syncedMs: file.syncedMs,
        };
        const existing = yield* reader
          .table("connectorSyncedFiles")
          .index("by_syncKey", (q) => q.eq("syncKey", syncKey))
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(existing)) {
          yield* writer
            .table("connectorSyncedFiles")
            .replace(existing.value._id, doc)
            .pipe(Effect.orDie);
        } else {
          yield* writer
            .table("connectorSyncedFiles")
            .insert(doc)
            .pipe(Effect.orDie);
        }
        upsertedCount += 1;
      }
      return { upsertedCount };
    }),
);

export default GroupImpl.make(schema, scopedConnectorsSpec).pipe(
  Layer.provide(getConnectionInternal),
  Layer.provide(listConnectionsByOwnerInternal),
  Layer.provide(upsertConnectionInternal),
  Layer.provide(revokeConnectionCascadeInternal),
  Layer.provide(getMountInternal),
  Layer.provide(listMountsByTargetInternal),
  Layer.provide(listMountsByConnectionInternal),
  Layer.provide(upsertMountInternal),
  Layer.provide(deleteMountInternal),
  Layer.provide(listProjectOverridesInternal),
  Layer.provide(upsertProjectOverrideInternal),
  Layer.provide(listSyncedFilesByMountInternal),
  Layer.provide(upsertSyncedFilesBatchInternal),
  GroupImpl.finalize,
);
