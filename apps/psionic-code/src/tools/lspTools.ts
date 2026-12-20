/**
 * Layer 3 — Lazy LSP code-intelligence tool (`lsp`) & passive post-edit diagnostics bridge
 * (`#14750`).
 *
 * Reuses `@openagentsinc/agent/lspNamespace.ts` and shared formatting/wire schemas from
 * `@openagentsinc/agent/lsp/lspToolFormatting.ts`.
 */
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  LSP_TOOL_NAME,
  LSP_TOOL_PARAMETERS_SCHEMA,
  LspCallHierarchyItemSchema,
  LspOperationSchema,
  LspRangeSchema,
  LspToolArgsJson,
  LspToolArgsSchema,
  PASSIVE_LSP_EXTENSIONS,
  boundLspDiagnostics,
  compareLspDiagnostics,
  computeDiagnosticFingerprint,
  computeDiagnosticsDigest,
  diffNetNewDiagnostics,
  extractMutatedFilePath,
  formatLspDiagnosticsBlock,
  isPassiveLspSupportedFile,
  parseLspDiagnosticPaths,
  resolveConfinedLspPath,
  summarizeLspToolArgs,
  validateLspToolInput,
  type DiffNetNewDiagnosticsOptions,
  type ExternalLspBackend,
  type LspCallHierarchyIncomingCall,
  type LspCallHierarchyItem,
  type LspCallHierarchyOutgoingCall,
  type LspDefinitionResult,
  type LspDiagnosticsResult,
  type LspHoverResult,
  type LspImplementationResult,
  type LspIncomingCallsResult,
  type LspOperation,
  type LspOutgoingCallsResult,
  type LspPrepareCallHierarchyResult,
  type LspRange,
  type LspReferencesResult,
  type LspSymbolsResult,
  type LspToolArgs,
  type NetNewDiagnosticsDiff,
  type PassivePostEditDiagnosticsResult,
  type SessionLspBridgeOptions
} from "@openagentsinc/agent/lsp/lspToolFormatting.ts"
import {
  LSP_NAMESPACE,
  LspNamespaceError,
  LspWorkspaceManager,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  MAX_LSP_REFERENCES_DEFAULT,
  buildLspDynamicNamespaceRegistration,
  formatWorkspaceRelativePath,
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
  LSP_TOOL_NAME,
  LSP_TOOL_PARAMETERS_SCHEMA,
  LspCallHierarchyItemSchema,
  LspNamespaceError,
  LspOperationSchema,
  LspRangeSchema,
  LspStdioClient,
  LspToolArgsJson,
  LspToolArgsSchema,
  LspWorkspaceManager,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  MAX_LSP_REFERENCES_DEFAULT,
  PASSIVE_LSP_EXTENSIONS,
  boundLspDiagnostics,
  buildLspDynamicNamespaceRegistration,
  compareLspDiagnostics,
  computeDiagnosticFingerprint,
  computeDiagnosticsDigest,
  createStdioLspBackend,
  diffNetNewDiagnostics,
  extractMutatedFilePath,
  formatLspDiagnosticsBlock,
  isPassiveLspSupportedFile,
  parseLspDiagnosticPaths,
  resolveConfinedLspPath,
  summarizeLspToolArgs,
  validateLspToolInput,
  type DiffNetNewDiagnosticsOptions,
  type ExternalLspBackend,
  type LspCallHierarchyIncomingCall,
  type LspCallHierarchyItem,
  type LspCallHierarchyOutgoingCall,
  type LspDefinitionItem,
  type LspDefinitionResult,
  type LspDiagnosticItem,
  type LspDiagnosticsResult,
  type LspHoverResult,
  type LspImplementationResult,
  type LspIncomingCallsResult,
  type LspOperation,
  type LspOutgoingCallsResult,
  type LspPrepareCallHierarchyResult,
  type LspRange,
  type LspReferenceItem,
  type LspReferencesResult,
  type LspSymbolItem,
  type LspSymbolsResult,
  type LspToolArgs,
  type NetNewDiagnosticsDiff,
  type PassivePostEditDiagnosticsResult,
  type SessionLspBridgeOptions,
  type StdioLspServerConfig
}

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
    const confined = resolveConfinedLspPath(filePath, targetCwd)
    if (!confined.ok) return
    this.baselineDiagnosticsByFile.set(confined.canonical, [...diagnostics])
  }

  getBaselineDiagnostics(
    filePath: string,
    cwdOverride?: string
  ): ReadonlyArray<LspDiagnosticItem> | undefined {
    const targetCwd = cwdOverride ?? this.cwd
    const confined = resolveConfinedLspPath(filePath, targetCwd)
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
        const confined = resolveConfinedLspPath(rawPath, targetCwd)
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
          const confined = resolveConfinedLspPath(raw, targetCwd)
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
          diagnostics: [...merged].sort(compareLspDiagnostics),
          totalCount: Math.max(merged.length, totalReported)
        }
      }

      const res = yield* self
        .ensureManager()
        .diagnosticsEffect(targetCwd, { severity: input.severity })
        .pipe(Effect.provide(NodePersistenceLayer))
      return {
        diagnostics: [...res.diagnostics].sort(compareLspDiagnostics),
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
          const confined = resolveConfinedLspPath(reqPath, targetCwd)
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
      const confined = resolveConfinedLspPath(input.filePath, targetCwd)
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
      const confined = resolveConfinedLspPath(input.filePath, targetCwd)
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
        const confined = resolveConfinedLspPath(input.filePath, targetCwd)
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
      const confined = resolveConfinedLspPath(input.filePath, targetCwd)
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
      const confined = resolveConfinedLspPath(input.filePath, targetCwd)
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
      const confined = resolveConfinedLspPath(input.filePath, targetCwd)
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
      const confined = resolveConfinedLspPath(targetFile, targetCwd)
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
      const confined = resolveConfinedLspPath(targetFile, targetCwd)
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

      const confined = resolveConfinedLspPath(filePath, targetCwd)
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

export function createLspTool(bridge: SessionLspBridge): WorkspaceTool {
  return {
    name: LSP_TOOL_NAME,
    description:
      "Language Server Protocol code intelligence for TypeScript, Coax, and configured stdio LSP servers (`rust-analyzer`, `pyright`, `gopls`, `clangd`). Supports 9 operations: `diagnostics`, `definition`, `references`, `symbols`, `hover`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, and `outgoingCalls`.",
    origin: "builtin",
    parameters: LSP_TOOL_PARAMETERS_SCHEMA,
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: validateLspToolInput,
    summarizeArgs: summarizeLspToolArgs,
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
            const paths = parseLspDiagnosticPaths(args.paths, filePath)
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
