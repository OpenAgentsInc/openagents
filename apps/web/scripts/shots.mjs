#!/usr/bin/env node
/**
 * Headless Logged-In Screenshot Harness (`pnpm --dir apps/web shots`).
 *
 * Starts the local web dev server on a free port with deterministic invented
 * fixture data (`OA_DEV_SEED_FIXTURE=1`), logs in as the seeded Nostr test
 * user via real BIP-340 Schnorr NIP-98 (`POST /api/auth/nostr/nip98`), drives
 * headless Chrome over CDP (`--headless=new`), captures every main desktop
 * screen at 1440x900 plus 390px phone passes of home and chat, and renders a
 * single `contact-sheet.png` for visual review.
 *
 * Exits non-zero if any screen fails to load, renders an error boundary,
 * triggers a 5xx response, or logs a console/page error.
 */
import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  DEV_SEED_LONG_THREAD_ID,
  DEV_SEED_PROJECT_ID,
  signDevSeedNip98Event
} from "../../../packages/shared/src/dev-seed-fixture.ts"
import {
  encryptSharedSessionSnapshot,
  SHARED_SESSION_ENCRYPTION_ALGO
} from "../../../packages/shared/src/session-shares.ts"
import {
  findFreePort,
  killProcessByPid,
  launchHeadlessChrome
} from "./lib/cdp.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_DIR = path.resolve(__dirname, "..")
const REPO_ROOT = path.resolve(WEB_DIR, "../..")
const SHOTS_ROOT = path.join(WEB_DIR, ".shots")

const HARD_DEADLINE_MS = 170_000 // < 3 minutes budget

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const parseArgs = (argv) => {
  const opts = {
    outDir: "",
    chromeBin: "",
    keepServerLog: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--out-dir" && argv[i + 1]) opts.outDir = path.resolve(argv[++i])
    else if (arg === "--chrome" && argv[i + 1]) opts.chromeBin = argv[++i]
    else if (arg === "--keep-log") opts.keepServerLog = true
  }
  return opts
}

const createSeededGitWorkspace = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-shots-workspace-"))
  await fs.mkdir(path.join(dir, "src"), { recursive: true })
  await fs.mkdir(path.join(dir, "tests"), { recursive: true })

  await fs.writeFile(
    path.join(dir, "src/tokens.ts"),
    [
      "export interface SessionTokenPayload {",
      "  readonly keyEpoch: number",
      "  readonly sessionId: string",
      "  readonly issuedAtSeconds: number",
      "}",
      "",
      "export const parseEpochPrefix = (token: string): number => {",
      "  const [prefix] = token.split('.', 1)",
      "  const parsed = Number.parseInt(prefix ?? '', 16)",
      "  return Number.isFinite(parsed) ? parsed : 1",
      "}",
      ""
    ].join("\n")
  )
  await fs.writeFile(
    path.join(dir, "src/session.ts"),
    [
      "import { parseEpochPrefix } from './tokens.ts'",
      "",
      "export const selectVerificationKey = (",
      "  token: string,",
      "  keysByEpoch: ReadonlyMap<number, Uint8Array>",
      "): Uint8Array | undefined => keysByEpoch.get(parseEpochPrefix(token))",
      ""
    ].join("\n")
  )
  await fs.writeFile(
    path.join(dir, "tests/session.test.ts"),
    [
      "import { describe, expect, it } from 'vitest'",
      "import { parseEpochPrefix } from '../src/tokens.ts'",
      "",
      "describe('parseEpochPrefix', () => {",
      "  it('parses hex key epoch prefix', () => {",
      "    expect(parseEpochPrefix('02.payload')).toBe(2)",
      "  })",
      "})",
      ""
    ].join("\n")
  )

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Northstar",
    GIT_AUTHOR_EMAIL: "noreply",
    GIT_COMMITTER_NAME: "Northstar",
    GIT_COMMITTER_EMAIL: "noreply"
  }
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, env: gitEnv, stdio: "ignore" })
  execFileSync("git", ["add", "."], { cwd: dir, env: gitEnv, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "Initial Harbor session verifier"], {
    cwd: dir,
    env: gitEnv,
    stdio: "ignore"
  })

  // Leave a clean working-tree diff so ViewDock -> Changes shows a realistic diff.
  await fs.writeFile(
    path.join(dir, "src/tokens.ts"),
    [
      "export const OVERLAP_WINDOW_SECONDS = 24 * 60 * 60",
      "",
      "export interface SessionTokenPayload {",
      "  readonly keyEpoch: number",
      "  readonly sessionId: string",
      "  readonly issuedAtSeconds: number",
      "}",
      "",
      "export const parseEpochPrefix = (token: string): number => {",
      "  const [prefix] = token.split('.', 1)",
      "  if (!prefix || prefix.length !== 2) return 1",
      "  const parsed = Number.parseInt(prefix, 16)",
      "  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1",
      "}",
      ""
    ].join("\n")
  )

  return dir
}

