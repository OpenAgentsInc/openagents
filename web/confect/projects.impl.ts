import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import projectsSpec, {
  InvalidProjectError,
  ProjectAccessDeniedError,
  ProjectNotFoundError,
} from "./projects.spec";
import {
  canWriteTeamRole,
  isRepoSlugValid,
  slugifyName,
  type EffortLevel,
  type EnvironmentRepo,
  type ProjectActivityAction,
  type ProjectDefaultExecutionTarget,
  type ProjectHarnessSetting,
  type ProjectVisibility,
} from "./shared/schemas";

const normalizeGlobList = (globs: ReadonlyArray<string>): Array<string> =>
  globs.map((g) => g.trim()).filter((g) => g.length > 0);
const clampNonNegInt = (v: number, max: number): number =>
  Math.max(0, Math.min(max, Math.floor(v)));
const clampPositiveInt = (v: number, max: number): number =>
  Math.max(1, Math.min(max, Math.floor(v)));
const clampNonNegUsd = (v: number): number =>
  Math.max(0, Math.min(100_000, v));

const getTeamMembership = (accountId: string, teamId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    return yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) =>
        q.eq("teamId", teamId).eq("accountId", accountId),
      )
      .first()
      .pipe(Effect.orDie);
  });

const recordProjectActivity = (params: {
  readonly projectId: string;
  readonly teamId?: string | undefined;
  readonly actorAccountId: string;
  readonly action: ProjectActivityAction;
  readonly summary: string;
  readonly createdMs: number;
}) =>
  Effect.gen(function* () {
    const writer = yield* DatabaseWriter;
    yield* writer
      .table("projectActivity")
      .insert({
        projectId: params.projectId,
        ...(params.teamId !== undefined ? { teamId: params.teamId } : {}),
        actorAccountId: params.actorAccountId,
        action: params.action,
        summary: params.summary,
        createdMs: params.createdMs,
      })
      .pipe(Effect.orDie);
  });

const findProjectAccessible = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const byId = yield* reader
      .table("projects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(byId)) return { doc: null, role: null } as const;
    const doc = byId.value;
    if (doc.teamId !== undefined && doc.teamId.length > 0) {
      const m = yield* getTeamMembership(accountId, doc.teamId);
      if (Option.isNone(m)) return { doc: null, role: null } as const;
      return { doc, role: m.value.role } as const;
    }
    if (doc.accountId !== accountId) {
      return { doc: null, role: null } as const;
    }
    return { doc, role: "owner" as const } as const;
  });

const listProjectsForAccount = (
  accountId: string,
  teamId?: string,
  includeArchived?: boolean,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const targetTeam = teamId?.trim() ?? "";

    if (targetTeam.length > 0) {
      const membership = yield* getTeamMembership(accountId, targetTeam);
      if (Option.isNone(membership)) {
        return [];
      }
      const teamDocs = yield* reader
        .table("projects")
        .index("by_team", (q) => q.eq("teamId", targetTeam), "desc")
        .collect()
        .pipe(Effect.orDie);
      return teamDocs
        .filter((d) => includeArchived === true || d.archived !== true)
        .sort((a, b) => {
          const ap = a.pinned === true ? 1 : 0;
          const bp = b.pinned === true ? 1 : 0;
          if (ap !== bp) return bp - ap;
          return b.updatedMs - a.updatedMs;
        });
    }

    const personalDocs = yield* reader
      .table("projects")
      .index("by_account", (q) => q.eq("accountId", accountId), "desc")
      .collect()
      .pipe(Effect.orDie);

    return personalDocs
      .filter(
        (d) =>
          (d.teamId === undefined || d.teamId.length === 0) &&
          (includeArchived === true || d.archived !== true),
      )
      .sort((a, b) => {
        const ap = a.pinned === true ? 1 : 0;
        const bp = b.pinned === true ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return b.updatedMs - a.updatedMs;
      });
  });

