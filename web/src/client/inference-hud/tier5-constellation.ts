import { Effect, Scope } from "effect"
import {
  CONDUIT_ERROR_RGBA,
  DataConduit,
  DataPacketStream,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  PylonMesh,
  World,
  clamp,
  type ConduitState,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type PylonHandle,
  type PylonStatus,
  type RgbaTuple,
  type Vec3Tuple
} from "../../../packages/effect-3d/index.ts"
import type {
  InferenceSubagentTelemetry,
  InferenceTelemetryFrame
} from "../../shared/inference-telemetry.ts"
import { formatUsdCost, type SelectableEntityDescriptor } from "./store.ts"

const ZONE_X = 0.0
const ZONE_Z = -44.0
const ORBIT_RADIUS = 4.2
export const MAX_SUBAGENT_SLOTS = 8

interface SubagentSlotRuntime {
  readonly index: number
  readonly pylon: PylonHandle
  readonly tether: DataConduitHandle
  active: boolean
  subagentId: string | null
  label: string
  status: InferenceSubagentTelemetry["status"]
  toolCount: number
  posX: number
  posZ: number
}

export interface Tier5ConstellationHandle {
  readonly getEntities: () => ReadonlyArray<SelectableEntityDescriptor>
  readonly update: (
    frame: InferenceTelemetryFrame | null,
    elapsed: number,
    dt: number,
    monochrome: boolean
  ) => boolean
  readonly setSelectedKey: (key: string | null) => void
}

const subagentStatusToPylon = (status: InferenceSubagentTelemetry["status"]): PylonStatus => {
  if (status === "running") return "busy"
  if (status === "failed") return "draining"
  return "online"
}

const subagentStatusToConduit = (status: InferenceSubagentTelemetry["status"]): ConduitState => {
  if (status === "running") return "active"
  if (status === "failed") return "error"
  return "idle"
}

/**
 * Tier 5 (`5 · CONSTELLATION`): Multi-Model, Subagents & Hybrid Offload.
 *
 * Clean adjacent Grid zone at `(0, 0, -44)`:
 * - Root Coordinator `<PylonMesh archetype="cpu">` at center `(0, 0, -44)`
 * - 8 pre-allocated orbiting Subagent `<PylonMesh archetype="subagent">` satellites tethered
 *   by live `<DataConduit>` beams colored by status (`running` / `completed` / `failed`), hidden
 *   when unused for zero per-frame allocations!
 * - Clicking any active subagent pylon via `PickService` locks `<Reticle>`, populates the
 *   inspector card, and enables the 1-click **"Open Transcript"** button invoking
 *   `bridge.onOpenSubagentTranscript?.(subagentId)`.
 * - Local `$0.00` Psionic anchor (`x = -6.8`) vs. Cloud Gemini 4 Neon USD anchor (`x = +6.8`)
 *   with live Hybrid Offload conduits (`localOffloadCount`, `cloudFallbackCount`, `lastRoute`).
 */