const startSeededDevServer = async ({ workspaceDir }) => {
  const port = await findFreePort()
  const vpBin = path.join(REPO_ROOT, "node_modules/.bin/vp")
  const sessionSecret = crypto.randomBytes(32).toString("hex")
  const serverLogs = []

  const env = {
    ...process.env,
    NODE_ENV: "development",
    OA_AUTH_MODE: "required",
    OA_DEV_SEED_FIXTURE: "1",
    OA_SESSION_SECRET: sessionSecret,
    OA_SPIKE_CWD: workspaceDir,
    OA_LEGACY_OA_WORKER: "1",
    OA_WORKER_BIN: "/nonexistent/oa-worker",
    CONVEX_URL: "",
    OA_CONVEX_URL: "",
    VITE_CONVEX_URL: "",
    WORKOS_API_KEY: "",
    OA_WORKOS_API_KEY: "",
    WORKOS_CLIENT_ID: "",
    OA_WORKOS_CLIENT_ID: "",
    VITE_OA_BUILD_COMMIT: "",
    BROWSER: "none",
    SSH_CONNECTION: "1"
  }

  const proc = spawn(
    vpBin,
    ["dev", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    {
      cwd: WEB_DIR,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    }
  )

  const recordChunk = (chunk) => {
    serverLogs.push(String(chunk))
    if (serverLogs.length > 120) serverLogs.shift()
  }
  proc.stdout.on("data", recordChunk)
  proc.stderr.on("data", recordChunk)

  const origin = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 45_000
  let ready = false
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(
        `Dev server exited early (code ${proc.exitCode}):\n${serverLogs.join("")}`
      )
    }
    try {
      const res = await fetch(`${origin}/api/health`)
      if (res.ok) {
        ready = true
        break
      }
    } catch {
      // wait for server bind
    }
    await sleep(300)
  }
  if (!ready) {
    await killProcessByPid(proc)
    throw new Error(`Timed out waiting for dev server at ${origin}:\n${serverLogs.join("")}`)
  }

  return {
    origin,
    port,
    pid: proc.pid,
    logs: serverLogs,
    close: () => killProcessByPid(proc)
  }
}

const loginSeededUser = async (origin) => {
  const authUrl = `${origin}/api/auth/nostr/nip98`
  const signedEvent = signDevSeedNip98Event({
    method: "POST",
    url: authUrl,
    nowMs: Date.now()
  })
  const authHeader = `Nostr ${Buffer.from(JSON.stringify(signedEvent), "utf8").toString("base64")}`
  const res = await fetch(authUrl, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/json"
    },
    body: "{}"
  })
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`NIP-98 login failed (${res.status}): ${body}`)
  }
  const setCookie = res.headers.get("set-cookie") ?? ""
  const match = setCookie.match(/oa_session=([^;]+)/)
  if (!match || !match[1]) {
    throw new Error("NIP-98 login response did not include oa_session cookie.")
  }
  const cookieValue = match[1]
  const cookieHeader = `oa_session=${cookieValue}`

  const teamsRes = await fetch(`${origin}/api/teams`, {
    headers: { Cookie: cookieHeader }
  })
  if (!teamsRes.ok) {
    throw new Error(`GET /api/teams failed (${teamsRes.status})`)
  }
  const teamsData = await teamsRes.json()
  const team = Array.isArray(teamsData.teams) ? teamsData.teams[0] : null
  if (!team?.id) {
    throw new Error("Seeded team was not found for test user.")
  }

  return {
    cookieValue,
    teamId: team.id,
    projectId: DEV_SEED_PROJECT_ID
  }
}

