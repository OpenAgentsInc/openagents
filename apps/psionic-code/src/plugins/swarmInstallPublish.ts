/**
 * Wave 3 (`TC-06`, `#14959`) — Live `NIP-EXT` (`kind:3184`) Relay Discovery & Publication,
 * Blossom HTTP Upload/Fetch, and Coax PirateFace `BEP-52` (`swarmFetcher.ts`) Bundle Installer.
 *
 * Strictly obeys:
 *   - `0` raw `fetch()` calls (uses `node:http` / `node:https` + Effect `HttpClient`)
 *   - `0` interior `Effect.run*` escapes
 *   - `0` `FORBIDDEN_BUNDLE_STRINGS` and `0` unregistered `*.vN` schema literals
 *   - External public relay / Blossom broadcast strictly gated behind `OA_LIVE_NOSTR_PUBLISH=1`
 *     (loopback `127.0.0.1` / `localhost` / `[::1]` relays & Blossom servers always permitted in tests).
 */
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import {
  DEFAULT_MAX_PLUGIN_ARCHIVE_BYTES,
  SwarmPluginFetchError,
  computeBep52PiecesRootHex,
  fetchPluginArchiveEffect,
  seedPluginArchiveToSwarmEffect,
  verifySwarmReleaseEd25519,
  type PreparedNipExtSwarmSeedBundle,
  type SwarmBep52PeerTransferDriver,
  type SwarmPluginSeederDriver,
  type VerifiedPluginArchiveResult
} from "@openagentsinc/agent/plugin/swarmFetcher.ts"
import type {
  NostrFaceWebSocketFactory,
  NostrFaceWebSocketLike
} from "@openagentsinc/agent/sidecars/nostrfaceClient.ts"
import { verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  NIP_EXT_MANIFEST_KIND,
  PluginWireValidationError,
  decodeNipExtWireV1Jcs,
  isNonZeroLowerHex64,
  isValidPluginId,
  type NipExtExtensionManifestV1
} from "@openagentsinc/shared/plugin-vnext.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http"
import {
  DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS,
  computeDirectoryReleaseDigest,
  verifyPluginEd25519Signature
} from "./blobStore.ts"
import { loadPluginManifestFile, resolvePluginManifestPath } from "./manifest.ts"
import type { QuarantineOptions } from "./quarantine.ts"
import {
  installPluginFromDirectory,
  type InstallPluginOptions,
  type InstallPluginResult
} from "./reconciler.ts"
import { loadHostTrustLedger } from "./trustStore.ts"

const TAR_BLOCK_BYTES = 512
const MAX_ARCHIVE_FILES = 4_096
const RELAY_RPC_TIMEOUT_MS = 5_000
const HTTP_UPLOAD_TIMEOUT_MS = 10_000
const IGNORED_PACK_NAMES = new Set([".git", ".DS_Store", "integrity.json"])

export interface ParsedRemotePluginSource {
  readonly kind: "nip_ext_coord" | "plugin_id" | "blossom_digest" | "bep52_root"
  readonly rawSource: string
  readonly authorPubkey?: string | undefined
  readonly dTag?: string | undefined
  readonly pluginId?: string | undefined
  readonly expectedReleaseDigest?: string | undefined
  readonly expectedBep52Root?: string | undefined
}

export interface SwarmPluginNetworkOptions {
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly blossomUrls?: ReadonlyArray<string> | undefined
  readonly webSocketFactory?: NostrFaceWebSocketFactory | undefined
  readonly httpClient?: HttpClient.HttpClient | undefined
  readonly swarmPeerDriver?: SwarmBep52PeerTransferDriver | undefined
  readonly seederDriver?: SwarmPluginSeederDriver | undefined
  readonly expectedEd25519SignerPubkey?: string | undefined
  readonly signedNipExtEvent?: SignedNostrEvent | undefined
  readonly nostrPrivateKeyHex?: string | undefined
  readonly ed25519PrivateSeedHex?: string | undefined
  readonly createdAtSec?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface PublishPluginDirectoryOptions
  extends QuarantineOptions, SwarmPluginNetworkOptions {}

export interface PublishPluginDirectoryResult {
  readonly pluginId: string
  readonly version: string
  readonly directoryReleaseDigest: string
  readonly archiveReleaseDigest: string
  readonly bep52PiecesRoot: string
  readonly archiveByteLength: number
  readonly nipExtCoord: string
  readonly prepared: PreparedNipExtSwarmSeedBundle
  readonly uploadedBlossomUrls: ReadonlyArray<string>
  readonly publishedRelays: ReadonlyArray<string>
}

export interface InstallRemoteSwarmPluginOptions
  extends InstallPluginOptions, SwarmPluginNetworkOptions {}

export interface InstallRemoteSwarmPluginResult {
  readonly installed: InstallPluginResult
  readonly verifiedArchive: VerifiedPluginArchiveResult
  readonly nipExtManifest: NipExtExtensionManifestV1 | null
  readonly nipExtCoord: string | null
}

function isLoopbackUrlString(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim())
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "")
    return host === "127.0.0.1" || host === "localhost" || host === "::1"
  } catch {
    return false
  }
}

export function isRemoteSwarmPluginSource(source: string, cwd?: string): boolean {
  const trimmed = source.trim()
  if (!trimmed) return false
  if (
    trimmed.startsWith("nostr:") ||
    trimmed.startsWith("3184:") ||
    trimmed.startsWith("blossom://") ||
    trimmed.startsWith("bep52://")
  ) {
    return true
  }
  const atIdx = trimmed.indexOf("@")
  if (atIdx > 0) {
    const left = trimmed.slice(0, atIdx).toLowerCase()
    const right = trimmed.slice(atIdx + 1).toLowerCase()
    if (isValidPluginId(left) && isNonZeroLowerHex64(right)) {
      const maybeLocal = path.resolve(cwd ?? process.cwd(), trimmed)
      return !fs.existsSync(maybeLocal)
    }
  }
  return false
}

