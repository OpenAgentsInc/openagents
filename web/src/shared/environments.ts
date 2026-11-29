import { Schema } from "effect"
import { isGitRefValid, isRepoSlugValid } from "./cloud-wire.ts"

export const EnvironmentRepo = Schema.Struct({
  slug: Schema.String,
  ref: Schema.optional(Schema.String),
  dir: Schema.optional(Schema.String)
})
export type EnvironmentRepo = typeof EnvironmentRepo.Type

export const SandboxEnvironment = Schema.Struct({
  id: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  description: Schema.String,
  image: Schema.String,
  repos: Schema.Array(EnvironmentRepo),
  setupCommand: Schema.String,
  isDefault: Schema.Boolean,
  builtIn: Schema.Boolean,
  updatedAtMs: Schema.Number
})
export type SandboxEnvironment = typeof SandboxEnvironment.Type

export const UpsertEnvironmentRequest = Schema.Struct({
  id: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  description: Schema.optional(Schema.String),
  image: Schema.optional(Schema.String),
  repos: Schema.Array(EnvironmentRepo),
  setupCommand: Schema.optional(Schema.String),
  isDefault: Schema.optional(Schema.Boolean)
})
export type UpsertEnvironmentRequest = typeof UpsertEnvironmentRequest.Type

export const DEFAULT_SANDBOX_IMAGE = "oa-sandbox:trixie-coax"
export const DEFAULT_ENV_ID = "env_openagents_default"
export const EMPTY_ENV_ID = "env_empty"

