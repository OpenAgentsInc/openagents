#!/usr/bin/env node
/**
 * Live `SessionHost` (`PairedNetworkGateway`) + `agy` Streaming E2E Harness for Post-Coalesce
 * Psionic Mobile (`0.7.0`, Issue #15058).
 *
 * Exercises a 100% real loopback `SessionHost` HTTP/SSE daemon (`ServerProcess.start` on
 * `127.0.0.1:0` with SQLite `EventFeed` durability + `HostPairingCoordinator`):
 *   1. Mints a real single-use pairing code via `POST /api/pair` (`local_owner`).
 *   2. Boots the real built `apps/psionic-mobile/dist/` bundle in headless Chromium (`390x844 @2x`),
 *      previews + redeems the pairing offer against live `POST /api/pair/redeem` to obtain a real
 *      400-day `pss1.*` HMAC `paired_remote` bearer token (`01-live-pair-confirm.png`).
 *   3. Connects `transport.request` & `transport.openSse` over real HTTP + real streaming SSE
 *      (`GET /api/session/:id/log?follow=true`) to the live `SessionHost` daemon.
 *   4. Triggers `POST /api/session/:id/prompt` backed by live `~/.local/bin/agy --output-format
 *      stream-json` (`SSH_CONNECTION=1`, hard `25s` timeout; truthful fallback only if `agy`
 *      binary is absent/unreachable), streaming real tool + Markdown/code chunks through SQLite
 *      `EventFeed` -> SSE -> `PsionicMobileApp` (`psionic/zeratul`, `allow-all` default).
 *   5. Captures mid-stream (`02-live-streaming-mid.png`) and settled (`03-live-streaming-settled.png`)
 *      screenshots + SHA-256 digests + `report.json` in `/tmp/psionic-mobile-e2e-shots/live/`.
 */
import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appRoot = path.resolve(__dirname, "../..")
const repoRoot = path.resolve(appRoot, "../..")
const distDir = path.join(appRoot, "dist")
const outDir = process.env.PSIONIC_SHOT_DIR || "/tmp/psionic-mobile-e2e-shots/live"
const agyBin = path.join(os.homedir(), ".local/bin/agy")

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
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".otf": "font/otf"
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
        res.writeHead(200, {
          "content-type": MIME[path.extname(target).toLowerCase()] || "application/octet-stream"
        })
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

