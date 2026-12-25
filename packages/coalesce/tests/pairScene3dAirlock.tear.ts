/**
 * Tear Effect 4 Concurrent Model Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `#15079` (`M4`: Single-Source Coax 3D Slab Engine, 0-px Camera Projection,
 * `TextRun.shifted` Pixel Snapping, and Surgical 1:1 `InputAirlock` / `A11yAirlock`).
 *
 * Drives overlapping UI gestures, CJK IME compositions, mode transitions (`home`,
 * `scanner`, `confirm`, `lanResults`), viewport rotations, and 120 Hz spring frames,
 * verifying:
 *   1. Exact 4-target struct byte ABI (`ThemeGpuGlobals == 192`, `Ui3dInstance == 96`,
 *      `GlyphQuadInstance == 64`, `InputAirlockRect == 32`, `A11yNodeRect == 48`,
 *      `GpuDrawSlabHeader == 64` with `"SLAB"` `0x42414C53` magic).
 *   2. `0.0` pixel drift between `InputAirlockRect` and `projectWorldRect` in `Home` mode,
 *      and strict `hasInputAirlock === false` across `scanner`, `confirm`, and `lanResults`.
 *   3. `10 pt` press pad & `36 pt` drag-release cancellation margin.
 *   4. Rest-quantized `TextRun.shifted` (`quantizeShift`) snapping to `1 / dpr` physical pixels
 *      and `0`-watt `GPU_DIRTY_STATIC_PAUSE_ELIGIBLE` once springs & copy morph settle.
 *
 * Planted bug (`--plant-bug`): `stale-airlock-rect-on-mode-switch` (strictly harness-only,
 * never in shipped production code) retains a stale `Home` `InputAirlockRect` across mode
 * transitions or viewport resizes so native OS text fields intercept touches over QR/Confirm cards.
 */
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  A11Y_NODE_RECT_BYTES,
  GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  GPU_AIRLOCK_VISIBLE,
  GPU_DIRTY_STATIC_PAUSE_ELIGIBLE,
  GPU_DRAW_SLAB_HEADER_BYTES,
  INPUT_AIRLOCK_RECT_BYTES,
  PureGpuPairSceneController,
  THEME_GPU_GLOBALS_STRIDE_BYTES,
  UI3D_INSTANCE_STRIDE_BYTES,
  quantizeShift,
  verifyGpuDrawSlabHeader,
  type GpuDrawSlabSnapshot,
  type InputAirlockRect
} from "../../ui/src/gpu/PureGpuSceneWebHost.ts"
import { resolveThemeGpuGlobals } from "../../ui/src/gpu/ThemeUniforms.ts"

const VIEWPORTS = [
  { label: "iphone-portrait", w: 393, h: 852, dpr: 3 },
  { label: "iphone-landscape", w: 852, h: 393, dpr: 3 },
  { label: "desktop", w: 1440, h: 900, dpr: 2 }
] as const

type Act =
  | { readonly tag: "tapCmdCopy" }
  | { readonly tag: "dragCancelScanQr" }
  | { readonly tag: "openScanner" }
  | { readonly tag: "focusAndImeCommit"; readonly cjk: string; readonly link: string }
  | { readonly tag: "submitLink" }
  | { readonly tag: "discoverLan" }
  | { readonly tag: "selectLanRow0" }
  | { readonly tag: "cancelSubmode" }
  | { readonly tag: "redeemConfirm" }
  | { readonly tag: "resizeViewport"; readonly vpIdx: number }
  | { readonly tag: "settleFrames"; readonly count: number }

type Reply = { readonly tag: "done"; readonly mode: string; readonly frameSeq: number }

interface PairSceneModelSnapshot {
  readonly mode: string
  readonly frameSeq: number
  readonly hasInputAirlock: boolean
  readonly airlockPositionDriftPx: number
  readonly airlockVisibilityViolations: number
  readonly dragCancelViolations: number
  readonly slabHeaderViolations: number
  readonly pixelSnapViolations: number
  readonly staticSettleViolations: number
  readonly a11yViolations: number
  readonly staticPauseEligible: boolean
  readonly copiedCount: number
  readonly redeemedCount: number
}

class PairSceneAirlockTearHarness {
  readonly scheduler = new EffectHostScheduler()
  private readonly plantBug: boolean
  private readonly ctrl: PureGpuPairSceneController
  private vp: (typeof VIEWPORTS)[number] = VIEWPORTS[0]
  private lastSlab: GpuDrawSlabSnapshot | null = null
  private staleAirlockCache: InputAirlockRect | null = null
  private copiedCount = 0
  private redeemedCount = 0
  private airlockVisibilityViolations = 0
  private airlockPositionDriftPx = 0
  private dragCancelViolations = 0
  private slabHeaderViolations = 0
  private pixelSnapViolations = 0
  private staticSettleViolations = 0
  private a11yViolations = 0

