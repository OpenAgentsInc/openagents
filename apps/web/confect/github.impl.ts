import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import githubSpec from "./github.spec";
import snapshotsSpec from "./snapshots.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";

const getStatus = FunctionImpl.make(schema, githubSpec, "getStatus", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const existing = yield* reader
      .table("githubStatus")
      .index("by_accountId", (q) => q.eq("accountId", account.accountId))
      .first()
      .pipe(Effect.orDie);

    return Option.getOrNull(existing);
  }),
);

const disconnect = FunctionImpl.make(schema, githubSpec, "disconnect", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = Date.now();

    const status = yield* reader
      .table("githubStatus")
      .index("by_accountId", (q) => q.eq("accountId", account.accountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(status)) {
      yield* writer
        .table("githubStatus")
        .patch(status.value._id, {
          connected: false,
          scopes: [],
          needsReauth: false,
          updatedMs: now,
        })
        .pipe(Effect.orDie);
    }

    const token = yield* reader
      .table("githubTokens")
      .index("by_accountId", (q) => q.eq("accountId", account.accountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(token)) {
      yield* writer.table("githubTokens").delete(token.value._id);
    }

    return null;
  }),
);

const setConnectionInternal = FunctionImpl.make(
  schema,
  githubSpec,
  "setConnectionInternal",
  ({
    accountId,
    connected,
    expiresAtMs,
    keyVersion,
    login,
    needsReauth,
    scopes,
    tokenEnc,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existingToken = yield* reader
        .table("githubTokens")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingToken)) {
        yield* writer
          .table("githubTokens")
          .patch(existingToken.value._id, {
            tokenEnc,
            keyVersion,
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("githubTokens")
          .insert({
            accountId,
            tokenEnc,
            keyVersion,
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const existingStatus = yield* reader
        .table("githubStatus")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingStatus)) {
        yield* writer
          .table("githubStatus")
          .patch(existingStatus.value._id, {
            connected,
            ...(login !== undefined ? { login } : {}),
            scopes,
            needsReauth: needsReauth ?? false,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("githubStatus")
          .get(existingStatus.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("githubStatus")
        .insert({
          accountId,
          connected,
          ...(login !== undefined ? { login } : {}),
          scopes,
          needsReauth: needsReauth ?? false,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader.table("githubStatus").get(id).pipe(Effect.orDie);
    }),
);

const getTokenInternal = FunctionImpl.make(
  schema,
  githubSpec,
  "getTokenInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;

      const existing = yield* reader
        .table("githubTokens")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      return Option.getOrNull(existing);
    }),
);

export default GroupImpl.make(schema, githubSpec).pipe(
  Layer.provide(getStatus),
  Layer.provide(disconnect),
  Layer.provide(setConnectionInternal),
  Layer.provide(getTokenInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);

// ---- Delegated snapshotsSpec GitHub Internal Procedures ----

const getGitHubStatusInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getGitHubStatusInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("githubStatus")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(existing);
    }),
);

const disconnectGitHubInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "disconnectGitHubInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const status = yield* reader
        .table("githubStatus")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(status)) {
        yield* writer
          .table("githubStatus")
          .patch(status.value._id, {
            connected: false,
            scopes: [],
            needsReauth: false,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
      }

      const token = yield* reader
        .table("githubTokens")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(token)) {
        yield* writer.table("githubTokens").delete(token.value._id);
      }

      return null;
    }),
);

export const snapshotsGitHubInternalLayer = Layer.mergeAll(
  getGitHubStatusInternal,
  disconnectGitHubInternal,
);