export const DEFAULT_PREBAKED_REPOS: ReadonlyArray<EnvironmentRepo> = [
  { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
  { slug: "OpenAgentsInc/openagents.com", ref: "main", dir: "openagents.com" }
]

export const isBuiltInEnvironmentId = (id: string): boolean =>
  id === DEFAULT_ENV_ID || id === EMPTY_ENV_ID

export const builtInEnvironments = (nowMs = Date.now()): ReadonlyArray<SandboxEnvironment> => [
  {
    id: DEFAULT_ENV_ID,
    name: "OpenAgents Fullstack",
    description:
      "Pre-baked Debian Trixie image with compiled Coax oa-worker, git, gh, node 22, pnpm, and both OpenAgents repos warm-cached for instant clone.",
    image: DEFAULT_SANDBOX_IMAGE,
    repos: DEFAULT_PREBAKED_REPOS.map((r) => ({ ...r })),
    setupCommand: "",
    isDefault: true,
    builtIn: true,
    updatedAtMs: nowMs
  },
  {
    id: EMPTY_ENV_ID,
    name: "Empty Workspace",
    description:
      "Clean isolated /workspace/<session> container with oa-worker, git, gh, node 22, and pnpm — no pre-cloned repos.",
    image: DEFAULT_SANDBOX_IMAGE,
    repos: [],
    setupCommand: "",
    isDefault: false,
    builtIn: true,
    updatedAtMs: nowMs
  }
]

export interface EnvironmentScopeTeam {
  readonly id: string
  readonly name: string
  readonly slug?: string | undefined
  readonly defaultEnvironmentId?: string | null | undefined
}

export interface EnvironmentScopeProject {
  readonly id: string
  readonly teamId?: string | null | undefined
  readonly name: string
  readonly defaultEnvironmentId?: string | null | undefined
  readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
}

/**
 * Normalize a team, project, or environment name/slug for case- and separator-insensitive matching.
 */
export const normalizeScopeName = (raw: string | null | undefined): string =>
  (raw ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")

/**
 * Guarantee the built-in personal environments (`OpenAgents Fullstack` and
 * `Empty Workspace`) are always present, even when custom environments exist
 * in storage before built-ins were persisted.
 */
export const ensureBuiltInEnvironments = (
  environments: ReadonlyArray<SandboxEnvironment>,
  nowMs = 0
): ReadonlyArray<SandboxEnvironment> => {
  const byId = new Map<string, SandboxEnvironment>()
  const result: Array<SandboxEnvironment> = []
  for (const env of environments) {
    const builtIn = env.builtIn || isBuiltInEnvironmentId(env.id)
    const normalized: SandboxEnvironment = builtIn
      ? (() => {
        const { teamId: _dropTeamId, ...rest } = env
        return { ...rest, builtIn: true }
      })()
      : env
    if (!byId.has(normalized.id)) {
      byId.set(normalized.id, normalized)
      result.push(normalized)
    }
  }
  const hasPersonalDefault = result.some(
    (env) => env.isDefault && !(env.teamId && env.teamId.trim().length > 0)
  )
  for (const builtin of builtInEnvironments(nowMs)) {
    if (!byId.has(builtin.id)) {
      result.push(
        builtin.id === DEFAULT_ENV_ID
          ? { ...builtin, isDefault: !hasPersonalDefault }
          : builtin
      )
    }
  }
  return result
}

/**
 * Resolve the effective owning team ID of an environment, or `null` for Personal / built-in.
 *
 * Explicit `env.teamId` is authoritative. For legacy custom environments created before
 * `teamId` was persisted by the UI, falls back to matching:
 * 1. A team whose `defaultEnvironmentId === env.id`
 * 2. A team-scoped project whose `defaultEnvironmentId === env.id`
 * 3. A team whose normalized name or slug matches the environment's name
 *
 * Built-in environments always resolve to `null` (shared personal defaults).
 */
export const effectiveEnvironmentTeamId = (
  env: SandboxEnvironment,
  teams?: ReadonlyArray<EnvironmentScopeTeam> | undefined,
  projects?: ReadonlyArray<EnvironmentScopeProject> | undefined
): string | null => {
  if (env.builtIn || isBuiltInEnvironmentId(env.id)) {
    return null
  }
  const explicit = env.teamId?.trim() ?? ""
  if (explicit.length > 0) {
    return explicit
  }
  if (teams && teams.length > 0) {
    const byDefault = teams.find((t) => t.defaultEnvironmentId === env.id)
    if (byDefault) return byDefault.id
  }
  if (projects && projects.length > 0) {
    const byProjectDefault = projects.find(
      (p) =>
        p.defaultEnvironmentId === env.id &&
        typeof p.teamId === "string" &&
        p.teamId.trim().length > 0
    )
    if (byProjectDefault?.teamId) return byProjectDefault.teamId.trim()
  }
  if (teams && teams.length > 0) {
    const envNorm = normalizeScopeName(env.name)
    if (envNorm.length > 0) {
      const byName = teams.find((t) => {
        const teamNameNorm = normalizeScopeName(t.name)
        const teamSlugNorm = normalizeScopeName(t.slug)
        return (
          (teamNameNorm.length > 0 && teamNameNorm === envNorm) ||
          (teamSlugNorm.length > 0 && teamSlugNorm === envNorm)
        )
      })
      if (byName) return byName.id
    }
  }
  return null
}

const repoSlugKey = (repos: ReadonlyArray<EnvironmentRepo> | undefined): string =>
  (repos ?? [])
    .map((r) => r.slug.trim().toLowerCase())
    .filter((s) => s.length > 0)
    .sort()
    .join("|")

/**
 * Filter environments strictly for the active workspace scope:
 * - Personal (`activeTeamId === null`): built-ins + personal custom environments only
 *   (strictly excluding team-scoped environments).
 * - Team (`activeTeamId !== null`): environments belonging to that team + built-in
 *   fallback environments (excluding other teams' and unrelated personal custom envs).
 */
export const filterEnvironmentsForContext = (opts: {
  readonly environments: ReadonlyArray<SandboxEnvironment>
  readonly activeTeamId: string | null
  readonly teams?: ReadonlyArray<EnvironmentScopeTeam> | undefined
  readonly projects?: ReadonlyArray<EnvironmentScopeProject> | undefined
  readonly includeEnvId?: string | null | undefined
}): ReadonlyArray<SandboxEnvironment> => {
  const all = ensureBuiltInEnvironments(opts.environments)
  const targetTeamId = opts.activeTeamId?.trim() || null
  const includeEnvId = opts.includeEnvId?.trim() || null

  const filtered = all.filter((env) => {
    const ownerTeamId = effectiveEnvironmentTeamId(env, opts.teams, opts.projects)
    const isBuiltIn = env.builtIn || isBuiltInEnvironmentId(env.id)
    if (targetTeamId === null) {
      return ownerTeamId === null
    }
    if (ownerTeamId === targetTeamId) return true
    if (isBuiltIn) return true
    if (includeEnvId !== null && env.id === includeEnvId) return true
    return false
  })

  if (targetTeamId === null) {
    return [...filtered].sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
      if (a.id === DEFAULT_ENV_ID) return -1
      if (b.id === DEFAULT_ENV_ID) return 1
      if (a.id === EMPTY_ENV_ID) return 1
      if (b.id === EMPTY_ENV_ID) return -1
      return b.updatedAtMs - a.updatedAtMs
    })
  }

  return [...filtered].sort((a, b) => {
    const aOwned = effectiveEnvironmentTeamId(a, opts.teams, opts.projects) === targetTeamId
    const bOwned = effectiveEnvironmentTeamId(b, opts.teams, opts.projects) === targetTeamId
    const aPinned = includeEnvId !== null && a.id === includeEnvId
    const bPinned = includeEnvId !== null && b.id === includeEnvId
    if (aPinned !== bPinned) return aPinned ? -1 : 1
    if (aOwned !== bOwned) return aOwned ? -1 : 1
    if (aOwned && bOwned) {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
      return b.updatedAtMs - a.updatedAtMs
    }
    if (a.id === DEFAULT_ENV_ID) return -1
    if (b.id === DEFAULT_ENV_ID) return 1
    if (a.id === EMPTY_ENV_ID) return 1
    if (b.id === EMPTY_ENV_ID) return -1
    return b.updatedAtMs - a.updatedAtMs
  })
}

