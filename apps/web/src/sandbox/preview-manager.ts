import { Data } from "effect"
/**
 * Cloud Sandbox & Local Dev Live App Preview Manager (zero-`effect`, Node 24 ESM).
 *
 * Features:
 *  - Auto-discovery of listening dev-server ports (`discoverListeningPorts`: Linux `/proc/net/tcp*`,
 *    macOS/Linux `lsof`, Linux `ss` fallback, excluding control-plane & DevTools ports)
 *  - Strict loopback-only & non-control-port SSRF enforcement on every navigation & redirect
 *  - Lazy headless Chromium CDP engine using Node 24's built-in `WebSocket` (zero idle RAM,
 *    zero Playwright/Puppeteer npm dependency) with adaptive JPEG screencast, mouse/keyboard
 *    forwarding, viewport presets + rotation, DOM element picker, console & network capture,
 *    visible agent cursor, and Take control / Release control handoff
 *  - Graceful `http_snapshot` fallback when Chromium is absent or disabled
 *  - Sandboxed `html_render` verification, workspace-confined local image asset inlining
 *    (with magic-byte validation), strict default-deny CSP, and monochrome CSS variables
 *
 * IMPORTANT: Zero `effect` imports! Runs natively under `node --experimental-strip-types`
 * inside `Dockerfile.sandbox` where only `convex` is installed.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomBytes } from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import {
  buildBlockedPreviewPorts,
  buildHtmlRenderCsp,
  clampHtmlRenderHeight,
  HTML_RENDER_DEFAULT_HEIGHT,
  HTML_RENDER_MAX_ASSET_BYTES,
  HTML_RENDER_MAX_TITLE_LENGTH,
  HTML_RENDER_MAX_TOTAL_BYTES,
  imageMimeForExtension,
  isImageMagicBytes,
  parseLsofListeningPorts,
  parseProcNetTcpListeningPorts,
  parseSsListeningPorts,
  prepareMonochromeHtmlRenderDocument,
  PREVIEW_MAX_CONSOLE_LOGS,
  PREVIEW_MAX_DISCOVERED_SERVERS,
  PREVIEW_MAX_NETWORK_LOGS,
  resolvePreviewViewport,
  rotatePreviewViewport,
  validateHtmlRenderSource,
  validatePreviewTargetUrl,
  type DiscoveredPreviewServer,
  type HtmlRenderArtifact,
  type PickedElementInfo,
  type PreviewActionRequest,
  type PreviewActionResult,
  type PreviewAgentCursor,
  type PreviewConsoleEntry,
  type PreviewErrorCode,
  type PreviewFrameSnapshot,
  type PreviewNetworkEntry,
  type PreviewSessionSnapshot,
  type PreviewTargetPlane,
  type PreviewViewport,
  type RawListeningPortEntry
} from "@openagentsinc/shared/preview.ts"
import {
  classifyBrowserActionRisk,
  isBrowserOriginAllowedByManagedPolicy,
  isCookieDomainAllowedForOrigins,
  normalizeExternalBrowserOrigin,
  validateExternalBrowserUrl,
  type BrowserActionDescriptor,
  type BrowserActionRiskClassification,
  type BrowserSessionCookie,
  type BrowserSessionStorageSnapshot,
  type ExternalBrowserOriginResult,
  type ExternalBrowserPolicyOptions
} from "@openagentsinc/shared/browser-policy.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { hasGitMetadataPathSegment, isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"

export class SandboxPreviewError extends Data.TaggedError("SandboxPreviewError")<{
  readonly message: string
  readonly status: number
  readonly code: PreviewErrorCode
}> {
  constructor(message: string, status: number, code: PreviewErrorCode) {
    super({ message, status, code })
  }
}

// ---- Chromium Executable Detection ----

const CHROME_CANDIDATE_PATHS: ReadonlyArray<string> = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/local/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
]

export const detectChromiumExecutable = (
  env: NodeJS.ProcessEnv = process.env
): string | null => {
  if (env["OA_PREVIEW_DISABLE_CHROME"] === "1" || env["OA_PREVIEW_DISABLE_CHROME"] === "true") {
    return null
  }
  const envCandidates = [
    env["OA_PREVIEW_CHROME_BIN"],
    env["CHROME_BIN"],
    env["PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"],
    env["CHROMIUM_PATH"]
  ]
  for (const raw of envCandidates) {
    const candidate = (raw ?? "").trim()
    if (!candidate) continue
    try {
      fsSync.accessSync(candidate, fsSync.constants.X_OK)
      return candidate
    } catch {
      // try next
    }
  }
  for (const candidate of CHROME_CANDIDATE_PATHS) {
    try {
      fsSync.accessSync(candidate, fsSync.constants.X_OK)
      return candidate
    } catch {
      // try next
    }
  }
  return null
}

// ---- Port Scanner (`PortScanner`) ----

const runQuickExec = (
  cmd: string,
  args: ReadonlyArray<string>,
  timeoutMs = 3_000
): Promise<{ readonly ok: boolean; readonly stdout: string }> =>
  new Promise((resolve) => {
    execFile(
      cmd,
      [...args],
      {
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: buildSanitizedChildEnv(process.env)
      },
      (err, stdout) => {
        resolve({ ok: err === null, stdout: typeof stdout === "string" ? stdout : String(stdout ?? "") })
      }
    )
  })

const DEVTOOLS_CMDLINE_RE = /--remote-debugging-(?:port|pipe)/

const readLinuxProcListeners = async (
  ownerUid?: number | undefined
): Promise<ReadonlyArray<RawListeningPortEntry> | null> => {
  if (process.platform !== "linux") return null
  const tables: Array<string> = []
  for (const procPath of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    try {
      const content = await fs.readFile(procPath, "utf8")
      tables.push(content)
    } catch {
      // tcp6 may not exist in IPv4-only containers
    }
  }
  if (tables.length === 0) return null
  const entries = tables.flatMap((t) => parseProcNetTcpListeningPorts(t))
  if (entries.length === 0) return []

  const inodeMap = new Map<
    string,
    {
      readonly pid: number
      readonly name: string | null
      readonly isDevTools: boolean
      readonly uid: number | null
    }
  >()
  const wantedInodes = new Set(entries.map((e) => e.inode).filter((i): i is string => Boolean(i)))
  try {
    const procDirs = await fs.readdir("/proc")
    let budget = 25_000
    for (const dir of procDirs) {
      if (!/^\d+$/.test(dir) || inodeMap.size >= wantedInodes.size || budget <= 0) continue
      const fds = await fs.readdir(`/proc/${dir}/fd`).catch(() => [] as Array<string>)
      const matched: Array<string> = []
      for (const fd of fds) {
        if (budget <= 0) break
        budget -= 1
        const link = await fs.readlink(`/proc/${dir}/fd/${fd}`).catch(() => "")
        const m = /^socket:\[(\d+)\]$/.exec(link)
        if (m && m[1] && wantedInodes.has(m[1]) && !inodeMap.has(m[1])) {
          matched.push(m[1])
        }
      }
      if (matched.length === 0) continue
      const comm = (await fs.readFile(`/proc/${dir}/comm`, "utf8").catch(() => "")).trim() || null
      const cmdline = await fs.readFile(`/proc/${dir}/cmdline`, "utf8").catch(() => "")
      const statusText =
        ownerUid !== undefined ? await fs.readFile(`/proc/${dir}/status`, "utf8").catch(() => "") : ""
      const uidMatch = statusText ? /^Uid:\s+(\d+)/m.exec(statusText) : null
      const procUid = uidMatch ? Number.parseInt(uidMatch[1]!, 10) : null
      const isDevTools = DEVTOOLS_CMDLINE_RE.test(cmdline)
      const pid = Number.parseInt(dir, 10)
      for (const inode of matched) {
        inodeMap.set(inode, { pid, name: comm, isDevTools, uid: procUid })
      }
    }
  } catch {
    // ignore /proc permission errors
  }

  const out: Array<RawListeningPortEntry> = []
  for (const entry of entries) {
    const owner = entry.inode ? inodeMap.get(entry.inode) : undefined
    if (owner?.isDevTools) continue
    if (ownerUid !== undefined && owner?.uid !== ownerUid) continue
    out.push({
      port: entry.port,
      pid: owner?.pid ?? null,
      processName: owner?.name ?? null
    })
  }
  return out
}

const extractTitleFromHtml = (html: string): string => {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!m || !m[1]) return ""
  return m[1].replace(/\s+/g, " ").trim().slice(0, 140)
}

const probeLoopbackHttpServer = async (
  port: number,
  timeoutMs = 900
): Promise<{ readonly isHttp: boolean; readonly title?: string | undefined }> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.5" }
    })
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      return { isHttp: true }
    }
    if (res.status >= 200 && res.status < 500) {
      const ct = (res.headers.get("content-type") ?? "").toLowerCase()
      if (ct.includes("text/html") || ct.includes("application/xhtml+xml")) {
        const text = (await res.text().catch(() => "")).slice(0, 16_384)
        const title = extractTitleFromHtml(text)
        return { isHttp: true, ...(title ? { title } : {}) }
      }
      if (ct.includes("application/json") || ct.includes("text/plain")) {
        return { isHttp: true }
      }
    }
    return { isHttp: false }
  } catch {
    return { isHttp: false }
  } finally {
    clearTimeout(timer)
  }
}

export interface DiscoverPortsOptions {
  readonly blockedPorts?: ReadonlySet<number> | undefined
  readonly extraBlockedPorts?: ReadonlyArray<number> | undefined
  readonly source?: PreviewTargetPlane | undefined
  readonly probeHttp?: boolean | undefined
  readonly includeNonHttp?: boolean | undefined
  readonly ownerUid?: number | undefined
}

/**
 * Discovers listening local dev-server ports while strictly excluding control-plane,
 * infrastructure, database, and Chrome DevTools ports.
 */
