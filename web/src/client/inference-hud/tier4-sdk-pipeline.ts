import { Effect, Scope } from "effect"
import {
  BarSpectrum,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  NodeGraph,
  RingCylinder,
  World,
  clamp,
  type BarSpectrumHandle,
  type ConduitState,
  type Effect3dError,
  type GraphEdge,
  type GraphNode,
  type NodeGraphHandle,
  type PacketShape,
  type RgbaTuple,
  type RingCylinderHandle,
  type Vec3Tuple
} from "../../../packages/effect-3d/index.ts"
import type {
  InferenceActiveChannel,
  InferencePhase,
  InferenceTelemetryFrame
} from "../../shared/inference-telemetry.ts"
import { formatTokensCompact, type SelectableEntityDescriptor } from "./store.ts"

const ZONE_X = 22.0
const ZONE_Z = -24.0
const OBS_MASK_SNAP = new Float32Array([0.65])
const WATERFALL_BAR_COUNT = 8
const LIGHT_WHITE: RgbaTuple = [0.84, 0.84, 0.84, 1.0]

interface StageMeta {
  readonly id: string
  readonly key: string
  readonly label: string
  readonly subtitle: string
  readonly localPos: Vec3Tuple
  readonly size: Vec3Tuple
}

const PIPELINE_STAGES: ReadonlyArray<StageMeta> = [
  {
    id: "serve",
    key: "tier4:stage-serve",
    label: "PSIONIC-SERVE SSE",
    subtitle: "HTTP/SSE CHANNEL FSM",
    localPos: [-4.2, 0.65, -2.0],
    size: [1.35, 1.1, 0.95]
  },
  {
    id: "provider",
    key: "tier4:stage-provider",
    label: "PROVIDER PLUGIN",
    subtitle: "PSIONICPROVIDERPLUGIN",
    localPos: [0.0, 0.65, -2.0],
    size: [1.35, 1.1, 0.95]
  },
  {
    id: "harness",
    key: "tier4:stage-harness",
    label: "HARNESS PLUGIN",
    subtitle: "65% OBS-MASK GATE",
    localPos: [4.2, 0.65, -2.0],
    size: [1.45, 1.2, 1.05]
  },
  {
    id: "engine",
    key: "tier4:stage-engine",
    label: "OPENAGENTS ENGINE",
    subtitle: "EVENT MULTIPLEXER",
    localPos: [4.2, 0.65, 1.2],
    size: [1.45, 1.2, 1.05]
  },
  {
    id: "ipc",
    key: "tier4:stage-ipc",
    label: "OA_IPC.EVENT",
    subtitle: "ELECTRON IPC BRIDGE",
    localPos: [0.0, 0.65, 1.2],
    size: [1.35, 1.1, 0.95]
  },
  {
    id: "renderer",
    key: "tier4:stage-renderer",
    label: "BAREAPP PAINT",
    subtitle: "MARKDOWN STREAM DOM",
    localPos: [-4.2, 0.65, 1.2],
    size: [1.35, 1.1, 0.95]
  }
]

const channelShape = (ch: InferenceActiveChannel): PacketShape => {
  if (ch === "thinking") return "diamond"
  if (ch === "tool_json" || ch === "tool_text") return "chevron"
  return "square"
}

