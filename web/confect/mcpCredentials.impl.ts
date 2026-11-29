import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import mcpCredentialsSpec from "./mcpCredentials.spec";

const getCredentialInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "getCredentialInternal",
  ({ lookupKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("mcpCredentials")
        .index("by_lookupKey", (q) => q.eq("lookupKey", lookupKey))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(existing);
    }),
);

const listProjectConnectorsAndTokensInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "listProjectConnectorsAndTokensInternal",
  ({ accountId, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const [connectors, tokens] = yield* Effect.all([
        reader
          .table("mcpCredentials")
          .index("by_account_project_kind", (q) =>
            q
              .eq("accountId", accountId)
              .eq("projectId", projectId)
              .eq("kind", "connector"),
          )
          .collect()
          .pipe(Effect.orDie),
        reader
          .table("mcpCredentials")
          .index("by_account_project_kind", (q) =>
            q
              .eq("accountId", accountId)
              .eq("projectId", projectId)
              .eq("kind", "oauth_token"),
          )
          .collect()
          .pipe(Effect.orDie),
      ]);
      return { connectors, tokens };
    }),
);

const listTokensByResourceInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "listTokensByResourceInternal",
  ({ accountId, projectId, resourceUri }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const docs = yield* reader
        .table("mcpCredentials")
        .index("by_account_project_resource", (q) =>
          q
            .eq("accountId", accountId)
            .eq("projectId", projectId)
            .eq("resourceUri", resourceUri),
        )
        .collect()
        .pipe(Effect.orDie);
      return docs.filter((d) => d.kind === "oauth_token");
    }),
);

const upsertCredentialInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "upsertCredentialInternal",
  ({
    accountId,
    connectorId,
    expiresAtMs,
    issuer,
    keyVersion,
    kind,
    lookupKey,
    projectId,
    resourceUri,
    tokenEnc,
    updatedMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const doc = {
        lookupKey,
        kind,
        accountId,
        projectId,
        connectorId,
        issuer,
        resourceUri,
        tokenEnc,
        keyVersion,
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        updatedMs,
      };

      const existing = yield* reader
        .table("mcpCredentials")
        .index("by_lookupKey", (q) => q.eq("lookupKey", lookupKey))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        // Use replace so omitting expiresAtMs cleanly clears any previous expiry.
        yield* writer
          .table("mcpCredentials")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("mcpCredentials")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("mcpCredentials")
        .insert(doc)
        .pipe(Effect.orDie);
      return yield* reader.table("mcpCredentials").get(id).pipe(Effect.orDie);
    }),
);

const deleteCredentialInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "deleteCredentialInternal",
  ({ lookupKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("mcpCredentials")
        .index("by_lookupKey", (q) => q.eq("lookupKey", lookupKey))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) {
        return { deleted: false };
      }
      yield* writer.table("mcpCredentials").delete(existing.value._id);
      return { deleted: true };
    }),
);

const deleteConnectorCascadeInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "deleteConnectorCascadeInternal",
  ({ accountId, lookupKey, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("mcpCredentials")
        .index("by_lookupKey", (q) => q.eq("lookupKey", lookupKey))
        .first()
        .pipe(Effect.orDie);

      if (
        Option.isNone(existing) ||
        existing.value.kind !== "connector" ||
        existing.value.accountId !== accountId ||
        existing.value.projectId !== projectId
      ) {
        return { deleted: false, purgedCount: 0 };
      }

      const resourceUri = existing.value.resourceUri;
      yield* writer.table("mcpCredentials").delete(existing.value._id);

      const related = yield* reader
        .table("mcpCredentials")
        .index("by_account_project_resource", (q) =>
          q
            .eq("accountId", accountId)
            .eq("projectId", projectId)
            .eq("resourceUri", resourceUri),
        )
        .collect()
        .pipe(Effect.orDie);

      let purgedCount = 0;
      for (const row of related) {
        if (
          row._id !== existing.value._id &&
          (row.kind === "oauth_token" || row.kind === "client_registration")
        ) {
          yield* writer.table("mcpCredentials").delete(row._id);
          purgedCount += 1;
        }
      }

      return { deleted: true, purgedCount };
    }),
);

const consumePendingAuthInternal = FunctionImpl.make(
  schema,
  mcpCredentialsSpec,
  "consumePendingAuthInternal",
  ({ lookupKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("mcpCredentials")
        .index("by_lookupKey", (q) => q.eq("lookupKey", lookupKey))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing) || existing.value.kind !== "pkce_state") {
        return null;
      }

      // Single-TX atomic consume: delete before returning so concurrent callbacks cannot replay.
      yield* writer.table("mcpCredentials").delete(existing.value._id);
      return existing.value;
    }),
);

export default GroupImpl.make(schema, mcpCredentialsSpec).pipe(
  Layer.provide(getCredentialInternal),
  Layer.provide(listProjectConnectorsAndTokensInternal),
  Layer.provide(listTokensByResourceInternal),
  Layer.provide(upsertCredentialInternal),
  Layer.provide(deleteCredentialInternal),
  Layer.provide(deleteConnectorCascadeInternal),
  Layer.provide(consumePendingAuthInternal),
  GroupImpl.finalize,
);