export const discoverListeningPorts = async (
  opts: DiscoverPortsOptions = {}
): Promise<ReadonlyArray<DiscoveredPreviewServer>> => {
  const blocked = buildBlockedPreviewPorts(
    opts.blockedPorts
      ? [...opts.blockedPorts, ...(opts.extraBlockedPorts ?? [])]
      : opts.extraBlockedPorts
  )
  const source: PreviewTargetPlane = opts.source ?? "local"
  const probeHttp = opts.probeHttp !== false

  let raw: ReadonlyArray<RawListeningPortEntry> | null = await readLinuxProcListeners(opts.ownerUid)
  if (raw === null) {
    const lsof = await runQuickExec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"])
    if (lsof.ok && lsof.stdout.trim().length > 0) {
      raw = parseLsofListeningPorts(lsof.stdout)
    } else {
      const ss = await runQuickExec("ss", ["-tlnp"])
      raw = ss.ok ? parseSsListeningPorts(ss.stdout) : []
    }
  }

  const filtered = raw
    .filter((entry) => !blocked.has(entry.port))
    .slice(0, PREVIEW_MAX_DISCOVERED_SERVERS)

  if (!probeHttp) {
    return filtered.map((entry) => ({
      port: entry.port,
      host: "localhost",
      url: `http://localhost:${entry.port}`,
      pid: entry.pid,
      processName: entry.processName,
      protocol: "http" as const,
      source
    }))
  }

  const results = await Promise.all(
    filtered.map(async (entry): Promise<DiscoveredPreviewServer | null> => {
      const probed = await probeLoopbackHttpServer(entry.port)
      if (!probed.isHttp && !opts.includeNonHttp) return null
      return {
        port: entry.port,
        host: "localhost",
        url: `http://localhost:${entry.port}`,
        pid: entry.pid,
        processName: entry.processName,
        ...(probed.title ? { title: probed.title } : {}),
        protocol: "http" as const,
        source
      }
    })
  )

  return results
    .filter((s): s is DiscoveredPreviewServer => s !== null)
    .sort((a, b) => a.port - b.port)
}

// ---- Minimal Built-In CDP WebSocket Client (Node 24 global WebSocket) ----

interface CdpPending {
  readonly resolve: (result: unknown) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

class CdpConnection {
  private readonly ws: WebSocket
  private nextId = 0
  private readonly pending = new Map<number, CdpPending>()
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>, sessionId?: string) => void>>()
  private closed = false

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener("message", (event) => {
      const text = typeof event.data === "string" ? event.data : String(event.data ?? "")
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(text) as Record<string, unknown>
      } catch {
        return
      }
      if (typeof msg["id"] === "number") {
        const waiter = this.pending.get(msg["id"])
        if (!waiter) return
        this.pending.delete(msg["id"])
        clearTimeout(waiter.timer)
        if (msg["error"] && typeof msg["error"] === "object") {
          const errRec = msg["error"] as Record<string, unknown>
          waiter.reject(new Error(String(errRec["message"] ?? "CDP command failed")))
        } else {
          waiter.resolve(msg["result"] ?? {})
        }
        return
      }
      if (typeof msg["method"] === "string") {
        const method = msg["method"]
        const params =
          typeof msg["params"] === "object" && msg["params"] !== null
            ? (msg["params"] as Record<string, unknown>)
            : {}
        const sid = typeof msg["sessionId"] === "string" ? msg["sessionId"] : undefined
        const handlers = this.listeners.get(method)
        if (handlers) {
          for (const fn of handlers) {
            try {
              fn(params, sid)
            } catch {
              // isolate listener errors
            }
          }
        }
      }
    })
    ws.addEventListener("close", () => {
      this.closed = true
      for (const [, waiter] of this.pending) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error("CDP connection closed"))
      }
      this.pending.clear()
    })
  }

  static connect(wsUrl: string, timeoutMs = 8_000): Promise<CdpConnection> {
    return new Promise((resolve, reject) => {
      if (typeof WebSocket !== "function") {
        reject(new Error("Global WebSocket API is unavailable in this Node runtime."))
        return
      }
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        try {
          ws.close()
        } catch {
          // ignore
        }
        reject(new Error("Timed out connecting to Chromium CDP WebSocket."))
      }, timeoutMs)
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer)
          resolve(new CdpConnection(ws))
        },
        { once: true }
      )
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer)
          reject(new Error("Failed to connect to Chromium CDP WebSocket."))
        },
        { once: true }
      )
    })
  }

  get isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN
  }

  on(
    method: string,
    handler: (params: Record<string, unknown>, sessionId?: string) => void
  ): () => void {
    let set = this.listeners.get(method)
    if (!set) {
      set = new Set()
      this.listeners.set(method, set)
    }
    set.add(handler)
    return () => {
      set?.delete(handler)
    }
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 10_000
  ): Promise<T> {
    if (!this.isOpen) {
      return Promise.reject(new Error("CDP connection is not open."))
    }
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer
      })
      const payload: Record<string, unknown> = { id, method, params }
      if (sessionId) payload["sessionId"] = sessionId
      try {
        this.ws.send(JSON.stringify(payload))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  close(): void {
    this.closed = true
    try {
      this.ws.close()
    } catch {
      // ignore
    }
  }
}

// ---- Lazy Headless Chromium Process Manager ----

interface RunningChromium {
  readonly proc: ChildProcess
  readonly cdp: CdpConnection
  readonly devtoolsPort: number
  readonly userDataDir: string
}

