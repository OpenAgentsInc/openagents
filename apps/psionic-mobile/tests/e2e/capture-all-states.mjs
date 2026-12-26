#!/usr/bin/env node
/**
 * Programmatic Post-Coalesce WebUI E2E & Screenshot Harness for Psionic Mobile (Issue #15058).
 *
 * Re-baselined onto `0.7.0` (`42e3350637`..`c26d1c94f4`, `composerBar.ts` retired, `#15080`
 * `ui-mode-v2` coercion `loadPersistedUiMode() === "zeratul"`, `allow-all` / `bypassPermissions`
 * default):
 *   1. Default Zeratul Mode (`/` -> `data-ui-mode="zeratul"`, even when `init.uiMode === "full"`):
 *      - Zeratul Pair landing (`psi pair` copy, Scan QR, Paste link, `_psionic._tcp` LAN discovery)
 *      - Zeratul Confirm host card
 *      - Zeratul Live Chat SSE `Delta` streaming (`mendStreamingMarkdown` mid-fence + settled)
 *      - Zeratul Menu drawer (recent chats, host status, OTA) & Voice settings sheet
 *   2. Lazy Full Mode (`/?preset=<id>` -> `data-ui-mode="full"` across all `screenAtlas.ts` states):
 *      - Pairing (`pair-default`, `pair-lan`, `pair-confirm`, `pair-error`)
 *      - Inbox (`inbox-empty`, `inbox-populated`, `inbox-shelves-search`, `inbox-new-thread`)
 *      - Thread & Approvals (`thread-streaming` + `/` & `@file` autocomplete, `thread-tool-batch`,
 *        `thread-permission`, `thread-question`, `thread-plan`, `thread-cloud-mirror`)
 *      - Sheets & Drawers (`sheet-external-cli`, `sheet-diff-drawer`, `diff-review-inline`,
 *        `sheet-thread-controls` [Config `Allow all`, Files, Git, PTY], `sheet-attach`,
 *        `sheet-terminal-vt`, `sheet-git-writeback`, `sheet-subagents`)
 *      - Hosts & Diagnostics (`hosts-doctor`, `hosts-health-panel`)
 *      - On-Device Zealot Gym (`zealot-gym-control`, `zealot-gym-playground`, `zealot-gym-redact`,
 *        `zealot-gym-bench`)
 *
 * Verifies `0` console errors, `0` page errors, `0` horizontal overflow at `390x844 @2x`, and
 * writes screenshots + SHA-256 digests + `report.json` strictly to `/tmp/psionic-mobile-e2e-shots/states/`.
 */
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fsSync from "node:fs"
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

function loadPlaywrightChromium() {
  try {
    return require("playwright-core").chromium
  } catch {
    const pnpmDir = path.join(repoRoot, "node_modules", ".pnpm")
    const entry = fsSync
      .readdirSync(pnpmDir)
      .find((name) => name.startsWith("playwright-core@"))
    if (!entry) {
      throw new Error(`Unable to locate playwright-core under ${pnpmDir}`)
    }
    return require(path.join(pnpmDir, entry, "node_modules", "playwright-core", "index.js")).chromium
  }
}

function ensureBuiltDist() {
  if (fsSync.existsSync(path.join(distDir, "index.html"))) return
  const res = spawnSync("pnpm", ["--dir", appRoot, "build"], {
    cwd: repoRoot,
    stdio: "inherit",
    timeout: 120_000
  })
  if (res.status !== 0) {
    throw new Error(`pnpm --dir apps/psionic-mobile build failed with status ${res.status}`)
  }
}

const chromium = loadPlaywrightChromium()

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

