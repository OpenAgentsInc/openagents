import { describe, expect, it } from "@effect/vitest"
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
  Stream
} from "effect"
import { TestClock } from "effect/testing"
import {
  AMBIENT_COMPACT_SUMMARY_MAX_TOKENS,
  AMBIENT_DUPLEX_IDLE_TIMEOUT_MS,
  AMBIENT_RING_BUFFER_MAX_TTL_MS,
  AmbientTranscriptWindowChunk,
  AmbientVoiceControllerService,
  AmbientVoiceError,
  AmbientVoiceLifecycleState,
  AmbientVoiceMode,
  AmbientVoiceSnapshot,
  buildCompactContextSummary,
  evaluateAmbientTrigger,
  makeAmbientVoiceControllerLayer,
  type AmbientToolReceipt,
  type DuplexConnectInput,
  type LocalAsrBridge,
  type ToolHandoffRequest,
  type VerbalAckEvent
} from "./index.ts"

const makeChunk = (
  id: string,
  text: string,
  nowMs: number,
  options?: {
    readonly speaker?: string | undefined
    readonly ttlMs?: number | undefined
    readonly actionableScore?: number | undefined
  }
): AmbientTranscriptWindowChunk => ({
  chunkId: id,
  speakerClusterTag: options?.speaker ?? "spk_0",
  text,
  startedAtMs: nowMs,
  endedAtMs: nowMs + 1_000,
  expiresAtMs: nowMs + (options?.ttlMs ?? AMBIENT_RING_BUFFER_MAX_TTL_MS),
  actionableScore: options?.actionableScore ?? 0.1
})

interface TestHarnessCounters {
  asrAcquireCount: number
  asrReleaseCount: number
  duplexConnectCount: number
  duplexCloseCount: number
  cloudAudioBytesSent: number
  connectInputs: Array<DuplexConnectInput>
  spokenAcks: Array<string>
  ackEvents: Array<VerbalAckEvent>
  deliveredReceipts: Array<AmbientToolReceipt>
  toolRequests: Array<ToolHandoffRequest>
}

const makeHarness = (overrides?: {
  readonly operatorName?: string | undefined
  readonly localAsr?: LocalAsrBridge | undefined
  readonly duplexConnectDelayMs?: number | undefined
  readonly toolDelayMs?: number | undefined
  readonly duplexConnectTimeoutMs?: number | undefined
}) => {
  const counters: TestHarnessCounters = {
    asrAcquireCount: 0,
    asrReleaseCount: 0,
    duplexConnectCount: 0,
    duplexCloseCount: 0,
    cloudAudioBytesSent: 0,
    connectInputs: [],
    spokenAcks: [],
    ackEvents: [],
    deliveredReceipts: [],
    toolRequests: []
  }

  const localAsr: LocalAsrBridge = overrides?.localAsr ?? {
    acquire: Effect.sync(() => {
      counters.asrAcquireCount += 1
      const id = `local-asr-${counters.asrAcquireCount}`
      return {
        id,
        release: Effect.sync(() => {
          counters.asrReleaseCount += 1
        })
      }
    })
  }

  const layer = makeAmbientVoiceControllerLayer({
    operatorName: overrides?.operatorName ?? "Nova",
    duplexConnectTimeoutMs: overrides?.duplexConnectTimeoutMs ?? 5_000,
    localAsr,
    duplexTransport: {
      connect: (input) =>
        Effect.gen(function* () {
          if (overrides?.duplexConnectDelayMs && overrides.duplexConnectDelayMs > 0) {
            yield* Effect.sleep(Duration.millis(overrides.duplexConnectDelayMs))
          }
          counters.duplexConnectCount += 1
          counters.connectInputs.push(input)
          const sessionId = `gemini-4-live-${counters.duplexConnectCount}`
          return {
            sessionId,
            speakAck: (text) =>
              Effect.sync(() => {
                counters.spokenAcks.push(text)
              }),
            deliverToolReceipt: (receipt) =>
              Effect.sync(() => {
                counters.deliveredReceipts.push(receipt)
              }),
            sendAudioBytes: (byteLength) =>
              Effect.sync(() => {
                counters.cloudAudioBytesSent += byteLength
              }),
            close: Effect.sync(() => {
              counters.duplexCloseCount += 1
            })
          }
        })
    },
    toolExecutor: {
      execute: (request) =>
        Effect.gen(function* () {
          counters.toolRequests.push(request)
          if (overrides?.toolDelayMs && overrides.toolDelayMs > 0) {
            yield* Effect.sleep(Duration.millis(overrides.toolDelayMs))
          }
          return {
            summary: `Resolved ${request.toolName}: staging H100 node idle 19h.`,
            status: "done" as const,
            targetView: "conversation",
            targetProjectId: "prj_infra",
            targetConversationId: "conv_gpu_spike"
          }
        })
    },
    onVerbalAck: (event) =>
      Effect.sync(() => {
        counters.ackEvents.push(event)
      })
  })

  return { counters, layer }
}

