/**
 * Content-Addressed VLM Screenshot Prefix Cache (`IE-15` — `openagents#14649`).
 *
 * Mirrors `psionic/lib/vision-cache.coax` (`#authority`) and `psionic/platform/inkling-vision.c`
 * (`4e09cfc9` + `ink_vision_encode_rgb_cached`):
 *   - Hashes each 2x2-merged 20x20 visual patch block (40x40 tile) using
 *     `HMAC-SHA256(tenant_salt, "PSIONIC_VTILE001" || be64(grid_h) || be64(grid_w) || be64(tile_y) || be64(tile_x) || SHA256(patch_bytes))`
 *     plus raw `HMAC-SHA256(tenant_salt, patch_sha256)`.
 *   - Enforces bounded LRU eviction, `--zdr` TTL expiry, and explicit in-place zeroing of keys
 *     and Float32Array embedding buffers on eviction/purge.
 *   - Supports multi-screenshot token-budget downsampling (~256-512 visual tokens), multimodal
 *     `image_url` message rewriting for `ink_prefill_embd_override`, and lightweight OCR vs
 *     online/backfill FP8 embedding workload classification.
 */
import crypto from "node:crypto"
import { Clock, Context, Effect, Layer, Ref, Schema } from "effect"
import {
  decodeBmpToRgb,
  decodeImageToCanonicalRgb,
  decodeJpegToRgb,
  decodePngToRgb,
  decodePpmToRgb,
  encodeCanonicalRgbToPng,
  type DecodedCanonicalRgbImage,
  type DecodedImageFormat
} from "./vlmImageDecoder.ts"

export {
  decodeBmpToRgb,
  decodeImageToCanonicalRgb,
  decodeJpegToRgb,
  decodePngToRgb,
  decodePpmToRgb,
  encodeCanonicalRgbToPng,
  type DecodedCanonicalRgbImage,
  type DecodedImageFormat
}

export const VLM_TILE_DOMAIN = "PSIONIC_VTILE001" as const
export const VLM_NATIVE_PATCH_SIZE = 20 as const
export const VLM_SPATIAL_MERGE_SIZE = 2 as const
export const VLM_MERGED_TILE_PX = VLM_NATIVE_PATCH_SIZE * VLM_SPATIAL_MERGE_SIZE // 40px
export const VLM_DEFAULT_MAX_VISUAL_TOKENS = 512 as const
export const VLM_TARGET_MIN_VISUAL_TOKENS = 256 as const
export const VLM_ZDR_DEFAULT_TTL_MS = 300_000 as const
export const VLM_MIN_REUSE_BPS = 8_500 as const // 85.00%

export class VlmPrefixCacheError extends Schema.TaggedError<VlmPrefixCacheError>()(
  "VlmPrefixCacheError",
  {
    code: Schema.Literals([
      "invalid_salt",
      "invalid_image",
      "invalid_tile_grid",
      "encoder_failed"
    ]),
    message: Schema.String
  }
) {}

export interface VlmTileDigestStoreEntry {
  readonly tileKeyHex: string
  readonly patchSha256Hex: string
  readonly expiresAtMs: number
}

/**
 * Optional cross-invocation / Convex durable tile-digest persistence hook for stateless
 * serverless gateways (Vercel warm/cold lambdas). Stores only 32-byte verified digests
 * (never raw pixel patches or dummy Float32Arrays) and degrades gracefully to bounded LRU.
 */
export interface VlmTileDigestStore {
  readonly hasDigests: (
    tileKeysHex: ReadonlyArray<string>,
    nowMs: number
  ) => Effect.Effect<ReadonlySet<string>>
  readonly putDigests: (
    entries: ReadonlyArray<VlmTileDigestStoreEntry>,
    nowMs: number
  ) => Effect.Effect<void>
}

export interface VlmTileDigestRpcClient {
  readonly query: <A = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<A, unknown>
  readonly mutation: <A = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<A, unknown>
}

export const makeConvexVlmTileDigestStore = (
  convexAdmin: VlmTileDigestRpcClient
): VlmTileDigestStore => ({
  hasDigests: (tileKeysHex, nowMs) =>
    tileKeysHex.length === 0
      ? Effect.succeed(new Set<string>())
      : convexAdmin
          .query<ReadonlyArray<string>>("mesh:checkVlmTileDigestsInternal", {
            tileKeysHex: [...tileKeysHex],
            nowMs
          })
          .pipe(
            Effect.map((hits) => new Set(Array.isArray(hits) ? hits : [])),
            Effect.orElseSucceed(() => new Set<string>())
          ),
  putDigests: (entries, nowMs) =>
    entries.length === 0
      ? Effect.void
      : convexAdmin
          .mutation("mesh:upsertVlmTileDigestsInternal", {
            entries: [...entries],
            nowMs
          })
          .pipe(Effect.asVoid, Effect.orElseSucceed(() => undefined))
})

