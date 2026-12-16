/**
 * Layer 3 — Lazy LSP code-intelligence tool (`lsp`) & passive post-edit diagnostics bridge
 * (`#14750`).
 *
 * Reuses the canonical Effect v4 `LspWorkspaceManager` from `@openagentsinc/agent/lspNamespace.ts`
 * with:
 * - Strictly lazy initialization: zero language-service startup until the first `lsp` tool call
 *   or supported `.ts`/`.tsx`/`.mts`/`.cts`/`.coax` file mutation.
 * - Deduplicated passive `<lsp_diagnostics>` feedback after `write`/`edit` mutations, bounded at
 *   `MAX_LSP_DIAGNOSTICS_PER_FILE` (15) per file and `MAX_LSP_DIAGNOSTICS_TOTAL` (40) total.
 * - Clean `ExternalLspBackend` extension seam for future external stdio LSP servers
 *   (`pyright`, `rust-analyzer`, `gopls`).
 */
import crypto from "node:crypto"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  LSP_NAMESPACE,
  LspNamespaceError,
  LspWorkspaceManager,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  MAX_LSP_REFERENCES_DEFAULT,
  buildLspDynamicNamespaceRegistration,
  formatWorkspaceRelativePath,
  normalizeToCanonicalAbsPath,
  type CanonicalAbsPath,
  type LspDefinitionItem,
  type LspDiagnosticItem,
  type LspReferenceItem,
  type LspSymbolItem
} from "@openagentsinc/agent/lspNamespace.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { WorkspaceTool } from "./workspaceTools.ts"

export {
  LSP_NAMESPACE,
  LspNamespaceError,
  LspWorkspaceManager,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  MAX_LSP_REFERENCES_DEFAULT,
  buildLspDynamicNamespaceRegistration,
  type LspDefinitionItem,
  type LspDiagnosticItem,
  type LspReferenceItem,
  type LspSymbolItem
}

export const LSP_TOOL_NAME = "lsp"

export const PASSIVE_LSP_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".coax"
])

export function isPassiveLspSupportedFile(filePath: string): boolean {
  const trimmed = filePath.trim()
  if (trimmed.length === 0) return false
  const ext = path.extname(trimmed).toLowerCase()
  return PASSIVE_LSP_EXTENSIONS.has(ext)
}

export interface LspDiagnosticsResult {
  readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
  readonly totalCount: number
  readonly truncated: boolean
}

export interface LspDefinitionResult {
  readonly definitions: ReadonlyArray<LspDefinitionItem>
}

export interface LspReferencesResult {
  readonly references: ReadonlyArray<LspReferenceItem>
  readonly totalCount: number
  readonly truncated: boolean
}

export interface LspSymbolsResult {
  readonly symbols: ReadonlyArray<LspSymbolItem>
}

/**
 * Extension seam for external stdio LSP servers (e.g. `pyright`, `rust-analyzer`, `gopls`).
 *
 * Registering a backend lets `SessionLspBridge` route both explicit `lsp` tool calls and
 * passive post-edit diagnostics for that server's file extensions without modifying core wiring.
 */
export interface ExternalLspBackend {
  readonly id: string
  readonly extensions: ReadonlyArray<string>
  readonly command?: readonly [string, ...Array<string>] | undefined
  readonly supportsFile: (filePath: string) => boolean
  readonly diagnostics: (
    cwd: string,
    input: {
      readonly paths?: ReadonlyArray<string> | undefined
      readonly severity?: "error" | "warning" | undefined
    }
  ) => Effect.Effect<LspDiagnosticsResult, LspNamespaceError>
  readonly definition?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspDefinitionResult, LspNamespaceError>)
    | undefined
  readonly references?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
          readonly includeDeclaration?: boolean | undefined
          readonly maxResults?: number | undefined
        }
      ) => Effect.Effect<LspReferencesResult, LspNamespaceError>)
    | undefined
  readonly symbols?:
    | ((
        cwd: string,
        input: {
          readonly query?: string | undefined
          readonly filePath?: string | undefined
        }
      ) => Effect.Effect<LspSymbolsResult, LspNamespaceError>)
    | undefined
  readonly dispose: () => void
}

export interface PassivePostEditDiagnosticsResult {
  readonly supported: boolean
  readonly deduplicated: boolean
  readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
  readonly totalCount: number
  readonly truncated: boolean
  readonly formattedBlock: string | undefined
}

