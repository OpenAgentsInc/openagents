import { Context, Data, Effect, Layer } from "effect"
import {
  buildPublicProjectGraph,
  CANONICAL_ERGO_PROJECT_SLUG,
  CANONICAL_PUBLIC_PROJECTS,
  CANONICAL_PUBLIC_TEAM_OPENAGENTS,
  CANONICAL_ZEALOT_PROJECT_SLUG,
  ERGO_TELEMETRY_STATS,
  resolveCanonicalProjectSlug,
  ZEALOT_DEFAULT_COMMITS,
  ZEALOT_DEFAULT_ISSUES,
  ZEALOT_PLAN_MARKDOWN,
  ZEALOT_TELEMETRY_STATS,
  type PublicProjectBuildRun,
  type PublicProjectCommit,
  type PublicProjectDetailPayload,
  type PublicProjectGraphPayload,
  type PublicProjectIssue,
  type PublicProjectSummary,
  type PublicProjectTelemetryStat,
  type PublicTeamDetailPayload,
  type PublicTeamProfile
} from "@openagentsinc/shared/public-projects.ts"
import {
  CANONICAL_ZEALOT_TRAINING_RUN,
  mergeLiveZealotGcsMetrics,
  type ZealotTrainingRunSnapshot
} from "@openagentsinc/shared/zealot-training-run.ts"
import type { PublicProjectMilestone } from "@openagentsinc/shared/teams-projects.ts"
import { serverFetchCompat } from "./http/effectHttp.ts"
import {
  type PublicProjectProjection,
  type PublicTeamProjection,
  TeamProjectStore
} from "./TeamProjectStore.ts"

export class PublicProjectError extends Data.TaggedError("PublicProjectError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 500) {
    super({ message, status })
  }
}

export interface PublicProjectServiceApi {
  readonly getGraph: (opts?: {
    readonly teamSlug?: string | undefined
    readonly focusProjectSlug?: string | undefined
  }) => Effect.Effect<PublicProjectGraphPayload, PublicProjectError>
  readonly getTeam: (
    teamSlug: string
  ) => Effect.Effect<PublicTeamDetailPayload | null, PublicProjectError>
  readonly getProject: (
    teamSlug: string,
    projectSlug: string
  ) => Effect.Effect<PublicProjectDetailPayload | null, PublicProjectError>
}

interface GitHubSyncSnapshot {
  readonly issues: ReadonlyArray<PublicProjectIssue>
  readonly commits: ReadonlyArray<PublicProjectCommit>
  readonly liveSynced: boolean
  readonly fetchedAtMs: number
}

const GITHUB_SYNC_TTL_MS = 60_000
const GITHUB_FETCH_TIMEOUT_MS = 4_000
const ZEALOT_GCS_TTL_MS = 30_000
const ZEALOT_GCS_BUCKET = "openagentsgemini-psionic-ergo-us"

const isZealotGcsLiveEnabled = (): boolean => {
  if (process.env["OA_ZEALOT_GCS_LIVE"] === "0") return false
  if (process.env["OA_ZEALOT_GCS_LIVE"] === "1") return true
  if (process.env["NODE_ENV"] === "test" || process.env["VITEST"] === "true") return false
  return true
}

let cachedGcpToken: { readonly token: string; readonly expiresAtMs: number } | null = null

const fetchMetadataBearerToken = async (): Promise<string | null> => {
  const now = Date.now()
  if (cachedGcpToken && now < cachedGcpToken.expiresAtMs - 60_000) {
    return cachedGcpToken.token
  }
  const envToken = (process.env["OA_ZEALOT_GCS_BEARER_TOKEN"] ?? "").trim()
  if (envToken.length > 0) return envToken
  try {
    const res = await serverFetchCompat(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      {
        method: "GET",
        headers: { "Metadata-Flavor": "Google" },
        timeoutMs: 1_500
      }
    )
    if (!res.ok) return null
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown }
    if (typeof body.access_token !== "string" || body.access_token.length === 0) return null
    const expiresSec = typeof body.expires_in === "number" ? body.expires_in : 300
    cachedGcpToken = {
      token: body.access_token,
      expiresAtMs: now + expiresSec * 1000
    }
    return body.access_token
  } catch {
    return null
  }
}

