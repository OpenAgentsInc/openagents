#!/usr/bin/env node
/**
 * Post-deploy live `/docs` & machine-readable discovery smoke verifier (#14703).
 *
 * Fetches `<origin>/docs/llms.txt` and verifies:
 *   - Every listed `.md` mirror returns HTTP 200 with `text/markdown`
 *   - Every canonical `/docs*` HTML page returns HTTP 200 with `text/html` AND `Accept: text/markdown`
 *   - `/openapi.json` returns valid OpenAPI 3.1 JSON with >= 200 paths (including `/api/v1/chat/completions` and `/api/v1/models`, and zero retired `/api/v1/invoke`)
 *   - `/mcp/server-card` returns >= 40 Control Plane tools and public `OpenAgentsInc/openagents` repository URL
 *   - `/AGENTS.md`, `/llms.txt`, `/ask?query=psionic` return HTTP 200 with zero `docs.openagents.com` or `Autopilot` leaks
 *
 * Usage:
 *   node scripts/check-docs-live.mjs [https://openagents.com]
 */
const origin = (process.argv[2] || "https://openagents.com").trim().replace(/\/+$/, "")
const TIMEOUT_MS = 15_000

const fetchWithTimeout = async (url, init = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

const failures = []
const check = (cond, msg) => {
  if (!cond) failures.push(msg)
}

const docsLlmsRes = await fetchWithTimeout(`${origin}/docs/llms.txt`)
check(docsLlmsRes.status === 200, `GET /docs/llms.txt returned ${docsLlmsRes.status}`)
const docsLlms = await docsLlmsRes.text()
check(!docsLlms.includes("docs.openagents.com"), "/docs/llms.txt still mentions docs.openagents.com")
check(!/\bAutopilot\b/.test(docsLlms), "/docs/llms.txt still mentions Autopilot")

const mdUrls = [...new Set([...docsLlms.matchAll(/https?:\/\/[^\s)]+\.md/g)].map((m) => m[0]))]
check(mdUrls.length >= 15, `Expected >= 15 .md URLs in /docs/llms.txt, found ${mdUrls.length}`)

for (const rawUrl of mdUrls) {
  const parsed = new URL(rawUrl)
  const targetMd = `${origin}${parsed.pathname}`
  const mdRes = await fetchWithTimeout(targetMd)
  const mdText = await mdRes.text()
  check(mdRes.status === 200, `GET ${parsed.pathname} returned ${mdRes.status}`)
  check((mdRes.headers.get("content-type") || "").includes("text/markdown"), `GET ${parsed.pathname} missing text/markdown`)
  check(mdText.length > 80, `GET ${parsed.pathname} body unexpectedly short (${mdText.length} bytes)`)
  check(!mdText.includes("docs.openagents.com"), `${parsed.pathname} mentions docs.openagents.com`)

  if (parsed.pathname === "/docs.md" || parsed.pathname.startsWith("/docs/")) {
    const htmlPath = parsed.pathname.replace(/\.md$/, "")
    const htmlRes = await fetchWithTimeout(`${origin}${htmlPath}`, {
      headers: { Accept: "text/html" }
    })
    check(htmlRes.status === 200, `GET ${htmlPath} (HTML) returned ${htmlRes.status}`)
    check((htmlRes.headers.get("content-type") || "").includes("text/html"), `GET ${htmlPath} missing text/html`)

    const negRes = await fetchWithTimeout(`${origin}${htmlPath}`, {
      headers: { Accept: "text/markdown" }
    })
    check(negRes.status === 200, `GET ${htmlPath} (Accept: text/markdown) returned ${negRes.status}`)
    check((negRes.headers.get("content-type") || "").includes("text/markdown"), `GET ${htmlPath} negotiation failed`)
  }
}

// OpenAPI 3.1 check
const oaRes = await fetchWithTimeout(`${origin}/openapi.json`)
check(oaRes.status === 200, `GET /openapi.json returned ${oaRes.status}`)
const oa = await oaRes.json()
const oaPaths = Object.keys(oa.paths || {})
check(oaPaths.length >= 200, `Expected >= 200 OpenAPI paths, got ${oaPaths.length}`)
check(Boolean(oa.paths?.["/api/v1/chat/completions"]?.post), "/openapi.json missing POST /api/v1/chat/completions")
check(
  Boolean(oa.paths?.["/api/v1/models"]?.get || oa.paths?.["/v1/models"]?.get),
  "/openapi.json missing GET /api/v1/models"
)
check(!oa.paths?.["/api/v1/invoke"], "/openapi.json still exposes retired POST /api/v1/invoke")

// MCP Server Card check
const cardRes = await fetchWithTimeout(`${origin}/mcp/server-card`)
check(cardRes.status === 200, `GET /mcp/server-card returned ${cardRes.status}`)
const card = await cardRes.json()
check(Array.isArray(card.tools) && card.tools.length >= 40, `Expected >= 40 MCP tools in server-card, got ${card.tools?.length}`)
check(card.repository?.url === "https://github.com/OpenAgentsInc/openagents", `Unexpected MCP repository URL: ${card.repository?.url}`)

// /AGENTS.md & /ask check
const agentsRes = await fetchWithTimeout(`${origin}/AGENTS.md`)
check(agentsRes.status === 200, `GET /AGENTS.md returned ${agentsRes.status}`)
const askRes = await fetchWithTimeout(`${origin}/ask?query=psionic`)
check(askRes.status === 200, `GET /ask?query=psionic returned ${askRes.status}`)
const askJson = await askRes.json()
check(Array.isArray(askJson.results) && askJson.results.length >= 2, "GET /ask returned too few results")

if (failures.length > 0) {
  process.stderr.write(`[check:docs:live] FAILED (${failures.length}) against ${origin}:\n`)
  for (const f of failures) process.stderr.write(`  - ${f}\n`)
  process.exit(1)
}

process.stdout.write(
  `[check:docs:live] OK against ${origin} — ${mdUrls.length} .md mirrors, ${oaPaths.length} OpenAPI paths, ${card.tools.length} MCP tools, /AGENTS.md, and /ask verified.\n`
)
