import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import publicProjectsSpec, {
  InvalidProjectError,
  ProjectAccessDeniedError,
  ProjectNotFoundError,
  type PublicProjectDocResult,
  type PublicProjectProjectionResult,
} from "./publicProjects.spec";
import {
  canWriteTeamRole,
  slugifyName,
  type ProjectDependency,
  type ProjectIssueQuery,
  type ProjectVisibility,
  type PublicProjectGitHubMilestone,
  type PublicProjectMilestone,
  type PublicProjectTelemetryStat,
  type TeamRole,
} from "./shared/schemas";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const mintId = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const toDocResult = (doc: {
  readonly projectId: string;
  readonly accountId: string;
  readonly teamId?: string | undefined;
  readonly parentProjectId?: string | undefined;
  readonly slug: string;
  readonly name: string;
  readonly icon?: string | undefined;
  readonly visibility: ProjectVisibility;
  readonly statusLabel?: string | undefined;
  readonly description?: string | undefined;
  readonly publicSummary?: string | undefined;
  readonly goal?: string | undefined;
  readonly license?: string | undefined;
  readonly githubRepo: string;
  readonly companionRepos?: ReadonlyArray<string> | undefined;
  readonly githubMilestones?: ReadonlyArray<PublicProjectGitHubMilestone> | undefined;
  readonly trackedPaths?: ReadonlyArray<string> | undefined;
  readonly issueQuery?: ProjectIssueQuery | undefined;
  readonly dependencies?: ReadonlyArray<ProjectDependency> | undefined;
  readonly milestones?: ReadonlyArray<PublicProjectMilestone> | undefined;
  readonly telemetry?: ReadonlyArray<PublicProjectTelemetryStat> | undefined;
  readonly planDocPath?: string | undefined;
  readonly planMarkdown?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
  readonly createdByAccountId?: string | undefined;
  readonly createdMs: number;
  readonly updatedMs: number;
}): PublicProjectDocResult => ({
  projectId: doc.projectId,
  accountId: doc.accountId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  ...(doc.parentProjectId !== undefined ? { parentProjectId: doc.parentProjectId } : {}),
  slug: doc.slug,
  name: doc.name,
  ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
  visibility: doc.visibility,
  ...(doc.statusLabel !== undefined ? { statusLabel: doc.statusLabel } : {}),
  ...(doc.description !== undefined ? { description: doc.description } : {}),
  ...(doc.publicSummary !== undefined ? { publicSummary: doc.publicSummary } : {}),
  ...(doc.goal !== undefined ? { goal: doc.goal } : {}),
  ...(doc.license !== undefined ? { license: doc.license } : {}),
  githubRepo: doc.githubRepo,
  ...(doc.companionRepos !== undefined ? { companionRepos: [...doc.companionRepos] } : {}),
  ...(doc.githubMilestones !== undefined
    ? { githubMilestones: [...doc.githubMilestones] }
    : {}),
  ...(doc.trackedPaths !== undefined ? { trackedPaths: [...doc.trackedPaths] } : {}),
  ...(doc.issueQuery !== undefined ? { issueQuery: doc.issueQuery } : {}),
  ...(doc.dependencies !== undefined ? { dependencies: [...doc.dependencies] } : {}),
  ...(doc.milestones !== undefined ? { milestones: [...doc.milestones] } : {}),
  ...(doc.telemetry !== undefined ? { telemetry: [...doc.telemetry] } : {}),
  ...(doc.planDocPath !== undefined ? { planDocPath: doc.planDocPath } : {}),
  ...(doc.planMarkdown !== undefined ? { planMarkdown: doc.planMarkdown } : {}),
  ...(doc.pinned !== undefined ? { pinned: doc.pinned } : {}),
  ...(doc.archived !== undefined ? { archived: doc.archived } : {}),
  ...(doc.createdByAccountId !== undefined
    ? { createdByAccountId: doc.createdByAccountId }
    : {}),
  createdMs: doc.createdMs,
  updatedMs: doc.updatedMs,
});

const getTeamMemberRole = (teamId: string, accountId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const opt = yield* reader
      .table("teamMembers")
      .index("by_team_account", (q) => q.eq("teamId", teamId).eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);
    return Option.isSome(opt) ? opt.value.role : null;
  });

