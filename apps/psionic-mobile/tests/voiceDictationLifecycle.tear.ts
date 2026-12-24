/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Zeratul On-Device Voice Dictation Lifecycle (`#15073`,
 * `apps/psionic-mobile/src/voiceDictationController.ts` + `voiceBrowserFallback.ts`).
 *
 * Exercises:
 *   1. Press + release `< 300 ms` latches hands-free `tap` mode (never prematurely finishes)
 *   2. Press + hold `>= 300 ms` + release transitions `listening -> transcribing -> idle`
 *      and inserts at `selectionStart..selectionEnd` preserving prefix/suffix (`setRangeText`)
 *   3. `✕` cancel during `listening` AND mid-decode (`transcribing`) bumps monotonic `epoch`
 *      so late native decode completions NEVER overwrite or insert into draft
 *   4. `60,000 ms` utterance cap finishes cleanly with `cappedAt60s: true` and `"Stopped at 1m"`
 *   5. Silence gate (`peakRmsQ15 < noiseFloor + 320`) skips insertion and leaves draft untouched
 *   6. `Undo` restores exact pre-dictation draft & cursor selection range
 *
 * Harness-only planted bug (`--plant-bug`): `staleEpochMutatesDraftOnMidDecodeCancel`
 * (strictly inside this test harness, never in shipped production code) bypasses the
 * monotonic `epoch` cancel fence when a late decode fiber settles after mid-decode `✕` cancel.
 */
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  cleanVoiceDictationText,
  handleBrowserVoiceRpc,
  isVoiceLevelGateAdmitted,
  resetBrowserVoiceFallback,
  setBrowserVoiceFixtureForTests,
  VOICE_LEVEL_GATE_MARGIN_Q15,
  VOICE_MAX_UTTERANCE_MS
} from "../src/voiceBrowserFallback.ts"
import {
  type ComposerTextareaTarget,
  insertDictatedTextAtSelection,
  VOICE_STATUS_PILL_TTL_MS,
  VOICE_UNDO_TTL_MS,
  VoiceDictationController
} from "../src/voiceDictationController.ts"

const BUG_ID = "staleEpochMutatesDraftOnMidDecodeCancel"

export type VoiceDictationAction =
  | {
      readonly op: "seedEditorRange"
      readonly preset: "empty" | "prefix_only" | "mid_sentence" | "selected_span"
    }
  | { readonly op: "pressAndQuickRelease"; readonly heldMs: 90 | 180 | 299 }
  | {
      readonly op: "pressHoldAndRelease"
      readonly heldMs: 300 | 480 | 1200
      readonly phrase:
        | "slash plan"
        | "inspect snake case user id"
        | "run vitest dash dash fixed"
    }
  | { readonly op: "tapDoneInTapMode" }
  | { readonly op: "cancelDuringListening" }
  | { readonly op: "midDecodeCancelRace" }
  | { readonly op: "utteranceCap60s" }
  | { readonly op: "silentUtteranceGate"; readonly deltaBelowGate: 1 | 80 | 200 }
  | { readonly op: "undoLastDictation" }
  | { readonly op: "advanceClock"; readonly deltaMs: 1_600 | 8_500 }

export interface VoiceDictationReply {
  readonly op: VoiceDictationAction["op"]
  readonly dictationState: string
  readonly dictationMode: string
  readonly epoch: number
  readonly draftLength: number
}

export interface VoiceDictationSnapshot {
  readonly dictationState: string
  readonly dictationMode: string
  readonly epoch: number
  readonly cancelledEpoch: number
  readonly prematureTapFinishCount: number
  readonly rangePreservationViolations: number
  readonly staleEpochDraftMutations: number
  readonly cap60sViolations: number
  readonly silentInsertionViolations: number
  readonly undoRestorationMismatches: number
  readonly pillExpiryViolations: number
}

interface VoiceModelState {
  step: number
}

class MockUncontrolledTextarea implements ComposerTextareaTarget {
  value = ""
  selectionStart: number | null = 0
  selectionEnd: number | null = 0
  style = { height: "36px" }
  inputEvents = 0

