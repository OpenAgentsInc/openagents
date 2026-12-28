/**
 * Pure Effect v4 Local Models, Residency v2, Hardlink Sideloading & 3-Stage Zeratul
 * Quickstart Engine (`#15121`, Epic `#15128`).
 *
 * Zero interior `Effect.run*` / `ManagedRuntime.make` escapes, zero process-global
 * mutable state, and zero cloud/third-party host literals.
 */
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Semaphore from "effect/Semaphore"
import {
  LocalModelsControlError,
  type LocalHardwareSnapshot,
  type LocalModelActivateResponse,
  type LocalModelCatalogResponse,
  type LocalModelDeleteResponse,
  type LocalModelDownloadBrowsedRequest,
  type LocalModelDownloadRequest,
  type LocalModelEjectResponse,
  type LocalModelJobKind,
  type LocalModelJobProgressEvent,
  type LocalModelJobSnapshot,
  type LocalModelJobStage,
  type LocalModelJobsResponse,
  type LocalModelQuickstartRequest,
  type LocalModelSearchFilesResponse,
  type LocalModelSearchResponse,
  type LocalModelServerAction,
  type LocalModelSideloadRequest,
  type LocalModelSideloadResponse,
  type LocalModelsStatusResponse
} from "../protocol/localModelsSchemas.ts"
import { ensurePsionicReleaseBinaries } from "./binaryResolver.ts"
import { ensureDragoonStackReady, stopManagedDragoonServer } from "./dragoonStack.ts"
import { probeHardware, type ProbeHardwareOptions, type PsionicHardwareReport } from "./hardware.ts"
import {
  MAX_RECENT_JOBS, QUICKSTART_DISK_MARGIN_BYTES, TrailingSlopeSpeedWindow,
  buildBrowsedDownloadArtifacts, buildLocalModelCatalogEffect, buildLocalModelsStatusSnapshot,
  buildLoopbackSidecarUrl, computeFileSha256, computeNetBytesForArtifactsEffect,
  defaultPlanPackArtifacts, defaultPlanQuickstartThreeTierArtifacts, downloadArtifactWithRangeEffect,
  getPartSizeSync, inspectLiveS2RuntimeOnLoopback, isFileInstalledSync,
  isLocalRuntimeStoppedByUserFence, loadPersistedLocalModelStateSync,
  readHeavyMetalLockHolderInfo, releaseHeavyMetalLockHolderInfo,
  resolveLocalRuntimeStopFencePath, scrubLocalModelsSecretMessage,
  searchModelsOperation, searchRepoFilesOperation, sideloadModelOperation,
  toMemoryFitInput, unlinkPsionicPathsOnly, writeAtomicJsonSync, writeLocalModelPrefsSync,
  type CustomRegisteredModel, type PlannedDownloadArtifact, type S2RuntimeStateOverride
} from "./localModelQuickstartHelpers.ts"
import { BYTES_PER_GIB, evaluateHardwareTierAndSummary } from "./memoryEstimator.ts"
import { tryReuseLocalModelBlob, type ExtraModelCacheRootInput } from "./modelCacheReuse.ts"
import { INKLING_2_MINI_MODEL_PACK, PQ4A_MODEL_PACK, getLocalModelPack } from "./modelPacks.ts"
import { ensureZeratulStackReady, stopManagedZealotGateServer } from "./zeratulZealotStack.ts"

export {
  TrailingSlopeSpeedWindow, buildLoopbackSidecarUrl,
  isLocalRuntimeStoppedByUserFence, readHeavyMetalLockHolderInfo,
  resolveLocalRuntimeStopFencePath, scrubLocalModelsSecretMessage,
  type CustomRegisteredModel, type PlannedDownloadArtifact, type S2RuntimeStateOverride
}

interface InternalJobRecord {
  snapshot: LocalModelJobSnapshot
  artifacts: ReadonlyArray<PlannedDownloadArtifact>
  preferHighQuality: boolean
  pinnedPackRequested: boolean
  engineCompleted: boolean
  startStopGeneration: number
  fiber: Fiber.Fiber<void, never> | null
  interruptReason: "pause" | "cancel" | null
  speedWindow: TrailingSlopeSpeedWindow
  networkDownloadedAtStart: number
}

interface ResumableJobMeta {
  readonly artifacts: ReadonlyArray<PlannedDownloadArtifact>
  readonly preferHighQuality: boolean
  readonly pinnedPackRequested: boolean
  readonly engineCompleted: boolean
}

export interface MakeLocalModelQuickstartEngineOptions {
  readonly homeDir?: string | undefined
  readonly modelsRootDir?: string | undefined
  readonly stateDir?: string | undefined
  readonly extraCacheRoots?: ReadonlyArray<ExtraModelCacheRootInput> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly probeHardwareFn?: ((opts?: ProbeHardwareOptions) => Promise<PsionicHardwareReport>) | undefined
  readonly ensureBinariesFn?: (() => Promise<void>) | undefined
  readonly planArtifactsFn?: ((input: {
    readonly kind: LocalModelJobKind
    readonly packId: string
    readonly hardware: LocalHardwareSnapshot
    readonly modelsRootDir: string
    readonly preferHighQuality: boolean
  }) => ReadonlyArray<PlannedDownloadArtifact>) | undefined
  readonly bootStackFn?: ((input: {
    readonly activeModelId: string | null
  }) => Promise<void>) | undefined
  readonly stopStackFn?: (() => Promise<void>) | undefined
  readonly ejectS2Fn?: (() => Promise<void>) | undefined
  readonly resolveContentionFn?: ((holderPid: number | null) => Promise<void>) | undefined
  readonly inspectS2RuntimeFn?: (() => Promise<S2RuntimeStateOverride>) | undefined
  readonly writeLocalPreferencesFn?: ((patch: {
    readonly mode: "local"
    readonly provider: string
    readonly model: string
    readonly activePackId?: string | undefined
  }) => Effect.Effect<void>) | undefined
  readonly onJobEvent?: ((event: LocalModelJobProgressEvent) => Effect.Effect<void>) | undefined
  readonly onSetupUpdated?: (() => Effect.Effect<void>) | undefined
}

