/**
 * Shared LSP Wire Schemas, Result Contracts, Diagnostics Bounding, Line-Shift-Resilient
 * Net-New Diffing, `<lsp_diagnostics>` Formatting & Tool Argument Helpers.
 *
 * Hoisted from `apps/psionic-code/src/tools/lspTools.ts` so both `@openagentsinc/agent`
 * (`PsionicEngine`) and `apps/psionic-code` share a single canonical LSP formatting layer.
 */
import crypto from "node:crypto"
import path from "node:path"
import type * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  LspNamespaceError,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  normalizeToCanonicalAbsPath,
  type CanonicalAbsPath,
  type LspDefinitionItem,
  type LspDiagnosticItem,
  type LspReferenceItem,
  type LspSymbolItem
} from "../lspNamespace.ts"

export const LSP_TOOL_NAME = "lsp" as const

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

export interface LspRange {
  readonly startLine: number
  readonly startCharacter: number
  readonly endLine: number
  readonly endCharacter: number
}

export interface LspHoverResult {
  readonly found: boolean
  readonly contents: string
  readonly range?: LspRange | undefined
}

export interface LspImplementationResult {
  readonly implementations: ReadonlyArray<LspDefinitionItem>
}

export interface LspCallHierarchyItem {
  readonly name: string
  readonly kind: string
  readonly kindNumber?: number | undefined
  readonly detail?: string | undefined
  readonly uri: string
  readonly filePath: string
  readonly range: LspRange
  readonly selectionRange: LspRange
  readonly data?: unknown | undefined
}

export interface LspPrepareCallHierarchyResult {
  readonly items: ReadonlyArray<LspCallHierarchyItem>
}

export interface LspCallHierarchyIncomingCall {
  readonly from: LspCallHierarchyItem
  readonly fromRanges: ReadonlyArray<LspRange>
}

export interface LspIncomingCallsResult {
  readonly calls: ReadonlyArray<LspCallHierarchyIncomingCall>
}

export interface LspCallHierarchyOutgoingCall {
  readonly to: LspCallHierarchyItem
  readonly fromRanges: ReadonlyArray<LspRange>
}

