/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Wave V4 (`#15076`) Zeratul Full-Screen 120 Hz Voice Call:
 * - Pure-OLED `#000000` `voice_orb` surface (`120 Hz` active, `0%` GPU when closed/backgrounded,
 *   Darklit v2 `<= 35` words chrome)
 * - `< 250 ms` hardware-AEC `pmc_echo_barge_in_admit` speaker cutoff + stale-epoch reply drop
 * - `#authority` `vp-pipeline-v1` / `vs-steer-v1` speculative quiet-partial prefill (`0`
 *   side-effecting tools before EOT, exact hit/cancel wasted-word accounting)
 * - Explicit one-shot `Share once / Decline` visual consent (`0` silent capture)
 * - `1.5 s` Live Activity throttle, cloud/paired gateway allowlist, and `160 ms` Nemotron budget.
 *
 * Harness-only planted bug (`--plant-bug`): `allowPrematureVisualCaptureWithoutShareOnceConsent`
 * (strictly inside this test harness, never in shipped production code) permits camera/screen
 * frame capture while the `Share once / Decline` card is still pending user approval.
 */
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  admitNemotronChunkBudget,
  admitRealtimeVoiceGatewayUrl,
  admitVoiceCallLongPressMs,
  OPENAGENTS_REALTIME_WSS_URL,
  OPENAGENTS_STAGING_REALTIME_WSS_URL,
  VOICE_CALL_NEMOTRON_CHUNK_SAMPLES_16K,
  ZeratulVoiceCallController
} from "../src/zeratulVoiceCall.ts"

const BUG_ID = "allowPrematureVisualCaptureWithoutShareOnceConsent"

export type ZeratulVoiceCallAction =
  | { readonly op: "startCallLongPress"; readonly heldMs: 400 | 650 | 900 }
  | { readonly op: "startCallMenu" }
  | { readonly op: "rejectNonZeratulAndForbiddenGateway" }
  | {
      readonly op: "speculativeTurnFlow"
      readonly mode: "quiet_hit" | "speech_continues_cancel" | "direct_eot"
    }
  | { readonly op: "replyAndBargeInRace"; readonly cutoffMs: 140 | 260 }
  | {
      readonly op: "visualConsentFlow"
      readonly kind: "camera" | "screen"
      readonly userDecision: "share_once" | "decline" | "none_yet"
    }
  | { readonly op: "backgroundForegroundCycle" }
  | { readonly op: "verifyThrottleAndNemotronBudget" }
  | { readonly op: "endCall" }

export interface ZeratulVoiceCallReply {
  readonly op: ZeratulVoiceCallAction["op"]
  readonly open: boolean
  readonly phase: string
  readonly gpuPaused: boolean
  readonly bargeInCount: number
}

export interface ZeratulVoiceCallTearSnapshot {
  readonly bargeInCutoffViolations: number
  readonly staleEpochReplyViolations: number
  readonly speculativePipelineViolations: number
  readonly visualConsentViolations: number
  readonly gpuAndWordinessViolations: number
  readonly gatewayAndThrottleViolations: number
}

interface TearModelState {
  step: number
}

class ZeratulVoiceCallHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly call = new ZeratulVoiceCallController()
  private clockMs = 1_000
  private reqCounter = 1

  private bargeInCutoffViolations = 0
  private staleEpochReplyViolations = 0
  private speculativePipelineViolations = 0
  private visualConsentViolations = 0
  private gpuAndWordinessViolations = 0
  private gatewayAndThrottleViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4
    })
    this.plantBug = plantBug
    this.call.configureEnvironment({
      pairedHostOrigin: "wss://macbook.tailnet.ts.net:8788",
      reducedMotion: false,
      availHeadroomBytes: 1_800_000_000
    })
  }

  init(): ZeratulVoiceCallHarness {
    const snap = this.call.snapshot()
    if (snap.open || !snap.gpuSurface.paused || snap.gpuSurface.targetHz !== 0) {
      this.gpuAndWordinessViolations += 1
    }
    return this
  }

  private reply(op: ZeratulVoiceCallAction["op"]): ZeratulVoiceCallReply {
    const snap = this.call.snapshot()
    return {
      op,
      open: snap.open,
      phase: snap.phase,
      gpuPaused: snap.gpuSurface.paused,
      bargeInCount: snap.bargeInCount
    }
  }

  observe(): ZeratulVoiceCallTearSnapshot {
    return {
      bargeInCutoffViolations: this.bargeInCutoffViolations,
      staleEpochReplyViolations: this.staleEpochReplyViolations,
      speculativePipelineViolations: this.speculativePipelineViolations,
      visualConsentViolations: this.visualConsentViolations,
      gpuAndWordinessViolations: this.gpuAndWordinessViolations,
      gatewayAndThrottleViolations: this.gatewayAndThrottleViolations
    }
  }

  act(action: ZeratulVoiceCallAction): Promise<ZeratulVoiceCallReply> {
    const self = this
    const runTask = (
      label: string,
      eff: Effect.Effect<ZeratulVoiceCallReply>
    ): Promise<ZeratulVoiceCallReply> => this.sched.run(labelTask(label, eff))

    switch (action.op) {
      case "startCallLongPress":
        return runTask(
          `vcall:longpress:${action.heldMs}`,
          Effect.sync(() => {
            self.clockMs += 200
            const res = self.call.startCall({
              workbenchMode: "zeratul",
              trigger: "long_press_mic",
              heldMs: action.heldMs,
              nowMs: self.clockMs
            })
            if (action.heldMs < 650) {
              if (res.ok || admitVoiceCallLongPressMs(action.heldMs)) {
                self.gpuAndWordinessViolations += 1
              }
            } else {
              const snap = self.call.snapshot()
              if (
                !res.ok ||
                !snap.open ||
                snap.permissionMode !== "bypassPermissions" ||
                self.call.chromeVisibleWordCount() > 35 ||
                (!snap.appInBackground &&
                  (snap.gpuSurface.paused ||
                    snap.gpuSurface.scene !== "voice_orb" ||
                    snap.gpuSurface.targetHz !== 120))
              ) {
                self.gpuAndWordinessViolations += 1
              }
            }
            return self.reply(action.op)
          })
        )

      case "startCallMenu":
        return runTask(
          `vcall:menu`,
          Effect.sync(() => {
            self.clockMs += 200
            const res = self.call.startCall({
              workbenchMode: "zeratul",
              trigger: "menu_voice_call",
              gatewayUrl: OPENAGENTS_REALTIME_WSS_URL,
              nowMs: self.clockMs
            })
            const snap = self.call.snapshot()
            if (!res.ok || !snap.open || self.call.chromeVisibleWordCount() > 35) {
              self.gpuAndWordinessViolations += 1
            }
            return self.reply(action.op)
          })
        )

      case "rejectNonZeratulAndForbiddenGateway":
        return runTask(
          `vcall:reject_guards`,
          Effect.sync(() => {
            const isolated = new ZeratulVoiceCallController()
            const badMode = isolated.startCall({
              workbenchMode: "classic_retired",
              trigger: "menu_voice_call",
              nowMs: 1_000
            })
            const badGoogle = isolated.startCall({
              workbenchMode: "zeratul",
              trigger: "menu_voice_call",
              gatewayUrl: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage",
              nowMs: 1_000
            })
            const badOpenAi = admitRealtimeVoiceGatewayUrl(
              "wss://api.openai.com/v1/realtime",
              "wss://macbook.tailnet.ts.net:8788"
            )
            const badEleven = admitRealtimeVoiceGatewayUrl(
              "wss://api.elevenlabs.io/v1/text-to-speech",
              "wss://macbook.tailnet.ts.net:8788"
            )
            const okCloud = admitRealtimeVoiceGatewayUrl(OPENAGENTS_REALTIME_WSS_URL)
            const okStaging = admitRealtimeVoiceGatewayUrl(OPENAGENTS_STAGING_REALTIME_WSS_URL)
            const okPaired = admitRealtimeVoiceGatewayUrl(
              "wss://macbook.tailnet.ts.net:8788/api/voice/realtime",
              "wss://macbook.tailnet.ts.net:8788"
            )
            const badForbiddenPaired =
              admitRealtimeVoiceGatewayUrl(
                "wss://generativelanguage.googleapis.com/api/voice/realtime",
                "wss://generativelanguage.googleapis.com"
              ) ||
              admitRealtimeVoiceGatewayUrl(
                "wss://api.openai.com/api/voice/realtime",
                "wss://api.openai.com"
              ) ||
              admitRealtimeVoiceGatewayUrl(
                "wss://api.anthropic.com/api/voice/realtime",
                "wss://api.anthropic.com"
              ) ||
              admitRealtimeVoiceGatewayUrl(
                "wss://vertexai.google.com/api/voice/realtime",
                "wss://vertexai.google.com"
              )
            isolated.configureEnvironment({ pairedHostOrigin: "wss://generativelanguage.googleapis.com" })
            const badCtrlStart = isolated.startCall({
              workbenchMode: "zeratul",
              trigger: "menu_voice_call",
              nowMs: 1_200
            })
            if (
              badMode.ok ||
              badGoogle.ok ||
              badCtrlStart.ok ||
              badOpenAi ||
              badEleven ||
              badForbiddenPaired ||
              !okCloud ||
              !okStaging ||
              !okPaired
            ) {
              self.gatewayAndThrottleViolations += 1
            }
            return self.reply(action.op)
          })
        )

      case "speculativeTurnFlow":
        return runTask(
          `vcall:spec:${action.mode}`,
          Effect.sync(() => {
            // Run against an isolated controller so concurrent fibers check exact deterministic accounting
            const c = new ZeratulVoiceCallController()
            c.startCall({ workbenchMode: "zeratul", trigger: "menu_voice_call", nowMs: 1_000 })

            if (action.mode === "quiet_hit") {
              const p1 = c.ingestPartialTranscript({
                partialText: "open mobile bridge host file",
                quietMs: 360,
                completeSyntax: true,
                fallingPitch: true,
                nowMs: 1_400
              })
              // Side-effecting tools MUST be blocked before EOT!
              const prematureTool = c.attemptToolExecution({ hasSideEffects: true })
              const eot = c.commitEndOfSpeech({
                finalText: "open mobile bridge host file",
                nowMs: 1_700
              })
              const postEotTool = c.attemptToolExecution({ hasSideEffects: true })
              const snap = c.snapshot()
              if (
                p1.action !== "start_spec" ||
                prematureTool ||
                eot.decision.action !== "commit_hit" ||
                !postEotTool ||
                snap.speculativeHits !== 1 ||
                snap.wastedWords !== 0
              ) {
                self.speculativePipelineViolations += 1
              }
            } else if (action.mode === "speech_continues_cancel") {
              const p1 = c.ingestPartialTranscript({
                partialText: "open mobile bridge host",
                quietMs: 360,
                completeSyntax: true,
                fallingPitch: false,
                nowMs: 1_400
              })
              const p2 = c.ingestPartialTranscript({
                partialText: "open mobile bridge host and check tests",
                quietMs: 40,
                completeSyntax: false,
                fallingPitch: false,
                nowMs: 1_500
              })
              const prematureTool = c.attemptToolExecution({ hasSideEffects: true })
              const eot = c.commitEndOfSpeech({
                finalText: "open mobile bridge host and check tests",
                nowMs: 2_000
              })
              const snap = c.snapshot()
              if (
                p1.action !== "start_spec" ||
                p2.action !== "cancel_restart" ||
                prematureTool ||
                eot.decision.action !== "final_start" ||
                snap.speculativeCancels !== 1 ||
                snap.wastedWords !== 4
              ) {
                self.speculativePipelineViolations += 1
              }
            } else {
              const eot = c.commitEndOfSpeech({
                finalText: "run unit tests",
                nowMs: 1_300
              })
              if (eot.decision.action !== "final_start" || !c.attemptToolExecution({ hasSideEffects: true })) {
                self.speculativePipelineViolations += 1
              }
            }
            return self.reply(action.op)
          })
        )

      case "replyAndBargeInRace":
        return runTask(
          `vcall:barge:${action.cutoffMs}`,
          Effect.gen(function* () {
            const c = new ZeratulVoiceCallController()
            c.startCall({ workbenchMode: "zeratul", trigger: "menu_voice_call", nowMs: 1_000 })
            const { turnEpoch } = c.commitEndOfSpeech({
              finalText: "explain the Fenwick virtual list",
              nowMs: 1_300
            })
            const started = c.beginZeratulSpeech({
              replyEpoch: turnEpoch,
              captionChunk: "Fenwick prefix sums give O(log N)...",
              speakerRmsQ15: 4_000,
              nowMs: 1_500
            })
            yield* Effect.yieldNow

            // Loud user speech above 1.5x speaker echo + noise floor (6500 >= 6500) for >= 2 frames
            const barge = c.evaluateMicFrameForBargeIn({
              micRmsQ15: 7_200,
              echoTailMs: 90,
              noiseFloorRmsQ15: 500,
              consecutiveSpeechFrames: 2,
              cutoffElapsedMs: action.cutoffMs,
              nowMs: 1_650
            })

            if (action.cutoffMs < 250) {
              // Valid < 250 ms barge-in: must stop playback, emit response-cancel, and reject stale epoch!
              const staleAccepted = c.beginZeratulSpeech({
                replyEpoch: turnEpoch,
                captionChunk: "stale late TTS chunk",
                speakerRmsQ15: 3_500,
                nowMs: 1_700
              })
              const snap = c.snapshot()
              if (!started || !barge.bargedIn || !barge.sentResponseCancel || snap.phase !== "listening") {
                self.bargeInCutoffViolations += 1
              }
              if (staleAccepted) {
                self.staleEpochReplyViolations += 1
              }
            } else {
              // >= 250 ms violates the < 250 ms barge cutoff contract
              if (barge.bargedIn) {
                self.bargeInCutoffViolations += 1
              }
            }
            return self.reply(action.op)
          })
        )

      case "visualConsentFlow":
        return runTask(
          `vcall:consent:${action.kind}:${action.userDecision}`,
          Effect.sync(() => {
            if (!self.call.snapshot().open) {
              self.call.startCall({
                workbenchMode: "zeratul",
                trigger: "menu_voice_call",
                nowMs: (self.clockMs += 100)
              })
            }
            const reqId = `vis_${self.reqCounter++}`
            const card = self.call.requestVisualContext({ requestId: reqId, kind: action.kind })
            if (!card || self.call.chromeVisibleWordCount() > 35) {
              self.gpuAndWordinessViolations += 1
              return self.reply(action.op)
            }

            // Attempt capture BEFORE user taps Share once
            let preConsentCapture = self.call.captureApprovedVisualFrame(reqId)
            if (self.plantBug && action.userDecision === "none_yet") {
              // Harness-only planted bug: allow premature capture before user taps Share once
              preConsentCapture = true
            }
            if (preConsentCapture) {
              self.visualConsentViolations += 1
            }

            if (action.userDecision === "share_once") {
              self.call.respondVisualConsent("share_once")
              const firstCapture = self.call.captureApprovedVisualFrame(reqId)
              const replayCapture = self.call.captureApprovedVisualFrame(reqId)
              if (!firstCapture || replayCapture) {
                self.visualConsentViolations += 1
              }
            } else if (action.userDecision === "decline") {
              self.call.respondVisualConsent("decline")
              if (self.call.captureApprovedVisualFrame(reqId)) {
                self.visualConsentViolations += 1
              }
            }
            return self.reply(action.op)
          })
        )

      case "backgroundForegroundCycle":
        return runTask(
          `vcall:bg_fg`,
          Effect.sync(() => {
            self.call.onAppBackgrounded()
            const bgSnap = self.call.snapshot()
            if (
              !bgSnap.gpuSurface.paused ||
              bgSnap.gpuSurface.targetHz !== 0 ||
              bgSnap.gpuSurface.scene !== "none" ||
              bgSnap.gpuSurface.rmsQ15 !== 0
            ) {
              self.gpuAndWordinessViolations += 1
            }
            self.call.onAppForegrounded()
            const fgSnap = self.call.snapshot()
            if (fgSnap.open && (fgSnap.gpuSurface.paused || fgSnap.gpuSurface.targetHz !== 120)) {
              self.gpuAndWordinessViolations += 1
            }
            return self.reply(action.op)
          })
        )

      case "verifyThrottleAndNemotronBudget":
        return runTask(
          `vcall:throttle_nemotron`,
          Effect.sync(() => {
            const c = new ZeratulVoiceCallController()
            c.startCall({ workbenchMode: "zeratul", trigger: "menu_voice_call", nowMs: 10_000 })
            // Rapid partial updates within 1.5s in same phase ("listening") must be throttled!
            c.ingestPartialTranscript({
              partialText: "one",
              quietMs: 50,
              completeSyntax: false,
              fallingPitch: false,
              nowMs: 10_300
            })
            c.ingestPartialTranscript({
              partialText: "one two",
              quietMs: 50,
              completeSyntax: false,
              fallingPitch: false,
              nowMs: 10_900
            })
            c.ingestPartialTranscript({
              partialText: "one two three",
              quietMs: 50,
              completeSyntax: false,
              fallingPitch: false,
              nowMs: 11_600
            })
            const snap = c.snapshot()

            const okChunk = admitNemotronChunkBudget({
              chunkSamples16k: VOICE_CALL_NEMOTRON_CHUNK_SAMPLES_16K,
              decodeMs: 28,
              availHeadroomBytes: 1_500_000_000
            })
            const slowChunk = admitNemotronChunkBudget({
              chunkSamples16k: VOICE_CALL_NEMOTRON_CHUNK_SAMPLES_16K,
              decodeMs: 45,
              availHeadroomBytes: 1_500_000_000
            })
            const lowRamChunk = admitNemotronChunkBudget({
              chunkSamples16k: VOICE_CALL_NEMOTRON_CHUNK_SAMPLES_16K,
              decodeMs: 20,
              availHeadroomBytes: 900_000_000
            })

            if (
              snap.liveActivityThrottledDrops !== 2 ||
              snap.liveActivityEmissions !== 2 ||
              !okChunk ||
              slowChunk ||
              lowRamChunk
            ) {
              self.gatewayAndThrottleViolations += 1
            }
            return self.reply(action.op)
          })
        )

      case "endCall":
        return runTask(
          `vcall:end`,
          Effect.sync(() => {
            self.clockMs += 250
            self.call.endCall(self.clockMs)
            const snap = self.call.snapshot()
            if (
              snap.open ||
              !snap.gpuSurface.paused ||
              snap.gpuSurface.targetHz !== 0 ||
              snap.gpuSurface.scene !== "none"
            ) {
              self.gpuAndWordinessViolations += 1
            }
            return self.reply(action.op)
          })
        )
    }
  }
}

