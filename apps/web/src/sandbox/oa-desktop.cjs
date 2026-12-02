#!/usr/bin/env node
/**
 * Firm reason: 6 (OpenAgents Cloud-to-Desktop & Desktop-to-Desktop CLI helper `oa-desktop` for NIP-HOST + NIP-REACH + NIP-TERM, #14152).
 *
 * Works seamlessly in THREE environments:
 *   1. Cloud Run Sandbox (`OA_DESKTOP_AUTH_FILE` set):
 *      Talks strictly to the per-session loopback proxy inside `bridge-server.ts`
 *      using the session-scoped `0600` credential file (never sees `OA_SANDBOX_BRIDGE_TOKEN`
 *      or `CONVEX_DEPLOY_KEY`).
 *   2. Direct Reactive Convex (`CONVEX_URL` / `OA_CONVEX_URL` + `CONVEX_DEPLOY_KEY` or `OA_SYNC_TOKEN`):
 *      Lists hosts via `desktop:listHosts` and runs `desktop:enqueueExec` + live WebSocket
 *      `desktop:watchExec` reactive completion wakeup (zero 150ms polling), downloading
 *      `stdoutStorageId` automatically when output exceeds 256 KiB.
 *   3. Direct Mac/Linux Desktop or CLI (`OA_DESKTOP_TOKEN` or `~/.openagents/desktop-bridge/bridge.env`):
 *      Falls back cleanly to `OA_DESKTOP_ORIGIN` / `OA_CONTROL_PLANE_ORIGIN` (default
 *      `https://openagents.com`) HTTP routes (`GET /api/desktop/hosts` and `POST /api/internal/desktop/exec`).
 *
 * Usage:
 *   oa-desktop hosts [--json] [--http-only]
 *   oa-desktop exec [--host LABEL_OR_ID] [--grant ID] [--epoch N] [--cwd PATH] [--timeout MS] [--json] [--http-only] -- <command>
 *   oa-desktop chats list [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]
 *   oa-desktop chats search <query> [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]
 *   oa-desktop chats read <chatId> [--host LABEL_OR_ID] [--source antigravity|openagents] [--tail N] [--max-chars N] [--json] [--http-only]
 *   oa-desktop worktree ensure --repo OWNER/REPO --branch BRANCH --thread ID [--base-ref REF] [--host LABEL_OR_ID] [--json] [--http-only]
 *   oa-desktop worktree list [--thread ID] [--host LABEL_OR_ID] [--json] [--http-only]
 *   oa-desktop worktree status --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]
 *   oa-desktop worktree remove --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]
 */
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")

const DEFAULT_ISSUER = "https://openagents.com"
const TERMINAL_EXEC_STATUSES = new Set(["completed", "failed", "refused", "timeout"])
const DESKTOP_CHATS_COMMAND_PREFIX = "__oa_chats__ "
const DESKTOP_CHATS_CAPABILITY = "chats_read"
const DESKTOP_WORKTREE_COMMAND_PREFIX = "__oa_worktree__ "
const DESKTOP_WORKTREE_CAPABILITY = "worktree_iso"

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

const buildActingAsIdentity = (accountId, issuer = DEFAULT_ISSUER) => {
  const cleanIssuer = String(issuer || DEFAULT_ISSUER).trim().replace(/\/+$/, "") || DEFAULT_ISSUER
  return {
    subject: accountId,
    issuer: cleanIssuer,
    tokenIdentifier: `${cleanIssuer}|${accountId}`,
    sid: "",
    trust: "L1"
  }
}

const buildConvexAuthHeader = ({ adminKey, syncToken, accountId }) => {
  if (adminKey) {
    if (accountId) {
      const encoded = Buffer.from(
        JSON.stringify(buildActingAsIdentity(accountId)),
        "utf8"
      ).toString("base64")
      return `Convex ${adminKey}:${encoded}`
    }
    return `Convex ${adminKey}`
  }
  if (syncToken) {
    return `Bearer ${syncToken}`
  }
  return undefined
}

