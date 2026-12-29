// `OARP1` (OpenAgents Repo Pack v1) binary codec + POSIX ustar/PAX tar parser + symbol extractor.
// Wire format (post Zstd decompression via `peon-core.wasm` `pmc_zstd`):
//   [0..8)    Magic: "OARP1\0\0\0"
//   [8..12)   headerLen: uint32 little-endian
//   [12..12+H) UTF-8 JSON header { v: 1, repo, branch, commitSha, shortSha, commitDate, recentCommits, files }
//   [12+H..)  Concatenated UTF-8 file bytes sorted by (extension, path)

export interface Oarp1CommitRecord {
  readonly sha: string
  readonly date: string
  readonly author: string
  readonly subject: string
  readonly files: ReadonlyArray<string>
}

export interface Oarp1FileEntry {
  readonly p: string
  readonly o: number
  readonly n: number
  readonly l: number
  readonly s: ReadonlyArray<string>
}

export interface Oarp1PackHeader {
  readonly v: 1
  readonly repo: string
  readonly branch: string
  readonly commitSha: string
  readonly shortSha: string
  readonly commitDate: string
  readonly recentCommits: ReadonlyArray<Oarp1CommitRecord>
  readonly files: ReadonlyArray<Oarp1FileEntry>
}

export interface DecodedOarp1Pack {
  readonly header: Oarp1PackHeader
  readonly payload: Uint8Array
}

const MAGIC = new Uint8Array([0x4f, 0x41, 0x52, 0x50, 0x31, 0x00, 0x00, 0x00]) // "OARP1\0\0\0"
const utf8Enc = new TextEncoder()
const utf8Dec = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true })

export function extractTopSymbols(relPath: string, content: string): ReadonlyArray<string> {
  const symbols: string[] = []
  const seen = new Set<string>()
  const add = (raw: string | undefined) => {
    const s = raw?.trim()
    if (!s || s.length < 2 || s.length > 64 || seen.has(s) || symbols.length >= 16) return
    seen.add(s)
    symbols.push(s)
  }

  const ext = relPath.slice(relPath.lastIndexOf(".")).toLowerCase()
  const lines = content.split("\n")
  for (let i = 0; i < lines.length && symbols.length < 16; i++) {
    const line = lines[i]!
    if (ext === ".md") {
      const m = /^#{1,2}\s+(.+)$/.exec(line)
      if (m) add(m[1]?.slice(0, 48))
      continue
    }
    if (ext === ".coax") {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*::\s*(?:struct|enum|\()/.exec(line)
      if (m) add(m[1])
      continue
    }
    const tsMatch =
      /^\s*export\s+(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
        line
      )
    if (tsMatch) {
      add(tsMatch[1])
      continue
    }
    const swiftOrRust =
      /^\s*(?:public\s+|pub\s+|final\s+)?(?:class|struct|enum|protocol|actor|trait|fn|func)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
        line
      )
    if (swiftOrRust) {
      add(swiftOrRust[1])
      continue
    }
    const cFn = /^(?:static\s+)?[A-Za-z_][A-Za-z0-9_*\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*\{?$/.exec(
      line
    )
    if (cFn && cFn[1] && !["if", "for", "while", "switch", "return"].includes(cFn[1])) {
      add(cFn[1])
    }
  }
  return symbols
}

export function encodeOarp1Pack(input: {
  readonly repo: string
  readonly branch: string
  readonly commitSha: string
  readonly commitDate: string
  readonly recentCommits?: ReadonlyArray<Oarp1CommitRecord>
  readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>
}): Uint8Array {
  const sorted = [...input.files].sort((a, b) => {
    const ea = a.path.slice(a.path.lastIndexOf("."))
    const eb = b.path.slice(b.path.lastIndexOf("."))
    if (ea !== eb) return ea < eb ? -1 : 1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })

  const encodedChunks: Uint8Array[] = []
  const fileEntries: Oarp1FileEntry[] = []
  let offset = 0
  for (const f of sorted) {
    const bytes = utf8Enc.encode(f.content)
    const lines = f.content.length === 0 ? 0 : f.content.split("\n").length
    fileEntries.push({
      p: f.path,
      o: offset,
      n: bytes.byteLength,
      l: lines,
      s: extractTopSymbols(f.path, f.content)
    })
    encodedChunks.push(bytes)
    offset += bytes.byteLength
  }

  const header: Oarp1PackHeader = {
    v: 1,
    repo: input.repo,
    branch: input.branch,
    commitSha: input.commitSha,
    shortSha: input.commitSha.slice(0, 10),
    commitDate: input.commitDate,
    recentCommits: input.recentCommits ?? [],
    files: fileEntries
  }
  const headerBytes = utf8Enc.encode(JSON.stringify(header))
  const total = 12 + headerBytes.byteLength + offset
  const out = new Uint8Array(total)
  out.set(MAGIC, 0)
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(8, headerBytes.byteLength, true)
  out.set(headerBytes, 12)
  let p = 12 + headerBytes.byteLength
  for (const ch of encodedChunks) {
    out.set(ch, p)
    p += ch.byteLength
  }
  return out
}

export function decodeOarp1Pack(raw: Uint8Array): DecodedOarp1Pack {
  if (raw.byteLength < 12) {
    throw new Error(`Invalid OARP1 pack: too short (${raw.byteLength} B)`)
  }
  for (let i = 0; i < 8; i++) {
    if (raw[i] !== MAGIC[i]) {
      throw new Error("Invalid OARP1 magic bytes")
    }
  }
  const headerLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(8, true)
  if (12 + headerLen > raw.byteLength) {
    throw new Error(`Invalid OARP1 header length: ${headerLen} exceeds pack size ${raw.byteLength}`)
  }
  const headerJson = utf8Dec.decode(raw.subarray(12, 12 + headerLen))
  const header = JSON.parse(headerJson) as Oarp1PackHeader
  if (header.v !== 1 || !Array.isArray(header.files)) {
    throw new Error("Unsupported OARP1 header version or missing files array")
  }
  const payload = raw.subarray(12 + headerLen)
  return { header, payload }
}

const TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs",
  ".swift", ".c", ".h", ".m", ".mm", ".metal",
  ".coax", ".md", ".json", ".yaml", ".yml", ".toml",
  ".sh", ".py", ".sql", ".css", ".html", ".txt",
  ".kt", ".gradle", ".kts", ".rs", ".go", ".wgsl", ".zig"
])