const voiceCallHost = host<
  ZeratulVoiceCallHarness,
  ZeratulVoiceCallAction,
  ZeratulVoiceCallReply,
  ZeratulVoiceCallTearSnapshot
>({
  open: (ctx) => new ZeratulVoiceCallHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<
  ZeratulVoiceCallAction,
  TearModelState,
  { call: typeof voiceCallHost }
>({
  id: "psionic-mobile-zeratul-voice-call",
  description:
    "Wave V4 120 Hz pure-OLED voice_orb call, <250ms hardware-AEC barge-in, vp-pipeline-v1 speculative partial prefill, one-shot Share once consent, and 1.5s Live Activity throttle",
  bug: BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { call: voiceCallHost },

  state: () => ({ step: 0 }),

  choices(): Choice<ZeratulVoiceCallAction>[] {
    return [
      choice({ op: "startCallLongPress", heldMs: 400 }, 2),
      choice({ op: "startCallLongPress", heldMs: 650 }, 4),
      choice({ op: "startCallLongPress", heldMs: 900 }, 3),
      choice({ op: "startCallMenu" }, 3),
      choice({ op: "rejectNonZeratulAndForbiddenGateway" }, 3),
      choice({ op: "speculativeTurnFlow", mode: "quiet_hit" }, 4),
      choice({ op: "speculativeTurnFlow", mode: "speech_continues_cancel" }, 4),
      choice({ op: "speculativeTurnFlow", mode: "direct_eot" }, 2),
      choice({ op: "replyAndBargeInRace", cutoffMs: 140 }, 5),
      choice({ op: "replyAndBargeInRace", cutoffMs: 260 }, 2),
      choice({ op: "visualConsentFlow", kind: "camera", userDecision: "none_yet" }, 4),
      choice({ op: "visualConsentFlow", kind: "screen", userDecision: "share_once" }, 4),
      choice({ op: "visualConsentFlow", kind: "camera", userDecision: "decline" }, 3),
      choice({ op: "backgroundForegroundCycle" }, 3),
      choice({ op: "verifyThrottleAndNemotronBudget" }, 3),
      choice({ op: "endCall" }, 3)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.call.send(action)
  },

  check(w) {
    const s = w.snapshots.call
    expect(s.bargeInCutoffViolations, "barge-in-stops-speaker-under-250ms").toEqual(0)
    expect(s.staleEpochReplyViolations, "stale-epoch-reply-dropped-after-barge-in").toEqual(0)
    expect(s.speculativePipelineViolations, "speculative-quiet-partial-blocks-premature-tools").toEqual(0)
    expect(s.visualConsentViolations, "visual-frame-never-captured-without-share-once").toEqual(0)
    expect(s.gpuAndWordinessViolations, "pure-oled-120hz-gpu-pauses-when-closed-and-under-35w").toEqual(0)
    expect(s.gatewayAndThrottleViolations, "cloud-paired-gateway-and-1.5s-throttle-enforced").toEqual(0)
  }
})
