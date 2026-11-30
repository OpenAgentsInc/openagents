import { createHash } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import {
  registerOpenAgentsWebMcp,
  type WebMcpModelContext,
  type WebMcpToolDefinition
} from "../client/services/WebMcp.ts"
import { buildProtectedResourceMetadata } from "../mcp/OAuthServer.ts"
import { AgentReadyRoutes, prefersMarkdown } from "../server/AgentReadyRoutes.ts"

const makeTestHandler = () => {
  const MockAppRoutes = HttpRouter.use((router) =>
    Effect.gen(function*() {
      yield* router.add(
        "GET",
        "/",
        Effect.succeed(
          HttpServerResponse.text("<!doctype html><html><body><h1>OpenAgents</h1></body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" }
          })
        )
      )
      yield* router.add(
        "GET",
        "/api/v1/conversations",
        Effect.succeed(
          HttpServerResponse.text(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "content-type": "application/json; charset=utf-8" }
          })
        )
      )
      yield* router.add(
        "GET",
        "/api/health",
        Effect.succeed(
          HttpServerResponse.text(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" }
          })
        )
      )
      yield* router.add(
        "GET",
        "/*",
        Effect.succeed(
          HttpServerResponse.text("<!doctype html><html><body>Not Found</body></html>", {
            status: 404,
            headers: { "content-type": "text/html; charset=utf-8" }
          })
        )
      )
    })
  )

  const appLayer = Layer.mergeAll(AgentReadyRoutes, MockAppRoutes).pipe(
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(appLayer)
}

