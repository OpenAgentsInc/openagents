/**
 * Cross-Platform Pure-GPU 3D Pair & 120 Hz Voice Scene Web Host (`#15079`, `SPEC.md` §2.4 & §3.2).
 *
 * Mounts the single-source Coax 4-phase 3D `Slab` engine (`ui_core/backend/gpu.coax` + `ui3d/*`)
 * on WebGPU (`pair_slab.wgsl`, `glyph_quad.wgsl`, `voice_orb.wgsl`, `dot_scope.wgsl`) with:
 *   - Shelf-packed 1024x1024 Canvas2D tiled glyph atlas + WebGPU `GPUTexture` / `GLYPH_QUAD_WGSL`
 *   - Surgical 1:1 `<textarea>` `InputAirlock` (preserving native CJK composition IME, paste, selection)
 *   - Surgical 1:1 semantic ARIA `A11yAirlock` reconciled in-place by `nodeId` (preserving focus)
 *   - 0-watt static-frame loop pause, `ResizeObserver`, `visibilitychange`, & `prefers-reduced-motion`
 *
 * Imported directly via `@openagentsinc/ui/gpu/PureGpuSceneWebHost` (not re-exported from `index.ts`).
 */
import {
  GPU_BUFFER_USAGE,
  type WebGpuCanvasContext,
  type WebGpuDevice,
  type WebGpuNavigatorGpu,
  type WebGpuRenderPipeline
} from "./GpuDeviceService.ts"
import {
  GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  GPU_A11Y_ROLE_BUTTON,
  GPU_A11Y_ROLE_HEADING,
  GPU_A11Y_ROLE_STATIC_TEXT,
  GPU_A11Y_ROLE_TEXTFIELD,
  GPU_AIRLOCK_FOCUSED,
  GPU_AIRLOCK_VISIBLE,
  GPU_DIRTY_NEEDS_REDRAW,
  GPU_DIRTY_STATIC_PAUSE_ELIGIBLE,
  GPU_DRAW_SLAB_HEADER_BYTES,
  PureGpuGlyphAtlas,
  UI3D_HIT_PRESS_PAD_PT,
  UI3D_HIT_RELEASE_MARGIN_PT,
  UI3D_INSTANCE_STRIDE_BYTES,
  clampFiniteF32 as clampFinite,
  hitTestScreenRect,
  isSpringSettled,
  packGlyphQuadInstances,
  packGpuDrawSlabHeader,
  packUi3dInstances,
  paintFallbackSlabAndAtlas2D,
  projectWorldRect,
  quantizeGlyphShift as quantizeShift,
  stepSpring1D,
  type A11yNodeRect,
  type GlyphQuadInstance,
  type GpuDrawSlabSnapshot,
  type InputAirlockRect,
  type Spring1DState,
  type Ui3dInstance
} from "./PureGpuGlyphAtlas.ts"
import {
  DOT_SCOPE_WGSL,
  DOT_SCOPE_WGSL_ARTIFACT,
  GLYPH_QUAD_WGSL,
  GLYPH_QUAD_WGSL_ARTIFACT,
  PAIR_SLAB_WGSL,
  PAIR_SLAB_WGSL_ARTIFACT,
  VOICE_ORB_WGSL,
  VOICE_ORB_WGSL_ARTIFACT
} from "./PureGpuSceneShaders.ts"
import {
  THEME_GPU_GLOBALS_BYTES,
  packThemeGpuGlobals,
  resolveThemeGpuGlobals,
  subscribeThemeGpuGlobals,
  type RgbaTuple,
  type ThemeGpuGlobals
} from "./ThemeUniforms.ts"
import type { UiColorThemeId } from "../types.ts"

export const THEME_GPU_GLOBALS_STRIDE_BYTES = THEME_GPU_GLOBALS_BYTES // 192 B (12 x V4)

export * from "./PureGpuGlyphAtlas.ts"
export * from "./PureGpuSceneShaders.ts"
export { quantizeShift }

const detectPrefersReducedMotion = (win?: Window | null): boolean => {
  const target = win ?? (typeof globalThis !== "undefined" ? (globalThis as unknown as Window) : null)
  if (!target || typeof target.matchMedia !== "function") return false
  try {
    return Boolean(target.matchMedia("(prefers-reduced-motion: reduce)")?.matches)
  } catch {
    return false
  }
}
// ---- Pure-GPU Pair & Voice Scene State Controller (`pair_scene.coax` & `voice_scene.coax`) ----

export type PureGpuPairMode = "home" | "scanner" | "confirm" | "lanResults"

export interface DiscoveredLanHostItem {
  readonly hostName: string
  readonly host: string
  readonly port: number
  readonly url: string
}

export interface PureGpuPairPreview {
  readonly hostName: string
  readonly confirmationCode: string
  readonly rawInput: string
}

export interface PureGpuPairSceneModelOptions {
  readonly isModal?: boolean | undefined
  readonly reducedMotion?: boolean | undefined
  readonly glyphAtlas?: PureGpuGlyphAtlas | undefined
  readonly onCopyCommand?: ((command: string) => void) | undefined
  readonly onSubmitPairInput?: ((rawInput: string) => Promise<PureGpuPairPreview | null> | PureGpuPairPreview | null) | undefined
  readonly onRedeemPair?: ((rawInput: string) => Promise<void> | void) | undefined
  readonly onDiscoverLan?: (() => Promise<ReadonlyArray<DiscoveredLanHostItem>> | ReadonlyArray<DiscoveredLanHostItem>) | undefined
  readonly onCancelModal?: (() => void) | undefined
}

export class PureGpuPairSceneController {
  mode: PureGpuPairMode = "home"
  readonly isModal: boolean
  reducedMotion: boolean
  readonly glyphAtlas: PureGpuGlyphAtlas
  inputFocused = false
  inputText = ""
  imeComposingText = ""
  statusMessage: string | null = null
  statusIsError = false
  isBusy = false
  hasCameraFrame = false
  pendingPreview: PureGpuPairPreview | null = null
  discoveredHosts: ReadonlyArray<DiscoveredLanHostItem> = []
  voiceOpen = false
  voiceStateCode = 0
  voiceRms = 0
  readonly voiceBars = new Float32Array(16)

  private frameSeq = 0
  private timeSec = 0
  private copyElapsedSec = -1
  private activeHit: string | null = null
  private readonly pressCmd: Spring1DState = { pos: 0, vel: 0, target: 0 }
  private readonly pressScan: Spring1DState = { pos: 0, vel: 0, target: 0 }
  private readonly pressConn: Spring1DState = { pos: 0, vel: 0, target: 0 }
  private readonly pressLan: Spring1DState = { pos: 0, vel: 0, target: 0 }
  private readonly pressCancel: Spring1DState = { pos: 0, vel: 0, target: 0 }
  private readonly voiceOpenSpring: Spring1DState = { pos: 0, vel: 0, target: 0 }
  private readonly headerBuf = new Uint8Array(GPU_DRAW_SLAB_HEADER_BYTES)
  private readonly opts: PureGpuPairSceneModelOptions

  constructor(options?: PureGpuPairSceneModelOptions) {
    this.isModal = Boolean(options?.isModal)
    this.reducedMotion =
      options?.reducedMotion !== undefined
        ? Boolean(options.reducedMotion)
        : detectPrefersReducedMotion()
    this.glyphAtlas = options?.glyphAtlas ?? new PureGpuGlyphAtlas()
    this.opts = options ?? {}
  }

  private isVoiceStatic(): boolean {
    if (!this.voiceOpen && isSpringSettled(this.voiceOpenSpring) && this.voiceOpenSpring.pos <= 0.001) {
      return true
    }
    if (this.reducedMotion && isSpringSettled(this.voiceOpenSpring)) {
      return this.voiceStateCode === 0 || this.voiceStateCode === 4
    }
    return false
  }

