// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Lazy Tier-2 `lsp` Dynamic Tool Namespace (`packages/agent/src/lspNamespace.ts`, `#14267`).
 *
 * Exposes four read-only code-intelligence tools (`lsp.diagnostics`, `lsp.definition`,
 * `lsp.references`, `lsp.symbols`) behind `DynamicToolRegistry` (`0` tokens in static Tier-1
 * `event.tools`; 1 catalog line in `<dynamic_tool_catalog>`):
 *   - Branded `CanonicalAbsPath` & `FileUri` (`pathToFileURL`/`fileURLToPath` + `fs.realpathSync.native`)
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
import { Brand, Schema } from "effect"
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

const canonicalizeWithExistingAncestor = (absPath: string): string => {
  const resolved = path.resolve(absPath)
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    const tail: Array<string> = []
    let cur = resolved
    while (true) {
      const parent = path.dirname(cur)
      if (parent === cur) break
      tail.unshift(path.basename(cur))
      cur = parent
      try {
        const realParent = fs.realpathSync.native(cur)
        return path.join(realParent, ...tail)
      } catch {
        // continue walking up to existing ancestor
      }
    }
    return resolved
  }
}

/**
 * Normalizes a `file://` URI, absolute path, or workspace-relative path into a branded
 * `CanonicalAbsPath` with symlinks resolved (`/var` -> `/private/var` on macOS).
 */
export const normalizeToCanonicalAbsPath = (
  rawPathOrUri: string,
  cwd: string
): CanonicalAbsPath => {
  const trimmed = rawPathOrUri.trim()
  const canonicalCwd = canonicalizeWithExistingAncestor(cwd)
  if (!trimmed) {
    return CanonicalAbsPath(canonicalCwd)
  }
  if (trimmed.startsWith("file://")) {
    const fsPath = fileURLToPath(trimmed)
    return CanonicalAbsPath(canonicalizeWithExistingAncestor(fsPath))
  }
  const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(canonicalCwd, trimmed)
  return CanonicalAbsPath(canonicalizeWithExistingAncestor(abs))
}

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

const checkFileWithinSizeCap = (absPath: CanonicalAbsPath): { readonly ok: true; readonly size: number; readonly mtimeMs: number } | { readonly ok: false; readonly error: string } => {
  let stat: fs.Stats
  try {
    stat = fs.statSync(absPath)
  } catch {
    return { ok: false, error: `File not found: ${absPath}` }
  }
  if (!stat.isFile()) {
    return { ok: false, error: `Target is not a regular file: ${absPath}` }
  }
  if (stat.size > MAX_LSP_FILE_BYTES) {
    return {
      ok: false,
      error: `Refused: ${absPath} (${stat.size.toLocaleString("en-US")} bytes) exceeds 10 MiB LSP file-size cap.`
    }
  }
  return { ok: true, size: stat.size, mtimeMs: stat.mtimeMs }
}

const collectWorkspaceFilesByExt = (
  rootDir: CanonicalAbsPath,
  exts: ReadonlySet<string>,
  maxFiles: number
): Array<CanonicalAbsPath> => {
  const out: Array<CanonicalAbsPath> = []
  const walk = (dir: string): void => {
    if (out.length >= maxFiles) return
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (out.length >= maxFiles) return
      if (IGNORED_SCAN_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (!exts.has(ext)) continue
        try {
          const st = fs.statSync(full)
          if (st.size <= MAX_LSP_FILE_BYTES) {
            out.push(CanonicalAbsPath(canonicalizeWithExistingAncestor(full)))
          }
        } catch {
          // ignore transient unlink
        }
      }
    }
  }
  walk(rootDir)
  return out
}

const findNearestTsConfig = (
  startFileOrDir: CanonicalAbsPath,
  stopAtRoot: CanonicalAbsPath
): CanonicalAbsPath | null => {
  let cur: string = startFileOrDir
  try {
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
      cur = path.dirname(cur)
    }
  } catch {
    cur = path.dirname(cur)
  }
  while (true) {
    const candidate = path.join(cur, "tsconfig.json")
    if (fs.existsSync(candidate)) {
      return CanonicalAbsPath(canonicalizeWithExistingAncestor(candidate))
    }
    if (cur === stopAtRoot) break
    const parent = path.dirname(cur)
    if (parent === cur) break
    if (!parent.startsWith(stopAtRoot)) break
    cur = parent
  }
  return null
}

