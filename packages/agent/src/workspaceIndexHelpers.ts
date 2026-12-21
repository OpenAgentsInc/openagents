// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import crypto from "node:crypto"
import path from "node:path"

export const MAX_WORKSPACE_LANDMARKS = 100
export const MAX_WORKSPACE_LANDMARK_SECTION_BYTES = 1_500
export const MIN_WORKSPACE_FILES_FOR_LANDMARK_SECTION = 12
const MERKLE_BIN_MAGIC = Buffer.from("OAMK\x01\x00\x00\x00", "binary")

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

export interface IndexedFileRecord {
  readonly relPath: string
  readonly size: number
  readonly mtimeNs: bigint
  readonly fileHash: Buffer
  readonly untracked: boolean
}

export interface IndexedDirRecord {
  readonly relDir: string
  readonly mtimeNs: bigint
  readonly subtreeHash: Buffer
}

export interface PersistedMerkleSnapshot {
  readonly merkleRoot: Buffer
  readonly simhash256: Buffer
  readonly dirs: Map<string, IndexedDirRecord>
  readonly files: Map<string, IndexedFileRecord>
}

export interface CompiledIgnoreRule {
  readonly baseDir: string
  readonly negated: boolean
  readonly dirOnly: boolean
  readonly regex: RegExp
  readonly basenameOnly: string | null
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

export const computeWorkspaceIndexId = (canonicalCwd: string): string => {
  const base = path
    .basename(canonicalCwd)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  const digest = crypto.createHash("sha256").update(canonicalCwd).digest("hex").slice(0, 16)
  return base.length > 0 ? `${base}-${digest}` : `ws-${digest}`
}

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

export const computePathSimHash256 = (relPaths: Iterable<string>): string => {
  const digests: Array<Buffer> = []
  for (const relPath of relPaths) {
    digests.push(crypto.createHash("sha256").update(`oapath:v1:${relPath}`).digest())
  }
  return computeSimHash256FromDigests(digests).toString("hex")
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
    rules.push({ baseDir, negated, dirOnly, regex, basenameOnly })
  }
  return rules
}

export const isIgnoredByRules = (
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

export const computeFileMerkleDigest = (relPath: string, blobSha1Hex: string): Buffer =>
  crypto.createHash("sha256").update(`oafile:v1:${relPath}\0${blobSha1Hex}`).digest()

export const computeDirectorySubtreeDigest = (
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

export const serializeMerkleBin = (snapshot: PersistedMerkleSnapshot): Buffer => {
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

export const parseMerkleBin = (buf: Buffer): PersistedMerkleSnapshot | null => {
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
    relPath === "protocols/proto/registry.json" ||
    relPath === "proto/registry.json" ||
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

export const cmpStr = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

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
    if (
      hasEntrypoints &&
      lm.category === "manifest" &&
      lm.path.indexOf("/") !== lm.path.lastIndexOf("/")
    ) {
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