const upsertProjectForAccount = (params: {
  readonly accountId: string;
  readonly projectId?: string | undefined;
  readonly teamId?: string | undefined;
  readonly name: string;
  readonly icon?: string | undefined;
  readonly description?: string | undefined;
  readonly goal?: string | undefined;
  readonly githubRepo?: string | undefined;
  readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined;
  readonly instructions?: string | undefined;
  readonly coordinatorConversationId?: string | undefined;
  readonly defaultEnvironmentId?: string | undefined;
  readonly defaultModel?: string | undefined;
  readonly coordinatorProviderAccountId?: string | undefined;
  readonly coordinatorModel?: string | undefined;
  readonly coordinatorEffort?: EffortLevel | undefined;
  readonly coordinatorHarness?: ProjectHarnessSetting | undefined;
  readonly threadProviderAccountId?: string | undefined;
  readonly threadModel?: string | undefined;
  readonly threadEffort?: EffortLevel | undefined;
  readonly threadHarness?: ProjectHarnessSetting | undefined;
  readonly defaultExecutionTarget?: ProjectDefaultExecutionTarget | undefined;
  readonly maxConcurrentThreads?: number | undefined;
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined;
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined;
  readonly maxFixIterationsPerPr?: number | undefined;
  readonly maxThreadWallClockMs?: number | undefined;
  readonly maxThreadCostUsd?: number | undefined;
  readonly dailyBudgetUsd?: number | undefined;
  readonly planBeforeStart?: boolean | undefined;
  readonly autoContinueOnLimitReset?: boolean | undefined;
  readonly paused?: boolean | undefined;
  readonly memoryDoc?: string | undefined;
  readonly defaultTools?: ReadonlyArray<string> | undefined;
  readonly visibility?: ProjectVisibility | undefined;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const trimmedName = params.name.trim();
    if (trimmedName.length === 0 || trimmedName.length > 120) {
      return yield* InvalidProjectError.make({
        reason: "Project name must be between 1 and 120 characters.",
      });
    }

    const normalizedRepos: Array<EnvironmentRepo> = [];
    if (params.repos !== undefined) {
      for (const r of params.repos.slice(0, 8)) {
        const slug = r.slug.trim();
        if (slug.length === 0) continue;
        if (!isRepoSlugValid(slug)) {
          return yield* InvalidProjectError.make({
            reason: `Invalid GitHub repository slug: "${slug}" (expected owner/repo).`,
          });
        }
        if (!normalizedRepos.some((x) => x.slug.toLowerCase() === slug.toLowerCase())) {
          normalizedRepos.push({
            slug,
            ...(r.ref && r.ref.trim().length > 0 ? { ref: r.ref.trim() } : {}),
            ...(r.dir && r.dir.trim().length > 0 ? { dir: r.dir.trim() } : {}),
          });
        }
      }
    }

    const rawRepo = (params.githubRepo ?? "").trim();
    if (rawRepo.length > 0 && !isRepoSlugValid(rawRepo)) {
      return yield* InvalidProjectError.make({
        reason: `Invalid GitHub repository slug: "${rawRepo}" (expected owner/repo).`,
      });
    }
    const primaryRepo =
      rawRepo.length > 0 ? rawRepo : (normalizedRepos[0]?.slug ?? "");
    if (
      primaryRepo.length > 0 &&
      !normalizedRepos.some((x) => x.slug.toLowerCase() === primaryRepo.toLowerCase())
    ) {
      normalizedRepos.unshift({ slug: primaryRepo });
    }

    const requestedTeamId = params.teamId?.trim() ?? "";
    if (requestedTeamId.length > 0) {
      const m = yield* getTeamMembership(params.accountId, requestedTeamId);
      if (Option.isNone(m)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not a member of this team.",
        });
      }
      if (!canWriteTeamRole(m.value.role)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Viewers cannot create or modify team projects.",
        });
      }
    }

    const now = Date.now();
    const hasExplicitId =
      params.projectId !== undefined && params.projectId.trim().length > 0;
    const targetId = hasExplicitId
      ? params.projectId!.trim()
      : globalThis.crypto.randomUUID();

    const existingOpt = yield* reader
      .table("projects")
      .index("by_projectId", (q) => q.eq("projectId", targetId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existingOpt)) {
      const existing = existingOpt.value;
      if (existing.teamId !== undefined && existing.teamId.length > 0) {
        const m = yield* getTeamMembership(params.accountId, existing.teamId);
        if (Option.isNone(m) || !canWriteTeamRole(m.value.role)) {
          return yield* ProjectAccessDeniedError.make({
            reason: "Not authorized to update this team project.",
          });
        }
      } else if (existing.accountId !== params.accountId) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not authorized to update this project.",
        });
      }

      yield* writer
        .table("projects")
        .patch(existing._id, {
          name: trimmedName,
          slug: slugifyName(trimmedName, "project"),
          ...(params.icon !== undefined ? { icon: params.icon.trim() } : {}),
          githubRepo: primaryRepo,
          ...(params.repos !== undefined || primaryRepo.length > 0
            ? { repos: normalizedRepos }
            : {}),
          ...(params.description !== undefined
            ? { description: params.description.trim() }
            : {}),
          ...(params.goal !== undefined
            ? { goal: params.goal.slice(0, 8000) }
            : {}),
          ...(params.instructions !== undefined
            ? { instructions: params.instructions.slice(0, 16000) }
            : {}),
          ...(params.coordinatorConversationId !== undefined &&
          params.coordinatorConversationId.trim().length > 0
            ? { coordinatorConversationId: params.coordinatorConversationId.trim() }
            : {}),
          ...(params.defaultEnvironmentId !== undefined
            ? { defaultEnvironmentId: params.defaultEnvironmentId }
            : {}),
          ...(params.defaultModel !== undefined
            ? { defaultModel: params.defaultModel }
            : {}),
          ...(params.coordinatorProviderAccountId !== undefined
            ? {
                coordinatorProviderAccountId:
                  params.coordinatorProviderAccountId.trim().length > 0
                    ? params.coordinatorProviderAccountId.trim()
                    : undefined,
              }
            : {}),
          ...(params.coordinatorModel !== undefined
            ? { coordinatorModel: params.coordinatorModel }
            : {}),
          ...(params.coordinatorEffort !== undefined
            ? { coordinatorEffort: params.coordinatorEffort }
            : {}),
          ...(params.coordinatorHarness !== undefined
            ? { coordinatorHarness: params.coordinatorHarness }
            : {}),
          ...(params.threadProviderAccountId !== undefined
            ? {
                threadProviderAccountId:
                  params.threadProviderAccountId.trim().length > 0
                    ? params.threadProviderAccountId.trim()
                    : undefined,
              }
            : {}),
          ...(params.threadModel !== undefined
            ? { threadModel: params.threadModel }
            : {}),
          ...(params.threadEffort !== undefined
            ? { threadEffort: params.threadEffort }
            : {}),
          ...(params.threadHarness !== undefined
            ? { threadHarness: params.threadHarness }
            : {}),
          ...(params.defaultExecutionTarget !== undefined
            ? { defaultExecutionTarget: params.defaultExecutionTarget }
            : {}),
          ...(params.maxConcurrentThreads !== undefined
            ? {
                maxConcurrentThreads: Math.max(
                  1,
                  Math.min(16, Math.floor(params.maxConcurrentThreads)),
                ),
              }
            : {}),
          ...(params.allowedPathGlobs !== undefined
            ? { allowedPathGlobs: normalizeGlobList(params.allowedPathGlobs) }
            : {}),
          ...(params.forbiddenPathGlobs !== undefined
            ? { forbiddenPathGlobs: normalizeGlobList(params.forbiddenPathGlobs) }
            : {}),
          ...(params.maxFixIterationsPerPr !== undefined &&
          Number.isFinite(params.maxFixIterationsPerPr)
            ? {
                maxFixIterationsPerPr: clampNonNegInt(
                  params.maxFixIterationsPerPr,
                  20,
                ),
              }
            : {}),
          ...(params.maxThreadWallClockMs !== undefined &&
          Number.isFinite(params.maxThreadWallClockMs)
            ? {
                maxThreadWallClockMs: clampPositiveInt(
                  params.maxThreadWallClockMs,
                  7 * 24 * 60 * 60 * 1000,
                ),
              }
            : {}),
          ...(params.maxThreadCostUsd !== undefined &&
          Number.isFinite(params.maxThreadCostUsd)
            ? { maxThreadCostUsd: clampNonNegUsd(params.maxThreadCostUsd) }
            : {}),
          ...(params.dailyBudgetUsd !== undefined &&
          Number.isFinite(params.dailyBudgetUsd)
            ? { dailyBudgetUsd: clampNonNegUsd(params.dailyBudgetUsd) }
            : {}),
          ...(params.planBeforeStart !== undefined
            ? { planBeforeStart: params.planBeforeStart }
            : {}),
          ...(params.autoContinueOnLimitReset !== undefined
            ? { autoContinueOnLimitReset: params.autoContinueOnLimitReset }
            : {}),
          ...(params.paused !== undefined ? { paused: params.paused } : {}),
          ...(params.memoryDoc !== undefined
            ? { memoryDoc: params.memoryDoc.slice(0, 32000), memoryUpdatedMs: now }
            : {}),
          ...(params.defaultTools !== undefined
            ? { defaultTools: [...params.defaultTools] }
            : {}),
          ...(params.visibility !== undefined
            ? { visibility: params.visibility }
            : {}),
          ...(params.pinned !== undefined ? { pinned: params.pinned } : {}),
          ...(params.archived !== undefined ? { archived: params.archived } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      yield* recordProjectActivity({
        projectId: existing.projectId,
        teamId: existing.teamId,
        actorAccountId: params.accountId,
        action: "updated",
        summary: `Updated project ${trimmedName}`,
        createdMs: now,
      });

      return yield* reader
        .table("projects")
        .get(existing._id)
        .pipe(Effect.orDie);
    }

    const effectiveTeamId = requestedTeamId.length > 0 ? requestedTeamId : undefined;
    const defaultVisibility: ProjectVisibility =
      params.visibility ?? (effectiveTeamId ? "team" : "private");

    const id = yield* writer
      .table("projects")
      .insert({
        accountId: params.accountId,
        projectId: targetId,
        ...(effectiveTeamId !== undefined ? { teamId: effectiveTeamId } : {}),
        name: trimmedName,
        slug: slugifyName(trimmedName, "project"),
        ...(params.icon !== undefined && params.icon.trim().length > 0
          ? { icon: params.icon.trim() }
          : {}),
        ...(params.description !== undefined && params.description.trim().length > 0
          ? { description: params.description.trim() }
          : {}),
        ...(params.goal !== undefined && params.goal.trim().length > 0
          ? { goal: params.goal.slice(0, 8000) }
          : {}),
        githubRepo: primaryRepo,
        ...(normalizedRepos.length > 0 ? { repos: normalizedRepos } : {}),
        instructions: (params.instructions ?? "").slice(0, 16000),
        coordinatorConversationId:
          params.coordinatorConversationId !== undefined &&
          params.coordinatorConversationId.trim().length > 0
            ? params.coordinatorConversationId.trim()
            : globalThis.crypto.randomUUID(),
        ...(params.defaultEnvironmentId !== undefined &&
        params.defaultEnvironmentId.trim().length > 0
          ? { defaultEnvironmentId: params.defaultEnvironmentId.trim() }
          : {}),
        ...(params.defaultModel !== undefined && params.defaultModel.trim().length > 0
          ? { defaultModel: params.defaultModel.trim() }
          : {}),
        ...(params.coordinatorProviderAccountId !== undefined &&
        params.coordinatorProviderAccountId.trim().length > 0
          ? { coordinatorProviderAccountId: params.coordinatorProviderAccountId.trim() }
          : {}),
        ...(params.coordinatorModel !== undefined && params.coordinatorModel.trim().length > 0
          ? { coordinatorModel: params.coordinatorModel.trim() }
          : {}),
        coordinatorEffort: params.coordinatorEffort ?? "low",
        ...(params.coordinatorHarness !== undefined
          ? { coordinatorHarness: params.coordinatorHarness }
          : {}),
        ...(params.threadProviderAccountId !== undefined &&
        params.threadProviderAccountId.trim().length > 0
          ? { threadProviderAccountId: params.threadProviderAccountId.trim() }
          : {}),
        ...(params.threadModel !== undefined && params.threadModel.trim().length > 0
          ? { threadModel: params.threadModel.trim() }
          : {}),
        threadEffort: params.threadEffort ?? "medium",
        ...(params.threadHarness !== undefined
          ? { threadHarness: params.threadHarness }
          : {}),
        defaultExecutionTarget: params.defaultExecutionTarget ?? "auto",
        maxConcurrentThreads:
          params.maxConcurrentThreads !== undefined
            ? Math.max(1, Math.min(16, Math.floor(params.maxConcurrentThreads)))
            : 5,
        ...(params.allowedPathGlobs !== undefined
          ? { allowedPathGlobs: normalizeGlobList(params.allowedPathGlobs) }
          : {}),
        ...(params.forbiddenPathGlobs !== undefined
          ? { forbiddenPathGlobs: normalizeGlobList(params.forbiddenPathGlobs) }
          : {}),
        ...(params.maxFixIterationsPerPr !== undefined &&
        Number.isFinite(params.maxFixIterationsPerPr)
          ? {
              maxFixIterationsPerPr: clampNonNegInt(
                params.maxFixIterationsPerPr,
                20,
              ),
            }
          : {}),
        ...(params.maxThreadWallClockMs !== undefined &&
        Number.isFinite(params.maxThreadWallClockMs)
          ? {
              maxThreadWallClockMs: clampPositiveInt(
                params.maxThreadWallClockMs,
                7 * 24 * 60 * 60 * 1000,
              ),
            }
          : {}),
        ...(params.maxThreadCostUsd !== undefined &&
        Number.isFinite(params.maxThreadCostUsd)
          ? { maxThreadCostUsd: clampNonNegUsd(params.maxThreadCostUsd) }
          : {}),
        ...(params.dailyBudgetUsd !== undefined &&
        Number.isFinite(params.dailyBudgetUsd)
          ? { dailyBudgetUsd: clampNonNegUsd(params.dailyBudgetUsd) }
          : {}),
        planBeforeStart: params.planBeforeStart ?? false,
        autoContinueOnLimitReset: params.autoContinueOnLimitReset ?? true,
        paused: params.paused ?? false,
        ...(params.memoryDoc !== undefined && params.memoryDoc.trim().length > 0
          ? { memoryDoc: params.memoryDoc.slice(0, 32000), memoryUpdatedMs: now }
          : {}),
        ...(params.defaultTools !== undefined
          ? { defaultTools: [...params.defaultTools] }
          : {}),
        visibility: defaultVisibility,
        pinned: params.pinned ?? false,
        archived: params.archived ?? false,
        createdByAccountId: params.accountId,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    yield* recordProjectActivity({
      projectId: targetId,
      teamId: effectiveTeamId,
      actorAccountId: params.accountId,
      action: "created",
      summary: `Created project ${trimmedName}`,
      createdMs: now,
    });

    return yield* reader.table("projects").get(id).pipe(Effect.orDie);
  });

const setProjectArchivedForAccount = (
  accountId: string,
  projectId: string,
  archived: boolean,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const found = yield* findProjectAccessible(accountId, projectId);
    if (found.doc === null) {
      return yield* ProjectNotFoundError.make({ projectId });
    }
    if (found.role === null || !canWriteTeamRole(found.role)) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Not authorized to archive this project.",
      });
    }

    const now = Date.now();
    yield* writer
      .table("projects")
      .patch(found.doc._id, { archived, updatedMs: now })
      .pipe(Effect.orDie);

    yield* recordProjectActivity({
      projectId: found.doc.projectId,
      teamId: found.doc.teamId,
      actorAccountId: accountId,
      action: archived ? "archived" : "unarchived",
      summary: `${archived ? "Archived" : "Restored"} project ${found.doc.name}`,
      createdMs: now,
    });

    return yield* reader.table("projects").get(found.doc._id).pipe(Effect.orDie);
  });

