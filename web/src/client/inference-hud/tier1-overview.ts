import { Effect, Scope } from "effect"
import {
  BoxGeometry,
  CONDUIT_ERROR_RGBA,
  DataConduit,
  DataPacketStream,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  GridPlane,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  MonolithBox,
  PylonMesh,
  RingCylinder,
  World,
  clamp,
  type ConduitState,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type GridPlaneController,
  type InstancedBatch,
  type MonolithHandle,
  type PacketShape,
  type PylonArchetype,
  type PylonHandle,
  type PylonPlinthRing,
  type PylonStatus,
  type RgbaTuple,
  type RingCylinderHandle,
  type StrokeBatch,
  type Vec3Tuple
} from "../../../packages/effect-3d/index.ts"
import type {
  InferenceActiveChannel,
  InferenceHardwareArchetype,
  InferencePhase,
  InferenceTelemetryFrame
} from "../../shared/inference-telemetry.ts"
import {
  formatTokensCompact,
  formatUsdCost,
  type SelectableEntityDescriptor
} from "./store.ts"

const TOOL_OUTRIGGER_NAMES = ["Read", "Edit", "Bash", "Grep", "Search"] as const
const CORE_SPINE_BANDS = 24
const OBS_MASK_THRESHOLD_SNAP = new Float32Array([0.65])
const DIM_WIRE_RGBA: RgbaTuple = [0.42, 0.42, 0.42, 1.0]
const LIGHT_WHITE_RGBA: RgbaTuple = [0.84, 0.84, 0.84, 1.0]

const HW_ARCHETYPES: ReadonlyArray<InferenceHardwareArchetype> = [
  "unified",
  "gpu",
  "cpu",
  "cloud"
]

const channelToPacketShape = (channel: InferenceActiveChannel): PacketShape => {
  if (channel === "thinking") return "diamond"
  if (channel === "tool_json" || channel === "tool_text") return "chevron"
  return "square"
}

const phaseToPylonStatus = (phase: InferencePhase): PylonStatus => {
  switch (phase) {
    case "prefill":
    case "reasoning":
    case "tool_call":
    case "tool_exec":
    case "streaming":
    case "verifying":
      return "busy"
    case "booting":
    case "aborted":
      return "draining"
    case "error":
      return "stale"
    case "idle":
    default:
      return "online"
  }
}

const matchOutriggerIndex = (toolName: string): number => {
  const lower = toolName.toLowerCase()
  if (lower.includes("read") || lower.includes("view") || lower.includes("cat")) return 0
  if (lower.includes("edit") || lower.includes("write") || lower.includes("patch")) return 1
  if (lower.includes("bash") || lower.includes("shell") || lower.includes("exec") || lower.includes("run")) return 2
  if (lower.includes("grep") || lower.includes("ripgrep") || lower.includes("glob")) return 3
  return 4
}

export interface Tier1OverviewHandle {
  readonly gridPlane: GridPlaneController
  readonly entities: ReadonlyArray<SelectableEntityDescriptor>
  readonly update: (
    frame: InferenceTelemetryFrame | null,
    elapsed: number,
    dt: number,
    monochrome: boolean
  ) => void
  readonly setSelectedKey: (key: string | null) => void
  readonly triggerReceiptAtRenderer: (monochrome: boolean) => void
}

/**
 * Tier 1 (`1 · OVERVIEW`): Macro Grid Pipeline Topology on The Grid.
 *
 * Stations:
 * - Station 1 (`x = -12, z = 0`): Dynamic Hardware Pylon (`unified` / `gpu` / `cpu` / `cloud`)
 *   with concentric memory budget plinth rings (`weights`, `kv`, `scratch`, `headroom`).
 * - Station 2 (`x = -4, z = 0`): Psionic Tensor Core chamfered monolith enclosing a 24-band
 *   48-slot glowing core spine + adjacent DSpark Satellite (`mtp.safetensors`) + KV Cache RingCylinder.
 * - Loopback SSE Conduit (`x = -4 -> +5`) + typed `DataPacketStream` (`diamond` thinking,
 *   `square` text, `chevron` tool JSON/text).
 * - Station 3 (`x = +5, z = 0`): OpenCode v2 Effect Hub + 65% obs-mask context RingCylinder +
 *   5 radiating Tool Outrigger Pads (`Read`, `Edit`, `Bash`, `Grep`, `Search`).
 * - Station 4 (`x = +12, z = 0`): Browser / `BareApp` Terminal (desk + screen monolith + floor receipt rings).
 * - Horizon (`x = 0, z = -14`): Cloud Gemini 4 Neon Spire + hybrid offload conduit.
 */