export interface LocalModelQuickstartEngineShape {
  readonly getHardware: (options?: { readonly forceRefresh?: boolean | undefined }) => Effect.Effect<LocalHardwareSnapshot, LocalModelsControlError>
  readonly getCatalog: () => Effect.Effect<LocalModelCatalogResponse, LocalModelsControlError>
  readonly getStatus: () => Effect.Effect<LocalModelsStatusResponse, LocalModelsControlError>
  readonly getJobs: () => Effect.Effect<LocalModelJobsResponse>
  readonly startQuickstart: (request: LocalModelQuickstartRequest) => Effect.Effect<LocalModelJobSnapshot, LocalModelsControlError>
  readonly startPackDownload: (request: LocalModelDownloadRequest) => Effect.Effect<LocalModelJobSnapshot, LocalModelsControlError>
  readonly pauseJob: (jobId?: string | undefined) => Effect.Effect<LocalModelJobSnapshot, LocalModelsControlError>
  readonly resumeJob: (jobId?: string | undefined) => Effect.Effect<LocalModelJobSnapshot, LocalModelsControlError>
  readonly cancelJob: (jobId?: string | undefined) => Effect.Effect<LocalModelJobSnapshot, LocalModelsControlError>
  readonly activateModel: (modelId: string) => Effect.Effect<LocalModelActivateResponse, LocalModelsControlError>
  readonly ejectModel: () => Effect.Effect<LocalModelEjectResponse, LocalModelsControlError>
  readonly serverAction: (action: LocalModelServerAction) => Effect.Effect<LocalModelsStatusResponse, LocalModelsControlError>
  readonly sideloadModel: (request: LocalModelSideloadRequest) => Effect.Effect<LocalModelSideloadResponse, LocalModelsControlError>
  readonly searchModels: (query: string) => Effect.Effect<LocalModelSearchResponse, LocalModelsControlError>
  readonly searchRepoFiles: (repoId: string) => Effect.Effect<LocalModelSearchFilesResponse, LocalModelsControlError>
  readonly downloadBrowsed: (request: LocalModelDownloadBrowsedRequest) => Effect.Effect<LocalModelJobSnapshot, LocalModelsControlError>
  readonly deleteModel: (id: string) => Effect.Effect<LocalModelDeleteResponse, LocalModelsControlError>
  readonly setS2RuntimeStateForTest: (patch: S2RuntimeStateOverride) => Effect.Effect<void>
}

export class LocalModelQuickstartEngine extends Context.Service<
  LocalModelQuickstartEngine,
  LocalModelQuickstartEngineShape
>()("@openagentsinc/agent/sidecars/LocalModelQuickstartEngine") {}

const failControl = (
  code: string,
  message: string,
  status: number
): Effect.Effect<never, LocalModelsControlError> =>
  Effect.fail(new LocalModelsControlError({ code, message, status }))