const removeProjectForAccount = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const writer = yield* DatabaseWriter;
    const found = yield* findProjectAccessible(accountId, projectId);
    if (found.doc === null) {
      return yield* ProjectNotFoundError.make({ projectId });
    }
    if (found.role === null || !canWriteTeamRole(found.role)) {
      return yield* ProjectAccessDeniedError.make({
        reason: "Not authorized to delete this project.",
      });
    }
    yield* writer.table("projects").delete(found.doc._id);
    return null;
  });

// ---- Public implementations ----

const list = FunctionImpl.make(
  schema,
  projectsSpec,
  "list",
  ({ includeArchived, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listProjectsForAccount(
        account.accountId,
        teamId,
        includeArchived,
      );
    }),
);

const get = FunctionImpl.make(schema, projectsSpec, "get", ({ projectId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const found = yield* findProjectAccessible(account.accountId, projectId);
    return found.doc;
  }),
);

const getDetails = FunctionImpl.make(
  schema,
  projectsSpec,
  "getDetails",
  ({ projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const found = yield* findProjectAccessible(account.accountId, projectId);
      if (found.doc === null) return null;

      const [activity, threads] = yield* Effect.all([
        reader
          .table("projectActivity")
          .index("by_project", (q) => q.eq("projectId", projectId), "desc")
          .take(50)
          .pipe(Effect.orDie),
        reader
          .table("conversations")
          .index("by_project", (q) => q.eq("projectId", projectId))
          .collect()
          .pipe(Effect.orDie),
      ]);

      return {
        project: found.doc,
        activity,
        threadCount: threads.filter((t) => t.deleting !== true && !t.archived).length,
      };
    }),
);