export const buildHeadlessChromiumArgs = (opts: {
  readonly userDataDir: string
  readonly noSandbox: boolean
}): ReadonlyArray<string> => [
  "--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
  "--no-first-run", "--no-default-browser-check",
  "--use-mock-keychain", "--password-store=basic",
  "--disable-gpu", "--disable-dev-shm-usage", "--mute-audio",
  "--disable-background-networking", "--disable-sync", "--metrics-recording-only",
  ...(opts.noSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
  `--user-data-dir=${opts.userDataDir}`,
  "about:blank"
]

class LazyChromiumHost {
  private running: RunningChromium | null = null
  private launching: Promise<RunningChromium | null> | null = null
  private readonly extraBlockedPorts: Set<number>
  private readonly chromeBinOverride: string | null | undefined
  private readonly chromeUid: number | undefined
  private readonly chromeGid: number | undefined

  constructor(
    extraBlockedPorts: Set<number>,
    chromeBinOverride?: string | null | undefined,
    opts?: { readonly chromeUid?: number | undefined; readonly chromeGid?: number | undefined }
  ) {
    this.extraBlockedPorts = extraBlockedPorts
    this.chromeBinOverride = chromeBinOverride
    this.chromeUid = opts?.chromeUid
    this.chromeGid = opts?.chromeGid
  }

  get devtoolsPort(): number | null {
    return this.running?.devtoolsPort ?? null
  }

  async ensure(): Promise<RunningChromium | null> {
    if (this.chromeBinOverride === null) return null
    if (this.running && this.running.cdp.isOpen && this.running.proc.exitCode === null) {
      return this.running
    }
    if (this.launching) return this.launching
    this.launching = this.launch().finally(() => {
      this.launching = null
    })
    return this.launching
  }

  private async launch(): Promise<RunningChromium | null> {
    const bin =
      this.chromeBinOverride === null
        ? null
        : typeof this.chromeBinOverride === "string" && this.chromeBinOverride.length > 0
          ? this.chromeBinOverride
          : detectChromiumExecutable()
    if (!bin) return null
    const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-preview-chrome-"))
    await fs.chmod(userDataDir, 0o700).catch(() => undefined)
    if (this.chromeUid !== undefined && this.chromeGid !== undefined) {
      await fs.chown(userDataDir, this.chromeUid, this.chromeGid).catch(() => undefined)
    }
    const noSandbox =
      process.env["OA_PREVIEW_NO_SANDBOX"] === "1" ||
      process.env["OA_PREVIEW_NO_SANDBOX"] === "true" ||
      (process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0)

    const args = [...buildHeadlessChromiumArgs({ userDataDir, noSandbox })]

    const proc = spawn(bin, args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: buildSanitizedChildEnv(process.env, {
        HOME: userDataDir,
        TMPDIR: userDataDir,
        XDG_CONFIG_HOME: userDataDir,
        XDG_CACHE_HOME: userDataDir
      }),
      ...(this.chromeUid !== undefined ? { uid: this.chromeUid } : {}),
      ...(this.chromeGid !== undefined ? { gid: this.chromeGid } : {})
    })

    const wsUrl = await new Promise<string | null>((resolve) => {
      let stderrBuf = ""
      let settled = false
      const finish = (url: string | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(url)
      }
      const timer = setTimeout(() => finish(null), 10_000)
      proc.stderr?.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8")
        const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/.exec(stderrBuf)
        if (match && match[1]) {
          finish(match[1])
        }
      })
      proc.once("error", () => finish(null))
      proc.once("exit", () => finish(null))
    })

    if (!wsUrl) {
      try {
        proc.kill("SIGKILL")
      } catch {
        // ignore
      }
      await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined)
      return null
    }

    const parsedWs = new URL(wsUrl)
    const devtoolsPort = Number.parseInt(parsedWs.port, 10)
    if (Number.isInteger(devtoolsPort) && devtoolsPort > 0) {
      this.extraBlockedPorts.add(devtoolsPort)
    }

    try {
      const cdp = await CdpConnection.connect(wsUrl)
      const instance: RunningChromium = { proc, cdp, devtoolsPort, userDataDir }
      this.running = instance
      proc.once("exit", () => {
        if (this.running === instance) {
          this.running = null
        }
        if (Number.isInteger(devtoolsPort) && devtoolsPort > 0) {
          this.extraBlockedPorts.delete(devtoolsPort)
        }
        void fs.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined)
      })
      return instance
    } catch {
      try {
        proc.kill("SIGKILL")
      } catch {
        // ignore
      }
      await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => undefined)
      return null
    }
  }

  async dispose(): Promise<void> {
    const cur = this.running
    this.running = null
    if (!cur) return
    cur.cdp.close()
    try {
      cur.proc.kill("SIGTERM")
    } catch {
      // ignore
    }
    this.extraBlockedPorts.delete(cur.devtoolsPort)
    await fs.rm(cur.userDataDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// ---- Element Picker JS Evaluator (runs inside CDP page) ----

const buildElementPickerExpression = (input: {
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly selector?: string | undefined
}): string => {
  const argsJson = JSON.stringify({
    x: input.x ?? null,
    y: input.y ?? null,
    selector: input.selector ?? null
  })
  return `(() => {
    const args = ${argsJson};
    let el = null;
    if (typeof args.selector === "string" && args.selector.trim().length > 0) {
      try { el = document.querySelector(args.selector); } catch { el = null; }
    } else if (typeof args.x === "number" && typeof args.y === "number") {
      el = document.elementFromPoint(args.x, args.y);
    }
    if (!el || !(el instanceof Element)) return null;
    const cssEscape = (s) => typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
    const buildSelector = (node) => {
      const testId = node.getAttribute("data-testid");
      if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      if (node.id) return "#" + cssEscape(node.id);
      const parts = [];
      let cur = node;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift("#" + cssEscape(cur.id));
          break;
        }
        const cls = Array.from(cur.classList || []).filter((c) => c && c.length < 36).slice(0, 2);
        if (cls.length > 0) seg += "." + cls.map(cssEscape).join(".");
        const parent = cur.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
          if (siblings.length > 1) {
            seg += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
          }
        }
        parts.unshift(seg);
        if (seg === "body" || seg === "html") break;
        cur = parent;
        depth += 1;
      }
      return parts.join(" > ");
    };
    const r = el.getBoundingClientRect();
    return {
      selector: buildSelector(el),
      tagName: el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: Array.from(el.classList || []).slice(0, 12),
      textPreview: (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200),
      role: el.getAttribute("role") || undefined,
      ariaLabel: el.getAttribute("aria-label") || undefined,
      rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      outerHtmlSnippet: (el.outerHTML || "").slice(0, 400),
      url: location.href
    };
  })()`
}

// ---- Fallback Lightweight HTML Parser for http_snapshot Pick ----

const pickFromRawHtmlFallback = (
  html: string,
  url: string,
  selector?: string | undefined
): PickedElementInfo => {
  if (selector && selector.trim().length > 0) {
    const cleanSel = selector.trim()
    const idMatch = /^#([a-zA-Z0-9._-]+)$/.exec(cleanSel)
    if (idMatch) {
      const re = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*\\bid=["']${idMatch[1]}["'][^>]*>([\\s\\S]{0,200}?)<\\/\\1>`, "i")
      const found = re.exec(html)
      if (found) {
        return {
          selector: cleanSel,
          tagName: found[1]!.toLowerCase(),
          id: idMatch[1],
          classes: [],
          textPreview: found[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180),
          rect: { x: 24, y: 24, width: 320, height: 48 },
          outerHtmlSnippet: found[0].slice(0, 320),
          url
        }
      }
    }
    const testIdMatch = /\[data-testid=["']([^"']+)["']\]/.exec(cleanSel)
    if (testIdMatch) {
      const re = new RegExp(`<([a-z][a-z0-9-]*)\\b[^>]*data-testid=["']${testIdMatch[1]}["'][^>]*>([\\s\\S]{0,200}?)<\\/\\1>`, "i")
      const found = re.exec(html)
      if (found) {
        return {
          selector: cleanSel,
          tagName: found[1]!.toLowerCase(),
          classes: [],
          textPreview: found[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180),
          rect: { x: 24, y: 24, width: 320, height: 48 },
          outerHtmlSnippet: found[0].slice(0, 320),
          url
        }
      }
    }
  }
  const headingMatch = /<(h1|h2|button|a|main|div)\b([^>]*)>([\s\S]{0,200}?)<\/\1>/i.exec(html)
  if (headingMatch) {
    const tag = headingMatch[1]!.toLowerCase()
    const attrs = headingMatch[2] ?? ""
    const idAttr = /\bid=["']([^"']+)["']/i.exec(attrs)?.[1]
    const testIdAttr = /data-testid=["']([^"']+)["']/i.exec(attrs)?.[1]
    const clsAttr = /\bclass=["']([^"']+)["']/i.exec(attrs)?.[1]
    const classes = clsAttr ? clsAttr.split(/\s+/).filter(Boolean).slice(0, 8) : []
    const computedSelector = testIdAttr
      ? `[data-testid="${testIdAttr}"]`
      : idAttr
        ? `#${idAttr}`
        : classes.length > 0
          ? `${tag}.${classes[0]}`
          : tag
    return {
      selector: computedSelector,
      tagName: tag,
      ...(idAttr ? { id: idAttr } : {}),
      classes,
      textPreview: headingMatch[3]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180),
      rect: { x: 24, y: 24, width: 360, height: 48 },
      outerHtmlSnippet: headingMatch[0].slice(0, 320),
      url
    }
  }
  return {
    selector: "body",
    tagName: "body",
    classes: [],
    textPreview: extractTitleFromHtml(html) || url,
    rect: { x: 0, y: 0, width: 1280, height: 800 },
    url
  }
}

// 1x1 dark PNG pixel placeholder used ONLY when Chromium binary is unavailable in http_snapshot mode
const FALLBACK_PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

// ---- Internal Preview Session Record ----

interface ManagedPreviewSession {
  readonly id: string
  readonly sessionId: string
  url: string
  title: string
  status: PreviewSessionSnapshot["status"]
  error?: string | undefined
  history: Array<string>
  historyIndex: number
  viewport: PreviewViewport
  controlOwner: "agent" | "human"
  controllerId: string | null
  controlGeneration: number
  agentCursor: PreviewAgentCursor | null
  cursorSeq: number
  backend: PreviewSessionSnapshot["backend"]
  frame: PreviewFrameSnapshot | null
  frameSeq: number
  consoleLogs: Array<PreviewConsoleEntry>
  networkLogs: Array<PreviewNetworkEntry>
  lastHtml: string
  updatedAtMs: number
  cdpBrowserContextId?: string | undefined
  cdpTargetId?: string | undefined
  cdpSessionId?: string | undefined
  cdpUnsubscribers: Array<() => void>
  readonly listeners: Set<(snapshot: PreviewSessionSnapshot) => void>
}

export interface PreviewManagerOptions {
  readonly blockedPorts?: ReadonlyArray<number> | ReadonlySet<number> | undefined
  readonly source?: PreviewTargetPlane | undefined
  readonly allowLoopbackOnly?: boolean | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly chromeBin?: string | null | undefined
  readonly chromeUid?: number | undefined
  readonly chromeGid?: number | undefined
}

export interface SandboxPreviewManager {
  readonly discoverServers: (opts?: {
    readonly probeHttp?: boolean | undefined
    readonly includeNonHttp?: boolean | undefined
    readonly ownerUid?: number | undefined
  }) => Promise<ReadonlyArray<DiscoveredPreviewServer>>
  readonly openSession: (input: {
    readonly sessionId: string
    readonly url: string
    readonly viewport?: Partial<PreviewViewport> | undefined
  }) => Promise<PreviewSessionSnapshot>
  readonly listSessions: (sessionId?: string | undefined) => ReadonlyArray<PreviewSessionSnapshot>
  readonly getSession: (sessionId: string, previewId: string) => PreviewSessionSnapshot | null
  readonly performAction: (
    sessionId: string,
    previewId: string,
    action: PreviewActionRequest
  ) => Promise<PreviewActionResult>
  readonly closeSession: (sessionId: string, previewId: string) => Promise<boolean>
  readonly subscribe: (
    sessionId: string,
    previewId: string,
    listener: (snapshot: PreviewSessionSnapshot) => void
  ) => () => void
  readonly verifyHtmlRender: (input: {
    readonly html: string
    readonly title?: string | undefined
    readonly height?: number | undefined
    readonly width?: number | undefined
    readonly theme?: "dark" | "light" | undefined
    readonly allowedRootDir?: string | undefined
    readonly assets?: ReadonlyArray<string> | undefined
  }) => Promise<HtmlRenderArtifact>
  readonly getBlockedPorts: () => ReadonlySet<number>
  readonly dispose: () => Promise<void>
}

const isInsideRootDir = (realRoot: string, realTarget: string): boolean => {
  const rel = path.relative(realRoot, realTarget)
  if (rel === "") return false
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const inlineWorkspaceAssetsIntoHtml = async (
  rawHtml: string,
  allowedRootDir: string | undefined,
  explicitAssets: ReadonlyArray<string> | undefined
): Promise<{ readonly html: string; readonly inlinedAssets: number }> => {
  const assetsToInline = new Set<string>()
  if (explicitAssets) {
    for (const a of explicitAssets) {
      const trimmed = a.trim()
      if (trimmed.length > 0) assetsToInline.add(trimmed)
    }
  }
  // Also discover `src="..."` local relative image paths when an allowed root is provided
  const localSrcRe = /\bsrc\s*=\s*(["'])([^"'\r\n]+?\.(?:png|jpe?g|gif|webp|svg))\1/gi
  for (const m of rawHtml.matchAll(localSrcRe)) {
    const candidate = (m[2] ?? "").trim()
    if (
      candidate.length > 0 &&
      !candidate.startsWith("data:") &&
      !candidate.startsWith("http://") &&
      !candidate.startsWith("https://") &&
      !candidate.startsWith("//")
    ) {
      assetsToInline.add(candidate)
    }
  }

  if (assetsToInline.size === 0) {
    return { html: rawHtml, inlinedAssets: 0 }
  }
  if (!allowedRootDir || allowedRootDir.trim().length === 0) {
    throw new SandboxPreviewError(
      "Local asset references are forbidden when no workspace root is attached.",
      403,
      "asset_forbidden"
    )
  }

  const realRoot = await fs.realpath(path.resolve(allowedRootDir)).catch(() => null)
  if (!realRoot) {
    throw new SandboxPreviewError("Workspace root does not exist.", 403, "asset_forbidden")
  }

  let html = rawHtml
  let inlinedAssets = 0
  let totalBytes = Buffer.byteLength(html, "utf8")

  for (const ref of assetsToInline) {
    if (ref.includes("\0") || ref.includes("\\") || hasGitMetadataPathSegment(ref)) {
      throw new SandboxPreviewError(
        `Asset path "${ref}" is forbidden.`,
        403,
        "asset_forbidden"
      )
    }
    const candidatePath = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(realRoot, ref)
    const realAsset = await fs.realpath(candidatePath).catch(() => null)
    if (!realAsset || !isInsideRootDir(realRoot, realAsset)) {
      throw new SandboxPreviewError(
        `Asset path "${ref}" escapes the allowed workspace root.`,
        403,
        "asset_forbidden"
      )
    }
    const mime = imageMimeForExtension(realAsset)
    if (!mime) {
      throw new SandboxPreviewError(
        `Asset "${ref}" is not an allowed image format (png, jpg, gif, webp, svg).`,
        403,
        "asset_forbidden"
      )
    }
    const stat = await fs.stat(realAsset).catch(() => null)
    if (!stat || !stat.isFile()) {
      throw new SandboxPreviewError(`Asset "${ref}" is not a regular file.`, 404, "asset_forbidden")
    }
    if (stat.size > HTML_RENDER_MAX_ASSET_BYTES) {
      throw new SandboxPreviewError(
        `Asset "${ref}" exceeds ${Math.round(HTML_RENDER_MAX_ASSET_BYTES / 1024)} KiB limit.`,
        413,
        "asset_too_large"
      )
    }
    const buf = await fs.readFile(realAsset)
    if (!isImageMagicBytes(buf)) {
      throw new SandboxPreviewError(
        `Asset "${ref}" failed image magic-byte validation.`,
        403,
        "asset_forbidden"
      )
    }
    const dataUri = `data:${mime};base64,${buf.toString("base64")}`
    totalBytes += Buffer.byteLength(dataUri, "utf8")
    if (totalBytes > HTML_RENDER_MAX_TOTAL_BYTES) {
      throw new SandboxPreviewError(
        `Total inlined html_render size exceeds ${Math.round(HTML_RENDER_MAX_TOTAL_BYTES / 1024)} KiB limit.`,
        413,
        "asset_too_large"
      )
    }
    if (html.includes(ref)) {
      html = html.split(ref).join(dataUri)
      inlinedAssets += 1
    }
  }

  return { html, inlinedAssets }
}

export const createPreviewManager = (opts: PreviewManagerOptions = {}): SandboxPreviewManager => {
  const dynamicBlockedPorts = new Set<number>(buildBlockedPreviewPorts(opts.blockedPorts))
  const source: PreviewTargetPlane = opts.source ?? "local"
  const allowLoopbackOnly = opts.allowLoopbackOnly !== false
  const chromiumHost = new LazyChromiumHost(dynamicBlockedPorts, opts.chromeBin, {
    chromeUid: opts.chromeUid,
    chromeGid: opts.chromeGid
  })
  const sessions = new Map<string, ManagedPreviewSession>()

  const makeKey = (sessionId: string, previewId: string): string => `${sessionId}\u0000${previewId}`

  const toSnapshot = (s: ManagedPreviewSession): PreviewSessionSnapshot => ({
    id: s.id,
    sessionId: s.sessionId,
    url: s.url,
    title: s.title,
    status: s.status,
    ...(s.error !== undefined ? { error: s.error } : {}),
    canGoBack: s.historyIndex > 0,
    canGoForward: s.historyIndex >= 0 && s.historyIndex < s.history.length - 1,
    viewport: s.viewport,
    controlOwner: s.controlOwner,
    controllerId: s.controllerId,
    controlGeneration: s.controlGeneration,
    agentCursor: s.agentCursor,
    backend: s.backend,
    frame: s.frame,
    consoleLogs: [...s.consoleLogs],
    networkLogs: [...s.networkLogs],
    updatedAtMs: s.updatedAtMs
  })

  const notify = (s: ManagedPreviewSession): void => {
    s.updatedAtMs = Date.now()
    if (s.listeners.size === 0) return
    const snap = toSnapshot(s)
    for (const fn of s.listeners) {
      try {
        fn(snap)
      } catch {
        // isolate subscriber errors
      }
    }
  }

  const pushConsole = (s: ManagedPreviewSession, entry: Omit<PreviewConsoleEntry, "id">): void => {
    s.consoleLogs.push({ id: `con_${randomBytes(4).toString("hex")}`, ...entry })
    if (s.consoleLogs.length > PREVIEW_MAX_CONSOLE_LOGS) {
      s.consoleLogs.splice(0, s.consoleLogs.length - PREVIEW_MAX_CONSOLE_LOGS)
    }
  }

  const pushNetwork = (s: ManagedPreviewSession, entry: Omit<PreviewNetworkEntry, "id">): void => {
    s.networkLogs.push({ id: `net_${randomBytes(4).toString("hex")}`, ...entry })
    if (s.networkLogs.length > PREVIEW_MAX_NETWORK_LOGS) {
      s.networkLogs.splice(0, s.networkLogs.length - PREVIEW_MAX_NETWORK_LOGS)
    }
  }

  const assertAgentMayAct = (s: ManagedPreviewSession, actor?: "agent" | "human"): void => {
    if (actor === "agent" && s.controlOwner === "human") {
      throw new SandboxPreviewError(
        "Human user currently controls this preview session. Wait until control is released.",
        409,
        "human_control_active"
      )
    }
  }

  const updateAgentCursor = (
    s: ManagedPreviewSession,
    phase: "move" | "click" | "type",
    x: number,
    y: number,
    label?: string
  ): void => {
    s.cursorSeq += 1
    s.agentCursor = {
      x: Math.round(x),
      y: Math.round(y),
      phase,
      ...(label ? { label } : {}),
      sequence: s.cursorSeq,
      updatedAtMs: Date.now()
    }
  }

  const fetchHttpSnapshot = async (s: ManagedPreviewSession, targetUrl: string): Promise<void> => {
    const startMs = Date.now()
    let currentUrl = targetUrl
    for (let hop = 0; hop < 4; hop += 1) {
      const check = validatePreviewTargetUrl(currentUrl, {
        blockedPorts: dynamicBlockedPorts,
        allowLoopbackOnly
      })
      if (!check.ok) {
        throw new SandboxPreviewError(check.error, check.status, check.code)
      }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5_000)
      let res: Response
      try {
        res = await fetch(check.url, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" }
        })
      } catch (err) {
        clearTimeout(timer)
        const msg = err instanceof Error ? err.message : String(err)
        pushNetwork(s, {
          method: "GET",
          url: check.url,
          status: null,
          failed: true,
          durationMs: Date.now() - startMs,
          timestampMs: Date.now()
        })
        s.status = "error"
        s.error = `Could not reach ${check.url}: ${msg}`
        return
      } finally {
        clearTimeout(timer)
      }

      pushNetwork(s, {
        method: "GET",
        url: check.url,
        status: res.status,
        resourceType: "Document",
        durationMs: Date.now() - startMs,
        failed: res.status >= 400,
        timestampMs: Date.now()
      })

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location")
        if (loc) {
          currentUrl = new URL(loc, check.url).href
          continue
        }
      }

      const body = (await res.text().catch(() => "")).slice(0, 256_000)
      s.url = check.url
      s.lastHtml = body
      s.title = extractTitleFromHtml(body) || check.url
      s.status = res.status >= 400 ? "error" : "ready"
      s.error = res.status >= 400 ? `HTTP ${res.status}` : undefined
      s.frameSeq += 1
      s.frame = {
        dataBase64: FALLBACK_PIXEL_PNG_BASE64,
        mimeType: "image/png",
        width: s.viewport.width,
        height: s.viewport.height,
        seq: s.frameSeq,
        timestampMs: Date.now()
      }
      return
    }
    s.status = "error"
    s.error = "Too many redirects"
  }

  const applyCdpViewport = async (
    chrome: RunningChromium,
    cdpSessionId: string,
    vp: PreviewViewport
  ): Promise<void> => {
    await chrome.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mode === "mobile"
      },
      cdpSessionId
    )
    await chrome.cdp
      .send("Page.stopScreencast", {}, cdpSessionId)
      .catch(() => undefined)
    await chrome.cdp
      .send(
        "Page.startScreencast",
        {
          format: "jpeg",
          quality: 70,
          maxWidth: Math.min(1280, vp.width),
          maxHeight: Math.min(900, vp.height),
          everyNthFrame: 1
        },
        cdpSessionId
      )
      .catch(() => undefined)
  }

  const navigateCdpPage = async (
    chrome: RunningChromium,
    s: ManagedPreviewSession,
    targetUrl: string
  ): Promise<void> => {
    const cdpSid = s.cdpSessionId
    if (!cdpSid) return
    s.status = "loading"
    s.error = undefined
    notify(s)
    const navRes = await chrome.cdp.send<{ readonly errorText?: string }>(
      "Page.navigate",
      { url: targetUrl },
      cdpSid
    )
    if (navRes.errorText) {
      s.status = "error"
      s.error = navRes.errorText
      notify(s)
      return
    }
    // Brief settle wait so initial DOM and paint commit before capturing frame
    await new Promise((r) => setTimeout(r, 250))
    const titleRes = await chrome.cdp
      .send<{ readonly result?: { readonly value?: unknown } }>(
        "Runtime.evaluate",
        { expression: "document.title || location.href", returnByValue: true },
        cdpSid
      )
      .catch(() => ({ result: { value: targetUrl } }))
    const titleVal = titleRes.result?.value
    s.title = typeof titleVal === "string" && titleVal.trim().length > 0 ? titleVal.trim() : targetUrl
    s.url = targetUrl
    s.status = "ready"
    const shot = await chrome.cdp
      .send<{ readonly data?: string }>(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 75 },
        cdpSid
      )
      .catch(() => null)
    if (shot?.data) {
      s.frameSeq += 1
      s.frame = {
        dataBase64: shot.data,
        mimeType: "image/jpeg",
        width: s.viewport.width,
        height: s.viewport.height,
        seq: s.frameSeq,
        timestampMs: Date.now()
      }
    }
    notify(s)
  }

  const attachCdpSession = async (
    chrome: RunningChromium,
    s: ManagedPreviewSession
  ): Promise<void> => {
    // Isolate cookies, localStorage, IndexedDB, and HTTP cache per preview session
    // using a dedicated incognito BrowserContext.
    let browserContextId: string | undefined
    try {
      const ctx = await chrome.cdp.send<{ readonly browserContextId?: string }>(
        "Target.createBrowserContext",
        { disposeOnDetach: true }
      )
      if (typeof ctx.browserContextId === "string" && ctx.browserContextId.length > 0) {
        browserContextId = ctx.browserContextId
      }
    } catch {
      // fall back to default context if unsupported
    }
    const created = await chrome.cdp.send<{ readonly targetId: string }>("Target.createTarget", {
      url: "about:blank",
      ...(browserContextId ? { browserContextId } : {})
    })
    const attached = await chrome.cdp.send<{ readonly sessionId: string }>("Target.attachToTarget", {
      targetId: created.targetId,
      flatten: true
    })
    const cdpSid = attached.sessionId
    s.cdpBrowserContextId = browserContextId
    s.cdpTargetId = created.targetId
    s.cdpSessionId = cdpSid
    s.backend = "cdp"

    await chrome.cdp.send("Page.enable", {}, cdpSid)
    await chrome.cdp.send("Runtime.enable", {}, cdpSid)
    await chrome.cdp.send("Network.enable", {}, cdpSid)
    await chrome.cdp.send("DOM.enable", {}, cdpSid)

    // Guard against SSRF via in-page requests or redirects using Fetch interception
    await chrome.cdp
      .send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, cdpSid)
      .catch(() => undefined)

    const unsubFetch = chrome.cdp.on("Fetch.requestPaused", (params, eventSid) => {
      if (eventSid !== cdpSid) return
      const requestId = typeof params["requestId"] === "string" ? params["requestId"] : ""
      const reqObj = params["request"] as Record<string, unknown> | undefined
      const reqUrl = typeof reqObj?.["url"] === "string" ? reqObj["url"] : ""
      if (!requestId) return
      if (reqUrl.startsWith("data:") || reqUrl.startsWith("blob:") || reqUrl === "about:blank") {
        void chrome.cdp.send("Fetch.continueRequest", { requestId }, cdpSid).catch(() => undefined)
        return
      }
      const check = validatePreviewTargetUrl(reqUrl, {
        blockedPorts: dynamicBlockedPorts,
        allowLoopbackOnly
      })
      if (check.ok) {
        void chrome.cdp.send("Fetch.continueRequest", { requestId }, cdpSid).catch(() => undefined)
      } else {
        pushConsole(s, {
          level: "warning",
          text: `Blocked preview request to ${reqUrl}: ${check.error}`,
          timestampMs: Date.now(),
          url: reqUrl
        })
        void chrome.cdp
          .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, cdpSid)
          .catch(() => undefined)
      }
    })

    const unsubFrame = chrome.cdp.on("Page.screencastFrame", (params, eventSid) => {
      if (eventSid !== cdpSid) return
      const data = typeof params["data"] === "string" ? params["data"] : ""
      const frameSessionId = typeof params["sessionId"] === "number" ? params["sessionId"] : undefined
      const meta = params["metadata"] as Record<string, unknown> | undefined
      const width =
        typeof meta?.["deviceWidth"] === "number" && meta["deviceWidth"] > 0
          ? Math.round(meta["deviceWidth"])
          : s.viewport.width
      const height =
        typeof meta?.["deviceHeight"] === "number" && meta["deviceHeight"] > 0
          ? Math.round(meta["deviceHeight"])
          : s.viewport.height
      if (frameSessionId !== undefined) {
        void chrome.cdp
          .send("Page.screencastFrameAck", { sessionId: frameSessionId }, cdpSid)
          .catch(() => undefined)
      }
      if (data) {
        s.frameSeq += 1
        s.frame = {
          dataBase64: data,
          mimeType: "image/jpeg",
          width,
          height,
          seq: s.frameSeq,
          timestampMs: Date.now()
        }
        notify(s)
      }
    })

    const unsubConsole = chrome.cdp.on("Runtime.consoleAPICalled", (params, eventSid) => {
      if (eventSid !== cdpSid) return
      const rawType = typeof params["type"] === "string" ? params["type"] : "log"
      const level: PreviewConsoleEntry["level"] =
        rawType === "error" || rawType === "assert"
          ? "error"
          : rawType === "warning"
            ? "warning"
            : rawType === "info"
              ? "info"
              : "log"
      const args = Array.isArray(params["args"]) ? params["args"] : []
      const text = args
        .map((a) => {
          if (typeof a === "object" && a !== null) {
            const rec = a as Record<string, unknown>
            if (typeof rec["value"] === "string") return rec["value"]
            if (typeof rec["description"] === "string") return rec["description"]
            if (rec["value"] !== undefined) return String(rec["value"])
          }
          return ""
        })
        .filter(Boolean)
        .join(" ")
        .slice(0, 500)
      if (text) {
        pushConsole(s, { level, text, timestampMs: Date.now() })
        notify(s)
      }
    })

    const unsubException = chrome.cdp.on("Runtime.exceptionThrown", (params, eventSid) => {
      if (eventSid !== cdpSid) return
      const details = params["exceptionDetails"] as Record<string, unknown> | undefined
      const exc = details?.["exception"] as Record<string, unknown> | undefined
      const text = String(exc?.["description"] ?? details?.["text"] ?? "Uncaught exception").slice(0, 500)
      pushConsole(s, { level: "error", text, timestampMs: Date.now() })
      notify(s)
    })

    const unsubNetResp = chrome.cdp.on("Network.responseReceived", (params, eventSid) => {
      if (eventSid !== cdpSid) return
      const resp = params["response"] as Record<string, unknown> | undefined
      const url = typeof resp?.["url"] === "string" ? resp["url"] : ""
      const status = typeof resp?.["status"] === "number" ? resp["status"] : null
      const resourceType = typeof params["type"] === "string" ? params["type"] : undefined
      if (url && !url.startsWith("data:")) {
        pushNetwork(s, {
          method: "GET",
          url: url.slice(0, 300),
          status,
          ...(resourceType ? { resourceType } : {}),
          failed: status !== null && status >= 400,
          timestampMs: Date.now()
        })
      }
    })

    s.cdpUnsubscribers.push(unsubFetch, unsubFrame, unsubConsole, unsubException, unsubNetResp)
    await applyCdpViewport(chrome, cdpSid, s.viewport)
  }

  return {
    discoverServers: (discoverOpts) =>
      discoverListeningPorts({
        blockedPorts: dynamicBlockedPorts,
        source,
        ...(discoverOpts?.probeHttp !== undefined ? { probeHttp: discoverOpts.probeHttp } : {}),
        ...(discoverOpts?.includeNonHttp !== undefined
          ? { includeNonHttp: discoverOpts.includeNonHttp }
          : {}),
        ...(discoverOpts?.ownerUid !== undefined ? { ownerUid: discoverOpts.ownerUid } : {})
      }),

    openSession: async (input) => {
      const check = validatePreviewTargetUrl(input.url, {
        blockedPorts: dynamicBlockedPorts,
        allowLoopbackOnly
      })
      if (!check.ok) {
        throw new SandboxPreviewError(check.error, check.status, check.code)
      }
      const viewport = resolvePreviewViewport(input.viewport)
      const id = `prv_${randomBytes(6).toString("hex")}`
      const managed: ManagedPreviewSession = {
        id,
        sessionId: input.sessionId,
        url: check.url,
        title: check.url,
        status: "loading",
        history: [check.url],
        historyIndex: 0,
        viewport,
        controlOwner: "agent",
        controllerId: null,
        controlGeneration: 0,
        agentCursor: null,
        cursorSeq: 0,
        backend: "http_snapshot",
        frame: null,
        frameSeq: 0,
        consoleLogs: [],
        networkLogs: [],
        lastHtml: "",
        updatedAtMs: Date.now(),
        cdpUnsubscribers: [],
        listeners: new Set()
      }
      sessions.set(makeKey(input.sessionId, id), managed)

      const chrome = await chromiumHost.ensure()
      if (chrome) {
        try {
          await attachCdpSession(chrome, managed)
          await navigateCdpPage(chrome, managed, check.url)
          return toSnapshot(managed)
        } catch {
          // fall back cleanly to HTTP snapshot mode if CDP target attach fails
          managed.backend = "http_snapshot"
        }
      }

      await fetchHttpSnapshot(managed, check.url)
      notify(managed)
      return toSnapshot(managed)
    },

    listSessions: (sessionId) => {
      const out: Array<PreviewSessionSnapshot> = []
      for (const s of sessions.values()) {
        if (sessionId && s.sessionId !== sessionId) continue
        out.push(toSnapshot(s))
      }
      return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    },

    getSession: (sessionId, previewId) => {
      const found = sessions.get(makeKey(sessionId, previewId))
      return found ? toSnapshot(found) : null
    },

    performAction: async (sessionId, previewId, action) => {
      const s = sessions.get(makeKey(sessionId, previewId))
      if (!s) {
        throw new SandboxPreviewError("Preview session not found.", 404, "preview_not_found")
      }
      const chrome = s.backend === "cdp" && s.cdpSessionId ? await chromiumHost.ensure() : null
      const cdpSid = chrome && s.cdpSessionId ? s.cdpSessionId : null

      switch (action.type) {
        case "take_control": {
          s.controlOwner = "human"
          s.controllerId = action.controllerId?.trim() || "viewer"
          s.controlGeneration += 1
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "release_control": {
          s.controlOwner = "agent"
          s.controllerId = null
          s.controlGeneration += 1
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "navigate": {
          assertAgentMayAct(s, action.actor)
          const check = validatePreviewTargetUrl(action.url, {
            blockedPorts: dynamicBlockedPorts,
            allowLoopbackOnly
          })
          if (!check.ok) {
            throw new SandboxPreviewError(check.error, check.status, check.code)
          }
          s.history = [...s.history.slice(0, s.historyIndex + 1), check.url]
          s.historyIndex = s.history.length - 1
          if (chrome && cdpSid) {
            await navigateCdpPage(chrome, s, check.url)
          } else {
            await fetchHttpSnapshot(s, check.url)
            notify(s)
          }
          return { ok: true, session: toSnapshot(s) }
        }
        case "back": {
          assertAgentMayAct(s, action.actor)
          if (s.historyIndex > 0) {
            s.historyIndex -= 1
            const prevUrl = s.history[s.historyIndex]!
            if (chrome && cdpSid) {
              await navigateCdpPage(chrome, s, prevUrl)
            } else {
              await fetchHttpSnapshot(s, prevUrl)
              notify(s)
            }
          }
          return { ok: true, session: toSnapshot(s) }
        }
        case "forward": {
          assertAgentMayAct(s, action.actor)
          if (s.historyIndex < s.history.length - 1) {
            s.historyIndex += 1
            const nextUrl = s.history[s.historyIndex]!
            if (chrome && cdpSid) {
              await navigateCdpPage(chrome, s, nextUrl)
            } else {
              await fetchHttpSnapshot(s, nextUrl)
              notify(s)
            }
          }
          return { ok: true, session: toSnapshot(s) }
        }
        case "reload": {
          assertAgentMayAct(s, action.actor)
          if (chrome && cdpSid) {
            await chrome.cdp.send("Page.reload", { ignoreCache: action.ignoreCache === true }, cdpSid)
            await new Promise((r) => setTimeout(r, 200))
            const shot = await chrome.cdp
              .send<{ readonly data?: string }>("Page.captureScreenshot", { format: "jpeg", quality: 75 }, cdpSid)
              .catch(() => null)
            if (shot?.data) {
              s.frameSeq += 1
              s.frame = {
                dataBase64: shot.data,
                mimeType: "image/jpeg",
                width: s.viewport.width,
                height: s.viewport.height,
                seq: s.frameSeq,
                timestampMs: Date.now()
              }
            }
            notify(s)
          } else {
            await fetchHttpSnapshot(s, s.url)
            notify(s)
          }
          return { ok: true, session: toSnapshot(s) }
        }
        case "viewport": {
          assertAgentMayAct(s, action.actor)
          s.viewport = resolvePreviewViewport({
            mode: action.mode,
            ...(action.width !== undefined ? { width: action.width } : {}),
            ...(action.height !== undefined ? { height: action.height } : {}),
            ...(action.rotated !== undefined ? { rotated: action.rotated } : {})
          })
          if (chrome && cdpSid) {
            await applyCdpViewport(chrome, cdpSid, s.viewport)
            const shot = await chrome.cdp
              .send<{ readonly data?: string }>("Page.captureScreenshot", { format: "jpeg", quality: 75 }, cdpSid)
              .catch(() => null)
            if (shot?.data) {
              s.frameSeq += 1
              s.frame = {
                dataBase64: shot.data,
                mimeType: "image/jpeg",
                width: s.viewport.width,
                height: s.viewport.height,
                seq: s.frameSeq,
                timestampMs: Date.now()
              }
            }
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "rotate": {
          assertAgentMayAct(s, action.actor)
          s.viewport = rotatePreviewViewport(s.viewport)
          if (chrome && cdpSid) {
            await applyCdpViewport(chrome, cdpSid, s.viewport)
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "move": {
          assertAgentMayAct(s, action.actor)
          if (action.actor === "agent") {
            updateAgentCursor(s, "move", action.x, action.y)
          }
          if (chrome && cdpSid) {
            await chrome.cdp.send(
              "Input.dispatchMouseEvent",
              { type: "mouseMoved", x: action.x, y: action.y },
              cdpSid
            )
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "click": {
          assertAgentMayAct(s, action.actor)
          let clickX = action.x ?? Math.round(s.viewport.width / 2)
          let clickY = action.y ?? Math.round(s.viewport.height / 2)
          if (action.selector && chrome && cdpSid) {
            const evalRes = await chrome.cdp
              .send<{ readonly result?: { readonly value?: { readonly x: number; readonly y: number } | null } }>(
                "Runtime.evaluate",
                {
                  expression: `(() => { const el = document.querySelector(${JSON.stringify(action.selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
                  returnByValue: true
                },
                cdpSid
              )
              .catch(() => null)
            if (evalRes?.result?.value) {
              clickX = evalRes.result.value.x
              clickY = evalRes.result.value.y
            }
          }
          if (action.actor === "agent") {
            updateAgentCursor(s, "click", clickX, clickY, action.selector)
          }
          if (chrome && cdpSid) {
            const button = action.button ?? "left"
            const clickCount = action.clickCount ?? 1
            await chrome.cdp.send(
              "Input.dispatchMouseEvent",
              { type: "mouseMoved", x: clickX, y: clickY },
              cdpSid
            )
            await chrome.cdp.send(
              "Input.dispatchMouseEvent",
              { type: "mousePressed", x: clickX, y: clickY, button, clickCount },
              cdpSid
            )
            await chrome.cdp.send(
              "Input.dispatchMouseEvent",
              { type: "mouseReleased", x: clickX, y: clickY, button, clickCount },
              cdpSid
            )
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "wheel": {
          assertAgentMayAct(s, action.actor)
          if (chrome && cdpSid) {
            await chrome.cdp.send(
              "Input.dispatchMouseEvent",
              {
                type: "mouseWheel",
                x: action.x,
                y: action.y,
                deltaX: action.deltaX,
                deltaY: action.deltaY
              },
              cdpSid
            )
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "type": {
          assertAgentMayAct(s, action.actor)
          if (action.actor === "agent") {
            const cx = s.agentCursor?.x ?? Math.round(s.viewport.width / 2)
            const cy = s.agentCursor?.y ?? Math.round(s.viewport.height / 2)
            updateAgentCursor(s, "type", cx, cy, action.selector)
          }
          if (chrome && cdpSid) {
            if (action.selector) {
              await chrome.cdp
                .send(
                  "Runtime.evaluate",
                  {
                    expression: `(() => { const el = document.querySelector(${JSON.stringify(action.selector)}); if (el && typeof el.focus === "function") el.focus(); })()`,
                    returnByValue: true
                  },
                  cdpSid
                )
                .catch(() => undefined)
            }
            await chrome.cdp.send("Input.insertText", { text: action.text }, cdpSid)
            if (action.submit) {
              await chrome.cdp.send(
                "Input.dispatchKeyEvent",
                { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
                cdpSid
              )
              await chrome.cdp.send(
                "Input.dispatchKeyEvent",
                { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 },
                cdpSid
              )
            }
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "key": {
          assertAgentMayAct(s, action.actor)
          if (chrome && cdpSid) {
            await chrome.cdp.send(
              "Input.dispatchKeyEvent",
              { type: "keyDown", key: action.key, ...(action.code ? { code: action.code } : {}) },
              cdpSid
            )
            await chrome.cdp.send(
              "Input.dispatchKeyEvent",
              { type: "keyUp", key: action.key, ...(action.code ? { code: action.code } : {}) },
              cdpSid
            )
          }
          notify(s)
          return { ok: true, session: toSnapshot(s) }
        }
        case "pick": {
          let picked: PickedElementInfo
          if (chrome && cdpSid) {
            const evalRes = await chrome.cdp
              .send<{ readonly result?: { readonly value?: PickedElementInfo | null } }>(
                "Runtime.evaluate",
                {
                  expression: buildElementPickerExpression({
                    x: action.x,
                    y: action.y,
                    selector: action.selector
                  }),
                  returnByValue: true
                },
                cdpSid
              )
              .catch(() => null)
            picked =
              evalRes?.result?.value ??
              pickFromRawHtmlFallback(s.lastHtml, s.url, action.selector)
          } else {
            picked = pickFromRawHtmlFallback(s.lastHtml, s.url, action.selector)
          }
          return { ok: true, session: toSnapshot(s), picked }
        }
        case "screenshot": {
          if (chrome && cdpSid) {
            const shot = await chrome.cdp
              .send<{ readonly data?: string }>(
                "Page.captureScreenshot",
                { format: "png" },
                cdpSid
              )
              .catch(() => null)
            if (shot?.data) {
              s.frameSeq += 1
              s.frame = {
                dataBase64: shot.data,
                mimeType: "image/png",
                width: s.viewport.width,
                height: s.viewport.height,
                seq: s.frameSeq,
                timestampMs: Date.now()
              }
              notify(s)
            }
          }
          const screenshot: PreviewFrameSnapshot = s.frame ?? {
            dataBase64: FALLBACK_PIXEL_PNG_BASE64,
            mimeType: "image/png",
            width: s.viewport.width,
            height: s.viewport.height,
            seq: s.frameSeq,
            timestampMs: Date.now()
          }
          return { ok: true, session: toSnapshot(s), screenshot }
        }
      }
    },

    closeSession: async (sessionId, previewId) => {
      const key = makeKey(sessionId, previewId)
      const s = sessions.get(key)
      if (!s) return false
      sessions.delete(key)
      s.status = "closed"
      for (const unsub of s.cdpUnsubscribers) unsub()
      s.cdpUnsubscribers.length = 0
      if (s.cdpTargetId || s.cdpBrowserContextId) {
        const chrome = await chromiumHost.ensure().catch(() => null)
        if (chrome) {
          if (s.cdpTargetId) {
            await chrome.cdp
              .send("Target.closeTarget", { targetId: s.cdpTargetId })
              .catch(() => undefined)
          }
          if (s.cdpBrowserContextId) {
            await chrome.cdp
              .send("Target.disposeBrowserContext", { browserContextId: s.cdpBrowserContextId })
              .catch(() => undefined)
          }
        }
      }
      notify(s)
      s.listeners.clear()
      return true
    },

    subscribe: (sessionId, previewId, listener) => {
      const s = sessions.get(makeKey(sessionId, previewId))
      if (!s) return () => {}
      s.listeners.add(listener)
      return () => {
        s.listeners.delete(listener)
      }
    },

    verifyHtmlRender: async (input) => {
      const validation = validateHtmlRenderSource(input.html)
      if (!validation.ok) {
        throw new SandboxPreviewError(validation.error, 400, validation.code)
      }
      const { html: htmlWithAssets, inlinedAssets } = await inlineWorkspaceAssetsIntoHtml(
        input.html,
        input.allowedRootDir,
        input.assets
      )
      const preparedHtml = prepareMonochromeHtmlRenderDocument(htmlWithAssets, {
        theme: input.theme ?? "dark"
      })
      const id = `hr_${randomBytes(6).toString("hex")}`
      const title =
        (input.title ?? "").trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "Visual Reply"
      const requestedWidth = Math.max(240, Math.min(1200, Math.round(input.width ?? 720)))
      let measuredHeight = clampHtmlRenderHeight(input.height ?? HTML_RENDER_DEFAULT_HEIGHT)
      let verifiedBy: "chromium" | "static" = "static"
      const consoleErrors: Array<string> = []

      const chrome = await chromiumHost.ensure()
      if (chrome) {
        let targetId: string | null = null
        const unsubs: Array<() => void> = []
        try {
          const created = await chrome.cdp.send<{ readonly targetId: string }>(
            "Target.createTarget",
            { url: "about:blank" }
          )
          targetId = created.targetId
          const attached = await chrome.cdp.send<{ readonly sessionId: string }>(
            "Target.attachToTarget",
            { targetId, flatten: true }
          )
          const cdpSid = attached.sessionId
          await chrome.cdp.send("Page.enable", {}, cdpSid)
          await chrome.cdp.send("Runtime.enable", {}, cdpSid)
          await chrome.cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, cdpSid)
          await chrome.cdp.send(
            "Emulation.setDeviceMetricsOverride",
            { width: requestedWidth, height: 600, deviceScaleFactor: 1, mobile: false },
            cdpSid
          )

          // Block ALL external network requests during html_render verification
          unsubs.push(
            chrome.cdp.on("Fetch.requestPaused", (params, eventSid) => {
              if (eventSid !== cdpSid) return
              const requestId = typeof params["requestId"] === "string" ? params["requestId"] : ""
              const reqObj = params["request"] as Record<string, unknown> | undefined
              const reqUrl = typeof reqObj?.["url"] === "string" ? reqObj["url"] : ""
              if (!requestId) return
              if (reqUrl.startsWith("data:") || reqUrl === "about:blank") {
                void chrome.cdp.send("Fetch.continueRequest", { requestId }, cdpSid).catch(() => undefined)
              } else {
                consoleErrors.push(`Blocked external request: ${reqUrl}`)
                void chrome.cdp
                  .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, cdpSid)
                  .catch(() => undefined)
              }
            }),
            chrome.cdp.on("Runtime.exceptionThrown", (params, eventSid) => {
              if (eventSid !== cdpSid) return
              const details = params["exceptionDetails"] as Record<string, unknown> | undefined
              const exc = details?.["exception"] as Record<string, unknown> | undefined
              const msg = String(exc?.["description"] ?? details?.["text"] ?? "Runtime error")
              if (consoleErrors.length < 20) consoleErrors.push(msg.slice(0, 300))
            }),
            chrome.cdp.on("Runtime.consoleAPICalled", (params, eventSid) => {
              if (eventSid !== cdpSid) return
              if (params["type"] !== "error") return
              const args = Array.isArray(params["args"]) ? params["args"] : []
              const msg = args
                .map((a) =>
                  typeof a === "object" && a !== null
                    ? String((a as Record<string, unknown>)["value"] ?? (a as Record<string, unknown>)["description"] ?? "")
                    : ""
                )
                .filter(Boolean)
                .join(" ")
              if (msg && consoleErrors.length < 20) consoleErrors.push(msg.slice(0, 300))
            })
          )

          const frameTree = await chrome.cdp.send<{ readonly frameTree: { readonly frame: { readonly id: string } } }>(
            "Page.getFrameTree",
            {},
            cdpSid
          )
          await chrome.cdp.send(
            "Page.setDocumentContent",
            { frameId: frameTree.frameTree.frame.id, html: preparedHtml },
            cdpSid
          )
          await new Promise((r) => setTimeout(r, 120))
          const evalHeight = await chrome.cdp.send<{ readonly result?: { readonly value?: unknown } }>(
            "Runtime.evaluate",
            {
              expression:
                "Math.ceil(Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement.getBoundingClientRect().height))",
              returnByValue: true
            },
            cdpSid
          )
          if (typeof evalHeight.result?.value === "number" && evalHeight.result.value > 0) {
            measuredHeight = clampHtmlRenderHeight(evalHeight.result.value)
          }
          verifiedBy = "chromium"
        } catch {
          verifiedBy = "static"
        } finally {
          for (const u of unsubs) u()
          if (targetId) {
            await chrome.cdp.send("Target.closeTarget", { targetId }).catch(() => undefined)
          }
        }
      }

      return {
        id,
        title,
        html: preparedHtml,
        height: measuredHeight,
        width: requestedWidth,
        verified: true,
        verifiedBy,
        consoleErrors,
        inlinedAssets,
        csp: buildHtmlRenderCsp(),
        createdAtMs: Date.now()
      }
    },

    getBlockedPorts: () => new Set(dynamicBlockedPorts),

    dispose: async () => {
      for (const s of sessions.values()) {
        for (const unsub of s.cdpUnsubscribers) unsub()
        s.listeners.clear()
      }
      sessions.clear()
      await chromiumHost.dispose()
    }
  }
}

// ---- Sandbox Bridge HTTP Request Handler (`/sessions/:id/preview/*`) ----

const readJsonBody = (req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let total = 0
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > maxBytes) {
        reject(new SandboxPreviewError("Request body too large.", 413, "invalid_url"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim()
      if (!raw) {
        resolve({})
        return
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          reject(new SandboxPreviewError("Expected JSON object body.", 400, "invalid_url"))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch {
        reject(new SandboxPreviewError("Invalid JSON request body.", 400, "invalid_url"))
      }
    })
    req.on("error", (err) => reject(err))
  })

const writeJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  })
  res.end(JSON.stringify(payload))
}

const SANDBOX_PREVIEW_PREFIX_RE =
  /^\/sessions\/([^/]+)\/preview(?:\/(servers|sessions|html-render)(?:\/([a-zA-Z0-9._-]+)(?:\/(action|stream))?)?)?$/

export const handleSandboxPreviewRequest = async (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  opts: {
    readonly manager: SandboxPreviewManager
    readonly resolveSessionCwd: (sessionId: string) => string | undefined
    readonly getSessionUid?: ((sessionId: string) => number | undefined) | undefined
    readonly assertSessionAccount?: ((req: http.IncomingMessage, sessionId: string) => { readonly ok: boolean; readonly error?: string }) | undefined
  }
): Promise<boolean> => {
  let url: URL
  try {
    url = new URL(req.url ?? "/", "http://127.0.0.1")
  } catch {
    return false
  }
  const match = SANDBOX_PREVIEW_PREFIX_RE.exec(url.pathname)
  if (!match) return false

  const sessionId = match[1]!
  const resource = match[2] ?? ""
  const previewId = match[3]
  const subAction = match[4]

  if (!isValidWorkspaceSessionId(sessionId)) {
    writeJson(res, 400, { error: "Invalid session id", code: "session_required" })
    return true
  }
  if (opts.assertSessionAccount) {
    const check = opts.assertSessionAccount(req, sessionId)
    if (!check.ok) {
      writeJson(res, 403, { error: check.error ?? "Session belongs to a different account", code: "forbidden" })
      return true
    }
  }

  try {
    if (req.method === "GET" && resource === "servers") {
      const ownerUid = opts.getSessionUid?.(sessionId)
      const servers = await opts.manager.discoverServers(
        ownerUid !== undefined ? { ownerUid } : undefined
      )
      writeJson(res, 200, { ok: true, servers })
      return true
    }

    if (req.method === "GET" && resource === "sessions" && !previewId) {
      const list = opts.manager.listSessions(sessionId)
      writeJson(res, 200, { ok: true, sessions: list })
      return true
    }

    if (req.method === "POST" && resource === "sessions" && !previewId) {
      const body = await readJsonBody(req)
      const targetUrl = typeof body["url"] === "string" ? body["url"] : ""
      const viewportRaw =
        typeof body["viewport"] === "object" && body["viewport"] !== null
          ? (body["viewport"] as Partial<PreviewViewport>)
          : undefined
      const opened = await opts.manager.openSession({
        sessionId,
        url: targetUrl,
        ...(viewportRaw ? { viewport: viewportRaw } : {})
      })
      writeJson(res, 200, { ok: true, session: opened })
      return true
    }

    if (req.method === "GET" && resource === "sessions" && previewId && !subAction) {
      const found = opts.manager.getSession(sessionId, previewId)
      if (!found) {
        writeJson(res, 404, { error: "Preview session not found", code: "preview_not_found" })
        return true
      }
      writeJson(res, 200, { ok: true, session: found })
      return true
    }

    if (req.method === "GET" && resource === "sessions" && previewId && subAction === "stream") {
      const found = opts.manager.getSession(sessionId, previewId)
      if (!found) {
        writeJson(res, 404, { error: "Preview session not found", code: "preview_not_found" })
        return true
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no"
      })
      res.write(`event: snapshot\ndata: ${JSON.stringify(found)}\n\n`)
      const unsub = opts.manager.subscribe(sessionId, previewId, (snap) => {
        if (res.writableEnded || res.destroyed) return
        res.write(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`)
      })
      const ping = setInterval(() => {
        if (res.writableEnded || res.destroyed) return
        res.write(": ping\n\n")
      }, 15_000)
      ping.unref()
      const cleanup = () => {
        clearInterval(ping)
        unsub()
      }
      req.on("close", cleanup)
      res.on("close", cleanup)
      return true
    }

    if (req.method === "POST" && resource === "sessions" && previewId && subAction === "action") {
      const body = await readJsonBody(req)
      const result = await opts.manager.performAction(
        sessionId,
        previewId,
        body as unknown as PreviewActionRequest
      )
      writeJson(res, 200, result)
      return true
    }

    if (req.method === "DELETE" && resource === "sessions" && previewId && !subAction) {
      const closed = await opts.manager.closeSession(sessionId, previewId)
      writeJson(res, closed ? 200 : 404, closed ? { ok: true, closed: true } : { error: "Preview session not found", code: "preview_not_found" })
      return true
    }

    if (req.method === "POST" && resource === "html-render") {
      const body = await readJsonBody(req)
      const html = typeof body["html"] === "string" ? body["html"] : ""
      const title = typeof body["title"] === "string" ? body["title"] : undefined
      const height = typeof body["height"] === "number" ? body["height"] : undefined
      const width = typeof body["width"] === "number" ? body["width"] : undefined
      const theme = body["theme"] === "light" ? "light" : "dark"
      const assets = Array.isArray(body["assets"])
        ? body["assets"].filter((a): a is string => typeof a === "string")
        : undefined
      const artifact = await opts.manager.verifyHtmlRender({
        html,
        ...(title !== undefined ? { title } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(width !== undefined ? { width } : {}),
        theme,
        allowedRootDir: opts.resolveSessionCwd(sessionId),
        ...(assets ? { assets } : {})
      })
      writeJson(res, 200, { ok: true, artifact })
      return true
    }

    writeJson(res, 405, { error: "Method not allowed", code: "invalid_url" })
    return true
  } catch (err) {
    if (err instanceof SandboxPreviewError) {
      writeJson(res, err.status, { error: err.message, code: err.code })
      return true
    }
    writeJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
      code: "upstream_error"
    })
    return true
  }
}

// ---- Isolated External Authenticated Browser Mode (`mode: "authenticated_external"`, #50 / ADE-2) ----
//
// Strictly separated from loopback dev-server preview above (which remains 100% loopback-locked!).
// Zero `effect` imports — runs directly under Node 24 `--experimental-strip-types`.

export interface ExternalAuthBrowserPolicy {
  readonly mode: "authenticated_external"
  readonly accountId: string
  readonly sessionId: string
  readonly origin: string
  readonly grantedOrigins: ReadonlyArray<string>
  readonly managedPolicy?: ExternalBrowserPolicyOptions | undefined
}

export interface CreateExternalAuthBrowserPolicyInput {
  readonly accountId: string
  readonly sessionId: string
  readonly origin: string
  readonly grantedOrigins?: ReadonlyArray<string> | undefined
  readonly managedPolicy?: ExternalBrowserPolicyOptions | undefined
}

/**
 * Constructs an isolated `mode: "authenticated_external"` policy after validating that
 * every origin is a public `https://` origin (rejecting loopback, RFC1918, IPv6 ULA,
 * cloud metadata, embedded credentials, and non-HTTPS schemes) and passes ManagedPolicy.
 */
export const createExternalAuthBrowserPolicy = (
  input: CreateExternalAuthBrowserPolicyInput
): ExternalAuthBrowserPolicy => {
  const accountId = input.accountId.trim()
  const sessionId = input.sessionId.trim()
  if (accountId.length === 0 || sessionId.length === 0) {
    throw new SandboxPreviewError(
      "External authenticated browser policy requires non-empty accountId and sessionId.",
      400,
      "invalid_url"
    )
  }
  const primary = normalizeExternalBrowserOrigin(input.origin)
  if (!primary.ok) {
    throw new SandboxPreviewError(primary.error, primary.status, "ssrf_blocked")
  }
  const primaryPol = isBrowserOriginAllowedByManagedPolicy(primary.origin, input.managedPolicy)
  if (!primaryPol.allowed) {
    throw new SandboxPreviewError(primaryPol.reason, 403, "forbidden")
  }

  const granted = new Set<string>([primary.origin])
  for (const extra of input.grantedOrigins ?? []) {
    const check = normalizeExternalBrowserOrigin(extra)
    if (!check.ok) {
      throw new SandboxPreviewError(check.error, check.status, "ssrf_blocked")
    }
    const pol = isBrowserOriginAllowedByManagedPolicy(check.origin, input.managedPolicy)
    if (!pol.allowed) {
      throw new SandboxPreviewError(pol.reason, 403, "forbidden")
    }
    granted.add(check.origin)
  }

  return Object.freeze({
    mode: "authenticated_external" as const,
    accountId,
    sessionId,
    origin: primary.origin,
    grantedOrigins: Object.freeze([...granted]),
    ...(input.managedPolicy !== undefined ? { managedPolicy: input.managedPolicy } : {})
  })
}

/**
 * Validates navigation in isolated `authenticated_external` mode against HTTPS-only,
 * SSRF/private/loopback/metadata denylist, ManagedPolicy, and explicit user origin grants.
 */
export const validateExternalAuthBrowserNavigation = (
  policy: ExternalAuthBrowserPolicy,
  rawUrl: string
): ExternalBrowserOriginResult => {
  if (policy.mode !== "authenticated_external") {
    return {
      ok: false,
      status: 403,
      code: "policy_blocked",
      error: "Invalid browser policy mode for external authenticated navigation."
    }
  }
  return validateExternalBrowserUrl(rawUrl, policy.grantedOrigins, policy.managedPolicy)
}

export type ExternalAuthActionGuardResult =
  | {
      readonly status: "allowed"
      readonly classification: BrowserActionRiskClassification
      readonly targetUrl?: string | undefined
    }
  | {
      readonly status: "approval_required"
      readonly classification: BrowserActionRiskClassification
      readonly origin: string
      readonly targetUrl?: string | undefined
      readonly reason: string
    }

/**
 * Enforces Human-Supremacy write-action approval guard + SSRF/origin validation
 * inside an isolated `authenticated_external` browser session.
 */
export const guardExternalAuthBrowserAction = (
  policy: ExternalAuthBrowserPolicy,
  action: BrowserActionDescriptor,
  opts?: { readonly approved?: boolean | undefined }
): ExternalAuthActionGuardResult => {
  let targetUrl: string | undefined
  if (action.targetUrl !== undefined && action.targetUrl.trim().length > 0) {
    const navCheck = validateExternalAuthBrowserNavigation(policy, action.targetUrl)
    if (!navCheck.ok) {
      throw new SandboxPreviewError(navCheck.error, navCheck.status, "ssrf_blocked")
    }
    targetUrl = navCheck.url
  }

  const classification = classifyBrowserActionRisk({
    ...action,
    ...(targetUrl !== undefined ? { targetUrl } : {}),
    sessionOrigin: policy.origin
  })

  if (classification.requiresApproval && opts?.approved !== true) {
    return {
      status: "approval_required",
      classification,
      origin: policy.origin,
      ...(targetUrl !== undefined ? { targetUrl } : {}),
      reason: classification.reason
    }
  }

  return {
    status: "allowed",
    classification,
    ...(targetUrl !== undefined ? { targetUrl } : {})
  }
}

export interface CdpCommandSender {
  readonly send: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs?: number
  ) => Promise<T>
}

/**
 * Injects decrypted cookies (and optional origin-scoped localStorage) from a verified
 * `BrowserSessionStorageSnapshot` into a CDP target session, strictly confining cookies
 * to the policy's granted `https://` origins.
 */
export const applyEncryptedCookiesToCdpSession = async (
  cdp: CdpCommandSender,
  cdpSessionId: string,
  policy: ExternalAuthBrowserPolicy,
  snapshot: BrowserSessionStorageSnapshot
): Promise<{ readonly appliedCookies: number; readonly skippedCookies: number; readonly appliedStorageKeys: number }> => {
  const normSnapOrigin = normalizeExternalBrowserOrigin(snapshot.origin)
  if (!normSnapOrigin.ok || normSnapOrigin.origin !== policy.origin) {
    throw new SandboxPreviewError(
      `Snapshot origin "${snapshot.origin}" does not match external auth policy origin "${policy.origin}".`,
      403,
      "forbidden"
    )
  }

  const allowedCookies: Array<Record<string, unknown>> = []
  let skippedCookies = 0

  for (const cookie of snapshot.cookies) {
    if (!isCookieDomainAllowedForOrigins(cookie.domain, policy.grantedOrigins)) {
      skippedCookies += 1
      continue
    }
    allowedCookies.push({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path || "/",
      secure: cookie.secure !== false,
      httpOnly: cookie.httpOnly === true,
      ...(cookie.sameSite !== undefined ? { sameSite: cookie.sameSite } : {}),
      ...(cookie.expires !== undefined ? { expires: cookie.expires } : {})
    })
  }

  if (allowedCookies.length > 0) {
    await cdp.send("Network.enable", {}, cdpSessionId).catch(() => undefined)
    await cdp.send("Network.setCookies", { cookies: allowedCookies }, cdpSessionId)
  }

  let appliedStorageKeys = 0
  if (snapshot.localStorage && Object.keys(snapshot.localStorage).length > 0) {
    const entries = Object.entries(snapshot.localStorage)
    const evalRes = await cdp
      .send<{ readonly result?: { readonly value?: unknown } }>(
        "Runtime.evaluate",
        {
          expression: `(() => { if (location.origin.toLowerCase() !== ${JSON.stringify(policy.origin)}) return 0; const items = ${JSON.stringify(entries)}; let n = 0; for (const [k, v] of items) { localStorage.setItem(k, v); n += 1; } return n; })()`,
          returnByValue: true
        },
        cdpSessionId
      )
      .catch(() => null)
    if (typeof evalRes?.result?.value === "number") {
      appliedStorageKeys = evalRes.result.value
    }
  }

  return {
    appliedCookies: allowedCookies.length,
    skippedCookies,
    appliedStorageKeys
  }
}

/**
 * Exports cookies scoped strictly to `policy.grantedOrigins` from a live CDP session
 * so the caller (`BrowserSessionVault.completeSignIn`) can encrypt and store them.
 * Cookies belonging to ungranted origins are stripped before returning.
 */
export const exportCdpSessionCookies = async (
  cdp: CdpCommandSender,
  cdpSessionId: string,
  policy: ExternalAuthBrowserPolicy
): Promise<BrowserSessionStorageSnapshot> => {
  await cdp.send("Network.enable", {}, cdpSessionId).catch(() => undefined)
  const rawRes = await cdp.send<{
    readonly cookies?: ReadonlyArray<{
      readonly name?: unknown
      readonly value?: unknown
      readonly domain?: unknown
      readonly path?: unknown
      readonly secure?: unknown
      readonly httpOnly?: unknown
      readonly sameSite?: unknown
      readonly expires?: unknown
    }>
  }>("Network.getCookies", { urls: [...policy.grantedOrigins] }, cdpSessionId)

  const cookies: Array<BrowserSessionCookie> = []
  for (const raw of rawRes.cookies ?? []) {
    const name = typeof raw.name === "string" ? raw.name.trim() : ""
    const value = typeof raw.value === "string" ? raw.value : ""
    const domain = typeof raw.domain === "string" ? raw.domain.trim().toLowerCase() : ""
    const cookiePath = typeof raw.path === "string" && raw.path.trim().length > 0 ? raw.path.trim() : "/"
    if (name.length === 0 || domain.length === 0) continue
    if (!isCookieDomainAllowedForOrigins(domain, policy.grantedOrigins)) continue
    const sameSite =
      raw.sameSite === "Strict" || raw.sameSite === "Lax" || raw.sameSite === "None"
        ? raw.sameSite
        : undefined
    cookies.push({
      name,
      value,
      domain,
      path: cookiePath,
      ...(typeof raw.secure === "boolean" ? { secure: raw.secure } : {}),
      ...(typeof raw.httpOnly === "boolean" ? { httpOnly: raw.httpOnly } : {}),
      ...(sameSite !== undefined ? { sameSite } : {}),
      ...(typeof raw.expires === "number" && Number.isFinite(raw.expires) && raw.expires > 0
        ? { expires: raw.expires }
        : {})
    })
  }

  return {
    version: 1,
    origin: policy.origin,
    cookies,
    capturedAtMs: Date.now()
  }
}
