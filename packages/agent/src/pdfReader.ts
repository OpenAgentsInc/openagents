import { Data } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
// Firm reason: 6 (Unified pdfjs-dist + Poppler PDF reader module for @openagentsinc/agent, #14336).
/**
 * First-class PDF inspection, layout-aware text extraction, search, page
 * rendering, and page slicing for OpenAgents agent runtimes & Desktop.
 *
 * Engine hierarchy:
 *   1. Mozilla `pdfjs-dist` (dynamically imported via a bundler-opaque specifier
 *      so standalone single-file bundles like `opencode-worker-cli.mjs` never
 *      pull pdfjs-dist / canvas into their bundle).
 *   2. Native Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`) and `qpdf` with hard
 *      timeouts and zero shell interpolation (`execFile`).
 *   3. Minimal raw-stream fallback for damaged/synthetic PDFs when neither
 *      `pdfjs-dist` nor `pdftotext` is present.
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import zlib from "node:zlib"

export const MAX_PDF_INSPECT_BYTES = 100 * 1024 * 1024 // 100 MiB
export const MAX_PDFJS_IN_MEMORY_BYTES = 48 * 1024 * 1024 // 48 MiB
export const MAX_PDF_DEFAULT_CHARS = 120_000
export const MAX_PDF_RENDER_PAGES = 6
export const DEFAULT_PDF_RENDER_DPI = 150
export const MIN_PDF_RENDER_DPI = 72
export const MAX_PDF_RENDER_DPI = 200
const DEFAULT_CLI_TIMEOUT_MS = 20_000
const MAX_CLI_STDOUT_BYTES = 16 * 1024 * 1024

export type PdfReadErrorCode = "invalid_pdf" | "encrypted" | "oversized" | "not_found" | "extraction_failed"

export class PdfReadError extends Data.TaggedError("PdfReadError")<{
  readonly code: PdfReadErrorCode
  readonly message: string
}> {
  constructor(message: string, code: PdfReadErrorCode = "extraction_failed") {
    super({ message, code })
  }
}

export interface PdfMetadata {
  readonly title?: string | undefined
  readonly author?: string | undefined
  readonly subject?: string | undefined
  readonly creator?: string | undefined
  readonly producer?: string | undefined
}

export interface PdfOutlineItem {
  readonly title: string
  readonly depth: number
  readonly page?: number | undefined
}

export interface PdfPageText {
  readonly page: number
  readonly text: string
  readonly charCount: number
  readonly imageCount: number
}

export interface PdfInspectResult {
  readonly engine: "pdfjs" | "poppler" | "fallback"
  readonly pageCount: number
  readonly pagesReturned: ReadonlyArray<number>
  readonly byteLength: number
  readonly text: string
  readonly pages: ReadonlyArray<PdfPageText>
  readonly truncated: boolean
  readonly likelyVisualOrScanned: boolean
  readonly imageCount: number
  readonly metadata?: PdfMetadata | undefined
  readonly outline?: ReadonlyArray<PdfOutlineItem> | undefined
}

export interface PdfInspectOptions {
  readonly pages?: string | undefined
  readonly maxPages?: number | undefined
  readonly maxChars?: number | undefined
  readonly includeOutline?: boolean | undefined
  readonly preferPoppler?: boolean | undefined
  readonly timeoutMs?: number | undefined
}

export interface PdfSearchMatch {
  readonly page: number
  readonly count: number
  readonly snippets: ReadonlyArray<string>
}

export interface PdfSearchResult {
  readonly engine: "pdfjs" | "poppler" | "fallback"
  readonly query: string
  readonly pageCount: number
  readonly totalMatches: number
  readonly matches: ReadonlyArray<PdfSearchMatch>
}

export interface PdfSearchOptions {
  readonly pages?: string | undefined
  readonly maxMatches?: number | undefined
  readonly maxSnippetsPerPage?: number | undefined
  readonly contextChars?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface PdfRenderedPage {
  readonly page: number
  readonly mimeType: "image/png"
  readonly byteLength: number
  readonly base64: string
}

export type PdfRenderResult =
  | {
      readonly ok: true
      readonly engine: "pdftoppm"
      readonly dpi: number
      readonly pages: ReadonlyArray<PdfRenderedPage>
    }
  | {
      readonly ok: false
      readonly reason: string
    }

export interface PdfRenderOptions {
  readonly pages?: string | undefined
  readonly dpi?: number | undefined
  readonly maxPages?: number | undefined
  readonly totalPages?: number | undefined
  readonly timeoutMs?: number | undefined
}

export type PdfSliceResult =
  | {
      readonly ok: true
      readonly engine: "qpdf"
      readonly bytes: Uint8Array
      readonly pages: ReadonlyArray<number>
    }
  | {
      readonly ok: false
      readonly reason: string
    }

// ---- Page range parsing ----

export function parsePdfPageRange(
  spec: string | undefined,
  totalPages: number,
  maxPages = 500
): ReadonlyArray<number> {
  if (!Number.isFinite(totalPages) || totalPages <= 0) return []
  const cap = Math.max(1, Math.min(totalPages, maxPages))
  const trimmed = typeof spec === "string" ? spec.trim() : ""
  if (trimmed.length === 0 || trimmed.toLowerCase() === "all") {
    return Array.from({ length: cap }, (_, i) => i + 1)
  }
  const picked = new Set<number>()
  for (const rawPart of trimmed.split(",")) {
    const part = rawPart.trim()
    if (part.length === 0) continue
    const rangeMatch = /^(\d+)\s*-\s*(\d+)?$/.exec(part)
    if (rangeMatch) {
      const start = Math.max(1, Number.parseInt(rangeMatch[1]!, 10))
      const rawEnd = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : totalPages
      const end = Math.min(totalPages, Math.max(start, rawEnd))
      for (let p = start; p <= end && picked.size < cap; p += 1) {
        picked.add(p)
      }
      continue
    }
    const single = Number.parseInt(part, 10)
    if (Number.isFinite(single) && single >= 1 && single <= totalPages && picked.size < cap) {
      picked.add(single)
    }
  }
  if (picked.size === 0) {
    return Array.from({ length: cap }, (_, i) => i + 1)
  }
  return Array.from(picked).sort((a, b) => a - b)
}

// ---- Dynamic pdfjs-dist loader (bundler-opaque) ----

interface LoadedPdfJs {
  readonly pdfjs: {
    readonly getDocument: (params: Record<string, unknown>) => {
      readonly promise: Promise<PdfJsDocumentProxy>
      readonly destroy: () => Promise<void>
    }
    readonly GlobalWorkerOptions?: { workerSrc?: string }
    readonly OPS?: Record<string, number>
    readonly VerbosityLevel?: { ERRORS?: number }
  }
  readonly cMapUrl?: string | undefined
  readonly standardFontDataUrl?: string | undefined
}

interface PdfJsTextItem {
  readonly str?: string
  readonly transform?: ReadonlyArray<number>
  readonly width?: number
  readonly height?: number
  readonly hasEOL?: boolean
}

interface PdfJsPageProxy {
  readonly getTextContent: () => Promise<{ readonly items: ReadonlyArray<PdfJsTextItem> }>
  readonly getOperatorList: () => Promise<{ readonly fnArray: ReadonlyArray<number> }>
  readonly cleanup?: () => void
}

interface PdfJsOutlineNode {
  readonly title?: string
  readonly dest?: unknown
  readonly items?: ReadonlyArray<PdfJsOutlineNode>
}

interface PdfJsDocumentProxy {
  readonly numPages: number
  readonly getPage: (pageNumber: number) => Promise<PdfJsPageProxy>
  readonly getMetadata: () => Promise<{ readonly info?: Record<string, unknown> }>
  readonly getOutline?: () => Promise<ReadonlyArray<PdfJsOutlineNode> | null>
  readonly getDestination?: (id: string) => Promise<ReadonlyArray<unknown> | null>
  readonly getPageIndex?: (ref: unknown) => Promise<number>
}

let cachedPdfJsPromise: Promise<LoadedPdfJs | null> | null = null

async function tryLoadPdfJs(): Promise<LoadedPdfJs | null> {
  if (!cachedPdfJsPromise) {
    cachedPdfJsPromise = (async () => {
      try {
        const spec = ["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/")
        const mod = (await import(/* @vite-ignore */ spec)) as LoadedPdfJs["pdfjs"]
        let pkgDir = ""
        try {
          const req = createRequire(import.meta.url)
          pkgDir = path.dirname(req.resolve(["pdfjs-dist", "package.json"].join("/")))
        } catch {
          pkgDir = ""
        }
        if (pkgDir && mod.GlobalWorkerOptions) {
          const workerPath = path.join(pkgDir, "legacy", "build", "pdf.worker.mjs")
          mod.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href
        }
        return {
          pdfjs: mod,
          cMapUrl: pkgDir ? `${pathToFileURL(path.join(pkgDir, "cmaps")).href}/` : undefined,
          standardFontDataUrl: pkgDir
            ? `${pathToFileURL(path.join(pkgDir, "standard_fonts")).href}/`
            : undefined
        }
      } catch {
        return null
      }
    })()
  }
  return cachedPdfJsPromise
}

