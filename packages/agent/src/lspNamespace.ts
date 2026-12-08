// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Lazy Tier-2 `lsp` Dynamic Tool Namespace (`packages/agent/src/lspNamespace.ts`, `#14267`).
 *
 * Exposes four read-only code-intelligence tools (`lsp.diagnostics`, `lsp.definition`,
 * `lsp.references`, `lsp.symbols`) behind `DynamicToolRegistry` (`0` tokens in static Tier-1
 * `event.tools`; 1 catalog line in `<dynamic_tool_catalog>`):
 *   - Branded `CanonicalAbsPath` & `FileUri` (`pathToFileURL`/`fileURLToPath` + `FileSystem.realPath`)
 *     eliminating `file://` vs `/abs/path` and macOS `/var` vs `/private/var` symlink bugs.
 *   - Human-friendly 1-based `{ filePath, line, symbol?, character? }` position resolution so models
 *     never need fragile manual UTF-16 column arithmetic.
 *   - Lazy per-root `ts.LanguageService` + Coax `coax check` / declaration index with a `10 MiB`
 *     file cap and deterministic `dispose()` teardown on `Scope` close / `OpenAgentsEngine.close()`.
 */
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Brand, ByteSize, Data, Effect, FileSystem, Layer, Option, Path, PlatformError, Schema } from "effect"

export class LspNamespaceError extends Data.TaggedError("LspNamespaceError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import ts from "typescript"
import type { DynamicNamespaceRegistration } from "./dynamicTools.ts"

export const LSP_NAMESPACE = "lsp"
export const MAX_LSP_FILE_BYTES = 10 * 1024 * 1024 // 10 MiB
export const MAX_LSP_DIAGNOSTICS_PER_FILE = 15
export const MAX_LSP_DIAGNOSTICS_TOTAL = 40
export const MAX_LSP_REFERENCES_DEFAULT = 100

// ============================================================================
// 1. Branded Path & URI Boundary Helpers (`CanonicalAbsPath` / `FileUri`)
// ============================================================================

export type CanonicalAbsPath = string & Brand.Brand<"CanonicalAbsPath">
export const CanonicalAbsPath = Brand.nominal<CanonicalAbsPath>()
export const CanonicalAbsPathSchema = Schema.String.pipe(Schema.brand("CanonicalAbsPath"))

export type FileUri = string & Brand.Brand<"FileUri">
export const FileUri = Brand.nominal<FileUri>()
export const FileUriSchema = Schema.String.pipe(Schema.brand("FileUri"))

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncRealpathNative = (p: string): string => fs.realpathSync.native(p)

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const syncReadFileUtf8 = (p: string): string => fs.readFileSync(p, "utf8")

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  realPath: (p) =>
    Effect.try({
      try: () => syncRealpathNative(p),
      catch: (cause) => toSyncFsError("realPath", p, cause)
    }),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => fs.readdirSync(p),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    }),
  readFileString: (p) =>
    Effect.try({
      try: () => syncReadFileUtf8(p),
      catch: (cause) => toSyncFsError("readFileString", p, cause)
    })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  Path.layer
)

const canonicalizeWithExistingAncestorEffect = (
  absPath: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const resolved = pathSvc.resolve(absPath)
    const direct = yield* fileSys.realPath(resolved).pipe(Effect.option)
    if (Option.isSome(direct)) return direct.value
    const tail: Array<string> = []
    let cur = resolved
    while (true) {
      const parent = pathSvc.dirname(cur)
      if (parent === cur) break
      tail.unshift(pathSvc.basename(cur))
      cur = parent
      const realParent = yield* fileSys.realPath(cur).pipe(Effect.option)
      if (Option.isSome(realParent)) {
        return pathSvc.join(realParent.value, ...tail)
      }
    }
    return resolved
  })

const canonicalizeWithExistingAncestor = (absPath: string): string =>
  Effect.runSync(
    canonicalizeWithExistingAncestorEffect(absPath).pipe(Effect.provide(SyncCompatPersistenceLayer))
  )

export const normalizeToCanonicalAbsPathEffect = (
  rawPathOrUri: string,
  cwd: string
): Effect.Effect<CanonicalAbsPath, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const trimmed = rawPathOrUri.trim()
    const canonicalCwd = yield* canonicalizeWithExistingAncestorEffect(cwd)
    if (!trimmed) {
      return CanonicalAbsPath(canonicalCwd)
    }
    if (trimmed.startsWith("file://")) {
      const fsPath = fileURLToPath(trimmed)
      return CanonicalAbsPath(yield* canonicalizeWithExistingAncestorEffect(fsPath))
    }
    const abs = pathSvc.isAbsolute(trimmed)
      ? pathSvc.resolve(trimmed)
      : pathSvc.resolve(canonicalCwd, trimmed)
    return CanonicalAbsPath(yield* canonicalizeWithExistingAncestorEffect(abs))
  })

/**
 * Normalizes a `file://` URI, absolute path, or workspace-relative path into a branded
 * `CanonicalAbsPath` with symlinks resolved (`/var` -> `/private/var` on macOS).
 */
export const normalizeToCanonicalAbsPath = (
  rawPathOrUri: string,
  cwd: string
): CanonicalAbsPath =>
  Effect.runSync(
    normalizeToCanonicalAbsPathEffect(rawPathOrUri, cwd).pipe(
      Effect.provide(SyncCompatPersistenceLayer)
    )
  )

export const toCanonicalFileUri = (absPath: CanonicalAbsPath): FileUri =>
  FileUri(pathToFileURL(absPath).href)

export const formatWorkspaceRelativePath = (
  absPath: CanonicalAbsPath,
  cwd: string
): string => {
  const canonicalCwd = normalizeToCanonicalAbsPath(".", cwd)
  const rel = path.relative(canonicalCwd, absPath).replace(/\\/g, "/")
  if (!rel) return "."
  if (rel.startsWith("..")) return absPath
  return rel
}

// ============================================================================
// 2. Human-Friendly 1-Based `(line, symbol | character)` Resolver
// ============================================================================

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export interface ResolvedSourcePosition {
  readonly offset: number
  readonly line: number // 1-based
  readonly character: number // 1-based
}