  isStaticPauseEligible(): boolean {
    if (this.mode === "scanner") return false
    if (!this.isVoiceStatic()) return false
    if (this.copyElapsedSec >= 0 && this.copyElapsedSec < 1.8) return false
    return (
      isSpringSettled(this.pressCmd) &&
      isSpringSettled(this.pressScan) &&
      isSpringSettled(this.pressConn) &&
      isSpringSettled(this.pressLan) &&
      isSpringSettled(this.pressCancel)
    )
  }

  ingestVoiceMetrics(rmsQ15: number, barsQ8: ArrayLike<number>): void {
    const safeRms = Number.isFinite(rmsQ15) ? Math.max(0, Math.min(32767, rmsQ15)) : 0
    const targetRms = safeRms / 32767
    this.voiceRms = this.voiceRms + (targetRms - this.voiceRms) * 0.45
    const n = Math.min(16, barsQ8.length)
    for (let i = 0; i < n; i += 1) {
      const rawBar = barsQ8[i] ?? 0
      const targetBar = Number.isFinite(rawBar) ? Math.max(0, Math.min(1, rawBar / 255)) : 0
      const cur = this.voiceBars[i] ?? 0
      const alpha = targetBar > cur ? 0.55 : 0.25
      this.voiceBars[i] = cur + (targetBar - cur) * alpha
    }
  }

  computeLayout(widthPt: number, heightPt: number, topInsetPt = 0) {
    const vw = clampFinite(widthPt, 240, 16384, 393)
    const vh = clampFinite(heightPt, 320, 16384, 852)
    const vp: readonly [number, number] = [vw, vh]
    const s =
      vw > vh
        ? Math.max(0.62, Math.min(0.88, (vw / vh) * 0.48))
        : vw < 360
          ? 0.72
          : vw < 430
            ? 0.78
            : 0.92
    const box = (cx: number, cy: number, hx: number, hy: number, hz: number, _r: number) =>
      projectWorldRect([cx, cy, 0], [hx, hy, hz], vp)

    const panelHw = 0.9 * s
    const cmdStrip = box(0, 0.54, panelHw, 0.16 * s, 0.044 * s, 0.068 * s)
    const scanQrBtn = box(0, 0.07, panelHw, 0.2 * s, 0.062 * s, 0.09 * s)
    const inputBox = box(-0.347 * s, -0.4, 0.555 * s, 0.155 * s, 0.04 * s, 0.066 * s)
    const connectBtn = box(0.64 * s, -0.4, 0.26 * s, 0.155 * s, 0.046 * s, 0.066 * s)
    const lanBtn = box(0, -0.82, panelHw, 0.15 * s, 0.044 * s, 0.066 * s)
    const qrFrame = box(0, 0.24, 0.86 * s, 0.74 * s, 0.046 * s, 0.11 * s)
    const cancelBtn = box(0, -0.92, 0.62 * s, 0.145 * s, 0.046 * s, 0.08 * s)
    const confirmCard = box(0, 0.28, panelHw, 0.58 * s, 0.05 * s, 0.075 * s)
    const confirmPairBtn = box(0, -0.52, panelHw, 0.185 * s, 0.06 * s, 0.09 * s)
    const confirmCancelBtn = box(0, -0.92, 0.62 * s, 0.145 * s, 0.044 * s, 0.075 * s)
    const lanCard = box(0, 0.18, panelHw, 0.72 * s, 0.05 * s, 0.075 * s)
    const lanAgainBtn = box(-0.5 * s, -0.78, 0.36 * s, 0.148 * s, 0.046 * s, 0.075 * s)
    const lanBackBtn = box(0.5 * s, -0.78, 0.36 * s, 0.148 * s, 0.046 * s, 0.075 * s)
    const safeTop = clampFinite(topInsetPt, 0, vh * 0.25, 0)
    const modalCancel: readonly [number, number, number, number] = [vw - 96, safeTop + 10, 80, 40]
    const lanRow = (idx: number): readonly [number, number, number, number] => {
      const clamped = Math.max(0, Math.min(3, Math.trunc(idx)))
      return [lanCard[0] + 12, lanCard[1] + 38 + clamped * 35, Math.max(24, lanCard[2] - 24), 31]
    }
    return {
      vw,
      vh,
      cmdStrip,
      scanQrBtn,
      inputBox,
      connectBtn,
      lanBtn,
      qrFrame,
      cancelBtn,
      confirmCard,
      confirmPairBtn,
      confirmCancelBtn,
      lanCard,
      lanAgainBtn,
      lanBackBtn,
      modalCancel,
      lanRow
    }
  }

  private resolveHitTargetWithPad(
    pt: readonly [number, number],
    l: ReturnType<PureGpuPairSceneController["computeLayout"]>,
    padPt: number
  ): { readonly id: string; readonly rect: readonly [number, number, number, number] } | null {
    if (this.isModal && this.mode === "home" && hitTestScreenRect(pt, l.modalCancel, padPt)) {
      return { id: "modalCancel", rect: l.modalCancel }
    }
    if (this.mode === "home") {
      if (hitTestScreenRect(pt, l.cmdStrip, padPt)) return { id: "cmdStrip", rect: l.cmdStrip }
      if (hitTestScreenRect(pt, l.scanQrBtn, padPt)) return { id: "scanQr", rect: l.scanQrBtn }
      if (hitTestScreenRect(pt, l.inputBox, Math.min(padPt, 2))) return { id: "inputBox", rect: l.inputBox }
      if (hitTestScreenRect(pt, l.connectBtn, padPt)) return { id: "connect", rect: l.connectBtn }
      if (hitTestScreenRect(pt, l.inputBox, padPt)) return { id: "inputBox", rect: l.inputBox }
      if (hitTestScreenRect(pt, l.lanBtn, padPt)) return { id: "lan", rect: l.lanBtn }
      return null
    }
    if (this.mode === "scanner") {
      return hitTestScreenRect(pt, l.cancelBtn, padPt) ? { id: "cancel", rect: l.cancelBtn } : null
    }
    if (this.mode === "confirm") {
      if (hitTestScreenRect(pt, l.confirmPairBtn, padPt)) return { id: "confirmPair", rect: l.confirmPairBtn }
      if (hitTestScreenRect(pt, l.confirmCancelBtn, padPt)) return { id: "cancel", rect: l.confirmCancelBtn }
      return null
    }
    const maxRows = Math.min(4, this.discoveredHosts.length)
    for (let i = 0; i < maxRows; i += 1) {
      const rr = l.lanRow(i)
      if (hitTestScreenRect(pt, rr, Math.min(padPt, 4))) return { id: `lanRow:${i}`, rect: rr }
    }
    if (hitTestScreenRect(pt, l.lanAgainBtn, padPt)) return { id: "lan", rect: l.lanAgainBtn }
    if (hitTestScreenRect(pt, l.lanBackBtn, padPt)) return { id: "cancel", rect: l.lanBackBtn }
    return null
  }

  private resolveHitTarget(
    pt: readonly [number, number],
    widthPt: number,
    heightPt: number,
    padPt: number
  ): { readonly id: string; readonly rect: readonly [number, number, number, number] } | null {
    const l = this.computeLayout(widthPt, heightPt)
    const exact = this.resolveHitTargetWithPad(pt, l, 0)
    if (exact || padPt <= 0) return exact
    return this.resolveHitTargetWithPad(pt, l, padPt)
  }

  pointerDown(pt: readonly [number, number], widthPt: number, heightPt: number): string | null {
    const hit = this.resolveHitTarget(pt, widthPt, heightPt, UI3D_HIT_PRESS_PAD_PT)
    this.activeHit = hit?.id ?? null
    this.releaseSpringTargets()
    if (!hit) {
      if (this.inputFocused) {
        this.inputFocused = false
        return "blurInput"
      }
      return null
    }
    switch (hit.id) {
      case "cmdStrip":
        this.pressCmd.target = 1
        break
      case "scanQr":
      case "confirmPair":
        this.pressScan.target = 1
        break
      case "connect":
        this.pressConn.target = 1
        break
      case "lan":
        this.pressLan.target = 1
        break
      case "cancel":
      case "modalCancel":
        this.pressCancel.target = 1
        break
      case "inputBox":
        this.inputFocused = true
        return "focusInput"
    }
    return hit.id
  }

