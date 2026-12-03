import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  CANONICAL_ERGO_PROJECT_SLUG,
  type PublicGraphNode,
  type PublicProjectDetailPayload,
  type PublicProjectGraphPayload,
  type PublicProjectSummary,
  type PublicTeamDetailPayload
} from "@openagentsinc/shared/public-projects.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Badge,
  Button,
  ButtonLink,
  CopyButton,
  EmptyMessage,
  LoadingIndicator,
  MarkdownView
} from "@openagentsinc/ui/primitives"
import type { MountedPublicProjectGraph3d } from "../components/PublicProjectGraph3d.ts"
import {
  PublicGraphQuery,
  PublicProjectQuery,
  PublicTeamQuery
} from "../queries/PublicProjectQueries.ts"

const GraphRenderMode = Schema.Literals(["3d", "tree"])

const PublicProjectsPageModel = Schema.Struct({
  graphMode: GraphRenderMode,
  selectedNodeId: Schema.NullOr(Schema.String),
  backendLabel: Schema.String,
  resetTick: Schema.Number
})
type PublicProjectsPageModel = typeof PublicProjectsPageModel.Type

const PublicProjectsPageMsg = UiSchema.TaggedEnum({
  SetGraphMode: { mode: GraphRenderMode },
  SelectNode: { nodeId: Schema.NullOr(Schema.String) },
  BackendReady: { backend: Schema.String },
  ResetCamera: {}
})
type PublicProjectsPageMsg = typeof PublicProjectsPageMsg.Type

const Graph3dHostRegistry = new Map<
  string,
  {
    graph: PublicProjectGraphPayload
    selectedNodeId: string | null
    mounted: MountedPublicProjectGraph3d | null
  }
>()

const makeGraph3dSubscription = (
  hostId: string,
  graphKey: string,
  resetTick: number
) =>
  Subscription.make(
    "openagents/PublicProjectGraph3d",
    `${hostId}::${graphKey}::${resetTick}`,
    () =>
      Stream.callback<PublicProjectsPageMsg>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (typeof document === "undefined") {
              return () => undefined
            }
            let disposed = false
            let mountedHandle: MountedPublicProjectGraph3d | null = null
            let retryTimer: ReturnType<typeof setTimeout> | null = null

            const tryMount = (attempt: number) => {
              if (disposed) return
              const hostEl = document.getElementById(hostId)
              const entry = Graph3dHostRegistry.get(hostId)
              if (!hostEl || !entry) {
                if (attempt < 25) {
                  retryTimer = setTimeout(() => tryMount(attempt + 1), 60)
                }
                return
              }
              void import("../components/PublicProjectGraph3d.ts")
                .then((mod) => {
                  if (disposed) return null
                  return mod.mountPublicProjectGraph3d(
                    hostEl,
                    entry.graph,
                    {
                      onSelectNode: (node) => {
                        if (!disposed) {
                          Queue.offerUnsafe(
                            queue,
                            PublicProjectsPageMsg.SelectNode({ nodeId: node.id })
                          )
                        }
                      },
                      onBackendReady: (backend) => {
                        if (!disposed) {
                          const label =
                            backend === "webgpu"
                              ? "WEBGPU · 3D"
                              : backend === "canvas2d"
                                ? "CANVAS · 3D"
                                : "EFFECT-3D"
                          Queue.offerUnsafe(
                            queue,
                            PublicProjectsPageMsg.BackendReady({ backend: label })
                          )
                        }
                      }
                    },
                    entry.selectedNodeId
                  )
                })
                .then((handle) => {
                  if (!handle) return
                  if (disposed) {
                    void handle.dispose()
                    return
                  }
                  mountedHandle = handle
                  const latest = Graph3dHostRegistry.get(hostId)
                  if (latest) {
                    latest.mounted = handle
                  }
                })
                .catch(() => undefined)
            }

            tryMount(0)

            return () => {
              disposed = true
              if (retryTimer !== null) clearTimeout(retryTimer)
              if (mountedHandle !== null) {
                const handleToDispose = mountedHandle
                mountedHandle = null
                const latest = Graph3dHostRegistry.get(hostId)
                if (latest && latest.mounted === handleToDispose) {
                  latest.mounted = null
                }
                void handleToDispose.dispose()
              }
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        )
      )
  )

const initialPageModel = (): PublicProjectsPageModel => ({
  graphMode: "3d",
  selectedNodeId: null,
  backendLabel: "EFFECT-3D",
  resetTick: 0
})

const sharedUpdate = {
  SetGraphMode: (
    $: { readonly model: PublicProjectsPageModel },
    { mode }: { readonly mode: typeof GraphRenderMode.Type }
  ) => ({ ...$.model, graphMode: mode }),
  SelectNode: (
    $: { readonly model: PublicProjectsPageModel },
    { nodeId }: { readonly nodeId: string | null }
  ) => ({ ...$.model, selectedNodeId: nodeId }),
  BackendReady: (
    $: { readonly model: PublicProjectsPageModel },
    { backend }: { readonly backend: string }
  ) => ({ ...$.model, backendLabel: backend }),
  ResetCamera: ($: { readonly model: PublicProjectsPageModel }) => ({
    ...$.model,
    resetTick: $.model.resetTick + 1
  })
} as const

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

