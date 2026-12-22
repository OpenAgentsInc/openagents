import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  CANONICAL_ZEALOT_PROJECT_SLUG,
  type PublicProjectDetailPayload,
  type PublicProjectGraphPayload,
  type PublicProjectSummary,
  type PublicProjectTelemetryStat,
  type PublicTeamDetailPayload
} from "@openagentsinc/shared/public-projects.ts"
import type { PublicProjectMilestone } from "@openagentsinc/shared/teams-projects.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  ExternalLink,
  InlinePair,
  RingGlyph,
  type RingGlyphOptions,
  Row,
  RowList,
  SPLINE_GRAPH_INITIAL_STATE,
  SplineGraph,
  type SplineGraphEdge,
  SplineGraphInspector,
  type SplineGraphNode,
  SplineGraphState,
  TextLink,
  ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
  ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
  ZealotEvalWorkbench,
  ZealotEvalWorkbenchState,
  ZealotTrainingExplorer,
  ZealotTrainingExplorerState
} from "@openagentsinc/ui"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"
import {
  PublicGraphQuery,
  PublicProjectQuery,
  PublicTeamQuery
} from "../queries/PublicProjectQueries.ts"

const PublicProjectsPageModel = Schema.Struct({
  graph: SplineGraphState,
  zealotTraining: ZealotTrainingExplorerState,
  zealotWorkbench: ZealotEvalWorkbenchState
})
type PublicProjectsPageModel = typeof PublicProjectsPageModel.Type

const PublicProjectsPageMsg = UiSchema.TaggedEnum({
  ChangedGraph: { state: SplineGraphState },
  ChangedZealotTraining: { state: ZealotTrainingExplorerState },
  ChangedZealotWorkbench: { state: ZealotEvalWorkbenchState }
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

const telemetryRing = (tone: PublicProjectTelemetryStat["tone"]): RingGlyphOptions =>
  tone === "success"
    ? { state: "semantic", tone: "ok" }
    : tone === "warning"
      ? { state: "semantic", tone: "warn" }
      : tone === "accent"
        ? { state: "semantic", tone: "info" }
        : { state: "idle" }

const shell = (h: H) =>
  h.div.class("oa-pp-shell").attrs({ "data-testid": "public-projects-shell" })

const main = (h: H, testId: string) =>
  h.main.class("oa-pp-main").attrs({ "data-testid": testId })

const heading = (h: H, text: string) => h.h2.class("oa-pp-heading").children(text)

const projectRow = (h: H, project: PublicProjectSummary) =>
  Row(h, {
    key: project.id,
    ring: ringFor(
      project.milestonesTotal > 0 && project.milestonesCompleted === project.milestonesTotal
        ? "completed"
        : "active"
    ),
    title: project.name,
    subtitle:
      project.milestonesTotal > 0
        ? `${project.milestonesCompleted}/${project.milestonesTotal} · ${project.statusLabel.split("·")[0]?.trim() ?? "Active"}`
        : project.statusLabel,
    href: publicProjectHref(project.teamSlug, project.slug),
    size: "settings",
    testId: `public-project-row-${project.slug}`,
    mainTestId: `public-project-link-${project.slug}`
  })

const titleHead = (
  h: H,
  text: string,
  back?: { readonly label: string; readonly href: string; readonly testId: string },
  statusLine?: string
) =>
  h.header.class("oa-pp-head").children(
    back !== undefined
      ? TextLink(h, {
          href: back.href,
          color: "secondary",
          attrs: { "data-testid": back.testId },
          children: back.label
        })
      : null,
    h.h1.class("oa-pp-title").children(text),
    statusLine !== undefined && statusLine.length > 0
      ? h.p.class("oa-pp-status").children(
          RingGlyph(h, { state: "active", decorative: true }),
          h.span(statusLine)
        )
      : null
  )

const statusBanner = (h: H, text: string, working: boolean) =>
  h.p.class("oa-pp-status").attrs({ role: "status" }).children(
    RingGlyph(h, { state: working ? "working" : "idle", size: 12, decorative: true }),
    h.span(text)
  )

const statusPage = (h: H, failed: boolean) =>
  shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-projects-pending").children(
      failed ? statusBanner(h, "Could not load", false) : statusBanner(h, "Loading", true)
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
      const done =
        project.milestonesTotal > 0 && project.milestonesCompleted === project.milestonesTotal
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
              name: selected.name.split(" ").slice(0, 3).join(" "),
              ring: ringFor(
                selected.milestonesTotal > 0 &&
                  selected.milestonesCompleted === selected.milestonesTotal
                  ? "completed"
                  : "active"
              ),
              bullets: [
                selected.teamSlug,
                selected.milestonesTotal > 0
                  ? `${selected.milestonesCompleted}/${selected.milestonesTotal} milestones`
                  : "Active"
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
      titleHead(h, "Projects"),
      graph.projects.length === 0
        ? statusBanner(h, "No projects", false)
        : [
            renderProjectMap(h, "OpenAgents", graph.projects, model.graph),
            RowList(h, {
              label: "Public projects",
              dividers: true,
              testId: "public-projects-list",
              children: graph.projects.map((project) => projectRow(h, project))
            })
          ]
    ),
    SiteFooter(h, "/p")
  )

const renderTeam = (h: H, payload: PublicTeamDetailPayload, model: PublicProjectsPageModel) =>
  shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-team").children(
      titleHead(h, payload.team.name, {
        label: "Projects",
        href: AppRoute.print(AppRoute.PublicProjectsIndex()),
        testId: "public-team-back-link"
      }),
      payload.projects.length === 0
        ? statusBanner(h, "No projects", false)
        : [
            renderProjectMap(h, payload.team.name, payload.projects, model.graph),
            RowList(h, {
              label: `${payload.team.name} projects`,
              dividers: true,
              testId: "public-team-projects",
              children: payload.projects.map((project) => projectRow(h, project))
            })
          ]
    ),
    SiteFooter(h, "/p")
  )