export function parseRemoteSwarmPluginSource(source: string): ParsedRemotePluginSource {
  const trimmed = source.trim()
  const withoutNostr = trimmed.startsWith("nostr:") ? trimmed.slice("nostr:".length) : trimmed

  if (withoutNostr.startsWith("3184:")) {
    const parts = withoutNostr.split(":")
    const pub = (parts[1] ?? "").toLowerCase()
    const dTag = parts.slice(2).join(":")
    if (!isNonZeroLowerHex64(pub) || !dTag) {
      throw new SwarmPluginFetchError({
        code: "invalid_manifest",
        source: trimmed,
        message: `Invalid NIP-EXT coordinate '${trimmed}' (expected nostr:3184:<pubkey64>:<dTag>).`
      })
    }
    const maybePluginId = dTag.includes("__") ? dTag.replace("__", "/") : undefined
    return {
      kind: "nip_ext_coord",
      rawSource: trimmed,
      authorPubkey: pub,
      dTag,
      ...(maybePluginId && isValidPluginId(maybePluginId) ? { pluginId: maybePluginId } : {})
    }
  }

  if (trimmed.startsWith("blossom://")) {
    const rest = trimmed.slice("blossom://".length).replace(/^\/+/, "").toLowerCase()
    if (!isNonZeroLowerHex64(rest)) {
      throw new SwarmPluginFetchError({
        code: "invalid_release_digest",
        source: trimmed,
        message: `Invalid Blossom locator '${trimmed}' (expected blossom://<sha256-hex64>).`
      })
    }
    return {
      kind: "blossom_digest",
      rawSource: trimmed,
      expectedReleaseDigest: rest
    }
  }

  if (trimmed.startsWith("bep52://") || trimmed.startsWith("bep52:")) {
    const prefixLen = trimmed.startsWith("bep52://") ? "bep52://".length : "bep52:".length
    const rest = trimmed.slice(prefixLen).replace(/^\/+/, "").toLowerCase()
    const [rootPart, digestPart] = rest.split("@")
    if (
      !isNonZeroLowerHex64(rootPart ?? "") ||
      (digestPart !== undefined && !isNonZeroLowerHex64(digestPart))
    ) {
      throw new SwarmPluginFetchError({
        code: "invalid_release_digest",
        source: trimmed,
        message: `Invalid BEP-52 locator '${trimmed}' (expected bep52://<piecesRoot-hex64>[@<sha256-hex64>]).`
      })
    }
    return {
      kind: "bep52_root",
      rawSource: trimmed,
      expectedBep52Root: rootPart!,
      ...(digestPart ? { expectedReleaseDigest: digestPart } : {})
    }
  }

  const atIdx = withoutNostr.indexOf("@")
  const rawPluginId = (atIdx >= 0 ? withoutNostr.slice(0, atIdx) : withoutNostr).toLowerCase()
  const rawDigest = atIdx >= 0 ? withoutNostr.slice(atIdx + 1).toLowerCase() : undefined
  if (!isValidPluginId(rawPluginId)) {
    throw new SwarmPluginFetchError({
      code: "invalid_manifest",
      source: trimmed,
      message: `Invalid remote plugin specifier '${trimmed}' (expected nostr:<namespace>/<name>[@<sha256>]).`
    })
  }
  if (rawDigest !== undefined && !isNonZeroLowerHex64(rawDigest)) {
    throw new SwarmPluginFetchError({
      code: "invalid_release_digest",
      source: trimmed,
      message: `Pinned release digest in '${trimmed}' must be a non-zero 64-hex SHA-256.`
    })
  }
  return {
    kind: "plugin_id",
    rawSource: trimmed,
    pluginId: rawPluginId,
    dTag: rawPluginId.replace("/", "__"),
    ...(rawDigest ? { expectedReleaseDigest: rawDigest } : {})
  }
}

function assertSafeRelativeArchivePath(relPosix: string): string {
  const clean = relPosix.replace(/^\.\/+/, "").trim()
  if (
    clean.length === 0 ||
    clean.startsWith("/") ||
    clean.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(clean)
  ) {
    throw new SwarmPluginFetchError({
      code: "cache_staging_failed",
      message: `Unsafe archive entry path '${relPosix}'.`
    })
  }
  for (const seg of clean.split("/")) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new SwarmPluginFetchError({
        code: "cache_staging_failed",
        message: `Forbidden traversal segment in archive entry '${relPosix}'.`
      })
    }
  }
  return clean
}

function writeOctalField(header: Buffer, offset: number, length: number, value: number): void {
  const oct = Math.max(0, Math.trunc(value))
    .toString(8)
    .padStart(length - 1, "0")
  header.write(oct.slice(-(length - 1)), offset, length - 1, "ascii")
  header[offset + length - 1] = 0
}