/**
 * Resolves `{ line, character?, symbol? }` (1-based) to an exact UTF-16 character offset in `text`.
 * When `symbol` is given, searches `line` first, then `±2` adjacent lines for a whole-identifier
 * match (falling back to substring match), eliminating manual column counting errors.
 */
export const resolveSourcePosition = (
  text: string,
  line1Based: number,
  character1Based?: number | undefined,
  symbol?: string | undefined
): ResolvedSourcePosition => {
  const lines = text.split("\n")
  const totalLines = Math.max(1, lines.length)
  const clampedLine = Math.max(1, Math.min(totalLines, Math.floor(line1Based || 1)))

  const lineStartOffsets = new Array<number>(totalLines)
  let acc = 0
  for (let i = 0; i < totalLines; i += 1) {
    lineStartOffsets[i] = acc
    acc += (lines[i]?.length ?? 0) + 1
  }

  const cleanSymbol = symbol?.trim() ?? ""
  if (cleanSymbol.length > 0) {
    const wordRe = new RegExp(`\\b${escapeRegExp(cleanSymbol)}\\b`)
    const candidateLines = [
      clampedLine,
      clampedLine - 1,
      clampedLine + 1,
      clampedLine - 2,
      clampedLine + 2
    ].filter((ln) => ln >= 1 && ln <= totalLines)

    for (const ln of candidateLines) {
      const lineText = lines[ln - 1] ?? ""
      const wordMatch = wordRe.exec(lineText)
      if (wordMatch && wordMatch.index >= 0) {
        return {
          offset: lineStartOffsets[ln - 1]! + wordMatch.index,
          line: ln,
          character: wordMatch.index + 1
        }
      }
    }
    for (const ln of candidateLines) {
      const lineText = lines[ln - 1] ?? ""
      const idx = lineText.indexOf(cleanSymbol)
      if (idx >= 0) {
        return {
          offset: lineStartOffsets[ln - 1]! + idx,
          line: ln,
          character: idx + 1
        }
      }
    }
  }

  const lineText = lines[clampedLine - 1] ?? ""
  if (typeof character1Based === "number" && Number.isFinite(character1Based) && character1Based >= 1) {
    const col0 = Math.max(0, Math.min(lineText.length, Math.floor(character1Based) - 1))
    return {
      offset: lineStartOffsets[clampedLine - 1]! + col0,
      line: clampedLine,
      character: col0 + 1
    }
  }

  // Default to first identifier token on the line when neither `symbol` nor `character` was provided
  const identMatch = /[A-Za-z_$][A-Za-z0-9_$]*/.exec(lineText)
  const col0 = identMatch ? identMatch.index : 0
  return {
    offset: lineStartOffsets[clampedLine - 1]! + col0,
    line: clampedLine,
    character: col0 + 1
  }
}

const getLinePreview = (text: string, line1Based: number): string => {
  const lines = text.split("\n")
  const raw = lines[Math.max(0, Math.min(lines.length - 1, line1Based - 1))] ?? ""
  return raw.trim().slice(0, 180)
}

// ============================================================================
// 3. Lazy TypeScript & Coax Workspace Language Manager
// ============================================================================

const IGNORED_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  "coverage",
  "target",
  ".opencode",
  ".cache"
])

const TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])
const MAX_INDEXED_TS_FILES_PER_ROOT = 2_500

interface CachedFileSnapshot {
  readonly version: string
  readonly text: string
  readonly snapshot: ts.IScriptSnapshot
}

interface TsProjectInstance {
  readonly projectRoot: CanonicalAbsPath
  readonly compilerOptions: ts.CompilerOptions
  readonly rootFileNames: Set<CanonicalAbsPath>
  readonly fileCache: Map<CanonicalAbsPath, CachedFileSnapshot>
  readonly languageService: ts.LanguageService
  lastUsedAtMs: number
}

export interface LspDiagnosticItem {
  readonly file: string
  readonly line: number
  readonly col: number
  readonly severity: "error" | "warning"
  readonly code: string
  readonly message: string
}

export interface LspDefinitionItem {
  readonly filePath: string
  readonly uri: FileUri
  readonly startLine: number
  readonly endLine: number
  readonly preview: string
}

export interface LspReferenceItem {
  readonly filePath: string
  readonly line: number
  readonly character: number
  readonly isDefinition: boolean
  readonly preview: string
}

export interface LspSymbolItem {
  readonly name: string
  readonly kind: string
  readonly filePath: string
  readonly startLine: number
  readonly endLine: number
}

const checkFileWithinSizeCapEffect = (
  absPath: CanonicalAbsPath
): Effect.Effect<
  | { readonly ok: true; readonly size: number; readonly mtimeMs: number }
  | { readonly ok: false; readonly error: string },
  never,
  FileSystem.FileSystem
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const statOpt = yield* fileSys.stat(absPath).pipe(Effect.option)
    if (Option.isNone(statOpt)) {
      return { ok: false as const, error: `File not found: ${absPath}` }
    }
    const stat = statOpt.value
    if (stat.type !== "File") {
      return { ok: false as const, error: `Target is not a regular file: ${absPath}` }
    }
    const size = Number(stat.size)
    if (size > MAX_LSP_FILE_BYTES) {
      return {
        ok: false as const,
        error: `Refused: ${absPath} (${size.toLocaleString("en-US")} bytes) exceeds 10 MiB LSP file-size cap.`
      }
    }
    const mtimeMs = Option.isSome(stat.mtime) ? stat.mtime.value.getTime() : 0
    return { ok: true as const, size, mtimeMs }
  })

