#!/usr/bin/env node
/**
 * Programmatic WebUI E2E & streaming screenshot harness for Psionic Mobile (Issue #15058).
 *
 * Serves the real built `apps/psionic-mobile/dist/` bundle on an ephemeral localhost port,
 * injects a faithful `window.webkit.messageHandlers.psionicMobile` native bridge mock,
 * drives the UI at mobile viewport 390x844 @2x through all 12 screen states, checks for
 * console/page errors and horizontal overflow, and writes screenshots + `report.json` to
 * `/tmp/psionic-mobile-e2e-shots/states/`.
 */
import fs from "node:fs/promises"
import http from "node:http"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(__dirname, "../..")
const repoRoot = path.resolve(appRoot, "../..")
const distDir = path.join(appRoot, "dist")
const outDir = process.env.PSIONIC_SHOT_DIR || "/tmp/psionic-mobile-e2e-shots/states"

const playwrightCorePath = path.join(
  repoRoot,
  "node_modules/.pnpm/playwright-core@1.62.1/node_modules/playwright-core/index.js"
)
const { chromium } = require(playwrightCorePath)

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".otf": "font/otf",
  ".ttf": "font/ttf"
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqPath = (req.url || "/").split("?")[0]
        const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "")
        const target = path.resolve(rootDir, rel)
        if (!target.startsWith(rootDir)) {
          res.writeHead(403)
          res.end("Forbidden")
          return
        }
        const buf = await fs.readFile(target)
        const ext = path.extname(target).toLowerCase()
        res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" })
        res.end(buf)
      } catch {
        res.writeHead(404)
        res.end("Not found")
      }
    })
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      resolve({ server, url: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function createMockBridgeInitScript(scenario) {
  return (cfg) => {
    const scenarioHosts = cfg.hosts || []
    const scenarioCloudVault = cfg.cloudVault || null
    const scenarioLanHosts = cfg.lanHosts || []
    const scenarioSessions = cfg.sessions || []
    const scenarioCatalog = cfg.catalog || []
    const scenarioSessionDetails = cfg.sessionDetails || {}
    const scenarioLogs = cfg.logs || {}
    const scenarioDiffs = cfg.diffs || {}
    const scenarioDoctor = cfg.doctor || {}
    const scenarioWorkspaces = cfg.workspaces || []
    const scenarioFiles = cfg.files || []
    const scenarioGit = cfg.git || { isRepo: true, branch: "feat/mobile-e2e", ahead: 1, behind: 0, entries: [] }
    const scenarioPreview = cfg.preview || null

    const state = {
      hosts: JSON.parse(JSON.stringify(scenarioHosts)),
      cloudVault: scenarioCloudVault ? JSON.parse(JSON.stringify(scenarioCloudVault)) : null,
      rpcCalls: [],
      openStreams: new Map()
    }

    function fuzzyScore(candidate, query) {
      if (!candidate || candidate.length > 1024 || query.length > 256) return -1
      if (!query) return 0
      const cLow = candidate.toLowerCase()
      const qLow = query.toLowerCase()
      let qi = 0
      let score = 0
      let prev = -2
      const baseStart = cLow.lastIndexOf("/") + 1
      for (let ci = 0; ci < cLow.length && qi < qLow.length; ci += 1) {
        if (cLow[ci] === qLow[qi]) {
          score += 10
          if (candidate[ci] === query[qi]) score += 2
          if (ci === prev + 1) score += 12
          if (ci === 0) score += 20
          if (ci === baseStart) score += 28
          if (ci >= baseStart) score += 8
          prev = ci
          qi += 1
        }
      }
      if (qi < qLow.length) return -1
      const penalty = candidate.length - query.length
      return score <= penalty ? 1 : score - penalty
    }

    function reply(id, ok, result, error) {
      queueMicrotask(() => {
        if (typeof window.__psionicMobileRecv === "function") {
          window.__psionicMobileRecv(ok ? { id, ok: true, result } : { id, ok: false, error })
        }
      })
    }

    window.__PSIONIC_MOBILE_INIT__ = {
      schema: "oa.psionic.mobile.v1",
      os: "ios",
      appVersion: "0.6.0",
      buildNumber: "42",
      delivery: "embedded",
      initialSeq: 1,
      ...(cfg.pendingPairUri ? { pendingPairUri: cfg.pendingPairUri } : {})
    }

    window.__E2E_STATE__ = state
    window.__E2E_PUSH_SSE__ = (frame) => {
      if (typeof window.__psionicMobileSseFrame === "function") {
        window.__psionicMobileSseFrame(frame)
      }
    }
    window.__E2E_PUSH_PAIR_URI__ = (uri) => {
      if (typeof window.__psionicMobileOpenPairUri === "function") {
        window.__psionicMobileOpenPairUri({ uri })
      }
    }

    function handleTransportRequest(params) {
      const urlObj = new URL(`http://mock.local${params.path || "/api/health"}`)
      if (params.query && typeof params.query === "object") {
        for (const [k, v] of Object.entries(params.query)) {
          urlObj.searchParams.set(k, String(v))
        }
      }
      const pathname = urlObj.pathname
      const method = (params.method || "GET").toUpperCase()

      if (pathname === "/api/health") {
        return { status: 200, body: JSON.stringify({ ok: true, id: params.hostId }) }
      }
      if (pathname === "/api/session" && method === "GET") {
        return { status: 200, body: JSON.stringify({ sessions: scenarioSessions }) }
      }
      if (pathname === "/api/catalog/session" && method === "GET") {
        return { status: 200, body: JSON.stringify({ sessions: scenarioCatalog }) }
      }
      if (pathname === "/api/workspace/recent" && method === "GET") {
        return {
          status: 200,
          body: JSON.stringify({
            defaultCwd: scenarioWorkspaces[0]?.path || "/Users/dev/openagents",
            workspaces: scenarioWorkspaces
          })
        }
      }
      if (pathname === "/api/workspace/worktree" && method === "POST") {
        return {
          status: 200,
          body: JSON.stringify({
            cwd: "/Users/dev/.openagents/psionic-code/worktrees/openagents-mobile-e2e",
            branch: "psi/mobile-e2e",
            repoRoot: "/Users/dev/openagents"
          })
        }
      }
      const detailMatch = /^\/api\/session\/([^/]+)$/.exec(pathname)
      if (detailMatch && method === "GET") {
        const sid = decodeURIComponent(detailMatch[1])
        const detail = scenarioSessionDetails[sid]
        if (detail) {
          return { status: 200, body: JSON.stringify(detail) }
        }
      }
      const logMatch = /^\/api\/session\/([^/]+)\/log$/.exec(pathname)
      if (logMatch && method === "GET") {
        const sid = decodeURIComponent(logMatch[1])
        const follow = urlObj.searchParams.get("follow") === "true"
        if (follow) {
          return { status: 200, body: ": heartbeat\n\n" }
        }
        return { status: 200, body: scenarioLogs[sid] || ": empty\n\n" }
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(pathname)
      if (diffMatch && method === "GET") {
        const sid = decodeURIComponent(diffMatch[1])
        const scope = urlObj.searchParams.get("scope") || "all"
        const diffs = scenarioDiffs[sid] || []
        return {
          status: 200,
          body: JSON.stringify({
            sessionID: sid,
            branch: "feat/mobile-e2e",
            diffs: scope === "turn" ? diffs.slice(0, 1) : diffs
          })
        }
      }
      const fsListMatch = /^\/api\/session\/([^/]+)\/fs\/list$/.exec(pathname)
      if (fsListMatch && method === "GET") {
        const sid = decodeURIComponent(fsListMatch[1])
        return {
          status: 200,
          body: JSON.stringify({
            sessionID: sid,
            path: "",
            entries: scenarioFiles
          })
        }
      }
      const fsSearchMatch = /^\/api\/session\/([^/]+)\/fs\/search$/.exec(pathname)
      if (fsSearchMatch && method === "GET") {
        const sid = decodeURIComponent(fsSearchMatch[1])
        return {
          status: 200,
          body: JSON.stringify({
            sessionID: sid,
            files: scenarioFiles.map((f) => f.path)
          })
        }
      }
      const gitMatch = /^\/api\/session\/([^/]+)\/git\/status$/.exec(pathname)
      if (gitMatch && method === "GET") {
        return { status: 200, body: JSON.stringify(scenarioGit) }
      }
      const apprMatch = /^\/api\/session\/([^/]+)\/approval\/([^/]+)$/.exec(pathname)
      if (apprMatch && method === "POST") {
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            sessionID: decodeURIComponent(apprMatch[1]),
            approvalID: decodeURIComponent(apprMatch[2]),
            decision: "allow",
            settledAt: "2026-12-23T14:38:00Z"
          })
        }
      }
      const configMatch = /^\/api\/session\/([^/]+)\/config$/.exec(pathname)
      if (configMatch && method === "POST") {
        const sid = decodeURIComponent(configMatch[1])
        const patch = params.body ? JSON.parse(params.body) : {}
        return {
          status: 200,
          body: JSON.stringify({
            id: sid,
            model: patch.model || "google/gemini-4-carbon",
            reasoningEffort: patch.reasoningEffort || "medium",
            permissionMode: patch.permissionMode || "ask"
          })
        }
      }
      const previewMatch = /^\/api\/session\/([^/]+)\/preview-ticket$/.exec(pathname)
      if (previewMatch && method === "POST") {
        const sid = decodeURIComponent(previewMatch[1])
        return {
          status: 200,
          body: JSON.stringify({
            ok: true,
            ticket: "pvt_mock_123",
            sessionID: sid,
            port: 5173,
            path: "/",
            expiresAt: "2026-12-23T15:00:00Z",
            redeemPath: "/api/preview/redeem/pvt_mock_123"
          })
        }
      }
      return { status: 404, body: JSON.stringify({ message: `Mock route missing: ${method} ${pathname}` }) }
    }

    window.webkit = {
      messageHandlers: {
        psionicMobile: {
          postMessage(msg) {
            const { id, method, params = {} } = msg || {}
            state.rpcCalls.push({ method, params })
            switch (method) {
              case "boot.getInitSnapshot":
                reply(id, true, { ok: true, seq: 1, source: "embedded" })
                break
              case "boot.markInteractive":
              case "device.haptic":
              case "preview.open":
              case "preview.close":
                reply(id, true, { ok: true })
                break
              case "core.ping":
                reply(id, true, { seq: (typeof params.seq === "number" ? params.seq : 0) + 1, source: "coax-c11-mock" })
                break
              case "hosts.list":
                reply(id, true, { hosts: state.hosts })
                break
              case "hosts.previewPair":
                reply(id, true, {
                  preview: scenarioPreview || {
                    rawInput: params.rawInput || "",
                    authority: "studio-mac.local:49100",
                    sanitizedName: "Studio Mac (Office)",
                    code: "742-918",
                    confirmationCode: "K7M-4QP",
                    candidateUrls: [
                      { kind: "lan", url: "http://192.168.1.42:49100" },
                      { kind: "tailscale", url: "https://studio-mac.tailnet.ts.net" },
                      { kind: "blind_tunnel", url: "https://studio-mac.tunnel.opentunnel.xyz" }
                    ],
                    redeemUrl: "http://192.168.1.42:49100",
                    hostPublicKeySpki: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE mock-pin-key"
                  }
                })
                break
              case "hosts.redeemPair": {
                const newHost = {
                  hostId: "srv_studio_1",
                  displayName: "Studio Mac",
                  authority: "studio-mac.local:49100",
                  platform: "darwin",
                  version: "0.6.0",
                  deviceId: "dev_iphone_16",
                  expiresAt: "2027-12-23T00:00:00Z",
                  candidateUrls: [{ kind: "lan", url: "http://192.168.1.42:49100" }],
                  activeUrl: "http://192.168.1.42:49100",
                  activeRouteKind: "lan",
                  rttMs: 3,
                  reachability: "connected",
                  lastSeenAt: "2026-12-23T14:38:00Z"
                }
                state.hosts = [...state.hosts.filter((h) => h.hostId !== newHost.hostId), newHost]
                reply(id, true, { host: newHost })
                break
              }
              case "hosts.remove":
                state.hosts = state.hosts.filter((h) => h.hostId !== params.hostId)
                reply(id, true, { ok: true, hosts: state.hosts })
                break
              case "hosts.race":
                reply(id, true, { hosts: state.hosts })
                break
              case "hosts.diagnose":
                reply(id, true, {
                  doctor: scenarioDoctor[params.hostId] || {
                    hostId: params.hostId,
                    stage1Issues: [],
                    vpnActive: false,
                    networkType: "wifi",
                    probes: [
                      { url: "http://192.168.1.42:49100", kind: "lan", status: "ok", rttMs: 3, detail: "HTTP 200 (TLS pinned)" },
                      { url: "https://studio-mac.tailnet.ts.net", kind: "tailscale", status: "ok", rttMs: 14, detail: "HTTP 200 via Tailscale" },
                      { url: "https://studio-mac.tunnel.opentunnel.xyz", kind: "blind_tunnel", status: "unreachable", detail: "Timeout after 2500ms" }
                    ]
                  }
                })
                break
              case "hosts.discoverLan":
                reply(id, true, { discoveredHosts: scenarioLanHosts })
                break
              case "pair.scanQr":
                reply(id, false, undefined, "Camera unavailable in headless E2E")
                break
              case "media.pickAttachments":
                reply(id, true, { attachments: [] })
                break
              case "share.drainPending":
                reply(id, true, { shares: [] })
                break
              case "search.fuzzyRank": {
                const cands = Array.isArray(params.candidates) ? params.candidates : []
                const q = typeof params.query === "string" ? params.query : ""
                const limit = Math.max(1, Math.min(200, params.limit || 20))
                const scored = []
                for (let i = 0; i < cands.length; i += 1) {
                  const score = fuzzyScore(cands[i], q)
                  if (score >= 0) scored.push({ value: cands[i], index: i, score })
                }
                scored.sort((a, b) => b.score - a.score || a.value.length - b.value.length || a.index - b.index)
                reply(id, true, { matches: scored.slice(0, limit) })
                break
              }
              case "transport.request": {
                const out = handleTransportRequest(params)
                reply(id, true, out)
                break
              }
              case "transport.openSse": {
                const streamId = params.streamId || `sse_${Date.now()}`
                state.openStreams.set(streamId, { hostId: params.hostId, path: params.path })
                reply(id, true, { streamId })
                queueMicrotask(() => {
                  window.__E2E_PUSH_SSE__({ streamId, hostId: params.hostId, kind: "open" })
                })
                break
              }
              case "transport.closeSse":
                if (params.streamId) state.openStreams.delete(params.streamId)
                reply(id, true, { ok: true })
                break
              case "ota.getStatus":
                reply(id, true, {
                  ota: {
                    schema: "oa.psionic.mobile.pmu1.v1",
                    bootSlot: "embedded",
                    embeddedGeneration: 1,
                    activeGeneration: 0,
                    stagedGeneration: 0,
                    stagedStrikes: 0,
                    quarantinedGenerations: [],
                    runtimeFingerprint: "9979ec63810c".padEnd(64, "0")
                  }
                })
                break
              case "ota.checkAndStage":
                reply(id, true, {
                  otaStage: {
                    updated: false,
                    stagedGeneration: 0,
                    downloadedBlobs: 0,
                    reusedCachedBlobs: 0,
                    downloadedBytes: 0,
                    status: {
                      schema: "oa.psionic.mobile.pmu1.v1",
                      bootSlot: "embedded",
                      embeddedGeneration: 1,
                      activeGeneration: 0,
                      stagedGeneration: 0,
                      stagedStrikes: 0,
                      quarantinedGenerations: [],
                      runtimeFingerprint: "9979ec63810c".padEnd(64, "0")
                    }
                  }
                })
                break
              case "ota.applyStaged":
                reply(id, true, {
                  otaApply: {
                    applied: false,
                    activeGeneration: 0,
                    deferredReason: "no_staged_update",
                    status: {
                      schema: "oa.psionic.mobile.pmu1.v1",
                      bootSlot: "embedded",
                      embeddedGeneration: 1,
                      activeGeneration: 0,
                      stagedGeneration: 0,
                      stagedStrikes: 0,
                      quarantinedGenerations: [],
                      runtimeFingerprint: "9979ec63810c".padEnd(64, "0")
                    }
                  }
                })
                break
              case "auth.startOAuthPkce":
                reply(id, false, undefined, "OAuth PKCE disabled in headless E2E")
                break
              case "auth.passkeyPrf":
                reply(id, true, { ok: true, prfOutputBase64Url: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", credentialId: "account-hkdf-v1" })
                break
              case "auth.cloudVault":
                if (params.vaultAction === "set") state.cloudVault = params.cloudVault || null
                if (params.vaultAction === "clear") state.cloudVault = null
                reply(id, true, { ok: true, cloudVault: state.cloudVault })
                break
              default:
                reply(id, false, undefined, `Unknown RPC method: ${method}`)
            }
          }
        }
      }
    }
  }
}

function formatSseFrame(seq, type, payload) {
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ seq, type, ...payload })}\n\n`
}

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const PAIRED_HOST = {
  hostId: "srv_studio_1",
  displayName: "Studio Mac",
  authority: "studio-mac.local:49100",
  platform: "darwin",
  version: "0.6.0",
  deviceId: "dev_iphone_16",
  expiresAt: "2027-12-23T00:00:00Z",
  candidateUrls: [
    { kind: "lan", url: "http://192.168.1.42:49100" },
    { kind: "tailscale", url: "https://studio-mac.tailnet.ts.net" }
  ],
  activeUrl: "http://192.168.1.42:49100",
  activeRouteKind: "lan",
  rttMs: 3,
  reachability: "connected",
  lastSeenAt: "2026-12-23T14:38:00Z"
}

const CLOUD_VAULT = {
  accountId: "wos_user_chris",
  email: "chris@openagents.com",
  label: "Christopher David",
  origin: "https://openagents.com",
  accessToken: "oa_at_e2e_mock",
  balanceUsdMicros: 24_750_000
}

const LAN_HOSTS = [
  {
    serverId: "srv_macbook_lan",
    hostName: "MacBook Pro (Desk)",
    version: "0.6.0",
    host: "192.168.1.88",
    port: 49100,
    url: "http://192.168.1.88:49100"
  }
]

const WORKSPACES = [
  {
    path: "/Users/dev/openagents",
    name: "openagents",
    branch: "main",
    isWorktree: false,
    updatedAt: "2026-12-23T14:00:00Z"
  },
  {
    path: "/Users/dev/re",
    name: "re",
    branch: "main",
    isWorktree: false,
    updatedAt: "2026-12-23T12:00:00Z"
  }
]

const FILES = [
  { name: "App.ts", path: "apps/psionic-mobile/src/App.ts", kind: "file", size: 229575 },
  { name: "bridge.ts", path: "apps/psionic-mobile/src/bridge.ts", kind: "file", size: 44554 },
  { name: "cloudSource.ts", path: "apps/psionic-mobile/src/cloudSource.ts", kind: "file", size: 33231 },
  { name: "workbenchHelpers.ts", path: "apps/psionic-mobile/src/workbenchHelpers.ts", kind: "file", size: 21464 },
  { name: "workspaceControls.ts", path: "apps/psionic-mobile/src/workspaceControls.ts", kind: "file", size: 33186 }
]

const DIFFS_SETTLED = [
  {
    file: "apps/psionic-mobile/src/bridge.ts",
    before: "const timeoutMs = 8_000\nexport const retries = 1\n",
    after: "const timeoutMs = 12_000\nexport const retries = 3\nexport const jitter = true\n",
    additions: 3,
    deletions: 2,
    status: "modified"
  },
  {
    file: "apps/psionic-mobile/src/previewTrigger.ts",
    before: "export const MAX_TARGETS = 2\n",
    after: "export const MAX_TARGETS = 4\n",
    additions: 1,
    deletions: 1,
    status: "modified"
  }
]

function buildBaseScenario(overrides = {}) {
  const nowMs = Date.now()
  return {
    hosts: [PAIRED_HOST],
    cloudVault: CLOUD_VAULT,
    lanHosts: LAN_HOSTS,
    workspaces: WORKSPACES,
    files: FILES,
    git: {
      isRepo: true,
      branch: "feat/psionic-mobile-e2e",
      ahead: 2,
      behind: 0,
      entries: [
        { path: "apps/psionic-mobile/src/bridge.ts", indexStatus: ".", worktreeStatus: "M" },
        { path: "apps/psionic-mobile/src/previewTrigger.ts", indexStatus: ".", worktreeStatus: "M" }
      ]
    },
    sessions: [
      {
        id: "ses_stream_1",
        title: "Stream Markdown & Diff audit",
        status: "running",
        model: "google/gemini-4-carbon",
        cwd: "/Users/dev/openagents",
        gitBranch: "feat/inbox-v2",
        diffAdditions: 42,
        diffDeletions: 8,
        runStartedAtMs: nowMs - 48_000,
        updatedAt: new Date(nowMs - 48_000).toISOString(),
        turns: 1,
        latestSeq: 2,
        pendingApprovals: []
      },
      {
        id: "ses_ready_1",
        title: "Pure OLED token verification",
        status: "idle",
        model: "google/gemini-4-neon",
        cwd: "/Users/dev/openagents",
        gitBranch: "feat/psionic-oled",
        diffAdditions: 19,
        diffDeletions: 4,
        updatedAt: new Date(nowMs - 4 * 60 * 1_000).toISOString(),
        turns: 3,
        latestSeq: 9,
        pendingApprovals: []
      },
      {
        id: "ses_snoozed_1",
        title: "Investigate iOS Keychain rotation",
        status: "idle",
        model: "google/gemini-4-carbon",
        cwd: "/Users/dev/openagents",
        gitBranch: "fix/keychain-sync",
        updatedAt: new Date(nowMs - 32 * 60 * 1_000).toISOString(),
        turns: 2,
        latestSeq: 7,
        triageState: "snoozed",
        snoozedUntilMs: nowMs + 42 * 60 * 1_000,
        pendingApprovals: []
      },
      {
        id: "ses_settled_1",
        title: "Preview server & attachments",
        status: "idle",
        model: "google/gemini-4-neon",
        cwd: "/Users/dev/openagents",
        gitBranch: "main",
        updatedAt: new Date(nowMs - 54 * 60 * 1_000).toISOString(),
        turns: 2,
        latestSeq: 6,
        pendingApprovals: []
      },
      {
        id: "ses_settled_2",
        title: "Fix OTA delta zstd framing",
        status: "idle",
        model: "google/gemini-4-carbon",
        cwd: "/Users/dev/re",
        gitBranch: "main",
        updatedAt: new Date(nowMs - 3 * 60 * 60 * 1_000).toISOString(),
        turns: 4,
        latestSeq: 14,
        pendingApprovals: []
      },
      {
        id: "ses_appr_1",
        title: "Retry config patch approval",
        status: "waiting_approval",
        model: "google/gemini-4-carbon",
        cwd: "/Users/dev/openagents",
        gitBranch: "feat/bridge-retry",
        diffAdditions: 14,
        diffDeletions: 3,
        updatedAt: new Date(nowMs - 3 * 60 * 1_000).toISOString(),
        turns: 1,
        latestSeq: 4,
        pendingApprovals: [
          {
            approvalID: "appr_perm_1",
            sessionID: "ses_appr_1",
            toolName: "edit",
            summary: "apps/psionic-mobile/src/bridge.ts",
            rawArgs: JSON.stringify({
              filePath: "apps/psionic-mobile/src/bridge.ts",
              oldString: "export const retries = 1",
              newString: "export const retries = 3\nexport const jitter = true"
            }),
            kind: "permission"
          }
        ]
      },
      {
        id: "ses_question_1",
        title: "Choose token storage backend",
        status: "waiting_approval",
        model: "google/gemini-4-carbon",
        cwd: "/Users/dev/openagents",
        gitBranch: "feat/token-store",
        updatedAt: new Date(nowMs - 6 * 60 * 1_000).toISOString(),
        turns: 1,
        latestSeq: 3,
        pendingApprovals: [
          {
            approvalID: "appr_q_1",
            sessionID: "ses_question_1",
            toolName: "ask_user_question",
            summary: "1 question (Storage)",
            rawArgs: JSON.stringify({
              questions: [
                {
                  header: "Storage",
                  question: "Which credential backend should mobile E2E verify first?",
                  multiSelect: false,
                  options: [
                    { label: "iOS Keychain", description: "Hardware-backed Secure Enclave" },
                    { label: "Android Keystore", description: "StrongBox / TEE envelope" }
                  ]
                }
              ]
            }),
            kind: "question"
          }
        ]
      }
    ],
    catalog: [
      {
        id: "cat_hist_1",
        title: "Audit Coax C11 bridge framing",
        model: "psionic/inkling-mini",
        cwd: "/Users/dev/openagents",
        updatedAt: "2026-12-22T19:10:00Z",
        turns: 5
      }
    ],
    sessionDetails: {
      ses_stream_1: {
        id: "ses_stream_1",
        title: "Stream Markdown & Diff audit",
        status: "running",
        model: "google/gemini-4-carbon",
        reasoningEffort: "high",
        permissionMode: "ask",
        availableModels: ["google/gemini-4-carbon", "google/gemini-4-neon", "psionic/inkling-mini"],
        pendingApprovals: []
      },
      ses_settled_1: {
        id: "ses_settled_1",
        title: "Preview server & attachments",
        status: "idle",
        model: "google/gemini-4-neon",
        reasoningEffort: "medium",
        permissionMode: "acceptEdits",
        availableModels: ["google/gemini-4-carbon", "google/gemini-4-neon", "psionic/inkling-mini"],
        pendingApprovals: []
      },
      ses_appr_1: {
        id: "ses_appr_1",
        title: "Retry config patch approval",
        status: "waiting_approval",
        model: "google/gemini-4-carbon",
        reasoningEffort: "medium",
        permissionMode: "ask",
        availableModels: ["google/gemini-4-carbon", "google/gemini-4-neon"],
        pendingApprovals: [
          {
            approvalID: "appr_perm_1",
            sessionID: "ses_appr_1",
            toolName: "edit",
            summary: "apps/psionic-mobile/src/bridge.ts",
            rawArgs: JSON.stringify({
              filePath: "apps/psionic-mobile/src/bridge.ts",
              oldString: "export const retries = 1",
              newString: "export const retries = 3\nexport const jitter = true"
            }),
            kind: "permission"
          }
        ]
      },
      ses_question_1: {
        id: "ses_question_1",
        title: "Choose token storage backend",
        status: "waiting_approval",
        model: "google/gemini-4-carbon",
        reasoningEffort: "medium",
        permissionMode: "ask",
        availableModels: ["google/gemini-4-carbon", "google/gemini-4-neon"],
        pendingApprovals: [
          {
            approvalID: "appr_q_1",
            sessionID: "ses_question_1",
            toolName: "ask_user_question",
            summary: "1 question (Storage)",
            rawArgs: JSON.stringify({
              questions: [
                {
                  header: "Storage",
                  question: "Which credential backend should mobile E2E verify first?",
                  multiSelect: false,
                  options: [
                    { label: "iOS Keychain", description: "Hardware-backed Secure Enclave" },
                    { label: "Android Keystore", description: "StrongBox / TEE envelope" }
                  ]
                }
              ]
            }),
            kind: "question"
          }
        ]
      }
    },
    logs: {
      ses_stream_1: [
        formatSseFrame(1, "turn_start", {
          turnNumber: 1,
          prompt: "Verify streaming Markdown recovery and run mobile tests"
        }),
        formatSseFrame(2, "turn_event", {
          turnNumber: 1,
          event: {
            _tag: "ToolCallStart",
            id: "tc_vitest_1",
            name: "bash",
            preview: "pnpm --dir apps/psionic-mobile test"
          }
        })
      ].join(""),
      ses_settled_1: [
        formatSseFrame(1, "turn_start", {
          turnNumber: 1,
          prompt: "Check the screenshot layout and start the preview server",
          attachments: [
            {
              fileName: "wireframe.png",
              mediaType: "image/png",
              dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}`
            },
            {
              fileName: "mobile-spec.md",
              mediaType: "text/markdown"
            }
          ]
        }),
        formatSseFrame(2, "turn_event", {
          turnNumber: 1,
          event: {
            _tag: "ToolCallResult",
            id: "tc_edit_1",
            name: "edit",
            ok: true,
            preview: "Updated retry timeout and jitter",
            content: "Applied patch to apps/psionic-mobile/src/bridge.ts",
            fileDiff: DIFFS_SETTLED[0]
          }
        }),
        formatSseFrame(3, "turn_event", {
          turnNumber: 1,
          event: {
            _tag: "Delta",
            turnId: "ses_settled_1:turn_1",
            text: [
              "## Preview Ready",
              "",
              "All **31 Vitest assertions** passed and the dev server is listening at http://localhost:5173/mobile.",
              "",
              "```ts",
              "export const mobileBridgeConfig = {",
              "  timeoutMs: 12_000,",
              "  retries: 3,",
              "  jitter: true",
              "}",
              "```",
              "",
              "Tap **Preview :5173** below to inspect in an isolated ephemeral sheet."
            ].join("\n")
          }
        }),
        formatSseFrame(4, "turn_end", {
          turnNumber: 1,
          status: "completed"
        })
      ].join(""),
      ses_appr_1: [
        formatSseFrame(1, "turn_start", {
          turnNumber: 1,
          prompt: "Increase bridge retry budget with jitter"
        }),
        formatSseFrame(2, "turn_event", {
          turnNumber: 1,
          event: {
            _tag: "Delta",
            turnId: "ses_appr_1:turn_1",
            text: "Ready to update `apps/psionic-mobile/src/bridge.ts` with `retries: 3` and `jitter: true`."
          }
        })
      ].join(""),
      ses_question_1: [
        formatSseFrame(1, "turn_start", {
          turnNumber: 1,
          prompt: "Plan mobile credential E2E coverage"
        }),
        formatSseFrame(2, "turn_event", {
          turnNumber: 1,
          event: {
            _tag: "Delta",
            turnId: "ses_question_1:turn_1",
            text: "Before generating the device matrix, please choose the primary credential backend."
          }
        })
      ].join("")
    },
    diffs: {
      ses_settled_1: DIFFS_SETTLED,
      ses_appr_1: DIFFS_SETTLED
    },
    ...overrides
  }
}

