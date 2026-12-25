// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import {
  DESKTOP_GPU_SLAB_ABI_BYTES,
  createPureGpuPairDesktopHost
} from "./PureGpuPairDesktopHost.ts"

describe("PureGpuPairDesktopHost (#15079)", () => {
  it("matches exact 4-target Coax GPU Slab struct byte sizes and drives copy, LAN, confirm, and CSHM f32 voice ingest", async () => {
    expect(DESKTOP_GPU_SLAB_ABI_BYTES).toEqual({
      ThemeGpuGlobals: 192,
      Ui3dInstance: 96,
      GlyphQuadInstance: 64,
      InputAirlockRect: 32,
      A11yNodeRect: 48,
      GpuDrawSlabHeader: 64
    })

    const redeemed: string[] = []
    const voicePayload = new Float32Array(17)
    voicePayload[0] = 0.65
    for (let i = 0; i < 16; i += 1) {
      voicePayload[i + 1] = (i + 1) / 16
    }

    const session = createPureGpuPairDesktopHost(null, {
      isModal: true,
      themeId: "arcade",
      coalesceBridge: {
        readBinarySlot: async () => ({
          generation: 3n,
          dtype: 3,
          buffer: voicePayload.buffer.slice(0)
        })
      },
      onDiscoverLan: async () => [
        {
          hostName: "Mac Studio",
          host: "192.168.1.42",
          port: 8788,
          url: "http://192.168.1.42:8788"
        }
      ],
      onSubmitPairInput: async (raw) => ({
        hostName: "Mac Studio",
        confirmationCode: "AB1234",
        rawInput: raw
      }),
      onRedeemPair: async (raw) => {
        redeemed.push(raw)
      }
    })

    const homeSnap = session.stepHeadless(1440, 900, 2, 1 / 120)
    expect(homeSnap.hasInputAirlock).toBe(true)
    expect(homeSnap.instances.length).toBe(6)
    expect(homeSnap.glyphs.length).toBeGreaterThan(15)

    // Scanner phase advances across headless steps (proving advancing timeSec)
    await session.controller.activateControl("scanQr")
    const scan1 = session.stepHeadless(1440, 900, 2, 0.04)
    const scan2 = session.stepHeadless(1440, 900, 2, 0.04)
    expect(scan2.instances[0]!.extra[0]).not.toBe(scan1.instances[0]!.extra[0])
    await session.controller.activateControl("cancel")

    // Tap `$ psi pair` strip -> copies `psi pair`
    const layout = session.controller.computeLayout(1440, 900)
    const cmdCenter: readonly [number, number] = [
      layout.cmdStrip[0] + layout.cmdStrip[2] * 0.5,
      layout.cmdStrip[1] + layout.cmdStrip[3] * 0.5
    ]
    session.controller.pointerDown(cmdCenter, 1440, 900)
    await session.controller.pointerUp(cmdCenter, 1440, 900)
    expect(session.lastCopiedText()).toBe("psi pair")

    // Zero-copy CSHM binary voice slot ingestion
    expect(await session.pullVoiceSlotMetrics("voice.vad", 3n)).toBe(true)
    expect(session.controller.voiceRms).toBeGreaterThan(0.2)

    // LAN discovery -> select row 0 -> submit -> confirm -> redeem
    await session.controller.activateControl("lan")
    expect(session.controller.mode).toBe("lanResults")
    await session.controller.activateControl("lanRow:0")
    expect(session.controller.mode).toBe("home")
    expect(session.controller.inputText).toBe("http://192.168.1.42:8788")

    await session.controller.activateControl("connect")
    expect(session.controller.mode).toBe("confirm")
    const confirmSnap = session.stepHeadless(1440, 900, 2, 1 / 120)
    expect(confirmSnap.hasInputAirlock).toBe(false)

    await session.controller.activateControl("confirmPair")
    expect(redeemed).toEqual(["http://192.168.1.42:8788"])

    session.dispose()
  })

  it("mounts real DOM container, decodes u8 & i16 CSHM slots safely, rejects unknown/misaligned dtypes, and re-renders on voice pull", async () => {
    const container = document.createElement("div")
    document.body.appendChild(container)

    let activeSlot: { dtype: number; buffer: ArrayBuffer } = {
      dtype: 0, // u8
      buffer: new Uint8Array([200, 64, 128, 192, 255]).buffer
    }
    const clipboardWrites: string[] = []

    const session = createPureGpuPairDesktopHost(container, {
      themeId: "darklit",
      writeClipboardText: (txt) => {
        clipboardWrites.push(txt)
      },
      coalesceBridge: {
        readBinarySlot: async () => ({
          generation: 1n,
          dtype: activeSlot.dtype,
          buffer: activeSlot.buffer
        })
      }
    })

    expect(session.mountedDom).not.toBeNull()
    expect(container.querySelector("[data-coalesce-input-airlock]")).not.toBeNull()

    session.controller.voiceOpen = true
    expect(await session.pullVoiceSlotMetrics("voice.bars", 1n)).toBe(true)
    expect(session.controller.voiceRms).toBeGreaterThan(0.3)

    // i16 PCM/level slot
    const i16 = new Int16Array([16384, 8192, 24576])
    activeSlot = { dtype: 1, buffer: i16.buffer.slice(0) }
    expect(await session.pullVoiceSlotMetrics("voice.pcm", 2n)).toBe(true)

    // Odd-byte buffer for f32 (3 bytes < 4 bytes) fails closed without RangeError!
    activeSlot = { dtype: 3, buffer: new Uint8Array([1, 2, 3]).buffer }
    expect(await session.pullVoiceSlotMetrics("voice.bad", 3n)).toBe(false)

    // Unsupported dtype fails closed
    activeSlot = { dtype: 99, buffer: new Uint8Array(16).buffer }
    expect(await session.pullVoiceSlotMetrics("voice.unknown", 4n)).toBe(false)

    await session.controller.activateControl("cmdStrip")
    expect(clipboardWrites).toEqual(["psi pair"])

    session.dispose()
    expect(container.children.length).toBe(0)
    container.remove()
  })
})
