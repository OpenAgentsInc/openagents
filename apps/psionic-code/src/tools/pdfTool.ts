/**
 * Layer 3 — `read_pdf` workspace tool adapter for Psionic Code (#14753).
 *
 * Adapts `@openagentsinc/agent/tools/readPdf.ts` (`buildReadPdfTool`) into Psionic Code's
 * `WorkspaceTool` contract with bounded file-size validation (`MAX_NATIVE_PDF_ATTACH_BYTES`
 * default, overridable for tests), page-range support, and read-only concurrency safety.
 */
import fs from "node:fs/promises"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  buildReadPdfTool,
  MAX_NATIVE_PDF_ATTACH_BYTES,
  READ_PDF_TOOL_NAME,
  type ReadPdfToolInput
} from "@openagentsinc/agent/tools/readPdf.ts"
import type { ToolExecutionContext } from "../contracts/tool.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export { MAX_NATIVE_PDF_ATTACH_BYTES, READ_PDF_TOOL_NAME, type ReadPdfToolInput }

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

function resolvePdfPath(cwd: string, rawPath: string): string {
  const trimmed = rawPath.trim()
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cwd, trimmed)
}

function formatToolResultContent(result: {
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
    executeRaw: (rawArgs, context: ToolExecutionContext): Effect.Effect<WorkspaceToolOutput> =>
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
        const absPath = resolvePdfPath(context.cwd, input.path)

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
          getSessionProviderId: () => options.getProviderId?.() ?? context.provider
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

        const content = formatToolResultContent(execRes.success)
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