async function main() {
  await fs.mkdir(outDir, { recursive: true })
  const { server, url } = await startStaticServer(distDir)
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  })

  const report = {
    startedAt: new Date().toISOString(),
    viewport: { width: 390, height: 844, deviceScaleFactor: 2 },
    url,
    states: [],
    consoleErrors: [],
    pageErrors: []
  }

  async function runContext(scenario, fn) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme: "dark"
    })
    const page = await context.newPage()
    const localConsoleErrors = []
    const localPageErrors = []

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text()
        localConsoleErrors.push(text)
        report.consoleErrors.push(text)
      }
    })
    page.on("pageerror", (err) => {
      const text = err.message || String(err)
      localPageErrors.push(text)
      report.pageErrors.push(text)
    })

    // Mock cloud endpoints cleanly so zero external traffic occurs
    await page.route("https://openagents.com/**", async (route) => {
      const reqUrl = route.request().url()
      if (reqUrl.includes("/api/auth/me")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            authenticated: true,
            accountId: "wos_user_chris",
            email: "chris@openagents.com",
            label: "Christopher David",
            credits: { balanceUsdMicros: 24_750_000 }
          })
        })
        return
      }
      if (reqUrl.includes("/api/v1/cloud-mirror/sessions")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, sessions: [] })
        })
        return
      }
      if (reqUrl.includes("/api/v1/cloud-mirror/key-ring")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, keyRing: null })
        })
        return
      }
      if (reqUrl.includes("/api/v1/cloud/sessions") || reqUrl.includes("/api/cloud/sessions")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            sessions: [
              {
                id: "cses_sandbox_1",
                title: "Cloud sandbox: iOS build check",
                status: "idle",
                model: "google/gemini-4-carbon",
                updatedAt: "2026-12-23T14:15:00Z"
              }
            ]
          })
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, sessions: [] })
      })
    })

    const initFn = await createMockBridgeInitScript(scenario)
    await page.addInitScript(initFn, scenario)
    await page.goto(url, { waitUntil: "networkidle" })
    await page.waitForTimeout(250)

    async function capture(name, label) {
      await page.waitForTimeout(180)
      const filePath = path.join(outDir, name)
      await page.screenshot({ path: filePath, fullPage: false })
      const stat = await fs.stat(filePath)
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth
      }))
      const entry = {
        name,
        label,
        path: filePath,
        bytes: stat.size,
        ...metrics,
        consoleErrorCount: localConsoleErrors.length,
        pageErrorCount: localPageErrors.length
      }
      report.states.push(entry)
      console.log(
        `[shot] ${name} (${(stat.size / 1024).toFixed(1)} KB, overflowX=${metrics.overflowX})`
      )
    }

    try {
      await fn(page, capture)
    } finally {
      await context.close()
    }
  }

  try {
    // 01 Unpaired landing & 02 Confirm host modal
    await runContext(
      { hosts: [], cloudVault: null, lanHosts: [], sessions: [], catalog: [] },
      async (page, capture) => {
        await page.getByTestId("pairing-gate").waitFor({ state: "visible", timeout: 5000 })
        await capture("01-unpaired-landing.png", "Locked Arcade unpaired landing")

        await page
          .getByTestId("pair-uri-input")
          .fill("psioniccode://pair?c=742-918&u=http://192.168.1.42:49100&n=Studio%20Mac")
        await page.getByTestId("preview-pair-btn").click()
        await page.getByTestId("pair-confirm-card").waitFor({ state: "visible", timeout: 5000 })
        await capture("02-confirm-host-modal.png", "Confirm host pairing modal")
      }
    )

    // 03 Inbox populated (T3 Sidebar V2 hierarchy: Needs input + Active + Snoozed + Settled)
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("inbox-pane").waitFor({ state: "visible", timeout: 5000 })
      await capture("03-inbox-populated.png", "Populated Inbox with Needs input, Active, Snoozed & Settled hierarchy")
    })

    // 03b Full T3 hierarchy with Error tag, expanded Snoozed + Wake, and paginated Settled
    const hierarchyNowMs = Date.now()
    const extraSettled = Array.from({ length: 11 }, (_, idx) => ({
      id: `ses_hist_${idx + 1}`,
      title: `Settled thread #${idx + 1}`,
      status: "idle",
      model: "google/gemini-4-carbon",
      cwd: idx % 2 === 0 ? "/Users/dev/openagents" : "/Users/dev/re",
      updatedAt: new Date(hierarchyNowMs - (idx + 2) * 45 * 60 * 1_000).toISOString(),
      turns: 2,
      latestSeq: 6,
      pendingApprovals: []
    }))
    const baseHierarchy = buildBaseScenario()
    await runContext(
      buildBaseScenario({
        sessions: [
          ...baseHierarchy.sessions,
          {
            id: "ses_err_1",
            title: "Build failed on arm64 target",
            status: "error",
            model: "google/gemini-4-carbon",
            cwd: "/Users/dev/openagents",
            gitBranch: "fix/coax-arm64",
            updatedAt: new Date(hierarchyNowMs - 2 * 60 * 1_000).toISOString(),
            turns: 2,
            latestSeq: 5,
            pendingApprovals: []
          },
          ...extraSettled
        ]
      }),
      async (page, capture) => {
        await page.getByTestId("inbox-pane").waitFor({ state: "visible", timeout: 5000 })
        // Expand Snoozed shelf so Needs input + Active + expanded Snoozed + Settled are all visible
        await page.getByTestId("inbox-shelf-header-snoozed").click()
        await page.waitForTimeout(180)
        await capture(
          "03b-inbox-hierarchy-shelves.png",
          "Inbox full hierarchy: Needs input (Approval/Question/Error) + Active + expanded Snoozed + paginated Settled"
        )
      }
    )

    // 04 Thread streaming mid-flight (chunk-by-chunk SSE Deltas + running tool)
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("open-live-ses_stream_1").waitFor({ state: "visible", timeout: 5000 })
      await page.getByTestId("open-live-ses_stream_1").click()
      await page.getByTestId("thread-pane").waitFor({ state: "visible", timeout: 5000 })
      await page.waitForTimeout(250)

      // Stream chunks one by one via __psionicMobileSseFrame, ending mid-code-fence
      const chunks = [
        "## Live Streaming Audit\n\n",
        "Running **mobile WebUI** verification across all 12 states.\n\n",
        "```ts\nexport function streamFrame(seq: number) {\n  return { ok: true, seq"
      ]
      for (let i = 0; i < chunks.length; i += 1) {
        const seq = 3 + i
        await page.evaluate(
          ({ seqNum, chunk }) => {
            window.__E2E_PUSH_SSE__({
              streamId: [...window.__E2E_STATE__.openStreams.keys()][0] || "sse_stream",
              hostId: "srv_studio_1",
              kind: "event",
              eventType: "turn_event",
              lastEventId: String(seqNum),
              data: JSON.stringify({
                seq: seqNum,
                type: "turn_event",
                turnNumber: 1,
                event: {
                  _tag: "Delta",
                  turnId: "ses_stream_1:turn_1",
                  text: chunk
                }
              })
            })
          },
          { seqNum: seq, chunk: chunks[i] }
        )
        await page.waitForTimeout(90)
      }
      await capture(
        "04-thread-streaming-mid.png",
        "Mid-stream Markdown (unclosed fence mended) + tool running indicator"
      )
    })

    // 05 Settled Markdown + code block + attachments + preview trigger bar
    // 08 DiffView drawer open
    // 10 Thread Controls drawer
    // 11 Composer autocomplete
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("open-live-ses_settled_1").waitFor({ state: "visible", timeout: 5000 })
      await page.getByTestId("open-live-ses_settled_1").click()
      await page.getByTestId("thread-pane").waitFor({ state: "visible", timeout: 5000 })
      await page.waitForTimeout(250)
      await capture(
        "05-thread-settled-markdown-code.png",
        "Settled Markdown, code block, attachment badges, localhost preview trigger bar"
      )

      // 08 Diff drawer
      await page.getByTestId("thread-diff-chip").click()
      await page.getByTestId("diff-drawer").waitFor({ state: "visible", timeout: 5000 })
      await capture("08-thread-diff-drawer.png", "DiffView drawer open in unified mobile layout")
      await page.getByTestId("oa-drawer-close-btn").click()
      await page.waitForTimeout(180)

      // 10 Thread controls drawer
      await page.getByTestId("thread-controls-btn").click()
      await page.getByTestId("thread-controls-drawer").waitFor({ state: "visible", timeout: 5000 })
      await capture("10-thread-controls-drawer.png", "Model / Effort / Permission controls drawer")
      await page.getByTestId("oa-drawer-close-btn").click()
      await page.waitForTimeout(180)

      // 11 Composer autocomplete (/ or @file)
      const composer = page.getByTestId("composer-input")
      await composer.click()
      await composer.fill("/")
      await page.waitForTimeout(200)
      const ac = page.getByTestId("composer-autocomplete")
      if (!(await ac.isVisible().catch(() => false))) {
        await composer.fill("@App")
        await page.waitForTimeout(250)
      }
      await capture("11-composer-autocomplete.png", "Composer fuzzy autocomplete popover")
    })

    // 06 Approval card (allow-once / allow-session / deny)
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("open-attn-ses_appr_1").waitFor({ state: "visible", timeout: 5000 })
      await page.getByTestId("open-attn-ses_appr_1").click()
      await page.getByTestId("approval-card-appr_perm_1").waitFor({ state: "visible", timeout: 5000 })
      await capture("06-thread-approval-card.png", "Permission approval card (allow / allow-session / deny)")
    })

    // 07 Question card (ask_user_question form)
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("open-attn-ses_question_1").waitFor({ state: "visible", timeout: 5000 })
      await page.getByTestId("open-attn-ses_question_1").click()
      await page.getByTestId("approval-card-appr_q_1").waitFor({ state: "visible", timeout: 5000 })
      await capture("07-thread-question-card.png", "ask_user_question interactive form card")
    })

    // 09 New thread drawer (workspace/worktree picker)
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("new-thread-btn").waitFor({ state: "visible", timeout: 5000 })
      await page.getByTestId("new-thread-btn").click()
      await page.getByTestId("new-thread-drawer").waitFor({ state: "visible", timeout: 5000 })
      await page.waitForTimeout(200)
      await capture("09-new-thread-drawer.png", "New Thread workspace & worktree picker drawer")
    })

    // 12 Hosts tab (paired host inspector, doctor report, cloud account section)
    await runContext(buildBaseScenario(), async (page, capture) => {
      await page.getByTestId("mobile-nav").waitFor({ state: "visible", timeout: 5000 })
      await page.getByTestId("mobile-nav").getByText("Hosts").click()
      await page.getByTestId("hosts-pane").waitFor({ state: "visible", timeout: 5000 })
      const diagBtn = page.getByTestId("diagnose-host-btn")
      if (await diagBtn.count()) {
        await diagBtn.click()
        await page.waitForTimeout(250)
      }
      await capture("12-hosts-tab.png", "Hosts tab with paired host inspector, doctor report & cloud account")
    })
  } finally {
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
  }

  report.finishedAt = new Date().toISOString()
  report.totalScreenshots = report.states.length
  report.overflowCount = report.states.filter((s) => s.overflowX).length
  await fs.writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8")
  console.log(
    `Done: ${report.totalScreenshots} screenshots, overflowX=${report.overflowCount}, consoleErrors=${report.consoleErrors.length}, pageErrors=${report.pageErrors.length}`
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
