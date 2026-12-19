// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ByteSize, Data, Effect, FileSystem, Layer, Option, Path, PlatformError } from "effect"

export class WorkspaceIndexError extends Data.TaggedError("WorkspaceIndexError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toIndexError = (e: { readonly message: string }): WorkspaceIndexError =>
  new WorkspaceIndexError({ message: e.message, cause: e })

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePathLayer, NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"

export const WORKSPACE_INDEX_SCHEMA_VERSION = 2
export const WORKSPACE_MAP_TOOL_NAME = "workspace_map"
export const DEFAULT_WORKSPACE_INDEX_TIMEOUT_MS = 2_500
export const MAX_WORKSPACE_LANDMARKS = 100
export const MAX_WORKSPACE_LANDMARK_SECTION_BYTES = 1_500
export const MIN_WORKSPACE_FILES_FOR_LANDMARK_SECTION = 12
export const MAX_SIMHASH_SEED_HAMMING_DISTANCE = 32
const GIT_FAST_DIFF_FILE_THRESHOLD = 4_000
const MERKLE_BIN_MAGIC = Buffer.from("OAMK\x01\x00\x00\x00", "binary")

export const STANDARD_IGNORED_INDEX_DIRS: ReadonlySet<string> = new Set([
  ".git", "node_modules", "target", "dist", ".build", "DerivedData", ".next", ".turbo",
  "coverage", ".cache", "__pycache__", ".venv", "venv", ".pytest_cache", ".mypy_cache",
  ".parcel-cache", ".svelte-kit", ".nuxt", ".output", "Pods"
])

export type WorkspaceLandmarkCategory =
  | "governance"
  | "manifest"
  | "schema"
  | "build"
  | "entrypoint"
  | "docs"

export interface WorkspaceLandmark {
  readonly path: string
  readonly category: WorkspaceLandmarkCategory
  readonly score: number
}

export type WorkspaceIndexMode =
  | "cold"
  | "warm_noop"
  | "warm_incremental"
  | "seeded_worktree"

export interface WorkspaceIndexManifest {
  readonly version: number
  readonly workspaceId: string
  readonly workspaceRoot: string
  readonly gitCommonDir: string | null
  readonly merkleRoot: string
  readonly simhash256: string
  readonly pathSimhash256: string
  readonly fileCount: number
  readonly dirCount: number
  readonly gitIndexMtimeNs: string | null
  readonly gitIndexSize: number | null
  readonly seededFromWorkspaceId: string | null
  readonly updatedAtMs: number
}

export interface WorkspaceIndexResult {
  readonly workspaceId: string
  readonly workspaceRoot: string
  readonly indexDir: string
  readonly gitCommonDir: string | null
  readonly merkleRoot: string
  readonly simhash256: string
  readonly pathSimhash256: string
  readonly fileCount: number
  readonly dirCount: number
  readonly landmarks: ReadonlyArray<WorkspaceLandmark>
  readonly landmarkSection: string
  readonly mode: WorkspaceIndexMode
  readonly seededFromWorkspaceId: string | null
  readonly seedMatchKind: "git_common_dir" | "simhash256" | null
  readonly seedHammingDistance: number | null
  readonly recomputedSubtrees: number
  readonly reusedSubtrees: number
  readonly elapsedMs: number
}

export interface IndexWorkspaceOptions {
  readonly indexRootDir?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly maxLandmarks?: number | undefined
  readonly maxLandmarkSectionBytes?: number | undefined
  readonly maxSimHashDistance?: number | undefined
}

interface IndexedFileRecord {
  readonly relPath: string
  readonly size: number
  readonly mtimeNs: bigint
  readonly fileHash: Buffer // 32 bytes
  readonly untracked: boolean
}

interface IndexedDirRecord {
  readonly relDir: string
  readonly mtimeNs: bigint
  readonly subtreeHash: Buffer // 32 bytes
}

interface PersistedMerkleSnapshot {
  readonly merkleRoot: Buffer
  readonly simhash256: Buffer
  readonly dirs: Map<string, IndexedDirRecord>
  readonly files: Map<string, IndexedFileRecord>
}

const POPCOUNT_BYTE = new Uint8Array(256)
for (let i = 0; i < 256; i += 1) {
  let x = i
  let c = 0
  while (x > 0) {
    x &= x - 1
    c += 1
  }
  POPCOUNT_BYTE[i] = c
}

export const resolveOpenAgentsIndexRoot = (overrideDir?: string): string => {
  const explicit = overrideDir?.trim() || process.env["OA_INDEX_DIR"]?.trim() || ""
  if (explicit.length > 0) {
    return path.resolve(explicit)
  }
  return path.join(os.homedir(), ".openagents", "index")
}

const exactMtimeNsByInfo = new WeakMap<FileSystem.File.Info, bigint>()

const statMtimeNs = (info: FileSystem.File.Info): bigint =>
  exactMtimeNsByInfo.get(info) ??
  (Option.isSome(info.mtime) ? BigInt(Math.round(info.mtime.value.getTime())) * 1_000_000n : 0n)

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const trySyncFs = <A>(method: string, p: string, fn: () => A): Effect.Effect<A, PlatformError.PlatformError> =>
  Effect.try({ try: fn, catch: (cause) => toSyncFsError(method, p, cause) })

const syncStatBigIntOrNull = (p: string): fs.BigIntStats | null => {
  try { return fs.statSync(p, { bigint: true }) } catch { return null }
}
const syncReadBytes = (p: string): Buffer => fs.readFileSync(p)
const syncWriteData = (p: string, data: Uint8Array | string, mode?: number): void => {
  fs.writeFileSync(p, data, mode !== undefined ? { mode } : undefined)
}
const syncReaddirWithTypes = (p: string): Array<fs.Dirent> => fs.readdirSync(p, { withFileTypes: true })

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatBigIntOrNull(p) !== null),
  realPath: (p) => trySyncFs("realPath", p, () => fs.realpathSync(p)),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatBigIntOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory() ? "Directory" : st.isSymbolicLink() ? "SymbolicLink" : "File"
      const info: FileSystem.File.Info = {
        type, mtime: Option.some(new Date(Number(st.mtimeNs / 1_000_000n))),
        atime: Option.some(new Date(Number(st.atimeNs / 1_000_000n))),
        birthtime: Option.some(new Date(Number(st.birthtimeNs / 1_000_000n))),
        dev: st.dev, ino: Option.some(st.ino), mode: Number(st.mode), nlink: Option.some(st.nlink),
        uid: Option.none(), gid: Option.none(), rdev: Option.none(),
        size: ByteSize.bytes(Number(st.size)), blksize: Option.none(), blocks: Option.none()
      }
      exactMtimeNsByInfo.set(info, st.mtimeNs)
      return Effect.succeed(info)
    }),
  readDirectory: (p) => trySyncFs("readDirectory", p, () => syncReaddirWithTypes(p).map((e) => e.name)),
  readDirectoryEntries: (p) =>
    trySyncFs("readDirectoryEntries", p, () =>
      syncReaddirWithTypes(p).map((e) => ({
        name: e.name,
        type: (e.isSymbolicLink() ? "SymbolicLink" : e.isDirectory() ? "Directory" : e.isFile() ? "File" : "Unknown") as FileSystem.File.Type
      }))
    ),
  readFile: (p) => trySyncFs("readFile", p, () => new Uint8Array(syncReadBytes(p))),
  readFileString: (p) => trySyncFs("readFileString", p, () => syncReadBytes(p).toString("utf8")),
  makeDirectory: (p, options) =>
    trySyncFs("makeDirectory", p, () => {
      fs.mkdirSync(p, { recursive: options?.recursive ?? false, ...(options?.mode !== undefined ? { mode: options.mode } : {}) })
    }),
  writeFile: (p, data, options) => trySyncFs("writeFile", p, () => syncWriteData(p, data, options?.mode)),
  writeFileString: (p, data, options) => trySyncFs("writeFileString", p, () => syncWriteData(p, data, options?.mode)),
  rename: (oldPath, newPath) => trySyncFs("rename", oldPath, () => fs.renameSync(oldPath, newPath))
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  NodePathLayer
)

const safeCanonicalPathEffect = (rawPath: string): Effect.Effect<string | null, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const trimmed = rawPath.trim()
    if (!trimmed) return null
    const fileSys = yield* FileSystem.FileSystem
    return yield* fileSys.realPath(trimmed).pipe(Effect.orElseSucceed(() => null))
  })

const FORBIDDEN_EXACT_ROOTS = new Set([
  "/", "/Users", "/home", "/var", "/private", "/private/var", "/Volumes", "/System", "/Library"
])
const TCC_HOME_FOLDERS = ["Library", "Desktop", "Documents", "Downloads", "Pictures", "Photos", "Movies", "Music"] as const