const collectWorkspaceFilesByExtEffect = (
  rootDir: CanonicalAbsPath,
  exts: ReadonlySet<string>,
  maxFiles: number
): Effect.Effect<Array<CanonicalAbsPath>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const out: Array<CanonicalAbsPath> = []
    const walk = (dir: string): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function*() {
        if (out.length >= maxFiles) return
        const entriesOpt = yield* fileSys.readDirectory(dir).pipe(Effect.option)
        if (Option.isNone(entriesOpt)) return
        const sorted = [...entriesOpt.value].sort((a, b) => a.localeCompare(b))
        for (const name of sorted) {
          if (out.length >= maxFiles) return
          if (IGNORED_SCAN_DIRS.has(name)) continue
          const full = pathSvc.join(dir, name)
          const stOpt = yield* fileSys.stat(full).pipe(Effect.option)
          if (Option.isNone(stOpt)) continue
          const st = stOpt.value
          if (st.type === "Directory") {
            yield* walk(full)
          } else if (st.type === "File") {
            const ext = pathSvc.extname(name).toLowerCase()
            if (!exts.has(ext)) continue
            if (Number(st.size) <= MAX_LSP_FILE_BYTES) {
              out.push(CanonicalAbsPath(yield* canonicalizeWithExistingAncestorEffect(full)))
            }
          }
        }
      })
    yield* walk(rootDir)
    return out
  })

const findNearestTsConfigEffect = (
  startFileOrDir: CanonicalAbsPath,
  stopAtRoot: CanonicalAbsPath
): Effect.Effect<CanonicalAbsPath | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    let cur: string = startFileOrDir
    const curStat = yield* fileSys.stat(cur).pipe(Effect.option)
    if (Option.isNone(curStat) || curStat.value.type === "File") {
      cur = pathSvc.dirname(cur)
    }
    while (true) {
      const candidate = pathSvc.join(cur, "tsconfig.json")
      if (yield* fsExists(fileSys, candidate)) {
        return CanonicalAbsPath(yield* canonicalizeWithExistingAncestorEffect(candidate))
      }
      if (cur === stopAtRoot) break
      const parent = pathSvc.dirname(cur)
      if (parent === cur) break
      if (!parent.startsWith(stopAtRoot)) break
      cur = parent
    }
    return null
  })

const resolveCoaxBinaryEffect = (
  workspaceRoot: CanonicalAbsPath
): Effect.Effect<string | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    let cur: string = workspaceRoot
    for (let depth = 0; depth < 5; depth += 1) {
      const localBin = pathSvc.join(cur, "coax", "bin", "coax")
      if (yield* fsExists(fileSys, localBin)) return localBin
      const parent = pathSvc.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    const cacheDir = pathSvc.join(os.homedir(), ".cache", "coax-release")
    if (yield* fsExists(fileSys, cacheDir)) {
      const entriesOpt = yield* fileSys.readDirectory(cacheDir).pipe(Effect.option)
      if (Option.isSome(entriesOpt)) {
        const entries = [...entriesOpt.value].sort().reverse()
        for (const e of entries) {
          const bin = pathSvc.join(cacheDir, e, "coax")
          if (yield* fsExists(fileSys, bin)) return bin
        }
      }
    }
    return null
  })

const COAX_DECL_RE =
  /^\s*(?:pub\s+)?(proc|fn|struct|enum|const|type)\s+([A-Za-z_][A-Za-z0-9_]*)\b/

export class LspWorkspaceManager {
  private readonly tsProjects = new Map<CanonicalAbsPath, TsProjectInstance>()
  private readonly activeProcesses = new Set<ChildProcess>()
  private disposed = false

  getActiveServiceCount(): number {
    return this.tsProjects.size
  }

  getActiveProcessCount(): number {
    return this.activeProcesses.size
  }

  isDisposed(): boolean {
    return this.disposed
  }

  dispose(): void {
    this.disposed = true
    for (const proj of this.tsProjects.values()) {
      try {
        proj.languageService.dispose()
      } catch {
        // ignore dispose errors
      }
      proj.fileCache.clear()
      proj.rootFileNames.clear()
    }
    this.tsProjects.clear()
    for (const proc of this.activeProcesses) {
      try {
        proc.kill("SIGKILL")
      } catch {
        // ignore kill errors
      }
    }
    this.activeProcesses.clear()
  }

  private getOrCreateTsProjectEffect(
    targetPath: CanonicalAbsPath,
    workspaceRoot: CanonicalAbsPath
  ): Effect.Effect<TsProjectInstance, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      if (self.disposed) {
        self.disposed = false
      }
      const tsConfigPath = yield* findNearestTsConfigEffect(targetPath, workspaceRoot)
      const projectRoot = tsConfigPath
        ? CanonicalAbsPath(pathSvc.dirname(tsConfigPath))
        : workspaceRoot

      const existing = self.tsProjects.get(projectRoot)
      if (existing) {
        existing.lastUsedAtMs = Date.now()
        if (
          (yield* fsExists(fileSys, targetPath)) &&
          TS_EXTENSIONS.has(pathSvc.extname(targetPath).toLowerCase())
        ) {
          existing.rootFileNames.add(targetPath)
        }
        return existing
      }

      let compilerOptions: ts.CompilerOptions = {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        allowJs: true,
        jsx: ts.JsxEmit.ReactJSX,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        allowImportingTsExtensions: true,
        esModuleInterop: true,
        resolveJsonModule: true
      }
      const rootFileNames = new Set<CanonicalAbsPath>()

      if (tsConfigPath) {
        const readRes = ts.readConfigFile(tsConfigPath, ts.sys.readFile)
        if (!readRes.error && readRes.config) {
          const parsed = ts.parseJsonConfigFileContent(
            readRes.config,
            ts.sys,
            projectRoot,
            { noEmit: true, skipLibCheck: true },
            tsConfigPath
          )
          compilerOptions = {
            ...compilerOptions,
            ...parsed.options,
            noEmit: true,
            skipLibCheck: true
          }
          for (const fn of parsed.fileNames.slice(0, MAX_INDEXED_TS_FILES_PER_ROOT)) {
            const canon = CanonicalAbsPath(yield* canonicalizeWithExistingAncestorEffect(fn))
            const cap = yield* checkFileWithinSizeCapEffect(canon)
            if (cap.ok) rootFileNames.add(canon)
          }
        }
      }

      if (rootFileNames.size === 0) {
        for (const f of yield* collectWorkspaceFilesByExtEffect(
          projectRoot,
          TS_EXTENSIONS,
          MAX_INDEXED_TS_FILES_PER_ROOT
        )) {
          rootFileNames.add(f)
        }
      }
      if (
        (yield* fsExists(fileSys, targetPath)) &&
        TS_EXTENSIONS.has(pathSvc.extname(targetPath).toLowerCase())
      ) {
        const cap = yield* checkFileWithinSizeCapEffect(targetPath)
        if (cap.ok) rootFileNames.add(targetPath)
      }