export interface SessionLspBridgeOptions {
  readonly externalBackends?: ReadonlyArray<ExternalLspBackend> | undefined
  readonly maxDiagnosticsPerFile?: number | undefined
  readonly maxDiagnosticsTotal?: number | undefined
}

function compareDiagnostics(a: LspDiagnosticItem, b: LspDiagnosticItem): number {
  if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1
  if (a.file !== b.file) return a.file.localeCompare(b.file)
  if (a.line !== b.line) return a.line - b.line
  if (a.col !== b.col) return a.col - b.col
  if (a.code !== b.code) return a.code.localeCompare(b.code)
  return a.message.localeCompare(b.message)
}

export function boundLspDiagnostics(
  diagnostics: ReadonlyArray<LspDiagnosticItem>,
  options: {
    readonly maxPerFile?: number | undefined
    readonly maxTotal?: number | undefined
    readonly reportedTotalCount?: number | undefined
  } = {}
): LspDiagnosticsResult {
  const maxPerFile = Math.max(
    1,
    Math.min(MAX_LSP_DIAGNOSTICS_PER_FILE, options.maxPerFile ?? MAX_LSP_DIAGNOSTICS_PER_FILE)
  )
  const maxTotal = Math.max(
    1,
    Math.min(MAX_LSP_DIAGNOSTICS_TOTAL, options.maxTotal ?? MAX_LSP_DIAGNOSTICS_TOTAL)
  )
  const sorted = [...diagnostics].sort(compareDiagnostics)
  const perFileCounts = new Map<string, number>()
  const bounded: Array<LspDiagnosticItem> = []
  for (const item of sorted) {
    if (bounded.length >= maxTotal) break
    const seen = perFileCounts.get(item.file) ?? 0
    if (seen >= maxPerFile) continue
    perFileCounts.set(item.file, seen + 1)
    bounded.push(item)
  }
  const totalCount = Math.max(sorted.length, options.reportedTotalCount ?? 0)
  return {
    diagnostics: bounded,
    totalCount,
    truncated: bounded.length < totalCount
  }
}

export function computeDiagnosticsDigest(diagnostics: ReadonlyArray<LspDiagnosticItem>): string {
  const sorted = [...diagnostics].sort(compareDiagnostics)
  const canonical = sorted
    .map((d) => `${d.severity}|${d.file}|${d.line}|${d.col}|${d.code}|${d.message}`)
    .join("\n")
  return crypto.createHash("sha256").update(canonical).digest("hex")
}

export function formatLspDiagnosticsBlock(
  diagnostics: ReadonlyArray<LspDiagnosticItem>,
  options: {
    readonly file?: string | undefined
    readonly totalCount?: number | undefined
    readonly maxPerFile?: number | undefined
    readonly maxTotal?: number | undefined
  } = {}
): string | undefined {
  const bounded = boundLspDiagnostics(diagnostics, {
    maxPerFile: options.maxPerFile,
    maxTotal: options.maxTotal,
    reportedTotalCount: options.totalCount
  })
  if (bounded.diagnostics.length === 0) return undefined

  const attrs: Array<string> = []
  if (options.file) attrs.push(`file="${options.file}"`)
  attrs.push(`count="${bounded.diagnostics.length}"`)
  if (bounded.truncated) {
    attrs.push(`total="${bounded.totalCount}"`)
    attrs.push('truncated="true"')
  }

  const lines: Array<string> = [`<lsp_diagnostics ${attrs.join(" ")}>`]
  for (const d of bounded.diagnostics) {
    lines.push(`${d.file}:${d.line}:${d.col} ${d.severity} [${d.code}] ${d.message}`)
  }
  if (bounded.truncated) {
    const omitted = bounded.totalCount - bounded.diagnostics.length
    lines.push(
      `… (${omitted} more diagnostic${omitted === 1 ? "" : "s"} omitted; capped at ${MAX_LSP_DIAGNOSTICS_PER_FILE}/file, ${MAX_LSP_DIAGNOSTICS_TOTAL} total)`
    )
  }
  lines.push("</lsp_diagnostics>")
  return lines.join("\n")
}

function resolveConfinedPath(
  rawPathOrUri: string,
  cwd: string
): { readonly ok: true; readonly canonical: CanonicalAbsPath } | { readonly ok: false; readonly error: string } {
  const canonicalCwd = normalizeToCanonicalAbsPath(".", cwd)
  const canonical = normalizeToCanonicalAbsPath(rawPathOrUri, canonicalCwd)
  if (canonical !== canonicalCwd && !canonical.startsWith(`${canonicalCwd}${path.sep}`)) {
    return {
      ok: false,
      error: `Refused: '${rawPathOrUri}' escapes workspace root (${canonicalCwd}).`
    }
  }
  return { ok: true, canonical }
}

