import { Query } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  buildPublicProjectGraph,
  CANONICAL_PUBLIC_PROJECTS,
  CANONICAL_PUBLIC_TEAM_OPENAGENTS,
  PublicProjectDetailPayload,
  PublicProjectGraphPayload,
  PublicTeamDetailPayload
} from "@openagentsinc/shared/public-projects.ts"

export const PublicProjectsTag = Query.Tag("openagents/PublicProjects")

export const PublicProjectQueryError = Schema.TaggedStruct("PublicProjectQueryError", {
  status: Schema.Number,
  message: Schema.String
})
export type PublicProjectQueryError = typeof PublicProjectQueryError.Type

const toQueryError = (err: unknown, fallbackStatus = 500): PublicProjectQueryError => {
  if (
    typeof err === "object" &&
    err !== null &&
    "_tag" in err &&
    (err as { _tag?: unknown })._tag === "PublicProjectQueryError"
  ) {
    return err as PublicProjectQueryError
  }
  return {
    _tag: "PublicProjectQueryError",
    status: fallbackStatus,
    message: err instanceof Error ? err.message : String(err)
  }
}

const fetchJsonRaw = (url: string): Effect.Effect<unknown, PublicProjectQueryError> =>
  Effect.tryPromise({
    try: async (): Promise<unknown> => {
      const res = await fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store"
      })
      if (!res.ok) {
        let msg = `Request failed (${res.status})`
        try {
          const json = (await res.json()) as { readonly error?: unknown }
          if (typeof json.error === "string" && json.error.trim().length > 0) {
            msg = json.error.trim()
          }
        } catch {
          // ignore JSON parse errors
        }
        throw { _tag: "PublicProjectQueryError", status: res.status, message: msg }
      }
      return (await res.json()) as unknown
    },
    catch: (err) => toQueryError(err)
  })

const decodeGraph = Schema.decodeUnknownSync(PublicProjectGraphPayload)
const decodeTeam = Schema.decodeUnknownSync(PublicTeamDetailPayload)
const decodeProject = Schema.decodeUnknownSync(PublicProjectDetailPayload)

export class PublicGraphQuery extends Query.Service<PublicGraphQuery>()(
  "openagents/PublicGraphQuery",
  {
    args: {
      teamSlug: Schema.optional(Schema.String),
      focusProjectSlug: Schema.optional(Schema.String)
    },
    success: PublicProjectGraphPayload,
    error: PublicProjectQueryError,
    tags: [PublicProjectsTag],
    staleTime: "30 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamSlug, focusProjectSlug }) => {
    const params = new URLSearchParams()
    if (teamSlug && teamSlug.trim().length > 0) params.set("team", teamSlug.trim())
    if (focusProjectSlug && focusProjectSlug.trim().length > 0) {
      params.set("focus", focusProjectSlug.trim())
    }
    const qs = params.toString()
    return fetchJsonRaw(`/api/public/graph${qs ? `?${qs}` : ""}`).pipe(
      Effect.flatMap((raw) =>
        Effect.try({
          try: () => decodeGraph(raw),
          catch: (err) => toQueryError(err)
        })
      )
    )
  })

  static readonly layerSsr = this.toLayer(({ focusProjectSlug }) =>
    Effect.succeed(
      buildPublicProjectGraph({
        teams: [CANONICAL_PUBLIC_TEAM_OPENAGENTS],
        projects: CANONICAL_PUBLIC_PROJECTS,
        focusProjectSlug,
        syncedAtMs: CANONICAL_PUBLIC_TEAM_OPENAGENTS.updatedAtMs
      })
    )
  )
}