describe("AgentReady v2.0 surfaces", () => {
  it("parses Accept header markdown preference accurately", () => {
    assert.isTrue(prefersMarkdown("text/markdown"))
    assert.isTrue(prefersMarkdown("text/markdown, text/html;q=0.9"))
    assert.isTrue(prefersMarkdown("text/markdown;q=1.0, */*;q=0.1"))
    assert.isFalse(prefersMarkdown("text/html, application/xhtml+xml, */*;q=0.8"))
    assert.isFalse(prefersMarkdown("text/html, text/markdown;q=0.5"))
    assert.isFalse(prefersMarkdown("*/*"))
    assert.isFalse(prefersMarkdown(undefined))
  })

  it("serves robots.txt, sitemap.xml, schemamap.xml, feeds, and llms.txt indexes", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      const robots = await handler(new Request("https://openagents.com/robots.txt"))
      assert.strictEqual(robots.status, 200)
      const robotsText = await robots.text()
      assert.include(robotsText, "User-agent: *")
      assert.include(robotsText, "Sitemap: https://openagents.com/sitemap.xml")
      assert.include(robotsText, "schemamap: https://openagents.com/schemamap.xml")

      const sitemap = await handler(new Request("https://openagents.com/sitemap.xml"))
      assert.strictEqual(sitemap.status, 200)
      const sitemapXml = await sitemap.text()
      assert.include(sitemapXml, "<loc>https://openagents.com/docs</loc>")
      assert.include(sitemapXml, "<loc>https://openagents.com/pricing</loc>")
      assert.include(sitemapXml, "<loc>https://openagents.com/llms.txt</loc>")

      const schemaMap = await handler(new Request("https://openagents.com/schemamap.xml"))
      assert.strictEqual(schemaMap.status, 200)
      assert.include(await schemaMap.text(), "https://openagents.com/feeds/pages.jsonl")

      const feed = await handler(new Request("https://openagents.com/feeds/pages.jsonl"))
      assert.strictEqual(feed.status, 200)
      const feedLines = (await feed.text()).trim().split("\n")
      assert.isAtLeast(feedLines.length, 5)
      for (const line of feedLines) {
        const parsed = JSON.parse(line) as Record<string, unknown>
        assert.strictEqual(parsed["@context"], "https://schema.org")
      }

      const llms = await handler(new Request("https://openagents.com/llms.txt"))
      assert.strictEqual(llms.status, 200)
      const llmsText = await llms.text()
      assert.include(llmsText, "## When to use OpenAgents")
      assert.include(llmsText, "https://openagents.com/docs/llms.txt")

      const docsLlms = await handler(new Request("https://openagents.com/docs/llms.txt"))
      assert.strictEqual(docsLlms.status, 200)
      assert.include(await docsLlms.text(), "https://openagents.com/openapi.json")

      const apiLlms = await handler(new Request("https://openagents.com/api/llms.txt"))
      assert.strictEqual(apiLlms.status, 200)
      assert.include(await apiLlms.text(), "Idempotency-Key")
    } finally {
      await dispose()
    }
  })

  it("negotiates Markdown on / with Vary: Accept and Link headers, and keeps HTML for browsers", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      const mdRes = await handler(
        new Request("https://openagents.com/", { headers: { Accept: "text/markdown" } })
      )
      assert.strictEqual(mdRes.status, 200)
      assert.include(mdRes.headers.get("content-type") ?? "", "text/markdown")
      assert.strictEqual(mdRes.headers.get("vary"), "Accept")
      assert.include(mdRes.headers.get("link") ?? "", 'rel="ard"')
      const mdBody = await mdRes.text()
      assert.isTrue(mdBody.startsWith("---\n"))
      assert.include(mdBody, "title:")
      assert.include(mdBody, "canonical: https://openagents.com/")

      const htmlRes = await handler(
        new Request("https://openagents.com/", { headers: { Accept: "text/html" } })
      )
      assert.strictEqual(htmlRes.status, 200)
      assert.include(htmlRes.headers.get("content-type") ?? "", "text/html")
      assert.strictEqual(htmlRes.headers.get("vary"), "Accept")
      assert.include(htmlRes.headers.get("link") ?? "", 'rel="sitemap"')
      assert.include(htmlRes.headers.get("link") ?? "", 'rel="api-catalog"')
    } finally {
      await dispose()
    }
  })

  it("serves agent-friendly Markdown 404s and RFC 9457 Problem Details on unknown /api/* paths", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      const md404 = await handler(
        new Request("https://openagents.com/definitely-missing-path", {
          headers: { Accept: "text/markdown" }
        })
      )
      assert.strictEqual(md404.status, 404)
      assert.include(md404.headers.get("content-type") ?? "", "text/markdown")
      assert.strictEqual(md404.headers.get("vary"), "Accept")
      const md404Body = await md404.text()
      assert.include(md404Body, "https://openagents.com/llms.txt")
      assert.include(md404Body, "https://openagents.com/docs")

      const api404 = await handler(new Request("https://openagents.com/api/does-not-exist"))
      assert.strictEqual(api404.status, 404)
      assert.include(api404.headers.get("content-type") ?? "", "application/problem+json")
      assert.isNotNull(api404.headers.get("ratelimit-policy"))
      assert.isNotNull(api404.headers.get("ratelimit"))
      const problem = (await api404.json()) as Record<string, unknown>
      assert.strictEqual(problem["status"], 404)
      assert.strictEqual(problem["code"], "api_route_not_found")
      assert.isString(problem["resolution"])

      const api401 = await handler(new Request("https://openagents.com/api/v1/conversations"))
      assert.strictEqual(api401.status, 401)
      assert.include(
        api401.headers.get("www-authenticate") ?? "",
        'resource_metadata="https://openagents.com/.well-known/oauth-protected-resource"'
      )
      assert.isNotNull(api401.headers.get("ratelimit"))
    } finally {
      await dispose()
    }
  })

  it("serves valid ARD v0.91, AI Catalog v1.0, RFC 9727 API Catalog, MCP server cards, A2A, and SHA-256 verified Agent Skills index", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      const ardRes = await handler(new Request("https://openagents.com/.well-known/ard.json"))
      assert.strictEqual(ardRes.status, 200)
      const ard = (await ardRes.json()) as { entries: Array<Record<string, unknown>> }
      assert.isAtLeast(ard.entries.length, 5)
      for (const entry of ard.entries) {
        assert.isTrue(String(entry["identifier"]).startsWith("urn:air:openagents.com:"))
        assert.isString(entry["displayName"])
        assert.isString(entry["type"])
        assert.isString(entry["url"])
        assert.isObject(entry["trustManifest"])
      }

      const aiCatRes = await handler(
        new Request("https://openagents.com/.well-known/ai-catalog.json")
      )
      assert.strictEqual(aiCatRes.status, 200)
      assert.include(aiCatRes.headers.get("content-type") ?? "", "application/ai-catalog+json")
      const aiCat = (await aiCatRes.json()) as {
        specVersion: string
        entries: Array<Record<string, unknown>>
      }
      assert.strictEqual(aiCat.specVersion, "1.0")
      assert.isAtLeast(aiCat.entries.length, 5)
      for (const entry of aiCat.entries) {
        assert.isUndefined(entry["trustManifest"])
        assert.isArray(entry["trustManifests"])
      }

      const apiCatRes = await handler(new Request("https://openagents.com/.well-known/api-catalog"))
      assert.strictEqual(apiCatRes.status, 200)
      assert.include(apiCatRes.headers.get("content-type") ?? "", "application/linkset+json")
      assert.include(apiCatRes.headers.get("content-type") ?? "", "rfc9727")
      const apiCat = (await apiCatRes.json()) as { linkset: Array<{ item?: Array<unknown> }> }
      assert.isArray(apiCat.linkset[0]?.item)
      assert.isAtLeast(apiCat.linkset[0]!.item!.length, 3)

      for (const cardPath of [
        "/.well-known/mcp/server-card.json",
        "/mcp/server-card",
        "/mcp/gateway/server-card"
      ]) {
        const cardRes = await handler(new Request(`https://openagents.com${cardPath}`))
        assert.strictEqual(cardRes.status, 200)
        const card = (await cardRes.json()) as {
          title: string
          description: string
          icons: Array<{ src: string }>
        }
        assert.isTrue(card.title.length > 0)
        assert.isTrue(card.description.length > 20)
        assert.isTrue(card.icons[0]!.src.endsWith("/favicon.svg"))
      }

      const serverJsonRes = await handler(new Request("https://openagents.com/server.json"))
      assert.strictEqual(serverJsonRes.status, 200)
      const serverJson = (await serverJsonRes.json()) as { name: string; remotes: Array<unknown> }
      assert.strictEqual(serverJson.name, "com.openagents/control-plane")
      assert.isAtLeast(serverJson.remotes.length, 2)

      const a2aRes = await handler(new Request("https://openagents.com/.well-known/agent-card.json"))
      assert.strictEqual(a2aRes.status, 200)
      const a2a = (await a2aRes.json()) as { skills: Array<unknown> }
      assert.isAtLeast(a2a.skills.length, 3)

      const skillsIdxRes = await handler(
        new Request("https://openagents.com/.well-known/agent-skills/index.json")
      )
      assert.strictEqual(skillsIdxRes.status, 200)
      const skillsIdx = (await skillsIdxRes.json()) as {
        $schema: string
        skills: Array<{ name: string; type: string; url: string; digest: string }>
      }
      assert.strictEqual(
        skillsIdx.$schema,
        "https://schemas.agentskills.io/discovery/0.2.0/schema.json"
      )
      const skill = skillsIdx.skills[0]!
      const skillRes = await handler(new Request(skill.url))
      assert.strictEqual(skillRes.status, 200)
      const skillBytes = await skillRes.text()
      const expectedDigest = `sha256:${createHash("sha256").update(skillBytes, "utf8").digest("hex")}`
      assert.strictEqual(skill.digest, expectedDigest)
    } finally {
      await dispose()
    }
  })

  it("serves RFC 8414 OAuth AS metadata, /auth.md, reachable agent_auth endpoints, and valid OpenAPI 3.1", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      const prm = buildProtectedResourceMetadata("https://openagents.com")
      assert.strictEqual(prm.resource_documentation, "https://openagents.com/docs/mcp")
      const docRes = await handler(new Request(prm.resource_documentation!))
      assert.strictEqual(docRes.status, 200)

      const asRes = await handler(
        new Request("https://openagents.com/.well-known/oauth-authorization-server")
      )
      assert.strictEqual(asRes.status, 200)
      const asMeta = (await asRes.json()) as {
        issuer: string
        code_challenge_methods_supported: Array<string>
        agent_auth: {
          skill: string
          identity_endpoint: string
          claim_endpoint: string
          events_endpoint: string
          identity_types_supported: Array<string>
          identity_assertion: { assertion_types_supported: Array<string> }
        }
      }
      assert.strictEqual(asMeta.issuer, "https://openagents.com")
      assert.include(asMeta.code_challenge_methods_supported, "S256")
      assert.strictEqual(asMeta.agent_auth.skill, "https://openagents.com/auth.md")
      assert.include(
        asMeta.agent_auth.identity_assertion.assertion_types_supported,
        "urn:ietf:params:oauth:token-type:id-jag"
      )

      // Every advertised agent_auth endpoint must respond non-404 on OPTIONS and 401 on unauth POST
      for (const endpoint of [
        asMeta.agent_auth.identity_endpoint,
        asMeta.agent_auth.claim_endpoint,
        asMeta.agent_auth.events_endpoint
      ]) {
        const optRes = await handler(new Request(endpoint, { method: "OPTIONS" }))
        assert.notStrictEqual(optRes.status, 404)
        const postRes = await handler(new Request(endpoint, { method: "POST" }))
        assert.strictEqual(postRes.status, 401)
      }

      const authMdRes = await handler(new Request("https://openagents.com/auth.md"))
      assert.strictEqual(authMdRes.status, 200)
      assert.include(authMdRes.headers.get("content-type") ?? "", "text/markdown")
      const authMd = await authMdRes.text()
      for (const required of [
        "Step 1",
        "Step 2",
        "Step 3",
        "Step 4",
        "Step 5",
        "Step 6",
        "Errors",
        "Revocation",
        "agent_auth",
        "identity_endpoint",
        "identity_assertion",
        "service_auth",
        "id-jag",
        "WWW-Authenticate"
      ]) {
        assert.include(authMd, required)
      }

      const openApiRes = await handler(new Request("https://openagents.com/openapi.json"))
      assert.strictEqual(openApiRes.status, 200)
      const spec = (await openApiRes.json()) as {
        openapi: string
        info: { version: string }
        paths: Record<string, Record<string, { operationId?: string; description?: string }>>
      }
      assert.strictEqual(spec.openapi, "3.1.0")
      assert.strictEqual(spec.info.version, "1.0.0")
      assert.isDefined(spec.paths["/api/v1/conversations"])
      assert.isFalse(Object.keys(spec.paths).some((p) => p.startsWith("/api/v2/")))
      const seenIds = new Set<string>()
      for (const methods of Object.values(spec.paths)) {
        for (const op of Object.values(methods)) {
          assert.isString(op.operationId)
          assert.isFalse(seenIds.has(op.operationId!))
          seenIds.add(op.operationId!)
          assert.isString(op.description)
          assert.isAtLeast(op.description!.length, 20)
        }
      }
      assert.isAtLeast(seenIds.size, 8)

      const docsApiRes = await handler(new Request("https://openagents.com/docs/api.md"))
      assert.strictEqual(docsApiRes.status, 200)
      const docsApiMd = await docsApiRes.text()
      assert.include(docsApiMd, "/api/v1/conversations")
      assert.notInclude(docsApiMd, "/api/v2/conversations")
      assert.notInclude(docsApiMd, "/api/v3/")

      const apiCatalogRes = await handler(
        new Request("https://openagents.com/.well-known/api-catalog")
      )
      assert.strictEqual(apiCatalogRes.status, 200)
      const apiCatalogText = await apiCatalogRes.text()
      assert.include(apiCatalogText, "/api/v1/conversations")
      assert.notInclude(apiCatalogText, "/api/v2/")
    } finally {
      await dispose()
    }
  })

  it("serves all public docs, pricing, and trust pages with >= 500 chars HTML and Markdown alternates", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      for (const path of [
        "/docs",
        "/docs/mcp",
        "/docs/api",
        "/pricing",
        "/about",
        "/contact",
        "/privacy",
        "/terms"
      ]) {
        const htmlRes = await handler(
          new Request(`https://openagents.com${path}`, { headers: { Accept: "text/html" } })
        )
        assert.strictEqual(htmlRes.status, 200)
        assert.strictEqual(htmlRes.headers.get("vary"), "Accept")
        const html = await htmlRes.text()
        assert.isAtLeast(html.length, 500)
        assert.include(html, "<main>")
        assert.include(html, "<h1")

        const mdRes = await handler(
          new Request(`https://openagents.com${path}`, { headers: { Accept: "text/markdown" } })
        )
        assert.strictEqual(mdRes.status, 200)
        assert.include(mdRes.headers.get("content-type") ?? "", "text/markdown")
        assert.strictEqual(mdRes.headers.get("vary"), "Accept")
        const md = await mdRes.text()
        assert.isTrue(md.startsWith("---\n"))
        assert.isAtLeast(md.length, 500)
      }
    } finally {
      await dispose()
    }
  })

  it("serves NLWeb v0.55 POST /ask as JSON and SSE stream", async () => {
    const { handler, dispose } = makeTestHandler()
    try {
      const jsonRes = await handler(
        new Request("https://openagents.com/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: { text: "How do I connect to MCP?" } })
        })
      )
      assert.strictEqual(jsonRes.status, 200)
      const data = (await jsonRes.json()) as {
        _meta: { response_type: string; version: string }
        results: Array<{ "@type": string }>
      }
      assert.strictEqual(data._meta.response_type, "answer")
      assert.strictEqual(data._meta.version, "0.55")
      assert.isAtLeast(data.results.length, 2)

      const sseRes = await handler(
        new Request("https://openagents.com/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({
            query: { text: "What is OpenAgents pricing?" },
            prefer: { streaming: true }
          })
        })
      )
      assert.strictEqual(sseRes.status, 200)
      assert.include(sseRes.headers.get("content-type") ?? "", "text/event-stream")
      const sse = await sseRes.text()
      assert.include(sse, "event: start")
      assert.include(sse, "event: result")
      assert.include(sse, "event: complete")
    } finally {
      await dispose()
    }
  })

  it("registers real WebMCP tools via modelContext.registerTool and executes them", async () => {
    const registered: Array<WebMcpToolDefinition> = []
    let aborted = false
    const fakeContext: WebMcpModelContext = {
      registerTool: (tool, options) => {
        registered.push(tool)
        options?.signal?.addEventListener("abort", () => {
          aborted = true
        })
      }
    }
    let navigatedTo = ""
    const cleanup = registerOpenAgentsWebMcp({
      context: fakeContext,
      originResolver: () => "https://openagents.com",
      navigateFn: (path) => {
        navigatedTo = path
      }
    })

    assert.isAtLeast(registered.length, 4)
    for (const tool of registered) {
      assert.isString(tool.name)
      assert.isAtLeast(tool.description.length, 30)
      assert.isBoolean(tool.annotations.readOnlyHint)
      assert.isBoolean(tool.annotations.consequentialHint)
      assert.isBoolean(tool.annotations.untrustedContentHint)
    }

    const infoTool = registered.find((t) => t.name === "openagents_get_product_info")!
    const info = (await infoTool.execute({})) as {
      product: string
      endpoints: { mcpServer: string }
    }
    assert.strictEqual(info.product, "OpenAgents")
    assert.strictEqual(info.endpoints.mcpServer, "https://openagents.com/mcp")

    const navTool = registered.find((t) => t.name === "openagents_navigate")!
    const navOk = (await navTool.execute({ path: "/docs/mcp" })) as { navigated: boolean }
    assert.isTrue(navOk.navigated)
    assert.strictEqual(navigatedTo, "/docs/mcp")

    cleanup()
    assert.isTrue(aborted)
  })
})
