// Firm reason: 6 (First-class read_pdf tool for @openagentsinc/agent & Psionic Code with text, info, search, and visual modes, #14336 / #14780).
import fs from "node:fs/promises"
import path from "node:path"
import { Tool } from "../engine/pluginContract.ts"
import { Effect, Option, Schema } from "effect"
import {
  DEFAULT_PDF_RENDER_DPI,
  inspectPdfFile,
  MAX_PDF_RENDER_PAGES,
  parsePdfPageRange,
  renderPdfPagesToPng,
  searchPdfFile,
  slicePdfPages
} from "../pdfReader.ts"
import { isWorkspaceConfined, resolveToolPath } from "./workspace/pathConfinement.ts"
import type {
  AllowedRootsOption,
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "./workspace/types.ts"

export const READ_PDF_TOOL_NAME = "read_pdf"
export const MAX_NATIVE_PDF_ATTACH_BYTES = 19 * 1024 * 1024 // 19 MiB safe margin under 20 MiB API cap
export const DEFAULT_PDF_TEXT_MAX_PAGES = 20
export const EXPLICIT_PDF_TEXT_MAX_PAGES = 100
export const DEFAULT_PDF_INFO_MAX_PAGES = 25

/**
 * Providers known to lack native `application/pdf` multimodal input support
 * (text-only or image-only local/hosted engines, including `psionic-*` local profiles).
 */
export const isNonPdfProviderId = (providerId: string | undefined): boolean => {
  const norm = (providerId ?? "").trim().toLowerCase()
  return (
    norm === "psionic" ||
    norm.startsWith("psionic-") ||
    norm === "fireworks" ||
    norm === "subq"
  )
}

export interface ReadPdfToolInput {
  readonly path: string
  readonly mode?: "text" | "info" | "search" | "visual" | undefined
  readonly pages?: string | undefined
  readonly query?: string | undefined
  readonly dpi?: number | undefined
  readonly maxChars?: number | undefined
}

export interface BuildReadPdfToolOptions {
  readonly resolveSessionCwd: (sessionId: string) => string
  readonly getSessionProviderId?: ((sessionId: string) => string | undefined) | undefined
  readonly maxFileBytes?: number | undefined
  readonly confineWorkspace?: boolean | undefined
  readonly allowedRoots?: AllowedRootsOption | undefined
}

const resolveInputPath = (
  cwd: string,
  rawPath: string,
  confine?: boolean,
  allowedRoots?: AllowedRootsOption
): string => {
  if (confine === true) {
    return resolveToolPath(cwd, rawPath, true, allowedRoots)
  }
  const trimmed = rawPath.trim()
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cwd, trimmed)
}

