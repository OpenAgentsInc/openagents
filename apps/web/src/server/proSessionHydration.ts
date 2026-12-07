// Firm reason: 1 (Effect v4 SessionStart cross-repo memory, project/team RAG, and Interaction resume-queue hydration for CLI & Desktop agents, #14383).
import path from "node:path"
import { Effect } from "effect"
import type {
  InteractionResumeQueueResponse,
  LocalSessionHarness
} from "@openagentsinc/shared/interactions.ts"
import type { MemoryFactRecord } from "@openagentsinc/shared/memory-ledger.ts"
import type { ContextSelectResponse } from "@openagentsinc/shared/pro-context.ts"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import type { InteractionServiceApi } from "./InteractionService.ts"
import type { ProContextServiceApi } from "./ProContextService.ts"
import type { TeamProjectStoreApi } from "./TeamProjectStore.ts"

export interface SessionStartHydrationDeps {
  readonly proContext: ProContextServiceApi
  readonly teamProjects: TeamProjectStoreApi
  readonly interactions: InteractionServiceApi
}

export interface SessionStartHydrationInput {
  readonly accountId: string
  readonly cwd?: string | undefined
  readonly repo?: string | undefined
  readonly projectId?: string | undefined
  readonly query?: string | undefined
  readonly harness?: LocalSessionHarness | undefined
  readonly localSessionId?: string | undefined
}

export interface SessionStartHydrationResult {
  readonly matchedProject: {
    readonly id: string
    readonly name: string
    readonly slug: string
    readonly teamId: string | null
    readonly githubRepo: string
  } | null
  readonly userFacts: ReadonlyArray<MemoryFactRecord>
  readonly projectFacts: ReadonlyArray<MemoryFactRecord>
  readonly teamFacts: ReadonlyArray<MemoryFactRecord>
  readonly contextBundle: ContextSelectResponse | null
  readonly resumeQueue: InteractionResumeQueueResponse
  readonly renderedContextMarkdown: string
}

const normalizeRepoSlug = (raw: string): string =>
  raw
    .trim()
    .replace(/^git@[^:]+:/i, "")
    .replace(/^https?:\/\/[^/]+\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase()

const matchProjectForSession = (
  projects: ReadonlyArray<ProjectRecord>,
  input: {
    readonly projectId?: string | undefined
    readonly repo?: string | undefined
    readonly cwd?: string | undefined
  }
): ProjectRecord | null => {
  const explicitId = (input.projectId ?? "").trim()
  if (explicitId) {
    const exact = projects.find(
      (p) => p.id === explicitId || p.slug.toLowerCase() === explicitId.toLowerCase()
    )
    if (exact) return exact
  }

  const repoNorm = input.repo ? normalizeRepoSlug(input.repo) : ""
  if (repoNorm) {
    const byRepo = projects.find((p) => {
      if (normalizeRepoSlug(p.githubRepo) === repoNorm) return true
      return p.repos.some((r) => normalizeRepoSlug(r.slug) === repoNorm)
    })
    if (byRepo) return byRepo
  }

  const cwdClean = (input.cwd ?? "").trim()
  if (cwdClean) {
    const base = path.basename(cwdClean).toLowerCase()
    if (base && base !== "/" && base !== ".") {
      const byBase = projects.find((p) => {
        if (p.slug.toLowerCase() === base) return true
        if (p.name.toLowerCase() === base) return true
        const ghParts = normalizeRepoSlug(p.githubRepo).split("/")
        if (ghParts[ghParts.length - 1] === base) return true
        return p.repos.some((r) => {
          const slugParts = normalizeRepoSlug(r.slug).split("/")
          return slugParts[slugParts.length - 1] === base || r.dir?.toLowerCase() === base
        })
      })
      if (byBase) return byBase
    }
  }

  return null
}

const renderMarkdown = (input: {
  readonly matchedProject: SessionStartHydrationResult["matchedProject"]
  readonly userFacts: ReadonlyArray<MemoryFactRecord>
  readonly projectFacts: ReadonlyArray<MemoryFactRecord>
  readonly teamFacts: ReadonlyArray<MemoryFactRecord>
  readonly contextBundle: ContextSelectResponse | null
  readonly resumeQueue: InteractionResumeQueueResponse
}): string => {
  const lines: Array<string> = ["## OpenAgents Pro Session Context"]

  if (input.matchedProject) {
    lines.push(
      `Project: **${input.matchedProject.name}** (\`${input.matchedProject.id}\`${
        input.matchedProject.teamId ? `, team \`${input.matchedProject.teamId}\`` : ""
      })`
    )
  }

  if (input.userFacts.length > 0) {
    lines.push("\n### Personal Standing Rules (`scope: user`)")
    for (const f of input.userFacts.slice(0, 20)) {
      lines.push(`- **${f.key}**: ${f.text}`)
    }
  }

  if (input.teamFacts.length > 0) {
    lines.push("\n### Team Shared Memory (`scope: team`)")
    for (const f of input.teamFacts.slice(0, 15)) {
      lines.push(`- **${f.key}**: ${f.text}`)
    }
  }

  if (input.projectFacts.length > 0) {
    lines.push("\n### Project Memory (`scope: project`)")
    for (const f of input.projectFacts.slice(0, 15)) {
      lines.push(`- **${f.key}**: ${f.text}`)
    }
  }

  if (input.contextBundle && input.contextBundle.selected.length > 0) {
    lines.push("\n### Relevant Context Chunks")
    for (const item of input.contextBundle.selected.slice(0, 6)) {
      lines.push(
        `- [${item.chunk.scope}/${item.chunk.sourceKind}] **${item.chunk.title}**: ${item.chunk.text.slice(0, 240)}`
      )
    }
    const contradictions = input.contextBundle.evidenceGraph.edges.filter(
      (e) => e.relation === "contradicts"
    )
    if (contradictions.length > 0) {
      lines.push(
        `- *Evidence Warning*: ${contradictions.length} cross-scope memory contradiction(s) detected; verify latest authoritative guidance.`
      )
    }
  }

  if (input.resumeQueue.items.length > 0) {
    lines.push("\n### Pending Answered `[ASK]` Decisions")
    for (const item of input.resumeQueue.items.slice(0, 8)) {
      lines.push(
        `- \`${item.interaction.interactionId}\` (${item.deliveryMode}, from **${item.respondentLabel}**): ${item.appliedConstraintRule}`
      )
    }
  }

  return lines.join("\n")
}