export class PublicTeamQuery extends Query.Service<PublicTeamQuery>()(
  "openagents/PublicTeamQuery",
  {
    args: {
      teamSlug: Schema.String
    },
    success: PublicTeamDetailPayload,
    error: PublicProjectQueryError,
    tags: [PublicProjectsTag],
    staleTime: "30 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamSlug }) =>
    fetchJsonRaw(`/api/public/teams/${encodeURIComponent(teamSlug.trim())}`).pipe(
      Effect.flatMap((raw) =>
        Effect.try({
          try: () => decodeTeam(raw),
          catch: (err) => toQueryError(err)
        })
      )
    )
  )

  static readonly layerSsr = this.toLayer(({ teamSlug }) => {
    if (teamSlug.trim().toLowerCase() !== CANONICAL_PUBLIC_TEAM_OPENAGENTS.slug) {
      return Effect.fail({
        _tag: "PublicProjectQueryError" as const,
        status: 404,
        message: "Public team not found."
      })
    }
    const graph = buildPublicProjectGraph({
      teams: [CANONICAL_PUBLIC_TEAM_OPENAGENTS],
      projects: CANONICAL_PUBLIC_PROJECTS,
      syncedAtMs: CANONICAL_PUBLIC_TEAM_OPENAGENTS.updatedAtMs
    })
    return Effect.succeed({
      team: CANONICAL_PUBLIC_TEAM_OPENAGENTS,
      projects: [...CANONICAL_PUBLIC_PROJECTS],
      graph,
      syncedAtMs: CANONICAL_PUBLIC_TEAM_OPENAGENTS.updatedAtMs
    })
  })
}

export class PublicProjectQuery extends Query.Service<PublicProjectQuery>()(
  "openagents/PublicProjectQuery",
  {
    args: {
      teamSlug: Schema.String,
      projectSlug: Schema.String
    },
    success: PublicProjectDetailPayload,
    error: PublicProjectQueryError,
    tags: [PublicProjectsTag],
    staleTime: "30 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamSlug, projectSlug }) =>
    fetchJsonRaw(
      `/api/public/teams/${encodeURIComponent(teamSlug.trim())}/projects/${encodeURIComponent(projectSlug.trim())}`
    ).pipe(
      Effect.flatMap((raw) =>
        Effect.try({
          try: () => decodeProject(raw),
          catch: (err) => toQueryError(err)
        })
      )
    )
  )

  static readonly layerSsr = this.toLayer(({ teamSlug, projectSlug }) => {
    const normTeam = teamSlug.trim().toLowerCase()
    const normProj = projectSlug.trim().toLowerCase()
    const proj = CANONICAL_PUBLIC_PROJECTS.find(
      (p) => p.teamSlug === normTeam && p.slug === normProj
    )
    if (!proj) {
      return Effect.fail({
        _tag: "PublicProjectQueryError" as const,
        status: 404,
        message: "Public project not found."
      })
    }
    const graph = buildPublicProjectGraph({
      teams: [CANONICAL_PUBLIC_TEAM_OPENAGENTS],
      projects: CANONICAL_PUBLIC_PROJECTS,
      focusProjectSlug: proj.slug,
      syncedAtMs: proj.updatedAtMs
    })
    return Effect.succeed({
      team: CANONICAL_PUBLIC_TEAM_OPENAGENTS,
      project: proj,
      parentProject: proj.parentProjectSlug
        ? CANONICAL_PUBLIC_PROJECTS.find((p) => p.slug === proj.parentProjectSlug) ?? null
        : null,
      childProjects: CANONICAL_PUBLIC_PROJECTS.filter((p) => p.parentProjectSlug === proj.slug),
      milestones: [...proj.milestones],
      issues: [],
      commits: [],
      buildRuns: [],
      telemetry: [],
      planMarkdown: proj.publicSummary,
      graph,
      githubLiveSynced: false,
      syncedAtMs: proj.updatedAtMs
    })
  })
}

export const PublicProjectQueriesBrowser = Layer.mergeAll(
  PublicGraphQuery.layerBrowser,
  PublicTeamQuery.layerBrowser,
  PublicProjectQuery.layerBrowser
)

export const PublicProjectQueriesSsr = Layer.mergeAll(
  PublicGraphQuery.layerSsr,
  PublicTeamQuery.layerSsr,
  PublicProjectQuery.layerSsr
)
