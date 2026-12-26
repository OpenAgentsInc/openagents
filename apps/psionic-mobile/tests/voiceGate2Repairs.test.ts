import { describe, expect, it } from "vitest"
import {
  getZeratulDictationLearner,
  getZeratulRemoteAsrRouter,
  getZeratulVoiceCallController
} from "../src/App.ts"
import {
  admitRealtimeVoiceGatewayUrl,
  admitRemoteAsrUrl,
  recommendModelChoiceDowngrade110m,
  VoiceDictationController,
  VoiceRemoteAsrRouter,
  ZeratulVoiceCallController
} from "../src/voiceDictationController.ts"

describe("Gate 2 mobile voice security, ModelChoice & runtime wiring regressions", () => {
  it("rejects pairedHostOrigin fragment/query/path injection and forbidden third-party cloud domains", () => {
    const attacks = [
      "https://api.openai.com/v1/audio/transcriptions#",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent#",
      "https://api.deepgram.com/v1/listen?x=",
      "https://api.elevenlabs.io/v1/speech-to-text/",
      "https://api.openai.com",
      "https://API.OPENAI.COM:443",
      "https://generativelanguage.googleapis.com",
      "https://googleapis.com",
      "https://api.deepgram.com",
      "https://api.elevenlabs.io",
      "https://api.anthropic.com",
      "https://vertexai.google.com"
    ]
    for (const origin of attacks) {
      expect(admitRemoteAsrUrl(true, `${origin}/api/voice/transcribe`, origin)).toBe(false)
      const router = new VoiceRemoteAsrRouter()
      router.configure({
        useForDictation: true,
        routeKind: "paired_host",
        pairedHostOrigin: origin
      })
      const res = router.transcribeUtterance({
        epoch: 1,
        remoteTranscript: "exfiltrated",
        onDeviceTranscript: "local-safe"
      })
      expect(res.ok).toBe(false)
      expect(res.text).toBe("")
    }

    const wsAttacks = [
      "wss://generativelanguage.googleapis.com",
      "wss://api.openai.com",
      "wss://api.deepgram.com",
      "wss://api.elevenlabs.io",
      "wss://api.anthropic.com",
      "wss://vertexai.google.com",
      "wss://mac.tailnet.ts.net#",
      "wss://mac.tailnet.ts.net?x="
    ]
    for (const wsOrigin of wsAttacks) {
      expect(admitRealtimeVoiceGatewayUrl(`${wsOrigin}/api/voice/realtime`, wsOrigin)).toBe(false)
      const callCtrl = new ZeratulVoiceCallController()
      callCtrl.configureEnvironment({ pairedHostOrigin: wsOrigin })
      const started = callCtrl.startCall({
        workbenchMode: "zeratul",
        trigger: "menu_voice_call",
        nowMs: 1_000
      })
      expect(started.ok).toBe(false)
    }

    expect(
      admitRemoteAsrUrl(
        true,
        "https://mac.tailnet.ts.net:8788/api/voice/transcribe",
        "https://mac.tailnet.ts.net:8788"
      )
    ).toBe(true)
    expect(
      admitRealtimeVoiceGatewayUrl(
        "wss://mac.tailnet.ts.net:8788/api/voice/realtime",
        "wss://mac.tailnet.ts.net:8788"
      )
    ).toBe(true)
  })

  it("recommends 110m-q8 downgrade across slow 0.6b-v3, Whisper, and on-device system speech", () => {
    const slow5 = [520, 610, 500, 580, 490]
    expect(recommendModelChoiceDowngrade110m("psionic-parakeet-tdt-0.6b-v3-q8", slow5)).toBe(true)
    expect(recommendModelChoiceDowngrade110m("psionic-whisper-small-q5_1", slow5)).toBe(true)
    expect(recommendModelChoiceDowngrade110m("psionic-whisper-tiny-q5_1", slow5)).toBe(true)
    expect(recommendModelChoiceDowngrade110m("apple-speech-ondevice", slow5)).toBe(true)
    expect(recommendModelChoiceDowngrade110m("android-speech-ondevice", slow5)).toBe(true)
    expect(recommendModelChoiceDowngrade110m("psionic-parakeet-tdt-110m-q8", slow5)).toBe(false)
  })

  it("wires learner 2-strike submit diffing, rewrite-this split, remote recovery, and App exports", () => {
    expect(getZeratulDictationLearner()).toBeDefined()
    expect(getZeratulRemoteAsrRouter()).toBeDefined()
    expect(getZeratulVoiceCallController()).toBeDefined()

    let clock = 10_000
    const ctrl = new VoiceDictationController({ now: () => clock })
    ctrl.beginPress({ fallbackDraft: "", nowMs: clock })
    const r1 = ctrl.applyDictationResult({
      result: {
        epoch: 1,
        rawText: "run coax mutate on pq8",
        cleanedText: "run coax mutate on pq8",
        text: "run coax mutate on pq8",
        style: "code",
        durationMs: 1200,
        decodeMs: 40,
        modelId: "psionic-parakeet-tdt-110m-q8",
        backend: "metal"
      },
      fallbackDraft: "",
      nowMs: (clock += 500)
    })
    expect(r1.accepted).toBe(true)
    const s1 = ctrl.observeSubmittedComposerDraft("run coax mutate on FeZealotQ8", [], (clock += 2_000))
    expect(s1.promotedCount).toBe(0)

    ctrl.beginPress({ fallbackDraft: "", nowMs: (clock += 1_000) })
    ctrl.applyDictationResult({
      result: {
        epoch: 2,
        rawText: "check pq8 latency",
        cleanedText: "check pq8 latency",
        text: "check pq8 latency",
        style: "code",
        durationMs: 1200,
        decodeMs: 40,
        modelId: "psionic-parakeet-tdt-110m-q8",
        backend: "metal"
      },
      fallbackDraft: "",
      nowMs: (clock += 500)
    })
    const s2 = ctrl.observeSubmittedComposerDraft("check FeZealotQ8 latency", [], (clock += 2_000))
    expect(s2.promotedCount).toBe(1)
    expect(s2.vocabularyTsv).toContain("FeZealotQ8\t")

    ctrl.beginPress({ fallbackDraft: "", nowMs: (clock += 1_000) })
    const rw = ctrl.applyDictationResult({
      result: {
        epoch: 3,
        rawText: "We fixed the mobile origin bypass rewrite this as a release note",
        cleanedText: "We fixed the mobile origin bypass rewrite this as a release note",
        text: "We fixed the mobile origin bypass rewrite this as a release note",
        style: "code",
        durationMs: 1500,
        decodeMs: 45,
        modelId: "psionic-parakeet-tdt-110m-q8",
        backend: "metal"
      },
      fallbackDraft: "",
      nowMs: (clock += 500)
    })
    expect(rw.insertedText).toContain("Rewrite the following text (as a release note):")
  })
})
