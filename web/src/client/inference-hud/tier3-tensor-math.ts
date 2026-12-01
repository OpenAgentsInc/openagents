import { Effect, Scope } from "effect"
import {
  BarSpectrum,
  BoxGeometry,
  CONDUIT_ERROR_RGBA,
  ExpertField,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  TensorMatrix,
  World,
  clamp,
  type BarSpectrumHandle,
  type Effect3dError,
  type ExpertFieldHandle,
  type InstancedBatch,
  type RgbaTuple,
  type StrokeBatch,
  type TensorMatrixHandle,
  type TensorWavefrontMode
} from "../../../packages/effect-3d/index.ts"
import type { InferenceTelemetryFrame } from "../../shared/inference-telemetry.ts"
import type { SelectableEntityDescriptor } from "./store.ts"

const ZONE_X = -26.0
const ZONE_Z = -24.0
const DSPARK_MAX_DRAFT = 8
const LOGIT_MAX_BARS = 16
const DIM_RGBA: RgbaTuple = [0.42, 0.42, 0.42, 1.0]

export interface Tier3TensorMathHandle {
  readonly entities: ReadonlyArray<SelectableEntityDescriptor>
  readonly update: (
    frame: InferenceTelemetryFrame | null,
    elapsed: number,
    dt: number,
    monochrome: boolean
  ) => void
  readonly setSelectedKey: (key: string | null) => void
}

/**
 * Tier 3 (`3 · TENSOR MATH`): Lowest-Level Silicon & Kernel Microscope.
 *
 * Placed in its own clean adjacent Grid zone around `(-26, 0, -24)`:
 * 1. `<TensorMatrix>` (`16×16` MMA compute tiles — `IQ4_NL`/`Q8_0`/`NVFP4`/`MXFP8`):
 *    shifts dynamically between 2D Prefill GEMM wavefronts (`phase === "prefill"`) and
 *    1D Decode GEMV sweeps (`phase === "streaming" | "reasoning"`).
 * 2. `<ExpertField>` (`16×8 = 128` sparse MoE plinth grid):
 *    lights exact top-8 `tensorProbe.moeSample.expertIds` & `expertWeights` with Bézier routing
 *    arcs and persistence heatmap (or deterministic telemetry-driven schematic when null).
 * 3. DSpark Speculative Drafter vs. Target Verification horizontal track (`K = 1..8`):
 *    draft ghost monoliths snapped bright on accept, flashing fault on first rejection,
 *    driven directly by `tensorProbe.dsparkStep`.
 * 4. `<BarSpectrum>` (Top-8/16 Logit Sampler Telescope):
 *    driven by `tensorProbe.logitsTopK` (candidates + `entropyBits` + `top_p` cutoff plane + lock).
 */