const isIgnorableConsoleError = (text) => {
  if (!text) return false
  // Headless Chrome has no WebAudio/getUserMedia hardware device when probing mic permissions
  if (/favicon\.ico/i.test(text)) return true
  return false
}

const createScreenDriver = (page, origin) => {
  let screenErrors = []

  page.on("Runtime.exceptionThrown", (params) => {
    const desc =
      params.exceptionDetails?.exception?.description ||
      params.exceptionDetails?.text ||
      "Uncaught exception"
    screenErrors.push(`pageerror: ${desc}`)
  })

  page.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error") return
    const text = (params.args ?? [])
      .map((a) => a.value ?? a.description ?? "")
      .join(" ")
      .trim()
    if (!isIgnorableConsoleError(text)) {
      screenErrors.push(`console.error: ${text || "unknown console error"}`)
    }
  })

  page.on("Log.entryAdded", (params) => {
    const entry = params.entry
    if (!entry || entry.level !== "error") return
    const text = `${entry.source ?? "log"}: ${entry.text ?? ""} ${entry.url ?? ""}`.trim()
    if (!isIgnorableConsoleError(text)) {
      screenErrors.push(text)
    }
  })

  page.on("Network.responseReceived", (params) => {
    const url = params.response?.url ?? ""
    const status = params.response?.status ?? 0
    if (url.startsWith(origin) && status >= 500) {
      screenErrors.push(`HTTP ${status} on ${url}`)
    }
  })

  const resetErrors = () => {
    screenErrors = []
  }

  const consumeErrors = () => {
    const out = [...screenErrors]
    screenErrors = []
    return out
  }

  const setViewport = async ({ width, height, mobile = false, deviceScaleFactor = 1 }) => {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor,
      mobile
    })
  }

  const waitForSelector = async (selector, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = await page.evaluate(
        `Boolean(document.querySelector(${JSON.stringify(selector)}))`
      )
      if (found) return
      await sleep(120)
    }
    const diag = await page.evaluate(`({
      href: location.href,
      testIds: [...document.querySelectorAll("[data-testid]")].slice(0, 20).map((el) => el.getAttribute("data-testid"))
    })`).catch(() => ({ href: "unknown", testIds: [] }))
    throw new Error(
      `Timed out waiting for selector: ${selector} on ${diag.href} (visible testids: ${diag.testIds.join(", ")})`
    )
  }

  const assertHealthyDom = async (label) => {
    const health = await page.evaluate(`(() => {
      const root = document.querySelector("#app, #root") || document.body;
      const htmlLen = root ? root.innerHTML.trim().length : 0;
      const boundary = document.querySelector('[data-testid*="error-boundary"], [data-slot="error-boundary"], .oa-error-boundary');
      const bodyText = (document.body?.innerText || "").slice(0, 4000);
      const hasCrashCopy = /Unhandled Error|Application Error|Something went wrong/i.test(bodyText);
      return {
        htmlLen,
        hasBoundary: Boolean(boundary),
        hasCrashCopy,
        title: document.title
      };
    })()`)
    if (!health || health.htmlLen < 32) {
      throw new Error(`Screen "${label}" rendered an empty root container.`)
    }
    if (health.hasBoundary || health.hasCrashCopy) {
      throw new Error(`Screen "${label}" rendered an error boundary.`)
    }
  }

  const navigate = async (urlPath, { waitSelector, settleMs = 450 } = {}) => {
    const fullUrl = `${origin}${urlPath}`
    await page.send("Page.navigate", { url: fullUrl })
    if (waitSelector) {
      await waitForSelector(waitSelector, 20_000)
    } else {
      await waitForSelector("body", 10_000)
    }
    // Wait for fonts + pending microtasks + two animation frames
    await page.evaluate(`(async () => {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`)
    if (settleMs > 0) await sleep(settleMs)
  }

  const navigateSpa = async (urlPath, { waitSelector, settleMs = 350 } = {}) => {
    await page.evaluate(`(() => {
      const host = document.querySelector("#app, #root") || document.body;
      const a = document.createElement("a");
      a.href = ${JSON.stringify(urlPath)};
      a.style.display = "none";
      host.appendChild(a);
      a.click();
      a.remove();
    })()`)
    if (waitSelector) {
      await waitForSelector(waitSelector, 15_000)
    }
    await page.evaluate(
      `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`
    )
    if (settleMs > 0) await sleep(settleMs)
  }

  const clickCenter = async (selector) => {
    await waitForSelector(selector, 10_000)
    const box = await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`)
    if (!box || box.w === 0 || box.h === 0) {
      throw new Error(`Element ${selector} has zero box dimensions and cannot be clicked.`)
    }
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y
    })
    await page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1
    })
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1
    })
  }

  const hoverCenter = async (selector) => {
    await waitForSelector(selector, 10_000)
    const box = await page.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`)
    if (!box || box.w === 0 || box.h === 0) {
      throw new Error(`Element ${selector} has zero box dimensions and cannot be hovered.`)
    }
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y
    })
  }

  const moveMouseAway = async () => {
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: 2,
      y: 2
    })
  }

  const capture = async (outDir, slug, title, viewportLabel = "1440x900") => {
    await assertHealthyDom(slug)
    const errs = consumeErrors()
    if (errs.length > 0) {
      throw new Error(`Screen "${slug}" logged errors:\n  - ${errs.join("\n  - ")}`)
    }
    const filename = `${slug}.png`
    const filePath = path.join(outDir, filename)
    const shot = await page.send("Page.captureScreenshot", { format: "png" })
    await fs.writeFile(filePath, Buffer.from(shot.data, "base64"))
    return { slug, title, filename, filePath, viewport: viewportLabel }
  }

  return {
    resetErrors,
    consumeErrors,
    setViewport,
    waitForSelector,
    navigate,
    navigateSpa,
    clickCenter,
    hoverCenter,
    moveMouseAway,
    capture
  }
}

