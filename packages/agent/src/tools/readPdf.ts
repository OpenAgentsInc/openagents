// Firm reason: 6 (First-class read_pdf tool for @openagentsinc/agent with text, info, search, and visual modes, #14336).
import fs from "node:fs/promises"
import path from "node:path"
import { Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"
import {
  DEFAULT_PDF_RENDER_DPI,
  inspectPdfFile,
  MAX_PDF_RENDER_PAGES,
  parsePdfPageRange,
  renderPdfPagesToPng,
  searchPdfFile,
  slicePdfPages
} from "../pdfReader.ts"
import { PSIONIC_PROVIDER_ID } from "../psionicProviderPlugin.ts"

export const READ_PDF_TOOL_NAME = "read_pdf"
export const MAX_NATIVE_PDF_ATTACH_BYTES = 19 * 1024 * 1024 // 19 MiB safe margin under 20 MiB API cap

/**
 * Providers known to lack native `application/pdf` multimodal input support
 * (text-only or image-only local/hosted engines).
 */
export const isNonPdfProviderId = (providerId: string | undefined): boolean => {
  const norm = (providerId ?? "").trim().toLowerCase()
  return (
    norm === PSIONIC_PROVIDER_ID ||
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
}

const resolveInputPath = (cwd: string, rawPath: string): string => {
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
        const absPath = resolveInputPath(cwd, rawPath)
        const fileName = path.basename(absPath)
        const mode = input.mode ?? "text"
        const providerId = opts.getSessionProviderId?.(sid)
        const textOnlyProvider = isNonPdfProviderId(providerId)

        if (mode === "info") {
          const info = await inspectPdfFile(absPath, {
            pages: input.pages ?? "1-25",
            maxPages: 25,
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
              : info.pageCount > 20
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
          const stat = await fs.stat(absPath)
          let pdfBytes: Uint8Array | null = null
          let attachLabel = fileName
          if (stat.size <= MAX_NATIVE_PDF_ATTACH_BYTES) {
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
                  `Visual rendering unavailable (${rendered.reason}) and file (${stat.size} bytes) exceeds native PDF inline limit.`,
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
          maxPages: input.pages ? 100 : 20,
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
            `Showing first ${inspected.pagesReturned.length} of ${inspected.pageCount} pages. Pass \`pages: "${inspected.pagesReturned.length + 1}-${Math.min(inspected.pageCount, inspected.pagesReturned.length + 20)}"\` or \`mode: "search"\` for later pages.`
          )
        }
        const body = inspected.text.trim().length > 0 ? inspected.text : "[No extractable text found on requested pages.]"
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
