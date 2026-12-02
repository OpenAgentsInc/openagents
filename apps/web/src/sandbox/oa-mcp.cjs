#!/usr/bin/env node
/**
 * OpenAgents Progressive MCP Tool Gateway & Code-Mode CLI (`oa-mcp`, #18 / #21).
 *
 * Works seamlessly in TWO environments (mirroring `oa-desktop` & `oa-chats`):
 *   1. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` or `OA_SANDBOX_GATEWAY_URL` set):
 *      Talks strictly to the per-session loopback proxy inside `bridge-server.ts`
 *      (`/local/gateway/{skills,search,describe,call,execute,resource}`) using the
 *      session-scoped `0600` credential file (`x-oa-session-secret`). Never sees
 *      user bearer tokens, `OA_SANDBOX_BRIDGE_TOKEN`, or connector OAuth tokens.
 *   2. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`):
 *      Calls `OA_DESKTOP_ORIGIN` / `OA_CONTROL_PLANE_ORIGIN` (default `https://openagents.com`)
 *      at `/api/mcp/gateway/{skills,search,describe,call,execute,resource}`.
 *
 * Usage:
 *   oa-mcp search [query] [--namespace NS] [--project-id ID] [--limit N] [--offset N] [--json]
 *   oa-mcp describe <path> [path2 ...] [--project-id ID] [--json]
 *   oa-mcp call <path> ['<json>'] [--project-id ID] [--json]
 *   oa-mcp call --batch '<json-array>' [--project-id ID] [--json]
 *   oa-mcp execute ['<js-code>'] [--file PATH] [--project-id ID] [--max-calls N] [--timeout MS] [--remote] [--json]
 *   oa-mcp skills [namespace] [name] [file] [--project-id ID] [--json]
 *   oa-mcp resource <uri> [--json]
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const vm = require("node:vm")

const DEFAULT_ORIGIN = "https://openagents.com"
const MAX_CODE_CHARS = 65_536
const DEFAULT_MAX_CALLS = 32
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_OUTPUT_BYTES = 65_536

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

const resolveGatewayTransport = (opts = {}) => {
  const env = opts.env || process.env

  const directGatewayUrl = (env.OA_SANDBOX_GATEWAY_URL || "").trim().replace(/\/+$/, "")
  const directBaseUrl = (env.OA_SANDBOX_BASE_URL || "").trim().replace(/\/+$/, "")
  const directGatewaySecret = (
    env.OA_SANDBOX_GATEWAY_SECRET ||
    env.OA_SANDBOX_SESSION_SECRET ||
    env.OA_SANDBOX_MCP_SECRET ||
    ""
  ).trim()
  if ((directGatewayUrl || directBaseUrl) && directGatewaySecret) {
    return {
      mode: "sandbox",
      gatewayBase: directGatewayUrl || `${directBaseUrl}/local/gateway`,
      headers: { "x-oa-session-secret": directGatewaySecret }
    }
  }

  const authPath = (env.OA_DESKTOP_AUTH_FILE || "").trim()
  if (authPath) {
    const raw = JSON.parse(fs.readFileSync(authPath, "utf8"))
    if (!raw || typeof raw.secret !== "string") {
      throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.")
    }
    const base =
      typeof raw.gatewayUrl === "string" && raw.gatewayUrl.trim().length > 0
        ? raw.gatewayUrl.trim().replace(/\/+$/, "")
        : typeof raw.baseUrl === "string" && raw.baseUrl.trim().length > 0
          ? `${raw.baseUrl.trim().replace(/\/+$/, "")}/local/gateway`
          : ""
    if (!base) throw new Error("OA_DESKTOP_AUTH_FILE missing baseUrl/gatewayUrl.")
    return {
      mode: "sandbox",
      gatewayBase: base,
      headers: { "x-oa-session-secret": raw.secret }
    }
  }

  const envFile =
    opts.envFile || path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const fileVars = parseEnvFile(envFile)
  const origin = String(
    env.OA_DESKTOP_ORIGIN ||
      env.OA_CONTROL_PLANE_ORIGIN ||
      env.OA_API_ORIGIN ||
      fileVars.OA_DESKTOP_ORIGIN ||
      DEFAULT_ORIGIN
  )
    .trim()
    .replace(/\/+$/, "")
  const token = String(
    env.OA_DESKTOP_TOKEN || env.OA_API_TOKEN || fileVars.OA_DESKTOP_TOKEN || ""
  ).trim()
  if (!token) {
    throw new Error(
      "No OpenAgents gateway credentials found. Run inside an OpenAgents Cloud Sandbox (OA_DESKTOP_AUTH_FILE), set OA_DESKTOP_TOKEN, or configure ~/.openagents/desktop-bridge/bridge.env."
    )
  }
  return {
    mode: "remote",
    gatewayBase: `${origin}/api/mcp/gateway`,
    headers: { authorization: `Bearer ${token}` }
  }
}

const gatewayPost = async (transport, op, payload, fetchImpl = fetch) => {
  const res = await fetchImpl(`${transport.gatewayBase}/${op}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...transport.headers
    },
    body: JSON.stringify(payload || {})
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

const usageText = () =>
  [
    "OpenAgents Progressive MCP Tool Gateway CLI (oa-mcp)",
    "",
    "Usage:",
    "  oa-mcp search [query] [--namespace NS] [--project-id ID] [--limit N] [--offset N] [--json]",
    "  oa-mcp describe <path> [path2 ...] [--project-id ID] [--json]",
    "  oa-mcp call <path> ['<json>'] [--project-id ID] [--json]",
    "  oa-mcp call --batch '<json-array>' [--project-id ID] [--json]",
    "  oa-mcp execute ['<js-code>'] [--file PATH] [--project-id ID] [--max-calls N] [--timeout MS] [--remote] [--json]",
    "  oa-mcp skills [namespace] [name] [file] [--project-id ID] [--json]",
    "  oa-mcp resource <uri> [--json]"
  ].join("\n")

const parseArgs = (argv) => {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (tok === "--json" || tok === "--remote" || tok === "-h" || tok === "--help") {
      flags[tok.replace(/^-+/, "")] = true
    } else if (
      tok === "--namespace" ||
      tok === "--project-id" ||
      tok === "--limit" ||
      tok === "--offset" ||
      tok === "--batch" ||
      tok === "--file" ||
      tok === "--max-calls" ||
      tok === "--timeout"
    ) {
      const next = argv[i + 1]
      if (next === undefined) throw new Error(`Missing value for ${tok}`)
      flags[tok.slice(2)] = next
      i += 1
    } else if (tok.startsWith("--") && tok.includes("=")) {
      const idx = tok.indexOf("=")
      flags[tok.slice(2, idx)] = tok.slice(idx + 1)
    } else {
      positional.push(tok)
    }
  }
  return { positional, flags }
}

const runLocalCodeMode = async ({
  code,
  transport,
  projectId,
  maxCalls = DEFAULT_MAX_CALLS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch
}) => {
  if (!code || !code.trim()) {
    throw new Error("Code is required for `oa-mcp execute`.")
  }
  if (code.length > MAX_CODE_CHARS) {
    return {
      ok: false,
      error: { code: "budget_exceeded", message: `Code exceeds ${MAX_CODE_CHARS} chars` },
      callLog: []
    }
  }
  const boundedCalls = Math.max(1, Math.min(64, Number(maxCalls) || DEFAULT_MAX_CALLS))
  const boundedTimeout = Math.max(500, Math.min(120_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
  const callLog = []
  let callCount = 0

  const dispatch = async (toolPath, rawArgs) => {
    callCount += 1
    if (callCount > boundedCalls) {
      throw new Error(`BudgetExceeded: exceeded maxToolCalls (${boundedCalls})`)
    }
    const started = Date.now()
    if (toolPath === "search" || toolPath === "describe" || toolPath === "skills") {
      const payload = {
        ...(rawArgs && typeof rawArgs === "object" ? rawArgs : {}),
        ...(projectId ? { project_id: projectId } : {})
      }
      const res = await gatewayPost(transport, toolPath, payload, fetchImpl)
      callLog.push({ path: toolPath, ok: res.ok, durationMs: Date.now() - started })
      if (!res.ok) throw new Error(res.body?.error || `HTTP ${res.status}`)
      return res.body
    }
    const res = await gatewayPost(
      transport,
      "call",
      {
        calls: {
          path: toolPath,
          input: rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {}
        },
        ...(projectId ? { project_id: projectId } : {})
      },
      fetchImpl
    )
    if (!res.ok) {
      const msg = res.body?.error || `HTTP ${res.status}`
      callLog.push({ path: toolPath, ok: false, durationMs: Date.now() - started, error: msg })
      throw new Error(msg)
    }
    const first = Array.isArray(res.body?.results) ? res.body.results[0] : null
    if (!first || !first.ok) {
      const errMsg = first?.error
        ? `${first.error.code}: ${first.error.message}`
        : "Tool call failed"
      callLog.push({
        path: first?.path || toolPath,
        ok: false,
        durationMs: first?.durationMs ?? Date.now() - started,
        error: errMsg
      })
      throw new Error(errMsg)
    }
    callLog.push({
      path: first.path,
      ok: true,
      durationMs: first.durationMs ?? Date.now() - started
    })
    return first.value
  }

  const FORBIDDEN = new Set(["constructor", "__proto__", "prototype", "toString", "valueOf"])
  const makeProxy = (segments) =>
    new Proxy(function () {}, {
      get(_t, prop) {
        if (typeof prop === "symbol" || prop === "then") return undefined
        if (FORBIDDEN.has(prop)) return undefined
        return makeProxy([...segments, prop])
      },
      apply(_t, _thisArg, argArray) {
        if (segments.length === 0) {
          return Promise.reject(new Error("Specify a tool path such as tools.openagents.projects.list({})"))
        }
        return dispatch(segments.join("."), argArray[0] ?? {})
      }
    })

  const sandbox = Object.create(null)
  sandbox.tools = makeProxy([])
  const ctx = vm.createContext(sandbox, {
    name: "oa-mcp-code-mode",
    codeGeneration: { strings: false, wasm: false }
  })

  let timer
  try {
    const script = new vm.Script(`(async () => {\n"use strict";\n${code}\n})()`, {
      filename: "oa-mcp-execute.js"
    })
    const value = await Promise.race([
      script.runInContext(ctx, { timeout: boundedTimeout }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`BudgetExceeded: execution timed out after ${boundedTimeout}ms`)),
          boundedTimeout
        )
      })
    ])
    const plain = JSON.parse(JSON.stringify(value ?? null))
    const serialized = JSON.stringify(plain) || "null"
    const outputBytes = Buffer.byteLength(serialized, "utf8")
    if (outputBytes > MAX_OUTPUT_BYTES) {
      return {
        ok: true,
        value: `${serialized.slice(0, MAX_OUTPUT_BYTES - 128)}… [truncated ${outputBytes} bytes]`,
        truncated: true,
        outputBytes,
        callLog
      }
    }
    return { ok: true, value: plain, truncated: false, outputBytes, callLog }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: {
        code: message.startsWith("BudgetExceeded:") ? "budget_exceeded" : "execution_error",
        message
      },
      callLog
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const formatSearchHuman = (body) => {
  const lines = []
  const items = Array.isArray(body?.items) ? body.items : []
  if (items.length === 0) {
    lines.push("No matching tools.")
  } else {
    for (const it of items) {
      const modeTag = it.readOnly ? "[read]" : it.destructive ? "[write/destructive]" : "[write]"
      lines.push(`${it.path} ${modeTag} — ${it.description}`)
      lines.push(`  input: ${it.input}`)
    }
  }
  if (body?.remaining > 0 && body?.next) {
    lines.push(`(${body.remaining} more matches — re-run with --offset ${body.next.offset})`)
  }
  if (Array.isArray(body?.namespaces) && body.namespaces.length > 0) {
    lines.push(
      `Namespaces: ${body.namespaces.map((n) => `${n.namespace} (${n.toolCount})`).join(", ")}`
    )
  }
  if (Array.isArray(body?.unavailable) && body.unavailable.length > 0) {
    lines.push(
      `Unavailable: ${body.unavailable.map((u) => `${u.namespace}: ${u.reason}`).join("; ")}`
    )
  }
  return lines.join("\n")
}

const runCli = async (argv, opts = {}) => {
  const stdout = opts.stdout || ((s) => process.stdout.write(s))
  const stderr = opts.stderr || ((s) => process.stderr.write(s))
  const fetchImpl = opts.fetchImpl || fetch
  const stdinText = opts.stdinText

  const { positional, flags } = parseArgs(argv)
  const cmd = positional[0]
  if (!cmd || flags.h || flags.help || cmd === "help") {
    stdout(`${usageText()}\n`)
    return 0
  }

  const transport = resolveGatewayTransport(opts)
  const projectId = flags["project-id"] ? String(flags["project-id"]).trim() : undefined

  if (cmd === "search") {
    const query = positional.slice(1).join(" ").trim()
    const payload = {
      ...(query ? { query } : {}),
      ...(flags.namespace ? { namespace: String(flags.namespace).trim() } : {}),
      ...(projectId ? { project_id: projectId } : {}),
      ...(flags.limit !== undefined ? { limit: Number(flags.limit) } : {}),
      ...(flags.offset !== undefined ? { offset: Number(flags.offset) } : {})
    }
    const res = await gatewayPost(transport, "search", payload, fetchImpl)
    if (!res.ok) {
      stderr(`oa-mcp search failed (${res.status}): ${res.body?.error || JSON.stringify(res.body)}\n`)
      return 1
    }
    stdout(flags.json ? `${JSON.stringify(res.body, null, 2)}\n` : `${formatSearchHuman(res.body)}\n`)
    return 0
  }

  if (cmd === "describe") {
    const paths = positional.slice(1).filter(Boolean)
    if (paths.length === 0) {
      stderr("oa-mcp describe requires at least one tool path.\n")
      return 2
    }
    const res = await gatewayPost(
      transport,
      "describe",
      { paths, ...(projectId ? { project_id: projectId } : {}) },
      fetchImpl
    )
    if (!res.ok) {
      stderr(`oa-mcp describe failed (${res.status}): ${res.body?.error || JSON.stringify(res.body)}\n`)
      return 1
    }
    if (flags.json) {
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      const lines = []
      for (const it of res.body?.items || []) {
        lines.push(`${it.path}`)
        lines.push(`  ${it.description}`)
        lines.push(`  signature: ${it.signature}`)
      }
      for (const m of res.body?.missing || []) {
        lines.push(`MISSING: ${m.path} (did you mean: ${(m.matches || []).join(", ")})`)
      }
      stdout(`${lines.join("\n")}\n`)
    }
    return 0
  }

  if (cmd === "call") {
    let calls
    if (flags.batch) {
      calls = JSON.parse(String(flags.batch))
    } else {
      const toolPath = positional[1]
      if (!toolPath) {
        stderr("oa-mcp call requires <path> ['<json>'] or --batch '<json-array>'.\n")
        return 2
      }
      const rawJson = positional.slice(2).join(" ").trim()
      const input = rawJson ? JSON.parse(rawJson) : {}
      calls = { path: toolPath, input }
    }
    const res = await gatewayPost(
      transport,
      "call",
      { calls, ...(projectId ? { project_id: projectId } : {}) },
      fetchImpl
    )
    if (!res.ok) {
      stderr(`oa-mcp call failed (${res.status}): ${res.body?.error || JSON.stringify(res.body)}\n`)
      return 1
    }
    stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    const results = Array.isArray(res.body?.results) ? res.body.results : []
    return results.every((r) => r.ok) ? 0 : 1
  }

  if (cmd === "execute") {
    let code = positional.slice(1).join(" ")
    if (flags.file) {
      code = fs.readFileSync(String(flags.file), "utf8")
    } else if (!code.trim()) {
      if (typeof stdinText === "string") {
        code = stdinText
      } else if (!process.stdin.isTTY) {
        code = fs.readFileSync(0, "utf8")
      }
    }
    if (!code.trim()) {
      stderr("oa-mcp execute requires inline JS code, --file PATH, or stdin.\n")
      return 2
    }
    if (flags.remote) {
      const res = await gatewayPost(
        transport,
        "execute",
        {
          code,
          ...(projectId ? { project_id: projectId } : {}),
          ...(flags["max-calls"] !== undefined ? { max_tool_calls: Number(flags["max-calls"]) } : {}),
          ...(flags.timeout !== undefined ? { timeout_ms: Number(flags.timeout) } : {})
        },
        fetchImpl
      )
      if (!res.ok) {
        stderr(`oa-mcp execute failed (${res.status}): ${res.body?.error || JSON.stringify(res.body)}\n`)
        return 1
      }
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
      return res.body?.ok ? 0 : 1
    }
    const out = await runLocalCodeMode({
      code,
      transport,
      projectId,
      ...(flags["max-calls"] !== undefined ? { maxCalls: Number(flags["max-calls"]) } : {}),
      ...(flags.timeout !== undefined ? { timeoutMs: Number(flags.timeout) } : {}),
      fetchImpl
    })
    stdout(`${JSON.stringify(out, null, 2)}\n`)
    return out.ok ? 0 : 1
  }

  if (cmd === "skills") {
    const payload = {
      ...(positional[1] ? { namespace: positional[1] } : {}),
      ...(positional[2] ? { name: positional[2] } : {}),
      ...(positional[3] ? { file: positional[3] } : {}),
      ...(projectId ? { project_id: projectId } : {})
    }
    const res = await gatewayPost(transport, "skills", payload, fetchImpl)
    if (!res.ok) {
      stderr(`oa-mcp skills failed (${res.status}): ${res.body?.error || JSON.stringify(res.body)}\n`)
      return 1
    }
    if (flags.json || !res.body?.document) {
      stdout(`${JSON.stringify(res.body, null, 2)}\n`)
    } else {
      stdout(`${res.body.document.text}\n`)
    }
    return 0
  }

  if (cmd === "resource") {
    const uri = positional[1]
    if (!uri) {
      stderr("oa-mcp resource requires <uri> (e.g. openagents://projects).\n")
      return 2
    }
    const res = await gatewayPost(
      transport,
      "resource",
      { uri, ...(projectId ? { project_id: projectId } : {}) },
      fetchImpl
    )
    if (!res.ok) {
      stderr(`oa-mcp resource failed (${res.status}): ${res.body?.error || JSON.stringify(res.body)}\n`)
      return 1
    }
    stdout(flags.json ? `${JSON.stringify(res.body, null, 2)}\n` : `${res.body?.text ?? ""}\n`)
    return 0
  }

  stderr(`Unknown oa-mcp command: ${cmd}\n${usageText()}\n`)
  return 2
}

module.exports = {
  resolveGatewayTransport,
  runLocalCodeMode,
  runCli
}

if (require.main === module) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
      process.exitCode = 1
    })
}