export interface VlmTileCacheConfig {
  readonly maxBytes: number
  readonly maxSlots: number
  readonly zdrMode: boolean
  readonly ttlMs: number
  readonly maxVisualTokens: number
  readonly digestStore?: VlmTileDigestStore | undefined
  readonly convexAdmin?: VlmTileDigestRpcClient | null | undefined
}

export const DEFAULT_VLM_TILE_CACHE_CONFIG: VlmTileCacheConfig = {
  maxBytes: 64 * 1024 * 1024, // 64 MiB gateway tile embedding cache
  maxSlots: 4096,
  zdrMode: true,
  ttlMs: VLM_ZDR_DEFAULT_TTL_MS,
  maxVisualTokens: VLM_DEFAULT_MAX_VISUAL_TOKENS
}

export interface VlmRawScreenshot {
  readonly width: number
  readonly height: number
  readonly channels: 3 | 4
  readonly pixels: Uint8Array
}

export interface VlmTileDescriptor {
  readonly tileIndex: number
  readonly tileY: number
  readonly tileX: number
  readonly gridH: number
  readonly gridW: number
  readonly patchSha256Hex: string
  readonly patchHmacHex: string
  readonly tileKeyHex: string
  readonly patchBytes: Uint8Array
}

export interface VlmTileEncodeResult {
  readonly gridH: number
  readonly gridW: number
  readonly nTiles: number
  readonly hitTiles: number
  readonly dirtyTiles: number
  readonly reuseBps: number
  readonly embeddings: Float32Array
  readonly embeddingDim: number
  readonly tileKeysHex: ReadonlyArray<string>
  readonly dirtyTileIndices: ReadonlyArray<number>
  readonly elapsedMs: number
}

export interface VlmPrefixCacheMetrics {
  readonly usedBytes: number
  readonly validSlots: number
  readonly totalHits: number
  readonly totalMisses: number
  readonly totalEvictions: number
  readonly totalZdrZeroes: number
}

export interface VlmImageUrlRewriteSummary {
  readonly imageIndex: number
  readonly gridH: number
  readonly gridW: number
  readonly totalVisualTokens: number
  readonly cachedVisualTokens: number
  readonly dirtyVisualTokens: number
  readonly reuseBps: number
  readonly dirtyTileIndices: ReadonlyArray<number>
  readonly tileKeysHex: ReadonlyArray<string>
}

export interface VlmMultimodalRewriteOutput {
  readonly messages: ReadonlyArray<unknown>
  readonly summaries: ReadonlyArray<VlmImageUrlRewriteSummary>
  readonly totalVisualTokens: number
  readonly cachedVisualTokens: number
  readonly overallReuseBps: number
}

export type VlmDirtyTileEncoder = (
  tile: VlmTileDescriptor
) => Effect.Effect<Float32Array, VlmPrefixCacheError>

const encodeBe64 = (value: number): Buffer => {
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(value), 0)
  return buf
}

/**
 * Pure `HMAC-SHA256(tenant_salt, patch_sha256)` matching `vc_compute_patch_hmac` in
 * `psionic/lib/vision-cache.coax` and `ink_vision_compute_patch_hmac` in `inkling-vision.c`.
 */
export const computePatchHmac = (
  tenantSalt: Uint8Array,
  patchSha256: Uint8Array
): Uint8Array => {
  const mac = crypto.createHmac("sha256", tenantSalt)
  mac.update(patchSha256)
  return new Uint8Array(mac.digest())
}

/**
 * Position-bound merged-tile HMAC key matching `vc_compute_tile_hmac_key` in
 * `psionic/lib/vision-cache.coax` and `ink_vision_compute_tile_key` in `inkling-vision.c` bit-for-bit:
 *   `HMAC-SHA256(tenant_salt, "PSIONIC_VTILE001" || be64(grid_h) || be64(grid_w) || be64(tile_y) || be64(tile_x) || SHA256(patch_bytes))`
 */
export const computeTileHmacKey = (input: {
  readonly tenantSalt: Uint8Array
  readonly patchBytes: Uint8Array
  readonly tileY: number
  readonly tileX: number
  readonly gridH: number
  readonly gridW: number
}): { readonly patchSha256: Uint8Array; readonly patchHmac: Uint8Array; readonly tileKey: Uint8Array } => {
  const patchSha256 = new Uint8Array(crypto.createHash("sha256").update(input.patchBytes).digest())
  const patchHmac = computePatchHmac(input.tenantSalt, patchSha256)
  const msg = Buffer.concat([
    Buffer.from(VLM_TILE_DOMAIN, "ascii"),
    encodeBe64(input.gridH),
    encodeBe64(input.gridW),
    encodeBe64(input.tileY),
    encodeBe64(input.tileX),
    Buffer.from(patchSha256)
  ])
  const tileKey = new Uint8Array(crypto.createHmac("sha256", input.tenantSalt).update(msg).digest())
  msg.fill(0)
  return { patchSha256, patchHmac, tileKey }
}