export const buildReadPdfTool = (opts: BuildReadPdfToolOptions): Tool.Info<any, any> => ({
  name: READ_PDF_TOOL_NAME,
  description:
    "Inspect, search, extract layout-accurate Unicode text from, or visually render pages of a PDF file (handles Chromium/Skia/Figma CID-keyed ToUnicode fonts, multi-page documents, and visual/scanned PDFs). Modes: `text` (default; supports `pages` e.g. \"1-5\" or \"2,4\"), `info` (metadata, pageCount, outline/TOC, per-page text/image stats), `search` (full-text search with `query` returning page numbers & snippets), `visual` (renders requested `pages` up to 6 as PNG images for diagrams/Figma boards/scans).",
  input: Schema.Struct({
    path: Schema.String,
    mode: Schema.optional(Schema.Literals(["text", "info", "search", "visual"] as const)),
    pages: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
    dpi: Schema.optional(Schema.Number),
    maxChars: Schema.optional(Schema.Number)
  }),
  execute: (input: ReadPdfToolInput, toolCtx) =>
    Effect.tryPromise({
      try: async (): Promise<Tool.Result> => {
        const sid = String(toolCtx.sessionID)
        const cwd = opts.resolveSessionCwd(sid)
        const rawPath = typeof input.path === "string" ? input.path.trim() : ""
        if (!rawPath) {
          throw new Error("read_pdf requires a non-empty `path` argument.")
        }
        const absPath = resolveInputPath(cwd, rawPath, opts.confineWorkspace, opts.allowedRoots)
        const fileName = path.basename(absPath)

        const fileStat = await fs.stat(absPath)
        if (!fileStat.isFile()) {
          throw new Error(`read_pdf refused '${rawPath}': target is not a regular file.`)
        }
        if (opts.maxFileBytes !== undefined) {
          const limitBytes = Math.max(64, Math.floor(opts.maxFileBytes))
          if (fileStat.size > limitBytes) {
            throw new Error(
              `Refused read_pdf for '${fileName}': file size (${fileStat.size} bytes) exceeds maximum allowed limit (${limitBytes} bytes).`
            )
          }
        }

        const mode = input.mode ?? "text"
        const providerId = opts.getSessionProviderId?.(sid)
        const textOnlyProvider = isNonPdfProviderId(providerId)

        if (mode === "info") {
          const info = await inspectPdfFile(absPath, {
            pages: input.pages ?? `1-${DEFAULT_PDF_INFO_MAX_PAGES}`,
            maxPages: DEFAULT_PDF_INFO_MAX_PAGES,
            maxChars: 4_000,
            includeOutline: true
          })
          const summary = {
            file: fileName,
            path: absPath,
            engine: info.engine,
            byteLength: info.byteLength,
            pageCount: info.pageCount,
            pagesInspected: info.pagesReturned,
            likelyVisualOrScanned: info.likelyVisualOrScanned,
            imageCountSampled: info.imageCount,
            ...(info.metadata ? { metadata: info.metadata } : {}),
            ...(info.outline ? { outline: info.outline } : {}),
            pageStats: info.pages.map((p) => ({
              page: p.page,
              chars: p.charCount,
              images: p.imageCount
            })),
            hint: info.likelyVisualOrScanned
              ? "This PDF appears visual/diagram-heavy or scanned. Use read_pdf with mode=\"visual\" (or native `read`) to inspect pages visually."
              : info.pageCount > DEFAULT_PDF_TEXT_MAX_PAGES
                ? `Document has ${info.pageCount} pages. Use read_pdf with mode="search" or mode="text" and pages="start-end".`
                : "Use read_pdf with mode=\"text\" to extract full text or mode=\"search\" for targeted lookup."
          }
          return {
            content: [{ type: "text" as const, text: JSON.stringify(summary, null, 2) }],
            metadata: {
              engine: info.engine,
              pageCount: info.pageCount,
              likelyVisualOrScanned: info.likelyVisualOrScanned
            }
          }
        }

        if (mode === "search") {
          const query = typeof input.query === "string" ? input.query.trim() : ""
          if (!query) {
            throw new Error("read_pdf mode=\"search\" requires a non-empty `query` argument.")
          }
          const res = await searchPdfFile(absPath, query, {
            pages: input.pages
          })
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    file: fileName,
                    engine: res.engine,
                    query: res.query,
                    pageCount: res.pageCount,
                    totalMatches: res.totalMatches,
                    matches: res.matches
                  },
                  null,
                  2
                )
              }
            ],
            metadata: {
              engine: res.engine,
              pageCount: res.pageCount,
              totalMatches: res.totalMatches
            }
          }
        }

        if (mode === "visual") {
          const inspected = await inspectPdfFile(absPath, {
            pages: input.pages ?? "1-4",
            maxPages: MAX_PDF_RENDER_PAGES,
            maxChars: 12_000
          })
          const requestedPages = parsePdfPageRange(
            input.pages ?? `1-${Math.min(inspected.pageCount, 4)}`,
            inspected.pageCount,
            MAX_PDF_RENDER_PAGES
          )
          const pageListLabel = requestedPages.join(",")
          const dpi = input.dpi ?? DEFAULT_PDF_RENDER_DPI

          if (textOnlyProvider) {
            const textLines = [
              `PDF: ${fileName} (${inspected.pageCount} pages; active provider "${providerId}" is text-only so visual PNG attachments were omitted).`,
              inspected.text || "[No extractable text on requested pages.]"
            ]
            return {
              content: [{ type: "text" as const, text: textLines.join("\n\n") }],
              metadata: {
                engine: inspected.engine,
                pageCount: inspected.pageCount,
                pagesReturned: requestedPages,
                visualAttached: false
              }
            }
          }

          const rendered = await renderPdfPagesToPng(absPath, {
            pages: pageListLabel,
            dpi,
            maxPages: MAX_PDF_RENDER_PAGES,
            totalPages: inspected.pageCount
          })

          if (rendered.ok) {
            const stem = path.basename(fileName, path.extname(fileName))
            const header = [
              `Rendered ${rendered.pages.length} of ${inspected.pageCount} pages from ${fileName} at ${rendered.dpi} DPI (pages: ${rendered.pages.map((p) => p.page).join(", ")}).`,
              inspected.metadata?.title ? `Title: ${inspected.metadata.title}` : "",
              inspected.text.trim().length > 0
                ? `\nExtracted text for rendered pages:\n${inspected.text}`
                : ""
            ]
              .filter(Boolean)
              .join("\n")

            const content: Array<Tool.Content> = [
              { type: "text", text: header },
              ...rendered.pages.map((page) => ({
                type: "file" as const,
                uri: `data:image/png;base64,${page.base64}`,
                mime: "image/png",
                name: `${stem}-page-${page.page}.png`
              }))
            ]
            return {
              content,
              metadata: {
                engine: rendered.engine,
                pageCount: inspected.pageCount,
                pagesRendered: rendered.pages.map((p) => p.page),
                dpi: rendered.dpi,
                visualAttached: true
              }
            }
          }

          // Fallback when pdftoppm is absent: attach native PDF bytes (sliced via qpdf if > 19 MiB)
          let pdfBytes: Uint8Array | null = null
          let attachLabel = fileName
          if (fileStat.size <= MAX_NATIVE_PDF_ATTACH_BYTES) {
            pdfBytes = await fs.readFile(absPath)
          } else {
            const sliced = await slicePdfPages(absPath, requestedPages)
            if (sliced.ok && sliced.bytes.byteLength <= MAX_NATIVE_PDF_ATTACH_BYTES) {
              pdfBytes = sliced.bytes
              attachLabel = `${path.basename(fileName, ".pdf")}-pages-${pageListLabel}.pdf`
            }
          }
          if (pdfBytes) {
            const content: Array<Tool.Content> = [
              {
                type: "text",
                text: [
                  `Attached native PDF ${attachLabel} (${inspected.pageCount} pages; pdftoppm unavailable: ${rendered.reason}).`,
                  inspected.text.trim().length > 0 ? `\nExtracted text:\n${inspected.text}` : ""
                ]
                  .filter(Boolean)
                  .join("\n")
              },
              {
                type: "file",
                uri: `data:application/pdf;base64,${Buffer.from(pdfBytes).toString("base64")}`,
                mime: "application/pdf",
                name: attachLabel
              }
            ]
            return {
              content,
              metadata: {
                engine: inspected.engine,
                pageCount: inspected.pageCount,
                pagesReturned: requestedPages,
                visualAttached: true
              }
            }
          }

          return {
            content: [
              {
                type: "text" as const,
                text: [
                  `Visual rendering unavailable (${rendered.reason}) and file (${fileStat.size} bytes) exceeds native PDF inline limit.`,
                  inspected.text || "[No extractable text on requested pages.]"
                ].join("\n\n")
              }
            ],
            metadata: {
              engine: inspected.engine,
              pageCount: inspected.pageCount,
              visualAttached: false
            }
          }
        }

        // Default: mode === "text"
        const maxChars = Math.max(
          1_000,
          Math.min(200_000, Math.floor(input.maxChars ?? (textOnlyProvider ? 16_000 : 60_000)))
        )
        const inspected = await inspectPdfFile(absPath, {
          pages: input.pages,
          maxPages: input.pages ? EXPLICIT_PDF_TEXT_MAX_PAGES : DEFAULT_PDF_TEXT_MAX_PAGES,
          maxChars
        })
        const headerLines: Array<string> = [
          `PDF: ${fileName} (pages ${inspected.pagesReturned[0] ?? 1}-${inspected.pagesReturned[inspected.pagesReturned.length - 1] ?? inspected.pageCount} of ${inspected.pageCount}, ${Math.max(1, Math.round(inspected.byteLength / 1024))} KB, engine=${inspected.engine})`
        ]
        if (inspected.metadata?.title) headerLines.push(`Title: ${inspected.metadata.title}`)
        if (inspected.metadata?.author) headerLines.push(`Author: ${inspected.metadata.author}`)
        if (inspected.likelyVisualOrScanned) {
          headerLines.push(
            'Note: Low text density or visual/diagram PDF detected (e.g. Figma/Skia export or scan). Call `read_pdf` with `mode: "visual"` (or `read`) to inspect pages visually.'
          )
        }
        if (!input.pages && inspected.pageCount > inspected.pagesReturned.length) {
          headerLines.push(
            `Showing first ${inspected.pagesReturned.length} of ${inspected.pageCount} pages. Pass \`pages: "${inspected.pagesReturned.length + 1}-${Math.min(inspected.pageCount, inspected.pagesReturned.length + DEFAULT_PDF_TEXT_MAX_PAGES)}"\` or \`mode: "search"\` for later pages.`
          )
        }
        const body =
          inspected.text.trim().length > 0
            ? inspected.text
            : "[No extractable text found on requested pages.]"
        return {
          content: [{ type: "text" as const, text: `${headerLines.join("\n")}\n\n${body}` }],
          metadata: {
            engine: inspected.engine,
            pageCount: inspected.pageCount,
            pagesReturned: inspected.pagesReturned,
            truncated: inspected.truncated,
            likelyVisualOrScanned: inspected.likelyVisualOrScanned
          }
        }
      },
      catch: (err) =>
        new Tool.Error({
          message: err instanceof Error ? err.message : String(err)
        })
    })
})

