/**
 * Stage 6 (`PLG-06`, `#14933`) — Content-Addressed Blossom + Coax PirateFace (`BEP-52`) /
 * NostrFace (`NIP-35` `kind:2003`) Plugin Archive Fetcher & Seeder.
 *
 * Enforces (`SPEC.md` §2.7):
 *   1. Distributes and fetches immutable `NIP-EXT` (`kind:3184`) plugin/knowledge archives by
 *      `releaseDigest` (`SHA-256`) and BitTorrent v2 (`BEP-52`) 16 KiB Merkle root across Blossom
 *      HTTP mirrors and PirateFace + NostrFace P2P swarms.
 *   2. Applies the exact same cryptographic verification gate (`SHA-256 === releaseDigest`,
 *      BEP-52 `piecesRoot` Merkle tree check, and Ed25519 / BIP-340 signature verification) across
 *      Blossom HTTP mirrors, BEP-19 WebSeeds, and BEP-52 swarm peers before staging into disk cache.
 *   3. Emits signed `NIP-35` (`kind:2003`) + `NIP-EXT` (`kind:3184`) swarm announcements so
 *      Earn-Mode Desktop/Pylon nodes seed verified capability bundles alongside model weights.
 *
 * Zero `FORBIDDEN_BUNDLE_STRINGS`, zero raw `fetch()`, zero `fs.*Sync`, zero plain `Error` classes.
 */
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  getPublicKeyHex,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  NIP_EXT_MANIFEST_KIND,
  NIP_EXT_V1_SCHEMA,
  PluginWireValidationError,
  encodeNipExtWireV1Jcs,
  isNonZeroLowerHex64,
  isValidPluginId,
  isValidSemver,
  validateNipExtWireV1,
  type NipExtExtensionManifestV1,
  type PluginTrustTier
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  MODULAR_MANIFEST_KIND,
  MODULAR_MANIFEST_SCHEMA_ID,
  MODULAR_MAX_CARTRIDGE_BYTES,
  MODULAR_MAX_ENGRAM_BYTES,
  MODULAR_MAX_EXACT_BYTES,
  ModularManifestWireError,
  buildModularKind30212Tags,
  decodeModularManifestEvent,
  encodeModularManifestJcs,
  packMinimalZct1BinaryCore,
  packZeg1BinaryCore,
  validateModularManifest,
  verifyZct1BinaryCore,
  verifyZeg1BinaryCore,
  type CalibratedCartridgeManifestV1,
  type ExactModularManifestV1,
  type MemoryEngramManifestV1,
  type ModularManifestV1,
  type ModularModuleClass
} from "@openagentsinc/shared/modular-span-bridge.ts"
import { bytesToHex, sha256Bytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import * as Schema from "effect/Schema"
import type { SwarmLocator } from "../sidecars/catalog.ts"
import {
  DEFAULT_NOSTRFACE_TRACKERS,
  NOSTRFACE_MODEL_KIND,
  parseNostrFaceKind2003Event,
  queryNostrFaceModelListings,
  type NostrFaceLookupOptions,
  type NostrFaceModelListing
} from "../sidecars/nostrfaceClient.ts"
import { PirateFaceClient } from "../sidecars/piratefaceClient.ts"

export const BEP52_BLOCK_BYTES = 16_384 as const
export const DEFAULT_MAX_PLUGIN_ARCHIVE_BYTES = 64 * 1024 * 1024 // 64 MiB
export const MAX_PARALLEL_PLUGIN_ARCHIVE_DOWNLOADS = 8 as const
export const DEFAULT_MAX_BATCH_PLUGIN_ARCHIVE_BYTES = 16 * 1024 * 1024 // 16 MiB

// RFC 8410 ASN.1 DER prefixes for raw 32-byte Ed25519 keys (byte-identical with `blobStore.ts`)
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex")
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")

export class SwarmPluginFetchError extends Schema.TaggedError<SwarmPluginFetchError>()(
  "SwarmPluginFetchError",
  {
    code: Schema.Literals([
      "invalid_release_digest",
      "invalid_manifest",
      "nostr_event_invalid",
      "archive_too_large",
      "batch_byte_ceiling_exceeded",
      "digest_mismatch",
      "bep52_merkle_mismatch",
      "ed25519_signature_invalid",
      "invalid_modular_blob",
      "trunk_pin_mismatch",
      "bpe_pin_mismatch",
      "exposure_seal_invalid",
      "disallowed_license",
      "all_sources_exhausted",
      "cache_staging_failed",
      "seeding_failed"
    ]),
    releaseDigest: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export type VerifiedArchiveSourceKind = "blossom_http" | "pirateface_webseed" | "bep52_swarm_peer"

export interface SwarmBep52PeerTransferRequest {
  readonly releaseDigest: string
  readonly locator: SwarmLocator
  readonly expectedBep52PiecesRoot?: string | undefined
  readonly trackers: ReadonlyArray<string>
}

export interface SwarmBep52PeerTransferDriver {
  readonly downloadFromSwarmPeer: (
    request: SwarmBep52PeerTransferRequest
  ) => Effect.Effect<Uint8Array, SwarmPluginFetchError> | Promise<Uint8Array> | Uint8Array
}

export interface SwarmPluginSeederDriver {
  readonly announceAndSeedArchive: (input: {
    readonly pluginId: string
    readonly version: string
    readonly archiveFileName: string
    readonly archiveBytes: Uint8Array
    readonly releaseDigest: string
    readonly bep52PiecesRoot: string
    readonly nip35Event: SignedNostrEvent
    readonly nipExtManifest: NipExtExtensionManifestV1
  }) => Effect.Effect<void, SwarmPluginFetchError> | Promise<void> | void
}

export interface FetchPluginArchiveInput {
  readonly releaseDigest: string
  readonly nipExtManifest?: NipExtExtensionManifestV1 | undefined
  readonly signedNipExtEvent?: SignedNostrEvent | undefined
  /** Base URLs of Blossom mirrors (injected via config — never hardcoded). */
  readonly blossomMirrorBaseUrls?: ReadonlyArray<string> | undefined
  /** Expected 64-hex Ed25519 public key when enforcing mandatory release signing. */
  readonly expectedEd25519SignerPubkey?: string | null | undefined
  readonly signatureEd25519?: string | null | undefined
  readonly expectedBep52PiecesRoot?: string | null | undefined
  readonly pinnedSwarmLocator?: SwarmLocator | undefined
  readonly pirateFaceClient?: PirateFaceClient | undefined
  readonly nostrFaceOptions?: NostrFaceLookupOptions | undefined
  readonly swarmPeerDriver?: SwarmBep52PeerTransferDriver | undefined
  readonly blobCacheDir?: string | undefined
  readonly maxArchiveBytes?: number | undefined
}

export interface VerifiedPluginArchiveResult {
  readonly releaseDigest: string
  readonly bep52PiecesRoot: string
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly sourceKind: VerifiedArchiveSourceKind
  readonly sourceDescriptor: string
  readonly ed25519Verified: boolean
  readonly stagedCachePath: string | null
  readonly attemptedSources: ReadonlyArray<string>
}

/**
 * Computes the exact BitTorrent v2 (`BEP-52`) 16 KiB (`16,384`-byte) block SHA-256 Merkle root
 * (`pieces root` / `btmh:1220<hex64>`).
 */
export function computeBep52PiecesRootHex(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) {
    return "0".repeat(64)
  }

  const leaves: Array<Uint8Array> = []
  for (let offset = 0; offset < bytes.byteLength; offset += BEP52_BLOCK_BYTES) {
    const end = Math.min(offset + BEP52_BLOCK_BYTES, bytes.byteLength)
    leaves.push(sha256Bytes(bytes.subarray(offset, end)))
  }

  if (leaves.length === 1) {
    return bytesToHex(leaves[0]!)
  }

  let targetPowerOfTwo = 1
  while (targetPowerOfTwo < leaves.length) {
    targetPowerOfTwo <<= 1
  }
  const zeroHash32 = new Uint8Array(32)
  while (leaves.length < targetPowerOfTwo) {
    leaves.push(zeroHash32)
  }

  let level = leaves
  while (level.length > 1) {
    const nextLevel: Array<Uint8Array> = []
    for (let i = 0; i < level.length; i += 2) {
      nextLevel.push(sha256Bytes(level[i]!, level[i + 1]!))
    }
    level = nextLevel
  }
  return bytesToHex(level[0]!)
}

/**
 * Generates an Ed25519 keypair from CSPRNG 32-byte seed without blocking `*Sync` calls.
 */
export function generateSwarmEd25519Keypair(seed32Override?: Uint8Array): {
  readonly signerPubkeyHex: string
  readonly privateSeedHex: string
} {
  const seed =
    seed32Override && seed32Override.byteLength === 32
      ? Buffer.from(seed32Override)
      : crypto.randomBytes(32)
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, seed])
  const privKey = crypto.createPrivateKey({ key: pkcs8Der, format: "der", type: "pkcs8" })
  const pubKey = crypto.createPublicKey(privKey)
  const spkiDer = pubKey.export({ format: "der", type: "spki" })
  const rawPub = spkiDer.subarray(spkiDer.length - 32).toString("hex")
  return {
    signerPubkeyHex: rawPub,
    privateSeedHex: seed.toString("hex")
  }
}

