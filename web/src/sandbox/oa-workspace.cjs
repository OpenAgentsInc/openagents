#!/usr/bin/env node
/**
 * OpenAgents on-demand Cloud Sandbox workspace hydration CLI (`oa-workspace`).
 *
 * Talks strictly to the per-session loopback proxy inside `bridge-server.ts`
 * (`/local/workspace/{status,boot}`) using the session-scoped `0600` credential
 * file (`OA_DESKTOP_AUTH_FILE` -> `x-oa-session-secret`). Never exposes
 * `OA_SANDBOX_BRIDGE_TOKEN`, Convex keys, or GitHub tokens to stdout.
 *
 * Usage:
 *   oa-workspace status [--json]
 *   oa-workspace boot [--repo owner/repo ...] [--json]
 */
const fs = require("node:fs")

const readTransport = (opts = {}) => {
  const env = opts.env || process.env
  const directBaseUrl = (env.OA_SANDBOX_BASE_URL || "").trim().replace(/\/+$/, "")
  const directSecret = (env.OA_SANDBOX_SESSION_SECRET || "").trim()
  if (directBaseUrl && directSecret) {
    return {
      baseUrl: directBaseUrl,
      headers: { "x-oa-session-secret": directSecret }
    }
  }
  const authPath = (env.OA_DESKTOP_AUTH_FILE || "").trim()
  if (!authPath) {
    throw new Error(
      "oa-workspace can only run inside an OpenAgents Cloud Sandbox (OA_SANDBOX_BASE_URL / OA_DESKTOP_AUTH_FILE not set)."
    )
  }
  const raw = JSON.parse(fs.readFileSync(authPath, "utf8"))
  if (!raw || typeof raw.baseUrl !== "string" || typeof raw.secret !== "string") {
    throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.")
  }
  return {
    baseUrl: raw.baseUrl.replace(/\/+$/, ""),
    headers: { "x-oa-session-secret": raw.secret }
  }
}

const parseArgs = (argv) => {
  const args = Array.isArray(argv) ? argv : []
  const cmd = (args[0] || "").trim().toLowerCase()
  const repos = []
  let json = false
  for (let i = 1; i < args.length; i += 1) {
    const tok = args[i]
    if (tok === "--json") {
      json = true
    } else if (tok === "--repo" && i + 1 < args.length) {
      repos.push(String(args[++i]).trim())
    } else if (tok && tok.startsWith("--repo=")) {
      repos.push(tok.slice("--repo=".length).trim())
    } else if (tok === "-h" || tok === "--help") {
      return { cmd: "help", repos: [], json: false }
    }
  }
  return { cmd: cmd || "status", repos: repos.filter(Boolean), json }
}

const usageText = () =>
  "Usage:\n" +
  "  oa-workspace status [--json]\n" +
  "  oa-workspace boot [--repo owner/repo ...] [--json]\n"

const requestJson = async (transport, pathname, body, fetchImpl = fetch) => {
  const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...transport.headers
    },
    body: JSON.stringify(body || {})
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = { error: text }
  }
  return { ok: res.ok, status: res.status, body: parsed }
}

const formatStatusOutput = (body) => {
  const lines = []
  lines.push(`Workspace: ${body.cwd || "(unknown)"}`)
  const hydrated = Array.isArray(body.hydratedRepos) ? body.hydratedRepos : []
  const configured = Array.isArray(body.configuredRepos) ? body.configuredRepos : []
  if (hydrated.length > 0) {
    lines.push("Hydrated repositories:")
    for (const r of hydrated) {
      const meta = [r.slug, r.branch ? `branch ${r.branch}` : "", r.head || ""]
        .filter(Boolean)
        .join(" · ")
      lines.push(`  - ${r.dir}/ (${meta})`)
    }
  } else {
    lines.push("Hydrated repositories: none yet (run `oa-workspace boot` to clone)")
  }
  const hydratedSlugs = new Set(hydrated.map((r) => String(r.slug || "").toLowerCase()))
  const pending = configured.filter((r) => !hydratedSlugs.has(String(r.slug || "").toLowerCase()))
  if (pending.length > 0) {
    lines.push(`Configured (not yet cloned): ${pending.map((r) => r.slug).join(", ")}`)
  }
  lines.push(`GitHub CLI auth: ${body.githubAuthenticated ? "authenticated" : "unauthenticated"}`)
  return `${lines.join("\n")}\n`
}

const runCli = async (argv, deps = {}) => {
  const stdout = deps.stdout || ((s) => process.stdout.write(s))
  const stderr = deps.stderr || ((s) => process.stderr.write(s))
  const fetchImpl = deps.fetchImpl || fetch
  const parsed = parseArgs(argv)
  if (parsed.cmd === "help") {
    stdout(usageText())
    return 0
  }
  if (parsed.cmd !== "status" && parsed.cmd !== "boot") {
    stderr(`Unknown subcommand "${parsed.cmd}".\n${usageText()}`)
    return 2
  }
  try {
    const transport = readTransport(deps)
    const pathname = parsed.cmd === "boot" ? "/local/workspace/boot" : "/local/workspace/status"
    const payload = parsed.repos.length > 0 ? { repos: parsed.repos } : {}
    const res = await requestJson(transport, pathname, payload, fetchImpl)
    if (!res.ok) {
      stderr(
        `oa-workspace ${parsed.cmd} failed (${res.status}): ${(res.body && res.body.error) || JSON.stringify(res.body)}\n`
      )
      return 1
    }
    if (parsed.json) {
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      stdout(formatStatusOutput(res.body || {}))
    }
    return 0
  } catch (err) {
    stderr(`oa-workspace error: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}

module.exports = { parseArgs, readTransport, formatStatusOutput, runCli }
