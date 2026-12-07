// Firm reason: 6 (Electron custom protocol `oa-artifact://` & off-thread worker_threads HTML/CSP streaming rewriter #14271).
/**
 * Sandboxed `oa-artifact://` Custom Protocol, Versioned Artifact Store & Off-Thread HTML/CSP Rewriter (#14271).
 *
 * Serves `artifact_create` / `artifact_update` interactive HTML, SVG, and Mermaid previews from
 * an isolated `oa-artifact://preview/<artifactId>?v=<version>` origin with:
 * - Off-main-thread `worker_threads` streaming HTML sanitization & strict CSP injection
 * - Zero access to `window.electron`, `window.OpenAgentsDesktop`, or main-renderer cookies/storage
 * - Versioned `v1..vN` snapshots and `Preview | Code` source inspection
 */
import { buildThemedBaseStyleTag, DARKLIT_TOKENS } from "@openagentsinc/ui/tokens"
import { protocol } from "electron"
import fs from "node:fs"
import { Worker } from "node:worker_threads"
import { ARTIFACT_HOST, ARTIFACT_PROTOCOL } from "../../shared/ipc.ts"
import { verifyArtifactFrameProcessIsolation } from "../security/artifactFrameAndTls.ts"
import { RENDERER_HOST, RENDERER_PROTOCOL } from "../windows/scheme.ts"

export type DesktopArtifactKind = "html" | "svg" | "mermaid" | "markdown" | "code"

export interface DesktopArtifactVersion {
  readonly version: number
  readonly title: string
  readonly kind: DesktopArtifactKind
  readonly language?: string | undefined
  readonly rawSource: string
  readonly rewrittenHtml: string
  readonly createdAtMs: number
}

export interface DesktopArtifactRecord {
  readonly id: string
  readonly latestVersion: number
  readonly versions: ReadonlyArray<DesktopArtifactVersion>
}

export const buildArtifactSandboxCsp = (options?: {
  readonly forMeta?: boolean | undefined
}): string => {
  const directives: Array<string> = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "media-src data: blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ]
  if (!options?.forMeta) {
    directives.push(
      `frame-ancestors ${RENDERER_PROTOCOL}://${RENDERER_HOST} http://127.0.0.1:* http://localhost:* https://openagents.com https://staging.openagents.com`
    )
  }
  return directives.join("; ")
}