  constructor(plantBug: boolean) {
    this.plantBug = plantBug
    this.ctrl = new PureGpuPairSceneController({
      isModal: true,
      onCopyCommand: () => {
        this.copiedCount += 1
      },
      onDiscoverLan: async () => [
        {
          hostName: "Studio Mac",
          host: "10.0.0.12",
          port: 8788,
          url: "psioniccode://pair?c=tear123&cc=ZX9012&n=StudioMac&u=http%3A%2F%2F10.0.0.12%3A8788"
        }
      ],
      onSubmitPairInput: async (raw) => ({
        hostName: "Studio Mac",
        confirmationCode: "ZX9012",
        rawInput: raw
      }),
      onRedeemPair: async () => {
        this.redeemedCount += 1
        this.ctrl.mode = "home"
        this.ctrl.pendingPreview = null
      }
    })
    this.stepOnce(0.016)
  }

  private stepOnce(dtSec: number): GpuDrawSlabSnapshot {
    const globals = resolveThemeGpuGlobals({
      themeId: "psionic",
      widthPhysical: this.vp.w * this.vp.dpr,
      heightPhysical: this.vp.h * this.vp.dpr,
      dpr: this.vp.dpr,
      timeSec: 0.5,
      deltaSec: dtSec,
      reducedMotion: false
    })
    let snap = this.ctrl.stepAndBuildSlab(this.vp.w, this.vp.h, this.vp.dpr, dtSec, globals)

    if (snap.hasInputAirlock) {
      this.staleAirlockCache = snap.inputAirlock
    } else if (this.plantBug && this.staleAirlockCache !== null) {
      // Harness-only planted defect: leak the Home InputAirlockRect into Scanner/Confirm/LAN modes!
      snap = {
        ...snap,
        hasInputAirlock: true,
        inputAirlock: {
          ...this.staleAirlockCache,
          flags: this.staleAirlockCache.flags | GPU_AIRLOCK_VISIBLE
        }
      }
    }

    if (!verifyGpuDrawSlabHeader(snap.binaryHeader)) {
      this.slabHeaderViolations += 1
    }

    const layout = this.ctrl.computeLayout(this.vp.w, this.vp.h)
    if (this.ctrl.mode === "home") {
      if (!snap.hasInputAirlock || (snap.inputAirlock.flags & GPU_AIRLOCK_VISIBLE) === 0) {
        this.airlockVisibilityViolations += 1
      }
      const dx = Math.abs(snap.inputAirlock.xPt - layout.inputBox[0])
      const dy = Math.abs(snap.inputAirlock.yPt - layout.inputBox[1])
      const dw = Math.abs(snap.inputAirlock.wPt - layout.inputBox[2])
      const dh = Math.abs(snap.inputAirlock.hPt - layout.inputBox[3])
      const maxDrift = Math.max(dx, dy, dw, dh)
      if (maxDrift > this.airlockPositionDriftPx) {
        this.airlockPositionDriftPx = maxDrift
      }
    } else if (snap.hasInputAirlock || (snap.inputAirlock.flags & GPU_AIRLOCK_VISIBLE) !== 0) {
      this.airlockVisibilityViolations += 1
    }

    // Verify `TextRun.shifted` glyph Y shift is quantized to physical `1 / dpr` pixels
    for (const gq of snap.glyphs) {
      const shift = gq.dstRect[1] - layout.cmdStrip[1]
      const snapped = quantizeShift(shift, this.vp.dpr)
      if (Math.abs(shift - snapped) > 0.001) {
        this.pixelSnapViolations += 1
      }
    }

    // Verify semantic A11yAirlock non-empty labels, positive bounds, and unique nodeIds
    if (snap.a11yNodes.length === 0) {
      this.a11yViolations += 1
    }
    const seenIds = new Set<bigint>()
    for (const node of snap.a11yNodes) {
      if (
        node.label.trim().length === 0 ||
        node.wPt <= 0 ||
        node.hPt <= 0 ||
        seenIds.has(node.nodeId)
      ) {
        this.a11yViolations += 1
      }
      seenIds.add(node.nodeId)
    }

    this.lastSlab = snap
    return snap
  }

