/**
 * Tear Effect 4 Model-Based Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/voice` `AmbientVoiceControllerService`.
 *
 * Drives the real `makeAmbientVoiceControllerLayer` through overlapping concurrent rounds
 * (`concurrency: 2`) of room-consent enablement, local ASR chunk ingestion, wake-word
 * escalation, duplex audio sends, async tool handoffs, room-speaking pauses, and mute/end.
 *
 * Core invariants:
 * - Hard room-consent gate: `enableAmbientMode({ roomConsentGranted: false })` never enables ASR.
 * - Zero cloud audio bytes transmitted while in `DORMANT` or `AMBIENT_LOCAL_BUFFER`.
 * - At most 1 active local ASR handle and at most 1 active duplex session handle at any time.
 * - `muteOrEnd()` purges the ring buffer (`ringBufferCount === 0`) and releases all handles.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  AmbientVoiceControllerService,
  makeAmbientVoiceControllerLayer,
  type AmbientVoiceControllerApi,
  type DuplexTransportBridge,
  type LocalAsrBridge,
  type ToolHandoffExecutor
} from "../src/ambientController.ts"

export type AmbientAction =
  | { readonly op: "enable"; readonly consent: boolean }
  | { readonly op: "ingest"; readonly seq: number; readonly wake: boolean }
  | { readonly op: "escalate"; readonly seq: number }
  | { readonly op: "sendAudio"; readonly bytes: number }
  | { readonly op: "dispatchTool"; readonly seq: number }
  | { readonly op: "roomSpeaking"; readonly speaking: boolean }
  | { readonly op: "naturalPause" }
  | { readonly op: "muteOrEnd" }

export interface AmbientReply {
  readonly op: AmbientAction["op"]
  readonly ok: boolean
  readonly mode: string
  readonly triggered?: boolean | undefined
}

export interface AmbientSnapshot {
  readonly mode: string
  readonly ringBufferCount: number
  readonly activeAsrHandles: number
  readonly maxConcurrentAsrHandles: number
  readonly activeDuplexHandles: number
  readonly maxConcurrentDuplexHandles: number
  readonly cloudAudioBytesInNonDuplexMode: number
  readonly totalCloudAudioBytes: number
  readonly toolReceiptsDelivered: number
}

interface AmbientModelState {
  seq: number
}

class AmbientControllerHarness {
  readonly sched: EffectHostScheduler
  private readonly injectLeakBug: boolean
  private scope!: Scope.Closeable
  private api!: AmbientVoiceControllerApi

  private activeAsrHandles = 0
  private maxConcurrentAsrHandles = 0
  private activeDuplexHandles = 0
  private maxConcurrentDuplexHandles = 0
  private cloudAudioBytesInNonDuplexMode = 0
  private totalCloudAudioBytes = 0
  private toolReceiptsDelivered = 0
  private latestMode = "off"
  private latestRingCount = 0

  constructor(seed: bigint, injectLeakBug: boolean) {
    this.injectLeakBug = injectLeakBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 8,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        let asrSeq = 0
        let duplexSeq = 0

        const localAsr: LocalAsrBridge = {
          acquire: Effect.sync(() => {
            asrSeq += 1
            self.activeAsrHandles += 1
            if (self.activeAsrHandles > self.maxConcurrentAsrHandles) {
              self.maxConcurrentAsrHandles = self.activeAsrHandles
            }
            let released = false
            return {
              id: `asr_${asrSeq}`,
              release: Effect.sync(() => {
                if (released) return
                released = true
                self.activeAsrHandles = Math.max(0, self.activeAsrHandles - 1)
              })
            }
          })
        }

        const duplexTransport: DuplexTransportBridge = {
          connect: () =>
            Effect.gen(function* () {
              yield* Effect.yieldNow
              duplexSeq += 1
              self.activeDuplexHandles += 1
              if (self.activeDuplexHandles > self.maxConcurrentDuplexHandles) {
                self.maxConcurrentDuplexHandles = self.activeDuplexHandles
              }
              let closed = false
              return {
                sessionId: `dup_${duplexSeq}`,
                speakAck: () => Effect.yieldNow,
                deliverToolReceipt: () =>
                  Effect.sync(() => {
                    self.toolReceiptsDelivered += 1
                  }),
                sendAudioBytes: (byteLength: number) =>
                  Effect.sync(() => {
                    if (self.activeDuplexHandles === 0) {
                      self.cloudAudioBytesInNonDuplexMode += byteLength
                    }
                    self.totalCloudAudioBytes += byteLength
                  }),
                close: Effect.sync(() => {
                  if (self.injectLeakBug) return
                  if (closed) return
                  closed = true
                  self.activeDuplexHandles = Math.max(0, self.activeDuplexHandles - 1)
                })
              }
            })
        }

        const toolExecutor: ToolHandoffExecutor = {
          execute: (req) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow
              return { summary: `Done ${req.title}`, status: "done" as const }
            })
        }

        const layer = makeAmbientVoiceControllerLayer({
          localAsr,
          duplexTransport,
          toolExecutor,
          duplexIdleTimeoutMs: 60_000,
          maxRingBufferTtlMs: 30 * 60_000
        })

        const ctx = yield* Layer.buildWithScope(layer, self.scope)
        self.api = Context.get(ctx, AmbientVoiceControllerService)
        const snap = yield* self.api.snapshot
        self.latestMode = snap.mode
        self.latestRingCount = (yield* self.api.getRingBuffer).length
      })
    )
  }

  private refreshCache() {
    const self = this
    return Effect.gen(function* () {
      const snap = yield* self.api.snapshot
      const ring = yield* self.api.getRingBuffer
      self.latestMode = snap.mode
      self.latestRingCount = ring.length
      return snap
    })
  }

  async act(action: AmbientAction): Promise<AmbientReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `ambient:${action.op}`,
        Effect.gen(function* () {
          switch (action.op) {
            case "enable": {
              const exit = yield* Effect.exit(
                self.api.enableAmbientMode({ roomConsentGranted: action.consent })
              )
              const snap = yield* self.refreshCache()
              return { op: "enable" as const, ok: Exit.isSuccess(exit), mode: snap.mode }
            }
            case "ingest": {
              const exit = yield* Effect.exit(
                self.api.ingestLocalAsrChunk({
                  id: `chunk_${action.seq}`,
                  text: action.wake ? "hey nova check status" : `background chatter ${action.seq}`,
                  capturedAtMs: 1_700_000_000_000 + action.seq * 500,
                  actionableScore: action.wake ? 0.95 : 0.1
                })
              )
              const snap = yield* self.refreshCache()
              return {
                op: "ingest" as const,
                ok: Exit.isSuccess(exit),
                mode: snap.mode,
                triggered: Exit.isSuccess(exit) ? exit.value.triggered : false
              }
            }
            case "escalate": {
              const exit = yield* Effect.exit(
                self.api.escalateToDuplex({
                  reason: "explicit_address",
                  triggerText: `escalate ${action.seq}`
                })
              )
              const snap = yield* self.refreshCache()
              return { op: "escalate" as const, ok: Exit.isSuccess(exit), mode: snap.mode }
            }
            case "sendAudio": {
              const exit = yield* Effect.exit(self.api.sendDuplexAudio(action.bytes))
              const snap = yield* self.refreshCache()
              return { op: "sendAudio" as const, ok: Exit.isSuccess(exit), mode: snap.mode }
            }
            case "dispatchTool": {
              const exit = yield* Effect.exit(
                self.api.dispatchToolHandoff({
                  toolName: "check_status",
                  title: `Check #${action.seq}`
                })
              )
              const snap = yield* self.refreshCache()
              return { op: "dispatchTool" as const, ok: Exit.isSuccess(exit), mode: snap.mode }
            }
            case "roomSpeaking": {
              yield* self.api.setRoomSpeaking(action.speaking)
              const snap = yield* self.refreshCache()
              return { op: "roomSpeaking" as const, ok: true, mode: snap.mode }
            }
            case "naturalPause": {
              yield* self.api.notifyNaturalPause()
              const snap = yield* self.refreshCache()
              return { op: "naturalPause" as const, ok: true, mode: snap.mode }
            }
            case "muteOrEnd": {
              yield* self.api.muteOrEnd()
              const snap = yield* self.refreshCache()
              return { op: "muteOrEnd" as const, ok: true, mode: snap.mode }
            }
          }
        })
      )
    )
  }

  observe(): AmbientSnapshot {
    return {
      mode: this.latestMode,
      ringBufferCount: this.latestRingCount,
      activeAsrHandles: this.activeAsrHandles,
      maxConcurrentAsrHandles: this.maxConcurrentAsrHandles,
      activeDuplexHandles: this.activeDuplexHandles,
      maxConcurrentDuplexHandles: this.maxConcurrentDuplexHandles,
      cloudAudioBytesInNonDuplexMode: this.cloudAudioBytesInNonDuplexMode,
      totalCloudAudioBytes: this.totalCloudAudioBytes,
      toolReceiptsDelivered: this.toolReceiptsDelivered
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const ambientHost = host<AmbientControllerHarness, AmbientAction, AmbientReply, AmbientSnapshot>({
  open: async (ctx) => {
    const h = new AmbientControllerHarness(ctx.seed, ctx.bug === "leak-duplex-handle-on-mute")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<AmbientAction, AmbientModelState, { ambient: typeof ambientHost }>({
  id: "voice-ambient-controller",
  description:
    "Concurrent AmbientVoiceControllerService consent gate, ring-buffer purge, and single-handle duplex lifecycle",
  bug: "leak-duplex-handle-on-mute",
  maxSteps: 14,
  concurrency: 2,
  hosts: { ambient: ambientHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<AmbientAction>[] {
    const seq = w.state.seq
    const snap = w.snapshots.ambient
    if (snap.mode === "off") {
      return [
        choice({ op: "enable", consent: false }, 1),
        choice({ op: "enable", consent: true }, 6),
        choice({ op: "sendAudio", bytes: 320 }, 1)
      ]
    }
    if (snap.mode === "ambient_local_buffer") {
      return [
        choice({ op: "ingest", seq, wake: false }, 3),
        choice({ op: "ingest", seq, wake: true }, 5),
        choice({ op: "escalate", seq }, 4),
        choice({ op: "sendAudio", bytes: 320 }, 2),
        choice({ op: "muteOrEnd" }, 2)
      ]
    }
    return [
      choice({ op: "sendAudio", bytes: 320 }, 3),
      choice({ op: "dispatchTool", seq }, 3),
      choice({ op: "roomSpeaking", speaking: true }, 2),
      choice({ op: "roomSpeaking", speaking: false }, 2),
      choice({ op: "naturalPause" }, 2),
      choice({ op: "muteOrEnd" }, 5)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.ambient.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as AmbientReply
    if (sent.action.op === "enable" && !sent.action.consent) {
      expect(reply.ok, "consent-required-rejects-false").toEqual(false)
    }
  },

  check(w) {
    const snap = w.snapshots.ambient
    expect(snap.cloudAudioBytesInNonDuplexMode, "zero-cloud-audio-outside-duplex").toEqual(0)
    assert(
      snap.maxConcurrentAsrHandles <= 1,
      "at-most-one-local-asr",
      `observed ${snap.maxConcurrentAsrHandles} concurrent local ASR handles`
    )
    assert(
      snap.maxConcurrentDuplexHandles <= 1,
      "at-most-one-duplex-session",
      `observed ${snap.maxConcurrentDuplexHandles} concurrent duplex handles`
    )
    if (snap.mode === "off") {
      expect(snap.ringBufferCount, "dormant-ring-buffer-purged").toEqual(0)
      expect(snap.activeAsrHandles, "dormant-zero-asr-handles").toEqual(0)
      expect(snap.activeDuplexHandles, "dormant-zero-duplex-handles").toEqual(0)
    }
    if (snap.mode === "ambient_local_buffer") {
      expect(snap.activeDuplexHandles, "ambient-zero-duplex-handles").toEqual(0)
    }
  }
})