const ARTIFACT_REWRITER_WORKER_SOURCE = `
const { parentPort } = require("node:worker_threads");

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function renderOfflineMermaidSvg(source) {
  const lines = String(source || "")
    .split(/\\r?\\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("%%"));
  const header = lines[0] || "flowchart TD";
  const edges = [];
  const nodes = new Map();
  const ensureNode = (id, label) => {
    const cleanId = id.trim();
    if (!nodes.has(cleanId)) {
      nodes.set(cleanId, (label || cleanId).trim());
    }
    return cleanId;
  };
  for (const line of lines.slice(1)) {
    const m = /^([A-Za-z0-9_.-]+)(?:\\["?([^"\\]]+)"?\\])?\\s*--+>?\\s*(?:\\|([^|]+)\\|\\s*)?([A-Za-z0-9_.-]+)(?:\\["?([^"\\]]+)"?\\])?/.exec(line);
    if (m) {
      const from = ensureNode(m[1], m[2]);
      const to = ensureNode(m[4], m[5]);
      edges.push({ from, to, label: (m[3] || "").trim() });
    }
  }
  if (nodes.size === 0) {
    ensureNode("diagram", header);
  }
  const entries = Array.from(nodes.entries());
  const width = 640;
  const rowH = 74;
  const height = Math.max(160, entries.length * rowH + 40);
  const pos = new Map();
  let svgNodes = "";
  entries.forEach(([id, label], idx) => {
    const y = 24 + idx * rowH;
    pos.set(id, { x: width / 2, y: y + 22 });
    svgNodes += '<g class="oa-mmd-node" data-node-id="' + escapeHtml(id) + '">' +
      '<rect x="170" y="' + y + '" width="300" height="44" rx="8" fill="${DARKLIT_TOKENS.surface2}" stroke="${DARKLIT_TOKENS.hairlineStrong}" stroke-width="1" />' +
      '<text x="320" y="' + (y + 27) + '" text-anchor="middle" fill="${DARKLIT_TOKENS.inkPrimary}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13">' +
      escapeHtml(label) + "</text></g>";
  });
  let svgEdges = "";
  edges.forEach((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) return;
    svgEdges += '<line x1="' + a.x + '" y1="' + (a.y + 22) + '" x2="' + b.x + '" y2="' + (b.y - 22) +
      '" stroke="${DARKLIT_TOKENS.inkMuted}" stroke-width="1.25" marker-end="url(#oa-arrow)" />';
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + " " + height +
    '" width="100%" height="' + height + '" role="img" aria-label="Mermaid diagram">' +
    '<defs><marker id="oa-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
    '<path d="M 0 0 L 10 5 L 0 10 z" fill="${DARKLIT_TOKENS.inkMuted}"/></marker></defs>' +
    svgEdges + svgNodes + "</svg>";
}

function stripDangerousConstructsStreaming(rawHtml) {
  let out = String(rawHtml || "");
  // Strip any attacker-supplied <meta http-equiv="Content-Security-Policy" ...>, <base>, <object>, <embed>, <applet>, <iframe>
  out = out.replace(/<meta\\b[^>]*http-equiv\\s*=\\s*["']?content-security-policy["']?[^>]*>/gi, "");
  out = out.replace(/<base\\b[^>]*>/gi, "");
  out = out.replace(/<(?:object|embed|applet|iframe|frame|frameset)\\b[\\s\\S]*?<\\/(?:object|embed|applet|iframe|frame|frameset)>/gi, "");
  out = out.replace(/<(?:object|embed|applet|iframe|frame|frameset)\\b[^>]*\\/?>/gi, "");
  // Strip external <script src="..."> tags and external <link rel="stylesheet" href="http..."> tags
  out = out.replace(/<script\\b[^>]*\\bsrc\\s*=\\s*["']?(?:https?:|\\/\\/|openagents:|file:)[^>]*>[\\s\\S]*?<\\/script>/gi, "");
  out = out.replace(/<link\\b[^>]*\\bhref\\s*=\\s*["']?(?:https?:|\\/\\/|openagents:|file:)[^>]*>/gi, "");
  return out;
}

function rewritePayload({ kind, title, rawSource, cspMeta }) {
  const safeTitle = escapeHtml(title || "Artifact Preview");
  const metaTag = '<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="' + escapeHtml(cspMeta) + '" />';
  const lockBootstrap = '<script>(function(){try{Object.defineProperty(window,"electron",{value:undefined,configurable:false,writable:false});Object.defineProperty(window,"OpenAgentsDesktop",{value:undefined,configurable:false,writable:false});}catch(_){}})();<\\/script>';
  // Documents we write in full (SVG, Mermaid, source views): the page never scrolls or bounces, body is the one scroller.
  const chromeStyle = ${JSON.stringify(buildThemedBaseStyleTag({ bodyPadding: "16px", fixedViewport: true }))};
  // A fragment we wrap may carry its own scripts, so it keeps document scrolling. Black ground, no bounce.
  const baseStyle = ${JSON.stringify(buildThemedBaseStyleTag({ bodyPadding: "16px" }))};
  // A complete third-party document keeps its own styles. It gets a black backdrop and no bounce, placed first so its styles win.
  const frameBackdrop = ${JSON.stringify(`<style id="oa-frame-backdrop">html{overscroll-behavior:none;background:${DARKLIT_TOKENS.void};}</style>`)};

  if (kind === "svg") {
    const cleanedSvg = stripDangerousConstructsStreaming(rawSource).replace(/<script\\b[\\s\\S]*?<\\/script>/gi, "");
    return "<!DOCTYPE html><html><head>" + metaTag + "<title>" + safeTitle + "</title>" + chromeStyle + lockBootstrap + "</head><body>" + cleanedSvg + "</body></html>";
  }
  if (kind === "mermaid") {
    const svg = renderOfflineMermaidSvg(rawSource);
    return "<!DOCTYPE html><html><head>" + metaTag + "<title>" + safeTitle + "</title>" + chromeStyle + lockBootstrap + "</head><body>" + svg + "</body></html>";
  }
  if (kind === "markdown" || kind === "code") {
    return "<!DOCTYPE html><html><head>" + metaTag + "<title>" + safeTitle + "</title>" + chromeStyle + lockBootstrap + "</head><body><pre><code>" + escapeHtml(rawSource) + "</code></pre></body></html>";
  }

  // Interactive HTML artifact
  const sanitized = stripDangerousConstructsStreaming(rawSource);
  const headInjection = metaTag + frameBackdrop + lockBootstrap;
  if (/<head\\b[^>]*>/i.test(sanitized)) {
    return sanitized.replace(/<head\\b[^>]*>/i, (m) => m + headInjection);
  }
  if (/<html\\b[^>]*>/i.test(sanitized)) {
    return sanitized.replace(/<html\\b[^>]*>/i, (m) => m + "<head>" + headInjection + "</head>");
  }
  return "<!DOCTYPE html><html><head>" + metaTag + lockBootstrap + "<title>" + safeTitle + "</title>" + baseStyle + "</head><body>" + sanitized + "</body></html>";
}

parentPort.on("message", (msg) => {
  try {
    const html = rewritePayload(msg);
    parentPort.postMessage({ id: msg.id, ok: true, html });
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err) });
  }
});
`