export const buildTier1Overview = (): Effect.Effect<
  Tier1OverviewHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    // Shared analytical floor grid spanning all 5 zones (1 draw call)
    const gridPlane = yield* GridPlane({
      minorSpacing: 4,
      majorEvery: 6,
      minorLight: 0.24,
      majorLight: 0.55,
      fogStart: 8,
      fogEnd: 135,
      extent: 280,
      color: GRID_MONOCHROME_WHITE
    })

    // Shared single-draw packet stream for Tier 1 conduits
    const packetStream: DataPacketStreamHandle = yield* DataPacketStream.create({
      capacity: 512,
      label: "ihud.t1.packets"
    })

    // ---- Station 1 (x = -12, z = 0): Dynamic Hardware Pylon (4 preallocated archetypes) ----
    const hwPylons = new Map<InferenceHardwareArchetype, PylonHandle>()
    for (let i = 0; i < HW_ARCHETYPES.length; i++) {
      const arch: PylonArchetype = HW_ARCHETYPES[i]!
      const visible = arch === "unified"
      const pylon = yield* PylonMesh({
        archetype: arch,
        position: [-12, 0, 0],
        scale: visible ? [1, 1, 1] : [0, 0, 0],
        status: visible ? "online" : "offline",
        load: 0,
        sparkRate: 0.8,
        phaseSeed: 0.35 + i * 0.2,
        label: `ihud.t1.hw.${arch}`
      })
      pylon.strokeBatch.setVisible(visible)
      hwPylons.set(arch, pylon)
    }
    let activeArchetype: InferenceHardwareArchetype = "unified"

    // ---- Station 2 (x = -4, z = 0): Psionic Tensor Core + 48-Slot Spine + DSpark + KV Ring ----
    const psionicCore: MonolithHandle = yield* MonolithBox({
      position: [-4, 1.7, 0],
      size: [2.2, 3.4, 2.2],
      cutCorners: true,
      edgeLight: 0.86,
      edgeCorePx: 0.95,
      edgeGlowPx: 4.4,
      interiorFill: 0.22,
      label: "ihud.t1.psionic-core"
    })

    const spineGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const spineGpuBuf = yield* gpu.createInstanceBuffer("ihud.t1.core-spine.gpu", CORE_SPINE_BANDS)
    const coreSpineBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "ihud.t1.core-spine",
      geometryHandleId: spineGeom.id,
      capacity: CORE_SPINE_BANDS,
      gpuBufferHandleId: spineGpuBuf.id
    })
    for (let i = 0; i < CORE_SPINE_BANDS; i++) {
      const y = 0.26 + (i / (CORE_SPINE_BANDS - 1)) * 2.86
      const isLoop = i >= 3 && i < 21
      const w = isLoop ? 1.48 : 1.08
      coreSpineBatch.setInstanceTransform(i, -4, y, 0, 0, 0, 0, w, 0.055, w)
      coreSpineBatch.setInstanceColor(i, 0.72, 0.72, 0.72, 1, 0.5)
      coreSpineBatch.setInstanceState(i, 0.5, INSTANCE_FLAG_UNLIT, psionicCore.entityId)
    }
    coreSpineBatch.setCount(CORE_SPINE_BANDS)

    const dsparkSatellite: MonolithHandle = yield* MonolithBox({
      position: [-6.4, 0.75, 2.15],
      size: [0.92, 1.5, 0.92],
      cutCorners: true,
      edgeLight: 0.3,
      edgeRgba: DIM_WIRE_RGBA,
      edgeCorePx: 0.8,
      edgeGlowPx: 3.4,
      label: "ihud.t1.dspark"
    })

    const kvCylinder: RingCylinderHandle = yield* RingCylinder({
      segments: 32,
      rings: 2,
      radius: 1.05,
      ringHeight: 0.34,
      ringGap: 0.08,
      segmentThickness: 0.12,
      maxSnapshots: 4,
      position: [-1.45, 0.2, 2.35],
      label: "ihud.t1.kv-ring"
    })

    // ---- Station 3 (x = +5, z = 0): OpenCode v2 Effect Hub + 65% Context Ring + 5 Tool Pads ----
    const openCodeHub: MonolithHandle = yield* MonolithBox({
      position: [5, 1.15, 0],
      size: [2.0, 2.3, 2.0],
      cutCorners: true,
      edgeLight: 0.82,
      edgeCorePx: 0.9,
      edgeGlowPx: 4.0,
      interiorFill: 0.12,
      label: "ihud.t1.opencode-hub"
    })

    const ctxRing: RingCylinderHandle = yield* RingCylinder({
      segments: 40,
      rings: 1,
      radius: 1.72,
      ringHeight: 0.22,
      segmentThickness: 0.1,
      maxSnapshots: 4,
      initialSnapshots: OBS_MASK_THRESHOLD_SNAP,
      position: [5, 0.14, 0],
      label: "ihud.t1.ctx-ring"
    })

    // 5 Tool Outrigger Pads in 1 InstancedBatch + 1 StrokeBatch
    const toolGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const toolGpuBuf = yield* gpu.createInstanceBuffer("ihud.t1.tool-pads.gpu", TOOL_OUTRIGGER_NAMES.length)
    const toolPadBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "ihud.t1.tool-pads",
      geometryHandleId: toolGeom.id,
      capacity: TOOL_OUTRIGGER_NAMES.length,
      gpuBufferHandleId: toolGpuBuf.id
    })
    const toolOutriggerStrokes: StrokeBatch = yield* world.createStrokeBatch({
      label: "ihud.t1.tool-strokes",
      maxSegments: 96,
      space: "world3d"
    })

    const toolPadCoords: Array<Vec3Tuple> = []
    for (let i = 0; i < TOOL_OUTRIGGER_NAMES.length; i++) {
      const angle = (-0.65 + (i / (TOOL_OUTRIGGER_NAMES.length - 1)) * 1.3) * Math.PI * 0.55 + Math.PI * 0.5
      const r = 3.15
      const px = 5 + Math.cos(angle) * r
      const pz = Math.sin(angle) * r
      toolPadCoords.push([px, 0.14, pz])
      toolPadBatch.setInstanceTransform(i, px, 0.14, pz, 0, -angle, 0, 0.58, 0.24, 0.58)
      toolPadBatch.setInstanceColor(i, 0.35, 0.35, 0.35, 1, 0.45)
      toolPadBatch.setInstanceState(i, 0.45, INSTANCE_FLAG_UNLIT, openCodeHub.entityId)
    }
    toolPadBatch.setCount(TOOL_OUTRIGGER_NAMES.length)
    const toolPadActivity = new Float32Array(TOOL_OUTRIGGER_NAMES.length)

    // ---- Station 4 (x = +12, z = 0): Browser / BareApp Terminal (Desk + Screen Monoliths) ----
    const terminalDesk: MonolithHandle = yield* MonolithBox({
      position: [12, 0.42, 0.1],
      size: [1.85, 0.84, 1.15],
      cutCorners: false,
      edgeLight: 0.7,
      edgeCorePx: 0.82,
      edgeGlowPx: 3.4,
      label: "ihud.t1.terminal-desk"
    })
    const terminalScreen: MonolithHandle = yield* MonolithBox({
      position: [12, 1.52, -0.22],
      size: [1.65, 1.24, 0.18],
      cutCorners: true,
      edgeLight: 0.88,
      edgeCorePx: 0.9,
      edgeGlowPx: 4.2,
      interiorFill: 0.15,
      label: "ihud.t1.terminal-screen"
    })

    // ---- Horizon (x = 0, z = -14): Cloud Gemini 4 Neon Spire ----
    const cloudSpire: PylonHandle = yield* PylonMesh({
      archetype: "cloud",
      position: [0, 0, -14],
      status: "online",
      load: 0.15,
      sparkRate: 0.6,
      phaseSeed: 2.1,
      label: "ihud.t1.cloud-spire"
    })

    // ---- Inter-Station Vector Conduits ----
    const hwToPsionicConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t1.c.hw-psionic",
      from: [-11.4, 0.24, 0],
      to: [-5.1, 0.24, 0],
      pathKind: "ground",
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "square",
      packetSpeed: 0.9,
      packetSize: 0.13
    })

    const sseConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t1.c.sse",
      from: [-2.9, 1.65, 0],
      to: [4.0, 1.45, 0],
      pathKind: "bezier",
      arcHeight: 1.55,
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "square",
      packetSpeed: 0.72,
      packetSize: 0.15
    })

    const ipcConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t1.c.ipc",
      from: [6.0, 1.25, 0],
      to: [11.08, 1.12, -0.05],
      pathKind: "manhattan",
      elevationY: 1.85,
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "square",
      packetSpeed: 0.85,
      packetSize: 0.13
    })

    const cloudOffloadConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t1.c.cloud",
      from: [4.6, 1.8, -0.95],
      to: [0, 1.55, -13.6],
      pathKind: "bezier",
      arcHeight: 2.4,
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "diamond",
      packetSpeed: 0.56,
      packetSize: 0.15
    })

    const dsparkConduit: DataConduitHandle = yield* DataConduit({
      id: "ihud.t1.c.dspark",
      from: [-6.0, 0.9, 1.72],
      to: [-4.95, 1.25, 0.95],
      pathKind: "bezier",
      arcHeight: 0.45,
      state: "idle",
      packetStream,
      packetRate: 0,
      packetShape: "diamond",
      packetSpeed: 1.1,
      packetSize: 0.11
    })

    // ---- Pickable Station Descriptors ----
    const hwAliases = HW_ARCHETYPES.map((a) => hwPylons.get(a)!.entityId)
    const entities: ReadonlyArray<SelectableEntityDescriptor> = [
      {
        key: "station:hardware",
        entityId: hwPylons.get("unified")!.entityId,
        aliasEntityIds: hwAliases,
        tier: 1,
        kind: "hardware",
        label: "HARDWARE PYLON",
        anchor: [-12, 1.65, 0],
        focusRadius: 7.2,
        bounds: {
          entityId: hwPylons.get("unified")!.entityId,
          min: [-12.9, 0, -0.9],
          max: [-11.1, 3.6, 0.9],
          label: "HARDWARE PYLON"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "COMPUTE HOST",
              line1: "AWAITING HARDWARE SNAPSHOT",
              line2: "MEMORY RINGS: —"
            }
          }
          const usedGb = (
            (f.hardware.weightsMb + f.hardware.kvCacheMb + f.hardware.scratchMb) /
            1024
          ).toFixed(1)
          const totalGb = f.hardware.totalMb > 0 ? `${(f.hardware.totalMb / 1024).toFixed(0)}GB` : "—"
          return {
            subtitle: `${f.hardware.archetype.toUpperCase()} · ${f.hardware.backend.toUpperCase()}`,
            line1: `${f.hardware.deviceName.toUpperCase()}`,
            line2: `MEM ${usedGb}/${totalGb} · HEADROOM ${(f.hardware.headroomMb / 1024).toFixed(1)}GB`
          }
        }
      },
      {
        key: "station:psionic",
        entityId: psionicCore.entityId,
        tier: 1,
        kind: "psionic",
        label: "PSIONIC TENSOR CORE",
        anchor: [-4, 2.35, 0],
        focusRadius: 7.8,
        bounds: {
          entityId: psionicCore.entityId,
          min: [-5.2, 0, -1.2],
          max: [-2.8, 3.6, 1.2],
          label: "PSIONIC TENSOR CORE"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "48-SLOT LOOPED MOE",
              line1: "6 PRELUDE · 12×3 LOOP · 6 POSTLUDE",
              line2: "AWAITING STREAM"
            }
          }
          const tps = f.runtime.instantTokPerSec
          return {
            subtitle: f.providerId === "psionic" ? "LOCAL LOOPED MOE" : "REMOTE MODEL CORE",
            line1: `DECODE ${tps > 0 ? `${tps.toFixed(1)} T/S` : "IDLE"} · ITL ${Math.round(f.runtime.lastItlMs)}MS`,
            line2: `CH ${f.runtime.activeChannel.toUpperCase()} · ${formatUsdCost(f)}`
          }
        }
      },
      {
        key: "station:dspark",
        entityId: dsparkSatellite.entityId,
        tier: 1,
        kind: "dspark",
        label: "DSPARK SATELLITE",
        anchor: [-6.4, 1.25, 2.15],
        focusRadius: 5.5,
        bounds: {
          entityId: dsparkSatellite.entityId,
          min: [-7.0, 0, 1.55],
          max: [-5.8, 1.7, 2.75],
          label: "DSPARK SATELLITE"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "MTP SPECULATIVE DRAFTER",
              line1: "STATUS: STANDBY",
              line2: "MTP.SAFETENSORS"
            }
          }
          const step = f.tensorProbe?.dsparkStep
          return {
            subtitle: f.runtime.dsparkActive ? "ACTIVE SPECULATION" : f.runtime.dsparkEnabled ? "ARMED" : "DISABLED",
            line1: step
              ? `ACCEPTED ${step.acceptedCount}/${step.draftedIds.length} TOKENS`
              : f.runtime.dsparkActive
                ? "VERIFYING SPECULATIVE DRAFTS"
                : "STANDARD AUTOREGRESSIVE STEP",
            line2: step
              ? `DRAFT ${step.draftMs.toFixed(1)}MS · VERIFY ${step.verifyMs.toFixed(1)}MS`
              : "MTP.SAFETENSORS"
          }
        }
      },
      {
        key: "station:kv",
        entityId: kvCylinder.entity.id,
        tier: 1,
        kind: "kv",
        label: "KV PREFIX CACHE",
        anchor: [-1.45, 0.85, 2.35],
        focusRadius: 5.6,
        bounds: {
          entityId: kvCylinder.entity.id,
          min: [-2.6, 0, 1.2],
          max: [-0.3, 1.1, 3.5],
          label: "KV PREFIX CACHE"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "5:1 SWA / FULL KV RING",
              line1: "HIT RATE: —",
              line2: "CACHED: 0 TOK"
            }
          }
          const hitPct = Math.round(clamp(f.runtime.cacheHitRate, 0, 1) * 100)
          return {
            subtitle: "APPEND-ONLY PREFIX CACHE",
            line1: `HIT ${hitPct}% · ${formatTokensCompact(f.runtime.cachedTokens)} / ${formatTokensCompact(f.runtime.promptTokens)}`,
            line2: `KV MEM ${(f.hardware.kvCacheMb / 1024).toFixed(2)}GB`
          }
        }
      },
      {
        key: "station:opencode",
        entityId: openCodeHub.entityId,
        tier: 1,
        kind: "opencode",
        label: "OPENCODE EFFECT HUB",
        anchor: [5, 1.9, 0],
        focusRadius: 7.4,
        bounds: {
          entityId: openCodeHub.entityId,
          min: [3.6, 0, -1.5],
          max: [6.4, 2.6, 1.5],
          label: "OPENCODE EFFECT HUB"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "SDK + HARNESS HUB",
              line1: "CTX 0% · 65% OBS-MASK GATE",
              line2: "TOOLS 0 · SUBAGENTS 0"
            }
          }
          const ctxPct = Math.round(clamp(f.pipeline.harnessCtxFraction, 0, 1) * 100)
          const runningTools = f.pipeline.activeTools.filter((t) => t.state === "running").length
          return {
            subtitle: f.pipeline.harnessObsMaskTriggered ? "OBS-MASK TRIGGERED" : "APPEND-ONLY HARNESS",
            line1: `CTX ${ctxPct}% (${formatTokensCompact(f.runtime.promptTokens)}/${formatTokensCompact(f.runtime.ctxLimit)})`,
            line2: `TOOLS ${runningTools}/${f.pipeline.activeTools.length} · SUBS ${f.pipeline.subagents.length}`
          }
        }
      },
      {
        key: "station:renderer",
        entityId: terminalScreen.entityId,
        aliasEntityIds: [terminalDesk.entityId, terminalScreen.entityId],
        tier: 1,
        kind: "renderer",
        label: "BAREAPP TERMINAL",
        anchor: [12, 1.55, 0],
        focusRadius: 6.4,
        bounds: {
          entityId: terminalScreen.entityId,
          min: [10.9, 0, -0.8],
          max: [13.1, 2.3, 0.8],
          label: "BAREAPP TERMINAL"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "ELECTRON RENDERER",
              line1: "IPC HOP: —",
              line2: "LAST TOKEN: —"
            }
          }
          const ipcMs = f.pipeline.stageLatencyMs.ipcHopMs
          return {
            subtitle: "OA_IPC.EVENT -> MARKDOWN",
            line1: `IPC ${ipcMs > 0 ? `${ipcMs.toFixed(1)}MS` : "—"} · OUT ${formatTokensCompact(f.runtime.completionTokens)} TOK`,
            line2: f.runtime.lastTokenPreview ? `TOK "${f.runtime.lastTokenPreview}"` : "STREAM READY"
          }
        }
      },
      {
        key: "station:cloud",
        entityId: cloudSpire.entityId,
        tier: 1,
        kind: "cloud",
        label: "CLOUD NEON SPIRE",
        anchor: [0, 1.9, -14],
        focusRadius: 7.4,
        bounds: {
          entityId: cloudSpire.entityId,
          min: [-1.0, 0, -15.0],
          max: [1.0, 3.8, -13.0],
          label: "CLOUD NEON SPIRE"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "GEMINI 4 NEON GATEWAY",
              line1: "HYBRID OFFLOAD STANDBY",
              line2: "COST: $0.00"
            }
          }
          const ho = f.pipeline.hybridOffload
          return {
            subtitle: `LAST ROUTE ${ho.lastRoute.toUpperCase()}`,
            line1: `LOCAL ${ho.localOffloadCount} ($0.00) · CLOUD ${ho.cloudFallbackCount}`,
            line2: `SESSION COST ${formatUsdCost(f)}`
          }
        }
      }
    ]

    let selectedKey: string | null = null
    let prevPhase: InferencePhase = "idle"
    let prevDoneToolsCount = 0
    let sseEmitAccum = 0
    let ipcEmitAccum = 0
    let hwEmitAccum = 0
    let cloudEmitAccum = 0
    let lastMonochrome = false

    const scratchA: [number, number, number] = [0, 0, 0]
    const scratchB: [number, number, number] = [0, 0, 0]

    const setSelectedKey = (key: string | null): void => {
      selectedKey = key
      for (const arch of HW_ARCHETYPES) {
        hwPylons.get(arch)!.setSelected(key === "station:hardware" && arch === activeArchetype)
      }
      psionicCore.setHighlighted(key === "station:psionic")
      dsparkSatellite.setHighlighted(key === "station:dspark")
      openCodeHub.setHighlighted(key === "station:opencode")
      terminalScreen.setHighlighted(key === "station:renderer")
      cloudSpire.setSelected(key === "station:cloud")
    }

    const triggerReceiptAtRenderer = (monochrome: boolean): void => {
      const color: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      gridPlane.triggerPulseRing(12, 0, color, {
        startRadius: 0.65,
        endRadius: 3.4,
        durationSec: 1.15
      })
    }

    const update = (
      frame: InferenceTelemetryFrame | null,
      elapsed: number,
      dt: number,
      monochrome: boolean
    ): void => {
      lastMonochrome = monochrome
      const accentRgba: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const phase: InferencePhase = frame?.phase ?? "idle"
      const isActive =
        phase === "prefill" ||
        phase === "reasoning" ||
        phase === "tool_call" ||
        phase === "tool_exec" ||
        phase === "streaming" ||
        phase === "verifying"
      const isCloudSession = frame !== null && frame.providerId !== "psionic"

      // 1. Hardware Pylon archetype + concentric memory plinth rings
      const targetArchetype: InferenceHardwareArchetype = frame?.hardware.archetype ?? "unified"
      if (targetArchetype !== activeArchetype) {
        const oldPylon = hwPylons.get(activeArchetype)!
        oldPylon.setScale(0, 0, 0)
        oldPylon.setStatus("offline")
        oldPylon.setSelected(false)
        oldPylon.strokeBatch.setVisible(false)

        const newPylon = hwPylons.get(targetArchetype)!
        newPylon.setScale(1, 1, 1)
        newPylon.strokeBatch.setVisible(true)
        newPylon.setSelected(selectedKey === "station:hardware")
        activeArchetype = targetArchetype
      }

      const activeHwPylon = hwPylons.get(activeArchetype)!
      const tpsNorm = frame ? clamp(frame.runtime.instantTokPerSec / 65, 0, 1) : 0
      const hwLoad = isActive ? Math.max(0.32, tpsNorm) : phase === "booting" ? 0.28 : 0.08
      activeHwPylon.setStatus(phaseToPylonStatus(phase))
      activeHwPylon.setLoad(hwLoad)
      activeHwPylon.setSparkRate(isActive ? 0.9 + tpsNorm * 2.8 : 0.25)

      if (frame && frame.hardware.totalMb > 0) {
        const total = frame.hardware.totalMb
        const rings: Array<PylonPlinthRing> = [
          {
            fraction: clamp(frame.hardware.weightsMb / total, 0.04, 1),
            label: "WEIGHTS",
            highlight: !monochrome && isActive
          },
          {
            fraction: clamp((frame.hardware.weightsMb + frame.hardware.kvCacheMb) / total, 0.06, 1),
            label: "KV"
          },
          {
            fraction: clamp(
              (frame.hardware.weightsMb + frame.hardware.kvCacheMb + frame.hardware.scratchMb) / total,
              0.08,
              1
            ),
            label: "SCRATCH"
          },
          {
            fraction: clamp(frame.hardware.headroomMb / total, 0.05, 1),
            label: "HEADROOM"
          }
        ]
        activeHwPylon.setPlinthRings(rings)
      }

      // 2. Psionic Tensor Core + 48-slot glowing internal spine
      const ctxFrac = frame
        ? frame.runtime.ctxLimit > 0
          ? clamp(frame.runtime.promptTokens / frame.runtime.ctxLimit, 0, 1)
          : clamp(frame.pipeline.harnessCtxFraction, 0, 1)
        : 0.14
      const coreFill = isActive
        ? phase === "prefill"
          ? 0.25 + 0.7 * ((elapsed * 1.15) % 1)
          : 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(elapsed * 2.4))
        : Math.max(0.12, ctxFrac * 0.6)
      psionicCore.setInteriorFill(coreFill)
      psionicCore.setEdgeLight(isActive ? 1.15 : 0.72)

      const activeBand =
        frame?.tensorProbe && frame.tensorProbe.activeSlot >= 0
          ? Math.floor((frame.tensorProbe.activeSlot / Math.max(1, frame.tensorProbe.slotCount)) * CORE_SPINE_BANDS)
          : isActive
            ? Math.floor(((elapsed * (phase === "prefill" ? 2.4 : 1.1)) % 1) * CORE_SPINE_BANDS)
            : -1

      for (let i = 0; i < CORE_SPINE_BANDS; i++) {
        const isLoop = i >= 3 && i < 21
        const dist = activeBand >= 0 ? Math.abs(i - activeBand) : 99
        const wave = dist <= 2 ? 1 - dist * 0.35 : 0
        const intensity = isActive ? (isLoop ? 0.52 : 0.35) + wave * 1.15 : isLoop ? 0.26 : 0.18
        if (wave > 0.4 && !monochrome) {
          coreSpineBatch.setInstanceColor(
            i,
            GRID_ACCENT_CYAN[0],
            GRID_ACCENT_CYAN[1],
            GRID_ACCENT_CYAN[2],
            1,
            intensity
          )
        } else {
          const lum = isActive ? 0.85 : 0.55
          coreSpineBatch.setInstanceColor(i, lum, lum, lum, 1, intensity)
        }
        coreSpineBatch.setInstanceState(
          i,
          intensity,
          wave > 0.5 ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
          psionicCore.entityId
        )
      }

      // DSpark satellite: bright when dsparkActive, dim wireframe when disabled
      const dsparkActive = frame?.runtime.dsparkActive ?? false
      const dsparkEnabled = frame?.runtime.dsparkEnabled ?? false
      dsparkSatellite.setEdgeRgba(dsparkActive ? accentRgba : dsparkEnabled ? LIGHT_WHITE_RGBA : DIM_WIRE_RGBA)
      dsparkSatellite.setEdgeLight(dsparkActive ? 1.32 : dsparkEnabled ? 0.58 : 0.26)
      dsparkSatellite.setInteriorFill(
        dsparkActive ? 0.55 + 0.35 * (0.5 + 0.5 * Math.sin(elapsed * 4.8)) : undefined
      )
      dsparkConduit.setState(dsparkActive && isActive ? "active" : "idle")

      // KV Cache RingCylinder (`cachedTokens / promptTokens`)
      const cacheHit = frame ? clamp(frame.runtime.cacheHitRate, 0, 1) : 0
      const kvFill = frame && frame.runtime.ctxLimit > 0
        ? clamp(frame.runtime.promptTokens / frame.runtime.ctxLimit, 0.04, 1)
        : 0.08
      const kvWrap = isActive ? (elapsed * 0.12) % 1 : 0
      kvCylinder.updateRing(kvFill, kvWrap, kvFill * cacheHit, null, 0)

      // 3. OpenCode v2 Effect Hub + 65% Context Ring + 5 Tool Outrigger Pads
      openCodeHub.setInteriorFill(clamp(ctxFrac, 0.05, 1))
      openCodeHub.setEdgeLight(
        frame?.pipeline.harnessObsMaskTriggered ? 1.35 : isActive ? 0.98 : 0.68
      )
      ctxRing.updateRing(
        clamp(ctxFrac, 0.02, 1),
        (elapsed * 0.05) % 1,
        clamp(ctxFrac * cacheHit, 0, ctxFrac),
        OBS_MASK_THRESHOLD_SNAP,
        1
      )

      // Update Tool Outrigger Pads from live `pipeline.activeTools`
      const activeToolMask = [0, 0, 0, 0, 0]
      let doneToolsCount = 0
      if (frame) {
        for (let i = 0; i < frame.pipeline.activeTools.length; i++) {
          const tool = frame.pipeline.activeTools[i]!
          const idx = matchOutriggerIndex(tool.name)
          if (tool.state === "running") {
            activeToolMask[idx] = 2
          } else if (tool.state === "error") {
            activeToolMask[idx] = 3
          } else {
            doneToolsCount += 1
            if (activeToolMask[idx] === 0) activeToolMask[idx] = 1
          }
        }
      }

      toolOutriggerStrokes.clear()
      for (let i = 0; i < TOOL_OUTRIGGER_NAMES.length; i++) {
        const stateCode = activeToolMask[i]!
        const targetAct = stateCode === 2 ? 1 : stateCode === 3 ? 1 : stateCode === 1 ? 0.45 : 0.05
        toolPadActivity[i] = toolPadActivity[i]! + (targetAct - toolPadActivity[i]!) * Math.min(1, dt * 8)
        const act = toolPadActivity[i]!
        const [px, py, pz] = toolPadCoords[i]!
        const padH = 0.2 + act * 0.42
        toolPadBatch.setInstanceTransform(i, px, padH * 0.5, pz, 0, 0, 0, 0.58, padH, 0.58)
        if (stateCode === 3) {
          toolPadBatch.setInstanceColor(
            i,
            CONDUIT_ERROR_RGBA[0],
            CONDUIT_ERROR_RGBA[1],
            CONDUIT_ERROR_RGBA[2],
            1,
            1.4
          )
        } else if (stateCode === 2 && !monochrome) {
          toolPadBatch.setInstanceColor(
            i,
            GRID_ACCENT_CYAN[0],
            GRID_ACCENT_CYAN[1],
            GRID_ACCENT_CYAN[2],
            1,
            1.35
          )
        } else {
          const v = 0.25 + act * 0.65
          toolPadBatch.setInstanceColor(i, v, v, v, 1, 0.45 + act * 0.8)
        }
        toolPadBatch.setInstanceState(
          i,
          0.5 + act,
          stateCode >= 2 ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT : INSTANCE_FLAG_UNLIT,
          openCodeHub.entityId
        )

        // Radiating link stroke from hub perimeter to tool pad
        scratchA[0] = 5 + (px - 5) * 0.34
        scratchA[1] = 0.22
        scratchA[2] = pz * 0.34
        scratchB[0] = px
        scratchB[1] = py + 0.08
        scratchB[2] = pz
        const lineRgba =
          stateCode === 3 ? CONDUIT_ERROR_RGBA : stateCode === 2 ? accentRgba : DIM_WIRE_RGBA
        const lineLight = stateCode >= 2 ? 1.35 : stateCode === 1 ? 0.72 : 0.32
        toolOutriggerStrokes.writer.push3d(
          scratchA,
          scratchB,
          lineRgba,
          stateCode >= 2 ? 0.95 : 0.62,
          stateCode >= 2 ? 4.2 : 2.0,
          lineLight,
          lineLight,
          stateCode === 2 ? "pulse" : "solid",
          (elapsed * 1.4 + i * 0.2) % 1
        )
      }

      // 4. Browser Terminal screen scan + receipt pulse rings on turn or tool completion
      terminalScreen.setInteriorFill(
        isActive ? 0.25 + 0.68 * ((elapsed * 0.85) % 1) : 0.14
      )
      terminalScreen.setEdgeLight(isActive ? 1.08 : 0.66)

      const turnCompleted =
        (prevPhase === "streaming" || prevPhase === "reasoning" || prevPhase === "verifying") &&
        phase === "idle"
      const toolCompleted = doneToolsCount > prevDoneToolsCount
      if (turnCompleted || toolCompleted) {
        triggerReceiptAtRenderer(monochrome)
        activeHwPylon.triggerReceiptRing(accentRgba, 0.95)
      }
      prevPhase = phase
      prevDoneToolsCount = doneToolsCount

      // 5. Cloud Horizon Spire & Hybrid Offload Conduit
      const lastRoute = frame?.pipeline.hybridOffload.lastRoute ?? "none"
      const cloudActive = (isCloudSession && isActive) || lastRoute === "cloud"
      cloudSpire.setStatus(
        phase === "error" && isCloudSession
          ? "stale"
          : cloudActive
            ? "busy"
            : isCloudSession
              ? "online"
              : "online"
      )
      cloudSpire.setLoad(cloudActive ? Math.max(0.45, tpsNorm) : isCloudSession ? 0.22 : 0.08)
      cloudSpire.setSparkRate(cloudActive ? 1.8 : 0.35)

      // 6. Conduit states & typed SSE packet emission proportional to live instantTokPerSec
      const conduitState: ConduitState =
        phase === "error"
          ? "error"
          : frame?.pipeline.harnessObsMaskTriggered
            ? "congested"
            : isActive
              ? "active"
              : "idle"

      hwToPsionicConduit.setState(isActive && !isCloudSession ? "active" : "idle")
      sseConduit.setState(conduitState)
      ipcConduit.setState(phase === "error" ? "error" : isActive ? "active" : "idle")
      cloudOffloadConduit.setState(
        phase === "error" && isCloudSession ? "error" : cloudActive ? "active" : "idle"
      )

      const safeDt = Math.max(0, Math.min(0.1, dt))
      if (isActive && safeDt > 0) {
        const tps = Math.max(4, frame?.runtime.instantTokPerSec ?? 12)
        const emitHz = clamp(tps / 10, 0.8, 8.5)
        const channel = frame?.runtime.activeChannel ?? (phase === "reasoning" ? "thinking" : "text")
        const shape = channelToPacketShape(channel)
        const pktRgba: RgbaTuple = channel === "thinking" ? LIGHT_WHITE_RGBA : accentRgba

        sseEmitAccum += safeDt * emitHz
        while (sseEmitAccum >= 1) {
          sseEmitAccum -= 1
          sseConduit.emitPacket(shape, pktRgba, 0.65 + tpsNorm * 0.45, 0.16)
        }

        ipcEmitAccum += safeDt * (emitHz * 0.85)
        while (ipcEmitAccum >= 1) {
          ipcEmitAccum -= 1
          ipcConduit.emitPacket(shape, pktRgba, 0.82, 0.13)
        }

        if (!isCloudSession) {
          hwEmitAccum += safeDt * (emitHz * 0.6)
          while (hwEmitAccum >= 1) {
            hwEmitAccum -= 1
            hwToPsionicConduit.emitPacket("square", GRID_MONOCHROME_WHITE, 0.95, 0.12)
          }
        }

        if (cloudActive) {
          cloudEmitAccum += safeDt * (emitHz * 0.55)
          while (cloudEmitAccum >= 1) {
            cloudEmitAccum -= 1
            cloudOffloadConduit.emitPacket("diamond", accentRgba, 0.58, 0.16)
          }
        }
      }

      void lastMonochrome
    }

    return {
      gridPlane,
      entities,
      update,
      setSelectedKey,
      triggerReceiptAtRenderer
    }
  })
