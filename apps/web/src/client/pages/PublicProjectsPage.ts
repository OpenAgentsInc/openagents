import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import type {
  PublicProjectDetailPayload,
  PublicProjectGraphPayload,
  PublicProjectSummary,
  PublicTeamDetailPayload
} from "@openagentsinc/shared/public-projects.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  RingGlyph,
  type RingGlyphOptions,
  Row,
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  type SplineGraphEdge,
  SplineGraphInspector,
  type SplineGraphNode,
  SplineGraphState
} from "@openagentsinc/ui"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"
import {
  PublicGraphQuery,
  PublicProjectQuery,
  PublicTeamQuery
} from "../queries/PublicProjectQueries.ts"

/**
 * The public projects pages: the directory, a team and a project. Directory
 * and team pages draw the 2D radial project map on `SplineGraph` with an
 * on-demand inspector alongside the flat project list (roadmap 6.7).
 */

const PublicProjectsPageModel = Schema.Struct({
  graph: SplineGraphState
})
type PublicProjectsPageModel = typeof PublicProjectsPageModel.Type
const PublicProjectsPageMsg = UiSchema.TaggedEnum({
  ChangedGraph: { state: SplineGraphState }
})
type PublicProjectsPageMsg = typeof PublicProjectsPageMsg.Type
type H = Html.H<PublicProjectsPageMsg>

const formatShortDate = (isoOrMs: string | number): string => {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs)
  if (!Number.isFinite(ms)) return ""
  try {
    return new Date(ms).toISOString().slice(0, 10)
  } catch {
    return ""
  }
}

const publicTeamHref = (teamSlug: string): string =>
  teamSlug.toLowerCase() === "openagents"
    ? AppRoute.print(AppRoute.OpenAgentsPublicTeam())
    : AppRoute.print(AppRoute.PublicTeam({ params: { teamSlug } }))

const publicProjectHref = (teamSlug: string, projectSlug: string): string =>
  teamSlug.toLowerCase() === "openagents"
    ? AppRoute.print(AppRoute.OpenAgentsPublicProject({ params: { projectSlug } }))
    : AppRoute.print(AppRoute.PublicProject({ params: { teamSlug, projectSlug } }))

const publicProjectMarkdownHref = (teamSlug: string, projectSlug: string): string =>
  teamSlug.toLowerCase() === "openagents"
    ? `/openagents/${encodeURIComponent(projectSlug)}/index.md`
    : `/p/${encodeURIComponent(teamSlug)}/${encodeURIComponent(projectSlug)}/index.md`

const ringFor = (status: string): RingGlyphOptions =>
  status === "completed" || status === "verified" || status === "closed"
    ? { state: "semantic", tone: "ok" }
    : status === "active" || status === "open" || status === "live"
      ? { state: "active" }
      : { state: "idle" }

const rows = (h: H, testId: string) =>
  h.div.class("oa-pp-rows").attrs({ role: "list", "data-testid": testId })

const heading = (h: H, text: string) => h.h2.class("oa-pp-heading").children(text)

const shell = (h: H) =>
  h.div.class("oa-pp-shell").attrs({ "data-testid": "public-projects-shell" })

const main = (h: H, testId: string) =>
  h.main.class("oa-pp-main").attrs({ "data-testid": testId })

const projectRow = (h: H, project: PublicProjectSummary) =>
  Row(h, {
    key: project.id,
    title: project.name,
    ring: ringFor(project.milestonesTotal > 0 && project.milestonesCompleted === project.milestonesTotal ? "completed" : "active"),
    href: publicProjectHref(project.teamSlug, project.slug),
    size: "settings",
    control: h.span.class("oa-pp-meta").children(
      project.milestonesTotal > 0
        ? `${project.milestonesCompleted}/${project.milestonesTotal}`
        : project.statusLabel
    ),
    testId: `public-project-row-${project.slug}`
  })

const externalRow = (
  h: H,
  key: string,
  title: string,
  meta: string,
  href: string,
  ring: RingGlyphOptions
) =>
  h.div.class("oa-pp-row").attrs({ role: "listitem" }).children(
    h.a
      .class("oa-pp-row-main")
      .attrs({ href, target: "_blank", rel: "noopener noreferrer", "data-key": key })
      .children(RingGlyph(h, { decorative: true, ...ring }), h.span.class("oa-pp-row-title").children(title)),
    h.span.class("oa-pp-meta").children(meta)
  )