const matchByRepo = FunctionImpl.make(
  schema,
  projectsSpec,
  "matchByRepo",
  ({ githubRepo, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const normalized = githubRepo.trim().toLowerCase();
      if (normalized.length === 0) return null;

      const scoped = yield* listProjectsForAccount(account.accountId, teamId, false);
      const match = scoped.find(
        (p) =>
          p.githubRepo.toLowerCase() === normalized ||
          (p.repos ?? []).some((r) => r.slug.toLowerCase() === normalized),
      );
      return match ?? null;
    }),
);

const upsert = FunctionImpl.make(schema, projectsSpec, "upsert", (args) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    return yield* upsertProjectForAccount({
      accountId: account.accountId,
      ...args,
    });
  }),
);

const setArchived = FunctionImpl.make(
  schema,
  projectsSpec,
  "setArchived",
  ({ archived, projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* setProjectArchivedForAccount(
        account.accountId,
        projectId,
        archived,
      );
    }),
);

const remove = FunctionImpl.make(
  schema,
  projectsSpec,
  "remove",
  ({ projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* removeProjectForAccount(account.accountId, projectId);
    }),
);

// ---- Internal server bridge implementations ----

const listInternal = FunctionImpl.make(
  schema,
  projectsSpec,
  "listInternal",
  ({ accountId, includeArchived, teamId }) =>
    listProjectsForAccount(accountId, teamId, includeArchived),
);

