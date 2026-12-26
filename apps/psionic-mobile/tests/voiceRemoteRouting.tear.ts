/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for Wave V3 (`#15075`) `voice.remote` Opt-In ASR Routing,
 * Cloud/Paired Origin Allowlist (`0` OpenAI/Google/Deepgram/ElevenLabs), `10 s` Connect /
 * `15 s` Stall Deadlines + 1-Tap `"Transcribe on device"` Recovery, `<|q:redact|>` Scrub,
 * 2-Strike (`<= 60 s`) Local `vocabulary.tsv` Correction Learner (`0` Sensitive Fields),
 * `"rewrite this"` Inline Command Split, and `oa.zealot.dictation-clean.v1.zct1` Pin.
 *
 * Harness-only planted bug (`--plant-bug`): `silentlyFallbackOnRemoteFailureWithoutConsent`
 * (strictly inside this test harness, never in shipped production code) silently masks a
 * remote timeout by substituting local text without surfacing the explicit error banner
 * and 1-tap `"Transcribe on device"` user confirmation.
 */
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  admitRemoteAsrUrl,
  DICTATION_CLEAN_ZCT1_SPEC,
  OPENAGENTS_CLOUD_ASR_URL,
  OPENAGENTS_STAGING_ASR_URL,
  splitVoiceRewriteThis,
  VOICE_LEARNER_WINDOW_MS,
  VOICE_REMOTE_CONNECT_TIMEOUT_MS,
  VOICE_REMOTE_STALL_TIMEOUT_MS,
  VoiceCorrectionLearner,
  VoiceRemoteAsrRouter
} from "../src/voiceRemoteAndLearner.ts"

const BUG_ID = "silentlyFallbackOnRemoteFailureWithoutConsent"

export type VoiceRemoteRoutingAction =
  | { readonly op: "verifyDefaultOptOut" }
  | {
      readonly op: "configureRoute"
      readonly useForDictation: boolean
      readonly routeKind: "on_device" | "paired_host" | "openagents_cloud"
      readonly redactBeforeSend: boolean
    }
  | { readonly op: "verifyOriginAllowlist" }
  | {
      readonly op: "remoteTranscribeScenario"
      readonly scenario: "ok_cloud" | "ok_paired" | "connect_timeout" | "stall_timeout" | "http_503"
    }
  | { readonly op: "oneTapRecoverOnDevice" }
  | { readonly op: "verifyRedactScrub" }
  | {
      readonly op: "learnerTwoStrikeAndSensitive"
      readonly withinWindow: boolean
      readonly sensitive: boolean
    }
  | { readonly op: "eraseLearnedVocab" }
  | { readonly op: "verifyRewriteThisAndCartridgePin" }

export interface VoiceRemoteRoutingReply {
  readonly op: VoiceRemoteRoutingAction["op"]
  readonly status: string
  readonly canRecoverOnDevice: boolean
  readonly promotedCount: number
}

export interface VoiceRemoteRoutingSnapshot {
  readonly defaultOptOutViolations: number
  readonly originAllowlistViolations: number
  readonly noSilentFallbackViolations: number
  readonly recoveryViolations: number
  readonly redactScrubViolations: number
  readonly learnerViolations: number
  readonly rewriteAndZctPinViolations: number
}

interface TearModelState {
  step: number
}

class VoiceRemoteRoutingHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly router = new VoiceRemoteAsrRouter()
  private readonly learner = new VoiceCorrectionLearner({ enabled: true })
  private nextEpoch = 1
  private checkedInitialDefault = false

  private defaultOptOutViolations = 0
  private originAllowlistViolations = 0
  private noSilentFallbackViolations = 0
  private recoveryViolations = 0
  private redactScrubViolations = 0
  private learnerViolations = 0
  private rewriteAndZctPinViolations = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4
    })
    this.plantBug = plantBug
  }

  init(): VoiceRemoteRoutingHarness {
    const snap = this.router.snapshot()
    if (snap.useForDictation !== false || snap.routeKind !== "on_device") {
      this.defaultOptOutViolations += 1
    }
    this.checkedInitialDefault = true
    return this
  }

  private reply(op: VoiceRemoteRoutingAction["op"]): VoiceRemoteRoutingReply {
    const snap = this.router.snapshot()
    return {
      op,
      status: snap.status,
      canRecoverOnDevice: snap.canRecoverOnDevice,
      promotedCount: this.learner.promotedCount()
    }
  }

  observe(): VoiceRemoteRoutingSnapshot {
    return {
      defaultOptOutViolations: this.defaultOptOutViolations,
      originAllowlistViolations: this.originAllowlistViolations,
      noSilentFallbackViolations: this.noSilentFallbackViolations,
      recoveryViolations: this.recoveryViolations,
      redactScrubViolations: this.redactScrubViolations,
      learnerViolations: this.learnerViolations,
      rewriteAndZctPinViolations: this.rewriteAndZctPinViolations
    }
  }

  act(action: VoiceRemoteRoutingAction): Promise<VoiceRemoteRoutingReply> {
    const self = this
    const runTask = (
      label: string,
      eff: Effect.Effect<VoiceRemoteRoutingReply>
    ): Promise<VoiceRemoteRoutingReply> => this.sched.run(labelTask(label, eff))

    switch (action.op) {
      case "verifyDefaultOptOut":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              if (!self.checkedInitialDefault) {
                self.defaultOptOutViolations += 1
              }
              const fresh = new VoiceRemoteAsrRouter()
              const res = fresh.transcribeUtterance({
                epoch: 1,
                onDeviceTranscript: "local parakeet transcript"
              })
              if (!res.ok || res.source !== "on_device" || res.text !== "local parakeet transcript") {
                self.defaultOptOutViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "configureRoute":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              self.router.configure({
                useForDictation: action.useForDictation,
                routeKind: action.routeKind,
                redactBeforeSend: action.redactBeforeSend,
                pairedHostOrigin: "https://macbook.tailnet.ts.net:8788"
              })
              return self.reply(action.op)
            })
          )
        )

      case "verifyOriginAllowlist":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              const paired = "https://macbook.tailnet.ts.net:8788"
              const okCloud = admitRemoteAsrUrl(true, OPENAGENTS_CLOUD_ASR_URL, paired)
              const okStaging = admitRemoteAsrUrl(true, OPENAGENTS_STAGING_ASR_URL, paired)
              const okPaired = admitRemoteAsrUrl(true, `${paired}/api/voice/transcribe`, paired)
              const optOutBlocked = admitRemoteAsrUrl(false, OPENAGENTS_CLOUD_ASR_URL, paired)
              const badOpenAi = admitRemoteAsrUrl(true, "https://api.openai.com/v1/audio/transcriptions", paired)
              const badGoogle = admitRemoteAsrUrl(true, "https://speech.googleapis.com/v1/speech:recognize", paired)
              const badDeepgram = admitRemoteAsrUrl(true, "https://api.deepgram.com/v1/listen", paired)
              const badEleven = admitRemoteAsrUrl(true, "https://api.elevenlabs.io/v1/speech-to-text", paired)
              const badSpoofPaired = admitRemoteAsrUrl(
                true,
                "https://evil.example.com/api/voice/transcribe",
                paired
              )
              const badHashInject = admitRemoteAsrUrl(
                true,
                "https://api.openai.com/v1/audio/transcriptions#/api/voice/transcribe",
                "https://api.openai.com/v1/audio/transcriptions#"
              )
              const badQueryInject = admitRemoteAsrUrl(
                true,
                "https://macbook.tailnet.ts.net?x=/api/voice/transcribe",
                "https://macbook.tailnet.ts.net?x="
              )
              const badForbiddenPaired =
                admitRemoteAsrUrl(
                  true,
                  "https://generativelanguage.googleapis.com/api/voice/transcribe",
                  "https://generativelanguage.googleapis.com"
                ) ||
                admitRemoteAsrUrl(
                  true,
                  "https://api.anthropic.com/api/voice/transcribe",
                  "https://api.anthropic.com"
                ) ||
                admitRemoteAsrUrl(
                  true,
                  "https://vertexai.google.com/api/voice/transcribe",
                  "https://vertexai.google.com"
                )
              if (
                !okCloud ||
                !okStaging ||
                !okPaired ||
                optOutBlocked ||
                badOpenAi ||
                badGoogle ||
                badDeepgram ||
                badEleven ||
                badSpoofPaired ||
                badHashInject ||
                badQueryInject ||
                badForbiddenPaired
              ) {
                self.originAllowlistViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "remoteTranscribeScenario":
        return runTask(
          `remote:${action.op}:${action.scenario}`,
          Effect.gen(function* () {
            const ep = self.nextEpoch++
            self.router.configure({
              useForDictation: true,
              routeKind: action.scenario === "ok_paired" ? "paired_host" : "openagents_cloud",
              pairedHostOrigin: "https://macbook.tailnet.ts.net:8788"
            })
            yield* Effect.yieldNow
            const cfgAtCall = self.router.snapshot()
            const remoteIntended =
              cfgAtCall.useForDictation && cfgAtCall.routeKind !== "on_device"
            const connectMs =
              action.scenario === "connect_timeout" ? VOICE_REMOTE_CONNECT_TIMEOUT_MS + 250 : 40
            const stallMs =
              action.scenario === "stall_timeout" ? VOICE_REMOTE_STALL_TIMEOUT_MS + 300 : 60
            const httpCode = action.scenario === "http_503" ? 503 : 200

            let res = self.router.transcribeUtterance({
              epoch: ep,
              simulatedConnectMs: connectMs,
              simulatedStreamStallMs: stallMs,
              simulatedHttpStatus: httpCode,
              remoteTranscript: "remote whisper v3 turbo result",
              onDeviceTranscript: "preserved local pcm fallback"
            })

            if (!remoteIntended) {
              // Concurrent fiber opted out before transcribeUtterance: must stay strictly local!
              if (!res.ok || res.source !== "on_device") {
                self.defaultOptOutViolations += 1
              }
              return self.reply(action.op)
            }

            const shouldFail =
              action.scenario === "connect_timeout" ||
              action.scenario === "stall_timeout" ||
              action.scenario === "http_503"

            if (shouldFail && self.plantBug) {
              // Harness-only planted bug: silently mask remote failure with on-device fallback
              res = {
                ok: true,
                source: "on_device",
                text: "preserved local pcm fallback"
              }
            }

            const snap = self.router.snapshot()
            if (shouldFail) {
              if (res.ok || !snap.errorBanner || !snap.canRecoverOnDevice || snap.pendingAudioEpoch !== ep) {
                self.noSilentFallbackViolations += 1
              }
            } else {
              if (!res.ok || res.source !== "remote" || snap.errorBanner !== undefined) {
                self.noSilentFallbackViolations += 1
              }
            }
            return self.reply(action.op)
          })
        )

      case "oneTapRecoverOnDevice":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              const before = self.router.snapshot()
              const rec = self.router.recoverTranscribeOnDevice()
              const after = self.router.snapshot()
              if (before.canRecoverOnDevice) {
                if (
                  !rec.ok ||
                  rec.text !== "preserved local pcm fallback" ||
                  after.canRecoverOnDevice ||
                  after.errorBanner !== undefined ||
                  after.lastSource !== "on_device"
                ) {
                  self.recoveryViolations += 1
                }
              } else if (rec.ok) {
                self.recoveryViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "verifyRedactScrub":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              self.router.configure({
                useForDictation: true,
                routeKind: "openagents_cloud",
                redactBeforeSend: true
              })
              const res = self.router.transcribeUtterance({
                epoch: self.nextEpoch++,
                remoteTranscript:
                  "rotate key AKIA1234567890ABCDEF for dev@openagents.com and sk-abcdefghijklmnopqrstuvwxyz1234",
                onDeviceTranscript: "local"
              })
              if (
                !res.ok ||
                res.text.includes("AKIA1234567890ABCDEF") ||
                res.text.includes("dev@openagents.com") ||
                res.text.includes("sk-abcdefghijklmnopqrstuvwxyz1234") ||
                !res.text.includes("[REDACTED:SECRET]") ||
                !res.text.includes("[REDACTED:PII]")
              ) {
                self.redactScrubViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "learnerTwoStrikeAndSensitive":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              const isolated = new VoiceCorrectionLearner({ enabled: true })
              const t0 = 100_000
              const dt = action.withinWindow ? 12_000 : VOICE_LEARNER_WINDOW_MS + 5_000
              isolated.noteDictationInserted({
                text: "inspect zera tool pipeline",
                nowMs: t0,
                isSensitiveField: action.sensitive
              })
              const s1 = isolated.observeUserCorrection({
                spokenToken: "zera tool",
                correctedToken: "Zeratul",
                nowMs: t0 + dt,
                isSensitiveField: action.sensitive
              })
              const s2 = isolated.observeUserCorrection({
                spokenToken: "zera tool",
                correctedToken: "Zeratul",
                nowMs: t0 + dt + 500,
                isSensitiveField: action.sensitive
              })
              if (s1.promoted) {
                // Single strike must NEVER promote
                self.learnerViolations += 1
              }
              if (action.withinWindow && !action.sensitive) {
                const tsv = isolated.exportVocabularyTsv(["MobileBridgeHost"])
                if (!s2.promoted || s2.strikeCount < 2 || !tsv.includes("Zeratul\tzera tool")) {
                  self.learnerViolations += 1
                }
                // Mirror into persistent harness learner
                self.learner.noteDictationInserted({ text: "zera tool", nowMs: t0 })
                self.learner.observeUserCorrection({
                  spokenToken: "zera tool",
                  correctedToken: "Zeratul",
                  nowMs: t0 + 1_000
                })
                self.learner.observeUserCorrection({
                  spokenToken: "zera tool",
                  correctedToken: "Zeratul",
                  nowMs: t0 + 2_000
                })
              } else {
                if (s2.promoted || isolated.promotedCount() !== 0) {
                  self.learnerViolations += 1
                }
              }
              return self.reply(action.op)
            })
          )
        )

      case "eraseLearnedVocab":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              self.learner.eraseAll()
              if (self.learner.promotedCount() !== 0 || self.learner.exportVocabularyTsv() !== "") {
                self.learnerViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )

      case "verifyRewriteThisAndCartridgePin":
        return runTask(
          `remote:${action.op}`,
          Effect.suspend(() =>
            Effect.sync(() => {
              const splitOk = splitVoiceRewriteThis(
                "Hey team shipping the patch tomorrow rewrite this as a concise release note"
              )
              const noFalseTrigger = splitVoiceRewriteThis("rewrite this")
              const literalMention = splitVoiceRewriteThis(
                "Explain how rewrite this works rewrite this in one bullet"
              )
              if (
                !splitOk.matched ||
                splitOk.text !== "Hey team shipping the patch tomorrow" ||
                splitOk.instruction !== "as a concise release note" ||
                noFalseTrigger.matched ||
                !literalMention.matched ||
                literalMention.text !== "Explain how rewrite this works" ||
                literalMention.instruction !== "in one bullet" ||
                DICTATION_CLEAN_ZCT1_SPEC.id !== "oa.zealot.dictation-clean.v1" ||
                DICTATION_CLEAN_ZCT1_SPEC.expectedBytes !== 1_766_560 ||
                DICTATION_CLEAN_ZCT1_SPEC.expectedBytes > 2_000_000 ||
                DICTATION_CLEAN_ZCT1_SPEC.expectedSha256.length !== 64 ||
                DICTATION_CLEAN_ZCT1_SPEC.minSpanProb !== 0.5
              ) {
                self.rewriteAndZctPinViolations += 1
              }
              return self.reply(action.op)
            })
          )
        )
    }
  }
}

