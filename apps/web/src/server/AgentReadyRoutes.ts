import { Effect } from "effect"
import { HttpBody, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  buildApiV1ProtectedResourceMetadata,
  resolveRequestOrigin
} from "../mcp/OAuthServer.ts"
import {
  createMemoryRateLimiter,
  extractRateLimitClientKey,
  formatRateLimitHeaders,
  resolveRateLimitPolicy,
  type RateLimitDecision
} from "./RateLimitService.ts"
import { addDeclaredRoute } from "./routes/routeAuth.ts"
import {
  AGENT_PLAYBOOKS,
  buildAgentPlaybookMd,
  buildAgentsMd,
  buildOpenAgentsSkillMd
} from "./AgentOnboardingDocs.ts"
import {
  buildGatewayLlmsFullTxt,
  GATEWAY_INTEGRATION_GUIDES
} from "./lib/gatewayIntegrationGuides.ts"
import { buildImportMd } from "./agentImportSkillDoc.ts"
import {
  checkContactRateLimit,
  persistContactSubmission,
  validateContactSubmission
} from "./contactPage.ts"
import {
  PRICING_COALESCE_APP,
  renderPricingMainHtmlEffect,
  resolvePricingColorTheme
} from "./pricingPage.ts"
import { renderPublicPageHtml } from "./PublicPageHtml.ts"
import {
  API_VERSION,
  buildA2aAgentCard,
  buildAgentSkillMd,
  buildAgentSkillsIndex,
  buildAiCatalog,
  buildApiCatalog,
  buildApiLlmsTxt,
  buildArdCatalog,
  buildAuthMd,
  buildDocsLlmsTxt,
  buildHomeMarkdown,
  buildLinkHeader,
  buildLlmsTxt,
  buildMarkdownNotFound,
  buildMcpRegistryServerJson,
  buildMcpServerCard,
  buildOAuthAuthorizationServerMetadata,
  buildOpenApiSpec,
  buildPagesFeedJsonl,
  buildPublicPageHtml,
  buildPublicPageMarkdown,
  buildRobotsTxt,
  buildSchemaMapXml,
  buildSecurityTxt,
  buildSitemapXml,
  PUBLIC_PAGES,
  searchNlWebAsk
} from "./AgentReadyData.ts"

const toLowercaseHeaders = (
  req: HttpServerRequest.HttpServerRequest
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    out[k.toLowerCase()] = v
  }
  return out
}

/**
 * Returns true when an HTTP `Accept` header explicitly asks for `text/markdown`
 * with a non-zero quality weight at least as high as `text/html`.
 */
export const prefersMarkdown = (acceptHeader: string | undefined): boolean => {
  if (!acceptHeader || !acceptHeader.toLowerCase().includes("text/markdown")) {
    return false
  }
  let mdQ = 0
  let htmlQ = 0
  for (const part of acceptHeader.split(",")) {
    const segments = part.trim().split(";").map((s) => s.trim())
    const media = (segments[0] ?? "").toLowerCase()
    let q = 1
    for (const param of segments.slice(1)) {
      if (param.toLowerCase().startsWith("q=")) {
        const parsed = Number(param.slice(2))
        if (Number.isFinite(parsed)) q = parsed
      }
    }
    if (media === "text/markdown") mdQ = Math.max(mdQ, q)
    if (media === "text/html" || media === "application/xhtml+xml") htmlQ = Math.max(htmlQ, q)
  }
  return mdQ > 0 && mdQ >= htmlQ
}

const makeJsonResponse = (
  body: unknown,
  status = 200,
  headers?: Record<string, string>
) =>
  HttpServerResponse.text(JSON.stringify(body, null, 2) + "\n", {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
      ...(headers ?? {})
    }
  })

const makeProblemResponse = (input: {
  readonly origin: string
  readonly status: number
  readonly code: string
  readonly title: string
  readonly detail: string
  readonly instance: string
  readonly resolution: string
  readonly rateLimit?: RateLimitDecision | undefined
  readonly extraHeaders?: Record<string, string> | undefined
}) =>
  HttpServerResponse.text(
    JSON.stringify(
      {
        type: `${input.origin}/docs/api#errors`,
        title: input.title,
        status: input.status,
        code: input.code,
        detail: input.detail,
        error: input.detail,
        instance: input.instance,
        resolution: input.resolution,
        documentation_url: `${input.origin}/docs/api`
      },
      null,
      2
    ) + "\n",
    {
      status: input.status,
      headers: {
        "content-type": "application/problem+json; charset=utf-8",
        "cache-control": "no-store",
        ...(input.rateLimit ? formatRateLimitHeaders(input.rateLimit) : {}),
        "api-version": API_VERSION,
        ...(input.extraHeaders ?? {})
      }
    }
  )

