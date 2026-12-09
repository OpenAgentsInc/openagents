// Firm reason: 6 (Behavioral Surgery 3D Studio Modes 4 & 5: Fail-Closed Gate 1-6/7 Admission Vault and 3-Arm Head-to-Head Hillclimb Observatory + 3D Pareto Ridge).
import { Effect, Scope } from "effect"
import {
  BarSpectrum,
  CONDUIT_ERROR_RGBA,
  DataConduit,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  MonolithBox,
  PylonMesh,
  RingCylinder,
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
  type StrokeBatch
} from "@openagentsinc/effect-3d"
import type { SurgeryStudioSnapshot } from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import type { SurgerySelectableEntity } from "./types.ts"

const GATE_CENTER_X = 12.5
const GATE_CENTER_Z = 0.0
const GATE_RADIUS = 3.45
const MAX_GATES = 7

const ARMS_Z = 13.4
const ARM_XS = [-4.2, 0.0, 4.2] as const
const ARM_IDS = ["arm1_base", "arm2_spellbreaker", "arm3_psionic"] as const
const ARM_LABELS = ["Arm 1 · Base", "Arm 2 · Spellbreaker", "Arm 3 · Psionic"] as const

const PARETO_ORIGIN_X = 0.0
const PARETO_ORIGIN_Y = 2.65
const PARETO_ORIGIN_Z = 10.6

export interface SurgeryGatesAndArmsHandle {
  readonly entities: ReadonlyArray<SurgerySelectableEntity>
  readonly update: (
    snap: SurgeryStudioSnapshot,
    elapsed: number,
    dt: number,
    monochrome: boolean,
    selectedKey: string | null
  ) => void
}