  async pointerUp(pt: readonly [number, number], widthPt: number, heightPt: number): Promise<string | null> {
    const armed = this.activeHit
    this.activeHit = null
    this.releaseSpringTargets()
    if (!armed || armed === "inputBox") return null

    const l = this.computeLayout(widthPt, heightPt)
    const rectById = (id: string): readonly [number, number, number, number] | null => {
      if (id === "modalCancel") return l.modalCancel
      if (id === "cmdStrip") return l.cmdStrip
      if (id === "scanQr") return l.scanQrBtn
      if (id === "connect") return l.connectBtn
      if (id === "lan") return this.mode === "lanResults" ? l.lanAgainBtn : l.lanBtn
      if (id === "confirmPair") return l.confirmPairBtn
      if (id === "cancel") {
        if (this.mode === "confirm") return l.confirmCancelBtn
        if (this.mode === "lanResults") return l.lanBackBtn
        return l.cancelBtn
      }
      if (id.startsWith("lanRow:")) {
        const idx = Number.parseInt(id.slice("lanRow:".length), 10)
        return Number.isInteger(idx) && idx >= 0 && idx < Math.min(4, this.discoveredHosts.length)
          ? l.lanRow(idx)
          : null
      }
      return null
    }
    const targetRect = rectById(armed)
    if (!targetRect || !hitTestScreenRect(pt, targetRect, UI3D_HIT_RELEASE_MARGIN_PT)) {
      return null
    }
    return this.activateControl(armed)
  }

  async activateControl(controlId: string): Promise<string | null> {
    if (this.isBusy) return null
    if (controlId === "cmdStrip") {
      this.copyElapsedSec = 0
      this.pressCmd.pos = 1
      this.pressCmd.target = 0
      this.opts.onCopyCommand?.("psi pair")
      return "copyCmd"
    }
    if (controlId === "scanQr") {
      this.inputFocused = false
      this.mode = "scanner"
      this.statusMessage = null
      return "openScanner"
    }
    if (controlId === "connect") {
      this.inputFocused = false
      await this.submitPairLink(this.inputText)
      return "submitInput"
    }
    if (controlId === "lan") {
      this.inputFocused = false
      this.mode = "lanResults"
      this.isBusy = true
      this.statusMessage = "Scanning local network..."
      this.statusIsError = false
      try {
        const hosts = (await this.opts.onDiscoverLan?.()) ?? []
        this.discoveredHosts = hosts
        this.statusMessage = hosts.length === 0 ? "No Macs found on local network" : null
      } finally {
        this.isBusy = false
      }
      return "discoverLan"
    }
    if (controlId === "confirmPair" && this.pendingPreview) {
      this.isBusy = true
      try {
        await this.opts.onRedeemPair?.(this.pendingPreview.rawInput)
      } finally {
        this.isBusy = false
      }
      return "redeemPair"
    }
    if (controlId === "cancel") {
      this.mode = "home"
      this.statusMessage = null
      this.statusIsError = false
      this.pendingPreview = null
      return "cancelSubmode"
    }
    if (controlId === "modalCancel") {
      this.inputFocused = false
      this.opts.onCancelModal?.()
      return "cancelModal"
    }
    if (controlId.startsWith("lanRow:")) {
      const idx = Number.parseInt(controlId.slice("lanRow:".length), 10)
      const host = this.discoveredHosts[idx]
      if (host) {
        this.inputText = host.url
        this.mode = "home"
        this.statusMessage = `Paste pairing code for ${host.hostName}`
        this.statusIsError = false
        return controlId
      }
    }
    return null
  }

  async submitPairLink(raw: string): Promise<boolean> {
    const trimmed = raw.trim()
    if (trimmed.length === 0) {
      this.statusMessage = "Paste a pairing link first"
      this.statusIsError = true
      return false
    }
    if (!this.opts.onSubmitPairInput) {
      this.pendingPreview = {
        hostName: "Studio Mac",
        confirmationCode: "ZX9012",
        rawInput: trimmed
      }
      this.mode = "confirm"
      this.statusMessage = null
      this.statusIsError = false
      return true
    }
    this.isBusy = true
    this.statusMessage = "Checking link..."
    this.statusIsError = false
    try {
      const preview = await this.opts.onSubmitPairInput(trimmed)
      if (preview) {
        this.pendingPreview = preview
        this.mode = "confirm"
        this.statusMessage = null
        this.statusIsError = false
        return true
      }
      this.statusMessage = "Invalid pairing link"
      this.statusIsError = true
      return false
    } catch (err) {
      this.statusMessage = err instanceof Error ? err.message : "Connection failed"
      this.statusIsError = true
      return false
    } finally {
      this.isBusy = false
    }
  }

