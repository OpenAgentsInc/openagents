import { Effect, Scope } from "effect"
import {
  AttentionArcs,
  BoxGeometry,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  MonolithBox,
  RingCylinder,
  World,
  clamp,
  type AttentionArcsHandle,
  type Effect3dError,
  type InstancedBatch,
  type MonolithHandle,
  type RgbaTuple,
  type RingCylinderHandle,
  type StrokeBatch
} from "../../../packages/effect-3d/index.ts"
import type { InferenceTelemetryFrame } from "../../shared/inference-telemetry.ts"
import { formatTokensCompact, type SelectableEntityDescriptor } from "./store.ts"

const ZONE_X = -4.0
const ZONE_Z = -24.0
const PRELUDE_SLOTS = 6
const LOOP_PHYS_BLOCKS = 12
const LOOP_PASSES = 3
const POSTLUDE_SLOTS = 6
const TOTAL_LOGICAL_SLOTS = PRELUDE_SLOTS + LOOP_PHYS_BLOCKS * LOOP_PASSES + POSTLUDE_SLOTS // 48
const LM_HEAD_SLOT_IDX = TOTAL_LOGICAL_SLOTS
const TOWER_CAPACITY = TOTAL_LOGICAL_SLOTS + 1
const HELIX_SEGMENTS_PER_ORBIT = 42
const DIM_RGBA: RgbaTuple = [0.46, 0.46, 0.46, 1.0]
const LIGHT_RGBA: RgbaTuple = [0.82, 0.82, 0.82, 1.0]

export interface Tier2LoopCoreHandle {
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
 * Tier 2 (`2 · LOOP CORE`): Looped MoE Transformer Tower (`inkling2_loop`).
 *
 * Exact 24-physical-block / 48-logical-slot architecture placed cleanly behind Station 2
 * at `(-4, 0, -24)` on the unified Grid:
 * - Slots `0..5`: Prelude stack (6 physical blocks at base)
 * - Slots `6..41`: Recurrent Loop Core (`12` physical blocks × `3` passes `L=1,2,3`) surrounded by
 *   3 concentric helical recurrence conduits & `loop_ctrl` pulse gates driven by real
 *   `tensorProbe.activeSlot` & `tensorProbe.slotDeltaNorms` (or telemetry-paced schematic when null)
 * - Slots `42..47`: Postlude stack (6 physical blocks) + LM Head crown (`200,058` vocab)
 * - 5:1 Hybrid Attention `<AttentionArcs>`: 40 SWA-1024 local arcs + 8 Global Full-Context GQA arcs
 * - Solid KV Prefix Cache Wall `<RingCylinder>` (`cachedTokens / promptTokens`)
 */
export const buildTier2LoopCore = (): Effect.Effect<
  Tier2LoopCoreHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    // Architectural base plinth anchoring the 48-slot tower
    const towerPlinth: MonolithHandle = yield* MonolithBox({
      position: [ZONE_X, 0.14, ZONE_Z],
      size: [3.2, 0.28, 3.2],
      cutCorners: true,
      edgeLight: 0.72,
      edgeCorePx: 0.85,
      edgeGlowPx: 3.6,
      label: "ihud.t2.plinth"
    })