// --- Shared `WorkspaceTool` Adapter (`createReadPdfWorkspaceTool`) ---

const ReadPdfArgsJson = Schema.fromJsonString(
  Schema.Struct({
    path: Schema.NonEmptyString,
    mode: Schema.optionalKey(Schema.Literals(["text", "info", "search", "visual"] as const)),
    pages: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
    dpi: Schema.optionalKey(Schema.Number),
    maxChars: Schema.optionalKey(Schema.Number)
  })
)

export interface CreateReadPdfToolOptions {
  /**
   * Maximum allowed PDF file size in bytes (defaults to `MAX_NATIVE_PDF_ATTACH_BYTES`, 19 MiB).
   */
  readonly maxFileBytes?: number | undefined
  readonly getProviderId?: (() => string | undefined) | undefined
}

export function formatReadPdfToolResultContent(result: {
  readonly content?:
    | string
    | ReadonlyArray<{
        readonly type?: unknown
        readonly text?: unknown
        readonly name?: unknown
        readonly mime?: unknown
      }>
    | undefined
}): string {
  if (typeof result.content === "string") {
    return result.content
  }
  const parts = Array.isArray(result.content) ? result.content : []
  const chunks: Array<string> = []
  for (const part of parts) {
    if (part.type === "text" && typeof part.text === "string" && part.text.length > 0) {
      chunks.push(part.text)
    } else if (part.type === "file") {
      const label = typeof part.name === "string" ? part.name : "attachment"
      const mime = typeof part.mime === "string" ? part.mime : "application/octet-stream"
      chunks.push(`[Attached ${mime}: ${label}]`)
    }
  }
  return chunks.join("\n\n")
}