export class OffThreadArtifactRewriter {
  private worker: Worker | null = null
  private nextReqId = 1
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (html: string) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()

  private ensureWorker(): Worker {
    if (this.worker) return this.worker
    const w = new Worker(ARTIFACT_REWRITER_WORKER_SOURCE, { eval: true })
    w.unref()
    w.on(
      "message",
      (msg: { readonly id: number; readonly ok: boolean; readonly html?: string; readonly error?: string }) => {
        const waiter = this.pending.get(msg.id)
        if (!waiter) return
        this.pending.delete(msg.id)
        clearTimeout(waiter.timer)
        if (msg.ok && typeof msg.html === "string") {
          waiter.resolve(msg.html)
        } else {
          waiter.reject(new Error(msg.error ?? "Artifact HTML rewrite failed."))
        }
      }
    )
    w.on("error", (err) => {
      this.worker = null
      for (const [, entry] of this.pending.entries()) {
        clearTimeout(entry.timer)
        entry.reject(err instanceof Error ? err : new Error(String(err)))
      }
      this.pending.clear()
    })
    w.on("exit", () => {
      this.worker = null
    })
    this.worker = w
    return w
  }

  async rewrite(input: {
    readonly kind: DesktopArtifactKind
    readonly title: string
    readonly rawSource: string
    readonly timeoutMs?: number | undefined
  }): Promise<string> {
    const worker = this.ensureWorker()
    const id = this.nextReqId++
    const timeoutMs = Math.max(200, input.timeoutMs ?? 5_000)
    const cspMeta = buildArtifactSandboxCsp({ forMeta: true })
    return await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Artifact off-thread rewrite timed out after ${timeoutMs} ms.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      worker.postMessage({
        id,
        kind: input.kind,
        title: input.title,
        rawSource: input.rawSource,
        cspMeta
      })
    })
  }

  async dispose(): Promise<void> {
    const w = this.worker
    this.worker = null
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(new Error("OffThreadArtifactRewriter disposed."))
    }
    this.pending.clear()
    if (w) {
      await w.terminate()
    }
  }
}

export class DesktopArtifactStore {
  private readonly records = new Map<string, Array<DesktopArtifactVersion>>()
  private readonly rewriter: OffThreadArtifactRewriter

  constructor(rewriter = new OffThreadArtifactRewriter()) {
    this.rewriter = rewriter
  }

  private normalizeArtifactId(rawId: string): string {
    const cleaned = rawId.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
    if (!cleaned) {
      throw new Error("Artifact ID must be non-empty.")
    }
    return cleaned.slice(0, 96)
  }

  async createOrUpdate(input: {
    readonly id: string
    readonly title: string
    readonly kind: DesktopArtifactKind
    readonly rawSource: string
    readonly language?: string | undefined
  }): Promise<{
    readonly record: DesktopArtifactRecord
    readonly version: DesktopArtifactVersion
    readonly previewUrl: string
  }> {
    const id = this.normalizeArtifactId(input.id)
    const rewrittenHtml = await this.rewriter.rewrite({
      kind: input.kind,
      title: input.title,
      rawSource: input.rawSource
    })
    const list = this.records.get(id) ?? []
    const versionNum = list.length + 1
    const snap: DesktopArtifactVersion = {
      version: versionNum,
      title: input.title.trim() || id,
      kind: input.kind,
      ...(input.language ? { language: input.language } : {}),
      rawSource: input.rawSource,
      rewrittenHtml,
      createdAtMs: Date.now()
    }
    list.push(snap)
    this.records.set(id, list)
    const record: DesktopArtifactRecord = {
      id,
      latestVersion: versionNum,
      versions: [...list]
    }
    return {
      record,
      version: snap,
      previewUrl: formatArtifactPreviewUrl(id, versionNum)
    }
  }