const listProjectsForAccount = (params: {
  readonly accountId: string;
  readonly teamId?: string | undefined;
  readonly includeArchived?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const includeArchived = params.includeArchived === true;
    const cleanTeamId = params.teamId?.trim() || "";
    if (cleanTeamId.length > 0) {
      const role = yield* getTeamMemberRole(cleanTeamId, params.accountId);
      if (role === null) return [];
      const rows = yield* reader
        .table("publicProjects")
        .index("by_team", (q) => q.eq("teamId", cleanTeamId))
        .collect()
        .pipe(Effect.orDie);
      return rows
        .filter((r) => includeArchived || r.archived !== true)
        .sort((a, b) => {
          if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
          return b.updatedMs - a.updatedMs;
        })
        .map(toDocResult);
    }
    const rows = yield* reader
      .table("publicProjects")
      .index("by_account", (q) => q.eq("accountId", params.accountId))
      .collect()
      .pipe(Effect.orDie);
    return rows
      .filter((r) => !r.teamId && (includeArchived || r.archived !== true))
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return b.updatedMs - a.updatedMs;
      })
      .map(toDocResult);
  });

const getAccessibleProjectDoc = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const opt = yield* reader
      .table("publicProjects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(opt)) return { doc: null, role: null as TeamRole | null };
    const doc = opt.value;
    if (doc.teamId) {
      const role = yield* getTeamMemberRole(doc.teamId, accountId);
      if (role === null) return { doc: null, role: null as TeamRole | null };
      return { doc, role };
    }
    if (doc.accountId !== accountId) return { doc: null, role: null as TeamRole | null };
    return { doc, role: "owner" as TeamRole };
  });