export const buildTier5Constellation = (): Effect.Effect<
  Tier5ConstellationHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const packetStream: DataPacketStreamHandle = yield* DataPacketStream.create({
      capacity: 256,
      label: "ihud.t5.packets"
    })

    // Central Root Coordinator Pylon
    const coordinatorPylon: PylonHandle = yield* PylonMesh({
      archetype: "cpu",
      position: [ZONE_X, 0, ZONE_Z],
      status: "online",
      load: 0.25,
      sparkRate: 0.9,
      phaseSeed: 0.5,
      label: "ihud.t5.coordinator"
    })

    // Local $0.00 Psionic anchor pylon
    const localAnchorPylon: PylonHandle = yield* PylonMesh({
      archetype: "unified",
      position: [ZONE_X - 6.8, 0, ZONE_Z],
      status: "online",
      load: 0.15,
      sparkRate: 0.6,
      phaseSeed: 1.4,
      label: "ihud.t5.local-anchor"
    })

    // Cloud Gemini 4 Neon USD anchor pylon
    const cloudAnchorPylon: PylonHandle = yield* PylonMesh({
      archetype: "cloud",
      position: [ZONE_X + 6.8, 0, ZONE_Z],
      status: "online",
      load: 0.15,
      sparkRate: 0.6,
      phaseSeed: 2.3,
      label: "ihud.t5.cloud-anchor"
    })

    const localOffloadConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t5.c.local",
      from: [ZONE_X - 0.55, 0.72, ZONE_Z],
      to: [ZONE_X - 6.3, 0.95, ZONE_Z],
      pathKind: "bezier",
      arcHeight: 1.3,
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "square",
      packetSpeed: 0.75,
      packetSize: 0.14
    })

    const cloudOffloadConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t5.c.cloud",
      from: [ZONE_X + 0.55, 0.72, ZONE_Z],
      to: [ZONE_X + 6.3, 1.35, ZONE_Z],
      pathKind: "bezier",
      arcHeight: 1.65,
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "diamond",
      packetSpeed: 0.62,
      packetSize: 0.15
    })

    // 8 pre-allocated orbiting subagent slots (zero per-frame allocations)
    const slots: Array<SubagentSlotRuntime> = []
    for (let i = 0; i < MAX_SUBAGENT_SLOTS; i++) {
      const angle = (i / MAX_SUBAGENT_SLOTS) * Math.PI * 2 - Math.PI * 0.5
      const sx = ZONE_X + Math.cos(angle) * ORBIT_RADIUS
      const sz = ZONE_Z + Math.sin(angle) * ORBIT_RADIUS

      const pylon = yield* PylonMesh({
        archetype: "subagent",
        position: [sx, 0, sz],
        scale: [0, 0, 0],
        status: "offline",
        load: 0,
        sparkRate: 0,
        phaseSeed: i * 0.77,
        label: `ihud.t5.sub.${i}`
      })
      pylon.strokeBatch.setVisible(false)

      const tether = yield* DataConduit({
        id: `ihud.t5.tether.${i}`,
        from: [ZONE_X, 0.65, ZONE_Z],
        to: [sx, 0.62, sz],
        pathKind: "bezier",
        arcHeight: 0.85,
        state: "idle",
        packetStream,
        packetRate: 0,
        packetShape: "chevron",
        packetSpeed: 0.85,
        packetSize: 0.12
      })
      tether.strokeBatch.setVisible(false)

      slots.push({
        index: i,
        pylon,
        tether,
        active: false,
        subagentId: null,
        label: `SUBAGENT-${i + 1}`,
        status: "completed",
        toolCount: 0,
        posX: sx,
        posZ: sz
      })
    }

    const staticEntities: ReadonlyArray<SelectableEntityDescriptor> = [
      {
        key: "tier5:coordinator",
        entityId: coordinatorPylon.entityId,
        tier: 5,
        kind: "coordinator",
        label: "ROOT COORDINATOR",
        anchor: [ZONE_X, 1.45, ZONE_Z],
        focusRadius: 8.6,
        bounds: {
          entityId: coordinatorPylon.entityId,
          min: [ZONE_X - 0.9, 0, ZONE_Z - 0.9],
          max: [ZONE_X + 0.9, 2.8, ZONE_Z + 0.9],
          label: "ROOT COORDINATOR"
        },
        summarize: (f) => {
          const subs = f?.pipeline.subagents ?? []
          const running = subs.filter((s) => s.status === "running").length
          return {
            subtitle: "OPENAGENTS COORDINATOR",
            line1: `SUBAGENTS ${running} RUNNING / ${subs.length} TOTAL`,
            line2: `LAST OFFLOAD ${(f?.pipeline.hybridOffload.lastRoute ?? "none").toUpperCase()}`
          }
        }
      },
      {
        key: "tier5:local-anchor",
        entityId: localAnchorPylon.entityId,
        tier: 5,
        kind: "hardware",
        label: "LOCAL PSIONIC ($0.00)",
        anchor: [ZONE_X - 6.8, 1.65, ZONE_Z],
        focusRadius: 7.0,
        bounds: {
          entityId: localAnchorPylon.entityId,
          min: [ZONE_X - 7.7, 0, ZONE_Z - 0.9],
          max: [ZONE_X - 5.9, 3.3, ZONE_Z + 0.9],
          label: "LOCAL PSIONIC ($0.00)"
        },
        summarize: (f) => {
          const ho = f?.pipeline.hybridOffload
          return {
            subtitle: "SYSTEM-ONE LOCAL OFFLOAD",
            line1: `LOCAL ROUTES ${ho?.localOffloadCount ?? 0} · $0.00 LOCAL`,
            line2: f?.providerId === "psionic" ? `ACTIVE ${f.runtime.instantTokPerSec.toFixed(1)} T/S` : "STANDBY LANE"
          }
        }
      },
      {
        key: "tier5:cloud-anchor",
        entityId: cloudAnchorPylon.entityId,
        tier: 5,
        kind: "cloud",
        label: "CLOUD GEMINI 4 NEON",
        anchor: [ZONE_X + 6.8, 1.85, ZONE_Z],
        focusRadius: 7.4,
        bounds: {
          entityId: cloudAnchorPylon.entityId,
          min: [ZONE_X + 5.9, 0, ZONE_Z - 0.9],
          max: [ZONE_X + 7.7, 3.7, ZONE_Z + 0.9],
          label: "CLOUD GEMINI 4 NEON"
        },
        summarize: (f) => {
          const ho = f?.pipeline.hybridOffload
          return {
            subtitle: "CLOUD USD CREDIT LANE",
            line1: `CLOUD FALLBACKS ${ho?.cloudFallbackCount ?? 0}`,
            line2: `COST ${formatUsdCost(f)}`
          }
        }
      }
    ]

    let selectedKey: string | null = null
    let lastSubagentSignature = ""
    let cachedEntities: Array<SelectableEntityDescriptor> = [...staticEntities]
    let emitAccum = 0

    const rebuildEntityList = (): void => {
      const next: Array<SelectableEntityDescriptor> = [...staticEntities]
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!
        if (!slot.active || !slot.subagentId) continue
        const subId = slot.subagentId
        const key = `subagent:${subId}`
        const anchor: Vec3Tuple = [slot.posX, 1.25, slot.posZ]
        next.push({
          key,
          entityId: slot.pylon.entityId,
          tier: 5,
          kind: "subagent",
          label: slot.label.toUpperCase(),
          subagentId: subId,
          anchor,
          focusRadius: 5.8,
          bounds: {
            entityId: slot.pylon.entityId,
            min: [slot.posX - 0.7, 0, slot.posZ - 0.7],
            max: [slot.posX + 0.7, 2.5, slot.posZ + 0.7],
            label: slot.label.toUpperCase()
          },
          summarize: (f) => {
            const live = f?.pipeline.subagents.find((s) => s.id === subId)
            const status = live?.status ?? slot.status
            const toolCount = live?.toolCount ?? slot.toolCount
            return {
              subtitle: `SUBAGENT · ${status.toUpperCase()}`,
              line1: `ID ${subId} · ${toolCount} TOOLS`,
              line2: "CLICK OPEN TRANSCRIPT TO INSPECT"
            }
          }
        })
      }
      cachedEntities = next
    }

    const setSelectedKey = (key: string | null): void => {
      selectedKey = key
      coordinatorPylon.setSelected(key === "tier5:coordinator")
      localAnchorPylon.setSelected(key === "tier5:local-anchor")
      cloudAnchorPylon.setSelected(key === "tier5:cloud-anchor")
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!
        slot.pylon.setSelected(slot.active && slot.subagentId !== null && key === `subagent:${slot.subagentId}`)
      }
    }

    const update = (
      frame: InferenceTelemetryFrame | null,
      elapsed: number,
      dt: number,
      monochrome: boolean
    ): boolean => {
      const accentRgba: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const subs = frame?.pipeline.subagents ?? []
      const visibleCount = Math.min(MAX_SUBAGENT_SLOTS, subs.length)
      const phase = frame?.phase ?? "idle"
      const isActive =
        phase === "prefill" ||
        phase === "reasoning" ||
        phase === "tool_call" ||
        phase === "tool_exec" ||
        phase === "streaming" ||
        phase === "verifying"

      // Coordinator load scales with active phase + running subagents
      let runningCount = 0
      for (let i = 0; i < visibleCount; i++) {
        if (subs[i]!.status === "running") runningCount += 1
      }
      coordinatorPylon.setStatus(isActive || runningCount > 0 ? "busy" : "online")
      coordinatorPylon.setLoad(clamp(0.18 + runningCount * 0.2 + (isActive ? 0.35 : 0), 0.1, 1))
      coordinatorPylon.setSparkRate(isActive || runningCount > 0 ? 1.5 : 0.4)

      // Hybrid offload anchors ($0.00 local vs USD cloud)
      const ho = frame?.pipeline.hybridOffload
      const lastRoute = ho?.lastRoute ?? "none"
      const isLocal = frame?.providerId === "psionic" || lastRoute === "local"
      const isCloud = (frame !== null && frame.providerId !== "psionic") || lastRoute === "cloud"

      localAnchorPylon.setStatus(isLocal && isActive ? "busy" : "online")
      localAnchorPylon.setLoad(isLocal && isActive ? 0.72 : 0.15)
      localAnchorPylon.setPlinthRings([
        {
          fraction: clamp((ho?.localOffloadCount ?? 0) / 10, 0.12, 1),
          label: "$0.00 LOCAL",
          highlight: !monochrome && lastRoute === "local"
        }
      ])

      cloudAnchorPylon.setStatus(isCloud && isActive ? "busy" : "online")
      cloudAnchorPylon.setLoad(isCloud && isActive ? 0.68 : 0.12)
      cloudAnchorPylon.setPlinthRings([
        {
          fraction: clamp((ho?.cloudFallbackCount ?? 0) / 10, 0.1, 1),
          label: "USD CLOUD",
          highlight: !monochrome && lastRoute === "cloud"
        }
      ])

      localOffloadConduit.setState(
        lastRoute === "local" || (isLocal && isActive) ? "active" : "idle"
      )
      cloudOffloadConduit.setState(
        lastRoute === "cloud" || (isCloud && isActive) ? "active" : "idle"
      )

      // Update preallocated subagent satellites in-place
      let sig = `${visibleCount}:`
      const orbitBase = elapsed * 0.12
      for (let i = 0; i < MAX_SUBAGENT_SLOTS; i++) {
        const slot = slots[i]!
        if (i < visibleCount) {
          const sub = subs[i]!
          const angle = (i / Math.max(1, visibleCount)) * Math.PI * 2 - Math.PI * 0.5 + orbitBase
          const sx = ZONE_X + Math.cos(angle) * ORBIT_RADIUS
          const sz = ZONE_Z + Math.sin(angle) * ORBIT_RADIUS
          slot.active = true
          slot.subagentId = sub.id
          slot.label = sub.label
          slot.status = sub.status
          slot.toolCount = sub.toolCount
          slot.posX = sx
          slot.posZ = sz

          slot.pylon.setPosition(sx, 0, sz)
          slot.pylon.setScale(1, 1, 1)
          slot.pylon.strokeBatch.setVisible(true)
          slot.pylon.setStatus(subagentStatusToPylon(sub.status))
          slot.pylon.setLoad(
            sub.status === "running"
              ? clamp(0.45 + sub.toolCount * 0.08, 0.45, 0.96)
              : sub.status === "failed"
                ? 0.25
                : 0.12
          )
          slot.pylon.setSparkRate(sub.status === "running" ? 1.8 : 0.2)
          slot.pylon.setPlinthRings([
            {
              fraction: clamp(sub.toolCount / 12, 0.15, 1),
              label: `${sub.toolCount}T`,
              highlight: !monochrome && sub.status === "running"
            }
          ])
          slot.pylon.setSelected(selectedKey === `subagent:${sub.id}`)

          slot.tether.strokeBatch.setVisible(true)
          slot.tether.setEndpoints([ZONE_X, 0.65, ZONE_Z], [sx, 0.62, sz])
          slot.tether.setState(subagentStatusToConduit(sub.status))

          sig += `${sub.id}|${sub.status}|${Math.round(sx * 4)}|${Math.round(sz * 4)};`
        } else if (slot.active) {
          slot.active = false
          slot.subagentId = null
          slot.pylon.setScale(0, 0, 0)
          slot.pylon.setStatus("offline")
          slot.pylon.setSelected(false)
          slot.pylon.strokeBatch.setVisible(false)
          slot.tether.strokeBatch.setVisible(false)
          slot.tether.setState("idle")
        }
      }

      // Emit packets along active subagent tethers and hybrid offload lanes
      const safeDt = Math.max(0, Math.min(0.1, dt))
      if (safeDt > 0) {
        emitAccum += safeDt * (isActive || runningCount > 0 ? 2.2 : 0.4)
        while (emitAccum >= 1) {
          emitAccum -= 1
          if (lastRoute === "local" || (isLocal && isActive)) {
            localOffloadConduit.emitPacket("square", accentRgba, 0.8, 0.14)
          }
          if (lastRoute === "cloud" || (isCloud && isActive)) {
            cloudOffloadConduit.emitPacket("diamond", accentRgba, 0.65, 0.14)
          }
          for (let i = 0; i < visibleCount; i++) {
            const slot = slots[i]!
            if (slot.status === "running") {
              slot.tether.emitPacket("chevron", accentRgba, 0.9, 0.12)
            } else if (slot.status === "failed") {
              slot.tether.emitPacket("diamond", CONDUIT_ERROR_RGBA, 0.6, 0.12)
            }
          }
        }
      }

      if (sig !== lastSubagentSignature) {
        lastSubagentSignature = sig
        rebuildEntityList()
        return true
      }
      return false
    }

    return {
      getEntities: () => cachedEntities,
      update,
      setSelectedKey
    }
  })