      const fileCache = new Map<CanonicalAbsPath, CachedFileSnapshot>()

      const getCachedEntry = (rawFileName: string): CachedFileSnapshot | undefined => {
        const canon = CanonicalAbsPath(canonicalizeWithExistingAncestor(rawFileName))
        const stat = syncStatOrNull(canon)
        if (!stat) {
          fileCache.delete(canon)
          return undefined
        }
        if (!stat.isFile() || stat.size > MAX_LSP_FILE_BYTES) {
          return undefined
        }
        const ver = `${stat.mtimeMs}:${stat.size}`
        const prev = fileCache.get(canon)
        if (prev && prev.version === ver) {
          return prev
        }
        const text = syncReadFileUtf8(canon)
        const next: CachedFileSnapshot = {
          version: ver,
          text,
          snapshot: ts.ScriptSnapshot.fromString(text)
        }
        fileCache.set(canon, next)
        return next
      }

      const host: ts.LanguageServiceHost = {
        getScriptFileNames: () => [...rootFileNames],
        getScriptVersion: (fileName) => getCachedEntry(fileName)?.version ?? "0",
        getScriptSnapshot: (fileName) => getCachedEntry(fileName)?.snapshot,
        getCurrentDirectory: () => projectRoot,
        getCompilationSettings: () => compilerOptions,
        getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
        fileExists: (fileName) => ts.sys.fileExists(fileName),
        readFile: (fileName) => {
          try {
            const st = syncStatOrNull(fileName)
            if (!st || st.size > MAX_LSP_FILE_BYTES) return undefined
            return syncReadFileUtf8(fileName)
          } catch {
            return undefined
          }
        },
        readDirectory: ts.sys.readDirectory,
        directoryExists: ts.sys.directoryExists,
        getDirectories: ts.sys.getDirectories,
        realpath: (p) => canonicalizeWithExistingAncestor(p)
      }

