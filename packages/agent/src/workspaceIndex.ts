// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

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
  ".git",
  "node_modules",
  "target",
  "dist",
  ".build",
  "DerivedData",
  ".next",
  ".turbo",
  "coverage",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
  ".parcel-cache",
  ".svelte-kit",
  ".nuxt",
  ".output",
  "Pods"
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

const safeCanonicalPath = (rawPath: string): string | null => {
  const trimmed = rawPath.trim()
  if (!trimmed) return null
  try {
    return fs.realpathSync(trimmed)
  } catch {
    return null
  }
}

/**
 * Enforces strict CWD boundary confinement: refuses filesystem root (`/`), parent system trees
 * (`/Users`, `/home`, `/var`, `/Volumes`, `/System`), bare `$HOME`, and macOS TCC protected folders.
 */
export const validateWorkspaceIndexRoot = (cwd: string): string => {
  const canonical = safeCanonicalPath(cwd)
  if (!canonical) {
    throw new Error(`Workspace directory does not exist: ${cwd}`)
  }
  const st = fs.statSync(canonical)
  if (!st.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${canonical}`)
  }

  const normalized = canonical.replace(/\/+$/, "") || "/"
  const forbiddenExact = new Set([
    "/",
    "/Users",
    "/home",
    "/var",
    "/private",
    "/private/var",
    "/Volumes",
    "/System",
    "/Library"
  ])
  if (forbiddenExact.has(normalized)) {
    throw new Error(`Refusing broad filesystem scan outside project workspace: ${canonical}`)
  }

  const homeCanonical = safeCanonicalPath(os.homedir())?.replace(/\/+$/, "") ?? ""
  if (homeCanonical.length > 0) {
    if (normalized === homeCanonical) {
      throw new Error(`Refusing to index bare home directory: ${canonical}`)
    }
    const tccFolders = [
      "Library",
      "Desktop",
      "Documents",
      "Downloads",
      "Pictures",
      "Photos",
      "Movies",
      "Music"
    ]
    for (const folder of tccFolders) {
      const tccRoot = `${homeCanonical}/${folder}`
      if (normalized === tccRoot || normalized.startsWith(`${tccRoot}/`)) {
        throw new Error(`Refusing to index protected TCC directory: ${canonical}`)
      }
    }
  }

  return canonical
}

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

export const resolveGitWorkspaceLayout = (canonicalCwd: string): GitWorkspaceLayout | null => {
  const dotGitPath = path.join(canonicalCwd, ".git")
  try {
    const st = fs.lstatSync(dotGitPath)
    if (st.isDirectory()) {
      const realGit = safeCanonicalPath(dotGitPath) ?? dotGitPath
      return {
        gitDir: realGit,
        gitCommonDir: realGit,
        indexPath: path.join(realGit, "index")
      }
    }
    if (st.isFile()) {
      const raw = fs.readFileSync(dotGitPath, "utf8").trim()
      if (!raw.startsWith("gitdir:")) return null
      const target = raw.slice("gitdir:".length).trim()
      const resolvedGitDir = path.resolve(canonicalCwd, target)
      const realGitDir = safeCanonicalPath(resolvedGitDir) ?? resolvedGitDir
      let commonDir = realGitDir
      const commonFile = path.join(realGitDir, "commondir")
      if (fs.existsSync(commonFile)) {
        const relCommon = fs.readFileSync(commonFile, "utf8").trim()
        if (relCommon.length > 0) {
          const candCommon = path.resolve(realGitDir, relCommon)
          commonDir = safeCanonicalPath(candCommon) ?? candCommon
        }
      }
      return {
        gitDir: realGitDir,
        gitCommonDir: commonDir,
        indexPath: path.join(realGitDir, "index")
      }
    }
  } catch {
    return null
  }
  return null
}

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

const computeGitBlobSha1HexFromDisk = (fullPath: string): { sha1Hex: string; size: number } => {
  const buf = fs.readFileSync(fullPath)
  const sha1Hex = crypto
    .createHash("sha1")
    .update(`blob ${buf.byteLength}\0`)
    .update(buf)
    .digest("hex")
  return { sha1Hex, size: buf.byteLength }
}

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

const writeFileAtomic0600 = (targetPath: string, content: Buffer | string): void => {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  fs.writeFileSync(tmpPath, content, { mode: 0o600 })
  fs.renameSync(tmpPath, targetPath)
}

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

const findSeedWorkspaceCandidate = (opts: {
  readonly indexRoot: string
  readonly currentWorkspaceId: string
  readonly gitCommonDir: string | null
  readonly currentPathSimhash256: string
  readonly maxSimHashDistance: number
}): {
  readonly manifest: WorkspaceIndexManifest
  readonly snapshot: PersistedMerkleSnapshot
  readonly matchKind: "git_common_dir" | "simhash256"
  readonly pathHammingDistance: number
} | null => {
  if (!fs.existsSync(opts.indexRoot)) return null
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(opts.indexRoot, { withFileTypes: true })
  } catch {
    return null
  }

  let bestManifest: WorkspaceIndexManifest | null = null
  let bestMatchKind: "git_common_dir" | "simhash256" | null = null
  let bestDist = 257

  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name === opts.currentWorkspaceId) continue
    const manifestPath = path.join(opts.indexRoot, ent.name, "manifest.json")
    try {
      if (!fs.existsSync(manifestPath)) continue
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as WorkspaceIndexManifest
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
  const binPath = path.join(opts.indexRoot, bestManifest.workspaceId, "merkle.bin")
  try {
    const snap = parseMerkleBin(fs.readFileSync(binPath))
    if (!snap) return null
    return {
      manifest: bestManifest,
      snapshot: snap,
      matchKind: bestMatchKind,
      pathHammingDistance: bestDist
    }
  } catch {
    return null
  }
}

const persistWorkspaceIndexArtifacts = (opts: {
  readonly wsIndexDir: string
  readonly manifest: WorkspaceIndexManifest
  readonly snapshot: PersistedMerkleSnapshot
  readonly landmarks: ReadonlyArray<WorkspaceLandmark>
}): void => {
  writeFileAtomic0600(path.join(opts.wsIndexDir, "merkle.bin"), serializeMerkleBin(opts.snapshot))
  writeFileAtomic0600(
    path.join(opts.wsIndexDir, "important_paths.json"),
    JSON.stringify(
      {
        merkleRoot: opts.manifest.merkleRoot,
        landmarks: opts.landmarks
      },
      null,
      2
    )
  )
  writeFileAtomic0600(
    path.join(opts.wsIndexDir, "manifest.json"),
    JSON.stringify(opts.manifest, null, 2)
  )
}

const loadCachedLandmarksIfFresh = (
  wsIndexDir: string,
  merkleRootHex: string
): ReadonlyArray<WorkspaceLandmark> | null => {
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(wsIndexDir, "important_paths.json"), "utf8")
    ) as { merkleRoot?: string; landmarks?: ReadonlyArray<WorkspaceLandmark> }
    if (raw.merkleRoot === merkleRootHex && Array.isArray(raw.landmarks)) {
      return raw.landmarks
    }
  } catch (err) { recordNonFatalError("workspaceIndex", err) }
  return null
}

/**
 * Indexes `cwd` into `~/.openagents/index/<workspaceId>/` with `.gitignore` filtering,
 * directory & file Merkle subtree hashes, a 256-bit Workspace SimHash, git worktree / SimHash
 * subtree seeding, and deterministic top-100 structural landmarks.
 */
const recentMerkleSnapCache = new Map<
  string,
  { readonly mtimeNs: bigint; readonly size: number; readonly snap: PersistedMerkleSnapshot }
>()

const loadCachedMerkleSnapshot = (binPath: string): PersistedMerkleSnapshot | null => {
  const st = fs.statSync(binPath, { bigint: true })
  const size = Number(st.size)
  const hit = recentMerkleSnapCache.get(binPath)
  if (hit && hit.mtimeNs === st.mtimeNs && hit.size === size) {
    return hit.snap
  }
  const snap = parseMerkleBin(fs.readFileSync(binPath))
  if (snap) {
    if (recentMerkleSnapCache.size >= 4) {
      const oldest = recentMerkleSnapCache.keys().next().value
      if (oldest !== undefined) recentMerkleSnapCache.delete(oldest)
    }
    recentMerkleSnapCache.set(binPath, { mtimeNs: st.mtimeNs, size, snap })
  }
  return snap
}

export const indexWorkspace = (
  cwd: string,
  options?: IndexWorkspaceOptions
): WorkspaceIndexResult => {
  const t0 = performance.now()
  const canonicalCwd = validateWorkspaceIndexRoot(cwd)
  const timeoutMs = Math.max(250, options?.timeoutMs ?? DEFAULT_WORKSPACE_INDEX_TIMEOUT_MS)
  const deadlinePerfMs = t0 + timeoutMs
  const maxLandmarks = options?.maxLandmarks ?? MAX_WORKSPACE_LANDMARKS
  const maxLandmarkBytes = options?.maxLandmarkSectionBytes ?? MAX_WORKSPACE_LANDMARK_SECTION_BYTES
  const maxSimHashDistance = options?.maxSimHashDistance ?? MAX_SIMHASH_SEED_HAMMING_DISTANCE

  const indexRoot = resolveOpenAgentsIndexRoot(options?.indexRootDir)
  const workspaceId = computeWorkspaceIndexId(canonicalCwd)
  const wsIndexDir = path.join(indexRoot, workspaceId)
  const gitLayout = resolveGitWorkspaceLayout(canonicalCwd)

  let gitIndexMtimeNs: string | null = null
  let gitIndexSize: number | null = null
  if (gitLayout) {
    try {
      const idxSt = fs.statSync(gitLayout.indexPath, { bigint: true })
      gitIndexMtimeNs = idxSt.mtimeNs.toString()
      gitIndexSize = Number(idxSt.size)
    } catch (err) { recordNonFatalError("workspaceIndex", err) }
  }

  // Check if a valid persisted index already exists for this exact workspaceId
  let prevManifest: WorkspaceIndexManifest | null = null
  let prevSnapshot: PersistedMerkleSnapshot | null = null
  try {
    const mfPath = path.join(wsIndexDir, "manifest.json")
    const binPath = path.join(wsIndexDir, "merkle.bin")
    if (fs.existsSync(mfPath) && fs.existsSync(binPath)) {
      const mf = JSON.parse(fs.readFileSync(mfPath, "utf8")) as WorkspaceIndexManifest
      if (mf.version === WORKSPACE_INDEX_SCHEMA_VERSION && mf.workspaceRoot === canonicalCwd) {
        const snap = loadCachedMerkleSnapshot(binPath)
        if (snap) {
          prevManifest = mf
          prevSnapshot = snap
        }
      }
    }
  } catch {
    prevManifest = null
    prevSnapshot = null
  }

  const rootIgnoreRules: Array<ReadonlyArray<CompiledIgnoreRule>> = []
  if (gitLayout) {
    const infoExclude = path.join(gitLayout.gitCommonDir, "info", "exclude")
    try {
      if (fs.existsSync(infoExclude)) {
        const parsed = parseGitignoreContent(fs.readFileSync(infoExclude, "utf8"), "")
        if (parsed.length > 0) rootIgnoreRules.push(parsed)
      }
    } catch (err) { recordNonFatalError("workspaceIndex", err) }
  }

  // ==========================================================================
  // Fast Warm Path for Large Git Repositories (`> 4,000` files)
  // ==========================================================================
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
        const fullDir = relDir === "" ? canonicalCwd : path.join(canonicalCwd, relDir)
        try {
          const st = fs.statSync(fullDir, { bigint: true })
          if (st.mtimeNs !== dirRec.mtimeNs) {
            anyDirMtimeChanged = true
            break
          }
        } catch {
          anyDirMtimeChanged = true
          break
        }
      }

      let anyUntrackedChanged = false
      if (!anyDirMtimeChanged) {
        for (const fileRec of prevSnapshot.files.values()) {
          if (!fileRec.untracked) continue
          try {
            const st = fs.statSync(path.join(canonicalCwd, fileRec.relPath), { bigint: true })
            if (st.mtimeNs !== fileRec.mtimeNs || Number(st.size) !== fileRec.size) {
              anyUntrackedChanged = true
              break
            }
          } catch {
            anyUntrackedChanged = true
            break
          }
        }
      }

      if (!anyDirMtimeChanged && !anyUntrackedChanged && dirtyTracked.modifiedOrDeleted.size === 0) {
        const merkleHex = prevSnapshot.merkleRoot.toString("hex")
        const landmarks =
          loadCachedLandmarksIfFresh(wsIndexDir, merkleHex) ??
          rankWorkspaceLandmarks(prevSnapshot.files.keys(), maxLandmarks)
        const landmarkSection = formatWorkspaceLandmarkSection(
          landmarks,
          maxLandmarkBytes,
          prevSnapshot.files.size
        )
        const elapsedMs = Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
        return {
          workspaceId,
          workspaceRoot: canonicalCwd,
          indexDir: wsIndexDir,
          gitCommonDir: gitLayout.gitCommonDir,
          merkleRoot: merkleHex,
          simhash256: prevSnapshot.simhash256.toString("hex"),
          pathSimhash256: prevManifest.pathSimhash256,
          fileCount: prevSnapshot.files.size,
          dirCount: prevSnapshot.dirs.size,
          landmarks,
          landmarkSection,
          mode: "warm_noop",
          seededFromWorkspaceId: null,
          seedMatchKind: null,
          seedHammingDistance: null,
          recomputedSubtrees: 0,
          reusedSubtrees: prevSnapshot.dirs.size,
          elapsedMs
        }
      }

      // If only in-place tracked/untracked files changed (no directory additions/removals):
      if (!anyDirMtimeChanged) {
        const nextFiles = new Map(prevSnapshot.files)
        const dirtyDirs = new Set<string>()

        for (const relPath of dirtyTracked.modifiedOrDeleted) {
          const full = path.join(canonicalCwd, relPath)
          if (dirtyTracked.deleted.has(relPath) || !fs.existsSync(full)) {
            if (nextFiles.delete(relPath)) {
              markAncestorsDirty(parentRelDirOf(relPath), dirtyDirs)
            }
          } else {
            const st = fs.statSync(full, { bigint: true })
            const prev = nextFiles.get(relPath)
            if (
              prev &&
              prev.mtimeNs > 0n &&
              prev.mtimeNs === st.mtimeNs &&
              prev.size === Number(st.size)
            ) {
              continue
            }
            const { sha1Hex, size } = computeGitBlobSha1HexFromDisk(full)
            const fileHash = computeFileMerkleDigest(relPath, sha1Hex)
            nextFiles.set(relPath, {
              relPath,
              size,
              mtimeNs: st.mtimeNs,
              fileHash,
              untracked: false
            })
            if (!prev || !prev.fileHash.equals(fileHash)) {
              markAncestorsDirty(parentRelDirOf(relPath), dirtyDirs)
            }
          }
        }

        for (const fileRec of prevSnapshot.files.values()) {
          if (!fileRec.untracked) continue
          const full = path.join(canonicalCwd, fileRec.relPath)
          if (!fs.existsSync(full)) {
            nextFiles.delete(fileRec.relPath)
            markAncestorsDirty(parentRelDirOf(fileRec.relPath), dirtyDirs)
            continue
          }
          const st = fs.statSync(full, { bigint: true })
          if (st.mtimeNs !== fileRec.mtimeNs || Number(st.size) !== fileRec.size) {
            const { sha1Hex, size } = computeGitBlobSha1HexFromDisk(full)
            const fileHash = computeFileMerkleDigest(fileRec.relPath, sha1Hex)
            nextFiles.set(fileRec.relPath, {
              relPath: fileRec.relPath,
              size,
              mtimeNs: st.mtimeNs,
              fileHash,
              untracked: true
            })
            if (!fileRec.fileHash.equals(fileHash)) {
              markAncestorsDirty(parentRelDirOf(fileRec.relPath), dirtyDirs)
            }
          }
        }

        if (dirtyDirs.size === 0) {
          const merkleHex = prevSnapshot.merkleRoot.toString("hex")
          const landmarks =
            loadCachedLandmarksIfFresh(wsIndexDir, merkleHex) ??
            rankWorkspaceLandmarks(nextFiles.keys(), maxLandmarks)
          return {
            workspaceId,
            workspaceRoot: canonicalCwd,
            indexDir: wsIndexDir,
            gitCommonDir: gitLayout.gitCommonDir,
            merkleRoot: merkleHex,
            simhash256: prevSnapshot.simhash256.toString("hex"),
            pathSimhash256: prevManifest.pathSimhash256,
            fileCount: nextFiles.size,
            dirCount: prevSnapshot.dirs.size,
            landmarks,
            landmarkSection: formatWorkspaceLandmarkSection(
              landmarks,
              maxLandmarkBytes,
              nextFiles.size
            ),
            mode: "warm_noop",
            seededFromWorkspaceId: null,
            seedMatchKind: null,
            seedHammingDistance: null,
            recomputedSubtrees: 0,
            reusedSubtrees: prevSnapshot.dirs.size,
            elapsedMs: Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
          }
        }

        const dirMtimes = new Map<string, bigint>()
        for (const [k, v] of prevSnapshot.dirs.entries()) dirMtimes.set(k, v.mtimeNs)
        const merkleBuilt = buildMerkleDirectories({
          dirMtimes,
          files: nextFiles,
          reuseDirs: prevSnapshot.dirs,
          dirtyDirs
        })
        const simhashBuf = computeSimHash256FromDigests(
          [...nextFiles.values()].map((f) => f.fileHash)
        )
        const merkleHex = merkleBuilt.merkleRoot.toString("hex")
        const simhashHex = simhashBuf.toString("hex")
        const landmarks = rankWorkspaceLandmarks(nextFiles.keys(), maxLandmarks)
        const nextSnap: PersistedMerkleSnapshot = {
          merkleRoot: merkleBuilt.merkleRoot,
          simhash256: simhashBuf,
          dirs: merkleBuilt.dirs,
          files: nextFiles
        }
        const nextManifest: WorkspaceIndexManifest = {
          ...prevManifest,
          merkleRoot: merkleHex,
          simhash256: simhashHex,
          fileCount: nextFiles.size,
          dirCount: merkleBuilt.dirs.size,
          updatedAtMs: Date.now()
        }
        persistWorkspaceIndexArtifacts({
          wsIndexDir,
          manifest: nextManifest,
          snapshot: nextSnap,
          landmarks
        })
        return {
          workspaceId,
          workspaceRoot: canonicalCwd,
          indexDir: wsIndexDir,
          gitCommonDir: gitLayout.gitCommonDir,
          merkleRoot: merkleHex,
          simhash256: simhashHex,
          pathSimhash256: nextManifest.pathSimhash256,
          fileCount: nextFiles.size,
          dirCount: merkleBuilt.dirs.size,
          landmarks,
          landmarkSection: formatWorkspaceLandmarkSection(landmarks, maxLandmarkBytes),
          mode: "warm_incremental",
          seededFromWorkspaceId: null,
          seedMatchKind: null,
          seedHammingDistance: null,
          recomputedSubtrees: merkleBuilt.recomputedSubtrees,
          reusedSubtrees: merkleBuilt.reusedSubtrees,
          elapsedMs: Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
        }
      }
    }
  }

  // ==========================================================================
  // General `.gitignore`-Aware Directory Walk (Cold / Worktree-Seeded / Small Warm)
  // ==========================================================================
  const gitStageMap = gitLayout ? readGitStageMap(canonicalCwd, timeoutMs) : null
  const gitDirtySet =
    gitLayout && gitStageMap ? readGitDirtyTrackedSet(canonicalCwd, timeoutMs) : null

  const dirMtimes = new Map<string, bigint>()
  const rawDiscoveredFiles: Array<{
    readonly relPath: string
    readonly fullPath: string
    readonly cleanGitOid: string | null
  }> = []

  const walkDir = (absDir: string, relDir: string, frames: Array<ReadonlyArray<CompiledIgnoreRule>>): void => {
    if (performance.now() > deadlinePerfMs) {
      throw new Error(`Workspace index scan exceeded ${timeoutMs}ms deadline.`)
    }
    const dirStat = fs.statSync(absDir, { bigint: true })
    dirMtimes.set(relDir, dirStat.mtimeNs)

    let pushedLocalIgnore = false
    try {
      const entries = fs.readdirSync(absDir, { withFileTypes: true })
      for (let i = 0; i < entries.length; i += 1) {
        const ent = entries[i]!
        if (ent.name === ".gitignore" && ent.isFile() && !ent.isSymbolicLink()) {
          try {
            const rules = parseGitignoreContent(
              fs.readFileSync(path.join(absDir, ".gitignore"), "utf8"),
              relDir
            )
            if (rules.length > 0) {
              frames.push(rules)
              pushedLocalIgnore = true
            }
          } catch (err) { recordNonFatalError("workspaceIndex", err) }
          break
        }
      }
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue
        const name = ent.name
        const childRel = relDir === "" ? name : `${relDir}/${name}`
        const childAbs = path.join(absDir, name)

        if (ent.isDirectory()) {
          if (STANDARD_IGNORED_INDEX_DIRS.has(name)) continue
          if (isIgnoredByRules(childRel, name, true, frames)) continue
          walkDir(childAbs, childRel, frames)
        } else if (ent.isFile()) {
          const stageOid = gitStageMap?.get(childRel) ?? null
          // Just like Git, tracked files remain indexed even if a later rule matches, whereas untracked files respect .gitignore
          if (stageOid === null && isIgnoredByRules(childRel, name, false, frames)) {
            continue
          }
          const isDirty = gitDirtySet ? gitDirtySet.modifiedOrDeleted.has(childRel) : true
          rawDiscoveredFiles.push({
            relPath: childRel,
            fullPath: childAbs,
            cleanGitOid: stageOid !== null && !isDirty ? stageOid : null
          })
        }
      }
    } finally {
      if (pushedLocalIgnore) {
        frames.pop()
      }
    }
  }

  walkDir(canonicalCwd, "", [...rootIgnoreRules])

  const nextFiles = new Map<string, IndexedFileRecord>()

  for (const item of rawDiscoveredFiles) {
    if (item.cleanGitOid !== null) {
      // Clean git-tracked file: exact content hash already known from `.git/index` in O(1) without reading file bytes!
      const prevRec = prevSnapshot?.files.get(item.relPath)
      const fileHash = computeFileMerkleDigest(item.relPath, item.cleanGitOid)
      let size = prevRec?.size ?? 0
      let mtimeNs = prevRec?.mtimeNs ?? 0n
      if (prevRec === undefined && rawDiscoveredFiles.length <= GIT_FAST_DIFF_FILE_THRESHOLD) {
        try {
          const st = fs.statSync(item.fullPath, { bigint: true })
          size = Number(st.size)
          mtimeNs = st.mtimeNs
        } catch {
          size = 0
        }
      }
      nextFiles.set(item.relPath, {
        relPath: item.relPath,
        size,
        mtimeNs,
        fileHash,
        untracked: false
      })
      continue
    }

    const st = fs.statSync(item.fullPath, { bigint: true })
    const size = Number(st.size)
    const mtimeNs = st.mtimeNs
    const prevRec = prevSnapshot?.files.get(item.relPath)
    let fileHash: Buffer
    if (prevRec && prevRec.mtimeNs === mtimeNs && prevRec.size === size && prevRec.mtimeNs > 0n) {
      fileHash = prevRec.fileHash
    } else {
      const { sha1Hex } = computeGitBlobSha1HexFromDisk(item.fullPath)
      fileHash = computeFileMerkleDigest(item.relPath, sha1Hex)
    }
    const untracked = gitStageMap === null ? true : !gitStageMap.has(item.relPath)
    nextFiles.set(item.relPath, {
      relPath: item.relPath,
      size,
      mtimeNs,
      fileHash,
      untracked
    })
  }

  const currentPathSimhash256 = computePathSimHash256(nextFiles.keys())

  // Determine whether we are reconciling incrementally against `prevSnapshot` OR a matching seed workspace!
  let baseSnapshot: PersistedMerkleSnapshot | null = prevSnapshot
  let mode: WorkspaceIndexMode = prevSnapshot ? "warm_incremental" : "cold"
  let seededFromWorkspaceId: string | null = null
  let seedMatchKind: "git_common_dir" | "simhash256" | null = null
  let seedCandidateSimhashHex: string | null = null

  if (!baseSnapshot) {
    const seed = findSeedWorkspaceCandidate({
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
      if (!nextFiles.has(prevPath)) {
        markAncestorsDirty(parentRelDirOf(prevPath), dirtyDirs)
      }
    }
    for (const relDir of dirMtimes.keys()) {
      if (!baseSnapshot.dirs.has(relDir)) {
        markAncestorsDirty(relDir, dirtyDirs)
      }
    }
    for (const prevDir of baseSnapshot.dirs.keys()) {
      if (!dirMtimes.has(prevDir)) {
        markAncestorsDirty(parentRelDirOf(prevDir), dirtyDirs)
      }
    }
  }

  // Fast warm no-op when zero files or directories changed vs `prevSnapshot`
  if (prevSnapshot && prevManifest && dirtyDirs && dirtyDirs.size === 0) {
    const merkleHex = prevSnapshot.merkleRoot.toString("hex")
    const landmarks =
      loadCachedLandmarksIfFresh(wsIndexDir, merkleHex) ??
      rankWorkspaceLandmarks(nextFiles.keys(), maxLandmarks)
    return {
      workspaceId,
      workspaceRoot: canonicalCwd,
      indexDir: wsIndexDir,
      gitCommonDir: gitLayout?.gitCommonDir ?? null,
      merkleRoot: merkleHex,
      simhash256: prevSnapshot.simhash256.toString("hex"),
      pathSimhash256: currentPathSimhash256,
      fileCount: nextFiles.size,
      dirCount: prevSnapshot.dirs.size,
      landmarks,
      landmarkSection: formatWorkspaceLandmarkSection(landmarks, maxLandmarkBytes),
      mode: "warm_noop",
      seededFromWorkspaceId: null,
      seedMatchKind: null,
      seedHammingDistance: null,
      recomputedSubtrees: 0,
      reusedSubtrees: prevSnapshot.dirs.size,
      elapsedMs: Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
    }
  }

  const merkleBuilt = buildMerkleDirectories({
    dirMtimes,
    files: nextFiles,
    ...(baseSnapshot && dirtyDirs ? { reuseDirs: baseSnapshot.dirs, dirtyDirs } : {})
  })

  const simhashBuf = computeSimHash256FromDigests([...nextFiles.values()].map((f) => f.fileHash))
  const simhashHex = simhashBuf.toString("hex")
  const merkleHex = merkleBuilt.merkleRoot.toString("hex")

  let seedHammingDistance: number | null = null
  if (mode === "seeded_worktree" && seedCandidateSimhashHex !== null) {
    seedHammingDistance = hammingDistance256(seedCandidateSimhashHex, simhashHex)
  }

  const landmarks =
    loadCachedLandmarksIfFresh(wsIndexDir, merkleHex) ??
    rankWorkspaceLandmarks(nextFiles.keys(), maxLandmarks)
  const landmarkSection = formatWorkspaceLandmarkSection(
    landmarks,
    maxLandmarkBytes,
    nextFiles.size
  )

  const nextSnapshot: PersistedMerkleSnapshot = {
    merkleRoot: merkleBuilt.merkleRoot,
    simhash256: simhashBuf,
    dirs: merkleBuilt.dirs,
    files: nextFiles
  }
  const nextManifest: WorkspaceIndexManifest = {
    version: WORKSPACE_INDEX_SCHEMA_VERSION,
    workspaceId,
    workspaceRoot: canonicalCwd,
    gitCommonDir: gitLayout?.gitCommonDir ?? null,
    merkleRoot: merkleHex,
    simhash256: simhashHex,
    pathSimhash256: currentPathSimhash256,
    fileCount: nextFiles.size,
    dirCount: merkleBuilt.dirs.size,
    gitIndexMtimeNs,
    gitIndexSize,
    seededFromWorkspaceId,
    updatedAtMs: Date.now()
  }

  persistWorkspaceIndexArtifacts({
    wsIndexDir,
    manifest: nextManifest,
    snapshot: nextSnapshot,
    landmarks
  })

  return {
    workspaceId,
    workspaceRoot: canonicalCwd,
    indexDir: wsIndexDir,
    gitCommonDir: gitLayout?.gitCommonDir ?? null,
    merkleRoot: merkleHex,
    simhash256: simhashHex,
    pathSimhash256: currentPathSimhash256,
    fileCount: nextFiles.size,
    dirCount: merkleBuilt.dirs.size,
    landmarks,
    landmarkSection,
    mode,
    seededFromWorkspaceId,
    seedMatchKind,
    seedHammingDistance,
    recomputedSubtrees: merkleBuilt.recomputedSubtrees,
    reusedSubtrees: merkleBuilt.reusedSubtrees,
    elapsedMs: Math.max(0, Math.round((performance.now() - t0) * 100) / 100)
  }
}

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
