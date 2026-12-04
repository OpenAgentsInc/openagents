// Firm reason: 6 (Qwen4-35B-A3B Effect 3D Subsystems 5 & 6: blk.40.nextn MTP + 5-State Rollback and Native 27-Layer mmproj Vision + 3D M-RoPE).
import { Effect, Scope } from "effect"
import {
  BoxGeometry,
  CONDUIT_ERROR_RGBA,
  DataConduit,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  INSTANCE_FLAG_HIGHLIGHT,
  MonolithBox,
  PylonMesh,
  RingCylinder,
  TensorMatrix,
  World,
  clamp,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type InstancedBatch,
  type MonolithHandle,
  type PylonHandle,
  type RgbaTuple,
  type RingCylinderHandle,
  type TensorMatrixHandle
} from "@openagentsinc/effect-3d"
import {
  QWEN4_ARCH_CONSTANTS,
  type Qwen4InferenceTelemetryFrame
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { type Qwen4SelectableEntity } from "./types.ts"

const MTP_X = 4.4
const MTP_Z = -6.0
const VISION_X = 4.8
const VISION_Z = 5.1

export interface MtpAndVisionHandle {
  readonly entities: ReadonlyArray<Qwen4SelectableEntity>
  readonly update: (
    frame: Qwen4InferenceTelemetryFrame,
    elapsed: number,
    dt: number,
    monochrome: boolean,
    selectedKey: string | null,
    selectedLayer: number
  ) => void
}

/**
 * Builds:
 * 1) Subsystem 5: `blk.40.nextn` Multi-Token Prediction (MTP) Speculative Turbo + 5-Subsystem Rollback
 *    - `h_nextn [8192]` conduit from `blk.39` into `blk.40.nextn` `<PylonMesh>`
 *    - `K = 1..4` speculative draft monolith track + parallel `(K+1)` trunk verify wave
 *    - 5-Ring `<RingCylinder>` representing the 5 checkpointed rollback subsystems:
 *      `QSA KV`, `QSA k_pool`, `30x GDN S_t`, `GDN/PLE conv1d`, and `PLE cursor`.
 * 2) Subsystem 6: Native 27-Layer `mmproj` Vision Encoder + 3D `(t, h, w)` M-RoPE
 *    - `16×16` visual patch `<TensorMatrix>` -> `2×2` spatial merger `<MonolithBox>` (`1152 -> 2048`)
 *    - 3D `(t, h, w)` M-RoPE `[11, 11, 10]` conduit injecting `<|image_pad|>` (`248056`) tokens.
 */
export const buildMtpAndVisionSubsystems = (
  packetStream: DataPacketStreamHandle
): Effect.Effect<MtpAndVisionHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    // Machined plinth grounding the MTP speculative head + rollback bay (emerald mint rim)
    yield* MonolithBox({
      size: [4.5, 0.14, 3.6],
      position: [MTP_X + 0.15, 0.07, MTP_Z - 0.1],
      cutCorners: true,
      interiorFill: 0.2,
      edgeRgba: [0.2, 0.88, 0.62, 0.9],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.7,
      edgeLight: 0.46
    })

    // Subsystem 5: blk.40.nextn MTP Drafter Pylon + K=1..4 Draft Track + 5-Subsystem Rollback Ring
    const mtpPylon: PylonHandle = yield* PylonMesh({
      archetype: "unified",
      status: "online",
      load: 0.6,
      sparkRate: 1.8,
      position: [MTP_X - 1.25, 0.12, MTP_Z],
      scale: [0.6, 0.72, 0.6],
      plinthRings: [
        { fraction: 0.75, label: "BLK.40.NEXTN [8192]", highlight: true },
        { fraction: 1.0, label: "5-STATE ROLLBACK", highlight: false }
      ],
      label: "qwen4.mtp.nextn-pylon"
    })

    const mtpConduit: DataConduitHandle = yield* DataConduit({
      id: "qwen4.mtp.h-nextn",
      from: [0.95, 0.9, -6.95],
      to: [MTP_X - 1.25, 0.95, MTP_Z],
      pathKind: "bezier",
      arcHeight: 0.85,
      state: "active",
      rgba: [0.2, 0.88, 0.62, 0.94],
      corePx: 0.95,
      glowPx: 2.1,
      light: 0.74,
      packetStream,
      packetRate: 2.0,
      packetShape: "chevron",
      packetSpeed: 4.8,
      packetSize: 0.14
    })

    const draftGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const draftGpuBuf = yield* gpu.createInstanceBuffer(
      "qwen4.mtp.draft-track.gpu",
      QWEN4_ARCH_CONSTANTS.maxDraftK
    )
    const draftBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "qwen4.mtp.draft-track",
      geometryHandleId: draftGeom.id,
      capacity: QWEN4_ARCH_CONSTANTS.maxDraftK,
      gpuBufferHandleId: draftGpuBuf.id
    })
    for (let k = 0; k < QWEN4_ARCH_CONSTANTS.maxDraftK; k += 1) {
      const dx = MTP_X + 0.05 + k * 0.56
      draftBatch.setInstanceTransform(k, dx, 0.44, MTP_Z + 1.05, 0, 0, 0, 0.36, 0.66, 0.36)
      draftBatch.setInstanceColor(k, 0.2, 0.88, 0.64, 0.96, 0.72)
      draftBatch.setInstanceState(k, 0.7, 0, mtpPylon.entityId)
    }
    draftBatch.setCount(QWEN4_ARCH_CONSTANTS.maxDraftK)

    // 5-Ring Rollback Cylinder: 1 ring per checkpointed subsystem (QSA KV, k_pool, GDN S_t, conv1d, PLE)
    const rollbackCylinder: RingCylinderHandle = yield* RingCylinder({
      segments: 20,
      rings: QWEN4_ARCH_CONSTANTS.rollbackSubsystemCount,
      radius: 0.94,
      ringHeight: 0.16,
      ringGap: 0.05,
      segmentThickness: 0.11,
      maxSnapshots: 5,
      initialFillFraction: 0.72,
      initialCachedFraction: 0.55,
      position: [MTP_X + 0.95, 0.16, MTP_Z - 0.85],
      label: "qwen4.mtp.rollback5"
    })

    // Machined obsidian plinth beneath the 27L Vision optical stage (ultraviolet rim)
    yield* MonolithBox({
      size: [4.6, 0.14, 3.4],
      position: [VISION_X - 0.15, 0.07, VISION_Z + 0.25],
      cutCorners: true,
      interiorFill: 0.2,
      edgeRgba: [0.66, 0.54, 0.98, 0.9],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.7,
      edgeLight: 0.48
    })

    // Subsystem 6: Native 27-Layer mmproj Vision Encoder + 2x2 Merger + 3D (t,h,w) M-RoPE
    const visionPatchGrid: TensorMatrixHandle = yield* TensorMatrix({
      rows: 16,
      cols: 16,
      tileWidth: 0.12,
      tileDepth: 0.12,
      gap: 0.026,
      maxElevation: 0.38,
      accentColor: [0.68, 0.54, 1.0, 1.0],
      borderColor: [0.54, 0.42, 0.86, 0.85],
      position: [VISION_X + 0.6, 0.16, VISION_Z + 0.5],
      label: "qwen4.vision.patches16x16"
    })

    const visionMergerBox: MonolithHandle = yield* MonolithBox({
      size: [1.3, 0.92, 1.3],
      position: [VISION_X - 1.45, 0.58, VISION_Z - 0.45],
      cutCorners: true,
      interiorFill: 0.4,
      edgeRgba: [0.7, 0.58, 1.0, 0.94],
      edgeCorePx: 0.72,
      edgeGlowPx: 1.9,
      edgeLight: 0.58
    })

    const visionMropeConduit: DataConduitHandle = yield* DataConduit({
      id: "qwen4.vision.mrope3d",
      from: [VISION_X - 1.45, 0.88, VISION_Z - 0.45],
      to: [1.05, 0.95, 6.75],
      pathKind: "bezier",
      arcHeight: 1.15,
      state: "idle",
      rgba: [0.68, 0.54, 1.0, 0.94],
      corePx: 0.95,
      glowPx: 2.1,
      light: 0.72,
      packetStream,
      packetRate: 1.6,
      packetShape: "square",
      packetSpeed: 4.2,
      packetSize: 0.14
    })

    const rollbackSnaps = new Float32Array([0.15, 0.35, 0.55, 0.75, 0.92])

    const entities: ReadonlyArray<Qwen4SelectableEntity> = [
      {
        key: "qwen4:mtp_nextn",
        entityId: mtpPylon.entityId,
        focusId: "mtp_nextn",
        layerIndex: 40,
        label: "BLK.40.NEXTN MTP TURBO",
        anchor: [MTP_X, 1.35, MTP_Z],
        bounds: {
          entityId: mtpPylon.entityId,
          min: [MTP_X - 2.0, 0, MTP_Z - 1.9],
          max: [MTP_X + 2.2, 2.0, MTP_Z + 1.6],
          label: "BLK.40.NEXTN MTP TURBO"
        },
        summarize: (f) => {
          if (!f.metrics.mtpActive) {
            return {
              subtitle: "MTP COMPANION STANDBY · K=0",
              line1: "ENABLE MTP IN LOCAL MODELS FOR SPECULATIVE TURBO",
              line2: "5-SUBSYSTEM ROLLBACK READY"
            }
          }
          return {
            subtitle: `ACTIVE DRAFT K=${f.metrics.draftK} · ${f.metrics.speculativeSpeedup.toFixed(2)}X TURBO`,
            line1: `AVG ACCEPT ${f.metrics.avgAccept.toFixed(2)} / ${f.metrics.draftK} TOKENS`,
            line2: "5-STATE ROLLBACK: KV · K_POOL · S_t · CONV · PLE"
          }
        }
      },
      {
        key: "qwen4:mtp_rollback",
        entityId: rollbackCylinder.entity.id,
        focusId: "mtp_nextn",
        layerIndex: 40,
        label: "5-SUBSYSTEM ROLLBACK RING",
        anchor: [MTP_X + 0.95, 1.1, MTP_Z - 0.85],
        bounds: {
          entityId: rollbackCylinder.entity.id,
          min: [MTP_X - 0.1, 0, MTP_Z - 1.9],
          max: [MTP_X + 2.0, 1.4, MTP_Z + 0.2],
          label: "5-SUBSYSTEM ROLLBACK RING"
        },
        summarize: () => ({
          subtitle: "LOSSLESS HYBRID RECURRENT + SPARSE REWIND",
          line1: "RINGS: QSA KV · K_POOL · 30x GDN S_t",
          line2: "RINGS: GDN/PLE CONV1D HIST · PLE CURSOR"
        })
      },
      {
        key: "qwen4:vision_mmproj",
        entityId: visionMergerBox.entityId,
        focusId: "vision_mmproj",
        label: "27L MMPROJ VISION + 3D M-ROPE",
        anchor: [VISION_X - 0.3, 1.2, VISION_Z],
        bounds: {
          entityId: visionMergerBox.entityId,
          min: [VISION_X - 2.3, 0, VISION_Z - 1.4],
          max: [VISION_X + 2.1, 1.6, VISION_Z + 1.9],
          label: "27L MMPROJ VISION + 3D M-ROPE"
        },
        summarize: (f) => {
          if (f.metrics.visionTokens > 0) {
            return {
              subtitle: `LIVE MULTIMODAL · ${f.metrics.visionTokens} <|IMAGE_PAD|> TOK`,
              line1: `${f.metrics.imageCount} IMG · 16×16 PATCH -> 2×2 MERGER (1152->2048)`,
              line2: "3D (T,H,W) M-ROPE [11,11,10] · ID=248056"
            }
          }
          return {
            subtitle: f.metrics.visionReady
              ? "27L MMPROJ READY · AWAITING IMAGE"
              : "27L MMPROJ SCHEMATIC (0.9 GB COMPANION)",
            line1: "16×16 PATCHES + 2×2 MERGER (1152 -> 2048)",
            line2: "3D (T,H,W) M-ROPE [11,11,10] -> <|IMAGE_PAD|>"
          }
        }
      }
    ]

    const update: MtpAndVisionHandle["update"] = (
      frame,
      elapsed,
      _dt,
      monochrome,
      selectedKey,
      selectedLayer
    ) => {
      const isBusy =
        frame.phase === "prefill" ||
        frame.phase === "reasoning" ||
        frame.phase === "streaming" ||
        frame.phase === "tool_call" ||
        frame.phase === "verifying"
      const accent: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const mtpEmerald: RgbaTuple = monochrome ? [0.88, 0.88, 0.9, 1.0] : [0.2, 0.9, 0.64, 1.0]
      const mtpPicked =
        selectedKey === "qwen4:mtp_nextn" ||
        selectedKey === "qwen4:mtp_rollback" ||
        selectedLayer === 40

      const mtpOn = frame.metrics.mtpActive
      mtpPylon.setStatus(!mtpOn ? "stale" : isBusy ? "busy" : "online")
      mtpPylon.setLoad(mtpOn ? clamp(0.42 + frame.metrics.avgAccept * 0.22, 0.28, 0.92) : 0.18)
      mtpPylon.setSelected(mtpPicked)
      mtpConduit.setState(!mtpOn ? "idle" : isBusy ? "active" : "idle")

      const activeDraftK = mtpOn ? Math.max(1, frame.metrics.draftK) : 0
      const acceptedFloat = mtpOn
        ? frame.metrics.avgAccept > 0
          ? frame.metrics.avgAccept
          : activeDraftK * 0.72
        : 0
      const cyclePhase = (elapsed * (isBusy ? 2.4 : 0.65)) % 1

      for (let k = 0; k < QWEN4_ARCH_CONSTANTS.maxDraftK; k += 1) {
        const dx = MTP_X + 0.05 + k * 0.56
        const inDraftWindow = k < activeDraftK
        const acceptedSlot = inDraftWindow && k < Math.ceil(acceptedFloat - cyclePhase * 0.35)
        const rejectedSlot = inDraftWindow && !acceptedSlot
        const h = !inDraftWindow ? 0.22 : acceptedSlot ? 0.84 : 0.48
        const flags = mtpPicked ? INSTANCE_FLAG_HIGHLIGHT : 0

        draftBatch.setInstanceTransform(k, dx, 0.14 + h * 0.5, MTP_Z + 1.05, 0, 0, 0, 0.36, h, 0.36)
        if (!inDraftWindow) {
          draftBatch.setInstanceColor(k, 0.24, 0.26, 0.3, 0.8, 0.24)
        } else if (acceptedSlot) {
          draftBatch.setInstanceColor(
            k,
            mtpEmerald[0],
            mtpEmerald[1],
            mtpEmerald[2],
            1.0,
            isBusy ? 0.92 : 0.68
          )
        } else if (rejectedSlot) {
          draftBatch.setInstanceColor(
            k,
            CONDUIT_ERROR_RGBA[0],
            CONDUIT_ERROR_RGBA[1],
            CONDUIT_ERROR_RGBA[2],
            0.96,
            0.78
          )
        }
        draftBatch.setInstanceState(k, acceptedSlot ? 1.0 : 0.35, flags, mtpPylon.entityId)
      }

      // 5-Subsystem Rollback Ring
      const wrapPtr = (elapsed * (isBusy && mtpOn ? 0.42 : 0.08)) % 1
      const fillFrac = mtpOn ? clamp(0.55 + frame.metrics.avgAccept * 0.14, 0.4, 0.95) : 0.28
      rollbackCylinder.updateRing(fillFrac, wrapPtr, fillFrac * 0.78, rollbackSnaps, 5)

      // Subsystem 6: Native 27L mmproj Vision + 3D M-RoPE
      const visionPicked = selectedKey === "qwen4:vision_mmproj"
      const visionFiring = frame.metrics.visionTokens > 0 || frame.metrics.imageCount > 0
      visionMergerBox.setHighlighted(visionPicked)
      visionMergerBox.setEdgeLight(
        visionFiring ? 0.84 : frame.metrics.visionReady ? 0.58 : 0.44
      )
      visionMergerBox.setInteriorFill(
        visionFiring ? 0.68 : frame.metrics.visionReady ? 0.42 : 0.18
      )
      visionMropeConduit.setState(visionFiring ? "active" : "idle")
      visionPatchGrid.stepWavefront(
        elapsed * (visionFiring ? 1.5 : 0.35),
        "gemm",
        {
          speed: visionFiring ? 2.1 : 0.45,
          accentMix: monochrome || !frame.metrics.visionReady ? 0 : 0.55
        }
      )
      void accent
    }

    return {
      entities,
      update
    }
  })