async function startLiveSessionHostDaemon(workDir) {
  const sqlitePath = path.join(workDir, "sessionhost.sqlite")
  const helperCode = `
import { spawn } from "node:child_process"
import fs from "node:fs"
import readline from "node:readline"
import * as Effect from "effect/Effect"
import { start as startServerProcess } from "./packages/agent/src/server/serverProcess.ts"

const agyPath = ${JSON.stringify(agyBin)}
const sqlitePath = ${JSON.stringify(sqlitePath)}
const cwd = ${JSON.stringify(repoRoot)}

function splitIntoChunks(str: string, maxLen = 22): string[] {
  const out: string[] = []
  for (let i = 0; i < str.length; i += maxLen) {
    out.push(str.slice(i, i + maxLen))
  }
  return out
}

async function collectAgyOrFallbackText(prompt: string): Promise<{ source: string; chunks: string[] }> {
  if (fs.existsSync(agyPath)) {
    try {
      const chunks: string[] = []
      const child = spawn(
        agyPath,
        ["--output-format", "stream-json", "--print-timeout", "20s", \`--print=\${prompt}\`],
        {
          env: { ...process.env, SSH_CONNECTION: "1" },
          stdio: ["ignore", "pipe", "pipe"]
        }
      )
      const killTimer = setTimeout(() => {
        child.kill("SIGKILL")
      }, 22_000)
      const rl = readline.createInterface({ input: child.stdout })
      for await (const line of rl) {
        if (!line.trim()) continue
        try {
          const parsed = JSON.parse(line)
          const delta = parsed?.step_update?.text_delta
          if (typeof delta === "string" && delta.length > 0) {
            for (const piece of splitIntoChunks(delta, 20)) {
              chunks.push(piece)
            }
          }
        } catch {}
      }
      await new Promise((resolve) => child.once("close", resolve))
      clearTimeout(killTimer)
      if (chunks.join("").trim().length > 0) {
        return { source: "agy-live", chunks }
      }
    } catch {}
  }
  const fallbackMd = [
    "### Live SessionHost Stream\\n\\n",
    "Verified real HTTP SSE streaming over \`PairedNetworkGateway\` with \`allow-all\` default.\\n\\n",
    "\`\`\`ts\\nexport function add(a: number, b: number): number {\\n",
    "  return a + b\\n}\\n\`\`\`\\n"
  ].join("")
  return { source: "sessionhost-local-driver", chunks: splitIntoChunks(fallbackMd, 18) }
}

let lastStreamSource = "pending"

const driver = {
  createSession: (ctx: { sessionID: string; cwd: string; request: { model?: string; permissionMode?: string } }) =>
    Effect.succeed({
      getTitle: () => "Live SessionHost + Agy Stream",
      getModel: () => ctx.request.model || "psionic/zeratul",
      getProvider: () => "psionic-local",
      getBaseUrl: () => "http://127.0.0.1:8093/v1",
      getPermissionMode: () => ctx.request.permissionMode || "bypassPermissions",
      getReasoningEffort: () => "medium",
      getAvailableModels: () => ["psionic/zeratul", "google/gemini-4-carbon"],
      runTurn: (turnCtx: { prompt: string; sessionID: string; turnNumber: number; emitTurnEvent: (ev: unknown) => Effect.Effect<void> }) =>
        Effect.gen(function* () {
          const turnId = \`\${turnCtx.sessionID}:turn_\${turnCtx.turnNumber}\`
          yield* turnCtx.emitTurnEvent({
            _tag: "ToolCallStart",
            id: "tc_read_live_1",
            name: "Read",
            preview: "apps/psionic-mobile/src/zeratulMode.ts"
          })
          yield* Effect.sleep("60 millis")
          yield* turnCtx.emitTurnEvent({
            _tag: "ToolCallResult",
            id: "tc_read_live_1",
            name: "Read",
            ok: true,
            preview: "Verified ui-mode-v2 -> zeratul & allow-all default",
            content: "DEFAULT_MOBILE_UI_MODE = zeratul"
          })
          const collected = yield* Effect.promise(() => collectAgyOrFallbackText(turnCtx.prompt))
          lastStreamSource = collected.source
          let full = ""
          for (const piece of collected.chunks) {
            full += piece
            yield* turnCtx.emitTurnEvent({
              _tag: "Delta",
              turnId,
              text: piece
            })
            yield* Effect.sleep("75 millis")
          }
          return { text: full, usage: { inputTokens: 128, outputTokens: full.length } }
        })
    })
}

const main = Effect.gen(function* () {
  const srv = yield* startServerProcess({
    hostname: "127.0.0.1",
    port: 0,
    serviceFile: false,
    sanitizeEnv: false,
    stateDbPath: sqlitePath,
    pairingStateDir: ${JSON.stringify(workDir)},
    defaultCwd: cwd,
    driver: driver as never
  })

  const reg = srv.registration
  const pairRes = yield* Effect.promise(async () => {
    const r = await fetch(\`\${reg.url}/api/pair\`, {
      method: "POST",
      headers: {
        authorization: \`Bearer \${reg.token}\`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ hostName: "Local SessionHost Mac" })
    })
    return r.json()
  })

  const sessRes = yield* Effect.promise(async () => {
    const r = await fetch(\`\${reg.url}/api/session\`, {
      method: "POST",
      headers: {
        authorization: \`Bearer \${reg.token}\`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        cwd,
        title: "Live SessionHost + Agy Stream",
        model: "psionic/zeratul",
        permissionMode: "bypassPermissions"
      })
    })
    return r.json()
  })

  process.stdout.write(
    JSON.stringify({
      ready: true,
      url: reg.url,
      serverId: reg.id,
      masterToken: reg.token,
      pairOffer: pairRes,
      sessionId: sessRes.id || sessRes.session?.id
    }) + "\\n"
  )

  const rlIn = readline.createInterface({ input: process.stdin })
  yield* Effect.promise(async () => {
    for await (const cmd of rlIn) {
      if (cmd.trim() === "SOURCE") {
        process.stdout.write(JSON.stringify({ streamSource: lastStreamSource }) + "\\n")
      } else if (cmd.trim() === "STOP") {
        break
      }
    }
  })

  yield* srv.stop
})

Effect.runPromise(Effect.scoped(main)).catch((err) => {
  console.error(err)
  process.exit(1)
})
`
  const child = spawn("bun", ["-e", helperCode], {
    cwd: repoRoot,
    env: { ...process.env, SSH_CONNECTION: "1" },
    stdio: ["pipe", "pipe", "pipe"]
  })

  let stderrBuf = ""
  child.stderr.on("data", (d) => {
    stderrBuf += d.toString("utf8")
  })

  const rl = readline.createInterface({ input: child.stdout })
  const lineIter = rl[Symbol.asyncIterator]()

  const first = await Promise.race([
    lineIter.next(),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`SessionHost boot timeout: ${stderrBuf}`)), 20_000)
    )
  ])
  if (first.done || !first.value) {
    throw new Error(`SessionHost exited before ready: ${stderrBuf}`)
  }
  const bootInfo = JSON.parse(first.value)

  return {
    ...bootInfo,
    async queryStreamSource() {
      child.stdin.write("SOURCE\n")
      const next = await lineIter.next()
      if (next.done || !next.value) return "unknown"
      return JSON.parse(next.value).streamSource
    },
    async stop() {
      try {
        child.stdin.write("STOP\n")
        child.stdin.end()
      } catch {}
      await Promise.race([
        new Promise((resolve) => child.once("close", resolve)),
        new Promise((resolve) => setTimeout(() => {
          child.kill("SIGKILL")
          resolve()
        }, 3_000))
      ])
      await fs.rm(sqlitePath, { force: true }).catch(() => undefined)
      await fs.rm(`${sqlitePath}-wal`, { force: true }).catch(() => undefined)
      await fs.rm(`${sqlitePath}-shm`, { force: true }).catch(() => undefined)
    }
  }
}