/**
 * Adapts `buildReadPdfTool` into the shared `WorkspaceTool` contract with bounded file-size
 * validation (`MAX_NATIVE_PDF_ATTACH_BYTES` default), `confineWorkspace` / `allowedRoots`
 * enforcement, page-range support, and read-only concurrency safety.
 */
export function createReadPdfWorkspaceTool(
  options: CreateReadPdfToolOptions = {}
): WorkspaceTool {
  const maxFileBytes = Math.max(
    64,
    Math.floor(options.maxFileBytes ?? MAX_NATIVE_PDF_ATTACH_BYTES)
  )

  return {
    name: READ_PDF_TOOL_NAME,
    description:
      "Inspect, search, extract Unicode text from, or visually render pages of a local PDF file. Supports `mode`: `text` (default), `info`, `search`, `visual`, optional `pages` range (e.g. `1-5`, `2,4`), and bounded size/character limits.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the local PDF file (relative to workspace or absolute)."
        },
        mode: {
          type: "string",
          description: "Inspection mode: 'text' (default), 'info', 'search', or 'visual'.",
          enum: ["text", "info", "search", "visual"]
        },
        pages: {
          type: "string",
          description: "Optional 1-based page range such as '1-5' or '2,4'."
        },
        query: {
          type: "string",
          description: "Search term required when mode is 'search'."
        },
        dpi: {
          type: "number",
          description: "Optional render DPI for mode='visual' (72-200, default 150)."
        },
        maxChars: {
          type: "number",
          description: "Optional maximum extracted characters (1000-200000)."
        }
      },
      required: ["path"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(ReadPdfArgsJson)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const v = decoded.value
      const parts = [v.path]
      if (v.mode && v.mode !== "text") parts.push(`mode=${v.mode}`)
      if (v.pages) parts.push(`pages=${v.pages}`)
      return parts.join(" ")
    },
    executeRaw: (rawArgs, context: WorkspaceToolContext): Effect.Effect<WorkspaceToolOutput> =>
      Effect.gen(function* () {
        const decoded = Schema.decodeOption(ReadPdfArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid `read_pdf` arguments. Expected `{ path: string, mode?: 'text'|'info'|'search'|'visual', pages?: string, query?: string, dpi?: number, maxChars?: number }`."
          }
        }

        const input = decoded.value
        const confine = isWorkspaceConfined(context)
        let absPath: string
        try {
          absPath = resolveInputPath(context.cwd, input.path, confine, context.allowedRoots)
        } catch (err) {
          return {
            ok: false,
            preview: "blocked by workspace guard",
            content: `read_pdf refused '${input.path}': ${err instanceof Error ? err.message : String(err)}`
          }
        }

        const statRes = yield* Effect.tryPromise({
          try: () => fs.stat(absPath),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.result)

        if (statRes._tag === "Failure") {
          return {
            ok: false,
            preview: "file not found",
            content: `read_pdf failed for '${input.path}': ${statRes.failure}`
          }
        }
        if (!statRes.success.isFile()) {
          return {
            ok: false,
            preview: "not a file",
            content: `read_pdf refused '${input.path}': target is not a regular file.`
          }
        }
        if (statRes.success.size > maxFileBytes) {
          return {
            ok: false,
            preview: "pdf exceeds size limit",
            content: `Refused read_pdf for '${path.basename(absPath)}': file size (${statRes.success.size} bytes) exceeds maximum allowed limit (${maxFileBytes} bytes).`
          }
        }

        const agentPdfTool = buildReadPdfTool({
          resolveSessionCwd: () => context.cwd,
          getSessionProviderId: () => options.getProviderId?.() ?? context.provider,
          maxFileBytes
        })

        const execRes = yield* agentPdfTool
          .execute(
            {
              path: absPath,
              mode: input.mode,
              pages: input.pages,
              query: input.query,
              dpi: input.dpi,
              maxChars: input.maxChars
            },
            { sessionID: context.sessionId } as never
          )
          .pipe(Effect.result)

        if (execRes._tag === "Failure") {
          const msg =
            execRes.failure &&
            typeof execRes.failure === "object" &&
            "message" in execRes.failure &&
            typeof (execRes.failure as { readonly message?: unknown }).message === "string"
              ? (execRes.failure as { readonly message: string }).message
              : String(execRes.failure)
          return {
            ok: false,
            preview: "pdf read failed",
            content: `read_pdf failed: ${msg}`
          }
        }

        const content = formatReadPdfToolResultContent(execRes.success)
        const meta = (execRes.success.metadata ?? {}) as Record<string, unknown>
        const pageCount = typeof meta["pageCount"] === "number" ? meta["pageCount"] : undefined
        const preview =
          pageCount !== undefined
            ? `${path.basename(absPath)} (${pageCount}p)`
            : `${content.length} chars`

        return {
          ok: true,
          preview,
          content: content.length > 0 ? content : "(empty PDF output)"
        }
      })
  }
}