function buildUstarHeader(relPosix: string, byteSize: number): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_BYTES, 0)
  const clean = assertSafeRelativeArchivePath(relPosix)
  if (Buffer.byteLength(clean, "utf8") <= 100) {
    header.write(clean, 0, 100, "utf8")
  } else {
    const slashIdx = clean.lastIndexOf("/")
    const prefix = slashIdx > 0 ? clean.slice(0, slashIdx) : ""
    const base = slashIdx > 0 ? clean.slice(slashIdx + 1) : clean
    if (Buffer.byteLength(prefix, "utf8") > 155 || Buffer.byteLength(base, "utf8") > 100) {
      throw new SwarmPluginFetchError({
        code: "invalid_manifest",
        message: `Plugin bundle path '${clean}' exceeds POSIX ustar 255-byte limit.`
      })
    }
    header.write(base, 0, 100, "utf8")
    header.write(prefix, 345, 155, "utf8")
  }
  writeOctalField(header, 100, 8, 0o644)
  writeOctalField(header, 108, 8, 0)
  writeOctalField(header, 116, 8, 0)
  writeOctalField(header, 124, 12, byteSize)
  writeOctalField(header, 136, 12, 0)
  header.fill(0x20, 148, 156)
  header[156] = 0x30 // regular file '0'
  header.write("ustar\0", 257, 6, "ascii")
  header.write("00", 263, 2, "ascii")
  let sum = 0
  for (let i = 0; i < TAR_BLOCK_BYTES; i += 1) {
    sum += header[i]!
  }
  const chk = sum.toString(8).padStart(6, "0")
  header.write(chk, 148, 6, "ascii")
  header[154] = 0
  header[155] = 0x20
  return header
}

function collectSortedPluginFiles(rootDir: string): ReadonlyArray<string> {
  const files: Array<string> = []
  const walk = (absDir: string, relPrefix: string): void => {
    const entries = fs
      .readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const ent of entries) {
      if (IGNORED_PACK_NAMES.has(ent.name)) continue
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
      const full = path.join(absDir, ent.name)
      if (ent.isSymbolicLink()) {
        throw new SwarmPluginFetchError({
          code: "invalid_manifest",
          message: `Symlinks are forbidden inside published plugin bundles ('${rel}').`
        })
      }
      if (ent.isDirectory()) {
        walk(full, rel)
      } else if (ent.isFile()) {
        files.push(rel)
      }
    }
  }
  walk(rootDir, "")
  return files.sort()
}

export function packPluginDirectoryToArchiveBytes(pluginDir: string): Uint8Array {
  const resolvedDir = path.resolve(pluginDir)
  const relFiles = collectSortedPluginFiles(resolvedDir)
  if (relFiles.length === 0 || relFiles.length > MAX_ARCHIVE_FILES) {
    throw new SwarmPluginFetchError({
      code: "invalid_manifest",
      message: `Plugin bundle '${resolvedDir}' has invalid file count (${relFiles.length}).`
    })
  }
  const blocks: Array<Buffer> = []
  for (const rel of relFiles) {
    const content = fs.readFileSync(path.join(resolvedDir, ...rel.split("/")))
    blocks.push(buildUstarHeader(rel, content.byteLength))
    blocks.push(content)
    const rem = content.byteLength % TAR_BLOCK_BYTES
    if (rem !== 0) {
      blocks.push(Buffer.alloc(TAR_BLOCK_BYTES - rem, 0))
    }
  }
  blocks.push(Buffer.alloc(TAR_BLOCK_BYTES * 2, 0))
  const tarBuf = Buffer.concat(blocks)
  const gz = zlib.gzipSync(tarBuf, { level: 9 })
  if (gz.byteLength >= 10) {
    // Normalize gzip mtime[4..7] = 0 and OS[9] = 3 (Unix) for 100% deterministic SHA-256 across platforms
    gz[4] = 0
    gz[5] = 0
    gz[6] = 0
    gz[7] = 0
    gz[9] = 3
  }
  return new Uint8Array(gz)
}

export function extractPluginArchiveBytesToTempDir(
  archiveBytes: Uint8Array,
  maxUnpackedBytes: number = DEFAULT_MAX_PLUGIN_ARCHIVE_BYTES
): string {
  const rawBuf = Buffer.from(archiveBytes)
  const isGzip = rawBuf.byteLength >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
  const tarBuf = isGzip ? zlib.gunzipSync(rawBuf, { maxOutputLength: maxUnpackedBytes }) : rawBuf

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-swarm-unpack-"))
  try {
    let offset = 0
    let fileCount = 0
    let totalBytes = 0
    while (offset + TAR_BLOCK_BYTES <= tarBuf.byteLength) {
      const header = tarBuf.subarray(offset, offset + TAR_BLOCK_BYTES)
      offset += TAR_BLOCK_BYTES
      let allZero = true
      for (let i = 0; i < TAR_BLOCK_BYTES; i += 1) {
        if (header[i] !== 0) {
          allZero = false
          break
        }
      }
      if (allZero) break

      const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "")
      const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "")
      const combinedName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName
      const sizeStr = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim()
      const entrySize = sizeStr.length > 0 ? Number.parseInt(sizeStr, 8) : 0
      const typeFlag = header[156] ?? 0

      if (
        !Number.isSafeInteger(entrySize) ||
        entrySize < 0 ||
        offset + entrySize > tarBuf.byteLength
      ) {
        throw new SwarmPluginFetchError({
          code: "cache_staging_failed",
          message: "Corrupt tar entry size in fetched plugin archive."
        })
      }

      if (typeFlag === 0x35) {
        assertSafeRelativeArchivePath(combinedName.replace(/\/+$/, ""))
      } else if (typeFlag === 0 || typeFlag === 0x30) {
        fileCount += 1
        totalBytes += entrySize
        if (fileCount > MAX_ARCHIVE_FILES || totalBytes > maxUnpackedBytes) {
          throw new SwarmPluginFetchError({
            code: "archive_too_large",
            message: `Unpacked plugin archive exceeded bounds (${fileCount} files, ${totalBytes} bytes).`
          })
        }
        const safeRel = assertSafeRelativeArchivePath(combinedName)
        const dstPath = path.join(stagingDir, ...safeRel.split("/"))
        fs.mkdirSync(path.dirname(dstPath), { recursive: true, mode: 0o700 })
        fs.writeFileSync(dstPath, tarBuf.subarray(offset, offset + entrySize), { mode: 0o600 })
      } else {
        throw new SwarmPluginFetchError({
          code: "cache_staging_failed",
          message: `Forbidden tar entry typeflag (${typeFlag}) in plugin archive '${combinedName}'.`
        })
      }

      const padded = Math.ceil(entrySize / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES
      offset += padded
    }
    return stagingDir
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    throw err
  }
}

