import { Effect } from "effect"
import type {
  ProjectMcpAuthChallenge,
  ProjectMcpConnectorSummary,
  ProjectMcpToolSummary
} from "@openagentsinc/shared/project-connectors.ts"
import { control, defineStories } from "../library/story.ts"
import { ProjectConnectorsPanel } from "./ProjectConnectorsPanel.ts"

const connectors: ReadonlyArray<ProjectMcpConnectorSummary> = [
  {
    id: "sentry",
    name: "Sentry",
    url: "https://mcp.sentry.dev/mcp",
    enabled: true,
    authMode: "oauth",
    hasToken: true
  },
  {
    id: "linear",
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    enabled: true,
    authMode: "oauth",
    hasToken: false
  },
  {
    id: "internal-docs",
    name: "Internal Docs",
    url: "https://docs.example.com/mcp",
    enabled: true,
    authMode: "bearer",
    hasToken: false
  }
]

const tools: ReadonlyArray<ProjectMcpToolSummary> = [
  {
    connectorId: "sentry",
    connectorName: "Sentry",
    qualifiedName: "sentry__list_issues",
    name: "list_issues",
    description: "List unresolved issues for a project.",
    protocolVersion: "2026-07-28"
  },
  {
    connectorId: "sentry",
    connectorName: "Sentry",
    qualifiedName: "sentry__get_issue",
    name: "get_issue",
    description: "Fetch the stack trace of one issue.",
    protocolVersion: "2026-07-28"
  }
]

const challenges: ReadonlyArray<ProjectMcpAuthChallenge> = [
  {
    connectorId: "linear",
    connectorName: "Linear",
    authorizeUrl: "https://linear.app/oauth/authorize",
    reason: "Log in to Linear to read issues."
  }
]

export default defineStories({
  group: "Screens",
  title: "ProjectConnectorsPanel",
  spec: "COMPONENT-LIBRARY.md#428-settingssection",
  status: "draft",
  tokens: ["--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted", "--oa-sem-ok", "--oa-sem-warn"],
  args: {
    state: control.select(["empty", "mixed"], "mixed")
  },
  render: (h, args, ctx) => {
    const mixed = args.state === "mixed"
    return h.div.style({ width: "100%", maxWidth: "640px" }).children(
      ProjectConnectorsPanel(h, {
        key: ctx.key,
        props: {
          projectId: "prj_story",
          legacyConnectors: [],
          mcpConnectors: mixed ? connectors : [],
          mcpTools: mixed ? tools : [],
          authChallenges: mixed ? challenges : [],
          loadingTools: false,
          busyConnectorId: null,
          error: null,
          notice: null
        },
        onEmit: {
          RequestedUpsertMcpConnector: ({ name }) => ctx.action("Save", name),
          RequestedDeleteMcpConnector: ({ connectorId }) => ctx.action("Disconnect", connectorId),
          RequestedStartOAuth: ({ connectorId }) => ctx.action("Log in", connectorId),
          RequestedRefreshTools: () => ctx.action("Refresh", ""),
          RequestedToggleLegacyConnector: ({ slug }) => ctx.action("Connect", slug)
        }
      })
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.testId("connector-card-sentry")).toExist()
          yield* play.expect(Locator.text("2 tools")).toExist()
          yield* play.expect(Locator.testId("connector-authorize-linear")).toExist()
        })
    },
    Empty: { args: { state: "empty" } },
    Matrix: { matrix: { state: "*" } }
  },
  // The Discover list: every catalog connector with one action, the search
  // field, the view switch and the closed menus of the connected rows.
  budget: { words: 60 }
})
