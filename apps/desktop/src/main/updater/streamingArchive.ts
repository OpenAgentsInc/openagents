// Firm reason: 6 (Streaming GNU tar packer/unpacker using Electron original-fs so app.asar archives unpack while downloading #14342).
import { createHash } from "node:crypto"
import fsNode from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import type { Readable } from "node:stream"
import zlib from "node:zlib"

export type RawFsPromises = typeof fsNode.promises

/**
 * Resolves Electron's `original-fs` promises implementation when running inside Electron
 * so `*.asar` files inside `.app` bundles are written and unlinked as raw files rather
 * than intercepted as virtual read-only directories.
 */
export function resolveOriginalFsPromises(): RawFsPromises {
  if (typeof process !== "undefined" && process.versions && "electron" in process.versions) {
    try {
      const req = createRequire(import.meta.url)
      const orig = req("original-fs") as typeof fsNode
      if (orig && orig.promises) return orig.promises
    } catch {
      // fall back to node:fs in test stubs
    }
  }
  return fsNode.promises
}

const TAR_BLOCK = 512
const TYPE_FILE = 0x30
const TYPE_FILE_NUL = 0x00
const TYPE_SYMLINK = 0x32
const TYPE_DIRECTORY = 0x35
const TYPE_GNU_LONG_NAME = 0x4c
const TYPE_GNU_LONG_LINK = 0x4b
const TYPE_PAX_GLOBAL = 0x67
const TYPE_PAX_LOCAL = 0x78
const LONG_LINK_NAME = "././@LongLink"

function writeOctal(header: Buffer, offset: number, length: number, value: number): void {
  const digits = Math.max(0, Math.floor(value)).toString(8)
  header[offset + length - 1] = 0
  for (let i = 0; i < length - 1; i++) {
    const ch = digits[digits.length - 1 - i]
    header[offset + length - 2 - i] = ch === undefined ? 0x30 : ch.charCodeAt(0)
  }
}

function writeTarNumber(header: Buffer, offset: number, length: number, value: number): void {
  if (value >= 0o77777777777) {
    header.fill(0, offset, offset + length)
    let rem = BigInt(Math.floor(value))
    for (let i = length - 1; i > 0; i--) {
      header[offset + i] = Number(rem & 0xffn)
      rem >>= 8n
    }
    header[offset] = 0x80
    return
  }
  writeOctal(header, offset, length, value)
}

function readTarNumber(field: Buffer): number {
  if ((field[0]! & 0x80) !== 0) {
    let acc = 0n
    for (const byte of field.subarray(Math.max(1, field.length - 8))) {
      acc = (acc << 8n) | BigInt(byte)
    }
    return Number(acc)
  }
  const nul = field.indexOf(0)
  const text = field
    .subarray(0, nul === -1 ? field.length : nul)
    .toString("latin1")
    .trim()
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) {
    throw new Error(`Invalid octal field in tar header: ${JSON.stringify(text)}`)
  }
  return Number.parseInt(text, 8)
}

function cString(field: Buffer): string {
  const nul = field.indexOf(0)
  return field.subarray(0, nul === -1 ? field.length : nul).toString("utf8")
}

function computeHeaderChecksum(header: Buffer): number {
  let sum = 0
  for (let i = 0; i < TAR_BLOCK; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i]!
  }
  return sum
}