export function makeNodeLoopbackSafeHttpClient(): HttpClient.HttpClient {
  return HttpClient.make((request, url) =>
    Effect.tryPromise({
      try: () =>
        new Promise<HttpClientResponse.HttpClientResponse>((resolve, reject) => {
          const isHttps = url.protocol === "https:"
          const reqFn = isHttps ? https.request : http.request
          const headers: Record<string, string> = {}
          for (const [k, v] of Object.entries(request.headers)) {
            if (typeof v === "string") headers[k] = v
          }
          let bodyBytes: Uint8Array | undefined
          if (request.body._tag === "Uint8Array") {
            bodyBytes = request.body.body
            if (headers["content-length"] === undefined) {
              headers["content-length"] = String(bodyBytes.byteLength)
            }
          }
          const nodeReq = reqFn(
            {
              protocol: url.protocol,
              hostname: url.hostname,
              port: url.port ? Number(url.port) : isHttps ? 443 : 80,
              method: request.method,
              path: `${url.pathname}${url.search}`,
              headers,
              agent: false,
              timeout: HTTP_UPLOAD_TIMEOUT_MS
            },
            (nodeRes) => {
              const chunks: Array<Buffer> = []
              nodeRes.on("data", (chunk: Buffer) => {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
              })
              nodeRes.on("end", () => {
                const respHeaders = new Headers()
                for (const [hk, hv] of Object.entries(nodeRes.headers)) {
                  if (typeof hv === "string") respHeaders.set(hk, hv)
                  else if (Array.isArray(hv)) respHeaders.set(hk, hv.join(", "))
                }
                const webResp = new Response(Buffer.concat(chunks), {
                  status: nodeRes.statusCode ?? 502,
                  headers: respHeaders
                })
                resolve(HttpClientResponse.fromWeb(request, webResp))
              })
              nodeRes.on("error", reject)
            }
          )
          nodeReq.on("timeout", () => {
            nodeReq.destroy(new Error(`HTTP request timed out: ${url.toString()}`))
          })
          nodeReq.on("error", reject)
          if (bodyBytes && bodyBytes.byteLength > 0) {
            nodeReq.write(Buffer.from(bodyBytes))
          }
          nodeReq.end()
        }),
      catch: (err) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            cause: err,
            description: err instanceof Error ? err.message : String(err)
          })
        })
    })
  )
}

function defaultWsFactory(url: string): NostrFaceWebSocketLike {
  return new WebSocket(url) as unknown as NostrFaceWebSocketLike
}

function querySignedNipExtEventAsync(input: {
  readonly relayUrls: ReadonlyArray<string>
  readonly source: ParsedRemotePluginSource
  readonly wsFactory: NostrFaceWebSocketFactory
  readonly timeoutMs: number
}): Promise<SignedNostrEvent | undefined> {
  if (input.relayUrls.length === 0) {
    return Promise.resolve(undefined)
  }
  const filter: Record<string, unknown> = { kinds: [NIP_EXT_MANIFEST_KIND] }
  if (input.source.authorPubkey) {
    filter["authors"] = [input.source.authorPubkey]
  }
  if (input.source.dTag) {
    filter["#d"] = [input.source.dTag]
  }
  if (input.source.expectedReleaseDigest) {
    filter["#x"] = [input.source.expectedReleaseDigest]
  }
  if (input.source.expectedBep52Root) {
    filter["#btmh"] = [input.source.expectedBep52Root]
  }

  return new Promise((resolve) => {
    let bestEvent: SignedNostrEvent | undefined
    let closedCount = 0
    let settled = false
    const sockets: Array<{ readonly subId: string; readonly ws: NostrFaceWebSocketLike }> = []

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const { subId, ws } of sockets) {
        try {
          ws.send(JSON.stringify(["CLOSE", subId]))
        } catch {}
        try {
          ws.close()
        } catch {}
      }
      resolve(bestEvent)
    }

    const timer = setTimeout(finish, input.timeoutMs)
    timer.unref?.()

    for (let idx = 0; idx < input.relayUrls.length; idx += 1) {
      const relayUrl = input.relayUrls[idx]!.trim()
      const subId = `oa-ext-q-${idx}`
      let ws: NostrFaceWebSocketLike
      try {
        ws = input.wsFactory(relayUrl)
      } catch {
        closedCount += 1
        if (closedCount >= input.relayUrls.length) finish()
        continue
      }
      sockets.push({ subId, ws })

      const onOpen = () => {
        try {
          ws.send(JSON.stringify(["REQ", subId, filter]))
        } catch {
          closedCount += 1
          if (closedCount >= input.relayUrls.length) finish()
        }
      }
      const onMessage = (ev: { readonly data?: unknown }) => {
        try {
          const text = typeof ev.data === "string" ? ev.data : String(ev.data ?? "")
          const frame = JSON.parse(text) as unknown
          if (!Array.isArray(frame)) return
          if (
            frame[0] === "EVENT" &&
            frame[1] === subId &&
            typeof frame[2] === "object" &&
            frame[2] !== null
          ) {
            const cand = frame[2] as SignedNostrEvent
            if (cand.kind !== NIP_EXT_MANIFEST_KIND || !verifyNostrEvent(cand).ok) return
            const decoded = decodeNipExtWireV1Jcs(cand.content)
            if (decoded.recordKind !== "extension_manifest") return
            if (input.source.pluginId && decoded.pluginId !== input.source.pluginId) return
            if (
              input.source.authorPubkey &&
              cand.pubkey.toLowerCase() !== input.source.authorPubkey
            )
              return
            if (
              input.source.expectedReleaseDigest &&
              decoded.releaseDigest !== input.source.expectedReleaseDigest
            )
              return
            if (
              input.source.expectedBep52Root &&
              decoded.bep52InfohashV2 !== input.source.expectedBep52Root
            )
              return
            if (!bestEvent || cand.created_at > bestEvent.created_at) {
              bestEvent = cand
            }
          } else if (frame[0] === "EOSE" && frame[1] === subId) {
            closedCount += 1
            if (bestEvent || closedCount >= input.relayUrls.length) {
              finish()
            }
          }
        } catch {}
      }
      const onErrorOrClose = () => {
        closedCount += 1
        if (closedCount >= input.relayUrls.length) finish()
      }

      if (typeof ws.addEventListener === "function") {
        ws.addEventListener("open", onOpen)
        ws.addEventListener("message", onMessage)
        ws.addEventListener("error", onErrorOrClose)
        ws.addEventListener("close", onErrorOrClose)
      } else {
        ws.onopen = onOpen
        ws.onmessage = onMessage
        ws.onerror = onErrorOrClose
        ws.onclose = onErrorOrClose
      }
    }
  })
}

