/**
 * First-party `psionic/oa-pdf` confined Effect v4 `WorkspaceTool` adapter (`read_pdf`).
 *
 * Executes PDF extraction strictly inside `ModWorkerSupervisor` over scoped
 * `OpaqueHandleTable` `fs:handle:*` handles + path-scrubbed `psionic_host.extract_pdf`
 * (`0` host bypasses, `0` raw host paths in guest, `0` `node:fs` / `fetch` / `process` imports).
 */
import path from "node:path"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import {
  createOpaqueHandleTable,
  type OpaqueHandleTable,
  type OpaqueHandleTableOptions
} from "@openagentsinc/agent/plugin/opaqueHandles.ts"
import { syncNodeFileSystem } from "@openagentsinc/agent/syncPersistenceLayer.ts"
import {
  READ_PDF_TOOL_NAME,
  type CreateReadPdfToolOptions
} from "@openagentsinc/agent/tools/readPdf.ts"
import {
  canonicalizeExistingOrMissingRoot,
  expandHomePrefix,
  isWorkspaceConfined,
  resolveToolPath
} from "@openagentsinc/agent/tools/workspace/pathConfinement.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolImageAttachment,
  WorkspaceToolOutput
} from "../../../../src/tools/workspaceTools.ts"

export { READ_PDF_TOOL_NAME, type CreateReadPdfToolOptions }

export type ScopedPdfHandleRunner = <A, E>(
  options: OpaqueHandleTableOptions,
  use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
) => Effect.Effect<A, E>

export interface CreatePdfPluginToolOptions {
  readonly readPdfOptions?: CreateReadPdfToolOptions | undefined
  readonly invokeViaModWorker: () => Promise<ModWorkerSupervisor>
  readonly withScopedHandleTable?: ScopedPdfHandleRunner | undefined
  readonly takeExtractedAttachments?:
    | ((fsHandleId: string) => {
        readonly images?: ReadonlyArray<WorkspaceToolImageAttachment> | undefined
      } | undefined)
    | undefined
  readonly onInvoked?: (() => void) | undefined
}

const DEFAULT_MAX_PDF_BYTES = 50 * 1024 * 1024

const ReadPdfArgsSchema = Schema.Struct({
  path: Schema.NonEmptyString,
  mode: Schema.optionalKey(Schema.Literals(["text", "info", "search", "visual"])),
  pages: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  dpi: Schema.optionalKey(Schema.Number),
  maxChars: Schema.optionalKey(Schema.Number)
})
const ReadPdfArgsJson = Schema.fromJsonString(ReadPdfArgsSchema)

function runWithHandles<A, E>(
  runner: ScopedPdfHandleRunner | undefined,
  options: OpaqueHandleTableOptions,
  use: (handles: OpaqueHandleTable) => Effect.Effect<A, E>
): Effect.Effect<A, E> {
  if (runner) return runner(options, use)
  return Effect.suspend(() => {
    const handles = createOpaqueHandleTable(options)
    return use(handles).pipe(Effect.ensuring(Effect.sync(() => handles.revokeAll("scope_closed"))))
  })
}