/**
 * Enforces strict CWD boundary confinement: refuses filesystem root (`/`), parent system trees
 * (`/Users`, `/home`, `/var`, `/Volumes`, `/System`), bare `$HOME`, and macOS TCC protected folders.
 */
export const validateWorkspaceIndexRootEffect = (
  cwd: string
): Effect.Effect<string, WorkspaceIndexError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const canonical = yield* safeCanonicalPathEffect(cwd)
    if (!canonical) return yield* Effect.fail(new WorkspaceIndexError({ message: `Workspace directory does not exist: ${cwd}` }))
    const stOpt = yield* fileSys.stat(canonical).pipe(Effect.option)
    if (Option.isNone(stOpt) || stOpt.value.type !== "Directory") {
      return yield* Effect.fail(new WorkspaceIndexError({ message: `Workspace path is not a directory: ${canonical}` }))
    }
    const normalized = canonical.replace(/\/+$/, "") || "/"
    if (FORBIDDEN_EXACT_ROOTS.has(normalized)) {
      return yield* Effect.fail(new WorkspaceIndexError({ message: `Refusing broad filesystem scan outside project workspace: ${canonical}` }))
    }
    const homeCanonical = (yield* safeCanonicalPathEffect(os.homedir()))?.replace(/\/+$/, "") ?? ""
    if (homeCanonical.length > 0) {
      if (normalized === homeCanonical) {
        return yield* Effect.fail(new WorkspaceIndexError({ message: `Refusing to index bare home directory: ${canonical}` }))
      }
      for (const folder of TCC_HOME_FOLDERS) {
        const tccRoot = `${homeCanonical}/${folder}`
        if (normalized === tccRoot || normalized.startsWith(`${tccRoot}/`)) {
          return yield* Effect.fail(new WorkspaceIndexError({ message: `Refusing to index protected TCC directory: ${canonical}` }))
        }
      }
    }
    return canonical
  })

export const validateWorkspaceIndexRoot = (cwd: string): string =>
  Effect.runSync(validateWorkspaceIndexRootEffect(cwd).pipe(Effect.provide(SyncCompatPersistenceLayer)))

export const computeWorkspaceIndexId = (canonicalCwd: string): string => {
  const base = path
    .basename(canonicalCwd)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  const digest = crypto.createHash("sha256").update(canonicalCwd).digest("hex").slice(0, 16)
  return base.length > 0 ? `${base}-${digest}` : `ws-${digest}`
}

/**
 * Computes Hamming distance (`0..256`) between two 64-char hex 256-bit SimHash strings.
 */
export const hammingDistance256 = (hexA: string, hexB: string): number => {
  if (hexA.length !== 64 || hexB.length !== 64) return 256
  const a = Buffer.from(hexA, "hex")
  const b = Buffer.from(hexB, "hex")
  if (a.byteLength !== 32 || b.byteLength !== 32) return 256
  let dist = 0
  for (let i = 0; i < 32; i += 1) {
    dist += POPCOUNT_BYTE[a[i]! ^ b[i]!]!
  }
  return dist
}

export const computeSimHash256FromDigests = (digests: Iterable<Buffer>): Buffer => {
  const acc = new Int32Array(256)
  let any = false
  for (const h of digests) {
    if (h.byteLength < 32) continue
    any = true
    for (let byteIdx = 0; byteIdx < 32; byteIdx += 1) {
      const b = h[byteIdx]!
      const base = byteIdx << 3
      acc[base] = (acc[base] ?? 0) + (b & 1 ? 1 : -1)
      acc[base + 1] = (acc[base + 1] ?? 0) + (b & 2 ? 1 : -1)
      acc[base + 2] = (acc[base + 2] ?? 0) + (b & 4 ? 1 : -1)
      acc[base + 3] = (acc[base + 3] ?? 0) + (b & 8 ? 1 : -1)
      acc[base + 4] = (acc[base + 4] ?? 0) + (b & 16 ? 1 : -1)
      acc[base + 5] = (acc[base + 5] ?? 0) + (b & 32 ? 1 : -1)
      acc[base + 6] = (acc[base + 6] ?? 0) + (b & 64 ? 1 : -1)
      acc[base + 7] = (acc[base + 7] ?? 0) + (b & 128 ? 1 : -1)
    }
  }
  const out = Buffer.alloc(32, 0)
  if (!any) return out
  for (let byteIdx = 0; byteIdx < 32; byteIdx += 1) {
    const base = byteIdx << 3
    let byteVal = 0
    if ((acc[base] ?? 0) >= 0) byteVal |= 1
    if ((acc[base + 1] ?? 0) >= 0) byteVal |= 2
    if ((acc[base + 2] ?? 0) >= 0) byteVal |= 4
    if ((acc[base + 3] ?? 0) >= 0) byteVal |= 8
    if ((acc[base + 4] ?? 0) >= 0) byteVal |= 16
    if ((acc[base + 5] ?? 0) >= 0) byteVal |= 32
    if ((acc[base + 6] ?? 0) >= 0) byteVal |= 64
    if ((acc[base + 7] ?? 0) >= 0) byteVal |= 128
    out[byteIdx] = byteVal
  }
  return out
}

const computePathSimHash256 = (relPaths: Iterable<string>): string => {
  const digests: Array<Buffer> = []
  for (const relPath of relPaths) {
    digests.push(crypto.createHash("sha256").update(`oapath:v1:${relPath}`).digest())
  }
  return computeSimHash256FromDigests(digests).toString("hex")
}

// ============================================================================
// Git Layout & `.gitignore` Hierarchical Rule Engine
// ============================================================================

interface GitWorkspaceLayout {
  readonly gitDir: string
  readonly gitCommonDir: string
  readonly indexPath: string
}

export const resolveGitWorkspaceLayoutEffect = (
  canonicalCwd: string
): Effect.Effect<GitWorkspaceLayout | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const dotGitPath = pathSvc.join(canonicalCwd, ".git")
    const stOpt = yield* fileSys.stat(dotGitPath).pipe(Effect.option)
    if (Option.isNone(stOpt)) return null
    if (stOpt.value.type === "Directory") {
      const realGit = (yield* safeCanonicalPathEffect(dotGitPath)) ?? dotGitPath
      return { gitDir: realGit, gitCommonDir: realGit, indexPath: pathSvc.join(realGit, "index") }
    }
    if (stOpt.value.type === "File") {
      const rawOpt = yield* fileSys.readFileString(dotGitPath).pipe(Effect.option)
      if (Option.isNone(rawOpt)) return null
      const raw = rawOpt.value.trim()
      if (!raw.startsWith("gitdir:")) return null
      const target = raw.slice("gitdir:".length).trim()
      const resolvedGitDir = pathSvc.resolve(canonicalCwd, target)
      const realGitDir = (yield* safeCanonicalPathEffect(resolvedGitDir)) ?? resolvedGitDir
      let commonDir = realGitDir
      const commonFile = pathSvc.join(realGitDir, "commondir")
      if (yield* fsExists(fileSys, commonFile)) {
        const relCommonOpt = yield* fileSys.readFileString(commonFile).pipe(Effect.option)
        const relCommon = Option.isSome(relCommonOpt) ? relCommonOpt.value.trim() : ""
        if (relCommon.length > 0) {
          const candCommon = pathSvc.resolve(realGitDir, relCommon)
          commonDir = (yield* safeCanonicalPathEffect(candCommon)) ?? candCommon
        }
      }
      return {
        gitDir: realGitDir,
        gitCommonDir: commonDir,
        indexPath: pathSvc.join(realGitDir, "index")
      }
    }
    return null
  })

export const resolveGitWorkspaceLayout = (canonicalCwd: string): GitWorkspaceLayout | null =>
  Effect.runSync(
    resolveGitWorkspaceLayoutEffect(canonicalCwd).pipe(Effect.provide(SyncCompatPersistenceLayer))
  )

interface CompiledIgnoreRule {
  readonly baseDir: string // "" for root, or "a/b"
  readonly negated: boolean
  readonly dirOnly: boolean
  readonly regex: RegExp
  readonly basenameOnly: string | null // fast literal match when simple e.g. "*.log" or "foo"
}

