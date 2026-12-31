/**
 * Pure Node (`node:zlib` + `node:fs` + `node:path`) POSIX `ustar` `.tar.gz`
 * Packer & Confined Extractor.
 *
 * Needs zero external `tar` binaries, handles PAX (`typeflag === "x"`) long paths
 * and `ustar` `prefix` + `name` headers, strips single wrapper root directories
 * when extracting starter archives, dereferences confined internal file symlinks
 * (such as `CLAUDE.md -> AGENTS.md`) on pack, and strictly blocks `..`, absolute
 * paths, and archive symlink escapes on extract.
 */
import * as fs from "node:fs"
import * as path from "node:path"
import * as zlib from "node:zlib"

const TAR_BLOCK_BYTES = 512

interface CollectedTarEntry {
  readonly relPath: string
  readonly absPath: string
  readonly mode: number
  readonly mtimeSec: number
  readonly data: Buffer
}

function collectFilesRecursive(
  rootDir: string,
  realRootDir: string,
  currentRel = ""
): Array<CollectedTarEntry> {
  const absDir = currentRel ? path.join(rootDir, currentRel) : rootDir
  const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  )
  const collected: Array<CollectedTarEntry> = []

  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === ".DS_Store") {
      continue
    }
    const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name
    const full = path.join(rootDir, rel)
    if (entry.isDirectory()) {
      collected.push(...collectFilesRecursive(rootDir, realRootDir, rel))
    } else if (entry.isFile()) {
      const stat = fs.statSync(full)
      const data = fs.readFileSync(full)
      collected.push({
        relPath: rel,
        absPath: full,
        mode: (stat.mode & 0o111) !== 0 ? 0o755 : 0o644,
        mtimeSec: Math.max(0, Math.floor(stat.mtimeMs / 1000)),
        data
      })
    } else if (entry.isSymbolicLink()) {
      // Safely dereference confined internal file symlinks (e.g. CLAUDE.md -> AGENTS.md)
      const resolvedTarget = fs.realpathSync(full)
      const relToRoot = path.relative(realRootDir, resolvedTarget)
      if (!relToRoot.startsWith("..") && !path.isAbsolute(relToRoot)) {
        const stat = fs.statSync(resolvedTarget)
        if (stat.isFile()) {
          collected.push({
            relPath: rel,
            absPath: resolvedTarget,
            mode: (stat.mode & 0o111) !== 0 ? 0o755 : 0o644,
            mtimeSec: Math.max(0, Math.floor(stat.mtimeMs / 1000)),
            data: fs.readFileSync(resolvedTarget)
          })
        }
      }
    }
  }
  return collected
}

function writeAsciiField(buf: Buffer, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, "utf8")
  const copyLen = Math.min(bytes.byteLength, length)
  bytes.copy(buf, offset, 0, copyLen)
}

function writeOctalField(buf: Buffer, offset: number, length: number, value: number): void {
  const octal = Math.max(0, Math.trunc(value)).toString(8)
  const padded = octal.padStart(length - 1, "0")
  writeAsciiField(buf, offset, length - 1, padded)
  buf[offset + length - 1] = 0
}

function finalizeTarHeaderChecksum(header: Buffer): void {
  header.fill(0x20, 148, 156)
  let sum = 0
  for (let i = 0; i < TAR_BLOCK_BYTES; i++) {
    sum += header[i] ?? 0
  }
  const octal = sum.toString(8).padStart(6, "0")
  writeAsciiField(header, 148, 6, octal)
  header[154] = 0
  header[155] = 0x20
}

function splitUstarNameAndPrefix(posixPath: string): {
  readonly name: string
  readonly prefix: string
} | null {
  if (Buffer.byteLength(posixPath, "utf8") <= 100) {
    return { name: posixPath, prefix: "" }
  }
  const slashPositions: Array<number> = []
  for (let i = 0; i < posixPath.length; i++) {
    if (posixPath[i] === "/") slashPositions.push(i)
  }
  for (let i = slashPositions.length - 1; i >= 0; i--) {
    const idx = slashPositions[i]!
    const prefix = posixPath.slice(0, idx)
    const name = posixPath.slice(idx + 1)
    if (
      name.length > 0 &&
      Buffer.byteLength(name, "utf8") <= 100 &&
      Buffer.byteLength(prefix, "utf8") <= 155
    ) {
      return { name, prefix }
    }
  }
  return null
}

function buildPaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  let totalLen = Buffer.byteLength(body, "utf8") + 3
  while (true) {
    const line = `${totalLen}${body}`
    const actual = Buffer.byteLength(line, "utf8")
    if (actual === totalLen) {
      return Buffer.from(line, "utf8")
    }
    totalLen = actual
  }
}

