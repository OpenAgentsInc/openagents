import { afterEach, describe, expect, it } from "vitest"
import {
  type MobileNetworkChangeEvent,
  type MobileSseFrameEvent,
  type MobileVoiceDuplexEvent,
  invokeMobileBridgeRpc,
  isNativeAndroidBridgeAvailable,
  isNativeMobileBridgeAvailable,
  mobileBridge,
  pingCoaxNative,
  readMobileInitSnapshot,
  subscribeIncomingPairUris,
  subscribeMobileNetworkChanges,
  subscribeMobileSseFrames,
  subscribeMobileVoiceEvents
} from "../src/bridge.ts"

interface MockAndroidWindow {
  location: { readonly hash: string; readonly origin: string }
  __PSIONIC_MOBILE_INIT__?: Record<string, unknown>
  __psionicMobileRecv?: (payload: {
    readonly id: string
    readonly ok: boolean
    readonly result?: unknown
    readonly error?: string
  }) => void
  __psionicMobileSseFrame?: (payload: MobileSseFrameEvent) => void
  __psionicMobileNetworkChanged?: (payload: MobileNetworkChangeEvent) => void
  __psionicMobileOpenPairUri?: (payload: { readonly uri?: string }) => void
  __psionicMobileVoiceEvent?: (payload: MobileVoiceDuplexEvent) => void
  psionicMobileAndroid?: {
    readonly postMessage: (rawJson: string) => void
    readonly getInitSnapshotJson?: () => string
  }
}

const originalWindow = (globalThis as { window?: unknown }).window

