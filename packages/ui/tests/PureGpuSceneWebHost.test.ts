// @vitest-environment happy-dom
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  DOT_SCOPE_WGSL,
  GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  GLYPH_QUAD_WGSL,
  GPU_AIRLOCK_VISIBLE,
  GPU_DIRTY_STATIC_PAUSE_ELIGIBLE,
  GPU_DRAW_SLAB_HEADER_BYTES,
  PAIR_SLAB_WGSL,
  PureGpuGlyphAtlas,
  PureGpuPairSceneController,
  VOICE_ORB_WGSL,
  isSpringSettled,
  mountPureGpuSceneWebHost,
  packGlyphQuadInstances,
  packGpuDrawSlabHeader,
  quantizeShift,
  stepSpring1D,
  verifyGpuDrawSlabHeader,
  type Spring1DState
} from "../src/gpu/PureGpuSceneWebHost.ts"
import { GPU_BUFFER_USAGE, inspectWgslGroup0Bindings } from "../src/gpu/GpuDeviceService.ts"
import { resolveThemeGpuGlobals } from "../src/gpu/ThemeUniforms.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")
const GEN_DIR = path.join(REPO_ROOT, "runtime/local/coalesce/generated")

describe("PureGpuSceneWebHost (#15079)", () => {
  it("embeds byte-for-byte canonical coax wgsl shader strings", () => {
    expect(PAIR_SLAB_WGSL).toBe(fs.readFileSync(path.join(GEN_DIR, "pair_slab.wgsl"), "utf8"))
    expect(GLYPH_QUAD_WGSL).toBe(fs.readFileSync(path.join(GEN_DIR, "glyph_quad.wgsl"), "utf8"))
    expect(VOICE_ORB_WGSL).toBe(fs.readFileSync(path.join(GEN_DIR, "voice_orb.wgsl"), "utf8"))
    expect(DOT_SCOPE_WGSL).toBe(fs.readFileSync(path.join(GEN_DIR, "dot_scope.wgsl"), "utf8"))
  })

  it("rasterizes Psionic Sans, Psionic Mono, CJK, and emoji runs in the shelf-packed 1024x1024 glyph atlas", () => {
    const atlas = new PureGpuGlyphAtlas(document)
    const eLatin = atlas.internGlyph("P", 16, 550, false, 2)
    const eCjk = atlas.internGlyph("漢", 16, 550, false, 2)
    const eEmoji = atlas.internGlyph("⚡", 16, 450, true, 2)
    expect(eCjk.advancePt).toBeGreaterThan(eLatin.advancePt)
    expect(eEmoji.u1).toBeGreaterThan(eEmoji.u0)

    const pixels = atlas.consumeRgbaPixels()
    expect(pixels.byteLength).toBe(1024 * 1024 * 4)
    expect(atlas.isDirty).toBe(false)

    const ctrl = new PureGpuPairSceneController({ glyphAtlas: atlas, isModal: true })
    const globals = resolveThemeGpuGlobals({
      themeId: "psionic",
      widthPhysical: 786,
      heightPhysical: 1704,
      dpr: 2,
      timeSec: 0,
      deltaSec: 0.016,
      reducedMotion: false
    })
    ctrl.inputText = "東京Mac"
    const snap = ctrl.stepAndBuildSlab(393, 852, 2, 0.016, globals)
    expect(snap.glyphs.length).toBeGreaterThan(20)
    const packed = packGlyphQuadInstances(snap.glyphs)
    expect(packed.byteLength).toBe(snap.glyphs.length * GLYPH_QUAD_INSTANCE_STRIDE_BYTES)
  })

  it("validates InputAirlockRect floats in verifyGpuDrawSlabHeader and heals NaN/Infinity in springs and quantizeShift", () => {
    const valid = packGpuDrawSlabHeader({
      instanceCount: 5,
      glyphCount: 24,
      a11yCount: 6,
      hasInputAirlock: true,
      dirtyFlags: 1,
      frameSeq: 1,
      inputAirlock: {
        xPt: 20,
        yPt: 380,
        wPt: 230,
        hPt: 48,
        cornerRadiusPt: 14,
        fontSizePt: 14,
        flags: GPU_AIRLOCK_VISIBLE,
        nodeSlot: 104
      }
    })
    expect(verifyGpuDrawSlabHeader(valid)).toBe(true)

    const zeroed = valid.slice()
    zeroed.fill(0, 32, 56)
    expect(verifyGpuDrawSlabHeader(zeroed)).toBe(false)

    const nanHdr = valid.slice()
    new DataView(nanHdr.buffer).setUint32(32, 0x7fc00000, true)
    expect(verifyGpuDrawSlabHeader(nanHdr)).toBe(false)
    expect(nanHdr.byteLength).toBe(GPU_DRAW_SLAB_HEADER_BYTES)

    expect(quantizeShift(Number.NaN, 3)).toBe(0)
    expect(quantizeShift(Number.POSITIVE_INFINITY, 3)).toBe(0)
    expect(quantizeShift(1, Number.NaN)).toBe(0)

    const s: Spring1DState = { pos: Number.NaN, vel: Number.POSITIVE_INFINITY, target: 1 }
    stepSpring1D(s, Number.NaN, false)
    expect(s.pos).toBe(1)
    expect(s.vel).toBe(0)
    expect(isSpringSettled(s)).toBe(true)
  })

  it("enters 0-watt static pause with focused idle input and preserves focused ARIA button across frames", () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const host = mountPureGpuSceneWebHost(container, { isModal: true, themeId: "darklit" })

    const scanBtn = host.a11yContainer.querySelector('[data-node-id="103"]') as HTMLButtonElement | null
    expect(scanBtn).not.toBeNull()
    scanBtn?.focus()
    expect(document.activeElement).toBe(scanBtn)

    host.controller.inputFocused = true
    const snap = host.renderNow()
    expect((snap.dirtyFlags & GPU_DIRTY_STATIC_PAUSE_ELIGIBLE) !== 0).toBe(true)
    // In-place reconciliation preserves the exact DOM button node & activeElement focus!
    expect(host.a11yContainer.querySelector('[data-node-id="103"]')).toBe(scanBtn)
    expect(document.activeElement).toBe(scanBtn)

    host.dispose()
    container.remove()
  })

  it("enforces HTML5 single-context exclusivity, validates WGSL group(0) buffer usages, and draws GLYPH_QUAD_WGSL", async () => {
    const drawCalls: Array<{ readonly vertexCount: number; readonly instanceCount: number }> = []
    let uploadedTexBytes = 0
    const bindGroupValidations: Array<{ readonly wgsl: string; readonly binding: number; readonly usage: number }> = []
    const fakePass = {
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: (vertexCount: number, instanceCount = 1) => {
        drawCalls.push({ vertexCount, instanceCount })
      },
      end: () => {}
    }
    const fakeDevice = {
      destroy: () => {},
      createShaderModule: (desc: { readonly code: string }) => ({ wgsl: desc.code }),
      createRenderPipeline: (desc: { readonly vertex: { readonly module: { readonly wgsl: string } } }) => ({
        getBindGroupLayout: () => ({ wgsl: desc.vertex.module.wgsl })
      }),
      createBuffer: (desc: { readonly size: number; readonly usage: number; readonly label?: string }) => ({
        size: desc.size,
        usage: desc.usage,
        label: desc.label,
        destroy: () => {}
      }),
      createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
      createSampler: () => ({}),
      createBindGroup: (desc: {
        readonly layout: { readonly wgsl: string }
        readonly entries: ReadonlyArray<{ readonly binding: number; readonly resource: unknown }>
      }) => {
        const expected = inspectWgslGroup0Bindings(desc.layout.wgsl)
        for (const entry of desc.entries) {
          const res = entry.resource as { readonly buffer?: { readonly usage: number } }
          if (res && typeof res === "object" && res.buffer) {
            const det = expected.find((b) => b.binding === entry.binding)
            expect(det).toBeDefined()
            const reqBit = det?.kind === "uniform" ? GPU_BUFFER_USAGE.UNIFORM : GPU_BUFFER_USAGE.STORAGE
            expect((res.buffer.usage & reqBit) !== 0).toBe(true)
            bindGroupValidations.push({
              wgsl: desc.layout.wgsl,
              binding: entry.binding,
              usage: res.buffer.usage
            })
          }
        }
        return {}
      },
      createCommandEncoder: () => ({
        beginRenderPass: () => fakePass,
        finish: () => ({})
      }),
      queue: {
        writeBuffer: () => {},
        writeTexture: (_dst: unknown, data: ArrayBufferView) => {
          uploadedTexBytes = data.byteLength
        },
        submit: () => {}
      }
    }

    const origNavGpu = (window.navigator as unknown as { gpu?: unknown }).gpu
    Object.defineProperty(window.navigator, "gpu", {
      configurable: true,
      value: {
        getPreferredCanvasFormat: () => "bgra8unorm",
        requestAdapter: async () => ({
          requestDevice: async () => fakeDevice
        })
      }
    })

    const container = document.createElement("div")
    const canvasModes = new WeakMap<HTMLCanvasElement, string>()
    const origGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
      const existing = canvasModes.get(this)
      if (existing && existing !== type) {
        return null
      }
      canvasModes.set(this, type)
      if (type === "webgpu") {
        return {
          configure: () => {},
          unconfigure: () => {},
          getCurrentTexture: () => ({ createView: () => ({}) })
        } as never
      }
      if (type === "2d") {
        return {
          save: () => {},
          restore: () => {},
          clearRect: () => {},
          scale: () => {},
          fillRect: () => {},
          beginPath: () => {},
          roundRect: () => {},
          rect: () => {},
          fill: () => {},
          stroke: () => {},
          clip: () => {},
          drawImage: () => {},
          fillText: () => {},
          measureText: (t: string) => ({ width: t.length * 8 })
        } as never
      }
      return null
    } as typeof HTMLCanvasElement.prototype.getContext

    try {
      document.body.appendChild(container)
      const host = mountPureGpuSceneWebHost(container, { isModal: true })
      host.controller.voiceOpen = true
      await Promise.resolve()
      await Promise.resolve()
      const snap = host.renderNow()
      expect(canvasModes.get(host.gpuCanvas)).toBe("webgpu")
      expect(uploadedTexBytes).toBe(1024 * 1024 * 4)
      expect(drawCalls.some((d) => d.instanceCount === snap.glyphs.length)).toBe(true)
      expect(bindGroupValidations.length).toBeGreaterThanOrEqual(7)
      expect(host.textOverlayCanvas.style.display).toBe("none")
      host.dispose()
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext
      Object.defineProperty(window.navigator, "gpu", { configurable: true, value: origNavGpu })
      container.remove()
    }
  })

  it("destroys the WebGPU device cleanly if gpuCanvas.getContext('webgpu') returns null and keeps Confirm Cancel hit-testing disjoint", async () => {
    let destroyed = 0
    const origNavGpu = (window.navigator as unknown as { gpu?: unknown }).gpu
    Object.defineProperty(window.navigator, "gpu", {
      configurable: true,
      value: {
        requestAdapter: async () => ({
          requestDevice: async () => ({
            destroy: () => {
              destroyed += 1
            }
          })
        })
      }
    })
    const container = document.createElement("div")
    const origGetContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
    try {
      document.body.appendChild(container)
      const host = mountPureGpuSceneWebHost(container)
      await Promise.resolve()
      await Promise.resolve()
      expect(destroyed).toBe(1)
      expect(host.root.getAttribute("data-gpu-fallback-reason")).toBe("webgpu-context-unavailable")
      host.dispose()
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext
      Object.defineProperty(window.navigator, "gpu", { configurable: true, value: origNavGpu })
      container.remove()
    }

    const ctrl = new PureGpuPairSceneController()
    await ctrl.submitPairLink("psionic://pair?host=10.0.0.2&port=8788&code=123456")
    expect(ctrl.mode).toBe("confirm")
    const lay = ctrl.computeLayout(852, 393)
    expect(lay.confirmCancelBtn[1] - (lay.confirmPairBtn[1] + lay.confirmPairBtn[3])).toBeGreaterThanOrEqual(4)
    const cancelTopInterior: readonly [number, number] = [
      lay.confirmCancelBtn[0] + lay.confirmCancelBtn[2] * 0.5,
      lay.confirmCancelBtn[1] + 2
    ]
    ctrl.pointerDown(cancelTopInterior, 852, 393)
    const act = await ctrl.pointerUp(cancelTopInterior, 852, 393)
    expect(act).toBe("cancelSubmode")
    expect(ctrl.mode).toBe("home")
  })
})