const renderBrandMark = (h: Html.H<PublicProjectsPageMsg>) =>
  h.svg
    .attrs({
      viewBox: "0 0 64 64",
      width: "19",
      height: "19",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "5.5",
      "stroke-linecap": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M21 17a19 19 0 1 0 22 0"),
      h.path.attr("d", "M32 8v24")
    )

const renderTopbar = (
  h: Html.H<PublicProjectsPageMsg>,
  active: {
    readonly mode: "directory" | "team" | "project"
    readonly teamSlug?: string | undefined
    readonly projectSlug?: string | undefined
  }
) => {
  const mdHref =
    active.mode === "project" && active.teamSlug && active.projectSlug
      ? publicProjectMarkdownHref(active.teamSlug, active.projectSlug)
      : "/p/index.md"
  const isErgo =
    active.mode === "project" &&
    (active.teamSlug ?? "openagents") === "openagents" &&
    active.projectSlug === CANONICAL_ERGO_PROJECT_SLUG

  return h.header.class("oa-pp-topbar").children(
    h.div.class("oa-pp-topbar-inner").children(
      h.a
        .class("oa-pp-brand")
        .attrs({ href: AppRoute.print(AppRoute.Home()) })
        .children(
          renderBrandMark(h),
          h.span.children("OpenAgents"),
          h.span.class("oa-pp-brand-badge").children("PUBLIC")
        ),
      h.nav.class("oa-pp-nav").attrs({ "aria-label": "Public projects navigation" }).children(
        h.a
          .class("oa-pp-nav-link")
          .attrs({
            href: AppRoute.print(AppRoute.PublicProjectsIndex()),
            "data-active": active.mode === "directory" ? "true" : undefined
          })
          .children("All Public Projects"),
        h.a
          .class("oa-pp-nav-link")
          .attrs({
            href: AppRoute.print(AppRoute.OpenAgentsPublicTeam()),
            "data-active":
              active.mode === "team" && active.teamSlug === "openagents" ? "true" : undefined
          })
          .children("OpenAgents Team"),
        h.a
          .class("oa-pp-nav-link")
          .attrs({
            href: publicProjectHref("openagents", CANONICAL_ERGO_PROJECT_SLUG),
            "data-active": isErgo ? "true" : undefined
          })
          .children("Ergo 1.1T")
      ),
      h.div.class("oa-pp-topbar-actions").children(
        ButtonLink(h, {
          href: mdHref,
          native: true,
          variant: "outline",
          color: "secondary",
          size: "xs",
          attrs: { "data-testid": "public-topbar-index-md", "data-native-nav": "true" },
          children: [Icon(h, { name: "file-text", size: 13 }), "index.md"]
        }),
        ButtonLink(h, {
          href: "https://github.com/OpenAgentsInc/openagents",
          external: true,
          variant: "ghost",
          color: "secondary",
          size: "xs",
          children: [Icon(h, { name: "external-link", size: 13 }), "GitHub"]
        }),
        ButtonLink(h, {
          href: "/chat",
          native: true,
          variant: "solid",
          color: "primary",
          size: "xs",
          attrs: { "data-native-nav": "true" },
          children: "Open App"
        })
      )
    )
  )
}

const renderTreeFallback = (
  h: Html.H<PublicProjectsPageMsg>,
  graph: PublicProjectGraphPayload,
  selectedNodeId: string | null
) => {
  const teamNodes = graph.nodes.filter((n) => n.kind === "team")
  const projectNodes = graph.nodes.filter((n) => n.kind === "project")
  const milestoneNodes = graph.nodes.filter((n) => n.kind === "milestone")

  const renderTreeRow = (node: PublicGraphNode) =>
    h.div
      .key(node.id)
      .class("oa-pp-tree-node")
      .attrs({
        "data-selected": node.id === selectedNodeId ? "true" : "false",
        "data-testid": `public-tree-node-${node.id}`
      })
      .children(
        h.div.class("oa-pp-tree-node-left").children(
          h.span.class("oa-pp-tree-node-name").children(node.label),
          h.span.class("oa-pp-tree-node-sub").children(node.subtitle)
        ),
        Button(h, {
          size: "xs",
          variant: node.id === selectedNodeId ? "solid" : "ghost",
          color: node.id === selectedNodeId ? "primary" : "secondary",
          onClick: PublicProjectsPageMsg.SelectNode({ nodeId: node.id }),
          children: "Inspect"
        })
      )

  return h.div
    .class("oa-pp-tree-wrap")
    .attrs({ "data-testid": "public-graph-tree-view" })
    .children(
      ...teamNodes.map((teamNode) => {
        const teamProjects = projectNodes.filter((p) => p.teamSlug === teamNode.teamSlug)
        return h.div.key(teamNode.id).class("oa-pp-tree-group").children(
          renderTreeRow(teamNode),
          h.div.class("oa-pp-tree-children").children(
            ...teamProjects.map((projNode) => {
              const projMilestones = milestoneNodes.filter(
                (m) => m.teamSlug === projNode.teamSlug && m.projectSlug === projNode.projectSlug
              )
              return h.div.key(projNode.id).class("oa-pp-tree-group").children(
                renderTreeRow(projNode),
                projMilestones.length > 0
                  ? h.div.class("oa-pp-tree-children").children(
                      ...projMilestones.map((m) => renderTreeRow(m))
                    )
                  : null
              )
            })
          )
        )
      })
    )
}

const renderNodeInspector = (
  h: Html.H<PublicProjectsPageMsg>,
  node: PublicGraphNode | null,
  edges: ReadonlyArray<PublicProjectGraphPayload["edges"][number]>,
  graph: PublicProjectGraphPayload
) => {
  if (!node) {
    return h.aside.class("oa-pp-inspector").children(
      EmptyMessage(h, {
        title: "Select a node",
        description: "Click any team, project, or milestone node in the graph to inspect its live state."
      })
    )
  }

  const nodeLabelById = new Map(graph.nodes.map((n) => [n.id, n.label]))
  const isExternal = node.href.startsWith("http")
  const linkedProject =
    node.projectSlug !== null
      ? graph.projects.find(
          (p) => p.teamSlug === node.teamSlug && p.slug === node.projectSlug
        )
      : undefined
  const linkedMilestone =
    linkedProject && node.milestoneKey
      ? linkedProject.milestones.find((m) => m.key === node.milestoneKey)
      : undefined

  return h.aside
    .class("oa-pp-inspector")
    .attrs({ "data-testid": "public-graph-inspector" })
    .children(
      h.div.class("oa-pp-inspector-head").children(
        h.div.class("oa-pp-inspector-kicker").children(
          h.span.children(`${node.kind.toUpperCase()} NODE`),
          Badge(h, {
            color:
              node.status === "completed"
                ? "success"
                : node.status === "active" || node.status === "live"
                  ? "info"
                  : "secondary",
            variant: "soft",
            size: "sm",
            children: node.status.toUpperCase()
          })
        ),
        h.h3.class("oa-pp-inspector-title").children(node.label),
        h.p.class("oa-pp-inspector-sub").children(
          linkedMilestone?.summary ?? linkedProject?.publicSummary ?? node.subtitle
        ),
        h.div.class("oa-pp-inspector-list").children(
          h.div.class("oa-pp-inspector-row").children(
            h.span.class("oa-pp-inspector-key").children("Team"),
            h.span.class("oa-pp-inspector-val").children(node.teamSlug)
          ),
          node.issueNumber !== null
            ? h.div.class("oa-pp-inspector-row").children(
                h.span.class("oa-pp-inspector-key").children("GitHub Issue"),
                h.span.class("oa-pp-inspector-val").children(`#${node.issueNumber}`)
              )
            : null,
          node.commitSha !== null
            ? h.div.class("oa-pp-inspector-row").children(
                h.span.class("oa-pp-inspector-key").children("Verified Commit"),
                h.span.class("oa-pp-inspector-val").children(node.commitSha.slice(0, 10))
              )
            : null,
          edges.length > 0
            ? h.div.class("oa-pp-inspector-row").children(
                h.span.class("oa-pp-inspector-key").children("Connected"),
                h.span.class("oa-pp-inspector-val").children(
                  edges
                    .slice(0, 3)
                    .map((e) => {
                      const otherId = e.from === node.id ? e.to : e.from
                      return nodeLabelById.get(otherId) ?? e.label
                    })
                    .join(" · ")
                )
              )
            : null
        )
      ),
      h.div.class("oa-pp-hero-actions").children(
        ButtonLink(h, {
          href: node.href,
          external: isExternal,
          variant: "solid",
          color: "primary",
          size: "sm",
          block: true,
          children: [
            isExternal
              ? "Open on GitHub"
              : node.kind === "team"
                ? "Open Team Page"
                : "Open Project Page",
            Icon(h, { name: isExternal ? "external-link" : "arrow-right", size: 13 })
          ]
        })
      )
    )
}

const renderObservatory = (
  h: Html.H<PublicProjectsPageMsg>,
  model: PublicProjectsPageModel,
  graph: PublicProjectGraphPayload,
  hostId: string,
  title: string
) => {
  const defaultNode =
    graph.nodes.find((n) => n.id === model.selectedNodeId) ??
    graph.nodes.find((n) => n.projectSlug === CANONICAL_ERGO_PROJECT_SLUG && n.kind === "project") ??
    graph.nodes.find((n) => n.kind === "project") ??
    graph.nodes[0] ??
    null

  const connectedEdges = defaultNode
    ? graph.edges.filter((e) => e.from === defaultNode.id || e.to === defaultNode.id)
    : []

  const existingEntry = Graph3dHostRegistry.get(hostId)
  Graph3dHostRegistry.set(hostId, {
    graph,
    selectedNodeId: defaultNode?.id ?? null,
    mounted: existingEntry?.mounted ?? null
  })
  if (existingEntry?.mounted && defaultNode) {
    existingEntry.mounted.selectNodeById(defaultNode.id)
  }

  return h.section
    .class("oa-pp-observatory")
    .attrs({ "data-testid": "public-project-observatory" })
    .children(
      h.div.class("oa-pp-obs-bar").children(
        h.div.class("oa-pp-obs-title").children(
          Icon(h, { name: "layers", size: 14 }),
          h.span.children(title),
          Badge(h, {
            color: "info",
            variant: "soft",
            size: "sm",
            children: model.graphMode === "3d" ? model.backendLabel : "2D TREE"
          }),
          Badge(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            children: `${graph.nodes.length} nodes · ${graph.edges.length} edges`
          })
        ),
        h.div.class("oa-pp-obs-controls").children(
          Button(h, {
            size: "xs",
            variant: model.graphMode === "3d" ? "solid" : "outline",
            color: model.graphMode === "3d" ? "primary" : "secondary",
            attrs: { "data-testid": "public-graph-mode-3d" },
            onClick: PublicProjectsPageMsg.SetGraphMode({ mode: "3d" }),
            children: [Icon(h, { name: "box", size: 12 }), "3D Topology"]
          }),
          Button(h, {
            size: "xs",
            variant: model.graphMode === "tree" ? "solid" : "outline",
            color: model.graphMode === "tree" ? "primary" : "secondary",
            attrs: { "data-testid": "public-graph-mode-tree" },
            onClick: PublicProjectsPageMsg.SetGraphMode({ mode: "tree" }),
            children: [Icon(h, { name: "git-fork", size: 12 }), "2D Tree"]
          }),
          model.graphMode === "3d"
            ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": "public-graph-reset-camera" },
                onClick: PublicProjectsPageMsg.ResetCamera(),
                children: [Icon(h, { name: "rotate-ccw", size: 12 }), "Reset View"]
              })
            : null
        )
      ),
      h.div.class("oa-pp-obs-body").children(
        h.div.class("oa-pp-obs-viewport").children(
          model.graphMode === "3d"
            ? [
                h.div
                  .class("oa-pg3d-host")
                  .attrs({
                    id: hostId,
                    "data-testid": "public-graph-3d-host"
                  })
                  .children(),
                h.div.class("oa-pp-obs-hud-hint").children(
                  "Drag to orbit · Scroll to zoom · Click any node to inspect"
                )
              ]
            : renderTreeFallback(h, graph, defaultNode?.id ?? null)
        ),
        renderNodeInspector(h, defaultNode, connectedEdges, graph)
      ),
      h.div.class("oa-pp-legend").children(
        h.span.class("oa-pp-legend-item").children(
          h.span.class("oa-pp-swatch oa-pp-swatch--team").children(),
          "Team Root"
        ),
        h.span.class("oa-pp-legend-item").children(
          h.span.class("oa-pp-swatch oa-pp-swatch--active").children(),
          "Active Project / Milestone"
        ),
        h.span.class("oa-pp-legend-item").children(
          h.span.class("oa-pp-swatch oa-pp-swatch--done").children(),
          "Shipped & Verified"
        ),
        h.span.class("oa-pp-legend-item").children(
          h.span.class("oa-pp-swatch oa-pp-swatch--planned").children(),
          "Planned Next"
        )
      )
    )
}