/**
 * Signs `releaseDigest` (`64-hex`) with raw `privateSeedHex` (`64-hex`) using the exact
 * `Buffer.from(releaseDigest, "utf8")` convention shared with M1 `blobStore.ts`.
 */
export function signSwarmReleaseDigestEd25519(
  releaseDigest: string,
  privateSeedHex: string
): string {
  const cleanDigest = releaseDigest.trim().toLowerCase()
  const cleanSeed = privateSeedHex.trim().toLowerCase()
  if (!isNonZeroLowerHex64(cleanDigest) || !isNonZeroLowerHex64(cleanSeed)) {
    throw new SwarmPluginFetchError({
      code: "ed25519_signature_invalid",
      releaseDigest,
      message: "Ed25519 signing requires non-zero 64-hex releaseDigest and privateSeedHex."
    })
  }
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(cleanSeed, "hex")])
  const privKey = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" })
  return crypto.sign(null, Buffer.from(cleanDigest, "utf8"), privKey).toString("hex")
}

export function verifySwarmReleaseEd25519(
  releaseDigest: string,
  signerPubkeyHex: string,
  signatureEd25519Hex: string
): boolean {
  const cleanDigest = releaseDigest.trim().toLowerCase()
  const cleanPub = signerPubkeyHex.trim().toLowerCase()
  const cleanSig = signatureEd25519Hex.trim().toLowerCase()
  if (
    !isNonZeroLowerHex64(cleanDigest) ||
    !isNonZeroLowerHex64(cleanPub) ||
    !/^[0-9a-f]{128}$/.test(cleanSig)
  ) {
    return false
  }
  try {
    const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(cleanPub, "hex")])
    const pubKey = crypto.createPublicKey({ key: spkiDer, format: "der", type: "spki" })
    return crypto.verify(
      null,
      Buffer.from(cleanDigest, "utf8"),
      pubKey,
      Buffer.from(cleanSig, "hex")
    )
  } catch {
    return false
  }
}

/**
 * Single canonical verification gate applied identically to Blossom HTTP responses,
 * BEP-19 WebSeeds, and BEP-52 BitTorrent v2 swarm peers.
 */
export function verifyFetchedPluginArchiveBytes(input: {
  readonly bytes: Uint8Array
  readonly expectedReleaseDigest: string
  readonly sourceDescriptor: string
  readonly expectedBep52PiecesRoot?: string | null | undefined
  readonly expectedEd25519SignerPubkey?: string | null | undefined
  readonly signatureEd25519?: string | null | undefined
  readonly maxArchiveBytes?: number | undefined
}): {
  readonly releaseDigest: string
  readonly bep52PiecesRoot: string
  readonly ed25519Verified: boolean
} {
  const expectedDigest = input.expectedReleaseDigest.trim().toLowerCase()
  if (!isNonZeroLowerHex64(expectedDigest)) {
    throw new SwarmPluginFetchError({
      code: "invalid_release_digest",
      releaseDigest: input.expectedReleaseDigest,
      source: input.sourceDescriptor,
      message: "expectedReleaseDigest must be a non-zero lowercase 64-hex SHA-256 digest."
    })
  }

  const maxBytes = input.maxArchiveBytes ?? DEFAULT_MAX_PLUGIN_ARCHIVE_BYTES
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > maxBytes) {
    throw new SwarmPluginFetchError({
      code: "archive_too_large",
      releaseDigest: expectedDigest,
      source: input.sourceDescriptor,
      message: `Plugin archive byteLength (${input.bytes.byteLength}) out of allowed bounds 1..${maxBytes}.`
    })
  }

  const actualSha256 = sha256Hex(input.bytes)
  if (actualSha256 !== expectedDigest) {
    throw new SwarmPluginFetchError({
      code: "digest_mismatch",
      releaseDigest: expectedDigest,
      source: input.sourceDescriptor,
      message: `Archive SHA-256 mismatch from ${input.sourceDescriptor}: expected ${expectedDigest}, got ${actualSha256}.`
    })
  }

  const bep52PiecesRoot = computeBep52PiecesRootHex(input.bytes)
  if (input.expectedBep52PiecesRoot != null && input.expectedBep52PiecesRoot.trim() !== "") {
    const cleanRoot = input.expectedBep52PiecesRoot.trim().toLowerCase()
    if (cleanRoot !== bep52PiecesRoot) {
      throw new SwarmPluginFetchError({
        code: "bep52_merkle_mismatch",
        releaseDigest: expectedDigest,
        source: input.sourceDescriptor,
        message: `BEP-52 Merkle piecesRoot mismatch from ${input.sourceDescriptor}: expected ${cleanRoot}, got ${bep52PiecesRoot}.`
      })
    }
  }

  const signerPub = input.expectedEd25519SignerPubkey ?? null
  const sigHex = input.signatureEd25519 ?? null
  let ed25519Verified = false

  if (signerPub !== null || sigHex !== null) {
    if (
      signerPub === null ||
      sigHex === null ||
      !verifySwarmReleaseEd25519(expectedDigest, signerPub, sigHex)
    ) {
      throw new SwarmPluginFetchError({
        code: "ed25519_signature_invalid",
        releaseDigest: expectedDigest,
        source: input.sourceDescriptor,
        message: `Ed25519 release signature verification failed for ${expectedDigest} from ${input.sourceDescriptor}.`
      })
    }
    ed25519Verified = true
  }

  return {
    releaseDigest: expectedDigest,
    bep52PiecesRoot,
    ed25519Verified
  }
}

function normalizeBlossomCandidateUrls(
  releaseDigest: string,
  manifestUrls: ReadonlyArray<string>,
  mirrorBases: ReadonlyArray<string>
): ReadonlyArray<string> {
  const urls: Array<string> = []
  const seen = new Set<string>()
  const pushSafe = (raw: string): void => {
    const trimmed = raw.trim()
    if (!trimmed) return
    try {
      const parsed = new URL(trimmed)
      if (parsed.username || parsed.password) return
      const isHttps = parsed.protocol === "https:"
      const isLoopbackHttp =
        parsed.protocol === "http:" &&
        (parsed.hostname === "127.0.0.1" ||
          parsed.hostname === "localhost" ||
          parsed.hostname === "[::1]")
      if (!isHttps && !isLoopbackHttp) return
      const normalized = parsed.toString()
      if (!seen.has(normalized)) {
        seen.add(normalized)
        urls.push(normalized)
      }
    } catch (err) {
      recordNonFatalError("swarmFetcher.parseBlossomUrl", err)
    }
  }

  for (const direct of manifestUrls) {
    pushSafe(direct)
  }
  for (const base of mirrorBases) {
    const cleanBase = base.trim().replace(/\/+$/, "")
    if (cleanBase) {
      pushSafe(`${cleanBase}/${releaseDigest}`)
    }
  }
  return urls
}

const downloadHttpBytesEffect = (
  url: string,
  maxBytes: number
): Effect.Effect<Uint8Array, SwarmPluginFetchError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const req = HttpClientRequest.get(url, {
      headers: { accept: "application/octet-stream, application/x-tar, */*" }
    })
    const res = yield* client.execute(req).pipe(
      Effect.mapError(
        (err) =>
          new SwarmPluginFetchError({
            code: "all_sources_exhausted",
            source: url,
            message: `HTTP GET failed for ${url}: ${String(err)}`
          })
      )
    )
    if (res.status < 200 || res.status >= 300) {
      return yield* new SwarmPluginFetchError({
        code: "all_sources_exhausted",
        source: url,
        message: `HTTP ${res.status} from ${url}`
      })
    }
    const arrayBuf = yield* res.arrayBuffer.pipe(
      Effect.mapError(
        (err) =>
          new SwarmPluginFetchError({
            code: "all_sources_exhausted",
            source: url,
            message: `Failed reading response body from ${url}: ${String(err)}`
          })
      )
    )
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > maxBytes) {
      return yield* new SwarmPluginFetchError({
        code: "archive_too_large",
        source: url,
        message: `HTTP payload size (${arrayBuf.byteLength}) from ${url} outside 1..${maxBytes}.`
      })
    }
    return new Uint8Array(arrayBuf)
  })