/**
 * Lazy per-session LSP bridge wrapping `LspWorkspaceManager` and optional `ExternalLspBackend`s.
 *
 * Performs zero language-service initialization until the first explicit `lsp` tool invocation
 * or passive post-edit diagnostic check on a supported file.
 */
export class SessionLspBridge {
  private readonly cwd: string
  private readonly maxDiagnosticsPerFile: number
  private readonly maxDiagnosticsTotal: number
  private readonly externalBackends: Array<ExternalLspBackend>
  private readonly lastDiagnosticsDigestByFile = new Map<string, string>()
  private manager: LspWorkspaceManager | null = null
  private disposed = false

  constructor(cwd: string, options: SessionLspBridgeOptions = {}) {
    this.cwd = cwd
    this.maxDiagnosticsPerFile = Math.min(
      MAX_LSP_DIAGNOSTICS_PER_FILE,
      Math.max(1, options.maxDiagnosticsPerFile ?? MAX_LSP_DIAGNOSTICS_PER_FILE)
    )
    this.maxDiagnosticsTotal = Math.min(
      MAX_LSP_DIAGNOSTICS_TOTAL,
      Math.max(1, options.maxDiagnosticsTotal ?? MAX_LSP_DIAGNOSTICS_TOTAL)
    )
    this.externalBackends = [...(options.externalBackends ?? [])]
  }

  getCwd(): string {
    return this.cwd
  }

  isInitialized(): boolean {
    return this.manager !== null
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getActiveServiceCount(): number {
    return this.manager?.getActiveServiceCount() ?? 0
  }

  getActiveProcessCount(): number {
    return this.manager?.getActiveProcessCount() ?? 0
  }

  registerExternalBackend(backend: ExternalLspBackend): void {
    this.externalBackends.push(backend)
  }

  getExternalBackends(): ReadonlyArray<ExternalLspBackend> {
    return this.externalBackends
  }

  private findExternalBackend(filePath: string): ExternalLspBackend | undefined {
    const ext = path.extname(filePath.trim()).toLowerCase()
    for (const backend of this.externalBackends) {
      if (backend.supportsFile(filePath) || (ext.length > 0 && backend.extensions.includes(ext))) {
        return backend
      }
    }
    return undefined
  }

  supportsPassiveDiagnostics(filePath: string): boolean {
    return isPassiveLspSupportedFile(filePath) || this.findExternalBackend(filePath) !== undefined
  }

  clearDiagnosticCache(): void {
    this.lastDiagnosticsDigestByFile.clear()
  }

  private ensureManager(): LspWorkspaceManager {
    if (this.manager === null) {
      this.manager = new LspWorkspaceManager()
      this.disposed = false
    }
    return this.manager
  }

  buildDynamicNamespaceRegistration() {
    return buildLspDynamicNamespaceRegistration(this.ensureManager())
  }

  diagnostics(
    input: {
      readonly paths?: ReadonlyArray<string> | undefined
      readonly severity?: "error" | "warning" | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspDiagnosticsResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const requestedPaths = input.paths
      if (requestedPaths && requestedPaths.length > 0) {
        const builtinPaths: Array<string> = []
        const byBackend = new Map<ExternalLspBackend, Array<string>>()

        for (const raw of requestedPaths) {
          const confined = resolveConfinedPath(raw, targetCwd)
          if (!confined.ok) {
            return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
          }
          const extBackend = self.findExternalBackend(confined.canonical)
          if (extBackend) {
            const list = byBackend.get(extBackend) ?? []
            list.push(confined.canonical)
            byBackend.set(extBackend, list)
          } else {
            builtinPaths.push(confined.canonical)
          }
        }

        const merged: Array<LspDiagnosticItem> = []
        let totalReported = 0

        if (builtinPaths.length > 0) {
          const res = yield* self
            .ensureManager()
            .diagnosticsEffect(targetCwd, {
              paths: builtinPaths,
              severity: input.severity
            })
            .pipe(Effect.provide(NodePersistenceLayer))
          merged.push(...res.diagnostics)
          totalReported += res.totalCount
        }

        for (const [backend, backendPaths] of byBackend.entries()) {
          const res = yield* backend.diagnostics(targetCwd, {
            paths: backendPaths,
            severity: input.severity
          })
          merged.push(...res.diagnostics)
          totalReported += res.totalCount
        }

        return boundLspDiagnostics(merged, {
          maxPerFile: self.maxDiagnosticsPerFile,
          maxTotal: self.maxDiagnosticsTotal,
          reportedTotalCount: totalReported
        })
      }

      const res = yield* self
        .ensureManager()
        .diagnosticsEffect(targetCwd, { severity: input.severity })
        .pipe(Effect.provide(NodePersistenceLayer))
      return boundLspDiagnostics(res.diagnostics, {
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal,
        reportedTotalCount: res.totalCount
      })
    })
  }