  getRecord(rawId: string): DesktopArtifactRecord | null {
    const id = rawId.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
    const list = this.records.get(id)
    if (!list || list.length === 0) return null
    return {
      id,
      latestVersion: list[list.length - 1]!.version,
      versions: [...list]
    }
  }

  getVersion(rawId: string, requestedVersion?: number | undefined): DesktopArtifactVersion | null {
    const rec = this.getRecord(rawId)
    if (!rec) return null
    if (requestedVersion === undefined || !Number.isFinite(requestedVersion)) {
      return rec.versions[rec.versions.length - 1] ?? null
    }
    return rec.versions.find((v) => v.version === Math.floor(requestedVersion)) ?? null
  }

  async dispose(): Promise<void> {
    this.records.clear()
    await this.rewriter.dispose()
  }
}

export const formatArtifactPreviewUrl = (artifactId: string, version?: number | undefined): string => {
  const safeId = encodeURIComponent(artifactId.trim().replace(/[^a-zA-Z0-9._-]/g, "_"))
  const query = version !== undefined ? `?v=${Math.max(1, Math.floor(version))}` : ""
  return `${ARTIFACT_PROTOCOL}://${ARTIFACT_HOST}/${safeId}${query}`
}

let sharedArtifactStore: DesktopArtifactStore | null = null

export const getSharedDesktopArtifactStore = (): DesktopArtifactStore => {
  if (!sharedArtifactStore) {
    sharedArtifactStore = new DesktopArtifactStore()
  }
  return sharedArtifactStore
}

export const serveArtifactProtocolRequest = (
  requestUrl: string,
  store: DesktopArtifactStore = getSharedDesktopArtifactStore()
): Response => {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return new Response("Bad artifact URL", { status: 400 })
  }

  if (url.protocol !== `${ARTIFACT_PROTOCOL}:` || url.host !== ARTIFACT_HOST) {
    return new Response("Not found", { status: 404 })
  }

  const rawId = decodeURIComponent(url.pathname.replace(/^\/+/, "").replace(/\/+$/, ""))
  if (!rawId) {
    return new Response("Missing artifact ID", { status: 404 })
  }
  const vParam = url.searchParams.get("v")
  const requestedVer = vParam ? Number.parseInt(vParam, 10) : undefined
  const hit = store.getVersion(rawId, requestedVer)
  if (!hit) {
    return new Response("Artifact version not found", { status: 404 })
  }

  const wantSource = url.searchParams.get("view") === "source"
  const headers = new Headers({
    "Content-Type": wantSource ? "text/plain; charset=utf-8" : "text/html; charset=utf-8",
    "Content-Security-Policy": buildArtifactSandboxCsp({ forMeta: false }),
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": "no-store"
  })

  return new Response(wantSource ? hit.rawSource : hit.rewrittenHtml, {
    status: 200,
    headers
  })
}

export const serveWorkspaceContextArtifactRequest = async (opts: {
  readonly frameProcessId: number
  readonly appPageProcessId: number
  readonly workspaceDir: string
  readonly artifactSubpath: string
  readonly rewriter?: OffThreadArtifactRewriter | undefined
}): Promise<Response> => {
  const verdict = verifyArtifactFrameProcessIsolation({
    frameProcessId: opts.frameProcessId,
    appPageProcessId: opts.appPageProcessId,
    workspaceDir: opts.workspaceDir,
    artifactSubpath: opts.artifactSubpath
  })
  if (!verdict.ok) {
    return new Response(verdict.reason, { status: 403 })
  }
  const rawHtml = fs.readFileSync(verdict.canonicalFilePath, "utf8")
  const rw = opts.rewriter ?? new OffThreadArtifactRewriter()
  try {
    const rewrittenHtml = await rw.rewrite({
      kind: "html",
      title: "Artifact Preview",
      rawSource: rawHtml
    })
    return new Response(rewrittenHtml, {
      status: 200,
      headers: new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": buildArtifactSandboxCsp({ forMeta: false }),
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Cache-Control": "no-store"
      })
    })
  } finally {
    if (!opts.rewriter) {
      await rw.dispose()
    }
  }
}

export const registerArtifactProtocol = (
  store: DesktopArtifactStore = getSharedDesktopArtifactStore()
): void => {
  if (protocol.isProtocolHandled(ARTIFACT_PROTOCOL)) return
  protocol.handle(ARTIFACT_PROTOCOL, (request) => serveArtifactProtocolRequest(request.url, store))
}