      const languageService = ts.createLanguageService(host, ts.createDocumentRegistry())
      const instance: TsProjectInstance = {
        projectRoot,
        compilerOptions,
        rootFileNames,
        fileCache,
        languageService,
        lastUsedAtMs: Date.now()
      }
      self.tsProjects.set(projectRoot, instance)
      return instance
    })
  }

  private collectCoaxDiagnosticsEffect(
    coaxFiles: ReadonlyArray<CanonicalAbsPath>,
    workspaceRoot: CanonicalAbsPath
  ): Effect.Effect<Array<LspDiagnosticItem>, never, FileSystem.FileSystem | Path.Path> {
    const self = this
    return Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const out: Array<LspDiagnosticItem> = []
      const coaxBin = yield* resolveCoaxBinaryEffect(workspaceRoot)

      if (coaxBin && coaxFiles.length > 0) {
        const uniqueTargets = Array.from(new Set(coaxFiles)).slice(0, 8)
        for (const target of uniqueTargets) {
          const res = yield* Effect.promise(
            () =>
              new Promise<{ readonly stdout: string; readonly stderr: string }>((resolve) => {
                let stdout = ""
                let stderr = ""
                let settled = false
                const proc = spawn(coaxBin, ["check", target], {
                  cwd: workspaceRoot,
                  stdio: ["ignore", "pipe", "pipe"]
                })
                self.activeProcesses.add(proc)
                const timer = setTimeout(() => {
                  if (!settled) {
                    settled = true
                    self.activeProcesses.delete(proc)
                    try {
                      proc.kill("SIGKILL")
                    } catch {
                      // ignore
                    }
                    resolve({ stdout, stderr })
                  }
                }, 10_000)
                proc.stdout?.on("data", (d: Buffer) => {
                  if (stdout.length < 65_536) stdout += d.toString("utf8")
                })
                proc.stderr?.on("data", (d: Buffer) => {
                  if (stderr.length < 65_536) stderr += d.toString("utf8")
                })
                proc.on("close", () => {
                  clearTimeout(timer)
                  self.activeProcesses.delete(proc)
                  if (!settled) {
                    settled = true
                    resolve({ stdout, stderr })
                  }
                })
                proc.on("error", () => {
                  clearTimeout(timer)
                  self.activeProcesses.delete(proc)
                  if (!settled) {
                    settled = true
                    resolve({ stdout, stderr })
                  }
                })
              })
          )
          const combined = `${res.stdout}\n${res.stderr}`
          const diagLineRe =
            /^([^\s:][^:]*\.coax):(\d+):(\d+):\s*(error|warning)(?:\[([A-Z0-9_]+)\])?:\s*(.+)$/gm
          for (const m of combined.matchAll(diagLineRe)) {
            const rawFile = m[1]!
            const canonFile = yield* normalizeToCanonicalAbsPathEffect(rawFile, workspaceRoot)
            out.push({
              file: formatWorkspaceRelativePath(canonFile, workspaceRoot),
              line: Number.parseInt(m[2]!, 10) || 1,
              col: Number.parseInt(m[3]!, 10) || 1,
              severity: m[4] === "warning" ? "warning" : "error",
              code: m[5] ?? "COAX",
              message: m[6]!.trim()
            })
          }
        }
        if (out.length > 0) return out
      }

      // Fast fallback Coax structural check (conflict markers & unbalanced delimiter check)
      for (const file of coaxFiles) {
        const cap = yield* checkFileWithinSizeCapEffect(file)
        if (!cap.ok) continue
        const textOpt = yield* fileSys.readFileString(file).pipe(Effect.option)
        if (Option.isNone(textOpt)) continue
        const lines = textOpt.value.split("\n")
        let braceDepth = 0
        let lastOpenBraceLine = 1
        for (let i = 0; i < lines.length; i += 1) {
          const ln = lines[i]!
          if (ln.startsWith("<<<<<<< ") || ln.startsWith("=======") || ln.startsWith(">>>>>>> ")) {
            out.push({
              file: formatWorkspaceRelativePath(file, workspaceRoot),
              line: i + 1,
              col: 1,
              severity: "error",
              code: "COAX_CONFLICT",
              message: "Unresolved git merge conflict marker."
            })
          }
          const stripped = ln.replace(/\/\/.*$/, "").replace(/"(?:\\.|[^"\\])*"/g, '""')
          for (let c = 0; c < stripped.length; c += 1) {
            if (stripped[c] === "{") {
              if (braceDepth === 0) lastOpenBraceLine = i + 1
              braceDepth += 1
            } else if (stripped[c] === "}") {
              braceDepth -= 1
              if (braceDepth < 0) {
                out.push({
                  file: formatWorkspaceRelativePath(file, workspaceRoot),
                  line: i + 1,
                  col: c + 1,
                  severity: "error",
                  code: "COAX_SYNTAX",
                  message: "Unexpected closing `}`."
                })
                braceDepth = 0
              }
            }
          }
        }
        if (braceDepth > 0) {
          out.push({
            file: formatWorkspaceRelativePath(file, workspaceRoot),
            line: lastOpenBraceLine,
            col: 1,
            severity: "error",
            code: "COAX_SYNTAX",
            message: `Unclosed \`{\` block (${braceDepth} remaining at EOF).`
          })
        }
      }
      return out
    })
  }

  diagnosticsEffect(
    cwd: string,
    input: {
      readonly paths?: ReadonlyArray<string> | undefined
      readonly severity?: "error" | "warning" | undefined
    }
  ): Effect.Effect<
    {
      readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
      readonly totalCount: number
      readonly truncated: boolean
    },
    LspNamespaceError,
    FileSystem.FileSystem | Path.Path
  > {
    const self = this
    return Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const workspaceRoot = yield* normalizeToCanonicalAbsPathEffect(".", cwd)
      const targetPaths: Array<CanonicalAbsPath> = []

      if (Array.isArray(input.paths) && input.paths.length > 0) {
        for (const raw of input.paths) {
          const canon = yield* normalizeToCanonicalAbsPathEffect(raw, workspaceRoot)
          const stOpt = yield* fileSys.stat(canon).pipe(Effect.option)
          if (Option.isSome(stOpt) && stOpt.value.type === "Directory") {
            targetPaths.push(
              ...(yield* collectWorkspaceFilesByExtEffect(
                canon,
                new Set([...TS_EXTENSIONS, ".coax"]),
                120
              ))
            )
          } else {
            const cap = yield* checkFileWithinSizeCapEffect(canon)
            if (!cap.ok) {
              return yield* Effect.fail(new LspNamespaceError({ message: cap.error }))
            }
            targetPaths.push(canon)
          }
        }
      } else {
        targetPaths.push(
          ...(yield* collectWorkspaceFilesByExtEffect(
            workspaceRoot,
            new Set([...TS_EXTENSIONS, ".coax"]),
            120
          ))
        )
      }

      const tsFiles = targetPaths.filter((p) => TS_EXTENSIONS.has(pathSvc.extname(p).toLowerCase()))
      const coaxFiles = targetPaths.filter((p) => pathSvc.extname(p).toLowerCase() === ".coax")
      const collected: Array<LspDiagnosticItem> = []

      for (const tsFile of tsFiles) {
        const proj = yield* self.getOrCreateTsProjectEffect(tsFile, workspaceRoot)
        const ls = proj.languageService
        const rawDiags = [
          ...ls.getSyntacticDiagnostics(tsFile),
          ...ls.getSemanticDiagnostics(tsFile)
        ]
        const fileItems: Array<LspDiagnosticItem> = []
        for (const d of rawDiags) {
          const sev: "error" | "warning" | null =
            d.category === ts.DiagnosticCategory.Error
              ? "error"
              : d.category === ts.DiagnosticCategory.Warning
                ? "warning"
                : null
          if (!sev) continue
          if (input.severity === "error" && sev !== "error") continue
          let line = 1
          let col = 1
          if (d.file && typeof d.start === "number") {
            const lc = d.file.getLineAndCharacterOfPosition(d.start)
            line = lc.line + 1
            col = lc.character + 1
          }
          fileItems.push({
            file: formatWorkspaceRelativePath(tsFile, workspaceRoot),
            line,
            col,
            severity: sev,
            code: `TS${d.code}`,
            message: ts.flattenDiagnosticMessageText(d.messageText, " ")
          })
        }
        fileItems.sort((a, b) =>
          a.severity !== b.severity
            ? a.severity === "error"
              ? -1
              : 1
            : a.line - b.line || a.col - b.col
        )
        collected.push(...fileItems.slice(0, MAX_LSP_DIAGNOSTICS_PER_FILE))
      }

      if (coaxFiles.length > 0) {
        const coaxDiags = yield* self.collectCoaxDiagnosticsEffect(coaxFiles, workspaceRoot)
        for (const d of coaxDiags) {
          if (input.severity === "error" && d.severity !== "error") continue
          collected.push(d)
        }
      }

      collected.sort((a, b) => {
        if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1
        if (a.file !== b.file) return a.file.localeCompare(b.file)
        return a.line - b.line || a.col - b.col
      })

      const totalCount = collected.length
      const truncated = totalCount > MAX_LSP_DIAGNOSTICS_TOTAL
      return {
        diagnostics: collected.slice(0, MAX_LSP_DIAGNOSTICS_TOTAL),
        totalCount,
        truncated
      }
    })
  }

  async diagnostics(
    cwd: string,
    input: {
      readonly paths?: ReadonlyArray<string> | undefined
      readonly severity?: "error" | "warning" | undefined
    }
  ): Promise<{
    readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
    readonly totalCount: number
    readonly truncated: boolean
  }> {
    return Effect.runPromise(
      this.diagnosticsEffect(cwd, input).pipe(Effect.provide(NodePersistenceLayer))
    )
  }

  definitionEffect(
    cwd: string,
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    }
  ): Effect.Effect<
    { readonly definitions: ReadonlyArray<LspDefinitionItem> },
    LspNamespaceError,
    FileSystem.FileSystem | Path.Path
  > {
    const self = this
    return Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const workspaceRoot = yield* normalizeToCanonicalAbsPathEffect(".", cwd)
      const targetFile = yield* normalizeToCanonicalAbsPathEffect(input.filePath, workspaceRoot)
      const cap = yield* checkFileWithinSizeCapEffect(targetFile)
      if (!cap.ok) return yield* Effect.fail(new LspNamespaceError({ message: cap.error }))

      const sourceText = yield* fileSys
        .readFileString(targetFile)
        .pipe(Effect.mapError((e) => new LspNamespaceError({ message: e.message, cause: e })))
      const pos = resolveSourcePosition(sourceText, input.line, input.character, input.symbol)
      const ext = pathSvc.extname(targetFile).toLowerCase()

      if (ext === ".coax") {
        const sym =
          input.symbol?.trim() ||
          (/[A-Za-z_][A-Za-z0-9_]*/.exec(sourceText.slice(pos.offset))?.[0] ?? "")
        if (!sym) return { definitions: [] }
        const coaxFiles = yield* collectWorkspaceFilesByExtEffect(
          workspaceRoot,
          new Set([".coax"]),
          500
        )
        const defs: Array<LspDefinitionItem> = []
        const declRe = new RegExp(
          `^\\s*(?:pub\\s+)?(?:proc|fn|struct|enum|const|type)\\s+${escapeRegExp(sym)}\\b`
        )
        for (const cf of coaxFiles) {
          const txtOpt = yield* fileSys.readFileString(cf).pipe(Effect.option)
          if (Option.isNone(txtOpt)) continue
          const lines = txtOpt.value.split("\n")
          for (let i = 0; i < lines.length; i += 1) {
            if (declRe.test(lines[i]!)) {
              defs.push({
                filePath: formatWorkspaceRelativePath(cf, workspaceRoot),
                uri: toCanonicalFileUri(cf),
                startLine: i + 1,
                endLine: i + 1,
                preview: lines[i]!.trim().slice(0, 180)
              })
            }
          }
        }
        return { definitions: defs }
      }

      const proj = yield* self.getOrCreateTsProjectEffect(targetFile, workspaceRoot)
      const bound = proj.languageService.getDefinitionAndBoundSpan(targetFile, pos.offset)
      const rawDefs = bound?.definitions ?? []
      const out: Array<LspDefinitionItem> = []
      for (const def of rawDefs) {
        const defAbs = yield* normalizeToCanonicalAbsPathEffect(def.fileName, workspaceRoot)
        const defCap = yield* checkFileWithinSizeCapEffect(defAbs)
        if (!defCap.ok) continue
        const defTextOpt = yield* fileSys.readFileString(defAbs).pipe(Effect.option)
        if (Option.isNone(defTextOpt)) continue
        const defText = defTextOpt.value
        const sf = ts.createSourceFile(defAbs, defText, ts.ScriptTarget.ESNext, false)
        const span = def.contextSpan ?? def.textSpan
        const startLc = sf.getLineAndCharacterOfPosition(span.start)
        const endLc = sf.getLineAndCharacterOfPosition(span.start + span.length)
        out.push({
          filePath: formatWorkspaceRelativePath(defAbs, workspaceRoot),
          uri: toCanonicalFileUri(defAbs),
          startLine: startLc.line + 1,
          endLine: endLc.line + 1,
          preview: getLinePreview(
            defText,
            sf.getLineAndCharacterOfPosition(def.textSpan.start).line + 1
          )
        })
      }
      return { definitions: out }
    })
  }

  definition(
    cwd: string,
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
    }
  ): { readonly definitions: ReadonlyArray<LspDefinitionItem> } {
    return Effect.runSync(
      this.definitionEffect(cwd, input).pipe(Effect.provide(SyncCompatPersistenceLayer))
    )
  }

  referencesEffect(
    cwd: string,
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
      readonly includeDeclaration?: boolean | undefined
      readonly maxResults?: number | undefined
    }
  ): Effect.Effect<
    {
      readonly references: ReadonlyArray<LspReferenceItem>
      readonly totalCount: number
      readonly truncated: boolean
    },
    LspNamespaceError,
    FileSystem.FileSystem | Path.Path
  > {
    const self = this
    return Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const workspaceRoot = yield* normalizeToCanonicalAbsPathEffect(".", cwd)
      const targetFile = yield* normalizeToCanonicalAbsPathEffect(input.filePath, workspaceRoot)
      const cap = yield* checkFileWithinSizeCapEffect(targetFile)
      if (!cap.ok) return yield* Effect.fail(new LspNamespaceError({ message: cap.error }))

      const maxRes = Math.max(
        1,
        Math.min(100, Math.floor(input.maxResults ?? MAX_LSP_REFERENCES_DEFAULT))
      )
      const includeDecl = input.includeDeclaration !== false
      const sourceText = yield* fileSys
        .readFileString(targetFile)
        .pipe(Effect.mapError((e) => new LspNamespaceError({ message: e.message, cause: e })))
      const pos = resolveSourcePosition(sourceText, input.line, input.character, input.symbol)
      const ext = pathSvc.extname(targetFile).toLowerCase()

      if (ext === ".coax") {
        const sym =
          input.symbol?.trim() ||
          (/[A-Za-z_][A-Za-z0-9_]*/.exec(sourceText.slice(pos.offset))?.[0] ?? "")
        if (!sym) return { references: [], totalCount: 0, truncated: false }
        const coaxFiles = yield* collectWorkspaceFilesByExtEffect(
          workspaceRoot,
          new Set([".coax"]),
          500
        )
        const wordRe = new RegExp(`\\b${escapeRegExp(sym)}\\b`)
        const declRe = new RegExp(
          `^\\s*(?:pub\\s+)?(?:proc|fn|struct|enum|const|type)\\s+${escapeRegExp(sym)}\\b`
        )
        const refs: Array<LspReferenceItem> = []
        for (const cf of coaxFiles) {
          const txtOpt = yield* fileSys.readFileString(cf).pipe(Effect.option)
          if (Option.isNone(txtOpt)) continue
          const lines = txtOpt.value.split("\n")
          for (let i = 0; i < lines.length; i += 1) {
            const m = wordRe.exec(lines[i]!)
            if (!m) continue
            const isDef = declRe.test(lines[i]!)
            if (!includeDecl && isDef) continue
            refs.push({
              filePath: formatWorkspaceRelativePath(cf, workspaceRoot),
              line: i + 1,
              character: m.index + 1,
              isDefinition: isDef,
              preview: lines[i]!.trim().slice(0, 180)
            })
          }
        }
        return {
          references: refs.slice(0, maxRes),
          totalCount: refs.length,
          truncated: refs.length > maxRes
        }
      }

      const proj = yield* self.getOrCreateTsProjectEffect(targetFile, workspaceRoot)
      const refSymbols = proj.languageService.findReferences(targetFile, pos.offset) ?? []
      const items: Array<LspReferenceItem> = []
      const seenKeys = new Set<string>()

      for (const group of refSymbols) {
        for (const ref of group.references) {
          const isDef = Boolean(ref.isDefinition)
          if (!includeDecl && isDef) continue
          const refAbs = yield* normalizeToCanonicalAbsPathEffect(ref.fileName, workspaceRoot)
          const refCap = yield* checkFileWithinSizeCapEffect(refAbs)
          if (!refCap.ok) continue
          const refTextOpt = yield* fileSys.readFileString(refAbs).pipe(Effect.option)
          if (Option.isNone(refTextOpt)) continue
          const refText = refTextOpt.value
          const sf = ts.createSourceFile(refAbs, refText, ts.ScriptTarget.ESNext, false)
          const lc = sf.getLineAndCharacterOfPosition(ref.textSpan.start)
          const relFile = formatWorkspaceRelativePath(refAbs, workspaceRoot)
          const dedupKey = `${relFile}:${lc.line + 1}:${lc.character + 1}`
          if (seenKeys.has(dedupKey)) continue
          seenKeys.add(dedupKey)
          items.push({
            filePath: relFile,
            line: lc.line + 1,
            character: lc.character + 1,
            isDefinition: isDef,
            preview: getLinePreview(refText, lc.line + 1)
          })
        }
      }

      return {
        references: items.slice(0, maxRes),
        totalCount: items.length,
        truncated: items.length > maxRes
      }
    })
  }

  references(
    cwd: string,
    input: {
      readonly filePath: string
      readonly line: number
      readonly character?: number | undefined
      readonly symbol?: string | undefined
      readonly includeDeclaration?: boolean | undefined
      readonly maxResults?: number | undefined
    }
  ): {
    readonly references: ReadonlyArray<LspReferenceItem>
    readonly totalCount: number
    readonly truncated: boolean
  } {
    return Effect.runSync(
      this.referencesEffect(cwd, input).pipe(Effect.provide(SyncCompatPersistenceLayer))
    )
  }

  symbolsEffect(
    cwd: string,
    input: {
      readonly query?: string | undefined
      readonly filePath?: string | undefined
    }
  ): Effect.Effect<
    { readonly symbols: ReadonlyArray<LspSymbolItem> },
    LspNamespaceError,
    FileSystem.FileSystem | Path.Path
  > {
    const self = this
    return Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const pathSvc = yield* Path.Path
      const workspaceRoot = yield* normalizeToCanonicalAbsPathEffect(".", cwd)
      const out: Array<LspSymbolItem> = []
      const cleanQuery = input.query?.trim() ?? ""

      if (input.filePath?.trim()) {
        const targetFile = yield* normalizeToCanonicalAbsPathEffect(input.filePath, workspaceRoot)
        const cap = yield* checkFileWithinSizeCapEffect(targetFile)
        if (!cap.ok) return yield* Effect.fail(new LspNamespaceError({ message: cap.error }))
        const text = yield* fileSys
          .readFileString(targetFile)
          .pipe(Effect.mapError((e) => new LspNamespaceError({ message: e.message, cause: e })))
        const relFile = formatWorkspaceRelativePath(targetFile, workspaceRoot)
        const ext = pathSvc.extname(targetFile).toLowerCase()

        if (ext === ".coax") {
          const lines = text.split("\n")
          for (let i = 0; i < lines.length; i += 1) {
            const m = COAX_DECL_RE.exec(lines[i]!)
            if (m) {
              if (cleanQuery && !m[2]!.toLowerCase().includes(cleanQuery.toLowerCase())) continue
              out.push({
                name: m[2]!,
                kind: m[1]!,
                filePath: relFile,
                startLine: i + 1,
                endLine: i + 1
              })
            }
          }
          return { symbols: out }
        }

        const proj = yield* self.getOrCreateTsProjectEffect(targetFile, workspaceRoot)
        const sf = ts.createSourceFile(targetFile, text, ts.ScriptTarget.ESNext, false)
        const tree = proj.languageService.getNavigationTree(targetFile)
        const visit = (node: ts.NavigationTree): void => {
          if (node.text && node.text !== "<global>" && node.spans.length > 0) {
            if (!cleanQuery || node.text.toLowerCase().includes(cleanQuery.toLowerCase())) {
              const span = node.spans[0]!
              const startLc = sf.getLineAndCharacterOfPosition(span.start)
              const endLc = sf.getLineAndCharacterOfPosition(span.start + span.length)
              out.push({
                name: node.text,
                kind: node.kind,
                filePath: relFile,
                startLine: startLc.line + 1,
                endLine: endLc.line + 1
              })
            }
          }
          for (const child of node.childItems ?? []) {
            visit(child)
          }
        }
        visit(tree)
        return { symbols: out.slice(0, 120) }
      }

      if (cleanQuery.length > 0) {
        const proj = yield* self.getOrCreateTsProjectEffect(workspaceRoot, workspaceRoot)
        const navItems = proj.languageService.getNavigateToItems(cleanQuery, 80)
        for (const item of navItems) {
          const abs = yield* normalizeToCanonicalAbsPathEffect(item.fileName, workspaceRoot)
          const cap = yield* checkFileWithinSizeCapEffect(abs)
          if (!cap.ok) continue
          const txtOpt = yield* fileSys.readFileString(abs).pipe(Effect.option)
          if (Option.isNone(txtOpt)) continue
          const sf = ts.createSourceFile(abs, txtOpt.value, ts.ScriptTarget.ESNext, false)
          const startLc = sf.getLineAndCharacterOfPosition(item.textSpan.start)
          const endLc = sf.getLineAndCharacterOfPosition(item.textSpan.start + item.textSpan.length)
          out.push({
            name: item.name,
            kind: item.kind,
            filePath: formatWorkspaceRelativePath(abs, workspaceRoot),
            startLine: startLc.line + 1,
            endLine: endLc.line + 1
          })
        }
        const coaxFiles = yield* collectWorkspaceFilesByExtEffect(
          workspaceRoot,
          new Set([".coax"]),
          300
        )
        for (const cf of coaxFiles) {
          const txtOpt = yield* fileSys.readFileString(cf).pipe(Effect.option)
          if (Option.isNone(txtOpt)) continue
          const lines = txtOpt.value.split("\n")
          for (let i = 0; i < lines.length; i += 1) {
            const m = COAX_DECL_RE.exec(lines[i]!)
            if (m && m[2]!.toLowerCase().includes(cleanQuery.toLowerCase())) {
              out.push({
                name: m[2]!,
                kind: m[1]!,
                filePath: formatWorkspaceRelativePath(cf, workspaceRoot),
                startLine: i + 1,
                endLine: i + 1
              })
            }
          }
        }
      }

      return { symbols: out.slice(0, 100) }
    })
  }

  symbols(
    cwd: string,
    input: {
      readonly query?: string | undefined
      readonly filePath?: string | undefined
    }
  ): { readonly symbols: ReadonlyArray<LspSymbolItem> } {
    return Effect.runSync(
      this.symbolsEffect(cwd, input).pipe(Effect.provide(SyncCompatPersistenceLayer))
    )
  }
}

