// Firm reason: 6 (Qwen4-35B-A3B Effect 3D Subsystems 1 & 2: 4-Stream Wide Residual Hyper-Connections + Layer-1 Zero-VRAM 20B PLE N-Gram Table).
import { Effect, Scope } from "effect"
import {
  BarSpectrum,
  BoxGeometry,
  DataConduit,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  GridPlane,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  MonolithBox,
  TensorMatrix,
  World,
  clamp,
  createDataPacketStream,
  type BarSpectrumHandle,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type GridPlaneController,
  type InstancedBatch,
  type MonolithHandle,
  type RgbaTuple,
  type TensorMatrixHandle
} from "@openagentsinc/effect-3d"
import {
  QWEN4_ARCH_CONSTANTS,
  type Qwen4InferenceTelemetryFrame
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { hashStepSeed, type Qwen4SelectableEntity } from "./types.ts"

const HC_STREAM_X: readonly [number, number, number, number] = [-0.96, -0.32, 0.32, 0.96]
const TRUNK_START_Z = 7.4
const TRUNK_END_Z = -7.4
const PLE_ORIGIN_X = -5.0
const PLE_ORIGIN_Z = 4.6
const PLE_CONV_TAPS = 4
const LM_HEAD_BARS = 16

export interface TrunkAndPleHandle {
  readonly grid: GridPlaneController
  readonly packetStream: DataPacketStreamHandle
  readonly entities: ReadonlyArray<Qwen4SelectableEntity>
  readonly update: (
    frame: Qwen4InferenceTelemetryFrame,
    elapsed: number,
    dt: number,
    monochrome: boolean,
    selectedKey: string | null
  ) => void
}

/**
 * Builds:
 * 1) Infinite GridPlane + pulse-ringemitter
 * 2) Subsystem 1: 4-Stream Wide Residual Hyper-Connections (`HC = 4`, `lowrank = 256`, `8,192`-dim trunk)
 *    with Embed (`248,320 -> 4×2048`), 4 parallel stream ribbons, 10 low-rank SiLU cross-mix bridges,
 *    `hc_head` collapse, and untied `248,320` BPE `lm_head` `<BarSpectrum>`.
 * 3) Subsystem 2: Layer-1 (`blk.1`) Zero-VRAM Disk-Mapped 20B PLE N-Gram Table (`13.4 GB` host `mmap`,
 *    `10M × (16 × 128)`, `0 MB` GPU VRAM) streaming `8 KB/tok` into `blk.1` BEFORE attention, with
 *    signed-sqrt RMS gate + dilated `conv1d(k=4, d=3, hist=9)` temporal mixer.
 */
export const buildTrunkAndPleSubsystems = (): Effect.Effect<
  TrunkAndPleHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    let gridRef: GridPlaneController | null = null
    yield* GridPlane({
      minorSpacing: 1.0,
      majorEvery: 4,
      fogStart: 22,
      fogEnd: 62,
      maxPulseRings: 12,
      autoAnimate: true,
      ref: (c) => {
        gridRef = c
      }
    })
    const grid = gridRef!

    const packetStream = yield* createDataPacketStream({
      capacity: 512,
      label: "qwen4.packets",
      autoAnimate: true
    })

    // Embed prism: 248,320 BPE -> 4 x 2048 wide residual streams
    const embedBox: MonolithHandle = yield* MonolithBox({
      size: [2.5, 0.72, 0.78],
      position: [0, 0.36, TRUNK_START_Z + 0.55],
      cutCorners: true,
      edgeLight: 0.92
    })

    // 4 parallel 2048-dim stream ribbons (HC = 4 -> 8,192-dim wide residual trunk)
    const hcConduits: Array<DataConduitHandle> = []
    for (let s = 0; s < QWEN4_ARCH_CONSTANTS.hcStreams; s += 1) {
      const x = HC_STREAM_X[s]!
      const conduit = yield* DataConduit({
        id: `qwen4.hc.stream.${s}`,
        from: [x, 1.12, TRUNK_START_Z],
        to: [x, 1.12, TRUNK_END_Z],
        pathKind: "manhattan",
        elevationY: 1.12 + (s % 2) * 0.08,
        state: "active",
        corePx: 1.15,
        glowPx: 4.4,
        light: 1.05,
        packetStream,
        packetRate: 1.4,
        packetShape: s % 2 === 0 ? "diamond" : "chevron",
        packetSpeed: 4.8,
        packetSize: 0.14
      })
      hcConduits.push(conduit)
    }

    // 10 low-rank SiLU cross-mix bridges (8192 -> 256 -> 8192) across the 4 HC streams
    const hcAnchor = yield* world.spawnScoped({
      transform: { position: [0, 1.16, 0] }
    })
    const bridgeGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const bridgeGpuBuf = yield* gpu.createInstanceBuffer(
      "qwen4.hc.lowrank-bridges.gpu",
      QWEN4_ARCH_CONSTANTS.hybridRepeats
    )
    const bridgeBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "qwen4.hc.lowrank-bridges",
      geometryHandleId: bridgeGeom.id,
      capacity: QWEN4_ARCH_CONSTANTS.hybridRepeats,
      gpuBufferHandleId: bridgeGpuBuf.id
    })
    for (let r = 0; r < QWEN4_ARCH_CONSTANTS.hybridRepeats; r += 1) {
      const z = TRUNK_START_Z - 0.7 - r * 1.42
      bridgeBatch.setInstanceTransform(r, 0, 1.18, z, 0, 0, 0, 2.25, 0.07, 0.14)
      bridgeBatch.setInstanceColor(r, 0.22, 0.85, 0.85, 0.9, 0.85)
      bridgeBatch.setInstanceState(r, 0.75, INSTANCE_FLAG_UNLIT, hcAnchor.id)
    }
    bridgeBatch.setCount(QWEN4_ARCH_CONSTANTS.hybridRepeats)

    // hc_head collapse -> untied 248,320 BPE lm_head spectrum
    const hcHeadBox: MonolithHandle = yield* MonolithBox({
      size: [2.4, 0.68, 0.72],
      position: [0, 0.34, TRUNK_END_Z - 0.5],
      cutCorners: true,
      edgeLight: 0.95
    })

    const lmHeadSpectrum: BarSpectrumHandle = yield* BarSpectrum({
      maxBars: LM_HEAD_BARS,
      layout: "semicircle",
      radius: 1.55,
      barWidth: 0.16,
      barDepth: 0.16,
      maxBarHeight: 1.65,
      thresholdValue: 0.2,
      position: [0, 0.04, TRUNK_END_Z - 2.1],
      label: "qwen4.untied-lm-head"
    })

    // Subsystem 2: Layer-1 (blk.1) Zero-VRAM Disk-Mapped 20B PLE N-Gram Table
    const pleVault: MonolithHandle = yield* MonolithBox({
      size: [3.2, 0.56, 3.2],
      position: [PLE_ORIGIN_X, 0.28, PLE_ORIGIN_Z],
      cutCorners: true,
      interiorFill: 0.88,
      edgeLight: 1.05
    })

    const pleTableMatrix: TensorMatrixHandle = yield* TensorMatrix({
      rows: 16,
      cols: 16,
      tileWidth: 0.13,
      tileDepth: 0.13,
      gap: 0.03,
      maxElevation: 0.42,
      position: [PLE_ORIGIN_X, 0.58, PLE_ORIGIN_Z],
      label: "qwen4.ple.ngram-mmap"
    })

    // Dilated conv1d(k=4, d=3, hist=9) temporal bars + signed-sqrt RMS gate plinth
    const pleConvGpuBuf = yield* gpu.createInstanceBuffer("qwen4.ple.conv1d.gpu", PLE_CONV_TAPS)
    const pleConvBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "qwen4.ple.conv1d",
      geometryHandleId: bridgeGeom.id,
      capacity: PLE_CONV_TAPS,
      gpuBufferHandleId: pleConvGpuBuf.id
    })
    for (let k = 0; k < PLE_CONV_TAPS; k += 1) {
      const cx = PLE_ORIGIN_X + 2.05 + k * 0.26
      pleConvBatch.setInstanceTransform(k, cx, 0.36, PLE_ORIGIN_Z + 0.9, 0, 0, 0, 0.16, 0.72, 0.16)
      pleConvBatch.setInstanceColor(k, 0.22, 0.85, 0.85, 1, 0.9)
      pleConvBatch.setInstanceState(k, 0.8, INSTANCE_FLAG_UNLIT, pleVault.entityId)
    }
    pleConvBatch.setCount(PLE_CONV_TAPS)

    // 8 KB/tok host-mmap gather conduit into Layer 1 (blk.1 at z ≈ +6.42) BEFORE attention
    const blk1Z = TRUNK_START_Z - 0.98
    const pleConduit: DataConduitHandle = yield* DataConduit({
      id: "qwen4.ple.to-blk1",
      from: [PLE_ORIGIN_X + 1.6, 0.72, PLE_ORIGIN_Z],
      to: [-1.15, 0.88, blk1Z],
      pathKind: "bezier",
      arcHeight: 1.05,
      state: "active",
      corePx: 1.35,
      glowPx: 5.0,
      light: 1.25,
      packetStream,
      packetRate: 2.2,
      packetShape: "square",
      packetSpeed: 4.2,
      packetSize: 0.16
    })

    const logitBuf = new Float32Array(LM_HEAD_BARS)
    let lastPulseSeq = -1
    let lastPhase = "idle"

    const entities: ReadonlyArray<Qwen4SelectableEntity> = [
      {
        key: "qwen4:hc_streams",
        entityId: hcAnchor.id,
        focusId: "hc_streams",
        label: "4-STREAM WIDE HC TRUNK",
        anchor: [0, 1.45, 0.8],
        bounds: {
          entityId: hcAnchor.id,
          min: [-1.35, 0.75, TRUNK_END_Z - 0.9],
          max: [1.35, 1.55, TRUNK_START_Z + 0.9],
          label: "4-STREAM WIDE HC TRUNK"
        },
        summarize: (f) => ({
          subtitle: "HC=4 · 4x2048=8192 TRUNK · LOWRANK=256",
          line1: `HC_MIX 1/4*SUM(RMS*SIG) · ${f.metrics.decodeTokPerSec.toFixed(1)} TOK/S`,
          line2: `UNTIED 248,320 BPE LM_HEAD · $0.00 USD`
        })
      },
      {
        key: "qwen4:lm_head",
        entityId: lmHeadSpectrum.entity.id,
        focusId: "hc_streams",
        label: "UNTIED 248,320 LM_HEAD",
        anchor: [0, 1.25, TRUNK_END_Z - 2.1],
        bounds: {
          entityId: lmHeadSpectrum.entity.id,
          min: [-1.8, 0, TRUNK_END_Z - 3.6],
          max: [1.8, 1.9, TRUNK_END_Z - 0.1],
          label: "UNTIED 248,320 LM_HEAD"
        },
        summarize: (f) => ({
          subtitle: "HC_HEAD COLLAPSE -> 248,320 LOGITS",
          line1: `OUT ${f.metrics.completionTokens} TOK · THINK ${f.metrics.reasoningTokens} TOK`,
          line2: f.metrics.latestTokenPreview
            ? `TOKEN "${f.metrics.latestTokenPreview.slice(0, 14)}"`
            : "TOP-K=20 · TOP-P=0.95"
        })
      },
      {
        key: "qwen4:ple_ngram",
        entityId: pleVault.entityId,
        focusId: "ple_ngram",
        layerIndex: 1,
        label: "0-VRAM 20B PLE N-GRAM",
        anchor: [PLE_ORIGIN_X, 1.35, PLE_ORIGIN_Z],
        bounds: {
          entityId: pleVault.entityId,
          min: [PLE_ORIGIN_X - 1.8, 0, PLE_ORIGIN_Z - 1.8],
          max: [PLE_ORIGIN_X + 3.0, 1.5, PLE_ORIGIN_Z + 1.8],
          label: "0-VRAM 20B PLE N-GRAM"
        },
        summarize: (f) => ({
          subtitle: `BLK.1 PRE-ATTN · ${(f.hardware.pleMmapMb / 1024).toFixed(1)} GB MMAP · 0 MB VRAM`,
          line1: `8 KB/TOK GATHER · ${(f.metrics.pleStreamedKb / 1024).toFixed(2)} MB STREAMED`,
          line2: "SIGN-SQRT GATE + DILATED CONV1D(K=4,D=3,H=9)"
        })
      }
    ]

    const update: TrunkAndPleHandle["update"] = (
      frame,
      elapsed,
      _dt,
      monochrome,
      selectedKey
    ) => {
      const isBusy =
        frame.phase === "prefill" ||
        frame.phase === "reasoning" ||
        frame.phase === "streaming" ||
        frame.phase === "tool_call" ||
        frame.phase === "verifying"
      const accent: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const speedBoost = isBusy
        ? clamp(1.0 + frame.metrics.decodeTokPerSec / 32, 1.15, 3.6)
        : 0.38

      // Trigger Grid pulse ring on phase transitions or fresh live tokens
      if (frame.phase !== lastPhase || (isBusy && frame.seq !== lastPulseSeq && frame.seq % 4 === 0)) {
        lastPhase = frame.phase
        lastPulseSeq = frame.seq
        grid.triggerPulseRing(0, 0, accent, {
          startRadius: 0.9,
          endRadius: 13.5,
          durationSec: 1.55,
          initialAlpha: isBusy ? 0.52 : 0.26
        })
      }

      const hcSelected = selectedKey === "qwen4:hc_streams" || selectedKey === "qwen4:lm_head"
      embedBox.setHighlighted(hcSelected)
      hcHeadBox.setHighlighted(hcSelected)
      embedBox.setEdgeLight(isBusy ? 1.2 : 0.78)
      hcHeadBox.setEdgeLight(isBusy ? 1.25 : 0.8)

      for (let s = 0; s < hcConduits.length; s += 1) {
        const c = hcConduits[s]!
        c.setState(frame.phase === "error" ? "error" : isBusy ? "active" : "idle")
        c.setPulsePhase((elapsed * speedBoost + s * 0.25) % 1)
      }

      // Animate 10 low-rank SiLU cross-mix bridges (hc_mix + 2*sigmoid(alpha_s))
      for (let r = 0; r < QWEN4_ARCH_CONSTANTS.hybridRepeats; r += 1) {
        const z = TRUNK_START_Z - 0.7 - r * 1.42
        const wave = 0.5 + 0.5 * Math.sin(elapsed * (isBusy ? 5.2 : 1.4) - r * 0.55)
        const gateAlpha = 0.65 + 0.75 * wave
        const flags = hcSelected
          ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
          : INSTANCE_FLAG_UNLIT
        bridgeBatch.setInstanceTransform(
          r,
          0,
          1.18 + wave * 0.04,
          z,
          0,
          0,
          0,
          2.25,
          0.06 + wave * 0.04,
          0.14
        )
        bridgeBatch.setInstanceColor(
          r,
          accent[0],
          accent[1],
          accent[2],
          0.88,
          isBusy ? gateAlpha : 0.5
        )
        bridgeBatch.setInstanceState(r, wave, flags, hcAnchor.id)
      }

      // Untied 248,320 BPE lm_head top-16 candidate distribution
      const tokSeed =
        frame.metrics.promptTokens + frame.metrics.completionTokens * 7 + Math.floor(elapsed * (isBusy ? 8 : 1))
      let sum = 0
      for (let i = 0; i < LM_HEAD_BARS; i += 1) {
        const raw = ((hashStepSeed(tokSeed, i + 11) % 1000) / 1000) * Math.exp(-i * 0.22)
        const v = Math.max(0.04, raw)
        logitBuf[i] = v
        sum += v
      }
      if (sum > 0) {
        for (let i = 0; i < LM_HEAD_BARS; i += 1) {
          logitBuf[i] = clamp((logitBuf[i]! / sum) * 2.1, 0.05, 1.0)
        }
      }
      lmHeadSpectrum.updateBars(logitBuf, 0, 0.2, LM_HEAD_BARS)

      // Subsystem 2: Layer-1 Zero-VRAM PLE N-Gram Table (8 KB/tok bigram + trigram gather)
      const pleSelected = selectedKey === "qwen4:ple_ngram"
      pleVault.setHighlighted(pleSelected)
      pleVault.setEdgeLight(isBusy ? 1.28 : 0.86)
      pleConduit.setState(isBusy ? "active" : "idle")
      pleConduit.setPulsePhase((elapsed * speedBoost * 1.2) % 1)

      pleTableMatrix.stepWavefront(elapsed * (isBusy ? 1.6 : 0.45), "gemv", {
        speed: isBusy ? 2.4 : 0.6,
        accentMix: monochrome ? 0 : 0.65
      })
      const bigramRow = hashStepSeed(tokSeed, 101) % 16
      const trigramCol = hashStepSeed(tokSeed, 202) % 16
      pleTableMatrix.setHighlightBand("row", bigramRow, 1, 0.95)
      pleTableMatrix.setTileGrid(bigramRow, trigramCol, 1.0, 0, 1.0, "accent")

      // Dilated conv1d(k=4, d=3, hist=9) + signed-sqrt RMS gate
      for (let k = 0; k < PLE_CONV_TAPS; k += 1) {
        const cx = PLE_ORIGIN_X + 2.05 + k * 0.26
        const signedS = Math.sin(elapsed * (isBusy ? 4.4 : 1.1) - k * 0.9)
        const signedSqrt = Math.sign(signedS) * Math.sqrt(Math.abs(signedS))
        const gateW = 1 / (1 + Math.exp(-2.2 * signedSqrt))
        const h = 0.24 + gateW * 0.78
        const flags = pleSelected
          ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
          : INSTANCE_FLAG_UNLIT
        pleConvBatch.setInstanceTransform(k, cx, h * 0.5, PLE_ORIGIN_Z + 0.9, 0, 0, 0, 0.16, h, 0.16)
        pleConvBatch.setInstanceColor(
          k,
          accent[0],
          accent[1],
          accent[2],
          0.95,
          0.55 + gateW * 0.85
        )
        pleConvBatch.setInstanceState(k, gateW, flags, pleVault.entityId)
      }
    }

    return {
      grid,
      packetStream,
      entities,
      update
    }
  })