const readTransport = (opts = {}) => {
  const env = opts.env || process.env
  const httpOnly = Boolean(opts.httpOnly || env.OA_DESKTOP_HTTP_ONLY === "1")

  const directBaseUrl = (env.OA_SANDBOX_BASE_URL || "").trim().replace(/\/+$/, "")
  const directSecret = (env.OA_SANDBOX_SESSION_SECRET || "").trim()
  if (directBaseUrl && directSecret) {
    return {
      mode: "sandbox",
      baseUrl: directBaseUrl,
      headers: { "x-oa-session-secret": directSecret },
      hostsPath: "/local/desktop/hosts",
      execPath: "/local/desktop/exec"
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
      hostsPath: "/local/desktop/hosts",
      execPath: "/local/desktop/exec"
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
  const bridgeToken = (env.OA_SANDBOX_BRIDGE_TOKEN || "").trim()
  const accountId = (env.OA_ACCOUNT_ID || fileVars.OA_ACCOUNT_ID || "").trim()

  const convexUrl = (
    env.CONVEX_URL ||
    env.OA_CONVEX_URL ||
    fileVars.CONVEX_URL ||
    fileVars.OA_CONVEX_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "")
  const adminKey = (env.CONVEX_DEPLOY_KEY || fileVars.CONVEX_DEPLOY_KEY || "").trim()
  const syncToken = (env.OA_SYNC_TOKEN || fileVars.OA_SYNC_TOKEN || "").trim()

  const httpFallback =
    desktopToken || bridgeToken
      ? {
          mode: "direct",
          baseUrl: origin,
          headers: desktopToken
            ? { authorization: `Bearer ${desktopToken}` }
            : { "x-oa-sandbox-token": bridgeToken },
          hostsPath: desktopToken
            ? "/api/desktop/hosts"
            : `/api/internal/desktop/hosts?accountId=${encodeURIComponent(accountId)}`,
          execPath: "/api/internal/desktop/exec",
          accountId
        }
      : null

  if (!httpOnly && convexUrl && (syncToken || (adminKey && accountId))) {
    return {
      mode: "convex",
      convexUrl,
      adminKey,
      syncToken,
      accountId,
      httpFallback
    }
  }

  if (httpFallback) {
    return httpFallback
  }

  throw new Error(
    "No OpenAgents desktop credentials found. Set CONVEX_URL + OA_SYNC_TOKEN (or CONVEX_DEPLOY_KEY + OA_ACCOUNT_ID), OA_DESKTOP_TOKEN, or create ~/.openagents/desktop-bridge/bridge.env (or run inside an OpenAgents Cloud Sandbox)."
  )
}

const requestJson = async (transport, method, pathname, body, fetchImpl = fetch) => {
  const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
    method,
    headers: {
      accept: "application/json",
      ...transport.headers,
      ...(body !== undefined ? { "content-type": "application/json" } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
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

const convexHttpCall = async (transport, endpoint, fnPath, args = {}, fetchImpl = fetch) => {
  const authHeader = buildConvexAuthHeader(transport)
  const cleanArgs = {}
  for (const [k, v] of Object.entries(args || {})) {
    if (v !== undefined) cleanArgs[k] = v
  }
  const res = await fetchImpl(`${transport.convexUrl}/api/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      ...(authHeader ? { authorization: authHeader } : {})
    },
    body: JSON.stringify({ path: fnPath, args: cleanArgs, format: "json" })
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  if (res.ok && parsed && parsed.status === "success") {
    return { ok: true, status: 200, value: parsed.value }
  }
  const errorData = parsed && parsed.errorData && typeof parsed.errorData === "object" ? parsed.errorData : null
  const code = errorData && typeof errorData.code === "string" ? errorData.code : undefined
  const errorMessage =
    (errorData && typeof errorData.reason === "string" && errorData.reason) ||
    (parsed && typeof parsed.errorMessage === "string" && parsed.errorMessage) ||
    text ||
    `HTTP ${res.status}`
  return {
    ok: false,
    status: code === "not_found" ? 404 : code === "offline" ? 503 : code ? 403 : res.status,
    code,
    error: errorMessage
  }
}

const mapConvexSummariesToCliHosts = (summaries) =>
  (Array.isArray(summaries) ? summaries : []).map((s) => ({
    id: s.host.hostId,
    label: s.host.label,
    hostname: s.host.hostname,
    platform: s.host.platform,
    arch: s.host.arch,
    generation: s.host.generation,
    epoch: s.host.epoch,
    online: Boolean(s.online),
    lastSeenMs: s.host.lastSeenMs,
    workspaceRoots: Array.isArray(s.host.workspaceRoots) ? s.host.workspaceRoots : [],
    capabilities: Array.isArray(s.host.capabilities) ? s.host.capabilities : [],
    activeGrants: (Array.isArray(s.activeGrants) ? s.activeGrants : []).map((g) => ({
      id: g.grantId,
      hostId: g.hostId,
      epoch: g.epoch,
      rights: Array.isArray(g.rights) ? g.rights : [],
      workspaceRoots: Array.isArray(g.workspaceRoots) ? g.workspaceRoots : [],
      issuedAtMs: g.issuedMs,
      expiresAtMs: g.expiresMs
    }))
  }))

const selectHost = (hosts, selectorRaw) => {
  const selector = String(selectorRaw || "").trim()
  if (!selector) {
    const preferred = hosts.find(
      (h) =>
        h.online &&
        h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, host: preferred }
    const anyOnline = hosts.find((h) => h.online)
    if (anyOnline) return { ok: true, host: anyOnline }
    return { ok: false, status: 503, code: "offline", error: "No online desktop hosts found." }
  }
  const lower = selector.toLowerCase()
  const exactId = hosts.find((h) => h.id === selector)
  if (exactId) return { ok: true, host: exactId }
  const exactName = hosts.filter(
    (h) =>
      String(h.label || "").toLowerCase() === lower ||
      String(h.hostname || "").toLowerCase() === lower
  )
  if (exactName.length === 1) return { ok: true, host: exactName[0] }
  const prefix = hosts.filter((h) => String(h.id || "").toLowerCase().startsWith(lower))
  if (prefix.length === 1) return { ok: true, host: prefix[0] }
  const sub = hosts.filter(
    (h) =>
      String(h.label || "").toLowerCase().includes(lower) ||
      String(h.hostname || "").toLowerCase().includes(lower)
  )
  if (sub.length === 1) return { ok: true, host: sub[0] }
  if (exactName.length > 1 || prefix.length > 1 || sub.length > 1) {
    return { ok: false, status: 400, code: "malformed", error: `Ambiguous desktop host selector "${selector}".` }
  }
  return { ok: false, status: 404, code: "not_found", error: `Desktop host "${selector}" not found.` }
}

const tryLoadConvexBrowser = () => {
  const candidates = [
    () => ({
      ConvexClient: require("convex/browser").ConvexClient,
      makeFunctionReference: require("convex/server").makeFunctionReference
    }),
    () => ({
      ConvexClient: require("/opt/openagents-bridge/node_modules/convex/dist/cjs/browser/index-node.js").ConvexClient,
      makeFunctionReference: require("/opt/openagents-bridge/node_modules/convex/dist/cjs/server/index.js").makeFunctionReference
    })
  ]
  for (const loader of candidates) {
    try {
      const mod = loader()
      if (typeof mod.ConvexClient === "function" && typeof mod.makeFunctionReference === "function") {
        return mod
      }
    } catch {
      // try next path
    }
  }
  return null
}

const watchExecReactive = async ({
  transport,
  execId,
  timeoutMs,
  fetchImpl = fetch,
  createWsClientImpl = null,
  makeFunctionRefImpl = null
}) => {
  let ConvexClientCtor = null
  let makeFnRef = makeFunctionRefImpl
  if (!createWsClientImpl || !makeFnRef) {
    const loaded = tryLoadConvexBrowser()
    if (!loaded) {
      return { ok: false, unavailable: true, error: "convex/browser runtime not installed" }
    }
    ConvexClientCtor = loaded.ConvexClient
    makeFnRef = makeFnRef || loaded.makeFunctionReference
  }

  const wsCtor = typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : undefined
  const wsClient = createWsClientImpl
    ? createWsClientImpl(transport.convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false,
        logger: false,
        ...(wsCtor ? { webSocketConstructor: wsCtor } : {})
      })
    : new ConvexClientCtor(transport.convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        unsavedChangesWarning: false,
        logger: false,
        ...(wsCtor ? { webSocketConstructor: wsCtor } : {})
      })

  if (transport.adminKey && typeof wsClient.setAdminAuth === "function") {
    wsClient.setAdminAuth(
      transport.adminKey,
      transport.accountId ? buildActingAsIdentity(transport.accountId) : undefined
    )
  } else if (transport.syncToken) {
    wsClient.setAuth(async () => transport.syncToken)
  }

  let unsub = null
  let timer = null
  try {
    const doc = await new Promise((resolve, reject) => {
      let settled = false
      const finish = (fn) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        fn()
      }
      timer = setTimeout(() => {
        finish(() => reject(new Error(`Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`)))
      }, Math.max(100, timeoutMs))

      const rawUnsub = wsClient.onUpdate(
        makeFnRef("desktop:watchExec"),
        { execId },
        (result) => {
          if (result && typeof result === "object" && TERMINAL_EXEC_STATUSES.has(result.status)) {
            finish(() => resolve(result))
          }
        },
        (err) => {
          finish(() => reject(err instanceof Error ? err : new Error(String(err))))
        }
      )
      unsub = typeof rawUnsub === "function" ? rawUnsub : () => rawUnsub.unsubscribe()
    })

    let stdout = doc.stdout || ""
    let stderr = doc.stderr || ""
    if (doc.stdoutStorageId) {
      const urlRes = await convexHttpCall(
        transport,
        "query",
        "events:getBlobUrl",
        { storageId: doc.stdoutStorageId },
        fetchImpl
      )
      if (urlRes.ok && typeof urlRes.value === "string" && urlRes.value.length > 0) {
        const resolvedUrl =
          urlRes.value.startsWith("http://") || urlRes.value.startsWith("https://")
            ? urlRes.value
            : `${transport.convexUrl}${urlRes.value.startsWith("/") ? "" : "/"}${urlRes.value}`
        const blobRes = await fetchImpl(resolvedUrl)
        if (blobRes.ok) {
          const text = await blobRes.text()
          try {
            const parsed = JSON.parse(text)
            if (parsed && (typeof parsed.stdout === "string" || typeof parsed.stderr === "string")) {
              stdout = typeof parsed.stdout === "string" ? parsed.stdout : stdout
              stderr = typeof parsed.stderr === "string" ? parsed.stderr : stderr
            } else {
              stdout = text
            }
          } catch {
            stdout = text
          }
        }
      }
    }

    return {
      ok: doc.status === "completed",
      status: doc.status === "refused" ? 403 : doc.status === "timeout" ? 504 : 200,
      body: {
        ok: doc.status === "completed",
        requestId: doc.execId,
        hostId: doc.hostId,
        status: doc.status,
        exitCode: doc.exitCode,
        signal: doc.signal,
        stdout,
        stderr,
        truncated: Boolean(doc.truncated),
        durationMs: doc.durationMs || 0,
        ...(doc.refusalCode ? { code: doc.refusalCode } : {}),
        ...(doc.error ? { error: doc.error } : {})
      }
    }
  } finally {
    if (timer) clearTimeout(timer)
    try {
      if (typeof unsub === "function") unsub()
    } catch {
      // ignore
    }
    await wsClient.close().catch(() => undefined)
  }
}

const listHostsConvex = async (transport, fetchImpl = fetch) => {
  const res = await convexHttpCall(transport, "query", "desktop:listHosts", {}, fetchImpl)
  if (!res.ok) {
    return { ok: false, status: res.status, body: { error: res.error, ...(res.code ? { code: res.code } : {}) } }
  }
  return { ok: true, status: 200, body: { hosts: mapConvexSummariesToCliHosts(res.value) } }
}

const execConvex = async (transport, payload, deps = {}) => {
  const fetchImpl = deps.fetchImpl || fetch
  const hostsRes = await listHostsConvex(transport, fetchImpl)
  if (!hostsRes.ok) return hostsRes
  const picked = selectHost(hostsRes.body.hosts, payload.hostId)
  if (!picked.ok) {
    return { ok: false, status: picked.status, body: { code: picked.code, error: picked.error } }
  }
  const host = picked.host
  if (!host.online) {
    return {
      ok: false,
      status: 503,
      body: { code: "offline", error: `Desktop host "${host.label || host.id}" is offline.` }
    }
  }
  const grant = payload.grantId
    ? host.activeGrants.find((g) => g.id === payload.grantId)
    : host.activeGrants.find((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
  if (!grant) {
    return {
      ok: false,
      status: 403,
      body: { code: "revoked", error: `No active terminal grant found on host "${host.label || host.id}".` }
    }
  }
  const timeoutMs = Number.isFinite(payload.timeoutMs)
    ? Math.max(1_000, Math.min(180_000, Math.floor(payload.timeoutMs)))
    : 60_000

  const enqueued = await convexHttpCall(
    transport,
    "mutation",
    "desktop:enqueueExec",
    {
      hostId: host.id,
      grantId: grant.id,
      epoch: Number.isFinite(payload.epoch) ? payload.epoch : grant.epoch,
      command: payload.command,
      ...(payload.cwd ? { cwd: payload.cwd } : {}),
      timeoutMs
    },
    fetchImpl
  )
  if (!enqueued.ok) {
    return {
      ok: false,
      status: enqueued.status,
      body: { error: enqueued.error, ...(enqueued.code ? { code: enqueued.code } : {}) }
    }
  }

  const watched = await watchExecReactive({
    transport,
    execId: enqueued.value.execId,
    timeoutMs: timeoutMs + 10_000,
    fetchImpl,
    createWsClientImpl: deps.createWsClientImpl || null,
    makeFunctionRefImpl: deps.makeFunctionRefImpl || null
  })
  if (watched.unavailable && transport.httpFallback) {
    return requestJson(
      transport.httpFallback,
      "POST",
      transport.httpFallback.execPath,
      transport.httpFallback.accountId ? { ...payload, accountId: transport.httpFallback.accountId } : payload,
      fetchImpl
    )
  }
  if (watched.unavailable) {
    return { ok: false, status: 502, body: { error: watched.error } }
  }
  return watched
}

const hostHasChatsRead = (host) =>
  Boolean(host && Array.isArray(host.capabilities) && host.capabilities.includes(DESKTOP_CHATS_CAPABILITY))

const selectChatsHost = (hosts, selectorRaw) => {
  const list = Array.isArray(hosts) ? hosts : []
  const selector = String(selectorRaw || "").trim()
  if (!selector) {
    const preferred = list.find(
      (h) =>
        h.online &&
        hostHasChatsRead(h) &&
        Array.isArray(h.activeGrants) &&
        h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, host: preferred }
    const anyChatsOnline = list.find((h) => h.online && hostHasChatsRead(h))
    if (anyChatsOnline) return { ok: true, host: anyChatsOnline }
    const online = list.filter((h) => h.online)
    if (online.length === 0) {
      return { ok: false, status: 503, code: "offline", error: "No online desktop hosts found." }
    }
    const labels = online.map((h) => h.label || h.hostname || String(h.id || "").slice(0, 12)).join(", ")
    return {
      ok: false,
      status: 403,
      code: "chats_read_disabled",
      error: `No online desktop host has chat history reading enabled (online: ${labels}). Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) on that computer to opt in.`
    }
  }

  const picked = selectHost(list, selector)
  if (!picked.ok) return picked
  const host = picked.host
  if (!host.online) {
    return {
      ok: false,
      status: 503,
      code: "offline",
      error: `Desktop host "${host.label || host.hostname || host.id}" is offline.`
    }
  }
  if (!hostHasChatsRead(host)) {
    return {
      ok: false,
      status: 403,
      code: "chats_read_disabled",
      error: `Desktop host "${host.label || host.hostname || host.id}" does not have chat history reading enabled. Restart desktop-host-bridge.mjs with --allow-chat-history (or OA_ALLOW_CHAT_HISTORY=1) to opt in.`
    }
  }
  return { ok: true, host }
}

const parseChatsArgs = (args) => {
  const action = args[0]
  if (action !== "list" && action !== "search" && action !== "read") {
    return {
      ok: false,
      error: `Unknown chats action "${String(action || "")}". Expected: list, search, or read.`
    }
  }

  let hostId = undefined
  let source = undefined
  let limit = undefined
  let tail = undefined
  let maxChars = undefined
  let asJson = false
  let timeoutMs = undefined
  const positional = []

  for (let i = 1; i < args.length; i++) {
    const tok = args[i]
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--http-only") {
      continue
    }
    if (tok === "--host" && i + 1 < args.length) {
      hostId = args[++i]
      continue
    }
    if (tok === "--source" && i + 1 < args.length) {
      source = args[++i]
      continue
    }
    if (tok === "--limit" && i + 1 < args.length) {
      limit = Number(args[++i])
      continue
    }
    if (tok === "--tail" && i + 1 < args.length) {
      tail = Number(args[++i])
      continue
    }
    if ((tok === "--max-chars" || tok === "--maxChars") && i + 1 < args.length) {
      maxChars = Number(args[++i])
      continue
    }
    if (tok === "--timeout" && i + 1 < args.length) {
      timeoutMs = Number(args[++i])
      continue
    }
    positional.push(tok)
  }

  if (action === "list") {
    if (source && source !== "all" && source !== "antigravity" && source !== "openagents") {
      return { ok: false, error: `Invalid --source "${source}". Expected: all, antigravity, or openagents.` }
    }
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "list",
        ...(source ? { source } : {}),
        ...(Number.isFinite(limit) ? { limit } : {})
      }
    }
  }

  if (action === "search") {
    const query = positional.join(" ").trim()
    if (!query) {
      return { ok: false, error: "oa-desktop chats search requires a <query> argument." }
    }
    if (source && source !== "all" && source !== "antigravity" && source !== "openagents") {
      return { ok: false, error: `Invalid --source "${source}". Expected: all, antigravity, or openagents.` }
    }
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "search",
        query,
        ...(source ? { source } : {}),
        ...(Number.isFinite(limit) ? { limit } : {})
      }
    }
  }

  const chatId = positional[0] ? String(positional[0]).trim() : ""
  if (!chatId) {
    return { ok: false, error: "oa-desktop chats read requires a <chatId> argument." }
  }
  if (source && source !== "antigravity" && source !== "openagents") {
    return { ok: false, error: `Invalid --source "${source}" for read. Expected: antigravity or openagents.` }
  }
  return {
    ok: true,
    hostId,
    asJson,
    timeoutMs,
    request: {
      action: "read",
      chatId,
      ...(source ? { source } : {}),
      ...(Number.isFinite(tail) ? { tail } : {}),
      ...(Number.isFinite(maxChars) ? { maxChars } : {})
    }
  }
}

const listHostsAnyTransport = async (transport, deps = {}) => {
  const fetchImpl = deps.fetchImpl || fetch
  if (transport.mode === "convex") {
    let res = await listHostsConvex(transport, fetchImpl)
    if (!res.ok && transport.httpFallback) {
      res = await requestJson(transport.httpFallback, "GET", transport.httpFallback.hostsPath, undefined, fetchImpl)
    }
    return res
  }
  return requestJson(transport, "GET", transport.hostsPath, undefined, fetchImpl)
}

const runChatsCommand = async (transport, parsedArgs, deps = {}) => {
  const fetchImpl = deps.fetchImpl || fetch
  const hostsRes = await listHostsAnyTransport(transport, deps)
  if (!hostsRes.ok) {
    return hostsRes
  }
  const hosts = Array.isArray(hostsRes.body?.hosts) ? hostsRes.body.hosts : []
  const picked = selectChatsHost(hosts, parsedArgs.hostId)
  if (!picked.ok) {
    return {
      ok: false,
      status: picked.status,
      body: { code: picked.code, error: picked.error }
    }
  }

  const command = `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify(parsedArgs.request)}`
  const payload = {
    hostId: picked.host.id,
    command,
    ...(Number.isFinite(parsedArgs.timeoutMs) ? { timeoutMs: parsedArgs.timeoutMs } : {})
  }

  const execRes =
    transport.mode === "convex"
      ? await execConvex(transport, payload, deps)
      : await requestJson(
          transport,
          "POST",
          transport.execPath,
          transport.accountId ? { ...payload, accountId: transport.accountId } : payload,
          fetchImpl
        )

  if (!execRes.ok) {
    return execRes
  }

  let data = null
  try {
    data = JSON.parse(String(execRes.body?.stdout || "").trim())
  } catch {
    return {
      ok: false,
      status: 502,
      body: {
        error: "Desktop host returned non-JSON chat history output.",
        stdout: execRes.body?.stdout || "",
        stderr: execRes.body?.stderr || ""
      }
    }
  }

  return {
    ok: Boolean(data && data.ok),
    status: data && data.ok ? 200 : 400,
    host: {
      id: picked.host.id,
      label: picked.host.label || picked.host.hostname || picked.host.id
    },
    body: data
  }
}

const formatIsoShort = (ms) => {
  if (!Number.isFinite(ms) || ms <= 0) return "unknown"
  try {
    return new Date(ms).toISOString().replace("T", " ").slice(0, 16) + "Z"
  } catch {
    return "unknown"
  }
}

const formatChatsOutput = (data, hostLabel) => {
  const lines = []
  if (data.action === "list") {
    const chats = Array.isArray(data.chats) ? data.chats : []
    if (chats.length === 0) {
      return `No local desktop chats found on ${hostLabel} (source=${data.source}).\n`
    }
    lines.push(`Local chats on ${hostLabel} (source=${data.source}, count=${chats.length}):`)
    for (const c of chats) {
      const art = c.artifactCount ? ` artifacts=${c.artifactCount}` : ""
      lines.push(
        `  [${c.source}] ${c.chatId}  (${formatIsoShort(c.updatedAtMs)}, msgs=${c.messageCount}${art})`
      )
      lines.push(`    title:   ${c.title}`)
      if (c.preview) lines.push(`    preview: ${c.preview}`)
    }
    return `${lines.join("\n")}\n`
  }

  if (data.action === "search") {
    const hits = Array.isArray(data.hits) ? data.hits : []
    if (hits.length === 0) {
      return `No matching local chats on ${hostLabel} for "${data.query}" (source=${data.source}).\n`
    }
    lines.push(`Matches on ${hostLabel} for "${data.query}" (source=${data.source}, count=${hits.length}):`)
    for (const h of hits) {
      lines.push(
        `  [${h.source}] ${h.chatId}  (${formatIsoShort(h.updatedAtMs)}, matches=${h.matchCount})`
      )
      lines.push(`    title:   ${h.title}`)
      if (h.matchSnippet) lines.push(`    snippet: ${h.matchSnippet}`)
    }
    return `${lines.join("\n")}\n`
  }

  if (data.action === "read" && data.chat) {
    const chat = data.chat
    lines.push(`[${chat.source}] ${chat.chatId} — ${chat.title}`)
    lines.push(
      `host=${hostLabel}  updated=${formatIsoShort(chat.updatedAtMs)}  messages=${chat.returnedMessages}/${chat.totalMessages}${chat.truncated ? " (truncated)" : ""}`
    )
    if (chat.sessionName) lines.push(`session=${chat.sessionName}`)
    if (chat.cwd) lines.push(`cwd=${chat.cwd}`)
    if (Array.isArray(chat.artifacts) && chat.artifacts.length > 0) {
      lines.push("artifacts:")
      for (const a of chat.artifacts) {
        lines.push(`  - ${a.filename}: ${a.title}`)
        if (a.excerpt) lines.push(`    ${a.excerpt}`)
      }
    }
    lines.push("")
    for (const m of Array.isArray(chat.messages) ? chat.messages : []) {
      const ts = m.timestampMs ? ` (${formatIsoShort(m.timestampMs)})` : ""
      lines.push(`[${m.role}${ts}]`)
      lines.push(m.text)
      lines.push("")
    }
    return `${lines.join("\n")}`
  }

  return `${JSON.stringify(data, null, 2)}\n`
}

const hostHasWorktreeIso = (host) =>
  Boolean(host && Array.isArray(host.capabilities) && host.capabilities.includes(DESKTOP_WORKTREE_CAPABILITY))

const selectWorktreeHost = (hosts, selectorRaw) => {
  const list = Array.isArray(hosts) ? hosts : []
  const selector = String(selectorRaw || "").trim()
  if (!selector) {
    const preferred = list.find(
      (h) =>
        h.online &&
        hostHasWorktreeIso(h) &&
        Array.isArray(h.activeGrants) &&
        h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, host: preferred }
    const anyOnlineCapable = list.find((h) => h.online && hostHasWorktreeIso(h))
    if (anyOnlineCapable) return { ok: true, host: anyOnlineCapable }
    const online = list.filter((h) => h.online)
    if (online.length === 0) {
      return { ok: false, status: 503, code: "offline", error: "No online desktop hosts found." }
    }
    const labels = online.map((h) => h.label || h.hostname || String(h.id || "").slice(0, 12)).join(", ")
    return {
      ok: false,
      status: 403,
      code: "worktree_iso_unavailable",
      error: `No online desktop host advertises isolated worktree support (${DESKTOP_WORKTREE_CAPABILITY}) (online: ${labels}). Update and restart desktop-host-bridge.mjs on that host.`
    }
  }

  const picked = selectHost(list, selector)
  if (!picked.ok) return picked
  const host = picked.host
  if (!host.online) {
    return {
      ok: false,
      status: 503,
      code: "offline",
      error: `Desktop host "${host.label || host.hostname || host.id}" is offline.`
    }
  }
  if (!hostHasWorktreeIso(host)) {
    return {
      ok: false,
      status: 403,
      code: "worktree_iso_unavailable",
      error: `Desktop host "${host.label || host.hostname || host.id}" does not advertise isolated worktree support (${DESKTOP_WORKTREE_CAPABILITY}). Update and restart desktop-host-bridge.mjs on that host.`
    }
  }
  return { ok: true, host }
}

const parseWorktreeArgs = (args) => {
  const action = args[0]
  if (action !== "ensure" && action !== "list" && action !== "status" && action !== "remove") {
    return {
      ok: false,
      error: `Unknown worktree action "${String(action || "")}". Expected: ensure, list, status, or remove.`
    }
  }

  let hostId = undefined
  let repo = undefined
  let branch = undefined
  let threadId = undefined
  let baseRef = undefined
  let timeoutMs = undefined
  let asJson = false
  const positional = []

  for (let i = 1; i < args.length; i++) {
    const tok = args[i]
    if (tok === "--json") {
      asJson = true
      continue
    }
    if (tok === "--http-only") {
      continue
    }
    if (tok === "--host" && i + 1 < args.length) {
      hostId = args[++i]
      continue
    }
    if (tok === "--repo" && i + 1 < args.length) {
      repo = args[++i]
      continue
    }
    if (tok === "--branch" && i + 1 < args.length) {
      branch = args[++i]
      continue
    }
    if ((tok === "--thread" || tok === "--thread-id") && i + 1 < args.length) {
      threadId = args[++i]
      continue
    }
    if ((tok === "--base-ref" || tok === "--baseRef" || tok === "--base") && i + 1 < args.length) {
      baseRef = args[++i]
      continue
    }
    if (tok === "--timeout" && i + 1 < args.length) {
      timeoutMs = Number(args[++i])
      continue
    }
    if (tok.startsWith("--")) {
      return { ok: false, error: `Unknown or incomplete flag "${tok}" for oa-desktop worktree ${action}.` }
    }
    positional.push(tok)
  }

  if (action === "ensure") {
    const cleanRepo = String(repo || "").trim()
    const cleanBranch = String(branch || "").trim()
    const cleanThread = String(threadId || "").trim()
    const cleanBaseRef = baseRef ? String(baseRef).trim() : undefined
    if (!cleanRepo) {
      return { ok: false, error: "oa-desktop worktree ensure requires --repo <owner/repo>." }
    }
    if (!cleanBranch) {
      return { ok: false, error: "oa-desktop worktree ensure requires --branch <branch>." }
    }
    if (!cleanThread) {
      return { ok: false, error: "oa-desktop worktree ensure requires --thread <id>." }
    }
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "ensure",
        repo: cleanRepo,
        branch: cleanBranch,
        threadId: cleanThread,
        ...(cleanBaseRef ? { baseRef: cleanBaseRef } : {})
      }
    }
  }

  if (action === "list") {
    const cleanThread = String(threadId || positional[0] || "").trim() || undefined
    return {
      ok: true,
      hostId,
      asJson,
      timeoutMs,
      request: {
        action: "list",
        ...(cleanThread ? { threadId: cleanThread } : {})
      }
    }
  }

  const cleanThread = String(threadId || positional[0] || "").trim()
  if (!cleanThread) {
    return { ok: false, error: `oa-desktop worktree ${action} requires --thread <id>.` }
  }
  const cleanRepo = repo ? String(repo).trim() : undefined
  return {
    ok: true,
    hostId,
    asJson,
    timeoutMs,
    request: {
      action,
      threadId: cleanThread,
      ...(cleanRepo ? { repo: cleanRepo } : {})
    }
  }
}

const runWorktreeCommand = async (transport, parsedArgs, deps = {}) => {
  const fetchImpl = deps.fetchImpl || fetch
  const hostsRes = await listHostsAnyTransport(transport, deps)
  if (!hostsRes.ok) {
    return hostsRes
  }
  const hosts = Array.isArray(hostsRes.body?.hosts) ? hostsRes.body.hosts : []
  const picked = selectWorktreeHost(hosts, parsedArgs.hostId)
  if (!picked.ok) {
    return {
      ok: false,
      status: picked.status,
      body: { code: picked.code, error: picked.error }
    }
  }

  const command = `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify(parsedArgs.request)}`
  const payload = {
    hostId: picked.host.id,
    command,
    ...(Number.isFinite(parsedArgs.timeoutMs) ? { timeoutMs: parsedArgs.timeoutMs } : {})
  }

  const execRes =
    transport.mode === "convex"
      ? await execConvex(transport, payload, deps)
      : await requestJson(
          transport,
          "POST",
          transport.execPath,
          transport.accountId ? { ...payload, accountId: transport.accountId } : payload,
          fetchImpl
        )

  if (!execRes.ok) {
    return execRes
  }

  let data = null
  try {
    data = JSON.parse(String(execRes.body?.stdout || "").trim())
  } catch {
    return {
      ok: false,
      status: 502,
      body: {
        error: "Desktop host returned non-JSON worktree output.",
        stdout: execRes.body?.stdout || "",
        stderr: execRes.body?.stderr || ""
      }
    }
  }

  return {
    ok: Boolean(data && data.ok),
    status: data && data.ok ? 200 : 400,
    host: {
      id: picked.host.id,
      label: picked.host.label || picked.host.hostname || picked.host.id
    },
    body: data
  }
}

const formatWorktreeOutput = (data, hostLabel) => {
  const lines = []
  if (data.action === "ensure") {
    const mode = data.created ? "created" : data.reused ? "reused" : "ready"
    lines.push(`Worktree ${mode} on ${hostLabel}:`)
    lines.push(`  path:     ${data.worktreePath}`)
    lines.push(`  repo:     ${data.repo} (base: ${data.baseRepo})`)
    lines.push(`  branch:   ${data.branch} (head: ${String(data.head || "").slice(0, 12)})`)
    lines.push(`  thread:   ${data.threadId}`)
    if (data.coaxBinLinked) lines.push("  coax/bin: linked from base checkout")
    lines.push(`  next:     oa-desktop exec --host ${hostLabel} --cwd ${data.worktreePath} -- <command>`)
    return `${lines.join("\n")}\n`
  }

  if (data.action === "list") {
    const worktrees = Array.isArray(data.worktrees) ? data.worktrees : []
    if (worktrees.length === 0) {
      return `No active managed worktrees on ${hostLabel}.\n`
    }
    lines.push(`Managed worktrees on ${hostLabel} (count=${worktrees.length}):`)
    for (const wt of worktrees) {
      const dirty = wt.dirty ? " [dirty]" : ""
      lines.push(
        `  ${wt.threadId}/${wt.repoDir}  branch=${wt.branch}  head=${String(wt.head || "").slice(0, 12)}${dirty}`
      )
      lines.push(`    path: ${wt.worktreePath}`)
    }
    return `${lines.join("\n")}\n`
  }

  if (data.action === "status") {
    const state = data.dirty ? "dirty" : "clean"
    lines.push(`Worktree status on ${hostLabel} (${state}):`)
    lines.push(`  thread: ${data.threadId}`)
    lines.push(`  repo:   ${data.repo}`)
    lines.push(`  branch: ${data.branch}`)
    lines.push(`  head:   ${data.head}`)
    lines.push(`  path:   ${data.worktreePath}`)
    if (data.status) {
      lines.push("  changes:")
      for (const s of String(data.status).split("\n")) {
        lines.push(`    ${s}`)
      }
    }
    return `${lines.join("\n")}\n`
  }

  if (data.action === "remove") {
    const removed = Array.isArray(data.removed) ? data.removed : []
    lines.push(`Removed ${removed.length} worktree(s) for thread ${data.threadId} on ${hostLabel}:`)
    for (const item of removed) {
      lines.push(`  - ${item.worktreePath}`)
    }
    if (data.removedThreadDir) {
      lines.push("  cleaned empty thread directory")
    }
    return `${lines.join("\n")}\n`
  }

  return `${JSON.stringify(data, null, 2)}\n`
}

const usage = () => {
  process.stderr.write(
    "Usage:\n" +
      "  oa-desktop hosts [--json] [--http-only]\n" +
      "  oa-desktop exec [--host LABEL_OR_ID] [--grant ID] [--epoch N] [--cwd PATH] [--timeout MS] [--json] [--http-only] -- <command>\n" +
      "  oa-desktop chats list [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]\n" +
      "  oa-desktop chats search <query> [--host LABEL_OR_ID] [--source all|antigravity|openagents] [--limit N] [--json] [--http-only]\n" +
      "  oa-desktop chats read <chatId> [--host LABEL_OR_ID] [--source antigravity|openagents] [--tail N] [--max-chars N] [--json] [--http-only]\n" +
      "  oa-desktop worktree ensure --repo OWNER/REPO --branch BRANCH --thread ID [--base-ref REF] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
      "  oa-desktop worktree list [--thread ID] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
      "  oa-desktop worktree status --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]\n" +
      "  oa-desktop worktree remove --thread ID [--repo OWNER/REPO] [--host LABEL_OR_ID] [--json] [--http-only]\n"
  )
}

const main = async () => {
  const argv = process.argv.slice(2)
  const sub = argv[0]
  if (!sub || sub === "-h" || sub === "--help") {
    usage()
    process.exit(0)
  }

  const httpOnly = argv.includes("--http-only")
  const transport = readTransport({ httpOnly })

  if (sub === "hosts") {
    const asJson = argv.includes("--json")
    let res
    if (transport.mode === "convex") {
      res = await listHostsConvex(transport)
      if (!res.ok && transport.httpFallback) {
        res = await requestJson(transport.httpFallback, "GET", transport.httpFallback.hostsPath)
      }
    } else {
      res = await requestJson(transport, "GET", transport.hostsPath)
    }
    const { ok, status, body } = res
    if (!ok) {
      process.stderr.write(`oa-desktop hosts failed (${status}): ${body.error || JSON.stringify(body)}\n`)
      process.exit(1)
    }
    if (asJson) {
      process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
      return
    }
    const hosts = Array.isArray(body.hosts) ? body.hosts : []
    if (hosts.length === 0) {
      process.stdout.write("No connected desktop hosts found for this account.\n")
      return
    }
    for (const h of hosts) {
      const state = h.online ? "ONLINE" : "offline"
      const roots = Array.isArray(h.workspaceRoots) ? h.workspaceRoots.join(", ") : ""
      const grants = Array.isArray(h.activeGrants) ? h.activeGrants : []
      const grantSummary =
        grants.length > 0
          ? grants.map((g) => `${g.id} [${(g.rights || []).join(",")}]`).join("; ")
          : "no active grant"
      process.stdout.write(
        `${state}  host=${h.id}  label="${h.label || h.hostname}"  platform=${h.platform}/${h.arch}  epoch=${h.epoch}\n` +
          `  workspaces: ${roots}\n` +
          `  grants:     ${grantSummary}\n`
      )
    }
    return
  }

  if (sub === "exec") {
    let hostId = undefined
    let grantId = undefined
    let epoch = undefined
    let cwd = undefined
    let timeoutMs = undefined
    let asJson = false
    const cmdParts = []
    let afterDashDash = false

    for (let i = 1; i < argv.length; i++) {
      const tok = argv[i]
      if (afterDashDash) {
        cmdParts.push(tok)
        continue
      }
      if (tok === "--") {
        afterDashDash = true
        continue
      }
      if (tok === "--json") {
        asJson = true
        continue
      }
      if (tok === "--http-only") {
        continue
      }
      if (tok === "--host" && i + 1 < argv.length) {
        hostId = argv[++i]
        continue
      }
      if (tok === "--grant" && i + 1 < argv.length) {
        grantId = argv[++i]
        continue
      }
      if (tok === "--epoch" && i + 1 < argv.length) {
        epoch = Number(argv[++i])
        continue
      }
      if (tok === "--cwd" && i + 1 < argv.length) {
        cwd = argv[++i]
        continue
      }
      if (tok === "--timeout" && i + 1 < argv.length) {
        timeoutMs = Number(argv[++i])
        continue
      }
      cmdParts.push(tok)
    }

    const command = cmdParts.join(" ").trim()
    if (!command) {
      process.stderr.write("oa-desktop exec requires a command.\n")
      usage()
      process.exit(2)
    }

    const payload = {
      command,
      ...(hostId ? { hostId } : {}),
      ...(grantId ? { grantId } : {}),
      ...(Number.isFinite(epoch) ? { epoch } : {}),
      ...(cwd ? { cwd } : {}),
      ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {})
    }

    const { ok, status, body } =
      transport.mode === "convex"
        ? await execConvex(transport, payload)
        : await requestJson(
            transport,
            "POST",
            transport.execPath,
            transport.accountId ? { ...payload, accountId: transport.accountId } : payload
          )

    if (asJson) {
      process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
      process.exit(ok && body.exitCode === 0 ? 0 : (typeof body.exitCode === "number" ? body.exitCode : 1))
    }
    if (!ok) {
      const code = body.code ? ` [${body.code}]` : ""
      process.stderr.write(`oa-desktop exec refused (${status})${code}: ${body.error || JSON.stringify(body)}\n`)
      process.exit(1)
    }
    if (body.stdout) process.stdout.write(body.stdout)
    if (body.stderr) process.stderr.write(body.stderr)
    if (body.truncated) {
      process.stderr.write("\n[oa-desktop: output truncated at 256 KiB]\n")
    }
    process.exit(typeof body.exitCode === "number" ? body.exitCode : (body.status === "completed" ? 0 : 1))
  }

  if (sub === "chats") {
    const parsed = parseChatsArgs(argv.slice(1))
    if (!parsed.ok) {
      process.stderr.write(`oa-desktop chats error: ${parsed.error}\n`)
      usage()
      process.exit(2)
    }
    const res = await runChatsCommand(transport, parsed)
    if (parsed.asJson) {
      process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`)
      process.exit(res.ok ? 0 : 1)
    }
    if (!res.ok) {
      const code = res.body?.code ? ` [${res.body.code}]` : ""
      process.stderr.write(
        `oa-desktop chats failed (${res.status})${code}: ${res.body?.error || JSON.stringify(res.body)}\n`
      )
      process.exit(1)
    }
    process.stdout.write(formatChatsOutput(res.body, res.host?.label || "desktop"))
    return
  }

  if (sub === "worktree") {
    const parsed = parseWorktreeArgs(argv.slice(1))
    if (!parsed.ok) {
      process.stderr.write(`oa-desktop worktree error: ${parsed.error}\n`)
      usage()
      process.exit(2)
    }
    const res = await runWorktreeCommand(transport, parsed)
    if (parsed.asJson) {
      process.stdout.write(`${JSON.stringify(res.body, null, 2)}\n`)
      process.exit(res.ok ? 0 : 1)
    }
    if (!res.ok) {
      const code = res.body?.code ? ` [${res.body.code}]` : ""
      process.stderr.write(
        `oa-desktop worktree failed (${res.status})${code}: ${res.body?.error || JSON.stringify(res.body)}\n`
      )
      process.exit(1)
    }
    process.stdout.write(formatWorktreeOutput(res.body, res.host?.label || "desktop"))
    return
  }

  process.stderr.write(`Unknown subcommand: ${sub}\n`)
  usage()
  process.exit(2)
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`oa-desktop error: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
} else {
  module.exports = {
    DESKTOP_CHATS_COMMAND_PREFIX,
    DESKTOP_CHATS_CAPABILITY,
    DESKTOP_WORKTREE_COMMAND_PREFIX,
    DESKTOP_WORKTREE_CAPABILITY,
    buildActingAsIdentity,
    buildConvexAuthHeader,
    readTransport,
    convexHttpCall,
    mapConvexSummariesToCliHosts,
    selectHost,
    selectChatsHost,
    parseChatsArgs,
    runChatsCommand,
    formatChatsOutput,
    hostHasWorktreeIso,
    selectWorktreeHost,
    parseWorktreeArgs,
    runWorktreeCommand,
    formatWorktreeOutput,
    watchExecReactive,
    listHostsConvex,
    execConvex
  }
}