/**
 * Resolve the active sandbox environment for the current `(team, project)` context.
 *
 * Guarantees:
 * - Switching teams or projects immediately switches the resolved environment.
 * - Out-of-scope manual overrides (`activeEnvId` from another team/project) are ignored.
 * - Personal context strictly resolves to Personal environments (defaulting to
 *   `OpenAgents Fullstack`, never a team environment).
 */
export const resolveActiveEnvironment = (opts: {
  readonly environments: ReadonlyArray<SandboxEnvironment>
  readonly activeEnvId: string | null
  readonly activeTeam: EnvironmentScopeTeam | null
  readonly activeProject: EnvironmentScopeProject | null
  readonly teams?: ReadonlyArray<EnvironmentScopeTeam> | undefined
  readonly projects?: ReadonlyArray<EnvironmentScopeProject> | undefined
}): SandboxEnvironment => {
  const all = ensureBuiltInEnvironments(opts.environments)
  const targetTeamId =
    (opts.activeProject?.teamId?.trim() || null) ?? (opts.activeTeam?.id.trim() || null)
  const pinnedEnvId =
    opts.activeProject?.defaultEnvironmentId?.trim() ||
    opts.activeTeam?.defaultEnvironmentId?.trim() ||
    null
  const scoped = filterEnvironmentsForContext({
    environments: all,
    activeTeamId: targetTeamId,
    teams: opts.teams,
    projects: opts.projects,
    includeEnvId: pinnedEnvId
  })

  // 1. Explicit user pick — only if valid in the current scope
  const cleanOverride = opts.activeEnvId?.trim() || null
  if (cleanOverride !== null) {
    const matchedOverride = scoped.find((e) => e.id === cleanOverride)
    if (matchedOverride) return matchedOverride
  }

  // 2. Active project's explicit defaultEnvironmentId
  const projectDefaultId = opts.activeProject?.defaultEnvironmentId?.trim() || null
  if (projectDefaultId !== null) {
    const projectEnv = scoped.find((e) => e.id === projectDefaultId) ??
      all.find((e) => e.id === projectDefaultId)
    if (projectEnv) {
      const ownerTeam = effectiveEnvironmentTeamId(projectEnv, opts.teams, opts.projects)
      if (targetTeamId !== null || ownerTeam === null) {
        return projectEnv
      }
    }
  }

  // 3. Active project without explicit defaultEnvironmentId: match scoped custom env by name or repos
  if (opts.activeProject !== null) {
    const customScoped = scoped.filter((e) => !e.builtIn && !isBuiltInEnvironmentId(e.id))
    const projectNorm = normalizeScopeName(opts.activeProject.name)
    if (projectNorm.length > 0) {
      const byProjectName = customScoped.find((e) => normalizeScopeName(e.name) === projectNorm)
      if (byProjectName) return byProjectName
    }
    const projectRepoKey = repoSlugKey(opts.activeProject.repos)
    if (projectRepoKey.length > 0) {
      const byProjectRepos = customScoped.find((e) => repoSlugKey(e.repos) === projectRepoKey)
      if (byProjectRepos) return byProjectRepos
    }
  }

  // 4. Active team context: team defaultEnvironmentId -> team-owned environments -> built-in default
  if (targetTeamId !== null) {
    const teamDefaultId = opts.activeTeam?.defaultEnvironmentId?.trim() || null
    if (teamDefaultId !== null) {
      const teamDefaultEnv = scoped.find((e) => e.id === teamDefaultId) ??
        all.find((e) => e.id === teamDefaultId)
      if (teamDefaultEnv) return teamDefaultEnv
    }
    const teamOwned = scoped.filter(
      (e) => effectiveEnvironmentTeamId(e, opts.teams, opts.projects) === targetTeamId
    )
    if (teamOwned.length > 0) {
      return teamOwned.find((e) => e.isDefault) ?? teamOwned[0]!
    }
    return scoped.find((e) => e.id === DEFAULT_ENV_ID) ?? scoped[0] ?? builtInEnvironments(0)[0]!
  }

  // 5. Personal context: personal default -> built-in OpenAgents Fullstack -> first scoped
  return (
    scoped.find((e) => e.isDefault) ??
    scoped.find((e) => e.id === DEFAULT_ENV_ID) ??
    scoped[0] ??
    builtInEnvironments(0)[0]!
  )
}