// ---- Layout reconstruction & visual heuristics ----

function cleanMetaValue(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined
  const trimmed = val.replace(/\u0000/g, "").replace(/\s+/g, " ").trim()
  return trimmed.length > 0 ? trimmed.slice(0, 300) : undefined
}

function reconstructPdfPageText(items: ReadonlyArray<PdfJsTextItem>): string {
  const tokens: Array<{
    readonly str: string
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
    readonly hasEOL: boolean
  }> = []

  for (const item of items) {
    if (!item || typeof item.str !== "string") continue
    const str = item.str
    const hasEOL = item.hasEOL === true
    if (str.length === 0 && !hasEOL) continue
    const tr = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0]
    const x = Number.isFinite(tr[4]) ? Number(tr[4]) : 0
    const y = Number.isFinite(tr[5]) ? Number(tr[5]) : 0
    const fontHeight = Math.max(
      Math.hypot(Number(tr[2] ?? 0), Number(tr[3] ?? 0)),
      Math.hypot(Number(tr[0] ?? 0), Number(tr[1] ?? 0)),
      typeof item.height === "number" && item.height > 0 ? item.height : 10
    )
    const width = typeof item.width === "number" && Number.isFinite(item.width) ? item.width : 0
    tokens.push({ str, x, y, width, height: fontHeight, hasEOL })
  }
  if (tokens.length === 0) return ""

  const lines: Array<{ y: number; height: number; items: typeof tokens }> = []
  for (const tok of tokens) {
    let targetLine: (typeof lines)[number] | null = null
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i -= 1) {
      const candidate = lines[i]!
      const tol = Math.max(2.5, Math.min(candidate.height, tok.height) * 0.45)
      if (Math.abs(candidate.y - tok.y) <= tol) {
        targetLine = candidate
        break
      }
    }
    if (targetLine) {
      targetLine.items.push(tok)
    } else {
      lines.push({ y: tok.y, height: tok.height, items: [tok] })
    }
  }

  lines.sort((a, b) => b.y - a.y)

  const outLines: Array<string> = []
  let prevY: number | null = null
  let prevHeight = 12
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x)
    let buf = ""
    let prevEndX: number | null = null
    let prevTokHeight = line.height
    for (const tok of line.items) {
      const text = tok.str
      if (text.length === 0) continue
      if (prevEndX !== null) {
        const gap = tok.x - prevEndX
        const spaceThreshold = Math.max(1.5, Math.min(prevTokHeight, tok.height) * 0.18)
        const tabThreshold = Math.max(24, Math.min(prevTokHeight, tok.height) * 2.2)
        if (gap > tabThreshold && !buf.endsWith("\t") && !buf.endsWith(" ")) {
          buf += "  "
        } else if (
          gap > spaceThreshold &&
          !buf.endsWith(" ") &&
          !buf.endsWith("\t") &&
          !text.startsWith(" ")
        ) {
          buf += " "
        }
      }
      buf += text
      prevEndX = tok.x + tok.width
      prevTokHeight = tok.height
    }
    const cleaned = buf.replace(/[ \t]+$/g, "")
    if (cleaned.length > 0) {
      if (prevY !== null && prevY - line.y > Math.max(prevHeight, line.height) * 1.9) {
        outLines.push("")
      }
      outLines.push(cleaned)
      prevY = line.y
      prevHeight = line.height
    }
  }
  return outLines.join("\n").trim()
}