describe("@openagentsinc/voice Phase O6 AmbientVoiceControllerService", () => {
  it("validates Phase O6 Effect v4 schemas and AmbientVoiceError codes", () => {
    expect(Schema.decodeUnknownSync(AmbientVoiceMode)("ambient_local_buffer")).toBe(
      "ambient_local_buffer"
    )
    expect(Schema.decodeUnknownSync(AmbientVoiceLifecycleState)("async_tool_handoff")).toBe(
      "async_tool_handoff"
    )

    const chunk = Schema.decodeUnknownSync(AmbientTranscriptWindowChunk)({
      chunkId: "chk_1",
      speakerClusterTag: "spk_0",
      text: "Let's check staging GPU utilization.",
      startedAtMs: 1_000,
      endedAtMs: 2_500,
      expiresAtMs: 1_801_000,
      actionableScore: 0.42
    })
    expect(chunk.speakerClusterTag).toBe("spk_0")

    const snap = Schema.decodeUnknownSync(AmbientVoiceSnapshot)({
      state: "ambient_local_buffer",
      mode: "ambient_local_buffer",
      roomConsentGranted: true,
      ringBufferChunkCount: 1,
      cloudAudioBytesSentInTier1: 0,
      activeDuplexSinceMs: null,
      pendingToolActions: [],
      lastVerbalAckText: null,
      lastVerbalAckLatencyMs: null,
      lastTriggerReason: null,
      deliveredReceipts: []
    })
    expect(snap.cloudAudioBytesSentInTier1).toBe(0)

    const err = new AmbientVoiceError({
      code: "room_consent_required",
      message: "Room consent must be confirmed."
    })
    expect(err._tag).toBe("AmbientVoiceError")
    expect(err.code).toBe("room_consent_required")
  })

  it("caps compact context summaries strictly at <= 2,000 tokens and prioritizes recent chunks", () => {
    const chunks: Array<AmbientTranscriptWindowChunk> = []
    for (let i = 0; i < 120; i++) {
      chunks.push(
        makeChunk(
          `chk_${i}`,
          `Speaker update #${i}: ${"telemetry discussion context ".repeat(14)}`,
          i * 1_000,
          { speaker: `spk_${i % 3}` }
        )
      )
    }
    const built = buildCompactContextSummary(chunks)
    expect(built.estimatedTokens).toBeLessThanOrEqual(AMBIENT_COMPACT_SUMMARY_MAX_TOKENS)
    expect(built.includedChunks).toBeGreaterThan(0)
    expect(built.includedChunks).toBeLessThan(chunks.length)
    // Must contain the most recent chunk.
    expect(built.summary).toContain("Speaker update #119")
  })

  it("classifies wake words, explicit operator address, and actionableScore >= 0.85 cleanly", () => {
    const wake = evaluateAmbientTrigger(
      makeChunk("c1", "Hey Nova, check why staging GPU spend spiked.", 0, {
        actionableScore: 0.2
      }),
      { operatorName: "Nova" }
    )
    expect(wake).toEqual({ triggered: true, reason: "wake_word", matchedPhrase: "hey nova" })

    const explicit = evaluateAmbientTrigger(
      makeChunk("c2", "Nova, can you pull the invoice summary?", 0, { actionableScore: 0.2 }),
      { operatorName: "Nova" }
    )
    expect(explicit).toEqual({
      triggered: true,
      reason: "explicit_address",
      matchedPhrase: "nova"
    })

    const highScore = evaluateAmbientTrigger(
      makeChunk("c3", "We need someone to check production latency right now.", 0, {
        actionableScore: 0.85
      }),
      { operatorName: "Nova" }
    )
    expect(highScore).toEqual({
      triggered: true,
      reason: "high_confidence_score",
      matchedPhrase: null
    })

    const chatter = evaluateAmbientTrigger(
      makeChunk("c4", "Anyone want coffee after standup?", 0, { actionableScore: 0.12 }),
      { operatorName: "Nova" }
    )
    expect(chatter).toEqual({ triggered: false, reason: null, matchedPhrase: null })
  })

  it.effect("fails closed when roomConsentGranted !== true and acquires zero resources", () => {
    const { counters, layer } = makeHarness()
    return Effect.gen(function* () {
      const controller = yield* AmbientVoiceControllerService
      const exit = yield* controller
        .enableAmbientMode({ roomConsentGranted: false })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const failure = yield* controller
          .enableAmbientMode({ roomConsentGranted: false })
          .pipe(Effect.flip)
        expect(failure._tag).toBe("AmbientVoiceError")
        expect(failure.code).toBe("room_consent_required")
      }

      const snap = yield* controller.snapshot
      expect(snap.state).toBe("dormant")
      expect(snap.mode).toBe("off")
      expect(snap.roomConsentGranted).toBe(false)
      expect(counters.asrAcquireCount).toBe(0)
      expect(counters.duplexConnectCount).toBe(0)
    }).pipe(Effect.provide(layer))
  })

  it.effect(
    "sends 0 cloud audio bytes during Tier-1 background chatter and blocks cloud uploads in Tier 1",
    () => {
      const { counters, layer } = makeHarness()
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        const enabled = yield* controller.enableAmbientMode({ roomConsentGranted: true })
        expect(enabled.state).toBe("ambient_local_buffer")
        expect(enabled.roomConsentGranted).toBe(true)
        expect(counters.asrAcquireCount).toBe(1)

        const nowMs = yield* Clock.currentTimeMillis
        const r1 = yield* controller.ingestLocalAsrChunk(
          makeChunk("bg_1", "Did you review the Q3 roadmap doc?", nowMs, {
            speaker: "spk_0",
            actionableScore: 0.15
          })
        )
        const r2 = yield* controller.ingestLocalAsrChunk(
          makeChunk("bg_2", "Yeah, staging GPU node 4 has been running since Tuesday.", nowMs + 5_000, {
            speaker: "spk_1",
            actionableScore: 0.4
          })
        )
        const r3 = yield* controller.ingestLocalAsrChunk(
          makeChunk("bg_3", "Let's talk about it after lunch.", nowMs + 9_000, {
            speaker: "spk_0",
            actionableScore: 0.84
          })
        )

        expect(r1.triggered).toBe(false)
        expect(r2.triggered).toBe(false)
        expect(r3.triggered).toBe(false)

        // Attempting to upload cloud audio during Tier-1 MUST fail closed.
        const uploadErr = yield* controller.sendDuplexAudio(640).pipe(Effect.flip)
        expect(uploadErr.code).toBe("invalid_transition")

        const snap = yield* controller.snapshot
        expect(snap.state).toBe("ambient_local_buffer")
        expect(snap.ringBufferChunkCount).toBe(3)
        expect(snap.cloudAudioBytesSentInTier1).toBe(0)
        expect(counters.duplexConnectCount).toBe(0)
        expect(counters.cloudAudioBytesSent).toBe(0)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "escalates on wake word and high actionableScore (>= 0.85), seeding compact summary and fast verbal ack",
    () => {
      const { counters, layer } = makeHarness()
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        yield* controller.enableAmbientMode({ roomConsentGranted: true })

        const t0 = yield* Clock.currentTimeMillis
        yield* controller.ingestLocalAsrChunk(
          makeChunk("ctx_1", "Staging GPU node 4 has been idle since yesterday.", t0, {
            speaker: "spk_0",
            actionableScore: 0.2
          })
        )
        yield* TestClock.adjust(Duration.minutes(10))
        const t10 = yield* Clock.currentTimeMillis

        const wakeResult = yield* controller.ingestLocalAsrChunk(
          makeChunk("wake_1", "Hey Nova, check why staging GPU spend spiked.", t10, {
            speaker: "spk_1",
            actionableScore: 0.5
          })
        )
        expect(wakeResult.triggered).toBe(true)
        expect(wakeResult.triggerReason).toBe("wake_word")

        const snap = yield* controller.snapshot
        expect(snap.state).toBe("duplex_active")
        expect(snap.mode).toBe("duplex_active")
        expect(snap.activeDuplexSinceMs).toBe(t10)
        expect(snap.lastTriggerReason).toBe("wake_word")
        expect(snap.lastVerbalAckLatencyMs).not.toBeNull()
        expect(snap.lastVerbalAckLatencyMs!).toBeLessThan(2_000)

        expect(counters.duplexConnectCount).toBe(1)
        expect(counters.spokenAcks).toHaveLength(1)
        expect(counters.ackEvents).toHaveLength(1)
        const connectInput = counters.connectInputs[0]!
        expect(connectInput.seededContextSummary).toContain(
          "[spk_0] Staging GPU node 4 has been idle since yesterday."
        )
        expect(connectInput.seededContextSummary).toContain(
          "[spk_1] Hey Nova, check why staging GPU spend spiked."
        )
        expect(connectInput.estimatedSummaryTokens).toBeLessThanOrEqual(
          AMBIENT_COMPACT_SUMMARY_MAX_TOKENS
        )

        // Now let idle timeout return to Tier-1, then verify actionableScore >= 0.85 trigger.
        yield* TestClock.adjust(Duration.millis(AMBIENT_DUPLEX_IDLE_TIMEOUT_MS))
        const afterIdle = yield* controller.snapshot
        expect(afterIdle.state).toBe("ambient_local_buffer")

        const tAfter = yield* Clock.currentTimeMillis
        const scoreResult = yield* controller.ingestLocalAsrChunk(
          makeChunk("score_1", "Pull the prod error rate from Pylon right now.", tAfter, {
            speaker: "spk_0",
            actionableScore: 0.91
          })
        )
        expect(scoreResult.triggered).toBe(true)
        expect(scoreResult.triggerReason).toBe("high_confidence_score")
        expect(counters.duplexConnectCount).toBe(2)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "handles duplex connect timeout cleanly without leaking sockets or leaving Tier-1",
    () => {
      const { counters, layer } = makeHarness({
        duplexConnectDelayMs: 10_000,
        duplexConnectTimeoutMs: 2_000
      })
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        yield* controller.enableAmbientMode({ roomConsentGranted: true })

        const fiber = yield* Effect.forkChild(
          controller.escalateToDuplex({ reason: "manual_escalate", triggerText: "hello" })
        )
        yield* TestClock.adjust(Duration.seconds(2))
        const exit = yield* Fiber.await(fiber)

        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const err = yield* Effect.flip(
            Effect.failCause(exit.cause)
          )
          expect(err).toBeInstanceOf(AmbientVoiceError)
          expect((err as AmbientVoiceError).code).toBe("duplex_connect_timeout")
        }

        const snap = yield* controller.snapshot
        expect(snap.state).toBe("ambient_local_buffer")
        expect(snap.activeDuplexSinceMs).toBeNull()
        expect(counters.duplexConnectCount).toBe(0)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "dispatches async tool handoff and delivers receipt cleanly at the next natural pause",
    () => {
      const { counters, layer } = makeHarness({ toolDelayMs: 5_000 })
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        yield* controller.enableAmbientMode({ roomConsentGranted: true })
        yield* controller.escalateToDuplex({ reason: "wake_word", triggerText: "Hey Nova" })

        // Room is actively speaking so receipt should wait for a natural pause.
        yield* controller.setRoomSpeaking(true)

        const action = yield* controller.dispatchToolHandoff({
          actionId: "act_gpu_1",
          toolName: "check_gpu_spend",
          title: "Check staging GPU spend",
          args: { env: "staging" },
          operatorId: "opr_infra"
        })
        expect(action.status).toBe("running")
        expect(action.id).toBe("act_gpu_1")

        const runningSnap = yield* controller.snapshot
        expect(runningSnap.state).toBe("async_tool_handoff")
        expect(runningSnap.pendingToolActions).toHaveLength(1)
        expect(runningSnap.pendingToolActions[0]?.status).toBe("running")

        // Advance 5s for slow tool completion while room is still speaking.
        yield* TestClock.adjust(Duration.seconds(5))
        // Allow tool completion fiber to finish updating state.
        yield* Effect.yieldNow

        const midSnap = yield* controller.snapshot
        expect(midSnap.pendingToolActions[0]?.status).toBe("done")
        // Still held until natural pause!
        expect(counters.deliveredReceipts).toHaveLength(0)
        expect(midSnap.deliveredReceipts).toHaveLength(0)

        // Room pauses -> receipt delivered cleanly and state returns to duplex_active.
        const delivered = yield* controller.notifyNaturalPause()
        expect(delivered).toHaveLength(1)
        expect(delivered[0]?.actionId).toBe("act_gpu_1")
        expect(delivered[0]?.summary).toContain("staging H100 node idle 19h")
        expect(counters.deliveredReceipts).toHaveLength(1)

        const afterSnap = yield* controller.snapshot
        expect(afterSnap.state).toBe("duplex_active")
        expect(afterSnap.deliveredReceipts).toHaveLength(1)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "tears down Tier-2 duplex socket after 20s idle under TestClock while keeping Tier-1 local buffer active",
    () => {
      const { counters, layer } = makeHarness()
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        yield* controller.enableAmbientMode({ roomConsentGranted: true })

        const t0 = yield* Clock.currentTimeMillis
        yield* controller.ingestLocalAsrChunk(
          makeChunk("keep_1", "Remember to rotate staging keys.", t0, { actionableScore: 0.2 })
        )
        yield* controller.escalateToDuplex({ reason: "manual_escalate", triggerText: "Hey Nova" })
        expect(counters.duplexConnectCount).toBe(1)
        expect(counters.duplexCloseCount).toBe(0)

        // Advance 15s -> still active.
        yield* TestClock.adjust(Duration.seconds(15))
        expect((yield* controller.snapshot).state).toBe("duplex_active")
        expect(counters.duplexCloseCount).toBe(0)

        // Activity resets the 20s idle timer.
        yield* controller.recordDuplexActivity()
        yield* TestClock.adjust(Duration.seconds(15))
        expect((yield* controller.snapshot).state).toBe("duplex_active")
        expect(counters.duplexCloseCount).toBe(0)

        // Remaining 5s hits the 20s silence deadline -> socket closed, Tier-1 stays live.
        yield* TestClock.adjust(Duration.seconds(5))
        const snap = yield* controller.snapshot
        expect(snap.state).toBe("ambient_local_buffer")
        expect(snap.mode).toBe("ambient_local_buffer")
        expect(snap.activeDuplexSinceMs).toBeNull()
        expect(snap.ringBufferChunkCount).toBe(1)
        expect(counters.duplexCloseCount).toBe(1)
        expect(counters.asrReleaseCount).toBe(0)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "evicts ring-buffer chunks deterministically at 30m TTL ceiling under TestClock.adjust",
    () => {
      const { layer } = makeHarness()
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        yield* controller.enableAmbientMode({ roomConsentGranted: true })

        const t0 = yield* Clock.currentTimeMillis
        // Deliberately supply a 60m TTL to prove strict <= 30m clamping.
        yield* controller.ingestLocalAsrChunk(
          makeChunk("ttl_1", "First passive chunk.", t0, {
            ttlMs: 60 * 60 * 1000,
            actionableScore: 0.1
          })
        )

        yield* TestClock.adjust(Duration.minutes(10))
        const t10 = yield* Clock.currentTimeMillis
        yield* controller.ingestLocalAsrChunk(
          makeChunk("ttl_2", "Second passive chunk ten minutes later.", t10, {
            ttlMs: AMBIENT_RING_BUFFER_MAX_TTL_MS,
            actionableScore: 0.1
          })
        )
        expect((yield* controller.snapshot).ringBufferChunkCount).toBe(2)

        // Advance 20m -> t = 30m: first chunk expires automatically, second remains.
        yield* TestClock.adjust(Duration.minutes(20))
        expect((yield* controller.snapshot).ringBufferChunkCount).toBe(1)
        const remaining = yield* controller.getRingBuffer
        expect(remaining.map((c) => c.chunkId)).toEqual(["ttl_2"])

        // Advance 10m -> t = 40m: second chunk expires automatically.
        yield* TestClock.adjust(Duration.minutes(10))
        expect((yield* controller.snapshot).ringBufferChunkCount).toBe(0)
        expect(yield* controller.getRingBuffer).toEqual([])
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "purges entire in-memory ring buffer and closes mic + duplex socket instantly on muteOrEnd()",
    () => {
      const { counters, layer } = makeHarness()
      return Effect.gen(function* () {
        const controller = yield* AmbientVoiceControllerService
        yield* controller.enableAmbientMode({ roomConsentGranted: true })

        const t0 = yield* Clock.currentTimeMillis
        yield* controller.ingestLocalAsrChunk(
          makeChunk("purge_1", "Confidential roadmap discussion.", t0, { actionableScore: 0.1 })
        )
        yield* controller.ingestLocalAsrChunk(
          makeChunk("purge_2", "Hey Nova, summarize that.", t0 + 1_000, { actionableScore: 0.2 })
        )
        expect((yield* controller.snapshot).state).toBe("duplex_active")
        expect((yield* controller.snapshot).ringBufferChunkCount).toBe(2)

        const mutedSnap = yield* controller.muteOrEnd()
        expect(mutedSnap.state).toBe("dormant")
        expect(mutedSnap.mode).toBe("off")
        expect(mutedSnap.roomConsentGranted).toBe(false)
        expect(mutedSnap.ringBufferChunkCount).toBe(0)
        expect(mutedSnap.activeDuplexSinceMs).toBeNull()
        expect(mutedSnap.pendingToolActions).toEqual([])
        expect(yield* controller.getRingBuffer).toEqual([])

        expect(counters.duplexCloseCount).toBe(1)
        expect(counters.asrReleaseCount).toBe(1)
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect(
    "releases both mic/ASR and Tier-2 duplex socket automatically via Effect.acquireRelease on Scope exit",
    () => {
      const { counters, layer } = makeHarness()
      return Effect.gen(function* () {
        const scope = yield* Scope.make()
        const ctx = yield* Layer.buildWithScope(layer, scope)
        const controller = Context.get(ctx, AmbientVoiceControllerService)

        yield* controller.enableAmbientMode({ roomConsentGranted: true })
        yield* controller.escalateToDuplex({ reason: "manual_escalate", triggerText: "check" })

        expect(counters.asrAcquireCount).toBe(1)
        expect(counters.asrReleaseCount).toBe(0)
        expect(counters.duplexConnectCount).toBe(1)
        expect(counters.duplexCloseCount).toBe(0)

        // Close owning Scope without calling muteOrEnd() -> acquireRelease finalizers MUST run.
        yield* Scope.close(scope, Exit.void)

        expect(counters.duplexCloseCount).toBe(1)
        expect(counters.asrReleaseCount).toBe(1)
      })
    }
  )

  it.effect("streams reactive snapshots via SubscriptionRef changes", () => {
    const { layer } = makeHarness()
    return Effect.gen(function* () {
      const controller = yield* AmbientVoiceControllerService
      const seenStates: Array<string> = []
      const ready = yield* Deferred.make<void>()

      const subscriber = yield* Effect.forkChild(
        controller.changes.pipe(
          Stream.tap((snap) =>
            Effect.sync(() => {
              seenStates.push(snap.state)
            }).pipe(Effect.andThen(Deferred.succeed(ready, undefined)))
          ),
          Stream.take(4),
          Stream.runDrain
        )
      )

      yield* Deferred.await(ready)
      yield* controller.enableAmbientMode({ roomConsentGranted: true })
      yield* controller.escalateToDuplex({ reason: "manual_escalate", triggerText: "hi" })
      yield* controller.muteOrEnd()

      yield* Fiber.join(subscriber)
      expect(seenStates).toEqual([
        "dormant",
        "ambient_local_buffer",
        "duplex_active",
        "dormant"
      ])
    }).pipe(Effect.provide(layer))
  })
})