export function isSupportedTextRepoPath(relPath: string): boolean {
  const base = relPath.slice(relPath.lastIndexOf("/") + 1)
  if (
    base === "pnpm-lock.yaml" ||
    base === "package-lock.json" ||
    base === "yarn.lock" ||
    base === "Cargo.lock"
  ) {
    return false
  }
  if (base === "Makefile" || base === "Dockerfile" || base === "README" || base === "LICENSE") {
    return true
  }
  const dot = base.lastIndexOf(".")
  if (dot < 0) return false
  return TEXT_EXTENSIONS.has(base.slice(dot).toLowerCase())
}

// Parses uncompressed POSIX ustar/PAX tar bytes (e.g. from GitHub codeload tar.gz after gunzip)
// into filtered UTF-8 source files with the leading top-level archive folder stripped.
export function parseTarballFiles(
  tarBytes: Uint8Array,
  maxFileBytes = 256 * 1024,
  maxTotalBytes = 24 * 1024 * 1024
): ReadonlyArray<{ readonly path: string; readonly content: string }> {
  const files: Array<{ readonly path: string; readonly content: string }> = []
  let offset = 0
  let totalBytes = 0
  let paxPath: string | null = null

  const readStr = (start: number, len: number): string => {
    let end = start
    const max = Math.min(tarBytes.byteLength, start + len)
    while (end < max && tarBytes[end] !== 0) end++
    return utf8Dec.decode(tarBytes.subarray(start, end))
  }

  while (offset + 512 <= tarBytes.byteLength) {
    let allZero = true
    for (let i = 0; i < 512; i++) {
      if (tarBytes[offset + i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const name = readStr(offset, 100)
    const sizeOct = readStr(offset + 124, 12).trim()
    const typeFlag = tarBytes[offset + 156] ?? 0
    const prefix = readStr(offset + 345, 155)
    const size = parseInt(sizeOct || "0", 8)
    const dataStart = offset + 512
    const paddedSize = Math.ceil((Number.isFinite(size) ? size : 0) / 512) * 512
    offset = dataStart + paddedSize

    if (!Number.isFinite(size) || size < 0 || dataStart + size > tarBytes.byteLength) {
      break
    }

    // PAX extended header (`x`) may specify long `path=` for the next entry.
    if (typeFlag === 120 /* 'x' */) {
      const paxText = utf8Dec.decode(tarBytes.subarray(dataStart, dataStart + size))
      const m = /\d+\s+path=([^\n]+)/.exec(paxText)
      paxPath = m?.[1]?.trim() ?? null
      continue
    }

    const fullPath = paxPath ?? (prefix ? `${prefix}/${name}` : name)
    paxPath = null

    // Regular file (`0` or `\0`)
    if (typeFlag !== 0 && typeFlag !== 48 /* '0' */) continue
    const slash = fullPath.indexOf("/")
    const relPath = slash >= 0 ? fullPath.slice(slash + 1) : fullPath
    if (!relPath || relPath.includes("..") || relPath.startsWith("/")) continue
    if (size > maxFileBytes || !isSupportedTextRepoPath(relPath)) continue
    if (totalBytes + size > maxTotalBytes) break

    const slice = tarBytes.subarray(dataStart, dataStart + size)
    // Skip binary files containing NUL bytes
    let hasNul = false
    for (let i = 0; i < Math.min(slice.byteLength, 1024); i++) {
      if (slice[i] === 0) {
        hasNul = true
        break
      }
    }
    if (hasNul) continue

    files.push({ path: relPath, content: utf8Dec.decode(slice) })
    totalBytes += size
  }

  return files
}
