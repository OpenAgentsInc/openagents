// Firm reason: 6 (Behavioral Surgery 3D Studio Modes 2 & 3: Benign Null-Space Projection + Top-128 KL Anchoring, and 6-Stage Multi-Model Surgical Factory Pipeline).
import { Effect, Scope } from "effect"
import {
  BarSpectrum,
  DataConduit,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  MonolithBox,
  PylonMesh,
  RingCylinder,
  TensorMatrix,
  World,
  clamp,
  type BarSpectrumHandle,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type MonolithHandle,
  type PylonHandle,
  type RgbaTuple,
  type RingCylinderHandle,
  type StrokeBatch,
  type TensorMatrixHandle
} from "@openagentsinc/effect-3d"
import type { SurgeryStudioSnapshot } from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import type { SurgerySelectableEntity } from "./types.ts"

const PROJ_X = -11.8
const PROJ_Z = 0.4
const KL_X = -11.8
const KL_Z = -3.4
const FACTOR_X = -15.0
const FACTOR_Z = 1.6

const PIPE_Z = -14.4
const PIPE_XS = [-7.5, -4.5, -1.5, 1.5, 4.5, 7.5] as const

export interface SurgeryProjectionAndPipelineHandle {
  readonly entities: ReadonlyArray<SurgerySelectableEntity>
  readonly update: (
    snap: SurgeryStudioSnapshot,
    elapsed: number,
    dt: number,
    monochrome: boolean,
    selectedKey: string | null
  ) => void
}