const globPatternToRegexSource = (glob: string): string => {
  let out = ""
  let i = 0
  while (i < glob.length) {
    const ch = glob[i]!
    if (ch === "\\" && i + 1 < glob.length) {
      out += "\\" + glob[i + 1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      i += 2
      continue
    }
    if (ch === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        out += "(?:.*/)?"
        i += 3
        continue
      }
      out += ".*"
      i += 2
      continue
    }
    if (ch === "*") {
      out += "[^/]*"
      i += 1
      continue
    }
    if (ch === "?") {
      out += "[^/]"
      i += 1
      continue
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    i += 1
  }
  return out
}

export const parseGitignoreContent = (
  content: string,
  baseDir: string
): ReadonlyArray<CompiledIgnoreRule> => {
  const rules: Array<CompiledIgnoreRule> = []
  const lines = content.split(/\r?\n/)
  for (const rawLine of lines) {
    let line = rawLine
    if (line.length === 0) continue
    // Trim unescaped trailing spaces
    line = line.replace(/(?<!\\)\s+$/, "")
    if (line.length === 0 || line.startsWith("#")) continue
    let negated = false
    if (line.startsWith("!")) {
      negated = true
      line = line.slice(1)
    } else if (line.startsWith("\\#") || line.startsWith("\\!")) {
      line = line.slice(1)
    }
    if (line.length === 0) continue

    let dirOnly = false
    if (line.endsWith("/")) {
      dirOnly = true
      line = line.replace(/\/+$/, "")
    }
    if (line.length === 0) continue

    const anchored = line.startsWith("/")
    if (anchored) {
      line = line.slice(1)
    }
    const hasInnerSlash = line.includes("/")
    const isLiteralNoWildcard = !/[*?[\]\\]/.test(line)
    const basenameOnly = !anchored && !hasInnerSlash && isLiteralNoWildcard ? line : null

    const bodySrc = globPatternToRegexSource(line)
    const regex =
      anchored || hasInnerSlash
        ? new RegExp(`^${bodySrc}(?:/.*)?$`)
        : new RegExp(`^(?:.*/)?${bodySrc}(?:/.*)?$`)

    rules.push({
      baseDir,
      negated,
      dirOnly,
      regex,
      basenameOnly
    })
  }
  return rules
}

const isIgnoredByRules = (
  relPath: string,
  basename: string,
  isDir: boolean,
  ruleFrames: ReadonlyArray<ReadonlyArray<CompiledIgnoreRule>>
): boolean => {
  let ignored = false
  for (let f = 0; f < ruleFrames.length; f += 1) {
    const rules = ruleFrames[f]!
    for (let r = 0; r < rules.length; r += 1) {
      const rule = rules[r]!
      if (rule.negated !== ignored) continue
      if (rule.dirOnly && !isDir) {
        // A dirOnly rule also ignores files inside that dir if recursion ever reaches them,
        // though directory pruning prevents descending into ignored dirs.
        const scoped =
          rule.baseDir.length === 0
            ? relPath
            : relPath.startsWith(`${rule.baseDir}/`)
              ? relPath.slice(rule.baseDir.length + 1)
              : null
        if (scoped === null || !scoped.includes("/")) continue
        const parentRel = scoped.slice(0, scoped.lastIndexOf("/"))
        if (rule.regex.test(parentRel)) {
          ignored = !rule.negated
        }
        continue
      }
      if (rule.basenameOnly !== null) {
        if (basename === rule.basenameOnly) {
          ignored = !rule.negated
        }
        continue
      }
      const scoped =
        rule.baseDir.length === 0
          ? relPath
          : relPath.startsWith(`${rule.baseDir}/`)
            ? relPath.slice(rule.baseDir.length + 1)
            : null
      if (scoped === null) continue
      if (rule.regex.test(scoped)) {
        ignored = !rule.negated
      }
    }
  }
  return ignored
}

// ============================================================================
// Content & Merkle Hashing + Binary Persistence (`merkle.bin`)
// ============================================================================

const computeGitBlobSha1HexEffect = (
  fullPath: string
): Effect.Effect<{ sha1Hex: string; size: number }, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const bytes = yield* fileSys.readFile(fullPath)
    const sha1Hex = crypto
      .createHash("sha1")
      .update(`blob ${bytes.byteLength}\0`)
      .update(bytes)
      .digest("hex")
    return { sha1Hex, size: bytes.byteLength }
  })

const computeFileMerkleDigest = (relPath: string, blobSha1Hex: string): Buffer =>
  crypto.createHash("sha256").update(`oafile:v1:${relPath}\0${blobSha1Hex}`).digest()

const computeDirectorySubtreeDigest = (
  relDir: string,
  childFiles: ReadonlyArray<{ readonly name: string; readonly hash: Buffer }>,
  childDirs: ReadonlyArray<{ readonly name: string; readonly hash: Buffer }>
): Buffer => {
  const h = crypto.createHash("sha256")
  h.update(`oadir:v1:${relDir}\0`)
  for (const f of childFiles) {
    h.update(`F:${f.name}:`)
    h.update(f.hash)
    h.update("\0")
  }
  for (const d of childDirs) {
    h.update(`D:${d.name}:`)
    h.update(d.hash)
    h.update("\0")
  }
  return h.digest()
}

const writeFileAtomic0600Effect = (
  targetPath: string,
  content: Buffer | string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fileSys.makeDirectory(pathSvc.dirname(targetPath), { recursive: true })
    const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
    if (typeof content === "string") {
      yield* fileSys.writeFileString(tmpPath, content, { mode: 0o600 })
    } else {
      yield* fileSys.writeFile(tmpPath, content, { mode: 0o600 })
    }
    yield* fileSys.rename(tmpPath, targetPath)
  })

const serializeMerkleBin = (snapshot: PersistedMerkleSnapshot): Buffer => {
  const dirEntries = [...snapshot.dirs.values()]
  const fileEntries = [...snapshot.files.values()]

  let totalBytes = 8 + 4 + 4 + 32 + 32
  const dirPathBufs: Array<Buffer> = []
  for (const d of dirEntries) {
    const pb = Buffer.from(d.relDir, "utf8")
    dirPathBufs.push(pb)
    totalBytes += 2 + pb.byteLength + 8 + 32
  }
  const filePathBufs: Array<Buffer> = []
  for (const f of fileEntries) {
    const pb = Buffer.from(f.relPath, "utf8")
    filePathBufs.push(pb)
    totalBytes += 2 + pb.byteLength + 8 + 8 + 1 + 32
  }

  const out = Buffer.allocUnsafe(totalBytes)
  let off = 0
  MERKLE_BIN_MAGIC.copy(out, off)
  off += 8
  out.writeUInt32LE(dirEntries.length, off)
  off += 4
  out.writeUInt32LE(fileEntries.length, off)
  off += 4
  snapshot.merkleRoot.copy(out, off, 0, 32)
  off += 32
  snapshot.simhash256.copy(out, off, 0, 32)
  off += 32

  for (let i = 0; i < dirEntries.length; i += 1) {
    const d = dirEntries[i]!
    const pb = dirPathBufs[i]!
    out.writeUInt16LE(pb.byteLength, off)
    off += 2
    pb.copy(out, off)
    off += pb.byteLength
    out.writeBigInt64LE(d.mtimeNs, off)
    off += 8
    d.subtreeHash.copy(out, off, 0, 32)
    off += 32
  }

  for (let i = 0; i < fileEntries.length; i += 1) {
    const f = fileEntries[i]!
    const pb = filePathBufs[i]!
    out.writeUInt16LE(pb.byteLength, off)
    off += 2
    pb.copy(out, off)
    off += pb.byteLength
    out.writeBigInt64LE(f.mtimeNs, off)
    off += 8
    out.writeDoubleLE(f.size, off)
    off += 8
    out.writeUInt8(f.untracked ? 1 : 0, off)
    off += 1
    f.fileHash.copy(out, off, 0, 32)
    off += 32
  }

  return out
}

const parseMerkleBin = (buf: Buffer): PersistedMerkleSnapshot | null => {
  if (buf.byteLength < 80) return null
  if (!buf.subarray(0, 8).equals(MERKLE_BIN_MAGIC)) return null
  let off = 8
  const dirCount = buf.readUInt32LE(off)
  off += 4
  const fileCount = buf.readUInt32LE(off)
  off += 4
  const merkleRoot = Buffer.from(buf.subarray(off, off + 32))
  off += 32
  const simhash256 = Buffer.from(buf.subarray(off, off + 32))
  off += 32

  const dirs = new Map<string, IndexedDirRecord>()
  for (let i = 0; i < dirCount; i += 1) {
    if (off + 2 > buf.byteLength) return null
    const pathLen = buf.readUInt16LE(off)
    off += 2
    if (off + pathLen + 40 > buf.byteLength) return null
    const relDir = buf.toString("utf8", off, off + pathLen)
    off += pathLen
    const mtimeNs = buf.readBigInt64LE(off)
    off += 8
    const subtreeHash = Buffer.from(buf.subarray(off, off + 32))
    off += 32
    dirs.set(relDir, { relDir, mtimeNs, subtreeHash })
  }

  const files = new Map<string, IndexedFileRecord>()
  for (let i = 0; i < fileCount; i += 1) {
    if (off + 2 > buf.byteLength) return null
    const pathLen = buf.readUInt16LE(off)
    off += 2
    if (off + pathLen + 49 > buf.byteLength) return null
    const relPath = buf.toString("utf8", off, off + pathLen)
    off += pathLen
    const mtimeNs = buf.readBigInt64LE(off)
    off += 8
    const size = buf.readDoubleLE(off)
    off += 8
    const untracked = buf.readUInt8(off) === 1
    off += 1
    const fileHash = Buffer.from(buf.subarray(off, off + 32))
    off += 32
    files.set(relPath, { relPath, size, mtimeNs, fileHash, untracked })
  }

  return { merkleRoot, simhash256, dirs, files }
}