const getInternal = FunctionImpl.make(
  schema,
  projectsSpec,
  "getInternal",
  ({ accountId, projectId }) =>
    findProjectAccessible(accountId, projectId).pipe(Effect.map((r) => r.doc)),
);

const upsertInternal = FunctionImpl.make(
  schema,
  projectsSpec,
  "upsertInternal",
  (args) => upsertProjectForAccount(args),
);

const setArchivedInternal = FunctionImpl.make(
  schema,
  projectsSpec,
  "setArchivedInternal",
  ({ accountId, archived, projectId }) =>
    setProjectArchivedForAccount(accountId, projectId, archived),
);

const removeInternal = FunctionImpl.make(
  schema,
  projectsSpec,
  "removeInternal",
  ({ accountId, projectId }) => removeProjectForAccount(accountId, projectId),
);

export default GroupImpl.make(schema, projectsSpec).pipe(
  Layer.provide(list),
  Layer.provide(get),
  Layer.provide(getDetails),
  Layer.provide(matchByRepo),
  Layer.provide(upsert),
  Layer.provide(setArchived),
  Layer.provide(remove),
  Layer.provide(listInternal),
  Layer.provide(getInternal),
  Layer.provide(upsertInternal),
  Layer.provide(setArchivedInternal),
  Layer.provide(removeInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
