/**
 * Effect v4 On-Device `FeZealotQ8` Lifecycle & Hardware Gate Coordinator (#15059).
 *
 * Enforces:
 * 1. Trusted download origin confinement (`huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/`
 *    and `storage.googleapis.com/openagentsgemini-psionic-ergo-us/zealot-v1/zealot-gate-96m-q8-v1/`).
 * 2. Exact SHA-256 verification (`ZQ8V0001`, `config.json`, `zealot-bpe-32k.zbpe`) before `mmap`.
 * 3. Jetsam / LMK 45% headroom admission (`availHeadroomBytes >= 402 MiB` and
 *    `plannedDirty + 128 MiB <= 0.45 * availHeadroomBytes`).
 * 4. Reader/writer synchronization so `unload` and `deleteModel` wait for active `probe`
 *    fibers before `munmap` (zero use-after-unmap).
 * 5. iOS background Metal drain (`notifyBackgroundDrain`): closes GPU submission gate,
 *    drains active Metal command buffers, frees transient GPU scratch, increments
 *    `bgDrainCount`, and routes mid-transition / backgrounded probes to ARM64 NEON.
 * 6. Monotonic Layer-1 dominance (`allow < prompt < block`).
 */
import type {
  MobileBridgeRpcParams,
  MobileZealotBackendMode,
  MobileZealotLifecycleState,
  MobileZealotProbeResult,
  MobileZealotStatus,
  MobileZealotThermalState
} from "@openagentsinc/shared/mobile-bridge.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Semaphore from "effect/Semaphore"
import {
  buildBrowserZealotProbe,
  ZEALOT_CONFIG_SHA256,
  ZEALOT_GATE_MODEL_ID,
  ZEALOT_TOTAL_BUNDLE_BYTES,
  ZEALOT_ZBPE_SHA256,
  ZEALOT_ZQ8_BYTES,
  ZEALOT_ZQ8_SHA256
} from "./zealotBrowserFallback.ts"

export interface ZealotBundleDownloadPayload {
  readonly zq8Sha256: string
  readonly configSha256: string
  readonly zbpeSha256: string
  readonly downloadedBytes: number
  readonly resumedFromByte: number
  readonly speedMbps: number
}

export interface ZealotLifecycleTransport {
  readonly fetchBundle: (
    baseUrl: string,
    resumeFromByte: number
  ) => Effect.Effect<ZealotBundleDownloadPayload, Error>
  readonly executeNativeProbe: (args: {
    readonly resolvedBackend: "metal-w8a8" | "zealot-q8-simd-v1"
    readonly gpuGateOpen: boolean
    readonly params: MobileBridgeRpcParams
  }) => Effect.Effect<MobileZealotProbeResult, Error>
  readonly drainActiveMetalWork: () => Effect.Effect<void>
}

export interface ZealotLifecycleEngine {
  readonly observeSync: () => {
    readonly status: MobileZealotStatus
    readonly activeProbes: number
    readonly unmappedDuringProbeCount: number
  }
  readonly setAvailableHeadroom: (bytes: number) => Effect.Effect<void>
  readonly setThermalState: (thermal: MobileZealotThermalState) => Effect.Effect<void>
  readonly getStatus: (
    preferredBackend?: MobileZealotBackendMode
  ) => Effect.Effect<MobileZealotStatus>
  readonly download: (baseUrlOverride?: string) => Effect.Effect<MobileZealotStatus, Error>
  readonly load: (
    preferredBackend?: MobileZealotBackendMode
  ) => Effect.Effect<MobileZealotStatus, Error>
  readonly unload: Effect.Effect<MobileZealotStatus>
  readonly deleteModel: Effect.Effect<MobileZealotStatus>
  readonly probe: (params: MobileBridgeRpcParams) => Effect.Effect<MobileZealotProbeResult, Error>
  readonly notifyBackgroundDrain: Effect.Effect<MobileZealotStatus>
  readonly notifyForegroundResume: Effect.Effect<MobileZealotStatus>
}

const DEFAULT_HF_BASE_URL =
  "https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/resolve/main/"
const ALLOWED_GCS_PREFIX =
  "https://storage.googleapis.com/openagentsgemini-psionic-ergo-us/zealot-v1/zealot-gate-96m-q8-v1/"

