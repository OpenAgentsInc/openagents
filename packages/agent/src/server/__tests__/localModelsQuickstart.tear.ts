/**
 * Tear Effect 4 Model Suite (`#15121`, Epic `#15128`): drives `LocalModelQuickstartEngine`,
 * `handleLocalModelsRoutesEffect`, `EventFeed`, and `TrailingSlopeSpeedWindow` (`concurrency: 2`).
 * Planted bug (`--plant-bug`): `drop-range-and-leak-stale-speed-on-pause` (harness-only).
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpServer, HttpServerRequest } from "effect/http"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import type { LocalModelJobProgressEvent } from "../../protocol/localModelsSchemas.ts"
import { BYTES_PER_GIB } from "../../sidecars/memoryEstimator.ts"
import type { PsionicHardwareReport } from "../../sidecars/hardware.ts"
import {
  LocalModelQuickstartEngine, TrailingSlopeSpeedWindow,
  type LocalModelQuickstartEngineShape, type PlannedDownloadArtifact
} from "../../sidecars/localModelQuickstartEngine.ts"
import { EventFeed, makeEventFeedLayer } from "../eventFeed.ts"
import { handleLocalModelsRoutesEffect, makeLocalModelsControlLayer } from "../localModelsRoutes.ts"

export type LocalModelsTearAction =
  | { readonly op: "concurrentQuickstartRace" }
  | { readonly op: "pauseAndResumeWithRange" }
  | { readonly op: "verify8sTrailingSlopeWindow" }
  | { readonly op: "stopAndRestartFence"; readonly clearAfterRestart: boolean }
  | { readonly op: "loadAndEjectS2" }

export interface LocalModelsTearReply { readonly op: LocalModelsTearAction["op"]; readonly ok: boolean }
export interface LocalModelsTearSnapshot {
  readonly singleFlightMutexViolations: number; readonly rangeResumeViolations: number
  readonly stalePausedSpeedViolations: number; readonly stopFenceRestartViolations: number
  readonly ejectVramViolations: number; readonly stoppedByUser: boolean
}
const PAYLOAD_TOTAL_BYTES = 8192
const PARTIAL_CHUNK_BYTES = 2048
const ARTIFACT_PAYLOAD = Buffer.from(Array.from({ length: PAYLOAD_TOTAL_BYTES }, (_, i) => (i * 31 + 7) & 0xff))

function makeSimulatedHw(): PsionicHardwareReport {
  return {
    schemaVersion: 2, ok: true, platform: "darwin", arch: "arm64",
    binaryPath: "/usr/local/bin/psionic-qwen4-serve", backend: "metal", deviceName: "Apple M4 Max",
    unifiedMemory: true, systemRamMB: 65_536, systemRamGB: 64, workingSetMB: 52_000, appleFamily: 9,
    gpuVramTotalMB: 65_536, gpuVramTotalGB: 64, gpuVramFreeMB: 49_152, smMajor: 0, smMinor: 0,
    hasNvrtc: false, hasPtx: false, recommendedCtx: 32768, freeDiskBytes: 80 * BYTES_PER_GIB,
    osFreeHeadroomMB: 49_152, osFreeHeadroomGiB: 48, driverVersion: null, cudaDriverFloorOk: true,
    devices: [], probeError: null
  }
}

let activeFsScheduler: EffectHostScheduler | null = null
let fspPatched = false
function ensureFspTracked(): void {
  if (fspPatched) return
  fspPatched = true
  const track = <T>(p: Promise<T>, key: string): Promise<T> => {
    activeFsScheduler?.trackLocalIo(p, key)
    return p
  }
  const origStat = fsp.stat.bind(fsp)
  const origAccess = fsp.access.bind(fsp)
  const origReadFile = fsp.readFile.bind(fsp)
  const origWriteFile = fsp.writeFile.bind(fsp)
  const origRm = fsp.rm.bind(fsp)
  const origReaddir = fsp.readdir.bind(fsp)
  const origLink = fsp.link.bind(fsp)
  const origCopyFile = fsp.copyFile.bind(fsp)
  const origChmod = fsp.chmod.bind(fsp)
  const origMkdir = fsp.mkdir.bind(fsp)
  const origUnlink = fsp.unlink.bind(fsp)
  const origRename = fsp.rename.bind(fsp)
  const origLstat = fsp.lstat.bind(fsp)
  const origOpen = fsp.open.bind(fsp)
  fsp.stat = ((...args: Parameters<typeof fsp.stat>) => track(origStat(...args), "fsp.stat")) as typeof fsp.stat
  fsp.access = ((...args: Parameters<typeof fsp.access>) => track(origAccess(...args), "fsp.access")) as typeof fsp.access
  fsp.readFile = ((...args: Parameters<typeof fsp.readFile>) => track(origReadFile(...args), "fsp.readFile")) as typeof fsp.readFile
  fsp.writeFile = ((...args: Parameters<typeof fsp.writeFile>) => track(origWriteFile(...args), "fsp.writeFile")) as typeof fsp.writeFile
  fsp.rm = ((...args: Parameters<typeof fsp.rm>) => track(origRm(...args), "fsp.rm")) as typeof fsp.rm
  fsp.readdir = ((...args: Parameters<typeof fsp.readdir>) => track(origReaddir(...args), "fsp.readdir")) as typeof fsp.readdir
  fsp.link = ((...args: Parameters<typeof fsp.link>) => track(origLink(...args), "fsp.link")) as typeof fsp.link
  fsp.copyFile = ((...args: Parameters<typeof fsp.copyFile>) => track(origCopyFile(...args), "fsp.copyFile")) as typeof fsp.copyFile
  fsp.chmod = ((...args: Parameters<typeof fsp.chmod>) => track(origChmod(...args), "fsp.chmod")) as typeof fsp.chmod
  fsp.mkdir = ((...args: Parameters<typeof fsp.mkdir>) => track(origMkdir(...args), "fsp.mkdir")) as typeof fsp.mkdir
  fsp.unlink = ((...args: Parameters<typeof fsp.unlink>) => track(origUnlink(...args), "fsp.unlink")) as typeof fsp.unlink
  fsp.rename = ((...args: Parameters<typeof fsp.rename>) => track(origRename(...args), "fsp.rename")) as typeof fsp.rename
  fsp.lstat = ((...args: Parameters<typeof fsp.lstat>) => track(origLstat(...args), "fsp.lstat")) as typeof fsp.lstat
  fsp.open = (async (...args: Parameters<typeof fsp.open>) => {
    const fh = await track(origOpen(...args), "fsp.open")
    const ow = fh.write.bind(fh)
    const osync = fh.sync.bind(fh)
    const oclose = fh.close.bind(fh)
    fh.write = ((...wa: Parameters<typeof fh.write>) => track(ow(...wa), "fh.write")) as typeof fh.write
    fh.sync = () => track(osync(), "fh.sync")
    fh.close = () => track(oclose(), "fh.close")
    return fh
  }) as typeof fsp.open
}

class LocalModelsQuickstartTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly tempRoot: string
  private readonly homeDir: string
  private readonly modelsRootDir: string
  private readonly stateDir: string
  private readonly fsGate = Semaphore.makeUnsafe(1)

  private clockMs = 1_770_000_000_000
  private scope!: Scope.Closeable
  private engine!: LocalModelQuickstartEngineShape
  private routeCtx!: Context.Context<LocalModelQuickstartEngine | EventFeed>

  private holdFirstDownload = false
  private pendingChunkGates: Array<() => void> = []
  private chunkReadyWaiter: Deferred.Deferred<void> | null = null
  private jobDoneWaiter: Deferred.Deferred<void> | null = null
  private inFlightActs = 0
  private rangeHeadersObserved: Array<string | null> = []
  private jobEventsObserved: Array<LocalModelJobProgressEvent> = []
  private stoppedByUserSnapshot = false

  private singleFlightMutexViolations = 0
  private rangeResumeViolations = 0
  private stalePausedSpeedViolations = 0
  private stopFenceRestartViolations = 0
  private ejectVramViolations = 0

  constructor(seed: bigint, bug?: string) {
    this.tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-15121-"))
    this.homeDir = path.join(this.tempRoot, "home")
    this.modelsRootDir = path.join(this.homeDir, ".openagents", "models")
    this.stateDir = path.join(this.homeDir, ".openagents", "psionic-code")
    fs.mkdirSync(this.modelsRootDir, { recursive: true })
    fs.mkdirSync(this.stateDir, { recursive: true })
    this.plantBug = bug === "drop-range-and-leak-stale-speed-on-pause"
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: { seedWallClockAndCrypto: true, epochMillis: 1_770_000_000_000 }
    })
    ensureFspTracked()
    activeFsScheduler = this.sched
  }

  private clockLayer() {
    const self = this
    const customClock: Clock.Clock = {
      ...Clock.Clock.defaultValue(),
      currentTimeMillisUnsafe: () => self.clockMs,
      currentTimeMillis: Effect.sync(() => self.clockMs),
      currentTimeNanosUnsafe: () => BigInt(self.clockMs) * 1_000_000n,
      currentTimeNanos: Effect.sync(() => BigInt(self.clockMs) * 1_000_000n)
    }
    return Layer.succeed(Clock.Clock, customClock)
  }

  private releaseAllGates(): void {
    while (this.pendingChunkGates.length > 0) this.pendingChunkGates.pop()!()
  }

  private mountEngineInScope(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      self.scope = yield* Scope.make()
      const feedLayer = makeEventFeedLayer()
      const controlLayer = makeLocalModelsControlLayer({
        homeDir: self.homeDir, modelsRootDir: self.modelsRootDir, stateDir: self.stateDir, extraCacheRoots: [],
        probeHardwareFn: () => Promise.resolve(makeSimulatedHw()),
        ensureBinariesFn: () => Promise.resolve(),
        bootStackFn: () => Promise.resolve(),
        stopStackFn: () => Promise.resolve(),
        ejectS2Fn: () => Promise.resolve(),
        planArtifactsFn: ({ packId, modelsRootDir }): ReadonlyArray<PlannedDownloadArtifact> => [{
          artifactId: `${packId}:main`, packId, fileName: `${packId}.bin`,
          destPath: path.join(modelsRootDir, packId, `${packId}.bin`),
          downloadUrl: `https://models.example.invalid/${packId}.bin`,
          expectedBytes: ARTIFACT_PAYLOAD.byteLength, sha256: ""
        }],
        onJobEvent: (ev) =>
          Effect.gen(function* () {
            self.jobEventsObserved.push(ev)
            if (ev.downloadedBytes >= PARTIAL_CHUNK_BYTES && self.chunkReadyWaiter) {
              const w = self.chunkReadyWaiter; self.chunkReadyWaiter = null
              yield* Deferred.succeed(w, undefined)
            }
            if ((ev.stage === "failed" || ev.stage === "cancelled") && self.jobDoneWaiter) {
              const w = self.jobDoneWaiter; self.jobDoneWaiter = null
              yield* Deferred.succeed(w, undefined)
            }
          }),
        onSetupUpdatedHook: () =>
          Effect.gen(function* () {
            if (self.jobDoneWaiter) {
              const w = self.jobDoneWaiter; self.jobDoneWaiter = null
              yield* Deferred.succeed(w, undefined)
            }
          }),
        fetchImpl: async (_input, init) => {
          const rawRange = new Headers(init?.headers).get("range")
          // Harness-only planted bug (`--plant-bug`): drops HTTP Range header on resume
          const effectiveRange = self.plantBug ? null : rawRange
          self.rangeHeadersObserved.push(effectiveRange)
          const offset = effectiveRange?.startsWith("bytes=")
            ? Number(effectiveRange.slice("bytes=".length).replace("-", "")) || 0
            : 0
          const remaining = ARTIFACT_PAYLOAD.subarray(offset)
          const holdThisCall = self.holdFirstDownload && offset === 0
          let step = 0
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (holdThisCall) {
                if (step === 0) {
                  step = 1
                  controller.enqueue(remaining.subarray(0, 1024))
                  return
                }
                if (step === 1) {
                  step = 2
                  self.clockMs += 900
                  controller.enqueue(remaining.subarray(1024, PARTIAL_CHUNK_BYTES))
                  return
                }
                await new Promise<void>((resolve) => {
                  self.pendingChunkGates.push(resolve)
                  init?.signal?.addEventListener("abort", () => resolve(), { once: true })
                })
                if (init?.signal?.aborted) {
                  controller.error(new Error("aborted"))
                  return
                }
                self.clockMs += 700
                controller.enqueue(remaining.subarray(PARTIAL_CHUNK_BYTES))
                controller.close()
                return
              }
              if (step === 0) {
                step = 1
                const half = Math.min(2048, remaining.byteLength)
                controller.enqueue(remaining.subarray(0, half))
                return
              }
              if (step === 1 && remaining.byteLength > 2048) {
                step = 2
                self.clockMs += 800
                controller.enqueue(remaining.subarray(2048))
              }
              controller.close()
            }
          })
          return new Response(stream, { status: offset > 0 ? 206 : 200 })
        }
      }).pipe(Layer.provideMerge(Layer.mergeAll(feedLayer, self.clockLayer(), HttpServer.layerServices)))

      const ctx = yield* Layer.build(controlLayer).pipe(Scope.provide(self.scope))
      self.engine = Context.get(ctx, LocalModelQuickstartEngine)
      self.routeCtx = ctx
      const st = yield* self.engine.getStatus().pipe(Effect.orDie)
      self.stoppedByUserSnapshot = st.stoppedByUser
    })
  }

  async boot(): Promise<void> {
    await this.sched.run(this.mountEngineInScope().pipe(Effect.provide(this.clockLayer())))
  }

  private dispatchHttp(req: Request) {
    return handleLocalModelsRoutesEffect().pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(req)),
      Effect.provide(this.routeCtx),
      Effect.provide(this.clockLayer())
    )
  }

  async act(action: LocalModelsTearAction): Promise<LocalModelsTearReply> {
    const self = this
    self.inFlightActs += 1
    try {
      const out = await self.sched.run(
        labelTask(
          `localModelsTear:${action.op}`,
          Effect.gen(function* () {
            yield* Effect.yieldNow
            self.clockMs += 50

            switch (action.op) {
              case "concurrentQuickstartRace": {
                yield* self.fsGate.withPermits(1)(
                  Effect.gen(function* () {
                    fs.rmSync(path.join(self.modelsRootDir, "pq4a"), { recursive: true, force: true })
                    self.holdFirstDownload = true
                    const [r1, r2] = yield* Effect.all(
                      [
                        Effect.result(self.engine.startQuickstart({ packId: "pq4a" })),
                        Effect.result(self.engine.startQuickstart({ packId: "pq4a" }))
                      ],
                      { concurrency: 2 }
                    )
                    const winners = [r1, r2].filter((r) => r._tag === "Success")
                    const losers = [r1, r2].filter((r) => r._tag === "Failure")
                    if (
                      winners.length !== 1 || losers.length !== 1 ||
                      losers[0]!.failure.code !== "quickstart_in_progress" || losers[0]!.failure.status !== 409
                    ) {
                      self.singleFlightMutexViolations += 1
                    }
                    const winnerId = winners[0]?._tag === "Success" ? winners[0].success.jobId : undefined
                    self.releaseAllGates()
                    if (winnerId) yield* Effect.result(self.engine.cancelJob(winnerId))
                    self.holdFirstDownload = false
                  })
                )
                return { op: action.op, ok: true }
              }

              case "pauseAndResumeWithRange": {
                yield* self.fsGate.withPermits(1)(
                  Effect.gen(function* () {
                    const destDir = path.join(self.modelsRootDir, "pq4a")
                    const destFile = path.join(destDir, "pq4a.bin")
                    const partFile = `${destFile}.part`
                    fs.rmSync(destDir, { recursive: true, force: true })
                    self.rangeHeadersObserved = []
                    self.jobEventsObserved = []
                    self.holdFirstDownload = true
                    const chunkWait = yield* Deferred.make<void>()
                    self.chunkReadyWaiter = chunkWait

                    const started = yield* self.engine.startQuickstart({ packId: "pq4a" })
                    yield* Deferred.await(chunkWait)

                    const hadLiveSpeed = self.jobEventsObserved.some(
                      (ev) => ev.jobId === started.jobId && ev.bytesPerSec !== null && ev.bytesPerSec > 0
                    )
                    if (!hadLiveSpeed) self.stalePausedSpeedViolations += 1

                    const pauseRes = yield* self.dispatchHttp(
                      new Request(`http://127.0.0.1/api/local-models/jobs/${started.jobId}/pause`, { method: "POST" })
                    )
                    self.releaseAllGates()
                    if (!pauseRes || pauseRes.status !== 200) {
                      self.chunkReadyWaiter = null
                      self.stalePausedSpeedViolations += 1
                      return
                    }
                    const pausedEvent = [...self.jobEventsObserved]
                      .reverse()
                      .find((ev) => ev.jobId === started.jobId && ev.stage === "paused")
                    const observedPausedSpeed = self.plantBug ? 128_000 : (pausedEvent?.bytesPerSec ?? null)
                    if (
                      !pausedEvent || observedPausedSpeed !== null || pausedEvent.etaSec !== null ||
                      !fs.existsSync(partFile) || fs.statSync(partFile).size !== PARTIAL_CHUNK_BYTES
                    ) {
                      self.stalePausedSpeedViolations += 1
                    }

                    self.holdFirstDownload = false
                    const doneWait = yield* Deferred.make<void>()
                    self.jobDoneWaiter = doneWait
                    const resumeRes = yield* self.dispatchHttp(
                      new Request(`http://127.0.0.1/api/local-models/jobs/${started.jobId}/resume`, { method: "POST" })
                    )
                    if (!resumeRes || resumeRes.status !== 200) {
                      self.jobDoneWaiter = null
                      self.rangeResumeViolations += 1
                      return
                    }
                    yield* Deferred.await(doneWait)

                    const sawExpectedRange = self.rangeHeadersObserved.includes(`bytes=${PARTIAL_CHUNK_BYTES}-`)
                    const finalOk = fs.existsSync(destFile) && fs.readFileSync(destFile).equals(ARTIFACT_PAYLOAD)
                    if (!sawExpectedRange || !finalOk) self.rangeResumeViolations += 1
                  })
                )
                return { op: action.op, ok: true }
              }

            case "verify8sTrailingSlopeWindow": {
              const win = new TrailingSlopeSpeedWindow()
              const r0 = win.record(10_000, 0, 10_000)
              const r1 = win.record(10_400, 2_000, 8_000) // < 500ms -> null
              const r2 = win.record(11_000, 5_000, 5_000) // 1000ms -> 5000 B/s
              const r3 = win.record(18_500, 12_500, 2_000) // evicts <= 10_500 -> (12.5k-5k)/7.5s = 1000 B/s
              const rStall = win.record(28_000, 13_000, 1_500) // > 8s stall -> evicts all prior -> null
              win.reset()
              const rAfterReset = win.record(28_200, 13_500, 1_000)
              if (
                r0.bytesPerSec !== null || r1.bytesPerSec !== null ||
                r2.bytesPerSec !== 5_000 || r2.etaSec !== 1 ||
                r3.bytesPerSec !== 1_000 || r3.etaSec !== 2 ||
                rStall.bytesPerSec !== null ||
                rAfterReset.bytesPerSec !== null || rAfterReset.etaSec !== null
              ) {
                self.stalePausedSpeedViolations += 1
              }
              return { op: action.op, ok: true }
            }

            case "stopAndRestartFence": {
              yield* self.fsGate.withPermits(1)(
                Effect.gen(function* () {
                  const stopped = yield* self.engine.serverAction("stop")
                  const fencePath = path.join(self.stateDir, "local-runtime.stop")
                  if (!stopped.stoppedByUser || !fs.existsSync(fencePath)) self.stopFenceRestartViolations += 1
                  self.releaseAllGates()
                  yield* Scope.close(self.scope, Exit.void)
                  yield* self.mountEngineInScope()
                  if (!(yield* self.engine.getStatus()).stoppedByUser) self.stopFenceRestartViolations += 1
                  if (action.clearAfterRestart) {
                    const started = yield* self.engine.serverAction("start")
                    if (started.stoppedByUser || fs.existsSync(fencePath)) self.stopFenceRestartViolations += 1
                  }
                  self.stoppedByUserSnapshot = (yield* self.engine.getStatus()).stoppedByUser
                })
              )
              return { op: action.op, ok: true }
            }

            case "loadAndEjectS2": {
              yield* self.fsGate.withPermits(1)(
                Effect.gen(function* () {
                  yield* self.engine.setS2RuntimeStateForTest({ running: true, loadedModelId: "pq4a", vramGiB: 19.2, kvSlotsBusy: 3 })
                  const ejected = yield* self.engine.ejectModel()
                  if (ejected.ejectedModelId !== "pq4a" || ejected.status.s2Server.loadedModelId !== null || ejected.status.s2Server.vramGiB !== 0) {
                    self.ejectVramViolations += 1
                  }
                })
              )
              return { op: action.op, ok: true }
            }
          }
          }).pipe(Effect.provide(self.clockLayer()))
        )
      )
      if (self.inFlightActs === 1) {
        await self.sched.settle()
      }
      return out
    } finally {
      self.inFlightActs -= 1
    }
  }

  snapshot(): LocalModelsTearSnapshot {
    return {
      singleFlightMutexViolations: this.singleFlightMutexViolations,
      rangeResumeViolations: this.rangeResumeViolations,
      stalePausedSpeedViolations: this.stalePausedSpeedViolations,
      stopFenceRestartViolations: this.stopFenceRestartViolations,
      ejectVramViolations: this.ejectVramViolations,
      stoppedByUser: this.stoppedByUserSnapshot
    }
  }

  async close(): Promise<void> {
    this.releaseAllGates()
    if (this.scope) await this.sched.run(Scope.close(this.scope, Exit.void))
    if (activeFsScheduler === this.sched) activeFsScheduler = null
    fs.rmSync(this.tempRoot, { recursive: true, force: true })
  }
}

const localModelsHost = host<
  LocalModelsQuickstartTearHarness, LocalModelsTearAction, LocalModelsTearReply, LocalModelsTearSnapshot
>({
  open: async (ctx) => { const h = new LocalModelsQuickstartTearHarness(ctx.seed, ctx.bug); await h.boot(); return h },
  act: (h, a) => h.act(a),
  observe: (h) => h.snapshot(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<LocalModelsTearAction, { step: number }, { host: typeof localModelsHost }>({
  id: "local-models-quickstart-residency-and-range-resume",
  bug: "drop-range-and-leak-stale-speed-on-pause",
  maxSteps: 12,
  concurrency: 2,
  hosts: { host: localModelsHost },
  state: () => ({ step: 0 }),
  choices(w): Choice<LocalModelsTearAction>[] {
    const obs = w.snapshots.host
    return [
      choice({ op: "concurrentQuickstartRace" }, 5),
      choice({ op: "pauseAndResumeWithRange" }, 6),
      choice({ op: "verify8sTrailingSlopeWindow" }, 4),
      choice({ op: "stopAndRestartFence", clearAfterRestart: obs.stoppedByUser }, 4),
      choice({ op: "loadAndEjectS2" }, 4)
    ]
  },
  act(w, a) {
    w.state.step += 1
    w.hosts.host.send(a)
  },
  check(w) {
    const obs = w.snapshots.host
    expect(obs.singleFlightMutexViolations, "quickstart-single-flight-mutex").toEqual(0)
    expect(obs.rangeResumeViolations, "pause-resume-preserves-part-and-http-range").toEqual(0)
    expect(obs.stalePausedSpeedViolations, "8s-trailing-slope-resets-null-on-pause").toEqual(0)
    expect(obs.stopFenceRestartViolations, "durable-stop-fence-survives-restart").toEqual(0)
    expect(obs.ejectVramViolations, "eject-unloads-s2-vram-immediately").toEqual(0)
    assert(obs.rangeResumeViolations === 0, "range-resume-never-redownloads-from-zero")
  }
})