async function createMockBridgeInitScript() {
  return (cfg) => {
    const scenarioHosts = cfg.hosts || []
    const scenarioCloudVault = cfg.cloudVault || null
    const scenarioLanHosts = cfg.lanHosts || []
    const scenarioSessions = cfg.sessions || []
    const scenarioCatalog = cfg.catalog || []
    const scenarioSessionDetails = cfg.sessionDetails || {}
    const scenarioLogs = cfg.logs || {}
    const scenarioDiffs = cfg.diffs || {}
    const scenarioWorkspaces = cfg.workspaces || []
    const scenarioFiles = cfg.files || []
    const scenarioGit = cfg.git || {
      isRepo: true,
      branch: "feat/mobile-e2e",
      ahead: 1,
      behind: 0,
      entries: []
    }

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
          if (ci === prev + 1) score += 12
          if (ci === 0) score += 20
          if (ci === baseStart) score += 28
          prev = ci
          qi += 1
        }
      }
      if (qi < qLow.length) return -1
      return Math.max(1, score - (candidate.length - query.length))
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
      appVersion: "0.7.0",
      buildNumber: "26",
      delivery: "embedded",
      initialSeq: 1,
      // Explicitly pass legacy "full" to verify #15080 ui-mode-v2 coercion to "zeratul" on `/`!
      uiMode: "full"
    }

    window.__E2E_STATE__ = state
    window.__E2E_PUSH_SSE__ = (frame) => {
      if (typeof window.__psionicMobileSseFrame === "function") {
        window.__psionicMobileSseFrame(frame)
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
        if (urlObj.searchParams.get("follow") === "true") {
          return { status: 200, body: ": heartbeat\n\n" }
        }
        return { status: 200, body: scenarioLogs[sid] || ": empty\n\n" }
      }
      const diffMatch = /^\/api\/session\/([^/]+)\/diff$/.exec(pathname)
      if (diffMatch && method === "GET") {
        const sid = decodeURIComponent(diffMatch[1])
        const diffs = scenarioDiffs[sid] || []
        return {
          status: 200,
          body: JSON.stringify({ sessionID: sid, branch: "feat/mobile-e2e", diffs })
        }
      }
      const fsListMatch = /^\/api\/session\/([^/]+)\/fs\/list$/.exec(pathname)
      if (fsListMatch && method === "GET") {
        return {
          status: 200,
          body: JSON.stringify({ sessionID: decodeURIComponent(fsListMatch[1]), path: "", entries: scenarioFiles })
        }
      }
      const fsSearchMatch = /^\/api\/session\/([^/]+)\/fs\/search$/.exec(pathname)
      if (fsSearchMatch && method === "GET") {
        return {
          status: 200,
          body: JSON.stringify({
            sessionID: decodeURIComponent(fsSearchMatch[1]),
            files: scenarioFiles.map((f) => f.path)
          })
        }
      }
      const gitMatch = /^\/api\/session\/([^/]+)\/git\/status$/.exec(pathname)
      if (gitMatch && method === "GET") {
        return { status: 200, body: JSON.stringify(scenarioGit) }
      }
      const configMatch = /^\/api\/session\/([^/]+)\/config$/.exec(pathname)
      if (configMatch && method === "POST") {
        const sid = decodeURIComponent(configMatch[1])
        const patch = params.body ? JSON.parse(params.body) : {}
        return {
          status: 200,
          body: JSON.stringify({
            id: sid,
            model: patch.model || "psionic/zeratul",
            reasoningEffort: patch.reasoningEffort || "medium",
            permissionMode: patch.permissionMode || "bypassPermissions"
          })
        }
      }
      return { status: 200, body: "{}" }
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
              case "hosts.list":
              case "hosts.race":
                reply(id, true, { hosts: state.hosts })
                break
              case "hosts.discoverLan":
                reply(id, true, { discoveredHosts: scenarioLanHosts })
                break
              case "hosts.previewPair":
                reply(id, true, {
                  preview: {
                    rawInput: params.rawInput || "",
                    authority: "studio-mac.local:49100",
                    sanitizedName: "Studio Mac (Office)",
                    code: "742-918",
                    confirmationCode: "K7M-4QP",
                    candidateUrls: [
                      { kind: "lan", url: "http://192.168.1.42:49100" },
                      { kind: "tailscale", url: "https://studio-mac.tailnet.ts.net" }
                    ],
                    redeemUrl: "http://192.168.1.42:49100",
                    hostPublicKeySpki: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMockPinKey"
                  }
                })
                break
              case "hosts.redeemPair": {
                const newHost = {
                  hostId: "srv_studio_1",
                  displayName: "Studio Mac",
                  authority: "studio-mac.local:49100",
                  platform: "darwin-arm64",
                  version: "0.7.0",
                  deviceId: "dev_iphone_16",
                  expiresAt: "2028-01-01T00:00:00Z",
                  candidateUrls: [{ kind: "lan", url: "http://192.168.1.42:49100" }],
                  activeUrl: "http://192.168.1.42:49100",
                  activeRouteKind: "lan",
                  rttMs: 3,
                  reachability: "connected",
                  lastSeenAt: "2026-12-25T12:00:00Z"
                }
                state.hosts = [newHost]
                reply(id, true, { host: newHost })
                break
              }
              case "auth.cloudVault":
                reply(id, true, { ok: true, cloudVault: state.cloudVault })
                break
              case "share.drainPending":
                reply(id, true, { shares: [] })
                break
              case "media.pickAttachments":
                reply(id, true, { attachments: [] })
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
              case "transport.request":
                reply(id, true, handleTransportRequest(params))
                break
              case "transport.openSse": {
                const streamId = params.streamId || `sse_${state.openStreams.size + 1}`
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
                    activeGeneration: 1,
                    stagedGeneration: 0,
                    stagedStrikes: 0,
                    quarantinedGenerations: [],
                    runtimeFingerprint: "9979ec63810c".padEnd(64, "0")
                  }
                })
                break
              case "voice.getStatus":
                reply(id, true, { ok: true })
                break
              default:
                reply(id, true, { ok: true })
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

