import fs from "node:fs"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import {
  AGENT_PLAYBOOKS,
  buildAgentPlaybookMd,
  buildAgentsMd
} from "../server/AgentOnboardingDocs.ts"
import {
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
  buildLlmsTxt,
  buildMcpRegistryServerJson,
  buildMcpServerCard,
  buildOpenApiSpec,
  buildPagesFeedJsonl,
  buildPublicPageHtml,
  buildPublicPageMarkdown,
  buildSitemapXml,
  PUBLIC_PAGES,
  searchNlWebAsk
} from "../server/AgentReadyData.ts"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { DOCS_NAV_GROUPS, DOCS_PAGES } from "../server/docsPages.ts"

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..")
const WEB_ROOT = path.join(REPO_ROOT, "apps/web")
const ORIGIN = "https://openagents.com"

const makeDocsHandler = () => {
  const MockRoot = HttpRouter.use((router) =>
    Effect.gen(function*() {
      yield* router.add(
        "GET",
        "/",
        Effect.succeed(
          HttpServerResponse.text("<!doctype html><html><body>OpenAgents</body></html>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" }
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
    })
  )
  const appLayer = Layer.mergeAll(AgentReadyRoutes, MockRoot).pipe(
    Layer.provide(HttpServer.layerServices)
  )
  return HttpRouter.toWebHandler(appLayer)
}

const normalizeRoutePattern = (rawPath: string): string =>
  rawPath
    .split("?")[0]!
    .split("#")[0]!
    .replace(/\/+$/, "")
    .replace(/\{[^}]+\}/g, ":param")
    .replace(/<[^>]+>/g, ":param")
    .replace(/:[a-zA-Z0-9_]+/g, ":param")

const collectMountedRoutePatterns = (): ReadonlySet<string> => {
  const patterns = new Set<string>()
  const scanDirs = [
    path.join(WEB_ROOT, "src/server/routes"),
    path.join(WEB_ROOT, "src/mcp")
  ]
  const files: Array<string> = [
    path.join(WEB_ROOT, "src/server/AgentReadyRoutes.ts"),
    path.join(WEB_ROOT, "src/server/apiRoutes.ts"),
    path.join(REPO_ROOT, "packages/agent/src/q/programmaticHttpRouter.ts")
  ]
  for (const dir of scanDirs) {
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
        files.push(path.join(dir, entry))
      }
    }
  }

  for (const file of files) {
    if (!fs.existsSync(file)) continue
    const src = fs.readFileSync(file, "utf8")
    // DeclaredRouteSpec `path: "/..."`, API_ROUTE_AUTH_POLICY `"GET /..."`, and router.add("GET", "/...")
    for (const m of src.matchAll(/(?:path:\s*|(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s+|["'`])((?:\/api|\/v1|\/mcp|\/ask|\/\.well-known)[a-zA-Z0-9_/:{}.*-]*)/g)) {
      const candidate = m[1]!
      if (candidate.endsWith("/")) continue
      patterns.add(normalizeRoutePattern(candidate))
    }
  }
  return patterns
}

const routeMatchesMounted = (citedPath: string, mounted: ReadonlySet<string>): boolean => {
  const norm = normalizeRoutePattern(citedPath)
  // Wildcard doc summaries like `/api/*`, `/api/v1/*`, `/api/auth/*`, `/v1/*`
  if (norm.endsWith("/*")) {
    const prefix = norm.slice(0, -1) // keeps trailing `/`
    for (const p of mounted) {
      if (p.startsWith(prefix)) return true
    }
    return false
  }
  if (mounted.has(norm)) return true
  const citedParts = norm.split("/")
  for (const p of mounted) {
    const pParts = p.split("/")
    if (pParts.length !== citedParts.length) continue
    let ok = true
    for (let i = 0; i < pParts.length; i++) {
      if (pParts[i] === ":param" || citedParts[i] === ":param" || pParts[i] === "*") continue
      if (pParts[i] !== citedParts[i]) {
        ok = false
        break
      }
    }
    if (ok) return true
  }
  return false
}

const extractFencedShellBlocks = (markdown: string): ReadonlyArray<string> => {
  const blocks: Array<string> = []
  const re = /```(?:sh|bash|zsh|shell)\n([\s\S]*?)```/g
  for (const m of markdown.matchAll(re)) {
    blocks.push(m[1]!)
  }
  return blocks
}

const collectWorkspacePackageNames = (): ReadonlySet<string> => {
  const names = new Set<string>()
  const pkgsDir = path.join(REPO_ROOT, "packages")
  for (const entry of fs.readdirSync(pkgsDir)) {
    const pkgJson = path.join(pkgsDir, entry, "package.json")
    if (!fs.existsSync(pkgJson)) continue
    const parsed = JSON.parse(fs.readFileSync(pkgJson, "utf8")) as { name?: string }
    if (typeof parsed.name === "string") names.add(parsed.name)
  }
  return names
}

const collectAllPublicMarkdownDocs = (): ReadonlyArray<{
  readonly label: string
  readonly markdown: string
}> => [
  ...DOCS_PAGES.map((doc) => ({
    label: doc.path,
    markdown: buildPublicPageMarkdown(
      PUBLIC_PAGES.find((p) => p.path === doc.path)!,
      ORIGIN
    )
  })),
  { label: "/index.md", markdown: buildHomeMarkdown(ORIGIN) },
  { label: "/llms.txt", markdown: buildLlmsTxt(ORIGIN) },
  { label: "/docs/llms.txt", markdown: buildDocsLlmsTxt(ORIGIN) },
  { label: "/api/llms.txt", markdown: buildApiLlmsTxt(ORIGIN) },
  { label: "/auth.md", markdown: buildAuthMd(ORIGIN) },
  { label: "/.well-known/agent-skills/openagents/SKILL.md", markdown: buildAgentSkillMd(ORIGIN) },
  { label: "/AGENTS.md", markdown: buildAgentsMd(ORIGIN) },
  ...AGENT_PLAYBOOKS.map((pb) => ({
    label: pb.path,
    markdown: buildAgentPlaybookMd(pb.slug, ORIGIN)
  }))
]

describe("Public /docs & Discovery Fail-Closed Truth Contract (#14701)", () => {
  it("keeps every DOCS_PAGES entry registered in nav, /docs/llms.txt, /sitemap.xml, /feeds/pages.jsonl, and serving 200 HTML + Markdown", async () => {
    const docsLlms = buildDocsLlmsTxt(ORIGIN)
    const sitemap = buildSitemapXml(ORIGIN)
    const feed = buildPagesFeedJsonl(ORIGIN)
    const navPaths = new Set(DOCS_NAV_GROUPS.flatMap((g) => g.items.map((i) => i.path)))

    const { handler, dispose } = makeDocsHandler()
    try {
      for (const doc of DOCS_PAGES) {
        assert.isTrue(navPaths.has(doc.path), `${doc.path} missing from DOCS_NAV_GROUPS`)
        assert.include(docsLlms, `${ORIGIN}${doc.mdPath}`, `${doc.mdPath} missing from /docs/llms.txt`)
        assert.include(sitemap, `<loc>${ORIGIN}${doc.path}</loc>`, `${doc.path} missing from /sitemap.xml`)
        assert.include(feed, `"url":"${ORIGIN}${doc.path}"`, `${doc.path} missing from /feeds/pages.jsonl`)

        const htmlRes = await handler(new Request(`${ORIGIN}${doc.path}`))
        assert.strictEqual(htmlRes.status, 200, `GET ${doc.path} must return 200`)
        assert.include(htmlRes.headers.get("content-type") ?? "", "text/html")

        const mdRes = await handler(new Request(`${ORIGIN}${doc.mdPath}`))
        assert.strictEqual(mdRes.status, 200, `GET ${doc.mdPath} must return 200`)
        assert.include(mdRes.headers.get("content-type") ?? "", "text/markdown")

        const negRes = await handler(
          new Request(`${ORIGIN}${doc.path}`, { headers: { Accept: "text/markdown" } })
        )
        assert.strictEqual(negRes.status, 200, `Accept: text/markdown on ${doc.path} must return 200`)
        assert.include(negRes.headers.get("content-type") ?? "", "text/markdown")
      }
    } finally {
      await dispose()
    }
  })

  it("verifies every internal /docs, /agents, *.md, and /.well-known link in public docs resolves to HTTP 200 (or exists in public/)", async () => {
    const docs = collectAllPublicMarkdownDocs()
    const publicDir = path.join(WEB_ROOT, "public")
    // Routes served by other routers (SPA/OAuth/MCP) that are intentionally outside AgentReadyRoutes
    const externalRouterPaths = new Set([
      "/login",
      "/chat",
      "/settings",
      "/download",
      "/changelog",
      "/pricing",
      "/markets",
      "/models",
      "/models/pq4a",
      "/teams",
      "/activate",
      "/ask",
      "/mcp",
      "/mcp/gateway",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource/mcp/gateway",
      "/.well-known/oauth-client.json",
      "/.well-known/jwks.json"
    ])

    const linksToProbe = new Set<string>()
    for (const { markdown } of docs) {
      for (const m of markdown.matchAll(/https:\/\/openagents\.com(\/[a-zA-Z0-9._/-]+)/g)) {
        const pathname = m[1]!.replace(/[.,;:)`]+$/, "")
        if (
          pathname.startsWith("/api/") ||
          pathname.startsWith("/v1/") ||
          pathname.includes("<") ||
          pathname.includes("{") ||
          pathname.includes("*")
        ) {
          continue
        }
        if (pathname.endsWith(".cjs") || pathname.endsWith(".mjs")) {
          const filename = path.basename(pathname)
          assert.isTrue(
            fs.existsSync(path.join(publicDir, filename)),
            `Standalone CLI link ${pathname} missing from apps/web/public/${filename}`
          )
          continue
        }
        if (externalRouterPaths.has(pathname)) continue
        linksToProbe.add(pathname)
      }
    }

    const { handler, dispose } = makeDocsHandler()
    try {
      for (const pathname of linksToProbe) {
        const res = await handler(new Request(`${ORIGIN}${pathname}`))
        assert.strictEqual(res.status, 200, `Internal doc link ${pathname} returned HTTP ${res.status}`)
      }
    } finally {
      await dispose()
    }
  })

  it("verifies every /api/* and /v1/* route cited in public docs exists in live mounted route tables or Desktop loopback router", () => {
    const mounted = collectMountedRoutePatterns()
    const docs = collectAllPublicMarkdownDocs()
    // Documented example non-existent route in the RFC 9457 404 sample on /docs/api
    const intentionalExample404s = new Set(["/api/v1/unknown"])

    for (const { label, markdown } of docs) {
      // Check backticked paths and full openagents.com URLs
      const cited = new Set<string>()
      for (const m of markdown.matchAll(/`(?:(?:GET|POST|PUT|PATCH|DELETE)\s+)?((?:\/api|\/v1)\/[a-zA-Z0-9_/:{}.<>*-]+)`/g)) {
        cited.add(m[1]!)
      }
      for (const m of markdown.matchAll(/https:\/\/openagents\.com((?:\/api|\/v1)\/[a-zA-Z0-9_/:{}.<>*-]+)/g)) {
        cited.add(m[1]!.replace(/[.,;:)`]+$/, ""))
      }

      for (const rawPath of cited) {
        const cleanPath = rawPath.split("?")[0]!.split("#")[0]!.replace(/\/+$/, "")
        if (!cleanPath || cleanPath === "/api/v1" || cleanPath === "/v1" || cleanPath.includes("...")) continue
        if (intentionalExample404s.has(cleanPath)) continue
        assert.isTrue(
          routeMatchesMounted(cleanPath, mounted),
          `Phantom or drifted route "${cleanPath}" cited in ${label}`
        )
      }
    }
  })

  it("verifies every CLI subcommand, verb, and psionic-qwen4-serve flag in public docs matches real source", () => {
    const docs = collectAllPublicMarkdownDocs()

    // 1. Live `oa-desktop` subcommands & verbs
    const oaDesktopSrc = fs.readFileSync(path.join(WEB_ROOT, "src/standalone/oa-desktop.ts"), "utf8")
    const oaDesktopSubSrc = fs.readFileSync(
      path.join(WEB_ROOT, "src/standalone/oa-desktop/subcommands.ts"),
      "utf8"
    )
    const oaDesktopAgentQSrc = fs.readFileSync(
      path.join(WEB_ROOT, "src/standalone/oa-desktop/agent-q.ts"),
      "utf8"
    )
    const validOaDesktopSubs = new Set(
      [...oaDesktopSrc.matchAll(/sub === "([a-z-]+)"/g)].map((m) => m[1]!)
    )
    assert.isTrue(validOaDesktopSubs.has("pair"), "oa-desktop parser must detect `pair`")
    const validChatsActions = new Set(["list", "search", "read"])
    for (const a of validChatsActions) assert.include(oaDesktopSubSrc, `"${a}"`)
    const validWorktreeActions = new Set(["ensure", "list", "status", "remove"])
    for (const a of validWorktreeActions) assert.include(oaDesktopSubSrc, `"${a}"`)
    const validAgentQActions = new Set(
      [...oaDesktopAgentQSrc.matchAll(/(?:action|sub|cmd) === "([a-z-]+)"|case "([a-z-]+)":/g)]
        .map((m) => m[1] ?? m[2]!)
        .filter(Boolean)
    )

    // 2. Live `oa-pro` subcommands
    const oaProSrc = fs.readFileSync(path.join(WEB_ROOT, "src/standalone/oa-pro.ts"), "utf8")
    const validOaProSubs = new Set(
      [...oaProSrc.matchAll(/subcommand === "([a-z-]+)"|case "([a-z-]+)":/g)]
        .map((m) => m[1] ?? m[2]!)
        .filter(Boolean)
    )

    // 3. Live `oa-mcp` subcommands
    const oaMcpSrc = fs.readFileSync(path.join(WEB_ROOT, "src/standalone/oa-mcp.ts"), "utf8")
    const validOaMcpSubs = new Set(
      [...oaMcpSrc.matchAll(/cmd === "([a-z-]+)"/g)].map((m) => m[1]!)
    )

    // 4. Live Coax `openagents` CLI subcommands (`HELP_NAMES` in apps/cli/main.coax)
    const coaxMainSrc = fs.readFileSync(path.join(REPO_ROOT, "apps/cli/main.coax"), "utf8")
    const helpNamesMatch = /HELP_NAMES\s*::\s*\[HELP_N\]\s*string\.\[([\s\S]*?)\];/.exec(coaxMainSrc)
    assert.isNotNull(helpNamesMatch, "Could not parse HELP_NAMES in apps/cli/main.coax")
    const validOpenAgentsSubs = new Set(
      [...helpNamesMatch![1]!.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]!)
    )

    // 5. Live `psionic-qwen4-serve` flags
    const qwenArgsSrc =
      fs.readFileSync(
        path.join(REPO_ROOT, "apps/desktop/src/main/psionic/qwen4-server-args.ts"),
        "utf8"
      ) +
      "\n" +
      fs.readFileSync(path.join(REPO_ROOT, "apps/daemon/host-infer.coax"), "utf8")
    const validQwenFlags = new Set(
      [...qwenArgsSrc.matchAll(/"(--[a-z0-9-]+)"/g)].map((m) => m[1]!)
    )

    for (const { label, markdown } of docs) {
      for (const block of extractFencedShellBlocks(markdown)) {
        // Join line continuations (`\` + newline)
        const joined = block.replace(/\\\n\s*/g, " ")
        for (const rawLine of joined.split("\n")) {
          const line = rawLine.trim()
          if (!line || line.startsWith("#")) continue

          // Check `oa-desktop` invocations
          for (const m of line.matchAll(/(?<![/.a-zA-Z0-9_-])\boa-desktop\s+([a-z-]+)(?:\s+([a-z-]+))?/g)) {
            const sub = m[1]!
            const verb = m[2]
            assert.isTrue(
              validOaDesktopSubs.has(sub),
              `Unknown oa-desktop subcommand "${sub}" in ${label}: ${line}`
            )
            if (sub === "chats") {
              assert.isTrue(
                verb !== undefined && validChatsActions.has(verb),
                `oa-desktop chats requires verb list|search|read in ${label}: ${line}`
              )
            }
            if (sub === "worktree") {
              assert.isTrue(
                verb !== undefined && validWorktreeActions.has(verb),
                `oa-desktop worktree requires verb ensure|list|status|remove in ${label}: ${line}`
              )
            }
            if (sub === "agent-q" && verb) {
              assert.isTrue(
                validAgentQActions.has(verb),
                `Unknown oa-desktop agent-q action "${verb}" in ${label}: ${line}`
              )
            }
          }

          // Check `oa-pro` invocations
          for (const m of line.matchAll(/(?<![/.a-zA-Z0-9_-])\boa-pro\s+([a-z-]+)/g)) {
            const sub = m[1]!
            assert.isTrue(
              validOaProSubs.has(sub),
              `Unknown oa-pro subcommand "${sub}" in ${label}: ${line}`
            )
          }

          // Check `oa-mcp` invocations
          for (const m of line.matchAll(/(?<![/.a-zA-Z0-9_-])\boa-mcp\s+([a-z-]+)/g)) {
            const sub = m[1]!
            assert.isTrue(
              validOaMcpSubs.has(sub),
              `Unknown oa-mcp subcommand "${sub}" in ${label}: ${line}`
            )
          }

          // Check `openagents` CLI invocations
          for (const m of line.matchAll(/(?:^|[;&|]\s*)openagents\s+([a-z0-9-]+)/g)) {
            const sub = m[1]!
            assert.isTrue(
              validOpenAgentsSubs.has(sub),
              `Unknown openagents CLI subcommand "${sub}" in ${label}: ${line}`
            )
          }

          // Check `psionic-qwen4-serve` flags
          if (/\bpsionic-qwen4-serve\b/.test(line)) {
            for (const fm of line.matchAll(/\s(--[a-z0-9-]+)/g)) {
              const flag = fm[1]!
              assert.isTrue(
                validQwenFlags.has(flag),
                `Unknown psionic-qwen4-serve flag "${flag}" in ${label}: ${line}`
              )
            }
          }
        }
      }
    }
  })

  it("verifies every @openagentsinc/* package referenced in install/npx commands exists in packages/", () => {
    const validPackages = collectWorkspacePackageNames()
    const docs = collectAllPublicMarkdownDocs()

    for (const { label, markdown } of docs) {
      for (const m of markdown.matchAll(/(?:npm\s+(?:install|i)|pnpm\s+add|npx)\s+(@openagentsinc\/[a-z0-9-]+)/g)) {
        const pkg = m[1]!
        assert.isTrue(
          validPackages.has(pkg),
          `Phantom workspace package "${pkg}" cited in ${label}`
        )
      }
    }
  })

  it("bans retired docs.openagents.com/Autopilot links, private repo URLs in public manifests, and crypto/sats in v1 billing docs", () => {
    const docs = collectAllPublicMarkdownDocs()
    const pluginJson = fs.readFileSync(path.join(WEB_ROOT, "plugin.json"), "utf8")
    const jsonManifests: ReadonlyArray<{ readonly label: string; readonly payload: string }> = [
      { label: "/mcp/server-card", payload: JSON.stringify(buildMcpServerCard(ORIGIN, "control-plane")) },
      { label: "/mcp/gateway/server-card", payload: JSON.stringify(buildMcpServerCard(ORIGIN, "gateway")) },
      { label: "/server.json", payload: JSON.stringify(buildMcpRegistryServerJson(ORIGIN)) },
      { label: "/.well-known/ard.json", payload: JSON.stringify(buildArdCatalog(ORIGIN)) },
      { label: "/.well-known/ai-catalog.json", payload: JSON.stringify(buildAiCatalog(ORIGIN)) },
      { label: "/.well-known/api-catalog", payload: JSON.stringify(buildApiCatalog(ORIGIN)) },
      { label: "/.well-known/agent-card.json", payload: JSON.stringify(buildA2aAgentCard(ORIGIN)) },
      { label: "/.well-known/agent-skills/index.json", payload: JSON.stringify(buildAgentSkillsIndex(ORIGIN)) },
      { label: "/openapi.json", payload: JSON.stringify(buildOpenApiSpec(ORIGIN)) },
      { label: "apps/web/plugin.json", payload: pluginJson }
    ]

    for (const { label, markdown } of docs) {
      assert.notInclude(markdown, "docs.openagents.com", `Retired docs.openagents.com link in ${label}`)
      assert.notMatch(markdown, /\bAutopilot\b/, `Retired Autopilot branding in ${label}`)
    }

    for (const { label, payload } of jsonManifests) {
      assert.notInclude(payload, "docs.openagents.com", `Retired docs.openagents.com link in ${label}`)
      assert.notMatch(payload, /\bAutopilot\b/, `Retired Autopilot branding in ${label}`)
      assert.notInclude(
        payload,
        "https://github.com/OpenAgentsInc/openagents.com",
        `Private openagents.com repo URL leaked in public manifest ${label}`
      )
    }

    // v1.0 UI/docs USD credits only — zero sats/Bitcoin/Lightning in billing/quickstart/RSI docs
    const billingLabels = new Set(["/docs/quickstart", "/docs/api-keys", "/agents/rsi.md"])
    for (const { label, markdown } of docs) {
      if (!billingLabels.has(label)) continue
      assert.notMatch(
        markdown,
        /\b(sats?|bitcoin|btc|lightning)\b/i,
        `Crypto/sats term leaked into v1 billing doc ${label}`
      )
    }
  })

  it("verifies auto-generated /openapi.json, /mcp/server-card, CLI, and Action Bus reference coverage (#14702)", () => {
    const spec = buildOpenApiSpec(ORIGIN) as {
      readonly paths: Record<string, Record<string, { readonly operationId?: string; readonly parameters?: ReadonlyArray<{ readonly name: string; readonly in: string }> }>>
      readonly tags: ReadonlyArray<{ readonly name: string }>
    }
    const pathKeys = Object.keys(spec.paths)
    assert.isAtLeast(pathKeys.length, 200, `Expected >= 200 OpenAPI paths, got ${pathKeys.length}`)
    assert.isDefined(spec.paths["/api/v1/chat/completions"]?.["post"], "POST /api/v1/chat/completions missing from OpenAPI")
    assert.isDefined(spec.paths["/v1/models"]?.["get"], "GET /v1/models missing from OpenAPI")
    assert.isDefined(spec.paths["/api/v1/invoke"]?.["post"], "POST /api/v1/invoke missing from OpenAPI")
    assert.isDefined(spec.paths["/api/v1/catalog/export"]?.["get"], "GET /api/v1/catalog/export missing from OpenAPI")
    assert.isDefined(spec.paths["/api/connectors/openapi"]?.["post"], "POST /api/connectors/openapi missing from OpenAPI")
    assert.isDefined(spec.paths["/api/teams/{id}/docs"]?.["get"], "GET /api/teams/{id}/docs missing from OpenAPI")

    const opIds = new Set<string>()
    for (const [p, ops] of Object.entries(spec.paths)) {
      const expectedParams = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!)
      for (const [method, op] of Object.entries(ops)) {
        assert.isString(op.operationId, `Missing operationId for ${method.toUpperCase()} ${p}`)
        assert.isFalse(opIds.has(op.operationId!), `Duplicate operationId ${op.operationId} at ${method.toUpperCase()} ${p}`)
        opIds.add(op.operationId!)
        const declaredPathParams = new Set(
          (op.parameters ?? []).filter((param) => param.in === "path").map((param) => param.name)
        )
        for (const reqParam of expectedParams) {
          assert.isTrue(
            declaredPathParams.has(reqParam),
            `Missing OpenAPI path parameter "{${reqParam}}" on ${method.toUpperCase()} ${p}`
          )
        }
      }
    }

    const cpCard = buildMcpServerCard(ORIGIN, "control-plane")
    assert.isAtLeast(cpCard.tools.length, 100, `Expected >= 100 Control Plane MCP tools, got ${cpCard.tools.length}`)
    const cpToolNames = new Set(cpCard.tools.map((t) => t.name))
    assert.isTrue(cpToolNames.has("docs_list"), "docs_list missing from /mcp/server-card")
    assert.isTrue(cpToolNames.has("docs_edit"), "docs_edit missing from /mcp/server-card")

    const actionsDoc = DOCS_PAGES.find((d) => d.path === "/docs/api/actions")
    assert.isDefined(actionsDoc, "/docs/api/actions page missing")
    assert.include(actionsDoc!.bodyMarkdown(ORIGIN, "2026-11-28", `${ORIGIN}/docs`), "openagents.rsi.")

    const coaxCliDoc = DOCS_PAGES.find((d) => d.path === "/docs/cli/openagents")
    assert.isDefined(coaxCliDoc, "/docs/cli/openagents page missing")
    assert.include(coaxCliDoc!.bodyMarkdown(ORIGIN, "2026-11-28", `${ORIGIN}/docs`), "openagents rpc")
  })

  it("verifies Wave 3 Markdown sources, Darklit /docs UX (callouts, ordered lists, ToC, search, Edit on GitHub) & full-body /ask indexing (#14703)", () => {
    for (const doc of DOCS_PAGES) {
      assert.isTrue(
        doc.sourceFile.startsWith("apps/web/content/docs/"),
        `Expected real Markdown sourceFile for ${doc.path}, got ${doc.sourceFile}`
      )
      assert.isTrue(
        fs.existsSync(path.join(REPO_ROOT, doc.sourceFile)),
        `Missing Markdown file on disk: ${doc.sourceFile}`
      )
      assert.match(doc.lastUpdated, /^\d{4}-\d{2}-\d{2}$/, `Invalid lastUpdated date on ${doc.path}`)
    }

    const quickstartHtml = buildPublicPageHtml(
      PUBLIC_PAGES.find((p) => p.path === "/docs/quickstart")!,
      ORIGIN
    )
    assert.include(quickstartHtml, 'class="oa-callout" data-kind="tip"', "GitHub alert callout not rendered")
    assert.include(quickstartHtml, 'class="oa-docs-toc"', "Right-rail ToC not rendered")
    assert.include(quickstartHtml, 'class="oa-docs-search-input"', "Inline /docs search box not rendered")
    assert.include(
      quickstartHtml,
      "https://github.com/OpenAgentsInc/openagents/blob/main/apps/web/content/docs/quickstart.md",
      "Edit on GitHub link missing"
    )

    const sandboxesHtml = buildPublicPageHtml(
      PUBLIC_PAGES.find((p) => p.path === "/docs/sandboxes")!,
      ORIGIN
    )
    assert.include(sandboxesHtml, "<ol><li>", "Ordered list not rendered on /docs/sandboxes")

    // Full-body section indexing in searchNlWebAsk
    const askTee = searchNlWebAsk(ORIGIN, "X-OpenAgents-Min-Tier")
    assert.isTrue(
      askTee.results.some((r) => (r.url ?? "").includes("/docs/models/confidential-cloud")),
      "Full-body /ask search failed to match X-OpenAgents-Min-Tier in /docs/models/confidential-cloud"
    )
  })
})