function isLikelyVisualProducer(metadata: PdfMetadata | undefined): boolean {
  const combined = `${metadata?.creator ?? ""} ${metadata?.producer ?? ""}`.toLowerCase()
  return (
    combined.includes("figma") ||
    combined.includes("skia") ||
    combined.includes("illustrator") ||
    combined.includes("sketch") ||
    combined.includes("keynote") ||
    combined.includes("canva") ||
    combined.includes("inkscape") ||
    combined.includes("scanner")
  )
}

function computeLikelyVisualOrScanned(
  pages: ReadonlyArray<PdfPageText>,
  totalImages: number,
  metadata: PdfMetadata | undefined
): boolean {
  if (pages.length === 0) return false
  const totalChars = pages.reduce((sum, p) => sum + p.charCount, 0)
  const avgChars = totalChars / pages.length
  if (avgChars < 40) return true
  if (totalImages > 0 && avgChars < 120) return true
  if (isLikelyVisualProducer(metadata) && avgChars < 400) return true
  return false
}

function formatPagesOutput(
  pages: ReadonlyArray<PdfPageText>,
  pageCount: number,
  maxChars: number
): { readonly text: string; readonly truncated: boolean } {
  const parts: Array<string> = []
  let used = 0
  let truncated = false
  const multiPage = pageCount > 1 || pages.length > 1
  for (const page of pages) {
    const body = page.text.trim()
    const section = multiPage
      ? `--- Page ${page.page} ---\n${body.length > 0 ? body : "[no extractable text on this page]"}`
      : body
    if (section.length === 0) continue
    const sep = parts.length > 0 ? "\n\n" : ""
    const next = `${sep}${section}`
    if (used + next.length > maxChars) {
      const remaining = Math.max(0, maxChars - used)
      if (remaining > 0) {
        parts.push(next.slice(0, remaining))
        used += remaining
      }
      truncated = true
      break
    }
    parts.push(next)
    used += next.length
  }
  const joined = parts.join("").trim()
  return {
    text: truncated ? `${joined}\n\n[Truncated at ${maxChars} chars. Pass pages:"start-end" to read additional pages.]` : joined,
    truncated
  }
}

// ---- Subprocess helper (hard timeouts, zero shell) ----

