/**
 * Domain D1 Public & Team Projects SQL Repository (`projectsRepository.ts`).
 */
import { createHash, randomUUID } from "node:crypto"
import { isRepoSlugValid } from "@openagentsinc/shared/cloud-wire.ts"
import type { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import {
  type EffortLevel,
  type ProjectDefaultExecutionTarget,
  type ProjectDependency,
  type ProjectHarnessSetting,
  type ProjectIssueQuery,
  type ProjectRecord,
  type ProjectVisibility,
  type PublicLink,
  type PublicProjectGitHubMilestone,
  type PublicProjectMilestone,
  type PublicProjectTelemetryStat,
  type TeamPlan,
  type TeamRole,
  type TeamSettings,
  type TeamStatus,
  type TeamVisibility,
  type UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"
import {
  type DbApi,
  DbError,
  type LiveQueryInvalidatorApi,
  Policy
} from "@openagentsinc/server-core/server"
import { Clock, Effect } from "effect"
import { teamsTable } from "../../db/catalogDomainsPart1.ts"
import { publicProjectsTable } from "../../db/catalogDomainsPart3.ts"
import { buildUpsertRowSql, encodeRowForSql } from "../../db/sqlCodec.ts"
import {
  clampFixIterations,
  clampUsd,
  clampWallClockMs,
  normalizeGlobs,
  slugify,
  TeamProjectStoreError,
  type PublicProjectProjection,
  type PublicTeamProjection,
  type TeamProjectStoreApi
} from "../../lib/teamProjectStoreTypes.ts"
import {
  d1Topics,
  decodeCatalogRow,
  scheduleAfterCommitInvalidation
} from "./dbRuntime.ts"
import { PublicProjectPolicy, TeamPolicy, toD1PolicyActor } from "./policies.ts"

export interface TeamSqlDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly teamId: string
  readonly name: string
  readonly slug: string
  readonly description?: string | undefined
  readonly publicDescription?: string | undefined
  readonly publicLinks?: ReadonlyArray<PublicLink> | undefined
  readonly logoUrl?: string | undefined
  readonly plan: TeamPlan
  readonly status: TeamStatus
  readonly visibility?: TeamVisibility | undefined
  readonly ownerAccountId: string
  readonly workosOrgId?: string | undefined
  readonly settings?: TeamSettings | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export interface ProjectSqlDoc {
  readonly _id: string
  readonly _creationTime: number
  readonly projectId: string
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly parentProjectId?: string | undefined
  readonly slug: string
  readonly name: string
  readonly icon?: string | undefined
  readonly visibility: ProjectVisibility
  readonly statusLabel?: string | undefined
  readonly description?: string | undefined
  readonly publicSummary?: string | undefined
  readonly goal?: string | undefined
  readonly license?: string | undefined
  readonly githubRepo: string
  readonly companionRepos?: ReadonlyArray<string> | undefined
  readonly githubMilestones?: ReadonlyArray<PublicProjectGitHubMilestone> | undefined
  readonly trackedPaths?: ReadonlyArray<string> | undefined
  readonly issueQuery?: ProjectIssueQuery | undefined
  readonly dependencies?: ReadonlyArray<ProjectDependency> | undefined
  readonly milestones?: ReadonlyArray<PublicProjectMilestone> | undefined
  readonly telemetry?: ReadonlyArray<PublicProjectTelemetryStat> | undefined
  readonly planDocPath?: string | undefined
  readonly planMarkdown?: string | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly createdByAccountId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

interface ProjectRuntimeConfigPayload {
  readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
  readonly instructions?: string | undefined
  readonly coordinatorConversationId?: string | null | undefined
  readonly defaultEnvironmentId?: string | null | undefined
  readonly defaultModel?: string | null | undefined
  readonly coordinatorProviderAccountId?: string | null | undefined
  readonly coordinatorModel?: string | null | undefined
  readonly coordinatorEffort?: EffortLevel | undefined
  readonly coordinatorHarness?: ProjectHarnessSetting | undefined
  readonly threadProviderAccountId?: string | null | undefined
  readonly threadModel?: string | null | undefined
  readonly threadEffort?: EffortLevel | undefined
  readonly threadHarness?: ProjectHarnessSetting | undefined
  readonly defaultExecutionTarget?: ProjectDefaultExecutionTarget | undefined
  readonly maxConcurrentThreads?: number | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
  readonly maxFixIterationsPerPr?: number | undefined
  readonly maxThreadWallClockMs?: number | undefined
  readonly maxThreadCostUsd?: number | undefined
  readonly dailyBudgetUsd?: number | undefined
  readonly planBeforeStart?: boolean | undefined
  readonly autoContinueOnLimitReset?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly memoryUpdatedAtMs?: number | null | undefined
  readonly defaultTools?: ReadonlyArray<string> | undefined
}

const RUNTIME_OBJECT_KEY_PREFIX = "project-runtime-v1:"

export const mapTeamsDbErr = (err: DbError): TeamProjectStoreError =>
  new TeamProjectStoreError(`Team/project database error: ${err.message}`, 500)

export const parseTeamsIntCount = (raw: unknown): number => {
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.trunc(raw) : 0
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string") {
    const n = Number(raw.trim())
    return Number.isFinite(n) ? Math.trunc(n) : 0
  }
  return 0
}

const runtimeBlobId = (projectId: string): string => `proj_rt:${projectId}`

const encodeRuntimeObjectKey = (projectId: string, payload: ProjectRuntimeConfigPayload): string =>
  `${RUNTIME_OBJECT_KEY_PREFIX}${projectId}:${JSON.stringify(payload)}`

const decodeRuntimeObjectKey = (
  projectId: string,
  objectKey: unknown
): ProjectRuntimeConfigPayload | null => {
  if (typeof objectKey !== "string") return null
  const prefix = `${RUNTIME_OBJECT_KEY_PREFIX}${projectId}:`
  if (!objectKey.startsWith(prefix)) return null
  try {
    return JSON.parse(objectKey.slice(prefix.length)) as ProjectRuntimeConfigPayload
  } catch {
    return null
  }
}

const extractRuntimeConfig = (record: ProjectRecord): ProjectRuntimeConfigPayload => ({
  repos: record.repos,
  instructions: record.instructions,
  coordinatorConversationId: record.coordinatorConversationId ?? null,
  defaultEnvironmentId: record.defaultEnvironmentId,
  defaultModel: record.defaultModel,
  coordinatorProviderAccountId: record.coordinatorProviderAccountId ?? null,
  coordinatorModel: record.coordinatorModel ?? null,
  coordinatorEffort: record.coordinatorEffort,
  coordinatorHarness: record.coordinatorHarness,
  threadProviderAccountId: record.threadProviderAccountId ?? null,
  threadModel: record.threadModel ?? null,
  threadEffort: record.threadEffort,
  threadHarness: record.threadHarness,
  defaultExecutionTarget: record.defaultExecutionTarget,
  maxConcurrentThreads: record.maxConcurrentThreads,
  ...(record.allowedPathGlobs !== undefined ? { allowedPathGlobs: record.allowedPathGlobs } : {}),
  ...(record.forbiddenPathGlobs !== undefined
    ? { forbiddenPathGlobs: record.forbiddenPathGlobs }
    : {}),
  ...(record.maxFixIterationsPerPr !== undefined
    ? { maxFixIterationsPerPr: record.maxFixIterationsPerPr }
    : {}),
  ...(record.maxThreadWallClockMs !== undefined
    ? { maxThreadWallClockMs: record.maxThreadWallClockMs }
    : {}),
  ...(record.maxThreadCostUsd !== undefined ? { maxThreadCostUsd: record.maxThreadCostUsd } : {}),
  ...(record.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: record.dailyBudgetUsd } : {}),
  planBeforeStart: record.planBeforeStart,
  autoContinueOnLimitReset: record.autoContinueOnLimitReset,
  paused: record.paused,
  memoryUpdatedAtMs: record.memoryUpdatedAtMs,
  defaultTools: record.defaultTools
})

const hydrateProjectRecord = (
  doc: ProjectSqlDoc,
  rt: ProjectRuntimeConfigPayload | null
): ProjectRecord => {
  const resolvedPlan = doc.planMarkdown ?? ""
  const resolvedRepos =
    rt?.repos !== undefined
      ? rt.repos.map((r) => ({
          slug: r.slug,
          ...(r.ref !== undefined ? { ref: r.ref } : {}),
          ...(r.dir !== undefined ? { dir: r.dir } : {})
        }))
      : doc.githubRepo.length > 0
        ? [{ slug: doc.githubRepo }]
        : []

  return {
    id: doc.projectId,
    accountId: doc.accountId,
    teamId: doc.teamId ?? null,
    name: doc.name,
    slug: doc.slug || slugify(doc.name, "project"),
    ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
    ...(doc.statusLabel !== undefined ? { statusLabel: doc.statusLabel } : {}),
    description: doc.description ?? "",
    goal: doc.goal ?? "",
    githubRepo: doc.githubRepo,
    ...(doc.companionRepos !== undefined ? { companionRepos: [...doc.companionRepos] } : {}),
    ...(doc.githubMilestones !== undefined
      ? { githubMilestones: [...doc.githubMilestones] }
      : {}),
    repos: resolvedRepos,
    instructions: rt?.instructions ?? "",
    coordinatorConversationId:
      rt?.coordinatorConversationId !== undefined ? rt.coordinatorConversationId : null,
    defaultEnvironmentId:
      rt?.defaultEnvironmentId !== undefined ? rt.defaultEnvironmentId : null,
    defaultModel: rt?.defaultModel !== undefined ? rt.defaultModel : null,
    coordinatorProviderAccountId:
      rt?.coordinatorProviderAccountId !== undefined ? rt.coordinatorProviderAccountId : null,
    coordinatorModel: rt?.coordinatorModel !== undefined ? rt.coordinatorModel : null,
    coordinatorEffort: rt?.coordinatorEffort ?? "low",
    coordinatorHarness: rt?.coordinatorHarness ?? "auto",
    threadProviderAccountId:
      rt?.threadProviderAccountId !== undefined ? rt.threadProviderAccountId : null,
    threadModel: rt?.threadModel !== undefined ? rt.threadModel : null,
    threadEffort: rt?.threadEffort ?? "medium",
    threadHarness: rt?.threadHarness ?? "auto",
    defaultExecutionTarget: rt?.defaultExecutionTarget ?? "auto",
    maxConcurrentThreads: rt?.maxConcurrentThreads ?? 5,
    ...(rt?.allowedPathGlobs !== undefined ? { allowedPathGlobs: [...rt.allowedPathGlobs] } : {}),
    ...(rt?.forbiddenPathGlobs !== undefined
      ? { forbiddenPathGlobs: [...rt.forbiddenPathGlobs] }
      : {}),
    ...(rt?.maxFixIterationsPerPr !== undefined
      ? { maxFixIterationsPerPr: rt.maxFixIterationsPerPr }
      : {}),
    ...(rt?.maxThreadWallClockMs !== undefined
      ? { maxThreadWallClockMs: rt.maxThreadWallClockMs }
      : {}),
    ...(rt?.maxThreadCostUsd !== undefined ? { maxThreadCostUsd: rt.maxThreadCostUsd } : {}),
    ...(rt?.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: rt.dailyBudgetUsd } : {}),
    planBeforeStart: rt?.planBeforeStart ?? false,
    autoContinueOnLimitReset: rt?.autoContinueOnLimitReset ?? true,
    paused: rt?.paused ?? false,
    memoryDoc: resolvedPlan,
    memoryUpdatedAtMs:
      rt?.memoryUpdatedAtMs !== undefined
        ? rt.memoryUpdatedAtMs
        : resolvedPlan.trim().length > 0
          ? doc.updatedMs
          : null,
    ...(doc.planDocPath !== undefined ? { planDocPath: doc.planDocPath } : {}),
    ...(resolvedPlan.length > 0 ? { planMarkdown: resolvedPlan } : {}),
    defaultTools: rt?.defaultTools ? [...rt.defaultTools] : [],
    visibility: doc.visibility,
    ...(doc.parentProjectId !== undefined ? { parentProjectId: doc.parentProjectId } : {}),
    ...(doc.trackedPaths !== undefined ? { trackedPaths: [...doc.trackedPaths] } : {}),
    ...(doc.publicSummary !== undefined ? { publicSummary: doc.publicSummary } : {}),
    ...(doc.license !== undefined ? { license: doc.license } : {}),
    ...(doc.issueQuery !== undefined ? { issueQuery: doc.issueQuery } : {}),
    ...(doc.dependencies !== undefined ? { dependencies: [...doc.dependencies] } : {}),
    ...(doc.milestones !== undefined
      ? {
          publicMilestones: [...doc.milestones],
          milestones: [...doc.milestones]
        }
      : {}),
    ...(doc.telemetry !== undefined ? { telemetry: [...doc.telemetry] } : {}),
    pinned: doc.pinned ?? false,
    archived: doc.archived ?? false,
    createdByAccountId: doc.createdByAccountId ?? doc.accountId,
    createdAtMs: doc.createdMs,
    updatedAtMs: doc.updatedMs
  }
}