// ============================================================================
// Structural Landmark Scoring & Cache-Stable Formatter (`<= 1,500` bytes)
// ============================================================================

const GOVERNANCE_EXACT = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "INVARIANTS.md",
  "CONTRIBUTING.md",
  "SECURITY.md"
])

const MANIFEST_BASENAMES = new Set([
  "package.json",
  "pnpm-workspace.yaml",
  "Cargo.toml",
  "pyproject.toml",
  "go.mod",
  "deno.json",
  "tsconfig.json",
  "contexts.txt"
])

const BUILD_BASENAMES = new Set([
  "build.sh",
  "install.sh",
  "check.sh",
  "Makefile",
  "flake.nix",
  "Dockerfile"
])

const ENTRYPOINT_BASENAMES = new Set([
  "index.ts",
  "index.tsx",
  "index.py",
  "main.ts",
  "main.py",
  "main.rs",
  "main.go",
  "main.coax",
  "lib.rs",
  "mod.rs",
  "app.ts",
  "app.py",
  "server.ts",
  "server.py",
  "cli.ts",
  "cli.py",
  "router.ts",
  "router.py",
  "routes.ts",
  "routes.py",
  "entry.server.ts",
  "entry.bare.ts",
  "desktop.ts",
  "OpenAgentsEngine.ts",
  "apiRoutes.ts",
  "routeAuth.ts"
])

const TEST_PATH_RE = /(?:^|\/)(?:test_|tests\/|__tests__\/)|(?:\.test\.|\.spec\.|_test\.)/i
const DOMAIN_ENTRYPOINT_RE =
  /(?:^|[_.-])(router|routes|server|engine|service|handler|controller|gateway|dispatch|ledger)\.(ts|tsx|py|rs|go|coax|swift)$/i

export const scoreWorkspaceLandmark = (relPath: string): WorkspaceLandmark | null => {
  let depth = 0
  for (let i = 0; i < relPath.length; i += 1) {
    if (relPath.charCodeAt(i) === 47) depth += 1
  }
  if (depth > 4) return null

  const slashIdx = relPath.lastIndexOf("/")
  const base = slashIdx === -1 ? relPath : relPath.slice(slashIdx + 1)

  if (depth === 0 && GOVERNANCE_EXACT.has(base)) {
    return { path: relPath, category: "governance", score: 1000 }
  }
  if (relPath === "docs/REPO-MAP.md" || relPath === "coax/start-here.md") {
    return { path: relPath, category: "docs", score: 960 }
  }
  if (depth === 0 && base === "README.md") {
    return { path: relPath, category: "docs", score: 950 }
  }
  if (
    relPath === "protocols/proto/registry.json" || relPath === "proto/registry.json" ||
    base === "schema.ts" ||
    base === "schema.prisma" ||
    base === "schema.graphql" ||
    base === "schema.sql"
  ) {
    if (depth <= 3) {
      return { path: relPath, category: "schema", score: 890 - depth * 35 }
    }
  }
  if (base === "INVARIANTS.md" && depth <= 2) {
    return { path: relPath, category: "governance", score: 860 - depth * 45 }
  }
  if (MANIFEST_BASENAMES.has(base) && depth <= 1) {
    return { path: relPath, category: "manifest", score: 850 - depth * 55 }
  }
  if (BUILD_BASENAMES.has(base) && depth <= 2) {
    return { path: relPath, category: "build", score: 820 - depth * 50 }
  }
  if (!TEST_PATH_RE.test(relPath)) {
    if (ENTRYPOINT_BASENAMES.has(base) && depth <= 4) {
      return { path: relPath, category: "entrypoint", score: 830 - depth * 30 }
    }
    if (DOMAIN_ENTRYPOINT_RE.test(base) && depth <= 4) {
      return { path: relPath, category: "entrypoint", score: 800 - depth * 30 }
    }
  }
  if (MANIFEST_BASENAMES.has(base) && depth === 2) {
    return { path: relPath, category: "manifest", score: 690 }
  }
  if (base === "README.md" && depth <= 2) {
    return { path: relPath, category: "docs", score: 680 - depth * 40 }
  }
  return null
}

const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export const rankWorkspaceLandmarks = (
  relPaths: Iterable<string>,
  maxLandmarks: number = MAX_WORKSPACE_LANDMARKS
): ReadonlyArray<WorkspaceLandmark> => {
  const candidates: Array<WorkspaceLandmark> = []
  for (const relPath of relPaths) {
    const scored = scoreWorkspaceLandmark(relPath)
    if (scored !== null) {
      candidates.push(scored)
    }
  }
  candidates.sort((a, b) => b.score - a.score || cmpStr(a.path, b.path))
  return candidates.slice(0, Math.max(1, maxLandmarks))
}

/**
 * Formats a compact, byte-deterministic (`<= 1,500` UTF-8 bytes) structural landmark summary
 * sorted deterministically by path so session-start prompt prefixes never invalidate across turns.
 */
export const formatWorkspaceLandmarkSection = (
  landmarks: ReadonlyArray<WorkspaceLandmark>,
  maxBytes: number = MAX_WORKSPACE_LANDMARK_SECTION_BYTES,
  totalWorkspaceFiles?: number | undefined
): string => {
  if (
    totalWorkspaceFiles !== undefined &&
    totalWorkspaceFiles < MIN_WORKSPACE_FILES_FOR_LANDMARK_SECTION
  ) {
    return ""
  }
  if (landmarks.length === 0 || maxBytes <= 120) return ""
  const header = "# Workspace Structural Map (captured at session start)\nKey landmarks:"
  let usedBytes = Buffer.byteLength(header, "utf8")
  const chosen: Array<string> = []
  const hasEntrypoints = landmarks.some((l) => l.category === "entrypoint")
  let nestedManifestCount = 0

  for (const lm of landmarks) {
    if (hasEntrypoints && lm.category === "manifest" && lm.path.indexOf("/") !== lm.path.lastIndexOf("/")) {
      if (nestedManifestCount >= 4) continue
      nestedManifestCount += 1
    }
    const line = `\n- ${lm.path}`
    const lineBytes = Buffer.byteLength(line, "utf8")
    if (usedBytes + lineBytes > maxBytes) {
      continue
    }
    chosen.push(lm.path)
    usedBytes += lineBytes
  }
  if (chosen.length === 0) return ""
  chosen.sort(cmpStr)
  return `${header}${chosen.map((p) => `\n- ${p}`).join("")}`
}

// ============================================================================
// Git Fast Queries & Merkle Tree Builder
// ============================================================================

const readGitStageMap = (canonicalCwd: string, timeoutMs: number): Map<string, string> | null => {
  try {
    const out = execFileSync("git", ["--no-optional-locks", "ls-files", "-s", "-z"], {
      cwd: canonicalCwd,
      maxBuffer: 64 * 1024 * 1024,
      timeout: Math.max(250, timeoutMs),
      stdio: ["ignore", "pipe", "ignore"]
    })
    const text = out.toString("utf8")
    const entries = text.split("\0")
    const map = new Map<string, string>()
    for (const entry of entries) {
      if (entry.length === 0) continue
      const tabIdx = entry.indexOf("\t")
      if (tabIdx === -1) continue
      const meta = entry.slice(0, tabIdx)
      const relPath = entry.slice(tabIdx + 1)
      // meta format: "<mode> <oid> <stage>"
      const firstSpace = meta.indexOf(" ")
      if (firstSpace === -1) continue
      const mode = meta.slice(0, firstSpace)
      if (mode === "120000" || mode === "160000") continue // skip symlinks & gitlinks
      const secondSpace = meta.indexOf(" ", firstSpace + 1)
      if (secondSpace === -1) continue
      const oid = meta.slice(firstSpace + 1, secondSpace)
      map.set(relPath, oid)
    }
    return map
  } catch {
    return null
  }
}