describe("psionic-mobile Android @JavascriptInterface bridge parity", () => {
  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window")
    } else {
      ;(globalThis as { window?: unknown }).window = originalWindow
    }
  })

  it("detects psionicMobileAndroid, reads init snapshot, and round-trips RPCs + native events", async () => {
    const receivedMessages: Array<{
      readonly id: string
      readonly method: string
      readonly params: Record<string, unknown>
    }> = []

    const mockWindow: MockAndroidWindow = {
      location: { hash: "", origin: "https://appassets.psionic.openagents.com" },
      psionicMobileAndroid: {
        getInitSnapshotJson: () =>
          JSON.stringify({
            schema: "oa.psionic.mobile.v1",
            os: "android",
            appVersion: "0.6.0",
            buildNumber: "2",
            delivery: "embedded",
            initialSeq: 1,
            pendingPairUri: "psioniccode://pair?c=abc123&u=http%3A%2F%2F192.168.1.40%3A49375"
          }),
        postMessage: (rawJson: string) => {
          const parsed = JSON.parse(rawJson) as {
            id: string
            method: string
            params: Record<string, unknown>
          }
          receivedMessages.push(parsed)
          queueMicrotask(() => {
            if (parsed.method === "core.ping") {
              const seq = typeof parsed.params["seq"] === "number" ? parsed.params["seq"] : 0
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: { seq: seq + 1, source: "coax-c11" }
              })
            } else if (parsed.method === "device.haptic") {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: { ok: true }
              })
            } else if (parsed.method === "hosts.list") {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: { hosts: [] }
              })
            } else if (
              parsed.method === "voice.getStatus" ||
              parsed.method === "voice.prepareModel" ||
              parsed.method === "voice.deleteModel" ||
              parsed.method === "voice.setVocabulary"
            ) {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: {
                  ok: true,
                  voiceStatus: {
                    activeModelId: String(parsed.params["modelId"] ?? "psionic-whisper-tiny-q5_1"),
                    preferredBackend: "neon",
                    activeBackend: "whisper-neon-q5_1",
                    micPermission: "authorized",
                    dictationState: "idle",
                    activeEpoch: 4,
                    duplexActive: false,
                    appleSpeechOnDeviceAvailable: false,
                    storagePath: "/data/user/0/com.openagents.psioniccode/files/voice",
                    excludedFromBackup: true,
                    cleanMmapBytes: 32_505_856,
                    dirtyRssBytes: 18_874_368,
                    availHeadroomBytes: 1_610_612_736,
                    vocabularyCount: parsed.method === "voice.setVocabulary" ? 3 : 0,
                    models: []
                  }
                }
              })
            } else if (parsed.method === "voice.dictationStart") {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: {
                  ok: true,
                  epoch: 5,
                  dictationMode: parsed.params["gesture"] === "tap" ? "tap" : "hold"
                }
              })
            } else if (parsed.method === "voice.dictationFinish") {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: {
                  ok: true,
                  epoch: 5,
                  dictation: {
                    epoch: 5,
                    rawText: "slash plan",
                    cleanedText: "/plan",
                    text: "/plan",
                    style: "code",
                    durationMs: 620,
                    decodeMs: 41,
                    modelId: "psionic-whisper-tiny-q5_1",
                    backend: "whisper-neon-q5_1"
                  }
                }
              })
            } else if (parsed.method === "voice.dictationCancel") {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: true,
                result: { ok: true, epoch: 6 }
              })
            } else {
              mockWindow.__psionicMobileRecv?.({
                id: parsed.id,
                ok: false,
                error: `Rejected method ${parsed.method}`
              })
            }
          })
        }
      }
    }

    ;(globalThis as { window?: unknown }).window = mockWindow

    expect(isNativeAndroidBridgeAvailable()).toBe(true)
    expect(isNativeMobileBridgeAvailable()).toBe(true)

    const snap = readMobileInitSnapshot()
    expect(snap).toEqual({
      schema: "oa.psionic.mobile.v1",
      os: "android",
      appVersion: "0.6.0",
      buildNumber: "2",
      delivery: "embedded",
      initialSeq: 1,
      pendingPairUri: "psioniccode://pair?c=abc123&u=http%3A%2F%2F192.168.1.40%3A49375"
    })

    const ping = await pingCoaxNative(snap.initialSeq)
    expect(ping).toEqual({ seq: 2, source: "coax-c11" })
    expect(receivedMessages.map((m) => m.method)).toContain("core.ping")

    const listed = await invokeMobileBridgeRpc("hosts.list")
    expect(listed.hosts).toEqual([])

    await expect(invokeMobileBridgeRpc("pair.scanQr")).rejects.toThrow(
      "Rejected method pair.scanQr"
    )

    const sseFrames: Array<MobileSseFrameEvent> = []
    const netEvents: Array<MobileNetworkChangeEvent> = []
    const pairUris: Array<string> = []
    const unsubSse = subscribeMobileSseFrames((f) => sseFrames.push(f))
    const unsubNet = subscribeMobileNetworkChanges((e) => netEvents.push(e))
    const unsubPair = subscribeIncomingPairUris((u) => pairUris.push(u))

    mockWindow.__psionicMobileSseFrame?.({
      streamId: "sse_1",
      hostId: "host_1",
      kind: "event",
      eventType: "turn_event",
      data: '{"_tag":"Delta","text":"hello"}'
    })
    mockWindow.__psionicMobileNetworkChanged?.({ networkType: "wifi", vpnActive: true })
    mockWindow.__psionicMobileOpenPairUri?.({ uri: "openagents://pair?c=xyz&u=http://10.0.2.2:49375" })

    expect(sseFrames).toHaveLength(1)
    expect(netEvents).toEqual([{ networkType: "wifi", vpnActive: true }])
    expect(pairUris).toEqual(["openagents://pair?c=xyz&u=http://10.0.2.2:49375"])

    const voiceEvents: Array<MobileVoiceDuplexEvent> = []
    const unsubVoice = subscribeMobileVoiceEvents((ev) => voiceEvents.push(ev))

    const voiceStatus = await mobileBridge.getVoiceStatus()
    expect(voiceStatus.activeBackend).toBe("whisper-neon-q5_1")
    const prepared = await mobileBridge.prepareVoiceModel({
      modelId: "psionic-whisper-base-q5_1"
    })
    expect(prepared.activeModelId).toBe("psionic-whisper-base-q5_1")
    const vocab = await mobileBridge.setVoiceVocabulary("Zeratul\t3\nCoax\t3\nDarklit\t3")
    expect(vocab.vocabularyCount).toBe(3)
    const dictStart = await mobileBridge.startVoiceDictation({ gesture: "tap" })
    expect(dictStart.epoch).toBe(5)
    expect(dictStart.dictationMode).toBe("tap")

    mockWindow.__psionicMobileVoiceEvent?.({
      kind: "dictation_partial",
      epoch: 5,
      stable: "/plan",
      barsQ8: [16, 32, 48, 64, 80, 96, 112, 128, 112, 96, 80, 64, 48, 32, 16, 8]
    })
    expect(voiceEvents).toHaveLength(1)
    expect(voiceEvents[0]?.stable).toBe("/plan")

    const dictFinish = await mobileBridge.finishVoiceDictation({
      epoch: 5,
      heldMs: 620,
      voiceStyle: "code"
    })
    expect(dictFinish.dictation?.text).toBe("/plan")

    const dictCancel = await mobileBridge.cancelVoiceDictation(5, "user_cancel")
    expect(dictCancel.epoch).toBe(6)
    await mobileBridge.deleteVoiceModel("psionic-whisper-base-q5_1")

    expect(receivedMessages.map((m) => m.method)).toEqual(
      expect.arrayContaining([
        "voice.getStatus",
        "voice.prepareModel",
        "voice.deleteModel",
        "voice.dictationStart",
        "voice.dictationFinish",
        "voice.dictationCancel",
        "voice.setVocabulary"
      ])
    )

    unsubVoice()
    unsubSse()
    unsubNet()
    unsubPair()
  })
})