const PAIRED_HOST = {
  hostId: "srv_studio_1",
  displayName: "Studio Mac",
  authority: "studio-mac.local:49100",
  platform: "darwin-arm64",
  version: "0.7.0",
  deviceId: "dev_iphone_16",
  expiresAt: "2028-01-01T00:00:00Z",
  candidateUrls: [
    { kind: "lan", url: "http://192.168.1.42:49100" },
    { kind: "tailscale", url: "https://studio-mac.tailnet.ts.net" }
  ],
  activeUrl: "http://192.168.1.42:49100",
  activeRouteKind: "lan",
  rttMs: 3,
  reachability: "connected",
  lastSeenAt: "2026-12-25T12:00:00Z"
}

const LAN_HOSTS = [
  {
    serverId: "srv_macbook_lan",
    hostName: "MacBook Pro (Desk)",
    version: "0.7.0",
    host: "192.168.1.88",
    port: 49100,
    url: "http://192.168.1.88:49100"
  }
]

const FILES = [
  { name: "App.ts", path: "apps/psionic-mobile/src/App.ts", kind: "file", size: 229575 },
  { name: "zeratulMode.ts", path: "apps/psionic-mobile/src/zeratulMode.ts", kind: "file", size: 34210 },
  { name: "workspaceControls.ts", path: "apps/psionic-mobile/src/workspaceControls.ts", kind: "file", size: 33186 }
]

function buildZeratulLiveScenario() {
  return {
    hosts: [PAIRED_HOST],
    lanHosts: LAN_HOSTS,
    files: FILES,
    sessions: [
      {
        id: "ses_zeratul_1",
        title: "Zeratul Coalesce audit",
        status: "running",
        model: "psionic/zeratul",
        cwd: "/Users/dev/openagents",
        gitBranch: "main",
        updatedAt: "Just now",
        updatedAtMs: 1_766_700_000_000,
        turns: 1,
        latestSeq: 2,
        pendingApprovals: []
      }
    ],
    sessionDetails: {
      ses_zeratul_1: {
        id: "ses_zeratul_1",
        title: "Zeratul Coalesce audit",
        status: "running",
        model: "psionic/zeratul",
        reasoningEffort: "medium",
        permissionMode: "bypassPermissions",
        availableModels: ["psionic/zeratul", "google/gemini-4-carbon"],
        pendingApprovals: []
      }
    },
    logs: {
      ses_zeratul_1: [
        formatSseFrame(1, "turn_start", {
          turnNumber: 1,
          prompt: "Verify Coalesce Zeratul Mode streaming & allow-all default"
        }),
        formatSseFrame(2, "turn_event", {
          turnNumber: 1,
          event: {
            _tag: "ToolCallStart",
            id: "tc_z_1",
            name: "Read",
            preview: "apps/psionic-mobile/src/zeratulMode.ts"
          }
        })
      ].join("")
    }
  }
}