  private releaseSpringTargets(): void {
    this.pressCmd.target = 0
    this.pressScan.target = 0
    this.pressConn.target = 0
    this.pressLan.target = 0
    this.pressCancel.target = 0
  }
  stepAndBuildSlab(
    widthPt: number,
    heightPt: number,
    dpr: number,
    dtSec: number,
    globals: ThemeGpuGlobals
  ): GpuDrawSlabSnapshot {
    const safeDpr = clampFinite(dpr, 1, 4, 2)
    const dt = clampFinite(dtSec, 0, 0.05, 0)
    this.timeSec = clampFinite(this.timeSec, 0, 1e7, 0) + dt
    this.frameSeq = (this.frameSeq + 1) >>> 0
    if (this.copyElapsedSec >= 0) {
      this.copyElapsedSec += dt
      if (this.copyElapsedSec >= 1.8) this.copyElapsedSec = -1
    }

    this.voiceOpenSpring.target = this.voiceOpen ? 1 : 0
    stepSpring1D(this.pressCmd, dt, this.reducedMotion)
    stepSpring1D(this.pressScan, dt, this.reducedMotion)
    stepSpring1D(this.pressConn, dt, this.reducedMotion)
    stepSpring1D(this.pressLan, dt, this.reducedMotion)
    stepSpring1D(this.pressCancel, dt, this.reducedMotion)
    stepSpring1D(this.voiceOpenSpring, dt, this.reducedMotion)

    const l = this.computeLayout(widthPt, heightPt)
    const fullClip: readonly [number, number, number, number] = [0, 0, l.vw, l.vh]
    const fillPanel: RgbaTuple = [0.02, 0.028, 0.04, 0.96]
    const fillPri: RgbaTuple = [0.032, 0.048, 0.068, 0.98]
    const fillInp: RgbaTuple = [0.012, 0.017, 0.025, 0.96]
    const accent = globals.accentTint
    const ink = globals.inkPrimary
    const muted = globals.inkMuted
    const alert = globals.semAlert
    const anchorY = l.cmdStrip[1]
    const sinkScale = this.reducedMotion ? 0 : 1.5

    const copyMorph =
      this.copyElapsedSec < 0
        ? 0
        : this.reducedMotion
          ? 1
          : Math.min(1, this.copyElapsedSec / 0.18) *
            (1 - Math.max(0, Math.min(1, (this.copyElapsedSec - 1.45) / 0.35)))
    const copyShimmer =
      !this.reducedMotion && this.copyElapsedSec >= 0 && this.copyElapsedSec < 0.6
        ? Math.min(1, this.copyElapsedSec / 0.55)
        : 0

    const instances: Ui3dInstance[] = []
    const glyphs: GlyphQuadInstance[] = []
    const a11yNodes: A11yNodeRect[] = []
    const addInst = (
      rect: readonly [number, number, number, number],
      fillColor: RgbaTuple,
      params: readonly [number, number, number, number],
      extra: readonly [number, number, number, number]
    ) => {
      instances.push({ rect, clipRect: fullClip, fillColor, accentColor: accent, params, extra })
    }
    let labelByteCursor = 0
    const addA11y = (
      rect: readonly [number, number, number, number],
      role: number,
      flags: number,
      nodeId: bigint,
      label: string
    ) => {
      const byteLen = new TextEncoder().encode(label).byteLength
      a11yNodes.push({
        xPt: rect[0],
        yPt: rect[1],
        wPt: rect[2],
        hPt: rect[3],
        role,
        flags,
        labelOffset: labelByteCursor,
        labelLen: byteLen,
        nodeId,
        label
      })
      labelByteCursor += byteLen
    }

    const pushRun = (
      text: string,
      xPt: number,
      yCenterPt: number,
      fontSizePt: number,
      color: RgbaTuple,
      opts?: {
        readonly weight?: number
        readonly isMono?: boolean
        readonly align?: "left" | "center"
        readonly press?: number
        readonly clip?: readonly [number, number, number, number]
      }
    ) => {
      this.glyphAtlas.emitRunQuads(
        {
          text,
          xPt,
          yCenterPt,
          fontSizePt,
          fontWeight: opts?.weight,
          isMono: opts?.isMono,
          align: opts?.align,
          shiftYPt: (opts?.press ?? 0) * sinkScale,
          anchorYPt: anchorY,
          dpr: safeDpr,
          color,
          clipRect: opts?.clip ?? fullClip
        },
        glyphs
      )
    }

    let inputAirlock: InputAirlockRect = {
      xPt: 0,
      yPt: 0,
      wPt: 0,
      hPt: 0,
      cornerRadiusPt: 0,
      fontSizePt: 0,
      flags: 0,
      nodeSlot: 0
    }

    if (this.mode === "home") {
      if (this.isModal) {
        addInst(l.modalCancel, fillPanel, [20, 2, this.pressCancel.pos, 5], [0, 0, 0.55, 0])
        addA11y(l.modalCancel, GPU_A11Y_ROLE_BUTTON, 0, 100n, "Cancel")
        pushRun("Cancel", l.modalCancel[0] + l.modalCancel[2] * 0.5, l.modalCancel[1] + l.modalCancel[3] * 0.5, 14, muted, { weight: 460, align: "center", press: this.pressCancel.pos })
      }
      addA11y([l.cmdStrip[0], l.cmdStrip[1] - 52, 160, 36], GPU_A11Y_ROLE_HEADING, 0, 101n, "Pair")
      pushRun("Pair", l.cmdStrip[0], l.cmdStrip[1] - 32, 28, ink, { weight: 550 })
      addInst(l.cmdStrip, fillPanel, [14, 4, this.pressCmd.pos, 0], [copyMorph, copyShimmer, 0.65, 0])
      addA11y(l.cmdStrip, GPU_A11Y_ROLE_BUTTON, 0, 102n, "Copy command: psi pair")
      pushRun("$", l.cmdStrip[0] + 18, l.cmdStrip[1] + l.cmdStrip[3] * 0.5, 16, muted, { weight: 450, isMono: true, press: this.pressCmd.pos })
      pushRun("psi pair", l.cmdStrip[0] + 36, l.cmdStrip[1] + l.cmdStrip[3] * 0.5, 16, accent, { weight: 450, isMono: true, press: this.pressCmd.pos })

      addInst(l.scanQrBtn, fillPri, [18, 6, this.pressScan.pos, 1], [0, 0, 0.9, 1])
      addA11y(l.scanQrBtn, GPU_A11Y_ROLE_BUTTON, 0, 103n, "Scan QR")
      pushRun("Scan QR", l.scanQrBtn[0] + l.scanQrBtn[2] * 0.5, l.scanQrBtn[1] + l.scanQrBtn[3] * 0.5, 17, ink, { weight: 550, align: "center", press: this.pressScan.pos })

      const foc = this.inputFocused ? 1 : 0
      addInst(l.inputBox, fillInp, [14, 3, 0, 2], [foc, 0, 0.45 + 0.45 * foc, 0])
      inputAirlock = {
        xPt: l.inputBox[0], yPt: l.inputBox[1], wPt: l.inputBox[2], hPt: l.inputBox[3],
        cornerRadiusPt: 14, fontSizePt: 14,
        flags: GPU_AIRLOCK_VISIBLE | (this.inputFocused ? GPU_AIRLOCK_FOCUSED : 0),
        nodeSlot: 104
      }
      addA11y(l.inputBox, GPU_A11Y_ROLE_TEXTFIELD, foc, 104n, "Paste pair link")
      const inputClip: readonly [number, number, number, number] = [l.inputBox[0] + 12, l.inputBox[1], l.inputBox[0] + l.inputBox[2] - 12, l.inputBox[1] + l.inputBox[3]]
      const shownText = this.inputText + this.imeComposingText
      pushRun(shownText || "Paste pair link", l.inputBox[0] + 12, l.inputBox[1] + l.inputBox[3] * 0.5, 14, shownText ? ink : muted, { weight: 460, clip: inputClip })

      addInst(l.connectBtn, fillPri, [14, 4, this.pressConn.pos, 3], [0, 0, 0.72, 0])
      addA11y(l.connectBtn, GPU_A11Y_ROLE_BUTTON, 0, 105n, "Connect")
      pushRun("Connect", l.connectBtn[0] + l.connectBtn[2] * 0.5, l.connectBtn[1] + l.connectBtn[3] * 0.5, 14, ink, { weight: 500, align: "center", press: this.pressConn.pos })

      addInst(l.lanBtn, fillPanel, [14, 4, this.pressLan.pos, 3], [0, 0, 0.55, 0])
      addA11y(l.lanBtn, GPU_A11Y_ROLE_BUTTON, 0, 106n, "Scan network")
      pushRun(this.isBusy ? "Scanning..." : "Scan network", l.lanBtn[0] + l.lanBtn[2] * 0.5, l.lanBtn[1] + l.lanBtn[3] * 0.5, 14, ink, { weight: 500, align: "center", press: this.pressLan.pos })
      if (this.statusMessage) {
        pushRun(this.statusMessage, l.cmdStrip[0] + l.cmdStrip[2] * 0.5, l.lanBtn[1] + l.lanBtn[3] + 22, 13, this.statusIsError ? alert : accent, { weight: 420, align: "center" })
      }
    } else if (this.mode === "scanner") {
      const scanPhase = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(this.timeSec * 2.2)
      addInst(l.qrFrame, fillInp, [22, 5, 0, 4], [scanPhase, this.hasCameraFrame ? 1 : 0, 0.9, 1])
      addA11y(l.qrFrame, GPU_A11Y_ROLE_STATIC_TEXT, 0, 201n, "QR camera viewport")
      pushRun("Scan QR", l.vw * 0.5, l.qrFrame[1] + l.qrFrame[3] * 0.5 - 12, 17, ink, { weight: 550, align: "center" })
      addInst(l.cancelBtn, fillPanel, [18, 4, this.pressCancel.pos, 5], [0, 0, 0.65, 0])
      addA11y(l.cancelBtn, GPU_A11Y_ROLE_BUTTON, 0, 202n, "Cancel")
      pushRun("Cancel", l.cancelBtn[0] + l.cancelBtn[2] * 0.5, l.cancelBtn[1] + l.cancelBtn[3] * 0.5, 14, ink, { weight: 460, align: "center", press: this.pressCancel.pos })
    } else if (this.mode === "confirm") {
      addInst(l.confirmCard, fillPanel, [20, 5, 0, 0], [0, 0, 0.8, 0])
      addA11y(l.confirmCard, GPU_A11Y_ROLE_HEADING, 0, 301n, "Confirm Mac")
      pushRun("Confirm Mac", l.vw * 0.5, l.confirmCard[1] + 34, 14, muted, { weight: 460, align: "center" })
      pushRun(this.pendingPreview?.hostName ?? "Mac", l.vw * 0.5, l.confirmCard[1] + 74, 24, ink, { weight: 560, align: "center" })
      pushRun(this.pendingPreview?.confirmationCode ?? "", l.vw * 0.5, l.confirmCard[1] + 122, 24, accent, { weight: 600, isMono: true, align: "center" })
      addInst(l.confirmPairBtn, fillPri, [18, 6, this.pressScan.pos, 1], [0, 0, 0.92, 1])
      addA11y(l.confirmPairBtn, GPU_A11Y_ROLE_BUTTON, 0, 302n, "Confirm and Pair")
      pushRun("Pair", l.confirmPairBtn[0] + l.confirmPairBtn[2] * 0.5, l.confirmPairBtn[1] + l.confirmPairBtn[3] * 0.5, 17, ink, { weight: 550, align: "center", press: this.pressScan.pos })
      addInst(l.confirmCancelBtn, fillPanel, [16, 4, this.pressCancel.pos, 5], [0, 0, 0.65, 0])
      addA11y(l.confirmCancelBtn, GPU_A11Y_ROLE_BUTTON, 0, 303n, "Cancel")
      pushRun("Cancel", l.confirmCancelBtn[0] + l.confirmCancelBtn[2] * 0.5, l.confirmCancelBtn[1] + l.confirmCancelBtn[3] * 0.5, 14, ink, { weight: 460, align: "center", press: this.pressCancel.pos })
    } else {
      addInst(l.lanCard, fillPanel, [20, 5, 0, 0], [0, 0, 0.78, 0])
      addA11y(l.lanCard, GPU_A11Y_ROLE_HEADING, 0, 400n, "Local Macs")
      pushRun("Local Macs", l.lanCard[0] + 18, l.lanCard[1] + 22, 17, ink, { weight: 550 })
      const maxRows = Math.min(4, this.discoveredHosts.length)
      if (maxRows === 0) {
        pushRun(this.statusMessage ?? "No Macs found", l.vw * 0.5, l.lanCard[1] + l.lanCard[3] * 0.5, 13, muted, { weight: 420, align: "center" })
      } else {
        for (let i = 0; i < maxRows; i += 1) {
          const rr = l.lanRow(i)
          const host = this.discoveredHosts[i]!
          addInst(rr, fillInp, [10, 2, 0, 3], [0, 0, 0.45, 0])
          addA11y(rr, GPU_A11Y_ROLE_BUTTON, 0, BigInt(401 + i), host.hostName)
          pushRun(host.hostName, rr[0] + 10, rr[1] + rr[3] * 0.5, 13, ink, { weight: 500 })
        }
      }
      addInst(l.lanAgainBtn, fillPri, [16, 4, this.pressLan.pos, 3], [0, 0, 0.72, 0])
      addA11y(l.lanAgainBtn, GPU_A11Y_ROLE_BUTTON, 0, 410n, "Scan again")
      pushRun("Scan again", l.lanAgainBtn[0] + l.lanAgainBtn[2] * 0.5, l.lanAgainBtn[1] + l.lanAgainBtn[3] * 0.5, 14, ink, { weight: 500, align: "center", press: this.pressLan.pos })
      addInst(l.lanBackBtn, fillPanel, [16, 4, this.pressCancel.pos, 5], [0, 0, 0.65, 0])
      addA11y(l.lanBackBtn, GPU_A11Y_ROLE_BUTTON, 0, 411n, "Back")
      pushRun("Back", l.lanBackBtn[0] + l.lanBackBtn[2] * 0.5, l.lanBackBtn[1] + l.lanBackBtn[3] * 0.5, 14, ink, { weight: 500, align: "center", press: this.pressCancel.pos })
    }

    // 3D-projected `VoiceScene` (`voice_orb` + 16-bar `dot_scope` matching `voice_scene.coax`)
    if (this.voiceOpen || this.voiceOpenSpring.pos > 0.001) {
      const vp: readonly [number, number] = [l.vw, l.vh]
      const orbScale = Math.max(0.05, Math.min(1.15, this.voiceOpenSpring.pos))
      const orbRect = projectWorldRect([0, 0.22, 0], [0.56 * orbScale, 0.56 * orbScale, 0.56], vp)
      instances.push({
        rect: orbRect,
        clipRect: fullClip,
        fillColor: globals.canvasGround,
        accentColor: accent,
        params: [orbRect[2] * 0.5, 0, 0, 6],
        extra: [this.voiceStateCode, this.voiceRms, this.timeSec, orbScale]
      })
      addA11y(orbRect, GPU_A11Y_ROLE_BUTTON, 0, 900n, "Voice presence orb")

      const scopeRect = projectWorldRect([0, -0.58, 0], [0.76, 0.16, 0.02], vp)
      const barStep = scopeRect[2] / 16
      const barW = Math.max(2, barStep * 0.58)
      for (let i = 0; i < 16; i += 1) {
        const lvl = this.reducedMotion ? 0.25 : Math.max(0.08, Math.min(1, this.voiceBars[i] ?? 0))
        const bh = Math.max(4, scopeRect[3] * lvl)
        const bx = scopeRect[0] + i * barStep + (barStep - barW) * 0.5
        const by = scopeRect[1] + (scopeRect[3] - bh) * 0.5
        instances.push({
          rect: [bx, by, barW, bh],
          clipRect: fullClip,
          fillColor: muted,
          accentColor: accent,
          params: [barW * 0.5, 0, 0, 7],
          extra: [lvl, i / 15, this.voiceRms, orbScale]
        })
      }
      addA11y(scopeRect, GPU_A11Y_ROLE_STATIC_TEXT, 0, 901n, "Voice waveform")
    }

    const staticPause = this.isStaticPauseEligible()
    const dirtyFlags = staticPause
      ? GPU_DIRTY_NEEDS_REDRAW | GPU_DIRTY_STATIC_PAUSE_ELIGIBLE
      : GPU_DIRTY_NEEDS_REDRAW
    const hasInputAirlock = (inputAirlock.flags & GPU_AIRLOCK_VISIBLE) !== 0

    const headerBytes = packGpuDrawSlabHeader(
      {
        instanceCount: instances.length,
        glyphCount: glyphs.length,
        a11yCount: a11yNodes.length,
        hasInputAirlock,
        dirtyFlags,
        frameSeq: this.frameSeq,
        inputAirlock
      },
      this.headerBuf
    )

    return {
      frameSeq: this.frameSeq,
      dirtyFlags,
      hasInputAirlock,
      inputAirlock,
      instances,
      glyphs,
      a11yNodes,
      binaryHeader: headerBytes.slice()
    }
  }
}
// ---- DOM + WebGPU + Tiled Glyph Atlas + Surgical InputAirlock & A11yAirlock Host ----

