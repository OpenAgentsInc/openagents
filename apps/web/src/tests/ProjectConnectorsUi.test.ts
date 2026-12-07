// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  ProjectConnectorsPanel,
  ProjectConnectorsPanelEvents,
  ProjectConnectorsPanelProps
} from "@openagentsinc/ui/workbench"
import {
  CONNECTOR_CATALOG,
  findConnectorCatalogEntry,
  mcpConnectorHasToken,
  normalizeProjectMcpConnectorSummary,
  ProjectMcpAuthChallenge,
  ProjectMcpConnectorSummary,
  ProjectMcpToolSummary,
  validateMcpEndpointUrl
} from "@openagentsinc/shared/project-connectors.ts"

const baseProps = (
  overrides?: Partial<ProjectConnectorsPanelProps>
): ProjectConnectorsPanelProps => ({
  projectId: "prj_mcp_ui_test",
  legacyConnectors: [],
  mcpConnectors: [],
  mcpTools: [],
  authChallenges: [],
  loadingTools: false,
  busyConnectorId: null,
  error: null,
  notice: null,
  ...overrides
})

const openAdvanced = Locator.inside(
  Locator.testId("advanced-connectors-prj_mcp_ui_test"),
  Locator.className("oa-advanced-trigger")
)

const makePlayHost = (
  props: ProjectConnectorsPanelProps,
  captured: Array<ProjectConnectorsPanelEvents>
) => {
  const HostMessage = UiSchema.TaggedEnum({
    ForwardedEvent: { event: ProjectConnectorsPanelEvents }
  })
  return Html.component({
    name: "ProjectConnectorsPanelTestHost",
    model: Schema.Struct({}),
    message: HostMessage
  }).make({
    init: () => ({}),
    update: {
      ForwardedEvent: ($, { event }) => {
        captured.push(event)
        return $.model
      }
    },
    view: (h) =>
      ProjectConnectorsPanel(h, {
        props,
        onEmit: {
          RequestedUpsertMcpConnector: (payload) =>
            HostMessage.ForwardedEvent({
              event: ProjectConnectorsPanelEvents.RequestedUpsertMcpConnector(payload)
            }),
          RequestedDeleteMcpConnector: (payload) =>
            HostMessage.ForwardedEvent({
              event: ProjectConnectorsPanelEvents.RequestedDeleteMcpConnector(payload)
            }),
          RequestedStartOAuth: (payload) =>
            HostMessage.ForwardedEvent({
              event: ProjectConnectorsPanelEvents.RequestedStartOAuth(payload)
            }),
          RequestedRefreshTools: (payload) =>
            HostMessage.ForwardedEvent({
              event: ProjectConnectorsPanelEvents.RequestedRefreshTools(payload)
            }),
          RequestedToggleLegacyConnector: (payload) =>
            HostMessage.ForwardedEvent({
              event: ProjectConnectorsPanelEvents.RequestedToggleLegacyConnector(payload)
            })
        }
      })
  })
}