const resolveCoaxBinary = (workspaceRoot: CanonicalAbsPath): string | null => {
  let cur: string = workspaceRoot
  for (let depth = 0; depth < 5; depth += 1) {
    const localBin = path.join(cur, "coax", "bin", "coax")
    if (fs.existsSync(localBin)) return localBin
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  const cacheDir = path.join(os.homedir(), ".cache", "coax-release")
  try {
    if (fs.existsSync(cacheDir)) {
      const entries = fs.readdirSync(cacheDir).sort().reverse()
      for (const e of entries) {
        const bin = path.join(cacheDir, e, "coax")
        if (fs.existsSync(bin)) return bin
      }
    }
  } catch {
    // ignore cache lookup failure
  }
  return null
}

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

  private getOrCreateTsProject(
    targetPath: CanonicalAbsPath,
    workspaceRoot: CanonicalAbsPath
  ): TsProjectInstance {
    if (this.disposed) {
      this.disposed = false
    }
    const tsConfigPath = findNearestTsConfig(targetPath, workspaceRoot)
    const projectRoot = tsConfigPath
      ? CanonicalAbsPath(path.dirname(tsConfigPath))
      : workspaceRoot

    const existing = this.tsProjects.get(projectRoot)
    if (existing) {
      existing.lastUsedAtMs = Date.now()
      if (fs.existsSync(targetPath) && TS_EXTENSIONS.has(path.extname(targetPath).toLowerCase())) {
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
          const canon = CanonicalAbsPath(canonicalizeWithExistingAncestor(fn))
          const cap = checkFileWithinSizeCap(canon)
          if (cap.ok) rootFileNames.add(canon)
        }
      }
    }

    if (rootFileNames.size === 0) {
      for (const f of collectWorkspaceFilesByExt(projectRoot, TS_EXTENSIONS, MAX_INDEXED_TS_FILES_PER_ROOT)) {
        rootFileNames.add(f)
      }
    }
    if (fs.existsSync(targetPath) && TS_EXTENSIONS.has(path.extname(targetPath).toLowerCase())) {
      const cap = checkFileWithinSizeCap(targetPath)
      if (cap.ok) rootFileNames.add(targetPath)
    }

    const fileCache = new Map<CanonicalAbsPath, CachedFileSnapshot>()

    const getCachedEntry = (rawFileName: string): CachedFileSnapshot | undefined => {
      const canon = CanonicalAbsPath(canonicalizeWithExistingAncestor(rawFileName))
      let stat: fs.Stats
      try {
        stat = fs.statSync(canon)
      } catch {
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
      const text = fs.readFileSync(canon, "utf8")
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
          const st = fs.statSync(fileName)
          if (st.size > MAX_LSP_FILE_BYTES) return undefined
          return fs.readFileSync(fileName, "utf8")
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
    this.tsProjects.set(projectRoot, instance)
    return instance
  }

  private async collectCoaxDiagnostics(
    coaxFiles: ReadonlyArray<CanonicalAbsPath>,
    workspaceRoot: CanonicalAbsPath
  ): Promise<Array<LspDiagnosticItem>> {
    const out: Array<LspDiagnosticItem> = []
    const coaxBin = resolveCoaxBinary(workspaceRoot)

    if (coaxBin && coaxFiles.length > 0) {
      const uniqueTargets = Array.from(new Set(coaxFiles)).slice(0, 8)
      for (const target of uniqueTargets) {
        const res = await new Promise<{ readonly stdout: string; readonly stderr: string }>((resolve) => {
          let stdout = ""
          let stderr = ""
          let settled = false
          const proc = spawn(coaxBin, ["check", target], {
            cwd: workspaceRoot,
            stdio: ["ignore", "pipe", "pipe"]
          })
          this.activeProcesses.add(proc)
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true
              this.activeProcesses.delete(proc)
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
            this.activeProcesses.delete(proc)
            if (!settled) {
              settled = true
              resolve({ stdout, stderr })
            }
          })
          proc.on("error", () => {
            clearTimeout(timer)
            this.activeProcesses.delete(proc)
            if (!settled) {
              settled = true
              resolve({ stdout, stderr })
            }
          })
        })
        const combined = `${res.stdout}\n${res.stderr}`
        const diagLineRe = /^([^\s:][^:]*\.coax):(\d+):(\d+):\s*(error|warning)(?:\[([A-Z0-9_]+)\])?:\s*(.+)$/gm
        for (const m of combined.matchAll(diagLineRe)) {
          const rawFile = m[1]!
          const canonFile = normalizeToCanonicalAbsPath(rawFile, workspaceRoot)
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
      const cap = checkFileWithinSizeCap(file)
      if (!cap.ok) continue
      const text = fs.readFileSync(file, "utf8")
      const lines = text.split("\n")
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
    const workspaceRoot = normalizeToCanonicalAbsPath(".", cwd)
    const targetPaths: Array<CanonicalAbsPath> = []

    if (Array.isArray(input.paths) && input.paths.length > 0) {
      for (const raw of input.paths) {
        const canon = normalizeToCanonicalAbsPath(raw, workspaceRoot)
        if (fs.existsSync(canon) && fs.statSync(canon).isDirectory()) {
          targetPaths.push(
            ...collectWorkspaceFilesByExt(canon, new Set([...TS_EXTENSIONS, ".coax"]), 120)
          )
        } else {
          const cap = checkFileWithinSizeCap(canon)
          if (!cap.ok) {
            throw new Error(cap.error)
          }
          targetPaths.push(canon)
        }
      }
    } else {
      targetPaths.push(
        ...collectWorkspaceFilesByExt(workspaceRoot, new Set([...TS_EXTENSIONS, ".coax"]), 120)
      )
    }

    const tsFiles = targetPaths.filter((p) => TS_EXTENSIONS.has(path.extname(p).toLowerCase()))
    const coaxFiles = targetPaths.filter((p) => path.extname(p).toLowerCase() === ".coax")
    const collected: Array<LspDiagnosticItem> = []

    for (const tsFile of tsFiles) {
      const proj = this.getOrCreateTsProject(tsFile, workspaceRoot)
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
        a.severity !== b.severity ? (a.severity === "error" ? -1 : 1) : a.line - b.line || a.col - b.col
      )
      collected.push(...fileItems.slice(0, MAX_LSP_DIAGNOSTICS_PER_FILE))
    }

    if (coaxFiles.length > 0) {
      const coaxDiags = await this.collectCoaxDiagnostics(coaxFiles, workspaceRoot)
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
    const workspaceRoot = normalizeToCanonicalAbsPath(".", cwd)
    const targetFile = normalizeToCanonicalAbsPath(input.filePath, workspaceRoot)
    const cap = checkFileWithinSizeCap(targetFile)
    if (!cap.ok) throw new Error(cap.error)

    const sourceText = fs.readFileSync(targetFile, "utf8")
    const pos = resolveSourcePosition(sourceText, input.line, input.character, input.symbol)
    const ext = path.extname(targetFile).toLowerCase()

    if (ext === ".coax") {
      const sym =
        input.symbol?.trim() ||
        (/[A-Za-z_][A-Za-z0-9_]*/.exec(sourceText.slice(pos.offset))?.[0] ?? "")
      if (!sym) return { definitions: [] }
      const coaxFiles = collectWorkspaceFilesByExt(workspaceRoot, new Set([".coax"]), 500)
      const defs: Array<LspDefinitionItem> = []
      const declRe = new RegExp(`^\\s*(?:pub\\s+)?(?:proc|fn|struct|enum|const|type)\\s+${escapeRegExp(sym)}\\b`)
      for (const cf of coaxFiles) {
        const txt = fs.readFileSync(cf, "utf8")
        const lines = txt.split("\n")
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

    const proj = this.getOrCreateTsProject(targetFile, workspaceRoot)
    const bound = proj.languageService.getDefinitionAndBoundSpan(targetFile, pos.offset)
    const rawDefs = bound?.definitions ?? []
    const out: Array<LspDefinitionItem> = []
    for (const def of rawDefs) {
      const defAbs = normalizeToCanonicalAbsPath(def.fileName, workspaceRoot)
      const defCap = checkFileWithinSizeCap(defAbs)
      if (!defCap.ok) continue
      const defText = fs.readFileSync(defAbs, "utf8")
      const sf = ts.createSourceFile(defAbs, defText, ts.ScriptTarget.ESNext, false)
      const span = def.contextSpan ?? def.textSpan
      const startLc = sf.getLineAndCharacterOfPosition(span.start)
      const endLc = sf.getLineAndCharacterOfPosition(span.start + span.length)
      out.push({
        filePath: formatWorkspaceRelativePath(defAbs, workspaceRoot),
        uri: toCanonicalFileUri(defAbs),
        startLine: startLc.line + 1,
        endLine: endLc.line + 1,
        preview: getLinePreview(defText, sf.getLineAndCharacterOfPosition(def.textSpan.start).line + 1)
      })
    }
    return { definitions: out }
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
    const workspaceRoot = normalizeToCanonicalAbsPath(".", cwd)
    const targetFile = normalizeToCanonicalAbsPath(input.filePath, workspaceRoot)
    const cap = checkFileWithinSizeCap(targetFile)
    if (!cap.ok) throw new Error(cap.error)

    const maxRes = Math.max(1, Math.min(100, Math.floor(input.maxResults ?? MAX_LSP_REFERENCES_DEFAULT)))
    const includeDecl = input.includeDeclaration !== false
    const sourceText = fs.readFileSync(targetFile, "utf8")
    const pos = resolveSourcePosition(sourceText, input.line, input.character, input.symbol)
    const ext = path.extname(targetFile).toLowerCase()

    if (ext === ".coax") {
      const sym =
        input.symbol?.trim() ||
        (/[A-Za-z_][A-Za-z0-9_]*/.exec(sourceText.slice(pos.offset))?.[0] ?? "")
      if (!sym) return { references: [], totalCount: 0, truncated: false }
      const coaxFiles = collectWorkspaceFilesByExt(workspaceRoot, new Set([".coax"]), 500)
      const wordRe = new RegExp(`\\b${escapeRegExp(sym)}\\b`)
      const declRe = new RegExp(`^\\s*(?:pub\\s+)?(?:proc|fn|struct|enum|const|type)\\s+${escapeRegExp(sym)}\\b`)
      const refs: Array<LspReferenceItem> = []
      for (const cf of coaxFiles) {
        const txt = fs.readFileSync(cf, "utf8")
        const lines = txt.split("\n")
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

    const proj = this.getOrCreateTsProject(targetFile, workspaceRoot)
    const refSymbols = proj.languageService.findReferences(targetFile, pos.offset) ?? []
    const items: Array<LspReferenceItem> = []
    const seenKeys = new Set<string>()

    for (const group of refSymbols) {
      for (const ref of group.references) {
        const isDef = Boolean(ref.isDefinition)
        if (!includeDecl && isDef) continue
        const refAbs = normalizeToCanonicalAbsPath(ref.fileName, workspaceRoot)
        const refCap = checkFileWithinSizeCap(refAbs)
        if (!refCap.ok) continue
        const refText = fs.readFileSync(refAbs, "utf8")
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
  }

  symbols(
    cwd: string,
    input: {
      readonly query?: string | undefined
      readonly filePath?: string | undefined
    }
  ): { readonly symbols: ReadonlyArray<LspSymbolItem> } {
    const workspaceRoot = normalizeToCanonicalAbsPath(".", cwd)
    const out: Array<LspSymbolItem> = []
    const cleanQuery = input.query?.trim() ?? ""

    if (input.filePath?.trim()) {
      const targetFile = normalizeToCanonicalAbsPath(input.filePath, workspaceRoot)
      const cap = checkFileWithinSizeCap(targetFile)
      if (!cap.ok) throw new Error(cap.error)
      const text = fs.readFileSync(targetFile, "utf8")
      const relFile = formatWorkspaceRelativePath(targetFile, workspaceRoot)
      const ext = path.extname(targetFile).toLowerCase()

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

      const proj = this.getOrCreateTsProject(targetFile, workspaceRoot)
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
      const proj = this.getOrCreateTsProject(workspaceRoot, workspaceRoot)
      const navItems = proj.languageService.getNavigateToItems(cleanQuery, 80)
      for (const item of navItems) {
        const abs = normalizeToCanonicalAbsPath(item.fileName, workspaceRoot)
        const cap = checkFileWithinSizeCap(abs)
        if (!cap.ok) continue
        const txt = fs.readFileSync(abs, "utf8")
        const sf = ts.createSourceFile(abs, txt, ts.ScriptTarget.ESNext, false)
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
      const coaxFiles = collectWorkspaceFilesByExt(workspaceRoot, new Set([".coax"]), 300)
      for (const cf of coaxFiles) {
        const txt = fs.readFileSync(cf, "utf8")
        const lines = txt.split("\n")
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
      execute: (args, ctx) => {
        const res = manager.definition(ctx.cwd, {
          filePath: String(args["filePath"] ?? ""),
          line: Number(args["line"] ?? 1),
          character: typeof args["character"] === "number" ? args["character"] : undefined,
          symbol: typeof args["symbol"] === "string" ? args["symbol"] : undefined
        })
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
      execute: (args, ctx) => {
        const res = manager.references(ctx.cwd, {
          filePath: String(args["filePath"] ?? ""),
          line: Number(args["line"] ?? 1),
          character: typeof args["character"] === "number" ? args["character"] : undefined,
          symbol: typeof args["symbol"] === "string" ? args["symbol"] : undefined,
          includeDeclaration:
            typeof args["includeDeclaration"] === "boolean" ? args["includeDeclaration"] : undefined,
          maxResults: typeof args["maxResults"] === "number" ? args["maxResults"] : undefined
        })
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
      execute: (args, ctx) => {
        const res = manager.symbols(ctx.cwd, {
          filePath: typeof args["filePath"] === "string" ? args["filePath"] : undefined,
          query: typeof args["query"] === "string" ? args["query"] : undefined
        })
        return JSON.stringify(res, null, 2)
      }
    }
  ]
})