function publishEventsToRelayAsync(input: {
  readonly relayUrl: string
  readonly events: ReadonlyArray<SignedNostrEvent>
  readonly wsFactory: NostrFaceWebSocketFactory
  readonly timeoutMs: number
}): Promise<boolean> {
  return new Promise((resolve) => {
    let ackCount = 0
    let settled = false
    let ws: NostrFaceWebSocketLike | undefined
    const expectedIds = new Set(input.events.map((e) => e.id))

    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws?.close()
      } catch {}
      resolve(ok)
    }

    const timer = setTimeout(() => finish(ackCount >= expectedIds.size), input.timeoutMs)
    timer.unref?.()

    try {
      ws = input.wsFactory(input.relayUrl)
    } catch {
      finish(false)
      return
    }

    const onOpen = () => {
      try {
        for (const ev of input.events) {
          ws!.send(JSON.stringify(["EVENT", ev]))
        }
      } catch {
        finish(false)
      }
    }
    const onMessage = (msg: { readonly data?: unknown }) => {
      try {
        const raw = typeof msg.data === "string" ? msg.data : String(msg.data ?? "")
        const frame = JSON.parse(raw) as unknown
        if (
          Array.isArray(frame) &&
          frame[0] === "OK" &&
          typeof frame[1] === "string" &&
          expectedIds.has(frame[1]) &&
          frame[2] === true
        ) {
          ackCount += 1
          if (ackCount >= expectedIds.size) {
            finish(true)
          }
        }
      } catch {}
    }

    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("open", onOpen)
      ws.addEventListener("message", onMessage)
      ws.addEventListener("error", () => finish(false))
    } else {
      ws.onopen = onOpen
      ws.onmessage = onMessage
      ws.onerror = () => finish(false)
    }
  })
}

function uploadArchiveToBlossomServerAsync(
  baseUrl: string,
  releaseDigest: string,
  archiveBytes: Uint8Array
): Promise<string> {
  return new Promise((resolve, reject) => {
    const cleanBase = baseUrl.trim().replace(/\/+$/, "")
    const targetUrl = new URL(`${cleanBase}/${releaseDigest}`)
    const isHttps = targetUrl.protocol === "https:"
    const reqFn = isHttps ? https.request : http.request
    const bodyBuf = Buffer.from(archiveBytes)
    const req = reqFn(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80,
        method: "PUT",
        path: `${targetUrl.pathname}${targetUrl.search}`,
        headers: {
          "content-type": "application/gzip",
          "content-length": String(bodyBuf.byteLength),
          "x-sha-256": releaseDigest
        },
        agent: false,
        timeout: HTTP_UPLOAD_TIMEOUT_MS
      },
      (res) => {
        res.resume()
        res.on("end", () => {
          const code = res.statusCode ?? 502
          if (code >= 200 && code < 300) {
            resolve(cleanBase)
          } else {
            reject(new Error(`Blossom PUT ${targetUrl.toString()} returned HTTP ${code}.`))
          }
        })
      }
    )
    req.on("timeout", () => {
      req.destroy(new Error(`Blossom upload timed out for ${cleanBase}.`))
    })
    req.on("error", reject)
    req.write(bodyBuf)
    req.end()
  })
}

function resolveEffectiveRelayList(explicitRelays?: ReadonlyArray<string>): ReadonlyArray<string> {
  const out = new Set<string>()
  for (const r of explicitRelays ?? []) {
    if (r.trim()) out.add(r.trim())
  }
  const envRelays = process.env["PSIONIC_PLUGIN_RELAYS"]?.trim() ?? ""
  if (envRelays) {
    for (const r of envRelays.split(/[,\s]+/)) {
      if (r.trim()) out.add(r.trim())
    }
  }
  return [...out]
}