const resolveMilestoneHref = (
  project: PublicProjectSummary,
  milestone: PublicProjectMilestone
): { readonly href: string; readonly refLabel: string } => {
  if (milestone.issueNumber !== undefined) {
    return {
      href: `https://github.com/${project.githubRepo}/issues/${milestone.issueNumber}`,
      refLabel: `#${milestone.issueNumber}`
    }
  }
  const cross = project.issueQuery?.crossRepoIssues?.find((ci) => ci.milestoneKey === milestone.key)
  if (cross) {
    const shortRepo = cross.repo.split("/")[1] ?? cross.repo
    return {
      href: `https://github.com/${cross.repo}/issues/${cross.number}`,
      refLabel: `${shortRepo}#${cross.number}`
    }
  }
  return {
    href: `https://github.com/${project.githubRepo}`,
    refLabel: milestone.status
  }
}

const renderProject = (
  h: H,
  payload: PublicProjectDetailPayload,
  model: PublicProjectsPageModel
) => {
  const { project, team } = payload
  const repoUrl = `https://github.com/${project.githubRepo}`
  const issues = payload.issues.slice(0, 12)
  const commits = payload.commits.slice(0, 12)
  const isZealot =
    team.slug.toLowerCase() === "openagents" && project.slug === CANONICAL_ZEALOT_PROJECT_SLUG

  return shell(h).children(
    SiteHeader(h, "/p"),
    main(h, "public-project").children(
      titleHead(
        h,
        project.name,
        {
          label: team.name,
          href: publicTeamHref(team.slug),
          testId: "public-project-team-link"
        },
        project.statusLabel
      ),
      project.publicSummary.length > 0
        ? h.p.class("oa-pp-summary").children(project.publicSummary)
        : null,
      h.p.class("oa-pp-links").children(
        ExternalLink(h, {
          href: repoUrl,
          attrs: { "data-testid": "public-project-github-link" },
          children: "GitHub"
        }),
        ...(project.companionRepos ?? []).map((compRepo) => {
          const shortName = compRepo.split("/")[1] ?? compRepo
          return ExternalLink(h, {
            key: compRepo,
            href: `https://github.com/${compRepo}`,
            attrs: { "data-testid": `public-project-companion-${shortName}` },
            children: shortName
          })
        }),
        TextLink(h, {
          href: publicProjectMarkdownHref(team.slug, project.slug),
          attrs: {
            "data-native-nav": "true",
            "data-testid": "public-project-index-md"
          },
          children: "Markdown"
        }),
        project.blueprintPath
          ? ExternalLink(h, {
              href: `${repoUrl}/blob/main/${project.blueprintPath}`,
              attrs: { "data-testid": "public-project-blueprint-link" },
              children: "Blueprint"
            })
          : null,
        isZealot
          ? ExternalLink(h, {
              href: "https://openagents.gitbook.io/psionic-ml-from-scratch",
              attrs: { "data-testid": "public-project-handbook-link" },
              children: "Handbook"
            })
          : null,
        isZealot
          ? ExternalLink(h, {
              href: `${repoUrl}/blob/main/docs/books/pretraining-uncensored/README.md`,
              attrs: { "data-testid": "public-project-uncensored-link" },
              children: "Uncensored"
            })
          : null
      ),
      isZealot
        ? ZealotTrainingExplorer(h, {
            state: model.zealotTraining,
            onState: (state) => PublicProjectsPageMsg.ChangedZealotTraining({ state }),
            run: payload.zealotTraining,
            testId: "zealot-training-explorer"
          })
        : null,
      payload.telemetry.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Telemetry"),
            h.div
              .class("oa-pp-telemetry-grid")
              .attrs({ "data-testid": "public-project-telemetry" })
              .children(
                ...payload.telemetry.map((stat, idx) =>
                  h.div
                    .key(`stat-${idx}`)
                    .class("oa-pp-stat")
                    .children(
                      h.div.class("oa-pp-status").children(
                        RingGlyph(h, { ...telemetryRing(stat.tone), decorative: true }),
                        InlinePair(h, { primary: stat.label, muted: stat.value })
                      ),
                      h.span.class("oa-pp-stat-detail").children(stat.detail)
                    )
                )
              )
          )
        : null,
      payload.milestones.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Milestones"),
            RowList(h, {
              label: "Milestones",
              dividers: true,
              testId: "public-project-milestones",
              children: payload.milestones.map((milestone) => {
                const { href, refLabel } = resolveMilestoneHref(project, milestone)
                return Row(h, {
                  key: milestone.key,
                  ring: ringFor(milestone.status),
                  title: milestone.title,
                  subtitle: `${refLabel} · ${milestone.summary}`,
                  href,
                  size: "settings",
                  testId: `public-milestone-${milestone.key}`,
                  mainTestId: `public-milestone-link-${milestone.key}`
                })
              })
            })
          )
        : null,
      isZealot
        ? ZealotEvalWorkbench(h, {
            state: model.zealotWorkbench,
            onState: (state) => PublicProjectsPageMsg.ChangedZealotWorkbench({ state }),
            testId: "zealot-eval-workbench"
          })
        : null,
      issues.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Issues"),
            RowList(h, {
              label: "Tracked issues",
              dividers: true,
              testId: "public-project-issues",
              children: issues.map((issue) => {
                const shortRepo =
                  issue.repo && issue.repo.toLowerCase() !== project.githubRepo.toLowerCase()
                    ? `${issue.repo.split("/")[1] ?? issue.repo}#${issue.number}`
                    : `#${issue.number}`
                return Row(h, {
                  key: `${issue.repo ?? project.githubRepo}#${issue.number}`,
                  ring: ringFor(issue.state),
                  title: issue.title,
                  subtitle: shortRepo,
                  href: issue.url,
                  size: "settings",
                  testId: `public-issue-${issue.number}`,
                  mainTestId: `public-issue-link-${issue.number}`
                })
              })
            })
          )
        : null,
      commits.length > 0
        ? h.section.class("oa-pp-section").children(
            heading(h, "Commits"),
            RowList(h, {
              label: "Recent commits",
              dividers: true,
              testId: "public-project-commits",
              children: commits.map((commit) =>
                Row(h, {
                  key: `${commit.repo ?? project.githubRepo}:${commit.sha}`,
                  ring: { state: "idle" },
                  title: commit.headline,
                  subtitle: `${commit.shortSha.slice(0, 7)} · ${formatShortDate(commit.date)}`,
                  href: commit.url,
                  size: "settings",
                  testId: `public-commit-${commit.shortSha}`,
                  mainTestId: `public-commit-link-${commit.shortSha}`
                })
              )
            })
          )
        : null
    ),
    SiteFooter(h, "/p")
  )
}

