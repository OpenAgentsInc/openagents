#!/usr/bin/env node
/**
 * Deterministic public `/docs` reference artifact generator & fail-closed drift checker (#14702).
 *
 * Extracts canonical machine-readable specs directly from live codebase sources:
 *   - `src/generated/docs/cli-reference.json` — All 9 CLIs/daemons (`openagents`, `oa-desktop`,
 *     `oa-pro`, `oa-mcp`, `oa-chats`, `openagents-mcp`, `desktop-host-bridge`, `openagents-host`, `oa:slack`)
 *   - `src/generated/docs/openapi-routes.json` — Public/developer HTTP routes from `src/server/routes/*.ts` & `routeAuth.ts`
 *   - `src/generated/docs/mcp-tools.json` — All `Tool.make(...)` definitions from `src/mcp/*.ts`
 *   - `src/generated/docs/models.json` — Canonical `MESH_SUPPORTED_MODELS` + `psionic-qwen4-serve` flags
 *   - `src/generated/docs/action-bus.json` — All `openagents.*` Workspace Action Bus actions from `packages/workspace-sdk/Generated/catalog.json`
 *
 * Usage:
 *   node scripts/generate-docs-artifacts.mjs          # Regenerate all artifacts
 *   node scripts/generate-docs-artifacts.mjs --check  # Fail closed on any drift
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(scriptDir, "..")
const repoRoot = path.resolve(webRoot, "../..")
const outDir = path.join(webRoot, "src/generated/docs")
const checkOnly = process.argv.slice(2).includes("--check")

const readUtf8 = (relPath) => fs.readFileSync(path.join(repoRoot, relPath), "utf8")

const extractStringLiterals = (block) => {
  const out = []
  for (const m of block.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
    out.push(m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"))
  }
  return out
}

const extractUsageLines = (src, binaryName) => {
  const lines = []
  const re = new RegExp(`["'\`]\\s*(${binaryName}\\s+[^"'\`\\n]+)["'\`]`, "g")
  for (const m of src.matchAll(re)) {
    const cleaned = m[1].replace(/\\n$/, "").trim()
    if (
      cleaned.includes("${") ||
      /\b(failed|requires|unknown|error|refused|usage:)\b/i.test(cleaned) ||
      cleaned.endsWith(".")
    ) {
      continue
    }
    if (!lines.includes(cleaned)) lines.push(cleaned)
  }
  return lines
}

// ---------------------------------------------------------------------------
// 1. CLI Reference Manifest
// ---------------------------------------------------------------------------
const buildCliReference = () => {
  // 1a. Coax native `openagents` CLI (`apps/cli/main.coax`)
  const mainCoax = readUtf8("apps/cli/main.coax")
  const namesMatch = /HELP_NAMES\s*::\s*\[HELP_N\]\s*string\.\[([\s\S]*?)\];/.exec(mainCoax)
  const wordsMatch = /HELP_WORDS\s*::\s*\[HELP_N\]\s*string\.\[([\s\S]*?)\];/.exec(mainCoax)
  if (!namesMatch || !wordsMatch) {
    throw new Error("Could not parse HELP_NAMES / HELP_WORDS from apps/cli/main.coax")
  }
  const coaxNames = extractStringLiterals(namesMatch[1])
  const coaxWords = extractStringLiterals(wordsMatch[1])
  if (coaxNames.length !== coaxWords.length || coaxNames.length < 30) {
    throw new Error(`Unexpected Coax CLI command table: ${coaxNames.length} names vs ${coaxWords.length} words`)
  }
  const openagentsCommands = coaxNames.map((name, i) => ({
    name,
    summary: coaxWords[i] ?? ""
  }))

  // 1b. `oa-desktop`
  const oaDesktopSrc = readUtf8("apps/web/src/standalone/oa-desktop.ts")
  const oaDesktopDoctorSrc = readUtf8("apps/web/src/standalone/oa-desktop/doctor.ts")
  const oaDesktopPairSrc = readUtf8("apps/web/src/standalone/oa-desktop/pair.ts")
  const oaDesktopAgentQSrc = readUtf8("apps/web/src/standalone/oa-desktop/agent-q.ts")
  const oaDesktopSubs = [...new Set([...oaDesktopSrc.matchAll(/sub === "([a-z-]+)"/g)].map((m) => m[1]))].sort()
  const oaDesktopAgentQActions = [
    ...new Set(
      [...oaDesktopAgentQSrc.matchAll(/(?:action|sub|cmd) === "([a-z-]+)"|case "([a-z-]+)":/g)]
        .map((m) => m[1] ?? m[2])
        .filter(Boolean)
    )
  ].sort()
  const oaDesktopUsage = [
    ...extractUsageLines(oaDesktopDoctorSrc, "oa-desktop"),
    ...extractUsageLines(oaDesktopPairSrc, "oa-desktop"),
    ...extractUsageLines(oaDesktopSrc, "oa-desktop"),
    ...extractUsageLines(oaDesktopAgentQSrc, "oa-desktop")
  ]

  // 1c. `oa-pro`
  const oaProSrc = readUtf8("apps/web/src/standalone/oa-pro.ts")
  const oaProRsiSrc = readUtf8("apps/web/src/standalone/oa-pro-rsi.ts")
  const oaProSubs = [
    ...new Set(
      [...oaProSrc.matchAll(/subcommand === "([a-z-]+)"|case "([a-z-]+)":/g)]
        .map((m) => m[1] ?? m[2])
        .filter(Boolean)
    )
  ].sort()
  const oaProRsiVerbs = [
    ...new Set(
      [...oaProRsiSrc.matchAll(/(?:action|verb|cmd|sub) === "([a-z-]+)"/g)]
        .map((m) => m[1])
        .filter(Boolean)
    )
  ].sort()
  const oaProUsage = [
    ...extractUsageLines(oaProSrc, "oa-pro"),
    ...extractUsageLines(oaProRsiSrc, "oa-pro")
  ].slice(0, 40)

  // 1d. `oa-mcp`
  const oaMcpSrc = readUtf8("apps/web/src/standalone/oa-mcp.ts")
  const oaMcpSubs = [...new Set([...oaMcpSrc.matchAll(/cmd === "([a-z-]+)"/g)].map((m) => m[1]))].sort()
  const oaMcpFlags = [...new Set([...oaMcpSrc.matchAll(/tok === "(--[a-z-]+)"/g)].map((m) => m[1]))].sort()
  const oaMcpUsage = extractUsageLines(oaMcpSrc, "oa-mcp")

  // 1e. `oa-chats`
  const oaChatsSrc = readUtf8("apps/web/src/standalone/oa-chats.ts")
  const oaChatsSubs = [...new Set([...oaChatsSrc.matchAll(/sub === "([a-z-]+)"/g)].map((m) => m[1]))].sort()
  const oaChatsUsage = extractUsageLines(oaChatsSrc, "oa-chats")

  // 1f. `oa:slack`
  const oaSlackSrc = readUtf8("apps/web/scripts/oa-slack.mjs")
  const oaSlackSubs = [
    ...new Set([...oaSlackSrc.matchAll(/(?:cmd|subcommand) === "([a-z-]+)"|case "([a-z-]+)":/g)].map((m) => m[1] ?? m[2]).filter(Boolean))
  ].sort()

  return {
    clis: [
      {
        id: "openagents",
        name: "openagents",
        kind: "native-coax",
        source: "apps/cli/main.coax",
        install: "apps/cli/build.sh (outputs apps/cli/build/openagents)",
        docsPath: "/docs/cli/openagents",
        summary: "Native zero-dependency Coax CLI for accounts, chats, projects, Action Bus RPC, SDK codegen, dictation, Pylon/Earn, and local models.",
        commandCount: openagentsCommands.length,
        commands: openagentsCommands
      },
      {
        id: "oa-desktop",
        name: "oa-desktop",
        kind: "standalone-cjs",
        source: "apps/web/src/standalone/oa-desktop.ts",
        downloadPath: "/oa-desktop.cjs",
        docsPath: "/docs/cli/oa-desktop",
        summary: "Standalone Desktop & Agent Q control CLI: diagnostics, pairing, workstation exec, chat history, isolated worktrees, GPU routing, and external delegation.",
        subcommands: oaDesktopSubs,
        agentQActions: oaDesktopAgentQActions,
        usage: oaDesktopUsage
      },
      {
        id: "oa-pro",
        name: "oa-pro",
        kind: "standalone-cjs",
        source: "apps/web/src/standalone/oa-pro.ts",
        downloadPath: "/oa-pro.cjs",
        docsPath: "/docs/cli/oa-pro",
        summary: "Standalone Pro & Workspace Action Bus CLI: SDK codegen, RSI hillclimbing loops, architecture schematics, skill sync, RPC invocation, and company-aligned primitives.",
        subcommands: oaProSubs,
        rsiVerbs: oaProRsiVerbs,
        usage: oaProUsage
      },
      {
        id: "oa-mcp",
        name: "oa-mcp",
        kind: "standalone-cjs",
        source: "apps/web/src/standalone/oa-mcp.ts",
        downloadPath: "/oa-mcp.cjs",
        docsPath: "/docs/cli/oa-mcp",
        summary: "Standalone Progressive MCP Tool Gateway CLI: search, describe, call, AST code-mode execute, approval/elicitation resume, skills, and resources.",
        subcommands: oaMcpSubs,
        flags: oaMcpFlags,
        usage: oaMcpUsage
      },
      {
        id: "oa-chats",
        name: "oa-chats",
        kind: "standalone-cjs",
        source: "apps/web/src/standalone/oa-chats.ts",
        downloadPath: "/oa-chats.cjs",
        docsPath: "/docs/cli",
        summary: "Standalone read-only CLI for listing, searching, and reading synced OpenAgents cloud conversations.",
        subcommands: oaChatsSubs,
        usage: oaChatsUsage
      },
      {
        id: "openagents-mcp",
        name: "openagents-mcp",
        kind: "standalone-mjs",
        source: "apps/web/src/standalone/openagents-mcp.ts",
        downloadPath: "/openagents-mcp.mjs",
        docsPath: "/docs/cli",
        summary: "Standalone stdio MCP bridge server exposing OpenAgents tools to local IDEs and terminal agents."
      },
      {
        id: "desktop-host-bridge",
        name: "desktop-host-bridge",
        kind: "standalone-mjs",
        source: "apps/web/src/standalone/desktop-host-bridge.ts",
        downloadPath: "/desktop-host-bridge.mjs",
        docsPath: "/docs/cli",
        summary: "Standalone workstation relay daemon bridging local macOS/Linux hosts to OpenAgents cloud workspaces."
      },
      {
        id: "openagents-host",
        name: "openagents-host",
        kind: "native-coax-daemon",
        source: "apps/daemon/host-infer.coax",
        docsPath: "/docs/cli",
        summary: "Native GPU inference host daemon serving Tailscale (:47110/:47109) and zero-Tailscale E2EE Cloud GPU tunnels (oat1_)."
      },
      {
        id: "oa-slack",
        name: "oa:slack",
        kind: "workspace-script",
        source: "apps/web/scripts/oa-slack.mjs",
        install: "pnpm --dir apps/web oa:slack <command>",
        docsPath: "/docs/cli",
        summary: "Team Slack coding agent CLI for validating persona/skills, generating Slack App manifests, local smoke chat, and workspace snapshots.",
        subcommands: oaSlackSubs
      }
    ]
  }
}

// ---------------------------------------------------------------------------
// 2. OpenAPI Routes Manifest (from live DeclaredRouteSpec + routeAuth.ts)
// ---------------------------------------------------------------------------
const inferRouteTag = (routePath) => {
  if (routePath.startsWith("/v1/")) return "Platform v1"
  if (routePath.startsWith("/api/v1/chat") || routePath.startsWith("/api/v1/inference") || routePath.startsWith("/api/v1/completions") || routePath.startsWith("/api/mesh/")) return "Inference & Mesh"
  if (routePath.startsWith("/api/v1/invoke") || routePath.startsWith("/api/v1/catalog")) return "Action Bus"
  if (routePath.startsWith("/api/v1/conversations") || routePath.startsWith("/api/sessions")) return "Conversations"
  if (routePath.startsWith("/api/connectors") || routePath.startsWith("/api/mcp")) return "Connectors & MCP"
  if (routePath.startsWith("/api/teams")) return "Teams & Docs"
  if (routePath.startsWith("/api/projects")) return "Projects"
  if (routePath.startsWith("/api/desktop")) return "Desktop"
  if (routePath.startsWith("/api/memory")) return "Memory"
  if (routePath.startsWith("/api/auth")) return "Auth"
  if (routePath.startsWith("/api/credits") || routePath.startsWith("/api/v1/credits") || routePath.startsWith("/api/v1/usage") || routePath.startsWith("/api/billing")) return "Billing & Usage"
  if (routePath.startsWith("/api/briefings")) return "Briefings"
  if (routePath.startsWith("/api/browser")) return "Browser"
  if (routePath.startsWith("/api/runtimes") || routePath.startsWith("/api/providers")) return "Runtimes"
  if (routePath.startsWith("/api/slack")) return "Slack"
  if (routePath.startsWith("/api/sync")) return "Sync"
  if (routePath.startsWith("/api/workspace")) return "Workspace"
  if (routePath.startsWith("/api/traces") || routePath.startsWith("/api/v1/traces")) return "Traces"
  if (routePath.startsWith("/api/voice") || routePath.startsWith("/api/audio")) return "Voice"
  if (routePath.startsWith("/api/status") || routePath.startsWith("/api/health") || routePath.startsWith("/api/updates")) return "System"
  return "Platform"
}

const toOpenApiPath = (rawPath) =>
  rawPath
    .replace(/\/+$/, "")
    .replace(/:([a-zA-Z0-9_]+)/g, "{$1}")

const buildOpenApiRoutes = () => {
  const routesDir = path.join(webRoot, "src/server/routes")
  const routeFiles = fs
    .readdirSync(routesDir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .sort()

  const byKey = new Map()

  const recordRoute = (method, rawPath, authScope, summary, sourceFile) => {
    const m = method.toUpperCase()
    if (m === "OPTIONS" || m === "HEAD") return
    if (authScope === "internal_secret") return
    if (!rawPath.startsWith("/api/") && !rawPath.startsWith("/v1/")) return
    if (
      rawPath.startsWith("/api/internal/") ||
      rawPath.startsWith("/api/debug/") ||
      rawPath.startsWith("/api/sarah/") ||
      rawPath === "/api/credits/claim" ||
      rawPath.includes("*") ||
      /\b(disabled endpoint|410 gone)\b/i.test(summary)
    ) {
      return
    }
    const openApiPath = toOpenApiPath(rawPath)
    const key = `${m} ${openApiPath}`
    const existing = byKey.get(key)
    const cleanSummary = summary ? summary.replace(/\s+/g, " ").trim() : `${m} ${openApiPath}`
    if (!existing || (existing.summary.startsWith(`${m} `) && !cleanSummary.startsWith(`${m} `))) {
      byKey.set(key, {
        method: m,
        path: openApiPath,
        authScope,
        tag: inferRouteTag(rawPath),
        summary: cleanSummary,
        source: `apps/web/src/server/routes/${sourceFile}`
      })
    }
  }

  for (const file of routeFiles) {
    const src = fs.readFileSync(path.join(routesDir, file), "utf8")
    // Pattern 1: DeclaredRouteSpec object literal `{ method: "...", path: "...", authScope: "...", summary: "..." }`
    const specRe = /\{\s*method:\s*"(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)"\s*,\s*path:\s*"([^"]+)"\s*,\s*authScope:\s*"([^"]+)"(?:\s*,\s*summary:\s*(?:"([^"]*)"|'([^']*)'))?/gs
    for (const m of src.matchAll(specRe)) {
      recordRoute(m[1], m[2], m[3], m[4] ?? m[5] ?? "", file)
    }
    // Pattern 2: Multiline summary string `"..."` after newline in DeclaredRouteSpec
    const specMultiRe = /method:\s*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*path:\s*"([^"]+)"\s*,\s*authScope:\s*"([^"]+)"\s*,\s*summary:\s*\n\s*"([^"]+)"/g
    for (const m of src.matchAll(specMultiRe)) {
      recordRoute(m[1], m[2], m[3], m[4], file)
    }
    // Pattern 3: `API_ROUTE_AUTH_POLICY` entries in `routeAuth.ts`
    if (file === "routeAuth.ts") {
      const policyRe = /"(GET|POST|PUT|PATCH|DELETE)\s+(\/[^"]+)":\s*"([^"]+)"/g
      for (const m of src.matchAll(policyRe)) {
        recordRoute(m[1], m[2], m[3], "", file)
      }
    }
  }

  const routes = [...byKey.values()].sort((a, b) =>
    a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)
  )
  const tagCounts = {}
  for (const r of routes) {
    tagCounts[r.tag] = (tagCounts[r.tag] ?? 0) + 1
  }
  const tags = Object.entries(tagCounts)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }))

  return {
    routeCount: routes.length,
    tags,
    routes
  }
}

// ---------------------------------------------------------------------------
// 3. MCP Tool Catalog (from live `Tool.make(...)` in `apps/web/src/mcp/*.ts`)
// ---------------------------------------------------------------------------
const buildMcpTools = () => {
  const mcpDir = path.join(webRoot, "src/mcp")
  const files = fs
    .readdirSync(mcpDir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .sort()

  const tools = []
  const seen = new Set()

  for (const file of files) {
    const src = fs.readFileSync(path.join(mcpDir, file), "utf8")
    const re = /Tool\.make\(\s*"([a-zA-Z0-9_.-]+)"\s*,\s*\{([\s\S]*?)\n\}\)/g
    for (const m of src.matchAll(re)) {
      const name = m[1]
      if (seen.has(name)) continue
      seen.add(name)
      const body = m[2]
      const descMatch = /description:\s*(?:\n\s*)?"((?:\\.|[^"\\])*)"/.exec(body)
      const description = descMatch
        ? descMatch[1].replace(/\\"/g, '"').replace(/\\n/g, " ").trim()
        : `OpenAgents MCP tool ${name}`

      // Inspect trailing `.annotate(...)` block right after `})`
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 280)
      const readOnly = /\.annotate\(\s*Tool\.Readonly\s*,\s*true\s*\)/.test(after)
      const destructive = /\.annotate\(\s*Tool\.Destructive\s*,\s*true\s*\)/.test(after)

      const group = file.replace(/ControlPlane\.ts$/, "").replace(/\.ts$/, "")
      const surface = group === "ProgressiveGateway" ? "gateway" : "control-plane"
      tools.push({
        name,
        group,
        surface,
        description,
        readOnly,
        destructive,
        source: `apps/web/src/mcp/${file}`
      })
    }
  }

  tools.sort((a, b) => a.name.localeCompare(b.name))
  const groupCounts = {}
  for (const t of tools) {
    groupCounts[t.group] = (groupCounts[t.group] ?? 0) + 1
  }
  const groups = Object.entries(groupCounts)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }))

  return {
    toolCount: tools.length,
    groups,
    tools
  }
}

// ---------------------------------------------------------------------------
// 4. Models & Local Runtime Flags Manifest
// ---------------------------------------------------------------------------
const buildModelsManifest = () => {
  const meshSrc =
    readUtf8("apps/web/src/server/mesh/meshTypesAndCatalog.ts") +
    "\n" +
    readUtf8("apps/web/src/server/MeshService.ts")
  const blockMatch = /export const MESH_SUPPORTED_MODELS[^=]*=\s*\[([\s\S]*?)\n\]/.exec(meshSrc)
  if (!blockMatch) {
    throw new Error("Could not locate MESH_SUPPORTED_MODELS in meshTypesAndCatalog.ts or MeshService.ts")
  }
  const models = []
  const rowRe = /\{\s*id:\s*"([^"]+)"\s*,\s*upstreamModel:\s*"([^"]+)"\s*,\s*label:\s*"([^"]+)"\s*,\s*minTier:\s*"([^"]+)"\s*,\s*contextWindow:\s*([0-9_]+)\s*\}/g
  for (const m of blockMatch[1].matchAll(rowRe)) {
    models.push({
      id: m[1],
      upstreamModel: m[2],
      label: m[3],
      minTier: m[4],
      contextWindow: Number(m[5].replace(/_/g, ""))
    })
  }
  if (models.length === 0) {
    throw new Error("Parsed 0 models from MESH_SUPPORTED_MODELS")
  }

  const qwenArgsSrc =
    readUtf8("apps/desktop/src/main/psionic/qwen4-server-args.ts") +
    "\n" +
    readUtf8("apps/daemon/host-infer.coax")
  const psionicQwen4Flags = [
    ...new Set([...qwenArgsSrc.matchAll(/"(--[a-z0-9-]+)"/g)].map((m) => m[1]))
  ].sort()

  return {
    modelCount: models.length,
    models,
    psionicQwen4Flags
  }
}

// ---------------------------------------------------------------------------
// 5. Action Bus Summary (from `packages/workspace-sdk/Generated/catalog.json`)
// ---------------------------------------------------------------------------
const buildActionBusManifest = () => {
  const raw = JSON.parse(readUtf8("packages/workspace-sdk/Generated/catalog.json"))
  const rawActions = Array.isArray(raw.actions) ? raw.actions : []
  if (rawActions.length < 200) {
    throw new Error(`Unexpectedly small Action Bus catalog (${rawActions.length} actions)`)
  }
  const actions = rawActions
    .map((a) => ({
      name: String(a.name ?? ""),
      namespace: String(a.name ?? "").split(".").slice(0, 2).join("."),
      version: Number(a.version ?? 1),
      effect: String(a.effect ?? "read"),
      description: String(a.description ?? "").replace(/\s+/g, " ").trim()
    }))
    .sort((a, b) => (a.name === b.name ? a.version - b.version : a.name.localeCompare(b.name)))

  const nsMap = new Map()
  for (const a of actions) {
    nsMap.set(a.namespace, (nsMap.get(a.namespace) ?? 0) + 1)
  }
  const namespaces = [...nsMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }))

  return {
    actionCount: actions.length,
    namespaceCount: namespaces.length,
    namespaces,
    actions
  }
}

// ---------------------------------------------------------------------------
// 6. Per-page git `lastUpdated` dates for `apps/web/content/docs/**/*.md`
// ---------------------------------------------------------------------------
const buildDocsDatesManifest = () => {
  const contentDir = path.join(webRoot, "content/docs")
  const relFiles = []
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".md")) {
        relFiles.push(path.relative(repoRoot, full).replace(/\\/g, "/"))
      }
    }
  }
  walk(contentDir)
  relFiles.sort()

  let headDate = "2026-12-13"
  try {
    const out = execFileSync("git", ["log", "-1", "--format=%cs"], {
      cwd: repoRoot,
      encoding: "utf8"
    }).trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(out)) headDate = out
  } catch {
    // fallback to default date when outside git
  }

  const dates = {}
  for (const rel of relFiles) {
    let date = headDate
    try {
      const out = execFileSync("git", ["log", "-1", "--format=%cs", "--", rel], {
        cwd: repoRoot,
        encoding: "utf8"
      }).trim()
      if (/^\d{4}-\d{2}-\d{2}$/.test(out)) date = out
    } catch {
      // keep headDate
    }
    dates[rel] = date
  }
  return {
    defaultDate: headDate,
    files: dates
  }
}

// ---------------------------------------------------------------------------
// Write or Check
// ---------------------------------------------------------------------------
const outputs = new Map([
  ["cli-reference.json", JSON.stringify(buildCliReference(), null, 2) + "\n"],
  ["openapi-routes.json", JSON.stringify(buildOpenApiRoutes(), null, 2) + "\n"],
  ["mcp-tools.json", JSON.stringify(buildMcpTools(), null, 2) + "\n"],
  ["models.json", JSON.stringify(buildModelsManifest(), null, 2) + "\n"],
  ["action-bus.json", JSON.stringify(buildActionBusManifest(), null, 2) + "\n"],
  ["docs-dates.json", JSON.stringify(buildDocsDatesManifest(), null, 2) + "\n"],
  ["surface-map.json", readUtf8("docs/documentation/surface-map.json")]
])

if (checkOnly) {
  const drifted = []
  for (const [filename, expected] of outputs) {
    const filePath = path.join(outDir, filename)
    if (!fs.existsSync(filePath)) {
      drifted.push(`${filename} (missing)`)
      continue
    }
    const actual = fs.readFileSync(filePath, "utf8")
    if (actual !== expected) {
      drifted.push(filename)
    }
  }
  if (drifted.length > 0) {
    process.stderr.write(
      `Docs reference artifacts are out of date: ${drifted.join(", ")}\n` +
        `Run: pnpm --dir apps/web generate:docs\n`
    )
    process.exit(1)
  }
  process.stdout.write(
    `[check:docs] OK — ${outputs.size} generated docs artifacts are fresh.\n`
  )
} else {
  fs.mkdirSync(outDir, { recursive: true })
  for (const [filename, content] of outputs) {
    fs.writeFileSync(path.join(outDir, filename), content, "utf8")
  }
  const cli = JSON.parse(outputs.get("cli-reference.json"))
  const api = JSON.parse(outputs.get("openapi-routes.json"))
  const mcp = JSON.parse(outputs.get("mcp-tools.json"))
  const mod = JSON.parse(outputs.get("models.json"))
  const bus = JSON.parse(outputs.get("action-bus.json"))
  process.stdout.write(
    `[generate:docs] Generated ${outputs.size} artifacts in apps/web/src/generated/docs/:\n` +
      `  - cli-reference.json (${cli.clis.length} CLIs/daemons, ${cli.clis[0].commandCount} openagents commands)\n` +
      `  - openapi-routes.json (${api.routeCount} developer HTTP routes across ${api.tags.length} tags)\n` +
      `  - mcp-tools.json (${mcp.toolCount} MCP tools across ${mcp.groups.length} control planes)\n` +
      `  - models.json (${mod.modelCount} models, ${mod.psionicQwen4Flags.length} psionic-qwen4-serve flags)\n` +
      `  - action-bus.json (${bus.actionCount} actions across ${bus.namespaceCount} namespaces)\n`
  )
}