function runCommand(
  cmd: string,
  args: ReadonlyArray<string>,
  timeoutMs = DEFAULT_CLI_TIMEOUT_MS
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      [...args],
      {
        timeout: Math.max(500, timeoutMs),
        killSignal: "SIGKILL",
        maxBuffer: MAX_CLI_STDOUT_BYTES,
        encoding: "utf8"
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(Object.assign(err, { stderr }))
          return
        }
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
      }
    )
  })
}

function validatePdfHeader(bytes: Uint8Array): void {
  const head = Buffer.from(bytes.subarray(0, Math.min(1024, bytes.byteLength))).toString("latin1")
  if (!head.includes("%PDF-")) {
    throw new PdfReadError("Invalid PDF file: missing %PDF- header.", "invalid_pdf")
  }
}

function hasEncryptMarker(bytes: Uint8Array): boolean {
  const sample = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 256 * 1024))).toString("latin1")
  const tail =
    bytes.byteLength > 256 * 1024
      ? Buffer.from(bytes.subarray(Math.max(0, bytes.byteLength - 65_536))).toString("latin1")
      : ""
  return /\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(sample) || /\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(tail)
}

// ---- pdfjs-dist extraction backend ----

async function extractOutline(doc: PdfJsDocumentProxy): Promise<ReadonlyArray<PdfOutlineItem> | undefined> {
  if (typeof doc.getOutline !== "function") return undefined
  try {
    const raw = await doc.getOutline()
    if (!Array.isArray(raw) || raw.length === 0) return undefined
    const items: Array<PdfOutlineItem> = []
    const walk = async (nodes: ReadonlyArray<PdfJsOutlineNode>, depth: number): Promise<void> => {
      for (const node of nodes) {
        if (items.length >= 100) return
        const title = cleanMetaValue(node?.title)
        if (title) {
          let page: number | undefined
          try {
            let dest = node.dest
            if (typeof dest === "string" && typeof doc.getDestination === "function") {
              dest = await doc.getDestination(dest)
            }
            if (Array.isArray(dest) && dest[0] && typeof doc.getPageIndex === "function") {
              const idx = await doc.getPageIndex(dest[0])
              if (Number.isFinite(idx) && idx >= 0) page = idx + 1
            }
          } catch (err) {
            recordNonFatalError("pdfReader", err, "outline-dest-resolution")
          }
          items.push({ title, depth, ...(page !== undefined ? { page } : {}) })
        }
        if (Array.isArray(node?.items) && node.items.length > 0 && depth < 4) {
          await walk(node.items, depth + 1)
        }
      }
    }
    await walk(raw, 0)
    return items.length > 0 ? items : undefined
  } catch {
    return undefined
  }
}

async function inspectWithPdfJs(
  bytes: Uint8Array,
  opts: PdfInspectOptions
): Promise<PdfInspectResult> {
  const loaded = await tryLoadPdfJs()
  if (!loaded) {
    throw new PdfReadError("pdfjs-dist is unavailable in this runtime.", "extraction_failed")
  }
  const { pdfjs, cMapUrl, standardFontDataUrl } = loaded
  const data = new Uint8Array(bytes.byteLength)
  data.set(bytes)

  const loadingTask = pdfjs.getDocument({
    data,
    ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
    ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    useWorkerFetch: false,
    verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0
  })

  try {
    const doc = await loadingTask.promise
    const pageCount = doc.numPages
    const pageNumbers = parsePdfPageRange(opts.pages, pageCount, opts.maxPages ?? 500)

    let metadata: PdfMetadata | undefined
    try {
      const meta = await doc.getMetadata()
      const info = meta?.info
      if (info && typeof info === "object") {
        const cleaned: {
          title?: string
          author?: string
          subject?: string
          creator?: string
          producer?: string
        } = {}
        const title = cleanMetaValue(info["Title"])
        const author = cleanMetaValue(info["Author"])
        const subject = cleanMetaValue(info["Subject"])
        const creator = cleanMetaValue(info["Creator"])
        const producer = cleanMetaValue(info["Producer"])
        if (title) cleaned.title = title
        if (author) cleaned.author = author
        if (subject) cleaned.subject = subject
        if (creator) cleaned.creator = creator
        if (producer) cleaned.producer = producer
        if (Object.keys(cleaned).length > 0) metadata = cleaned
      }
    } catch (err) {
      recordNonFatalError("pdfReader", err, "read-pdf-metadata")
    }

    const outline = opts.includeOutline ? await extractOutline(doc) : undefined

    const ops = pdfjs.OPS ?? {}
    const imageOps = new Set<number>(
      [
        ops["paintImageXObject"],
        ops["paintInlineImageXObject"],
        ops["paintImageMaskXObject"],
        ops["paintJpegXObject"],
        ops["paintImageXObjectRepeat"]
      ].filter((v): v is number => typeof v === "number")
    )

    const pages: Array<PdfPageText> = []
    let totalImages = 0
    for (let i = 0; i < pageNumbers.length; i += 1) {
      const pageNum = pageNumbers[i]!
      const page = await doc.getPage(pageNum)
      try {
        const textContent = await page.getTextContent()
        const text = reconstructPdfPageText(textContent.items ?? [])
        let imageCount = 0
        if (i < 12 && imageOps.size > 0) {
          try {
            const opList = await page.getOperatorList()
            for (const fnId of opList.fnArray ?? []) {
              if (imageOps.has(fnId)) imageCount += 1
            }
          } catch (err) {
            recordNonFatalError("pdfReader", err, "inspect-page-operators")
          }
        }
        totalImages += imageCount
        pages.push({
          page: pageNum,
          text,
          charCount: text.length,
          imageCount
        })
      } finally {
        if (typeof page.cleanup === "function") {
          try {
            page.cleanup()
          } catch (err) {
            recordNonFatalError("pdfReader", err, "page-cleanup")
          }
        }
      }
    }

    const formatted = formatPagesOutput(pages, pageCount, opts.maxChars ?? MAX_PDF_DEFAULT_CHARS)
    const likelyVisualOrScanned = computeLikelyVisualOrScanned(pages, totalImages, metadata)

    return {
      engine: "pdfjs",
      pageCount,
      pagesReturned: pageNumbers,
      byteLength: bytes.byteLength,
      text: formatted.text,
      pages,
      truncated: formatted.truncated,
      likelyVisualOrScanned,
      imageCount: totalImages,
      ...(metadata ? { metadata } : {}),
      ...(outline ? { outline } : {})
    }
  } catch (err) {
    const name = err instanceof Error ? err.name : ""
    const msg = err instanceof Error ? err.message : String(err)
    if (name === "PasswordException" || /password|encrypted/i.test(msg)) {
      throw new PdfReadError("Encrypted PDF files require a password and cannot be extracted.", "encrypted")
    }
    throw new PdfReadError(`PDF inspection failed: ${msg}`, "extraction_failed")
  } finally {
    try {
      await loadingTask.destroy()
    } catch (err) {
      recordNonFatalError("pdfReader", err, "loading-task-destroy")
    }
  }
}