const renderContactSheet = async (page, outDir, captured, runMeta) => {
  const staticServer = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
    if (urlObj.pathname === "/sheet.html") {
      const cards = captured
        .map(
          (item, idx) => `
          <figure class="card">
            <figcaption>
              <span class="idx">${String(idx + 1).padStart(2, "0")}</span>
              <span class="name">${item.title}</span>
              <span class="vp">${item.viewport}</span>
            </figcaption>
            <div class="frame">
              <img src="/img/${encodeURIComponent(item.filename)}" alt="${item.slug}" />
            </div>
          </figure>`
        )
        .join("\n")

      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>OpenAgents Web UI Contact Sheet</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: #000000;
      color: #fafafa;
      font-family: "Psionic Sans", sans-serif;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      margin-bottom: 20px;
      padding-bottom: 12px;
      border-bottom: 1px solid #262626;
    }
    h1 { margin: 0; font-size: 16px; font-weight: 500; letter-spacing: -0.01em; }
    .meta { font-size: 12px; color: #a3a3a3; }
    .grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 16px;
    }
    figure.card {
      margin: 0;
      background: #0d0d0d;
      border: 1px solid #262626;
      border-radius: 8px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    figcaption {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid #1f1f1f;
      font-size: 12px;
    }
    .idx { color: #737373; font-variant-numeric: tabular-nums; }
    .name { color: #fafafa; font-weight: 500; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .vp { color: #737373; font-size: 11px; font-variant-numeric: tabular-nums; }
    .frame {
      background: #000000;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      min-height: 200px;
    }
    .frame img {
      display: block;
      width: 100%;
      height: auto;
    }
  </style>
</head>
<body>
  <header>
    <h1>OpenAgents Web — Logged-In Screen Suite (${captured.length} screens)</h1>
    <div class="meta">${runMeta.timestamp} · ${runMeta.elapsedSec}s</div>
  </header>
  <section class="grid">${cards}</section>
</body>
</html>`
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      res.end(html)
      return
    }

    if (urlObj.pathname.startsWith("/img/")) {
      const name = path.basename(decodeURIComponent(urlObj.pathname.slice("/img/".length)))
      try {
        const bytes = await fs.readFile(path.join(outDir, name))
        res.writeHead(200, { "Content-Type": "image/png" })
        res.end(bytes)
      } catch {
        res.writeHead(404)
        res.end("not found")
      }
      return
    }
    res.writeHead(404)
    res.end("not found")
  })

  await new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve))
  const addr = staticServer.address()
  const sheetPort = typeof addr === "object" && addr ? addr.port : 0

  try {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 1920,
      height: 1200,
      deviceScaleFactor: 1,
      mobile: false
    })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${sheetPort}/sheet.html` })
    await page.evaluate(`(async () => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const imgs = [...document.querySelectorAll("img")];
        if (imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0)) break;
        await new Promise((r) => setTimeout(r, 80));
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`)
    const metrics = await page.evaluate(
      `({ width: Math.ceil(document.documentElement.scrollWidth), height: Math.ceil(document.documentElement.scrollHeight) })`
    )
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 1920,
      height: Math.max(1200, metrics.height),
      deviceScaleFactor: 1,
      mobile: false
    })
    await sleep(120)
    const shot = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true
    })
    const contactSheetPath = path.join(outDir, "contact-sheet.png")
    await fs.writeFile(contactSheetPath, Buffer.from(shot.data, "base64"))
    return contactSheetPath
  } finally {
    await new Promise((resolve) => staticServer.close(() => resolve()))
  }
}

