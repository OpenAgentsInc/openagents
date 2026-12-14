import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import agentRegistrationsSpec from "./agentRegistrations.spec";

const createRegistrationInternal = FunctionImpl.make(
  schema,
  agentRegistrationsSpec,
  "createRegistrationInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("agentRegistrations")
        .insert({
          registrationId: args.registrationId,
          registrationTokenHash: args.registrationTokenHash,
          claimCode: args.claimCode.trim().toUpperCase(),
          accountId: args.accountId,
          agentName: args.agentName,
          keyLabel: args.keyLabel,
          minTier: args.minTier,
          status: "pending_github",
          createdMs: args.createdMs,
          expiresAtMs: args.expiresAtMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("agentRegistrations")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const getRegistrationByClaimCodeInternal = FunctionImpl.make(
  schema,
  agentRegistrationsSpec,
  "getRegistrationByClaimCodeInternal",
  ({ claimCode }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("agentRegistrations")
        .index(
          "by_claimCode",
          (q) => q.eq("claimCode", claimCode.trim().toUpperCase()),
          "desc",
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const getRegistrationByIdInternal = FunctionImpl.make(
  schema,
  agentRegistrationsSpec,
  "getRegistrationByIdInternal",
  ({ registrationId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("agentRegistrations")
        .index("by_registrationId", (q) => q.eq("registrationId", registrationId.trim()))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const getRegistrationByTokenHashInternal = FunctionImpl.make(
  schema,
  agentRegistrationsSpec,
  "getRegistrationByTokenHashInternal",
  ({ registrationTokenHash }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("agentRegistrations")
        .index("by_registrationTokenHash", (q) =>
          q.eq("registrationTokenHash", registrationTokenHash.trim()),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const completeRegistrationInternal = FunctionImpl.make(
  schema,
  agentRegistrationsSpec,
  "completeRegistrationInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("agentRegistrations")
        .index("by_registrationId", (q) => q.eq("registrationId", args.registrationId.trim()))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) {
        return { ok: false, reason: "not_found", doc: null };
      }
      const doc = found.value;
      if (doc.status === "completed" || doc.status === "claimed") {
        if (doc.githubUserId === args.githubUserId) {
          return { ok: true, reason: "already_completed", doc };
        }
        return { ok: false, reason: `already_${doc.status}`, doc };
      }
      if (args.nowMs >= doc.expiresAtMs || doc.status === "expired") {
        if (doc.status === "pending_github") {
          yield* writer
            .table("agentRegistrations")
            .patch(doc._id, { status: "expired" })
            .pipe(Effect.orDie);
        }
        return { ok: false, reason: "expired", doc };
      }

      // Ensure a first-class account profile row exists for the self-registered agent
      const existingAccount = yield* reader
        .table("accounts")
        .index("by_accountId", (q) => q.eq("accountId", doc.accountId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existingAccount)) {
        yield* writer
          .table("accounts")
          .insert({
            accountId: doc.accountId,
            email: args.githubEmail,
            displayName: doc.agentName,
            plan: "pro",
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("accounts")
          .patch(existingAccount.value._id, {
            email: existingAccount.value.email ?? args.githubEmail,
            displayName: existingAccount.value.displayName ?? doc.agentName,
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
      }

      yield* writer
        .table("agentRegistrations")
        .patch(doc._id, {
          status: "completed",
          githubUserId: args.githubUserId,
          githubLogin: args.githubLogin,
          githubName: args.githubName,
          githubEmail: args.githubEmail,
          apiKeyId: args.apiKeyId,
          apiKeyPrefix: args.apiKeyPrefix,
          encryptedApiKey: args.encryptedApiKey,
          scopes: [...args.scopes],
          ...(args.creditGrantId !== undefined ? { creditGrantId: args.creditGrantId } : {}),
          creditGrantedMicros: Math.max(0, Math.trunc(args.creditGrantedMicros)),
          creditGrantStatus: args.creditGrantStatus,
          ...(args.creditExpiresAtMs !== undefined
            ? { creditExpiresAtMs: Math.trunc(args.creditExpiresAtMs) }
            : {}),
          completedAtMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("agentRegistrations")
        .get(doc._id)
        .pipe(Effect.orDie);
      return { ok: true, doc: updated };
    }),
);

const pollRegistrationInternal = FunctionImpl.make(
  schema,
  agentRegistrationsSpec,
  "pollRegistrationInternal",
  ({ nowMs, registrationTokenHash }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const found = yield* reader
        .table("agentRegistrations")
        .index("by_registrationTokenHash", (q) =>
          q.eq("registrationTokenHash", registrationTokenHash),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found)) {
        return { outcome: "not_found" as const, doc: null };
      }
      const doc = found.value;
      if (doc.status === "pending_github" && nowMs >= doc.expiresAtMs) {
        yield* writer
          .table("agentRegistrations")
          .patch(doc._id, {
            status: "expired",
            encryptedApiKey: undefined,
            lastPolledAtMs: nowMs,
          })
          .pipe(Effect.orDie);
        const expiredDoc = yield* reader
          .table("agentRegistrations")
          .get(doc._id)
          .pipe(Effect.orDie);
        return { outcome: "expired" as const, doc: expiredDoc };
      }
      if (doc.status === "expired") {
        return { outcome: "expired" as const, doc };
      }
      if (doc.status === "pending_github") {
        yield* writer
          .table("agentRegistrations")
          .patch(doc._id, { lastPolledAtMs: nowMs })
          .pipe(Effect.orDie);
        return { outcome: "pending_github" as const, doc };
      }
      if (doc.status === "claimed") {
        return { outcome: "claimed" as const, doc };
      }

      // status === "completed": atomically deliver encryptedApiKey once and wipe it from storage
      const ciphertext = doc.encryptedApiKey;
      yield* writer
        .table("agentRegistrations")
        .patch(doc._id, {
          status: "claimed",
          encryptedApiKey: undefined,
          claimedAtMs: nowMs,
          lastPolledAtMs: nowMs,
        })
        .pipe(Effect.orDie);
      const claimedDoc = yield* reader
        .table("agentRegistrations")
        .get(doc._id)
        .pipe(Effect.orDie);
      return {
        outcome: "completed" as const,
        doc: claimedDoc,
        ...(ciphertext !== undefined ? { encryptedApiKey: ciphertext } : {}),
      };
    }),
);

export default GroupImpl.make(schema, agentRegistrationsSpec).pipe(
  Layer.provide(createRegistrationInternal),
  Layer.provide(getRegistrationByClaimCodeInternal),
  Layer.provide(getRegistrationByIdInternal),
  Layer.provide(getRegistrationByTokenHashInternal),
  Layer.provide(completeRegistrationInternal),
  Layer.provide(pollRegistrationInternal),
  GroupImpl.finalize,
);