function resolveEffectiveBlossomList(
  explicitBlossom?: ReadonlyArray<string>
): ReadonlyArray<string> {
  const out = new Set<string>()
  for (const b of explicitBlossom ?? []) {
    if (b.trim()) out.add(b.trim().replace(/\/+$/, ""))
  }
  const envBlossom = process.env["PSIONIC_BLOSSOM_URLS"]?.trim() ?? ""
  if (envBlossom) {
    for (const b of envBlossom.split(/[,\s]+/)) {
      if (b.trim()) out.add(b.trim().replace(/\/+$/, ""))
    }
  }
  return [...out]
}

export const publishPluginDirectoryEffect = (
  pluginDir: string,
  options: PublishPluginDirectoryOptions = {}
): Effect.Effect<PublishPluginDirectoryResult, SwarmPluginFetchError> =>
  Effect.gen(function* () {
    const resolvedDir = path.resolve(pluginDir)
    const manifestPath = resolvePluginManifestPath(resolvedDir)
    if (!manifestPath) {
      return yield* new SwarmPluginFetchError({
        code: "invalid_manifest",
        message: `No openagents-plugin.json found in '${resolvedDir}'.`
      })
    }
    const manifest = yield* Effect.try({
      try: () => loadPluginManifestFile(manifestPath, { allowLegacyV1: false }),
      catch: (err) =>
        new SwarmPluginFetchError({
          code: "invalid_manifest",
          message: err instanceof Error ? err.message : String(err)
        })
    })
    const directoryReleaseDigest = yield* Effect.try({
      try: () => computeDirectoryReleaseDigest(resolvedDir).releaseDigest,
      catch: (err) =>
        new SwarmPluginFetchError({
          code: "invalid_manifest",
          message: err instanceof Error ? err.message : String(err)
        })
    })
    const archiveBytes = yield* Effect.try({
      try: () => packPluginDirectoryToArchiveBytes(resolvedDir),
      catch: (err) =>
        err instanceof SwarmPluginFetchError
          ? err
          : new SwarmPluginFetchError({
              code: "seeding_failed",
              message: err instanceof Error ? err.message : String(err)
            })
    })
    const archiveReleaseDigest = sha256Hex(archiveBytes)
    const bep52PiecesRoot = computeBep52PiecesRootHex(archiveBytes)

    const relayUrls = resolveEffectiveRelayList(options.relayUrls)
    const blossomUrls = resolveEffectiveBlossomList(options.blossomUrls)
    const liveExternalAllowed = process.env["OA_LIVE_NOSTR_PUBLISH"] === "1"

    for (const url of [...relayUrls, ...blossomUrls]) {
      if (!isLoopbackUrlString(url) && !liveExternalAllowed) {
        return yield* new SwarmPluginFetchError({
          code: "seeding_failed",
          source: url,
          message: `External publish target '${url}' requires OA_LIVE_NOSTR_PUBLISH=1 (loopback relays/Blossom servers are always allowed).`
        })
      }
    }

    const nostrPriv =
      options.nostrPrivateKeyHex?.trim().toLowerCase() ||
      process.env["PSIONIC_NOSTR_PRIVKEY_HEX"]?.trim().toLowerCase() ||
      sha256Hex(Buffer.from(`psionic-nip-ext-dev-publisher-seed:${manifest.pluginId}`, "utf8"))

    const ed25519Seed =
      options.ed25519PrivateSeedHex?.trim().toLowerCase() ||
      process.env["PSIONIC_PLUGIN_ED25519_SEED_HEX"]?.trim().toLowerCase() ||
      undefined

    const uploadedBlossomUrls: Array<string> = []
    for (const blossomBase of blossomUrls) {
      const uploaded = yield* Effect.tryPromise({
        try: () =>
          uploadArchiveToBlossomServerAsync(blossomBase, archiveReleaseDigest, archiveBytes),
        catch: (err) =>
          new SwarmPluginFetchError({
            code: "seeding_failed",
            releaseDigest: archiveReleaseDigest,
            source: blossomBase,
            message: err instanceof Error ? err.message : String(err)
          })
      })
      uploadedBlossomUrls.push(uploaded)
    }

    const createdAt = Math.max(
      1,
      Math.trunc(options.createdAtSec ?? Math.floor(Date.now() / 1_000))
    )
    const prepared = yield* seedPluginArchiveToSwarmEffect(
      {
        pluginId: manifest.pluginId,
        version: manifest.version,
        trustTier: manifest.trustTier,
        manifestDigest: directoryReleaseDigest,
        archiveBytes,
        blossomUrls: uploadedBlossomUrls.length > 0 ? uploadedBlossomUrls : blossomUrls,
        nostrPrivateKeyHex: nostrPriv,
        ...(ed25519Seed ? { ed25519PrivateSeedHex: ed25519Seed } : {}),
        createdAt
      },
      options.seederDriver
    )

    const wsFactory = options.webSocketFactory ?? defaultWsFactory
    const timeoutMs = options.timeoutMs ?? RELAY_RPC_TIMEOUT_MS
    const publishedRelays: Array<string> = []

    for (const relayUrl of relayUrls) {
      const ok = yield* Effect.tryPromise({
        try: () =>
          publishEventsToRelayAsync({
            relayUrl,
            events: [prepared.nip35TorrentEvent, prepared.signedNipExtEvent],
            wsFactory,
            timeoutMs
          }),
        catch: (err) =>
          new SwarmPluginFetchError({
            code: "seeding_failed",
            releaseDigest: archiveReleaseDigest,
            source: relayUrl,
            message: err instanceof Error ? err.message : String(err)
          })
      })
      if (!ok) {
        return yield* new SwarmPluginFetchError({
          code: "seeding_failed",
          releaseDigest: archiveReleaseDigest,
          source: relayUrl,
          message: `Relay '${relayUrl}' did not acknowledge NIP-EXT kind:3184 publish within ${timeoutMs}ms.`
        })
      }
      publishedRelays.push(relayUrl)
    }

    return {
      pluginId: manifest.pluginId,
      version: manifest.version,
      directoryReleaseDigest,
      archiveReleaseDigest,
      bep52PiecesRoot,
      archiveByteLength: archiveBytes.byteLength,
      nipExtCoord: `3184:${prepared.nipExtManifest.pubkey}:${prepared.nipExtManifest.dTag}`,
      prepared,
      uploadedBlossomUrls,
      publishedRelays
    }
  })