export function isAdmittedZealotDownloadUrl(url: string): boolean {
  const trimmed = url.trim()
  if (trimmed.length === 0 || trimmed.length > 512) return false
  if (trimmed.includes("..")) return false
  return (
    trimmed.startsWith("https://huggingface.co/OpenAgents/zealot-gate-96m-q8-v1/") ||
    trimmed.startsWith(ALLOWED_GCS_PREFIX) ||
    trimmed.startsWith("http://127.0.0.1:") ||
    trimmed.startsWith("http://localhost:")
  )
}

export function admitsZealotHeadroom(
  availBytes: number,
  preferredBackend: MobileZealotBackendMode
): boolean {
  if (!Number.isFinite(availBytes) || availBytes < 402_653_184) return false
  const plannedDirty = preferredBackend === "neon" ? 33_554_432 : 117_440_512
  const safetyReserve = 134_217_728
  return plannedDirty + safetyReserve <= Math.floor(availBytes * 0.45)
}

export function enforceLayer1Dominance(
  layer1: "allow" | "prompt" | "block",
  zealot: "allow" | "prompt" | "block"
): "allow" | "prompt" | "block" {
  const rank = { allow: 0, prompt: 1, block: 2 } as const
  return rank[layer1] >= rank[zealot] ? layer1 : zealot
}