export const makeLocalModelQuickstartEngine = Effect.fn(
  "PsionicSidecars.LocalModelQuickstartEngine.make"
)(function* (options: MakeLocalModelQuickstartEngineOptions = {}) {
  const engineScope = yield* Effect.scope
  const homeDir = options.homeDir ?? os.homedir()
  const modelsRootDir =
    options.modelsRootDir ?? path.join(homeDir, ".openagents", "models")
  const stateDir =
    options.stateDir ?? path.join(homeDir, ".openagents", "psionic-code")
  const stopFencePath = path.join(stateDir, "local-runtime.stop")
  const registryPath = path.join(stateDir, "local-models-registry.json")
  const prefsPath = path.join(stateDir, "preferences.json")
  const fetchFn = options.fetchImpl ?? fetch
  const runProbeHw =
    options.probeHardwareFn ??
    ((opts?: ProbeHardwareOptions) =>
      probeHardware({ homeDir, diskProbePath: modelsRootDir, includeUmaHeadroom: true, ...opts }))

  const initialPersisted = loadPersistedLocalModelStateSync(stopFencePath, registryPath)
  const jobLifecycleMutex = yield* Semaphore.make(1)
  const resumableJobMeta = new Map<string, ResumableJobMeta>()
  let s2OverriddenForTest = false
  const stateRef = yield* Ref.make({
    lastReport: null as PsionicHardwareReport | null,
    lastHardware: null as LocalHardwareSnapshot | null,
    activeJob: null as InternalJobRecord | null,
    recentJobs: [] as Array<LocalModelJobSnapshot>,
    jobSeq: 0,
    stoppedByUser: initialPersisted.stoppedByUser,
    stopGeneration: initialPersisted.stopGeneration,
    activeModelId: initialPersisted.activeModelId,
    customModels: initialPersisted.customModels,
    s1Running: !initialPersisted.stoppedByUser,
    s15Running: !initialPersisted.stoppedByUser,
    s2Running: false,
    s2LoadedModelId: null as string | null,
    s2VramGiB: 0,
    s2KvSlotsBusy: 0,
    s2Contested: false,
    s2HolderPid: null as number | null,
    s2HolderCmd: null as string | null
  })

  yield* Effect.addFinalizer(() =>
    Ref.get(stateRef).pipe(
      Effect.flatMap((st) =>
        st.activeJob?.fiber ? Fiber.interrupt(st.activeJob.fiber).pipe(Effect.ignore) : Effect.void
      )
    )
  )

  const persistRegistrySync = (activeModelId: string | null, customModels: ReadonlyArray<CustomRegisteredModel>): void => {
    try {
      writeAtomicJsonSync(registryPath, { activeModelId, customModels })
    } catch {
      // ignore read-only test fs
    }
  }

  const writeLocalPrefsEffect = (patch: {
    readonly mode: "local"
    readonly provider: string
    readonly model: string
    readonly activePackId?: string | undefined
  }): Effect.Effect<void> =>
    options.writeLocalPreferencesFn
      ? options.writeLocalPreferencesFn(patch)
      : Effect.sync(() => writeLocalModelPrefsSync(prefsPath, patch))

  const emitJobProgress = (snap: LocalModelJobSnapshot): Effect.Effect<void> => {
    if (!options.onJobEvent) return Effect.void
    const safeError = snap.error ? scrubLocalModelsSecretMessage(snap.error) : null
    const safeMsg = snap.message !== undefined ? scrubLocalModelsSecretMessage(snap.message) : undefined
    const ev: LocalModelJobProgressEvent = {
      jobId: snap.jobId,
      kind: snap.kind,
      stage: snap.stage,
      percent: snap.percent,
      downloadedBytes: snap.downloadedBytes,
      totalBytes: snap.totalBytes,
      reusedBytes: snap.reusedBytes,
      bytesPerSec: snap.bytesPerSec,
      etaSec: snap.etaSec,
      packId: snap.packId,
      error: safeError,
      ...(safeMsg !== undefined ? { message: safeMsg } : {}),
      updatedAtMs: snap.updatedAtMs
    }
    return options.onJobEvent(ev)
  }

  const emitSetupUpdated = (): Effect.Effect<void> =>
    options.onSetupUpdated ? options.onSetupUpdated() : Effect.void

  const refreshHardwareInternal = Effect.fnUntraced(function* () {
    const report = yield* Effect.tryPromise({
      try: () => runProbeHw({ includeUmaHeadroom: true }),
      catch: (err) =>
        new LocalModelsControlError({
          code: "hardware_probe_failed",
          message: err instanceof Error ? err.message : String(err),
          status: 500
        })
    })
    const pricing = evaluateHardwareTierAndSummary(toMemoryFitInput(report))
    const snap: LocalHardwareSnapshot = {
      backend: report.backend,
      deviceName: report.deviceName || (report.backend === "metal" ? "Apple Silicon" : "CPU"),
      unifiedMemory: report.unifiedMemory,
      systemRamGiB: pricing.systemRamGiB,
      osFreeHeadroomGiB: pricing.osFreeHeadroomGiB,
      usableDeviceGiB: pricing.usableDeviceGiB,
      freeDiskBytes: report.freeDiskBytes,
      hardwareTier: pricing.hardwareTier,
      deviceSummary: pricing.deviceSummary,
      binaryAvailable: report.binaryPath !== null
    }
    yield* Ref.update(stateRef, (st) => ({
      ...st,
      lastReport: report,
      lastHardware: snap
    }))
    return { report, snap }
  })

  const getHardware = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.getHardware")(
    function* (opts?: { readonly forceRefresh?: boolean | undefined }) {
      const current = yield* Ref.get(stateRef)
      if (!opts?.forceRefresh && current.lastHardware) {
        return current.lastHardware
      }
      const { snap } = yield* refreshHardwareInternal()
      return snap
    }
  )

  const planArtifacts = (input: {
    readonly kind: LocalModelJobKind
    readonly packId: string
    readonly report: PsionicHardwareReport
    readonly hardware: LocalHardwareSnapshot
    readonly preferHighQuality: boolean
  }): ReadonlyArray<PlannedDownloadArtifact> => {
    if (options.planArtifactsFn) {
      return options.planArtifactsFn({
        kind: input.kind,
        packId: input.packId,
        hardware: input.hardware,
        modelsRootDir,
        preferHighQuality: input.preferHighQuality
      })
    }
    const pack = getLocalModelPack(input.packId) ?? PQ4A_MODEL_PACK
    if (input.kind === "quickstart") {
      return defaultPlanQuickstartThreeTierArtifacts(
        pack,
        input.report,
        modelsRootDir,
        input.preferHighQuality
      )
    }
    return defaultPlanPackArtifacts(pack, input.report, modelsRootDir, input.preferHighQuality)
  }

  const computeNetBytesForArtifacts = (artifacts: ReadonlyArray<PlannedDownloadArtifact>) =>
    computeNetBytesForArtifactsEffect({
      artifacts,
      homeDir,
      extraCacheRoots: options.extraCacheRoots
    })

  const getCatalog = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.getCatalog")(
    function* () {
      const st = yield* Ref.get(stateRef)
      const { report, snap } = st.lastReport && st.lastHardware
        ? { report: st.lastReport, snap: st.lastHardware }
        : yield* refreshHardwareInternal()
      return yield* buildLocalModelCatalogEffect({
        report,
        snap,
        homeDir,
        extraCacheRoots: options.extraCacheRoots,
        activeModelId: st.activeModelId,
        s2LoadedModelId: st.s2LoadedModelId,
        customModels: st.customModels,
        planPack: (packId) =>
          planArtifacts({
            kind: "pack",
            packId,
            report,
            hardware: snap,
            preferHighQuality: false
          })
      })
    }
  )

  const getStatus = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.getStatus")(
    function* () {
      const fenceOnDisk = yield* Effect.promise(() =>
        fsp.stat(stopFencePath).then(() => true, () => false)
      )
      if (fenceOnDisk) {
        yield* Ref.update(stateRef, (s) => (s.stoppedByUser ? s : { ...s, stoppedByUser: true }))
      }
      if (options.inspectS2RuntimeFn) {
        const ext = yield* Effect.promise(() => options.inspectS2RuntimeFn!())
        yield* Ref.update(stateRef, (s) => ({
          ...s,
          ...(ext.running !== undefined ? { s2Running: ext.running } : {}),
          ...(ext.loadedModelId !== undefined ? { s2LoadedModelId: ext.loadedModelId } : {}),
          ...(ext.vramGiB !== undefined ? { s2VramGiB: ext.vramGiB } : {}),
          ...(ext.kvSlotsBusy !== undefined ? { s2KvSlotsBusy: ext.kvSlotsBusy } : {}),
          ...(ext.contested !== undefined ? { s2Contested: ext.contested } : {}),
          ...(ext.holderPid !== undefined ? { s2HolderPid: ext.holderPid } : {}),
          ...(ext.holderCmd !== undefined ? { s2HolderCmd: ext.holderCmd } : {})
        }))
      } else if (!s2OverriddenForTest && options.fetchImpl === undefined) {
        const live = yield* Effect.promise(() => inspectLiveS2RuntimeOnLoopback({ probeHttp: true }))
        yield* Ref.update(stateRef, (s) => ({
          ...s,
          ...(live.running !== undefined ? { s2Running: live.running } : {}),
          ...(live.loadedModelId !== undefined ? { s2LoadedModelId: live.loadedModelId } : {}),
          ...(live.vramGiB !== undefined ? { s2VramGiB: live.vramGiB } : {}),
          ...(live.kvSlotsBusy !== undefined ? { s2KvSlotsBusy: live.kvSlotsBusy } : {}),
          ...(live.contested !== undefined ? { s2Contested: live.contested } : {}),
          ...(live.holderPid !== undefined ? { s2HolderPid: live.holderPid } : {}),
          ...(live.holderCmd !== undefined ? { s2HolderCmd: live.holderCmd } : {})
        }))
      }
      const st = yield* Ref.get(stateRef)
      return buildLocalModelsStatusSnapshot({
        homeDir,
        stopFencePath,
        stoppedByUser: st.stoppedByUser,
        activeModelId: st.activeModelId,
        s1Running: st.s1Running,
        s15Running: st.s15Running,
        s2Running: st.s2Running,
        s2LoadedModelId: st.s2LoadedModelId,
        s2VramGiB: st.s2VramGiB,
        s2KvSlotsBusy: st.s2KvSlotsBusy,
        s2Contested: st.s2Contested,
        s2HolderPid: st.s2HolderPid,
        s2HolderCmd: st.s2HolderCmd
      })
    }
  )

  const archiveFinishedJob = (rec: InternalJobRecord, snap: LocalModelJobSnapshot): Effect.Effect<void> =>
    Effect.sync(() => {
      if (snap.resumable) {
        resumableJobMeta.set(snap.jobId, {
          artifacts: rec.artifacts,
          preferHighQuality: rec.preferHighQuality,
          pinnedPackRequested: rec.pinnedPackRequested,
          engineCompleted: rec.engineCompleted
        })
        while (resumableJobMeta.size > MAX_RECENT_JOBS) {
          const oldest = resumableJobMeta.keys().next().value
          if (oldest === undefined) break
          resumableJobMeta.delete(oldest)
        }
      } else {
        resumableJobMeta.delete(snap.jobId)
      }
    }).pipe(
      Effect.andThen(
        Ref.update(stateRef, (st) => ({
          ...st,
          activeJob: st.activeJob?.snapshot.jobId === snap.jobId ? null : st.activeJob,
          recentJobs: [snap, ...st.recentJobs.filter((j) => j.jobId !== snap.jobId)].slice(
            0,
            MAX_RECENT_JOBS
          )
        }))
      )
    )

  const runJobFiber = (rec: InternalJobRecord, skipEngineStage: boolean): Effect.Effect<void> =>
    Effect.gen(function* () {
      const transitionStage = (
        stage: LocalModelJobStage,
        patch?: Partial<LocalModelJobSnapshot>
      ) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          rec.speedWindow.reset()
          const nextSnap: LocalModelJobSnapshot = {
            ...rec.snapshot,
            ...patch,
            stage,
            bytesPerSec: null,
            etaSec: null,
            updatedAtMs: nowMs
          }
          rec.snapshot = nextSnap
          yield* emitJobProgress(nextSnap)
        })

      if (!skipEngineStage && rec.snapshot.kind === "quickstart") {
        yield* transitionStage("engine", { percent: 2 })
        if (options.ensureBinariesFn) {
          yield* Effect.tryPromise({
            try: () => options.ensureBinariesFn!(),
            catch: (err) => err instanceof Error ? err.message : String(err)
          })
        } else {
          yield* Effect.tryPromise({
            try: () => ensurePsionicReleaseBinaries({ homeDir }).then(() => undefined),
            catch: (err) => err instanceof Error ? err.message : String(err)
          })
        }
        // Post-binary hardware re-pricing before downloading model bytes!
        const repriced = yield* refreshHardwareInternal().pipe(
          Effect.mapError((e) => e.message)
        )
        if (repriced.snap.hardwareTier === "cloud-only") {
          return yield* Effect.fail(
            `Post-binary hardware probe reported cloud-only (${repriced.snap.deviceSummary})`
          )
        }
        let targetPackId = rec.snapshot.packId
        if (!rec.pinnedPackRequested && repriced.snap.hardwareTier === "compact-only") {
          targetPackId = INKLING_2_MINI_MODEL_PACK.id
        }
        const repricedArtifacts = planArtifacts({
          kind: "quickstart",
          packId: targetPackId,
          report: repriced.report,
          hardware: repriced.snap,
          preferHighQuality: rec.preferHighQuality
        })
        const repricedBytes = yield* computeNetBytesForArtifacts(repricedArtifacts)
        if (
          repriced.snap.freeDiskBytes > 0 &&
          repriced.snap.freeDiskBytes < repricedBytes.netDownloadBytes + QUICKSTART_DISK_MARGIN_BYTES
        ) {
          return yield* Effect.fail("insufficient_disk_after_binary_probe")
        }
        rec.artifacts = repricedArtifacts
        rec.engineCompleted = true
        rec.snapshot = {
          ...rec.snapshot,
          packId: targetPackId,
          totalBytes: repricedBytes.totalBytes
        }
      }

      yield* transitionStage("models")
      let reusedBytes = rec.snapshot.reusedBytes
      let completedBytes = 0
      const totalBytes = Math.max(
        1,
        rec.artifacts.reduce((acc, a) => acc + a.expectedBytes, 0)
      )

      for (const art of rec.artifacts) {
        if (isFileInstalledSync(art.destPath, art.expectedBytes)) {
          if (art.sha256) {
            const actual = yield* Effect.promise(() => computeFileSha256(art.destPath))
            if (actual === art.sha256.toLowerCase()) {
              completedBytes += art.expectedBytes
              continue
            }
            yield* Effect.promise(() => fsp.unlink(art.destPath).catch(() => undefined))
          } else {
            completedBytes += art.expectedBytes
            continue
          }
        }

        if (art.sha256 && art.expectedBytes > 0) {
          const reused = yield* Effect.tryPromise({
            try: () =>
              tryReuseLocalModelBlob({
                sha256: art.sha256,
                expectedBytes: art.expectedBytes,
                destPath: art.destPath,
                homeDir,
                extraRoots: options.extraCacheRoots
              }),
            catch: (err) => (err instanceof Error ? err.message : String(err))
          })
          if (reused) {
            reusedBytes += reused.bytes
            completedBytes += reused.bytes
            const nowMs = yield* Clock.currentTimeMillis
            rec.snapshot = {
              ...rec.snapshot,
              downloadedBytes: completedBytes,
              totalBytes,
              reusedBytes,
              percent: Math.min(98, Math.round((completedBytes / totalBytes) * 95)),
              updatedAtMs: nowMs
            }
            yield* emitJobProgress(rec.snapshot)
            continue
          }
        }

        const writtenForArt = yield* downloadArtifactWithRangeEffect({
          art,
          fetchFn,
          completedBytesBefore: completedBytes,
          totalBytes,
          speedWindow: rec.speedWindow,
          nowMsEffect: Clock.currentTimeMillis,
          onChunkProgress: ({ cumBytes, bytesPerSec, etaSec, nowMs }) => {
            rec.snapshot = {
              ...rec.snapshot,
              downloadedBytes: cumBytes,
              totalBytes,
              reusedBytes,
              bytesPerSec,
              etaSec,
              percent: Math.min(98, Math.round((cumBytes / totalBytes) * 95)),
              updatedAtMs: nowMs
            }
            return emitJobProgress(rec.snapshot)
          }
        })
        completedBytes += writtenForArt
      }

      if (rec.snapshot.kind === "quickstart") {
        yield* transitionStage("ready", {
          downloadedBytes: completedBytes,
          totalBytes,
          reusedBytes,
          percent: 99
        })
        const stBeforeReady = yield* Ref.get(stateRef)
        const fencePresentBeforeReady = stBeforeReady.stoppedByUser
          ? yield* Effect.promise(() => fsp.stat(stopFencePath).then(() => true, () => false))
          : false
        const stoppedDuringJob =
          stBeforeReady.stopGeneration !== rec.startStopGeneration || fencePresentBeforeReady
        if (!stoppedDuringJob) {
          yield* Effect.promise(() => fsp.unlink(stopFencePath).then(() => true, () => false))
          if (options.bootStackFn) {
            yield* Effect.tryPromise({
              try: () => options.bootStackFn!({ activeModelId: rec.snapshot.packId }),
              catch: (e) => (e instanceof Error ? e.message : String(e))
            })
          } else {
            yield* Effect.promise(async () => {
              await ensureZeratulStackReady({ homeDir, autoDownload: false, autoSpawnServer: false })
              await ensureDragoonStackReady({ homeDir, autoSpawnServer: false })
            })
          }
          yield* Ref.update(stateRef, (st) => {
            persistRegistrySync(rec.snapshot.packId, st.customModels)
            return {
              ...st,
              stoppedByUser: false,
              activeModelId: rec.snapshot.packId,
              s1Running: true,
              s15Running: true,
              s2Running: true,
              // Residency v2: S2 server router ready without eagerly burning idle GPU VRAM
              s2LoadedModelId: null,
              s2VramGiB: 0
            }
          })
        } else {
          yield* Ref.update(stateRef, (st) => {
            persistRegistrySync(rec.snapshot.packId, st.customModels)
            return {
              ...st,
              activeModelId: rec.snapshot.packId
            }
          })
        }
        yield* writeLocalPrefsEffect({
          mode: "local",
          provider: "local-zeratul",
          model: "psionic/zeratul",
          activePackId: rec.snapshot.packId
        })
      } else if (rec.snapshot.kind === "browsed") {
        const primary = rec.artifacts[0]
        if (primary) {
          yield* Ref.update(stateRef, (st) => {
            const entry: CustomRegisteredModel = {
              id: rec.snapshot.packId,
              displayName: primary.fileName,
              shortName: primary.fileName,
              sourceKind: "browsed",
              destPath: primary.destPath,
              companionPaths: rec.artifacts.slice(1).map((a) => a.destPath),
              sizeBytes: primary.expectedBytes || completedBytes,
              totalDeviceGiB: Number(((primary.expectedBytes || completedBytes) / BYTES_PER_GIB).toFixed(2)),
              pleMmapGiB: 0,
              recommendedCtx: 32_768
            }
            const nextCustom = [entry, ...st.customModels.filter((c) => c.id !== entry.id)]
            persistRegistrySync(st.activeModelId, nextCustom)
            return { ...st, customModels: nextCustom }
          })
        }
      }

      const doneAt = yield* Clock.currentTimeMillis
      rec.speedWindow.reset()
      const completedSnap: LocalModelJobSnapshot = {
        ...rec.snapshot,
        stage: "completed",
        percent: 100,
        downloadedBytes: completedBytes,
        totalBytes,
        reusedBytes,
        bytesPerSec: null,
        etaSec: null,
        error: null,
        updatedAtMs: doneAt,
        finishedAtMs: doneAt,
        resumable: false
      }
      rec.snapshot = completedSnap
      yield* archiveFinishedJob(rec, completedSnap)
      yield* emitJobProgress(completedSnap)
      yield* emitSetupUpdated()
    }).pipe(
      Effect.catch((errMessage: unknown) =>
        Effect.gen(function* () {
          const failAt = yield* Clock.currentTimeMillis
          rec.speedWindow.reset()
          const rawMsg = typeof errMessage === "string" ? errMessage : String(errMessage)
          const msg = scrubLocalModelsSecretMessage(rawMsg)
          const failedSnap: LocalModelJobSnapshot = {
            ...rec.snapshot,
            stage: "failed",
            bytesPerSec: null,
            etaSec: null,
            error: msg,
            updatedAtMs: failAt,
            finishedAtMs: failAt,
            resumable: true
          }
          rec.snapshot = failedSnap
          yield* archiveFinishedJob(rec, failedSnap)
          yield* emitJobProgress(failedSnap)
        })
      )
    )

  const launchPlannedJob = Effect.fnUntraced(function* (input: {
    readonly kind: LocalModelJobKind
    readonly packId: string
    readonly artifacts: ReadonlyArray<PlannedDownloadArtifact>
    readonly preferHighQuality: boolean
    readonly pinnedPackRequested: boolean
    readonly freeDiskBytes: number
  }) {
    const bytePlan = yield* computeNetBytesForArtifacts(input.artifacts)
    if (
      input.freeDiskBytes > 0 &&
      input.freeDiskBytes < bytePlan.netDownloadBytes + QUICKSTART_DISK_MARGIN_BYTES
    ) {
      return yield* failControl(
        "insufficient_disk",
        `Insufficient free disk space: need ${bytePlan.netDownloadBytes + QUICKSTART_DISK_MARGIN_BYTES} bytes, have ${input.freeDiskBytes} bytes.`,
        400
      )
    }

    const nowMs = yield* Clock.currentTimeMillis
    const claimed = yield* Ref.modify(stateRef, (st) => {
      if (st.activeJob !== null) {
        return [null, st] as const
      }
      const seq = st.jobSeq + 1
      const initialStage: LocalModelJobStage =
        input.kind === "quickstart" ? "engine" : "models"
      const snap: LocalModelJobSnapshot = {
        jobId: `lmjob_${nowMs}_${seq}`,
        kind: input.kind,
        stage: initialStage,
        percent: 0,
        downloadedBytes: bytePlan.alreadyInstalledBytes + bytePlan.partialBytes,
        totalBytes: Math.max(1, bytePlan.totalBytes),
        reusedBytes: 0,
        bytesPerSec: null,
        etaSec: null,
        packId: input.packId,
        error: null,
        startedAtMs: nowMs,
        updatedAtMs: nowMs,
        finishedAtMs: null,
        resumable: true
      }
      const rec: InternalJobRecord = {
        snapshot: snap,
        artifacts: input.artifacts,
        preferHighQuality: input.preferHighQuality,
        pinnedPackRequested: input.pinnedPackRequested,
        engineCompleted: input.kind !== "quickstart",
        startStopGeneration: st.stopGeneration,
        fiber: null,
        interruptReason: null,
        speedWindow: new TrailingSlopeSpeedWindow(),
        networkDownloadedAtStart: 0
      }
      return [
        rec,
        {
          ...st,
          jobSeq: seq,
          activeJob: rec,
          ...(input.kind === "quickstart" ? { stoppedByUser: false } : {})
        }
      ] as const
    })

    if (!claimed) {
      return yield* failControl(
        "quickstart_in_progress",
        "Another local model download or Quickstart job is already active.",
        409
      )
    }

    const fiber = yield* Effect.forkIn(runJobFiber(claimed, false), engineScope)
    claimed.fiber = fiber
    return claimed.snapshot
  })

  const startQuickstart = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.startQuickstart")(
    (request: LocalModelQuickstartRequest) =>
      jobLifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* Ref.get(stateRef)
          if (existing.activeJob !== null) {
            return yield* failControl(
              "quickstart_in_progress",
              "Quickstart or model download is already in progress.",
              409
            )
          }
          yield* Effect.promise(() => fsp.unlink(stopFencePath).catch(() => undefined))
          const { report, snap } = yield* refreshHardwareInternal()
          if (!request.packId && snap.hardwareTier === "cloud-only") {
            return yield* failControl("unsupported_hardware", snap.deviceSummary, 400)
          }
          const targetPackId =
            request.packId ??
            (snap.hardwareTier === "compact-only" ? INKLING_2_MINI_MODEL_PACK.id : PQ4A_MODEL_PACK.id)
          const artifacts = planArtifacts({
            kind: "quickstart",
            packId: targetPackId,
            report,
            hardware: snap,
            preferHighQuality: request.preferHighQuality === true
          })
          return yield* launchPlannedJob({
            kind: "quickstart",
            packId: targetPackId,
            artifacts,
            preferHighQuality: request.preferHighQuality === true,
            pinnedPackRequested: request.packId !== undefined,
            freeDiskBytes: snap.freeDiskBytes
          })
        })
      )
  )

  const startPackDownload = Effect.fn(
    "PsionicSidecars.LocalModelQuickstartEngine.startPackDownload"
  )((request: LocalModelDownloadRequest) =>
    jobLifecycleMutex.withPermits(1)(
      Effect.gen(function* () {
        const pack = getLocalModelPack(request.packId)
        if (!pack) {
          return yield* failControl("unknown_pack", `Unknown local model pack: ${request.packId}`, 404)
        }
        const { report, snap } = yield* refreshHardwareInternal()
        const artifacts = planArtifacts({
          kind: "pack",
          packId: pack.id,
          report,
          hardware: snap,
          preferHighQuality: request.preferHighQuality === true
        })
        return yield* launchPlannedJob({
          kind: "pack",
          packId: pack.id,
          artifacts,
          preferHighQuality: request.preferHighQuality === true,
          pinnedPackRequested: true,
          freeDiskBytes: snap.freeDiskBytes
        })
      })
    )
  )

  const pauseJob = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.pauseJob")(
    (jobId?: string | undefined) =>
      jobLifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          const st = yield* Ref.get(stateRef)
          const rec = st.activeJob
          if (!rec || (jobId && rec.snapshot.jobId !== jobId)) {
            return yield* failControl(
              "job_not_found",
              `No active local model job${jobId ? ` (${jobId})` : ""} to pause.`,
              404
            )
          }
          if (rec.snapshot.stage === "paused") {
            return rec.snapshot
          }
          rec.interruptReason = "pause"
          if (rec.fiber) {
            yield* Fiber.interrupt(rec.fiber).pipe(Effect.ignore)
            rec.fiber = null
          }
          rec.speedWindow.reset()
          const nowMs = yield* Clock.currentTimeMillis
          let savedBytes = 0
          for (const art of rec.artifacts) {
            if (isFileInstalledSync(art.destPath, art.expectedBytes)) {
              savedBytes += art.expectedBytes
            } else {
              savedBytes += Math.min(art.expectedBytes, getPartSizeSync(art.destPath))
            }
          }
          const pausedSnap: LocalModelJobSnapshot = {
            ...rec.snapshot,
            stage: "paused",
            downloadedBytes: Math.max(rec.snapshot.downloadedBytes, savedBytes),
            bytesPerSec: null,
            etaSec: null,
            updatedAtMs: nowMs,
            resumable: true
          }
          rec.snapshot = pausedSnap
          yield* emitJobProgress(pausedSnap)
          return pausedSnap
        })
      )
  )

  const resumeJob = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.resumeJob")(
    (jobId?: string | undefined) =>
      jobLifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          const st = yield* Ref.get(stateRef)
          let rec = st.activeJob
          if (!rec) {
            const recent = st.recentJobs.find(
              (j) => j.resumable && (!jobId || j.jobId === jobId)
            )
            if (recent) {
              const savedMeta = resumableJobMeta.get(recent.jobId)
              let plannedArtifacts: ReadonlyArray<PlannedDownloadArtifact>
              if (savedMeta) {
                plannedArtifacts = savedMeta.artifacts
              } else {
                const { report, snap } = yield* refreshHardwareInternal()
                plannedArtifacts = planArtifacts({
                  kind: recent.kind,
                  packId: recent.packId,
                  report,
                  hardware: snap,
                  preferHighQuality: false
                })
              }
              rec = {
                snapshot: recent,
                artifacts: plannedArtifacts,
                preferHighQuality: savedMeta?.preferHighQuality ?? false,
                pinnedPackRequested: savedMeta?.pinnedPackRequested ?? true,
                engineCompleted: savedMeta?.engineCompleted ?? (recent.kind !== "quickstart"),
                startStopGeneration: st.stopGeneration,
                fiber: null,
                interruptReason: null,
                speedWindow: new TrailingSlopeSpeedWindow(),
                networkDownloadedAtStart: 0
              }
              resumableJobMeta.delete(recent.jobId)
              yield* Ref.update(stateRef, (cur) => ({
                ...cur,
                activeJob: rec,
                recentJobs: cur.recentJobs.filter((j) => j.jobId !== recent.jobId)
              }))
            }
          }
          if (!rec || (jobId && rec.snapshot.jobId !== jobId)) {
            return yield* failControl(
              "job_not_found",
              `No resumable local model job${jobId ? ` (${jobId})` : ""} found.`,
              404
            )
          }
          if (rec.snapshot.stage !== "paused" && rec.snapshot.stage !== "failed") {
            return rec.snapshot
          }
          const skipEngineStage = rec.snapshot.kind !== "quickstart" || rec.engineCompleted
          const curSt = yield* Ref.get(stateRef)
          rec.startStopGeneration = curSt.stopGeneration
          if (rec.snapshot.kind === "quickstart") {
            yield* Effect.promise(() => fsp.unlink(stopFencePath).catch(() => undefined))
            yield* Ref.update(stateRef, (s) => ({ ...s, stoppedByUser: false }))
          }
          rec.interruptReason = null
          rec.speedWindow.reset()
          const nowMs = yield* Clock.currentTimeMillis
          rec.snapshot = {
            ...rec.snapshot,
            stage: skipEngineStage ? "models" : "engine",
            bytesPerSec: null,
            etaSec: null,
            error: null,
            updatedAtMs: nowMs,
            finishedAtMs: null,
            resumable: true
          }
          const fiber = yield* Effect.forkIn(runJobFiber(rec, skipEngineStage), engineScope)
          rec.fiber = fiber
          return rec.snapshot
        })
      )
  )

  const cancelJob = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.cancelJob")(
    (jobId?: string | undefined) =>
      jobLifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          const st = yield* Ref.get(stateRef)
          const rec = st.activeJob
          if (!rec || (jobId && rec.snapshot.jobId !== jobId)) {
            return yield* failControl(
              "job_not_found",
              `No active local model job${jobId ? ` (${jobId})` : ""} to cancel.`,
              404
            )
          }
          rec.interruptReason = "cancel"
          if (rec.fiber) {
            yield* Fiber.interrupt(rec.fiber).pipe(Effect.ignore)
            rec.fiber = null
          }
          rec.speedWindow.reset()
          for (const art of rec.artifacts) {
            yield* Effect.promise(() => fsp.unlink(`${art.destPath}.part`).catch(() => undefined))
          }
          const nowMs = yield* Clock.currentTimeMillis
          const cancelledSnap: LocalModelJobSnapshot = {
            ...rec.snapshot,
            stage: "cancelled",
            bytesPerSec: null,
            etaSec: null,
            updatedAtMs: nowMs,
            finishedAtMs: nowMs,
            resumable: false
          }
          rec.snapshot = cancelledSnap
          yield* archiveFinishedJob(rec, cancelledSnap)
          yield* emitJobProgress(cancelledSnap)
          return cancelledSnap
        })
      )
  )

  const activateModel = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.activateModel")(
    function* (modelId: string) {
      const catalog = yield* getCatalog()
      const entry = catalog.packs.find((p) => p.id === modelId)
      if (!entry || !entry.installed) {
        return yield* failControl(
          "model_not_installed",
          `Local model '${modelId}' is not installed.`,
          404
        )
      }
      // Residency v2: sets active model in preferences/registry WITHOUT eagerly loading S2 into VRAM
      const loaded = yield* Ref.modify(stateRef, (st) => {
        persistRegistrySync(modelId, st.customModels)
        return [st.s2LoadedModelId === modelId, { ...st, activeModelId: modelId }] as const
      })
      yield* writeLocalPrefsEffect({
        mode: "local",
        provider: "local-zeratul",
        model: "psionic/zeratul",
        activePackId: modelId
      })
      yield* emitSetupUpdated()
      return {
        ok: true,
        activeModelId: modelId,
        loaded
      } satisfies LocalModelActivateResponse
    }
  )

  const ejectModel = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.ejectModel")(
    function* () {
      if (options.ejectS2Fn) {
        yield* Effect.tryPromise({
          try: () => options.ejectS2Fn!(),
          catch: (e) =>
            new LocalModelsControlError({
              code: "eject_failed",
              message: e instanceof Error ? e.message : String(e),
              status: 500
            })
        })
      }
      const ejectedModelId = yield* Ref.modify(stateRef, (st) => [
        st.s2LoadedModelId,
        {
          ...st,
          s2LoadedModelId: null,
          s2VramGiB: 0,
          s2KvSlotsBusy: 0
        }
      ] as const)
      const status = yield* getStatus()
      yield* emitSetupUpdated()
      return {
        ok: true,
        ejectedModelId,
        status
      } satisfies LocalModelEjectResponse
    }
  )

  const serverAction = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.serverAction")(
    function* (action: LocalModelServerAction) {
      if (action === "stop") {
        const nowMs = yield* Clock.currentTimeMillis
        const nextGen = yield* Ref.modify(stateRef, (st) => {
          const gen = st.stopGeneration + 1
          return [
            gen,
            {
              ...st,
              stoppedByUser: true,
              stopGeneration: gen,
              s1Running: false,
              s15Running: false,
              s2Running: false,
              s2LoadedModelId: null,
              s2VramGiB: 0,
              s2KvSlotsBusy: 0
            }
          ] as const
        })
        yield* Effect.sync(() => {
          writeAtomicJsonSync(stopFencePath, { generation: nextGen, stoppedAtMs: nowMs })
        })
        if (options.stopStackFn) {
          yield* Effect.promise(() => options.stopStackFn!().catch(() => undefined))
        } else {
          yield* Effect.promise(async () => {
            await stopManagedZealotGateServer()
            await stopManagedDragoonServer()
          })
        }
        yield* emitSetupUpdated()
        return yield* getStatus()
      }

      if (action === "start") {
        yield* Effect.promise(() => fsp.unlink(stopFencePath).catch(() => undefined))
        const stBefore = yield* Ref.get(stateRef)
        if (options.bootStackFn) {
          yield* Effect.tryPromise({
            try: () => options.bootStackFn!({ activeModelId: stBefore.activeModelId }),
            catch: (e) =>
              new LocalModelsControlError({
                code: "server_start_failed",
                message: e instanceof Error ? e.message : String(e),
                status: 500
              })
          })
        }
        yield* Ref.update(stateRef, (st) => ({
          ...st,
          stoppedByUser: false,
          s1Running: true,
          s15Running: true,
          s2Running: true,
          s2LoadedModelId: null,
          s2VramGiB: 0
        }))
        yield* emitSetupUpdated()
        return yield* getStatus()
      }

      // action === "resolve-contention"
      const cur = yield* Ref.get(stateRef)
      if (options.resolveContentionFn) {
        yield* Effect.tryPromise({
          try: () => options.resolveContentionFn!(cur.s2HolderPid),
          catch: (e) =>
            new LocalModelsControlError({
              code: "resolve_contention_failed",
              message: scrubLocalModelsSecretMessage(e instanceof Error ? e.message : String(e)),
              status: 500
            })
        })
      } else if (!s2OverriddenForTest) {
        yield* Effect.promise(() => releaseHeavyMetalLockHolderInfo(cur.s2HolderPid))
      }
      yield* Ref.update(stateRef, (st) => ({
        ...st,
        s2Contested: false,
        s2HolderPid: null,
        s2HolderCmd: null
      }))
      yield* emitSetupUpdated()
      return yield* getStatus()
    }
  )

  const sideloadModel = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.sideloadModel")(
    function* (request: LocalModelSideloadRequest) {
      const { report } = yield* refreshHardwareInternal()
      const { customEntry, response } = yield* sideloadModelOperation({
        request,
        report,
        modelsRootDir
      })
      yield* Ref.update(stateRef, (st) => {
        const nextCustom = [
          customEntry,
          ...st.customModels.filter((c) => c.id !== customEntry.id)
        ]
        persistRegistrySync(st.activeModelId, nextCustom)
        return { ...st, customModels: nextCustom }
      })
      yield* emitSetupUpdated()
      return response
    }
  )

  const searchModels = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.searchModels")(
    function* (query: string) {
      if (!query.trim()) {
        return { query: "", results: [] } satisfies LocalModelSearchResponse
      }
      const { report } = yield* refreshHardwareInternal()
      return yield* searchModelsOperation({ query, report, fetchFn })
    }
  )

  const searchRepoFiles = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.searchRepoFiles")(
    function* (repoId: string) {
      const { report } = yield* refreshHardwareInternal()
      return yield* searchRepoFilesOperation({ repoId, report, fetchFn })
    }
  )

  const downloadBrowsed = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.downloadBrowsed")(
    (request: LocalModelDownloadBrowsedRequest) =>
      jobLifecycleMutex.withPermits(1)(
        Effect.gen(function* () {
          const repoFiles = yield* searchRepoFiles(request.repoId)
          const { browsedId, artifacts } = yield* Effect.try({
            try: () =>
              buildBrowsedDownloadArtifacts({
                request,
                repoFiles,
                modelsRootDir
              }),
            catch: (e) =>
              e instanceof LocalModelsControlError
                ? e
                : new LocalModelsControlError({
                    code: "invalid_file_name",
                    message: scrubLocalModelsSecretMessage(
                      e instanceof Error ? e.message : String(e)
                    ),
                    status: 400
                  })
          })
          const { snap } = yield* refreshHardwareInternal()
          return yield* launchPlannedJob({
            kind: "browsed",
            packId: browsedId,
            artifacts,
            preferHighQuality: false,
            pinnedPackRequested: true,
            freeDiskBytes: snap.freeDiskBytes
          })
        })
      )
  )

  const deleteModel = Effect.fn("PsionicSidecars.LocalModelQuickstartEngine.deleteModel")(
    function* (id: string) {
      const st = yield* Ref.get(stateRef)
      const custom = st.customModels.find((c) => c.id === id)
      if (custom) {
        const removedPaths = yield* Effect.promise(() =>
          unlinkPsionicPathsOnly(modelsRootDir, [custom.destPath, ...custom.companionPaths])
        )
        yield* Ref.update(stateRef, (cur) => {
          const nextCustom = cur.customModels.filter((c) => c.id !== id)
          const nextActive = cur.activeModelId === id ? null : cur.activeModelId
          persistRegistrySync(nextActive, nextCustom)
          return {
            ...cur,
            customModels: nextCustom,
            activeModelId: nextActive,
            ...(cur.s2LoadedModelId === id ? { s2LoadedModelId: null, s2VramGiB: 0 } : {})
          }
        })
        yield* emitSetupUpdated()
        return { ok: true, id, removedPaths } satisfies LocalModelDeleteResponse
      }

      const pack = getLocalModelPack(id)
      if (!pack) {
        return yield* failControl("model_not_found", `Local model '${id}' not found.`, 404)
      }
      const { report, snap } = yield* refreshHardwareInternal()
      const artifacts = planArtifacts({
        kind: "pack",
        packId: pack.id,
        report,
        hardware: snap,
        preferHighQuality: false
      })
      const removedPaths = yield* Effect.promise(() =>
        unlinkPsionicPathsOnly(
          modelsRootDir,
          artifacts.flatMap((art) => [art.destPath, `${art.destPath}.part`])
        )
      )
      yield* Ref.update(stateRef, (cur) => {
        const nextActive = cur.activeModelId === pack.id ? null : cur.activeModelId
        persistRegistrySync(nextActive, cur.customModels)
        return {
          ...cur,
          activeModelId: nextActive,
          ...(cur.s2LoadedModelId === pack.id ? { s2LoadedModelId: null, s2VramGiB: 0 } : {})
        }
      })
      yield* emitSetupUpdated()
      return { ok: true, id: pack.id, removedPaths } satisfies LocalModelDeleteResponse
    }
  )

  return LocalModelQuickstartEngine.of({
    getHardware,
    getCatalog,
    getStatus,
    getJobs: () =>
      Ref.get(stateRef).pipe(
        Effect.map(
          (st): LocalModelJobsResponse => ({
            activeJob: st.activeJob ? st.activeJob.snapshot : null,
            recentJobs: st.recentJobs
          })
        )
      ),
    startQuickstart,
    startPackDownload,
    pauseJob,
    resumeJob,
    cancelJob,
    activateModel,
    ejectModel,
    serverAction,
    sideloadModel,
    searchModels,
    searchRepoFiles,
    downloadBrowsed,
    deleteModel,
    setS2RuntimeStateForTest: (patch) =>
      Effect.sync(() => {
        s2OverriddenForTest = true
      }).pipe(
        Effect.andThen(
          Ref.update(stateRef, (st) => ({
            ...st,
            ...(patch.running !== undefined ? { s2Running: patch.running } : {}),
            ...(patch.loadedModelId !== undefined ? { s2LoadedModelId: patch.loadedModelId } : {}),
            ...(patch.vramGiB !== undefined ? { s2VramGiB: patch.vramGiB } : {}),
            ...(patch.kvSlotsBusy !== undefined ? { s2KvSlotsBusy: patch.kvSlotsBusy } : {}),
            ...(patch.contested !== undefined ? { s2Contested: patch.contested } : {}),
            ...(patch.holderPid !== undefined ? { s2HolderPid: patch.holderPid } : {}),
            ...(patch.holderCmd !== undefined ? { s2HolderCmd: patch.holderCmd } : {})
          }))
        )
      )
  })
})

export const makeLocalModelQuickstartEngineLayer = (
  options: MakeLocalModelQuickstartEngineOptions = {}
): Layer.Layer<LocalModelQuickstartEngine> =>
  Layer.effect(LocalModelQuickstartEngine, makeLocalModelQuickstartEngine(options))