interface WebGpuAtlasTexture {
  readonly createView: () => unknown
  readonly destroy: () => void
}

interface WebGpuDeviceWithAtlas extends WebGpuDevice {
  readonly createTexture?: (descriptor: {
    readonly label?: string
    readonly size: readonly [number, number, number]
    readonly format: string
    readonly usage: number
  }) => WebGpuAtlasTexture
  readonly createSampler?: (descriptor: {
    readonly label?: string
    readonly magFilter?: "linear" | "nearest"
    readonly minFilter?: "linear" | "nearest"
    readonly addressModeU?: "clamp-to-edge"
    readonly addressModeV?: "clamp-to-edge"
  }) => unknown
  readonly queue: WebGpuDevice["queue"] & {
    readonly writeTexture?: (
      destination: { readonly texture: WebGpuAtlasTexture },
      data: ArrayBufferView,
      dataLayout: { readonly bytesPerRow: number; readonly rowsPerImage: number },
      size: readonly [number, number, number]
    ) => void
  }
}

const GPU_TEXTURE_USAGE_ATLAS = 0x04 | 0x02 // TEXTURE_BINDING | COPY_DST

export interface PureGpuSceneWebHostOptions extends PureGpuPairSceneModelOptions {
  readonly themeId?: UiColorThemeId | undefined
}