// ---- Native Poppler (`pdfinfo` + `pdftotext`) backend ----

function parsePdfInfoOutput(stdout: string): {
  readonly pageCount: number
  readonly encrypted: boolean
  readonly metadata?: PdfMetadata | undefined
} {
  let pageCount = 0
  let encrypted = false
  const meta: {
    title?: string
    author?: string
    subject?: string
    creator?: string
    producer?: string
  } = {}
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf(":")
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim().toLowerCase()
    const value = line.slice(idx + 1).trim()
    if (!value) continue
    if (key === "pages") {
      const n = Number.parseInt(value, 10)
      if (Number.isFinite(n) && n > 0) pageCount = n
    } else if (key === "encrypted") {
      encrypted = value.toLowerCase().startsWith("yes")
    } else if (key === "title") {
      meta.title = value.slice(0, 300)
    } else if (key === "author") {
      meta.author = value.slice(0, 300)
    } else if (key === "subject") {
      meta.subject = value.slice(0, 300)
    } else if (key === "creator") {
      meta.creator = value.slice(0, 300)
    } else if (key === "producer") {
      meta.producer = value.slice(0, 300)
    }
  }
  return {
    pageCount,
    encrypted,
    metadata: Object.keys(meta).length > 0 ? meta : undefined
  }
}

async function inspectWithPoppler(
  filePath: string,
  byteLength: number,
  opts: PdfInspectOptions
): Promise<PdfInspectResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  let infoOut: { readonly stdout: string; readonly stderr: string }
  try {
    infoOut = await runCommand("pdfinfo", [filePath], timeoutMs)
  } catch (err) {
    const stderr = String((err as { stderr?: string })?.stderr ?? "")
    if (/incorrect password|encrypted/i.test(stderr)) {
      throw new PdfReadError("Encrypted PDF files are not supported.", "encrypted")
    }
    throw err
  }
  const info = parsePdfInfoOutput(infoOut.stdout)
  if (info.encrypted) {
    throw new PdfReadError("Encrypted PDF files are not supported.", "encrypted")
  }
  const pageCount = Math.max(1, info.pageCount)
  const pageNumbers = parsePdfPageRange(opts.pages, pageCount, opts.maxPages ?? 500)

  // Group contiguous page ranges to minimize pdftotext spawns
  const ranges: Array<{ readonly start: number; readonly end: number }> = []
  for (const p of pageNumbers) {
    const last = ranges[ranges.length - 1]
    if (last && p === last.end + 1) {
      ranges[ranges.length - 1] = { start: last.start, end: p }
    } else {
      ranges.push({ start: p, end: p })
    }
  }

  const pages: Array<PdfPageText> = []
  for (const range of ranges) {
    const { stdout } = await runCommand(
      "pdftotext",
      ["-layout", "-enc", "UTF-8", "-f", String(range.start), "-l", String(range.end), filePath, "-"],
      timeoutMs
    )
    const rawPages = stdout.split("\f")
    for (let p = range.start; p <= range.end; p += 1) {
      const idx = p - range.start
      const pageText = (rawPages[idx] ?? "").replace(/\r\n?/g, "\n").trim()
      pages.push({
        page: p,
        text: pageText,
        charCount: pageText.length,
        imageCount: 0
      })
    }
  }

  const formatted = formatPagesOutput(pages, pageCount, opts.maxChars ?? MAX_PDF_DEFAULT_CHARS)
  const likelyVisualOrScanned = computeLikelyVisualOrScanned(pages, 0, info.metadata)

  return {
    engine: "poppler",
    pageCount,
    pagesReturned: pageNumbers,
    byteLength,
    text: formatted.text,
    pages,
    truncated: formatted.truncated,
    likelyVisualOrScanned,
    imageCount: 0,
    ...(info.metadata ? { metadata: info.metadata } : {})
  }
}

