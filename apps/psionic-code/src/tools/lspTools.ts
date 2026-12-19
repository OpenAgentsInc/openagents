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
import {
  LspStdioClient,
  createStdioLspBackend,
  type StdioLspServerConfig
} from "./lspStdioClient.ts"
import type { WorkspaceTool } from "./workspaceTools.ts"

export {
  LSP_NAMESPACE,
  LspNamespaceError,
  LspStdioClient,
  LspWorkspaceManager,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  MAX_LSP_REFERENCES_DEFAULT,
  buildLspDynamicNamespaceRegistration,
  createStdioLspBackend,
  type LspDefinitionItem,
  type LspDiagnosticItem,
  type LspReferenceItem,
  type LspSymbolItem,
  type StdioLspServerConfig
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

/**
 * Compute a line-shift-resilient fingerprint for an LSP diagnostic
 * (`severity + normalized file + code + normalized message + optional trimmed line context`).
 */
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

/**
 * Compare pre-edit (`before`) and post-edit (`after`) LSP diagnostics using multiset
 * fingerprint subtraction + minimum-line-shift bipartite pairing so:
 * - Pre-existing warnings/errors shifted up or down by line insertions/deletions stay in `preExisting`.
 * - 100% of genuinely newly introduced diagnostics (even duplicate error codes on new lines)
 *   surface in `netNew` (`netNewErrors` + `netNewWarnings`).
 * - Fixed baseline diagnostics are reported in `resolved`.
 */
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

  // Group `after` entries by fingerprint so we can pair exact `(line, col)` first, then closest line
  const afterByFp = new Map<string, Array<(typeof afterIndexed)[number]>>()
  for (const entry of afterIndexed) {
    const list = afterByFp.get(entry.fp)
    if (list) list.push(entry)
    else afterByFp.set(entry.fp, [entry])
  }

  for (const [fp, afterGroup] of afterByFp) {
    const beforeGroup = beforeBuckets.get(fp)
    if (!beforeGroup || beforeGroup.length === 0) continue

    // Pass 1: exact `(line, col)` matches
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

    // Pass 2: minimum line/col distance pairing for shifted pre-existing diagnostics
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
  netNew.sort(compareDiagnostics)
  preExisting.sort(compareDiagnostics)

  const resolved: Array<LspDiagnosticItem> = []
  for (const group of beforeBuckets.values()) {
    for (const bEntry of group) {
      if (!bEntry.consumed) resolved.push(bEntry.item)
    }
  }
  resolved.sort(compareDiagnostics)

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
  private readonly baselineDiagnosticsByFile = new Map<string, ReadonlyArray<LspDiagnosticItem>>()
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
    const existingIdx = this.externalBackends.findIndex((b) => b.id === backend.id)
    if (existingIdx >= 0) {
      try {
        this.externalBackends[existingIdx]!.dispose()
      } catch {
        // Ignore teardown errors when replacing a backend
      }
      this.externalBackends[existingIdx] = backend
      return
    }
    this.externalBackends.push(backend)
  }

  registerStdioServer(config: StdioLspServerConfig): ExternalLspBackend {
    const backend = createStdioLspBackend(config)
    this.registerExternalBackend(backend)
    return backend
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
    this.baselineDiagnosticsByFile.clear()
  }

  setBaselineDiagnostics(
    filePath: string,
    diagnostics: ReadonlyArray<LspDiagnosticItem>,
    cwdOverride?: string
  ): void {
    const targetCwd = cwdOverride ?? this.cwd
    const confined = resolveConfinedPath(filePath, targetCwd)
    if (!confined.ok) return
    this.baselineDiagnosticsByFile.set(confined.canonical, [...diagnostics])
  }

  getBaselineDiagnostics(
    filePath: string,
    cwdOverride?: string
  ): ReadonlyArray<LspDiagnosticItem> | undefined {
    const targetCwd = cwdOverride ?? this.cwd
    const confined = resolveConfinedPath(filePath, targetCwd)
    if (!confined.ok) return undefined
    return this.baselineDiagnosticsByFile.get(confined.canonical)
  }

  captureDiagnosticBaseline(
    paths: ReadonlyArray<string>,
    cwdOverride?: string
  ): Effect.Effect<ReadonlyArray<LspDiagnosticItem>, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const raw = yield* self.queryRawDiagnostics({ paths }, targetCwd)
      for (const rawPath of paths) {
        const confined = resolveConfinedPath(rawPath, targetCwd)
        if (!confined.ok) continue
        const relFile = formatWorkspaceRelativePath(confined.canonical, targetCwd)
        const matching = raw.diagnostics.filter(
          (d) => d.file === relFile || d.file === confined.canonical
        )
        self.baselineDiagnosticsByFile.set(confined.canonical, matching)
      }
      return raw.diagnostics
    })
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

  private queryRawDiagnostics(
    input: {
      readonly paths?: ReadonlyArray<string> | undefined
      readonly severity?: "error" | "warning" | undefined
    },
    targetCwd: string
  ): Effect.Effect<
    { readonly diagnostics: ReadonlyArray<LspDiagnosticItem>; readonly totalCount: number },
    LspNamespaceError
  > {
    const self = this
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

        return {
          diagnostics: [...merged].sort(compareDiagnostics),
          totalCount: Math.max(merged.length, totalReported)
        }
      }

      const res = yield* self
        .ensureManager()
        .diagnosticsEffect(targetCwd, { severity: input.severity })
        .pipe(Effect.provide(NodePersistenceLayer))
      return {
        diagnostics: [...res.diagnostics].sort(compareDiagnostics),
        totalCount: Math.max(res.diagnostics.length, res.totalCount)
      }
    })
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
      const raw = yield* self.queryRawDiagnostics(input, targetCwd)
      if (input.paths && input.severity === undefined) {
        for (const reqPath of input.paths) {
          const confined = resolveConfinedPath(reqPath, targetCwd)
          if (!confined.ok) continue
          if (!self.baselineDiagnosticsByFile.has(confined.canonical)) {
            const relFile = formatWorkspaceRelativePath(confined.canonical, targetCwd)
            const fileDiags = raw.diagnostics.filter(
              (d) => d.file === relFile || d.file === confined.canonical
            )
            self.baselineDiagnosticsByFile.set(confined.canonical, fileDiags)
          }
        }
      }
      return boundLspDiagnostics(raw.diagnostics, {
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal,
        reportedTotalCount: raw.totalCount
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

  private missingStdioServerError(operation: string, filePath: string): LspNamespaceError {
    const ext = path.extname(filePath).toLowerCase() || "(no extension)"
    const configured =
      this.externalBackends.length > 0
        ? ` Configured external LSP servers: ${this.externalBackends
            .map((b) => `${b.id} (${b.extensions.join(", ")})`)
            .join("; ")}.`
        : " No external stdio LSP servers are currently registered."
    return new LspNamespaceError({
      message: `LSP operation '${operation}' is unavailable for '${filePath}' (${ext}): no configured stdio LSP server supports this file type.${configured} Register an LSP server via \`SessionLspBridge.registerStdioServer()\`.`
    })
  }

  hover(
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspHoverResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const confined = resolveConfinedPath(input.filePath, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.hover) {
        return yield* extBackend.hover(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
      }
      return yield* Effect.fail(self.missingStdioServerError("hover", input.filePath))
    })
  }

  goToImplementation(
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspImplementationResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const confined = resolveConfinedPath(input.filePath, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.goToImplementation) {
        return yield* extBackend.goToImplementation(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
      }
      return yield* Effect.fail(self.missingStdioServerError("goToImplementation", input.filePath))
    })
  }

  prepareCallHierarchy(
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspPrepareCallHierarchyResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const confined = resolveConfinedPath(input.filePath, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.prepareCallHierarchy) {
        return yield* extBackend.prepareCallHierarchy(targetCwd, {
          ...input,
          filePath: confined.canonical
        })
      }
      return yield* Effect.fail(
        self.missingStdioServerError("prepareCallHierarchy", input.filePath)
      )
    })
  }

  incomingCalls(
    input: {
      readonly item?: LspCallHierarchyItem | undefined
      readonly filePath?: string | undefined
      readonly line?: number | undefined
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspIncomingCallsResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const targetFile = input.filePath ?? input.item?.filePath ?? input.item?.uri
      if (!targetFile) {
        return yield* Effect.fail(
          new LspNamespaceError({
            message: "`lsp` operation `incomingCalls` requires `filePath` and 1-based `line` (or a prepared CallHierarchy `item`)."
          })
        )
      }
      const confined = resolveConfinedPath(targetFile, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.incomingCalls) {
        return yield* extBackend.incomingCalls(targetCwd, {
          ...input,
          ...(input.filePath !== undefined ? { filePath: confined.canonical } : {})
        })
      }
      return yield* Effect.fail(self.missingStdioServerError("incomingCalls", targetFile))
    })
  }

  outgoingCalls(
    input: {
      readonly item?: LspCallHierarchyItem | undefined
      readonly filePath?: string | undefined
      readonly line?: number | undefined
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    },
    cwdOverride?: string
  ): Effect.Effect<LspOutgoingCallsResult, LspNamespaceError> {
    const self = this
    const targetCwd = cwdOverride ?? this.cwd
    return Effect.gen(function* () {
      const targetFile = input.filePath ?? input.item?.filePath ?? input.item?.uri
      if (!targetFile) {
        return yield* Effect.fail(
          new LspNamespaceError({
            message: "`lsp` operation `outgoingCalls` requires `filePath` and 1-based `line` (or a prepared CallHierarchy `item`)."
          })
        )
      }
      const confined = resolveConfinedPath(targetFile, targetCwd)
      if (!confined.ok) {
        return yield* Effect.fail(new LspNamespaceError({ message: confined.error }))
      }
      const extBackend = self.findExternalBackend(confined.canonical)
      if (extBackend?.outgoingCalls) {
        return yield* extBackend.outgoingCalls(targetCwd, {
          ...input,
          ...(input.filePath !== undefined ? { filePath: confined.canonical } : {})
        })
      }
      return yield* Effect.fail(self.missingStdioServerError("outgoingCalls", targetFile))
    })
  }

  /**
   * Query incremental diagnostics for a mutated file after a successful `write` or `edit`,
   * subtracting pre-edit baseline diagnostics (`diffNetNewDiagnostics`) so post-edit reporting
   * surfaces 100% of `netNew` diagnostics while suppressing pre-existing / line-shifted noise.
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
          netNew: [],
          preExisting: [],
          resolved: [],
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
          netNew: [],
          preExisting: [],
          resolved: [],
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const canonPath = confined.canonical
      const resultOpt = yield* self
        .queryRawDiagnostics({ paths: [canonPath] }, targetCwd)
        .pipe(Effect.option)

      if (Option.isNone(resultOpt)) {
        return {
          supported: true,
          deduplicated: false,
          diagnostics: [],
          netNew: [],
          preExisting: [],
          resolved: [],
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const currentAll = resultOpt.value.diagnostics
      const hasPinnedBaseline = self.baselineDiagnosticsByFile.has(canonPath)
      const priorBaseline = self.baselineDiagnosticsByFile.get(canonPath) ?? []
      const diff = diffNetNewDiagnostics(priorBaseline, currentAll)
      // Advance baseline strictly to surviving `preExisting` matches (`|next| <= |prior|`) so
      // line-shifted legacy diagnostics stay tracked while agent-introduced bugs never enter baseline.
      self.baselineDiagnosticsByFile.set(canonPath, hasPinnedBaseline ? diff.preExisting : [])

      if (currentAll.length === 0) {
        self.lastDiagnosticsDigestByFile.delete(canonPath)
        return {
          supported: true,
          deduplicated: false,
          diagnostics: [],
          netNew: [],
          preExisting: [],
          resolved: diff.resolved,
          totalCount: 0,
          truncated: false,
          formattedBlock: undefined
        }
      }

      const allBounded = boundLspDiagnostics(currentAll, {
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal,
        reportedTotalCount: resultOpt.value.totalCount
      })
      const netNewDigest = computeDiagnosticsDigest(diff.netNew)
      const prevDigest = self.lastDiagnosticsDigestByFile.get(canonPath)

      if (diff.netNew.length === 0 || prevDigest === netNewDigest) {
        if (diff.netNew.length > 0) {
          self.lastDiagnosticsDigestByFile.set(canonPath, netNewDigest)
        } else {
          self.lastDiagnosticsDigestByFile.delete(canonPath)
        }
        return {
          supported: true,
          deduplicated: true,
          diagnostics: allBounded.diagnostics,
          netNew: [],
          preExisting: diff.preExisting,
          resolved: diff.resolved,
          totalCount: allBounded.totalCount,
          truncated: allBounded.truncated,
          formattedBlock: undefined
        }
      }

      self.lastDiagnosticsDigestByFile.set(canonPath, netNewDigest)
      const boundedNetNew = boundLspDiagnostics(diff.netNew, {
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal,
        reportedTotalCount: diff.netNew.length
      })
      const relFile = formatWorkspaceRelativePath(canonPath, targetCwd)
      const formattedBlock = formatLspDiagnosticsBlock(boundedNetNew.diagnostics, {
        file: relFile,
        totalCount: boundedNetNew.totalCount,
        maxPerFile: self.maxDiagnosticsPerFile,
        maxTotal: self.maxDiagnosticsTotal,
        preExistingCount: diff.preExisting.length,
        resolvedCount: diff.resolved.length
      })

      return {
        supported: true,
        deduplicated: false,
        diagnostics: allBounded.diagnostics,
        netNew: boundedNetNew.diagnostics,
        preExisting: diff.preExisting,
        resolved: diff.resolved,
        totalCount: allBounded.totalCount,
        truncated: boundedNetNew.truncated || allBounded.truncated,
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
    this.baselineDiagnosticsByFile.clear()
  }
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

const LspRangeSchema = Schema.Struct({
  startLine: Schema.Number,
  startCharacter: Schema.Number,
  endLine: Schema.Number,
  endCharacter: Schema.Number
})

const LspCallHierarchyItemSchema = Schema.Struct({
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
  maxResults: Schema.optionalKey(Schema.Number),
  item: Schema.optionalKey(LspCallHierarchyItemSchema)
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
  const POSITION_REQUIRED_OPS = new Set<LspOperation>([
    "definition",
    "references",
    "hover",
    "goToImplementation",
    "prepareCallHierarchy"
  ])

  return {
    name: LSP_TOOL_NAME,
    description:
      "Language Server Protocol code intelligence for TypeScript, Coax, and configured stdio LSP servers (`rust-analyzer`, `pyright`, `gopls`, `clangd`). Supports 9 operations: `diagnostics`, `definition`, `references`, `symbols`, `hover`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, and `outgoingCalls`.",
    origin: "builtin",
    parameters: {
      type: "object",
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
          description:
            "Optional identifier name on `line` (recommended over manual column math)."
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
      if (
        POSITION_REQUIRED_OPS.has(a.operation) ||
        a.operation === "incomingCalls" ||
        a.operation === "outgoingCalls"
      ) {
        const target = fp
          ? `${fp}${a.line !== undefined ? `:${a.line}` : ""}`
          : (a.item?.name ?? "")
        const sym = a.symbol ? ` (${a.symbol})` : ""
        return `${a.operation} ${target}${sym}`.trim()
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
              "Invalid `lsp` arguments. Expected `{ operation: 'diagnostics'|'definition'|'references'|'symbols'|'hover'|'goToImplementation'|'prepareCallHierarchy'|'incomingCalls'|'outgoingCalls', ... }`."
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
          Match.when("hover", () => {
            if (!filePath || args.line === undefined || !Number.isFinite(args.line)) {
              return Effect.succeed({
                ok: false,
                preview: "missing filePath or line",
                content: "Error: `lsp` operation `hover` requires `filePath` and 1-based `line`."
              })
            }
            return bridge
              .hover(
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
                  preview: res.found ? res.contents.split("\n")[0]!.slice(0, 60) : "no hover info",
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("goToImplementation", () => {
            if (!filePath || args.line === undefined || !Number.isFinite(args.line)) {
              return Effect.succeed({
                ok: false,
                preview: "missing filePath or line",
                content:
                  "Error: `lsp` operation `goToImplementation` requires `filePath` and 1-based `line`."
              })
            }
            return bridge
              .goToImplementation(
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
                  preview: `${res.implementations.length} implementation${res.implementations.length === 1 ? "" : "s"}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("prepareCallHierarchy", () => {
            if (!filePath || args.line === undefined || !Number.isFinite(args.line)) {
              return Effect.succeed({
                ok: false,
                preview: "missing filePath or line",
                content:
                  "Error: `lsp` operation `prepareCallHierarchy` requires `filePath` and 1-based `line`."
              })
            }
            return bridge
              .prepareCallHierarchy(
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
                  preview: `${res.items.length} call hierarchy item${res.items.length === 1 ? "" : "s"}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("incomingCalls", () => {
            if (
              !args.item &&
              (!filePath || args.line === undefined || !Number.isFinite(args.line))
            ) {
              return Effect.succeed({
                ok: false,
                preview: "missing item or filePath/line",
                content:
                  "Error: `lsp` operation `incomingCalls` requires either `item` or `filePath` and 1-based `line`."
              })
            }
            return bridge
              .incomingCalls(
                {
                  item: args.item,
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
                  preview: `${res.calls.length} incoming call${res.calls.length === 1 ? "" : "s"}`,
                  content: JSON.stringify(res, null, 2)
                }))
              )
          }),
          Match.when("outgoingCalls", () => {
            if (
              !args.item &&
              (!filePath || args.line === undefined || !Number.isFinite(args.line))
            ) {
              return Effect.succeed({
                ok: false,
                preview: "missing item or filePath/line",
                content:
                  "Error: `lsp` operation `outgoingCalls` requires either `item` or `filePath` and 1-based `line`."
              })
            }
            return bridge
              .outgoingCalls(
                {
                  item: args.item,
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
                  preview: `${res.calls.length} outgoing call${res.calls.length === 1 ? "" : "s"}`,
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