const title = (h: H, text: string, back?: { readonly label: string; readonly href: string }) =>
  h.header.class("oa-pp-head").children(
    back !== undefined
      ? h.a.class("oa-pp-back").attrs({ href: back.href }).children(back.label)
      : null,
    h.h1.class("oa-pp-title").children(text)
  )

const status = (h: H, text: string, working: boolean) =>
  h.p.class("oa-pp-status").attrs({ role: "status" }).children(
    RingGlyph(h, { state: working ? "working" : "idle", size: 12, decorative: true }),
    h.span(text)
  )

const statusPage = (h: H, failed: boolean) =>
  shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-projects-pending").children(
      failed ? status(h, "Could not load", false) : status(h, "Loading", true)
    ),
    SiteFooter(h, "/p")
  )

const renderProjectMap = (
  h: H,
  rootLabel: string,
  projects: ReadonlyArray<PublicProjectSummary>,
  graphState: SplineGraphState
) => {
  if (projects.length === 0) return null
  const nodes: Array<SplineGraphNode> = [
    { id: "root", label: rootLabel, ring: "current", stateLabel: rootLabel },
    ...projects.map((project) => {
      const done = project.milestonesTotal > 0 && project.milestonesCompleted === project.milestonesTotal
      return {
        id: project.id,
        label: project.name,
        ring: (done ? "ok" : "current") as "ok" | "current",
        group: project.teamSlug,
        stateLabel: project.statusLabel
      }
    })
  ]
  const edges: Array<SplineGraphEdge> = projects.map((project) => ({
    from: "root",
    to: project.id
  }))
  const selected = projects.find((project) => project.id === graphState.selectedId)
  return SplineGraph(h, {
    label: "Public projects map",
    layout: "radial",
    rootId: "root",
    nodes,
    edges,
    state: graphState,
    onState: (state) => PublicProjectsPageMsg.ChangedGraph({ state }),
    testId: "public-projects-map",
    inspector:
      selected !== undefined
        ? SplineGraphInspector(h, {
            key: `public-project-inspector-${selected.id}`,
            card: {
              name: selected.name,
              ring: ringFor(
                selected.milestonesTotal > 0 && selected.milestonesCompleted === selected.milestonesTotal
                  ? "completed"
                  : "active"
              ),
              bullets: [
                selected.teamSlug,
                selected.milestonesTotal > 0
                  ? `${selected.milestonesCompleted}/${selected.milestonesTotal} milestones`
                  : selected.statusLabel
              ]
            },
            link: {
              label: "Open",
              href: publicProjectHref(selected.teamSlug, selected.slug),
              testId: `public-projects-open-${selected.slug}`
            },
            testId: "public-projects-inspector"
          })
        : undefined
  })
}

const renderDirectory = (h: H, graph: PublicProjectGraphPayload, model: PublicProjectsPageModel) =>
  shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-projects-directory").children(
      title(h, "Projects"),
      graph.projects.length === 0
        ? status(h, "No projects", false)
        : [
            renderProjectMap(h, "OpenAgents", graph.projects, model.graph),
            rows(h, "public-projects-list").children(
              ...graph.projects.map((project) => projectRow(h, project))
            )
          ]
    ),
    SiteFooter(h, "/p")
  )

const renderTeam = (h: H, payload: PublicTeamDetailPayload, model: PublicProjectsPageModel) =>
  shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-team").children(
      title(h, payload.team.name, {
        label: "Projects",
        href: AppRoute.print(AppRoute.PublicProjectsIndex())
      }),
      payload.projects.length === 0
        ? status(h, "No projects", false)
        : [
            renderProjectMap(h, payload.team.name, payload.projects, model.graph),
            rows(h, "public-team-projects").children(
              ...payload.projects.map((project) => projectRow(h, project))
            )
          ]
    ),
    SiteFooter(h, "/p")
  )

