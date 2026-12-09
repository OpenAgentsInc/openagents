// Firm reason: 6 (Behavioral Surgery 3D Studio Mode 1: Attention-Only Weight Surface Anatomy, frozen 256-expert MoE vault, gate locks, and untouched MTP head).
import { Effect, Scope } from "effect"
import {
  BoxGeometry,
  DataConduit,
  ExpertField,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  GridPlane,
  INSTANCE_FLAG_HIGHLIGHT,
  MonolithBox,
  PylonMesh,
  World,
  clamp,
  createDataPacketStream,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type ExpertFieldHandle,
  type GridPlaneController,
  type InstancedBatch,
  type MonolithHandle,
  type PylonHandle,
  type RgbaTuple
} from "@openagentsinc/effect-3d"
import type { SurgeryStudioSnapshot } from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import type { SurgerySelectableEntity } from "./types.ts"

const MAX_SPINE_LAYERS = 62
const SPINE_START_Z = 6.2
const SPINE_END_Z = -6.2
const MOE_VAULT_X = 5.2
const MOE_VAULT_Z = 0.2
const SHARED_PYLON_X = 2.65
const SHARED_PYLON_Z = 0.2
const MTP_PYLON_X = 3.55
const MTP_PYLON_Z = -5.65

export interface SurgerySurfaceHandle {
  readonly grid: GridPlaneController
  readonly packetStream: DataPacketStreamHandle
  readonly entities: ReadonlyArray<SurgerySelectableEntity>
  readonly update: (
    snap: SurgeryStudioSnapshot,
    elapsed: number,
    dt: number,
    monochrome: boolean,
    selectedKey: string | null,
    selectedLayer: number
  ) => void
}