/**
 * Compute snapped target dimensions so `n_merged = (dst_h/40) * (dst_w/40) <= maxVisualTokens`
 * (keeping multi-screenshot Desktop agent loops inside the ~256-512 visual token budget).
 */
export const computeDownsampledVlmDims = (
  width: number,
  height: number,
  maxVisualTokens: number = VLM_DEFAULT_MAX_VISUAL_TOKENS
): { readonly dstWidth: number; readonly dstHeight: number; readonly gridH: number; readonly gridW: number } => {
  const tile = VLM_MERGED_TILE_PX
  const clampedBudget = Math.max(1, Math.floor(maxVisualTokens))
  let gridW = Math.max(1, Math.round(width / tile))
  let gridH = Math.max(1, Math.round(height / tile))
  if (gridW * gridH > clampedBudget) {
    const scale = Math.sqrt(clampedBudget / (gridW * gridH))
    gridW = Math.max(1, Math.floor(gridW * scale))
    gridH = Math.max(1, Math.floor(gridH * scale))
    while (gridW * gridH > clampedBudget && (gridW > 1 || gridH > 1)) {
      if (gridW >= gridH && gridW > 1) gridW -= 1
      else if (gridH > 1) gridH -= 1
    }
  }
  return {
    dstWidth: gridW * tile,
    dstHeight: gridH * tile,
    gridH,
    gridW
  }
}

/**
 * Resize an RGB/RGBA screenshot (nearest-box fast path when dimensions differ, zero-copy when equal)
 * and slice into `gridH * gridW` 40x40 (2x2-merged 20x20 patch) tiles with HMAC-SHA256 keys.
 */
export const extractScreenshotTiles = (
  screenshot: VlmRawScreenshot,
  tenantSalt: Uint8Array,
  maxVisualTokens: number = VLM_DEFAULT_MAX_VISUAL_TOKENS
): Effect.Effect<
  { readonly gridH: number; readonly gridW: number; readonly tiles: ReadonlyArray<VlmTileDescriptor> },
  VlmPrefixCacheError
> =>
  Effect.gen(function*() {
    if (tenantSalt.byteLength < 8 || tenantSalt.byteLength > 64) {
      return yield* new VlmPrefixCacheError({
        code: "invalid_salt",
        message: "tenantSalt must be 8..64 bytes"
      })
    }
    const { width, height, channels, pixels } = screenshot
    if (width < 1 || height < 1 || (channels !== 3 && channels !== 4)) {
      return yield* new VlmPrefixCacheError({
        code: "invalid_image",
        message: "invalid screenshot width, height, or channels"
      })
    }
    const expectedLen = width * height * channels
    if (pixels.byteLength !== expectedLen) {
      return yield* new VlmPrefixCacheError({
        code: "invalid_image",
        message: `pixel buffer length ${pixels.byteLength} does not match ${width}x${height}x${channels}`
      })
    }

    const { dstWidth, dstHeight, gridH, gridW } = computeDownsampledVlmDims(
      width,
      height,
      maxVisualTokens
    )
    const tilePx = VLM_MERGED_TILE_PX
    const resized =
      dstWidth === width && dstHeight === height
        ? pixels
        : (() => {
            const out = new Uint8Array(dstWidth * dstHeight * channels)
            for (let y = 0; y < dstHeight; y++) {
              const sy = Math.min(height - 1, Math.floor((y * height) / dstHeight))
              for (let x = 0; x < dstWidth; x++) {
                const sx = Math.min(width - 1, Math.floor((x * width) / dstWidth))
                const srcOff = (sy * width + sx) * channels
                const dstOff = (y * dstWidth + x) * channels
                for (let c = 0; c < channels; c++) {
                  out[dstOff + c] = pixels[srcOff + c] ?? 0
                }
              }
            }
            return out
          })()

    const tiles: Array<VlmTileDescriptor> = []
    for (let ty = 0; ty < gridH; ty++) {
      for (let tx = 0; tx < gridW; tx++) {
        const patchBytes = new Uint8Array(tilePx * tilePx * channels)
        for (let dy = 0; dy < tilePx; dy++) {
          const srcRowStart = ((ty * tilePx + dy) * dstWidth + tx * tilePx) * channels
          const rowLen = tilePx * channels
          patchBytes.set(resized.subarray(srcRowStart, srcRowStart + rowLen), dy * rowLen)
        }
        const { patchSha256, patchHmac, tileKey } = computeTileHmacKey({
          tenantSalt,
          patchBytes,
          tileY: ty,
          tileX: tx,
          gridH,
          gridW
        })
        tiles.push({
          tileIndex: ty * gridW + tx,
          tileY: ty,
          tileX: tx,
          gridH,
          gridW,
          patchSha256Hex: Buffer.from(patchSha256).toString("hex"),
          patchHmacHex: Buffer.from(patchHmac).toString("hex"),
          tileKeyHex: Buffer.from(tileKey).toString("hex"),
          patchBytes
        })
      }
    }
    return { gridH, gridW, tiles }
  })