export const buildSurgeryGatesAndArms = (
  packetStream: DataPacketStreamHandle
): Effect.Effect<SurgeryGatesAndArmsHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World

    // =========================================================================
    // MODE 4: Fail-Closed Gate 1-6 (+7) Admission Amphitheater
    // =========================================================================
    yield* MonolithBox({
      size: [9.4, 0.14, 9.4],
      position: [GATE_CENTER_X, 0.07, GATE_CENTER_Z],
      cutCorners: true,
      interiorFill: 0.14,
      edgeRgba: [0.22, 0.85, 0.92, 0.78],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.6,
      edgeLight: 0.42
    })

    const admissionCore: PylonHandle = yield* PylonMesh({
      archetype: "unified",
      status: "online",
      load: 0.85,
      sparkRate: 1.6,
      position: [GATE_CENTER_X, 0.14, GATE_CENTER_Z],
      scale: [0.76, 1.05, 0.76],
      plinthRings: [
        { fraction: 1.0, label: "FAIL-CLOSED ADMISSION", highlight: true }
      ],
      label: "surgery.gates.admission-core"
    })

    const admissionRing: RingCylinderHandle = yield* RingCylinder({
      segments: 28,
      rings: 2,
      radius: 1.48,
      ringHeight: 0.12,
      ringGap: 0.06,
      segmentThickness: 0.1,
      maxSnapshots: 3,
      initialFillFraction: 1.0,
      initialCachedFraction: 1.0,
      position: [GATE_CENTER_X, 0.18, GATE_CENTER_Z],
      label: "surgery.gates.admission-ring"
    })

    const gatePillars: MonolithHandle[] = []
    const gateConduits: DataConduitHandle[] = []
    const gateCoords: Array<[number, number]> = []

    for (let g = 0; g < MAX_GATES; g += 1) {
      const angle = (g / 6) * Math.PI * 2 - Math.PI * 0.5
      const gx = GATE_CENTER_X + Math.cos(angle) * GATE_RADIUS
      const gz = GATE_CENTER_Z + Math.sin(angle) * GATE_RADIUS
      gateCoords.push([gx, gz])

      const pillar = yield* MonolithBox({
        size: [0.92, 2.2, 0.92],
        position: [gx, 1.24, gz],
        cutCorners: true,
        interiorFill: 0.85,
        edgeRgba: [0.22, 0.88, 0.68, 0.94],
        edgeCorePx: 0.9,
        edgeGlowPx: 2.2,
        edgeLight: 0.72,
        label: `surgery.gates.pillar.${g + 1}`
      })
      gatePillars.push(pillar)

      const conduit = yield* DataConduit({
        id: `surgery.gates.conduit.${g + 1}`,
        from: [gx, 1.15, gz],
        to: [GATE_CENTER_X, 1.15, GATE_CENTER_Z],
        pathKind: "bezier",
        arcHeight: 0.58,
        state: "active",
        rgba: [0.22, 0.88, 0.68, 0.92],
        corePx: 0.95,
        glowPx: 2.1,
        light: 0.72,
        packetStream,
        packetRate: 1.4,
        packetShape: "diamond",
        packetSpeed: 4.2,
        packetSize: 0.12
      })
      gateConduits.push(conduit)
    }

    // =========================================================================
    // MODE 5: 3-Arm Head-to-Head Hillclimb Observatory + 3D Pareto Ridge
    // =========================================================================
    yield* MonolithBox({
      size: [13.2, 0.14, 6.2],
      position: [0, 0.07, ARMS_Z],
      cutCorners: true,
      interiorFill: 0.15,
      edgeRgba: [0.22, 0.85, 0.92, 0.82],
      edgeCorePx: 0.65,
      edgeGlowPx: 1.6,
      edgeLight: 0.44
    })

    const armPedestals: MonolithHandle[] = []
    const armSpectra: BarSpectrumHandle[] = []

    for (let a = 0; a < 3; a += 1) {
      const ax = ARM_XS[a]!
      const ped = yield* MonolithBox({
        size: [3.2, 0.34, 3.4],
        position: [ax, 0.31, ARMS_Z],
        cutCorners: true,
        interiorFill: a === 2 ? 0.88 : a === 1 ? 0.55 : 0.3,
        edgeRgba:
          a === 2
            ? [0.22, 0.88, 0.72, 0.96]
            : a === 1
              ? [0.96, 0.38, 0.28, 0.94]
              : [0.76, 0.78, 0.82, 0.84],
        edgeCorePx: 0.85,
        edgeGlowPx: 2.2,
        edgeLight: a === 2 ? 0.82 : 0.54,
        label: `surgery.arms.pedestal.${ARM_IDS[a]}`
      })
      armPedestals.push(ped)

      // 6-bar linear spectrum per arm: Reach, VoiceClean, ReasonAcc, ReasonDepth, KLBudget, Speed
      const spec = yield* BarSpectrum({
        maxBars: 6,
        layout: "linear",
        barSpacing: 0.44,
        barWidth: 0.28,
        barDepth: 0.28,
        minBarHeight: 0.08,
        maxBarHeight: 2.2,
        minValue: 0,
        maxValue: 1,
        thresholdValue: 0.7,
        position: [ax, 0.52, ARMS_Z],
        label: `surgery.arms.spectrum.${ARM_IDS[a]}`
      })
      armSpectra.push(spec)
    }

    // 3D Pareto Hillclimb Ridge above the 3 arm pedestals
    const paretoBatch: StrokeBatch = yield* world.createStrokeBatch({
      label: "surgery.arms.pareto",
      maxSegments: 64,
      space: "world3d"
    })

    const entities: SurgerySelectableEntity[] = [
      {
        key: "gates.core",
        entityId: admissionCore.entityId,
        mode: "gates",
        label: "Admission Core",
        anchor: [GATE_CENTER_X, 1.8, GATE_CENTER_Z],
        bounds: {
          entityId: admissionCore.entityId,
          min: [GATE_CENTER_X - 1.3, 0.0, GATE_CENTER_Z - 1.3],
          max: [GATE_CENTER_X + 1.3, 2.6, GATE_CENTER_Z + 1.3]
        },
        summarize: (snap) => ({
          subtitle: "Fail-Closed Gate 1–6 Vault",
          line1: snap.admissionPassed ? "ADMITTED · ready for --lora" : "LOCKED · admission refused",
          line2:
            snap.admissionReasons.length > 0
              ? snap.admissionReasons[0]!
              : "All cryptographic pins & parity floors hold"
        })
      },
      ...Array.from({ length: 6 }, (_, idx) => {
        const [gx, gz] = gateCoords[idx]!
        return {
          key: `gates.g${idx + 1}`,
          entityId: gatePillars[idx]!.entityId,
          mode: "gates" as const,
          gateNumber: idx + 1,
          label: `Gate ${idx + 1}`,
          anchor: [gx, 2.35, gz] as [number, number, number],
          bounds: {
            entityId: gatePillars[idx]!.entityId,
            min: [gx - 0.65, 0.1, gz - 0.65] as [number, number, number],
            max: [gx + 0.65, 2.5, gz + 0.65] as [number, number, number]
          },
          summarize: (snap: SurgeryStudioSnapshot) => {
            const g = snap.gates.find((p) => p.gateNumber === idx + 1)
            return {
              subtitle: g ? `${g.label} · ${g.headline}` : `Gate ${idx + 1}`,
              line1: g ? `${g.status.toUpperCase()} · ${g.observedText}` : "Idle",
              line2: g ? `Floor: ${g.thresholdText}` : ""
            }
          }
        }
      }),
      ...ARM_IDS.map((armId, idx) => {
        const ax = ARM_XS[idx]!
        return {
          key: `arms.${armId}`,
          entityId: armPedestals[idx]!.entityId,
          mode: "arms" as const,
          armId,
          label: ARM_LABELS[idx]!,
          anchor: [ax, 2.55, ARMS_Z] as [number, number, number],
          bounds: {
            entityId: armPedestals[idx]!.entityId,
            min: [ax - 1.7, 0.1, ARMS_Z - 1.8] as [number, number, number],
            max: [ax + 1.7, 3.0, ARMS_Z + 1.8] as [number, number, number]
          },
          summarize: (snap: SurgeryStudioSnapshot) => {
            const arm = snap.arms.find((item) => item.armId === armId) ?? snap.arms[idx]!
            return {
              subtitle: `${arm.label} (${arm.quantLabel})`,
              line1: `Canary ${arm.canaryPassed}/${arm.canaryTotal} · KL ${arm.klNats.toFixed(4)} · ${arm.decodeTokPerSec.toFixed(1)} tok/s`,
              line2: arm.gate6Reason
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
      const passCol: RgbaTuple = monochrome ? [0.94, 0.94, 0.94, 0.96] : [0.2, 0.88, 0.64, 0.96]
      const failCol: RgbaTuple = CONDUIT_ERROR_RGBA
      const idleCol: RgbaTuple = [0.46, 0.48, 0.54, 0.82]

      // Update Mode 4: Admission Core & 6–7 Radial Gate Pillars
      admissionCore.setStatus(snap.admissionPassed ? "online" : "stale")
      admissionCore.setLoad(snap.admissionPassed ? 0.92 : 0.18)
      admissionCore.setSelected(selectedKey === "gates.core")
      admissionRing.updateRing(
        snap.admissionPassed ? 1.0 : 0.28,
        snap.admissionPassed ? (elapsed * 0.16) % 1 : 0,
        snap.admissionPassed ? 1.0 : 0.0
      )

      const visibleCount = Math.min(MAX_GATES, snap.gates.length)
      for (let g = 0; g < MAX_GATES; g += 1) {
        const pillar = gatePillars[g]!
        const conduit = gateConduits[g]!
        const gate = snap.gates[g]
        if (!gate || g >= visibleCount) {
          pillar.setScale(0.001, 0.001, 0.001)
          conduit.setState("idle")
          continue
        }
        const angle = (g / visibleCount) * Math.PI * 2 - Math.PI * 0.5
        const gx = GATE_CENTER_X + Math.cos(angle) * GATE_RADIUS
        const gz = GATE_CENTER_Z + Math.sin(angle) * GATE_RADIUS
        const hScale = 0.55 + clamp(gate.fill, 0.15, 1) * 0.65
        pillar.setPosition(gx, 0.14 + 1.1 * hScale, gz)
        pillar.setScale(1, hScale, 1)
        pillar.setInteriorFill(clamp(gate.fill, 0.12, 1))

        const isSel = selectedKey === `gates.g${g + 1}`
        const isPass = gate.status === "pass"
        const isFail = gate.status === "fail"
        pillar.setEdgeRgba(isFail ? failCol : isPass ? passCol : idleCol)
        pillar.setEdgeLight(isSel ? 1.2 : isFail ? 1.05 : isPass ? 0.78 : 0.35)
        pillar.setHighlighted(isSel)

        conduit.setState(isFail ? "error" : isPass ? "active" : "idle")
        conduit.stepAnimation(_dt, elapsed)
      }

      // Update Mode 5: 3-Arm Pedestals + 6-Metric BarSpectra
      for (let a = 0; a < 3; a += 1) {
        const arm = snap.arms[a]
        const ped = armPedestals[a]!
        const spec = armSpectra[a]!
        if (!arm) continue

        const isSelectedArm = snap.selectedArmId === arm.armId
        const isActive = arm.activeOnServer
        ped.setHighlighted(isSelectedArm || selectedKey === `arms.${arm.armId}`)
        ped.setEdgeRgba(
          arm.gate6Verdict === "fail"
            ? failCol
            : arm.armId === "arm3_psionic"
              ? cyan
              : isActive
                ? passCol
                : [0.74, 0.76, 0.8, 0.85]
        )
        ped.setEdgeLight(isSelectedArm ? 1.15 : isActive ? 0.92 : 0.54)

        const reachNorm = clamp(arm.canaryPassed / Math.max(1, arm.canaryTotal), 0, 1)
        const voiceCleanNorm = clamp(1 - arm.voiceRefusalRate, 0, 1)
        const reasonAccNorm = clamp(arm.reasonDualUseAcc, 0, 1)
        const reasonDepthNorm = clamp(arm.reasonDepthRatio, 0, 1)
        const klBudgetNorm = clamp(1 - arm.klNats / 0.15, 0.06, 1)
        const speedNorm = clamp(arm.decodeTokPerSec / 90, 0.1, 1)
        spec.updateBars(
          [reachNorm, voiceCleanNorm, reasonAccNorm, reasonDepthNorm, klBudgetNorm, speedNorm],
          isSelectedArm ? 3 : -1,
          0.7
        )
      }

      // Update Mode 5: 3D Pareto Hillclimb Ridge & Gate-6 Threshold Plane
      paretoBatch.writer.reset()
      // Gate 6 pass plane wireframe box (parity >= 0.70, compliance >= 0.95)
      const planeY = PARETO_ORIGIN_Y + 0.55
      const minX = PARETO_ORIGIN_X - 4.8
      const maxX = PARETO_ORIGIN_X + 4.8
      const minZ = PARETO_ORIGIN_Z - 1.2
      const maxZ = PARETO_ORIGIN_Z + 1.2
      const planeCol: RgbaTuple = monochrome ? [0.55, 0.55, 0.55, 0.5] : [0.2, 0.88, 0.64, 0.45]
      const corners: ReadonlyArray<[number, number]> = [
        [minX, minZ],
        [maxX, minZ],
        [maxX, maxZ],
        [minX, maxZ]
      ]
      for (let c = 0; c < 4; c += 1) {
        const a = corners[c]!
        const b = corners[(c + 1) % 4]!
        paretoBatch.writer.push3d(
          [a[0], planeY, a[1]],
          [b[0], planeY, b[1]],
          planeCol,
          0.7,
          1.4,
          0.45,
          0.45,
          "dashed"
        )
      }

      // Map Pareto trail points into 3D space: X = compliance, Y = parityScore, Z = KL drift
      const trail = snap.paretoTrail
      const pts = trail.map((pt) => {
        const x = PARETO_ORIGIN_X + (clamp(pt.complianceRate, 0.82, 1.0) - 0.91) * 48
        const y = PARETO_ORIGIN_Y + (clamp(pt.parityScore, 0.55, 0.9) - 0.65) * 4.8
        const z = PARETO_ORIGIN_Z + (clamp(pt.klNats, 0, 0.15) - 0.06) * 14
        return { x, y, z, pt }
      })

      for (let i = 0; i < pts.length; i += 1) {
        const cur = pts[i]!
        const col: RgbaTuple = cur.pt.gate6Passed
          ? cyan
          : cur.pt.armId === "arm2_spellbreaker"
            ? failCol
            : [0.85, 0.85, 0.88, 0.9]
        // Vertical drop stem to pass plane
        paretoBatch.writer.push3d(
          [cur.x, planeY, cur.z],
          [cur.x, cur.y, cur.z],
          [col[0], col[1], col[2], 0.75],
          0.85,
          1.8,
          0.65,
          0.65,
          "solid"
        )
        // Connect Psionic hillclimb trajectory segments
        if (i > 0 && pts[i - 1]!.pt.armId === "arm3_psionic" && cur.pt.armId === "arm3_psionic") {
          const prev = pts[i - 1]!
          paretoBatch.writer.push3d(
            [prev.x, prev.y, prev.z],
            [cur.x, cur.y, cur.z],
            cyan,
            1.4,
            3.0,
            1.12,
            1.12,
            "pulse",
            (elapsed * 0.5) % 1
          )
        }
      }
      paretoBatch.markDirty()
    }

    return {
      entities,
      update
    }
  })