const renderProjectCard = (
  h: Html.H<PublicProjectsPageMsg>,
  project: PublicProjectSummary
) => {
  const pct =
    project.milestonesTotal > 0
      ? Math.round((project.milestonesCompleted / project.milestonesTotal) * 100)
      : 0
  return h.a
    .key(`${project.teamSlug}/${project.slug}`)
    .class("oa-pp-project-card")
    .attrs({
      href: publicProjectHref(project.teamSlug, project.slug),
      "data-testid": `public-project-card-${project.slug}`
    })
    .children(
      h.div.class("oa-pp-milestone-head").children(
        h.span.class("oa-pp-status-pill").children(
          h.span.class("oa-pp-status-pulse").children(),
          project.statusLabel
        ),
        Badge(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          children: project.license
        })
      ),
      h.h3.class("oa-pp-milestone-title").children(project.name),
      h.p.class("oa-pp-milestone-summary").children(project.publicSummary || project.description),
      project.milestonesTotal > 0
        ? h.div.class("oa-pp-progress-bar").children(
            ...project.milestones.map((m) =>
              h.span
                .key(m.key)
                .class(`oa-pp-progress-seg oa-pp-progress-seg--${m.status}`)
                .children()
            )
          )
        : null,
      h.div.class("oa-pp-milestone-footer").children(
        h.span.class("oa-pp-feed-meta").children(
          `${project.milestonesCompleted}/${project.milestonesTotal} milestones (${pct}%)`
        ),
        project.parentProjectSlug
          ? h.span.class("oa-pp-path-pill").children(`sub-project of ${project.parentProjectSlug}`)
          : null,
        h.span.class("oa-pp-feed-meta").children(`Owner: ${project.ownerDisplayName}`)
      )
    )
}