// ---- Minimal fallback for environments with neither pdfjs-dist nor Poppler ----

function inspectWithMinimalFallback(bytes: Uint8Array, maxChars: number): PdfInspectResult {
  const latin = Buffer.from(bytes).toString("latin1")
  const chunks: Array<string> = []
  let pos = 0
  while (pos < latin.length) {
    const streamKw = latin.indexOf("stream", pos)
    if (streamKw < 0) break
    let dataStart = streamKw + 6
    if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2
    else if (latin[dataStart] === "\n") dataStart += 1
    else {
      pos = streamKw + 6
      continue
    }
    const endStream = latin.indexOf("endstream", dataStart)
    if (endStream < 0) break
    pos = endStream + 9
    const dict = latin.slice(Math.max(0, streamKw - 512), streamKw)
    if (/\/Subtype\s*\/Image\b/.test(dict)) continue
    let rawEnd = endStream
    while (rawEnd > dataStart && (bytes[rawEnd - 1] === 0x0a || bytes[rawEnd - 1] === 0x0d)) {
      rawEnd -= 1
    }
    const slice = bytes.subarray(dataStart, rawEnd)
    let decoded: Uint8Array | null = null
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        decoded = zlib.inflateSync(slice, { maxOutputLength: 8 * 1024 * 1024 })
      } catch {
        decoded = null
      }
    } else if (!/\/Filter\s*\//.test(dict)) {
      decoded = slice
    }
    if (!decoded) continue
    const text = Buffer.from(decoded).toString("latin1")
    const literalRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g
    let m: RegExpExecArray | null
    while ((m = literalRe.exec(text)) !== null) {
      const val = m[1]!.replace(/\\([()\\])/g, "$1").trim()
      if (val.length > 0) chunks.push(val)
    }
  }
  const combined = chunks.join("\n").slice(0, maxChars)
  return {
    engine: "fallback",
    pageCount: 1,
    pagesReturned: [1],
    byteLength: bytes.byteLength,
    text: combined,
    pages: [{ page: 1, text: combined, charCount: combined.length, imageCount: 0 }],
    truncated: chunks.join("\n").length > maxChars,
    likelyVisualOrScanned: combined.length < 40,
    imageCount: 0
  }
}

// ---- Public inspection, search, rendering, and slicing APIs ----

export async function inspectPdfBuffer(
  bytes: Uint8Array,
  opts: PdfInspectOptions = {}
): Promise<PdfInspectResult> {
  if (bytes.byteLength === 0) {
    throw new PdfReadError("PDF buffer is empty.", "invalid_pdf")
  }
  if (bytes.byteLength > MAX_PDF_INSPECT_BYTES) {
    throw new PdfReadError(
      `PDF exceeds ${Math.round(MAX_PDF_INSPECT_BYTES / (1024 * 1024))} MiB limit.`,
      "oversized"
    )
  }
  validatePdfHeader(bytes)
  if (hasEncryptMarker(bytes)) {
    throw new PdfReadError("Encrypted PDF files are not supported.", "encrypted")
  }

  if (!opts.preferPoppler && bytes.byteLength <= MAX_PDFJS_IN_MEMORY_BYTES) {
    const loaded = await tryLoadPdfJs()
    if (loaded) {
      try {
        return await inspectWithPdfJs(bytes, opts)
      } catch (err) {
        if (err instanceof PdfReadError && err.code === "encrypted") throw err
        // Fall through to Poppler / minimal fallback on damaged PDFs
      }
    }
  }

  const tmpPath = path.join(os.tmpdir(), `oa-pdf-inspect-${crypto.randomUUID()}.pdf`)
  try {
    await fs.writeFile(tmpPath, bytes, { mode: 0o600 })
    try {
      return await inspectWithPoppler(tmpPath, bytes.byteLength, opts)
    } catch (err) {
      if (err instanceof PdfReadError && err.code === "encrypted") throw err
      return inspectWithMinimalFallback(bytes, opts.maxChars ?? MAX_PDF_DEFAULT_CHARS)
    }
  } finally {
    await fs.rm(tmpPath, { force: true }).catch((err) => {
      recordNonFatalError("pdfReader", err, "cleanup-tmp-pdf")
    })
  }
}

