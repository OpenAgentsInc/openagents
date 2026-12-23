import { afterEach, describe, expect, it } from "vitest"
import {
  type MobileNetworkChangeEvent,
  type MobileSseFrameEvent,
  invokeMobileBridgeRpc,
  isNativeAndroidBridgeAvailable,
  isNativeMobileBridgeAvailable,
  pingCoaxNative,
  readMobileInitSnapshot,
  subscribeIncomingPairUris,
  subscribeMobileNetworkChanges,
  subscribeMobileSseFrames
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

    unsubSse()
    unsubNet()
    unsubPair()
  })
})