const initialModel = (): PublicProjectsPageModel => ({
  graph: SPLINE_GRAPH_INITIAL_STATE,
  zealotTraining: ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
  zealotWorkbench: ZEALOT_EVAL_WORKBENCH_INITIAL_STATE
})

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
  init: initialModel,
  update: {
    ChangedGraph: ($, { state }) => $.evolve({ graph: state }),
    ChangedZealotTraining: ($, { state }) => $.evolve({ zealotTraining: state }),
    ChangedZealotWorkbench: ($, { state }) => $.evolve({ zealotWorkbench: state })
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
  init: initialModel,
  update: {
    ChangedGraph: ($, { state }) => $.evolve({ graph: state }),
    ChangedZealotTraining: ($, { state }) => $.evolve({ zealotTraining: state }),
    ChangedZealotWorkbench: ($, { state }) => $.evolve({ zealotWorkbench: state })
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
  init: initialModel,
  update: {
    ChangedGraph: ($, { state }) => $.evolve({ graph: state }),
    ChangedZealotTraining: ($, { state }) => $.evolve({ zealotTraining: state }),
    ChangedZealotWorkbench: ($, { state }) => $.evolve({ zealotWorkbench: state })
  },
  view: (h, model) =>
    AsyncResult.isSuccess(h.queries.project)
      ? renderProject(h, h.queries.project.value, model)
      : statusPage(h, AsyncResult.isFailure(h.queries.project))
})