const FULL_MODE_PRESET_STATES = [
  { id: "pair-default", file: "06-full-pair-default.png", label: "Full Mode unpaired Arcade landing (psi pair, Scan QR, Paste link)" },
  { id: "pair-lan", file: "07-full-pair-lan-mdns.png", label: "Full Mode _psionic._tcp LAN discovery row + code form" },
  { id: "pair-confirm", file: "08-full-pair-confirm.png", label: "Full Mode Confirm host pairing card" },
  { id: "pair-error", file: "09-full-pair-error.png", label: "Full Mode pairing error recovery banner" },
  { id: "inbox-empty", file: "10-full-inbox-empty.png", label: "Full Mode freshly paired empty Inbox" },
  { id: "inbox-populated", file: "11-full-inbox-populated.png", label: "Full Mode hybrid Inbox (Needs input + Active + Settled + Cloud mirror + external CLI)" },
  { id: "inbox-shelves-search", file: "12-full-inbox-shelves-search.png", label: "Full Mode Inbox search + undo triage + host pressure pill" },
  { id: "inbox-new-thread", file: "13-full-new-thread-drawer.png", label: "Full Mode New Thread workspace & worktree picker drawer" },
  { id: "thread-streaming", file: "14-full-thread-streaming.png", label: "Full Mode Thread streaming Markdown + code block + localhost preview bar + attachments" },
  { id: "thread-tool-batch", file: "15-full-thread-tool-batch.png", label: "Full Mode Thread grouped tool batch + context compaction card" },
  { id: "thread-permission", file: "16-full-thread-approval-permission.png", label: "Full Mode Bash permission approval card (Allow / Allow session / Deny)" },
  { id: "thread-question", file: "17-full-thread-approval-question.png", label: "Full Mode ask_question structured options card" },
  { id: "thread-plan", file: "18-full-thread-approval-plan.png", label: "Full Mode ExitPlanMode plan approval card" },
  { id: "thread-cloud-mirror", file: "19-full-thread-continue-in-cloud.png", label: "Full Mode sleeping host OA3E mirror + Continue in Cloud banner" },
  { id: "sheet-external-cli", file: "20-full-external-harness-banner.png", label: "Full Mode external CLI harness tail + Resume / Fork handoff banner" },
  { id: "sheet-diff-drawer", file: "21-full-diffview-drawer.png", label: "Full Mode unified DiffView drawer" },
  { id: "diff-review-inline", file: "22-full-diffview-inline-review.png", label: "Full Mode DiffView inline tap-to-comment review" },
  { id: "sheet-thread-controls", file: "23-full-thread-controls-files.png", label: "Full Mode Thread Controls drawer (Confined File Browser)" },
  { id: "sheet-attach", file: "24-full-attachment-source-sheet.png", label: "Full Mode attachment source sheet (Photos / Camera / Files)" },
  { id: "sheet-terminal-vt", file: "25-full-terminal-vt-sheet.png", label: "Full Mode PTY VT terminal sheet + hardware keybar" },
  { id: "sheet-git-writeback", file: "26-full-git-writeback-sheet.png", label: "Full Mode Git status / commit / push / PR writeback panel" },
  { id: "sheet-subagents", file: "27-full-subagents-drawer.png", label: "Full Mode live Subagents inspector drawer" },
  { id: "hosts-doctor", file: "28-full-hosts-doctor-cloud.png", label: "Full Mode Hosts tab + ConnectionDoctor route probes + USD Cloud account" },
  { id: "hosts-health-panel", file: "29-full-hosts-health-quotas.png", label: "Full Mode Host Health memory/swap pressure + quotas + scheduled tasks" },
  { id: "zealot-gym-control", file: "30-zealot-gym-control.png", label: "On-device Zealot Gym Control (SHA-256 + clean mmap + RSS leak drill)" },
  { id: "zealot-gym-playground", file: "31-zealot-gym-playground.png", label: "On-device Zealot Gym Playground (Layer-1 dominance + 5K stride + shuffle)" },
  { id: "zealot-gym-redact", file: "32-zealot-gym-redact.png", label: "On-device Zealot Gym Redact (7-tag BIO inline scrub)" },
  { id: "zealot-gym-bench", file: "33-zealot-gym-bench.png", label: "On-device Zealot Gym Bench (Metal vs NEON sweep + Rung -1)" }
]