const renderProject = (h: H, payload: PublicProjectDetailPayload) => {
  const { project, team } = payload
  const repo = `https://github.com/${project.githubRepo}`
  const issues = payload.issues.slice(0, 12)
  const commits = payload.commits.slice(0, 12)
  return shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-project").children(
      title(h, project.name, { label: team.name, href: publicTeamHref(team.slug) }),
      h.p.class("oa-pp-links").children(
        h.a.attrs({ href: repo, target: "_blank", rel: "noopener noreferrer" }).children("GitHub"),
        h.a
          .attrs({
            href: publicProjectMarkdownHref(team.slug, project.slug),
            "data-native-nav": "true",
            "data-testid": "public-project-index-md"
          })
          .children("Markdown")
      ),
      payload.milestones.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Milestones"),
            rows(h, "public-project-milestones").children(
              ...payload.milestones.map((milestone) =>
                milestone.issueNumber !== undefined
                  ? externalRow(
                      h,
                      milestone.key,
                      milestone.title,
                      `#${milestone.issueNumber}`,
                      `${repo}/issues/${milestone.issueNumber}`,
                      ringFor(milestone.status)
                    )
                  : externalRow(h, milestone.key, milestone.title, "", repo, ringFor(milestone.status))
              )
            )
          )
        : null,
      payload.childProjects.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Projects"),
            rows(h, "public-project-children").children(
              ...payload.childProjects.map((child) => projectRow(h, child))
            )
          )
        : null,
      issues.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Issues"),
            rows(h, "public-project-issues").children(
              ...issues.map((issue) =>
                externalRow(
                  h,
                  String(issue.number),
                  issue.title,
                  `#${issue.number}`,
                  issue.url,
                  ringFor(issue.state)
                )
              )
            )
          )
        : null,
      commits.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Commits"),
            rows(h, "public-project-commits").children(
              ...commits.map((commit) =>
                externalRow(h, commit.sha, commit.headline, formatShortDate(commit.date), commit.url, {
                  state: "idle"
                })
              )
            )
          )
        : null
    ),
    SiteFooter(h, "/p")
  )
}

export const PublicProjectsDirectoryPage = Html.component({
  name: "PublicProjectsDirectoryPage",
  props: Schema.Struct({}),
  model: PublicProjectsPageModel,
  message: PublicProjectsPageMsg,
  queries: {
    graph: {
      query: PublicGraphQuery,
      args: () => ({})
    }
  }
}).make({
  init: () => ({ graph: SPLINE_GRAPH_INITIAL_STATE }),
  update: {
    ChangedGraph: ($, { state }) => $.evolve({ graph: state })
  },
  view: (h, model) =>
    AsyncResult.isSuccess(h.queries.graph)
      ? renderDirectory(h, h.queries.graph.value, model)
      : statusPage(h, AsyncResult.isFailure(h.queries.graph))
})

export const PublicTeamPage = Html.component({
  name: "PublicTeamPage",
  props: Schema.Struct({
    teamSlug: Schema.String
  }),
  model: PublicProjectsPageModel,
  message: PublicProjectsPageMsg,
  queries: {
    team: {
      query: PublicTeamQuery,
      args: ({ props }) => ({ teamSlug: props.teamSlug })
    }
  }
}).make({
  init: () => ({ graph: SPLINE_GRAPH_INITIAL_STATE }),
  update: {
    ChangedGraph: ($, { state }) => $.evolve({ graph: state })
  },
  view: (h, model) =>
    AsyncResult.isSuccess(h.queries.team)
      ? renderTeam(h, h.queries.team.value, model)
      : statusPage(h, AsyncResult.isFailure(h.queries.team))
})

export const PublicProjectDetailPage = Html.component({
  name: "PublicProjectDetailPage",
  props: Schema.Struct({
    teamSlug: Schema.String,
    projectSlug: Schema.String
  }),
  model: PublicProjectsPageModel,
  message: PublicProjectsPageMsg,
  queries: {
    project: {
      query: PublicProjectQuery,
      args: ({ props }) => ({
        teamSlug: props.teamSlug,
        projectSlug: props.projectSlug
      })
    }
  }
}).make({
  init: () => ({ graph: SPLINE_GRAPH_INITIAL_STATE }),
  update: {
    ChangedGraph: ($, { state }) => $.evolve({ graph: state })
  },
  view: (h) =>
    AsyncResult.isSuccess(h.queries.project)
      ? renderProject(h, h.queries.project.value)
      : statusPage(h, AsyncResult.isFailure(h.queries.project))
})