export const buildTier3TensorMath = (): Effect.Effect<
  Tier3TensorMathHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    // 1. Quantized Weight & MMA Compute Tile Engine (`16×16` tiles)
    const tensorMatrix: TensorMatrixHandle = yield* TensorMatrix({
      rows: 16,
      cols: 16,
      tileWidth: 0.16,
      tileDepth: 0.16,
      gap: 0.035,
      maxElevation: 0.46,
      position: [ZONE_X - 3.2, 0.04, ZONE_Z + 2.2],
      label: "ihud.t3.tensor-matrix"
    })

    // 2. 16×8 = 128-Expert Sparse MoE Router Field
    const expertField: ExpertFieldHandle = yield* ExpertField({
      rows: 16,
      cols: 8,
      cellSpacingX: 0.28,
      cellSpacingZ: 0.28,
      pillarWidth: 0.18,
      maxHeight: 1.6,
      routerOrigin: [-2.45, 1.5, 0],
      gatherTarget: [2.45, 1.4, 0],
      position: [ZONE_X + 1.8, 0.02, ZONE_Z + 0.4],
      label: "ihud.t3.expert-field"
    })

    // 3. DSpark Speculative Drafter vs. Target Verification Track (K = 1..8)
    const dsparkTrackOriginX = ZONE_X - 3.1
    const dsparkTrackOriginZ = ZONE_Z - 2.65
    const dsparkAnchorEntity = yield* world.spawnScoped({
      transform: { position: [dsparkTrackOriginX, 0.4, dsparkTrackOriginZ] }
    })
    const draftGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const draftGpuBuf = yield* gpu.createInstanceBuffer("ihud.t3.dspark-track.gpu", DSPARK_MAX_DRAFT)
    const draftBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "ihud.t3.dspark-track",
      geometryHandleId: draftGeom.id,
      capacity: DSPARK_MAX_DRAFT,
      gpuBufferHandleId: draftGpuBuf.id
    })
    const draftStrokes: StrokeBatch = yield* world.createStrokeBatch({
      label: "ihud.t3.dspark-strokes",
      maxSegments: 128,
      space: "world3d"
    })

    for (let k = 0; k < DSPARK_MAX_DRAFT; k++) {
      const bx = dsparkTrackOriginX - 1.75 + k * 0.5
      draftBatch.setInstanceTransform(k, bx, 0.24, dsparkTrackOriginZ, 0, 0, 0, 0.34, 0.48, 0.34)
      draftBatch.setInstanceColor(k, 0.28, 0.28, 0.28, 1, 0.4)
      draftBatch.setInstanceState(k, 0.4, INSTANCE_FLAG_UNLIT, dsparkAnchorEntity.id)
    }
    draftBatch.setCount(DSPARK_MAX_DRAFT)

    // 4. Top-8/16 Logit Sampler Telescope (`<BarSpectrum layout="semicircle">`)
    const barSpectrum: BarSpectrumHandle = yield* BarSpectrum({
      maxBars: LOGIT_MAX_BARS,
      layout: "semicircle",
      radius: 1.9,
      barWidth: 0.2,
      barDepth: 0.2,
      maxBarHeight: 2.15,
      thresholdValue: 0.22,
      position: [ZONE_X + 3.4, 0.04, ZONE_Z - 3.4],
      label: "ihud.t3.logits"
    })

    // Pre-allocated zero-GC scratch arrays
    const expertIdsBuf = new Int32Array(8)
    const expertWeightsBuf = new Float32Array(8)
    const logitValsBuf = new Float32Array(LOGIT_MAX_BARS)
    const scratchA: [number, number, number] = [0, 0, 0]
    const scratchB: [number, number, number] = [0, 0, 0]

    const entities: ReadonlyArray<SelectableEntityDescriptor> = [
      {
        key: "tier3:tensor-matrix",
        entityId: tensorMatrix.entity.id,
        tier: 3,
        kind: "tensor_matrix",
        label: "MMA TENSOR MATRIX",
        anchor: [ZONE_X - 3.2, 0.9, ZONE_Z + 2.2],
        focusRadius: 6.8,
        bounds: {
          entityId: tensorMatrix.entity.id,
          min: [ZONE_X - 4.9, 0, ZONE_Z + 0.5],
          max: [ZONE_X - 1.5, 1.0, ZONE_Z + 3.9],
          label: "MMA TENSOR MATRIX"
        },
        summarize: (f) => {
          const isPrefill = f?.phase === "prefill"
          const k = f?.tensorProbe?.kernelUs
          return {
            subtitle: isPrefill ? "PREFILL 2D GEMM WAVE" : "DECODE 1D GEMV SWEEP",
            line1: k
              ? `ATTN ${(k.attnUs / 1000).toFixed(2)}MS · FFN ${(k.moeFfnUs / 1000).toFixed(2)}MS`
              : `IQ4_NL / Q8_0 / NVFP4 · 256 TILES`,
            line2: f ? `BACKEND ${f.hardware.backend.toUpperCase()}` : "AWAITING TELEMETRY"
          }
        }
      },
      {
        key: "tier3:expert-field",
        entityId: expertField.entity.id,
        tier: 3,
        kind: "expert_field",
        label: "128-EXPERT MOE FIELD",
        anchor: [ZONE_X + 1.8, 1.35, ZONE_Z + 0.4],
        focusRadius: 8.2,
        bounds: {
          entityId: expertField.entity.id,
          min: [ZONE_X - 0.8, 0, ZONE_Z - 1.1],
          max: [ZONE_X + 4.4, 2.0, ZONE_Z + 1.9],
          label: "128-EXPERT MOE FIELD"
        },
        summarize: (f) => {
          const moe = f?.tensorProbe?.moeSample
          if (moe && moe.expertIds.length > 0) {
            const top = moe.expertIds.slice(0, 4).map((id) => `E${id}`).join(" ")
            const leadWt = ((moe.expertWeights[0] ?? 0) * 100).toFixed(1)
            return {
              subtitle: `LIVE PROBE · SLOT ${moe.slot} PASS ${moe.pass}`,
              line1: `TOP-8: ${top} ...`,
              line2: `LEAD WT ${leadWt}% · 128 EXPERTS`
            }
          }
          return {
            subtitle: f?.providerId === "psionic" ? "SCHEMATIC · TOP-8 ROUTER" : "CLOUD SESSION · SCHEMATIC",
            line1: "16×8 SPARSE MOE PLINTH GRID",
            line2: "N_EXPERT=128 · N_USED=8"
          }
        }
      },
      {
        key: "tier3:dspark-track",
        entityId: dsparkAnchorEntity.id,
        tier: 3,
        kind: "dspark_track",
        label: "DSPARK VERIFY TRACK",
        anchor: [dsparkTrackOriginX, 0.9, dsparkTrackOriginZ],
        focusRadius: 6.2,
        bounds: {
          entityId: dsparkAnchorEntity.id,
          min: [dsparkTrackOriginX - 2.1, 0, dsparkTrackOriginZ - 0.65],
          max: [dsparkTrackOriginX + 2.1, 1.4, dsparkTrackOriginZ + 0.65],
          label: "DSPARK VERIFY TRACK"
        },
        summarize: (f) => {
          const step = f?.tensorProbe?.dsparkStep
          if (step) {
            const total = Math.max(1, step.draftedIds.length)
            const pct = Math.round((step.acceptedCount / total) * 100)
            return {
              subtitle: "LIVE PROBE · SPECULATIVE VERIFY",
              line1: `ACCEPT ${step.acceptedCount}/${total} (${pct}%)`,
              line2: `DRAFT ${step.draftMs.toFixed(1)}MS · VERIFY ${step.verifyMs.toFixed(1)}MS`
            }
          }
          return {
            subtitle: f?.runtime.dsparkActive ? "DSPARK ACTIVE" : "DSPARK STANDBY",
            line1: "K=1..8 MARKOV DRAFT VERIFICATION",
            line2: "0 ULP TARGET PARITY"
          }
        }
      },
      {
        key: "tier3:logits",
        entityId: barSpectrum.entity.id,
        tier: 3,
        kind: "logits",
        label: "LOGITS TELESCOPE",
        anchor: [ZONE_X + 3.4, 1.3, ZONE_Z - 3.4],
        focusRadius: 6.8,
        bounds: {
          entityId: barSpectrum.entity.id,
          min: [ZONE_X + 1.2, 0, ZONE_Z - 5.6],
          max: [ZONE_X + 5.6, 2.5, ZONE_Z - 1.4],
          label: "LOGITS TELESCOPE"
        },
        summarize: (f) => {
          const logits = f?.tensorProbe?.logitsTopK
          if (logits && logits.candidates.length > 0) {
            const win = logits.candidates.find((c) => c.chosen) ?? logits.candidates[0]!
            return {
              subtitle: `LIVE PROBE · H=${logits.entropyBits.toFixed(2)} BITS`,
              line1: `WIN "${win.piece}" (${(win.prob * 100).toFixed(1)}%)`,
              line2: `TOP-${logits.candidates.length} POST-SOFTCAP`
            }
          }
          return {
            subtitle: "TOP-K / TOP-P SAMPLER",
            line1: f?.runtime.lastTokenPreview ? `LAST "${f.runtime.lastTokenPreview}"` : "TEMP 0.6 · TOP_P 0.95",
            line2: "SCHEMATIC · SOFTCAP SPECTRUM"
          }
        }
      }
    ]

    const setSelectedKey = (_key: string | null): void => {
      // Visual selection emphasis rendered via Reticle + LeaderCallout in HudChrome
    }

    const update = (
      frame: InferenceTelemetryFrame | null,
      elapsed: number,
      dt: number,
      monochrome: boolean
    ): void => {
      const accentRgba: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const phase = frame?.phase ?? "idle"
      const isActive =
        phase === "prefill" ||
        phase === "reasoning" ||
        phase === "tool_call" ||
        phase === "streaming" ||
        phase === "verifying"
      const probe = frame?.tensorProbe ?? null
      const tps = frame?.runtime.instantTokPerSec ?? 0

      // 1. TensorMatrix MMA wavefront: 2D GEMM during prefill, 1D GEMV during decode
      const wavefrontMode: TensorWavefrontMode = phase === "prefill" ? "gemm" : "gemv"
      tensorMatrix.stepWavefront(elapsed, wavefrontMode, {
        speed: isActive ? clamp(0.75 + tps / 30, 0.75, 3.4) : 0.25,
        amplitude: isActive ? 1.0 : 0.35,
        accentMix: monochrome ? 0 : isActive ? 0.68 : 0.2
      })

      // 2. 128-Expert MoE Router Field
      const moe = probe?.moeSample ?? null
      if (moe && moe.expertIds.length > 0) {
        const count = Math.min(8, moe.expertIds.length)
        for (let k = 0; k < count; k++) {
          expertIdsBuf[k] = moe.expertIds[k]!
          expertWeightsBuf[k] = moe.expertWeights[k] ?? 1 / count
        }
        expertField.updateRouting(expertIdsBuf, expertWeightsBuf, count)
      } else if (isActive) {
        // Deterministic telemetry-paced schematic (badged SCHEMATIC by resolveInferenceProvenance)
        const stepSeed = Math.floor(elapsed * clamp(1.2 + tps / 22, 1.2, 6.0))
        let sum = 0
        for (let k = 0; k < 8; k++) {
          expertIdsBuf[k] = (stepSeed * 11 + k * 17 + ((stepSeed + k) % 5) * 3) % 128
          const w = Math.exp(-k * 0.28)
          expertWeightsBuf[k] = w
          sum += w
        }
        for (let k = 0; k < 8; k++) expertWeightsBuf[k] = expertWeightsBuf[k]! / sum
        expertField.updateRouting(expertIdsBuf, expertWeightsBuf, 8)
      }
      expertField.stepDecay(Math.max(0, dt * 1000), elapsed)

      // 3. DSpark Speculative Verification Track (K = 1..8)
      const dsparkStep = probe?.dsparkStep ?? null
      const dsparkOn = dsparkStep !== null || (frame?.runtime.dsparkActive ?? false)
      const draftedCount = dsparkStep
        ? clamp(dsparkStep.draftedIds.length, 0, DSPARK_MAX_DRAFT)
        : dsparkOn && isActive
          ? 6
          : DSPARK_MAX_DRAFT
      const acceptedCount = dsparkStep
        ? clamp(dsparkStep.acceptedCount, 0, draftedCount)
        : dsparkOn && isActive
          ? 2 + (Math.floor(elapsed * 2.4) % 4)
          : 0

      draftStrokes.clear()
      // Verification track baseline rails
      scratchA[0] = dsparkTrackOriginX - 2.05
      scratchA[1] = 0.03
      scratchA[2] = dsparkTrackOriginZ
      scratchB[0] = dsparkTrackOriginX + 2.05
      scratchB[1] = 0.03
      scratchB[2] = dsparkTrackOriginZ
      draftStrokes.writer.push3d(
        scratchA,
        scratchB,
        dsparkOn ? accentRgba : DIM_RGBA,
        0.75,
        2.8,
        dsparkOn ? 0.9 : 0.35,
        dsparkOn ? 0.9 : 0.35,
        dsparkOn && isActive ? "pulse" : "solid",
        (elapsed * 1.6) % 1
      )

      for (let k = 0; k < DSPARK_MAX_DRAFT; k++) {
        const bx = dsparkTrackOriginX - 1.75 + k * 0.5
        const inDraft = k < draftedCount
        const accepted = dsparkOn && inDraft && k < acceptedCount
        const rejected = dsparkOn && inDraft && k === acceptedCount && acceptedCount < draftedCount
        const h = accepted ? 0.95 : rejected ? 0.52 : inDraft ? 0.34 : 0.14

        draftBatch.setInstanceTransform(k, bx, h * 0.5 + 0.02, dsparkTrackOriginZ, 0, 0, 0, 0.34, h, 0.34)

        if (accepted) {
          draftBatch.setInstanceColor(
            k,
            accentRgba[0],
            accentRgba[1],
            accentRgba[2],
            1,
            1.45
          )
          draftBatch.setInstanceState(k, 1.45, INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT, dsparkAnchorEntity.id)
        } else if (rejected) {
          const rejCol = monochrome ? GRID_MONOCHROME_WHITE : CONDUIT_ERROR_RGBA
          draftBatch.setInstanceColor(k, rejCol[0], rejCol[1], rejCol[2], 1, 1.55)
          draftBatch.setInstanceState(k, 1.55, INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT, dsparkAnchorEntity.id)
          // Shatter cross-stroke over rejected draft branch
          scratchA[0] = bx - 0.22
          scratchA[1] = h + 0.12
          scratchA[2] = dsparkTrackOriginZ - 0.22
          scratchB[0] = bx + 0.22
          scratchB[1] = h + 0.38
          scratchB[2] = dsparkTrackOriginZ + 0.22
          draftStrokes.writer.push3d(scratchA, scratchB, rejCol, 1.0, 4.2, 1.6, 1.6, "dashed", 0, 6)
        } else {
          const dim = dsparkOn && inDraft ? 0.38 : 0.18
          draftBatch.setInstanceColor(k, dim, dim, dim, 1, 0.35)
          draftBatch.setInstanceState(k, 0.35, INSTANCE_FLAG_UNLIT, dsparkAnchorEntity.id)
        }
      }

      // 4. Top-K Logit Sampler Telescope (`<BarSpectrum>`)
      const logits = probe?.logitsTopK ?? null
      if (logits && logits.candidates.length > 0) {
        const count = Math.min(LOGIT_MAX_BARS, logits.candidates.length)
        let chosen = 0
        let minTopP = 0.08
        for (let i = 0; i < count; i++) {
          const c = logits.candidates[i]!
          const p = clamp(c.prob, 0.01, 1)
          logitValsBuf[i] = p
          if (c.chosen) chosen = i
          if (i === Math.min(count - 1, 4)) minTopP = Math.max(0.05, p * 0.85)
        }
        barSpectrum.updateBars(logitValsBuf, chosen, minTopP, count)
      } else {
        const count = 12
        const shift = isActive ? Math.floor(elapsed * 1.4) % 3 : 0
        let chosen = 0
        let best = -1
        for (let i = 0; i < count; i++) {
          const rank = (i - shift + count) % count
          const val = clamp(
            Math.exp(-rank * 0.38) * (isActive ? 0.92 : 0.36) +
              (isActive ? 0.06 * Math.sin(elapsed * 2.8 + i) : 0),
            0.03,
            0.98
          )
          logitValsBuf[i] = val
          if (val > best) {
            best = val
            chosen = i
          }
        }
        barSpectrum.updateBars(logitValsBuf, chosen, 0.22, count)
      }
    }

    return {
      entities,
      update,
      setSelectedKey
    }
  })
