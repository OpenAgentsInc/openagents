import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import contextStoresSpec, { MemoryStorePreconditionError } from "./contextStores.spec";

const upsertMemoryStoreInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "upsertMemoryStoreInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("memoryStores")
        .index("by_memoryStoreId", (q) => q.eq("memoryStoreId", args.memoryStoreId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("memoryStores")
          .patch(existing.value._id, {
            name: args.name,
            description: args.description,
            ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("memoryStores")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("memoryStores")
        .insert({
          memoryStoreId: args.memoryStoreId,
          ownerScope: args.ownerScope,
          ownerId: args.ownerId,
          ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          name: args.name,
          description: args.description,
          totalBytes: 0,
          memoryCount: 0,
          status: "active",
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
          createdByAccountId: args.actorAccountId,
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("memoryStores").get(id).pipe(Effect.orDie);
    }),
);

const archiveMemoryStoreInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "archiveMemoryStoreInternal",
  ({ memoryStoreId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("memoryStores")
        .index("by_memoryStoreId", (q) => q.eq("memoryStoreId", memoryStoreId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;
      yield* writer
        .table("memoryStores")
        .patch(existing.value._id, {
          status: "archived",
          archivedMs: nowMs,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("memoryStores")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const listMemoryStoresByOwnerInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "listMemoryStoresByOwnerInternal",
  ({ ownerScope, ownerId, includeArchived }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const stores = yield* reader
        .table("memoryStores")
        .index(
          "by_owner",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
      return includeArchived ? stores : stores.filter((s) => s.status === "active");
    }),
);

const writeMemoryStoreEntryInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "writeMemoryStoreEntryInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const storeOpt = yield* reader
        .table("memoryStores")
        .index("by_memoryStoreId", (q) => q.eq("memoryStoreId", args.memoryStoreId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(storeOpt)) {
        return yield* new MemoryStorePreconditionError({
          code: "memory_store_not_found",
        });
      }
      const store = storeOpt.value;
      if (store.status === "archived") {
        return yield* new MemoryStorePreconditionError({
          code: "memory_store_archived",
        });
      }

      const byPath = yield* reader
        .table("memoryStoreEntries")
        .index("by_store_path", (q) =>
          q.eq("memoryStoreId", args.memoryStoreId).eq("path", args.path),
        )
        .first()
        .pipe(Effect.orDie);

      const byId = yield* reader
        .table("memoryStoreEntries")
        .index("by_memoryId", (q) => q.eq("memoryId", args.memoryId))
        .first()
        .pipe(Effect.orDie);

      if (args.createOnly && Option.isSome(byPath)) {
        return yield* new MemoryStorePreconditionError({
          code: "memory_path_conflict",
          conflictingMemoryId: byPath.value.memoryId,
        });
      }
      if (Option.isSome(byPath) && byPath.value.memoryId !== args.memoryId) {
        return yield* new MemoryStorePreconditionError({
          code: "memory_path_conflict",
          conflictingMemoryId: byPath.value.memoryId,
        });
      }
      if (
        args.expectedContentSha256 !== undefined &&
        Option.isSome(byId) &&
        byId.value.contentSha256 !== args.expectedContentSha256
      ) {
        return yield* new MemoryStorePreconditionError({
          code: "memory_precondition_failed",
        });
      }

      const isCreate = Option.isNone(byId);
      const prevBytes = Option.isSome(byId) ? byId.value.sizeBytes : 0;
      const entryId = isCreate
        ? yield* writer
            .table("memoryStoreEntries")
            .insert({
              memoryId: args.memoryId,
              memoryStoreId: args.memoryStoreId,
              ownerScope: store.ownerScope,
              ownerId: store.ownerId,
              path: args.path,
              content: args.content,
              contentSha256: args.contentSha256,
              sizeBytes: args.sizeBytes,
              currentVersionId: args.versionId,
              createdMs: args.nowMs,
              updatedMs: args.nowMs,
            })
            .pipe(Effect.orDie)
        : (yield* writer
            .table("memoryStoreEntries")
            .patch(byId.value._id, {
              path: args.path,
              content: args.content,
              contentSha256: args.contentSha256,
              sizeBytes: args.sizeBytes,
              currentVersionId: args.versionId,
              updatedMs: args.nowMs,
            })
            .pipe(Effect.orDie),
          byId.value._id);

      const verRowId = yield* writer
        .table("memoryStoreVersions")
        .insert({
          versionId: args.versionId,
          memoryStoreId: args.memoryStoreId,
          memoryId: args.memoryId,
          operation: isCreate ? "created" : "modified",
          path: args.path,
          content: args.content,
          contentSha256: args.contentSha256,
          sizeBytes: args.sizeBytes,
          actorType: args.actorType,
          actorId: args.actorId,
          ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
          ...(args.apiKeyId !== undefined ? { apiKeyId: args.apiKeyId } : {}),
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      yield* writer
        .table("memoryStores")
        .patch(store._id, {
          totalBytes: Math.max(0, store.totalBytes - prevBytes + args.sizeBytes),
          memoryCount: isCreate ? store.memoryCount + 1 : store.memoryCount,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const entry = yield* reader
        .table("memoryStoreEntries")
        .get(entryId)
        .pipe(Effect.orDie);
      const version = yield* reader
        .table("memoryStoreVersions")
        .get(verRowId)
        .pipe(Effect.orDie);
      return { entry, version };
    }),
);

const deleteMemoryStoreEntryInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "deleteMemoryStoreEntryInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const entryOpt = yield* reader
        .table("memoryStoreEntries")
        .index("by_memoryId", (q) => q.eq("memoryId", args.memoryId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(entryOpt)) return null;
      const entry = entryOpt.value;

      if (
        args.expectedContentSha256 !== undefined &&
        entry.contentSha256 !== args.expectedContentSha256
      ) {
        return yield* new MemoryStorePreconditionError({
          code: "memory_precondition_failed",
        });
      }

      yield* writer.table("memoryStoreEntries").delete(entry._id).pipe(Effect.orDie);

      const storeOpt = yield* reader
        .table("memoryStores")
        .index("by_memoryStoreId", (q) => q.eq("memoryStoreId", args.memoryStoreId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(storeOpt)) {
        yield* writer
          .table("memoryStores")
          .patch(storeOpt.value._id, {
            totalBytes: Math.max(0, storeOpt.value.totalBytes - entry.sizeBytes),
            memoryCount: Math.max(0, storeOpt.value.memoryCount - 1),
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
      }

      const verId = yield* writer
        .table("memoryStoreVersions")
        .insert({
          versionId: args.versionId,
          memoryStoreId: args.memoryStoreId,
          memoryId: args.memoryId,
          operation: "deleted",
          path: entry.path,
          actorType: args.actorType,
          actorId: args.actorId,
          ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
          ...(args.apiKeyId !== undefined ? { apiKeyId: args.apiKeyId } : {}),
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      return yield* reader.table("memoryStoreVersions").get(verId).pipe(Effect.orDie);
    }),
);

const redactMemoryVersionInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "redactMemoryVersionInternal",
  ({ versionId, redactedByActorId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("memoryStoreVersions")
        .index("by_versionId", (q) => q.eq("versionId", versionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;
      const prev = existing.value;
      yield* writer
        .table("memoryStoreVersions")
        .replace(prev._id, {
          versionId: prev.versionId,
          memoryStoreId: prev.memoryStoreId,
          memoryId: prev.memoryId,
          operation: prev.operation,
          actorType: prev.actorType,
          actorId: prev.actorId,
          ...(prev.sessionId !== undefined ? { sessionId: prev.sessionId } : {}),
          ...(prev.apiKeyId !== undefined ? { apiKeyId: prev.apiKeyId } : {}),
          redactedAtMs: nowMs,
          redactedByActorId,
          createdMs: prev.createdMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("memoryStoreVersions")
        .get(prev._id)
        .pipe(Effect.orDie);
    }),
);

const listMemoryStoreEntriesInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "listMemoryStoreEntriesInternal",
  ({ memoryStoreId, pathPrefix }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("memoryStoreEntries")
        .index("by_store_path", (q) => q.eq("memoryStoreId", memoryStoreId))
        .collect()
        .pipe(Effect.orDie);
      if (pathPrefix === undefined || pathPrefix.length === 0) return rows;
      return rows.filter((r) => r.path.startsWith(pathPrefix));
    }),
);

const listMemoryStoreVersionsInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "listMemoryStoreVersionsInternal",
  ({ memoryStoreId, memoryId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        limit === undefined || !Number.isFinite(limit)
          ? 100
          : Math.max(1, Math.min(250, Math.floor(limit)));
      if (memoryId !== undefined) {
        return yield* reader
          .table("memoryStoreVersions")
          .index("by_memory_created", (q) => q.eq("memoryId", memoryId), "desc")
          .take(cap)
          .pipe(Effect.orDie);
      }
      return yield* reader
        .table("memoryStoreVersions")
        .index("by_store_created", (q) => q.eq("memoryStoreId", memoryStoreId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const upsertContextChunkInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "upsertContextChunkInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("contextChunks")
        .index("by_chunkId", (q) => q.eq("chunkId", args.chunkId))
        .first()
        .pipe(Effect.orDie);

      const doc = {
        chunkId: args.chunkId,
        scope: args.scope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        visibility: args.visibility,
        sourceKind: args.sourceKind,
        sourceId: args.sourceId,
        ...(args.sourceRevision !== undefined
          ? { sourceRevision: args.sourceRevision }
          : {}),
        ...(args.mountId !== undefined ? { mountId: args.mountId } : {}),
        title: args.title,
        pathOrUrl: args.pathOrUrl,
        text: args.text,
        sha256: args.sha256,
        ...(args.tokenCount !== undefined ? { tokenCount: args.tokenCount } : {}),
        authorityTier: args.authorityTier,
        ...(args.embedding !== undefined ? { embedding: args.embedding } : {}),
        ...(args.edgesJson !== undefined ? { edgesJson: args.edgesJson } : {}),
        updatedMs: args.updatedMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("contextChunks")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("contextChunks")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("contextChunks").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("contextChunks").get(id).pipe(Effect.orDie);
    }),
);

const searchContextChunksInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "searchContextChunksInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        args.limit === undefined || !Number.isFinite(args.limit)
          ? 20
          : Math.max(1, Math.min(100, Math.floor(args.limit)));
      return yield* reader
        .table("contextChunks")
        .search("by_text", (q) => {
          let f = q
            .search("text", args.query)
            .eq("scope", args.scope)
            .eq("ownerId", args.ownerId);
          if (args.visibility !== undefined) {
            f = f.eq("visibility", args.visibility);
          }
          if (args.projectId !== undefined) {
            f = f.eq("projectId", args.projectId);
          }
          if (args.teamId !== undefined) {
            f = f.eq("teamId", args.teamId);
          }
          if (args.sourceKind !== undefined) {
            f = f.eq("sourceKind", args.sourceKind);
          }
          return f;
        })
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const listContextChunksInternal = FunctionImpl.make(
  schema,
  contextStoresSpec,
  "listContextChunksInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        args.limit === undefined || !Number.isFinite(args.limit)
          ? 100
          : Math.max(1, Math.min(300, Math.floor(args.limit)));
      if (args.projectId !== undefined && args.projectId.length > 0) {
        return yield* reader
          .table("contextChunks")
          .index("by_project", (q) => q.eq("projectId", args.projectId!), "desc")
          .take(cap)
          .pipe(Effect.orDie);
      }
      if (args.teamId !== undefined && args.teamId.length > 0) {
        return yield* reader
          .table("contextChunks")
          .index("by_team", (q) => q.eq("teamId", args.teamId!), "desc")
          .take(cap)
          .pipe(Effect.orDie);
      }
      if (args.scope !== undefined && args.ownerId !== undefined) {
        return yield* reader
          .table("contextChunks")
          .index(
            "by_scope_owner",
            (q) => q.eq("scope", args.scope!).eq("ownerId", args.ownerId!),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie);
      }
      return [];
    }),
);

export default GroupImpl.make(schema, contextStoresSpec).pipe(
  Layer.provide(upsertMemoryStoreInternal),
  Layer.provide(archiveMemoryStoreInternal),
  Layer.provide(listMemoryStoresByOwnerInternal),
  Layer.provide(writeMemoryStoreEntryInternal),
  Layer.provide(deleteMemoryStoreEntryInternal),
  Layer.provide(redactMemoryVersionInternal),
  Layer.provide(listMemoryStoreEntriesInternal),
  Layer.provide(listMemoryStoreVersionsInternal),
  Layer.provide(upsertContextChunkInternal),
  Layer.provide(searchContextChunksInternal),
  Layer.provide(listContextChunksInternal),
  GroupImpl.finalize,
);