export function createReadPdfPluginTool(options: CreatePdfPluginToolOptions): WorkspaceTool {
  const maxFileBytes = Math.max(
    64,
    Math.floor(options.readPdfOptions?.maxFileBytes ?? DEFAULT_MAX_PDF_BYTES)
  )

  return {
    name: READ_PDF_TOOL_NAME,
    description:
      "Inspect, search, extract layout-accurate Unicode text from, or visually render pages of a PDF file. Modes: `text` (default; supports `pages` e.g. \"1-5\" or \"2,4\"), `info` (metadata, pageCount, outline/TOC, per-page text/image stats), `search` (full-text search with `query`), `visual` (renders requested `pages` up to 6 as PNG images).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to the PDF file." },
        mode: {
          type: "string",
          enum: ["text", "info", "search", "visual"],
          description: "Extraction mode (default: 'text')."
        },
        pages: {
          type: "string",
          description: "Optional 1-indexed page selector (e.g. '1-5' or '2,4')."
        },
        query: {
          type: "string",
          description: "Search query string when mode='search'."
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
          if (confine) {
            absPath = resolveToolPath(context.cwd, input.path, true, context.allowedRoots)
          } else {
            const expanded = expandHomePrefix(input.path.trim())
            absPath = canonicalizeExistingOrMissingRoot(
              path.isAbsolute(expanded) ? expanded : path.resolve(context.cwd, expanded)
            )
          }
        } catch (err) {
          return {
            ok: false,
            preview: "blocked by workspace guard",
            content: `read_pdf refused '${input.path}': ${err instanceof Error ? err.message : String(err)}`
          }
        }

        const statRes = yield* Effect.result(syncNodeFileSystem.stat(absPath))
        if (statRes._tag === "Failure") {
          return {
            ok: false,
            preview: "file not found",
            content: `read_pdf failed for '${input.path}': ${statRes.failure.message}`
          }
        }
        if (statRes.success.type !== "File") {
          return {
            ok: false,
            preview: "not a file",
            content: `read_pdf refused '${input.path}': target is not a regular file.`
          }
        }
        const fileBytes = Number(statRes.success.size)
        if (fileBytes > maxFileBytes) {
          return {
            ok: false,
            preview: "pdf exceeds size limit",
            content: `Refused read_pdf for '${path.basename(absPath)}': file size (${fileBytes} bytes) exceeds maximum allowed limit (${maxFileBytes} bytes).`
          }
        }

        const rootForHandle = path.dirname(absPath)
        const relForHandle = path.basename(absPath)
        const sup = yield* Effect.promise(() => options.invokeViaModWorker())
        let mintedHandleId = ""

        const modExit = yield* Effect.result(
          runWithHandles(
            options.withScopedHandleTable,
            { workspaceRoot: rootForHandle },
            (handles) =>
              handles
                .mintFsHandle({
                  relativePath: relForHandle,
                  permissions: ["read"],
                  pluginId: "psionic/oa-pdf"
                })
                .pipe(
                  Effect.flatMap((fsDesc) => {
                    mintedHandleId = fsDesc.handleId
                    return sup.invokeModToolEffect({
                      pluginId: "psionic/oa-pdf",
                      toolName: READ_PDF_TOOL_NAME,
                      args: {
                        fsHandleId: fsDesc.handleId,
                        ...(input.mode ? { mode: input.mode } : {}),
                        ...(input.pages !== undefined ? { pages: input.pages } : {}),
                        ...(input.query !== undefined ? { query: input.query } : {}),
                        ...(input.dpi !== undefined ? { dpi: input.dpi } : {}),
                        ...(input.maxChars !== undefined ? { maxChars: input.maxChars } : {})
                      },
                      handles
                    })
                  })
                )
          )
        )

        if (modExit._tag === "Failure") {
          const msg = modExit.failure.message
          return {
            ok: false,
            preview: "pdf read failed",
            content: msg.startsWith("read_pdf ") || msg.startsWith("Refused read_pdf") ? msg : `read_pdf failed: ${msg}`
          }
        }

        const out = modExit.success as {
          readonly ok?: boolean
          readonly formatted?: string
          readonly preview?: string
        }
        const attachments =
          mintedHandleId && options.takeExtractedAttachments
            ? options.takeExtractedAttachments(mintedHandleId)
            : undefined
        const content = typeof out.formatted === "string" ? out.formatted : JSON.stringify(out)
        const preview =
          typeof out.preview === "string" && out.preview.length > 0
            ? out.preview
            : `${content.length} chars`

        options.onInvoked?.()
        return {
          ok: true,
          preview,
          content: content.length > 0 ? content : "(empty PDF output)",
          ...(attachments?.images ? { images: attachments.images } : {})
        }
      })
  }
}