const remoteRoutingHost = host<
  VoiceRemoteRoutingHarness,
  VoiceRemoteRoutingAction,
  VoiceRemoteRoutingReply,
  VoiceRemoteRoutingSnapshot
>({
  open: (ctx) => new VoiceRemoteRoutingHarness(ctx.seed, ctx.bug === BUG_ID).init(),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched
})

export default test<
  VoiceRemoteRoutingAction,
  TearModelState,
  { remote: typeof remoteRoutingHost }
>({
  id: "psionic-mobile-voice-remote-routing",
  description:
    "Wave V3 opt-in voice.remote routing, cloud/paired allowlist, 10s/15s timeouts + 1-tap on-device recovery, <|q:redact|> scrub, 2-strike learner, and rewrite-this split",
  bug: BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { remote: remoteRoutingHost },

  state: () => ({ step: 0 }),

  choices(): Choice<VoiceRemoteRoutingAction>[] {
    return [
      choice({ op: "verifyDefaultOptOut" }, 3),
      choice(
        {
          op: "configureRoute",
          useForDictation: true,
          routeKind: "openagents_cloud",
          redactBeforeSend: false
        },
        3
      ),
      choice(
        {
          op: "configureRoute",
          useForDictation: false,
          routeKind: "on_device",
          redactBeforeSend: false
        },
        2
      ),
      choice({ op: "verifyOriginAllowlist" }, 4),
      choice({ op: "remoteTranscribeScenario", scenario: "ok_cloud" }, 3),
      choice({ op: "remoteTranscribeScenario", scenario: "ok_paired" }, 3),
      choice({ op: "remoteTranscribeScenario", scenario: "connect_timeout" }, 5),
      choice({ op: "remoteTranscribeScenario", scenario: "stall_timeout" }, 5),
      choice({ op: "remoteTranscribeScenario", scenario: "http_503" }, 3),
      choice({ op: "oneTapRecoverOnDevice" }, 5),
      choice({ op: "verifyRedactScrub" }, 3),
      choice({ op: "learnerTwoStrikeAndSensitive", withinWindow: true, sensitive: false }, 4),
      choice({ op: "learnerTwoStrikeAndSensitive", withinWindow: false, sensitive: false }, 2),
      choice({ op: "learnerTwoStrikeAndSensitive", withinWindow: true, sensitive: true }, 3),
      choice({ op: "eraseLearnedVocab" }, 2),
      choice({ op: "verifyRewriteThisAndCartridgePin" }, 4)
    ]
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.remote.send(action)
  },

  check(w) {
    const s = w.snapshots.remote
    expect(s.defaultOptOutViolations, "remote-asr-opt-out-by-default").toEqual(0)
    expect(s.originAllowlistViolations, "only-openagents-cloud-or-paired-host-admitted").toEqual(0)
    expect(s.noSilentFallbackViolations, "never-silently-fallback-on-remote-timeout").toEqual(0)
    expect(s.recoveryViolations, "one-tap-transcribe-on-device-recovers-local-audio").toEqual(0)
    expect(s.redactScrubViolations, "redact-scrub-removes-secrets-and-pii").toEqual(0)
    expect(s.learnerViolations, "two-strike-60s-learner-blocks-sensitive-fields").toEqual(0)
    expect(s.rewriteAndZctPinViolations, "rewrite-this-split-and-zct1-pin-valid").toEqual(0)
  }
})