const buildPublicProjectProjection = (
  p: ProjectRecord,
  team: TeamSqlDoc
): PublicProjectProjection => ({
  id: p.id,
  teamId: team.teamId,
  teamSlug: team.slug,
  teamName: team.name,
  parentProjectId: p.parentProjectId ?? null,
  name: p.name,
  slug: p.slug,
  ...(p.icon !== undefined ? { icon: p.icon } : {}),
  ...(p.statusLabel !== undefined ? { statusLabel: p.statusLabel } : {}),
  description: p.description,
  publicSummary: p.publicSummary ?? p.description,
  goal: p.goal ?? "",
  githubRepo: p.githubRepo,
  ...(p.companionRepos !== undefined ? { companionRepos: [...p.companionRepos] } : {}),
  ...(p.githubMilestones !== undefined ? { githubMilestones: [...p.githubMilestones] } : {}),
  repos: [...p.repos],
  trackedPaths: p.trackedPaths
    ? [...p.trackedPaths]
    : p.allowedPathGlobs
      ? [...p.allowedPathGlobs]
      : [],
  license: p.license ?? "Apache-2.0",
  ...(p.issueQuery !== undefined ? { issueQuery: p.issueQuery } : {}),
  dependencies: p.dependencies ? [...p.dependencies] : [],
  publicMilestones: p.milestones
    ? [...p.milestones]
    : p.publicMilestones
      ? [...p.publicMilestones]
      : [],
  ...(p.telemetry !== undefined ? { telemetry: [...p.telemetry] } : {}),
  ...(p.planDocPath !== undefined ? { planDocPath: p.planDocPath } : {}),
  memoryDoc: p.planMarkdown ?? p.memoryDoc ?? "",
  pinned: p.pinned,
  updatedAtMs: p.updatedAtMs,
  createdAtMs: p.createdAtMs
})