const renderDirectoryContent = (
  h: Html.H<PublicProjectsPageMsg>,
  model: PublicProjectsPageModel,
  graph: PublicProjectGraphPayload
) => {
  const ergo = graph.projects.find((p) => p.slug === CANONICAL_ERGO_PROJECT_SLUG) ?? graph.projects[0]
  return h.main.class("oa-pp-main").attrs({ "data-testid": "public-projects-directory" }).children(
    h.section.class("oa-pp-hero").children(
      h.div.class("oa-pp-breadcrumbs").children(
        h.span.class("oa-pp-crumb-current").children("Public Projects Observatory")
      ),
      h.div.class("oa-pp-hero-top").children(
        h.div.class("oa-pp-hero-copy").children(
          h.div.class("oa-pp-pill-row").children(
            h.span.class("oa-pp-status-pill").children(
              h.span.class("oa-pp-status-pulse").children(),
              "OPEN ENGINEERING · READ-ONLY"
            ),
            h.span.class("oa-pp-meta-chip").children(
              `${graph.teams.length} public team${graph.teams.length === 1 ? "" : "s"}`
            ),
            h.span.class("oa-pp-meta-chip").children(`${graph.projects.length} public projects`)
          ),
          h.h1.class("oa-pp-title").children("Follow OpenAgents Engineering Live"),
          h.p.class("oa-pp-subtitle").children(
            "Inspect live public teams, hierarchical project trees, shipped milestones, tracked GitHub issues, and real commits — built in the open by humans and coding agents."
          )
        ),
        ergo
          ? h.div.class("oa-pp-hero-actions").children(
              ButtonLink(h, {
                href: publicProjectHref(ergo.teamSlug, ergo.slug),
                variant: "solid",
                color: "primary",
                size: "sm",
                children: [
                  "Inspect Ergo 1.1T Flagship",
                  Icon(h, { name: "arrow-right", size: 14 })
                ]
              }),
              ButtonLink(h, {
                href: "/p/index.md",
                native: true,
                variant: "outline",
                color: "secondary",
                size: "sm",
                attrs: { "data-native-nav": "true" },
                children: [Icon(h, { name: "file-text", size: 14 }), "Agent index.md"]
              })
            )
          : null
      )
    ),
    renderObservatory(
      h,
      model,
      graph,
      "oa-public-graph-directory",
      "ECOSYSTEM TOPOLOGY · EFFECT-3D"
    ),
    h.section.class("oa-pp-section").children(
      h.div.class("oa-pp-section-header").children(
        h.div.class("oa-pp-section-title-group").children(
          h.span.class("oa-pp-kicker").children("PUBLIC TEAMS & PROJECTS"),
          h.h2.class("oa-pp-section-title").children("Active Public Workspaces")
        )
      ),
      h.div.class("oa-pp-cards-grid").children(
        ...graph.projects.map((project) => renderProjectCard(h, project))
      )
    )
  )
}

