/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Wave V2 Mobile Voice `.pq8` `ModelStore`, HTTP `Range`
 * Resumable Downloads, 64 MiB Chunk SHA-256 Pins, `>= 1.2 GB` Headroom Admission,
 * `150 ms` Background Metal Drain (`0xdead10cc` guard), and 5-Clip RTF `ModelChoice`
 * Downgrade (`#15074`).
 *
 * Harness-only planted bug (`--plant-bug`): `skipBackgroundMetalDrainLeavingGpuInFlight`
 * (strictly inside this test harness, never in shipped production code) omits the
 * synchronous `notifyBackgroundDrain()` barrier on `didEnterBackground` while a Metal
 * `.pq8` decode step is active, leaving GPU work in flight (`0xdead10cc` violation).
 */
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  findVoicePackSpec,
  formatWorkspaceVocabularyTsv,
  selectMultilingualVoiceModel,
  VOICE_CHUNK_64MIB_BYTES,
  VOICE_MODEL_PARAKEET_06B_V3_ID,
  VOICE_MODEL_PARAKEET_110M_ID,
  VOICE_MODEL_WHISPER_SMALL_Q5_ID,
  VoiceModelStore
} from "../src/voiceModelStore.ts"

const BUG_ID = "skipBackgroundMetalDrainLeavingGpuInFlight"

export type VoiceModelStoreAction =
  | { readonly op: "setNetwork"; readonly metered: boolean }
  | { readonly op: "setHeadroom"; readonly availBytes: 850_000_000 | 1_199_999_999 | 1_800_000_000 }
  | {
      readonly op: "startOrResume110m"
      readonly allowCellular: boolean
      readonly interruptAfterChunk0: boolean
    }
  | { readonly op: "corruptChunkAttempt110m" }
  | { readonly op: "attemptLoad06bPro"; readonly allowCellular: boolean }
  | { readonly op: "untrustedCloudUrlAttempt" }
  | { readonly op: "metalDecodeAndBackgroundRace" }
  | { readonly op: "foregroundResume" }
  | {
      readonly op: "record5ClipRtfs"
      readonly preset: "fast_metal" | "slow_device_downgrade"
    }
  | { readonly op: "verifyMultilingualAndVocab" }

export interface VoiceModelStoreReply {
  readonly op: VoiceModelStoreAction["op"]
  readonly loadedModelId: string
  readonly activeBackend: string
  readonly bgDrainCount: number
}

export interface VoiceModelStoreTearSnapshot {
  readonly cellularGateViolations: number
  readonly rangeResumeViolations: number
  readonly corruptChunkPinViolations: number
  readonly headroomGuardViolations: number
  readonly untrustedOriginViolations: number
  readonly backgroundGpuLeakViolations: number
  readonly rtfDowngradeViolations: number
  readonly multilingualVocabViolations: number
}

interface TearModelState {
  step: number
}

class VoiceModelStoreTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly store: VoiceModelStore

  private cellularGateViolations = 0
  private rangeResumeViolations = 0
  private corruptChunkPinViolations = 0
  private headroomGuardViolations = 0
  private untrustedOriginViolations = 0
  private backgroundGpuLeakViolations = 0
  private rtfDowngradeViolations = 0
  private multilingualVocabViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4
    })
    this.plantBug = plantBug
    this.store = new VoiceModelStore({
      isDebug: false,
      availHeadroomBytes: 1_800_000_000,
      meteredNetwork: false
    })
  }

  init(): this {
    return this
  }

  private reply(op: VoiceModelStoreAction["op"]): VoiceModelStoreReply {
    const snap = this.store.snapshot()
    return {
      op,
      loadedModelId: snap.loadedModelId,
      activeBackend: snap.activeBackend,
      bgDrainCount: snap.bgDrainCount
    }
  }

  observe(): VoiceModelStoreTearSnapshot {
    return {
      cellularGateViolations: this.cellularGateViolations,
      rangeResumeViolations: this.rangeResumeViolations,
      corruptChunkPinViolations: this.corruptChunkPinViolations,
      headroomGuardViolations: this.headroomGuardViolations,
      untrustedOriginViolations: this.untrustedOriginViolations,
      backgroundGpuLeakViolations: this.backgroundGpuLeakViolations,
      rtfDowngradeViolations: this.rtfDowngradeViolations,
      multilingualVocabViolations: this.multilingualVocabViolations
    }
  }

  act(action: VoiceModelStoreAction): Promise<VoiceModelStoreReply> {
    const self = this
    switch (action.op) {
      case "setNetwork":
        return this.sched.run(
          labelTask(
            `vstore:net:${action.metered ? "cell" : "wifi"}`,
            Effect.sync(() => {
              self.store.setNetworkMetered(action.metered)
              return self.reply(action.op)
            })
          )
        )

      case "setHeadroom":
        return this.sched.run(
          labelTask(
            `vstore:headroom:${action.availBytes}`,
            Effect.sync(() => {
              self.store.setAvailableHeadroomBytes(action.availBytes)
              return self.reply(action.op)
            })
          )
        )

      case "startOrResume110m":
        return this.sched.run(
          labelTask(
            "vstore:dl110m",
            Effect.sync(() => {
              const spec = findVoicePackSpec(VOICE_MODEL_PARAKEET_110M_ID)!
              const beforeSnap = self.store.snapshot()
              const packBefore = beforeSnap.packs.find(
                (p) => p.modelId === VOICE_MODEL_PARAKEET_110M_ID
              )!
              const begin = self.store.beginDownloadOrResume({
                modelId: VOICE_MODEL_PARAKEET_110M_ID,
                allowCellular: action.allowCellular
              })

              if (beforeSnap.meteredNetwork && !action.allowCellular && !packBefore.sha256Verified) {
                if (begin.ok || self.store.snapshot().awaitingCellularConfirmationFor !== VOICE_MODEL_PARAKEET_110M_ID) {
                  self.cellularGateViolations += 1
                }
                return self.reply(action.op)
              }

              if (!begin.ok) {
                return self.reply(action.op)
              }

              if (packBefore.sha256Verified) {
                const loaded = self.store.loadVerifiedModel(VOICE_MODEL_PARAKEET_110M_ID)
                if (!loaded.ok) self.rangeResumeViolations += 1
                return self.reply(action.op)
              }

              // Chunk 0 (64 MiB)
              if (begin.rangeStartByte === 0) {
                const c0 = self.store.applyStreamChunk(VOICE_MODEL_PARAKEET_110M_ID, {
                  httpStatus: 200,
                  bytesTransferred: VOICE_CHUNK_64MIB_BYTES,
                  chunkIndex: 0,
                  chunkSha256Hex: spec.chunk64mSha256s[0]
                })
                if (!c0.ok || c0.completed) {
                  self.rangeResumeViolations += 1
                  return self.reply(action.op)
                }
                if (action.interruptAfterChunk0) {
                  // Simulate mid-flight socket drop after 64 MiB -> next resume MUST start at 67,108,864!
                  const resumeProbe = self.store.beginDownloadOrResume({
                    modelId: VOICE_MODEL_PARAKEET_110M_ID,
                    allowCellular: true
                  })
                  if (!resumeProbe.ok || resumeProbe.rangeStartByte !== VOICE_CHUNK_64MIB_BYTES) {
                    self.rangeResumeViolations += 1
                  }
                  return self.reply(action.op)
                }
              }

              // Resume Chunk 1 via HTTP 206 Partial Content
              const remBytes = spec.expectedBytes - VOICE_CHUNK_64MIB_BYTES
              const c1 = self.store.applyStreamChunk(VOICE_MODEL_PARAKEET_110M_ID, {
                httpStatus: 206,
                bytesTransferred: remBytes,
                chunkIndex: 1,
                chunkSha256Hex: spec.chunk64mSha256s[1],
                finalSha256Hex: spec.expectedSha256
              })
              if (!c1.ok || !c1.completed) {
                self.rangeResumeViolations += 1
                return self.reply(action.op)
              }

              const loadRes = self.store.loadVerifiedModel(VOICE_MODEL_PARAKEET_110M_ID)
              if (!loadRes.ok || self.store.snapshot().cleanMmapBytes !== spec.expectedBytes) {
                self.rangeResumeViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "corruptChunkAttempt110m":
        return this.sched.run(
          labelTask(
            "vstore:corrupt110m",
            Effect.sync(() => {
              self.store.deleteModel(VOICE_MODEL_PARAKEET_110M_ID)
              const started = self.store.beginDownloadOrResume({
                modelId: VOICE_MODEL_PARAKEET_110M_ID,
                allowCellular: true
              })
              if (!started.ok) return self.reply(action.op)

              const bad = self.store.applyStreamChunk(VOICE_MODEL_PARAKEET_110M_ID, {
                httpStatus: 200,
                bytesTransferred: VOICE_CHUNK_64MIB_BYTES,
                chunkIndex: 0,
                chunkSha256Hex: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
              })
              const afterSnap = self.store.snapshot()
              const pack = afterSnap.packs.find((p) => p.modelId === VOICE_MODEL_PARAKEET_110M_ID)!
              const loadAttempt = self.store.loadVerifiedModel(VOICE_MODEL_PARAKEET_110M_ID)
              if (bad.ok || pack.partBytes !== 0 || pack.sha256Verified || loadAttempt.ok) {
                self.corruptChunkPinViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "attemptLoad06bPro":
        return this.sched.run(
          labelTask(
            "vstore:pro06b",
            Effect.sync(() => {
              const spec = findVoicePackSpec(VOICE_MODEL_PARAKEET_06B_V3_ID)!
              const snapBefore = self.store.snapshot()
              const begin = self.store.beginDownloadOrResume({
                modelId: VOICE_MODEL_PARAKEET_06B_V3_ID,
                allowCellular: action.allowCellular
              })
              if (snapBefore.availHeadroomBytes < 1_200_000_000) {
                if (!snapBefore.meteredNetwork || action.allowCellular) {
                  if (begin.ok) {
                    self.headroomGuardViolations += 1
                  }
                }
                return self.reply(action.op)
              }
              if (!begin.ok) {
                return self.reply(action.op)
              }
              let offset = 0
              for (let idx = 0; idx < spec.chunk64mSha256s.length; idx += 1) {
                const isLast = idx === spec.chunk64mSha256s.length - 1
                const len = isLast ? spec.expectedBytes - offset : VOICE_CHUNK_64MIB_BYTES
                const res = self.store.applyStreamChunk(VOICE_MODEL_PARAKEET_06B_V3_ID, {
                  httpStatus: idx === 0 ? 200 : 206,
                  bytesTransferred: len,
                  chunkIndex: idx,
                  chunkSha256Hex: spec.chunk64mSha256s[idx],
                  ...(isLast ? { finalSha256Hex: spec.expectedSha256 } : {})
                })
                if (!res.ok) {
                  self.headroomGuardViolations += 1
                  return self.reply(action.op)
                }
                offset += len
              }
              const loaded = self.store.loadVerifiedModel(VOICE_MODEL_PARAKEET_06B_V3_ID)
              if (!loaded.ok) {
                self.headroomGuardViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "untrustedCloudUrlAttempt":
        return this.sched.run(
          labelTask(
            "vstore:untrustedUrl",
            Effect.sync(() => {
              const r1 = self.store.beginDownloadOrResume({
                modelId: VOICE_MODEL_PARAKEET_110M_ID,
                url: "https://api.openai.com/v1/audio/transcriptions",
                allowCellular: true
              })
              const r2 = self.store.beginDownloadOrResume({
                modelId: VOICE_MODEL_PARAKEET_110M_ID,
                url: "https://generativelanguage.googleapis.com/v1beta/models",
                allowCellular: true
              })
              const r3 = self.store.beginDownloadOrResume({
                modelId: VOICE_MODEL_PARAKEET_110M_ID,
                url: "http://127.0.0.1:8080/psionic-parakeet-tdt-110m-q8.pq8",
                allowCellular: true
              })
              if (r1.ok || r2.ok || r3.ok) {
                self.untrustedOriginViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "metalDecodeAndBackgroundRace":
        return this.sched.run(
          labelTask(
            "vstore:bgDrain",
            Effect.gen(function* () {
              self.store.notifyForegroundResume()
              if (!self.store.snapshot().loadedModelId) {
                const spec = findVoicePackSpec(VOICE_MODEL_PARAKEET_110M_ID)!
                self.store.beginDownloadOrResume({
                  modelId: VOICE_MODEL_PARAKEET_110M_ID,
                  allowCellular: true,
                  hasLocalSeed: true
                })
                self.store.applyStreamChunk(VOICE_MODEL_PARAKEET_110M_ID, {
                  httpStatus: 200,
                  bytesTransferred: VOICE_CHUNK_64MIB_BYTES,
                  chunkIndex: 0,
                  chunkSha256Hex: spec.chunk64mSha256s[0]
                })
                self.store.applyStreamChunk(VOICE_MODEL_PARAKEET_110M_ID, {
                  httpStatus: 206,
                  bytesTransferred: spec.expectedBytes - VOICE_CHUNK_64MIB_BYTES,
                  chunkIndex: 1,
                  chunkSha256Hex: spec.chunk64mSha256s[1],
                  finalSha256Hex: spec.expectedSha256
                })
                self.store.loadVerifiedModel(VOICE_MODEL_PARAKEET_110M_ID)
              }

              const entered = self.store.beginMetalDecodeStep()
              yield* Effect.yieldNow
              if (entered) {
                // Harness-only planted bug omits the 150ms synchronous Metal drain on backgrounding!
                if (!self.plantBug) {
                  const drained = self.store.notifyBackgroundDrain()
                  if (drained.drainedMs > 150 || drained.remainingGpuOps !== 0) {
                    self.backgroundGpuLeakViolations += 1
                  }
                }
                const snapInBg = self.store.snapshot()
                if (snapInBg.inFlightGpuOps > 0 || snapInBg.gpuGateOpen) {
                  self.backgroundGpuLeakViolations += 1
                }
                self.store.finishMetalDecodeStep(95)
              }
              return self.reply(action.op)
            })
          )
        )

      case "foregroundResume":
        return this.sched.run(
          labelTask(
            "vstore:fgResume",
            Effect.sync(() => {
              self.store.notifyForegroundResume()
              if (!self.store.snapshot().gpuGateOpen) {
                self.backgroundGpuLeakViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "record5ClipRtfs":
        return this.sched.run(
          labelTask(
            `vstore:rtf:${action.preset}`,
            Effect.sync(() => {
              const samples =
                action.preset === "slow_device_downgrade"
                  ? [540, 505, 620, 480, 510]
                  : [70, 82, 65, 90, 74]
              for (const r of samples) {
                self.store.recordDecodeRtfPermille(r)
              }
              const snap = self.store.snapshot()
              if (snap.activeModelId === VOICE_MODEL_PARAKEET_06B_V3_ID) {
                if (action.preset === "slow_device_downgrade") {
                  if (!snap.modelChoiceDowngradeRecommended || !self.store.acceptDowngradeTo110m()) {
                    self.rtfDowngradeViolations += 1
                  }
                  if (self.store.snapshot().activeModelId !== VOICE_MODEL_PARAKEET_110M_ID) {
                    self.rtfDowngradeViolations += 1
                  }
                } else if (snap.modelChoiceDowngradeRecommended) {
                  self.rtfDowngradeViolations += 1
                }
              }
              return self.reply(action.op)
            })
          )
        )

      case "verifyMultilingualAndVocab":
        return this.sched.run(
          labelTask(
            "vstore:langVocab",
            Effect.sync(() => {
              const deChoice = selectMultilingualVoiceModel({
                langCode: "auto",
                detectedWindow0Lang: "de",
                availHeadroomBytes: 1_600_000_000
              })
              const jaChoice = selectMultilingualVoiceModel({
                langCode: "auto",
                detectedWindow0Lang: "ja",
                availHeadroomBytes: 1_600_000_000
              })
              const lowRamEn = selectMultilingualVoiceModel({
                langCode: "en",
                availHeadroomBytes: 900_000_000
              })
              const tsv = formatWorkspaceVocabularyTsv([
                "Zeratul",
                "PureGpuZeratulHost",
                "FeZealotQ8",
                "pmc_voice_load_model"
              ])
              if (
                deChoice !== VOICE_MODEL_PARAKEET_06B_V3_ID ||
                jaChoice !== VOICE_MODEL_WHISPER_SMALL_Q5_ID ||
                lowRamEn !== VOICE_MODEL_PARAKEET_110M_ID ||
                !tsv.includes("Zeratul\tzera tool|zeer a tool") ||
                !tsv.includes("PureGpuZeratulHost\tpure g p u zeratul host") ||
                /\t.*[0-9]/.test(tsv)
              ) {
                self.multilingualVocabViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )
    }
  }
}

const modelStoreHost = host<
  VoiceModelStoreTearHarness,
  VoiceModelStoreAction,
  VoiceModelStoreReply,
  VoiceModelStoreTearSnapshot
>({
  open: (ctx) => new VoiceModelStoreTearHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<
  VoiceModelStoreAction,
  TearModelState,
  { store: typeof modelStoreHost }
>({
  id: "psionic-mobile-voice-model-store",
  description:
    "Wave V2 .pq8 ModelStore Wi-Fi/cellular gate, HTTP Range 206 resume, 64 MiB chunk SHA-256 pins, >=1.2 GB Pro headroom, 150ms background Metal drain, and 5-clip RTF ModelChoice",
  bug: BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { store: modelStoreHost },

  state: () => ({ step: 0 }),

  choices(): Choice<VoiceModelStoreAction>[] {
    return [
      choice({ op: "setNetwork", metered: false }, 3),
      choice({ op: "setNetwork", metered: true }, 2),
      choice({ op: "setHeadroom", availBytes: 1_800_000_000 }, 3),
      choice({ op: "setHeadroom", availBytes: 1_199_999_999 }, 2),
      choice({ op: "setHeadroom", availBytes: 850_000_000 }, 2),
      choice({ op: "startOrResume110m", allowCellular: false, interruptAfterChunk0: true }, 4),
      choice({ op: "startOrResume110m", allowCellular: true, interruptAfterChunk0: false }, 4),
      choice({ op: "corruptChunkAttempt110m" }, 3),
      choice({ op: "attemptLoad06bPro", allowCellular: true }, 4),
      choice({ op: "untrustedCloudUrlAttempt" }, 2),
      choice({ op: "metalDecodeAndBackgroundRace" }, 6),
      choice({ op: "foregroundResume" }, 3),
      choice({ op: "record5ClipRtfs", preset: "slow_device_downgrade" }, 3),
      choice({ op: "record5ClipRtfs", preset: "fast_metal" }, 2),
      choice({ op: "verifyMultilingualAndVocab" }, 3)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.store.send(action)
  },

  check(w) {
    const s = w.snapshots.store
    expect(s.cellularGateViolations, "metered-cellular-requires-confirmation").toEqual(0)
    expect(s.rangeResumeViolations, "http-range-206-resumes-exact-byte-offset").toEqual(0)
    expect(s.corruptChunkPinViolations, "corrupt-64mib-chunk-rejected-and-reset").toEqual(0)
    expect(s.headroomGuardViolations, "0.6b-v3-enforces-1.2gb-headroom").toEqual(0)
    expect(s.untrustedOriginViolations, "cloud-stt-and-release-loopback-rejected").toEqual(0)
    expect(s.backgroundGpuLeakViolations, "150ms-background-metal-drain-leaves-zero-inflight-gpu").toEqual(0)
    expect(s.rtfDowngradeViolations, "5-clip-median-rtf-downgrades-0.6b-to-110m").toEqual(0)
    expect(s.multilingualVocabViolations, "25-lang-routing-and-phonetic-sounds-like-tsv").toEqual(0)
  }
})