/**
 * Derive a safe subdirectory name under `/workspace/<session>/` from a repo slug.
 */
export const repoDirName = (repo: EnvironmentRepo): string => {
  const candidate = (repo.dir ?? "").trim()
  if (candidate.length > 0 && /^[a-zA-Z0-9._-]{1,64}$/.test(candidate) && !candidate.startsWith(".")) {
    return candidate
  }
  const slash = repo.slug.indexOf("/")
  const tail = slash >= 0 ? repo.slug.slice(slash + 1) : repo.slug
  const cleaned = tail.replace(/[^a-zA-Z0-9._-]/g, "_")
  return cleaned.length > 0 && !cleaned.startsWith(".") ? cleaned : "repo"
}

/**
 * Parse a user-typed repo spec like `OpenAgentsInc/openagents`,
 * `https://github.com/OpenAgentsInc/openagents.git`, or `owner/repo@branch`.
 */
export const parseRepoSpec = (raw: string): EnvironmentRepo | null => {
  let trimmed = raw.trim()
  if (trimmed.length === 0) return null

  // Allow pasting GitHub HTTPS or SSH URLs directly.
  trimmed = trimmed
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/^git@github\.com:/i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")

  let slug = trimmed
  let ref = "main"
  const atIdx = trimmed.indexOf("@")
  if (atIdx > 0) {
    slug = trimmed.slice(0, atIdx).trim()
    ref = trimmed.slice(atIdx + 1).trim()
  }

  if (!isRepoSlugValid(slug)) return null
  if (ref.length > 0 && !isGitRefValid(ref)) return null

  const dir = slug.slice(slug.indexOf("/") + 1)
  return {
    slug,
    ref: ref.length > 0 ? ref : "main",
    dir
  }
}

export const validateEnvironmentRepos = (
  repos: ReadonlyArray<EnvironmentRepo>
): ReadonlyArray<EnvironmentRepo> | string => {
  if (repos.length > 8) return "An environment can pre-clone at most 8 repositories."
  const seenDirs = new Set<string>()
  const normalized: Array<EnvironmentRepo> = []
  for (const r of repos) {
    const slug = r.slug.trim()
    const ref = (r.ref ?? "main").trim()
    if (!isRepoSlugValid(slug)) {
      return `Invalid GitHub repository slug: "${slug}" (expected owner/repo).`
    }
    if (!isGitRefValid(ref)) {
      return `Invalid git ref "${ref}" for ${slug}.`
    }
    const dir = repoDirName({ slug, ref, dir: r.dir })
    if (seenDirs.has(dir)) {
      return `Duplicate target directory "${dir}" in environment repos.`
    }
    seenDirs.add(dir)
    normalized.push({ slug, ref: ref || "main", dir })
  }
  return normalized
}

export const makeEnvironmentId = (): string => globalThis.crypto.randomUUID()