const renderTeamContent = (
  h: Html.H<PublicProjectsPageMsg>,
  model: PublicProjectsPageModel,
  detail: PublicTeamDetailPayload
) => {
  const { team, projects, graph } = detail
  return h.main.class("oa-pp-main").attrs({ "data-testid": "public-team-page" }).children(
    h.section.class("oa-pp-hero").children(
      h.div.class("oa-pp-breadcrumbs").children(
        h.a
          .class("oa-pp-crumb-link")
          .attrs({ href: AppRoute.print(AppRoute.PublicProjectsIndex()) })
          .children("Public Projects"),
        h.span.children("/"),
        h.span.class("oa-pp-crumb-current").children(team.name)
      ),
      h.div.class("oa-pp-hero-top").children(
        h.div.class("oa-pp-hero-copy").children(
          h.div.class("oa-pp-pill-row").children(
            h.span.class("oa-pp-status-pill").children(
              h.span.class("oa-pp-status-pulse").children(),
              "PUBLIC TEAM"
            ),
            h.span.class("oa-pp-meta-chip").children(`Owner: ${team.ownerDisplayName}`),
            h.span.class("oa-pp-meta-chip").children(`${projects.length} public projects`)
          ),
          h.h1.class("oa-pp-title").children(team.name),
          h.p.class("oa-pp-subtitle").children(team.publicDescription || team.description)
        ),
        h.div.class("oa-pp-hero-actions").children(
          ...team.publicLinks.map((link) =>
            ButtonLink(h, {
              href: link.url,
              external: link.url.startsWith("http"),
              variant: "outline",
              color: "secondary",
              size: "sm",
              children: [link.label, Icon(h, { name: "external-link", size: 13 })]
            })
          )
        )
      )
    ),
    renderObservatory(
      h,
      model,
      graph,
      `oa-public-graph-team-${team.slug}`,
      `${team.name.toUpperCase()} PROJECT TREE · EFFECT-3D`
    ),
    h.section.class("oa-pp-section").children(
      h.div.class("oa-pp-section-header").children(
        h.div.class("oa-pp-section-title-group").children(
          h.span.class("oa-pp-kicker").children("FOLLOW-ALONG PROJECTS"),
          h.h2.class("oa-pp-section-title").children(`${team.name} Public Initiatives`)
        )
      ),
      h.div.class("oa-pp-cards-grid").children(
        ...projects.map((project) => renderProjectCard(h, project))
      )
    )
  )
}