const readGitDirtyTrackedSet = (
  canonicalCwd: string,
  timeoutMs: number
): { modifiedOrDeleted: Set<string>; deleted: Set<string> } | null => {
  try {
    const out = execFileSync("git", ["--no-optional-locks", "diff-files", "--ignore-submodules", "--name-status", "-z"], {
      cwd: canonicalCwd,
      maxBuffer: 16 * 1024 * 1024,
      timeout: Math.max(250, timeoutMs),
      stdio: ["ignore", "pipe", "ignore"]
    })
    const tokens = out.toString("utf8").split("\0")
    const modifiedOrDeleted = new Set<string>()
    const deleted = new Set<string>()
    let i = 0
    while (i + 1 < tokens.length) {
      const status = tokens[i]!
      const p = tokens[i + 1]!
      if (status.length === 0) break
      if (p.length > 0) {
        modifiedOrDeleted.add(p)
        if (status.startsWith("D")) {
          deleted.add(p)
        }
      }
      i += 2
    }
    return { modifiedOrDeleted, deleted }
  } catch {
    return null
  }
}

const parentRelDirOf = (relPath: string): string => {
  const idx = relPath.lastIndexOf("/")
  return idx === -1 ? "" : relPath.slice(0, idx)
}

const markAncestorsDirty = (relDir: string, dirtyDirs: Set<string>): void => {
  let cur = relDir
  while (true) {
    if (dirtyDirs.has(cur)) return
    dirtyDirs.add(cur)
    if (cur === "") return
    cur = parentRelDirOf(cur)
  }
}

const buildMerkleDirectories = (opts: {
  readonly dirMtimes: ReadonlyMap<string, bigint>
  readonly files: ReadonlyMap<string, IndexedFileRecord>
  readonly reuseDirs?: ReadonlyMap<string, IndexedDirRecord> | undefined
  readonly dirtyDirs?: ReadonlySet<string> | undefined
}): {
  readonly dirs: Map<string, IndexedDirRecord>
  readonly merkleRoot: Buffer
  readonly recomputedSubtrees: number
  readonly reusedSubtrees: number
} => {
  const childFilesByDir = new Map<string, Array<{ readonly name: string; readonly hash: Buffer }>>()
  const childDirsByDir = new Map<string, Array<string>>()

  for (const relDir of opts.dirMtimes.keys()) {
    childFilesByDir.set(relDir, [])
    childDirsByDir.set(relDir, [])
  }
  if (!childFilesByDir.has("")) {
    childFilesByDir.set("", [])
    childDirsByDir.set("", [])
  }

  for (const relDir of opts.dirMtimes.keys()) {
    if (relDir === "") continue
    const parent = parentRelDirOf(relDir)
    let list = childDirsByDir.get(parent)
    if (!list) {
      list = []
      childDirsByDir.set(parent, list)
    }
    list.push(relDir)
  }

  for (const file of opts.files.values()) {
    const parent = parentRelDirOf(file.relPath)
    const slashIdx = file.relPath.lastIndexOf("/")
    const name = slashIdx === -1 ? file.relPath : file.relPath.slice(slashIdx + 1)
    let list = childFilesByDir.get(parent)
    if (!list) {
      list = []
      childFilesByDir.set(parent, list)
    }
    list.push({ name, hash: file.fileHash })
  }

  // Sort directories deepest-first so children are always computed before parents
  const allDirs = [...childFilesByDir.keys()].sort((a, b) => {
    let da = a === "" ? -1 : 0
    for (let i = 0; i < a.length; i += 1) if (a.charCodeAt(i) === 47) da += 1
    let db = b === "" ? -1 : 0
    for (let i = 0; i < b.length; i += 1) if (b.charCodeAt(i) === 47) db += 1
    return db - da || cmpStr(a, b)
  })

  const outDirs = new Map<string, IndexedDirRecord>()
  let recomputedSubtrees = 0
  let reusedSubtrees = 0

  for (const relDir of allDirs) {
    const mtimeNs = opts.dirMtimes.get(relDir) ?? 0n
    if (opts.reuseDirs && opts.dirtyDirs && !opts.dirtyDirs.has(relDir)) {
      const prev = opts.reuseDirs.get(relDir)
      if (prev) {
        outDirs.set(relDir, { relDir, mtimeNs, subtreeHash: prev.subtreeHash })
        reusedSubtrees += 1
        continue
      }
    }

    const filesList = childFilesByDir.get(relDir) ?? []
    filesList.sort((a, b) => cmpStr(a.name, b.name))
    const subDirPaths = childDirsByDir.get(relDir) ?? []
    subDirPaths.sort(cmpStr)
    const dirsList = subDirPaths.map((sd) => {
      const slashIdx = sd.lastIndexOf("/")
      const name = slashIdx === -1 ? sd : sd.slice(slashIdx + 1)
      return { name, hash: outDirs.get(sd)!.subtreeHash }
    })

    const subtreeHash = computeDirectorySubtreeDigest(relDir, filesList, dirsList)
    outDirs.set(relDir, { relDir, mtimeNs, subtreeHash })
    recomputedSubtrees += 1
  }

  const rootRec = outDirs.get("")!
  return {
    dirs: outDirs,
    merkleRoot: rootRec.subtreeHash,
    recomputedSubtrees,
    reusedSubtrees
  }
}

const readDirEntriesEffect = (
  fileSys: FileSystem.FileSystem,
  pathSvc: Path.Path,
  dir: string
): Effect.Effect<ReadonlyArray<FileSystem.DirectoryEntry>, never> =>
  Effect.gen(function*() {
    const fastOpt = yield* fileSys.readDirectoryEntries(dir).pipe(Effect.option)
    if (Option.isSome(fastOpt) && fastOpt.value.length > 0) {
      return fastOpt.value
    }
    const namesOpt = yield* fileSys.readDirectory(dir).pipe(Effect.option)
    if (Option.isNone(namesOpt) || namesOpt.value.length === 0) return []
    const out: Array<FileSystem.DirectoryEntry> = []
    for (const name of namesOpt.value) {
      const stOpt = yield* fileSys.stat(pathSvc.join(dir, name)).pipe(Effect.option)
      if (Option.isSome(stOpt)) {
        out.push({ name, type: stOpt.value.type })
      }
    }
    return out
  })

const findSeedWorkspaceCandidateEffect = (opts: {
  readonly indexRoot: string
  readonly currentWorkspaceId: string
  readonly gitCommonDir: string | null
  readonly currentPathSimhash256: string
  readonly maxSimHashDistance: number
}): Effect.Effect<
  {
    readonly manifest: WorkspaceIndexManifest
    readonly snapshot: PersistedMerkleSnapshot
    readonly matchKind: "git_common_dir" | "simhash256"
    readonly pathHammingDistance: number
  } | null,
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    if (!(yield* fsExists(fileSys, opts.indexRoot))) return null
    const entries = yield* readDirEntriesEffect(fileSys, pathSvc, opts.indexRoot)
    let bestManifest: WorkspaceIndexManifest | null = null
    let bestMatchKind: "git_common_dir" | "simhash256" | null = null
    let bestDist = 257

    for (const ent of entries) {
      if (ent.type !== "Directory" || ent.name === opts.currentWorkspaceId) continue
      const manifestPath = pathSvc.join(opts.indexRoot, ent.name, "manifest.json")
      const rawOpt = yield* fileSys.readFileString(manifestPath).pipe(Effect.option)
      if (Option.isNone(rawOpt)) continue
      try {
        const parsed = JSON.parse(rawOpt.value) as WorkspaceIndexManifest
        if (parsed.version !== WORKSPACE_INDEX_SCHEMA_VERSION) continue
        const dist = hammingDistance256(parsed.pathSimhash256 ?? "", opts.currentPathSimhash256)
        if (opts.gitCommonDir !== null && parsed.gitCommonDir === opts.gitCommonDir) {
          bestManifest = parsed
          bestMatchKind = "git_common_dir"
          bestDist = dist
          break
        }
        if (dist <= opts.maxSimHashDistance && dist < bestDist) {
          bestManifest = parsed
          bestMatchKind = "simhash256"
          bestDist = dist
        }
      } catch {
        continue
      }
    }

    if (!bestManifest || !bestMatchKind) return null
    const binPath = pathSvc.join(opts.indexRoot, bestManifest.workspaceId, "merkle.bin")
    const bytesOpt = yield* fileSys.readFile(binPath).pipe(Effect.option)
    if (Option.isNone(bytesOpt)) return null
    const snap = parseMerkleBin(Buffer.from(bytesOpt.value))
    if (!snap) return null
    return {
      manifest: bestManifest,
      snapshot: snap,
      matchKind: bestMatchKind,
      pathHammingDistance: bestDist
    }
  })