export async function inspectPdfFile(
  filePath: string,
  opts: PdfInspectOptions = {}
): Promise<PdfInspectResult> {
  let stat
  try {
    stat = await fs.stat(filePath)
  } catch {
    throw new PdfReadError(`PDF file not found: ${filePath}`, "not_found")
  }
  if (!stat.isFile()) {
    throw new PdfReadError(`Path is not a file: ${filePath}`, "invalid_pdf")
  }
  if (stat.size === 0) {
    throw new PdfReadError("PDF file is empty.", "invalid_pdf")
  }
  if (stat.size > MAX_PDF_INSPECT_BYTES) {
    throw new PdfReadError(
      `PDF file (${stat.size} bytes) exceeds ${Math.round(MAX_PDF_INSPECT_BYTES / (1024 * 1024))} MiB limit.`,
      "oversized"
    )
  }

  // Prefer Poppler directly for very large PDFs (>48 MiB) or when explicitly requested
  if (opts.preferPoppler || stat.size > MAX_PDFJS_IN_MEMORY_BYTES) {
    try {
      return await inspectWithPoppler(filePath, stat.size, opts)
    } catch (err) {
      if (err instanceof PdfReadError && err.code === "encrypted") throw err
      if (stat.size > MAX_PDFJS_IN_MEMORY_BYTES) {
        throw new PdfReadError(
          `Large PDF (${stat.size} bytes) requires Poppler (pdfinfo/pdftotext): ${err instanceof Error ? err.message : String(err)}`,
          "extraction_failed"
        )
      }
    }
  }

  const bytes = await fs.readFile(filePath)
  validatePdfHeader(bytes)
  if (hasEncryptMarker(bytes)) {
    throw new PdfReadError("Encrypted PDF files are not supported.", "encrypted")
  }

  const loaded = await tryLoadPdfJs()
  if (loaded) {
    try {
      return await inspectWithPdfJs(bytes, opts)
    } catch (err) {
      if (err instanceof PdfReadError && err.code === "encrypted") throw err
      // Fall through to Poppler if pdfjs fails on a non-standard PDF
    }
  }

  try {
    return await inspectWithPoppler(filePath, stat.size, opts)
  } catch (err) {
    if (err instanceof PdfReadError && err.code === "encrypted") throw err
    return inspectWithMinimalFallback(bytes, opts.maxChars ?? MAX_PDF_DEFAULT_CHARS)
  }
}

export async function searchPdfFile(
  filePath: string,
  query: string,
  opts: PdfSearchOptions = {}
): Promise<PdfSearchResult> {
  const needle = query.trim()
  if (needle.length === 0) {
    throw new PdfReadError("Search query must not be empty.", "extraction_failed")
  }
  const inspected = await inspectPdfFile(filePath, {
    pages: opts.pages,
    maxPages: 250,
    maxChars: 1_000_000,
    timeoutMs: opts.timeoutMs
  })
  const lowerNeedle = needle.toLowerCase()
  const maxMatches = Math.max(1, opts.maxMatches ?? 50)
  const maxSnippetsPerPage = Math.max(1, opts.maxSnippetsPerPage ?? 3)
  const ctx = Math.max(20, opts.contextChars ?? 90)

  const matches: Array<PdfSearchMatch> = []
  let totalMatches = 0

  for (const page of inspected.pages) {
    if (matches.length >= maxMatches) break
    const lowerText = page.text.toLowerCase()
    let idx = lowerText.indexOf(lowerNeedle)
    if (idx < 0) continue
    let count = 0
    const snippets: Array<string> = []
    while (idx >= 0) {
      count += 1
      totalMatches += 1
      if (snippets.length < maxSnippetsPerPage) {
        const start = Math.max(0, idx - ctx)
        const end = Math.min(page.text.length, idx + needle.length + ctx)
        const raw = page.text.slice(start, end).replace(/\s+/g, " ").trim()
        const prefix = start > 0 ? "…" : ""
        const suffix = end < page.text.length ? "…" : ""
        snippets.push(`${prefix}${raw}${suffix}`)
      }
      idx = lowerText.indexOf(lowerNeedle, idx + Math.max(1, lowerNeedle.length))
    }
    matches.push({ page: page.page, count, snippets })
  }

  return {
    engine: inspected.engine,
    query: needle,
    pageCount: inspected.pageCount,
    totalMatches,
    matches
  }
}

