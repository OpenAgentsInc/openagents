import { Query } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  buildPublicProjectGraph,
  CANONICAL_PUBLIC_PROJECTS,
  CANONICAL_PUBLIC_TEAM_OPENAGENTS,
  CANONICAL_ZEALOT_PROJECT_SLUG,
  CANONICAL_ZEALOT_TRAINING_RUN,
  PublicProjectDetailPayload,
  PublicProjectGraphPayload,
  PublicTeamDetailPayload,
  resolveCanonicalProjectSlug,
  ZEALOT_DEFAULT_COMMITS,
  ZEALOT_DEFAULT_ISSUES,
  ZEALOT_PLAN_MARKDOWN,
  ZEALOT_TELEMETRY_STATS
} from "@openagentsinc/shared/public-projects.ts"
import { decodeResponseJson, readHttpErrorDetail } from "../services/fetchSchemaJson.ts"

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

const fetchPublicSchema = <A>(
  url: string,
  schema: Schema.Decoder<A, never>
): Effect.Effect<A, PublicProjectQueryError> =>
  Effect.tryPromise({
    try: async (): Promise<A> => {
      const res = await fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        cache: "no-store"
      })
      if (!res.ok) {
        const detail = await readHttpErrorDetail(res, `Request failed (${res.status})`)
        throw { _tag: "PublicProjectQueryError", status: detail.status, message: detail.message }
      }
      return decodeResponseJson(res, schema)
    },
    catch: (err) => toQueryError(err)
  })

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
    return fetchPublicSchema(
      `/api/public/projects/graph${qs ? `?${qs}` : ""}`,
      PublicProjectGraphPayload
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
    fetchPublicSchema(
      `/api/public/teams/${encodeURIComponent(teamSlug.trim())}`,
      PublicTeamDetailPayload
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
    fetchPublicSchema(
      `/api/public/teams/${encodeURIComponent(teamSlug.trim())}/projects/${encodeURIComponent(projectSlug.trim())}`,
      PublicProjectDetailPayload
    )
  )

  static readonly layerSsr = this.toLayer(({ teamSlug, projectSlug }) => {
    const normTeam = teamSlug.trim().toLowerCase()
    const normProj = resolveCanonicalProjectSlug(normTeam, projectSlug)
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
    const isZealot = normTeam === "openagents" && normProj === CANONICAL_ZEALOT_PROJECT_SLUG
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
      issues: isZealot ? [...ZEALOT_DEFAULT_ISSUES] : [],
      commits: isZealot ? [...ZEALOT_DEFAULT_COMMITS] : [],
      buildRuns: [],
      telemetry: proj.telemetry ? [...proj.telemetry] : isZealot ? [...ZEALOT_TELEMETRY_STATS] : [],
      planMarkdown: isZealot ? ZEALOT_PLAN_MARKDOWN : proj.publicSummary,
      ...(isZealot ? { zealotTraining: CANONICAL_ZEALOT_TRAINING_RUN } : {}),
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