const persistWorkspaceIndexArtifactsEffect = (opts: {
  readonly wsIndexDir: string
  readonly manifest: WorkspaceIndexManifest
  readonly snapshot: PersistedMerkleSnapshot
  readonly landmarks: ReadonlyArray<WorkspaceLandmark>
}): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const p = yield* Path.Path
    yield* writeFileAtomic0600Effect(p.join(opts.wsIndexDir, "merkle.bin"), serializeMerkleBin(opts.snapshot))
    yield* writeFileAtomic0600Effect(
      p.join(opts.wsIndexDir, "important_paths.json"),
      JSON.stringify({ merkleRoot: opts.manifest.merkleRoot, landmarks: opts.landmarks }, null, 2)
    )
    yield* writeFileAtomic0600Effect(
      p.join(opts.wsIndexDir, "manifest.json"),
      JSON.stringify(opts.manifest, null, 2)
    )
  })

const loadCachedLandmarksIfFreshEffect = (
  wsIndexDir: string,
  merkleRootHex: string
): Effect.Effect<ReadonlyArray<WorkspaceLandmark> | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const rawOpt = yield* fileSys.readFileString(pathSvc.join(wsIndexDir, "important_paths.json")).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError("workspaceIndex", err))),
      Effect.option
    )
    if (Option.isNone(rawOpt)) return null
    try {
      const raw = JSON.parse(rawOpt.value) as { merkleRoot?: string; landmarks?: ReadonlyArray<WorkspaceLandmark> }
      if (raw.merkleRoot === merkleRootHex && Array.isArray(raw.landmarks)) return raw.landmarks
    } catch (err) {
      recordNonFatalError("workspaceIndex", err)
    }
    return null
  })

const recentMerkleSnapCache = new Map<
  string,
  { readonly mtimeNs: bigint; readonly size: number; readonly snap: PersistedMerkleSnapshot }
>()

const loadCachedMerkleSnapshotEffect = (
  binPath: string
): Effect.Effect<PersistedMerkleSnapshot | null, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const st = yield* fileSys.stat(binPath)
    const size = Number(st.size)
    const mtimeNs = statMtimeNs(st)
    const hit = recentMerkleSnapCache.get(binPath)
    if (hit && hit.mtimeNs === mtimeNs && hit.size === size) return hit.snap
    const snap = parseMerkleBin(Buffer.from(yield* fileSys.readFile(binPath)))
    if (snap) {
      if (recentMerkleSnapCache.size >= 4) {
        const oldest = recentMerkleSnapCache.keys().next().value
        if (oldest !== undefined) recentMerkleSnapCache.delete(oldest)
      }
      recentMerkleSnapCache.set(binPath, { mtimeNs, size, snap })
    }
    return snap
  })

const makeIndexResult = (
  base: { workspaceId: string; workspaceRoot: string; indexDir: string; gitCommonDir: string | null; t0: number },
  extra: Omit<WorkspaceIndexResult, "workspaceId" | "workspaceRoot" | "indexDir" | "gitCommonDir" | "elapsedMs">
): WorkspaceIndexResult => ({
  workspaceId: base.workspaceId,
  workspaceRoot: base.workspaceRoot,
  indexDir: base.indexDir,
  gitCommonDir: base.gitCommonDir,
  ...extra,
  elapsedMs: Math.max(0, Math.round((performance.now() - base.t0) * 100) / 100)
})

/**
 * Effect-native workspace indexer using `FileSystem.FileSystem` & `Path.Path`.
 */