interface StoredTileEntry {
  readonly keyHex: string
  readonly keyBytes: Uint8Array
  readonly patchSha256Bytes: Uint8Array | null
  readonly embedding: Float32Array | null
  readonly byteSize: number
  readonly createdMs: number
  lruTick: number
}

interface TileCacheInternalState {
  readonly entries: Map<string, StoredTileEntry>
  usedBytes: number
  lruClock: number
  totalHits: number
  totalMisses: number
  totalEvictions: number
  totalZdrZeroes: number
}

const effectiveTtlMs = (cfg: VlmTileCacheConfig): number =>
  cfg.ttlMs > 0 ? cfg.ttlMs : cfg.zdrMode ? VLM_ZDR_DEFAULT_TTL_MS : 0

const isEntryExpired = (entry: StoredTileEntry, nowMs: number, effTtl: number): boolean => {
  if (effTtl <= 0) return false
  if (nowMs < entry.createdMs) return true
  return nowMs - entry.createdMs >= effTtl
}

const evictStoredEntry = (
  state: TileCacheInternalState,
  entry: StoredTileEntry,
  zdrMode: boolean
): void => {
  state.entries.delete(entry.keyHex)
  state.usedBytes = Math.max(0, state.usedBytes - entry.byteSize)
  if (zdrMode) {
    if (entry.embedding !== null) {
      entry.embedding.fill(0)
    }
    if (entry.patchSha256Bytes !== null) {
      entry.patchSha256Bytes.fill(0)
    }
    entry.keyBytes.fill(0)
    state.totalZdrZeroes += 1
  }
  state.totalEvictions += 1
}

export interface VlmScreenshotPrefixCacheApi {
  readonly encodeScreenshot: (input: {
    readonly screenshot: VlmRawScreenshot
    readonly tenantSalt: Uint8Array
    readonly cachePrompt: boolean
    readonly embeddingDim: number
    readonly encodeDirtyTile: VlmDirtyTileEncoder
    readonly maxVisualTokens?: number | undefined
  }) => Effect.Effect<VlmTileEncodeResult, VlmPrefixCacheError>
  readonly planImageUrlTiles: (input: {
    readonly imageBytes: Uint8Array
    readonly tenantSalt: Uint8Array
    readonly cachePrompt: boolean
    readonly tileCount?: number | undefined
  }) => Effect.Effect<VlmImageUrlRewriteSummary, VlmPrefixCacheError>
  readonly rewriteMultimodalMessages: (input: {
    readonly messages: ReadonlyArray<unknown>
    readonly tenantSalt: Uint8Array
    readonly cachePrompt: boolean
  }) => Effect.Effect<VlmMultimodalRewriteOutput, VlmPrefixCacheError>
  readonly sweepExpired: () => Effect.Effect<number>
  readonly zeroAndClear: () => Effect.Effect<number>
  readonly getMetrics: () => Effect.Effect<VlmPrefixCacheMetrics>
}

export class VlmScreenshotPrefixCache extends Context.Service<
  VlmScreenshotPrefixCache,
  VlmScreenshotPrefixCacheApi
>()("openagents/VlmScreenshotPrefixCache") {}