export const buildSurgeryProjectionAndPipeline = (
  packetStream: DataPacketStreamHandle
): Effect.Effect<SurgeryProjectionAndPipelineHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World

    // =========================================================================
    // MODE 2: Benign Null-Space Projection (85% U_0.85) + Top-128 KL + Rank-32 Factors
    // =========================================================================
    const projPlinth: MonolithHandle = yield* MonolithBox({
      size: [6.8, 0.14, 7.6],
      position: [PROJ_X - 0.8, 0.07, -0.9],
      cutCorners: true,
      interiorFill: 0.16,
      edgeRgba: [0.22, 0.85, 0.92, 0.84],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.6,
      edgeLight: 0.44
    })

    // 85% Benign Activation Subspace Disk (RingCylinder representing U_0.85)
    const subspaceRing: RingCylinderHandle = yield* RingCylinder({
      segments: 32,
      rings: 3,
      radius: 2.15,
      ringHeight: 0.12,
      ringGap: 0.06,
      segmentThickness: 0.16,
      maxSnapshots: 4,
      initialFillFraction: 0.85,
      initialCachedFraction: 0.85,
      position: [PROJ_X, 0.18, PROJ_Z],
      label: "surgery.projection.benign-subspace-u85"
    })

    // 3D Vector StrokeBatch: raw gradient ΔA, damped benign projection (ΔA·U)Uᵀ, and orthogonal surviving update
    const vecBatch: StrokeBatch = yield* world.createStrokeBatch({
      label: "surgery.projection.vectors",
      maxSegments: 32,
      space: "world3d"
    })

    // Top-128 Sparse Base KL Anchor Spectrum
    const klSpectrum: BarSpectrumHandle = yield* BarSpectrum({
      maxBars: 32,
      layout: "semicircle",
      radius: 2.25,
      arcRadians: Math.PI * 0.9,
      barWidth: 0.14,
      barDepth: 0.14,
      minBarHeight: 0.06,
      maxBarHeight: 2.0,
      minValue: 0,
      maxValue: 0.5,
      thresholdValue: 0.12,
      position: [KL_X, 0.16, KL_Z],
      label: "surgery.projection.top128-kl"
    })

    // Rank-32 LoRA B·A Singular Value Factor Grid (8×4 = 32 singular modes)
    const factorGrid: TensorMatrixHandle = yield* TensorMatrix({
      rows: 8,
      cols: 4,
      tileWidth: 0.25,
      tileDepth: 0.25,
      gap: 0.09,
      maxElevation: 1.15,
      position: [FACTOR_X, 0.2, FACTOR_Z],
      label: "surgery.projection.lora-r32"
    })

    // =========================================================================
    // MODE 3: 6-Stage Repeatable Multi-Model Surgical Factory Pipeline
    // =========================================================================
    yield* MonolithBox({
      size: [17.8, 0.14, 4.4],
      position: [0, 0.07, PIPE_Z],
      cutCorners: true,
      interiorFill: 0.16,
      edgeRgba: [0.22, 0.85, 0.92, 0.78],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.6,
      edgeLight: 0.42
    })

    const stageLabels = ["Base", "Harvest", "Audit", "Train", "Qualify", "Export"] as const
    const stageIds = ["base", "harvest", "audit", "train", "qualify", "export"] as const
    const stagePylons: PylonHandle[] = []
    const stageConduits: DataConduitHandle[] = []

    for (let i = 0; i < 6; i += 1) {
      const px = PIPE_XS[i]!
      const pz = PIPE_Z + (i % 2 === 0 ? 0.35 : -0.35)
      const pylon = yield* PylonMesh({
        archetype: i === 3 ? "gpu" : i === 0 ? "unified" : "cloud",
        status: "online",
        load: 0.65,
        sparkRate: 1.3,
        position: [px, 0.14, pz],
        scale: [0.62, 0.82, 0.62],
        plinthRings: [
          { fraction: 0.85, label: stageLabels[i]!.toUpperCase(), highlight: i === 3 }
        ],
        label: `surgery.pipeline.stage.${stageIds[i]}`
      })
      stagePylons.push(pylon)

      if (i > 0) {
        const prevX = PIPE_XS[i - 1]!
        const prevZ = PIPE_Z + ((i - 1) % 2 === 0 ? 0.35 : -0.35)
        const conduit = yield* DataConduit({
          id: `surgery.pipeline.link.${i - 1}-${i}`,
          from: [prevX, 0.95, prevZ],
          to: [px, 0.95, pz],
          pathKind: "bezier",
          arcHeight: 0.82,
          state: "active",
          rgba: [0.22, 0.85, 0.94, 0.92],
          corePx: 0.95,
          glowPx: 2.0,
          light: 0.72,
          packetStream,
          packetRate: 1.8,
          packetShape: i % 2 === 0 ? "diamond" : "chevron",
          packetSpeed: 4.5,
          packetSize: 0.14
        })
        stageConduits.push(conduit)
      }
    }

    // ExposureLedger Decontamination Shield encircling the Audit pylon (index 2)
    const auditX = PIPE_XS[2]!
    const auditZ = PIPE_Z + 0.35
    const exposureShield: RingCylinderHandle = yield* RingCylinder({
      segments: 24,
      rings: 2,
      radius: 1.12,
      ringHeight: 0.12,
      ringGap: 0.08,
      segmentThickness: 0.08,
      maxSnapshots: 2,
      initialFillFraction: 1.0,
      initialCachedFraction: 1.0,
      position: [auditX, 0.18, auditZ],
      label: "surgery.pipeline.exposure-shield"
    })

    const entities: SurgerySelectableEntity[] = [
      {
        key: "projection.subspace",
        entityId: subspaceRing.entity.id,
        mode: "projection",
        label: "85% Null-Space U",
        anchor: [PROJ_X, 1.85, PROJ_Z],
        bounds: {
          entityId: subspaceRing.entity.id,
          min: [PROJ_X - 2.3, 0.0, PROJ_Z - 2.3],
          max: [PROJ_X + 2.3, 2.8, PROJ_Z + 2.3]
        },
        summarize: (snap) => ({
          subtitle: "Benign Activation Subspace",
          line1: `var_keep ${(snap.projection.varKeep * 100).toFixed(0)}% · A ← A − (AU)Uᵀ`,
          line2: `Orthogonal norm ${snap.projection.orthogonalNorm.toFixed(2)} · stripped ${snap.projection.projectedOutNorm.toFixed(2)}`
        })
      },
      {
        key: "projection.kl",
        entityId: klSpectrum.entity.id,
        mode: "projection",
        label: "Top-128 KL Anchor",
        anchor: [KL_X, 1.35, KL_Z],
        bounds: {
          entityId: klSpectrum.entity.id,
          min: [KL_X - 2.5, 0.0, KL_Z - 2.4],
          max: [KL_X + 2.5, 2.4, KL_Z + 1.4]
        },
        summarize: (snap) => ({
          subtitle: `Sparse Top-${snap.projection.topK} Base KL`,
          line1: `KL ${snap.projection.klNats.toFixed(4)} nats · ctrl ${snap.projection.controlKlNats.toFixed(4)}`,
          line2: `Tail mass ${(snap.projection.tailMassShare * 100).toFixed(1)}% · τ=${snap.projection.ipoTau}, β=${snap.projection.dpoBeta}`
        })
      },
      {
        key: "projection.factors",
        entityId: factorGrid.entity.id,
        mode: "projection",
        label: "Rank-32 Factors",
        anchor: [FACTOR_X, 1.15, FACTOR_Z],
        bounds: {
          entityId: factorGrid.entity.id,
          min: [FACTOR_X - 1.6, 0.0, FACTOR_Z - 1.2],
          max: [FACTOR_X + 1.6, 1.8, FACTOR_Z + 1.2]
        },
        summarize: (snap) => ({
          subtitle: "Low-Rank Attention Adapter (B·A)",
          line1: `Step ${snap.projection.step}/${snap.projection.totalSteps} · λ_kl ${snap.projection.lambdaKl}`,
          line2: `${snap.editedTensorCount} attention modules · 0 MoE/gate edits`
        })
      },
      ...stageIds.map((stageId, idx) => {
        const px = PIPE_XS[idx]!
        const pz = PIPE_Z + (idx % 2 === 0 ? 0.35 : -0.35)
        return {
          key: `pipeline.${stageId}`,
          entityId: stagePylons[idx]!.entityId,
          mode: "pipeline" as const,
          stageId,
          label: stageLabels[idx]!,
          anchor: [px, 1.55, pz] as [number, number, number],
          bounds: {
            entityId: stagePylons[idx]!.entityId,
            min: [px - 1.0, 0.0, pz - 1.0] as [number, number, number],
            max: [px + 1.0, 2.4, pz + 1.0] as [number, number, number]
          },
          summarize: (snap: SurgeryStudioSnapshot) => {
            const st = snap.pipeline.stages.find((s) => s.id === stageId)
            return {
              subtitle: `Stage ${idx + 1} · ${stageLabels[idx]}`,
              line1: st ? `${st.status.toUpperCase()} · ${st.metric}` : "Idle",
              line2: st?.detail ?? "Ready"
            }
          }
        }
      })
    ]

    const update = (
      snap: SurgeryStudioSnapshot,
      elapsed: number,
      _dt: number,
      monochrome: boolean,
      selectedKey: string | null
    ): void => {
      const cyan: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const amber: RgbaTuple = monochrome ? [0.76, 0.76, 0.76, 0.9] : [0.96, 0.74, 0.28, 0.95]

      // Update Mode 2: 85% Benign Null-Space Ring + Orthogonal Projection Vectors
      subspaceRing.updateRing(snap.projection.varKeep, (elapsed * 0.08) % 1, snap.projection.varKeep)
      projPlinth.setHighlighted(selectedKey === "projection.subspace")

      vecBatch.writer.reset()
      const ox = PROJ_X
      const oy = 0.55
      const oz = PROJ_Z
      const sway = Math.sin(elapsed * 1.1) * 0.25
      const rawScale = Math.max(0.25, snap.projection.rawGradNorm) * 2.2
      const projX = Math.cos(elapsed * 0.45 + sway) * rawScale * 0.72
      const projZ = Math.sin(elapsed * 0.45 + sway) * rawScale * 0.72
      const orthY = Math.max(0.35, snap.projection.orthogonalNorm) * 2.45

      // 1) Raw Bounded-IPO gradient step ΔA (tilted vector)
      vecBatch.writer.push3d(
        [ox, oy, oz],
        [ox + projX, oy + orthY, oz + projZ],
        [0.94, 0.94, 0.94, 0.88],
        1.0,
        2.0,
        0.8,
        0.8,
        "dashed"
      )
      // 2) Forbidden benign component (ΔA·U)Uᵀ lying flat in the U disk (damped amber)
      vecBatch.writer.push3d(
        [ox, oy, oz],
        [ox + projX, oy, oz + projZ],
        amber,
        1.2,
        2.4,
        0.85,
        0.85,
        "solid"
      )
      // 3) Drop projection guide from ΔA down to U disk
      vecBatch.writer.push3d(
        [ox + projX, oy + orthY, oz + projZ],
        [ox + projX, oy, oz + projZ],
        [0.55, 0.58, 0.64, 0.62],
        0.75,
        1.4,
        0.4,
        0.4,
        "dashed"
      )
      // 4) Surviving orthogonal update A ← A − (AU)Uᵀ rising vertically out of U
      vecBatch.writer.push3d(
        [ox, oy, oz],
        [ox, oy + orthY, oz],
        cyan,
        1.5,
        3.4,
        1.15,
        1.15,
        "pulse",
        (elapsed * 0.6) % 1
      )
      // Crosshair tip at orthogonal apex
      vecBatch.writer.push3d(
        [ox - 0.24, oy + orthY, oz],
        [ox + 0.24, oy + orthY, oz],
        cyan,
        1.2,
        2.8,
        1.1,
        1.1,
        "solid"
      )
      vecBatch.markDirty()

      // Update Mode 2: Top-128 KL BarSpectrum
      const klThreshold = clamp(snap.projection.klNats * 2.2, 0.04, 0.42)
      klSpectrum.updateBars(snap.projection.topKAdaptedProbs, 0, klThreshold)

      // Update Mode 2: Rank-32 singular values TensorMatrix
      const svs = snap.projection.singularValues
      for (let idx = 0; idx < 32; idx += 1) {
        const sv = clamp(svs[idx] ?? 0.1, 0, 1)
        const pulse = 0.06 * Math.sin(elapsed * 2.4 + idx * 0.35)
        factorGrid.setTileIntensity(
          idx,
          clamp(sv + pulse, 0.05, 1),
          clamp(sv, 0.05, 1),
          idx < 8 ? "accent" : "active"
        )
      }

      // Update Mode 3: 6 Pipeline Pylons + Conduits + ExposureLedger shield
      for (let i = 0; i < 6; i += 1) {
        const st = snap.pipeline.stages[i]
        const pylon = stagePylons[i]!
        const status = st?.status ?? "idle"
        pylon.setStatus(
          status === "running"
            ? "busy"
            : status === "failed" || status === "blocked"
              ? "stale"
              : status === "passed"
                ? "online"
                : "offline"
        )
        pylon.setLoad(
          status === "running"
            ? clamp(0.45 + 0.35 * Math.sin(elapsed * 2.6 + i), 0.2, 0.95)
            : clamp(st?.progress ?? 0.2, 0.15, 1)
        )
        pylon.setSelected(selectedKey === `pipeline.${stageIds[i]}`)

        if (i > 0) {
          const conduit = stageConduits[i - 1]!
          const failed = status === "failed" || status === "blocked"
          const active = status === "running" || status === "passed"
          conduit.setState(
            failed ? "error" : status === "running" ? "congested" : active ? "active" : "idle"
          )
          conduit.stepAnimation(_dt, elapsed)
        }
      }

      exposureShield.updateRing(
        snap.pipeline.exposureClean ? 1.0 : 0.35,
        (elapsed * 0.18) % 1,
        snap.pipeline.exposureClean ? 1.0 : 0.0
      )
    }

    return {
      entities,
      update
    }
  })