const upsertProjectForAccount = (params: {
  readonly accountId: string;
  readonly projectId?: string | undefined;
  readonly teamId?: string | undefined;
  readonly parentProjectId?: string | undefined;
  readonly name: string;
  readonly slug?: string | undefined;
  readonly icon?: string | undefined;
  readonly visibility?: ProjectVisibility | undefined;
  readonly statusLabel?: string | undefined;
  readonly description?: string | undefined;
  readonly publicSummary?: string | undefined;
  readonly goal?: string | undefined;
  readonly license?: string | undefined;
  readonly githubRepo?: string | undefined;
  readonly companionRepos?: ReadonlyArray<string> | undefined;
  readonly githubMilestones?: ReadonlyArray<PublicProjectGitHubMilestone> | undefined;
  readonly trackedPaths?: ReadonlyArray<string> | undefined;
  readonly issueQuery?: ProjectIssueQuery | undefined;
  readonly dependencies?: ReadonlyArray<ProjectDependency> | undefined;
  readonly milestones?: ReadonlyArray<PublicProjectMilestone> | undefined;
  readonly telemetry?: ReadonlyArray<PublicProjectTelemetryStat> | undefined;
  readonly planDocPath?: string | undefined;
  readonly planMarkdown?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const name = params.name.trim();
    if (name.length === 0 || name.length > 120) {
      return yield* InvalidProjectError.make({
        reason: "Project name must be between 1 and 120 characters.",
      });
    }
    const githubRepo = (params.githubRepo ?? "").trim();
    if (githubRepo.length > 0 && !REPO_SLUG_RE.test(githubRepo)) {
      return yield* InvalidProjectError.make({
        reason: `Invalid GitHub repository slug: "${githubRepo}"`,
      });
    }
    const cleanTeamId = params.teamId?.trim() || undefined;
    if (cleanTeamId !== undefined) {
      const role = yield* getTeamMemberRole(cleanTeamId, params.accountId);
      if (role === null) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not a member of this team.",
        });
      }
      if (!canWriteTeamRole(role)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Viewers cannot create or modify team projects.",
        });
      }
    }

    const now = Date.now();
    const projectId = (params.projectId ?? "").trim() || mintId();
    const existingOpt = yield* reader
      .table("publicProjects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existingOpt)) {
      const existing = existingOpt.value;
      const access = yield* getAccessibleProjectDoc(params.accountId, projectId);
      if (!access.doc || !access.role || !canWriteTeamRole(access.role)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not authorized to update this project.",
        });
      }
      const nextSlug =
        params.slug && params.slug.trim().length > 0
          ? slugifyName(params.slug, "project")
          : existing.slug || slugifyName(name, "project");
      yield* writer
        .table("publicProjects")
        .patch(existing._id, {
          name,
          slug: nextSlug,
          ...(params.icon !== undefined ? { icon: params.icon.trim() } : {}),
          ...(params.visibility !== undefined ? { visibility: params.visibility } : {}),
          ...(params.statusLabel !== undefined
            ? { statusLabel: params.statusLabel.trim().slice(0, 120) }
            : {}),
          ...(params.description !== undefined
            ? { description: params.description.trim().slice(0, 4000) }
            : {}),
          ...(params.publicSummary !== undefined
            ? { publicSummary: params.publicSummary.trim().slice(0, 2000) }
            : {}),
          ...(params.goal !== undefined ? { goal: params.goal.slice(0, 8000) } : {}),
          ...(params.license !== undefined
            ? { license: params.license.trim().slice(0, 80) }
            : {}),
          ...(params.githubRepo !== undefined ? { githubRepo } : {}),
          ...(params.companionRepos !== undefined
            ? { companionRepos: params.companionRepos.map((r) => r.trim()).filter((r) => r.length > 0) }
            : {}),
          ...(params.githubMilestones !== undefined
            ? { githubMilestones: [...params.githubMilestones] }
            : {}),
          ...(params.trackedPaths !== undefined
            ? { trackedPaths: params.trackedPaths.map((p) => p.trim()).filter((p) => p.length > 0) }
            : {}),
          ...(params.issueQuery !== undefined ? { issueQuery: params.issueQuery } : {}),
          ...(params.dependencies !== undefined
            ? { dependencies: [...params.dependencies] }
            : {}),
          ...(params.milestones !== undefined
            ? { milestones: [...params.milestones] }
            : {}),
          ...(params.telemetry !== undefined ? { telemetry: [...params.telemetry] } : {}),
          ...(params.planDocPath !== undefined
            ? { planDocPath: params.planDocPath.trim().slice(0, 400) }
            : {}),
          ...(params.planMarkdown !== undefined
            ? { planMarkdown: params.planMarkdown.slice(0, 32000) }
            : {}),
          ...(params.parentProjectId !== undefined
            ? { parentProjectId: params.parentProjectId.trim() || undefined }
            : {}),
          ...(params.pinned !== undefined ? { pinned: params.pinned } : {}),
          ...(params.archived !== undefined ? { archived: params.archived } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);
      const updated = yield* reader.table("publicProjects").get(existing._id).pipe(Effect.orDie);
      return toDocResult(updated);
    }

    const slug =
      params.slug && params.slug.trim().length > 0
        ? slugifyName(params.slug, "project")
        : slugifyName(name, "project");
    const visibility: ProjectVisibility =
      params.visibility ?? (cleanTeamId ? "team" : "private");
    const insertedId = yield* writer
      .table("publicProjects")
      .insert({
        projectId,
        accountId: params.accountId,
        ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
        ...(params.parentProjectId && params.parentProjectId.trim().length > 0
          ? { parentProjectId: params.parentProjectId.trim() }
          : {}),
        slug,
        name,
        ...(params.icon && params.icon.trim().length > 0 ? { icon: params.icon.trim() } : {}),
        visibility,
        ...(params.statusLabel && params.statusLabel.trim().length > 0
          ? { statusLabel: params.statusLabel.trim().slice(0, 120) }
          : {}),
        ...(params.description !== undefined
          ? { description: params.description.trim().slice(0, 4000) }
          : {}),
        ...(params.publicSummary !== undefined
          ? { publicSummary: params.publicSummary.trim().slice(0, 2000) }
          : {}),
        ...(params.goal !== undefined ? { goal: params.goal.slice(0, 8000) } : {}),
        ...(params.license && params.license.trim().length > 0
          ? { license: params.license.trim().slice(0, 80) }
          : {}),
        githubRepo,
        ...(params.companionRepos !== undefined
          ? { companionRepos: params.companionRepos.map((r) => r.trim()).filter((r) => r.length > 0) }
          : {}),
        ...(params.githubMilestones !== undefined
          ? { githubMilestones: [...params.githubMilestones] }
          : {}),
        ...(params.trackedPaths !== undefined
          ? { trackedPaths: params.trackedPaths.map((p) => p.trim()).filter((p) => p.length > 0) }
          : {}),
        ...(params.issueQuery !== undefined ? { issueQuery: params.issueQuery } : {}),
        ...(params.dependencies !== undefined ? { dependencies: [...params.dependencies] } : {}),
        ...(params.milestones !== undefined ? { milestones: [...params.milestones] } : {}),
        ...(params.telemetry !== undefined ? { telemetry: [...params.telemetry] } : {}),
        ...(params.planDocPath && params.planDocPath.trim().length > 0
          ? { planDocPath: params.planDocPath.trim().slice(0, 400) }
          : {}),
        ...(params.planMarkdown !== undefined
          ? { planMarkdown: params.planMarkdown.slice(0, 32000) }
          : {}),
        pinned: params.pinned ?? false,
        archived: params.archived ?? false,
        createdByAccountId: params.accountId,
        createdMs: now,
        updatedMs: now,
      })
      .pipe(Effect.orDie);
    const created = yield* reader.table("publicProjects").get(insertedId).pipe(Effect.orDie);
    return toDocResult(created);
  });

