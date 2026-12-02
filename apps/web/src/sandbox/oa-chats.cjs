#!/usr/bin/env node
/**
 * OpenAgents tenant-scoped cross-chat & project thread reader CLI (`oa-chats`).
 *
 * Works seamlessly in TWO environments (mirroring `oa-desktop`):
 *   1. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set):
 *      Talks strictly to the per-session loopback proxy inside `bridge-server.ts`
 *      (`/local/chats/{list,read,search}`) using the session-scoped `0600` credential
 *      file (`x-oa-session-secret`). Never sees `OA_SANDBOX_BRIDGE_TOKEN` or Convex keys.
 *   2. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`):
 *      Falls back cleanly to `OA_DESKTOP_ORIGIN` / `OA_CONTROL_PLANE_ORIGIN` (default
 *      `https://openagents.com`) HTTP routes (`/api/internal/chats/{list,read,search}`)
 *      with `Authorization: Bearer ...` (or `x-oa-sandbox-token` when configured).
 *
 * Usage:
 *   oa-chats list [--project | --all] [--project-id ID] [--limit N] [--archived] [--include-empty] [--json]
 *   oa-chats search <query> [--project | --all] [--project-id ID] [--limit N] [--archived] [--json]
 *   oa-chats read <conversationId> [--tail N] [--max-chars N] [--json]
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const parseEnvFile = (filePath) => {
  const out = {}
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    for (const line of raw.split("\n")) {
      const t = line.trim()
      if (!t || t.startsWith("#")) continue
      const eq = t.indexOf("=")
      if (eq <= 0) continue
      const k = t.slice(0, eq).trim()
      let v = t.slice(eq + 1).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1)
      }
      out[k] = v
    }
  } catch {
    // ignore missing/unreadable file
  }
  return out
}

const readTransport = (opts = {}) => {
  const env = opts.env || process.env

  const directBaseUrl = (env.OA_SANDBOX_BASE_URL || "").trim().replace(/\/+$/, "")
  const directSecret = (env.OA_SANDBOX_SESSION_SECRET || env.OA_SANDBOX_CHATS_SECRET || "").trim()
  if (directBaseUrl && directSecret) {
    return {
      mode: "sandbox",
      baseUrl: directBaseUrl,
      headers: { "x-oa-session-secret": directSecret },
      listPath: "/local/chats/list",
      readPath: "/local/chats/read",
      searchPath: "/local/chats/search",
      accountId: "",
      defaultProjectId: ""
    }
  }

  const authPath = (env.OA_DESKTOP_AUTH_FILE || "").trim()
  if (authPath) {
    const raw = JSON.parse(fs.readFileSync(authPath, "utf8"))
    if (!raw || typeof raw.baseUrl !== "string" || typeof raw.secret !== "string") {
      throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.")
    }
    return {
      mode: "sandbox",
      baseUrl: raw.baseUrl.replace(/\/+$/, ""),
      headers: { "x-oa-session-secret": raw.secret },
      listPath: "/local/chats/list",
      readPath: "/local/chats/read",
      searchPath: "/local/chats/search",
      accountId: "",
      defaultProjectId: ""
    }
  }

  const envFile =
    opts.envFile || path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const fileVars = parseEnvFile(envFile)

  const origin = (
    env.OA_DESKTOP_ORIGIN ||
    env.OA_CONTROL_PLANE_ORIGIN ||
    fileVars.OA_DESKTOP_ORIGIN ||
    fileVars.OA_CONTROL_PLANE_ORIGIN ||
    "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")
  const desktopToken = (env.OA_DESKTOP_TOKEN || fileVars.OA_DESKTOP_TOKEN || "").trim()
  const bridgeToken = (env.OA_SANDBOX_BRIDGE_TOKEN || fileVars.OA_SANDBOX_BRIDGE_TOKEN || "").trim()
  const accountId = (env.OA_ACCOUNT_ID || fileVars.OA_ACCOUNT_ID || "").trim()
  const defaultProjectId = (env.OA_PROJECT_ID || fileVars.OA_PROJECT_ID || "").trim()

  if (desktopToken) {
    return {
      mode: "direct",
      baseUrl: origin,
      headers: { authorization: `Bearer ${desktopToken}` },
      listPath: "/api/internal/chats/list",
      readPath: "/api/internal/chats/read",
      searchPath: "/api/internal/chats/search",
      accountId: "",
      defaultProjectId
    }
  }

  if (bridgeToken) {
    return {
      mode: "direct",
      baseUrl: origin,
      headers: { "x-oa-sandbox-token": bridgeToken },
      listPath: "/api/internal/chats/list",
      readPath: "/api/internal/chats/read",
      searchPath: "/api/internal/chats/search",
      accountId,
      defaultProjectId
    }
  }

  throw new Error(
    "No OpenAgents chat credentials found. Run inside an OpenAgents Cloud Sandbox (OA_DESKTOP_AUTH_FILE), set OA_DESKTOP_TOKEN, or configure ~/.openagents/desktop-bridge/bridge.env."
  )
}

const requestJson = async (transport, pathname, body, fetchImpl = fetch) => {
  const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...transport.headers
    },
    body: JSON.stringify(body)
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = { error: text || `HTTP ${res.status}` }
  }
  return { status: res.status, ok: res.ok, body: parsed }
}

const usageText = () =>
  "Usage:\n" +
  "  oa-chats list [--project | --all] [--project-id ID] [--limit N] [--archived] [--include-empty] [--json]\n" +
  "  oa-chats search <query> [--project | --all] [--project-id ID] [--limit N] [--archived] [--json]\n" +
  "  oa-chats read <conversationId> [--tail N] [--max-chars N] [--json]\n"

const parseCliArgs = (argv) => {
  const sub = argv[0]
  if (!sub || sub === "-h" || sub === "--help") {
    return { kind: "help" }
  }

  let scope = undefined
  let projectId = undefined
  let limit = undefined
  let tail = undefined
  let maxChars = undefined
  let asJson = false
  let includeArchived = false
  let includeEmpty = false
  const positionals = []

  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i]
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--all") {
      scope = "account"
      continue
    }
    if (tok === "--project") {
      scope = "project"
      continue
    }
    if (tok.startsWith("--project=")) {
      scope = "project"
      const v = tok.slice("--project=".length).trim()
      if (v) projectId = v
      continue
    }
    if (tok === "--project-id" && i + 1 < argv.length) {
      scope = "project"
      projectId = argv[++i]
      continue
    }
    if (tok.startsWith("--project-id=")) {
      scope = "project"
      const v = tok.slice("--project-id=".length).trim()
      if (v) projectId = v
      continue
    }
    if (tok === "--archived" || tok === "--include-archived") {
      includeArchived = true
      continue
    }
    if (tok === "--include-empty") {
      includeEmpty = true
      continue
    }
    if (tok === "--limit" && i + 1 < argv.length) {
      limit = Number(argv[++i])
      continue
    }
    if (tok.startsWith("--limit=")) {
      limit = Number(tok.slice("--limit=".length))
      continue
    }
    if (tok === "--tail" && i + 1 < argv.length) {
      tail = Number(argv[++i])
      continue
    }
    if (tok.startsWith("--tail=")) {
      tail = Number(tok.slice("--tail=".length))
      continue
    }
    if (tok === "--max-chars" && i + 1 < argv.length) {
      maxChars = Number(argv[++i])
      continue
    }
    if (tok.startsWith("--max-chars=")) {
      maxChars = Number(tok.slice("--max-chars=".length))
      continue
    }
    positionals.push(tok)
  }

  if (sub === "list") {
    return {
      kind: "list",
      scope,
      projectId,
      limit,
      includeArchived,
      includeEmpty,
      asJson
    }
  }
  if (sub === "search") {
    const query = positionals.join(" ").trim()
    return {
      kind: "search",
      query,
      scope,
      projectId,
      limit,
      includeArchived,
      asJson
    }
  }
  if (sub === "read") {
    const conversationId = (positionals[0] || "").trim()
    return {
      kind: "read",
      conversationId,
      tail,
      maxChars,
      asJson
    }
  }
  return { kind: "unknown", sub }
}

const formatTimestamp = (ms) => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return ""
  try {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
  } catch {
    return ""
  }
}

const formatListOutput = (body) => {
  const chats = Array.isArray(body && body.chats) ? body.chats : []
  if (chats.length === 0) {
    return "No conversations found.\n"
  }
  const lines = []
  for (const c of chats) {
    const title = (c.title || "(untitled)").replace(/\s+/g, " ").trim()
    const tags = []
    if (c.isCoordinator) tags.push("coordinator")
    if (c.triageState) tags.push(c.triageState)
    const tagStr = tags.length > 0 ? `  [${tags.join(", ")}]` : ""
    const branchStr = c.branchName ? `  branch=${c.branchName}` : ""
    const prs = Array.isArray(c.openPrNumbers) && c.openPrNumbers.length > 0
      ? `  PRs=${c.openPrNumbers.map((n) => `#${n}`).join(",")}`
      : ""
    const updated = formatTimestamp(c.updatedAtMs)
    const updatedStr = updated ? `  updated=${updated}` : ""
    lines.push(`${c.id}  ${title}${tagStr}${branchStr}${prs}${updatedStr}`)
    if (c.triageSummary && String(c.triageSummary).trim().length > 0) {
      lines.push(`  summary: ${String(c.triageSummary).replace(/\s+/g, " ").trim()}`)
    }
  }
  return `${lines.join("\n")}\n`
}

const formatSearchOutput = (body, query) => {
  const results = Array.isArray(body && body.results) ? body.results : []
  if (results.length === 0) {
    return `No matching conversations found for "${query}".\n`
  }
  const lines = []
  for (const hit of results) {
    const title = (hit.title || "(untitled)").replace(/\s+/g, " ").trim()
    const updated = formatTimestamp(hit.updatedAtMs)
    const updatedStr = updated ? `  updated=${updated}` : ""
    const projStr = hit.projectId ? `  project=${hit.projectId}` : ""
    lines.push(`${hit.conversationId}  ${title}${projStr}${updatedStr}`)
    const matches = Array.isArray(hit.matches) ? hit.matches : []
    for (const m of matches) {
      lines.push(`  [${m.role}] ${m.snippet}`)
    }
  }
  return `${lines.join("\n")}\n`
}

const formatReadOutput = (body) => {
  const conv = (body && body.conversation) || {}
  const messages = Array.isArray(body && body.messages) ? body.messages : []
  const title = (conv.title || "(untitled)").replace(/\s+/g, " ").trim()
  const projStr = conv.projectId ? ` [project=${conv.projectId}]` : ""
  const truncStr = body && body.truncated ? " [truncated]" : ""
  const out = [`# ${title} (${conv.id || "unknown"})${projStr}${truncStr}`]
  if (messages.length === 0) {
    out.push("(no messages)")
  } else {
    for (const m of messages) {
      const role = String(m.role || "unknown").toUpperCase()
      const turnLabel = typeof m.turn === "number" ? `Turn ${m.turn} · ` : ""
      const toolsLabel = typeof m.toolCount === "number" && m.toolCount > 0
        ? ` (${m.toolCount} tool ${m.toolCount === 1 ? "call" : "calls"})`
        : ""
      out.push("")
      out.push(`[${turnLabel}${role}]${toolsLabel}`)
      out.push(String(m.text || ""))
    }
  }
  if (body && body.truncated) {
    out.push("")
    out.push("[oa-chats: output truncated; pass --tail N or --max-chars N to adjust]")
  }
  return `${out.join("\n")}\n`
}

const runCli = async (argv, deps = {}) => {
  const fetchImpl = deps.fetchImpl || fetch
  const stdout = deps.stdout || ((s) => process.stdout.write(s))
  const stderr = deps.stderr || ((s) => process.stderr.write(s))
  const parsed = parseCliArgs(argv)

  if (parsed.kind === "help") {
    stderr(usageText())
    return 0
  }
  if (parsed.kind === "unknown") {
    stderr(`Unknown subcommand: ${parsed.sub}\n${usageText()}`)
    return 2
  }

  const transport = deps.transport || readTransport({ env: deps.env, envFile: deps.envFile })

  if (parsed.kind === "list") {
    const payload = {
      ...(transport.accountId ? { accountId: transport.accountId } : {}),
      ...(parsed.scope ? { scope: parsed.scope } : {}),
      ...(parsed.projectId
        ? { projectId: parsed.projectId }
        : parsed.scope !== "account" && transport.defaultProjectId
          ? { projectId: transport.defaultProjectId }
          : {}),
      ...(Number.isFinite(parsed.limit) ? { limit: parsed.limit } : {}),
      ...(parsed.includeArchived ? { includeArchived: true } : {}),
      ...(parsed.includeEmpty ? { includeEmpty: true } : {})
    }
    const { ok, status, body } = await requestJson(transport, transport.listPath, payload, fetchImpl)
    if (!ok) {
      stderr(`oa-chats list failed (${status}): ${(body && body.error) || JSON.stringify(body)}\n`)
      return 1
    }
    stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatListOutput(body))
    return 0
  }

  if (parsed.kind === "search") {
    if (!parsed.query) {
      stderr(`oa-chats search requires a query.\n${usageText()}`)
      return 2
    }
    const payload = {
      query: parsed.query,
      ...(transport.accountId ? { accountId: transport.accountId } : {}),
      ...(parsed.scope ? { scope: parsed.scope } : {}),
      ...(parsed.projectId
        ? { projectId: parsed.projectId }
        : parsed.scope !== "account" && transport.defaultProjectId
          ? { projectId: transport.defaultProjectId }
          : {}),
      ...(Number.isFinite(parsed.limit) ? { limit: parsed.limit } : {}),
      ...(parsed.includeArchived ? { includeArchived: true } : {})
    }
    const { ok, status, body } = await requestJson(transport, transport.searchPath, payload, fetchImpl)
    if (!ok) {
      stderr(`oa-chats search failed (${status}): ${(body && body.error) || JSON.stringify(body)}\n`)
      return 1
    }
    stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatSearchOutput(body, parsed.query))
    return 0
  }

  if (parsed.kind === "read") {
    if (!parsed.conversationId) {
      stderr(`oa-chats read requires a conversationId.\n${usageText()}`)
      return 2
    }
    const payload = {
      conversationId: parsed.conversationId,
      ...(transport.accountId ? { accountId: transport.accountId } : {}),
      ...(Number.isFinite(parsed.tail) ? { tail: parsed.tail } : {}),
      ...(Number.isFinite(parsed.maxChars) ? { maxChars: parsed.maxChars } : {})
    }
    const { ok, status, body } = await requestJson(transport, transport.readPath, payload, fetchImpl)
    if (!ok) {
      stderr(`oa-chats read failed (${status}): ${(body && body.error) || JSON.stringify(body)}\n`)
      return 1
    }
    stdout(parsed.asJson ? `${JSON.stringify(body, null, 2)}\n` : formatReadOutput(body))
    return 0
  }

  return 2
}

if (require.main === module) {
  runCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`oa-chats error: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    })
} else {
  module.exports = {
    parseEnvFile,
    readTransport,
    requestJson,
    parseCliArgs,
    formatListOutput,
    formatSearchOutput,
    formatReadOutput,
    runCli
  }
}