export interface LspOutgoingCallsResult {
  readonly calls: ReadonlyArray<LspCallHierarchyOutgoingCall>
}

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
  readonly hover?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspHoverResult, LspNamespaceError>)
    | undefined
  readonly goToImplementation?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspImplementationResult, LspNamespaceError>)
    | undefined
  readonly prepareCallHierarchy?:
    | ((
        cwd: string,
        input: {
          readonly filePath: string
          readonly line: number
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspPrepareCallHierarchyResult, LspNamespaceError>)
    | undefined
  readonly incomingCalls?:
    | ((
        cwd: string,
        input: {
          readonly item?: LspCallHierarchyItem | undefined
          readonly filePath?: string | undefined
          readonly line?: number | undefined
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspIncomingCallsResult, LspNamespaceError>)
    | undefined
  readonly outgoingCalls?:
    | ((
        cwd: string,
        input: {
          readonly item?: LspCallHierarchyItem | undefined
          readonly filePath?: string | undefined
          readonly line?: number | undefined
          readonly character?: number | undefined
          readonly symbol?: string | undefined
        }
      ) => Effect.Effect<LspOutgoingCallsResult, LspNamespaceError>)
    | undefined
  readonly dispose: () => void
}

export interface NetNewDiagnosticsDiff {
  readonly netNew: ReadonlyArray<LspDiagnosticItem>
  readonly netNewErrors: ReadonlyArray<LspDiagnosticItem>
  readonly netNewWarnings: ReadonlyArray<LspDiagnosticItem>
  readonly preExisting: ReadonlyArray<LspDiagnosticItem>
  readonly resolved: ReadonlyArray<LspDiagnosticItem>
}

export interface DiffNetNewDiagnosticsOptions {
  readonly beforeLinesByFile?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  readonly afterLinesByFile?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
}

export interface PassivePostEditDiagnosticsResult {
  readonly supported: boolean
  readonly deduplicated: boolean
  readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
  readonly netNew: ReadonlyArray<LspDiagnosticItem>
  readonly preExisting: ReadonlyArray<LspDiagnosticItem>
  readonly resolved: ReadonlyArray<LspDiagnosticItem>
  readonly totalCount: number
  readonly truncated: boolean
  readonly formattedBlock: string | undefined
}

export interface SessionLspBridgeOptions {
  readonly externalBackends?: ReadonlyArray<ExternalLspBackend> | undefined
  readonly maxDiagnosticsPerFile?: number | undefined
  readonly maxDiagnosticsTotal?: number | undefined
}

export function compareLspDiagnostics(a: LspDiagnosticItem, b: LspDiagnosticItem): number {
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
  const sorted = [...diagnostics].sort(compareLspDiagnostics)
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
  const sorted = [...diagnostics].sort(compareLspDiagnostics)
  const canonical = sorted
    .map((d) => `${d.severity}|${d.file}|${d.line}|${d.col}|${d.code}|${d.message}`)
    .join("\n")
  return crypto.createHash("sha256").update(canonical).digest("hex")
}

export function computeDiagnosticFingerprint(
  diagnostic: LspDiagnosticItem,
  lineContext?: string | undefined
): string {
  const normFile = diagnostic.file.replace(/\\/g, "/").trim()
  const normCode = diagnostic.code.trim()
  const normMsg = diagnostic.message.replace(/\s+/g, " ").trim()
  const base = `${diagnostic.severity}|${normFile}|${normCode}|${normMsg}`
  return lineContext !== undefined ? `${base}|${lineContext.trim()}` : base
}

export function diffNetNewDiagnostics(
  before: ReadonlyArray<LspDiagnosticItem>,
  after: ReadonlyArray<LspDiagnosticItem>,
  options: DiffNetNewDiagnosticsOptions = {}
): NetNewDiagnosticsDiff {
  const lookupLine = (
    table: Readonly<Record<string, ReadonlyArray<string>>> | undefined,
    item: LspDiagnosticItem
  ): string | undefined => {
    if (!table) return undefined
    const lines = table[item.file] ?? table[item.file.replace(/\\/g, "/")]
    if (!lines) return undefined
    return lines[item.line - 1]
  }

  interface BucketEntry {
    readonly item: LspDiagnosticItem
    consumed: boolean
  }

  const beforeBuckets = new Map<string, Array<BucketEntry>>()
  for (const b of before) {
    const fp = computeDiagnosticFingerprint(b, lookupLine(options.beforeLinesByFile, b))
    const list = beforeBuckets.get(fp)
    if (list) list.push({ item: b, consumed: false })
    else beforeBuckets.set(fp, [{ item: b, consumed: false }])
  }

  const afterIndexed = after.map((item, idx) => ({
    idx,
    item,
    fp: computeDiagnosticFingerprint(item, lookupLine(options.afterLinesByFile, item)),
    matchedPreExisting: false
  }))

  const afterByFp = new Map<string, Array<(typeof afterIndexed)[number]>>()
  for (const entry of afterIndexed) {
    const list = afterByFp.get(entry.fp)
    if (list) list.push(entry)
    else afterByFp.set(entry.fp, [entry])
  }

  for (const [fp, afterGroup] of afterByFp) {
    const beforeGroup = beforeBuckets.get(fp)
    if (!beforeGroup || beforeGroup.length === 0) continue

    for (const aEntry of afterGroup) {
      const exactMatch = beforeGroup.find(
        (bEntry) =>
          !bEntry.consumed &&
          bEntry.item.line === aEntry.item.line &&
          bEntry.item.col === aEntry.item.col
      )
      if (exactMatch) {
        exactMatch.consumed = true
        aEntry.matchedPreExisting = true
      }
    }

    const remainingBefore = beforeGroup.filter((b) => !b.consumed)
    const remainingAfter = afterGroup.filter((a) => !a.matchedPreExisting)
    if (remainingBefore.length > 0 && remainingAfter.length > 0) {
      const candidatePairs: Array<{
        readonly bIdx: number
        readonly aIdx: number
        readonly lineDelta: number
        readonly colDelta: number
      }> = []
      for (let bIdx = 0; bIdx < remainingBefore.length; bIdx += 1) {
        const bItem = remainingBefore[bIdx]!.item
        for (let aIdx = 0; aIdx < remainingAfter.length; aIdx += 1) {
          const aItem = remainingAfter[aIdx]!.item
          candidatePairs.push({
            bIdx,
            aIdx,
            lineDelta: Math.abs(aItem.line - bItem.line),
            colDelta: Math.abs(aItem.col - bItem.col)
          })
        }
      }
      candidatePairs.sort(
        (p, q) =>
          p.lineDelta - q.lineDelta ||
          p.colDelta - q.colDelta ||
          p.bIdx - q.bIdx ||
          p.aIdx - q.aIdx
      )
      for (const pair of candidatePairs) {
        const bRef = remainingBefore[pair.bIdx]!
        const aRef = remainingAfter[pair.aIdx]!
        if (bRef.consumed || aRef.matchedPreExisting) continue
        bRef.consumed = true
        aRef.matchedPreExisting = true
      }
    }
  }

  const netNew: Array<LspDiagnosticItem> = []
  const preExisting: Array<LspDiagnosticItem> = []
  for (const entry of afterIndexed) {
    if (entry.matchedPreExisting) preExisting.push(entry.item)
    else netNew.push(entry.item)
  }
  netNew.sort(compareLspDiagnostics)
  preExisting.sort(compareLspDiagnostics)

  const resolved: Array<LspDiagnosticItem> = []
  for (const group of beforeBuckets.values()) {
    for (const bEntry of group) {
      if (!bEntry.consumed) resolved.push(bEntry.item)
    }
  }
  resolved.sort(compareLspDiagnostics)

  return {
    netNew,
    netNewErrors: netNew.filter((d) => d.severity === "error"),
    netNewWarnings: netNew.filter((d) => d.severity === "warning"),
    preExisting,
    resolved
  }
}

export function formatLspDiagnosticsBlock(
  diagnostics: ReadonlyArray<LspDiagnosticItem>,
  options: {
    readonly file?: string | undefined
    readonly totalCount?: number | undefined
    readonly maxPerFile?: number | undefined
    readonly maxTotal?: number | undefined
    readonly preExistingCount?: number | undefined
    readonly resolvedCount?: number | undefined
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
  if (options.preExistingCount !== undefined && options.preExistingCount > 0) {
    attrs.push(`pre_existing="${options.preExistingCount}"`)
  }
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
  if (options.preExistingCount !== undefined && options.preExistingCount > 0) {
    lines.push(
      `(${options.preExistingCount} pre-existing baseline diagnostic${options.preExistingCount === 1 ? "" : "s"} suppressed)`
    )
  }
  if (options.resolvedCount !== undefined && options.resolvedCount > 0) {
    lines.push(
      `(${options.resolvedCount} baseline diagnostic${options.resolvedCount === 1 ? "" : "s"} resolved)`
    )
  }
  lines.push("</lsp_diagnostics>")
  return lines.join("\n")
}

export function resolveConfinedLspPath(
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

export const LspOperationSchema = Schema.Literals([
  "diagnostics",
  "definition",
  "references",
  "symbols",
  "hover",
  "goToImplementation",
  "prepareCallHierarchy",
  "incomingCalls",
  "outgoingCalls"
])
export type LspOperation = typeof LspOperationSchema.Type

export const LspRangeSchema = Schema.Struct({
  startLine: Schema.Number,
  startCharacter: Schema.Number,
  endLine: Schema.Number,
  endCharacter: Schema.Number
})

export const LspCallHierarchyItemSchema = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  kindNumber: Schema.optionalKey(Schema.Number),
  detail: Schema.optionalKey(Schema.String),
  uri: Schema.String,
  filePath: Schema.String,
  range: LspRangeSchema,
  selectionRange: LspRangeSchema,
  data: Schema.optionalKey(Schema.Unknown)
})

const StringArrayFromJson = Schema.fromJsonString(Schema.Array(Schema.String))

export const LspToolArgsSchema = Schema.Struct({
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
  maxResults: Schema.optionalKey(Schema.Number),
  item: Schema.optionalKey(LspCallHierarchyItemSchema)
})

export type LspToolArgs = typeof LspToolArgsSchema.Type

export const LspToolArgsJson = Schema.fromJsonString(LspToolArgsSchema)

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

export function parseLspDiagnosticPaths(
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

const POSITION_REQUIRED_OPS: ReadonlySet<LspOperation> = new Set<LspOperation>([
  "definition",
  "references",
  "hover",
  "goToImplementation",
  "prepareCallHierarchy"
])

export const LSP_TOOL_PARAMETERS_SCHEMA = {
  type: "object" as const,
  properties: {
    operation: {
      type: "string",
      enum: [
        "diagnostics",
        "definition",
        "references",
        "symbols",
        "hover",
        "goToImplementation",
        "prepareCallHierarchy",
        "incomingCalls",
        "outgoingCalls"
      ],
      description: "LSP operation to execute."
    },
    filePath: {
      type: "string",
      description:
        "Workspace file/directory path or `file://` URI. Required for position-based operations (`definition`, `references`, `hover`, `goToImplementation`, `prepareCallHierarchy`, and `incomingCalls`/`outgoingCalls` when `item` is omitted)."
    },
    paths: {
      type: "string",
      description:
        "Optional JSON array or comma-separated list of workspace file/directory paths for `diagnostics`."
    },
    line: {
      type: "number",
      description: "1-based line number (required for position-based operations)."
    },
    symbol: {
      type: "string",
      description: "Optional identifier name on `line` (recommended over manual column math)."
    },
    character: {
      type: "number",
      description: "Optional 1-based character column."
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
    },
    item: {
      type: "object",
      description:
        "Optional CallHierarchyItem returned by `prepareCallHierarchy` for `incomingCalls`/`outgoingCalls`."
    }
  },
  required: ["operation"]
} as const

export function validateLspToolInput(
  input: unknown
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const decoded = Schema.decodeUnknownOption(LspToolArgsSchema)(input)
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      error:
        "Invalid `lsp` arguments. Expected `{ operation: 'diagnostics'|'definition'|'references'|'symbols'|'hover'|'goToImplementation'|'prepareCallHierarchy'|'incomingCalls'|'outgoingCalls', ... }`."
    }
  }
  const args = decoded.value
  const filePath = args.filePath?.trim() || args.path?.trim()
  if (
    POSITION_REQUIRED_OPS.has(args.operation) &&
    (!filePath || args.line === undefined || !Number.isFinite(args.line))
  ) {
    return {
      ok: false,
      error: `\`lsp\` operation \`${args.operation}\` requires \`filePath\` and 1-based \`line\`.`
    }
  }
  if (
    (args.operation === "incomingCalls" || args.operation === "outgoingCalls") &&
    !args.item &&
    (!filePath || args.line === undefined || !Number.isFinite(args.line))
  ) {
    return {
      ok: false,
      error: `\`lsp\` operation \`${args.operation}\` requires either \`item\` or \`filePath\` and 1-based \`line\`.`
    }
  }
  if (args.operation === "symbols" && !filePath && (!args.query || args.query.trim().length === 0)) {
    return {
      ok: false,
      error: "`lsp` operation `symbols` requires either `filePath` or `query`."
    }
  }
  return { ok: true }
}

export function summarizeLspToolArgs(rawArgs: string): string {
  const decoded = Schema.decodeOption(LspToolArgsJson)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const a = decoded.value
  const fp = a.filePath?.trim() || a.path?.trim()
  if (a.operation === "diagnostics") {
    const list = parseLspDiagnosticPaths(a.paths, fp)
    return list ? `diagnostics ${list.join(", ")}` : "diagnostics"
  }
  if (
    POSITION_REQUIRED_OPS.has(a.operation) ||
    a.operation === "incomingCalls" ||
    a.operation === "outgoingCalls"
  ) {
    const target = fp ? `${fp}${a.line !== undefined ? `:${a.line}` : ""}` : (a.item?.name ?? "")
    const sym = a.symbol ? ` (${a.symbol})` : ""
    return `${a.operation} ${target}${sym}`.trim()
  }
  if (a.query && fp) return `symbols "${a.query}" in ${fp}`
  if (a.query) return `symbols "${a.query}"`
  if (fp) return `symbols ${fp}`
  return "symbols"
}