export interface Tier4SdkPipelineHandle {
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
 * Tier 4 (`4 · SDK PIPELINE`): OpenCode SDK → Electron IPC → Browser Technical Schematic.
 *
 * Clean adjacent Grid zone at `(+22, 0, -24)`:
 * - `<NodeGraph>` tracing all 6 live pipeline stages:
 *   1. `psionic-inkling-serve` SSE FSM (`thinking` / `text` / `tool_json` / `tool_text`)
 *   2. `psionicProviderPlugin`
 *   3. `oaWorkerHarnessPlugin` (context tank + 65% obs-mask gate)
 *   4. `OpenAgentsEngine` event multiplexer
 *   5. `OA_IPC.EVENT` bridge
 *   6. `BareApp.ts` Markdown paint
 * - `<RingCylinder>` 65% observation-mask context tank beside `harness`
 * - Live 4-bar stage latency waterfall (`<BarSpectrum layout="linear">`:
 *   `gpuStepMs`, `sseParseMs`, `sdkDispatchMs`, `ipcHopMs`, plus 4 optional `tensorProbe.kernelUs` bars)
 */
export const buildTier4SdkPipeline = (): Effect.Effect<
  Tier4SdkPipelineHandle,
  Effect3dError,
  World | GpuBackend | Scope.Scope
> =>
  Effect.gen(function* () {
    const world = yield* World

    // Spawn lightweight pickable anchor entity per stage so each stage picks individually
    const stageEntityIds: Array<number> = []
    for (let i = 0; i < PIPELINE_STAGES.length; i++) {
      const st = PIPELINE_STAGES[i]!
      const ent = yield* world.spawnScoped({
        transform: {
          position: [
            ZONE_X + st.localPos[0],
            st.localPos[1],
            ZONE_Z + st.localPos[2]
          ]
        }
      })
      stageEntityIds.push(ent.id)
    }

    const initialNodes: Array<GraphNode> = PIPELINE_STAGES.map((st, idx) => ({
      id: st.id,
      label: st.label,
      position: st.localPos,
      size: st.size,
      state: "idle",
      entityId: stageEntityIds[idx]!
    }))

    const initialEdges: ReadonlyArray<GraphEdge> = [
      {
        id: "e-serve-provider",
        from: "serve",
        to: "provider",
        pathKind: "manhattan",
        elevationY: 1.45,
        state: "idle",
        packetShape: "square",
        packetRate: 0,
        packetSpeed: 0.9,
        packetSize: 0.14
      },
      {
        id: "e-provider-harness",
        from: "provider",
        to: "harness",
        pathKind: "manhattan",
        elevationY: 1.45,
        state: "idle",
        packetShape: "square",
        packetRate: 0,
        packetSpeed: 0.9,
        packetSize: 0.14
      },
      {
        id: "e-harness-engine",
        from: "harness",
        to: "engine",
        pathKind: "bezier",
        arcHeight: 1.05,
        state: "idle",
        packetShape: "diamond",
        packetRate: 0,
        packetSpeed: 0.95,
        packetSize: 0.14
      },
      {
        id: "e-engine-ipc",
        from: "engine",
        to: "ipc",
        pathKind: "manhattan",
        elevationY: 1.45,
        state: "idle",
        packetShape: "square",
        packetRate: 0,
        packetSpeed: 1.05,
        packetSize: 0.13
      },
      {
        id: "e-ipc-renderer",
        from: "ipc",
        to: "renderer",
        pathKind: "manhattan",
        elevationY: 1.45,
        state: "idle",
        packetShape: "square",
        packetRate: 0,
        packetSpeed: 1.1,
        packetSize: 0.13
      }
    ]

    const graph: NodeGraphHandle = yield* NodeGraph({
      nodes: initialNodes,
      edges: initialEdges,
      position: [ZONE_X, 0, ZONE_Z],
      maxPackets: 384,
      label: "ihud.t4.pipeline-graph"
    })

    // Context tank beside `oaWorkerHarnessPlugin` with 65% obs-mask threshold marker
    const harnessTank: RingCylinderHandle = yield* RingCylinder({
      segments: 32,
      rings: 2,
      radius: 0.95,
      ringHeight: 0.3,
      ringGap: 0.07,
      segmentThickness: 0.1,
      maxSnapshots: 4,
      initialSnapshots: OBS_MASK_SNAP,
      position: [ZONE_X + 6.45, 0.22, ZONE_Z - 2.0],
      label: "ihud.t4.harness-tank"
    })

    // Live 4-bar stage latency waterfall (+ optional 4 kernel breakdown bars)
    const latencySpectrum: BarSpectrumHandle = yield* BarSpectrum({
      maxBars: WATERFALL_BAR_COUNT,
      layout: "linear",
      barSpacing: 0.62,
      barWidth: 0.42,
      barDepth: 0.42,
      maxBarHeight: 2.0,
      thresholdValue: 0.5,
      position: [ZONE_X, 0.04, ZONE_Z + 4.05],
      label: "ihud.t4.latency-waterfall"
    })

    const latencyVals = new Float32Array(WATERFALL_BAR_COUNT)
    const edgeIds = [
      "e-serve-provider",
      "e-provider-harness",
      "e-harness-engine",
      "e-engine-ipc",
      "e-ipc-renderer"
    ] as const

    const summarizeStage = (
      stageId: string,
      f: InferenceTelemetryFrame | null
    ): { readonly subtitle: string; readonly line1: string; readonly line2: string } => {
      if (!f) {
        return {
          subtitle: "PIPELINE STAGE",
          line1: "STATUS: IDLE",
          line2: "AWAITING TELEMETRY"
        }
      }
      const lat = f.pipeline.stageLatencyMs
      switch (stageId) {
        case "serve":
          return {
            subtitle: `CHANNEL ${f.runtime.activeChannel.toUpperCase()}`,
            line1: `GPU STEP ${lat.gpuStepMs.toFixed(1)}MS · ${f.runtime.instantTokPerSec.toFixed(1)} T/S`,
            line2: `PREFILL ${Math.round(f.runtime.prefillMs)}MS · ITL ${Math.round(f.runtime.lastItlMs)}MS`
          }
        case "provider":
          return {
            subtitle: f.providerId.toUpperCase(),
            line1: `SSE PARSE ${lat.sseParseMs.toFixed(2)}MS`,
            line2: `MODEL ${f.modelId}`
          }
        case "harness": {
          const pct = Math.round(clamp(f.pipeline.harnessCtxFraction, 0, 1) * 100)
          return {
            subtitle: f.pipeline.harnessObsMaskTriggered ? "65% OBS-MASK ACTIVE" : "APPEND-ONLY PREFIX",
            line1: `CTX ${pct}% (${formatTokensCompact(f.runtime.promptTokens)}/${formatTokensCompact(f.runtime.ctxLimit)})`,
            line2: `KV HIT ${Math.round(clamp(f.runtime.cacheHitRate, 0, 1) * 100)}%`
          }
        }
        case "engine":
          return {
            subtitle: "OPENCODE MULTIPLEXER",
            line1: `SDK DISPATCH ${lat.sdkDispatchMs.toFixed(2)}MS`,
            line2: `TOOLS ${f.pipeline.activeTools.length} · SUBAGENTS ${f.pipeline.subagents.length}`
          }
        case "ipc":
          return {
            subtitle: "OA_IPC.EVENT",
            line1: `IPC HOP ${lat.ipcHopMs.toFixed(2)}MS`,
            line2: `SEQ #${f.seq} · PHASE ${f.phase.toUpperCase()}`
          }
        default:
          return {
            subtitle: "BAREAPP RENDERER",
            line1: `COMPLETION ${formatTokensCompact(f.runtime.completionTokens)} TOK`,
            line2: f.runtime.lastTokenPreview ? `LAST "${f.runtime.lastTokenPreview}"` : "MARKDOWN READY"
          }
      }
    }

    const entities: ReadonlyArray<SelectableEntityDescriptor> = [
      ...PIPELINE_STAGES.map((st, idx): SelectableEntityDescriptor => {
        const wx = ZONE_X + st.localPos[0]
        const wy = st.localPos[1]
        const wz = ZONE_Z + st.localPos[2]
        const hx = st.size[0] * 0.6
        const hy = st.size[1] * 0.6
        const hz = st.size[2] * 0.6
        return {
          key: st.key,
          entityId: stageEntityIds[idx]!,
          tier: 4,
          kind: "pipeline_stage",
          label: st.label,
          anchor: [wx, wy + hy + 0.35, wz],
          focusRadius: 6.2,
          bounds: {
            entityId: stageEntityIds[idx]!,
            min: [wx - hx, 0, wz - hz],
            max: [wx + hx, wy + hy + 0.4, wz + hz],
            label: st.label
          },
          summarize: (f) => summarizeStage(st.id, f)
        }
      }),
      {
        key: "tier4:latency",
        entityId: latencySpectrum.entity.id,
        tier: 4,
        kind: "latency",
        label: "STAGE LATENCY WATERFALL",
        anchor: [ZONE_X, 1.2, ZONE_Z + 4.05],
        focusRadius: 6.8,
        bounds: {
          entityId: latencySpectrum.entity.id,
          min: [ZONE_X - 2.8, 0, ZONE_Z + 3.4],
          max: [ZONE_X + 2.8, 2.2, ZONE_Z + 4.7],
          label: "STAGE LATENCY WATERFALL"
        },
        summarize: (f) => {
          if (!f) {
            return {
              subtitle: "GPU -> SSE -> SDK -> IPC",
              line1: "LATENCY WATERFALL IDLE",
              line2: "4 STAGE BARS"
            }
          }
          const lat = f.pipeline.stageLatencyMs
          const total = lat.gpuStepMs + lat.sseParseMs + lat.sdkDispatchMs + lat.ipcHopMs
          const k = f.tensorProbe?.kernelUs
          return {
            subtitle: `TOTAL ${total.toFixed(1)}MS${k ? " + KERNEL US" : ""}`,
            line1: `GPU ${lat.gpuStepMs.toFixed(1)} · SSE ${lat.sseParseMs.toFixed(1)}MS`,
            line2: `SDK ${lat.sdkDispatchMs.toFixed(1)} · IPC ${lat.ipcHopMs.toFixed(1)}MS`
          }
        }
      }
    ]

    let selectedKey: string | null = null
    let emitAccum = 0

    const setSelectedKey = (key: string | null): void => {
      selectedKey = key
      for (const st of PIPELINE_STAGES) {
        graph.setNodeHighlighted(st.id, key === st.key)
      }
    }

    const update = (
      frame: InferenceTelemetryFrame | null,
      elapsed: number,
      dt: number,
      monochrome: boolean
    ): void => {
      const accentRgba: RgbaTuple = monochrome ? GRID_MONOCHROME_WHITE : GRID_ACCENT_CYAN
      const phase: InferencePhase = frame?.phase ?? "idle"
      const isActive =
        phase === "prefill" ||
        phase === "reasoning" ||
        phase === "tool_call" ||
        phase === "tool_exec" ||
        phase === "streaming" ||
        phase === "verifying"

      const obsMasked = frame?.pipeline.harnessObsMaskTriggered ?? false
      const baseState: ConduitState =
        phase === "error" ? "error" : isActive ? "active" : "idle"

      for (let i = 0; i < edgeIds.length; i++) {
        const edgeId = edgeIds[i]!
        const edgeState: ConduitState =
          phase === "error"
            ? "error"
            : obsMasked && (edgeId === "e-provider-harness" || edgeId === "e-harness-engine")
              ? "congested"
              : baseState
        graph.setEdgeState(edgeId, edgeState)
      }

      // Highlight active stage based on phase when user hasn't explicitly picked another stage
      if (selectedKey === null || !selectedKey.startsWith("tier4:stage-")) {
        const hotStageId =
          phase === "prefill" || phase === "verifying"
            ? "serve"
            : phase === "reasoning"
              ? "provider"
              : phase === "tool_call" || phase === "tool_exec"
                ? "engine"
                : phase === "streaming"
                  ? "renderer"
                  : obsMasked
                    ? "harness"
                    : ""
        for (const st of PIPELINE_STAGES) {
          graph.setNodeHighlighted(st.id, st.id === hotStageId)
        }
      }

      // Emit typed packets flowing down the 6-stage pipeline proportional to tok/s
      const safeDt = Math.max(0, Math.min(0.1, dt))
      if (isActive && safeDt > 0) {
        const tps = Math.max(6, frame?.runtime.instantTokPerSec ?? 16)
        emitAccum += safeDt * clamp(tps / 11, 1.0, 7.0)
        const ch = frame?.runtime.activeChannel ?? (phase === "reasoning" ? "thinking" : "text")
        const shape = channelShape(ch)
        const pktRgba = ch === "thinking" ? LIGHT_WHITE : accentRgba
        while (emitAccum >= 1) {
          emitAccum -= 1
          for (let i = 0; i < edgeIds.length; i++) {
            graph.emitPacket(edgeIds[i]!, {
              shape,
              rgba: pktRgba,
              speed: 0.9 + i * 0.08,
              size: 0.13
            })
          }
        }
      }

      // Harness 65% obs-mask context tank
      const ctxFrac = frame
        ? frame.runtime.ctxLimit > 0
          ? clamp(frame.runtime.promptTokens / frame.runtime.ctxLimit, 0.04, 1)
          : clamp(frame.pipeline.harnessCtxFraction, 0.04, 1)
        : 0.1
      const cacheHit = frame ? clamp(frame.runtime.cacheHitRate, 0, 1) : 0
      harnessTank.updateRing(ctxFrac, (elapsed * 0.08) % 1, ctxFrac * cacheHit, OBS_MASK_SNAP, 1)

      // 4-bar stage latency waterfall (+ optional 4 kernelUs bars when tensorProbe is live)
      const lat = frame?.pipeline.stageLatencyMs
      const gpuMs = lat?.gpuStepMs ?? 0
      const sseMs = lat?.sseParseMs ?? 0
      const sdkMs = lat?.sdkDispatchMs ?? 0
      const ipcMs = lat?.ipcHopMs ?? 0
      const maxStageMs = Math.max(12, gpuMs, sseMs, sdkMs, ipcMs)
      latencyVals[0] = clamp(gpuMs / maxStageMs, 0.03, 1)
      latencyVals[1] = clamp(sseMs / maxStageMs, 0.03, 1)
      latencyVals[2] = clamp(sdkMs / maxStageMs, 0.03, 1)
      latencyVals[3] = clamp(ipcMs / maxStageMs, 0.03, 1)

      let activeBars = 4
      const k = frame?.tensorProbe?.kernelUs
      if (k) {
        const maxUs = Math.max(500, k.attnUs, k.moeFfnUs, k.lmHeadUs, k.dsparkUs)
        latencyVals[4] = clamp(k.attnUs / maxUs, 0.03, 1)
        latencyVals[5] = clamp(k.moeFfnUs / maxUs, 0.03, 1)
        latencyVals[6] = clamp(k.lmHeadUs / maxUs, 0.03, 1)
        latencyVals[7] = clamp(k.dsparkUs / maxUs, 0.03, 1)
        activeBars = 8
      }

      let bottleneckIdx = 0
      let peakVal = -1
      for (let i = 0; i < activeBars; i++) {
        if (latencyVals[i]! > peakVal) {
          peakVal = latencyVals[i]!
          bottleneckIdx = i
        }
      }
      latencySpectrum.updateBars(latencyVals, bottleneckIdx, 0.5, activeBars)
    }

    return {
      entities,
      update,
      setSelectedKey
    }
  })