const stageVerifiedArchiveToDiskEffect = (
  blobCacheDir: string,
  releaseDigest: string,
  bytes: Uint8Array
): Effect.Effect<string, SwarmPluginFetchError> =>
  Effect.tryPromise({
    try: async () => {
      await fsp.mkdir(blobCacheDir, { recursive: true, mode: 0o700 })
      const finalPath = path.join(blobCacheDir, `${releaseDigest}.bundle`)
      const tmpPath = `${finalPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
      await fsp.writeFile(tmpPath, bytes, { mode: 0o600 })
      await fsp.rename(tmpPath, finalPath)
      return finalPath
    },
    catch: (err) =>
      new SwarmPluginFetchError({
        code: "cache_staging_failed",
        releaseDigest,
        message: `Failed staging verified plugin archive to ${blobCacheDir}: ${err instanceof Error ? err.message : String(err)}`
      })
  })

const resolvePluginSwarmLocatorEffect = (input: {
  readonly releaseDigest: string
  readonly manifest?: NipExtExtensionManifestV1 | undefined
  readonly pinnedLocator?: SwarmLocator | undefined
  readonly pirateFaceClient?: PirateFaceClient | undefined
  readonly nostrFaceOptions?: NostrFaceLookupOptions | undefined
}): Effect.Effect<
  {
    readonly locator: SwarmLocator | null
    readonly webSeeds: ReadonlyArray<string>
    readonly trackers: ReadonlyArray<string>
  },
  never
> =>
  Effect.gen(function* () {
    if (input.pinnedLocator?.piecesRoot && isNonZeroLowerHex64(input.pinnedLocator.piecesRoot)) {
      return {
        locator: input.pinnedLocator,
        webSeeds: [],
        trackers: [...DEFAULT_NOSTRFACE_TRACKERS]
      }
    }

    // Tier 1: PirateFace (`BEP-52`) lookup by SHA-256
    if (input.pirateFaceClient) {
      const pf = input.pirateFaceClient
      const pfLookup = yield* Effect.result(
        Effect.tryPromise(async () => {
          const bySha = await pf.lookupBySha256([input.releaseDigest])
          const first = (bySha[input.releaseDigest] ?? [])[0]
          if (!first || !isNonZeroLowerHex64(first.root.toLowerCase())) {
            return null
          }
          const piecesRoot = first.root.toLowerCase()
          const swarmDetail = await pf.lookupFileSwarm(piecesRoot).catch((err) => {
            recordNonFatalError("swarmFetcher.lookupFileSwarm", err)
            return null
          })
          const locator: SwarmLocator = {
            piecesRoot,
            ...(swarmDetail?.infohashV2 ? { infohashV2: swarmDetail.infohashV2 } : {}),
            ...(first.infohash ? { repoInfohashV1: first.infohash.toLowerCase() } : {}),
            ...(first.path ? { pathInRepoTorrent: first.path } : {})
          }
          return {
            locator,
            webSeeds: swarmDetail?.webSeeds ?? []
          }
        })
      )
      if (pfLookup._tag === "Success" && pfLookup.success !== null) {
        return {
          locator: pfLookup.success.locator,
          webSeeds: pfLookup.success.webSeeds,
          trackers: [...DEFAULT_NOSTRFACE_TRACKERS]
        }
      }
    }

    // Tier 2: NostrFace (`NIP-35` `kind:2003`) relay announcement discovery
    if (input.nostrFaceOptions) {
      const listings: ReadonlyArray<NostrFaceModelListing> = yield* queryNostrFaceModelListings(
        input.nostrFaceOptions
      )
      for (const listing of listings) {
        for (const file of listing.files) {
          if (file.sha256 === input.releaseDigest) {
            const piecesRoot = file.piecesRoot ?? listing.btmh
            if (piecesRoot && isNonZeroLowerHex64(piecesRoot)) {
              return {
                locator: {
                  piecesRoot,
                  ...(listing.btmh ? { infohashV2: listing.btmh } : {}),
                  repoInfohashV1: listing.btih,
                  pathInRepoTorrent: file.path
                },
                webSeeds: [],
                trackers:
                  listing.trackers.length > 0 ? listing.trackers : [...DEFAULT_NOSTRFACE_TRACKERS]
              }
            }
          }
        }
      }
    }

    // Tier 3: Manifest-embedded `bep52InfohashV2`
    if (input.manifest?.bep52InfohashV2 && isNonZeroLowerHex64(input.manifest.bep52InfohashV2)) {
      return {
        locator: {
          piecesRoot: input.manifest.bep52InfohashV2,
          infohashV2: input.manifest.bep52InfohashV2
        },
        webSeeds: [],
        trackers: [...DEFAULT_NOSTRFACE_TRACKERS]
      }
    }

    return { locator: null, webSeeds: [], trackers: [] }
  })

function invokeSwarmPeerDriverEffect(
  driver: SwarmBep52PeerTransferDriver,
  req: SwarmBep52PeerTransferRequest
): Effect.Effect<Uint8Array, SwarmPluginFetchError> {
  const toPeerError = (err: unknown): SwarmPluginFetchError =>
    err instanceof SwarmPluginFetchError
      ? err
      : new SwarmPluginFetchError({
          code: "all_sources_exhausted",
          releaseDigest: req.releaseDigest,
          source: `bep52:${req.locator.piecesRoot}`,
          message: err instanceof Error ? err.message : String(err)
        })

  return Effect.suspend(() => {
    try {
      const out = driver.downloadFromSwarmPeer(req)
      if (Effect.isEffect(out)) return out
      if (out instanceof Promise) {
        return Effect.tryPromise({ try: () => out, catch: toPeerError })
      }
      return Effect.succeed(out)
    } catch (err) {
      return Effect.fail(toPeerError(err))
    }
  })
}

/**
 * Fetches a content-addressed `NIP-EXT` (`kind:3184`) plugin archive across Blossom HTTP mirrors
 * with automatic fallback to PirateFace (`BEP-52`) WebSeeds and BEP-52 / NostrFace (`NIP-35`)
 * swarm peers, applying identical `SHA-256` + BEP-52 Merkle root + Ed25519 verification.
 */
export const fetchPluginArchiveEffect = (
  input: FetchPluginArchiveInput
): Effect.Effect<
  VerifiedPluginArchiveResult,
  SwarmPluginFetchError | PluginWireValidationError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const expectedDigest = input.releaseDigest.trim().toLowerCase()
    if (!isNonZeroLowerHex64(expectedDigest)) {
      return yield* new SwarmPluginFetchError({
        code: "invalid_release_digest",
        releaseDigest: input.releaseDigest,
        message: "releaseDigest must be a non-zero lowercase 64-hex SHA-256 digest."
      })
    }

    let validatedManifest: NipExtExtensionManifestV1 | undefined
    if (input.nipExtManifest !== undefined) {
      const checked = yield* Effect.try({
        try: () => validateNipExtWireV1(input.nipExtManifest),
        catch: (err) =>
          err instanceof PluginWireValidationError
            ? err
            : new PluginWireValidationError({
                schemaId: NIP_EXT_V1_SCHEMA,
                reason: "invalid_nip_ext_manifest",
                message: String(err)
              })
      })
      if (checked.recordKind !== "extension_manifest" || checked.releaseDigest !== expectedDigest) {
        return yield* new SwarmPluginFetchError({
          code: "invalid_manifest",
          releaseDigest: expectedDigest,
          message: "NipExtExtensionManifestV1 releaseDigest does not match requested releaseDigest."
        })
      }
      validatedManifest = checked
    }

    if (input.signedNipExtEvent !== undefined) {
      const sigRes = verifyNostrEvent(input.signedNipExtEvent)
      if (!sigRes.ok || input.signedNipExtEvent.kind !== NIP_EXT_MANIFEST_KIND) {
        return yield* new SwarmPluginFetchError({
          code: "nostr_event_invalid",
          releaseDigest: expectedDigest,
          message: sigRes.ok ? `Expected kind:${NIP_EXT_MANIFEST_KIND} Nostr event.` : sigRes.reason
        })
      }
    }

    const maxBytes = input.maxArchiveBytes ?? DEFAULT_MAX_PLUGIN_ARCHIVE_BYTES
    const expectedSig =
      input.signatureEd25519 !== undefined
        ? input.signatureEd25519
        : (validatedManifest?.signatureEd25519 ?? null)
    const expectedBep52Root =
      input.expectedBep52PiecesRoot ?? validatedManifest?.bep52InfohashV2 ?? null

    const attemptedSources: Array<string> = []
    let lastVerifyOrFetchError: SwarmPluginFetchError | undefined

    const tryAcceptBytes = (
      candidateBytes: Uint8Array,
      sourceKind: VerifiedArchiveSourceKind,
      sourceDescriptor: string
    ): Effect.Effect<VerifiedPluginArchiveResult, SwarmPluginFetchError> =>
      Effect.gen(function* () {
        const verified = yield* Effect.try({
          try: () =>
            verifyFetchedPluginArchiveBytes({
              bytes: candidateBytes,
              expectedReleaseDigest: expectedDigest,
              sourceDescriptor,
              expectedBep52PiecesRoot: expectedBep52Root,
              expectedEd25519SignerPubkey: input.expectedEd25519SignerPubkey,
              signatureEd25519: expectedSig,
              maxArchiveBytes: maxBytes
            }),
          catch: (err) =>
            err instanceof SwarmPluginFetchError
              ? err
              : new SwarmPluginFetchError({
                  code: "digest_mismatch",
                  releaseDigest: expectedDigest,
                  source: sourceDescriptor,
                  message: String(err)
                })
        })

        const stagedCachePath = input.blobCacheDir
          ? yield* stageVerifiedArchiveToDiskEffect(
              input.blobCacheDir,
              expectedDigest,
              candidateBytes
            )
          : null

        return {
          releaseDigest: verified.releaseDigest,
          bep52PiecesRoot: verified.bep52PiecesRoot,
          bytes: candidateBytes,
          byteLength: candidateBytes.byteLength,
          sourceKind,
          sourceDescriptor,
          ed25519Verified: verified.ed25519Verified,
          stagedCachePath,
          attemptedSources: [...attemptedSources]
        }
      })

    // 1. Try Blossom HTTP mirrors
    const blossomUrls = normalizeBlossomCandidateUrls(
      expectedDigest,
      validatedManifest?.blossomUrls ?? [],
      input.blossomMirrorBaseUrls ?? []
    )
    for (const url of blossomUrls) {
      attemptedSources.push(`blossom:${url}`)
      const httpRes = yield* Effect.result(downloadHttpBytesEffect(url, maxBytes))
      if (httpRes._tag === "Failure") {
        lastVerifyOrFetchError = httpRes.failure
        continue
      }
      const verifyRes = yield* Effect.result(tryAcceptBytes(httpRes.success, "blossom_http", url))
      if (verifyRes._tag === "Success") {
        return verifyRes.success
      }
      lastVerifyOrFetchError = verifyRes.failure
    }

    // 2. Resolve PirateFace (`BEP-52`) / NostrFace (`NIP-35` `kind:2003`) SwarmLocator
    const swarmResolved = yield* resolvePluginSwarmLocatorEffect({
      releaseDigest: expectedDigest,
      manifest: validatedManifest,
      pinnedLocator: input.pinnedSwarmLocator,
      pirateFaceClient: input.pirateFaceClient,
      nostrFaceOptions: input.nostrFaceOptions
    })

    // 2a. Try validated PirateFace BEP-19 WebSeeds if advertised
    for (const wsUrl of swarmResolved.webSeeds) {
      attemptedSources.push(`webseed:${wsUrl}`)
      const wsRes = yield* Effect.result(downloadHttpBytesEffect(wsUrl, maxBytes))
      if (wsRes._tag === "Failure") {
        lastVerifyOrFetchError = wsRes.failure
        continue
      }
      const verifyRes = yield* Effect.result(
        tryAcceptBytes(wsRes.success, "pirateface_webseed", wsUrl)
      )
      if (verifyRes._tag === "Success") {
        return verifyRes.success
      }
      lastVerifyOrFetchError = verifyRes.failure
    }

    // 2b. Try BEP-52 BitTorrent v2 swarm peer transfer
    if (swarmResolved.locator && input.swarmPeerDriver) {
      const peerDesc = `bep52:${swarmResolved.locator.piecesRoot}`
      attemptedSources.push(peerDesc)
      const peerBytesRes = yield* Effect.result(
        invokeSwarmPeerDriverEffect(input.swarmPeerDriver, {
          releaseDigest: expectedDigest,
          locator: swarmResolved.locator,
          expectedBep52PiecesRoot: expectedBep52Root ?? swarmResolved.locator.piecesRoot,
          trackers: swarmResolved.trackers
        })
      )
      if (peerBytesRes._tag === "Failure") {
        lastVerifyOrFetchError = peerBytesRes.failure
      } else {
        const verifyRes = yield* Effect.result(
          tryAcceptBytes(peerBytesRes.success, "bep52_swarm_peer", peerDesc)
        )
        if (verifyRes._tag === "Success") {
          return verifyRes.success
        }
        lastVerifyOrFetchError = verifyRes.failure
      }
    }

    if (
      lastVerifyOrFetchError &&
      (lastVerifyOrFetchError.code === "digest_mismatch" ||
        lastVerifyOrFetchError.code === "bep52_merkle_mismatch" ||
        lastVerifyOrFetchError.code === "ed25519_signature_invalid")
    ) {
      return yield* lastVerifyOrFetchError
    }

    return yield* new SwarmPluginFetchError({
      code: "all_sources_exhausted",
      releaseDigest: expectedDigest,
      message:
        lastVerifyOrFetchError?.message ??
        `Exhausted all Blossom and BEP-52 swarm sources (${attemptedSources.length} tried) for ${expectedDigest}.`
    })
  })

export interface FetchPluginArchivesBoundedOptions {
  /** Maximum concurrent archive downloads (clamped to `[1, 8]`, default `8`). */
  readonly maxConcurrency?: number | undefined
  /** Cumulative byte ceiling across all archives in the batch (default `16 MiB`). */
  readonly maxBatchBytes?: number | undefined
  /** Automatically retry remaining items serially (`concurrency: 1`) on transient fetch failure (default `true`). */
  readonly serialFallbackOnTransientError?: boolean | undefined
}

export interface FetchPluginArchivesBoundedInput extends FetchPluginArchivesBoundedOptions {
  readonly requests: ReadonlyArray<FetchPluginArchiveInput>
}

export interface FetchPluginArchivesBoundedResult {
  readonly archives: ReadonlyArray<VerifiedPluginArchiveResult>
  readonly totalBytes: number
  readonly effectiveConcurrency: number
  readonly usedSerialFallback: boolean
}

const isTransientArchiveFetchFailure = (
  err: SwarmPluginFetchError | PluginWireValidationError
): boolean => err instanceof SwarmPluginFetchError && err.code === "all_sources_exhausted"

export function fetchPluginArchivesBoundedEffect(
  requests: ReadonlyArray<FetchPluginArchiveInput>,
  options?: FetchPluginArchivesBoundedOptions
): Effect.Effect<
  FetchPluginArchivesBoundedResult,
  SwarmPluginFetchError | PluginWireValidationError,
  HttpClient.HttpClient
>
export function fetchPluginArchivesBoundedEffect(
  input: FetchPluginArchivesBoundedInput
): Effect.Effect<
  FetchPluginArchivesBoundedResult,
  SwarmPluginFetchError | PluginWireValidationError,
  HttpClient.HttpClient
>
export function fetchPluginArchivesBoundedEffect(
  requestsOrInput: ReadonlyArray<FetchPluginArchiveInput> | FetchPluginArchivesBoundedInput,
  maybeOptions?: FetchPluginArchivesBoundedOptions
): Effect.Effect<
  FetchPluginArchivesBoundedResult,
  SwarmPluginFetchError | PluginWireValidationError,
  HttpClient.HttpClient
> {
  const requests = Array.isArray(requestsOrInput)
    ? requestsOrInput
    : (requestsOrInput as FetchPluginArchivesBoundedInput).requests
  const opts: FetchPluginArchivesBoundedOptions = Array.isArray(requestsOrInput)
    ? (maybeOptions ?? {})
    : (requestsOrInput as FetchPluginArchivesBoundedInput)

  return Effect.gen(function* () {
    const rawConcurrency = opts.maxConcurrency
    const clampedConcurrency = Math.max(
      1,
      Math.min(
        rawConcurrency !== undefined && Number.isFinite(rawConcurrency)
          ? Math.floor(rawConcurrency)
          : MAX_PARALLEL_PLUGIN_ARCHIVE_DOWNLOADS,
        MAX_PARALLEL_PLUGIN_ARCHIVE_DOWNLOADS
      )
    )
    const maxBatchBytes = Math.max(
      1,
      Math.floor(opts.maxBatchBytes ?? DEFAULT_MAX_BATCH_PLUGIN_ARCHIVE_BYTES)
    )
    const allowSerialFallback = opts.serialFallbackOnTransientError !== false

    if (requests.length === 0) {
      return {
        archives: [],
        totalBytes: 0,
        effectiveConcurrency: clampedConcurrency,
        usedSerialFallback: false
      }
    }

    const completedByIndex = new Map<number, VerifiedPluginArchiveResult>()
    let accumulatedBytes = 0

    const fetchIndexedItem = (index: number) =>
      Effect.gen(function* () {
        const existing = completedByIndex.get(index)
        if (existing) return existing
        const req = requests[index]!
        const remainingBudget = maxBatchBytes - accumulatedBytes
        if (remainingBudget <= 0) {
          return yield* new SwarmPluginFetchError({
            code: "batch_byte_ceiling_exceeded",
            releaseDigest: req.releaseDigest,
            message: `Plugin archive batch exceeded cumulative ceiling of ${maxBatchBytes} bytes (${accumulatedBytes} bytes already downloaded).`
          })
        }
        const perItemMaxBytes = Math.min(
          req.maxArchiveBytes ?? DEFAULT_MAX_PLUGIN_ARCHIVE_BYTES,
          remainingBudget
        )
        const fetchedExit = yield* Effect.result(
          fetchPluginArchiveEffect({
            ...req,
            maxArchiveBytes: perItemMaxBytes
          })
        )
        if (fetchedExit._tag === "Failure") {
          if (
            fetchedExit.failure instanceof SwarmPluginFetchError &&
            fetchedExit.failure.code === "archive_too_large" &&
            (req.maxArchiveBytes === undefined || perItemMaxBytes < req.maxArchiveBytes)
          ) {
            return yield* new SwarmPluginFetchError({
              code: "batch_byte_ceiling_exceeded",
              releaseDigest: req.releaseDigest,
              ...(fetchedExit.failure.source !== undefined
                ? { source: fetchedExit.failure.source }
                : {}),
              message: `Plugin archive batch exceeded cumulative ceiling of ${maxBatchBytes} bytes while fetching ${req.releaseDigest}.`
            })
          }
          return yield* fetchedExit.failure
        }
        const fetched = fetchedExit.success
        if (accumulatedBytes + fetched.byteLength > maxBatchBytes) {
          return yield* new SwarmPluginFetchError({
            code: "batch_byte_ceiling_exceeded",
            releaseDigest: fetched.releaseDigest,
            source: fetched.sourceDescriptor,
            message: `Plugin archive batch (${accumulatedBytes + fetched.byteLength} bytes) exceeded cumulative ceiling of ${maxBatchBytes} bytes.`
          })
        }
        accumulatedBytes += fetched.byteLength
        completedByIndex.set(index, fetched)
        return fetched
      })

    const indices = requests.map((_, idx) => idx)
    const parallelExit = yield* Effect.result(
      Effect.forEach(indices, (idx) => fetchIndexedItem(idx), {
        concurrency: Math.min(opts.maxConcurrency ?? 8, 8) >= 1 ? clampedConcurrency : 1
      })
    )

    if (parallelExit._tag === "Success") {
      return {
        archives: parallelExit.success,
        totalBytes: accumulatedBytes,
        effectiveConcurrency: clampedConcurrency,
        usedSerialFallback: false
      }
    }

    if (
      !allowSerialFallback ||
      clampedConcurrency <= 1 ||
      !isTransientArchiveFetchFailure(parallelExit.failure)
    ) {
      return yield* parallelExit.failure
    }

    // Automatic serial fallback (`concurrency: 1`) on transient mirror/peer saturation
    const serialResults = yield* Effect.forEach(indices, (idx) => fetchIndexedItem(idx), {
      concurrency: 1
    })

    return {
      archives: serialResults,
      totalBytes: accumulatedBytes,
      effectiveConcurrency: clampedConcurrency,
      usedSerialFallback: true
    }
  })
}

// ---------------------------------------------------------------------------
// Earn-Mode `NIP-EXT` (`3184`) + `NIP-35` (`2003`) Swarm Seeding Bundle Builder
// ---------------------------------------------------------------------------

export interface PrepareNipExtSwarmSeedInput {
  readonly pluginId: string
  readonly dTag?: string | undefined
  readonly version: string
  readonly trustTier: PluginTrustTier
  readonly manifestDigest: string
  readonly archiveBytes: Uint8Array
  readonly archiveFileName?: string | undefined
  readonly blossomUrls?: ReadonlyArray<string> | undefined
  readonly trackers?: ReadonlyArray<string> | undefined
  readonly nostrPrivateKeyHex: string
  readonly ed25519PrivateSeedHex?: string | undefined
  readonly createdAt: number
}

export interface PreparedNipExtSwarmSeedBundle {
  readonly releaseDigest: string
  readonly bep52PiecesRoot: string
  readonly btihV1Hex40: string
  readonly nip35TorrentEvent: SignedNostrEvent
  readonly nip35ParsedListing: NostrFaceModelListing
  readonly nipExtManifest: NipExtExtensionManifestV1
  readonly nipExtManifestJcs: string
  readonly signedNipExtEvent: SignedNostrEvent
}

export function prepareNipExtSwarmSeedBundle(
  input: PrepareNipExtSwarmSeedInput
): PreparedNipExtSwarmSeedBundle {
  if (!isValidPluginId(input.pluginId) || !isValidSemver(input.version)) {
    throw new SwarmPluginFetchError({
      code: "invalid_manifest",
      message:
        "prepareNipExtSwarmSeedBundle requires valid <namespace>/<name> pluginId and semver version."
    })
  }
  const releaseDigest = sha256Hex(input.archiveBytes)
  const bep52PiecesRoot = computeBep52PiecesRootHex(input.archiveBytes)
  // Hybrid v1 infohash tag derived deterministically from BEP-52 root + releaseDigest for NIP-35 `x` tag
  const btihV1Hex40 = sha256Hex(
    Buffer.from(`openagents.nip35.btih.v1:${input.pluginId}:${releaseDigest}`, "utf8")
  ).slice(0, 40)

  const archiveFileName =
    input.archiveFileName ?? `${input.pluginId.replace("/", "-")}-${input.version}.tar.zst`
  const trackers =
    input.trackers && input.trackers.length > 0 ? input.trackers : [...DEFAULT_NOSTRFACE_TRACKERS]
  const pubkey = getPublicKeyHex(input.nostrPrivateKeyHex)

  const nip35Tags: Array<Array<string>> = [
    ["d", input.pluginId],
    ["title", `${input.pluginId}@${input.version}`],
    ["x", btihV1Hex40],
    ["i", `btmh:1220${bep52PiecesRoot}`],
    ["size", String(input.archiveBytes.byteLength)],
    ["file", archiveFileName, String(input.archiveBytes.byteLength), bep52PiecesRoot],
    ["sha256", archiveFileName, releaseDigest],
    ...trackers.map((tr) => ["tracker", tr])
  ]

  const nip35TorrentEvent = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: NOSTRFACE_MODEL_KIND,
      tags: nip35Tags,
      content: `NIP-EXT verified capability bundle ${input.pluginId}@${input.version}`
    },
    input.nostrPrivateKeyHex
  )

  const parsedListing = parseNostrFaceKind2003Event(nip35TorrentEvent)
  if (!parsedListing) {
    throw new SwarmPluginFetchError({
      code: "seeding_failed",
      releaseDigest,
      message: "Generated NIP-35 kind:2003 event failed NostrFace schema self-check."
    })
  }

  const signatureEd25519 = input.ed25519PrivateSeedHex
    ? signSwarmReleaseDigestEd25519(releaseDigest, input.ed25519PrivateSeedHex)
    : null

  const dTag = input.dTag ?? input.pluginId.replace("/", "__")
  const preliminaryEvent = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: NIP_EXT_MANIFEST_KIND,
      tags: [
        ["d", dTag],
        ["plugin", input.pluginId, input.version],
        ["x", releaseDigest],
        ["btmh", bep52PiecesRoot],
        ["e", nip35TorrentEvent.id]
      ],
      content: releaseDigest
    },
    input.nostrPrivateKeyHex
  )

  const nipExtManifest = validateNipExtWireV1({
    schema: NIP_EXT_V1_SCHEMA,
    kind: NIP_EXT_MANIFEST_KIND,
    recordKind: "extension_manifest",
    eventId: preliminaryEvent.id,
    pubkey,
    created_at: input.createdAt,
    dTag,
    pluginId: input.pluginId,
    version: input.version,
    trustTier: input.trustTier,
    releaseDigest,
    manifestDigest: input.manifestDigest.toLowerCase(),
    blossomUrls: [...(input.blossomUrls ?? [])],
    bep52InfohashV2: bep52PiecesRoot,
    nip35EventId: nip35TorrentEvent.id,
    signatureEd25519
  })

  if (nipExtManifest.recordKind !== "extension_manifest") {
    throw new SwarmPluginFetchError({
      code: "invalid_manifest",
      releaseDigest,
      message: "Unexpected recordKind on extension_manifest."
    })
  }

  const nipExtManifestJcs = encodeNipExtWireV1Jcs(nipExtManifest)
  const signedNipExtEvent = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: NIP_EXT_MANIFEST_KIND,
      tags: [
        ["d", dTag],
        ["plugin", input.pluginId, input.version],
        ["x", releaseDigest],
        ["btmh", bep52PiecesRoot],
        ["e", nip35TorrentEvent.id]
      ],
      content: nipExtManifestJcs
    },
    input.nostrPrivateKeyHex
  )

  return {
    releaseDigest,
    bep52PiecesRoot,
    btihV1Hex40,
    nip35TorrentEvent,
    nip35ParsedListing: parsedListing,
    nipExtManifest,
    nipExtManifestJcs,
    signedNipExtEvent
  }
}

export const seedPluginArchiveToSwarmEffect = (
  input: PrepareNipExtSwarmSeedInput,
  seederDriver?: SwarmPluginSeederDriver | undefined
): Effect.Effect<PreparedNipExtSwarmSeedBundle, SwarmPluginFetchError> =>
  Effect.gen(function* () {
    const prepared = yield* Effect.try({
      try: () => prepareNipExtSwarmSeedBundle(input),
      catch: (err) =>
        err instanceof SwarmPluginFetchError
          ? err
          : new SwarmPluginFetchError({
              code: "seeding_failed",
              message: err instanceof Error ? err.message : String(err)
            })
    })

    if (seederDriver) {
      const archiveFileName =
        input.archiveFileName ?? `${input.pluginId.replace("/", "-")}-${input.version}.tar.zst`
      const toSeedError = (err: unknown): SwarmPluginFetchError =>
        err instanceof SwarmPluginFetchError
          ? err
          : new SwarmPluginFetchError({
              code: "seeding_failed",
              releaseDigest: prepared.releaseDigest,
              message: err instanceof Error ? err.message : String(err)
            })
      yield* Effect.suspend(() => {
        try {
          const out = seederDriver.announceAndSeedArchive({
            pluginId: input.pluginId,
            version: input.version,
            archiveFileName,
            archiveBytes: input.archiveBytes,
            releaseDigest: prepared.releaseDigest,
            bep52PiecesRoot: prepared.bep52PiecesRoot,
            nip35Event: prepared.nip35TorrentEvent,
            nipExtManifest: prepared.nipExtManifest
          })
          if (Effect.isEffect(out)) return out
          if (out instanceof Promise) {
            return Effect.tryPromise({ try: () => out, catch: toSeedError })
          }
          return Effect.void
        } catch (err) {
          return Effect.fail(toSeedError(err))
        }
      })
    }

    return prepared
  })

// ============================================================================
// MM-06 (`openagents#15010`): 3-Class (`Class-C` `ZCT1`, `Class-M` `ZEG1`,
// `Class-E` `Wasm`) Binary Verification & BEP-52 Swarm Distribution
// ============================================================================

export const ZCT1_MAGIC_BYTES = new Uint8Array([0x5a, 0x43, 0x54, 0x31, 0, 0, 0, 0])
export const ZEG1_MAGIC_BYTES = new Uint8Array([0x5a, 0x45, 0x47, 0x31, 0, 0, 0, 0])
export const WASM_MAGIC_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0])

export interface Zct1TrunkSpec {
  readonly vocabSize: number
  readonly dModel: number
  readonly nLayers: number
  readonly nHeads: number
  readonly nKvHeads: number
  readonly dHead: number
}

export const DEFAULT_ZEALOT_96M_TRUNK_SPEC: Zct1TrunkSpec = {
  vocabSize: 32_768,
  dModel: 768,
  nLayers: 16,
  nHeads: 12,
  nKvHeads: 2,
  dHead: 64
}

export interface VerifiedZct1CartridgeHeader {
  readonly cartridgeId: string
  readonly parentTrunkSha256: string
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly licenseSpdx: "Apache-2.0" | "MIT"
  readonly dModel: number
  readonly vocabSize: number
  readonly kPrefix: number
  readonly nLoraSlices: number
  readonly headKind: number
  readonly headRows: number
  readonly tCal: number
  readonly qAlpha: number
  readonly maxReadonlyHighEffortRate: number
  readonly totalBytes: number
  readonly weightSha256: string
}

export interface VerifyZct1BlobOptions {
  readonly manifest?: ModularManifestV1 | undefined
  readonly expectedWeightSha256?: string | undefined
  readonly expectedTrunkSha256?: string | undefined
  readonly expectedBpeSha256?: string | undefined
  readonly expectedExposureLedgerSha256?: string | undefined
  readonly expectedModuleId?: string | undefined
  readonly expectedLicenseSpdx?: "Apache-2.0" | "MIT" | undefined
  readonly trunkSpec?: Zct1TrunkSpec | undefined
  readonly maxBytes?: number | undefined
}

export interface VerifiedZeg1EngramHeader {
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly nHeads: number
  readonly dEmb: number
  readonly nRows: number
  readonly moduli: ReadonlyArray<number>
  readonly payloadBytes: number
  readonly totalBytes: number
  readonly weightSha256: string
}

export interface VerifyZeg1BlobOptions {
  readonly manifest?: ModularManifestV1 | undefined
  readonly expectedWeightSha256?: string | undefined
  readonly expectedBpeSha256?: string | undefined
  readonly expectedExposureLedgerSha256?: string | undefined
  readonly maxBytes?: number | undefined
}

const makeBlobErr = (
  code: SwarmPluginFetchError["code"],
  message: string,
  releaseDigest?: string
): SwarmPluginFetchError =>
  new SwarmPluginFetchError({
    code,
    ...(releaseDigest !== undefined ? { releaseDigest } : {}),
    message
  })

function mapModularBinErr(err: unknown, releaseDigest?: string): SwarmPluginFetchError {
  if (err instanceof SwarmPluginFetchError) return err
  if (err instanceof ModularManifestWireError) {
    const code: SwarmPluginFetchError["code"] =
      err.status === "bad_size"
        ? "archive_too_large"
        : err.status === "digest_mismatch"
          ? "digest_mismatch"
          : err.status === "bad_trunk_pin"
            ? "trunk_pin_mismatch"
            : err.status === "bad_bpe_pin"
              ? "bpe_pin_mismatch"
              : err.status === "bad_exposure_seal"
                ? "exposure_seal_invalid"
                : err.status === "bad_license"
                  ? "disallowed_license"
                  : "invalid_modular_blob"
    return makeBlobErr(code, err.message, releaseDigest)
  }
  return makeBlobErr("invalid_modular_blob", err instanceof Error ? err.message : String(err), releaseDigest)
}

export function verifyZct1CartridgeBlob(
  blob: Uint8Array,
  options: VerifyZct1BlobOptions = {}
): VerifiedZct1CartridgeHeader {
  try {
    return verifyZct1BinaryCore(blob, options)
  } catch (err) {
    throw mapModularBinErr(err, options.expectedWeightSha256 ?? options.manifest?.weight_sha256)
  }
}
/** Packs a deterministic Coax-identical `ZCT1` binary blob (`zc_pack_cartridge` layout). */
export function packMinimalZct1CartridgeBlob(input: {
  readonly cartridgeId: string
  readonly parentTrunkSha256: string
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly licenseSpdx: "Apache-2.0" | "MIT"
  readonly trunkSpec?: Zct1TrunkSpec | undefined
  readonly kPrefix?: number | undefined
  readonly headKind?: 0 | 1 | 2 | 3 | 4 | undefined
  readonly headRows?: number | undefined
  readonly tCal?: number | undefined
  readonly qAlpha?: number | undefined
  readonly maxReadonlyHighEffortRate?: number | undefined
  readonly f32Payload?: ReadonlyArray<number> | undefined
  readonly s8Payload?: ReadonlyArray<number> | undefined
}): Uint8Array {
  try {
    return packMinimalZct1BinaryCore(input)
  } catch (err) {
    throw mapModularBinErr(err)
  }
}

/**
 * Full binary header + Q8 payload admission for `Class-M` `ZEG1` (`<= 64 MiB`),
 * matching Coax `mr_verify_zeg1_modular_blob` & `zeg_admit_header`.
 */
export function verifyZeg1EngramBlob(
  blob: Uint8Array,
  options: VerifyZeg1BlobOptions = {}
): VerifiedZeg1EngramHeader {
  try {
    return verifyZeg1BinaryCore(blob, options)
  } catch (err) {
    throw mapModularBinErr(err, options.expectedWeightSha256 ?? options.manifest?.weight_sha256)
  }
}

/** Packs a deterministic Coax-identical `ZEG1` binary blob (`zeg_encode_binary` layout). */
export function packZeg1EngramBlob(input: {
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly nHeads: number
  readonly dEmb: number
  readonly nRows: number
  readonly moduli: ReadonlyArray<number>
  readonly payloadBytes?: number | undefined
  readonly scales?: ReadonlyArray<number> | undefined
  readonly codes?: ReadonlyArray<number> | undefined
}): Uint8Array {
  try {
    return packZeg1BinaryCore(input)
  } catch (err) {
    throw mapModularBinErr(err)
  }
}
export interface FetchModularArtifactInput {
  readonly manifest: ModularManifestV1
  readonly signedKind30212Event?: SignedNostrEvent | undefined
  readonly expectedTrunkSha256?: string | undefined
  readonly expectedBpeSha256?: string | undefined
  readonly trunkSpec?: Zct1TrunkSpec | undefined
  readonly blossomUrls?: ReadonlyArray<string> | undefined
  readonly blossomMirrorBaseUrls?: ReadonlyArray<string> | undefined
  readonly preferSwarmFirst?: boolean | undefined
  readonly expectedEd25519SignerPubkey?: string | null | undefined
  readonly signatureEd25519?: string | null | undefined
  readonly pinnedSwarmLocator?: SwarmLocator | undefined
  readonly pirateFaceClient?: PirateFaceClient | undefined
  readonly nostrFaceOptions?: NostrFaceLookupOptions | undefined
  readonly swarmPeerDriver?: SwarmBep52PeerTransferDriver | undefined
  readonly verifyExactCore?: ((blob: Uint8Array, manifest: ExactModularManifestV1) => boolean) | undefined
  readonly blobCacheDir?: string | undefined
}

export interface VerifiedModularArtifactResult {
  readonly moduleId: string
  readonly moduleClass: ModularModuleClass
  readonly weightSha256: string
  readonly btmhSha256: string
  readonly bytes: Uint8Array
  readonly byteLength: number
  readonly sourceKind: VerifiedArchiveSourceKind
  readonly sourceDescriptor: string
  readonly ed25519Verified: boolean
  readonly stagedCachePath: string | null
  readonly attemptedSources: ReadonlyArray<string>
  readonly zct1Header: VerifiedZct1CartridgeHeader | null
  readonly zeg1Header: VerifiedZeg1EngramHeader | null
}

function maxBytesForModularClass(cls: ModularModuleClass): number {
  if (cls === "memory_engram") return MODULAR_MAX_ENGRAM_BYTES
  if (cls === "calibrated_cartridge") return MODULAR_MAX_CARTRIDGE_BYTES
  return MODULAR_MAX_EXACT_BYTES
}

function extForModularClass(cls: ModularModuleClass): string {
  if (cls === "calibrated_cartridge") return "zct1"
  if (cls === "memory_engram") return "zeg1"
  return "wasm"
}

const stageVerifiedModularBlobEffect = (
  blobCacheDir: string,
  weightSha256: string,
  cls: ModularModuleClass,
  bytes: Uint8Array
): Effect.Effect<string, SwarmPluginFetchError> =>
  Effect.tryPromise({
    try: async () => {
      await fsp.mkdir(blobCacheDir, { recursive: true, mode: 0o700 })
      const finalPath = path.join(blobCacheDir, `${weightSha256}.${extForModularClass(cls)}`)
      const tmpPath = `${finalPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
      await fsp.writeFile(tmpPath, bytes, { mode: 0o600 })
      await fsp.rename(tmpPath, finalPath)
      return finalPath
    },
    catch: (err) =>
      makeBlobErr(
        "cache_staging_failed",
        `Failed staging modular artifact to ${blobCacheDir}: ${err instanceof Error ? err.message : String(err)}`,
        weightSha256
      )
  })
const CRYPTO_TAMPER_CODES: ReadonlySet<SwarmPluginFetchError["code"]> = new Set([
  "digest_mismatch",
  "bep52_merkle_mismatch",
  "ed25519_signature_invalid",
  "invalid_modular_blob",
  "trunk_pin_mismatch",
  "bpe_pin_mismatch",
  "exposure_seal_invalid",
  "disallowed_license",
  "archive_too_large"
])

export const fetchModularArtifactEffect = (
  input: FetchModularArtifactInput
): Effect.Effect<
  VerifiedModularArtifactResult,
  SwarmPluginFetchError | ModularManifestWireError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const validManifest = yield* Effect.try({
      try: () => validateModularManifest(input.manifest),
      catch: (err) =>
        err instanceof ModularManifestWireError
          ? err
          : new ModularManifestWireError({ status: "bad_schema", message: String(err) })
    })

    if (input.signedKind30212Event !== undefined) {
      const sigRes = verifyNostrEvent(input.signedKind30212Event)
      if (!sigRes.ok || input.signedKind30212Event.kind !== MODULAR_MANIFEST_KIND) {
        return yield* makeBlobErr(
          "nostr_event_invalid",
          sigRes.ok ? `Expected kind:${MODULAR_MANIFEST_KIND}.` : sigRes.reason,
          validManifest.weight_sha256
        )
      }
      const eventManifest = yield* Effect.try({
        try: () =>
          decodeModularManifestEvent({
            kind: input.signedKind30212Event!.kind,
            pubkey: input.signedKind30212Event!.pubkey,
            tags: input.signedKind30212Event!.tags,
            content: input.signedKind30212Event!.content
          }),
        catch: (err) =>
          err instanceof ModularManifestWireError
            ? err
            : new ModularManifestWireError({ status: "bad_schema", message: String(err) })
      })
      if (encodeModularManifestJcs(eventManifest) !== encodeModularManifestJcs(validManifest)) {
        return yield* makeBlobErr("invalid_manifest", "Signed kind:30212 content !== manifest.", validManifest.weight_sha256)
      }
    }

    if (
      validManifest.module_class === "calibrated_cartridge" &&
      input.expectedTrunkSha256 !== undefined &&
      validManifest.parent_trunk_sha256 !== input.expectedTrunkSha256.trim().toLowerCase()
    ) {
      return yield* makeBlobErr(
        "trunk_pin_mismatch",
        "Manifest parent_trunk_sha256 disagrees with expectedTrunkSha256.",
        validManifest.weight_sha256
      )
    }
    if (
      (validManifest.module_class === "calibrated_cartridge" ||
        validManifest.module_class === "memory_engram") &&
      input.expectedBpeSha256 !== undefined &&
      validManifest.bpe_sha256 !== input.expectedBpeSha256.trim().toLowerCase()
    ) {
      return yield* makeBlobErr(
        "bpe_pin_mismatch",
        "Manifest bpe_sha256 disagrees with expectedBpeSha256.",
        validManifest.weight_sha256
      )
    }

    const classMaxBytes = maxBytesForModularClass(validManifest.module_class)
    const attemptedSources: Array<string> = []
    let lastError: SwarmPluginFetchError | undefined

    const tryAccept = (
      candidateBytes: Uint8Array,
      sourceKind: VerifiedArchiveSourceKind,
      sourceDescriptor: string
    ): Effect.Effect<VerifiedModularArtifactResult, SwarmPluginFetchError> =>
      Effect.gen(function* () {
        const verified = yield* Effect.try({
          try: () => {
            const base = verifyFetchedPluginArchiveBytes({
              bytes: candidateBytes,
              expectedReleaseDigest: validManifest.weight_sha256,
              sourceDescriptor,
              expectedBep52PiecesRoot: validManifest.btmh_sha256,
              expectedEd25519SignerPubkey: input.expectedEd25519SignerPubkey,
              signatureEd25519: input.signatureEd25519,
              maxArchiveBytes: classMaxBytes
            })
            if (candidateBytes.byteLength !== validManifest.weight_bytes) {
              throw makeBlobErr("invalid_modular_blob", "Blob byteLength !== manifest.weight_bytes.", validManifest.weight_sha256)
            }
            let zct1Header: VerifiedZct1CartridgeHeader | null = null
            let zeg1Header: VerifiedZeg1EngramHeader | null = null
            if (validManifest.module_class === "calibrated_cartridge") {
              zct1Header = verifyZct1CartridgeBlob(candidateBytes, {
                manifest: validManifest,
                expectedTrunkSha256: input.expectedTrunkSha256,
                expectedBpeSha256: input.expectedBpeSha256,
                trunkSpec: input.trunkSpec,
                maxBytes: classMaxBytes
              })
            } else if (validManifest.module_class === "memory_engram") {
              zeg1Header = verifyZeg1EngramBlob(candidateBytes, {
                manifest: validManifest,
                expectedBpeSha256: input.expectedBpeSha256,
                maxBytes: classMaxBytes
              })
            } else if (input.verifyExactCore && !input.verifyExactCore(candidateBytes, validManifest)) {
              throw makeBlobErr("invalid_modular_blob", "Class-E exact core verification callback rejected blob.", validManifest.weight_sha256)
            }
            return { base, zct1Header, zeg1Header }
          },
          catch: (err) =>
            err instanceof SwarmPluginFetchError
              ? err
              : makeBlobErr("invalid_modular_blob", String(err), validManifest.weight_sha256)
        })

        const stagedCachePath = input.blobCacheDir
          ? yield* stageVerifiedModularBlobEffect(
              input.blobCacheDir,
              validManifest.weight_sha256,
              validManifest.module_class,
              candidateBytes
            )
          : null

        return {
          moduleId: validManifest.module_id,
          moduleClass: validManifest.module_class,
          weightSha256: verified.base.releaseDigest,
          btmhSha256: verified.base.bep52PiecesRoot,
          bytes: candidateBytes,
          byteLength: candidateBytes.byteLength,
          sourceKind,
          sourceDescriptor,
          ed25519Verified: verified.base.ed25519Verified,
          stagedCachePath,
          attemptedSources: [...attemptedSources],
          zct1Header: verified.zct1Header,
          zeg1Header: verified.zeg1Header
        }
      })

    return yield* runModularTransferTiersEffect(input, validManifest, classMaxBytes, attemptedSources, tryAccept, (e) => {
      if (!lastError || CRYPTO_TAMPER_CODES.has(e.code)) lastError = e
    }, () => lastError)
  })
const runModularTransferTiersEffect = (
  input: FetchModularArtifactInput,
  validManifest: ModularManifestV1,
  classMaxBytes: number,
  attemptedSources: Array<string>,
  tryAccept: (
    bytes: Uint8Array,
    sourceKind: VerifiedArchiveSourceKind,
    sourceDescriptor: string
  ) => Effect.Effect<VerifiedModularArtifactResult, SwarmPluginFetchError>,
  recordErr: (err: SwarmPluginFetchError) => void,
  getLastErr: () => SwarmPluginFetchError | undefined
): Effect.Effect<VerifiedModularArtifactResult, SwarmPluginFetchError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const trySwarmTier = Effect.gen(function* () {
      const resolved = yield* resolvePluginSwarmLocatorEffect({
        releaseDigest: validManifest.weight_sha256,
        pinnedLocator: input.pinnedSwarmLocator,
        pirateFaceClient: input.pirateFaceClient,
        nostrFaceOptions: input.nostrFaceOptions
      })
      const locator: SwarmLocator = resolved.locator ?? {
        piecesRoot: validManifest.btmh_sha256,
        infohashV2: validManifest.btmh_sha256
      }
      const trackers =
        resolved.trackers.length > 0 ? resolved.trackers : [...DEFAULT_NOSTRFACE_TRACKERS]

      if (input.swarmPeerDriver) {
        const peerDesc = `bep52:${locator.piecesRoot}`
        attemptedSources.push(peerDesc)
        const peerRes = yield* Effect.result(
          invokeSwarmPeerDriverEffect(input.swarmPeerDriver, {
            releaseDigest: validManifest.weight_sha256,
            locator,
            expectedBep52PiecesRoot: validManifest.btmh_sha256,
            trackers
          })
        )
        if (peerRes._tag === "Failure") {
          recordErr(peerRes.failure)
        } else {
          const acc = yield* Effect.result(tryAccept(peerRes.success, "bep52_swarm_peer", peerDesc))
          if (acc._tag === "Success") return acc.success
          recordErr(acc.failure)
        }
      }

      for (const wsUrl of resolved.webSeeds) {
        attemptedSources.push(`webseed:${wsUrl}`)
        const wsRes = yield* Effect.result(downloadHttpBytesEffect(wsUrl, classMaxBytes))
        if (wsRes._tag === "Failure") {
          recordErr(wsRes.failure)
          continue
        }
        const acc = yield* Effect.result(tryAccept(wsRes.success, "pirateface_webseed", wsUrl))
        if (acc._tag === "Success") return acc.success
        recordErr(acc.failure)
      }
      return null
    })

    const tryBlossomTier = Effect.gen(function* () {
      const blossomUrls = normalizeBlossomCandidateUrls(
        validManifest.weight_sha256,
        input.blossomUrls ?? [],
        input.blossomMirrorBaseUrls ?? []
      )
      for (const url of blossomUrls) {
        attemptedSources.push(`blossom:${url}`)
        const httpRes = yield* Effect.result(downloadHttpBytesEffect(url, classMaxBytes))
        if (httpRes._tag === "Failure") {
          recordErr(httpRes.failure)
          continue
        }
        const acc = yield* Effect.result(tryAccept(httpRes.success, "blossom_http", url))
        if (acc._tag === "Success") return acc.success
        recordErr(acc.failure)
      }
      return null
    })

    const preferSwarm = input.preferSwarmFirst !== false
    const first = yield* preferSwarm ? trySwarmTier : tryBlossomTier
    if (first !== null) return first
    const second = yield* preferSwarm ? tryBlossomTier : trySwarmTier
    if (second !== null) return second

    const lastError = getLastErr()
    if (lastError && CRYPTO_TAMPER_CODES.has(lastError.code)) {
      return yield* lastError
    }
    return yield* makeBlobErr(
      "all_sources_exhausted",
      lastError?.message ??
        `Exhausted BEP-52 swarm and Blossom sources (${attemptedSources.length} tried) for ${validManifest.module_id}.`,
      validManifest.weight_sha256
    )
  })
export type PrepareModularManifestDraft =
  | Omit<ExactModularManifestV1, "weight_bytes" | "weight_sha256" | "btmh_sha256" | "schema">
  | Omit<CalibratedCartridgeManifestV1, "weight_bytes" | "weight_sha256" | "btmh_sha256" | "schema">
  | Omit<MemoryEngramManifestV1, "weight_bytes" | "weight_sha256" | "btmh_sha256" | "schema">
  | ModularManifestV1

export interface PrepareModularSwarmSeedInput {
  readonly manifest: PrepareModularManifestDraft
  readonly blobBytes: Uint8Array
  readonly trunkSpec?: Zct1TrunkSpec | undefined
  readonly fileName?: string | undefined
  readonly trackers?: ReadonlyArray<string> | undefined
  readonly nostrPrivateKeyHex: string
  readonly ed25519PrivateSeedHex?: string | undefined
  readonly createdAt: number
}

export interface PreparedModularSwarmSeedBundle {
  readonly manifest: ModularManifestV1
  readonly manifestJcs: string
  readonly kind30212Tags: ReadonlyArray<readonly [string, string]>
  readonly signedKind30212Event: SignedNostrEvent
  readonly nip35TorrentEvent: SignedNostrEvent
  readonly nip35ParsedListing: NostrFaceModelListing
  readonly weightSha256: string
  readonly btmhSha256: string
  readonly signatureEd25519: string | null
}

export interface ModularSwarmSeederDriver {
  readonly announceAndSeedModularArtifact: (
    bundle: PreparedModularSwarmSeedBundle & {
      readonly blobBytes: Uint8Array
      readonly fileName: string
    }
  ) => Effect.Effect<void, SwarmPluginFetchError> | Promise<void> | void
}

export function prepareModularSwarmSeedBundle(
  input: PrepareModularSwarmSeedInput
): PreparedModularSwarmSeedBundle {
  const weightSha256 = sha256Hex(input.blobBytes)
  const btmhSha256 = computeBep52PiecesRootHex(input.blobBytes)
  const hydrated = validateModularManifest({
    ...input.manifest,
    schema: MODULAR_MANIFEST_SCHEMA_ID,
    weight_bytes: input.blobBytes.byteLength,
    weight_sha256: weightSha256,
    btmh_sha256: btmhSha256
  })

  if (hydrated.module_class === "calibrated_cartridge") {
    verifyZct1CartridgeBlob(input.blobBytes, { manifest: hydrated, trunkSpec: input.trunkSpec })
  } else if (hydrated.module_class === "memory_engram") {
    verifyZeg1EngramBlob(input.blobBytes, { manifest: hydrated })
  }

  const manifestJcs = encodeModularManifestJcs(hydrated)
  const kind30212Tags = buildModularKind30212Tags(hydrated)
  const pubkey = getPublicKeyHex(input.nostrPrivateKeyHex)
  const signedKind30212Event = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: MODULAR_MANIFEST_KIND,
      tags: kind30212Tags.map(([k, v]) => [k, v]),
      content: manifestJcs
    },
    input.nostrPrivateKeyHex
  )

  const safeSlug = hydrated.module_id.replace(/:/g, "_")
  const nip35RepoId = `openagents/${safeSlug}`
  const fileName = (
    input.fileName ?? `${safeSlug}-${hydrated.version}.${extForModularClass(hydrated.module_class)}`
  ).replace(/:/g, "_")
  const trackers =
    input.trackers && input.trackers.length > 0 ? input.trackers : [...DEFAULT_NOSTRFACE_TRACKERS]
  const btihV1Hex40 = sha256Hex(
    Buffer.from(`openagents.nip35.modular.v1:${hydrated.module_id}:${weightSha256}`, "utf8")
  ).slice(0, 40)

  const nip35TorrentEvent = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: NOSTRFACE_MODEL_KIND,
      tags: [
        ["d", nip35RepoId],
        ["title", `${hydrated.module_id}@${hydrated.version}`],
        ["x", btihV1Hex40],
        ["i", `btmh:1220${btmhSha256}`],
        ["size", String(input.blobBytes.byteLength)],
        ["file", fileName, String(input.blobBytes.byteLength), btmhSha256],
        ["sha256", fileName, weightSha256],
        ...trackers.map((tr) => ["tracker", tr])
      ],
      content: `OpenAgents ${hydrated.module_class} ${hydrated.module_id}@${hydrated.version}`
    },
    input.nostrPrivateKeyHex
  )
  const parsedListing = parseNostrFaceKind2003Event(nip35TorrentEvent)
  if (!parsedListing) {
    throw makeBlobErr("seeding_failed", "Generated NIP-35 kind:2003 modular event failed self-check.", weightSha256)
  }

  const signatureEd25519 = input.ed25519PrivateSeedHex
    ? signSwarmReleaseDigestEd25519(weightSha256, input.ed25519PrivateSeedHex)
    : null

  return {
    manifest: hydrated,
    manifestJcs,
    kind30212Tags,
    signedKind30212Event,
    nip35TorrentEvent,
    nip35ParsedListing: parsedListing,
    weightSha256,
    btmhSha256,
    signatureEd25519
  }
}

export const seedModularArtifactToSwarmEffect = (
  input: PrepareModularSwarmSeedInput,
  seederDriver?: ModularSwarmSeederDriver | undefined
): Effect.Effect<PreparedModularSwarmSeedBundle, SwarmPluginFetchError | ModularManifestWireError> =>
  Effect.gen(function* () {
    const prepared = yield* Effect.try({
      try: () => prepareModularSwarmSeedBundle(input),
      catch: (err) =>
        err instanceof SwarmPluginFetchError || err instanceof ModularManifestWireError
          ? err
          : makeBlobErr("seeding_failed", err instanceof Error ? err.message : String(err))
    })
    if (seederDriver) {
      const safeSlug = prepared.manifest.module_id.replace(/:/g, "_")
      const fileName =
        prepared.nip35ParsedListing.files[0]?.path ??
        (
          input.fileName ??
          `${safeSlug}-${prepared.manifest.version}.${extForModularClass(prepared.manifest.module_class)}`
        ).replace(/:/g, "_")
      const toSeedErr = (err: unknown): SwarmPluginFetchError =>
        err instanceof SwarmPluginFetchError
          ? err
          : makeBlobErr("seeding_failed", err instanceof Error ? err.message : String(err), prepared.weightSha256)
      yield* Effect.suspend(() => {
        try {
          const out = seederDriver.announceAndSeedModularArtifact({
            ...prepared,
            blobBytes: input.blobBytes,
            fileName
          })
          if (Effect.isEffect(out)) return out
          if (out instanceof Promise) return Effect.tryPromise({ try: () => out, catch: toSeedErr })
          return Effect.void
        } catch (err) {
          return Effect.fail(toSeedErr(err))
        }
      })
    }
    return prepared
  })