describe("Project Connectors Shared Schemas & URL Policy", () => {
  it("populates well-known hosted MCP endpoints on catalog entries while keeping existing helpers", () => {
    expect(findConnectorCatalogEntry("sentry")?.defaultMcpUrl).toBe("https://mcp.sentry.dev/mcp")
    expect(findConnectorCatalogEntry("linear")?.defaultMcpUrl).toBe("https://mcp.linear.app/mcp")
    expect(findConnectorCatalogEntry("stripe")?.defaultMcpUrl).toBe("https://mcp.stripe.com")
    expect(findConnectorCatalogEntry("vercel")?.defaultMcpUrl).toBe("https://mcp.vercel.com")
    expect(findConnectorCatalogEntry("posthog")?.defaultMcpUrl).toBe("https://mcp.posthog.com/mcp")
    expect(findConnectorCatalogEntry("cloudflare")?.defaultMcpUrl).toBe(
      "https://docs.mcp.cloudflare.com/mcp"
    )
    expect(findConnectorCatalogEntry("notion")?.defaultMcpUrl).toBe("https://mcp.notion.com/mcp")
    expect(findConnectorCatalogEntry("figma")?.defaultMcpUrl).toBe("https://mcp.figma.com/mcp")
    expect(findConnectorCatalogEntry("github")?.defaultMcpUrl).toBe(
      "https://api.githubcopilot.com/mcp/"
    )
    expect(CONNECTOR_CATALOG.length).toBeGreaterThanOrEqual(15)
  })

  it("validates HTTPS and localhost MCP URLs and rejects insecure remote HTTP URLs", () => {
    expect(validateMcpEndpointUrl("https://mcp.sentry.dev/mcp").ok).toBe(true)
    expect(validateMcpEndpointUrl("http://localhost:8787/mcp").ok).toBe(true)
    expect(validateMcpEndpointUrl("http://127.0.0.1:4000/mcp").ok).toBe(true)

    const insecure = validateMcpEndpointUrl("http://mcp.example.com/mcp")
    expect(insecure.ok).toBe(false)

    const invalid = validateMcpEndpointUrl("not-a-url")
    expect(invalid.ok).toBe(false)

    const embedded = validateMcpEndpointUrl("https://user:pass@mcp.example.com/mcp")
    expect(embedded.ok).toBe(false)
  })

  it("decodes ProjectMcpConnectorSummary, ProjectMcpToolSummary, and ProjectMcpAuthChallenge schemas", () => {
    const normalized = normalizeProjectMcpConnectorSummary({
      id: "sentry",
      name: "Sentry",
      url: "https://mcp.sentry.dev/mcp",
      enabled: true,
      authMode: "oauth",
      hasBearerToken: false,
      hasOAuthToken: true,
      protocolPreference: "2026-07-28",
      scopes: ["org:read"]
    })
    const decodedConnector = Schema.decodeUnknownSync(ProjectMcpConnectorSummary)(normalized)
    expect(decodedConnector.hasToken).toBe(true)
    expect(mcpConnectorHasToken(decodedConnector)).toBe(true)

    const decodedTool = Schema.decodeUnknownSync(ProjectMcpToolSummary)({
      connectorId: "sentry",
      connectorName: "Sentry",
      qualifiedName: "sentry__list_issues",
      name: "list_issues",
      description: "List unresolved Sentry issues for the project.",
      protocolVersion: "2026-07-28"
    })
    expect(decodedTool.qualifiedName).toBe("sentry__list_issues")

    const decodedChallenge = Schema.decodeUnknownSync(ProjectMcpAuthChallenge)({
      connectorId: "sentry",
      connectorName: "Sentry",
      authorizeUrl: "https://sentry.io/oauth/authorize?state=abc",
      reason: "OAuth 2.1 authorization required"
    })
    expect(decodedChallenge.connectorId).toBe("sentry")
  })
})