function padSize(size: number): number {
  return (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK
}

function buildGnuHeader(params: {
  readonly name: string
  readonly mode: number
  readonly size: number
  readonly mtimeSec: number
  readonly type: number
  readonly linkName?: string | undefined
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK)
  Buffer.from(params.name, "utf8").copy(header, 0, 0, 100)
  writeOctal(header, 100, 8, params.mode & 0o7777)
  writeOctal(header, 108, 8, 0)
  writeOctal(header, 116, 8, 0)
  writeTarNumber(header, 124, 12, params.size)
  writeTarNumber(header, 136, 12, params.mtimeSec)
  header[156] = params.type
  if (params.linkName) {
    Buffer.from(params.linkName, "utf8").copy(header, 157, 0, 100)
  }
  header.write("ustar ", 257, "latin1")
  header.write(" \0", 263, "latin1")
  writeOctal(header, 148, 8, computeHeaderChecksum(header))
  return header
}

function buildLongMetadataBlocks(value: string, type: number): Array<Buffer> {
  const payload = Buffer.concat([Buffer.from(value, "utf8"), Buffer.from([0])])
  const hdr = buildGnuHeader({
    name: LONG_LINK_NAME,
    mode: 0o644,
    size: payload.length,
    mtimeSec: 0,
    type
  })
  const pad = padSize(payload.length)
  return pad > 0 ? [hdr, payload, Buffer.alloc(pad)] : [hdr, payload]
}

/**
 * Packs a directory into a `.tar.gz` buffer preserving symlinks, permissions, and long paths.
 */
export async function packDirectoryToTarGz(opts: {
  readonly sourceDir: string
  readonly archiveRootName?: string | undefined
  readonly fsImpl?: RawFsPromises | undefined
}): Promise<{ readonly buffer: Buffer; readonly sha256Hex: string }> {
  const fsImpl = opts.fsImpl ?? resolveOriginalFsPromises()
  const rootName = opts.archiveRootName ?? path.basename(opts.sourceDir)
  const chunks: Array<Buffer> = []

  async function visit(absPath: string, archivePath: string): Promise<void> {
    const st = await fsImpl.lstat(absPath)
    const mtimeSec = Math.floor(st.mtimeMs / 1000)

    if (st.isSymbolicLink()) {
      const target = await fsImpl.readlink(absPath)
      if (Buffer.byteLength(archivePath, "utf8") > 100) {
        chunks.push(...buildLongMetadataBlocks(archivePath, TYPE_GNU_LONG_NAME))
      }
      if (Buffer.byteLength(target, "utf8") > 100) {
        chunks.push(...buildLongMetadataBlocks(target, TYPE_GNU_LONG_LINK))
      }
      chunks.push(
        buildGnuHeader({
          name: archivePath.slice(0, 100),
          mode: 0o777,
          size: 0,
          mtimeSec,
          type: TYPE_SYMLINK,
          linkName: Buffer.byteLength(target, "utf8") > 100 ? "" : target
        })
      )
      return
    }

    if (st.isDirectory()) {
      const dirArc = archivePath.endsWith("/") ? archivePath : `${archivePath}/`
      if (Buffer.byteLength(dirArc, "utf8") > 100) {
        chunks.push(...buildLongMetadataBlocks(dirArc, TYPE_GNU_LONG_NAME))
      }
      chunks.push(
        buildGnuHeader({
          name: dirArc.slice(0, 100),
          mode: st.mode & 0o777,
          size: 0,
          mtimeSec,
          type: TYPE_DIRECTORY
        })
      )
      const entries = await fsImpl.readdir(absPath)
      entries.sort()
      for (const child of entries) {
        await visit(path.join(absPath, child), `${dirArc}${child}`)
      }
      return
    }

    if (st.isFile()) {
      const content = await fsImpl.readFile(absPath)
      if (Buffer.byteLength(archivePath, "utf8") > 100) {
        chunks.push(...buildLongMetadataBlocks(archivePath, TYPE_GNU_LONG_NAME))
      }
      chunks.push(
        buildGnuHeader({
          name: archivePath.slice(0, 100),
          mode: st.mode & 0o777,
          size: content.length,
          mtimeSec,
          type: TYPE_FILE
        }),
        content
      )
      const pad = padSize(content.length)
      if (pad > 0) chunks.push(Buffer.alloc(pad))
    }
  }

  await visit(path.resolve(opts.sourceDir), rootName)
  chunks.push(Buffer.alloc(TAR_BLOCK * 2))

  const rawTar = Buffer.concat(chunks)
  const compressed = zlib.gzipSync(rawTar)
  const sha256Hex = createHash("sha256").update(compressed).digest("hex")
  return { buffer: compressed, sha256Hex }
}

function parsePaxRecords(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let offset = 0
  while (offset < buf.length) {
    const spaceIdx = buf.indexOf(0x20, offset)
    if (spaceIdx === -1) break
    const lenStr = buf.subarray(offset, spaceIdx).toString("utf8")
    const recLen = Number.parseInt(lenStr, 10)
    if (!Number.isFinite(recLen) || recLen <= 0 || offset + recLen > buf.length) break
    const kv = buf.subarray(spaceIdx + 1, offset + recLen - 1).toString("utf8")
    const eq = kv.indexOf("=")
    if (eq > 0) {
      out[kv.slice(0, eq)] = kv.slice(eq + 1)
    }
    offset += recLen
  }
  return out
}

function resolveSafeDestinationPath(destRoot: string, rawArchivePath: string, stripComponents: number): string | null {
  const normalized = rawArchivePath.replace(/\\/g, "/").replace(/^\/+/, "")
  const segments = normalized.split("/").filter((s) => s.length > 0 && s !== ".")
  if (segments.some((s) => s === "..")) {
    throw new Error(`Unsafe tar entry path traversal: ${JSON.stringify(rawArchivePath)}`)
  }
  const sliced = segments.slice(stripComponents)
  if (sliced.length === 0) return null
  const target = path.resolve(destRoot, ...sliced)
  const rootResolved = path.resolve(destRoot)
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${path.sep}`)) {
    throw new Error(`Tar entry escaped destination root: ${JSON.stringify(rawArchivePath)}`)
  }
  return target
}

export interface StreamUnpackTarGzOptions {
  readonly source: Readable | AsyncIterable<Uint8Array>
  readonly destinationDir: string
  readonly expectedSha256Hex?: string | undefined
  readonly stripComponents?: number | undefined
  readonly fsImpl?: RawFsPromises | undefined
  readonly onProgress?: ((info: { readonly downloadedBytes: number }) => void) | undefined
}

/**
 * Streams a `.tar.gz` byte source through SHA-256 hashing + gunzip + tar extraction
 * concurrently, verifying the final digest before returning and wiping `destinationDir`
 * on any hash or stream error.
 */
export async function streamVerifyAndUnpackTarGz(
  opts: StreamUnpackTarGzOptions
): Promise<{ readonly downloadedBytes: number; readonly sha256Hex: string; readonly extractedFiles: number }> {
  const fsImpl = opts.fsImpl ?? resolveOriginalFsPromises()
  const stripComponents = opts.stripComponents ?? 1
  const destRoot = path.resolve(opts.destinationDir)
  await fsImpl.rm(destRoot, { recursive: true, force: true })
  await fsImpl.mkdir(destRoot, { recursive: true })

  const hasher = createHash("sha256")
  const gunzip = zlib.createGunzip()

  let downloadedBytes = 0
  let extractedFiles = 0

  const tarChunks: Array<Buffer> = []
  let bufferedBytes = 0

  const takeBytes = (n: number): Buffer => {
    if (tarChunks.length === 1 && tarChunks[0]!.length === n) {
      bufferedBytes = 0
      return tarChunks.shift()!
    }
    const out = Buffer.allocUnsafe(n)
    let copied = 0
    while (copied < n) {
      const head = tarChunks[0]!
      const need = n - copied
      if (head.length <= need) {
        head.copy(out, copied)
        copied += head.length
        tarChunks.shift()
      } else {
        head.copy(out, copied, 0, need)
        tarChunks[0] = head.subarray(need)
        copied += need
      }
    }
    bufferedBytes -= n
    return out
  }

  let pendingHeader: {
    readonly rawPath: string
    readonly mode: number
    readonly size: number
    readonly paddedSize: number
    readonly type: number
    readonly linkName: string
  } | null = null
  let nextLongName: string | null = null
  let nextLongLink: string | null = null
  let nextPax: Record<string, string> = {}
  let reachedEofBlocks = false

  const drainTarState = async (): Promise<void> => {
    while (!reachedEofBlocks) {
      if (!pendingHeader) {
        if (bufferedBytes < TAR_BLOCK) return
        const hdr = takeBytes(TAR_BLOCK)
        if (hdr.every((b) => b === 0)) {
          reachedEofBlocks = true
          return
        }
        const expectedSum = readTarNumber(hdr.subarray(148, 156))
        const actualSum = computeHeaderChecksum(hdr)
        if (expectedSum !== actualSum) {
          throw new Error(`Tar header checksum mismatch (${actualSum} !== ${expectedSum})`)
        }
        const prefix = cString(hdr.subarray(345, 500))
        const baseName = cString(hdr.subarray(0, 100))
        const combinedName = prefix ? `${prefix}/${baseName}` : baseName
        const size = readTarNumber(hdr.subarray(124, 136))
        pendingHeader = {
          rawPath: nextPax["path"] ?? nextLongName ?? combinedName,
          mode: readTarNumber(hdr.subarray(100, 108)) || 0o644,
          size,
          paddedSize: size + padSize(size),
          type: hdr[156]!,
          linkName: nextPax["linkpath"] ?? nextLongLink ?? cString(hdr.subarray(157, 257))
        }
        if (
          pendingHeader.type !== TYPE_GNU_LONG_NAME &&
          pendingHeader.type !== TYPE_GNU_LONG_LINK &&
          pendingHeader.type !== TYPE_PAX_LOCAL
        ) {
          nextLongName = null
          nextLongLink = null
          nextPax = {}
        }
      }

      if (bufferedBytes < pendingHeader.paddedSize) return
      const cur = pendingHeader
      pendingHeader = null
      const payloadBlock = cur.paddedSize > 0 ? takeBytes(cur.paddedSize) : Buffer.alloc(0)
      const data = payloadBlock.subarray(0, cur.size)

      if (cur.type === TYPE_GNU_LONG_NAME) {
        nextLongName = cString(data)
        continue
      }
      if (cur.type === TYPE_GNU_LONG_LINK) {
        nextLongLink = cString(data)
        continue
      }
      if (cur.type === TYPE_PAX_LOCAL) {
        nextPax = { ...nextPax, ...parsePaxRecords(data) }
        continue
      }
      if (cur.type === TYPE_PAX_GLOBAL) {
        continue
      }

      const targetPath = resolveSafeDestinationPath(destRoot, cur.rawPath, stripComponents)
      if (!targetPath) continue

      if (cur.type === TYPE_DIRECTORY) {
        await fsImpl.mkdir(targetPath, { recursive: true, mode: cur.mode & 0o777 })
      } else if (cur.type === TYPE_SYMLINK) {
        await fsImpl.mkdir(path.dirname(targetPath), { recursive: true })
        await fsImpl.rm(targetPath, { recursive: true, force: true })
        await fsImpl.symlink(cur.linkName, targetPath)
      } else if (cur.type === TYPE_FILE || cur.type === TYPE_FILE_NUL) {
        await fsImpl.mkdir(path.dirname(targetPath), { recursive: true })
        await fsImpl.rm(targetPath, { recursive: true, force: true })
        await fsImpl.writeFile(targetPath, data, { mode: cur.mode & 0o777 })
        await fsImpl.chmod(targetPath, cur.mode & 0o777)
        extractedFiles += 1
      }
    }
  }

  let gunzipErr: Error | null = null
  gunzip.on("data", (decompressed: Buffer) => {
    tarChunks.push(decompressed)
    bufferedBytes += decompressed.length
  })
  gunzip.on("error", (err) => {
    gunzipErr = err
  })

  try {
    for await (const rawChunk of opts.source) {
      const buf = Buffer.from(rawChunk)
      downloadedBytes += buf.length
      hasher.update(buf)
      opts.onProgress?.({ downloadedBytes })

      if (!gunzip.write(buf)) {
        await new Promise<void>((resolve) => gunzip.once("drain", resolve))
      }
      if (gunzipErr) throw gunzipErr
      await drainTarState()
    }

    await new Promise<void>((resolve, reject) => {
      gunzip.once("end", resolve)
      gunzip.once("error", reject)
      gunzip.end()
    })
    if (gunzipErr) throw gunzipErr
    await drainTarState()

    if (pendingHeader !== null) {
      throw new Error("Truncated tar archive stream")
    }

    const sha256Hex = hasher.digest("hex")
    if (
      opts.expectedSha256Hex &&
      sha256Hex.toLowerCase() !== opts.expectedSha256Hex.trim().toLowerCase()
    ) {
      throw new Error(
        `Archive SHA-256 mismatch (expected ${opts.expectedSha256Hex}, got ${sha256Hex})`
      )
    }

    return { downloadedBytes, sha256Hex, extractedFiles }
  } catch (err) {
    await fsImpl.rm(destRoot, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
}