function buildUstarHeader(params: {
  readonly name: string
  readonly prefix?: string | undefined
  readonly mode: number
  readonly size: number
  readonly mtimeSec: number
  readonly typeflag: string
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_BYTES, 0)
  writeAsciiField(header, 0, 100, params.name)
  writeOctalField(header, 100, 8, params.mode)
  writeOctalField(header, 108, 8, 0)
  writeOctalField(header, 116, 8, 0)
  writeOctalField(header, 124, 12, params.size)
  writeOctalField(header, 136, 12, params.mtimeSec)
  header[156] = params.typeflag.charCodeAt(0)
  writeAsciiField(header, 257, 6, "ustar\0")
  writeAsciiField(header, 263, 2, "00")
  if (params.prefix) {
    writeAsciiField(header, 345, 155, params.prefix)
  }
  finalizeTarHeaderChecksum(header)
  return header
}

function padToTarBlock(data: Buffer): Buffer {
  const remainder = data.byteLength % TAR_BLOCK_BYTES
  if (remainder === 0) return data
  return Buffer.concat([data, Buffer.alloc(TAR_BLOCK_BYTES - remainder, 0)])
}

export function createTarGzBuffer(
  sourceDir: string,
  options?: { readonly wrapperPrefix?: string | undefined }
): Buffer {
  const resolvedRoot = path.resolve(sourceDir)
  const realRoot = fs.realpathSync(resolvedRoot)
  const files = collectFilesRecursive(resolvedRoot, realRoot)
  const chunks: Array<Buffer> = []
  const wrapper = options?.wrapperPrefix ? options.wrapperPrefix.replace(/^\/+|\/+$/g, "") : ""

  for (const file of files) {
    const fullArchivePath = wrapper ? `${wrapper}/${file.relPath}` : file.relPath
    const split = splitUstarNameAndPrefix(fullArchivePath)

    if (split === null) {
      const paxData = buildPaxRecord("path", fullArchivePath)
      chunks.push(
        buildUstarHeader({
          name: "PaxHeader/entry",
          mode: 0o644,
          size: paxData.byteLength,
          mtimeSec: file.mtimeSec,
          typeflag: "x"
        })
      )
      chunks.push(padToTarBlock(paxData))
      chunks.push(
        buildUstarHeader({
          name: path.posix.basename(fullArchivePath).slice(0, 99),
          mode: file.mode,
          size: file.data.byteLength,
          mtimeSec: file.mtimeSec,
          typeflag: "0"
        })
      )
    } else {
      chunks.push(
        buildUstarHeader({
          name: split.name,
          prefix: split.prefix,
          mode: file.mode,
          size: file.data.byteLength,
          mtimeSec: file.mtimeSec,
          typeflag: "0"
        })
      )
    }

    if (file.data.byteLength > 0) {
      chunks.push(padToTarBlock(file.data))
    }
  }

  // Two 512-byte zero blocks mark end-of-archive
  chunks.push(Buffer.alloc(TAR_BLOCK_BYTES * 2, 0))
  const tarBuffer = Buffer.concat(chunks)
  return zlib.gzipSync(tarBuffer, { level: 6 })
}

function readNullTerminatedUtf8(buf: Buffer, offset: number, length: number): string {
  const end = offset + length
  let nulIdx = offset
  while (nulIdx < end && buf[nulIdx] !== 0) {
    nulIdx += 1
  }
  return buf.subarray(offset, nulIdx).toString("utf8")
}

function parseTarOctalOrBase256(buf: Buffer, offset: number, length: number): number {
  const firstByte = buf[offset] ?? 0
  if ((firstByte & 0x80) !== 0) {
    let val = 0
    for (let i = 1; i < length; i++) {
      val = val * 256 + (buf[offset + i] ?? 0)
    }
    return val
  }
  const raw = readNullTerminatedUtf8(buf, offset, length).trim()
  if (raw.length === 0) return 0
  const parsed = Number.parseInt(raw, 8)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function isZeroBlock(buf: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_BYTES; i++) {
    if ((buf[offset + i] ?? 0) !== 0) return false
  }
  return true
}

function parsePaxPathOverride(paxBuf: Buffer): string | null {
  const text = paxBuf.toString("utf8")
  let cursor = 0
  while (cursor < text.length) {
    const spaceIdx = text.indexOf(" ", cursor)
    if (spaceIdx < 0) break
    const lenNum = Number.parseInt(text.slice(cursor, spaceIdx), 10)
    if (!Number.isFinite(lenNum) || lenNum <= 0) break
    const recordEnd = cursor + lenNum
    const kv = text.slice(spaceIdx + 1, recordEnd).replace(/\n$/, "")
    const eqIdx = kv.indexOf("=")
    if (eqIdx > 0) {
      const k = kv.slice(0, eqIdx)
      const v = kv.slice(eqIdx + 1)
      if (k === "path") return v
    }
    cursor = recordEnd
  }
  return null
}