  definition(
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspDefinitionResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const confined = resolveConfinedPath(input.filePath, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.definition) {
        return yield* extBackend.definition(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
      }
      return yield* self
        .ensureManager()
        .definitionEffect(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
        .pipe(Effect.provide(NodePersistenceLayer))
    })
  }

  references(
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
      readonly includeDeclaration?: boolean | undefined
      readonly maxResults?: number | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspReferencesResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const confined = resolveConfinedPath(input.filePath, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.references) {
        return yield* extBackend.references(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
      }
      return yield* self
        .ensureManager()
        .referencesEffect(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
        .pipe(Effect.provide(NodePersistenceLayer))
    })
  }

  symbols(
    input: {
      readonly query?: string | undefined
      readonly filePath?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspSymbolsResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      if (input.filePath && input.filePath.trim().length > 0) {
        const confined = resolveConfinedPath(input.filePath, targetCwd)
        if (!confined.ok) {
          return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
        }
        const extBackend = self.findExternalBackend(confined.canonical)
        if (extBackend?.symbols) {
          return yield* extBackend.symbols(targetCwd, {
            ...input,
            filePath: confined.canonical
          })
        }
        return yield* self
          .ensureManager()
          .symbolsEffect(targetCwd, {
            ...input,
            filePath: confined.canonical
          })
          .pipe(Effect.provide(NodePersistenceLayer))
      }
      return yield* self
        .ensureManager()
        .symbolsEffect(targetCwd, input)
        .pipe(Effect.provide(NodePersistenceLayer))
    })
  }

  /**
   * Query incremental diagnostics for a mutated file after a successful `write` or `edit`,
   * deduplicating against the last reported diagnostic digest for that file so unchanged
   * diagnostics are never repeated across turns.
   */
  collectPassivePostEditDiagnostics(
    filePath: string,
    cwdOverride?: string
  ): Effect.Effect<PassivePostEditDiagnosticsResult> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      if (!self.supportsPassiveDiagnostics(filePath)) {
        return {
          supported: false,
          deduplicated: false,
          diagnostics: [],
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const confined = resolveConfinedPath(filePath, targetCwd)
      if (!confined.ok) {
        return {
          supported: false,
          deduplicated: false,
          diagnostics: [],
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const canonPath = confined.canonical
      const resultOpt = yield* self
        .diagnostics({ paths: [canonPath] }, targetCwd)
        .pipe(Effect.option)

      if (Option.isNone(resultOpt)) {
        return {
          supported: true,
          deduplicated: false,
          diagnostics: [],
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const bounded = boundLspDiagnostics(resultOpt.value.diagnostics, {
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal,
        reportedTotalCount: resultOpt.value.totalCount
      })

      if (bounded.diagnostics.length === 0) {
        self.lastDiagnosticsDigestByFile.delete(canonPath)
        return {
          supported: true,
          deduplicated: false,
          diagnostics: [],
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const digest = computeDiagnosticsDigest(bounded.diagnostics)
      const prevDigest = self.lastDiagnosticsDigestByFile.get(canonPath)
      if (prevDigest === digest) {
        return {
          supported: true,
          deduplicated: true,
          diagnostics: bounded.diagnostics,
          totalCount: bounded.totalCount,
          truncated: bounded.truncated,
          formattedBlock: undefined
        }
      }

      self.lastDiagnosticsDigestByFile.set(canonPath, digest)
      const relFile = formatWorkspaceRelativePath(canonPath, targetCwd)
      const formattedBlock = formatLspDiagnosticsBlock(bounded.diagnostics, {
        file: relFile,
        totalCount: bounded.totalCount,
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal
      })

      return {
        supported: true,
        deduplicated: false,
        diagnostics: bounded.diagnostics,
        totalCount: bounded.totalCount,
        truncated: bounded.truncated,
        formattedBlock
      }
    })
  }

  dispose(): void {
    this.disposed = true
    if (this.manager !== null) {
      this.manager.dispose()
      this.manager = null
    }
    for (const backend of this.externalBackends) {
      try {
        backend.dispose()
      } catch {
        // Isolate external backend teardown errors.
      }
    }
    this.lastDiagnosticsDigestByFile.clear()
  }
}

export const LspOperationSchema = Schema.Literals([
  "diagnostics",
  "definition",
  "references",
  "symbols"
])
export type LspOperation = typeof LspOperationSchema.Type

const StringArrayFromJson = Schema.fromJsonString(Schema.Array(Schema.String))

const LspToolArgsSchema = Schema.Struct({
  operation: LspOperationSchema,
  filePath: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Union([Schema.Array(Schema.String), Schema.String])),
  line: Schema.optionalKey(Schema.Number),
  character: Schema.optionalKey(Schema.Number),
  symbol: Schema.optionalKey(Schema.String),
  query: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.Literals(["error", "warning"])),
  includeDeclaration: Schema.optionalKey(Schema.Boolean),
  maxResults: Schema.optionalKey(Schema.Number)
})

const LspToolArgsJson = Schema.fromJsonString(LspToolArgsSchema)

const MutatedFilePathArgsJson = Schema.fromJsonString(
  Schema.Struct({
    filePath: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String)
  })
)

export function extractMutatedFilePath(rawArgs: string): string | undefined {
  const decoded = Schema.decodeOption(MutatedFilePathArgsJson)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const raw = decoded.value.filePath?.trim() || decoded.value.path?.trim()
  return raw && raw.length > 0 ? raw : undefined
}

function parseDiagnosticPaths(
  pathsArg: ReadonlyArray<string> | string | undefined,
  singleFilePath: string | undefined
): ReadonlyArray<string> | undefined {
  const collected: Array<string> = []
  if (Array.isArray(pathsArg)) {
    for (const p of pathsArg) {
      const trimmed = p.trim()
      if (trimmed.length > 0) collected.push(trimmed)
    }
  } else if (typeof pathsArg === "string") {
    const trimmed = pathsArg.trim()
    if (trimmed.length > 0) {
      const parsedJson = Schema.decodeOption(StringArrayFromJson)(trimmed)
      if (Option.isSome(parsedJson)) {
        for (const p of parsedJson.value) {
          const clean = p.trim()
          if (clean.length > 0) collected.push(clean)
        }
      } else {
        for (const part of trimmed.split(",")) {
          const clean = part.trim()
          if (clean.length > 0) collected.push(clean)
        }
      }
    }
  }
  if (singleFilePath && singleFilePath.trim().length > 0 && collected.length === 0) {
    collected.push(singleFilePath.trim())
  }
  return collected.length > 0 ? collected : undefined
}

export function createLspTool(bridge: SessionLspBridge): WorkspaceTool {
  return {
    name: LSP_TOOL_NAME,
    description:
      "Language Server Protocol code intelligence for TypeScript and Coax files. Supports `operation`: `diagnostics` (compiler errors/warnings capped at 15/file, 40 total), `definition` (jump to exact declaration from 1-based `{ filePath, line, symbol? }`), `references` (semantic call-sites across workspace), and `symbols` (file outline or workspace symbol search).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: ["diagnostics", "definition", "references", "symbols"],
          description: "LSP operation to execute."
        },
        filePath: {
          type: "string",
          description:
            "Workspace file/directory path or `file://` URI. Required for `definition` and `references`; optional for `diagnostics` and `symbols`."
        },
        paths: {
          type: "string",
          description:
            "Optional JSON array or comma-separated list of workspace file/directory paths for `diagnostics`."
        },
        line: {
          type: "number",
          description: "1-based line number (required for `definition` and `references`)."
        },
        symbol: {
          type: "string",
          description:
            "Optional identifier name on `line` (recommended over manual column math for `definition`/`references`)."
        },
        character: {
          type: "number",
          description: "Optional 1-based character column for `definition`/`references`."
        },
        query: {
          type: "string",
          description: "Optional symbol substring query for `symbols`."
        },
        severity: {
          type: "string",
          enum: ["error", "warning"],
          description: "Optional severity filter for `diagnostics` (`error` or `warning`)."
        },
        includeDeclaration: {
          type: "boolean",
          description: "Include declaration site in `references` (default: true)."
        },
        maxResults: {
          type: "number",
          description: "Maximum references to return (default: 100, max: 100)."
        }
      },
      required: ["operation"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(LspToolArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `lsp` arguments. Expected `{ operation: 'diagnostics'|'definition'|'references'|'symbols', ... }`."
        }
      }
      const args = decoded.value
      const filePath = args.filePath?.trim() || args.path?.trim()
      if (
        (args.operation === "definition" || args.operation === "references") &&
        (!filePath || args.line === undefined || !Number.isFinite(args.line))
      ) {
        return {
          ok: false,
          error: `\`lsp\` operation \`${args.operation}\` requires \`filePath\` and 1-based \`line\`.`
        }
      }
      if (args.operation === "symbols" && !filePath && (!args.query || args.query.trim().length === 0)) {
        return {
          ok: false,
          error: "`lsp` operation `symbols` requires either `filePath` or `query`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(LspToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const a = decoded.value
      const fp = a.filePath?.trim() || a.path?.trim()
      if (a.operation === "diagnostics") {
        const list = parseDiagnosticPaths(a.paths, fp)
        return list ? `diagnostics ${list.join(", ")}` : "diagnostics"
      }
      if (a.operation === "definition" || a.operation === "references") {
        const loc = fp ? `${fp}${a.line !== undefined ? `:${a.line}` : ""}` : ""
        const sym = a.symbol ? ` (${a.symbol})` : ""
        return `${a.operation} ${loc}${sym}`.trim()
      }
      if (a.query && fp) return `symbols "${a.query}" in ${fp}`
      if (a.query) return `symbols "${a.query}"`
      if (fp) return `symbols ${fp}`
      return "symbols"
    },
    executeRaw: (rawArgs, context) =>
      Effect.gen(function* () {
        const decoded = Schema.decodeOption(LspToolArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid lsp arguments",
            content:
              "Invalid `lsp` arguments. Expected `{ operation: 'diagnostics'|'definition'|'references'|'symbols', ... }`."
          }
        }
        const args = decoded.value
        const filePath = args.filePath?.trim() || args.path?.trim()

        return yield* Match.value(args.operation).pipe(
          Match.when("diagnostics", () => {
            const paths = parseDiagnosticPaths(args.paths, filePath)
            return bridge
              .diagnostics({ paths, severity: args.severity }, context.cwd)
              .pipe(
                Effect.map((res) => ({
                  ok: true,
                  preview: `${res.diagnostics.length} diagnostic${res.diagnostics.length === 1 ? "" : "s"}${res.truncated ? " (truncated)" : ""}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("definition", () => {
            if (!filePath || args.line === undefined || !Number.isFinite(args.line)) {
              return Effect.succeed({
                ok: false,
                preview: "missing filePath or line",
                content:
                  "Error: `lsp` operation `definition` requires `filePath` and 1-based `line`."
              })
            }
            return bridge
              .definition(
                {
                  filePath,
                  line: args.line,
                  character: args.character,
                  symbol: args.symbol
                },
                context.cwd
              )
              .pipe(
                Effect.map((res) => ({
                  ok: true,
                  preview: `${res.definitions.length} definition${res.definitions.length === 1 ? "" : "s"}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("references", () => {
            if (!filePath || args.line === undefined || !Number.isFinite(args.line)) {
              return Effect.succeed({
                ok: false,
                preview: "missing filePath or line",
                content:
                  "Error: `lsp` operation `references` requires `filePath` and 1-based `line`."
              })
            }
            return bridge
              .references(
                {
                  filePath,
                  line: args.line,
                  character: args.character,
                  symbol: args.symbol,
                  includeDeclaration: args.includeDeclaration,
                  maxResults: args.maxResults
                },
                context.cwd
              )
              .pipe(
                Effect.map((res) => ({
                  ok: true,
                  preview: `${res.references.length} reference${res.references.length === 1 ? "" : "s"}${res.truncated ? " (truncated)" : ""}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("symbols", () => {
            if (!filePath && (!args.query || args.query.trim().length === 0)) {
              return Effect.succeed({
                ok: false,
                preview: "missing filePath or query",
                content:
                  "Error: `lsp` operation `symbols` requires either `filePath` (document outline) or `query` (workspace search)."
              })
            }
            return bridge
              .symbols(
                {
                  filePath,
                  query: args.query
                },
                context.cwd
              )
              .pipe(
                Effect.map((res) => ({
                  ok: true,
                  preview: `${res.symbols.length} symbol${res.symbols.length === 1 ? "" : "s"}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.exhaustive
        )
      }).pipe(
        Effect.catchTag("LspNamespaceError", (err) =>
          Effect.succeed({
            ok: false,
            preview: "lsp error",
            content: `LSP error: ${err.message}`
          })
        )
      )
  }
}
