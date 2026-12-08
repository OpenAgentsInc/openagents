import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"

export const discoverChromeBinary = async (explicitPath = "") => {
  const candidates = [
    explicitPath,
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter((c) => typeof c === "string" && c.trim().length > 0)

  for (const candidate of candidates) {
    try {
      await fs.access(candidate)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return null
}

export const findFreePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })

export const killProcessByPid = async (proc, graceMs = 2_500) => {
  if (!proc || proc.exitCode !== null || typeof proc.pid !== "number") return
  try {
    process.kill(proc.pid, "SIGTERM")
  } catch {
    return
  }
  const exited = await Promise.race([
    new Promise((resolve) => proc.once("exit", () => resolve(true))),
    new Promise((resolve) => setTimeout(() => resolve(false), graceMs))
  ])
  if (!exited && proc.exitCode === null) {
    try {
      process.kill(proc.pid, "SIGKILL")
    } catch {
      // already exited
    }
  }
  proc.stdout?.destroy()
  proc.stderr?.destroy()
}

export class CdpClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    ws.addEventListener("message", (event) => {
      let msg
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
        } else {
          entry.resolve(msg.result ?? {})
        }
        return
      }
      if (typeof msg.method === "string") {
        const handlers = this.listeners.get(msg.method)
        if (handlers) {
          for (const fn of handlers) {
            try {
              fn(msg.params ?? {})
            } catch {
              // listener error ignored
            }
          }
        }
      }
    })
  }

  static connect(wsUrl, timeoutMs = 10_000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        try {
          ws.close()
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting to CDP WebSocket: ${wsUrl}`))
      }, timeoutMs)
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer)
          resolve(new CdpClient(ws))
        },
        { once: true }
      )
      ws.addEventListener(
        "error",
        (err) => {
          clearTimeout(timer)
          reject(new Error(`CDP WebSocket error: ${err?.message ?? "connection failed"}`))
        },
        { once: true }
      )
    })
  }

  on(method, handler) {
    const set = this.listeners.get(method) ?? new Set()
    set.add(handler)
    this.listeners.set(method, set)
    return () => set.delete(handler)
  }

  send(method, params = {}, timeoutMs = 20_000) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP timeout on ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression, timeoutMs = 15_000) {
    const res = await this.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true
      },
      timeoutMs
    )
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "CDP evaluate exception"
      )
    }
    return res.result?.value
  }

  close() {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
    }
    this.pending.clear()
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

export const launchHeadlessChrome = async ({
  chromeBin = "",
  width = 1440,
  height = 900,
  timeoutMs = 15_000
} = {}) => {
  const resolvedBin = await discoverChromeBinary(chromeBin)
  if (!resolvedBin) {
    throw new Error(
      "No Chrome/Chromium binary found. Set CHROME_BIN or install Google Chrome."
    )
  }

  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-web-shots-chrome-"))
  const proc = spawn(
    resolvedBin,
    [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--use-mock-keychain",
      "--password-store=basic",
      "--disable-gpu",
      "--hide-scrollbars",
      "--mute-audio",
      "--disable-background-networking",
      "--disable-sync",
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      "--remote-debugging-port=0",
      "about:blank"
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  const browserWsUrl = await new Promise((resolve, reject) => {
    let stderrBuf = ""
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for headless Chrome DevTools URL.\n${stderrBuf}`))
    }, timeoutMs)

    const onData = (chunk) => {
      stderrBuf += String(chunk)
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match && match[1]) {
        clearTimeout(timer)
        proc.stderr.off("data", onData)
        resolve(match[1])
      }
    }

    proc.stderr.on("data", onData)
    proc.once("exit", (code) => {
      clearTimeout(timer)
      reject(new Error(`Headless Chrome exited early with code ${code}.\n${stderrBuf}`))
    })
  })

  const parsed = new URL(browserWsUrl)
  const debugOrigin = `http://${parsed.host}`

  const openPage = async () => {
    const listRes = await fetch(`${debugOrigin}/json/list`)
    const targets = await listRes.json()
    let pageTarget = Array.isArray(targets)
      ? targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
      : null
    if (!pageTarget) {
      const newRes = await fetch(`${debugOrigin}/json/new?about:blank`, { method: "PUT" })
      pageTarget = await newRes.json()
    }
    const client = await CdpClient.connect(pageTarget.webSocketDebuggerUrl)
    await client.send("Page.enable")
    await client.send("Runtime.enable")
    await client.send("Log.enable")
    await client.send("Network.enable")
    await client.send("DOM.enable")
    await client.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: "dark" },
        { name: "prefers-reduced-motion", value: "reduce" }
      ]
    })
    return client
  }

  const close = async () => {
    await killProcessByPid(proc)
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined)
  }

  return {
    pid: proc.pid,
    browserWsUrl,
    debugOrigin,
    openPage,
    close
  }
}