  act(act: Act): Promise<Reply> {
    const self = this
    return this.scheduler.run(
      Effect.promise(async () => {
        const l = self.ctrl.computeLayout(self.vp.w, self.vp.h)
        switch (act.tag) {
          case "tapCmdCopy": {
            if (self.ctrl.mode === "home") {
              const pt: readonly [number, number] = [
                l.cmdStrip[0] + l.cmdStrip[2] * 0.5,
                l.cmdStrip[1] + l.cmdStrip[3] * 0.5
              ]
              self.ctrl.pointerDown(pt, self.vp.w, self.vp.h)
              await self.ctrl.pointerUp(pt, self.vp.w, self.vp.h)
            }
            break
          }
          case "dragCancelScanQr": {
            if (self.ctrl.mode === "home") {
              const beforeMode = self.ctrl.mode
              const downPt: readonly [number, number] = [
                l.scanQrBtn[0] + l.scanQrBtn[2] * 0.5,
                l.scanQrBtn[1] + l.scanQrBtn[3] * 0.5
              ]
              // Release 42 pt outside button bounds (> 36 pt release margin) -> must cancel!
              const farPt: readonly [number, number] = [downPt[0], l.scanQrBtn[1] - 42]
              self.ctrl.pointerDown(downPt, self.vp.w, self.vp.h)
              const fired = await self.ctrl.pointerUp(farPt, self.vp.w, self.vp.h)
              if (fired !== null || self.ctrl.mode !== beforeMode) {
                self.dragCancelViolations += 1
              }
            }
            break
          }
          case "openScanner": {
            if (self.ctrl.mode === "home") {
              await self.ctrl.activateControl("scanQr")
            }
            break
          }
          case "focusAndImeCommit": {
            if (self.ctrl.mode === "home") {
              const inpPt: readonly [number, number] = [
                l.inputBox[0] + l.inputBox[2] * 0.5,
                l.inputBox[1] + l.inputBox[3] * 0.5
              ]
              self.ctrl.pointerDown(inpPt, self.vp.w, self.vp.h)
              self.ctrl.imeComposingText = act.cjk
              self.stepOnce(0.0083)
              self.ctrl.imeComposingText = ""
              self.ctrl.inputText = `${act.link}&label=${encodeURIComponent(act.cjk)}`
            }
            break
          }
          case "submitLink": {
            if (self.ctrl.mode === "home" && self.ctrl.inputText.trim().length > 0) {
              await self.ctrl.activateControl("connect")
            }
            break
          }
          case "discoverLan": {
            if (self.ctrl.mode === "home") {
              await self.ctrl.activateControl("lan")
            }
            break
          }
          case "selectLanRow0": {
            if (self.ctrl.mode === "lanResults" && self.ctrl.discoveredHosts.length > 0) {
              await self.ctrl.activateControl("lanRow:0")
            }
            break
          }
          case "cancelSubmode": {
            if (self.ctrl.mode !== "home") {
              await self.ctrl.activateControl("cancel")
            }
            break
          }
          case "redeemConfirm": {
            if (self.ctrl.mode === "confirm") {
              await self.ctrl.activateControl("confirmPair")
            }
            break
          }
          case "resizeViewport": {
            self.vp = VIEWPORTS[act.vpIdx % VIEWPORTS.length]!
            break
          }
          case "settleFrames": {
            for (let i = 0; i < act.count; i += 1) {
              self.stepOnce(0.05)
            }
            const settledSnap = self.stepOnce(0.016)
            if (
              self.ctrl.mode !== "scanner" &&
              (settledSnap.dirtyFlags & GPU_DIRTY_STATIC_PAUSE_ELIGIBLE) === 0
            ) {
              self.staticSettleViolations += 1
            }
            break
          }
        }
        const snap = self.stepOnce(0.016)
        return {
          tag: "done",
          mode: self.ctrl.mode,
          frameSeq: snap.frameSeq
        } satisfies Reply
      })
    )
  }

  observe(): PairSceneModelSnapshot {
    const snap = this.lastSlab ?? this.stepOnce(0.008)
    return {
      mode: this.ctrl.mode,
      frameSeq: snap.frameSeq,
      hasInputAirlock: snap.hasInputAirlock,
      airlockPositionDriftPx: this.airlockPositionDriftPx,
      airlockVisibilityViolations: this.airlockVisibilityViolations,
      dragCancelViolations: this.dragCancelViolations,
      slabHeaderViolations: this.slabHeaderViolations,
      pixelSnapViolations: this.pixelSnapViolations,
      staticSettleViolations: this.staticSettleViolations,
      a11yViolations: this.a11yViolations,
      staticPauseEligible: (snap.dirtyFlags & GPU_DIRTY_STATIC_PAUSE_ELIGIBLE) !== 0,
      copiedCount: this.copiedCount,
      redeemedCount: this.redeemedCount
    }
  }
}

