import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import snapshotsSpec from "./snapshots.spec";
import environmentsSpec, {
  EnvironmentNotFoundError,
  InvalidEnvironmentError,
} from "./environments.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  type EnvironmentRepo,
  isGitRefValid,
  isRepoSlugValid,
  repoDirName,
} from "./shared/schemas";

const DEFAULT_SANDBOX_IMAGE = "oa-sandbox:trixie-coax";

const list = FunctionImpl.make(schema, environmentsSpec, "list", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const [ownDocs, memberships] = yield* Effect.all([
      reader
        .table("environments")
        .index("by_account_envId", (q) => q.eq("accountId", account.accountId))
        .collect()
        .pipe(Effect.orDie),
      reader
        .table("teamMembers")
        .index("by_account", (q) => q.eq("accountId", account.accountId))
        .collect()
        .pipe(Effect.orDie),
    ]);

    const seenEnvIds = new Set(ownDocs.map((d) => d.envId));
    const merged = [...ownDocs];
    for (const m of memberships) {
      const teamEnvs = yield* reader
        .table("environments")
        .index("by_team", (q) => q.eq("teamId", m.teamId))
        .collect()
        .pipe(Effect.orDie);
      for (const doc of teamEnvs) {
        if (!seenEnvIds.has(doc.envId)) {
          seenEnvIds.add(doc.envId);
          merged.push(doc);
        }
      }
    }

    return merged.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return b.updatedMs - a.updatedMs;
    });
  }),
);