const fetchGcsObjectText = async (objectPath: string, token: string): Promise<string | null> => {
  try {
    const url = `https://storage.googleapis.com/storage/v1/b/${ZEALOT_GCS_BUCKET}/o/${encodeURIComponent(objectPath)}?alt=media`
    const res = await serverFetchCompat(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      timeoutMs: 3_500
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  }
}

const fetchLiveZealotTrainingSnapshot = async (): Promise<ZealotTrainingRunSnapshot> => {
  if (!isZealotGcsLiveEnabled()) {
    return { ...CANONICAL_ZEALOT_TRAINING_RUN, liveGcsSynced: false }
  }
  const token = await fetchMetadataBearerToken()
  if (!token) {
    return { ...CANONICAL_ZEALOT_TRAINING_RUN, liveGcsSynced: false }
  }
  const [stage2Metrics, stage2LatestTagRaw, frozenShaSums] = await Promise.all([
    fetchGcsObjectText("zealot-v1/stage2/metrics.jsonl", token),
    fetchGcsObjectText("zealot-v1/stage2/latest-step.txt", token),
    fetchGcsObjectText("zealot-v1/zealot-base-96m-v1/SHA256SUMS.txt", token)
  ])
  if (!stage2Metrics && !stage2LatestTagRaw && !frozenShaSums) {
    return { ...CANONICAL_ZEALOT_TRAINING_RUN, liveGcsSynced: false }
  }
  const latestTag = (stage2LatestTagRaw ?? "").trim()
  const latestManifest =
    latestTag.length > 0
      ? await fetchGcsObjectText(`zealot-v1/stage2/${latestTag}/manifest.json`, token)
      : null
  return mergeLiveZealotGcsMetrics({
    stage2MetricsJsonl: stage2Metrics,
    stage2LatestTag: latestTag,
    stage2LatestManifestJson: latestManifest,
    frozenSha256Sums: frozenShaSums,
    fetchedAtIso: new Date().toISOString()
  })
}

const isGitHubLiveSyncEnabled = (): boolean => {
  if (process.env["OA_PUBLIC_GITHUB_LIVE"] === "0") return false
  if (process.env["OA_PUBLIC_GITHUB_LIVE"] === "1") return true
  if (process.env["NODE_ENV"] === "test" || process.env["VITEST"] === "true") return false
  return true
}

const githubHeaders = (): Record<string, string> => {
  const token = (process.env["GITHUB_TOKEN"] ?? process.env["GH_TOKEN"] ?? "").trim()
  return {
    accept: "application/vnd.github+json",
    "user-agent": "OpenAgents-PublicProjects/1.0",
    ...(token.length > 0 ? { authorization: `Bearer ${token}` } : {})
  }
}

const fetchJsonWithTimeout = async <T>(url: string): Promise<T | null> => {
  try {
    const res = await serverFetchCompat(url, {
      method: "GET",
      headers: githubHeaders(),
      timeoutMs: GITHUB_FETCH_TIMEOUT_MS
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

interface RawGitHubIssue {
  readonly number?: unknown
  readonly title?: unknown
  readonly state?: unknown
  readonly html_url?: unknown
  readonly updated_at?: unknown
  readonly labels?: ReadonlyArray<{ readonly name?: unknown }>
}

interface RawGitHubCommit {
  readonly sha?: unknown
  readonly html_url?: unknown
  readonly commit?: {
    readonly message?: unknown
    readonly author?: {
      readonly name?: unknown
      readonly date?: unknown
    }
  }
}

const extractIssueNumberFromText = (text: string): number | null => {
  const match = text.match(/#(\d{2,7})\b/)
  if (!match || !match[1]) return null
  const num = Number.parseInt(match[1], 10)
  return Number.isFinite(num) ? num : null
}

const findMilestoneKeyForIssue = (
  milestones: ReadonlyArray<PublicProjectMilestone>,
  issueNumber: number
): string | null => {
  const found = milestones.find((m) => m.issueNumber === issueNumber)
  return found?.key ?? null
}

const fetchLiveGitHubProjectData = async (
  project: PublicProjectSummary,
  fallbackIssues: ReadonlyArray<PublicProjectIssue>,
  fallbackCommits: ReadonlyArray<PublicProjectCommit>
): Promise<GitHubSyncSnapshot> => {
  const now = Date.now()
  if (!isGitHubLiveSyncEnabled() || !project.githubRepo.includes("/")) {
    return {
      issues: [...fallbackIssues],
      commits: [...fallbackCommits],
      liveSynced: false,
      fetchedAtMs: now
    }
  }

  const primaryRepo = project.githubRepo.trim()
  const trackingIssueNumber = project.issueQuery?.trackingIssueNumber
  const primaryIssueNumbers = project.issueQuery?.issueNumbers ?? []
  const crossRepoIssues = project.issueQuery?.crossRepoIssues ?? []

  interface IssueTarget {
    readonly repo: string
    readonly number: number
    readonly milestoneKeyOverride: string | null
    readonly isUmbrella: boolean
  }

  const targets: Array<IssueTarget> = [
    ...primaryIssueNumbers.slice(0, 10).map((num) => ({
      repo: primaryRepo,
      number: num,
      milestoneKeyOverride: findMilestoneKeyForIssue(project.milestones, num),
      isUmbrella: trackingIssueNumber === num
    })),
    ...crossRepoIssues.slice(0, 8).map((ci) => ({
      repo: ci.repo.trim(),
      number: ci.number,
      milestoneKeyOverride: ci.milestoneKey ?? null,
      isUmbrella: false
    }))
  ]

  const issueResults = await Promise.all(
    targets.map((target) =>
      fetchJsonWithTimeout<RawGitHubIssue>(
        `https://api.github.com/repos/${target.repo}/issues/${target.number}`
      ).then((raw) => ({ target, raw }))
    )
  )

  const liveIssues: Array<PublicProjectIssue> = []
  for (const { target, raw } of issueResults) {
    if (!raw || typeof raw.number !== "number" || typeof raw.title !== "string") continue
    const state = raw.state === "closed" ? "closed" : "open"
    const labels = Array.isArray(raw.labels)
      ? raw.labels
          .map((l) => (typeof l?.name === "string" ? l.name : ""))
          .filter((l) => l.length > 0)
      : []
    liveIssues.push({
      repo: target.repo,
      number: raw.number,
      title: raw.title,
      state,
      url:
        typeof raw.html_url === "string"
          ? raw.html_url
          : `https://github.com/${target.repo}/issues/${raw.number}`,
      labels,
      updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : new Date(now).toISOString(),
      milestoneKey: target.milestoneKeyOverride,
      ...(target.isUmbrella ? { isUmbrella: true } : {})
    })
  }

  const cleanPaths = project.trackedPaths
    .map((p) => p.replace(/\*+.*$/, "").replace(/\/+$/, "").trim())
    .filter((p) => p.length > 0)
  const pathQueries = cleanPaths.length > 0 ? Array.from(new Set(cleanPaths)).slice(0, 3) : [""]
  const companionRepos = (project.companionRepos ?? [])
    .map((r) => r.trim())
    .filter((r) => r.includes("/") && r.toLowerCase() !== primaryRepo.toLowerCase())
    .slice(0, 2)

  const commitQueries: Array<{ readonly repo: string; readonly pathPrefix: string }> = [
    ...pathQueries.map((pathPrefix) => ({ repo: primaryRepo, pathPrefix })),
    ...companionRepos.map((repo) => ({ repo, pathPrefix: "" }))
  ]

  const commitBatches = await Promise.all(
    commitQueries.map(({ pathPrefix, repo }) => {
      const qs =
        pathPrefix.length > 0
          ? `path=${encodeURIComponent(pathPrefix)}&per_page=6`
          : "per_page=6"
      return fetchJsonWithTimeout<ReadonlyArray<RawGitHubCommit>>(
        `https://api.github.com/repos/${repo}/commits?${qs}`
      ).then((rows) => ({ repo, pathPrefix, rows: Array.isArray(rows) ? rows : [] }))
    })
  )

  const commitByKey = new Map<string, PublicProjectCommit>()
  for (const batch of commitBatches) {
    for (const raw of batch.rows) {
      if (!raw || typeof raw.sha !== "string" || raw.sha.length < 7) continue
      const message = typeof raw.commit?.message === "string" ? raw.commit.message : ""
      const headline = (message.split("\n")[0] ?? "").trim()
      if (headline.length === 0) continue
      const key = `${batch.repo}:${raw.sha}`
      const existing = commitByKey.get(key)
      if (existing) {
        if (batch.pathPrefix.length > 0 && !existing.paths.includes(batch.pathPrefix)) {
          commitByKey.set(key, {
            ...existing,
            paths: [...existing.paths, batch.pathPrefix]
          })
        }
        continue
      }
      commitByKey.set(key, {
        repo: batch.repo,
        sha: raw.sha,
        shortSha: raw.sha.slice(0, 10),
        headline,
        author:
          typeof raw.commit?.author?.name === "string" && raw.commit.author.name.trim().length > 0
            ? raw.commit.author.name.trim()
            : "OpenAgents",
        date:
          typeof raw.commit?.author?.date === "string"
            ? raw.commit.author.date
            : new Date(now).toISOString(),
        url:
          typeof raw.html_url === "string"
            ? raw.html_url
            : `https://github.com/${batch.repo}/commit/${raw.sha}`,
        paths: batch.pathPrefix.length > 0 ? [batch.pathPrefix] : [],
        issueNumber: extractIssueNumberFromText(message)
      })
    }
  }

  const sortedLiveCommits = Array.from(commitByKey.values())
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, 12)

  const didSync = liveIssues.length > 0 || sortedLiveCommits.length > 0
  return {
    issues: liveIssues.length > 0 ? liveIssues : [...fallbackIssues],
    commits: sortedLiveCommits.length > 0 ? sortedLiveCommits : [...fallbackCommits],
    liveSynced: didSync,
    fetchedAtMs: now
  }
}

const mapStoreTeamToProfile = (
  team: PublicTeamProjection,
  canonical?: PublicTeamProfile
): PublicTeamProfile => ({
  id: team.id,
  slug: team.slug,
  name: team.name,
  description: team.description || canonical?.description || "",
  publicDescription: team.publicDescription || team.description || canonical?.publicDescription || "",
  ownerDisplayName: canonical?.ownerDisplayName ?? "OpenAgents",
  publicLinks:
    team.publicLinks.length > 0
      ? [...team.publicLinks]
      : canonical
        ? [...canonical.publicLinks]
        : [],
  publicProjectCount: Math.max(team.publicProjectCount, canonical?.publicProjectCount ?? 0),
  visibility: "public",
  createdAtMs: team.createdAtMs,
  updatedAtMs: Math.max(team.updatedAtMs, canonical?.updatedAtMs ?? 0)
})

const mapStoreProjectToSummary = (
  proj: PublicProjectProjection,
  allProjects: ReadonlyArray<PublicProjectProjection>,
  canonical?: PublicProjectSummary
): PublicProjectSummary => {
  const storeIsNewer = canonical === undefined || proj.updatedAtMs >= canonical.updatedAtMs
  const rawMilestones =
    storeIsNewer && proj.publicMilestones.length > 0
      ? [...proj.publicMilestones]
      : canonical
        ? [...canonical.milestones]
        : [...proj.publicMilestones]
  const canonicalCompletedKeys = new Set(
    (canonical?.milestones ?? []).filter((m) => m.status === "completed").map((m) => m.key)
  )
  const milestones = rawMilestones.map((m) =>
    canonicalCompletedKeys.has(m.key) && m.status !== "completed"
      ? { ...m, status: "completed" as const }
      : m
  )
  const milestonesCompleted = milestones.filter((m) => m.status === "completed").length
  const activeMilestone = milestones.find((m) => m.status === "active")
  const parentMatch = proj.parentProjectId
    ? allProjects.find((candidate) => candidate.id === proj.parentProjectId)
    : undefined
  const resolvedStatusLabel = storeIsNewer
    ? proj.statusLabel || canonical?.statusLabel
    : canonical?.statusLabel || proj.statusLabel
  const resolvedTelemetry = storeIsNewer
    ? proj.telemetry && proj.telemetry.length > 0
      ? [...proj.telemetry]
      : canonical?.telemetry
        ? [...canonical.telemetry]
        : undefined
    : canonical?.telemetry && canonical.telemetry.length > 0
      ? [...canonical.telemetry]
      : proj.telemetry && proj.telemetry.length > 0
        ? [...proj.telemetry]
        : undefined

  return {
    id: proj.id,
    teamId: proj.teamId,
    teamSlug: proj.teamSlug,
    teamName: proj.teamName,
    parentProjectId: proj.parentProjectId ?? canonical?.parentProjectId ?? null,
    parentProjectSlug: parentMatch?.slug ?? canonical?.parentProjectSlug ?? null,
    slug: proj.slug,
    name: proj.name,
    ...(proj.icon !== undefined
      ? { icon: proj.icon }
      : canonical?.icon !== undefined
        ? { icon: canonical.icon }
        : {}),
    statusLabel:
      resolvedStatusLabel ||
      (activeMilestone
        ? `Active · ${activeMilestone.title.split("·")[0]?.trim() ?? "In progress"}`
        : milestones.length > 0 && milestonesCompleted === milestones.length
          ? "Shipped"
          : "Active"),
    description: proj.description || canonical?.description || "",
    publicSummary: proj.publicSummary || proj.description || canonical?.publicSummary || "",
    goal: proj.goal || canonical?.goal || "",
    license: proj.license || canonical?.license || "Apache-2.0",
    ownerDisplayName: canonical?.ownerDisplayName ?? "OpenAgents",
    githubRepo: proj.githubRepo || canonical?.githubRepo || "",
    ...(proj.companionRepos && proj.companionRepos.length > 0
      ? { companionRepos: [...proj.companionRepos] }
      : canonical?.companionRepos
        ? { companionRepos: [...canonical.companionRepos] }
        : {}),
    ...(proj.githubMilestones && proj.githubMilestones.length > 0
      ? { githubMilestones: [...proj.githubMilestones] }
      : canonical?.githubMilestones
        ? { githubMilestones: [...canonical.githubMilestones] }
        : {}),
    ...(canonical?.blueprintPath ? { blueprintPath: canonical.blueprintPath } : {}),
    ...(canonical?.delegationPackPath ? { delegationPackPath: canonical.delegationPackPath } : {}),
    trackedPaths:
      proj.trackedPaths.length > 0
        ? [...proj.trackedPaths]
        : canonical
          ? [...canonical.trackedPaths]
          : [],
    ...(proj.issueQuery !== undefined
      ? { issueQuery: proj.issueQuery }
      : canonical?.issueQuery !== undefined
        ? { issueQuery: canonical.issueQuery }
        : {}),
    dependencies:
      proj.dependencies.length > 0
        ? [...proj.dependencies]
        : canonical
          ? [...canonical.dependencies]
          : [],
    milestones,
    milestonesCompleted,
    milestonesTotal: milestones.length,
    ...(resolvedTelemetry ? { telemetry: resolvedTelemetry } : {}),
    pinned: proj.pinned ?? canonical?.pinned ?? false,
    createdAtMs: proj.createdAtMs,
    updatedAtMs: Math.max(proj.updatedAtMs, canonical?.updatedAtMs ?? 0)
  }
}

const buildDefaultTelemetryForProject = (
  project: PublicProjectSummary,
  issues: ReadonlyArray<PublicProjectIssue>,
  commits: ReadonlyArray<PublicProjectCommit>
): ReadonlyArray<PublicProjectTelemetryStat> => {
  if (project.telemetry && project.telemetry.length > 0) {
    return project.telemetry
  }
  if (project.teamSlug === "openagents" && project.slug === CANONICAL_ZEALOT_PROJECT_SLUG) {
    return ZEALOT_TELEMETRY_STATS
  }
  if (project.teamSlug === "openagents" && project.slug === CANONICAL_ERGO_PROJECT_SLUG) {
    return ERGO_TELEMETRY_STATS
  }
  const openIssues = issues.filter((i) => i.state === "open").length
  const closedIssues = issues.filter((i) => i.state === "closed").length
  return [
    {
      label: "Milestones",
      value:
        project.milestonesTotal > 0
          ? `${project.milestonesCompleted} / ${project.milestonesTotal}`
          : "Active",
      detail: project.statusLabel,
      tone: "success"
    },
    {
      label: "Tracked paths",
      value: `${project.trackedPaths.length || 1} path${project.trackedPaths.length === 1 ? "" : "s"}`,
      detail: project.githubRepo || "Repository scoped",
      tone: "accent"
    },
    {
      label: "Issues",
      value: `${openIssues} open · ${closedIssues} closed`,
      detail: "Synced from linked repository",
      tone: openIssues > 0 ? "warning" : "neutral"
    },
    {
      label: "Recent commits",
      value: `${commits.length}`,
      detail: project.license,
      tone: "neutral"
    }
  ]
}

const buildDefaultPlanMarkdown = (project: PublicProjectSummary, storeMemoryDoc: string): string => {
  if (storeMemoryDoc.trim().length > 0) return storeMemoryDoc.trim()
  if (project.teamSlug === "openagents" && project.slug === CANONICAL_ZEALOT_PROJECT_SLUG) {
    return ZEALOT_PLAN_MARKDOWN
  }
  const lines: Array<string> = [
    `## Engineering Plan — ${project.name}`,
    "",
    project.publicSummary || project.description
  ]
  if (project.goal.trim().length > 0) {
    lines.push("", "### Goal", "", project.goal)
  }
  if (project.trackedPaths.length > 0) {
    lines.push("", "### Tracked Code Paths", "")
    for (const path of project.trackedPaths) {
      lines.push(`- \`${path}\``)
    }
  }
  return lines.join("\n")
}

export class PublicProjectService extends Context.Service<
  PublicProjectService,
  PublicProjectServiceApi
>()("openagents/PublicProjectService") {
  static readonly make = (store: {
    readonly listPublicTeams: () => Effect.Effect<
      ReadonlyArray<PublicTeamProjection>,
      PublicProjectError | { readonly _tag: string }
    >
    readonly listPublicProjects: (
      teamSlug?: string | undefined
    ) => Effect.Effect<
      ReadonlyArray<PublicProjectProjection>,
      PublicProjectError | { readonly _tag: string }
    >
  }): PublicProjectServiceApi => {
    const githubCache = new Map<string, GitHubSyncSnapshot>()
    let zealotRunCache: {
      readonly snapshot: ZealotTrainingRunSnapshot
      readonly fetchedAtMs: number
    } | null = null

    const getZealotTrainingSnapshot = (): Effect.Effect<ZealotTrainingRunSnapshot> =>
      Effect.gen(function*() {
        const now = Date.now()
        if (zealotRunCache && now - zealotRunCache.fetchedAtMs < ZEALOT_GCS_TTL_MS) {
          return zealotRunCache.snapshot
        }
        const snapshot = yield* Effect.tryPromise({
          try: () => fetchLiveZealotTrainingSnapshot(),
          catch: () => CANONICAL_ZEALOT_TRAINING_RUN
        }).pipe(Effect.catch(() => Effect.succeed(CANONICAL_ZEALOT_TRAINING_RUN)))
        zealotRunCache = { snapshot, fetchedAtMs: Date.now() }
        return snapshot
      })

    const loadMergedCatalog = () =>
      Effect.gen(function*() {
        const [storeTeams, storeProjects] = yield* Effect.all([
          store
            .listPublicTeams()
            .pipe(Effect.catch(() => Effect.succeed<ReadonlyArray<PublicTeamProjection>>([]))),
          store
            .listPublicProjects()
            .pipe(Effect.catch(() => Effect.succeed<ReadonlyArray<PublicProjectProjection>>([])))
        ])

        const teamMap = new Map<string, PublicTeamProfile>()
        teamMap.set(CANONICAL_PUBLIC_TEAM_OPENAGENTS.slug, CANONICAL_PUBLIC_TEAM_OPENAGENTS)
        for (const st of storeTeams) {
          const slug = st.slug.toLowerCase()
          const canonical =
            slug === CANONICAL_PUBLIC_TEAM_OPENAGENTS.slug
              ? CANONICAL_PUBLIC_TEAM_OPENAGENTS
              : undefined
          teamMap.set(slug, mapStoreTeamToProfile(st, canonical))
        }

        const projectMap = new Map<string, PublicProjectSummary>()
        const memoryDocByKey = new Map<string, string>()

        for (const cp of CANONICAL_PUBLIC_PROJECTS) {
          projectMap.set(`${cp.teamSlug.toLowerCase()}/${cp.slug.toLowerCase()}`, cp)
        }

        for (const sp of storeProjects) {
          const effectiveSlug = resolveCanonicalProjectSlug(sp.teamSlug, sp.slug)
          const key = `${sp.teamSlug.toLowerCase()}/${effectiveSlug}`
          const canonical = projectMap.get(key)
          const merged = mapStoreProjectToSummary(
            effectiveSlug !== sp.slug ? { ...sp, slug: effectiveSlug } : sp,
            storeProjects,
            canonical
          )
          projectMap.set(key, merged)
          if (sp.memoryDoc.trim().length > 0) {
            memoryDocByKey.set(key, sp.memoryDoc)
          }
        }

        const allProjects = Array.from(projectMap.values()).sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
          return b.updatedAtMs - a.updatedAtMs
        })

        const teams = Array.from(teamMap.values()).map((team) => ({
          ...team,
          publicProjectCount: allProjects.filter(
            (p) => p.teamSlug.toLowerCase() === team.slug.toLowerCase()
          ).length
        }))

        return { teams, projects: allProjects, memoryDocByKey }
      })

    const getGitHubSnapshot = (
      project: PublicProjectSummary
    ): Effect.Effect<GitHubSyncSnapshot> =>
      Effect.gen(function*() {
        const cacheKey = `${project.teamSlug}/${project.slug}:${project.githubRepo}`
        const cached = githubCache.get(cacheKey)
        const now = Date.now()
        if (cached && now - cached.fetchedAtMs < GITHUB_SYNC_TTL_MS) {
          return cached
        }
        const isZealot =
          project.teamSlug === "openagents" && project.slug === CANONICAL_ZEALOT_PROJECT_SLUG
        const fallbackIssues = isZealot ? ZEALOT_DEFAULT_ISSUES : []
        const fallbackCommits = isZealot ? ZEALOT_DEFAULT_COMMITS : []

        const snapshot = yield* Effect.tryPromise({
          try: () => fetchLiveGitHubProjectData(project, fallbackIssues, fallbackCommits),
          catch: () =>
            ({
              issues: [...fallbackIssues],
              commits: [...fallbackCommits],
              liveSynced: false,
              fetchedAtMs: Date.now()
            }) satisfies GitHubSyncSnapshot
        }).pipe(
          Effect.catch(() =>
            Effect.succeed<GitHubSyncSnapshot>({
              issues: [...fallbackIssues],
              commits: [...fallbackCommits],
              liveSynced: false,
              fetchedAtMs: Date.now()
            })
          )
        )
        githubCache.set(cacheKey, snapshot)
        return snapshot
      })

    return PublicProjectService.of({
      getGraph: (opts) =>
        Effect.gen(function*() {
          const { teams, projects } = yield* loadMergedCatalog()
          const normTeam = opts?.teamSlug?.trim().toLowerCase() || null
          const filteredTeams = normTeam
            ? teams.filter((t) => t.slug.toLowerCase() === normTeam)
            : teams
          const filteredProjects = normTeam
            ? projects.filter((p) => p.teamSlug.toLowerCase() === normTeam)
            : projects
          return buildPublicProjectGraph({
            teams: filteredTeams,
            projects: filteredProjects,
            focusProjectSlug: opts?.focusProjectSlug,
            syncedAtMs: Date.now()
          })
        }),

      getTeam: (teamSlug) =>
        Effect.gen(function*() {
          const norm = teamSlug.trim().toLowerCase()
          if (norm.length === 0) return null
          const { teams, projects } = yield* loadMergedCatalog()
          const team = teams.find((t) => t.slug.toLowerCase() === norm)
          if (!team) return null
          const teamProjects = projects.filter((p) => p.teamSlug.toLowerCase() === norm)
          const syncedAtMs = Date.now()
          const graph = buildPublicProjectGraph({
            teams: [team],
            projects: teamProjects,
            syncedAtMs
          })
          return {
            team,
            projects: teamProjects,
            graph,
            syncedAtMs
          }
        }),

      getProject: (teamSlug, projectSlug) =>
        Effect.gen(function*() {
          const normTeam = teamSlug.trim().toLowerCase()
          const normProject = resolveCanonicalProjectSlug(normTeam, projectSlug)
          if (normTeam.length === 0 || normProject.length === 0) return null
          const { teams, projects, memoryDocByKey } = yield* loadMergedCatalog()
          const team = teams.find((t) => t.slug.toLowerCase() === normTeam)
          if (!team) return null
          const project = projects.find(
            (p) => p.teamSlug.toLowerCase() === normTeam && p.slug.toLowerCase() === normProject
          )
          if (!project) return null

          const isZealot =
            normTeam === "openagents" && normProject === CANONICAL_ZEALOT_PROJECT_SLUG
          const [gh, zealotTraining] = yield* Effect.all([
            getGitHubSnapshot(project),
            isZealot ? getZealotTrainingSnapshot() : Effect.succeed<ZealotTrainingRunSnapshot | null>(null)
          ])

          const issueStateByRepoNum = new Map<string, "open" | "closed">()
          const closedByMilestoneKey = new Set<string>()
          for (const issue of gh.issues) {
            const repoKey = (issue.repo ?? project.githubRepo).toLowerCase()
            issueStateByRepoNum.set(`${repoKey}#${issue.number}`, issue.state)
            if (issue.state === "closed" && issue.milestoneKey) {
              closedByMilestoneKey.add(issue.milestoneKey)
            }
          }
          if (zealotTraining?.status === "trunk_frozen") {
            closedByMilestoneKey.add("m2-stage2-midtrain")
          }

          const reconciledMilestones: Array<PublicProjectMilestone> = project.milestones.map(
            (m) => {
              if (m.status === "completed") return m
              if (closedByMilestoneKey.has(m.key)) {
                return { ...m, status: "completed" }
              }
              if (m.issueNumber !== undefined) {
                const liveState = issueStateByRepoNum.get(
                  `${project.githubRepo.toLowerCase()}#${m.issueNumber}`
                )
                if (liveState === "closed") {
                  return { ...m, status: "completed" }
                }
              }
              return m
            }
          )

          const liveZealotStatusLabel =
            zealotTraining && zealotTraining.liveGcsSynced
              ? zealotTraining.status === "trunk_frozen"
                ? "M4 Ready · zealot-base-96m-v1 Frozen (115.0B / 115B tok)"
                : `M2 Active · 4K Mid-Training (${(zealotTraining.stage1TokensBillion + zealotTraining.stage2TokensBillion).toFixed(1)}B / 115B tok)`
              : null

          const reconciledProject: PublicProjectSummary = {
            ...project,
            ...(liveZealotStatusLabel ? { statusLabel: liveZealotStatusLabel } : {}),
            milestones: reconciledMilestones,
            milestonesCompleted: reconciledMilestones.filter((m) => m.status === "completed")
              .length,
            milestonesTotal: reconciledMilestones.length
          }

          const teamProjects = projects
            .map((p) => (p.id === reconciledProject.id ? reconciledProject : p))
            .filter((p) => p.teamSlug.toLowerCase() === normTeam)

          const parentProject = reconciledProject.parentProjectSlug
            ? teamProjects.find((p) => p.slug === reconciledProject.parentProjectSlug) ?? null
            : reconciledProject.parentProjectId
              ? teamProjects.find((p) => p.id === reconciledProject.parentProjectId) ?? null
              : null

          const childProjects = teamProjects.filter(
            (p) =>
              p.id !== reconciledProject.id &&
              (p.parentProjectId === reconciledProject.id ||
                p.parentProjectSlug === reconciledProject.slug)
          )

          const buildRuns: ReadonlyArray<PublicProjectBuildRun> = []
          const baseTelemetry = buildDefaultTelemetryForProject(
            reconciledProject,
            gh.issues,
            gh.commits
          )
          const telemetry: ReadonlyArray<PublicProjectTelemetryStat> =
            zealotTraining && zealotTraining.liveGcsSynced
              ? [
                  {
                    label: "Parameters / Footprint",
                    value: "94.6M · 95.2 MB",
                    detail: "GQA 12:2 SwiGLU 1280 · symmetric FeZealotQ8 (0 B KV eviction)",
                    tone: "accent"
                  },
                  {
                    label: "Pretrain + Midtrain",
                    value: `${(zealotTraining.stage1TokensBillion + zealotTraining.stage2TokensBillion).toFixed(1)}B / 115B tok`,
                    detail:
                      zealotTraining.status === "trunk_frozen"
                        ? "100B Stage-1 + 15B 4K Stage-2 completed (zealot-base-96m-v1)"
                        : "100B Stage-1 done (0.0989 BPC) + 4K Stage-2 live (~$350-$520 Spot)",
                    tone: "success"
                  },
                  {
                    label: "4K Mid-Train Loss",
                    value: `${zealotTraining.stage2LatestEmaLoss.toFixed(4)} EMA`,
                    detail: `Step ${zealotTraining.stage2CurrentStep.toLocaleString()} / ${zealotTraining.stage2TotalSteps.toLocaleString()} · RoPE 50k W=512 (${(zealotTraining.stage2TokensPerSec / 1_000_000).toFixed(2)}M tok/s)`,
                    tone: zealotTraining.status === "trunk_frozen" ? "success" : "warning"
                  },
                  {
                    label: "Target p99 Latency",
                    value: "< 2.5 ms",
                    detail: "Apple Silicon SIMD/CoreML (< 0.6 ms H100 · ECE <= 0.015)",
                    tone: "neutral"
                  }
                ]
              : baseTelemetry
          const planMarkdown = buildDefaultPlanMarkdown(
            reconciledProject,
            memoryDocByKey.get(`${normTeam}/${normProject}`) ?? ""
          )
          const syncedAtMs = Date.now()
          const graph = buildPublicProjectGraph({
            teams: [team],
            projects: teamProjects,
            focusProjectSlug: reconciledProject.slug,
            syncedAtMs
          })

          return {
            team,
            project: reconciledProject,
            parentProject,
            childProjects,
            milestones: reconciledMilestones,
            issues: [...gh.issues],
            commits: [...gh.commits],
            buildRuns: [...buildRuns],
            telemetry: [...telemetry],
            planMarkdown,
            ...(zealotTraining ? { zealotTraining } : {}),
            graph,
            githubLiveSynced: gh.liveSynced,
            syncedAtMs
          }
        })
    })
  }

  static readonly layerLive: Layer.Layer<PublicProjectService, never, TeamProjectStore> =
    Layer.effect(
      PublicProjectService,
      Effect.gen(function*() {
        const store = yield* TeamProjectStore
        return PublicProjectService.make(store)
      })
    )
}