async function main() {
  ensureBuiltDist()
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(outDir, { recursive: true })
  const { server, url } = await startStaticServer(distDir)
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  })

  const report = {
    schema: "oa.psionic.mobile.e2e-states.v2",
    appVersion: "0.7.0",
    startedAt: new Date().toISOString(),
    viewport: { width: 390, height: 844, deviceScaleFactor: 2 },
    url,
    uiModeV2CoercionVerified: false,
    defaultAllowAllVerified: false,
    states: [],
    consoleErrors: [],
    pageErrors: []
  }

  async function runContext(scenario, targetPath, fn) {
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
        report.consoleErrors.push(`${targetPath}: ${text}`)
      }
    })
    page.on("pageerror", (err) => {
      const text = err.message || String(err)
      localPageErrors.push(text)
      report.pageErrors.push(`${targetPath}: ${text}`)
    })

    await page.route("https://openagents.com/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, sessions: [] })
      })
    })

    const initFn = await createMockBridgeInitScript()
    await page.addInitScript(initFn, scenario)
    await page.goto(`${url}${targetPath}`, { waitUntil: "networkidle" })
    await page.getByTestId("psionic-mobile-root").waitFor({ state: "visible", timeout: 5000 })

    async function capture(name, label) {
      await page.waitForTimeout(120)
      const filePath = path.join(outDir, name)
      const pngBuf = await page.screenshot({ path: filePath, fullPage: false })
      const sha256 = crypto.createHash("sha256").update(pngBuf).digest("hex")
      const metrics = await page.evaluate(() => {
        const root = document.querySelector('[data-testid="psionic-mobile-root"]')
        const cloudCard = document.querySelector('[data-testid="pm-cloud-account-card"]')
        const cloudText = (cloudCard?.textContent || "").toLowerCase()
        return {
          uiMode: root?.getAttribute("data-ui-mode") || "",
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          scrollHeight: document.documentElement.scrollHeight,
          clientHeight: document.documentElement.clientHeight,
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          hasForbiddenCryptoCopy: /\b(sats|satoshis|bitcoin|lightning|wallet)\b/i.test(cloudText)
        }
      })
      const entry = {
        name,
        label,
        path: filePath,
        bytes: pngBuf.byteLength,
        sha256,
        ...metrics,
        consoleErrorCount: localConsoleErrors.length,
        pageErrorCount: localPageErrors.length
      }
      report.states.push(entry)
      console.log(
        `[shot] ${name} (${(pngBuf.byteLength / 1024).toFixed(1)} KB, uiMode=${metrics.uiMode}, overflowX=${metrics.overflowX}, sha256=${sha256.slice(0, 12)})`
      )
      return entry
    }

    try {
      await fn(page, capture)
    } finally {
      await context.close()
    }
  }

  try {
    // Part A: Post-Coalesce Default Zeratul Mode (`/`, verifying #15080 ui-mode-v2 coercion!)
    await runContext(
      { hosts: [], lanHosts: LAN_HOSTS, sessions: [] },
      "/",
      async (page, capture) => {
        await page.getByTestId("pairing-gate").waitFor({ state: "visible", timeout: 5000 })
        const s1 = await capture(
          "01-zeratul-pair-landing.png",
          "Default Zeratul Mode unpaired Pair landing (#15080 ui-mode-v2 coerced)"
        )
        if (s1.uiMode === "zeratul") {
          report.uiModeV2CoercionVerified = true
        }

        await page
          .getByTestId("pair-uri-input")
          .fill("psioniccode://pair?c=742-918&u=http://192.168.1.42:49100&n=Studio%20Mac")
        await page.getByTestId("preview-pair-btn").click()
        await page.getByTestId("pair-confirm-card").waitFor({ state: "visible", timeout: 5000 })
        await capture("02-zeratul-confirm-host.png", "Default Zeratul Mode Confirm host card")
      }
    )

    await runContext(buildZeratulLiveScenario(), "/", async (page, capture) => {
      await page.getByTestId("thread-pane").waitFor({ state: "visible", timeout: 5000 })
      const chunks = [
        "## Coalesce Zeratul Stream\n\n",
        "Streaming **live System-1/2 tokens** with `allow-all` (`bypassPermissions`) default.\n\n",
        "```ts\nexport function verifyCoalesce(seq: number) {\n  return { ok: true, seq"
      ]
      for (let i = 0; i < chunks.length; i += 1) {
        const seqNum = 3 + i
        await page.evaluate(
          ({ s, chunk }) => {
            const streamId = [...window.__E2E_STATE__.openStreams.keys()][0] || "sse_1"
            window.__E2E_PUSH_SSE__({
              streamId,
              hostId: "srv_studio_1",
              kind: "event",
              eventType: "turn_event",
              lastEventId: String(s),
              data: JSON.stringify({
                seq: s,
                type: "turn_event",
                turnNumber: 1,
                event: { _tag: "Delta", turnId: "ses_zeratul_1:turn_1", text: chunk }
              })
            })
          },
          { s: seqNum, chunk: chunks[i] }
        )
        await page.waitForTimeout(80)
      }
      await capture(
        "03-zeratul-chat-streaming-mid.png",
        "Zeratul Mode live SSE streaming mid-fence (mendStreamingMarkdown active)"
      )

      await page.getByTestId("zeratul-menu-btn").click()
      await page.getByTestId("zeratul-menu-drawer").waitFor({ state: "visible", timeout: 5000 })
      await capture(
        "04-zeratul-menu-drawer.png",
        "Zeratul Mode Menu drawer (recent chats, Studio Mac status, PMU1 OTA)"
      )

      await page.getByTestId("zeratul-menu-voice").click()
      await page.getByTestId("zeratul-voice-sheet").waitFor({ state: "visible", timeout: 5000 })
      await capture(
        "05-zeratul-voice-sheet.png",
        "Zeratul Mode Voice dictation settings sheet"
      )
    })

    // Part B: Full Mode Hybrid Workbench (`/?preset=<id>` across all 28 screenAtlas presets + interactive checks)
    for (const preset of FULL_MODE_PRESET_STATES) {
      await runContext(
        { hosts: [PAIRED_HOST], lanHosts: LAN_HOSTS, files: FILES },
        `/?preset=${encodeURIComponent(preset.id)}`,
        async (page, capture) => {
          await capture(preset.file, preset.label)

          if (preset.id === "thread-streaming") {
            const composer = page.getByTestId("composer-input")
            await composer.click()
            await composer.fill("/")
            await page.waitForTimeout(160)
            await capture(
              "14b-full-composer-autocomplete.png",
              "Full Mode Composer `/` & `@file` fuzzy autocomplete popover"
            )
          }

          if (preset.id === "sheet-thread-controls") {
            await page.getByTestId("thread-panel-tab-config").click()
            await page.waitForTimeout(120)
            const activePermOk = await page.evaluate(() => {
              const sw = document.querySelector('[data-testid="thread-permission-switcher"]')
              const active = sw?.querySelector(
                '[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"], [data-selected="true"]'
              )
              const txt = (active?.textContent || "").trim().toLowerCase()
              return txt === "full" || txt === "allow all"
            })
            if (activePermOk) {
              report.defaultAllowAllVerified = true
            }
            await capture(
              "23b-full-thread-controls-config.png",
              "Full Mode Thread Controls Config panel (Allow all / Full default, Model, Effort)"
            )
          }
        }
      )
    }
    // Part C: Interactive Full Mode (`/?__e2e_full_mode=1`) live-bridge Inbox -> Thread SSE streaming
    await runContext(
      buildZeratulLiveScenario(),
      "/?__e2e_full_mode=1",
      async (page, capture) => {
        await page.getByTestId("inbox-pane").waitFor({ state: "visible", timeout: 5000 })
        await capture(
          "34-full-interactive-live-inbox.png",
          "Interactive Full Mode (`/?__e2e_full_mode=1`) live-bridge Inbox"
        )
        await page.getByTestId("open-live-ses_zeratul_1").click()
        await page.getByTestId("thread-pane").waitFor({ state: "visible", timeout: 5000 })
        await page.evaluate(() => {
          const streamId = [...window.__E2E_STATE__.openStreams.keys()][0] || "sse_full_1"
          window.__E2E_PUSH_SSE__({
            streamId,
            hostId: "srv_studio_1",
            kind: "event",
            eventType: "turn_event",
            lastEventId: "3",
            data: JSON.stringify({
              seq: 3,
              type: "turn_event",
              turnNumber: 1,
              event: {
                _tag: "Delta",
                turnId: "ses_zeratul_1:turn_1",
                text: "Interactive **Full Mode** live SSE stream verified (`allow-all` default)."
              }
            })
          })
        })
        await page.waitForTimeout(100)
        await capture(
          "35-full-interactive-live-thread-stream.png",
          "Interactive Full Mode (`/?__e2e_full_mode=1`) live SSE streaming Thread"
        )
      }
    )
  } finally {
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
  }

  report.finishedAt = new Date().toISOString()
  report.totalScreenshots = report.states.length
  report.overflowCount = report.states.filter((s) => s.overflowX).length
  report.cryptoLeakCount = report.states.filter((s) => s.hasForbiddenCryptoCopy).length
  report.overallPassed =
    report.uiModeV2CoercionVerified &&
    report.defaultAllowAllVerified &&
    report.overflowCount === 0 &&
    report.cryptoLeakCount === 0 &&
    report.consoleErrors.length === 0 &&
    report.pageErrors.length === 0

  await fs.writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8")
  console.log(
    `Done: ${report.totalScreenshots} screenshots, uiModeV2Coerced=${report.uiModeV2CoercionVerified}, allowAllDefault=${report.defaultAllowAllVerified}, overflowX=${report.overflowCount}, cryptoLeaks=${report.cryptoLeakCount}, consoleErrors=${report.consoleErrors.length}, pageErrors=${report.pageErrors.length}`
  )
  if (!report.overallPassed) {
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