export async function renderPdfPagesToPng(
  filePath: string,
  opts: PdfRenderOptions = {}
): Promise<PdfRenderResult> {
  const dpi = Math.max(
    MIN_PDF_RENDER_DPI,
    Math.min(MAX_PDF_RENDER_DPI, Math.round(opts.dpi ?? DEFAULT_PDF_RENDER_DPI))
  )
  const maxPages = Math.max(1, Math.min(MAX_PDF_RENDER_PAGES, opts.maxPages ?? MAX_PDF_RENDER_PAGES))
  let totalPages = opts.totalPages
  if (!totalPages || totalPages <= 0) {
    try {
      const info = await inspectPdfFile(filePath, { pages: "1", maxChars: 1000, timeoutMs: opts.timeoutMs })
      totalPages = info.pageCount
    } catch {
      totalPages = maxPages
    }
  }
  const pageNumbers = parsePdfPageRange(opts.pages ?? `1-${Math.min(totalPages, maxPages)}`, totalPages, maxPages)
  if (pageNumbers.length === 0) {
    return { ok: false, reason: "No valid pages requested for rendering." }
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-pdf-render-"))
  try {
    const rendered: Array<PdfRenderedPage> = []
    for (const pageNum of pageNumbers) {
      const prefix = path.join(tmpDir, `page-${pageNum}`)
      try {
        await runCommand(
          "pdftoppm",
          ["-png", "-r", String(dpi), "-f", String(pageNum), "-l", String(pageNum), filePath, prefix],
          opts.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
        )
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        if (code === "ENOENT") {
          return { ok: false, reason: "pdftoppm (poppler-utils) is not installed in this runtime." }
        }
        return {
          ok: false,
          reason: `pdftoppm failed on page ${pageNum}: ${err instanceof Error ? err.message : String(err)}`
        }
      }
      const files = (await fs.readdir(tmpDir))
        .filter((f) => f.startsWith(`page-${pageNum}`) && f.endsWith(".png"))
        .sort()
      if (files.length === 0) continue
      const pngBytes = await fs.readFile(path.join(tmpDir, files[0]!))
      rendered.push({
        page: pageNum,
        mimeType: "image/png",
        byteLength: pngBytes.byteLength,
        base64: pngBytes.toString("base64")
      })
    }
    if (rendered.length === 0) {
      return { ok: false, reason: "pdftoppm produced no PNG output." }
    }
    return {
      ok: true,
      engine: "pdftoppm",
      dpi,
      pages: rendered
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch((err) => {
      recordNonFatalError("pdfReader", err, "cleanup-render-tmpdir")
    })
  }
}

export async function slicePdfPages(
  filePath: string,
  pages: ReadonlyArray<number>,
  timeoutMs = DEFAULT_CLI_TIMEOUT_MS
): Promise<PdfSliceResult> {
  const unique = Array.from(new Set(pages.filter((p) => Number.isInteger(p) && p >= 1))).sort((a, b) => a - b)
  if (unique.length === 0) {
    return { ok: false, reason: "No valid pages provided to slice." }
  }
  const outPath = path.join(os.tmpdir(), `oa-pdf-slice-${crypto.randomUUID()}.pdf`)
  try {
    await runCommand(
      "qpdf",
      ["--empty", "--pages", filePath, unique.join(","), "--", outPath],
      timeoutMs
    )
    const bytes = await fs.readFile(outPath)
    return { ok: true, engine: "qpdf", bytes, pages: unique }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === "ENOENT") {
      return { ok: false, reason: "qpdf is not installed in this runtime." }
    }
    return {
      ok: false,
      reason: `qpdf failed: ${err instanceof Error ? err.message : String(err)}`
    }
  } finally {
    await fs.rm(outPath, { force: true }).catch((err) => {
      recordNonFatalError("pdfReader", err, "cleanup-slice-outpath")
    })
  }
}

export function formatPdfSummaryForAgent(
  result: PdfInspectResult,
  fileName: string,
  opts?: { readonly maxChars?: number | undefined }
): string {
  const maxChars = Math.max(500, opts?.maxChars ?? 6_000)
  const sizeKb = Math.max(1, Math.round(result.byteLength / 1024))
  const headerLines = [
    `PDF: ${fileName} (${result.pageCount} ${result.pageCount === 1 ? "page" : "pages"}, ${sizeKb} KB, engine=${result.engine})`
  ]
  if (result.metadata?.title) headerLines.push(`Title: ${result.metadata.title}`)
  if (result.metadata?.author) headerLines.push(`Author: ${result.metadata.author}`)
  if (result.metadata?.creator || result.metadata?.producer) {
    const origin = [result.metadata.creator, result.metadata.producer].filter(Boolean).join(" / ")
    headerLines.push(`Origin: ${origin}`)
  }
  if (result.likelyVisualOrScanned) {
    headerLines.push(
      "Visual/Diagram Notice: This PDF appears visual, diagram-heavy, or scanned (e.g. Figma/Skia board or low text density). Inspect visually or use `read_pdf` with mode=\"visual\" for high-DPI page renders."
    )
  }
  const excerpt =
    result.text.length > maxChars
      ? `${result.text.slice(0, maxChars)}\n\n[Excerpt truncated. Use \`read_pdf\` with \`pages:"start-end"\` or \`mode:"search"\` to inspect specific pages.]`
      : result.text
  if (excerpt.trim().length > 0) {
    headerLines.push("", excerpt)
  }
  return headerLines.join("\n")
}
