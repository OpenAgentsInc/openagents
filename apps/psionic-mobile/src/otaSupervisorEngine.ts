import {
  PSIONIC_MOBILE_PMU1_SCHEMA_V1,
  type MobileOtaApplyResult,
  type MobileOtaStageResult,
  type MobileOtaStatus
} from "@openagentsinc/shared/mobile-bridge.ts"
import { sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import * as Semaphore from "effect/Semaphore"

export const PMU1_WIRE_SCHEMA = PSIONIC_MOBILE_PMU1_SCHEMA_V1
export const DEFAULT_PRODUCTION_OTA_FEED_URL = "https://releases.openagents.com/psionic-mobile/ota"
export const DEFAULT_OTA_CHANNEL = "prod"

export function resolvePmu1ManifestUrl(options: {
  readonly feedUrl: string
  readonly runtimeFingerprint: string
  readonly channel?: string | undefined
}): string {
  const trimmed = options.feedUrl.trim()
  if (trimmed.endsWith(".json")) {
    return trimmed
  }
  const base = trimmed.replace(/\/+$/, "")
  const ch = (options.channel ?? DEFAULT_OTA_CHANNEL).trim() || DEFAULT_OTA_CHANNEL
  return `${base}/${ch}/${options.runtimeFingerprint}/latest.pmu1.json`
}

export function resolvePmu1CasBlobUrl(feedUrl: string, sha256: string): string {
  const trimmed = feedUrl.trim()
  let base: string
  if (trimmed.endsWith(".json")) {
    const parent = trimmed.slice(0, trimmed.lastIndexOf("/"))
    const parentSeg = parent.slice(parent.lastIndexOf("/") + 1)
    if (/^[0-9a-f]{64}$/i.test(parentSeg)) {
      const chDir = parent.slice(0, parent.lastIndexOf("/"))
      base = chDir.slice(0, chDir.lastIndexOf("/"))
    } else {
      base = parent
    }
  } else {
    base = trimmed.replace(/\/+$/, "")
  }
  return `${base}/cas/${sha256.toLowerCase()}.zst`
}

const FORBIDDEN_OTA_EXTS = [".wasm", ".dylib", ".so", ".dex", ".jar"] as const

export interface Pmu1FileDescriptor {
  readonly sha256: string
  readonly bytes: number
  readonly zstdSha256: string
  readonly zstdBytes: number
}

export interface Pmu1ManifestWire {
  readonly schema: string
  readonly format: string
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly totalBytes: number
  readonly ed25519Signature: string
  readonly files: Readonly<Record<string, Pmu1FileDescriptor>>
}

export interface OtaRemoteFeedTransport {
  readonly fetchLatestManifest: () => Effect.Effect<Pmu1ManifestWire, Error>
  readonly fetchCasZstdBlob: (sha256: string) => Effect.Effect<Uint8Array, Error>
  readonly decompressZstd: (compressed: Uint8Array) => Effect.Effect<Uint8Array, Error>
  readonly verifySignature: (
    canonicalPayloadUtf8: Uint8Array,
    signatureBase64Url: string
  ) => Effect.Effect<boolean, never>
}

export interface OtaSupervisorEngineConfig {
  readonly embeddedGeneration: number
  readonly runtimeFingerprint: string
  readonly embeddedAssets: Readonly<Record<string, Uint8Array>>
  readonly transport: OtaRemoteFeedTransport
  readonly quarantineStrikeThreshold?: number | undefined
}

export interface OtaSupervisorEngine {
  readonly observeSync: () => {
    readonly status: MobileOtaStatus
    readonly servingGeneration: number
  }
  readonly getStatus: Effect.Effect<MobileOtaStatus>
  readonly getServingGeneration: Effect.Effect<number>
  readonly checkAndStage: Effect.Effect<MobileOtaStageResult, Error>
  readonly bootNextLaunch: Effect.Effect<{
    readonly slot: "embedded" | "active_ota" | "staged_ota"
    readonly servingGeneration: number
  }>
  readonly markInteractive: Effect.Effect<{
    readonly promotedGeneration: number | undefined
    readonly status: MobileOtaStatus
  }>
  readonly expireWatchdog: Effect.Effect<{
    readonly rolledBackToGeneration: number
    readonly quarantinedGeneration: number | undefined
    readonly status: MobileOtaStatus
  }>
  readonly applyStaged: (busyState: {
    readonly voiceActive: boolean
    readonly turnActive: boolean
    readonly approvalPending: boolean
    readonly hasUnsentDraft: boolean
  }) => Effect.Effect<MobileOtaApplyResult>
}

export function isAdmittedOtaAssetPath(relPath: string): boolean {
  if (relPath.length === 0 || relPath.length > 512) return false
  if (relPath.startsWith("/")) return false
  for (let i = 0; i < relPath.length; i++) {
    const code = relPath.charCodeAt(i)
    if (code <= 32 || code >= 127 || code === 92 || code === 37) return false
  }
  if (relPath.includes("..")) return false
  for (const ext of FORBIDDEN_OTA_EXTS) {
    if (relPath.endsWith(ext)) return false
  }
  return true
}

export function formatPmu1CanonicalManifestString(manifest: Pmu1ManifestWire): string {
  const sortedPaths = Object.keys(manifest.files).sort()
  const lines = [
    "pmu1-manifest-v1",
    manifest.format,
    String(manifest.generation),
    manifest.runtimeFingerprint,
    String(manifest.totalBytes)
  ]
  for (const rel of sortedPaths) {
    const f = manifest.files[rel]!
    lines.push(`${rel}:${f.sha256}:${f.bytes}:${f.zstdSha256}:${f.zstdBytes}`)
  }
  return lines.join("\n")
}

export function selectPmu1BootSlot(options: {
  readonly embeddedGeneration: number
  readonly activeGeneration: number
  readonly stagedGeneration: number
  readonly stagedStrikes: number
  readonly quarantinedGenerations: ReadonlySet<number>
  readonly strikeThreshold: number
}): "embedded" | "active_ota" | "staged_ota" {
  if (options.embeddedGeneration < 0) return "embedded"
  if (
    options.stagedGeneration > options.embeddedGeneration &&
    options.stagedGeneration > options.activeGeneration &&
    !options.quarantinedGenerations.has(options.stagedGeneration) &&
    options.stagedStrikes >= 0 &&
    options.stagedStrikes < options.strikeThreshold
  ) {
    return "staged_ota"
  }
  if (
    options.activeGeneration > options.embeddedGeneration &&
    !options.quarantinedGenerations.has(options.activeGeneration)
  ) {
    return "active_ota"
  }
  return "embedded"
}

export const makeOtaSupervisorEngine = (
  config: OtaSupervisorEngineConfig
): Effect.Effect<OtaSupervisorEngine> =>
  Effect.gen(function* () {
    const mutex = yield* Semaphore.make(1)
    const strikeThreshold = config.quarantineStrikeThreshold ?? 2

    const casStore = new Map<string, Uint8Array>()
    const slotStore = new Map<number, Readonly<Record<string, Uint8Array>>>()

    for (const bytes of Object.values(config.embeddedAssets)) {
      casStore.set(sha256Hex(bytes), bytes)
    }

    let activeGeneration = 0
    let stagedGeneration = 0
    let stagedStrikes = 0
    let inFlightBootGeneration = 0
    const quarantined = new Set<number>()
    let bootSlot: "embedded" | "active_ota" | "staged_ota" = "embedded"
    let servingGeneration = config.embeddedGeneration
    let lastError: string | undefined

    const snapshotLocked = (): MobileOtaStatus => ({
      schema: PMU1_WIRE_SCHEMA,
      bootSlot,
      embeddedGeneration: config.embeddedGeneration,
      activeGeneration,
      stagedGeneration,
      stagedStrikes,
      quarantinedGenerations: Array.from(quarantined).sort((a, b) => a - b),
      runtimeFingerprint: config.runtimeFingerprint,
      ...(lastError ? { lastError } : {})
    })

    const recordStrikeLocked = (): number | undefined => {
      if (stagedGeneration <= 0) return undefined
      stagedStrikes += 1
      lastError = `Generation ${stagedGeneration} failed boot.markInteractive (strike ${stagedStrikes})`
      if (stagedStrikes >= strikeThreshold) {
        const badGen = stagedGeneration
        quarantined.add(badGen)
        stagedGeneration = 0
        stagedStrikes = 0
        slotStore.delete(badGen)
        return badGen
      }
      return undefined
    }

    const activateSelectedLocked = (): {
      readonly slot: "embedded" | "active_ota" | "staged_ota"
      readonly servingGeneration: number
    } => {
      if (stagedGeneration > 0 && !slotStore.has(stagedGeneration)) {
        stagedGeneration = 0
        stagedStrikes = 0
      }
      if (activeGeneration > 0 && !slotStore.has(activeGeneration)) {
        activeGeneration = 0
      }

      const selected = selectPmu1BootSlot({
        embeddedGeneration: config.embeddedGeneration,
        activeGeneration,
        stagedGeneration,
        stagedStrikes,
        quarantinedGenerations: quarantined,
        strikeThreshold
      })

      bootSlot = selected
      if (selected === "staged_ota") {
        servingGeneration = stagedGeneration
        inFlightBootGeneration = stagedGeneration
      } else if (selected === "active_ota") {
        servingGeneration = activeGeneration
        inFlightBootGeneration = 0
      } else {
        servingGeneration = config.embeddedGeneration
        inFlightBootGeneration = 0
      }
      return { slot: bootSlot, servingGeneration }
    }

    const getStatus = mutex.withPermits(1)(Effect.sync(() => snapshotLocked()))
    const getServingGeneration = mutex.withPermits(1)(Effect.sync(() => servingGeneration))

    const bootNextLaunch = mutex.withPermits(1)(
      Effect.sync(() => {
        if (inFlightBootGeneration > 0 && inFlightBootGeneration === stagedGeneration) {
          inFlightBootGeneration = 0
          recordStrikeLocked()
        } else {
          inFlightBootGeneration = 0
        }
        return activateSelectedLocked()
      })
    )

    const markInteractive = mutex.withPermits(1)(
      Effect.sync(() => {
        let promoted: number | undefined
        if (
          bootSlot === "staged_ota" &&
          stagedGeneration > 0 &&
          servingGeneration === stagedGeneration
        ) {
          const prevActive = activeGeneration
          activeGeneration = stagedGeneration
          promoted = activeGeneration
          stagedGeneration = 0
          stagedStrikes = 0
          inFlightBootGeneration = 0
          bootSlot = "active_ota"
          if (prevActive > 0 && prevActive !== activeGeneration) {
            slotStore.delete(prevActive)
          }
        } else {
          inFlightBootGeneration = 0
        }
        return { promotedGeneration: promoted, status: snapshotLocked() }
      })
    )

    const expireWatchdog = mutex.withPermits(1)(
      Effect.sync(() => {
        let quarantinedGen: number | undefined
        if (bootSlot === "staged_ota" && stagedGeneration > 0) {
          inFlightBootGeneration = 0
          quarantinedGen = recordStrikeLocked()
          if (
            activeGeneration > config.embeddedGeneration &&
            !quarantined.has(activeGeneration) &&
            slotStore.has(activeGeneration)
          ) {
            bootSlot = "active_ota"
            servingGeneration = activeGeneration
          } else {
            bootSlot = "embedded"
            servingGeneration = config.embeddedGeneration
          }
        }
        return {
          rolledBackToGeneration: servingGeneration,
          quarantinedGeneration: quarantinedGen,
          status: snapshotLocked()
        }
      })
    )

    const applyStaged = (busyState: {
      readonly voiceActive: boolean
      readonly turnActive: boolean
      readonly approvalPending: boolean
      readonly hasUnsentDraft: boolean
    }) =>
      mutex.withPermits(1)(
        Effect.sync((): MobileOtaApplyResult => {
          const busy =
            busyState.voiceActive ||
            busyState.turnActive ||
            busyState.approvalPending ||
            busyState.hasUnsentDraft
          if (busy) {
            return {
              applied: false,
              activeGeneration: servingGeneration,
              deferredReason: "session_busy_or_draft_unsent",
              status: snapshotLocked()
            }
          }
          if (stagedGeneration <= config.embeddedGeneration || stagedGeneration <= activeGeneration) {
            return {
              applied: false,
              activeGeneration: servingGeneration,
              deferredReason: "no_staged_update",
              status: snapshotLocked()
            }
          }
          const next = activateSelectedLocked()
          const applied = next.slot === "staged_ota"
          return {
            applied,
            activeGeneration: next.servingGeneration,
            ...(applied ? {} : { deferredReason: "staged_slot_unavailable" }),
            status: snapshotLocked()
          }
        })
      )

    const checkAndStage = mutex.withPermits(1)(
      Effect.gen(function* () {
        const manifest = yield* config.transport.fetchLatestManifest()
        if (manifest.schema !== PMU1_WIRE_SCHEMA || manifest.format !== "PMU1") {
          const msg = `Malformed PMU1 schema=${manifest.schema}`
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }
        if (!Number.isInteger(manifest.generation) || manifest.generation <= 0) {
          const msg = `Invalid PMU1 generation=${manifest.generation}`
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }
        if (
          manifest.runtimeFingerprint.length !== 64 ||
          manifest.runtimeFingerprint !== config.runtimeFingerprint
        ) {
          const msg = `Mismatched runtimeFingerprint`
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }
        // Already up-to-date (embedded or active generation >= manifest generation) -> clean no-op
        if (
          manifest.generation <= config.embeddedGeneration ||
          manifest.generation <= activeGeneration
        ) {
          lastError = undefined
          return {
            updated: false,
            stagedGeneration,
            downloadedBlobs: 0,
            reusedCachedBlobs: 0,
            downloadedBytes: 0,
            status: snapshotLocked()
          }
        }
        if (quarantined.has(manifest.generation)) {
          const msg = `Quarantined generation=${manifest.generation}`
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }

        if (manifest.generation === stagedGeneration && slotStore.has(stagedGeneration)) {
          lastError = undefined
          return {
            updated: false,
            stagedGeneration,
            downloadedBlobs: 0,
            reusedCachedBlobs: Object.keys(manifest.files).length,
            downloadedBytes: 0,
            status: snapshotLocked()
          }
        }

        const sortedPaths = Object.keys(manifest.files).sort()
        if (sortedPaths.length === 0 || !sortedPaths.includes("index.html")) {
          const msg = "PMU1 manifest missing index.html"
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }
        for (const rel of sortedPaths) {
          if (!isAdmittedOtaAssetPath(rel)) {
            const msg = `Forbidden OTA path: ${rel}`
            lastError = msg
            return yield* Effect.fail(new Error(msg))
          }
        }

        const canonicalUtf8 = utf8Encode(formatPmu1CanonicalManifestString(manifest))
        const sigValid = yield* config.transport.verifySignature(
          canonicalUtf8,
          manifest.ed25519Signature
        )
        if (!sigValid) {
          const msg = "Ed25519 signature verification failed"
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }

        const unpackedSlot: Record<string, Uint8Array> = {}
        let downloadedBlobs = 0
        let reusedCachedBlobs = 0
        let downloadedBytes = 0
        let computedTotal = 0

        for (const rel of sortedPaths) {
          const entry = manifest.files[rel]!
          const expectedSha = entry.sha256.toLowerCase()
          const cached = casStore.get(expectedSha)
          if (cached && cached.byteLength === entry.bytes && sha256Hex(cached) === expectedSha) {
            unpackedSlot[rel] = cached
            reusedCachedBlobs += 1
            computedTotal += cached.byteLength
            continue
          }

          const zstdBlob = yield* config.transport.fetchCasZstdBlob(expectedSha)
          if (
            zstdBlob.byteLength !== entry.zstdBytes ||
            sha256Hex(zstdBlob) !== entry.zstdSha256.toLowerCase()
          ) {
            const msg = `CAS zstd hash mismatch for ${rel}`
            lastError = msg
            return yield* Effect.fail(new Error(msg))
          }

          const rawBytes = yield* config.transport.decompressZstd(zstdBlob)
          if (
            rawBytes.byteLength !== entry.bytes ||
            sha256Hex(rawBytes) !== expectedSha
          ) {
            const msg = `Decompressed asset hash mismatch for ${rel}`
            lastError = msg
            return yield* Effect.fail(new Error(msg))
          }

          casStore.set(expectedSha, rawBytes)
          unpackedSlot[rel] = rawBytes
          downloadedBlobs += 1
          downloadedBytes += zstdBlob.byteLength
          computedTotal += rawBytes.byteLength
        }

        if (computedTotal !== manifest.totalBytes) {
          const msg = `Unpacked totalBytes ${computedTotal} !== ${manifest.totalBytes}`
          lastError = msg
          return yield* Effect.fail(new Error(msg))
        }

        const prevStaged = stagedGeneration
        slotStore.set(manifest.generation, unpackedSlot)
        stagedGeneration = manifest.generation
        stagedStrikes = 0
        lastError = undefined
        if (prevStaged > 0 && prevStaged !== manifest.generation && prevStaged !== activeGeneration) {
          slotStore.delete(prevStaged)
        }

        return {
          updated: true,
          stagedGeneration,
          downloadedBlobs,
          reusedCachedBlobs,
          downloadedBytes,
          status: snapshotLocked()
        }
      })
    )

    return {
      observeSync: () => ({
        status: snapshotLocked(),
        servingGeneration
      }),
      getStatus,
      getServingGeneration,
      checkAndStage,
      bootNextLaunch,
      markInteractive,
      expireWatchdog,
      applyStaged
    }
  })