  setRangeText(
    replacement: string,
    start: number,
    end: number,
    selectionMode: "select" | "start" | "end" | "preserve" = "preserve"
  ): void {
    const s = Math.max(0, Math.min(this.value.length, start))
    const e = Math.max(s, Math.min(this.value.length, end))
    this.value = `${this.value.slice(0, s)}${replacement}${this.value.slice(e)}`
    if (selectionMode === "end") {
      const endPos = s + replacement.length
      this.selectionStart = endPos
      this.selectionEnd = endPos
    } else if (selectionMode === "start") {
      this.selectionStart = s
      this.selectionEnd = s
    } else if (selectionMode === "select") {
      this.selectionStart = s
      this.selectionEnd = s + replacement.length
    }
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start
    this.selectionEnd = end
  }

  dispatchEvent(_event: Event): boolean {
    this.inputEvents += 1
    return true
  }
}

class VoiceDictationTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private nowMs = 1_766_500_000_000
  private readonly textarea = new MockUncontrolledTextarea()
  private readonly controller: VoiceDictationController

  private preDictationSnapshot:
    | {
        readonly value: string
        readonly selectionStart: number
        readonly selectionEnd: number
      }
    | undefined

  private prematureTapFinishCount = 0
  private rangePreservationViolations = 0
  private staleEpochDraftMutations = 0
  private cap60sViolations = 0
  private silentInsertionViolations = 0
  private undoRestorationMismatches = 0
  private pillExpiryViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_766_500_000_000
      }
    })
    this.controller = new VoiceDictationController({
      now: () => this.nowMs
    })
  }

  async init(): Promise<this> {
    resetBrowserVoiceFallback({ appleSpeechOnDeviceAvailable: true })
    this.controller.resetForTests()
    return this
  }

  observe(): VoiceDictationSnapshot {
    const snap = this.controller.getSnapshot(this.nowMs)
    return {
      dictationState: snap.dictationState,
      dictationMode: snap.dictationMode,
      epoch: snap.epoch,
      cancelledEpoch: snap.cancelledEpoch,
      prematureTapFinishCount: this.prematureTapFinishCount,
      rangePreservationViolations: this.rangePreservationViolations,
      staleEpochDraftMutations: this.staleEpochDraftMutations,
      cap60sViolations: this.cap60sViolations,
      silentInsertionViolations: this.silentInsertionViolations,
      undoRestorationMismatches: this.undoRestorationMismatches,
      pillExpiryViolations: this.pillExpiryViolations
    }
  }

  private replyFor(op: VoiceDictationAction["op"]): VoiceDictationReply {
    const snap = this.controller.getSnapshot(this.nowMs)
    return {
      op,
      dictationState: snap.dictationState,
      dictationMode: snap.dictationMode,
      epoch: snap.epoch,
      draftLength: this.textarea.value.length
    }
  }

  private ensureIdleBeforeFreshGesture(): void {
    if (this.controller.isActive()) {
      this.controller.cancel("reset_for_next_gesture", this.nowMs)
    }
  }

  act(action: VoiceDictationAction): Promise<VoiceDictationReply> {
    const self = this
    switch (action.op) {
      case "seedEditorRange":
        return this.sched.run(
          labelTask(
            `voice:seed:${action.preset}`,
            Effect.sync(() => {
              if (!self.controller.isActive()) {
                if (action.preset === "empty") {
                  self.textarea.value = ""
                  self.textarea.setSelectionRange(0, 0)
                } else if (action.preset === "prefix_only") {
                  self.textarea.value = "Check router:"
                  self.textarea.setSelectionRange(13, 13)
                } else if (action.preset === "mid_sentence") {
                  self.textarea.value = "Verify before shipping"
                  self.textarea.setSelectionRange(6, 6)
                } else {
                  self.textarea.value = "Update OLD_TARGET cleanly"
                  self.textarea.setSelectionRange(7, 17)
                }
                self.controller.invalidateUndoOnManualEdit()
                self.preDictationSnapshot = undefined
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "pressAndQuickRelease":
        return this.sched.run(
          labelTask(
            `voice:tap:${action.heldMs}`,
            Effect.sync(() => {
              self.ensureIdleBeforeFreshGesture()
              const beforeVal = self.textarea.value
              const beforeSelStart = self.textarea.selectionStart ?? 0
              const beforeSelEnd = self.textarea.selectionEnd ?? 0

              const started = self.controller.beginPress({
                clientX: 240,
                nowMs: self.nowMs,
                textarea: self.textarea
              })
              self.controller.confirmDictationStarted({
                epoch: started.epoch,
                dictationMode: "hold"
              })

              self.nowMs += action.heldMs
              const release = self.controller.endPress({ nowMs: self.nowMs })
              const snap = self.controller.getSnapshot(self.nowMs)

              if (
                release.kind !== "latched_tap" ||
                snap.dictationState !== "listening" ||
                snap.dictationMode !== "tap" ||
                self.textarea.value !== beforeVal
              ) {
                self.prematureTapFinishCount += 1
              } else {
                self.preDictationSnapshot = {
                  value: beforeVal,
                  selectionStart: beforeSelStart,
                  selectionEnd: beforeSelEnd
                }
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "pressHoldAndRelease":
        return this.sched.run(
          labelTask(
            `voice:hold:${action.heldMs}`,
            Effect.sync(() => {
              self.ensureIdleBeforeFreshGesture()
              const beforeVal = self.textarea.value
              const selStart = self.textarea.selectionStart ?? beforeVal.length
              const selEnd = self.textarea.selectionEnd ?? selStart
              const expectedPrefix = beforeVal.slice(0, selStart)
              const expectedSuffix = beforeVal.slice(selEnd)

              const started = self.controller.beginPress({
                clientX: 240,
                nowMs: self.nowMs,
                textarea: self.textarea
              })
              self.controller.confirmDictationStarted({
                epoch: started.epoch,
                dictationMode: "hold"
              })

              self.nowMs += action.heldMs
              const release = self.controller.endPress({ nowMs: self.nowMs })
              if (release.kind !== "finish_hold") {
                self.rangePreservationViolations += 1
                return self.replyFor(action.op)
              }

              const cleaned = cleanVoiceDictationText(action.phrase, "code")
              const applied = self.controller.applyDictationResult({
                result: {
                  epoch: release.epoch,
                  rawText: action.phrase,
                  cleanedText: cleaned,
                  text: cleaned,
                  style: "code",
                  durationMs: action.heldMs,
                  decodeMs: 28,
                  modelId: started.effectiveModelId,
                  backend: "apple-speech-ondevice"
                },
                textarea: self.textarea,
                nowMs: self.nowMs
              })

              const afterVal = self.textarea.value
              const caret = self.textarea.selectionStart ?? -1
              if (
                !applied.accepted ||
                !afterVal.startsWith(expectedPrefix) ||
                !afterVal.endsWith(expectedSuffix) ||
                !afterVal.includes(cleaned) ||
                caret !== (self.textarea.selectionEnd ?? -2)
              ) {
                self.rangePreservationViolations += 1
              }

              self.preDictationSnapshot = {
                value: beforeVal,
                selectionStart: selStart,
                selectionEnd: selEnd
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "tapDoneInTapMode":
        return this.sched.run(
          labelTask(
            "voice:tapDone",
            Effect.sync(() => {
              const snapBefore = self.controller.getSnapshot(self.nowMs)
              if (snapBefore.dictationState !== "listening") {
                return self.replyFor(action.op)
              }
              const beforeVal = self.preDictationSnapshot?.value ?? self.textarea.value
              const selStart =
                self.preDictationSnapshot?.selectionStart ??
                (self.textarea.selectionStart ?? beforeVal.length)
              const selEnd =
                self.preDictationSnapshot?.selectionEnd ??
                (self.textarea.selectionEnd ?? selStart)
              const expectedPrefix = beforeVal.slice(0, selStart)
              const expectedSuffix = beforeVal.slice(selEnd)

              self.nowMs += 650
              const fin = self.controller.requestFinish(self.nowMs)
              if (!fin) return self.replyFor(action.op)

              const cleaned = cleanVoiceDictationText("camel case voice status", "code")
              const applied = self.controller.applyDictationResult({
                result: {
                  epoch: fin.epoch,
                  rawText: "camel case voice status",
                  cleanedText: cleaned,
                  text: cleaned,
                  style: "code",
                  durationMs: 650,
                  decodeMs: 32,
                  modelId: "apple-speech-ondevice",
                  backend: "apple-speech-ondevice"
                },
                textarea: self.textarea,
                nowMs: self.nowMs
              })

              if (
                !applied.accepted ||
                !self.textarea.value.startsWith(expectedPrefix) ||
                !self.textarea.value.endsWith(expectedSuffix) ||
                !self.textarea.value.includes("voiceStatus")
              ) {
                self.rangePreservationViolations += 1
              }
              self.preDictationSnapshot = {
                value: beforeVal,
                selectionStart: selStart,
                selectionEnd: selEnd
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "cancelDuringListening":
        return this.sched.run(
          labelTask(
            "voice:cancelListening",
            Effect.sync(() => {
              if (!self.controller.isActive()) {
                const started = self.controller.beginPress({
                  clientX: 240,
                  nowMs: self.nowMs,
                  textarea: self.textarea
                })
                self.controller.confirmDictationStarted({
                  epoch: started.epoch,
                  dictationMode: "hold"
                })
              }
              const draftBeforeCancel = self.textarea.value
              const epochBefore = self.controller.getSnapshot(self.nowMs).epoch
              self.controller.cancel("user_cancel", self.nowMs)
              const snapAfter = self.controller.getSnapshot(self.nowMs)
              if (
                snapAfter.dictationState !== "idle" ||
                snapAfter.epoch <= epochBefore ||
                self.textarea.value !== draftBeforeCancel
              ) {
                self.staleEpochDraftMutations += 1
              }
              self.preDictationSnapshot = undefined
              return self.replyFor(action.op)
            })
          )
        )

      case "midDecodeCancelRace":
        return this.sched.run(
          labelTask(
            "voice:midDecodeCancelRace",
            Effect.gen(function* () {
              self.ensureIdleBeforeFreshGesture()
              const started = self.controller.beginPress({
                clientX: 240,
                nowMs: self.nowMs,
                textarea: self.textarea
              })
              self.controller.confirmDictationStarted({
                epoch: started.epoch,
                dictationMode: "hold"
              })
              self.nowMs += 420
              const holdFin = self.controller.endPress({ nowMs: self.nowMs })
              const staleEpoch =
                holdFin.kind === "finish_hold" ? holdFin.epoch : started.epoch
              const ghostMarker = `__STALE_EPOCH_${staleEpoch}__`

              // User taps ✕ while state === "transcribing" (mid-decode) or a newer epoch supersedes it!
              yield* Effect.yieldNow
              if (self.controller.getSnapshot(self.nowMs).epoch === staleEpoch) {
                self.controller.cancel("mid_decode_cancel", self.nowMs)
              }

              // Late native Whisper decode completion arrives asynchronously with older `staleEpoch`
              yield* Effect.yieldNow
              const staleResult = {
                epoch: staleEpoch,
                rawText: ghostMarker,
                cleanedText: ghostMarker,
                text: ghostMarker,
                style: "code" as const,
                durationMs: 420,
                decodeMs: 95,
                modelId: "psionic-whisper-tiny-q5_1",
                backend: "whisper-metal-q5_1"
              }

              if (self.plantBug) {
                // Harness-only planted bug: ignores cancelled epoch fence and mutates textarea anyway!
                insertDictatedTextAtSelection({
                  text: staleResult.text,
                  textarea: self.textarea,
                  nowMs: self.nowMs
                })
              } else {
                const applied = self.controller.applyDictationResult({
                  result: staleResult,
                  textarea: self.textarea,
                  nowMs: self.nowMs
                })
                if (applied.accepted) {
                  self.staleEpochDraftMutations += 1
                }
              }

              if (self.textarea.value.includes(ghostMarker)) {
                self.staleEpochDraftMutations += 1
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "utteranceCap60s":
        return this.sched.run(
          labelTask(
            "voice:cap60s",
            Effect.tryPromise(async () => {
              self.ensureIdleBeforeFreshGesture()
              const beforeVal = self.textarea.value
              const selStart = self.textarea.selectionStart ?? beforeVal.length
              const selEnd = self.textarea.selectionEnd ?? selStart

              setBrowserVoiceFixtureForTests({
                rawText: "kebab case tear runner",
                durationMs: VOICE_MAX_UTTERANCE_MS + 4_500,
                peakRmsQ15: 2_400,
                noiseFloorQ15: 180
              })
              const started = self.controller.beginTap({
                nowMs: self.nowMs,
                textarea: self.textarea
              })
              await handleBrowserVoiceRpc(
                "voice.dictationStart",
                { epoch: started.epoch, gesture: "tap", voiceStyle: "code" },
                () => undefined
              )
              if (self.controller.getSnapshot(self.nowMs).epoch !== started.epoch) {
                setBrowserVoiceFixtureForTests(undefined)
                return self.replyFor(action.op)
              }
              self.controller.confirmDictationStarted({
                epoch: started.epoch,
                dictationMode: "tap"
              })
              self.nowMs += VOICE_MAX_UTTERANCE_MS
              const fin = self.controller.requestFinish(self.nowMs)
              const rpcFinish = await handleBrowserVoiceRpc(
                "voice.dictationFinish",
                { epoch: fin?.epoch ?? started.epoch, heldMs: VOICE_MAX_UTTERANCE_MS, voiceStyle: "code" },
                () => undefined
              )
              setBrowserVoiceFixtureForTests(undefined)

              if (
                rpcFinish.dictation?.cancelled ||
                self.controller.getSnapshot(self.nowMs).epoch !== started.epoch
              ) {
                return self.replyFor(action.op)
              }

              const applied = self.controller.applyDictationResult({
                result: rpcFinish.dictation,
                textarea: self.textarea,
                nowMs: self.nowMs
              })
              const snap = self.controller.getSnapshot(self.nowMs)
              if (
                !rpcFinish.dictation?.cappedAt60s ||
                rpcFinish.dictation.durationMs !== VOICE_MAX_UTTERANCE_MS ||
                !applied.cappedAt60s ||
                snap.transientPill?.text !== "Stopped at 1m"
              ) {
                self.cap60sViolations += 1
              }
              self.preDictationSnapshot = {
                value: beforeVal,
                selectionStart: selStart,
                selectionEnd: selEnd
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "silentUtteranceGate":
        return this.sched.run(
          labelTask(
            `voice:silence:${action.deltaBelowGate}`,
            Effect.tryPromise(async () => {
              self.ensureIdleBeforeFreshGesture()
              const beforeVal = self.textarea.value
              const beforeStart = self.textarea.selectionStart ?? 0
              const beforeEnd = self.textarea.selectionEnd ?? 0
              const noiseFloor = 220
              const peakBelowGate =
                noiseFloor + VOICE_LEVEL_GATE_MARGIN_Q15 - action.deltaBelowGate
              const silentSentinel = `__SILENT_NOISE_${self.nowMs}__`

              if (isVoiceLevelGateAdmitted(peakBelowGate, noiseFloor)) {
                self.silentInsertionViolations += 1
              }

              setBrowserVoiceFixtureForTests({
                rawText: silentSentinel,
                durationMs: 900,
                noiseFloorQ15: noiseFloor,
                peakRmsQ15: peakBelowGate
              })
              const started = self.controller.beginPress({
                clientX: 240,
                nowMs: self.nowMs,
                textarea: self.textarea
              })
              await handleBrowserVoiceRpc(
                "voice.dictationStart",
                { epoch: started.epoch, gesture: "press", voiceStyle: "code" },
                () => undefined
              )
              if (self.controller.getSnapshot(self.nowMs).epoch !== started.epoch) {
                setBrowserVoiceFixtureForTests(undefined)
                return self.replyFor(action.op)
              }
              self.controller.confirmDictationStarted({
                epoch: started.epoch,
                dictationMode: "hold"
              })
              self.nowMs += 900
              self.controller.endPress({ nowMs: self.nowMs })
              const rpcRes = await handleBrowserVoiceRpc(
                "voice.dictationFinish",
                {
                  epoch: started.epoch,
                  heldMs: 900,
                  voiceStyle: "code",
                  noiseFloorRms: noiseFloor
                },
                () => undefined
              )
              setBrowserVoiceFixtureForTests(undefined)

              if (
                rpcRes.dictation?.cancelled ||
                self.controller.getSnapshot(self.nowMs).epoch !== started.epoch
              ) {
                if (self.textarea.value.includes(silentSentinel)) {
                  self.silentInsertionViolations += 1
                }
                return self.replyFor(action.op)
              }

              const applied = self.controller.applyDictationResult({
                result: rpcRes.dictation,
                textarea: self.textarea,
                nowMs: self.nowMs
              })
              const snap = self.controller.getSnapshot(self.nowMs)

              if (
                !rpcRes.dictation?.silentSkipped ||
                !applied.silentSkipped ||
                self.textarea.value !== beforeVal ||
                (self.textarea.selectionStart ?? 0) !== beforeStart ||
                (self.textarea.selectionEnd ?? 0) !== beforeEnd ||
                snap.transientPill?.text !== "No speech heard"
              ) {
                self.silentInsertionViolations += 1
              }
              return self.replyFor(action.op)
            })
          )
        )

      case "undoLastDictation":
        return this.sched.run(
          labelTask(
            "voice:undo",
            Effect.sync(() => {
              const snap = self.controller.getSnapshot(self.nowMs)
              if (!snap.canUndo || !self.preDictationSnapshot) {
                return self.replyFor(action.op)
              }
              const expected = self.preDictationSnapshot
              const restored = self.controller.undoLastInsertion(self.textarea, self.nowMs)
              if (
                !restored ||
                self.textarea.value !== expected.value ||
                (self.textarea.selectionStart ?? -1) !== expected.selectionStart ||
                (self.textarea.selectionEnd ?? -1) !== expected.selectionEnd ||
                self.controller.getSnapshot(self.nowMs).canUndo
              ) {
                self.undoRestorationMismatches += 1
              }
              self.preDictationSnapshot = undefined
              return self.replyFor(action.op)
            })
          )
        )

      case "advanceClock":
        return this.sched.run(
          labelTask(
            `voice:clock:${action.deltaMs}`,
            Effect.sync(() => {
              self.nowMs += action.deltaMs
              self.controller.tickTimers(self.nowMs)
              const snap = self.controller.getSnapshot(self.nowMs)
              if (action.deltaMs > VOICE_STATUS_PILL_TTL_MS && snap.transientPill !== undefined) {
                self.pillExpiryViolations += 1
              }
              if (action.deltaMs > VOICE_UNDO_TTL_MS && snap.canUndo) {
                self.pillExpiryViolations += 1
              }
              return self.replyFor(action.op)
            })
          )
        )
    }
  }
}

const voiceHost = host<
  VoiceDictationTearHarness,
  VoiceDictationAction,
  VoiceDictationReply,
  VoiceDictationSnapshot
>({
  open: (ctx) => new VoiceDictationTearHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<
  VoiceDictationAction,
  VoiceModelState,
  { voice: typeof voiceHost }
>({
  id: "psionic-mobile-voice-dictation-lifecycle",
  description:
    "Zeratul voice dictation 300ms hold/tap disambiguation, setRangeText cursor preservation, monotonic epoch mid-decode cancel fence, 60s cap, Q15 silence gate, and 1-tap Undo",
  bug: BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { voice: voiceHost },

  state: () => ({ step: 0 }),

  choices(): Choice<VoiceDictationAction>[] {
    return [
      choice({ op: "seedEditorRange", preset: "empty" }, 2),
      choice({ op: "seedEditorRange", preset: "mid_sentence" }, 3),
      choice({ op: "seedEditorRange", preset: "selected_span" }, 2),
      choice({ op: "pressAndQuickRelease", heldMs: 180 }, 4),
      choice({ op: "pressAndQuickRelease", heldMs: 299 }, 2),
      choice(
        { op: "pressHoldAndRelease", heldMs: 300, phrase: "slash plan" },
        4
      ),
      choice(
        {
          op: "pressHoldAndRelease",
          heldMs: 480,
          phrase: "inspect snake case user id"
        },
        4
      ),
      choice(
        {
          op: "pressHoldAndRelease",
          heldMs: 1200,
          phrase: "run vitest dash dash fixed"
        },
        3
      ),
      choice({ op: "tapDoneInTapMode" }, 3),
      choice({ op: "cancelDuringListening" }, 3),
      choice({ op: "midDecodeCancelRace" }, 6),
      choice({ op: "utteranceCap60s" }, 3),
      choice({ op: "silentUtteranceGate", deltaBelowGate: 1 }, 3),
      choice({ op: "silentUtteranceGate", deltaBelowGate: 80 }, 2),
      choice({ op: "undoLastDictation" }, 4),
      choice({ op: "advanceClock", deltaMs: 1_600 }, 2),
      choice({ op: "advanceClock", deltaMs: 8_500 }, 2)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.voice.send(action)
  },

  check(w) {
    const snap = w.snapshots.voice
    expect(
      snap.prematureTapFinishCount,
      "sub-300ms-press-latches-hands-free-tap-mode"
    ).toEqual(0)
    expect(
      snap.rangePreservationViolations,
      "setRangeText-preserves-surrounding-prefix-and-suffix"
    ).toEqual(0)
    expect(
      snap.staleEpochDraftMutations,
      "zero-stale-epoch-draft-mutations"
    ).toEqual(0)
    expect(
      snap.cap60sViolations,
      "60s-utterance-cap-sets-cappedAt60s-and-pill"
    ).toEqual(0)
    expect(
      snap.silentInsertionViolations,
      "q15-level-gate-skips-silent-utterance-without-draft-mutation"
    ).toEqual(0)
    expect(
      snap.undoRestorationMismatches,
      "undo-restores-exact-pre-dictation-draft-and-selection"
    ).toEqual(0)
    expect(
      snap.pillExpiryViolations,
      "transient-pills-and-undo-expire-on-schedule"
    ).toEqual(0)
  }
})