export const indexWorkspaceEffect = (
  cwd: string,
  options?: IndexWorkspaceOptions
): Effect.Effect<WorkspaceIndexResult, WorkspaceIndexError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const t0 = performance.now()
    const canonicalCwd = yield* validateWorkspaceIndexRootEffect(cwd)
    const timeoutMs = Math.max(250, options?.timeoutMs ?? DEFAULT_WORKSPACE_INDEX_TIMEOUT_MS)
    const deadlinePerfMs = t0 + timeoutMs
    const maxLandmarks = options?.maxLandmarks ?? MAX_WORKSPACE_LANDMARKS
    const maxLandmarkBytes =
      options?.maxLandmarkSectionBytes ?? MAX_WORKSPACE_LANDMARK_SECTION_BYTES
    const maxSimHashDistance = options?.maxSimHashDistance ?? MAX_SIMHASH_SEED_HAMMING_DISTANCE

    const indexRoot = resolveOpenAgentsIndexRoot(options?.indexRootDir)
    const workspaceId = computeWorkspaceIndexId(canonicalCwd)
    const wsIndexDir = pathSvc.join(indexRoot, workspaceId)
    const gitLayout = yield* resolveGitWorkspaceLayoutEffect(canonicalCwd)
    const resultBase = {
      workspaceId,
      workspaceRoot: canonicalCwd,
      indexDir: wsIndexDir,
      gitCommonDir: gitLayout?.gitCommonDir ?? null,
      t0
    }

    let gitIndexMtimeNs: string | null = null
    let gitIndexSize: number | null = null
    if (gitLayout) {
      const idxStOpt = yield* fileSys.stat(gitLayout.indexPath).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("workspaceIndex", err))),
        Effect.option
      )
      if (Option.isSome(idxStOpt)) {
        gitIndexMtimeNs = statMtimeNs(idxStOpt.value).toString()
        gitIndexSize = Number(idxStOpt.value.size)
      }
    }

    let prevManifest: WorkspaceIndexManifest | null = null
    let prevSnapshot: PersistedMerkleSnapshot | null = null
    const mfPath = pathSvc.join(wsIndexDir, "manifest.json")
    const binPath = pathSvc.join(wsIndexDir, "merkle.bin")
    const mfRawOpt = yield* fileSys.readFileString(mfPath).pipe(Effect.option)
    if (Option.isSome(mfRawOpt) && (yield* fsExists(fileSys, binPath))) {
      try {
        const mf = JSON.parse(mfRawOpt.value) as WorkspaceIndexManifest
        if (mf.version === WORKSPACE_INDEX_SCHEMA_VERSION && mf.workspaceRoot === canonicalCwd) {
          const snapOpt = yield* loadCachedMerkleSnapshotEffect(binPath).pipe(Effect.option)
          if (Option.isSome(snapOpt) && snapOpt.value) {
            prevManifest = mf
            prevSnapshot = snapOpt.value
          }
        }
      } catch {
        prevManifest = null
        prevSnapshot = null
      }
    }

    const rootIgnoreRules: Array<ReadonlyArray<CompiledIgnoreRule>> = []
    if (gitLayout) {
      const infoExclude = pathSvc.join(gitLayout.gitCommonDir, "info", "exclude")
      const exclOpt = yield* fileSys.readFileString(infoExclude).pipe(Effect.option)
      if (Option.isSome(exclOpt)) {
        const parsed = parseGitignoreContent(exclOpt.value, "")
        if (parsed.length > 0) rootIgnoreRules.push(parsed)
      }
    }

    const makeWarmNoop = (
      snap: PersistedMerkleSnapshot, pathSimhash256: string, fileCount: number,
      fileKeys: Iterable<string>, passFileCountToFormat: boolean
    ): Effect.Effect<WorkspaceIndexResult, never, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function*() {
        const merkleHex = snap.merkleRoot.toString("hex")
        const landmarks =
          (yield* loadCachedLandmarksIfFreshEffect(wsIndexDir, merkleHex)) ??
          rankWorkspaceLandmarks(fileKeys, maxLandmarks)
        return makeIndexResult(resultBase, {
          merkleRoot: merkleHex, simhash256: snap.simhash256.toString("hex"), pathSimhash256,
          fileCount, dirCount: snap.dirs.size, landmarks,
          landmarkSection: passFileCountToFormat
            ? formatWorkspaceLandmarkSection(landmarks, maxLandmarkBytes, fileCount)
            : formatWorkspaceLandmarkSection(landmarks, maxLandmarkBytes),
          mode: "warm_noop", seededFromWorkspaceId: null, seedMatchKind: null,
          seedHammingDistance: null, recomputedSubtrees: 0, reusedSubtrees: snap.dirs.size
        })
      })

    // Fast Warm Path for Large Git Repositories (`> 4,000` files)
    if (
      prevManifest &&
      prevSnapshot &&
      gitLayout &&
      gitIndexMtimeNs !== null &&
      prevManifest.gitIndexMtimeNs === gitIndexMtimeNs &&
      prevManifest.gitIndexSize === gitIndexSize &&
      prevSnapshot.files.size > GIT_FAST_DIFF_FILE_THRESHOLD
    ) {
      const dirtyTracked = readGitDirtyTrackedSet(canonicalCwd, timeoutMs)
      if (dirtyTracked !== null) {
        let anyDirMtimeChanged = false
        for (const [relDir, dirRec] of prevSnapshot.dirs.entries()) {
          const fullDir = relDir === "" ? canonicalCwd : pathSvc.join(canonicalCwd, relDir)
          const stOpt = yield* fileSys.stat(fullDir).pipe(Effect.option)
          if (Option.isNone(stOpt) || statMtimeNs(stOpt.value) !== dirRec.mtimeNs) {
            anyDirMtimeChanged = true
            break
          }
        }

        let anyUntrackedChanged = false
        if (!anyDirMtimeChanged) {
          for (const fileRec of prevSnapshot.files.values()) {
            if (!fileRec.untracked) continue
            const stOpt = yield* fileSys
              .stat(pathSvc.join(canonicalCwd, fileRec.relPath))
              .pipe(Effect.option)
            if (
              Option.isNone(stOpt) ||
              statMtimeNs(stOpt.value) !== fileRec.mtimeNs ||
              Number(stOpt.value.size) !== fileRec.size
            ) {
              anyUntrackedChanged = true
              break
            }
          }
        }

        if (!anyDirMtimeChanged && !anyUntrackedChanged && dirtyTracked.modifiedOrDeleted.size === 0) {
          return yield* makeWarmNoop(
            prevSnapshot,
            prevManifest.pathSimhash256,
            prevSnapshot.files.size,
            prevSnapshot.files.keys(),
            true
          )
        }

        if (!anyDirMtimeChanged) {
          const nextFiles = new Map(prevSnapshot.files)
          const dirtyDirs = new Set<string>()

          for (const relPath of dirtyTracked.modifiedOrDeleted) {
            const full = pathSvc.join(canonicalCwd, relPath)
            const stOpt = dirtyTracked.deleted.has(relPath)
              ? Option.none()
              : yield* fileSys.stat(full).pipe(Effect.option)
            if (Option.isNone(stOpt)) {
              if (nextFiles.delete(relPath)) markAncestorsDirty(parentRelDirOf(relPath), dirtyDirs)
            } else {
              const st = stOpt.value
              const stMtime = statMtimeNs(st)
              const prev = nextFiles.get(relPath)
              if (prev && prev.mtimeNs > 0n && prev.mtimeNs === stMtime && prev.size === Number(st.size)) {
                continue
              }
              const { sha1Hex, size } = yield* computeGitBlobSha1HexEffect(full).pipe(Effect.mapError(toIndexError))
              const fileHash = computeFileMerkleDigest(relPath, sha1Hex)
              nextFiles.set(relPath, { relPath, size, mtimeNs: stMtime, fileHash, untracked: false })
              if (!prev || !prev.fileHash.equals(fileHash)) {
                markAncestorsDirty(parentRelDirOf(relPath), dirtyDirs)
              }
            }
          }

          for (const fileRec of prevSnapshot.files.values()) {
            if (!fileRec.untracked) continue
            const full = pathSvc.join(canonicalCwd, fileRec.relPath)
            const stOpt = yield* fileSys.stat(full).pipe(Effect.option)
            if (Option.isNone(stOpt)) {
              nextFiles.delete(fileRec.relPath)
              markAncestorsDirty(parentRelDirOf(fileRec.relPath), dirtyDirs)
              continue
            }
            const st = stOpt.value
            const stMtime = statMtimeNs(st)
            if (stMtime !== fileRec.mtimeNs || Number(st.size) !== fileRec.size) {
              const { sha1Hex, size } = yield* computeGitBlobSha1HexEffect(full).pipe(Effect.mapError(toIndexError))
              const fileHash = computeFileMerkleDigest(fileRec.relPath, sha1Hex)
              nextFiles.set(fileRec.relPath, {
                relPath: fileRec.relPath, size, mtimeNs: stMtime, fileHash, untracked: true
              })
              if (!fileRec.fileHash.equals(fileHash)) {
                markAncestorsDirty(parentRelDirOf(fileRec.relPath), dirtyDirs)
              }
            }
          }

          if (dirtyDirs.size === 0) {
            return yield* makeWarmNoop(
              prevSnapshot,
              prevManifest.pathSimhash256,
              nextFiles.size,
              nextFiles.keys(),
              true
            )
          }

          const dirMtimes = new Map<string, bigint>()
          for (const [k, v] of prevSnapshot.dirs.entries()) dirMtimes.set(k, v.mtimeNs)
          const merkleBuilt = buildMerkleDirectories({
            dirMtimes, files: nextFiles, reuseDirs: prevSnapshot.dirs, dirtyDirs
          })
          const simhashBuf = computeSimHash256FromDigests([...nextFiles.values()].map((f) => f.fileHash))
          const merkleHex = merkleBuilt.merkleRoot.toString("hex")
          const simhashHex = simhashBuf.toString("hex")
          const landmarks = rankWorkspaceLandmarks(nextFiles.keys(), maxLandmarks)
          const nextSnap: PersistedMerkleSnapshot = {
            merkleRoot: merkleBuilt.merkleRoot, simhash256: simhashBuf, dirs: merkleBuilt.dirs, files: nextFiles
          }
          const nextManifest: WorkspaceIndexManifest = {
            ...prevManifest, merkleRoot: merkleHex, simhash256: simhashHex,
            fileCount: nextFiles.size, dirCount: merkleBuilt.dirs.size, updatedAtMs: Date.now()
          }
          yield* persistWorkspaceIndexArtifactsEffect({
            wsIndexDir, manifest: nextManifest, snapshot: nextSnap, landmarks
          }).pipe(Effect.mapError(toIndexError))
          return makeIndexResult(resultBase, {
            merkleRoot: merkleHex, simhash256: simhashHex, pathSimhash256: nextManifest.pathSimhash256,
            fileCount: nextFiles.size, dirCount: merkleBuilt.dirs.size, landmarks,
            landmarkSection: formatWorkspaceLandmarkSection(landmarks, maxLandmarkBytes),
            mode: "warm_incremental", seededFromWorkspaceId: null, seedMatchKind: null,
            seedHammingDistance: null, recomputedSubtrees: merkleBuilt.recomputedSubtrees,
            reusedSubtrees: merkleBuilt.reusedSubtrees
          })
        }
      }
    }

    // General `.gitignore`-Aware Directory Walk (Cold / Worktree-Seeded / Small Warm)
    const gitStageMap = gitLayout ? readGitStageMap(canonicalCwd, timeoutMs) : null
    const gitDirtySet =
      gitLayout && gitStageMap ? readGitDirtyTrackedSet(canonicalCwd, timeoutMs) : null

    const dirMtimes = new Map<string, bigint>()
    const rawDiscoveredFiles: Array<{
      readonly relPath: string
      readonly fullPath: string
      readonly cleanGitOid: string | null
    }> = []

    const walkDirEffect = (
      absDir: string,
      relDir: string,
      frames: Array<ReadonlyArray<CompiledIgnoreRule>>
    ): Effect.Effect<void, WorkspaceIndexError> =>
      Effect.gen(function*() {
        if (performance.now() > deadlinePerfMs) {
          return yield* Effect.fail(
            new WorkspaceIndexError({ message: `Workspace index scan exceeded ${timeoutMs}ms deadline.` })
          )
        }
        const dirStat = yield* fileSys.stat(absDir).pipe(Effect.mapError(toIndexError))
        dirMtimes.set(relDir, statMtimeNs(dirStat))

        let pushedLocalIgnore = false
        try {
          const entries = yield* readDirEntriesEffect(fileSys, pathSvc, absDir)
          for (let i = 0; i < entries.length; i += 1) {
            const ent = entries[i]!
            if (ent.name === ".gitignore" && ent.type === "File") {
              const giOpt = yield* fileSys
                .readFileString(pathSvc.join(absDir, ".gitignore"))
                .pipe(
                  Effect.tapError((err) =>
                    Effect.sync(() => recordNonFatalError("workspaceIndex", err))
                  ),
                  Effect.option
                )
              if (Option.isSome(giOpt)) {
                const rules = parseGitignoreContent(giOpt.value, relDir)
                if (rules.length > 0) {
                  frames.push(rules)
                  pushedLocalIgnore = true
                }
              }
              break
            }
          }
          for (const ent of entries) {
            if (ent.type === "SymbolicLink") continue
            const name = ent.name
            const childRel = relDir === "" ? name : `${relDir}/${name}`
            const childAbs = pathSvc.join(absDir, name)
            if (ent.type === "Directory") {
              if (STANDARD_IGNORED_INDEX_DIRS.has(name)) continue
              if (isIgnoredByRules(childRel, name, true, frames)) continue
              yield* walkDirEffect(childAbs, childRel, frames)
            } else if (ent.type === "File") {
              const stageOid = gitStageMap?.get(childRel) ?? null
              if (stageOid === null && isIgnoredByRules(childRel, name, false, frames)) continue
              const isDirty = gitDirtySet ? gitDirtySet.modifiedOrDeleted.has(childRel) : true
              rawDiscoveredFiles.push({
                relPath: childRel,
                fullPath: childAbs,
                cleanGitOid: stageOid !== null && !isDirty ? stageOid : null
              })
            }
          }
        } finally {
          if (pushedLocalIgnore) frames.pop()
        }
      })

    yield* walkDirEffect(canonicalCwd, "", [...rootIgnoreRules])

    const nextFiles = new Map<string, IndexedFileRecord>()
    for (const item of rawDiscoveredFiles) {
      if (item.cleanGitOid !== null) {
        const prevRec = prevSnapshot?.files.get(item.relPath)
        const fileHash = computeFileMerkleDigest(item.relPath, item.cleanGitOid)
        let size = prevRec?.size ?? 0
        let mtimeNs = prevRec?.mtimeNs ?? 0n
        if (prevRec === undefined && rawDiscoveredFiles.length <= GIT_FAST_DIFF_FILE_THRESHOLD) {
          const stOpt = yield* fileSys.stat(item.fullPath).pipe(Effect.option)
          if (Option.isSome(stOpt)) {
            size = Number(stOpt.value.size)
            mtimeNs = statMtimeNs(stOpt.value)
          }
        }
        nextFiles.set(item.relPath, { relPath: item.relPath, size, mtimeNs, fileHash, untracked: false })
        continue
      }

      const st = yield* fileSys.stat(item.fullPath).pipe(Effect.mapError(toIndexError))
      const size = Number(st.size)
      const mtimeNs = statMtimeNs(st)
      const prevRec = prevSnapshot?.files.get(item.relPath)
      let fileHash: Buffer
      if (prevRec && prevRec.mtimeNs === mtimeNs && prevRec.size === size && prevRec.mtimeNs > 0n) {
        fileHash = prevRec.fileHash
      } else {
        const { sha1Hex } = yield* computeGitBlobSha1HexEffect(item.fullPath).pipe(
          Effect.mapError(toIndexError)
        )
        fileHash = computeFileMerkleDigest(item.relPath, sha1Hex)
      }
      const untracked = gitStageMap === null ? true : !gitStageMap.has(item.relPath)
      nextFiles.set(item.relPath, { relPath: item.relPath, size, mtimeNs, fileHash, untracked })
    }

    const currentPathSimhash256 = computePathSimHash256(nextFiles.keys())
    let baseSnapshot: PersistedMerkleSnapshot | null = prevSnapshot
    let mode: WorkspaceIndexMode = prevSnapshot ? "warm_incremental" : "cold"
    let seededFromWorkspaceId: string | null = null
    let seedMatchKind: "git_common_dir" | "simhash256" | null = null
    let seedCandidateSimhashHex: string | null = null

    if (!baseSnapshot) {
      const seed = yield* findSeedWorkspaceCandidateEffect({
        indexRoot,
        currentWorkspaceId: workspaceId,
        gitCommonDir: gitLayout?.gitCommonDir ?? null,
        currentPathSimhash256,
        maxSimHashDistance
      })
      if (seed) {
        baseSnapshot = seed.snapshot
        mode = "seeded_worktree"
        seededFromWorkspaceId = seed.manifest.workspaceId
        seedMatchKind = seed.matchKind
        seedCandidateSimhashHex = seed.manifest.simhash256
      }
    }

    let dirtyDirs: Set<string> | undefined
    if (baseSnapshot) {
      dirtyDirs = new Set<string>()
      for (const [relPath, rec] of nextFiles.entries()) {
        const prev = baseSnapshot.files.get(relPath)
        if (!prev || !prev.fileHash.equals(rec.fileHash)) {
          markAncestorsDirty(parentRelDirOf(relPath), dirtyDirs)
        }
      }
      for (const prevPath of baseSnapshot.files.keys()) {
        if (!nextFiles.has(prevPath)) markAncestorsDirty(parentRelDirOf(prevPath), dirtyDirs)
      }
      for (const relDir of dirMtimes.keys()) {
        if (!baseSnapshot.dirs.has(relDir)) markAncestorsDirty(relDir, dirtyDirs)
      }
      for (const prevDir of baseSnapshot.dirs.keys()) {
        if (!dirMtimes.has(prevDir)) markAncestorsDirty(parentRelDirOf(prevDir), dirtyDirs)
      }
    }

    if (prevSnapshot && prevManifest && dirtyDirs && dirtyDirs.size === 0) {
      return yield* makeWarmNoop(
        prevSnapshot,
        currentPathSimhash256,
        nextFiles.size,
        nextFiles.keys(),
        false
      )
    }

    const merkleBuilt = buildMerkleDirectories({
      dirMtimes,
      files: nextFiles,
      ...(baseSnapshot && dirtyDirs ? { reuseDirs: baseSnapshot.dirs, dirtyDirs } : {})
    })
    const simhashBuf = computeSimHash256FromDigests([...nextFiles.values()].map((f) => f.fileHash))
    const simhashHex = simhashBuf.toString("hex")
    const merkleHex = merkleBuilt.merkleRoot.toString("hex")
    const seedHammingDistance =
      mode === "seeded_worktree" && seedCandidateSimhashHex !== null
        ? hammingDistance256(seedCandidateSimhashHex, simhashHex)
        : null
    const landmarks =
      (yield* loadCachedLandmarksIfFreshEffect(wsIndexDir, merkleHex)) ??
      rankWorkspaceLandmarks(nextFiles.keys(), maxLandmarks)
    const landmarkSection = formatWorkspaceLandmarkSection(landmarks, maxLandmarkBytes, nextFiles.size)
    const nextSnapshot: PersistedMerkleSnapshot = {
      merkleRoot: merkleBuilt.merkleRoot, simhash256: simhashBuf, dirs: merkleBuilt.dirs, files: nextFiles
    }
    const nextManifest: WorkspaceIndexManifest = {
      version: WORKSPACE_INDEX_SCHEMA_VERSION, workspaceId, workspaceRoot: canonicalCwd,
      gitCommonDir: gitLayout?.gitCommonDir ?? null, merkleRoot: merkleHex, simhash256: simhashHex,
      pathSimhash256: currentPathSimhash256, fileCount: nextFiles.size, dirCount: merkleBuilt.dirs.size,
      gitIndexMtimeNs, gitIndexSize, seededFromWorkspaceId, updatedAtMs: Date.now()
    }
    yield* persistWorkspaceIndexArtifactsEffect({
      wsIndexDir, manifest: nextManifest, snapshot: nextSnapshot, landmarks
    }).pipe(Effect.mapError(toIndexError))
    return makeIndexResult(resultBase, {
      merkleRoot: merkleHex, simhash256: simhashHex, pathSimhash256: currentPathSimhash256,
      fileCount: nextFiles.size, dirCount: merkleBuilt.dirs.size, landmarks, landmarkSection,
      mode, seededFromWorkspaceId, seedMatchKind, seedHammingDistance,
      recomputedSubtrees: merkleBuilt.recomputedSubtrees, reusedSubtrees: merkleBuilt.reusedSubtrees
    })
  })