function normalizeSafeArchivePath(rawPath: string): string {
  if (rawPath.includes("\0")) {
    throw new Error("Tar archive entry contains forbidden NUL byte.")
  }
  const normalized = rawPath.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "")
  if (normalized.length === 0) return ""
  if (normalized.startsWith("/")) {
    throw new Error(`Tar archive entry has forbidden absolute path: ${rawPath}`)
  }
  const segments = normalized.split("/")
  for (const seg of segments) {
    if (seg === "..") {
      throw new Error(`Tar archive entry escapes destination via "..": ${rawPath}`)
    }
  }
  return segments.filter((s) => s.length > 0 && s !== ".").join("/")
}

export interface ExtractedTarSummary {
  readonly extractedFiles: ReadonlyArray<string>
  readonly strippedRootPrefix: string | null
}

export function extractTarGzBuffer(gzBuffer: Uint8Array, destDir: string): ExtractedTarSummary {
  const tarBuf = zlib.gunzipSync(gzBuffer)
  const parsedEntries: Array<{
    readonly relPath: string
    readonly mode: number
    readonly data: Buffer
  }> = []

  let offset = 0
  let pendingPaxPath: string | null = null
  let pendingGnuLongName: string | null = null

  while (offset + TAR_BLOCK_BYTES <= tarBuf.byteLength) {
    if (isZeroBlock(tarBuf, offset)) {
      break
    }

    const name = readNullTerminatedUtf8(tarBuf, offset, 100)
    const mode = parseTarOctalOrBase256(tarBuf, offset + 100, 8)
    const size = parseTarOctalOrBase256(tarBuf, offset + 124, 12)
    const typeChar =
      tarBuf[offset + 156] === 0 ? "0" : String.fromCharCode(tarBuf[offset + 156] ?? 48)
    const magic = readNullTerminatedUtf8(tarBuf, offset + 257, 6)
    const prefix =
      magic.startsWith("ustar") ? readNullTerminatedUtf8(tarBuf, offset + 345, 155) : ""

    offset += TAR_BLOCK_BYTES
    const payloadEnd = offset + size
    if (payloadEnd > tarBuf.byteLength) {
      throw new Error("Truncated tar archive payload.")
    }
    const payload = tarBuf.subarray(offset, payloadEnd)
    const paddedSize = Math.ceil(size / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES
    offset += paddedSize

    if (typeChar === "x") {
      pendingPaxPath = parsePaxPathOverride(payload)
      continue
    }
    if (typeChar === "g") {
      continue
    }
    if (typeChar === "L") {
      pendingGnuLongName = readNullTerminatedUtf8(payload, 0, payload.byteLength)
      continue
    }

    const rawFullPath =
      pendingPaxPath ??
      pendingGnuLongName ??
      (prefix.length > 0 ? `${prefix}/${name}` : name)
    pendingPaxPath = null
    pendingGnuLongName = null

    if (typeChar === "5") {
      normalizeSafeArchivePath(rawFullPath)
      continue
    }
    if (typeChar === "2" || typeChar === "1") {
      throw new Error(`Tar archive contains forbidden link entry: ${rawFullPath}`)
    }
    if (typeChar !== "0" && typeChar !== "\0") {
      continue
    }

    const safeRel = normalizeSafeArchivePath(rawFullPath)
    if (safeRel.length === 0) continue

    parsedEntries.push({
      relPath: safeRel,
      mode: (mode & 0o111) !== 0 ? 0o755 : 0o644,
      data: Buffer.from(payload)
    })
  }

  // Detect if all entries share a single top-level wrapper folder (e.g. `effuse-starter-0.1.0/...`)
  let strippedRootPrefix: string | null = null
  const hasRootPackageJson = parsedEntries.some((e) => e.relPath === "package.json")
  if (!hasRootPackageJson && parsedEntries.length > 0) {
    const firstSegs = new Set(
      parsedEntries.map((e) => {
        const slash = e.relPath.indexOf("/")
        return slash > 0 ? e.relPath.slice(0, slash) : ""
      })
    )
    if (firstSegs.size === 1) {
      const candidate = [...firstSegs][0] ?? ""
      if (candidate.length > 0 && candidate !== ".agents") {
        strippedRootPrefix = candidate
      }
    }
  }

  const resolvedDest = path.resolve(destDir)
  fs.mkdirSync(resolvedDest, { recursive: true })
  const writtenFiles: Array<string> = []

  for (const entry of parsedEntries) {
    const rel =
      strippedRootPrefix !== null && entry.relPath.startsWith(`${strippedRootPrefix}/`)
        ? entry.relPath.slice(strippedRootPrefix.length + 1)
        : entry.relPath
    if (rel.length === 0) continue

    const targetAbs = path.resolve(resolvedDest, rel)
    const relCheck = path.relative(resolvedDest, targetAbs)
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      throw new Error(`Tar entry escaped destination root: ${rel}`)
    }

    fs.mkdirSync(path.dirname(targetAbs), { recursive: true })
    fs.writeFileSync(targetAbs, entry.data, { mode: entry.mode })
    writtenFiles.push(rel)
  }

  return {
    extractedFiles: writtenFiles,
    strippedRootPrefix
  }
}