export const installRemoteSwarmPluginEffect = (
  source: string,
  options: InstallRemoteSwarmPluginOptions = {}
): Effect.Effect<
  InstallRemoteSwarmPluginResult,
  SwarmPluginFetchError | PluginWireValidationError
> =>
  Effect.gen(function* () {
    const parsedSource = yield* Effect.try({
      try: () => parseRemoteSwarmPluginSource(source),
      catch: (err) =>
        err instanceof SwarmPluginFetchError
          ? err
          : new SwarmPluginFetchError({
              code: "invalid_manifest",
              source,
              message: err instanceof Error ? err.message : String(err)
            })
    })

    const relayUrls = resolveEffectiveRelayList(options.relayUrls)
    const blossomUrls = resolveEffectiveBlossomList(options.blossomUrls)
    const wsFactory = options.webSocketFactory ?? defaultWsFactory
    const timeoutMs = options.timeoutMs ?? RELAY_RPC_TIMEOUT_MS

    const discoveredEvent =
      options.signedNipExtEvent ??
      (yield* Effect.tryPromise({
        try: () =>
          querySignedNipExtEventAsync({
            relayUrls,
            source: parsedSource,
            wsFactory,
            timeoutMs
          }),
        catch: (err) =>
          new SwarmPluginFetchError({
            code: "nostr_event_invalid",
            source,
            message: err instanceof Error ? err.message : String(err)
          })
      }))

    let decodedManifest: NipExtExtensionManifestV1 | null = null
    if (discoveredEvent) {
      const sigOk = verifyNostrEvent(discoveredEvent)
      if (!sigOk.ok) {
        return yield* new SwarmPluginFetchError({
          code: "nostr_event_invalid",
          source,
          message: `Discovered kind:3184 event failed BIP-340 signature verification: ${sigOk.reason}`
        })
      }
      const wire = decodeNipExtWireV1Jcs(discoveredEvent.content)
      if (wire.recordKind !== "extension_manifest") {
        return yield* new SwarmPluginFetchError({
          code: "invalid_manifest",
          source,
          message: "Discovered kind:3184 event did not contain an extension_manifest record."
        })
      }
      decodedManifest = wire
    }

    const releaseDigest = parsedSource.expectedReleaseDigest ?? decodedManifest?.releaseDigest ?? ""
    if (!isNonZeroLowerHex64(releaseDigest)) {
      return yield* new SwarmPluginFetchError({
        code: "all_sources_exhausted",
        source,
        message: `Could not resolve a verified 64-hex releaseDigest for '${source}' across ${relayUrls.length} configured relay(s).`
      })
    }

    const httpClient = options.httpClient ?? makeNodeLoopbackSafeHttpClient()
    const hasOuterSigPair =
      Boolean(options.expectedEd25519SignerPubkey) && Boolean(decodedManifest?.signatureEd25519)
    const verifiedArchive = yield* fetchPluginArchiveEffect({
      releaseDigest,
      ...(decodedManifest ? { nipExtManifest: decodedManifest } : {}),
      ...(discoveredEvent ? { signedNipExtEvent: discoveredEvent } : {}),
      blossomMirrorBaseUrls: blossomUrls,
      expectedEd25519SignerPubkey: hasOuterSigPair
        ? (options.expectedEd25519SignerPubkey ?? null)
        : null,
      signatureEd25519: hasOuterSigPair ? (decodedManifest?.signatureEd25519 ?? null) : null,
      expectedBep52PiecesRoot:
        parsedSource.expectedBep52Root ?? decodedManifest?.bep52InfohashV2 ?? null,
      ...(parsedSource.expectedBep52Root
        ? {
            pinnedSwarmLocator: {
              piecesRoot: parsedSource.expectedBep52Root,
              infohashV2: parsedSource.expectedBep52Root
            }
          }
        : {}),
      ...(relayUrls.length > 0
        ? {
            nostrFaceOptions: {
              relays: relayUrls,
              webSocketFactory: wsFactory,
              timeoutMs
            }
          }
        : {}),
      swarmPeerDriver: options.swarmPeerDriver
    }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient))

    const nipExtCoord =
      options.nipExtCoord ??
      (decodedManifest ? `3184:${decodedManifest.pubkey}:${decodedManifest.dTag}` : null)

    const unpackedDir = yield* Effect.try({
      try: () => extractPluginArchiveBytesToTempDir(verifiedArchive.bytes),
      catch: (err) =>
        err instanceof SwarmPluginFetchError
          ? err
          : new SwarmPluginFetchError({
              code: "cache_staging_failed",
              releaseDigest,
              message: err instanceof Error ? err.message : String(err)
            })
    })

    const installed = yield* Effect.try({
      try: () => {
        const innerManifestPath = resolvePluginManifestPath(unpackedDir)
        const innerManifest = innerManifestPath
          ? loadPluginManifestFile(innerManifestPath, { allowLegacyV1: true })
          : undefined
        if (!innerManifest) {
          throw new SwarmPluginFetchError({
            code: "invalid_manifest",
            releaseDigest,
            message: "Fetched swarm archive does not contain an openagents-plugin.json manifest."
          })
        }
        if (decodedManifest && innerManifest.pluginId !== decodedManifest.pluginId) {
          throw new SwarmPluginFetchError({
            code: "invalid_manifest",
            releaseDigest,
            message: `Archive inner pluginId '${innerManifest.pluginId}' does not match NIP-EXT kind:3184 pluginId '${decodedManifest.pluginId}'.`
          })
        }

        const computedInner = computeDirectoryReleaseDigest(unpackedDir)
        if (
          decodedManifest &&
          isNonZeroLowerHex64(decodedManifest.manifestDigest) &&
          computedInner.releaseDigest !== decodedManifest.manifestDigest.toLowerCase()
        ) {
          throw new SwarmPluginFetchError({
            code: "digest_mismatch",
            releaseDigest,
            message: `Unpacked directory releaseDigest '${computedInner.releaseDigest}' does not match NIP-EXT manifestDigest '${decodedManifest.manifestDigest}'.`
          })
        }

        const requireSig = options.requireSignatureForRemoteOrigin ?? true
        const cleanExpectedSigner = options.expectedEd25519SignerPubkey?.trim().toLowerCase()
        const cleanInnerSigner = innerManifest.signerPubkey?.trim().toLowerCase() ?? ""

        if (cleanExpectedSigner) {
          if (
            !isNonZeroLowerHex64(cleanExpectedSigner) ||
            cleanInnerSigner !== cleanExpectedSigner
          ) {
            throw new SwarmPluginFetchError({
              code: "ed25519_signature_invalid",
              releaseDigest,
              message: `Inner manifest signerPubkey '${cleanInnerSigner || "none"}' does not match --expected-signer '${cleanExpectedSigner}'.`
            })
          }
        }

        if (requireSig || cleanExpectedSigner || innerManifest.signatureEd25519) {
          if (
            !isNonZeroLowerHex64(cleanInnerSigner) ||
            !innerManifest.signatureEd25519 ||
            !verifyPluginEd25519Signature(
              computedInner.releaseDigest,
              cleanInnerSigner,
              innerManifest.signatureEd25519
            )
          ) {
            throw new SwarmPluginFetchError({
              code: "ed25519_signature_invalid",
              releaseDigest,
              message:
                "Unpacked openagents-plugin.json failed Ed25519 signature verification over directoryReleaseDigest."
            })
          }
        }

        if (decodedManifest?.signatureEd25519) {
          const outerSigner = cleanExpectedSigner || cleanInnerSigner
          if (
            !isNonZeroLowerHex64(outerSigner) ||
            !verifySwarmReleaseEd25519(
              verifiedArchive.releaseDigest,
              outerSigner,
              decodedManifest.signatureEd25519
            )
          ) {
            throw new SwarmPluginFetchError({
              code: "ed25519_signature_invalid",
              releaseDigest,
              message:
                "NIP-EXT kind:3184 archive signatureEd25519 failed verification against expected Ed25519 signer."
            })
          }
        }

        const trustedSigners = new Set<string>(
          options.trustedFirstPartySigners ?? DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS
        )
        const existingInstalledSigner = loadHostTrustLedger(options)
          .installed[innerManifest.pluginId]?.signerPubkey?.trim()
          .toLowerCase()
        const hasCryptographicPin =
          Boolean(cleanExpectedSigner) ||
          Boolean(parsedSource.authorPubkey) ||
          Boolean(parsedSource.expectedReleaseDigest) ||
          Boolean(parsedSource.expectedBep52Root) ||
          (Boolean(existingInstalledSigner) && existingInstalledSigner === cleanInnerSigner)

        let pinnedSwarmSigner = false
        if (cleanExpectedSigner) {
          trustedSigners.add(cleanExpectedSigner)
          pinnedSwarmSigner = true
        } else if (
          options.trustedFirstPartySigners === undefined &&
          hasCryptographicPin &&
          isNonZeroLowerHex64(cleanInnerSigner) &&
          Boolean(innerManifest.signatureEd25519)
        ) {
          trustedSigners.add(cleanInnerSigner)
          pinnedSwarmSigner = true
        }

        return installPluginFromDirectory(unpackedDir, {
          ...options,
          origin: "swarm",
          requireSignatureForRemoteOrigin: requireSig,
          trustedFirstPartySigners: trustedSigners,
          ...(pinnedSwarmSigner ? { pinnedSwarmSigner: true } : {}),
          ...(nipExtCoord ? { nipExtCoord } : {})
        })
      },
      catch: (err) =>
        err instanceof SwarmPluginFetchError
          ? err
          : new SwarmPluginFetchError({
              code: "cache_staging_failed",
              releaseDigest,
              message: err instanceof Error ? err.message : String(err)
            })
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fs.rmSync(unpackedDir, { recursive: true, force: true })
        })
      )
    )

    return {
      installed,
      verifiedArchive,
      nipExtManifest: decodedManifest,
      nipExtCoord
    }
  })