export const buildSessionStartHydration = (
  deps: SessionStartHydrationDeps,
  input: SessionStartHydrationInput
) =>
  Effect.gen(function*() {
    const { proContext, teamProjects, interactions } = deps

    const userMemory = yield* proContext
      .listScopedMemory(input.accountId, "user", input.accountId)
      .pipe(
        Effect.orElseSucceed(() => ({
          scope: "user" as const,
          scopeId: input.accountId,
          facts: [],
          conflicts: [],
          memoryStores: []
        }))
      )

    const [personalProjects, teamsRes] = yield* Effect.all([
      teamProjects
        .listProjects(input.accountId, { includeArchived: false })
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectRecord>)),
      teamProjects
        .listTeams(input.accountId)
        .pipe(Effect.orElseSucceed(() => ({ teams: [], pendingInvitations: [] })))
    ])
    const teamProjectBatches = yield* Effect.all(
      teamsRes.teams.map((t) =>
        teamProjects
          .listProjects(input.accountId, { teamId: t.id, includeArchived: false })
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProjectRecord>))
      )
    )
    const projMap = new Map<string, ProjectRecord>()
    for (const p of personalProjects) projMap.set(p.id, p)
    for (const batch of teamProjectBatches) {
      for (const p of batch) projMap.set(p.id, p)
    }
    const projects = [...projMap.values()]

    const matched = matchProjectForSession(projects, {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.repo ? { repo: input.repo } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {})
    })

    const projectFacts = matched
      ? yield* proContext
          .listScopedMemory(input.accountId, "project", matched.id)
          .pipe(
            Effect.map((r) => r.facts),
            Effect.orElseSucceed(() => [] as ReadonlyArray<MemoryFactRecord>)
          )
      : ([] as ReadonlyArray<MemoryFactRecord>)

    const teamFacts =
      matched?.teamId
        ? yield* proContext
            .listScopedMemory(input.accountId, "team", matched.teamId)
            .pipe(
              Effect.map((r) => r.facts),
              Effect.orElseSucceed(() => [] as ReadonlyArray<MemoryFactRecord>)
            )
        : ([] as ReadonlyArray<MemoryFactRecord>)

    const contextQuery = (input.query ?? "").trim() || matched?.name || ""
    const contextBundle =
      matched && contextQuery.length > 0
        ? yield* proContext
            .selectProjectContext(input.accountId, matched.id, {
              query: contextQuery,
              scopes: ["user", "project", "team"],
              maxTokens: 2000,
              maxChunks: 8
            })
            .pipe(Effect.orElseSucceed(() => null))
        : null

    const resumeQueue = yield* interactions
      .listResumeQueue(input.accountId, {
        ...(input.harness ? { harness: input.harness } : {}),
        ...(input.localSessionId ? { localSessionId: input.localSessionId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        includeConfirm: true,
        limit: 20
      })
      .pipe(
        Effect.orElseSucceed(() => ({
          items: [],
          autoInjectCount: 0,
          confirmReadyCount: 0
        }))
      )

    const matchedProjectSummary = matched
      ? {
          id: matched.id,
          name: matched.name,
          slug: matched.slug,
          teamId: matched.teamId,
          githubRepo: matched.githubRepo
        }
      : null

    const renderedContextMarkdown = renderMarkdown({
      matchedProject: matchedProjectSummary,
      userFacts: userMemory.facts,
      projectFacts,
      teamFacts,
      contextBundle,
      resumeQueue
    })

    return {
      matchedProject: matchedProjectSummary,
      userFacts: userMemory.facts,
      projectFacts,
      teamFacts,
      contextBundle,
      resumeQueue,
      renderedContextMarkdown
    } satisfies SessionStartHydrationResult
  })