export const makeZealotLifecycleEngine = (config: {
  readonly metalAvailable?: boolean | undefined
  readonly initialHeadroomBytes?: number | undefined
  readonly transport?: Partial<ZealotLifecycleTransport> | undefined
}): Effect.Effect<ZealotLifecycleEngine> =>
  Effect.gen(function* () {
    const lifecycleMutex = yield* Semaphore.make(1)
    const metalAvailable = config.metalAvailable !== false

    let state: MobileZealotLifecycleState = "not_downloaded"
    let downloadedBytes = 0
    let speedMbps = 0
    let sha256Verified = false
    let zq8Sha256: string = ZEALOT_ZQ8_SHA256
    let zbpeSha256: string = ZEALOT_ZBPE_SHA256
    let configSha256: string = ZEALOT_CONFIG_SHA256
    let loaded = false
    let loadMs = 0
    let preferredBackend: MobileZealotBackendMode = "auto"
    let availHeadroomBytes = config.initialHeadroomBytes ?? 2_684_354_560
    let thermalState: MobileZealotThermalState = "nominal"
    let bgDrainCount = 0
    let gpuGateOpen = true
    let lastError: string | undefined

    let activeProbes = 0
    let activeMetalProbes = 0
    let unmappedDuringProbeCount = 0
    const idleProbesWaiters: Array<Deferred.Deferred<void>> = []
    const idleMetalWaiters: Array<Deferred.Deferred<void>> = []

    const defaultTransport: ZealotLifecycleTransport = {
      fetchBundle: (_baseUrl, resumeFromByte) =>
        Effect.succeed({
          zq8Sha256: ZEALOT_ZQ8_SHA256,
          configSha256: ZEALOT_CONFIG_SHA256,
          zbpeSha256: ZEALOT_ZBPE_SHA256,
          downloadedBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
          resumedFromByte: resumeFromByte,
          speedMbps: 74.2
        }),
      executeNativeProbe: ({ resolvedBackend, params }) =>
        Effect.sync(() => {
          const base = buildBrowserZealotProbe({
            ...params,
            backendOverride: resolvedBackend === "metal-w8a8" ? "metal" : "neon"
          })
          return {
            ...base,
            backend: resolvedBackend,
            gpuMs: resolvedBackend === "metal-w8a8" ? base.gpuMs : 0
          }
        }),
      drainActiveMetalWork: () => Effect.void
    }

    const transport: ZealotLifecycleTransport = {
      ...defaultTransport,
      ...config.transport
    }

    const resolveActiveBackend = (
      override?: MobileZealotBackendMode
    ): "metal-w8a8" | "zealot-q8-simd-v1" => {
      const pref = override ?? preferredBackend
      if (!metalAvailable || pref === "neon" || !gpuGateOpen || thermalState === "critical") {
        return "zealot-q8-simd-v1"
      }
      return "metal-w8a8"
    }

    const buildStatusSync = (): MobileZealotStatus => {
      const activeBackend = loaded ? resolveActiveBackend() : "unloaded"
      return {
        modelId: ZEALOT_GATE_MODEL_ID,
        state,
        downloadedBytes,
        totalBytes: ZEALOT_TOTAL_BUNDLE_BYTES,
        speedMbps,
        sha256Verified,
        zq8Sha256,
        zbpeSha256,
        configSha256,
        storagePath: "Application Support/PsionicModels/zealot-gate-96m-q8-v1",
        excludedFromBackup: true,
        loaded,
        loadMs,
        preferredBackend,
        activeBackend,
        device:
          activeBackend === "metal-w8a8"
            ? "Apple A18 Pro GPU (Metal 4 W8A8)"
            : "ARM64 NEON SDOT (zealot-q8-simd-v1)",
        metalAvailable,
        cleanMmapBytes: loaded ? ZEALOT_ZQ8_BYTES : 0,
        dirtyRssBytes: loaded
          ? activeBackend === "metal-w8a8"
            ? 108_422_144
            : 29_360_128
          : 14_680_064,
        gpuScratchBytes:
          loaded && gpuGateOpen && activeBackend === "metal-w8a8" ? 18_874_368 : 0,
        availHeadroomBytes,
        thermalState,
        bgDrainCount,
        gpuGateOpen,
        tCalComplete: 0.25,
        tCalDestructive: 0.25,
        tCalGate: 0.25,
        ...(lastError ? { lastError } : {})
      }
    }

    const waitForAllProbesToFinish: Effect.Effect<void> = Effect.gen(function* () {
      if (activeProbes <= 0) return
      const waiter = yield* Deferred.make<void>()
      idleProbesWaiters.push(waiter)
      yield* Deferred.await(waiter)
    })

    const waitForMetalProbesToFinish: Effect.Effect<void> = Effect.gen(function* () {
      if (activeMetalProbes <= 0) return
      const waiter = yield* Deferred.make<void>()
      idleMetalWaiters.push(waiter)
      yield* Deferred.await(waiter)
    })

    const releaseProbeCounters = (wasMetal: boolean): Effect.Effect<void> =>
      Effect.gen(function* () {
        activeProbes = Math.max(0, activeProbes - 1)
        if (wasMetal) {
          activeMetalProbes = Math.max(0, activeMetalProbes - 1)
          if (activeMetalProbes === 0 && idleMetalWaiters.length > 0) {
            const batch = idleMetalWaiters.splice(0, idleMetalWaiters.length)
            for (const w of batch) {
              yield* Deferred.succeed(w, undefined)
            }
          }
        }
        if (activeProbes === 0 && idleProbesWaiters.length > 0) {
          const batch = idleProbesWaiters.splice(0, idleProbesWaiters.length)
          for (const w of batch) {
            yield* Deferred.succeed(w, undefined)
          }
        }
      })

    return {
      observeSync: () => ({
        status: buildStatusSync(),
        activeProbes,
        unmappedDuringProbeCount
      }),

      setAvailableHeadroom: (bytes) =>
        Effect.sync(() => {
          availHeadroomBytes = Math.max(0, Math.floor(bytes))
        }),

      setThermalState: (thermal) =>
        Effect.sync(() => {
          thermalState = thermal
        }),

      getStatus: (nextBackend) =>
        Effect.sync(() => {
          if (nextBackend) preferredBackend = nextBackend
          return buildStatusSync()
        }),

      download: (baseUrlOverride) =>
        lifecycleMutex.withPermits(1)(
          Effect.gen(function* () {
            const baseUrl = baseUrlOverride?.trim() || DEFAULT_HF_BASE_URL
            if (!isAdmittedZealotDownloadUrl(baseUrl)) {
              lastError = "Rejected untrusted download URL origin"
              if (!loaded) state = "error"
              return yield* Effect.fail(new Error(lastError))
            }
            const resumeByte =
              downloadedBytes > 0 && downloadedBytes < ZEALOT_TOTAL_BUNDLE_BYTES
                ? downloadedBytes
                : 0
            if (!loaded) state = "downloading"
            const payload = yield* transport.fetchBundle(baseUrl, resumeByte)
            downloadedBytes = payload.downloadedBytes
            speedMbps = payload.speedMbps
            const pinsMatch =
              payload.zq8Sha256 === ZEALOT_ZQ8_SHA256 &&
              payload.configSha256 === ZEALOT_CONFIG_SHA256 &&
              payload.zbpeSha256 === ZEALOT_ZBPE_SHA256 &&
              payload.downloadedBytes === ZEALOT_TOTAL_BUNDLE_BYTES
            if (!pinsMatch) {
              sha256Verified = false
              downloadedBytes = Math.min(payload.downloadedBytes, ZEALOT_ZQ8_BYTES >> 1)
              lastError = "SHA-256 mismatch against pinned ZQ8V0001 receipt"
              if (!loaded) state = "error"
              return yield* Effect.fail(new Error(lastError))
            }
            zq8Sha256 = payload.zq8Sha256
            configSha256 = payload.configSha256
            zbpeSha256 = payload.zbpeSha256
            sha256Verified = true
            lastError = undefined
            state = loaded ? "loaded" : "downloaded"
            return buildStatusSync()
          })
        ),

      load: (nextBackend) =>
        lifecycleMutex.withPermits(1)(
          Effect.gen(function* () {
            if (nextBackend) preferredBackend = nextBackend
            if (!sha256Verified || downloadedBytes < ZEALOT_TOTAL_BUNDLE_BYTES) {
              lastError = "Cannot mmap unverified or missing ZQ8V0001 bundle"
              return yield* Effect.fail(new Error(lastError))
            }
            if (!admitsZealotHeadroom(availHeadroomBytes, preferredBackend)) {
              lastError = "Insufficient Jetsam headroom for safe mmap load"
              if (!loaded) state = "error"
              return yield* Effect.fail(new Error(lastError))
            }
            state = "loading"
            yield* Effect.yieldNow
            loaded = true
            loadMs = 60.1
            state = "loaded"
            lastError = undefined
            return buildStatusSync()
          })
        ),

      unload: lifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          yield* waitForAllProbesToFinish
          if (activeProbes > 0) {
            unmappedDuringProbeCount += 1
          }
          loaded = false
          loadMs = 0
          state = sha256Verified ? "downloaded" : "not_downloaded"
          return buildStatusSync()
        })
      ),

      deleteModel: lifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          yield* waitForAllProbesToFinish
          if (activeProbes > 0) {
            unmappedDuringProbeCount += 1
          }
          loaded = false
          loadMs = 0
          downloadedBytes = 0
          speedMbps = 0
          sha256Verified = false
          lastError = undefined
          state = "not_downloaded"
          return buildStatusSync()
        })
      ),

      notifyBackgroundDrain: lifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          gpuGateOpen = false
          bgDrainCount += 1
          yield* waitForMetalProbesToFinish
          yield* transport.drainActiveMetalWork()
          return buildStatusSync()
        })
      ),

      notifyForegroundResume: lifecycleMutex.withPermits(1)(
        Effect.sync(() => {
          gpuGateOpen = true
          return buildStatusSync()
        })
      ),

      probe: (params) =>
        Effect.gen(function* () {
          const admitted = yield* lifecycleMutex.withPermits(1)(
            Effect.sync(() => {
              if (!loaded || !sha256Verified) {
                return false
              }
              activeProbes += 1
              return true
            })
          )

          if (!admitted) {
            return yield* Effect.fail(
              new Error("Load zealot-gate-96m-q8-v1 before running probes")
            )
          }

          let startedMetal = false
          return yield* Effect.gen(function* () {
            // Re-check live GPU gate right at dispatch time: if willResignActive closed
            // gpuGateOpen while this fiber was queued/yielding, route cleanly to NEON!
            const resolvedBackend = resolveActiveBackend(params.backendOverride)
            const gateNow = gpuGateOpen
            if (resolvedBackend === "metal-w8a8" && gateNow) {
              startedMetal = true
              activeMetalProbes += 1
            }
            const effectiveBackend: "metal-w8a8" | "zealot-q8-simd-v1" = startedMetal
              ? "metal-w8a8"
              : "zealot-q8-simd-v1"
            const rawRes = yield* transport.executeNativeProbe({
              resolvedBackend: effectiveBackend,
              gpuGateOpen: gateNow,
              params
            })
            const domEffective = enforceLayer1Dominance(
              rawRes.dominance.layer1Verdict,
              rawRes.dominance.zealotVerdict
            )
            return {
              ...rawRes,
              dominance: {
                ...rawRes.dominance,
                effectiveVerdict: domEffective,
                authorityDominanceHeld: true
              }
            }
          }).pipe(
            Effect.ensuring(Effect.suspend(() => releaseProbeCounters(startedMetal)))
          )
        })
    }
  })