export const makeVlmScreenshotPrefixCache = (
  partialCfg?: Partial<VlmTileCacheConfig>
): Effect.Effect<VlmScreenshotPrefixCacheApi> =>
  Effect.gen(function*() {
    const cfg: VlmTileCacheConfig = {
      ...DEFAULT_VLM_TILE_CACHE_CONFIG,
      ...partialCfg
    }
    const effTtl = effectiveTtlMs(cfg)
    const digestStore: VlmTileDigestStore | null =
      cfg.digestStore ??
      (cfg.convexAdmin ? makeConvexVlmTileDigestStore(cfg.convexAdmin) : null)
    const stateRef = yield* Ref.make<TileCacheInternalState>({
      entries: new Map(),
      usedBytes: 0,
      lruClock: 0,
      totalHits: 0,
      totalMisses: 0,
      totalEvictions: 0,
      totalZdrZeroes: 0
    })

    const lookupTile = (keyHex: string, wantDim: number, nowMs: number) =>
      Ref.modify(stateRef, (state): [Float32Array | null, TileCacheInternalState] => {
        const entry = state.entries.get(keyHex)
        if (!entry) {
          state.totalMisses += 1
          return [null, state]
        }
        if (isEntryExpired(entry, nowMs, effTtl)) {
          evictStoredEntry(state, entry, cfg.zdrMode)
          state.totalMisses += 1
          return [null, state]
        }
        if (entry.embedding === null || entry.embedding.length !== wantDim) {
          state.totalMisses += 1
          return [null, state]
        }
        state.lruClock += 1
        entry.lruTick = state.lruClock
        state.totalHits += 1
        return [new Float32Array(entry.embedding), state]
      })

    const lookupTileDigest = (keyHex: string, nowMs: number) =>
      Ref.modify(stateRef, (state): [boolean, TileCacheInternalState] => {
        const entry = state.entries.get(keyHex)
        if (!entry) {
          return [false, state]
        }
        if (isEntryExpired(entry, nowMs, effTtl)) {
          evictStoredEntry(state, entry, cfg.zdrMode)
          return [false, state]
        }
        state.lruClock += 1
        entry.lruTick = state.lruClock
        state.totalHits += 1
        return [true, state]
      })

    const recordDigestMiss = () =>
      Ref.update(stateRef, (state) => {
        state.totalMisses += 1
        return state
      })

    const recordDigestHit = () =>
      Ref.update(stateRef, (state) => {
        state.totalHits += 1
        return state
      })

    const insertEntryInternal = (
      keyHex: string,
      patchSha256Bytes: Uint8Array | null,
      embedding: Float32Array | null,
      nowMs: number
    ) =>
      Ref.update(stateRef, (state) => {
        const byteSize =
          embedding !== null
            ? embedding.byteLength
            : patchSha256Bytes !== null
              ? patchSha256Bytes.byteLength
              : 32
        if (cfg.maxBytes === 0 || byteSize > cfg.maxBytes) return state

        const existing = state.entries.get(keyHex)
        if (existing) {
          evictStoredEntry(state, existing, cfg.zdrMode)
        }
        for (const candidate of [...state.entries.values()]) {
          if (isEntryExpired(candidate, nowMs, effTtl)) {
            evictStoredEntry(state, candidate, cfg.zdrMode)
          }
        }
        while (
          state.entries.size >= cfg.maxSlots ||
          state.usedBytes + byteSize > cfg.maxBytes
        ) {
          let victim: StoredTileEntry | null = null
          for (const candidate of state.entries.values()) {
            if (!victim || candidate.lruTick < victim.lruTick) {
              victim = candidate
            }
          }
          if (!victim) break
          evictStoredEntry(state, victim, cfg.zdrMode)
        }
        state.lruClock += 1
        const stored: StoredTileEntry = {
          keyHex,
          keyBytes: new Uint8Array(Buffer.from(keyHex, "hex")),
          patchSha256Bytes: patchSha256Bytes !== null ? new Uint8Array(patchSha256Bytes) : null,
          embedding: embedding !== null ? new Float32Array(embedding) : null,
          byteSize,
          createdMs: nowMs,
          lruTick: state.lruClock
        }
        state.entries.set(keyHex, stored)
        state.usedBytes += byteSize
        return state
      })

    const insertTile = (keyHex: string, embedding: Float32Array, nowMs: number) =>
      insertEntryInternal(keyHex, null, embedding, nowMs)

    const insertTileDigest = (keyHex: string, patchSha256Bytes: Uint8Array, nowMs: number) =>
      insertEntryInternal(keyHex, patchSha256Bytes, null, nowMs)

    const encodeScreenshot: VlmScreenshotPrefixCacheApi["encodeScreenshot"] = Effect.fn(
      "VlmScreenshotPrefixCache.encodeScreenshot"
    )(function*(input) {
      const startNs = yield* Clock.currentTimeNanos
      const nowMs = yield* Clock.currentTimeMillis
      const { gridH, gridW, tiles } = yield* extractScreenshotTiles(
        input.screenshot,
        input.tenantSalt,
        input.maxVisualTokens ?? cfg.maxVisualTokens
      )
      const nTiles = tiles.length
      const dim = input.embeddingDim
      const embeddings = new Float32Array(nTiles * dim)
      const tileKeysHex: Array<string> = []
      const dirtyTileIndices: Array<number> = []
      let hitTiles = 0

      for (const tile of tiles) {
        tileKeysHex.push(tile.tileKeyHex)
        if (input.cachePrompt && cfg.maxBytes > 0) {
          const cached = yield* lookupTile(tile.tileKeyHex, dim, nowMs)
          if (cached !== null) {
            embeddings.set(cached, tile.tileIndex * dim)
            hitTiles += 1
            continue
          }
        }
        dirtyTileIndices.push(tile.tileIndex)
        const computed = yield* input.encodeDirtyTile(tile)
        if (computed.length !== dim) {
          return yield* new VlmPrefixCacheError({
            code: "encoder_failed",
            message: `dirty tile encoder returned dim=${computed.length}, expected ${dim}`
          })
        }
        embeddings.set(computed, tile.tileIndex * dim)
        if (input.cachePrompt && cfg.maxBytes > 0) {
          yield* insertTile(tile.tileKeyHex, computed, nowMs)
        }
      }

      const endNs = yield* Clock.currentTimeNanos
      const elapsedMs = Number(endNs - startNs) / 1_000_000
      const dirtyTiles = dirtyTileIndices.length
      const reuseBps = nTiles > 0 ? Math.floor((hitTiles * 10_000) / nTiles) : 0
      return {
        gridH,
        gridW,
        nTiles,
        hitTiles,
        dirtyTiles,
        reuseBps,
        embeddings,
        embeddingDim: dim,
        tileKeysHex,
        dirtyTileIndices,
        elapsedMs
      }
    })

    const planImageUrlTiles: VlmScreenshotPrefixCacheApi["planImageUrlTiles"] = Effect.fn(
      "VlmScreenshotPrefixCache.planImageUrlTiles"
    )(function*(input) {
      if (input.tenantSalt.byteLength < 8 || input.tenantSalt.byteLength > 64) {
        return yield* new VlmPrefixCacheError({
          code: "invalid_salt",
          message: "tenantSalt must be 8..64 bytes"
        })
      }
      const nowMs = yield* Clock.currentTimeMillis
      const decoded = decodeImageToCanonicalRgb(input.imageBytes)

      let gridH: number
      let gridW: number
      const plannedTiles: Array<{ readonly keyHex: string; readonly patchSha256: Uint8Array }> = []

      if (decoded !== null) {
        const tilePx = VLM_MERGED_TILE_PX
        let dstWidth: number
        let dstHeight: number
        if (input.tileCount !== undefined) {
          const desired = Math.max(1, Math.min(cfg.maxVisualTokens, Math.trunc(input.tileCount)))
          gridW = Math.max(1, Math.round(Math.sqrt(desired)))
          gridH = Math.max(1, Math.ceil(desired / gridW))
          dstWidth = gridW * tilePx
          dstHeight = gridH * tilePx
        } else {
          const dims = computeDownsampledVlmDims(decoded.width, decoded.height, cfg.maxVisualTokens)
          gridW = dims.gridW
          gridH = dims.gridH
          dstWidth = dims.dstWidth
          dstHeight = dims.dstHeight
        }

        const resized =
          dstWidth === decoded.width && dstHeight === decoded.height
            ? decoded.rgb
            : (() => {
                const out = new Uint8Array(dstWidth * dstHeight * 3)
                for (let y = 0; y < dstHeight; y++) {
                  const sy = Math.min(decoded.height - 1, Math.floor((y * decoded.height) / dstHeight))
                  for (let x = 0; x < dstWidth; x++) {
                    const sx = Math.min(decoded.width - 1, Math.floor((x * decoded.width) / dstWidth))
                    const srcOff = (sy * decoded.width + sx) * 3
                    const dstOff = (y * dstWidth + x) * 3
                    out[dstOff] = decoded.rgb[srcOff] ?? 0
                    out[dstOff + 1] = decoded.rgb[srcOff + 1] ?? 0
                    out[dstOff + 2] = decoded.rgb[srcOff + 2] ?? 0
                  }
                }
                return out
              })()

        for (let ty = 0; ty < gridH; ty++) {
          for (let tx = 0; tx < gridW; tx++) {
            const patchBytes = new Uint8Array(tilePx * tilePx * 3)
            const rowBytes = tilePx * 3
            for (let dy = 0; dy < tilePx; dy++) {
              const srcRowStart = ((ty * tilePx + dy) * dstWidth + tx * tilePx) * 3
              patchBytes.set(resized.subarray(srcRowStart, srcRowStart + rowBytes), dy * rowBytes)
            }
            const { patchSha256, tileKey } = computeTileHmacKey({
              tenantSalt: input.tenantSalt,
              patchBytes,
              tileY: ty,
              tileX: tx,
              gridH,
              gridW
            })
            plannedTiles.push({
              keyHex: Buffer.from(tileKey).toString("hex"),
              patchSha256
            })
          }
        }
      } else {
        // Raw RGB / opaque buffer fallback when input is not a PNG/JPEG/BMP/PPM container
        const desiredTiles = Math.max(1, Math.min(cfg.maxVisualTokens, input.tileCount ?? 16))
        gridW = Math.max(1, Math.round(Math.sqrt(desiredTiles)))
        gridH = Math.max(1, Math.ceil(desiredTiles / gridW))
        const totalFallbackTiles = gridH * gridW
        const chunkBytes = Math.max(1, Math.ceil(input.imageBytes.byteLength / totalFallbackTiles))
        for (let t = 0; t < totalFallbackTiles; t++) {
          const ty = Math.floor(t / gridW)
          const tx = t % gridW
          const start = Math.min(input.imageBytes.byteLength, t * chunkBytes)
          const end = Math.min(input.imageBytes.byteLength, start + chunkBytes)
          const slice =
            end > start ? input.imageBytes.subarray(start, end) : new Uint8Array([t & 0xff])
          const { patchSha256, tileKey } = computeTileHmacKey({
            tenantSalt: input.tenantSalt,
            patchBytes: slice,
            tileY: ty,
            tileX: tx,
            gridH,
            gridW
          })
          plannedTiles.push({
            keyHex: Buffer.from(tileKey).toString("hex"),
            patchSha256
          })
        }
      }

      const totalTiles = plannedTiles.length
      const tileKeysHex: Array<string> = []
      const dirtyTileIndices: Array<number> = []
      const pendingRemoteMissIndices: Array<number> = []
      let cachedVisualTokens = 0

      for (let t = 0; t < totalTiles; t++) {
        const planned = plannedTiles[t]!
        tileKeysHex.push(planned.keyHex)
        if (input.cachePrompt && cfg.maxBytes > 0) {
          const localHit = yield* lookupTileDigest(planned.keyHex, nowMs)
          if (localHit) {
            cachedVisualTokens += 1
            continue
          }
          pendingRemoteMissIndices.push(t)
        } else {
          dirtyTileIndices.push(t)
        }
      }

      if (input.cachePrompt && cfg.maxBytes > 0 && pendingRemoteMissIndices.length > 0) {
        const remoteHitSet =
          digestStore !== null
            ? yield* digestStore.hasDigests(
                pendingRemoteMissIndices.map((idx) => plannedTiles[idx]!.keyHex),
                nowMs
              )
            : new Set<string>()
        const newStoreEntries: Array<VlmTileDigestStoreEntry> = []
        const expiresAtMs = effTtl > 0 ? nowMs + effTtl : nowMs + VLM_ZDR_DEFAULT_TTL_MS

        for (const idx of pendingRemoteMissIndices) {
          const planned = plannedTiles[idx]!
          if (remoteHitSet.has(planned.keyHex)) {
            cachedVisualTokens += 1
            yield* recordDigestHit()
            yield* insertTileDigest(planned.keyHex, planned.patchSha256, nowMs)
          } else {
            dirtyTileIndices.push(idx)
            yield* recordDigestMiss()
            yield* insertTileDigest(planned.keyHex, planned.patchSha256, nowMs)
            newStoreEntries.push({
              tileKeyHex: planned.keyHex,
              patchSha256Hex: Buffer.from(planned.patchSha256).toString("hex"),
              expiresAtMs
            })
          }
        }
        if (digestStore !== null && newStoreEntries.length > 0) {
          yield* digestStore.putDigests(newStoreEntries, nowMs)
        }
      }

      const reuseBps = totalTiles > 0 ? Math.floor((cachedVisualTokens * 10_000) / totalTiles) : 0
      return {
        imageIndex: 0,
        gridH,
        gridW,
        totalVisualTokens: totalTiles,
        cachedVisualTokens,
        dirtyVisualTokens: dirtyTileIndices.length,
        reuseBps,
        dirtyTileIndices,
        tileKeysHex
      }
    })

    const decodeImageUrlBytes = (url: string): Uint8Array => {
      const comma = url.indexOf(",")
      if (url.startsWith("data:") && comma > 0) {
        const header = url.slice(0, comma)
        const payload = url.slice(comma + 1)
        if (header.includes(";base64")) {
          return new Uint8Array(Buffer.from(payload, "base64"))
        }
        return new Uint8Array(Buffer.from(payload, "utf8"))
      }
      return new Uint8Array(Buffer.from(url, "utf8"))
    }

    const rewriteMultimodalMessages: VlmScreenshotPrefixCacheApi["rewriteMultimodalMessages"] =
      Effect.fn("VlmScreenshotPrefixCache.rewriteMultimodalMessages")(function*(input) {
        const summaries: Array<VlmImageUrlRewriteSummary> = []
        const outMessages: Array<unknown> = []
        let imageIndex = 0

        for (const msg of input.messages) {
          if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
            outMessages.push(msg)
            continue
          }
          const rec = msg as Record<string, unknown>
          const content = rec["content"]
          if (!Array.isArray(content)) {
            outMessages.push(msg)
            continue
          }
          const nextContent: Array<unknown> = []
          for (const part of content) {
            if (typeof part !== "object" || part === null || Array.isArray(part)) {
              nextContent.push(part)
              continue
            }
            const partRec = part as Record<string, unknown>
            const partType =
              typeof partRec["type"] === "string" ? partRec["type"].trim().toLowerCase() : ""
            if (partType === "image_url" || partType === "input_image") {
              const rawImgUrl = partRec["image_url"]
              const urlStr =
                typeof rawImgUrl === "string"
                  ? rawImgUrl
                  : typeof rawImgUrl === "object" &&
                      rawImgUrl !== null &&
                      typeof (rawImgUrl as Record<string, unknown>)["url"] === "string"
                    ? String((rawImgUrl as Record<string, unknown>)["url"])
                    : typeof partRec["url"] === "string"
                      ? String(partRec["url"])
                      : ""
              if (urlStr.length > 0) {
                const rawBytes = decodeImageUrlBytes(urlStr)
                const plan = yield* planImageUrlTiles({
                  imageBytes: rawBytes,
                  tenantSalt: input.tenantSalt,
                  cachePrompt: input.cachePrompt
                })
                const summary: VlmImageUrlRewriteSummary = {
                  ...plan,
                  imageIndex
                }
                summaries.push(summary)
                imageIndex += 1
                nextContent.push({
                  ...partRec,
                  psionic_vlm_tile_cache: {
                    domain: VLM_TILE_DOMAIN,
                    tile_px: VLM_MERGED_TILE_PX,
                    grid_h: summary.gridH,
                    grid_w: summary.gridW,
                    total_visual_tokens: summary.totalVisualTokens,
                    cached_visual_tokens: summary.cachedVisualTokens,
                    reuse_bps: summary.reuseBps,
                    dirty_tile_indices: summary.dirtyTileIndices,
                    tile_keys_hex: summary.tileKeysHex
                  }
                })
                continue
              }
            }
            nextContent.push(part)
          }
          outMessages.push({ ...rec, content: nextContent })
        }

        const totalVisualTokens = summaries.reduce((acc, s) => acc + s.totalVisualTokens, 0)
        const cachedVisualTokens = summaries.reduce((acc, s) => acc + s.cachedVisualTokens, 0)
        const overallReuseBps =
          totalVisualTokens > 0 ? Math.floor((cachedVisualTokens * 10_000) / totalVisualTokens) : 0
        return {
          messages: outMessages,
          summaries,
          totalVisualTokens,
          cachedVisualTokens,
          overallReuseBps
        }
      })

    const sweepExpired: VlmScreenshotPrefixCacheApi["sweepExpired"] = Effect.fn(
      "VlmScreenshotPrefixCache.sweepExpired"
    )(function*() {
      const nowMs = yield* Clock.currentTimeMillis
      return yield* Ref.modify(stateRef, (state): [number, TileCacheInternalState] => {
        let swept = 0
        for (const entry of [...state.entries.values()]) {
          if (isEntryExpired(entry, nowMs, effTtl)) {
            evictStoredEntry(state, entry, cfg.zdrMode)
            swept += 1
          }
        }
        return [swept, state]
      })
    })

    const zeroAndClear: VlmScreenshotPrefixCacheApi["zeroAndClear"] = Effect.fn(
      "VlmScreenshotPrefixCache.zeroAndClear"
    )(function*() {
      return yield* Ref.modify(stateRef, (state): [number, TileCacheInternalState] => {
        const count = state.entries.size
        for (const entry of [...state.entries.values()]) {
          evictStoredEntry(state, entry, true)
        }
        return [count, state]
      })
    })

    const getMetrics: VlmScreenshotPrefixCacheApi["getMetrics"] = Effect.fn(
      "VlmScreenshotPrefixCache.getMetrics"
    )(function*() {
      const s = yield* Ref.get(stateRef)
      return {
        usedBytes: s.usedBytes,
        validSlots: s.entries.size,
        totalHits: s.totalHits,
        totalMisses: s.totalMisses,
        totalEvictions: s.totalEvictions,
        totalZdrZeroes: s.totalZdrZeroes
      }
    })

    return VlmScreenshotPrefixCache.of({
      encodeScreenshot,
      planImageUrlTiles,
      rewriteMultimodalMessages,
      sweepExpired,
      zeroAndClear,
      getMetrics
    })
  })