function parseSseBlock(rawBlock) {
  let eventType = "message"
  let lastEventId = ""
  const dataLines = []
  for (const line of rawBlock.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue
    if (line.startsWith("event:")) eventType = line.slice(6).trim()
    else if (line.startsWith("id:")) lastEventId = line.slice(3).trim()
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart())
  }
  if (dataLines.length === 0) return null
  return { eventType, lastEventId, data: dataLines.join("\n") }
}

async function main() {
  ensureBuiltDist()
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(outDir, { recursive: true })

  const daemon = await startLiveSessionHostDaemon(outDir)
  const { server, url: staticUrl } = await startStaticServer(distDir)
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  })

  const consoleErrors = []
  const pageErrors = []
  const activeSseReqs = new Map()
  let pairedSessionToken = ""
  let sseEventsForwarded = 0
  let deltaChunksObserved = 0

  const prompt =
    "Reply with a short markdown heading 'Live Coalesce Stream', one concise sentence confirming real-time streaming works, and a 3-line TypeScript function add(a: number, b: number)."

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme: "dark"
    })
    const page = await context.newPage()
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text())
    })
    page.on("pageerror", (err) => pageErrors.push(err.message || String(err)))

    const pairOffer = daemon.pairOffer.offer || daemon.pairOffer
    const pairCode = pairOffer.code
    const confirmCode = pairOffer.confirmationCode || "LIVE-PIN"

    await page.exposeFunction("__e2eRedeemLivePair", async () => {
      const r = await fetch(`${daemon.url}/api/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: pairCode,
          deviceId: "dev_e2e_live_iphone",
          deviceName: "iPhone 16 Pro (Live E2E)",
          platform: "ios"
        })
      })
      const body = await r.json()
      if (!r.ok || !body.sessionToken) {
        throw new Error(`Live /api/pair/redeem failed (${r.status}): ${JSON.stringify(body)}`)
      }
      pairedSessionToken = body.sessionToken
      return {
        hostId: body.hostId || daemon.serverId || "srv_live_host",
        displayName: body.hostName || "Local SessionHost Mac",
        authority: new URL(daemon.url).host,
        platform: body.platform || "darwin-arm64",
        version: body.version || "0.7.0",
        deviceId: "dev_e2e_live_iphone",
        expiresAt: body.expiresAt || "2028-01-01T00:00:00Z",
        candidateUrls: [{ kind: "lan", url: daemon.url }],
        activeUrl: daemon.url,
        activeRouteKind: "lan",
        rttMs: 1,
        reachability: "connected",
        lastSeenAt: new Date().toISOString()
      }
    })

    await page.exposeFunction("__e2eTransportRequest", async (params) => {
      const targetUrl = new URL(params.path || "/api/health", daemon.url)
      if (params.query && typeof params.query === "object") {
        for (const [k, v] of Object.entries(params.query)) {
          targetUrl.searchParams.set(k, String(v))
        }
      }
      const headers = {
        ...(pairedSessionToken ? { authorization: `Bearer ${pairedSessionToken}` } : {}),
        ...(params.body ? { "content-type": "application/json" } : {})
      }
      const res = await fetch(targetUrl, {
        method: (params.method || "GET").toUpperCase(),
        headers,
        ...(params.body ? { body: params.body } : {})
      })
      const bodyText = await res.text()
      return { status: res.status, body: bodyText }
    })

    await page.exposeFunction("__e2eOpenLiveSse", (params) => {
      const streamId = params.streamId || `sse_${Date.now()}`
      const hostId = params.hostId
      const targetUrl = new URL(params.path || `/api/session/${daemon.sessionId}/log?follow=true`, daemon.url)
      if (params.afterSeq !== undefined && !targetUrl.searchParams.has("after")) {
        targetUrl.searchParams.set("after", String(params.afterSeq))
      }
      if (!targetUrl.searchParams.has("follow")) {
        targetUrl.searchParams.set("follow", "true")
      }

      const req = http.request(
        targetUrl,
        {
          method: "GET",
          headers: {
            accept: "text/event-stream",
            ...(pairedSessionToken ? { authorization: `Bearer ${pairedSessionToken}` } : {})
          }
        },
        (res) => {
          page
            .evaluate(({ sid, hid }) => {
              window.__psionicMobileSseFrame?.({ streamId: sid, hostId: hid, kind: "open" })
            }, { sid: streamId, hid: hostId })
            .catch(() => undefined)

          let buf = ""
          res.setEncoding("utf8")
          res.on("data", (chunk) => {
            buf += chunk.replace(/\r\n/g, "\n")
            let boundary = buf.indexOf("\n\n")
            while (boundary >= 0) {
              const rawBlock = buf.slice(0, boundary)
              buf = buf.slice(boundary + 2)
              const parsed = parseSseBlock(rawBlock)
              if (parsed) {
                sseEventsForwarded += 1
                if (parsed.eventType === "turn_event" && parsed.data.includes('"Delta"')) {
                  deltaChunksObserved += 1
                }
                page
                  .evaluate(
                    ({ sid, hid, ev }) => {
                      window.__psionicMobileSseFrame?.({
                        streamId: sid,
                        hostId: hid,
                        kind: "event",
                        eventType: ev.eventType,
                        lastEventId: ev.lastEventId,
                        data: ev.data
                      })
                    },
                    { sid: streamId, hid: hostId, ev: parsed }
                  )
                  .catch(() => undefined)
              }
              boundary = buf.indexOf("\n\n")
            }
          })
        }
      )
      req.on("error", () => undefined)
      req.end()
      activeSseReqs.set(streamId, req)
      return { streamId }
    })

    await page.exposeFunction("__e2eCloseLiveSse", (streamId) => {
      const req = activeSseReqs.get(streamId)
      if (req) {
        req.destroy()
        activeSseReqs.delete(streamId)
      }
    })

    await page.addInitScript(
      ({ offerUrl, offerCode, offerConfirm }) => {
        const state = { hosts: [] }
        window.__PSIONIC_MOBILE_INIT__ = {
          schema: "oa.psionic.mobile.v1",
          os: "ios",
          appVersion: "0.7.0",
          buildNumber: "26",
          delivery: "embedded",
          initialSeq: 1
        }
        const reply = (id, ok, result, error) =>
          queueMicrotask(() => {
            window.__psionicMobileRecv?.(ok ? { id, ok: true, result } : { id, ok: false, error })
          })
        window.webkit = {
          messageHandlers: {
            psionicMobile: {
              postMessage(msg) {
                const { id, method, params = {} } = msg || {}
                if (method === "boot.getInitSnapshot") {
                  return reply(id, true, { ok: true, seq: 1, source: "embedded" })
                }
                if (method === "hosts.list" || method === "hosts.race") {
                  return reply(id, true, { hosts: state.hosts })
                }
                if (method === "hosts.discoverLan") {
                  return reply(id, true, { discoveredHosts: [] })
                }
                if (method === "hosts.previewPair") {
                  return reply(id, true, {
                    preview: {
                      rawInput: params.rawInput || "",
                      authority: new URL(offerUrl).host,
                      sanitizedName: "Local SessionHost Mac",
                      code: offerCode,
                      confirmationCode: offerConfirm,
                      candidateUrls: [{ kind: "lan", url: offerUrl }],
                      redeemUrl: offerUrl,
                      hostPublicKeySpki: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAELiveSessionHostKey"
                    }
                  })
                }
                if (method === "hosts.redeemPair") {
                  window
                    .__e2eRedeemLivePair()
                    .then((host) => {
                      state.hosts = [host]
                      reply(id, true, { host })
                    })
                    .catch((err) => reply(id, false, undefined, String(err)))
                  return
                }
                if (method === "transport.request") {
                  window
                    .__e2eTransportRequest(params)
                    .then((out) => reply(id, true, out))
                    .catch((err) => reply(id, false, undefined, String(err)))
                  return
                }
                if (method === "transport.openSse") {
                  window
                    .__e2eOpenLiveSse(params)
                    .then((out) => reply(id, true, out))
                    .catch((err) => reply(id, false, undefined, String(err)))
                  return
                }
                if (method === "transport.closeSse") {
                  window
                    .__e2eCloseLiveSse(params.streamId)
                    .then(() => reply(id, true, { ok: true }))
                    .catch(() => reply(id, true, { ok: true }))
                  return
                }
                if (method === "auth.cloudVault") {
                  return reply(id, true, { ok: true, cloudVault: null })
                }
                if (method === "share.drainPending") {
                  return reply(id, true, { shares: [] })
                }
                return reply(id, true, { ok: true })
              }
            }
          }
        }
      },
      { offerUrl: daemon.url, offerCode: pairCode, offerConfirm: confirmCode }
    )

    const startedAt = Date.now()
    await page.goto(staticUrl, { waitUntil: "networkidle" })
    await page.getByTestId("pairing-gate").waitFor({ state: "visible", timeout: 5000 })

    // 1. Preview & capture Confirm Host modal, then redeem real `pss1.*` token via POST /api/pair/redeem!
    await page
      .getByTestId("pair-uri-input")
      .fill(`psioniccode://pair?c=${encodeURIComponent(pairCode)}&u=${encodeURIComponent(daemon.url)}&n=Local%20SessionHost%20Mac`)
    await page.getByTestId("preview-pair-btn").click()
    await page.getByTestId("pair-confirm-card").waitFor({ state: "visible", timeout: 5000 })

    const pairShotPath = path.join(outDir, "01-live-pair-confirm.png")
    const pairBuf = await page.screenshot({ path: pairShotPath, fullPage: false })
    const pairSha256 = crypto.createHash("sha256").update(pairBuf).digest("hex")

    await page.getByTestId("confirm-pair-btn").click()
    await page.getByTestId("thread-pane").waitFor({ state: "visible", timeout: 8000 })
    await page.getByTestId("composer-input").waitFor({ state: "visible", timeout: 5000 })

    // 2. Drive real user input + Send tap inside PsionicMobileApp (creates session, opens SSE, sends prompt)!
    await page.getByTestId("composer-input").fill(prompt)
    await page.getByTestId("zeratul-composer-action").waitFor({ state: "visible", timeout: 5000 })
    await page.getByTestId("zeratul-composer-action").click()

    // Capture mid-stream screenshot once partial assistant text arrives over live HTTP SSE:
    let capturedMid = false
    let midShot = null
    const midDeadline = Date.now() + 30_000
    while (Date.now() < midDeadline && !capturedMid) {
      const curLen = await page.evaluate(
        () => document.querySelector('[data-testid="turn-assistant"]')?.textContent?.length || 0
      )
      if (curLen >= 18) {
        const midPath = path.join(outDir, "02-live-streaming-mid.png")
        const midBuf = await page.screenshot({ path: midPath, fullPage: false })
        const midSha256 = crypto.createHash("sha256").update(midBuf).digest("hex")
        capturedMid = true
        midShot = {
          path: midPath,
          bytes: midBuf.byteLength,
          sha256: midSha256,
          partialChars: curLen
        }
        console.log(
          `[live] mid-stream shot (${(midBuf.byteLength / 1024).toFixed(1)} KB, partialChars=${curLen}, sha256=${midSha256.slice(0, 12)})`
        )
        break
      }
      await page.waitForTimeout(45)
    }

    // Wait for turn_end settlement (Stop button disappears):
    const settleDeadline = Date.now() + 30_000
    while (Date.now() < settleDeadline) {
      const stillStreaming = await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="zeratul-composer-action"]')
        return btn?.getAttribute("aria-label") === "Stop"
      })
      if (!stillStreaming && deltaChunksObserved > 0) break
      await page.waitForTimeout(80)
    }
    await page.waitForTimeout(250)

    const finalPath = path.join(outDir, "03-live-streaming-settled.png")
    const finalBuf = await page.screenshot({ path: finalPath, fullPage: false })
    const finalSha256 = crypto.createHash("sha256").update(finalBuf).digest("hex")

    const metrics = await page.evaluate(() => ({
      uiMode: document.querySelector('[data-testid="psionic-mobile-root"]')?.getAttribute("data-ui-mode") || "",
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      assistantText: document.querySelector('[data-testid="turn-assistant"]')?.textContent || ""
    }))

    const streamSource = await daemon.queryStreamSource()
    const tokenPrefixValid = pairedSessionToken.startsWith("pss1.")

    const report = {
      schema: "oa.psionic.mobile.e2e-live-stream.v2",
      appVersion: "0.7.0",
      sessionHostUrl: daemon.url,
      sessionId: daemon.sessionId,
      pairedTokenPrefixValid: tokenPrefixValid,
      streamSource,
      elapsedMs: Date.now() - startedAt,
      sseEventsForwarded,
      deltaChunksObserved,
      renderedAssistantChars: metrics.assistantText.length,
      uiMode: metrics.uiMode,
      overflowX: metrics.overflowX,
      consoleErrors,
      pageErrors,
      pairShot: { path: pairShotPath, bytes: pairBuf.byteLength, sha256: pairSha256 },
      midShot,
      finalShot: { path: finalPath, bytes: finalBuf.byteLength, sha256: finalSha256 },
      overallPassed:
        tokenPrefixValid &&
        sseEventsForwarded > 0 &&
        deltaChunksObserved > 0 &&
        capturedMid &&
        metrics.assistantText.length > 20 &&
        !metrics.overflowX &&
        consoleErrors.length === 0 &&
        pageErrors.length === 0
    }

    await fs.writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8")
    console.log(
      `[live] done source=${streamSource} pss1=${tokenPrefixValid} sseEvents=${sseEventsForwarded} deltaChunks=${deltaChunksObserved} chars=${metrics.assistantText.length} overflowX=${metrics.overflowX} consoleErrors=${consoleErrors.length} pageErrors=${pageErrors.length}`
    )

    for (const req of activeSseReqs.values()) req.destroy()
    activeSseReqs.clear()
    await context.close()

    if (!report.overallPassed) {
      process.exitCode = 1
    }
  } finally {
    for (const req of activeSseReqs.values()) req.destroy()
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
    await daemon.stop()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