const get = FunctionImpl.make(schema, environmentsSpec, "get", ({ envId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const existing = yield* reader
      .table("environments")
      .index("by_account_envId", (q) =>
        q.eq("accountId", account.accountId).eq("envId", envId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      return existing.value;
    }

    const memberships = yield* reader
      .table("teamMembers")
      .index("by_account", (q) => q.eq("accountId", account.accountId))
      .collect()
      .pipe(Effect.orDie);
    for (const m of memberships) {
      const teamEnvs = yield* reader
        .table("environments")
        .index("by_team", (q) => q.eq("teamId", m.teamId))
        .collect()
        .pipe(Effect.orDie);
      const match = teamEnvs.find((d) => d.envId === envId);
      if (match) return match;
    }
    return null;
  }),
);

const upsert = FunctionImpl.make(
  schema,
  environmentsSpec,
  "upsert",
  ({ description, envId, image, isDefault, name, repos, setupCommand, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const trimmedName = name.trim();
      if (trimmedName.length === 0 || trimmedName.length > 120) {
        return yield* InvalidEnvironmentError.make({
          reason: "Environment name must be between 1 and 120 characters.",
        });
      }

      if (repos.length > 8) {
        return yield* InvalidEnvironmentError.make({
          reason: "An environment can pre-clone at most 8 repositories.",
        });
      }

      const seenDirs = new Set<string>();
      const normalizedRepos: Array<EnvironmentRepo> = [];
      for (const r of repos) {
        const slug = r.slug.trim();
        const ref = (r.ref ?? "main").trim();
        if (!isRepoSlugValid(slug)) {
          return yield* InvalidEnvironmentError.make({
            reason: `Invalid GitHub repository slug: "${slug}" (expected owner/repo).`,
          });
        }
        if (!isGitRefValid(ref)) {
          return yield* InvalidEnvironmentError.make({
            reason: `Invalid git ref "${ref}" for ${slug}.`,
          });
        }
        const dir = repoDirName({
          slug,
          ref,
          ...(r.dir !== undefined ? { dir: r.dir } : {}),
        });
        if (seenDirs.has(dir)) {
          return yield* InvalidEnvironmentError.make({
            reason: `Duplicate target directory "${dir}" in environment repos.`,
          });
        }
        seenDirs.add(dir);
        normalizedRepos.push({ slug, ref: ref || "main", dir });
      }

      const targetEnvId =
        envId && envId.trim().length > 0
          ? envId.trim()
          : globalThis.crypto.randomUUID();

      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", account.accountId).eq("envId", targetEnvId),
        )
        .first()
        .pipe(Effect.orDie);

      const clearTeamId = teamId !== undefined && teamId.trim().length === 0;
      const cleanTeamId = teamId?.trim() || undefined;
      const resolvedTeamId = clearTeamId
        ? undefined
        : cleanTeamId ?? (Option.isSome(existing) ? existing.value.teamId : undefined);
      const resolvedIsDefault =
        isDefault ?? (Option.isSome(existing) ? existing.value.isDefault : false);

      // Atomic single-default toggle scoped per (accountId, teamId) so setting a team
      // environment as default never clears the user's Personal default environment.
      if (resolvedIsDefault) {
        const currentDefaults = yield* reader
          .table("environments")
          .index("by_account_default", (q) =>
            q.eq("accountId", account.accountId).eq("isDefault", true),
          )
          .collect()
          .pipe(Effect.orDie);

        const targetScope = resolvedTeamId ?? "";
        for (const doc of currentDefaults) {
          if (doc.envId !== targetEnvId && (doc.teamId ?? "") === targetScope) {
            yield* writer
              .table("environments")
              .patch(doc._id, { isDefault: false })
              .pipe(Effect.orDie);
          }
        }
      }

      const now = Date.now();
      if (Option.isSome(existing)) {
        yield* writer
          .table("environments")
          .patch(existing.value._id, {
            name: trimmedName,
            description: description ?? existing.value.description,
            image: image ?? existing.value.image,
            repos: normalizedRepos,
            setupCommand: setupCommand ?? existing.value.setupCommand,
            isDefault: resolvedIsDefault,
            ...(clearTeamId
              ? { teamId: undefined }
              : cleanTeamId !== undefined
                ? { teamId: cleanTeamId }
                : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        return yield* reader
          .table("environments")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("environments")
        .insert({
          accountId: account.accountId,
          envId: targetEnvId,
          ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
          name: trimmedName,
          description: description ?? "",
          image: image ?? DEFAULT_SANDBOX_IMAGE,
          repos: normalizedRepos,
          setupCommand: setupCommand ?? "",
          isDefault: resolvedIsDefault,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("environments")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const remove = FunctionImpl.make(schema, environmentsSpec, "remove", ({ envId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const existing = yield* reader
      .table("environments")
      .index("by_account_envId", (q) =>
        q.eq("accountId", account.accountId).eq("envId", envId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(existing)) {
      return yield* EnvironmentNotFoundError.make({ envId });
    }

    yield* writer.table("environments").delete(existing.value._id);
    return null;
  }),
);

export default GroupImpl.make(schema, environmentsSpec).pipe(
  Layer.provide(list),
  Layer.provide(get),
  Layer.provide(upsert),
  Layer.provide(remove),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);

// ---- Delegated snapshotsSpec Environment Internal Procedures ----

const listEnvironmentsInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "listEnvironmentsInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const [ownDocs, memberships] = yield* Effect.all([
        reader
          .table("environments")
          .index("by_account_envId", (q) => q.eq("accountId", accountId))
          .collect()
          .pipe(Effect.orDie),
        reader
          .table("teamMembers")
          .index("by_account", (q) => q.eq("accountId", accountId))
          .collect()
          .pipe(Effect.orDie),
      ]);

      const seenEnvIds = new Set(ownDocs.map((d) => d.envId));
      const merged = [...ownDocs];
      for (const m of memberships) {
        const teamEnvs = yield* reader
          .table("environments")
          .index("by_team", (q) => q.eq("teamId", m.teamId))
          .collect()
          .pipe(Effect.orDie);
        for (const doc of teamEnvs) {
          if (!seenEnvIds.has(doc.envId)) {
            seenEnvIds.add(doc.envId);
            merged.push(doc);
          }
        }
      }

      return merged.sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
        return a.envId.localeCompare(b.envId);
      });
    }),
);

const getEnvironmentInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "getEnvironmentInternal",
  ({ accountId, envId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existing)) {
        return existing.value;
      }

      const memberships = yield* reader
        .table("teamMembers")
        .index("by_account", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      for (const m of memberships) {
        const teamEnvs = yield* reader
          .table("environments")
          .index("by_team", (q) => q.eq("teamId", m.teamId))
          .collect()
          .pipe(Effect.orDie);
        const match = teamEnvs.find((d) => d.envId === envId);
        if (match) return match;
      }
      return null;
    }),
);

const upsertEnvironmentInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "upsertEnvironmentInternal",
  ({
    accountId,
    description,
    envId,
    image,
    isDefault,
    name,
    repos,
    setupCommand,
    teamId,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const clearTeamId = teamId !== undefined && teamId.trim().length === 0;
      const cleanTeamId = teamId?.trim() || undefined;

      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);

      const resolvedTeamId = clearTeamId
        ? undefined
        : cleanTeamId ?? (Option.isSome(existing) ? existing.value.teamId : undefined);
      const resolvedIsDefault =
        isDefault || (Option.isSome(existing) && existing.value.isDefault);

      if (resolvedIsDefault) {
        const currentDefaults = yield* reader
          .table("environments")
          .index("by_account_default", (q) =>
            q.eq("accountId", accountId).eq("isDefault", true),
          )
          .collect()
          .pipe(Effect.orDie);
        const targetScope = resolvedTeamId ?? "";
        for (const doc of currentDefaults) {
          if (doc.envId !== envId && (doc.teamId ?? "") === targetScope) {
            yield* writer
              .table("environments")
              .patch(doc._id, { isDefault: false })
              .pipe(Effect.orDie);
          }
        }
      }

      if (Option.isSome(existing)) {
        yield* writer
          .table("environments")
          .patch(existing.value._id, {
            name,
            description,
            image,
            repos,
            setupCommand,
            isDefault: resolvedIsDefault,
            ...(clearTeamId
              ? { teamId: undefined }
              : cleanTeamId !== undefined
                ? { teamId: cleanTeamId }
                : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("environments")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("environments")
        .insert({
          accountId,
          envId,
          ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
          name,
          description,
          image,
          repos,
          setupCommand,
          isDefault: resolvedIsDefault,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader.table("environments").get(id).pipe(Effect.orDie);
    }),
);

const removeEnvironmentInternal = FunctionImpl.make(
  schema,
  snapshotsSpec,
  "removeEnvironmentInternal",
  ({ accountId, envId, fallbackDefaultEnvId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("environments")
        .index("by_account_envId", (q) =>
          q.eq("accountId", accountId).eq("envId", envId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) return false;

      const wasDefault = existing.value.isDefault;
      yield* writer.table("environments").delete(existing.value._id);

      if (wasDefault && fallbackDefaultEnvId !== undefined) {
        const fallback = yield* reader
          .table("environments")
          .index("by_account_envId", (q) =>
            q.eq("accountId", accountId).eq("envId", fallbackDefaultEnvId),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(fallback)) {
          yield* writer
            .table("environments")
            .patch(fallback.value._id, { isDefault: true })
            .pipe(Effect.orDie);
        }
      }

      return true;
    }),
);

export const snapshotsEnvironmentsInternalLayer = Layer.mergeAll(
  listEnvironmentsInternal,
  getEnvironmentInternal,
  upsertEnvironmentInternal,
  removeEnvironmentInternal,
);