export const indexWorkspaceAsync = (
  cwd: string,
  options?: IndexWorkspaceOptions
): Promise<WorkspaceIndexResult> =>
  Effect.runPromise(indexWorkspaceEffect(cwd, options).pipe(Effect.provide(NodePersistenceLayer)))

export const indexWorkspace = (
  cwd: string,
  options?: IndexWorkspaceOptions
): WorkspaceIndexResult =>
  Effect.runSync(indexWorkspaceEffect(cwd, options).pipe(Effect.provide(SyncCompatPersistenceLayer)))

export const captureCacheStableWorkspaceLandmarksEffect = (
  cwd: string,
  options?: IndexWorkspaceOptions
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  !cwd
    ? Effect.succeed("")
    : indexWorkspaceEffect(cwd, options).pipe(
        Effect.map((r) => r.landmarkSection),
        Effect.orElseSucceed(() => "")
      )

/**
 * Bounded, fault-tolerant session-start structural landmark helper: never throws or blocks
 * session startup if `cwd` is unindexable or exceeds `timeoutMs`.
 */
export const captureCacheStableWorkspaceLandmarks = (
  cwd: string,
  options?: IndexWorkspaceOptions
): string => {
  if (!cwd) return ""
  try {
    return indexWorkspace(cwd, options).landmarkSection
  } catch {
    return ""
  }
}