const pairHost = host<PairSceneAirlockTearHarness, Act, Reply, PairSceneModelSnapshot>({
  scheduler: (h) => h.scheduler,
  open: (ctx) => new PairSceneAirlockTearHarness(ctx.bug === "stale-airlock-rect-on-mode-switch"),
  act: (h, a) => h.act(a),
  observe: (h) => h.observe()
})

interface ModelState {
  steps: number
}

export default test<Act, ModelState, { pair: typeof pairHost }>({
  id: "pair-scene-3d-airlock",
  description:
    "Stateful Effect 4 MBT verification of Coax 3D Pair Slab ABI, 0-px camera projection, 1:1 InputAirlock/A11yAirlock sync, CJK IME, and 0-watt static pause",
  bug: "stale-airlock-rect-on-mode-switch",
  maxSteps: 14,
  concurrency: 2,
  hosts: { pair: pairHost },
  state: () => ({ steps: 0 }),
  choices(w): Choice<Act>[] {
    const mode = w.snapshots.pair?.mode ?? "home"
    const out: Choice<Act>[] = [
      choice({ tag: "resizeViewport", vpIdx: 0 }, 2),
      choice({ tag: "resizeViewport", vpIdx: 1 }, 2),
      choice({ tag: "resizeViewport", vpIdx: 2 }, 2),
      choice({ tag: "settleFrames", count: 40 }, 2)
    ]
    if (mode === "home") {
      out.push(choice({ tag: "tapCmdCopy" }, 3))
      out.push(choice({ tag: "dragCancelScanQr" }, 3))
      out.push(choice({ tag: "openScanner" }, 4))
      out.push(
        choice(
          {
            tag: "focusAndImeCommit",
            cjk: "スタジオMac",
            link: "psioniccode://pair?c=abc&cc=ZX9012&u=http%3A%2F%2F10.0.0.12%3A8788"
          },
          4
        )
      )
      out.push(choice({ tag: "submitLink" }, 4))
      out.push(choice({ tag: "discoverLan" }, 4))
    } else if (mode === "scanner") {
      out.push(choice({ tag: "cancelSubmode" }, 5))
    } else if (mode === "lanResults") {
      out.push(choice({ tag: "selectLanRow0" }, 5))
      out.push(choice({ tag: "cancelSubmode" }, 3))
    } else if (mode === "confirm") {
      out.push(choice({ tag: "redeemConfirm" }, 5))
      out.push(choice({ tag: "cancelSubmode" }, 3))
    }
    return out
  },
  act(w, a) {
    w.state.steps += 1
    w.hosts.pair.send(a)
  },
  check(w) {
    assert(THEME_GPU_GLOBALS_STRIDE_BYTES === 192, "abi-ThemeGpuGlobals-192B")
    assert(UI3D_INSTANCE_STRIDE_BYTES === 96, "abi-Ui3dInstance-96B")
    assert(GLYPH_QUAD_INSTANCE_STRIDE_BYTES === 64, "abi-GlyphQuadInstance-64B")
    assert(INPUT_AIRLOCK_RECT_BYTES === 32, "abi-InputAirlockRect-32B")
    assert(A11Y_NODE_RECT_BYTES === 48, "abi-A11yNodeRect-48B")
    assert(GPU_DRAW_SLAB_HEADER_BYTES === 64, "abi-GpuDrawSlabHeader-64B")

    const snap = w.snapshots.pair
    expect(snap.slabHeaderViolations, "slab-binary-header-magic-and-bounds").toEqual(0)
    expect(snap.airlockVisibilityViolations, "input-airlock-1to1-projected-visibility").toEqual(0)
    assert(snap.airlockPositionDriftPx <= 0.001, "zero-pixel-camera-airlock-projection-drift")
    expect(snap.dragCancelViolations, "drag-outside-36pt-margin-cancels-press").toEqual(0)
    expect(snap.pixelSnapViolations, "textrun-shifted-quantized-to-device-pixels").toEqual(0)
    expect(snap.staticSettleViolations, "settled-springs-enter-0watt-static-pause").toEqual(0)
    expect(snap.a11yViolations, "a11y-airlock-unique-nonempty-bounds").toEqual(0)
  }
})