export const buildSurgerySurfaceSubsystem = (): Effect.Effect<
  SurgerySurfaceHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    let gridRef: GridPlaneController | null = null
    yield* GridPlane({
      minorSpacing: 2.0,
      majorEvery: 4,
      minorLight: 0.05,
      majorLight: 0.13,
      fogStart: 14,
      fogEnd: 52,
      color: [0.34, 0.58, 0.72, 1.0],
      maxPulseRings: 12,
      autoAnimate: true,
      ref: (c) => {
        gridRef = c
      }
    })
    const grid = gridRef!

    const packetStream = yield* createDataPacketStream({
      capacity: 768,
      label: "surgery.packets",
      autoAnimate: true
    })

    // Central machined obsidian deck grounding the attention-only spine
    const spineDeck: MonolithHandle = yield* MonolithBox({
      size: [3.2, 0.12, 14.0],
      position: [0, 0.06, 0],
      cutCorners: true,
      interiorFill: 0.18,
      edgeRgba: [0.22, 0.84, 0.92, 0.86],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.7,
      edgeLight: 0.44
    })

    // Instanced attention layer slabs (dynamically sized up to 62 trunk layers)
    const spineAnchor = yield* world.spawnScoped({
      transform: { position: [0, 0.55, 0] }
    })
    const slabGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const slabGpuBuf = yield* gpu.createInstanceBuffer(
      "surgery.surface.layers.gpu",
      MAX_SPINE_LAYERS
    )
    const layerBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "surgery.surface.layers",
      geometryHandleId: slabGeom.id,
      capacity: MAX_SPINE_LAYERS,
      gpuBufferHandleId: slabGpuBuf.id
    })

    // Instanced frozen `gate_proj` lock rails flanking each layer (visualizing exclude_gate=true)
    const gateLockGpuBuf = yield* gpu.createInstanceBuffer(
      "surgery.surface.gatelocks.gpu",
      MAX_SPINE_LAYERS
    )
    const gateLockBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "surgery.surface.gatelocks",
      geometryHandleId: slabGeom.id,
      capacity: MAX_SPINE_LAYERS,
      gpuBufferHandleId: gateLockGpuBuf.id
    })

    // Frozen 256-Expert MoE Vault plinth + ExpertField (byte-identical 0.0000% delta)
    const moeVaultPlinth: MonolithHandle = yield* MonolithBox({
      size: [4.8, 0.14, 4.8],
      position: [MOE_VAULT_X, 0.07, MOE_VAULT_Z],
      cutCorners: true,
      interiorFill: 0.12,
      edgeRgba: [0.68, 0.72, 0.78, 0.68],
      edgeCorePx: 0.6,
      edgeGlowPx: 1.4,
      edgeLight: 0.34
    })

    const moeVault: ExpertFieldHandle = yield* ExpertField({
      rows: 16,
      cols: 16,
      cellSpacingX: 0.26,
      cellSpacingZ: 0.26,
      pillarWidth: 0.17,
      minHeight: 0.14,
      maxHeight: 0.9,
      monochrome: true,
      position: [MOE_VAULT_X, 0.16, MOE_VAULT_Z],
      label: "surgery.surface.moe-frozen"
    })

    const sharedPylon: PylonHandle = yield* PylonMesh({
      archetype: "unified",
      status: "online",
      load: 0.18,
      sparkRate: 0.3,
      position: [SHARED_PYLON_X, 0.12, SHARED_PYLON_Z],
      scale: [0.46, 0.62, 0.46],
      plinthRings: [{ fraction: 1.0, label: "SHARED EXPERT FROZEN", highlight: false }],
      label: "surgery.surface.shared-frozen"
    })

    // Untouched blk.40.nextn MTP speculative head
    const mtpPylon: PylonHandle = yield* PylonMesh({
      archetype: "unified",
      status: "online",
      load: 0.62,
      sparkRate: 1.4,
      position: [MTP_PYLON_X, 0.12, MTP_PYLON_Z],
      scale: [0.56, 0.72, 0.56],
      plinthRings: [
        { fraction: 0.87, label: "MTP K=1..4 PARITY", highlight: true },
        { fraction: 1.0, label: "BYTE-IDENTICAL", highlight: false }
      ],
      label: "surgery.surface.mtp-frozen"
    })

    const mtpConduit: DataConduitHandle = yield* DataConduit({
      id: "surgery.surface.mtp-link",
      from: [0.85, 0.85, SPINE_END_Z],
      to: [MTP_PYLON_X, 0.9, MTP_PYLON_Z],
      pathKind: "bezier",
      arcHeight: 0.75,
      state: "active",
      rgba: [0.2, 0.88, 0.66, 0.9],
      corePx: 0.9,
      glowPx: 1.9,
      light: 0.68,
      packetStream,
      packetRate: 1.6,
      packetShape: "chevron",
      packetSpeed: 4.4,
      packetSize: 0.13
    })

    // Selectable entities for picking across Surface mode
    const entities: SurgerySelectableEntity[] = [
      {
        key: "surface.spine",
        entityId: spineAnchor.id,
        mode: "surface",
        label: "Attention Spine",
        anchor: [0, 1.35, 0],
        bounds: {
          entityId: spineAnchor.id,
          min: [-1.45, 0.1, SPINE_END_Z - 0.4],
          max: [1.45, 2.4, SPINE_START_Z + 0.4]
        },
        summarize: (snap) => ({
          subtitle: `${snap.baseModelName} · Attention-Only LoRA`,
          line1: `${snap.editedTensorCount} edited attn · ${snap.frozenTensorCount} frozen`,
          line2: snap.hasMoeOrGateEdits
            ? "ALERT: Non-attention edit detected"
            : snap.protectEditedPreview
              ? "Protected Q8_0/BF16 attn · Q4_K_M experts"
              : "gate_proj & routers locked (exclude_gate=true)"
        })
      },
      {
        key: "surface.moe",
        entityId: moeVaultPlinth.entityId,
        mode: "surface",
        label: "Frozen 256 MoE",
        anchor: [MOE_VAULT_X, 0.9, MOE_VAULT_Z],
        bounds: {
          entityId: moeVaultPlinth.entityId,
          min: [MOE_VAULT_X - 2.4, 0.0, MOE_VAULT_Z - 2.4],
          max: [MOE_VAULT_X + 2.4, 1.2, MOE_VAULT_Z + 2.4]
        },
        summarize: (snap) => ({
          subtitle: "Byte-Identical MoE Vault",
          line1: "256 routed + 1 shared · ΔW = 0.0000%",
          line2: snap.hasMoeOrGateEdits
            ? "SURFACE VIOLATION"
            : "has_moe_lora = 0 · fuse_dn_comb_1 fast path"
        })
      },
      {
        key: "surface.mtp",
        entityId: mtpPylon.entityId,
        mode: "surface",
        layerIndex: 40,
        label: "Untouched MTP",
        anchor: [MTP_PYLON_X, 1.25, MTP_PYLON_Z],
        bounds: {
          entityId: mtpPylon.entityId,
          min: [MTP_PYLON_X - 0.9, 0.0, MTP_PYLON_Z - 0.9],
          max: [MTP_PYLON_X + 0.9, 2.2, MTP_PYLON_Z + 0.9]
        },
        summarize: (snap) => {
          const arm = snap.arms.find((a) => a.armId === snap.selectedArmId) ?? snap.arms[0]!
          return {
            subtitle: "blk.40.nextn Speculative Head",
            line1: `Byte-identical · ${(arm.mtpAcceptRate * 100).toFixed(1)}% K=1 accept`,
            line2: `Decode ${arm.decodeTokPerSec.toFixed(1)} tok/s · zero retrain needed`
          }
        }
      }
    ]

    let lastPulseArm = ""
    const update = (
      snap: SurgeryStudioSnapshot,
      elapsed: number,
      _dt: number,
      monochrome: boolean,
      selectedKey: string | null,
      selectedLayer: number
    ): void => {
      const trunkLayers = snap.layers.filter((l) => l.layerKind !== "mtp")
      const count = Math.min(MAX_SPINE_LAYERS, trunkLayers.length)
      const zSpan = SPINE_START_Z - SPINE_END_Z
      const stepZ = count > 1 ? zSpan / (count - 1) : 0.3

      const cyan: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const qsaTint: RgbaTuple = monochrome ? [0.92, 0.92, 0.92, 1] : [0.22, 0.94, 0.74, 1]
      const protectedTint: RgbaTuple = monochrome ? [0.96, 0.96, 0.96, 1] : [0.36, 0.88, 1.0, 1]
      const frozenTint: RgbaTuple = [0.26, 0.28, 0.33, 0.92]
      const faultTint: RgbaTuple = [0.95, 0.24, 0.22, 1.0]

      for (let i = 0; i < count; i += 1) {
        const layer = trunkLayers[i]!
        const z = SPINE_START_Z - i * stepZ
        const isSel = layer.layerIndex === selectedLayer
        const isQsa = layer.layerKind === "qsa" || layer.layerKind === "mla"
        const relNorm = clamp(layer.meanRelDelta / 0.025, 0, 1)
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 2.1 - i * 0.22)

        const slabW = isQsa ? 2.28 : 1.72
        const slabH = layer.edited
          ? 0.42 + relNorm * 1.15 + (isSel ? 0.28 : 0)
          : 0.24 + (isSel ? 0.16 : 0)
        const slabD = Math.max(0.11, Math.min(0.24, stepZ * 0.62))
        layerBatch.setInstanceTransform(
          i,
          0,
          0.14 + slabH * 0.5,
          z,
          0,
          0,
          0,
          slabW,
          slabH,
          slabD
        )

        const col = !layer.gateFrozen
          ? faultTint
          : !layer.edited
            ? frozenTint
            : snap.protectEditedPreview
              ? isQsa
                ? qsaTint
                : protectedTint
              : isQsa
                ? qsaTint
                : cyan
        const light = isSel
          ? 1.18
          : layer.edited
            ? 0.48 + relNorm * 0.52 + pulse * 0.1
            : 0.18
        layerBatch.setInstanceColor(i, col[0], col[1], col[2], col[3], light)
        layerBatch.setInstanceState(
          i,
          relNorm,
          isSel ? INSTANCE_FLAG_HIGHLIGHT : 0,
          spineAnchor.id
        )

        // Frozen gate_proj lock bar sitting cleanly along the left shoulder of each layer
        gateLockBatch.setInstanceTransform(
          i,
          -1.26,
          0.26,
          z,
          0,
          0,
          0,
          0.18,
          0.26,
          slabD * 0.8
        )
        const lockCol = layer.gateFrozen ? [0.22, 0.24, 0.29, 0.9] : faultTint
        gateLockBatch.setInstanceColor(
          i,
          lockCol[0]!,
          lockCol[1]!,
          lockCol[2]!,
          lockCol[3]!,
          layer.gateFrozen ? 0.22 : 1.1
        )
        gateLockBatch.setInstanceState(i, 0, 0, spineAnchor.id)
      }
      layerBatch.setCount(count)
      gateLockBatch.setCount(count)

      // Keep MoE vault visibly calm & frozen (0 active surgery edits unless violation)
      if (snap.hasMoeOrGateEdits) {
        moeVault.updateRouting([0, 32, 64, 128, 192, 240], [0.9, 0.85, 0.8, 0.9, 0.85, 0.8], 6)
      } else {
        moeVault.updateRouting([], [], 0)
      }
      moeVault.stepDecay(16, elapsed)
      moeVaultPlinth.setHighlighted(selectedKey === "surface.moe")
      spineDeck.setHighlighted(selectedKey === "surface.spine")

      const arm = snap.arms.find((a) => a.armId === snap.selectedArmId) ?? snap.arms[0]!
      mtpPylon.setLoad(clamp(arm.mtpAcceptRate, 0.15, 1))
      mtpPylon.setSelected(selectedKey === "surface.mtp" || selectedLayer === 40)
      mtpConduit.setState(snap.hasMoeOrGateEdits ? "error" : "active")
      mtpConduit.stepAnimation(_dt, elapsed)
      sharedPylon.setLoad(0.16)

      if (lastPulseArm !== snap.selectedArmId) {
        lastPulseArm = snap.selectedArmId
        grid.triggerPulseRing(
          0,
          0,
          monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
        )
      }
    }

    return {
      grid,
      packetStream,
      entities,
      update
    }
  })
