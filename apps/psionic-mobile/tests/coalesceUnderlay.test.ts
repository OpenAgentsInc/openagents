// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest"
import {
  computeElementUnderlayRect,
  resetCoalescePairBackdropForTests,
  syncCoalesceUnderlaySurface
} from "../src/coalesceBackdrop.ts"

const makeMockRect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({})
  }) as DOMRect

describe("Coalesce Tier-2 Underlay syncRect & boundary hygiene (#15056)", () => {
  afterEach(() => {
    resetCoalescePairBackdropForTests()
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true })
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true })
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true })
  })

  it("marks surface invisible when sub-half-centipixel clipH/clipW rounds to 0 (Challenger C5 #10)", () => {
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true })
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true })
    Object.defineProperty(window, "devicePixelRatio", { value: 3, configurable: true })

    const container = document.createElement("div")
    container.getBoundingClientRect = () => makeMockRect(0, 100, 390, 200)

    const el = document.createElement("div")
    // Only 0.004px overlaps top of clipContainer -> rounds to clipH = 0
    el.getBoundingClientRect = () => makeMockRect(16, -99.996, 358, 200)

    const rect = computeElementUnderlayRect(el, {
      surfaceId: "vision-subpx",
      scene: "psionic.visionPreview",
      clipContainer: container
    })

    expect(rect.clipH).toBe(0)
    expect(rect.visible).toBe(false)
    expect(rect.scene).toBe("none")
  })

  it("sanitizes NaN/Infinity/negative devicePixelRatio to 1 and eliminates -0 coordinates", () => {
    for (const badDpr of [Number.NaN, Number.POSITIVE_INFINITY, -2, 0]) {
      Object.defineProperty(window, "devicePixelRatio", { value: badDpr, configurable: true })
      const el = document.createElement("div")
      el.getBoundingClientRect = () => makeMockRect(-0.001, 24, 320, 180)
      const rect = computeElementUnderlayRect(el, {
        surfaceId: "worlds-cutout",
        scene: "worlds.viewport"
      })
      expect(rect.dpr).toBe(1)
      expect(Object.is(rect.x, -0)).toBe(false)
      expect(rect.visible).toBe(true)
      expect(rect.scene).toBe("worlds.viewport")
    }
  })

  it("forwards true element x/y/width/height alongside scissor clipX/clipY/clipW/clipH across widened scenes", async () => {
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true })
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true })
    Object.defineProperty(window, "devicePixelRatio", { value: 3, configurable: true })

    const posted: Array<Record<string, unknown>> = []
    const win = window as unknown as {
      psionicMobileAndroid?: { postMessage?: ((json: string) => void) | undefined } | undefined
    }
    const prevBridge = win.psionicMobileAndroid
    win.psionicMobileAndroid = {
      postMessage: (json: string) => {
        posted.push(JSON.parse(json) as Record<string, unknown>)
      }
    }

    try {
      const clipBox = document.createElement("div")
      clipBox.getBoundingClientRect = () => makeMockRect(12, 120, 366, 200)
      const target = document.createElement("div")
      target.getBoundingClientRect = () => makeMockRect(20, 80, 340, 220)

      const computed = computeElementUnderlayRect(target, {
        surfaceId: "vision-preview-1",
        scene: "psionic.visionPreview",
        clipContainer: clipBox
      })
      expect(computed.x).toBe(20)
      expect(computed.y).toBe(80)
      expect(computed.width).toBe(340)
      expect(computed.height).toBe(220)
      expect(computed.clipX).toBe(20)
      expect(computed.clipY).toBe(120)
      expect(computed.clipW).toBe(340)
      expect(computed.clipH).toBe(180)
      expect(computed.visible).toBe(true)

      syncCoalesceUnderlaySurface(computed)
      expect(posted.length).toBeGreaterThanOrEqual(1)
      const rpcParams = posted[posted.length - 1]?.params as Record<string, unknown> | undefined
      expect(rpcParams?.surfaceId).toBe("vision-preview-1")
      expect(rpcParams?.scene).toBe("psionic.visionPreview")
      expect(rpcParams?.x).toBe(20)
      expect(rpcParams?.y).toBe(80)
      expect(rpcParams?.width).toBe(340)
      expect(rpcParams?.height).toBe(220)
      expect(rpcParams?.clipY).toBe(120)
      expect(rpcParams?.clipH).toBe(180)
    } finally {
      win.psionicMobileAndroid = prevBridge
    }
  })
})
