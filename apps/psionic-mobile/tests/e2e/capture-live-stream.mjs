#!/usr/bin/env node
/**
 * Live streaming E2E harness for Psionic Mobile WebUI (Issue #15058).
 *
 * Spawns `~/.local/bin/agy --output-format stream-json --print-timeout 30s --print=...`,
 * maps real `step_update.text_delta` NDJSON events to `turn_event` `Delta` SSE frames on
 * `window.__psionicMobileSseFrame(...)`, and captures mid-stream + final screenshots into
 * `/tmp/psionic-mobile-e2e-shots/live/`.
 */
import { spawn } from "node:child_process"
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

const playwrightCorePath = path.join(
  repoRoot,
  "node_modules/.pnpm/playwright-core@1.62.1/node_modules/playwright-core/index.js"
)
const { chromium } = require(playwrightCorePath)

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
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
        res.writeHead(200, { "content-type": MIME[path.extname(target).toLowerCase()] || "application/octet-stream" })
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

async function main() {
  await fs.mkdir(outDir, { recursive: true })
  const { server, url } = await startStaticServer(distDir)
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"]
  })

  const consoleErrors = []
  const pageErrors = []
  const prompt =
    "Reply with a short markdown heading 'Live Agy Stream', one concise sentence confirming real-time streaming works, and a 3-line TypeScript function add(a: number, b: number)."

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

    await page.addInitScript(() => {
      const host = {
        hostId: "srv_live_agy",
        displayName: "Local Agy Bridge",
        authority: "127.0.0.1:49100",
        platform: "darwin",
        version: "0.6.0",
        deviceId: "dev_e2e",
        expiresAt: "2027-12-23T00:00:00Z",
        candidateUrls: [{ kind: "lan", url: "http://127.0.0.1:49100" }],
        activeUrl: "http://127.0.0.1:49100",
        activeRouteKind: "lan",
        rttMs: 1,
        reachability: "connected",
        lastSeenAt: new Date().toISOString()
      }
      const session = {
        id: "ses_live_agy",
        title: "Live agy stream",
        status: "running",
        model: "agy/live-stream",
        cwd: "/Users/dev/openagents",
        updatedAt: new Date().toISOString(),
        turns: 1,
        latestSeq: 1,
        pendingApprovals: []
      }
      window.__PSIONIC_MOBILE_INIT__ = {
        schema: "oa.psionic.mobile.v1",
        os: "ios",
        appVersion: "0.6.0",
        buildNumber: "42",
        delivery: "embedded",
        initialSeq: 1
      }
      window.__LIVE_STREAMS__ = []
      const reply = (id, ok, result, error) =>
        queueMicrotask(() => {
          window.__psionicMobileRecv?.(ok ? { id, ok: true, result } : { id, ok: false, error })
        })
      window.webkit = {
        messageHandlers: {
          psionicMobile: {
            postMessage(msg) {
              const { id, method, params = {} } = msg || {}
              if (method === "boot.getInitSnapshot") return reply(id, true, { ok: true, seq: 1, source: "embedded" })
              if (method === "hosts.list") return reply(id, true, { hosts: [host] })
              if (method === "auth.cloudVault") return reply(id, true, { ok: true, cloudVault: null })
              if (method === "share.drainPending") return reply(id, true, { shares: [] })
              if (method === "transport.openSse") {
                const streamId = params.streamId || `sse_${Date.now()}`
                window.__LIVE_STREAMS__.push(streamId)
                reply(id, true, { streamId })
                queueMicrotask(() => {
                  window.__psionicMobileSseFrame?.({ streamId, hostId: host.hostId, kind: "open" })
                })
                return
              }
              if (method === "transport.request") {
                const p = (params.path || "").split("?")[0]
                if (p === "/api/session") return reply(id, true, { status: 200, body: JSON.stringify({ sessions: [session] }) })
                if (p === "/api/catalog/session") return reply(id, true, { status: 200, body: JSON.stringify({ sessions: [] }) })
                if (p === "/api/session/ses_live_agy") {
                  return reply(id, true, {
                    status: 200,
                    body: JSON.stringify({ ...session, reasoningEffort: "medium", permissionMode: "ask", availableModels: ["agy/live-stream"] })
                  })
                }
                if (p === "/api/session/ses_live_agy/log") {
                  const frame = `id: 1\nevent: turn_start\ndata: ${JSON.stringify({ seq: 1, type: "turn_start", turnNumber: 1, prompt: "Stream a live markdown heading, sentence, and TypeScript function via agy." })}\n\n`
                  return reply(id, true, { status: 200, body: frame })
                }
                if (p === "/api/session/ses_live_agy/diff") {
                  return reply(id, true, { status: 200, body: JSON.stringify({ sessionID: "ses_live_agy", branch: "main", diffs: [] }) })
                }
                return reply(id, true, { status: 404, body: "{}" })
              }
              return reply(id, true, { ok: true })
            }
          }
        }
      }
    })

    await page.goto(url, { waitUntil: "networkidle" })
    await page.getByTestId("open-live-ses_live_agy").waitFor({ state: "visible", timeout: 5000 })
    await page.getByTestId("open-live-ses_live_agy").click()
    await page.getByTestId("thread-pane").waitFor({ state: "visible", timeout: 5000 })
    await page.waitForTimeout(200)

    const startedAt = Date.now()
    let seq = 2
    let chunkCount = 0
    let totalText = ""
    let capturedMid = false
    let midShotBytes = 0

    const child = spawn(
      agyBin,
      ["--output-format", "stream-json", "--print-timeout", "30s", `--print=${prompt}`],
      { stdio: ["ignore", "pipe", "pipe"] }
    )
    const rl = readline.createInterface({ input: child.stdout })

    for await (const line of rl) {
      if (!line.trim()) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      const delta = parsed?.step_update?.text_delta
      if (typeof delta === "string" && delta.length > 0) {
        seq += 1
        chunkCount += 1
        totalText += delta
        await page.evaluate(
          ({ s, text }) => {
            const streamId = window.__LIVE_STREAMS__[0] || "sse_live"
            window.__psionicMobileSseFrame?.({
              streamId,
              hostId: "srv_live_agy",
              kind: "event",
              eventType: "turn_event",
              lastEventId: String(s),
              data: JSON.stringify({
                seq: s,
                type: "turn_event",
                turnNumber: 1,
                event: {
                  _tag: "Delta",
                  turnId: "ses_live_agy:turn_1",
                  text
                }
              })
            })
          },
          { s: seq, text: delta }
        )

        if (!capturedMid && totalText.length >= 35) {
          capturedMid = true
          const midPath = path.join(outDir, "01-live-streaming-mid.png")
          await page.screenshot({ path: midPath, fullPage: false })
          midShotBytes = (await fs.stat(midPath)).size
          console.log(`[live] mid-stream shot (${(midShotBytes / 1024).toFixed(1)} KB, chars=${totalText.length})`)
        }
      }
    }

    const exitCode = await new Promise((resolve) => child.once("close", resolve))
    seq += 1
    await page.evaluate(
      ({ s }) => {
        const streamId = window.__LIVE_STREAMS__[0] || "sse_live"
        window.__psionicMobileSseFrame?.({
          streamId,
          hostId: "srv_live_agy",
          kind: "event",
          eventType: "turn_end",
          lastEventId: String(s),
          data: JSON.stringify({ seq: s, type: "turn_end", turnNumber: 1, status: "completed" })
        })
      },
      { s: seq }
    )
    await page.waitForTimeout(250)

    const finalPath = path.join(outDir, "02-live-streaming-final.png")
    await page.screenshot({ path: finalPath, fullPage: false })
    const finalBytes = (await fs.stat(finalPath)).size
    const metrics = await page.evaluate(() => ({
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      assistantTextLen: document.querySelector('[data-testid="turn-assistant"]')?.textContent?.length || 0
    }))

    const report = {
      exitCode,
      elapsedMs: Date.now() - startedAt,
      chunkCount,
      streamedChars: totalText.length,
      renderedAssistantChars: metrics.assistantTextLen,
      overflowX: metrics.overflowX,
      consoleErrors,
      pageErrors,
      midShot: capturedMid ? { path: path.join(outDir, "01-live-streaming-mid.png"), bytes: midShotBytes } : null,
      finalShot: { path: finalPath, bytes: finalBytes }
    }
    await fs.writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8")
    console.log(`[live] done exit=${exitCode} chunks=${chunkCount} chars=${totalText.length} overflowX=${metrics.overflowX} consoleErrors=${consoleErrors.length} pageErrors=${pageErrors.length}`)
    await context.close()
  } finally {
    await browser.close()
    await new Promise((resolve) => server.close(resolve))
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