export interface MountedPureGpuSceneWebHost {
  readonly root: HTMLElement
  readonly gpuCanvas: HTMLCanvasElement
  readonly textOverlayCanvas: HTMLCanvasElement
  readonly inputAirlock: HTMLTextAreaElement
  readonly a11yContainer: HTMLElement
  readonly controller: PureGpuPairSceneController
  readonly glyphAtlas: PureGpuGlyphAtlas
  readonly renderNow: () => GpuDrawSlabSnapshot
  readonly setInputValue: (text: string) => void
  readonly dispose: () => void
}

export const mountPureGpuSceneWebHost = (
  container: HTMLElement,
  options?: PureGpuSceneWebHostOptions
): MountedPureGpuSceneWebHost => {
  const doc = container.ownerDocument
  const win = doc.defaultView
  const glyphAtlas = options?.glyphAtlas ?? new PureGpuGlyphAtlas(doc)
  const controller = new PureGpuPairSceneController({
    ...options,
    glyphAtlas,
    reducedMotion:
      options?.reducedMotion !== undefined
        ? options.reducedMotion
        : detectPrefersReducedMotion(win)
  })

  const root = doc.createElement("div")
  root.setAttribute("data-coalesce-pure-gpu-host", "pair")
  root.style.position = "relative"
  root.style.width = "100%"
  root.style.height = "100%"
  root.style.minHeight = "640px"
  root.style.backgroundColor = "rgb(0, 0, 0)"
  root.style.overflow = "hidden"
  root.style.userSelect = "none"

  const gpuCanvas = doc.createElement("canvas")
  gpuCanvas.setAttribute("data-coalesce-gpu-slab", "true")
  gpuCanvas.style.position = "absolute"
  gpuCanvas.style.inset = "0"
  gpuCanvas.style.width = "100%"
  gpuCanvas.style.height = "100%"

  const textOverlayCanvas = doc.createElement("canvas")
  textOverlayCanvas.setAttribute("data-coalesce-glyph-layer", "true")
  textOverlayCanvas.style.position = "absolute"
  textOverlayCanvas.style.inset = "0"
  textOverlayCanvas.style.width = "100%"
  textOverlayCanvas.style.height = "100%"
  textOverlayCanvas.style.pointerEvents = "none"

  const inputAirlock = doc.createElement("textarea")
  inputAirlock.setAttribute("data-coalesce-input-airlock", "true")
  inputAirlock.setAttribute("aria-label", "Paste pair link")
  inputAirlock.rows = 1
  inputAirlock.spellcheck = false
  inputAirlock.autocapitalize = "off"
  inputAirlock.autocomplete = "off"
  inputAirlock.style.position = "absolute"
  inputAirlock.style.background = "transparent"
  inputAirlock.style.color = "transparent"
  inputAirlock.style.caretColor = "rgb(107, 195, 216)"
  inputAirlock.style.border = "none"
  inputAirlock.style.outline = "none"
  inputAirlock.style.resize = "none"
  inputAirlock.style.overflow = "hidden"
  inputAirlock.style.padding = "12px"
  inputAirlock.style.margin = "0"
  inputAirlock.style.zIndex = "3"

  const a11yContainer = doc.createElement("div")
  a11yContainer.setAttribute("data-coalesce-a11y-airlock", "true")
  a11yContainer.style.position = "absolute"
  a11yContainer.style.inset = "0"
  a11yContainer.style.pointerEvents = "none"
  a11yContainer.style.zIndex = "2"

  root.appendChild(gpuCanvas)
  root.appendChild(textOverlayCanvas)
  root.appendChild(a11yContainer)
  root.appendChild(inputAirlock)
  container.appendChild(root)

  let disposed = false
  let rafId: number | null = null
  let lastFrameMs = typeof performance !== "undefined" ? performance.now() : 0
  let webGpuDevice: WebGpuDeviceWithAtlas | null = null
  let webGpuCtx: WebGpuCanvasContext | null = null
  let slabPipeline: WebGpuRenderPipeline | null = null
  let glyphPipeline: WebGpuRenderPipeline | null = null
  let voiceOrbPipeline: WebGpuRenderPipeline | null = null
  let dotScopePipeline: WebGpuRenderPipeline | null = null
  let globalsGpuBuf: ReturnType<WebGpuDevice["createBuffer"]> | null = null
  let instancesGpuBuf: ReturnType<WebGpuDevice["createBuffer"]> | null = null
  let instancesGpuCap = 0
  let glyphsGpuBuf: ReturnType<WebGpuDevice["createBuffer"]> | null = null
  let glyphsGpuCap = 0
  let atlasGpuBuf: ReturnType<WebGpuDevice["createBuffer"]> | null = null
  let atlasGpuTex: WebGpuAtlasTexture | null = null
  let uploadedAtlasRev = -1
  let lastFallbackReason: string | null = null

  const globalsCpuBytes = new Uint8Array(THEME_GPU_GLOBALS_STRIDE_BYTES)
  const globalsDataView = new DataView(globalsCpuBytes.buffer)
  const a11yByNodeId = new Map<string, HTMLElement>()

  const measureViewport = () => {
    const rect = root.getBoundingClientRect()
    const w = rect.width > 0 ? rect.width : 420
    const h = rect.height > 0 ? rect.height : 760
    const dpr = Math.max(1, Math.min(4, win?.devicePixelRatio || 1))
    return { w, h, dpr }
  }

  const controlIdForNodeId = (nodeId: bigint): string | null => {
    const mapById: Record<string, string> = {
      "100": "modalCancel",
      "102": "cmdStrip",
      "103": "scanQr",
      "105": "connect",
      "106": "lan",
      "202": "cancel",
      "302": "confirmPair",
      "303": "cancel",
      "410": "lan",
      "411": "cancel"
    }
    return (
      mapById[String(nodeId)] ??
      (nodeId >= 401n && nodeId <= 404n ? `lanRow:${Number(nodeId - 401n)}` : null)
    )
  }

  // In-place A11y reconciliation by `nodeId` so keyboard/screen-reader focus is never lost across frames
  const syncA11yAndAirlockDom = (snap: GpuDrawSlabSnapshot, globals: ThemeGpuGlobals) => {
    const g = globals.canvasGround
    root.style.backgroundColor = `rgb(${Math.round(g[0] * 255)}, ${Math.round(g[1] * 255)}, ${Math.round(g[2] * 255)})`
    const ac = globals.accentTint
    inputAirlock.style.caretColor = `rgb(${Math.round(ac[0] * 255)}, ${Math.round(ac[1] * 255)}, ${Math.round(ac[2] * 255)})`

    const air = snap.inputAirlock
    if (snap.hasInputAirlock) {
      inputAirlock.style.display = "block"
      inputAirlock.style.left = `${air.xPt}px`
      inputAirlock.style.top = `${air.yPt}px`
      inputAirlock.style.width = `${air.wPt}px`
      inputAirlock.style.height = `${air.hPt}px`
      inputAirlock.style.borderRadius = `${air.cornerRadiusPt}px`
      inputAirlock.style.fontSize = `${air.fontSizePt}px`
    } else {
      inputAirlock.style.display = "none"
    }

    const activeIds = new Set<string>()
    for (const node of snap.a11yNodes) {
      if (node.role === GPU_A11Y_ROLE_TEXTFIELD) continue
      const key = String(node.nodeId)
      activeIds.add(key)
      const wantTag =
        node.role === GPU_A11Y_ROLE_HEADING
          ? "H1"
          : node.role === GPU_A11Y_ROLE_BUTTON
            ? "BUTTON"
            : "DIV"
      let el = a11yByNodeId.get(key)
      if (!el || el.tagName !== wantTag) {
        el?.remove()
        const created = doc.createElement(wantTag.toLowerCase())
        if (created instanceof HTMLButtonElement) {
          created.type = "button"
        }
        created.setAttribute("data-node-id", key)
        created.style.position = "absolute"
        created.style.opacity = "0"
        created.style.margin = "0"
        created.style.padding = "0"
        created.style.border = "none"
        created.style.background = "transparent"
        created.style.pointerEvents = "none"
        if (node.role === GPU_A11Y_ROLE_BUTTON) {
          created.addEventListener("click", () => {
            const cid = controlIdForNodeId(node.nodeId)
            if (cid) {
              void controller.activateControl(cid).then(() => scheduleWake())
            }
          })
        }
        a11yByNodeId.set(key, created)
        a11yContainer.appendChild(created)
        el = created
      }
      if (el.textContent !== node.label) el.textContent = node.label
      if (el.getAttribute("aria-label") !== node.label) el.setAttribute("aria-label", node.label)
      el.style.left = `${node.xPt}px`
      el.style.top = `${node.yPt}px`
      el.style.width = `${node.wPt}px`
      el.style.height = `${node.hPt}px`
    }

    for (const [id, existing] of a11yByNodeId) {
      if (!activeIds.has(id)) {
        existing.remove()
        a11yByNodeId.delete(id)
      }
    }
  }

  const initWebGpuIfAvailable = async () => {
    const navGpu = (win?.navigator as unknown as { readonly gpu?: WebGpuNavigatorGpu })?.gpu
    if (!navGpu || typeof navGpu.requestAdapter !== "function") return
    try {
      const adapter = await navGpu.requestAdapter({ powerPreference: "low-power" })
      if (!adapter || disposed) return
      const dev = (await adapter.requestDevice()) as WebGpuDeviceWithAtlas
      if (disposed) {
        dev.destroy()
        return
      }
      const ctx = gpuCanvas.getContext("webgpu" as never) as unknown as WebGpuCanvasContext | null
      if (!ctx) {
        dev.destroy()
        lastFallbackReason = "webgpu-context-unavailable"
        root.setAttribute("data-gpu-fallback-reason", lastFallbackReason)
        return
      }
      const format = navGpu.getPreferredCanvasFormat?.() ?? "bgra8unorm"
      ctx.configure({ device: dev, format, alphaMode: "premultiplied" })

      const mod = dev.createShaderModule({ label: PAIR_SLAB_WGSL_ARTIFACT.moduleId, code: PAIR_SLAB_WGSL })
      const glyphMod = dev.createShaderModule({ label: GLYPH_QUAD_WGSL_ARTIFACT.moduleId, code: GLYPH_QUAD_WGSL })
      const orbMod = dev.createShaderModule({ label: VOICE_ORB_WGSL_ARTIFACT.moduleId, code: VOICE_ORB_WGSL })
      const dotMod = dev.createShaderModule({ label: DOT_SCOPE_WGSL_ARTIFACT.moduleId, code: DOT_SCOPE_WGSL })
      const blendTarget = {
        format,
        blend: {
          color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }
        }
      } as const

      const makePipe = (label: string, module: ReturnType<WebGpuDevice["createShaderModule"]>, vs: string, fs: string) =>
        dev.createRenderPipeline({
          label, layout: "auto",
          vertex: { module, entryPoint: vs },
          fragment: { module, entryPoint: fs, targets: [blendTarget] },
          primitive: { topology: "triangle-list" }
        })
      slabPipeline = makePipe("PureGpuPairSlabPipeline", mod, "pair_slab_vs", "pair_slab_fs")
      glyphPipeline = makePipe("PureGpuGlyphQuadPipeline", glyphMod, "glyph_quad_vs", "glyph_quad_fs")
      voiceOrbPipeline = makePipe("PureGpuVoiceOrbPipeline", orbMod, "voice_orb_vs", "voice_orb_fs")
      dotScopePipeline = makePipe("PureGpuDotScopePipeline", dotMod, "dot_scope_vs", "dot_scope_fs")
      globalsGpuBuf = dev.createBuffer({
        label: "ThemeGpuGlobals",
        size: THEME_GPU_GLOBALS_STRIDE_BYTES,
        usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      })
      atlasGpuBuf = dev.createBuffer({
        label: "PureGpuGlyphAtlasStorage",
        size: glyphAtlas.sizePx * glyphAtlas.sizePx * 4,
        usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
      })
      if (typeof dev.createTexture === "function") {
        atlasGpuTex = dev.createTexture({
          label: "PureGpuGlyphAtlasTex",
          size: [glyphAtlas.sizePx, glyphAtlas.sizePx, 1],
          format: "rgba8unorm",
          usage: GPU_TEXTURE_USAGE_ATLAS
        })
      }
      webGpuDevice = dev
      webGpuCtx = ctx
      scheduleWake()
    } catch (err) {
      lastFallbackReason = err instanceof Error ? err.message : "webgpu-init-fallback"
      root.setAttribute("data-gpu-fallback-reason", lastFallbackReason)
    }
  }

  const renderNow = (): GpuDrawSlabSnapshot => {
    const { w, h, dpr } = measureViewport()
    const physW = Math.max(1, Math.round(w * dpr))
    const physH = Math.max(1, Math.round(h * dpr))
    if (gpuCanvas.width !== physW || gpuCanvas.height !== physH) {
      gpuCanvas.width = physW
      gpuCanvas.height = physH
    }
    if (textOverlayCanvas.width !== physW || textOverlayCanvas.height !== physH) {
      textOverlayCanvas.width = physW
      textOverlayCanvas.height = physH
    }

    const nowMs = typeof performance !== "undefined" ? performance.now() : lastFrameMs + 16
    const dtSec = Math.max(0.001, Math.min(0.05, (nowMs - lastFrameMs) / 1000))
    lastFrameMs = nowMs

    const globals = resolveThemeGpuGlobals({
      themeId: options?.themeId ?? "psionic",
      element: root,
      widthPhysical: physW,
      heightPhysical: physH,
      dpr,
      timeSec: nowMs / 1000,
      deltaSec: dtSec,
      reducedMotion: controller.reducedMotion,
      voiceEnergy: controller.voiceRms
    })
    packThemeGpuGlobals(globals, globalsDataView)

    const snap = controller.stepAndBuildSlab(w, h, dpr, dtSec, globals)
    syncA11yAndAirlockDom(snap, globals)

    if (webGpuDevice && webGpuCtx && slabPipeline && globalsGpuBuf && snap.instances.length > 0) {
      const packed = packUi3dInstances(snap.instances)
      if (!instancesGpuBuf || instancesGpuCap < packed.byteLength) {
        instancesGpuBuf?.destroy()
        instancesGpuCap = Math.max(packed.byteLength, 16 * UI3D_INSTANCE_STRIDE_BYTES)
        instancesGpuBuf = webGpuDevice.createBuffer({
          label: "Ui3dInstances",
          size: instancesGpuCap,
          usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
        })
      }
      webGpuDevice.queue.writeBuffer(globalsGpuBuf, 0, globalsCpuBytes)
      webGpuDevice.queue.writeBuffer(instancesGpuBuf, 0, packed)

      let glyphReady = false
      if (glyphPipeline && atlasGpuBuf && snap.glyphs.length > 0) {
        if (uploadedAtlasRev !== glyphAtlas.atlasRevision) {
          const pixels = glyphAtlas.consumeRgbaPixels()
          webGpuDevice.queue.writeBuffer(atlasGpuBuf, 0, pixels)
          if (atlasGpuTex && typeof webGpuDevice.queue.writeTexture === "function") {
            webGpuDevice.queue.writeTexture(
              { texture: atlasGpuTex },
              pixels,
              { bytesPerRow: glyphAtlas.sizePx * 4, rowsPerImage: glyphAtlas.sizePx },
              [glyphAtlas.sizePx, glyphAtlas.sizePx, 1]
            )
          }
          uploadedAtlasRev = glyphAtlas.atlasRevision
        }
        const packedGlyphs = packGlyphQuadInstances(snap.glyphs)
        if (!glyphsGpuBuf || glyphsGpuCap < packedGlyphs.byteLength) {
          glyphsGpuBuf?.destroy()
          glyphsGpuCap = Math.max(packedGlyphs.byteLength, 64 * GLYPH_QUAD_INSTANCE_STRIDE_BYTES)
          glyphsGpuBuf = webGpuDevice.createBuffer({
            label: "GlyphQuadInstances",
            size: glyphsGpuCap,
            usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
          })
        }
        webGpuDevice.queue.writeBuffer(glyphsGpuBuf, 0, packedGlyphs)
        glyphReady = true
      }

      const enc = webGpuDevice.createCommandEncoder?.({ label: "PureGpuPairPass" })
      if (enc) {
        const g = globals.canvasGround
        const pass = enc.beginRenderPass({
          colorAttachments: [
            {
              view: webGpuCtx.getCurrentTexture().createView(),
              clearValue: { r: g[0], g: g[1], b: g[2], a: 1 },
              loadOp: "clear",
              storeOp: "store"
            }
          ]
        })
        const bg = webGpuDevice.createBindGroup({
          layout: slabPipeline.getBindGroupLayout?.(0),
          entries: [
            { binding: 0, resource: { buffer: globalsGpuBuf } },
            { binding: 1, resource: { buffer: instancesGpuBuf } }
          ]
        })
        const voiceOrbIdx = snap.instances.findIndex((inst) => Math.round(inst.params[3]) === 6)
        const baseSlabCount = voiceOrbIdx >= 0 ? voiceOrbIdx : snap.instances.length
        if (baseSlabCount > 0) {
          pass.setPipeline(slabPipeline)
          pass.setBindGroup(0, bg)
          pass.draw(6, baseSlabCount, 0, 0)
        }
        if (voiceOrbIdx >= 0 && voiceOrbPipeline) {
          const orbBg = webGpuDevice.createBindGroup({
            layout: voiceOrbPipeline.getBindGroupLayout?.(0),
            entries: [
              { binding: 0, resource: { buffer: globalsGpuBuf } },
              { binding: 1, resource: { buffer: instancesGpuBuf } }
            ]
          })
          pass.setPipeline(voiceOrbPipeline)
          pass.setBindGroup(0, orbBg)
          pass.draw(6, 1, 0, voiceOrbIdx)
        }
        const dotCount = voiceOrbIdx >= 0 ? Math.max(0, snap.instances.length - (voiceOrbIdx + 1)) : 0
        if (dotCount > 0 && dotScopePipeline) {
          const dotBg = webGpuDevice.createBindGroup({
            layout: dotScopePipeline.getBindGroupLayout?.(0),
            entries: [
              { binding: 0, resource: { buffer: globalsGpuBuf } },
              { binding: 1, resource: { buffer: instancesGpuBuf } }
            ]
          })
          pass.setPipeline(dotScopePipeline)
          pass.setBindGroup(0, dotBg)
          pass.draw(6, dotCount, 0, voiceOrbIdx + 1)
        }
        if (glyphReady && glyphPipeline && glyphsGpuBuf && atlasGpuBuf) {
          const glyphBg = webGpuDevice.createBindGroup({
            layout: glyphPipeline.getBindGroupLayout?.(0),
            entries: [
              { binding: 0, resource: { buffer: globalsGpuBuf } },
              { binding: 1, resource: { buffer: glyphsGpuBuf } },
              { binding: 2, resource: { buffer: atlasGpuBuf } }
            ]
          })
          pass.setPipeline(glyphPipeline)
          pass.setBindGroup(0, glyphBg)
          pass.draw(6, snap.glyphs.length, 0, 0)
          textOverlayCanvas.style.display = "none"
        } else {
          paintFallbackSlabAndAtlas2D({
            textOverlayCanvas, glyphAtlas, snap,
            canvasGround: globals.canvasGround, reducedMotion: controller.reducedMotion,
            w, h, dpr, paintSlab: false
          })
        }
        pass.end()
        webGpuDevice.queue.submit([enc.finish()])
      }
    } else {
      paintFallbackSlabAndAtlas2D({
        textOverlayCanvas, glyphAtlas, snap,
        canvasGround: globals.canvasGround, reducedMotion: controller.reducedMotion,
        w, h, dpr, paintSlab: true
      })
    }

    return snap
  }

  const tick = () => {
    rafId = null
    if (disposed || doc.hidden) return
    const snap = renderNow()
    if ((snap.dirtyFlags & GPU_DIRTY_STATIC_PAUSE_ELIGIBLE) === 0) {
      rafId = win?.requestAnimationFrame(tick) ?? null
    }
  }

  const scheduleWake = () => {
    if (disposed) return
    if (rafId === null && win?.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(tick)
    } else if (!win?.requestAnimationFrame) {
      renderNow()
    }
  }

  const toLocalPt = (ev: MouseEvent | PointerEvent): readonly [number, number] => {
    const r = root.getBoundingClientRect()
    return [ev.clientX - r.left, ev.clientY - r.top]
  }

  gpuCanvas.addEventListener("pointerdown", (ev) => {
    const { w, h } = measureViewport()
    const act = controller.pointerDown(toLocalPt(ev), w, h)
    if (act === "focusInput") {
      inputAirlock.focus()
    } else if (act === "blurInput") {
      inputAirlock.blur()
    }
    scheduleWake()
  })

  gpuCanvas.addEventListener("pointerup", (ev) => {
    const { w, h } = measureViewport()
    void controller.pointerUp(toLocalPt(ev), w, h).then(() => scheduleWake())
  })

  inputAirlock.addEventListener("focus", () => {
    controller.inputFocused = true
    scheduleWake()
  })
  inputAirlock.addEventListener("blur", () => {
    controller.inputFocused = false
    scheduleWake()
  })
  inputAirlock.addEventListener("compositionupdate", (ev) => {
    controller.imeComposingText = ev.data ?? ""
    scheduleWake()
  })
  inputAirlock.addEventListener("compositionend", () => {
    controller.imeComposingText = ""
    controller.inputText = inputAirlock.value
    scheduleWake()
  })
  inputAirlock.addEventListener("input", () => {
    controller.inputText = inputAirlock.value
    scheduleWake()
  })
  inputAirlock.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.isComposing) {
      ev.preventDefault()
      inputAirlock.blur()
      void controller.submitPairLink(controller.inputText).then(() => scheduleWake())
    }
  })

  const onVisibilityChange = () => {
    if (!doc.hidden) {
      lastFrameMs = typeof performance !== "undefined" ? performance.now() : lastFrameMs
      scheduleWake()
    }
  }
  doc.addEventListener("visibilitychange", onVisibilityChange)

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          scheduleWake()
        })
      : null
  resizeObserver?.observe(root)

  const mediaQuery =
    options?.reducedMotion === undefined && typeof win?.matchMedia === "function"
      ? win.matchMedia("(prefers-reduced-motion: reduce)")
      : null
  const onReducedMotionChange = (ev: MediaQueryListEvent) => {
    controller.reducedMotion = ev.matches
    scheduleWake()
  }
  mediaQuery?.addEventListener?.("change", onReducedMotionChange)

  const unsubTheme = subscribeThemeGpuGlobals(() => scheduleWake(), { element: root })
  void initWebGpuIfAvailable()
  renderNow()

  return {
    root,
    gpuCanvas,
    textOverlayCanvas,
    inputAirlock,
    a11yContainer,
    controller,
    glyphAtlas,
    renderNow,
    setInputValue: (text: string) => {
      inputAirlock.value = text
      controller.inputText = text
      renderNow()
    },
    dispose: () => {
      disposed = true
      if (rafId !== null && win?.cancelAnimationFrame) {
        win.cancelAnimationFrame(rafId)
      }
      doc.removeEventListener("visibilitychange", onVisibilityChange)
      resizeObserver?.disconnect()
      mediaQuery?.removeEventListener?.("change", onReducedMotionChange)
      unsubTheme()
      globalsGpuBuf?.destroy()
      instancesGpuBuf?.destroy()
      glyphsGpuBuf?.destroy()
      atlasGpuBuf?.destroy()
      atlasGpuTex?.destroy()
      webGpuCtx?.unconfigure?.()
      webGpuDevice?.destroy()
      a11yByNodeId.clear()
      root.remove()
    }
  }
}