export const buildLspDynamicNamespaceRegistration = (
  manager: LspWorkspaceManager
): DynamicNamespaceRegistration => ({
  namespace: LSP_NAMESPACE,
  description:
    "Language Server Protocol semantic navigation (`definition`, `references`, `symbols`) and incremental TypeScript/Coax `diagnostics`.",
  requireApprovalByDefault: false,
  tools: [
    {
      name: "diagnostics",
      readOnly: true,
      description:
        "Return structured TypeScript/Coax compiler diagnostics (`file`, `line`, `col`, `severity`, `code`, `message`; capped at 15/file and 40 total, errors first).",
      inputSchema: {
        type: "object",
        properties: {
          paths: {
            type: "array",
            items: { type: "string" },
            description: "Optional workspace file or directory paths to check."
          },
          severity: {
            type: "string",
            enum: ["error", "warning"],
            description: "Filter to `error` only or include `warning`s."
          }
        },
        additionalProperties: false
      },
      execute: async (args, ctx) => {
        const paths = Array.isArray(args["paths"])
          ? args["paths"].filter((p): p is string => typeof p === "string")
          : undefined
        const severity =
          args["severity"] === "error" || args["severity"] === "warning" ? args["severity"] : undefined
        const res = await manager.diagnostics(ctx.cwd, { paths, severity })
        return JSON.stringify(res, null, 2)
      }
    },
    {
      name: "definition",
      readOnly: true,
      description:
        "Jump to exact symbol definition(s) from 1-based `{ filePath, line, symbol?, character? }` (pass `symbol` name on `line` to avoid manual column offsets).",
      inputSchema: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "Workspace path or `file://` URI." },
          line: { type: "number", description: "1-based line number." },
          character: { type: "number", description: "Optional 1-based character column." },
          symbol: {
            type: "string",
            description: "Optional identifier name on `line` (recommended over manual column math)."
          }
        },
        required: ["filePath", "line"],
        additionalProperties: false
      },
      execute: async (args, ctx) => {
        const res = await Effect.runPromise(
          manager
            .definitionEffect(ctx.cwd, {
              filePath: String(args["filePath"] ?? ""),
              line: Number(args["line"] ?? 1),
              character: typeof args["character"] === "number" ? args["character"] : undefined,
              symbol: typeof args["symbol"] === "string" ? args["symbol"] : undefined
            })
            .pipe(Effect.provide(NodePersistenceLayer))
        )
        return JSON.stringify(res, null, 2)
      }
    },
    {
      name: "references",
      readOnly: true,
      description:
        "Find semantic call-sites and type references across the workspace for `{ filePath, line, symbol?, character? }` (disambiguating overloaded method names).",
      inputSchema: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "Workspace path or `file://` URI." },
          line: { type: "number", description: "1-based line number." },
          character: { type: "number", description: "Optional 1-based character column." },
          symbol: {
            type: "string",
            description: "Optional identifier name on `line` (recommended over manual column math)."
          },
          includeDeclaration: { type: "boolean", description: "Include declaration site (default: true)." },
          maxResults: { type: "number", description: "Max references to return (max 100)." }
        },
        required: ["filePath", "line"],
        additionalProperties: false
      },
      execute: async (args, ctx) => {
        const res = await Effect.runPromise(
          manager
            .referencesEffect(ctx.cwd, {
              filePath: String(args["filePath"] ?? ""),
              line: Number(args["line"] ?? 1),
              character: typeof args["character"] === "number" ? args["character"] : undefined,
              symbol: typeof args["symbol"] === "string" ? args["symbol"] : undefined,
              includeDeclaration:
                typeof args["includeDeclaration"] === "boolean"
                  ? args["includeDeclaration"]
                  : undefined,
              maxResults: typeof args["maxResults"] === "number" ? args["maxResults"] : undefined
            })
            .pipe(Effect.provide(NodePersistenceLayer))
        )
        return JSON.stringify(res, null, 2)
      }
    },
    {
      name: "symbols",
      readOnly: true,
      description:
        "List document outline symbols (when `filePath` is provided) or search workspace declarations (when `query` is provided).",
      inputSchema: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "Optional file path for document symbol outline." },
          query: { type: "string", description: "Optional symbol substring query across workspace." }
        },
        additionalProperties: false
      },
      execute: async (args, ctx) => {
        const res = await Effect.runPromise(
          manager
            .symbolsEffect(ctx.cwd, {
              filePath: typeof args["filePath"] === "string" ? args["filePath"] : undefined,
              query: typeof args["query"] === "string" ? args["query"] : undefined
            })
            .pipe(Effect.provide(NodePersistenceLayer))
        )
        return JSON.stringify(res, null, 2)
      }
    }
  ]
})