const projectPublicRow = (
  doc: PublicProjectDocResult,
  team: { readonly teamId: string; readonly slug: string; readonly name: string },
): PublicProjectProjectionResult => ({
  id: doc.projectId,
  teamId: team.teamId,
  teamSlug: team.slug,
  teamName: team.name,
  parentProjectId: doc.parentProjectId ?? null,
  slug: doc.slug,
  name: doc.name,
  ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
  ...(doc.statusLabel !== undefined ? { statusLabel: doc.statusLabel } : {}),
  description: doc.description ?? "",
  publicSummary: doc.publicSummary ?? doc.description ?? "",
  goal: doc.goal ?? "",
  license: doc.license ?? "Apache-2.0",
  githubRepo: doc.githubRepo,
  ...(doc.companionRepos !== undefined ? { companionRepos: [...doc.companionRepos] } : {}),
  ...(doc.githubMilestones !== undefined ? { githubMilestones: [...doc.githubMilestones] } : {}),
  trackedPaths: doc.trackedPaths ? [...doc.trackedPaths] : [],
  ...(doc.issueQuery !== undefined ? { issueQuery: doc.issueQuery } : {}),
  dependencies: doc.dependencies ? [...doc.dependencies] : [],
  publicMilestones: doc.milestones ? [...doc.milestones] : [],
  ...(doc.telemetry !== undefined ? { telemetry: [...doc.telemetry] } : {}),
  ...(doc.planDocPath !== undefined ? { planDocPath: doc.planDocPath } : {}),
  memoryDoc: doc.planMarkdown ?? "",
  pinned: doc.pinned ?? false,
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs,
});

const list = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "list",
  ({ includeArchived, teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listProjectsForAccount({
        accountId: account.accountId,
        teamId,
        includeArchived,
      });
    }),
);

const get = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "get",
  ({ projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const access = yield* getAccessibleProjectDoc(account.accountId, projectId);
      return access.doc ? toDocResult(access.doc) : null;
    }),
);

const upsert = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "upsert",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertProjectForAccount({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const remove = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "remove",
  ({ projectId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const writer = yield* DatabaseWriter;
      const access = yield* getAccessibleProjectDoc(account.accountId, projectId);
      if (!access.doc) {
        return yield* ProjectNotFoundError.make({ projectId });
      }
      if (!access.role || !canWriteTeamRole(access.role)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not authorized to delete this project.",
        });
      }
      yield* writer.table("publicProjects").delete(access.doc._id).pipe(Effect.orDie);
      return true;
    }),
);

const listInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "listInternal",
  ({ accountId, includeArchived, teamId }) =>
    listProjectsForAccount({ accountId, teamId, includeArchived }),
);

const getInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "getInternal",
  ({ accountId, projectId }) =>
    Effect.gen(function* () {
      const access = yield* getAccessibleProjectDoc(accountId, projectId);
      return access.doc ? toDocResult(access.doc) : null;
    }),
);

const upsertInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "upsertInternal",
  (args) => upsertProjectForAccount(args),
);

const setArchivedInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "setArchivedInternal",
  ({ accountId, archived, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const access = yield* getAccessibleProjectDoc(accountId, projectId);
      if (!access.doc) {
        return yield* ProjectNotFoundError.make({ projectId });
      }
      if (!access.role || !canWriteTeamRole(access.role)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not authorized to archive this project.",
        });
      }
      yield* writer
        .table("publicProjects")
        .patch(access.doc._id, { archived, updatedMs: Date.now() })
        .pipe(Effect.orDie);
      const updated = yield* reader
        .table("publicProjects")
        .get(access.doc._id)
        .pipe(Effect.orDie);
      return toDocResult(updated);
    }),
);

const removeInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "removeInternal",
  ({ accountId, projectId }) =>
    Effect.gen(function* () {
      const writer = yield* DatabaseWriter;
      const access = yield* getAccessibleProjectDoc(accountId, projectId);
      if (!access.doc) {
        return yield* ProjectNotFoundError.make({ projectId });
      }
      if (!access.role || !canWriteTeamRole(access.role)) {
        return yield* ProjectAccessDeniedError.make({
          reason: "Not authorized to delete this project.",
        });
      }
      yield* writer.table("publicProjects").delete(access.doc._id).pipe(Effect.orDie);
      return true;
    }),
);

const listPublicInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "listPublicInternal",
  ({ teamSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const normTeam = teamSlug?.trim().toLowerCase() || null;
      const publicTeams = yield* reader
        .table("teams")
        .index("by_visibility_slug", (q) => q.eq("visibility", "public"))
        .collect()
        .pipe(Effect.orDie);
      const teamsById = new Map<
        string,
        { readonly teamId: string; readonly slug: string; readonly name: string }
      >();
      for (const team of publicTeams) {
        if (team.status !== "active") continue;
        if (normTeam !== null && team.slug.toLowerCase() !== normTeam) continue;
        teamsById.set(team.teamId, team);
      }
      if (teamsById.size === 0) return [];
      const rows = yield* reader
        .table("publicProjects")
        .index("by_visibility", (q) => q.eq("visibility", "public"))
        .collect()
        .pipe(Effect.orDie);
      const out: Array<PublicProjectProjectionResult> = [];
      for (const row of rows) {
        if (row.archived === true || !row.teamId) continue;
        const team = teamsById.get(row.teamId);
        if (!team) continue;
        out.push(projectPublicRow(toDocResult(row), team));
      }
      out.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAtMs - a.updatedAtMs;
      });
      return out;
    }),
);

const getPublicBySlugInternal = FunctionImpl.make(
  schema,
  publicProjectsSpec,
  "getPublicBySlugInternal",
  ({ projectSlug, teamSlug }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanTeam = teamSlug.trim().toLowerCase();
      const cleanProject = projectSlug.trim().toLowerCase();
      if (cleanTeam.length === 0 || cleanProject.length === 0) return null;
      const teamOpt = yield* reader
        .table("teams")
        .index("by_visibility_slug", (q) =>
          q.eq("visibility", "public").eq("slug", cleanTeam),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(teamOpt) || teamOpt.value.status !== "active") return null;
      const rowOpt = yield* reader
        .table("publicProjects")
        .index("by_team_slug", (q) =>
          q.eq("teamId", teamOpt.value.teamId).eq("slug", cleanProject),
        )
        .first()
        .pipe(Effect.orDie);
      if (
        Option.isNone(rowOpt) ||
        rowOpt.value.archived === true ||
        rowOpt.value.visibility !== "public"
      ) {
        return null;
      }
      return projectPublicRow(toDocResult(rowOpt.value), teamOpt.value);
    }),
);

export default GroupImpl.make(schema, publicProjectsSpec)
  .pipe(
    Layer.provide(list),
    Layer.provide(get),
    Layer.provide(upsert),
    Layer.provide(remove),
  )
  .pipe(
    Layer.provide(listInternal),
    Layer.provide(getInternal),
    Layer.provide(upsertInternal),
    Layer.provide(setArchivedInternal),
    Layer.provide(removeInternal),
    Layer.provide(listPublicInternal),
    Layer.provide(getPublicBySlugInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