export const VlmScreenshotPrefixCacheLive = Layer.effect(
  VlmScreenshotPrefixCache,
  makeVlmScreenshotPrefixCache()
)

/**
 * Lightweight OCR & online-vs-backfill FP8 embeddings split classifier (IE-15 / Ch. 6.1-6.2):
 * routes dense PDF/document OCR away from the 35B LLM context and splits online RAG embeddings
 * from offline repo-indexing backfill (FP8 >= 99% cosine similarity target).
 */
export type MultimodalWorkloadLane =
  | "vlm_agent_screenshot"
  | "dedicated_ocr_lightweight"
  | "embeddings_online_rag"
  | "embeddings_offline_backfill_fp8"

export const classifyMultimodalWorkload = (input: {
  readonly kind: "image" | "pdf_document" | "embedding"
  readonly priority?: "interactive" | "backfill" | undefined
  readonly estimatedTextDensity?: "low" | "dense" | undefined
}): { readonly lane: MultimodalWorkloadLane; readonly targetMaxVisualTokens: number; readonly fp8Enabled: boolean } => {
  if (input.kind === "pdf_document" || input.estimatedTextDensity === "dense") {
    return {
      lane: "dedicated_ocr_lightweight",
      targetMaxVisualTokens: VLM_TARGET_MIN_VISUAL_TOKENS,
      fp8Enabled: true
    }
  }
  if (input.kind === "embedding") {
    return input.priority === "backfill"
      ? { lane: "embeddings_offline_backfill_fp8", targetMaxVisualTokens: 0, fp8Enabled: true }
      : { lane: "embeddings_online_rag", targetMaxVisualTokens: 0, fp8Enabled: true }
  }
  return {
    lane: "vlm_agent_screenshot",
    targetMaxVisualTokens: VLM_DEFAULT_MAX_VISUAL_TOKENS,
    fp8Enabled: true
  }
}