export function makeD1ProjectsMethods(options: {
  readonly db: DbApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly readTeamById: (teamId: string) => Effect.Effect<TeamSqlDoc | null, DbError>
  readonly readMemberRole: (
    teamId: string,
    accountId: string
  ) => Effect.Effect<TeamRole | null, DbError>
}): Pick<
  TeamProjectStoreApi,
  | "listProjects"
  | "getProject"
  | "upsertProject"
  | "patchProject"
  | "setProjectArchived"
  | "removeProject"
  | "listPublicTeams"
  | "getPublicTeamBySlug"
  | "listPublicProjects"
  | "getPublicProjectBySlug"
> {
  const { db, liveQueryInvalidator, readTeamById, readMemberRole } = options
  const q = db.quoteIdent
  const teamsSql = q(teamsTable.sqlName)
  const projectsSql = q(publicProjectsTable.sqlName)
  const storageBlobsSql = q("storage_blobs")

  const loadRuntimePayloads = (
    projectIds: ReadonlyArray<string>
  ): Effect.Effect<ReadonlyMap<string, ProjectRuntimeConfigPayload>, DbError> => {
    if (projectIds.length === 0) return Effect.succeed(new Map())
    const blobIds = projectIds.map(runtimeBlobId)
    const placeholders = blobIds.map(() => "?").join(", ")
    return db
      .query<Record<string, unknown>>(
        `SELECT ${q("blob_id")}, ${q("object_key")} FROM ${storageBlobsSql} WHERE ${q("blob_id")} IN (${placeholders})`,
        blobIds
      )
      .pipe(
        Effect.map((rows) => {
          const out = new Map<string, ProjectRuntimeConfigPayload>()
          for (const r of rows) {
            const bId = String(r["blob_id"] ?? "")
            if (!bId.startsWith("proj_rt:")) continue
            const projectId = bId.slice("proj_rt:".length)
            const parsed = decodeRuntimeObjectKey(projectId, r["object_key"])
            if (parsed) out.set(projectId, parsed)
          }
          return out
        })
      )
  }

  const writeProjectAndRuntimeInTx = (
    existingRowId: string | undefined,
    existingCreationMs: number | undefined,
    record: ProjectRecord,
    nowMs: number
  ): Effect.Effect<void, DbError> =>
    Effect.gen(function* () {
      const resolvedMilestones = record.milestones ?? record.publicMilestones
      const resolvedPlan = record.planMarkdown ?? record.memoryDoc
      const encoded = encodeRowForSql(
        publicProjectsTable,
        {
          _id: existingRowId ?? `proj:${record.id}`,
          _creationTime: existingCreationMs ?? record.createdAtMs,
          projectId: record.id,
          accountId: record.accountId,
          ...(record.teamId !== null ? { teamId: record.teamId } : {}),
          ...(record.parentProjectId !== undefined
            ? { parentProjectId: record.parentProjectId }
            : {}),
          slug: record.slug,
          name: record.name,
          ...(record.icon !== undefined ? { icon: record.icon } : {}),
          visibility: record.visibility,
          ...(record.statusLabel !== undefined ? { statusLabel: record.statusLabel } : {}),
          ...(record.description.length > 0 ? { description: record.description } : {}),
          ...(record.publicSummary !== undefined ? { publicSummary: record.publicSummary } : {}),
          ...(record.goal && record.goal.length > 0 ? { goal: record.goal } : {}),
          ...(record.license !== undefined ? { license: record.license } : {}),
          githubRepo: record.githubRepo,
          ...(record.companionRepos !== undefined
            ? { companionRepos: [...record.companionRepos] }
            : {}),
          ...(record.githubMilestones !== undefined
            ? { githubMilestones: [...record.githubMilestones] }
            : {}),
          ...(record.trackedPaths !== undefined ? { trackedPaths: [...record.trackedPaths] } : {}),
          ...(record.issueQuery !== undefined ? { issueQuery: record.issueQuery } : {}),
          ...(record.dependencies !== undefined ? { dependencies: [...record.dependencies] } : {}),
          ...(resolvedMilestones !== undefined ? { milestones: [...resolvedMilestones] } : {}),
          ...(record.telemetry !== undefined ? { telemetry: [...record.telemetry] } : {}),
          ...(record.planDocPath !== undefined ? { planDocPath: record.planDocPath } : {}),
          ...(resolvedPlan && resolvedPlan.length > 0 ? { planMarkdown: resolvedPlan } : {}),
          pinned: record.pinned,
          archived: record.archived,
          createdByAccountId: record.createdByAccountId,
          createdMs: record.createdAtMs,
          updatedMs: record.updatedAtMs
        },
        { dialect: db.dialect, nowMs }
      )
      const stmt = buildUpsertRowSql(publicProjectsTable, encoded, db.dialect)
      yield* db.exec(stmt.sql, stmt.params, { role: "write" })

      const rtPayload = extractRuntimeConfig(record)
      const objKey = encodeRuntimeObjectKey(record.id, rtPayload)
      const sha256 = createHash("sha256").update(objKey).digest("hex")
      const byteLen = Buffer.byteLength(objKey, "utf8")
      const blobSql =
        `INSERT INTO ${storageBlobsSql} (${q("blob_id")}, ${q("disk")}, ${q("object_key")}, ${q("account_id")}, ${q("content_type")}, ${q("byte_length")}, ${q("sha256")}, ${q("created_at_ms")}, ${q("expires_at_ms")}) ` +
        `VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL) ` +
        `ON CONFLICT (${q("blob_id")}) DO UPDATE SET ` +
        `${q("object_key")} = EXCLUDED.${q("object_key")}, ` +
        `${q("byte_length")} = EXCLUDED.${q("byte_length")}, ` +
        `${q("sha256")} = EXCLUDED.${q("sha256")}`
      yield* db.exec(
        blobSql,
        [
          runtimeBlobId(record.id),
          "inline_project_runtime",
          objKey,
          record.accountId,
          "application/json",
          byteLen,
          sha256,
          nowMs
        ],
        { role: "write" }
      )
    })

  const findAccessibleProject = (
    accountId: string,
    projectId: string
  ): Effect.Effect<
    {
      readonly doc: ProjectSqlDoc | null
      readonly project: ProjectRecord | null
      readonly role: TeamRole | null
      readonly teamIsPublicActive: boolean
    },
    DbError
  > =>
    Effect.gen(function* () {
      const rows = yield* db.query<Record<string, unknown>>(
        `SELECT * FROM ${projectsSql} WHERE ${q("project_id")} = ? LIMIT 1`,
        [projectId]
      )
      if (!rows[0]) {
        return { doc: null, project: null, role: null, teamIsPublicActive: false }
      }
      const doc = decodeCatalogRow<ProjectSqlDoc>(publicProjectsTable, rows[0])
      const rtMap = yield* loadRuntimePayloads([doc.projectId])
      const project = hydrateProjectRecord(doc, rtMap.get(doc.projectId) ?? null)

      let memberRole: TeamRole | null = null
      let teamIsPublicActive = false
      if (project.teamId) {
        const [role, t] = yield* Effect.all([
          readMemberRole(project.teamId, accountId),
          readTeamById(project.teamId)
        ])
        memberRole = role
        teamIsPublicActive = Boolean(t && t.status === "active" && t.visibility === "public")
      } else if (project.accountId === accountId) {
        memberRole = "owner"
      }

      const canView = yield* Policy.allows(
        toD1PolicyActor(accountId),
        PublicProjectPolicy,
        "view",
        {
          projectId: project.id,
          accountId: project.accountId,
          teamId: project.teamId,
          visibility: project.visibility,
          archived: project.archived,
          teamIsPublicActive,
          memberRole
        }
      )
      if (
        !canView ||
        (project.teamId && !memberRole) ||
        (!project.teamId && project.accountId !== accountId)
      ) {
        return { doc, project: null, role: null, teamIsPublicActive }
      }
      return { doc, project, role: memberRole, teamIsPublicActive }
    })

  const setProjectArchivedImpl = (
    accountId: string,
    projectId: string,
    archived: boolean
  ): Effect.Effect<ProjectRecord, TeamProjectStoreError> =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      return yield* db
        .transaction(
          Effect.gen(function* () {
            const access = yield* findAccessibleProject(accountId, projectId)
            if (!access.project || !access.doc) {
              return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
            }
            const canWrite = yield* Policy.allows(
              toD1PolicyActor(accountId),
              PublicProjectPolicy,
              "write",
              {
                projectId,
                accountId: access.project.accountId,
                teamId: access.project.teamId,
                visibility: access.project.visibility,
                archived: access.project.archived,
                teamIsPublicActive: access.teamIsPublicActive,
                memberRole: access.role
              }
            )
            if (!canWrite) {
              return yield* Effect.fail(
                new TeamProjectStoreError("Not authorized to archive this project.", 403)
              )
            }
            const updated: ProjectRecord = {
              ...access.project,
              archived,
              updatedAtMs: nowMs
            }
            yield* writeProjectAndRuntimeInTx(
              access.doc._id,
              access.doc._creationTime,
              updated,
              nowMs
            )
            const topics: Array<string> = [
              d1Topics.publicProjectsAll,
              d1Topics.teamsForAccount(accountId)
            ]
            if (updated.teamId) {
              topics.push(d1Topics.team(updated.teamId))
            }
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, topics)
            return updated
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
          )
        )
    })

  const upsertProjectImpl = (
    accountId: string,
    req: UpsertProjectRequest
  ): Effect.Effect<ProjectRecord, TeamProjectStoreError> =>
    Effect.gen(function* () {
      const name = req.name.trim()
      if (name.length === 0 || name.length > 120) {
        return yield* Effect.fail(
          new TeamProjectStoreError("Project name must be between 1 and 120 characters.", 400)
        )
      }

      const repos: Array<EnvironmentRepo> = []
      if (req.repos !== undefined) {
        for (const r of req.repos.slice(0, 8)) {
          const slug = r.slug.trim()
          if (slug.length === 0) continue
          if (!isRepoSlugValid(slug)) {
            return yield* Effect.fail(
              new TeamProjectStoreError(`Invalid GitHub repository slug: "${slug}"`, 400)
            )
          }
          if (!repos.some((x) => x.slug.toLowerCase() === slug.toLowerCase())) {
            repos.push({
              slug,
              ...(r.ref && r.ref.trim().length > 0 ? { ref: r.ref.trim() } : {}),
              ...(r.dir && r.dir.trim().length > 0 ? { dir: r.dir.trim() } : {})
            })
          }
        }
      }
      const rawPrimary = (req.githubRepo ?? "").trim()
      if (rawPrimary.length > 0 && !isRepoSlugValid(rawPrimary)) {
        return yield* Effect.fail(
          new TeamProjectStoreError(`Invalid GitHub repository slug: "${rawPrimary}"`, 400)
        )
      }
      const primaryRepo = rawPrimary.length > 0 ? rawPrimary : (repos[0]?.slug ?? "")
      if (
        primaryRepo.length > 0 &&
        !repos.some((x) => x.slug.toLowerCase() === primaryRepo.toLowerCase())
      ) {
        repos.unshift({ slug: primaryRepo })
      }

      const nowMs = yield* Clock.currentTimeMillis
      const requestedTeamId = (req.teamId ?? "").trim() || null
      const rawId = (req.id ?? req.projectId ?? "").trim()
      const id = rawId.length > 0 ? rawId : randomUUID()
      const incomingMilestones = req.milestones ?? req.publicMilestones
      const incomingPlanMarkdown = req.planMarkdown ?? req.memoryDoc

      return yield* db
        .transaction(
          Effect.gen(function* () {
            if (requestedTeamId !== null) {
              const mRole = yield* readMemberRole(requestedTeamId, accountId)
              if (!mRole) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Not a member of this team.", 403)
                )
              }
              const canWrite = yield* Policy.allows(
                toD1PolicyActor(accountId),
                TeamPolicy,
                "write",
                {
                  teamId: requestedTeamId,
                  status: "active",
                  visibility: "private",
                  memberRole: mRole
                }
              )
              if (!canWrite) {
                return yield* Effect.fail(
                  new TeamProjectStoreError(
                    "Viewers cannot create or modify team projects.",
                    403
                  )
                )
              }
            }

            const existingRows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${projectsSql} WHERE ${q("project_id")} = ? LIMIT 1`,
              [id]
            )

            if (existingRows[0]) {
              const access = yield* findAccessibleProject(accountId, id)
              const canWriteExisting =
                access.project !== null
                  ? yield* Policy.allows(
                      toD1PolicyActor(accountId),
                      PublicProjectPolicy,
                      "write",
                      {
                        projectId: id,
                        accountId: access.project.accountId,
                        teamId: access.project.teamId,
                        visibility: access.project.visibility,
                        archived: access.project.archived,
                        teamIsPublicActive: access.teamIsPublicActive,
                        memberRole: access.role
                      }
                    )
                  : false
              if (!access.project || !canWriteExisting) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Not authorized to update this project.", 403)
                )
              }

              const existing = access.project
              const existingMilestones = existing.milestones ?? existing.publicMilestones
              const nextPlanMarkdown =
                incomingPlanMarkdown !== undefined
                  ? incomingPlanMarkdown.slice(0, 32000)
                  : (existing.planMarkdown ?? existing.memoryDoc ?? "")

              const updated: ProjectRecord = {
                ...existing,
                name,
                slug:
                  req.slug !== undefined && req.slug.trim().length > 0
                    ? slugify(req.slug, "project")
                    : existing.slug || slugify(name, "project"),
                ...(req.icon !== undefined
                  ? { icon: req.icon.trim() }
                  : existing.icon !== undefined
                    ? { icon: existing.icon }
                    : {}),
                ...(req.statusLabel !== undefined
                  ? { statusLabel: req.statusLabel.trim().slice(0, 120) }
                  : existing.statusLabel !== undefined
                    ? { statusLabel: existing.statusLabel }
                    : {}),
                description:
                  req.description !== undefined ? req.description.trim() : existing.description,
                goal: req.goal !== undefined ? req.goal.slice(0, 8000) : (existing.goal ?? ""),
                githubRepo: primaryRepo,
                ...(req.companionRepos !== undefined
                  ? {
                      companionRepos: req.companionRepos
                        .map((r) => r.trim())
                        .filter((r) => r.length > 0)
                    }
                  : existing.companionRepos !== undefined
                    ? { companionRepos: [...existing.companionRepos] }
                    : {}),
                ...(req.githubMilestones !== undefined
                  ? { githubMilestones: [...req.githubMilestones] }
                  : existing.githubMilestones !== undefined
                    ? { githubMilestones: [...existing.githubMilestones] }
                    : {}),
                repos:
                  req.repos !== undefined || primaryRepo.length > 0 ? repos : [...existing.repos],
                instructions:
                  req.instructions !== undefined
                    ? req.instructions.slice(0, 16000)
                    : existing.instructions,
                coordinatorConversationId:
                  req.coordinatorConversationId !== undefined
                    ? req.coordinatorConversationId?.trim() || null
                    : (existing.coordinatorConversationId ?? null),
                defaultEnvironmentId:
                  req.defaultEnvironmentId !== undefined
                    ? req.defaultEnvironmentId?.trim() || null
                    : existing.defaultEnvironmentId,
                defaultModel:
                  req.defaultModel !== undefined
                    ? req.defaultModel?.trim() || null
                    : existing.defaultModel,
                coordinatorProviderAccountId:
                  req.coordinatorProviderAccountId !== undefined
                    ? req.coordinatorProviderAccountId?.trim() || null
                    : (existing.coordinatorProviderAccountId ?? null),
                coordinatorModel:
                  req.coordinatorModel !== undefined
                    ? req.coordinatorModel?.trim() || null
                    : (existing.coordinatorModel ?? null),
                coordinatorEffort: req.coordinatorEffort ?? existing.coordinatorEffort ?? "low",
                coordinatorHarness:
                  req.coordinatorHarness ?? existing.coordinatorHarness ?? "auto",
                threadProviderAccountId:
                  req.threadProviderAccountId !== undefined
                    ? req.threadProviderAccountId?.trim() || null
                    : (existing.threadProviderAccountId ?? null),
                threadModel:
                  req.threadModel !== undefined
                    ? req.threadModel?.trim() || null
                    : (existing.threadModel ?? null),
                threadEffort: req.threadEffort ?? existing.threadEffort ?? "medium",
                threadHarness: req.threadHarness ?? existing.threadHarness ?? "auto",
                defaultExecutionTarget:
                  req.defaultExecutionTarget ?? existing.defaultExecutionTarget ?? "auto",
                maxConcurrentThreads:
                  req.maxConcurrentThreads !== undefined
                    ? Math.max(1, Math.min(16, Math.floor(req.maxConcurrentThreads)))
                    : (existing.maxConcurrentThreads ?? 5),
                ...(req.allowedPathGlobs !== undefined
                  ? { allowedPathGlobs: normalizeGlobs(req.allowedPathGlobs) }
                  : existing.allowedPathGlobs !== undefined
                    ? { allowedPathGlobs: [...existing.allowedPathGlobs] }
                    : {}),
                ...(req.forbiddenPathGlobs !== undefined
                  ? { forbiddenPathGlobs: normalizeGlobs(req.forbiddenPathGlobs) }
                  : existing.forbiddenPathGlobs !== undefined
                    ? { forbiddenPathGlobs: [...existing.forbiddenPathGlobs] }
                    : {}),
                ...(req.maxFixIterationsPerPr !== undefined &&
                Number.isFinite(req.maxFixIterationsPerPr)
                  ? { maxFixIterationsPerPr: clampFixIterations(req.maxFixIterationsPerPr) }
                  : existing.maxFixIterationsPerPr !== undefined
                    ? { maxFixIterationsPerPr: existing.maxFixIterationsPerPr }
                    : {}),
                ...(req.maxThreadWallClockMs !== undefined &&
                Number.isFinite(req.maxThreadWallClockMs)
                  ? { maxThreadWallClockMs: clampWallClockMs(req.maxThreadWallClockMs) }
                  : existing.maxThreadWallClockMs !== undefined
                    ? { maxThreadWallClockMs: existing.maxThreadWallClockMs }
                    : {}),
                ...(req.maxThreadCostUsd !== undefined && Number.isFinite(req.maxThreadCostUsd)
                  ? { maxThreadCostUsd: clampUsd(req.maxThreadCostUsd) }
                  : existing.maxThreadCostUsd !== undefined
                    ? { maxThreadCostUsd: existing.maxThreadCostUsd }
                    : {}),
                ...(req.dailyBudgetUsd !== undefined && Number.isFinite(req.dailyBudgetUsd)
                  ? { dailyBudgetUsd: clampUsd(req.dailyBudgetUsd) }
                  : existing.dailyBudgetUsd !== undefined
                    ? { dailyBudgetUsd: existing.dailyBudgetUsd }
                    : {}),
                planBeforeStart: req.planBeforeStart ?? existing.planBeforeStart ?? false,
                autoContinueOnLimitReset:
                  req.autoContinueOnLimitReset ?? existing.autoContinueOnLimitReset ?? true,
                paused: req.paused ?? existing.paused ?? false,
                memoryDoc: nextPlanMarkdown,
                memoryUpdatedAtMs:
                  incomingPlanMarkdown !== undefined
                    ? nowMs
                    : (existing.memoryUpdatedAtMs ?? null),
                ...(req.planDocPath !== undefined
                  ? { planDocPath: req.planDocPath.trim().slice(0, 400) }
                  : existing.planDocPath !== undefined
                    ? { planDocPath: existing.planDocPath }
                    : {}),
                ...(nextPlanMarkdown.length > 0 ? { planMarkdown: nextPlanMarkdown } : {}),
                defaultTools:
                  req.defaultTools !== undefined
                    ? [...req.defaultTools]
                    : [...existing.defaultTools],
                visibility: req.visibility ?? existing.visibility,
                ...(req.parentProjectId !== undefined
                  ? req.parentProjectId && req.parentProjectId.trim().length > 0
                    ? { parentProjectId: req.parentProjectId.trim() }
                    : {}
                  : existing.parentProjectId !== undefined
                    ? { parentProjectId: existing.parentProjectId }
                    : {}),
                ...(req.trackedPaths !== undefined
                  ? { trackedPaths: normalizeGlobs(req.trackedPaths) }
                  : existing.trackedPaths !== undefined
                    ? { trackedPaths: [...existing.trackedPaths] }
                    : {}),
                ...(req.publicSummary !== undefined
                  ? { publicSummary: req.publicSummary.trim().slice(0, 2000) }
                  : existing.publicSummary !== undefined
                    ? { publicSummary: existing.publicSummary }
                    : {}),
                ...(req.license !== undefined
                  ? { license: req.license.trim().slice(0, 80) }
                  : existing.license !== undefined
                    ? { license: existing.license }
                    : {}),
                ...(req.issueQuery !== undefined
                  ? { issueQuery: req.issueQuery }
                  : existing.issueQuery !== undefined
                    ? { issueQuery: existing.issueQuery }
                    : {}),
                ...(req.dependencies !== undefined
                  ? { dependencies: [...req.dependencies] }
                  : existing.dependencies !== undefined
                    ? { dependencies: [...existing.dependencies] }
                    : {}),
                ...(incomingMilestones !== undefined
                  ? {
                      publicMilestones: [...incomingMilestones],
                      milestones: [...incomingMilestones]
                    }
                  : existingMilestones !== undefined
                    ? {
                        publicMilestones: [...existingMilestones],
                        milestones: [...existingMilestones]
                      }
                    : {}),
                ...(req.telemetry !== undefined
                  ? { telemetry: [...req.telemetry] }
                  : existing.telemetry !== undefined
                    ? { telemetry: [...existing.telemetry] }
                    : {}),
                pinned: req.pinned ?? existing.pinned,
                archived: req.archived ?? existing.archived,
                updatedAtMs: nowMs
              }

              yield* writeProjectAndRuntimeInTx(
                access.doc?._id,
                access.doc?._creationTime,
                updated,
                nowMs
              )
              const topics: Array<string> = [d1Topics.publicProjectsAll]
              if (updated.teamId) {
                topics.push(d1Topics.team(updated.teamId))
                const team = yield* readTeamById(updated.teamId)
                if (team) topics.push(d1Topics.publicProject(team.slug, updated.slug))
              }
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, topics)
              return updated
            }

            const createdPlanMarkdown = (incomingPlanMarkdown ?? "").slice(0, 32000)
            const created: ProjectRecord = {
              id,
              accountId,
              teamId: requestedTeamId,
              name,
              slug:
                req.slug !== undefined && req.slug.trim().length > 0
                  ? slugify(req.slug, "project")
                  : slugify(name, "project"),
              ...(req.icon !== undefined && req.icon.trim().length > 0
                ? { icon: req.icon.trim() }
                : {}),
              ...(req.statusLabel !== undefined && req.statusLabel.trim().length > 0
                ? { statusLabel: req.statusLabel.trim().slice(0, 120) }
                : {}),
              description: (req.description ?? "").trim(),
              goal: (req.goal ?? "").slice(0, 8000),
              githubRepo: primaryRepo,
              ...(req.companionRepos !== undefined
                ? {
                    companionRepos: req.companionRepos
                      .map((r) => r.trim())
                      .filter((r) => r.length > 0)
                  }
                : {}),
              ...(req.githubMilestones !== undefined
                ? { githubMilestones: [...req.githubMilestones] }
                : {}),
              repos,
              instructions: (req.instructions ?? "").slice(0, 16000),
              coordinatorConversationId: req.coordinatorConversationId?.trim() || randomUUID(),
              defaultEnvironmentId: req.defaultEnvironmentId?.trim() || null,
              defaultModel: req.defaultModel?.trim() || null,
              coordinatorProviderAccountId: req.coordinatorProviderAccountId?.trim() || null,
              coordinatorModel: req.coordinatorModel?.trim() || null,
              coordinatorEffort: req.coordinatorEffort ?? "low",
              coordinatorHarness: req.coordinatorHarness ?? "auto",
              threadProviderAccountId: req.threadProviderAccountId?.trim() || null,
              threadModel: req.threadModel?.trim() || null,
              threadEffort: req.threadEffort ?? "medium",
              threadHarness: req.threadHarness ?? "auto",
              defaultExecutionTarget: req.defaultExecutionTarget ?? "auto",
              maxConcurrentThreads:
                req.maxConcurrentThreads !== undefined
                  ? Math.max(1, Math.min(16, Math.floor(req.maxConcurrentThreads)))
                  : 5,
              ...(req.allowedPathGlobs !== undefined
                ? { allowedPathGlobs: normalizeGlobs(req.allowedPathGlobs) }
                : {}),
              ...(req.forbiddenPathGlobs !== undefined
                ? { forbiddenPathGlobs: normalizeGlobs(req.forbiddenPathGlobs) }
                : {}),
              ...(req.maxFixIterationsPerPr !== undefined &&
              Number.isFinite(req.maxFixIterationsPerPr)
                ? { maxFixIterationsPerPr: clampFixIterations(req.maxFixIterationsPerPr) }
                : {}),
              ...(req.maxThreadWallClockMs !== undefined &&
              Number.isFinite(req.maxThreadWallClockMs)
                ? { maxThreadWallClockMs: clampWallClockMs(req.maxThreadWallClockMs) }
                : {}),
              ...(req.maxThreadCostUsd !== undefined && Number.isFinite(req.maxThreadCostUsd)
                ? { maxThreadCostUsd: clampUsd(req.maxThreadCostUsd) }
                : {}),
              ...(req.dailyBudgetUsd !== undefined && Number.isFinite(req.dailyBudgetUsd)
                ? { dailyBudgetUsd: clampUsd(req.dailyBudgetUsd) }
                : {}),
              planBeforeStart: req.planBeforeStart ?? false,
              autoContinueOnLimitReset: req.autoContinueOnLimitReset ?? true,
              paused: req.paused ?? false,
              memoryDoc: createdPlanMarkdown,
              memoryUpdatedAtMs: createdPlanMarkdown.trim().length > 0 ? nowMs : null,
              ...(req.planDocPath && req.planDocPath.trim().length > 0
                ? { planDocPath: req.planDocPath.trim().slice(0, 400) }
                : {}),
              ...(createdPlanMarkdown.length > 0 ? { planMarkdown: createdPlanMarkdown } : {}),
              defaultTools: req.defaultTools ? [...req.defaultTools] : [],
              visibility: req.visibility ?? (requestedTeamId ? "team" : "private"),
              ...(req.parentProjectId && req.parentProjectId.trim().length > 0
                ? { parentProjectId: req.parentProjectId.trim() }
                : {}),
              ...(req.trackedPaths !== undefined
                ? { trackedPaths: normalizeGlobs(req.trackedPaths) }
                : {}),
              ...(req.publicSummary !== undefined && req.publicSummary.trim().length > 0
                ? { publicSummary: req.publicSummary.trim().slice(0, 2000) }
                : {}),
              ...(req.license !== undefined && req.license.trim().length > 0
                ? { license: req.license.trim().slice(0, 80) }
                : {}),
              ...(req.issueQuery !== undefined ? { issueQuery: req.issueQuery } : {}),
              ...(req.dependencies !== undefined ? { dependencies: [...req.dependencies] } : {}),
              ...(incomingMilestones !== undefined
                ? {
                    publicMilestones: [...incomingMilestones],
                    milestones: [...incomingMilestones]
                  }
                : {}),
              ...(req.telemetry !== undefined ? { telemetry: [...req.telemetry] } : {}),
              pinned: req.pinned ?? false,
              archived: req.archived ?? false,
              createdByAccountId: accountId,
              createdAtMs: nowMs,
              updatedAtMs: nowMs
            }

            yield* writeProjectAndRuntimeInTx(undefined, undefined, created, nowMs)
            const topics: Array<string> = [
              d1Topics.publicProjectsAll,
              d1Topics.teamsForAccount(accountId)
            ]
            if (created.teamId) {
              topics.push(d1Topics.team(created.teamId))
              const team = yield* readTeamById(created.teamId)
              if (team) topics.push(d1Topics.publicProject(team.slug, created.slug))
            }
            yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, topics)
            return created
          }),
          { isolationLevel: "serializable", maxConflictRetries: 5 }
        )
        .pipe(
          Effect.mapError((err) =>
            err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
          )
        )
    })

  return {
    listProjects: (accountId, opts) =>
      Effect.gen(function* () {
        const teamId = opts?.teamId?.trim() || null
        const includeArchived = opts?.includeArchived === true

        let rawRows: ReadonlyArray<Record<string, unknown>>
        if (teamId !== null) {
          const mRole = yield* readMemberRole(teamId, accountId)
          if (!mRole) return []
          rawRows = yield* db.query<Record<string, unknown>>(
            `SELECT * FROM ${projectsSql} WHERE ${q("team_id")} = ?`,
            [teamId]
          )
        } else {
          rawRows = yield* db.query<Record<string, unknown>>(
            `SELECT * FROM ${projectsSql} WHERE ${q("account_id")} = ? AND ${q("team_id")} IS NULL`,
            [accountId]
          )
        }

        const docs = rawRows
          .map((r) => decodeCatalogRow<ProjectSqlDoc>(publicProjectsTable, r))
          .filter((d) => includeArchived || !d.archived)
        const rtMap = yield* loadRuntimePayloads(docs.map((d) => d.projectId))
        return docs
          .map((d) => hydrateProjectRecord(d, rtMap.get(d.projectId) ?? null))
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
            return b.updatedAtMs - a.updatedAtMs
          })
      }).pipe(Effect.mapError(mapTeamsDbErr)),

    getProject: (accountId, projectId) =>
      findAccessibleProject(accountId, projectId).pipe(
        Effect.map((r) => r.project),
        Effect.mapError(mapTeamsDbErr)
      ),

    upsertProject: upsertProjectImpl,

    patchProject: (accountId, projectId, req) =>
      Effect.gen(function* () {
        const access = yield* findAccessibleProject(accountId, projectId).pipe(
          Effect.mapError(mapTeamsDbErr)
        )
        const existing = access.project
        if (!existing) {
          return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
        }
        const nonArchiveKeys = Object.keys(req).filter(
          (k) => k !== "archived" && (req as Record<string, unknown>)[k] !== undefined
        )
        if (req.archived !== undefined && nonArchiveKeys.length === 0) {
          return yield* setProjectArchivedImpl(accountId, projectId, req.archived)
        }
        const merged = {
          ...existing,
          ...req,
          id: existing.id,
          teamId: existing.teamId,
          name: req.name ?? existing.name,
          description: req.description ?? existing.description,
          githubRepo: req.githubRepo ?? existing.githubRepo,
          repos: req.repos ?? existing.repos,
          instructions: req.instructions ?? existing.instructions,
          defaultTools: req.defaultTools ?? existing.defaultTools,
          visibility: req.visibility ?? existing.visibility,
          slug: req.slug ?? existing.slug,
          pinned: req.pinned ?? existing.pinned,
          archived: req.archived ?? existing.archived
        } as UpsertProjectRequest
        return yield* upsertProjectImpl(accountId, merged)
      }),

    setProjectArchived: setProjectArchivedImpl,

    removeProject: (accountId, projectId) =>
      Effect.gen(function* () {
        return yield* db
          .transaction(
            Effect.gen(function* () {
              const access = yield* findAccessibleProject(accountId, projectId)
              if (!access.project || !access.doc) {
                return yield* Effect.fail(new TeamProjectStoreError("Project not found.", 404))
              }
              const canDel = yield* Policy.allows(
                toD1PolicyActor(accountId),
                PublicProjectPolicy,
                "delete",
                {
                  projectId,
                  accountId: access.project.accountId,
                  teamId: access.project.teamId,
                  visibility: access.project.visibility,
                  archived: access.project.archived,
                  teamIsPublicActive: access.teamIsPublicActive,
                  memberRole: access.role
                }
              )
              if (!canDel) {
                return yield* Effect.fail(
                  new TeamProjectStoreError("Not authorized to delete this project.", 403)
                )
              }
              yield* db.exec(
                `DELETE FROM ${projectsSql} WHERE ${q("id")} = ?`,
                [access.doc._id],
                { role: "write" }
              )
              yield* db.exec(
                `DELETE FROM ${storageBlobsSql} WHERE ${q("blob_id")} = ?`,
                [runtimeBlobId(projectId)],
                { role: "write" }
              )
              const topics: Array<string> = [
              d1Topics.publicProjectsAll,
              d1Topics.teamsForAccount(accountId)
            ]
              if (access.project.teamId) {
                topics.push(d1Topics.team(access.project.teamId))
              }
              yield* scheduleAfterCommitInvalidation(db, liveQueryInvalidator, topics)
              return true
            }),
            { isolationLevel: "serializable", maxConflictRetries: 5 }
          )
          .pipe(
            Effect.mapError((err) =>
              err instanceof TeamProjectStoreError ? err : mapTeamsDbErr(err)
            )
          )
      }),

    listPublicTeams: () =>
      Effect.gen(function* () {
        const rows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${teamsSql} WHERE ${q("visibility")} = 'public' AND ${q("status")} = 'active'`,
          []
        )
        const out: Array<PublicTeamProjection> = []
        for (const r of rows) {
          const team = decodeCatalogRow<TeamSqlDoc>(teamsTable, r)
          const pRows = yield* db.query<Record<string, unknown>>(
            `SELECT COUNT(*) AS cnt FROM ${projectsSql} WHERE ${q("team_id")} = ? AND ${q("visibility")} = 'public' AND (${q("archived")} IS NULL OR ${q("archived")} = ?)`,
            [team.teamId, db.dialect === "sqlite" ? 0 : false]
          )
          const desc = team.description ?? ""
          out.push({
            id: team.teamId,
            slug: team.slug,
            name: team.name,
            description: desc,
            publicDescription: team.publicDescription || desc,
            publicLinks: team.publicLinks ? [...team.publicLinks] : [],
            publicProjectCount: parseTeamsIntCount(pRows[0]?.["cnt"]),
            createdAtMs: team.createdMs,
            updatedAtMs: team.updatedMs
          })
        }
        out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name))
        return out
      }).pipe(Effect.mapError(mapTeamsDbErr)),

    getPublicTeamBySlug: (slug) =>
      Effect.gen(function* () {
        const norm = slug.trim().toLowerCase()
        if (!norm) return null
        const rows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${teamsSql} WHERE ${q("visibility")} = 'public' AND LOWER(${q("slug")}) = ? LIMIT 1`,
          [norm]
        )
        if (!rows[0]) return null
        const team = decodeCatalogRow<TeamSqlDoc>(teamsTable, rows[0])
        if (team.status !== "active") return null
        const pRows = yield* db.query<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt FROM ${projectsSql} WHERE ${q("team_id")} = ? AND ${q("visibility")} = 'public' AND (${q("archived")} IS NULL OR ${q("archived")} = ?)`,
          [team.teamId, db.dialect === "sqlite" ? 0 : false]
        )
        const desc = team.description ?? ""
        return {
          id: team.teamId,
          slug: team.slug,
          name: team.name,
          description: desc,
          publicDescription: team.publicDescription || desc,
          publicLinks: team.publicLinks ? [...team.publicLinks] : [],
          publicProjectCount: parseTeamsIntCount(pRows[0]?.["cnt"]),
          createdAtMs: team.createdMs,
          updatedAtMs: team.updatedMs
        }
      }).pipe(Effect.mapError(mapTeamsDbErr)),

    listPublicProjects: (teamSlug) =>
      Effect.gen(function* () {
        const normTeam = teamSlug?.trim().toLowerCase() || null
        const teamRows =
          normTeam !== null
            ? yield* db.query<Record<string, unknown>>(
                `SELECT * FROM ${teamsSql} WHERE ${q("visibility")} = 'public' AND ${q("status")} = 'active' AND LOWER(${q("slug")}) = ?`,
                [normTeam]
              )
            : yield* db.query<Record<string, unknown>>(
                `SELECT * FROM ${teamsSql} WHERE ${q("visibility")} = 'public' AND ${q("status")} = 'active'`,
                []
              )

        const publicTeamsById = new Map<string, TeamSqlDoc>()
        for (const r of teamRows) {
          const t = decodeCatalogRow<TeamSqlDoc>(teamsTable, r)
          publicTeamsById.set(t.teamId, t)
        }
        if (publicTeamsById.size === 0) return []

        const projRows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${projectsSql} WHERE ${q("visibility")} = 'public' AND (${q("archived")} IS NULL OR ${q("archived")} = ?)`,
          [db.dialect === "sqlite" ? 0 : false]
        )
        const matchedDocs = projRows
          .map((r) => decodeCatalogRow<ProjectSqlDoc>(publicProjectsTable, r))
          .filter((d) => d.teamId !== undefined && publicTeamsById.has(d.teamId))
        const rtMap = yield* loadRuntimePayloads(matchedDocs.map((d) => d.projectId))

        const out: Array<PublicProjectProjection> = []
        for (const doc of matchedDocs) {
          const team = publicTeamsById.get(doc.teamId!)!
          const record = hydrateProjectRecord(doc, rtMap.get(doc.projectId) ?? null)
          out.push(buildPublicProjectProjection(record, team))
        }
        out.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name))
        return out
      }).pipe(Effect.mapError(mapTeamsDbErr)),

    getPublicProjectBySlug: (teamSlug, projectSlug) =>
      Effect.gen(function* () {
        const normTeam = teamSlug.trim().toLowerCase()
        const normProject = projectSlug.trim().toLowerCase()
        if (!normTeam || !normProject) return null

        const teamRows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${teamsSql} WHERE ${q("visibility")} = 'public' AND ${q("status")} = 'active' AND LOWER(${q("slug")}) = ? LIMIT 1`,
          [normTeam]
        )
        if (!teamRows[0]) return null
        const team = decodeCatalogRow<TeamSqlDoc>(teamsTable, teamRows[0])

        const projRows = yield* db.query<Record<string, unknown>>(
          `SELECT * FROM ${projectsSql} WHERE ${q("team_id")} = ? AND LOWER(${q("slug")}) = ? LIMIT 1`,
          [team.teamId, normProject]
        )
        if (!projRows[0]) return null
        const doc = decodeCatalogRow<ProjectSqlDoc>(publicProjectsTable, projRows[0])
        if (doc.archived || doc.visibility !== "public") return null

        const rtMap = yield* loadRuntimePayloads([doc.projectId])
        const record = hydrateProjectRecord(doc, rtMap.get(doc.projectId) ?? null)
        return buildPublicProjectProjection(record, team)
      }).pipe(Effect.mapError(mapTeamsDbErr))
  }
}