    // 48 logical slots + LM Head crown in 1 InstancedBatch draw call
    const slabGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const towerGpuBuf = yield* gpu.createInstanceBuffer("ihud.t2.slots.gpu", TOWER_CAPACITY)
    const slotBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "ihud.t2.slots",
      geometryHandleId: slabGeom.id,
      capacity: TOWER_CAPACITY,
      gpuBufferHandleId: towerGpuBuf.id
    })

    // Precompute exact 3D placement for every logical slot (0..47) + LM head crown (48)
    const slotPosX = new Float32Array(TOWER_CAPACITY)
    const slotPosY = new Float32Array(TOWER_CAPACITY)
    const slotPosZ = new Float32Array(TOWER_CAPACITY)
    const slotScaleX = new Float32Array(TOWER_CAPACITY)
    const slotScaleY = new Float32Array(TOWER_CAPACITY)
    const slotScaleZ = new Float32Array(TOWER_CAPACITY)
    const slotRotY = new Float32Array(TOWER_CAPACITY)

    // Prelude: slots 0..5 (stacked dark-core slabs at base)
    for (let s = 0; s < PRELUDE_SLOTS; s++) {
      slotPosX[s] = ZONE_X
      slotPosY[s] = 0.42 + s * 0.15
      slotPosZ[s] = ZONE_Z
      slotScaleX[s] = 1.95 - s * 0.04
      slotScaleY[s] = 0.1
      slotScaleZ[s] = 1.95 - s * 0.04
      slotRotY[s] = 0
    }

    // Recurrent Loop Core: slots 6..41 = 12 physical blocks × 3 passes (L=1, L=2, L=3)
    for (let pass = 0; pass < LOOP_PASSES; pass++) {
      const orbitRadius = 0.72 + pass * 0.48
      const angleOffset = (pass * Math.PI * 2) / LOOP_PASSES
      for (let blk = 0; blk < LOOP_PHYS_BLOCKS; blk++) {
        const slotIdx = PRELUDE_SLOTS + pass * LOOP_PHYS_BLOCKS + blk
        const t = blk / (LOOP_PHYS_BLOCKS - 1)
        const angle = angleOffset + t * Math.PI * 1.45
        slotPosX[slotIdx] = ZONE_X + Math.cos(angle) * orbitRadius
        slotPosY[slotIdx] = 1.48 + t * 3.1
        slotPosZ[slotIdx] = ZONE_Z + Math.sin(angle) * orbitRadius
        slotScaleX[slotIdx] = 0.56
        slotScaleY[slotIdx] = 0.13
        slotScaleZ[slotIdx] = 0.36
        slotRotY[slotIdx] = -angle
      }
    }

    // Postlude: slots 42..47 (converging upper stack)
    for (let k = 0; k < POSTLUDE_SLOTS; k++) {
      const s = PRELUDE_SLOTS + LOOP_PHYS_BLOCKS * LOOP_PASSES + k
      slotPosX[s] = ZONE_X
      slotPosY[s] = 4.86 + k * 0.15
      slotPosZ[s] = ZONE_Z
      slotScaleX[s] = 1.55 - k * 0.08
      slotScaleY[s] = 0.1
      slotScaleZ[s] = 1.55 - k * 0.08
      slotRotY[s] = 0
    }

    // LM Head Crown (200,058 vocab output projection)
    slotPosX[LM_HEAD_SLOT_IDX] = ZONE_X
    slotPosY[LM_HEAD_SLOT_IDX] = 5.95
    slotPosZ[LM_HEAD_SLOT_IDX] = ZONE_Z
    slotScaleX[LM_HEAD_SLOT_IDX] = 0.92
    slotScaleY[LM_HEAD_SLOT_IDX] = 0.24
    slotScaleZ[LM_HEAD_SLOT_IDX] = 0.92
    slotRotY[LM_HEAD_SLOT_IDX] = Math.PI * 0.25

    for (let i = 0; i < TOWER_CAPACITY; i++) {
      slotBatch.setInstanceTransform(
        i,
        slotPosX[i]!,
        slotPosY[i]!,
        slotPosZ[i]!,
        0,
        slotRotY[i]!,
        0,
        slotScaleX[i]!,
        slotScaleY[i]!,
        slotScaleZ[i]!
      )
      slotBatch.setInstanceColor(i, 0.55, 0.55, 0.55, 1, 0.45)
      slotBatch.setInstanceState(i, 0.45, INSTANCE_FLAG_UNLIT, towerPlinth.entityId)
    }
    slotBatch.setCount(TOWER_CAPACITY)

    // 3-orbit helical recurrence conduits + central core spine + loop_ctrl return gates
    const helixStrokes: StrokeBatch = yield* world.createStrokeBatch({
      label: "ihud.t2.helix-conduits",
      maxSegments: 320,
      space: "world3d"
    })

    // 5:1 Hybrid Attention Arcs: 48 logical slots -> 8 Global Full-Context + 40 SWA-1024 Local
    const attentionArcs: AttentionArcsHandle = yield* AttentionArcs({
      maxTokens: 32_768,
      windowLen: 1024,
      slotCount: TOTAL_LOGICAL_SLOTS,
      globalStride: 6,
      railLength: 7.4,
      slotSpreadZ: 0.45,
      localArcHeight: 0.68,
      globalArcHeight: 2.35,
      cachedWallHeight: 0.46,
      position: [ZONE_X, 0.08, ZONE_Z + 4.35],
      label: "ihud.t2.attention-arcs"
    })

    // KV Prefix Cache Wall Cylinder beside the tower
    const kvWall: RingCylinderHandle = yield* RingCylinder({
      segments: 48,
      rings: 2,
      radius: 1.24,
      ringHeight: 0.36,
      ringGap: 0.08,
      segmentThickness: 0.13,
      maxSnapshots: 8,
      position: [ZONE_X + 4.35, 0.24, ZONE_Z - 0.2],
      label: "ihud.t2.kv-wall"
    })

    const entities: ReadonlyArray<SelectableEntityDescriptor> = [
      {
        key: "tier2:loop-core",
        entityId: towerPlinth.entityId,
        tier: 2,
        kind: "loop_core",
        label: "LOOPED MOE TOWER",
        anchor: [ZONE_X, 3.05, ZONE_Z],
        focusRadius: 10.6,
        bounds: {
          entityId: towerPlinth.entityId,
          min: [ZONE_X - 2.3, 0, ZONE_Z - 2.3],
          max: [ZONE_X + 2.3, 6.2, ZONE_Z + 2.3],
          label: "LOOPED MOE TOWER"
        },
        summarize: (f) => {
          const probe = f?.tensorProbe
          if (probe) {
            const slot = probe.activeSlot >= 0 ? probe.activeSlot : 0
            const zone = slot < 6 ? "PRELUDE" : slot < 42 ? `LOOP PASS ${Math.floor((slot - 6) / 12) + 1}` : "POSTLUDE"
            const norm = probe.slotDeltaNorms[slot] ?? 0
            return {
              subtitle: `LIVE PROBE · 48 SLOTS (${probe.loopCount}× LOOP)`,
              line1: `SLOT ${slot}/${probe.slotCount} · ${zone}`,
              line2: `RESIDUAL ||Δh||₂ ${norm.toFixed(3)} · POS ${probe.stepPos}`
            }
          }
          return {
            subtitle: f?.providerId === "psionic" ? "SCHEMATIC · 24 PHYS / 48 SLOTS" : "CLOUD SESSION · SCHEMATIC",
            line1: "6 PRELUDE · 12×3 LOOP · 6 POSTLUDE",
            line2: f ? `DECODE ${f.runtime.instantTokPerSec.toFixed(1)} T/S · LM HEAD 200K` : "AWAITING TELEMETRY"
          }
        }
      },
      {
        key: "tier2:attention",
        entityId: attentionArcs.entity.id,
        tier: 2,
        kind: "attention",
        label: "5:1 HYBRID ATTENTION",
        anchor: [ZONE_X, 1.15, ZONE_Z + 4.35],
        focusRadius: 8.4,
        bounds: {
          entityId: attentionArcs.entity.id,
          min: [ZONE_X - 3.9, 0, ZONE_Z + 3.5],
          max: [ZONE_X + 3.9, 2.5, ZONE_Z + 5.2],
          label: "5:1 HYBRID ATTENTION"
        },
        summarize: (f) => {
          const pos = f?.tensorProbe?.stepPos ?? (f ? f.runtime.promptTokens + f.runtime.completionTokens : 0)
          const hitPct = f ? Math.round(clamp(f.runtime.cacheHitRate, 0, 1) * 100) : 0
          return {
            subtitle: "40 SWA-1024 + 8 GLOBAL GQA",
            line1: `SEQ POS ${formatTokensCompact(pos)} / ${formatTokensCompact(f?.runtime.ctxLimit ?? 32_768)}`,
            line2: `PREFIX CACHE WALL ${hitPct}% HIT`
          }
        }
      },
      {
        key: "tier2:kv-wall",
        entityId: kvWall.entity.id,
        tier: 2,
        kind: "kv",
        label: "KV PREFIX WALL",
        anchor: [ZONE_X + 4.35, 0.9, ZONE_Z - 0.2],
        focusRadius: 6.4,
        bounds: {
          entityId: kvWall.entity.id,
          min: [ZONE_X + 2.9, 0, ZONE_Z - 1.6],
          max: [ZONE_X + 5.8, 1.35, ZONE_Z + 1.2],
          label: "KV PREFIX WALL"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "48-SLOT KV CACHE POOL",
              line1: "CACHED: —",
              line2: "VRAM: —"
            }
          }
          const hitPct = Math.round(clamp(f.runtime.cacheHitRate, 0, 1) * 100)
          return {
            subtitle: "48-SLOT PREFIX RING",
            line1: `CACHED ${formatTokensCompact(f.runtime.cachedTokens)} (${hitPct}%)`,
            line2: `KV POOL ${(f.hardware.kvCacheMb / 1024).toFixed(2)}GB`
          }
        }
      }
    ]

    const scratchA: [number, number, number] = [0, 0, 0]
    const scratchB: [number, number, number] = [0, 0, 0]
    const slotWeightsScratch = new Float32Array(TOTAL_LOGICAL_SLOTS)

    const setSelectedKey = (key: string | null): void => {
      towerPlinth.setHighlighted(key === "tier2:loop-core")
    }

    const update = (
      frame: InferenceTelemetryFrame | null,
      elapsed: number,
      _dt: number,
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
      const speed = frame ? clamp(frame.runtime.instantTokPerSec / 24, 0.45, 3.2) : 0.45
      const activeSlot =
        probe && probe.activeSlot >= 0
          ? Math.min(TOTAL_LOGICAL_SLOTS - 1, probe.activeSlot)
          : isActive
            ? Math.floor(((elapsed * speed * 0.55) % 1) * TOTAL_LOGICAL_SLOTS)
            : -1

      // Normalize slot delta norms when probe is present
      let maxNorm = 1.0
      if (probe && probe.slotDeltaNorms.length > 0) {
        maxNorm = 0.05
        for (let i = 0; i < probe.slotDeltaNorms.length; i++) {
          const v = Math.abs(probe.slotDeltaNorms[i] ?? 0)
          if (v > maxNorm) maxNorm = v
        }
      }

      for (let s = 0; s < TOTAL_LOGICAL_SLOTS; s++) {
        const probeNorm =
          probe && s < probe.slotDeltaNorms.length
            ? clamp(Math.abs(probe.slotDeltaNorms[s]!) / maxNorm, 0, 1)
            : null
        const dist = activeSlot >= 0 ? Math.abs(s - activeSlot) : 99
        const wave = dist <= 3 ? 1 - dist * 0.28 : 0
        const energy =
          probeNorm !== null
            ? Math.max(probeNorm, wave * 0.95)
            : isActive
              ? Math.max(0.18, wave)
              : 0.14
        slotWeightsScratch[s] = energy

        const isHot = s === activeSlot || (probeNorm !== null && probeNorm > 0.78)
        const scaleBoost = 1 + energy * 0.28
        slotBatch.setInstanceTransform(
          s,
          slotPosX[s]!,
          slotPosY[s]!,
          slotPosZ[s]!,
          0,
          slotRotY[s]!,
          0,
          slotScaleX[s]! * scaleBoost,
          slotScaleY[s]! * (1 + energy * 0.45),
          slotScaleZ[s]! * scaleBoost
        )

        if (isHot && !monochrome) {
          slotBatch.setInstanceColor(
            s,
            GRID_ACCENT_CYAN[0],
            GRID_ACCENT_CYAN[1],
            GRID_ACCENT_CYAN[2],
            1,
            0.85 + energy * 1.15
          )
        } else {
          const g = 0.28 + energy * 0.66
          slotBatch.setInstanceColor(s, g, g, g, 1, 0.35 + energy * 1.1)
        }
        slotBatch.setInstanceState(
          s,
          0.4 + energy * 1.25,
          isHot ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
          towerPlinth.entityId
        )
      }

      // LM Head crown pulses at top of tower
      const lmPulse = isActive ? 0.8 + 0.55 * (0.5 + 0.5 * Math.sin(elapsed * 4.0)) : 0.4
      slotBatch.setInstanceTransform(
        LM_HEAD_SLOT_IDX,
        slotPosX[LM_HEAD_SLOT_IDX]!,
        slotPosY[LM_HEAD_SLOT_IDX]!,
        slotPosZ[LM_HEAD_SLOT_IDX]!,
        0,
        elapsed * 0.35,
        0,
        0.92,
        0.24,
        0.92
      )
      slotBatch.setInstanceColor(
        LM_HEAD_SLOT_IDX,
        isActive && !monochrome ? GRID_ACCENT_CYAN[0] : 0.94,
        isActive && !monochrome ? GRID_ACCENT_CYAN[1] : 0.94,
        isActive && !monochrome ? GRID_ACCENT_CYAN[2] : 0.94,
        1,
        lmPulse
      )
      slotBatch.setInstanceState(
        LM_HEAD_SLOT_IDX,
        lmPulse,
        isActive ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
        towerPlinth.entityId
      )

      // Rebuild 3-orbit helical recurrence conduits + central axis + loop_ctrl return valves
      helixStrokes.clear()

      // Central structural spine connecting Prelude -> Loop Core -> Postlude -> LM Head
      scratchA[0] = ZONE_X
      scratchA[1] = 0.3
      scratchA[2] = ZONE_Z
      scratchB[0] = ZONE_X
      scratchB[1] = 5.95
      scratchB[2] = ZONE_Z
      helixStrokes.writer.push3d(
        scratchA,
        scratchB,
        isActive ? accentRgba : DIM_RGBA,
        0.9,
        4.0,
        isActive ? 1.1 : 0.45,
        isActive ? 1.35 : 0.45,
        isActive ? "pulse" : "solid",
        (elapsed * 0.75) % 1
      )

      // 3 concentric helical recurrence orbits (`L=1`, `L=2`, `L=3`)
      const activePass =
        activeSlot >= PRELUDE_SLOTS && activeSlot < PRELUDE_SLOTS + LOOP_PHYS_BLOCKS * LOOP_PASSES
          ? Math.floor((activeSlot - PRELUDE_SLOTS) / LOOP_PHYS_BLOCKS)
          : -1

      for (let pass = 0; pass < LOOP_PASSES; pass++) {
        const orbitR = 0.92 + pass * 0.5
        const angleBase = (pass * Math.PI * 2) / LOOP_PASSES
        const isPassHot = pass === activePass
        const rgba = isPassHot ? accentRgba : isActive ? LIGHT_RGBA : DIM_RGBA
        const baseLight = isPassHot ? 1.35 : isActive ? 0.72 : 0.34
        const pulsePhase = (elapsed * (0.45 + pass * 0.14) + pass * 0.33) % 1

        for (let seg = 0; seg < HELIX_SEGMENTS_PER_ORBIT; seg++) {
          const t0 = seg / HELIX_SEGMENTS_PER_ORBIT
          const t1 = (seg + 1) / HELIX_SEGMENTS_PER_ORBIT
          const a0 = angleBase + t0 * Math.PI * 2.0
          const a1 = angleBase + t1 * Math.PI * 2.0
          scratchA[0] = ZONE_X + Math.cos(a0) * orbitR
          scratchA[1] = 1.42 + t0 * 3.22
          scratchA[2] = ZONE_Z + Math.sin(a0) * orbitR
          scratchB[0] = ZONE_X + Math.cos(a1) * orbitR
          scratchB[1] = 1.42 + t1 * 3.22
          scratchB[2] = ZONE_Z + Math.sin(a1) * orbitR

          const dPulse = Math.abs(t0 - pulsePhase)
          const boost = isActive ? 0.55 + 0.95 * Math.exp(-dPulse * dPulse * 28) : 1
          helixStrokes.writer.push3d(
            scratchA,
            scratchB,
            rgba,
            isPassHot ? 0.95 : 0.7,
            isPassHot ? 4.4 : 2.6,
            baseLight * boost,
            baseLight * boost,
            "solid"
          )
        }

        // `loop_ctrl` recurrence return drop-line from top of orbit back to entry of next pass
        const retAngle = angleBase + Math.PI * 2.0
        scratchA[0] = ZONE_X + Math.cos(retAngle) * orbitR
        scratchA[1] = 4.64
        scratchA[2] = ZONE_Z + Math.sin(retAngle) * orbitR
        scratchB[0] = ZONE_X + Math.cos(retAngle + 0.35) * (orbitR + 0.18)
        scratchB[1] = 1.42
        scratchB[2] = ZONE_Z + Math.sin(retAngle + 0.35) * (orbitR + 0.18)
        helixStrokes.writer.push3d(
          scratchA,
          scratchB,
          isPassHot ? accentRgba : DIM_RGBA,
          0.75,
          3.2,
          isPassHot ? 1.15 : 0.42,
          isPassHot ? 1.15 : 0.42,
          "dashed",
          pulsePhase,
          10
        )
      }

      // 5:1 Hybrid Attention Arcs (40 SWA-1024 + 8 Global Full-Context)
      const seqPos = probe
        ? probe.stepPos
        : frame
          ? Math.max(128, frame.runtime.promptTokens + frame.runtime.completionTokens)
          : 1024
      const cacheHit = frame ? clamp(frame.runtime.cacheHitRate, 0, 1) : 0.45
      attentionArcs.setAttentionState(
        clamp(seqPos, 64, 32_768),
        cacheHit,
        (elapsed * 0.45) % 1,
        null,
        slotWeightsScratch
      )

      // KV Prefix Cache Wall Ring
      const ctxLimit = frame && frame.runtime.ctxLimit > 0 ? frame.runtime.ctxLimit : 32_768
      const kvFill = frame ? clamp(frame.runtime.promptTokens / ctxLimit, 0.08, 1) : 0.16
      const wrapPtr = clamp((seqPos % 1024) / 1024, 0, 0.999)
      kvWall.updateRing(kvFill, wrapPtr, kvFill * cacheHit, null, 0)
    }

    return {
      entities,
      update,
      setSelectedKey
    }
  })