const renderProjectContent = (
  h: Html.H<PublicProjectsPageMsg>,
  model: PublicProjectsPageModel,
  detail: PublicProjectDetailPayload
) => {
  const {
    team,
    project,
    parentProject,
    childProjects,
    milestones,
    issues,
    commits,
    buildRuns,
    telemetry,
    planMarkdown,
    graph,
    githubLiveSynced
  } = detail

  const mdHref = publicProjectMarkdownHref(team.slug, project.slug)
  const shareUrl = `https://openagents.com${publicProjectHref(team.slug, project.slug)}`
  const trackingIssueUrl =
    project.issueQuery?.trackingIssueNumber && project.githubRepo
      ? `https://github.com/${project.githubRepo}/issues/${project.issueQuery.trackingIssueNumber}`
      : null
  const completedCount = milestones.filter((m) => m.status === "completed").length
  const pct = milestones.length > 0 ? Math.round((completedCount / milestones.length) * 100) : 0

  return h.main.class("oa-pp-main").attrs({ "data-testid": "public-project-page" }).children(
    h.section.class("oa-pp-hero").children(
      h.div.class("oa-pp-breadcrumbs").children(
        h.a
          .class("oa-pp-crumb-link")
          .attrs({ href: AppRoute.print(AppRoute.PublicProjectsIndex()) })
          .children("Public Projects"),
        h.span.children("/"),
        h.a
          .class("oa-pp-crumb-link")
          .attrs({ href: publicTeamHref(team.slug) })
          .children(team.name),
        parentProject
          ? [
              h.span.children("/"),
              h.a
                .class("oa-pp-crumb-link")
                .attrs({ href: publicProjectHref(team.slug, parentProject.slug) })
                .children(parentProject.name)
            ]
          : null,
        h.span.children("/"),
        h.span.class("oa-pp-crumb-current").children(project.slug)
      ),
      h.div.class("oa-pp-hero-top").children(
        h.div.class("oa-pp-hero-copy").children(
          h.div.class("oa-pp-pill-row").children(
            h.span.class("oa-pp-status-pill").children(
              h.span.class("oa-pp-status-pulse").children(),
              project.statusLabel
            ),
            h.span.class("oa-pp-meta-chip").children(`Owner: ${project.ownerDisplayName}`),
            h.span.class("oa-pp-meta-chip").children(project.license),
            h.span
              .class(
                githubLiveSynced
                  ? "oa-pp-meta-chip oa-pp-meta-chip--live"
                  : "oa-pp-meta-chip"
              )
              .children(githubLiveSynced ? "LIVE GITHUB SYNC" : "SYNCED TO MAIN")
          ),
          h.h1
            .class("oa-pp-title")
            .attrs({ "data-testid": "public-project-title" })
            .children(project.name),
          h.p.class("oa-pp-subtitle").children(project.publicSummary || project.description)
        ),
        h.div.class("oa-pp-hero-actions").children(
          trackingIssueUrl
            ? ButtonLink(h, {
                href: trackingIssueUrl,
                external: true,
                variant: "solid",
                color: "primary",
                size: "sm",
                children: [
                  `Tracking Epic #${project.issueQuery?.trackingIssueNumber}`,
                  Icon(h, { name: "external-link", size: 13 })
                ]
              })
            : null,
          project.githubRepo
            ? ButtonLink(h, {
                href: `https://github.com/${project.githubRepo}`,
                external: true,
                variant: "outline",
                color: "secondary",
                size: "sm",
                children: [Icon(h, { name: "code", size: 13 }), project.githubRepo]
              })
            : null,
          ButtonLink(h, {
            href: mdHref,
            native: true,
            variant: "outline",
            color: "secondary",
            size: "sm",
            attrs: { "data-native-nav": "true", "data-testid": "public-project-md-link" },
            children: [Icon(h, { name: "file-text", size: 13 }), "index.md"]
          }),
          CopyButton(h, {
            key: `copy-${project.slug}`,
            props: {
              copyValue: shareUrl,
              label: "Share URL",
              size: "sm",
              variant: "ghost"
            }
          })
        )
      )
    ),

    telemetry.length > 0
      ? h.section
          .class("oa-pp-telemetry-grid")
          .attrs({ "data-testid": "public-project-telemetry" })
          .children(
            ...telemetry.map((stat) =>
              h.div
                .key(stat.label)
                .class(`oa-pp-stat-card oa-pp-stat-card--${stat.tone}`)
                .children(
                  h.span.class("oa-pp-stat-label").children(stat.label),
                  h.span.class("oa-pp-stat-value").children(stat.value),
                  h.span.class("oa-pp-stat-detail").children(stat.detail)
                )
            )
          )
      : null,

    renderObservatory(
      h,
      model,
      graph,
      `oa-public-graph-${team.slug}-${project.slug}`,
      `${project.name.toUpperCase()} · 3D TOPOLOGY`
    ),

    milestones.length > 0
      ? h.section
          .class("oa-pp-section")
          .attrs({ "data-testid": "public-project-milestones" })
          .children(
            h.div.class("oa-pp-section-header").children(
              h.div.class("oa-pp-section-title-group").children(
                h.span.class("oa-pp-kicker").children("EXECUTION ROADMAP"),
                h.h2.class("oa-pp-section-title").children(
                  `Milestones — ${pct}% Complete (${completedCount}/${milestones.length} Shipped)`
                )
              ),
              project.dependencies.length > 0
                ? h.div.class("oa-pp-pill-row").children(
                    ...project.dependencies.map((dep) =>
                      h.span
                        .key(dep.targetProjectSlug)
                        .class("oa-pp-path-pill")
                        .children(`Dependency: ${dep.targetLabel}`)
                    )
                  )
                : null
            ),
            h.div.class("oa-pp-progress-bar").children(
              ...milestones.map((m) =>
                h.span
                  .key(m.key)
                  .class(`oa-pp-progress-seg oa-pp-progress-seg--${m.status}`)
                  .children()
              )
            ),
            h.div.class("oa-pp-milestones-grid").children(
              ...milestones.map((m) =>
                h.article
                  .key(m.key)
                  .class(`oa-pp-milestone-card oa-pp-milestone-card--${m.status}`)
                  .attrs({ id: m.key, "data-testid": `public-milestone-${m.key}` })
                  .children(
                    h.div.class("oa-pp-milestone-head").children(
                      h.span
                        .class(`oa-pp-milestone-status oa-pp-milestone-status--${m.status}`)
                        .children(
                          Icon(h, {
                            name:
                              m.status === "completed"
                                ? "check-circle"
                                : m.status === "active"
                                  ? "activity"
                                  : "circle",
                            size: 13
                          }),
                          m.status === "completed"
                            ? "SHIPPED & VERIFIED"
                            : m.status === "active"
                              ? "IN PROGRESS NOW"
                              : "PLANNED"
                        ),
                      m.needsProject
                        ? h.span.class("oa-pp-path-pill").children(`needs: ${m.needsProject}`)
                        : null
                    ),
                    h.h3.class("oa-pp-milestone-title").children(m.title),
                    h.p.class("oa-pp-milestone-summary").children(m.summary),
                    (m.deliverables ?? []).length > 0
                      ? h.ul.class("oa-pp-deliverables").children(
                          ...(m.deliverables ?? []).map((d, idx) =>
                            h.li.key(`${m.key}-d-${idx}`).children(d)
                          )
                        )
                      : null,
                    h.div.class("oa-pp-milestone-footer").children(
                      m.issueNumber && project.githubRepo
                        ? h.a
                            .class("oa-pp-code-link")
                            .attrs({
                              href: `https://github.com/${project.githubRepo}/issues/${m.issueNumber}`,
                              target: "_blank",
                              rel: "noopener noreferrer"
                            })
                            .children(`#${m.issueNumber}`, Icon(h, { name: "external-link", size: 11 }))
                        : null,
                      m.commitSha && project.githubRepo
                        ? h.a
                            .class("oa-pp-code-link")
                            .attrs({
                              href: `https://github.com/${project.githubRepo}/commit/${m.commitSha}`,
                              target: "_blank",
                              rel: "noopener noreferrer"
                            })
                            .children(
                              Icon(h, { name: "git-commit", size: 11 }),
                              m.commitSha.slice(0, 10)
                            )
                        : null
                    )
                  )
              )
            )
          )
      : null,

    h.div.class("oa-pp-two-col").children(
      h.section.class("oa-pp-section").attrs({ "data-testid": "public-project-issues" }).children(
        h.div.class("oa-pp-section-header").children(
          h.div.class("oa-pp-section-title-group").children(
            h.span.class("oa-pp-kicker").children("GITHUB ISSUE TRACKER"),
            h.h2.class("oa-pp-section-title").children(`Tracked Issues (${issues.length})`)
          )
        ),
        issues.length > 0
          ? h.div.class("oa-pp-feed-list").children(
              ...issues.map((issue) =>
                h.a
                  .key(`issue-${issue.number}`)
                  .class("oa-pp-feed-item")
                  .attrs({
                    href: issue.url,
                    target: "_blank",
                    rel: "noopener noreferrer"
                  })
                  .children(
                    h.div.class("oa-pp-feed-top").children(
                      h.span.class("oa-pp-issue-num").children(
                        issue.isUmbrella ? `#${issue.number} · EPIC` : `#${issue.number}`
                      ),
                      h.span
                        .class(`oa-pp-state-pill oa-pp-state-pill--${issue.state}`)
                        .children(issue.state)
                    ),
                    h.span.class("oa-pp-feed-title").children(issue.title),
                    h.div.class("oa-pp-feed-meta").children(
                      ...issue.labels.slice(0, 4).map((lbl) =>
                        h.span.key(lbl).class("oa-pp-path-pill").children(lbl)
                      ),
                      issue.updatedAt
                        ? h.span.children(`Updated ${formatShortDate(issue.updatedAt)}`)
                        : null
                    )
                  )
              )
            )
          : EmptyMessage(h, {
              title: "No linked issues yet",
              description: "Attach issue numbers or labels in project settings to mirror GitHub progress."
            })
      ),

      h.section.class("oa-pp-section").attrs({ "data-testid": "public-project-commits" }).children(
        h.div.class("oa-pp-section-header").children(
          h.div.class("oa-pp-section-title-group").children(
            h.span.class("oa-pp-kicker").children("SCOPED REPOSITORY LOG"),
            h.h2.class("oa-pp-section-title").children(`Live Commits (${commits.length})`)
          )
        ),
        commits.length > 0
          ? h.div.class("oa-pp-feed-list").children(
              ...commits.map((commit) =>
                h.a
                  .key(commit.sha)
                  .class("oa-pp-feed-item")
                  .attrs({
                    href: commit.url,
                    target: "_blank",
                    rel: "noopener noreferrer"
                  })
                  .children(
                    h.div.class("oa-pp-feed-top").children(
                      h.span.class("oa-pp-issue-num").children(commit.shortSha),
                      h.span.class("oa-pp-feed-meta").children(
                        `${commit.author} · ${formatShortDate(commit.date)}`
                      )
                    ),
                    h.span.class("oa-pp-feed-title").children(commit.headline),
                    commit.paths.length > 0
                      ? h.div.class("oa-pp-feed-meta").children(
                          ...commit.paths.slice(0, 4).map((p) =>
                            h.span.key(p).class("oa-pp-path-pill").children(p)
                          )
                        )
                      : null
                  )
              )
            )
          : EmptyMessage(h, {
              title: "No scoped commits yet",
              description: "Commits touching tracked paths appear here automatically."
            })
      )
    ),

    buildRuns.length > 0
      ? h.section
          .class("oa-pp-section")
          .attrs({ "data-testid": "public-project-build-runs" })
          .children(
            h.div.class("oa-pp-section-header").children(
              h.div.class("oa-pp-section-title-group").children(
                h.span.class("oa-pp-kicker").children("VERIFIED AGENT EXECUTION RECEIPTS"),
                h.h2.class("oa-pp-section-title").children("Published Agent Build Runs")
              )
            ),
            h.div.class("oa-pp-cards-grid").children(
              ...buildRuns.map((run) =>
                h.article.key(run.id).class("oa-pp-run-card").children(
                  h.div.class("oa-pp-milestone-head").children(
                    Badge(h, {
                      color: run.status === "verified" ? "success" : "info",
                      variant: "soft",
                      size: "sm",
                      children: run.status.toUpperCase()
                    }),
                    h.span.class("oa-pp-feed-meta").children(run.durationLabel)
                  ),
                  h.h3.class("oa-pp-milestone-title").children(run.title),
                  h.p.class("oa-pp-milestone-summary").children(run.summary),
                  h.div.class("oa-pp-verify-line").children(
                    Icon(h, { name: "check-circle", size: 14 }),
                    h.span.children(run.verificationSummary)
                  ),
                  h.div.class("oa-pp-feed-meta").children(
                    ...run.filesTouched.slice(0, 4).map((f) =>
                      h.span.key(f).class("oa-pp-path-pill").children(f)
                    )
                  )
                )
              )
            )
          )
      : null,

    childProjects.length > 0
      ? h.section.class("oa-pp-section").children(
          h.div.class("oa-pp-section-header").children(
            h.div.class("oa-pp-section-title-group").children(
              h.span.class("oa-pp-kicker").children("CHILD INITIATIVES"),
              h.h2.class("oa-pp-section-title").children("Sub-Projects")
            )
          ),
          h.div.class("oa-pp-cards-grid").children(
            ...childProjects.map((child) => renderProjectCard(h, child))
          )
        )
      : null,

    h.section.class("oa-pp-section").attrs({ "data-testid": "public-project-plan" }).children(
      h.div.class("oa-pp-section-header").children(
        h.div.class("oa-pp-section-title-group").children(
          h.span.class("oa-pp-kicker").children("LIVING ENGINEERING SPEC"),
          h.h2.class("oa-pp-section-title").children("Plan & Architecture")
        ),
        project.trackedPaths.length > 0
          ? h.div.class("oa-pp-pill-row").children(
              ...project.trackedPaths.slice(0, 5).map((p) =>
                h.span.key(p).class("oa-pp-path-pill").children(p)
              )
            )
          : null
      ),
      h.div.class("oa-pp-plan-markdown").children(
        MarkdownView(h, { content: planMarkdown })
      )
    ),

    h.section.class("oa-pp-agent-mirror").children(
      h.div.class("oa-pp-section-title-group").children(
        h.span.class("oa-pp-kicker").children("AGENT-READY MIRROR"),
        h.h3.class("oa-pp-milestone-title").children("Read this entire project as clean Markdown"),
        h.p.class("oa-pp-milestone-summary").children(
          "Every public OpenAgents project serves a zero-auth, allowlist-projected Markdown snapshot for coding agents and scripts."
        )
      ),
      h.div.class("oa-pp-hero-actions").children(
        h.code.class("oa-pp-curl-snippet").children(`curl -sL https://openagents.com${mdHref}`),
        ButtonLink(h, {
          href: mdHref,
          native: true,
          variant: "solid",
          color: "primary",
          size: "sm",
          attrs: { "data-native-nav": "true" },
          children: [Icon(h, { name: "file-text", size: 13 }), "Open index.md"]
        })
      )
    )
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
  init: initialPageModel,
  subscriptions: ($) =>
    $.model.graphMode === "3d"
      ? [makeGraph3dSubscription("oa-public-graph-directory", "directory", $.model.resetTick)]
      : [],
  update: sharedUpdate,
  view: (h, model) => {
    const body = AsyncResult.isSuccess(h.queries.graph)
      ? renderDirectoryContent(h, model, h.queries.graph.value)
      : AsyncResult.isFailure(h.queries.graph)
        ? h.main.class("oa-pp-main").children(
            EmptyMessage(h, {
              title: "Unable to load public projects",
              description: "Please retry in a moment or inspect /p/index.md directly."
            })
          )
        : h.main.class("oa-pp-main").children(
            h.div.class("oa-pp-section").children(LoadingIndicator(h, { size: 22 }))
          )
    return h.div.class("oa-pp-shell").attrs({ "data-testid": "public-projects-shell" }).children(
      renderTopbar(h, { mode: "directory" }),
      body
    )
  }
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
  init: initialPageModel,
  subscriptions: ($) =>
    $.model.graphMode === "3d"
      ? [
          makeGraph3dSubscription(
            `oa-public-graph-team-${$.props.teamSlug}`,
            `team:${$.props.teamSlug}`,
            $.model.resetTick
          )
        ]
      : [],
  update: sharedUpdate,
  view: (h, model) => {
    const teamSlug = h.props.teamSlug
    const body = AsyncResult.isSuccess(h.queries.team)
      ? renderTeamContent(h, model, h.queries.team.value)
      : AsyncResult.isFailure(h.queries.team)
        ? h.main.class("oa-pp-main").children(
            EmptyMessage(h, {
              title: "Public team not found",
              description: `Team "${teamSlug}" is either private or does not exist.`,
              actions: ButtonLink(h, {
                href: AppRoute.print(AppRoute.PublicProjectsIndex()),
                variant: "solid",
                color: "primary",
                size: "sm",
                children: "Browse Public Projects"
              })
            })
          )
        : h.main.class("oa-pp-main").children(
            h.div.class("oa-pp-section").children(LoadingIndicator(h, { size: 22 }))
          )
    return h.div.class("oa-pp-shell").attrs({ "data-testid": "public-projects-shell" }).children(
      renderTopbar(h, { mode: "team", teamSlug }),
      body
    )
  }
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
  init: initialPageModel,
  subscriptions: ($) =>
    $.model.graphMode === "3d"
      ? [
          makeGraph3dSubscription(
            `oa-public-graph-${$.props.teamSlug}-${$.props.projectSlug}`,
            `project:${$.props.teamSlug}/${$.props.projectSlug}`,
            $.model.resetTick
          )
        ]
      : [],
  update: sharedUpdate,
  view: (h, model) => {
    const { teamSlug, projectSlug } = h.props
    const body = AsyncResult.isSuccess(h.queries.project)
      ? renderProjectContent(h, model, h.queries.project.value)
      : AsyncResult.isFailure(h.queries.project)
        ? h.main.class("oa-pp-main").children(
            EmptyMessage(h, {
              title: "Public project not found",
              description: `Project "${teamSlug}/${projectSlug}" is either private or does not exist.`,
              actions: ButtonLink(h, {
                href: AppRoute.print(AppRoute.PublicProjectsIndex()),
                variant: "solid",
                color: "primary",
                size: "sm",
                children: "Browse Public Projects"
              })
            })
          )
        : h.main.class("oa-pp-main").children(
            h.div.class("oa-pp-section").children(LoadingIndicator(h, { size: 22 }))
          )
    return h.div.class("oa-pp-shell").attrs({ "data-testid": "public-projects-shell" }).children(
      renderTopbar(h, { mode: "project", teamSlug, projectSlug }),
      body
    )
  }
})