const main = async () => {
  const startedAt = Date.now()
  const opts = parseArgs(process.argv.slice(2))
  const runId = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .slice(0, 19)
  const outDir = opts.outDir || path.join(SHOTS_ROOT, runId)
  await fs.mkdir(outDir, { recursive: true })

  const watchdog = setTimeout(() => {
    process.stderr.write(
      `[shots] Exceeded ${Math.round(HARD_DEADLINE_MS / 1000)}s deadline; aborting.\n`
    )
    process.exit(1)
  }, HARD_DEADLINE_MS)
  watchdog.unref()

  let workspaceDir = ""
  let server = null
  let chrome = null
  let page = null

  try {
    workspaceDir = await createSeededGitWorkspace()
    process.stdout.write("[shots] Starting local dev server with seeded fixture...\n")
    server = await startSeededDevServer({ workspaceDir })

    process.stdout.write(`[shots] Dev server ready at ${server.origin} (pid ${server.pid})\n`)
    chrome = await launchHeadlessChrome({
      chromeBin: opts.chromeBin,
      width: 1440,
      height: 900
    })
    page = await chrome.openPage()
    const driver = createScreenDriver(page, server.origin)

    const captured = []
    const record = async (slug, title, viewport = "1440x900") => {
      const item = await driver.capture(outDir, slug, title, viewport)
      captured.push(item)
      process.stdout.write(`  ✓ ${item.filename} (${viewport})\n`)
    }

    // 1. Logged-out screens (1440x900 + 390px home)
    await driver.setViewport({ width: 1440, height: 900, mobile: false })
    driver.resetErrors()
    await driver.navigate("/", { settleMs: 600 })
    await record("01-home-logged-out", "Home (logged out)")

    await driver.setViewport({ width: 390, height: 844, mobile: true, deviceScaleFactor: 2 })
    await driver.navigate("/", { settleMs: 450 })
    await record("02-home-mobile-390", "Home (390px mobile)", "390x844")

    await driver.setViewport({ width: 1440, height: 900, mobile: false })
    await driver.navigate("/login", { settleMs: 500 })
    await record("03-login", "Log in")

    // 2. Real NIP-98 login for seeded test user
    const session = await loginSeededUser(server.origin)
    await page.send("Network.setCookie", {
      name: "oa_session",
      value: session.cookieValue,
      url: server.origin,
      path: "/",
      httpOnly: true,
      sameSite: "Lax"
    })

    // 3. Empty chat
    driver.resetErrors()
    await driver.navigate("/chat?new=1", {
      waitSelector: '[data-testid="prompt-input-group"]',
      settleMs: 700
    })
    await record("04-chat-empty", "Empty chat")

    // 4. Long thread chat (#14571, #14674: right sidebar permanently retired)
    await driver.navigate(`/chat/${DEV_SEED_LONG_THREAD_ID}`, {
      waitSelector: '[data-testid="prompt-input-group"]',
      settleMs: 800
    })
    await record("05-chat-long-thread", "Chat — long thread")

    // 5. Overlays on chat: header tooltip, header `···` menu, model picker (if mounted), profile menu, command palette
    const hasToggleSidebar = await page.evaluate(
      `Boolean(document.querySelector('[data-testid="toggle-sidebar-btn"]'))`
    )
    if (hasToggleSidebar) {
      await driver.hoverCenter('[data-testid="toggle-sidebar-btn"]')
      await sleep(520)
      await record("07-header-tooltip", "Header icon tooltip")
      await driver.moveMouseAway()
    }

    const hasHeaderMenu = await page.evaluate(
      `Boolean(document.querySelector('[data-testid="workspace-header-menu"]'))`
    )
    if (hasHeaderMenu) {
      await driver.clickCenter('[data-testid="workspace-header-menu"]')
      await driver.waitForSelector('[role="menu"]', 5_000)
      await sleep(250)
      await record("08-more-menu-open", "Header ··· menu open")
      await page.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27
      })
      await page.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27
      })
      await sleep(200)
    }

    const hasModelPicker = await page.evaluate(
      `Boolean(document.querySelector('[data-testid="oa-model-picker-trigger"]'))`
    )
    if (hasModelPicker) {
      await driver.clickCenter('[data-testid="oa-model-picker-trigger"]')
      await driver.waitForSelector('[data-testid="oa-model-picker-popover"]', 5_000)
      await sleep(250)
      await record("09-model-picker-open", "Model picker open")
      await driver.clickCenter('[data-testid="oa-model-picker-trigger"]')
      await sleep(200)
    }

    // Profile / Account popover open (#14575)
    const hasAccountTrigger = await page.evaluate(
      `Boolean(document.querySelector('[data-testid="sidebar-account-menu-trigger"]'))`
    )
    if (hasAccountTrigger) {
      await driver.clickCenter('[data-testid="sidebar-account-menu-trigger"]')
      await sleep(280)
      await record("10-profile-menu-open", "Account popover open")
      await page.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27
      })
      await page.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27
      })
      await sleep(200)
    }

    // CommandDialog palette open (via ⌘K keyboard shortcut, #14674)
    await page.evaluate(`(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        metaKey: true,
        bubbles: true,
        cancelable: true
      }));
    })()`)
    await driver.waitForSelector('[data-testid="command-palette"]', 5_000)
    await sleep(250)
    await record("11-command-palette-open", "Command palette open (⌘K)")
    await page.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27
    })
    await page.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27
    })
    await sleep(200)

    // 6. Playground, Model detail & Settings
    await driver.navigate("/playground", { settleMs: 650 })
    await record("13-playground", "Playground")

    await driver.navigate("/models/inkling-2-mini", { settleMs: 650 })
    await record("14-model-detail-inkling", "Model detail — Inkling-2-Mini")

    await driver.navigate("/models/zealot", {
      waitSelector: '[data-testid="model-detail-zealot"]',
      settleMs: 650
    })
    await record("14a-model-detail-zealot", "Model detail — Psionic Zealot 96M")

    await driver.navigate("/openagents/psionic-zealot", {
      waitSelector: '[data-testid="zealot-training-explorer"]',
      settleMs: 650
    })
    await record("14b-psionic-zealot", "Public Project — Psionic Zealot (Dataflow)")
    await page.evaluate(`(() => {
      document.querySelector('[data-testid="zealot-train-df-unit-stage2-midtrain"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`)
    await sleep(300)
    await record("14c-psionic-zealot-inspector", "Public Project — Psionic Zealot (Inspector)")
    await page.evaluate(`(() => {
      document.querySelector('[data-testid="zealot-train-view-curves"]')?.click();
    })()`)
    await sleep(300)
    await record("14d-psionic-zealot-curves", "Public Project — Psionic Zealot (4K Curves)")

    await driver.navigate("/settings", { settleMs: 650 })
    await record("15-settings", "Settings")

    await driver.navigate("/mesh", { settleMs: 650 })
    await record("15b-mesh", "Mesh Network")

    await driver.navigate("/explorer", {
      waitSelector: '[data-testid="explorer-overview"]',
      settleMs: 650
    })
    await record("15c-explorer-dataflow", "Transaction Explorer — Dataflow")
    await page.evaluate(`(() => {
      document.querySelector('[data-testid^="explorer-overview-dataflow-unit-"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`)
    await sleep(300)
    await record("15d-explorer-inspector", "Transaction Explorer — Unit Inspector")
    await driver.navigate("/explorer/actor/dave", {
      waitSelector: '[data-testid="explorer-actor"]',
      settleMs: 650
    })
    await record("15e-explorer-actor-dave", "Transaction Explorer — Actor Dave")

    // Seed an encrypted fragment-key session share (#15050) and verify live WebCrypto decrypt
    const seededShareSnapshot = {
      version: 1,
      schemaVersion: "ATIF-v2.0",
      title: "Fix epoch token prefix boundary check",
      project: "harbor-auth",
      gitBranch: "main",
      modelNames: ["pq4a"],
      stepCount: 2,
      turnCount: 1,
      toolCallCount: 1,
      promptTokens: 640,
      completionTokens: 280,
      costUsdMicros: 0,
      startedAt: "2026-12-23T02:10:00.000Z",
      endedAt: "2026-12-23T02:10:08.000Z",
      steps: [
        {
          stepId: 1,
          source: "user",
          message: "Guard `parseEpochPrefix` when the hex prefix is malformed or zero.",
          toolBlocks: []
        },
        {
          stepId: 2,
          source: "agent",
          modelName: "pq4a",
          reasoning: "Check prefix length and positive integer range before returning the epoch.",
          message:
            "Updated `src/tokens.ts` to require a two-character hex prefix and clamp non-positive epochs to `1`:\n\n```ts\nif (!prefix || prefix.length !== 2) return 1\n```",
          toolBlocks: [
            {
              callId: "call_edit_1",
              toolName: "Edit",
              summaryLabel: "src/tokens.ts",
              argumentsJson: JSON.stringify(
                { file_path: "src/tokens.ts", old_string: "const parsed = Number.parseInt(prefix ?? '', 16)", new_string: "if (!prefix || prefix.length !== 2) return 1" },
                null,
                2
              ),
              outputText: "Updated src/tokens.ts",
              isError: false,
              diff: {
                filePath: "src/tokens.ts",
                patch: [
                  "--- a/src/tokens.ts",
                  "+++ b/src/tokens.ts",
                  "@@ -1,3 +1,4 @@",
                  "-  const parsed = Number.parseInt(prefix ?? '', 16)",
                  "-  return Number.isFinite(parsed) ? parsed : 1",
                  "+  if (!prefix || prefix.length !== 2) return 1",
                  "+  const parsed = Number.parseInt(prefix, 16)",
                  "+  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1"
                ].join("\n"),
                additions: 3,
                deletions: 2
              }
            }
          ]
        }
      ],
      canonicalAtifJsonl: '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}\n'
    }
    const encryptedShare = await encryptSharedSessionSnapshot(seededShareSnapshot)
    const createShareRes = await fetch(`${server.origin}/api/v1/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        visibility: "e2ee",
        encryptionAlg: SHARED_SESSION_ENCRYPTION_ALGO,
        ivBase64Url: encryptedShare.ivBase64Url,
        ciphertext: encryptedShare.ciphertextBase64Url,
        byteLength: encryptedShare.byteLength,
        ttlSeconds: 3600
      })
    })
    if (!createShareRes.ok) {
      throw new Error(`POST /api/v1/shares failed (${createShareRes.status})`)
    }
    const createdShare = await createShareRes.json()
    const sharePermalinkPath = `/s/${createdShare.shareId}#${encryptedShare.fragmentKey}`
    await driver.navigate(sharePermalinkPath, {
      waitSelector: '[data-testid="shared-session-ready"]',
      settleMs: 650
    })
    await record("15f-shared-session", "Shared Session — Fragment-Key E2EE")

    // 7. Phone-width pass (390px via CDP device emulation, never --window-size) of chat
    await driver.setViewport({ width: 390, height: 844, mobile: true, deviceScaleFactor: 2 })
    await driver.navigate(`/chat/${DEV_SEED_LONG_THREAD_ID}`, {
      waitSelector: '[data-testid="prompt-input-group"]',
      settleMs: 650
    })
    await record("16-chat-mobile-390", "Chat (390px mobile)", "390x844")

    await driver.navigate("/openagents/psionic-zealot", {
      waitSelector: '[data-testid="zealot-eval-workbench"]',
      settleMs: 650
    })
    await record("16b-psionic-zealot-mobile-390", "Psionic Zealot (390px mobile)", "390x844")

    await driver.navigate("/explorer", {
      waitSelector: '[data-testid="explorer-overview"]',
      settleMs: 650
    })
    await record("16c-explorer-mobile-390", "Transaction Explorer (390px mobile)", "390x844")

    await driver.navigate(sharePermalinkPath, {
      waitSelector: '[data-testid="shared-session-ready"]',
      settleMs: 650
    })
    await record("16d-shared-session-mobile-390", "Shared Session (390px mobile)", "390x844")

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
    const runMeta = {
      runId,
      timestamp: new Date().toLocaleString("en-US", { timeZone: "America/Chicago" }) + " CT",
      elapsedSec,
      screenCount: captured.length
    }

    process.stdout.write("[shots] Rendering contact sheet...\n")
    const contactSheetPath = await renderContactSheet(page, outDir, captured, runMeta)

    const manifest = {
      ...runMeta,
      outDir,
      contactSheetPath,
      screens: captured.map(({ slug, title, filename, viewport }) => ({
        slug,
        title,
        filename,
        viewport
      }))
    }
    await fs.writeFile(
      path.join(outDir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`
    )

    if (!opts.outDir) {
      const latestLink = path.join(SHOTS_ROOT, "latest")
      await fs.rm(latestLink, { recursive: true, force: true }).catch(() => undefined)
      await fs.symlink(runId, latestLink).catch(() => undefined)
      await fs.copyFile(contactSheetPath, path.join(SHOTS_ROOT, "contact-sheet.png"))
    }

    process.stdout.write(
      `[shots] Done in ${elapsedSec}s — ${captured.length} screens + contact sheet:\n  ${contactSheetPath}\n`
    )
  } finally {
    clearTimeout(watchdog)
    if (page) page.close()
    if (chrome) await chrome.close()
    if (server) await server.close()
    if (workspaceDir) {
      await fs.rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

main()
  .then(() => {
    process.exit(0)
  })
  .catch((err) => {
    process.stderr.write(`[shots] FAILED: ${err?.stack || err}\n`)
    process.exit(1)
  })