describe("ProjectConnectorsPanel UI (HtmlScene & HtmlPlay)", () => {
  it.effect("renders Discover catalog with search and category filtering", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ProjectConnectorsPanel, baseProps())
      yield* TestClock.adjust("10 millis")

      yield* play.expect(Locator.testId("connector-card-sentry")).toExist()
      yield* play.expect(Locator.testId("connector-card-linear")).toExist()
      yield* play.expect(Locator.testId("connector-card-stripe")).toExist()
      // Categories sit in the Advanced fold
      yield* play.click(openAdvanced)
      yield* TestClock.adjust("10 millis")
      // Filter by category "Payments & billing"
      yield* play.click(Locator.testId("connector-category-payments-billing"))
      yield* play.expect(Locator.testId("connector-card-stripe")).toExist()
      yield* play.expect(Locator.testId("connector-card-sentry")).toBeAbsent()
      // Reset to All and search by keyword
      yield* play.click(Locator.testId("connector-category-all"))
      yield* play.type(Locator.testId("connector-search-input"), "vercel")
      yield* play.expect(Locator.testId("connector-card-vercel")).toExist()
      yield* play.expect(Locator.testId("connector-card-stripe")).toBeAbsent()
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("keeps catalog connector-toggle-* compatible and also emits MCP upsert for hosted endpoints", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ProjectConnectorsPanel, baseProps())

      s.click(Locator.testId("connector-toggle-sentry"))
        .emitted(
          ProjectConnectorsPanelEvents.RequestedToggleLegacyConnector({
            slug: "sentry",
            enabled: true,
            name: "Sentry",
            category: "Logs & errors",
            description:
              "Search, query, and debug errors, Core Web Vitals, and performance regressions."
          })
        )
        .emitted(
          ProjectConnectorsPanelEvents.RequestedUpsertMcpConnector({
            id: "sentry",
            name: "Sentry",
            url: "https://mcp.sentry.dev/mcp",
            enabled: true,
            authMode: "oauth"
          })
        )
    }))

  it.effect("validates + Custom MCP form (rejects non-HTTPS URLs, submits valid HTTPS + Bearer token)", () =>
    Effect.gen(function*() {
      const captured: Array<ProjectConnectorsPanelEvents> = []
      const Host = makePlayHost(baseProps(), captured)

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Host, {})
        yield* TestClock.adjust("20 millis")

        // Open Custom MCP form from the Advanced fold
        yield* play.click(openAdvanced)
        yield* TestClock.adjust("10 millis")
        yield* play.click(Locator.testId("connectors-add-custom-btn"))
        yield* TestClock.adjust("10 millis")
        yield* play.expect(Locator.testId("custom-mcp-form")).toExist()

        // Try submitting insecure HTTP URL -> shows validation error, emits nothing
        yield* play.type(Locator.testId("custom-mcp-name-input"), "Internal Metrics")
        yield* play.type(Locator.testId("custom-mcp-url-input"), "http://metrics.internal/mcp")
        yield* play.click(Locator.testId("custom-mcp-submit-btn"))
        yield* TestClock.adjust("10 millis")
        yield* play.expect(Locator.testId("connectors-error-alert")).toExist()
        expect(captured.length).toBe(0)

        // Switch auth mode to Token via SegmentedControl and verify password-masked token input
        yield* play.click(HtmlLocator.role("button", { name: "Token" }))
        yield* TestClock.adjust("10 millis")
        yield* play.expect(Locator.testId("custom-mcp-bearer-input")).toHaveAttributes({
          type: "password"
        })

        // Enter valid HTTPS URL + Bearer token and submit
        yield* play.type(Locator.testId("custom-mcp-url-input"), "https://metrics.example.com/mcp")
        yield* play.type(Locator.testId("custom-mcp-bearer-input"), "sk_live_secret_token_42")
        yield* play.click(Locator.testId("custom-mcp-submit-btn"))
        yield* TestClock.adjust("10 millis")

        // Form closes cleanly and emits RequestedUpsertMcpConnector with bearer token
        yield* play.expect(Locator.testId("custom-mcp-form")).toBeAbsent()
        expect(captured).toContainEqual(
          ProjectConnectorsPanelEvents.RequestedUpsertMcpConnector({
            name: "Internal Metrics",
            url: "https://metrics.example.com/mcp",
            enabled: true,
            authMode: "bearer",
            bearerToken: "sk_live_secret_token_42"
          })
        )
      }).pipe(Effect.provide(TestHost.layer()))
    }))

  it.effect("renders Authorize button on unauthenticated OAuth MCP connector and emits RequestedStartOAuth", () =>
    Effect.gen(function*() {
      const props = baseProps({
        mcpConnectors: [
          {
            id: "sentry",
            name: "Sentry",
            url: "https://mcp.sentry.dev/mcp",
            enabled: true,
            authMode: "oauth",
            hasToken: false,
            scopes: ["org:read", "event:read"]
          }
        ],
        authChallenges: [
          {
            connectorId: "sentry",
            connectorName: "Sentry",
            authorizeUrl: "https://sentry.io/oauth/authorize?state=xyz",
            reason: "Log in to Sentry to access project issues."
          }
        ]
      })

      const s = yield* HtmlScene.make(ProjectConnectorsPanel, props)
      s.expect(Locator.testId("connector-status-sentry")).toHaveAttributes({
        "aria-label": "Needs login"
      })
        // The challenge reason is the row's hint
        .expect(Locator.text("Log in to Sentry to access project issues.")).toExist()
        .click(Locator.testId("connector-authorize-sentry"))
        .emitted(
          ProjectConnectorsPanelEvents.RequestedStartOAuth({
            connectorId: "sentry",
            scopes: ["org:read", "event:read"]
          })
        )
    }))

  it.effect("expands discovered live MCP tools and emits RequestedRefreshTools on Refresh", () =>
    Effect.gen(function*() {
      const props = baseProps({
        mcpConnectors: [
          {
            id: "sentry",
            name: "Sentry",
            url: "https://mcp.sentry.dev/mcp",
            enabled: true,
            authMode: "oauth",
            hasToken: true
          }
        ],
        mcpTools: [
          {
            connectorId: "sentry",
            connectorName: "Sentry",
            qualifiedName: "sentry__list_issues",
            name: "list_issues",
            description: "List unresolved Sentry issues for a project.",
            protocolVersion: "2026-07-28"
          },
          {
            connectorId: "sentry",
            connectorName: "Sentry",
            qualifiedName: "sentry__get_issue",
            name: "get_issue",
            description: "Fetch stacktrace and breadcrumbs for a specific issue.",
            protocolVersion: "2026-07-28"
          }
        ]
      })

      const play = yield* HtmlPlay.make(ProjectConnectorsPanel, props)
      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("connector-status-sentry")).toHaveAttributes({
        "aria-label": "Connected"
      })
      yield* play.expect(Locator.text("2 tools")).toExist()
      yield* play.expect(Locator.testId("connector-tools-list-sentry")).toBeAbsent()
      // "2 tools" in the row's more menu expands the discovered tools
      yield* play.click(Locator.testId("connector-more-sentry"))
      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("connector-tools-toggle-sentry")).toHaveText("2 tools")
      yield* play.click(Locator.testId("connector-tools-toggle-sentry"))
      yield* TestClock.adjust("10 millis")
      yield* play.expect(Locator.testId("connector-tools-list-sentry")).toExist()
      yield* play.expect(Locator.testId("connector-tool-row-sentry__list_issues")).toExist()
      yield* play.expect(Locator.text("sentry__list_issues")).toExist()
      yield* play.expect(Locator.text("List unresolved Sentry issues for a project.")).toExist()
      // Refresh in the Advanced fold triggers a live MCP tool refresh
      yield* play.click(openAdvanced)
      yield* TestClock.adjust("10 millis")
      yield* play.click(Locator.testId("connectors-refresh-tools-btn"))
      yield* TestClock.adjust("10 millis")
      expect(play.root.emitted).toContainEqual(ProjectConnectorsPanelEvents.RequestedRefreshTools({}))
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("shows connected MCP connectors in Yours tab and emits RequestedDeleteMcpConnector on Disconnect", () =>
    Effect.gen(function*() {
      const captured: Array<ProjectConnectorsPanelEvents> = []
      const props = baseProps({
        mcpConnectors: [
          {
            id: "sentry",
            name: "Sentry",
            url: "https://mcp.sentry.dev/mcp",
            enabled: true,
            authMode: "oauth",
            hasToken: true
          },
          {
            id: "internal-docs",
            name: "Internal Docs",
            url: "https://docs.internal.example.com/mcp",
            enabled: true,
            authMode: "bearer",
            hasToken: true
          }
        ]
      })
      const Host = makePlayHost(props, captured)

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Host, {})
        yield* TestClock.adjust("20 millis")

        // Switch to "Yours" tab via SegmentedControl
        yield* play.click(HtmlLocator.role("button", { name: "Yours" }))
        yield* TestClock.adjust("10 millis")

        // Connected connectors appear; unconnected catalog items do not
        yield* play.expect(Locator.testId("connector-card-sentry")).toExist()
        yield* play.expect(Locator.testId("connector-card-internal-docs")).toExist()
        yield* play.expect(Locator.testId("connector-card-stripe")).toBeAbsent()

        // Reconfiguring a saved bearer connector NEVER displays the saved token back
        yield* play.click(Locator.testId("connector-more-internal-docs"))
        yield* TestClock.adjust("10 millis")
        yield* play.click(Locator.testId("connector-configure-internal-docs"))
        yield* TestClock.adjust("10 millis")
        yield* play.expect(Locator.testId("custom-mcp-bearer-input")).toHaveValue("")
        yield* play.click(Locator.testId("custom-mcp-cancel-btn"))
        yield* TestClock.adjust("10 millis")

        // Click Disconnect on custom MCP connector
        yield* play.click(Locator.testId("connector-more-internal-docs"))
        yield* TestClock.adjust("10 millis")
        yield* play.click(Locator.testId("connector-disconnect-internal-docs"))
        yield* TestClock.adjust("10 millis")

        expect(captured).toContainEqual(
          ProjectConnectorsPanelEvents.RequestedDeleteMcpConnector({
            connectorId: "internal-docs"
          })
        )
      }).pipe(Effect.provide(TestHost.layer()))
    }))
})
