// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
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