const decodeJsonRecordFromResponse = (
  res: HttpServerResponse.HttpServerResponse
): Record<string, unknown> | null => {
  if (res.body._tag !== "Uint8Array") return null
  try {
    const raw = new TextDecoder().decode(res.body.body)
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const resolveApiProtectedResourceMetadataUrl = (origin: string, pathname: string): string =>
  pathname === "/api/v1" || pathname.startsWith("/api/v1/")
    ? `${origin}/.well-known/oauth-protected-resource/api/v1`
    : `${origin}/.well-known/oauth-protected-resource`

const upgradeApiUnauthorizedToProblemDetails = (
  res: HttpServerResponse.HttpServerResponse,
  origin: string,
  pathname: string
): HttpServerResponse.HttpServerResponse => {
  const ct = (res.headers["content-type"] ?? "").toLowerCase()
  if (res.status !== 401 || ct.includes("application/problem+json")) {
    return res
  }
  const existing = decodeJsonRecordFromResponse(res)
  const detailRaw =
    typeof existing?.["detail"] === "string" && existing["detail"].trim().length > 0
      ? existing["detail"].trim()
      : typeof existing?.["error"] === "string" && existing["error"].trim().length > 0
        ? existing["error"].trim()
        : "Authentication required"
  const rawCode =
    typeof existing?.["code"] === "string" && existing["code"].trim().length > 0
      ? existing["code"].trim()
      : ""
  // 401 is unauthenticated, never "forbidden" (which belongs to 403).
  const code =
    rawCode.length === 0 || rawCode === "forbidden" ? "authentication_required" : rawCode
  const prmUrl = resolveApiProtectedResourceMetadataUrl(origin, pathname)
  const problemPayload: Record<string, unknown> = {
    ...(existing ?? {}),
    type: `${origin}/docs/api#errors`,
    title: "Authentication required",
    status: 401,
    code,
    detail: detailRaw,
    error: detailRaw,
    instance: `${origin}${pathname}`,
    resolution: `Authenticate with an oa_session cookie or Authorization: Bearer <token> header. Discover OAuth metadata at ${prmUrl}.`,
    documentation_url: `${origin}/docs/api`
  }
  const body = HttpBody.text(
    JSON.stringify(problemPayload, null, 2) + "\n",
    "application/problem+json; charset=utf-8"
  )
  let next = HttpServerResponse.setBody(res, body)
  next = HttpServerResponse.setHeader(next, "content-type", "application/problem+json; charset=utf-8")
  next = HttpServerResponse.removeHeader(next, "content-length")
  if (next.headers["cache-control"] === undefined) {
    next = HttpServerResponse.setHeader(next, "cache-control", "no-store")
  }
  return next
}

const attachApiHeaders = (
  res: HttpServerResponse.HttpServerResponse,
  origin: string,
  pathname: string,
  rateLimit?: RateLimitDecision
): HttpServerResponse.HttpServerResponse => {
  let next = res
  if (rateLimit) {
    for (const [k, v] of Object.entries(formatRateLimitHeaders(rateLimit))) {
      if (next.headers[k] === undefined) {
        next = HttpServerResponse.setHeader(next, k, v)
      }
    }
  }
  if (next.headers["api-version"] === undefined) {
    next = HttpServerResponse.setHeader(next, "api-version", API_VERSION)
  }
  if (next.status === 401 && next.headers["www-authenticate"] === undefined) {
    const prmUrl = resolveApiProtectedResourceMetadataUrl(origin, pathname)
    next = HttpServerResponse.setHeader(
      next,
      "www-authenticate",
      `Bearer realm="openagents-api", resource_metadata="${prmUrl}"`
    )
  }
  return next
}

const isRouteNotFoundError = (err: unknown): boolean => {
  if (typeof err !== "object" || err === null) return false
  const rec = err as { readonly _tag?: unknown; readonly reason?: { readonly _tag?: unknown } }
  return rec._tag === "RouteNotFound" || rec.reason?._tag === "RouteNotFound"
}

const formatNlWebSse = (origin: string, queryText: string): string => {
  const answer = searchNlWebAsk(origin, queryText)
  const lines: Array<string> = []
  lines.push(
    `event: start\ndata: ${JSON.stringify({
      _meta: {
        response_type: "answer",
        response_format: "conversational_search",
        version: "0.55",
        streaming: true
      }
    })}\n`
  )
  answer.results.forEach((item, index) => {
    lines.push(`event: result\ndata: ${JSON.stringify({ index, item })}\n`)
  })
  lines.push(
    `event: complete\ndata: ${JSON.stringify({
      _meta: answer._meta
    })}\n`
  )
  return lines.join("\n")
}

/**
 * AgentReady v2.0 discovery, documentation, content-negotiation, OAuth AS metadata,
 * OpenAPI 3.1, MCP Server Card, ARD/AI Catalog, Agent Skills, A2A, and NLWeb `/ask` routes.
 */
export const AgentReadyRoutes = HttpRouter.use((router) =>
  Effect.gen(function*() {
    const rateLimiter = createMemoryRateLimiter()

    // Global middleware for Markdown content negotiation, RFC 8288 Link headers,
    // real per-client IETF RateLimit enforcement + WWW-Authenticate headers on /api/*, and agent-friendly 404s.
    yield* router.addGlobalMiddleware((httpEffect) =>
      Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const origin = resolveRequestOrigin(headers)
        const url = new URL(req.url, origin)
        const wantsMd = prefersMarkdown(headers["accept"])

        // Serve Markdown homepage directly when requested via Accept: text/markdown
        if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/" && wantsMd) {
          return HttpServerResponse.text(buildHomeMarkdown(origin), {
            status: 200,
            headers: {
              "content-type": "text/markdown; charset=utf-8",
              vary: "Accept",
              link: buildLinkHeader(origin, "/"),
              "cache-control": "public, max-age=300"
            }
          })
        }

        const isApiPath = url.pathname.startsWith("/api/")
        const isAskPath = url.pathname === "/ask" || url.pathname === "/ask/"
        const isRateLimitedPath = isApiPath || isAskPath
        const rateLimitEnabled = process.env["OA_DISABLE_RATE_LIMIT"] !== "1"
        let rateLimitDecision: RateLimitDecision | undefined
        if (isRateLimitedPath && rateLimitEnabled && req.method.toUpperCase() !== "OPTIONS") {
          const policy = resolveRateLimitPolicy(req.method, url.pathname)
          const clientKey = extractRateLimitClientKey(headers)
          rateLimitDecision = rateLimiter.consume(`${policy.name}:${clientKey}`, policy)
          if (!rateLimitDecision.allowed) {
            return makeProblemResponse({
              origin,
              status: 429,
              code: "rate_limit_exceeded",
              title: "Too Many Requests",
              detail: `Rate limit exceeded for policy "${policy.name}" (${policy.limit} requests per ${policy.windowSeconds}s). Retry after ${rateLimitDecision.resetSeconds}s.`,
              instance: `${origin}${url.pathname}`,
              resolution: `Wait ${rateLimitDecision.resetSeconds} seconds (see Retry-After and RateLimit-Reset headers) before retrying.`,
              rateLimit: rateLimitDecision
            })
          }
        }

        const result = yield* httpEffect.pipe(Effect.result)
        if (result._tag === "Failure") {
          if (isRouteNotFoundError(result.failure)) {
            if (isApiPath) {
              return makeProblemResponse({
                origin,
                status: 404,
                code: "api_route_not_found",
                title: "API route not found",
                detail: `No OpenAgents Control Plane API route matches ${req.method} ${url.pathname}.`,
                instance: `${origin}${url.pathname}`,
                resolution: `Inspect available API operations at ${origin}/openapi.json or ${origin}/.well-known/api-catalog.`,
                rateLimit: rateLimitDecision
              })
            }
            if (wantsMd) {
              return HttpServerResponse.text(buildMarkdownNotFound(origin, url.pathname), {
                status: 404,
                headers: {
                  "content-type": "text/markdown; charset=utf-8",
                  vary: "Accept",
                  link: buildLinkHeader(origin, "/"),
                  "cache-control": "no-store"
                }
              })
            }
          }
          return yield* Effect.fail(result.failure)
        }

        let res = result.success

        // Convert HTML 404 fallbacks on /api/* into RFC 9457 application/problem+json
        if (isApiPath) {
          const ct = (res.headers["content-type"] ?? "").toLowerCase()
          if (res.status === 404 && !ct.includes("json")) {
            return makeProblemResponse({
              origin,
              status: 404,
              code: "api_route_not_found",
              title: "API route not found",
              detail: `No OpenAgents Control Plane API route matches ${req.method} ${url.pathname}.`,
              instance: `${origin}${url.pathname}`,
              resolution: `Inspect available API operations at ${origin}/openapi.json or ${origin}/.well-known/api-catalog.`,
              rateLimit: rateLimitDecision
            })
          }
          if (res.status === 401) {
            res = upgradeApiUnauthorizedToProblemDetails(res, origin, url.pathname)
          }
          return attachApiHeaders(res, origin, url.pathname, rateLimitDecision)
        }

        if (isAskPath && req.method.toUpperCase() !== "OPTIONS") {
          return attachApiHeaders(res, origin, url.pathname, rateLimitDecision)
        }

        // Convert HTML 404 responses to agent-friendly Markdown when Accept: text/markdown
        if (res.status === 404 && wantsMd) {
          return HttpServerResponse.text(buildMarkdownNotFound(origin, url.pathname), {
            status: 404,
            headers: {
              "content-type": "text/markdown; charset=utf-8",
              vary: "Accept",
              link: buildLinkHeader(origin, "/"),
              "cache-control": "no-store"
            }
          })
        }

        // Attach RFC 8288 Link + Vary: Accept headers to SSR homepage HTML
        if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/" && res.status === 200) {
          res = HttpServerResponse.setHeader(res, "vary", "Accept")
          res = HttpServerResponse.setHeader(res, "link", buildLinkHeader(origin, "/"))
        }

        return res
      })
    )

    const registerTextRoute = (
      path: `/${string}`,
      contentType: string,
      builder: (origin: string) => string,
      extraHeaders?: (origin: string) => Record<string, string>
    ) =>
      addDeclaredRoute(
        router,
        {
          method: "GET",
          path,
          authScope: "public",
          summary: `AgentReady public text document ${path}`
        },
        Effect.gen(function*() {
          const req = yield* HttpServerRequest.HttpServerRequest
          const origin = resolveRequestOrigin(toLowercaseHeaders(req))
          return HttpServerResponse.text(builder(origin), {
            status: 200,
            headers: {
              "content-type": contentType,
              "cache-control": "public, max-age=300",
              "access-control-allow-origin": "*",
              ...(extraHeaders ? extraHeaders(origin) : {})
            }
          })
        })
      )

    const registerJsonRoute = (
      path: `/${string}`,
      builder: (origin: string) => unknown,
      contentType = "application/json; charset=utf-8",
      extraHeaders?: (origin: string) => Record<string, string>
    ) =>
      addDeclaredRoute(
        router,
        {
          method: "GET",
          path,
          authScope: "public",
          summary: `AgentReady public JSON discovery document ${path}`
        },
        Effect.gen(function*() {
          const req = yield* HttpServerRequest.HttpServerRequest
          const origin = resolveRequestOrigin(toLowercaseHeaders(req))
          return makeJsonResponse(builder(origin), 200, {
            "content-type": contentType,
            ...(extraHeaders ? extraHeaders(origin) : {})
          })
        })
      )

    // 1. Crawl, RFC 9116 security.txt, Sitemap, SchemaMap, Feeds & llms.txt
    yield* registerTextRoute("/robots.txt", "text/plain; charset=utf-8", buildRobotsTxt)
    yield* registerTextRoute(
      "/.well-known/security.txt",
      "text/plain; charset=utf-8",
      buildSecurityTxt,
      (o) => ({ link: `<${o}/.well-known/security.txt>; rel="canonical"` })
    )
    yield* registerTextRoute(
      "/security.txt",
      "text/plain; charset=utf-8",
      buildSecurityTxt,
      (o) => ({ link: `<${o}/.well-known/security.txt>; rel="canonical"` })
    )
    yield* registerTextRoute("/sitemap.xml", "application/xml; charset=utf-8", buildSitemapXml)
    yield* registerTextRoute("/schemamap.xml", "application/xml; charset=utf-8", buildSchemaMapXml)
    yield* registerTextRoute("/feeds/pages.jsonl", "application/x-ndjson; charset=utf-8", buildPagesFeedJsonl)
    yield* registerTextRoute("/AGENTS.md", "text/markdown; charset=utf-8", buildAgentsMd, (o) => ({
      link: `<${o}/AGENTS.md>; rel="canonical", <${o}/skill.md>; rel="alternate"; type="text/markdown", <${o}/llms.txt>; rel="alternate"; type="text/plain", <${o}/.well-known/agent-skills/openagents/SKILL.md>; rel="alternate"; type="text/markdown"`
    }))
    yield* registerTextRoute("/skill.md", "text/markdown; charset=utf-8", buildOpenAgentsSkillMd, (o) => ({
      link: `<${o}/skill.md>; rel="canonical", <${o}/AGENTS.md>; rel="up"; type="text/markdown", <${o}/agents/register.md>; rel="alternate"; type="text/markdown"`
    }))
    for (const playbook of AGENT_PLAYBOOKS) {
      yield* registerTextRoute(
        playbook.path,
        "text/markdown; charset=utf-8",
        (o) => buildAgentPlaybookMd(playbook.slug, o),
        (o) => ({
          link: `<${o}${playbook.path}>; rel="canonical", <${o}/AGENTS.md>; rel="up"; type="text/markdown"`
        })
      )
    }
    yield* registerTextRoute("/llms.txt", "text/plain; charset=utf-8", buildLlmsTxt)
    yield* registerTextRoute("/llms-full.txt", "text/plain; charset=utf-8", buildGatewayLlmsFullTxt)
    yield* registerTextRoute("/docs/llms.txt", "text/plain; charset=utf-8", buildDocsLlmsTxt)
    yield* registerTextRoute("/api/llms.txt", "text/plain; charset=utf-8", buildApiLlmsTxt)
    for (const guide of GATEWAY_INTEGRATION_GUIDES) {
      yield* registerTextRoute(
        guide.path,
        "text/markdown; charset=utf-8",
        (o) => guide.render(o),
        (o) => ({
          link: `<${o}${guide.path}>; rel="canonical", <${o}/llms-full.txt>; rel="up"; type="text/plain"`
        })
      )
    }
    yield* registerTextRoute("/index.md", "text/markdown; charset=utf-8", buildHomeMarkdown, (o) => ({
      link: buildLinkHeader(o, "/"),
      vary: "Accept"
    }))
    yield* registerTextRoute("/auth.md", "text/markdown; charset=utf-8", buildAuthMd, (o) => ({
      link: `<${o}/auth.md>; rel="canonical"`
    }))
    yield* registerTextRoute("/import.md", "text/markdown; charset=utf-8", buildImportMd, (o) => ({
      link: `<${o}/import.md>; rel="canonical", <${o}/auth.md>; rel="related"; type="text/markdown"`
    }))

    // 2. ARD, AI Catalog, RFC 9727 API Catalog, OpenAPI 3.1, MCP Server Cards & Registry
    yield* registerJsonRoute("/.well-known/ard.json", buildArdCatalog, "application/json; charset=utf-8")
    yield* registerJsonRoute(
      "/.well-known/ai-catalog.json",
      buildAiCatalog,
      "application/ai-catalog+json; charset=utf-8"
    )
    yield* registerJsonRoute(
      "/.well-known/api-catalog",
      buildApiCatalog,
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"; charset=utf-8',
      (o) => ({
        link: `<${o}/.well-known/api-catalog>; rel="api-catalog", <${o}/api/v1/conversations>; rel="item", <${o}/openapi.json>; rel="service-desc"; type="application/vnd.oai.openapi+json", <${o}/docs/api>; rel="service-doc"; type="text/html"`
      })
    )
    yield* registerJsonRoute(
      "/openapi.json",
      buildOpenApiSpec,
      "application/vnd.oai.openapi+json; charset=utf-8"
    )
    yield* registerJsonRoute(
      "/api/openapi.json",
      buildOpenApiSpec,
      "application/vnd.oai.openapi+json; charset=utf-8"
    )
    yield* registerJsonRoute("/server.json", buildMcpRegistryServerJson)
    yield* registerJsonRoute(
      "/.well-known/mcp/server-card.json",
      (o) => buildMcpServerCard(o, "control-plane"),
      "application/mcp-server-card+json; charset=utf-8"
    )
    yield* registerJsonRoute(
      "/mcp/server-card",
      (o) => buildMcpServerCard(o, "control-plane"),
      "application/mcp-server-card+json; charset=utf-8"
    )
    yield* registerJsonRoute(
      "/mcp/gateway/server-card",
      (o) => buildMcpServerCard(o, "gateway"),
      "application/mcp-server-card+json; charset=utf-8"
    )

    // 3. RFC 8414 OAuth Authorization Server Metadata + OIDC alias + RFC 9728 /api/v1 PRM + live agent_auth endpoints
    yield* registerJsonRoute(
      "/.well-known/oauth-authorization-server",
      buildOAuthAuthorizationServerMetadata
    )
    yield* registerJsonRoute(
      "/.well-known/openid-configuration",
      buildOAuthAuthorizationServerMetadata
    )
    yield* registerJsonRoute(
      "/.well-known/oauth-protected-resource/api/v1",
      buildApiV1ProtectedResourceMetadata
    )

    const agentAuthPaths = [
      "/api/auth/agent/identity",
      "/api/auth/agent/claim",
      "/api/auth/agent/events"
    ] as const
    for (const authPath of agentAuthPaths) {
      yield* addDeclaredRoute(
        router,
        {
          method: "OPTIONS",
          path: authPath,
          authScope: "public",
          summary: `CORS preflight for agent auth endpoint ${authPath}`
        },
        Effect.succeed(
          HttpServerResponse.empty({
            status: 204,
            headers: {
              allow: "POST, OPTIONS",
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "POST, OPTIONS",
              "access-control-allow-headers": "Authorization, Content-Type, Accept"
            }
          })
        )
      )
      const handleAgentAuth = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const origin = resolveRequestOrigin(toLowercaseHeaders(req))
        return makeProblemResponse({
          origin,
          status: 401,
          code: "agent_auth_credentials_required",
          title: "Authentication required",
          detail:
            "This OpenAgents agent authentication endpoint requires a verified identity assertion (urn:ietf:params:oauth:token-type:id-jag) or a scoped workspace Bearer token (service_auth).",
          instance: `${origin}${authPath}`,
          resolution: `Follow the walkthrough at ${origin}/auth.md or discover authorization metadata at ${origin}/.well-known/oauth-authorization-server.`,
          extraHeaders: {
            "www-authenticate": `Bearer realm="openagents-auth", resource_metadata="${origin}/.well-known/oauth-protected-resource"`
          }
        })
      })
      yield* addDeclaredRoute(
        router,
        {
          method: "GET",
          path: authPath,
          authScope: "oauth_scoped",
          summary: `OAuth 2.1 agent auth endpoint ${authPath}`
        },
        handleAgentAuth
      )
      yield* addDeclaredRoute(
        router,
        {
          method: "POST",
          path: authPath,
          authScope: "oauth_scoped",
          summary: `OAuth 2.1 agent auth endpoint ${authPath}`
        },
        handleAgentAuth
      )
    }

    // 4. A2A Agent Card & Agent Skills v0.2.0 Discovery Index
    yield* registerJsonRoute("/.well-known/agent-card.json", buildA2aAgentCard)
    yield* registerJsonRoute("/.well-known/agent.json", buildA2aAgentCard)
    yield* registerJsonRoute("/.well-known/agent-skills/index.json", buildAgentSkillsIndex)
    yield* registerTextRoute(
      "/.well-known/agent-skills/openagents/SKILL.md",
      "text/markdown; charset=utf-8",
      buildAgentSkillMd
    )

    // Public contact form submission (`POST /api/contact`).
    yield* addDeclaredRoute(
      router,
      {
        method: "POST",
        path: "/api/contact",
        authScope: "public",
        summary: "Submit a public contact inquiry from /contact"
      },
      Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const clientIp = extractRateLimitClientKey(req.headers)
        if (!checkContactRateLimit(clientIp)) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: "Too many submissions. Please try again later." },
            { status: 429, headers: { "cache-control": "no-store" } }
          )
        }
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase()
        const rawText = yield* req.text.pipe(Effect.catch(() => Effect.succeed("")))
        let payload: Record<string, unknown> = {}
        if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(rawText)
          payload = Object.fromEntries(params.entries())
        } else {
          try {
            const parsed = JSON.parse(rawText)
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              payload = parsed as Record<string, unknown>
            }
          } catch {
            return HttpServerResponse.jsonUnsafe(
              { ok: false, error: "Invalid JSON payload." },
              { status: 400, headers: { "cache-control": "no-store" } }
            )
          }
        }
        const validated = validateContactSubmission(payload)
        if (!validated.ok) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: validated.error },
            { status: 400, headers: { "cache-control": "no-store" } }
          )
        }
        const origin = resolveRequestOrigin(req.headers)
        const receipt = yield* Effect.tryPromise({
          try: () => persistContactSubmission(validated.data, clientIp, { origin }),
          catch: (err) => new Error(err instanceof Error ? err.message : String(err))
        }).pipe(
          Effect.catch((err) =>
            Effect.logError("contact submission persistence failed", err).pipe(
              Effect.as(null)
            )
          )
        )
        if (receipt === null) {
          return HttpServerResponse.jsonUnsafe(
            { ok: false, error: "Could not save your message. Please try again." },
            { status: 500, headers: { "cache-control": "no-store" } }
          )
        }
        if (receipt.email.mode === "live" && !receipt.email.delivered) {
          yield* Effect.logWarning("contact email notification failed", {
            id: receipt.id,
            to: receipt.email.to,
            error: receipt.email.error
          })
        } else {
          yield* Effect.logInfo("contact inquiry received", {
            id: receipt.id,
            topic: validated.data.topic,
            emailDelivered: receipt.email.delivered,
            emailMode: receipt.email.mode,
            emailTo: receipt.email.to
          })
        }
        const acceptsJson = String(req.headers["accept"] ?? "").toLowerCase().includes("application/json")
        if (!acceptsJson && contentType.includes("application/x-www-form-urlencoded")) {
          return HttpServerResponse.empty({
            status: 303,
            headers: {
              location: `/contact?sent=1&id=${encodeURIComponent(receipt.id)}`,
              "cache-control": "no-store"
            }
          })
        }
        return HttpServerResponse.jsonUnsafe(
          {
            ok: true,
            id: receipt.id,
            receivedAt: receipt.receivedAt,
            emailDelivered: receipt.email.delivered,
            emailMode: receipt.email.mode
          },
          { status: 201, headers: { "cache-control": "no-store" } }
        )
      })
    )

    // 5. Public content pages (HTML + Accept: text/markdown negotiation + *.md mirrors)
    for (const page of PUBLIC_PAGES) {
      yield* addDeclaredRoute(
        router,
        {
          method: "GET",
          path: page.path as `/${string}`,
          authScope: "public",
          summary: `Public documentation/marketing page ${page.path}`
        },
        Effect.gen(function*() {
          const req = yield* HttpServerRequest.HttpServerRequest
          const headers = toLowercaseHeaders(req)
          const origin = resolveRequestOrigin(headers)
          const link = buildLinkHeader(origin, page.path)
          if (page.path === "/pricing" && headers["x-coalesce"]?.toLowerCase() === "true") {
            const webHeaders = new Headers()
            for (const [k, v] of Object.entries(headers)) {
              if (k === "host" || k === "x-forwarded-host") continue
              if (typeof v === "string") webHeaders.set(k, v)
            }
            const parsedReqUrl = new URL(req.url, "http://localhost")
            const reqUrl = `http://localhost${parsedReqUrl.pathname}${parsedReqUrl.search}`
            const webRes = yield* Effect.promise(() =>
              PRICING_COALESCE_APP.handle(new Request(reqUrl, { method: "GET", headers: webHeaders }))
            )
            const textBody = yield* Effect.promise(() => webRes.text())
            const outHeaders: Record<string, string> = {}
            webRes.headers.forEach((val, key) => {
              outHeaders[key] = val
            })
            return HttpServerResponse.text(textBody, { status: webRes.status, headers: outHeaders })
          }
          if (prefersMarkdown(headers["accept"])) {
            return HttpServerResponse.text(buildPublicPageMarkdown(page, origin), {
              status: 200,
              headers: {
                "content-type": "text/markdown; charset=utf-8",
                vary: "Accept",
                link,
                "cache-control": "public, max-age=300"
              }
            })
          }
          if (page.path === "/pricing") {
            const parsedUrl = new URL(req.url, origin)
            const activeTheme = resolvePricingColorTheme(parsedUrl.searchParams.get("theme"))
            const relativeUrl = `${parsedUrl.pathname}${parsedUrl.search}`
            const mainHtmlOverride = yield* renderPricingMainHtmlEffect(activeTheme, relativeUrl)
            const html = renderPublicPageHtml({
              path: page.path,
              mdPath: page.mdPath,
              title: page.title,
              description: page.description,
              schemaType: page.schemaType,
              layout: page.layout,
              bodyMarkdown: page.bodyMarkdown(origin),
              origin,
              dateModified: page.lastUpdated ?? "2026-12-28",
              sourceFile: page.sourceFile,
              colorTheme: activeTheme,
              requestUrl: relativeUrl,
              mainHtmlOverride
            })
            return HttpServerResponse.text(html, {
              status: 200,
              headers: {
                "content-type": "text/html; charset=utf-8",
                vary: "Accept",
                link,
                "cache-control": "public, max-age=300"
              }
            })
          }
          return HttpServerResponse.text(buildPublicPageHtml(page, origin), {
            status: 200,
            headers: {
              "content-type": "text/html; charset=utf-8",
              vary: "Accept",
              link,
              "cache-control": "public, max-age=300"
            }
          })
        })
      )
      yield* registerTextRoute(
        page.mdPath as `/${string}`,
        "text/markdown; charset=utf-8",
        (origin) => buildPublicPageMarkdown(page, origin),
        (origin) => ({
          link: buildLinkHeader(origin, page.path),
          vary: "Accept"
        })
      )
    }

    // 6. NLWeb v0.55 /ask endpoint (JSON & SSE streaming)
    yield* addDeclaredRoute(
      router,
      {
        method: "OPTIONS",
        path: "/ask",
        authScope: "public",
        summary: "CORS preflight for NLWeb /ask endpoint"
      },
      Effect.succeed(
        HttpServerResponse.empty({
          status: 204,
          headers: {
            allow: "GET, POST, OPTIONS",
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "Content-Type, Accept"
          }
        })
      )
    )

    yield* addDeclaredRoute(
      router,
      {
        method: "GET",
        path: "/ask",
        authScope: "public",
        summary: "NLWeb v0.55 conversational documentation search (GET)"
      },
      Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const origin = resolveRequestOrigin(headers)
        const url = new URL(req.url, origin)
        const queryText = (url.searchParams.get("query") ?? url.searchParams.get("q") ?? "").trim()
        const streaming =
          url.searchParams.get("streaming") === "true" ||
          (headers["accept"] ?? "").toLowerCase().includes("text/event-stream")
        if (queryText.length === 0) {
          return makeProblemResponse({
            origin,
            status: 400,
            code: "missing_query",
            title: "Missing query parameter",
            detail: 'Provide ?query=<question> or POST {"query":{"text":"<question>"}} to /ask.',
            instance: `${origin}/ask`,
            resolution: `POST JSON {"query":{"text":"How do I connect to OpenAgents MCP?"}} to ${origin}/ask.`
          })
        }
        if (streaming) {
          return HttpServerResponse.text(formatNlWebSse(origin, queryText), {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache",
              "access-control-allow-origin": "*"
            }
          })
        }
        return makeJsonResponse(searchNlWebAsk(origin, queryText), 200, {
          "cache-control": "no-store"
        })
      })
    )

    yield* addDeclaredRoute(
      router,
      {
        method: "POST",
        path: "/ask",
        authScope: "public",
        summary: "NLWeb v0.55 conversational documentation search (POST)"
      },
      Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const origin = resolveRequestOrigin(headers)
        const raw = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
        let parsed: Record<string, unknown> = {}
        try {
          const value = JSON.parse(raw) as unknown
          if (typeof value === "object" && value !== null && !Array.isArray(value)) {
            parsed = value as Record<string, unknown>
          }
        } catch {
          return makeProblemResponse({
            origin,
            status: 400,
            code: "invalid_json",
            title: "Invalid JSON request body",
            detail: 'Request body must be valid JSON matching {"query":{"text":"..."}}.',
            instance: `${origin}/ask`,
            resolution: `Send Content-Type: application/json with {"query":{"text":"What is OpenAgents?"}}.`
          })
        }
        const queryObj =
          typeof parsed["query"] === "object" && parsed["query"] !== null
            ? (parsed["query"] as Record<string, unknown>)
            : null
        const queryText =
          typeof queryObj?.["text"] === "string"
            ? queryObj["text"].trim()
            : typeof parsed["query"] === "string"
              ? parsed["query"].trim()
              : ""
        if (queryText.length === 0) {
          return makeProblemResponse({
            origin,
            status: 400,
            code: "missing_query_text",
            title: "Missing query.text",
            detail: "NLWeb /ask requires a non-empty string at query.text.",
            instance: `${origin}/ask`,
            resolution: `POST {"query":{"text":"How do I authenticate to OpenAgents?"}} to ${origin}/ask.`
          })
        }
        const preferObj =
          typeof parsed["prefer"] === "object" && parsed["prefer"] !== null
            ? (parsed["prefer"] as Record<string, unknown>)
            : null
        const streaming =
          preferObj?.["streaming"] === true ||
          (headers["accept"] ?? "").toLowerCase().includes("text/event-stream")
        if (streaming) {
          return HttpServerResponse.text(formatNlWebSse(origin, queryText), {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache",
              "access-control-allow-origin": "*"
            }
          })
        }
        return makeJsonResponse(searchNlWebAsk(origin, queryText), 200, {
          "cache-control": "no-store"
        })
      })
    )
  })
)
