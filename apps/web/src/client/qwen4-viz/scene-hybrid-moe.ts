// Firm reason: 6 (Qwen4-35B-A3B Effect 3D Subsystems 3 & 4: 40-Layer 30xGDN+10xQSA Hybrid Stack + 256-Expert Routed & Shared SwiGLU MoE).
import { Effect, Scope } from "effect"
import {
  AttentionArcs,
  BoxGeometry,
  DataConduit,
  ExpertField,
  GRID_ACCENT_CYAN,
  GRID_MONOCHROME_WHITE,
  GpuBackend,
  INSTANCE_FLAG_HIGHLIGHT,
  INSTANCE_FLAG_UNLIT,
  PylonMesh,
  TensorMatrix,
  World,
  clamp,
  type AttentionArcsHandle,
  type DataConduitHandle,
  type DataPacketStreamHandle,
  type Effect3dError,
  type ExpertFieldHandle,
  type InstancedBatch,
  type PylonHandle,
  type RgbaTuple,
  type TensorMatrixHandle
} from "@openagentsinc/effect-3d"
import {
  QWEN4_ARCH_CONSTANTS,
  describeQwen4Layer,
  isQwen4QsaLayer,
  type Qwen4InferenceTelemetryFrame
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { hashStepSeed, type Qwen4SelectableEntity } from "./types.ts"

const TRUNK_START_Z = 7.0
const LAYER_STEP_Z = 0.355
const GDN_MATRIX_X = -4.9
const GDN_MATRIX_Z = -0.3
const QSA_RAIL_X = -5.2
const QSA_RAIL_Z = -4.1
const MOE_FIELD_X = 5.2
const MOE_FIELD_Z = 0.2
const SHARED_PYLON_X = 2.75
const SHARED_PYLON_Z = 0.2

export interface HybridAndMoeHandle {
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
 * 1) Subsystem 3: 40-Layer `10 × (3 × Gated DeltaNet → 1 × Qwen Sparse Attention)` Hybrid Stack
 *    - 40 GPU-instanced layer slabs (`30` GDN `O(1)` `60 MB` recurrent layers + `10` QSA `1M`-context layers)
 *    - Live `16×16` GDN `S_t` recurrent state `<TensorMatrix>` (`16 QK / 32 V`, `hk = hv % 16`, `d = 128`)
 *    - Live `<AttentionArcs>` QSA `1M` context rail (`4Q/1KV` MQA `k-pool` indexer -> Top-512 KV blocks = `2,048` budget + 3D M-RoPE `[11,11,10]`)
 * 2) Subsystem 4: 256-Expert Routed + 1 Shared SwiGLU MoE (`35B` Total / `3B` Active, `~1.85 GB/tok`)
 *    - `<ExpertField rows=16 cols=16>` (`256` routed experts lighting Top-8 softmax routes + persistence heatmap)
 *    - Dedicated central `<PylonMesh>` always-on `sigmoid`-gated Shared Expert (`n_ff = 512`).
 */
export const buildHybridAndMoeSubsystems = (
  packetStream: DataPacketStreamHandle
): Effect.Effect<HybridAndMoeHandle, Effect3dError, World | GpuBackend | Scope.Scope> =>
  Effect.gen(function* () {
    const world = yield* World
    const gpu = yield* GpuBackend

    // 40-Layer Hybrid Spine (10 x [GDN, GDN, GDN, QSA])
    const stackAnchor = yield* world.spawnScoped({
      transform: { position: [0, 0.5, 0] }
    })
    const layerGeom = yield* gpu.uploadGeometry(BoxGeometry.create(1, 1, 1, [[1, 1, 1, 1]]))
    const layerGpuBuf = yield* gpu.createInstanceBuffer(
      "qwen4.hybrid.layers40.gpu",
      QWEN4_ARCH_CONSTANTS.trunkLayers
    )
    const layerBatch: InstancedBatch = yield* world.createInstancedBatch({
      label: "qwen4.hybrid.layers40",
      geometryHandleId: layerGeom.id,
      capacity: QWEN4_ARCH_CONSTANTS.trunkLayers,
      gpuBufferHandleId: layerGpuBuf.id
    })

    for (let l = 0; l < QWEN4_ARCH_CONSTANTS.trunkLayers; l += 1) {
      const z = TRUNK_START_Z - l * LAYER_STEP_Z
      const isQsa = isQwen4QsaLayer(l)
      const h = isQsa ? 0.92 : l === 1 ? 0.72 : 0.48
      const w = isQsa ? 2.48 : 2.12
      layerBatch.setInstanceTransform(l, 0, h * 0.5, z, 0, 0, 0, w, h, 0.22)
      if (isQsa) {
        layerBatch.setInstanceColor(l, 0.22, 0.85, 0.85, 0.95, 1.05)
      } else if (l === 1) {
        layerBatch.setInstanceColor(l, 0.86, 0.96, 0.96, 0.95, 0.95)
      } else {
        layerBatch.setInstanceColor(l, 0.56, 0.62, 0.66, 0.88, 0.58)
      }
      layerBatch.setInstanceState(l, isQsa ? 0.9 : 0.45, INSTANCE_FLAG_UNLIT, stackAnchor.id)
    }
    layerBatch.setCount(QWEN4_ARCH_CONSTANTS.trunkLayers)

    // 30x Gated DeltaNet recurrent S_t matrix (16 QK / 32 V tiled heads, hk = hv % 16, 60 MB O(1))
    const gdnStateMatrix: TensorMatrixHandle = yield* TensorMatrix({
      rows: 16,
      cols: 16,
      tileWidth: 0.14,
      tileDepth: 0.14,
      gap: 0.032,
      maxElevation: 0.46,
      position: [GDN_MATRIX_X, 0.04, GDN_MATRIX_Z],
      label: "qwen4.gdn.state-matrix"
    })

    const gdnConduit: DataConduitHandle = yield* DataConduit({
      id: "qwen4.gdn.conduit",
      from: [-1.15, 0.55, GDN_MATRIX_Z + 0.6],
      to: [GDN_MATRIX_X + 1.5, 0.35, GDN_MATRIX_Z],
      pathKind: "bezier",
      arcHeight: 0.75,
      state: "active",
      packetStream,
      packetRate: 1.5,
      packetShape: "diamond",
      packetSpeed: 4.0,
      packetSize: 0.13
    })

    // 10x Qwen Sparse Attention (QSA) 1M Context + k-pool Top-512 KV Selector
    const qsaArcs: AttentionArcsHandle = yield* AttentionArcs({
      maxTokens: 4096,
      windowLen: 512,
      slotCount: QWEN4_ARCH_CONSTANTS.qsaLayerCount,
      globalStride: 2,
      railLength: 5.4,
      slotSpreadZ: 1.2,
      localArcHeight: 0.55,
      globalArcHeight: 1.95,
      cachedWallHeight: 0.42,
      position: [QSA_RAIL_X, 0.05, QSA_RAIL_Z],
      label: "qwen4.qsa.sparse-1m-arcs"
    })

    const qsaConduit: DataConduitHandle = yield* DataConduit({
      id: "qwen4.qsa.conduit",
      from: [-1.25, 0.72, QSA_RAIL_Z + 0.8],
      to: [QSA_RAIL_X + 2.4, 0.45, QSA_RAIL_Z],
      pathKind: "bezier",
      arcHeight: 0.9,
      state: "active",
      packetStream,
      packetRate: 1.4,
      packetShape: "chevron",
      packetSpeed: 4.4,
      packetSize: 0.14
    })

    // Subsystem 4: 256-Expert Routed SwiGLU MoE (16 x 16 = 256 mini-pylons!) + 1 Shared Expert Pylon
    const expertField: ExpertFieldHandle = yield* ExpertField({
      rows: QWEN4_ARCH_CONSTANTS.expertGridRows,
      cols: QWEN4_ARCH_CONSTANTS.expertGridCols,
      cellSpacingX: 0.24,
      cellSpacingZ: 0.24,
      pillarWidth: 0.15,
      minHeight: 0.08,
      maxHeight: 1.55,
      persistenceHeight: 0.26,
      routerOrigin: [-2.45, 1.25, 0],
      gatherTarget: [2.35, 1.2, 0],
      position: [MOE_FIELD_X, 0.02, MOE_FIELD_Z],
      label: "qwen4.moe.256-experts"
    })

    const sharedExpertPylon: PylonHandle = yield* PylonMesh({
      archetype: "gpu",
      status: "online",
      load: 0.72,
      sparkRate: 2.0,
      position: [SHARED_PYLON_X, 0, SHARED_PYLON_Z],
      scale: [0.68, 0.78, 0.68],
      plinthRings: [
        { fraction: 1.0, label: "SHARED SWIGLU (SIGMOID)", highlight: true },
        { fraction: 8 / 256, label: "8 / 256 ROUTED ACTIVE", highlight: false }
      ],
      label: "qwen4.moe.shared-expert"
    })

    const moeConduit: DataConduitHandle = yield* DataConduit({
      id: "qwen4.moe.conduit",
      from: [1.2, 0.75, MOE_FIELD_Z],
      to: [SHARED_PYLON_X - 0.35, 0.85, SHARED_PYLON_Z],
      pathKind: "bezier",
      arcHeight: 0.65,
      state: "active",
      packetStream,
      packetRate: 2.0,
      packetShape: "diamond",
      packetSpeed: 4.6,
      packetSize: 0.15
    })

    const expertIdsBuf = new Int32Array(QWEN4_ARCH_CONSTANTS.activeRoutedExperts)
    const expertWeightsBuf = new Float32Array(QWEN4_ARCH_CONSTANTS.activeRoutedExperts)
    let lastExpertRouteTick = -1

    const entities: ReadonlyArray<Qwen4SelectableEntity> = [
      {
        key: "qwen4:hybrid_stack",
        entityId: stackAnchor.id,
        focusId: "hybrid_stack",
        label: "40L HYBRID (30 GDN + 10 QSA)",
        anchor: [0, 1.25, -0.4],
        bounds: {
          entityId: stackAnchor.id,
          min: [-1.35, 0, -7.2],
          max: [1.35, 1.1, 7.2],
          label: "40L HYBRID (30 GDN + 10 QSA)"
        },
        summarize: () => ({
          subtitle: "10 × (3 × GATED DELTANET -> 1 × QSA)",
          line1: "30 GDN: 60 MB O(1) S_t · 16QK/32V (hk=hv%16)",
          line2: "10 QSA: 1M CTX · TOP-512 BLOCKS (2,048 TOK)"
        })
      },
      {
        key: "qwen4:gdn_matrix",
        entityId: gdnStateMatrix.entity.id,
        focusId: "hybrid_stack",
        label: "GDN S_t DELTA MATRIX",
        anchor: [GDN_MATRIX_X, 0.95, GDN_MATRIX_Z],
        bounds: {
          entityId: gdnStateMatrix.entity.id,
          min: [GDN_MATRIX_X - 1.6, 0, GDN_MATRIX_Z - 1.6],
          max: [GDN_MATRIX_X + 1.6, 1.2, GDN_MATRIX_Z + 1.6],
          label: "GDN S_t DELTA MATRIX"
        },
        summarize: () => ({
          subtitle: "30 LAYERS · 60 MB CONSTANT RECURRENT STATE",
          line1: "S_t = exp(A*softplus(a+b))*S_{t-1} + beta*(v-Sk)k^T",
          line2: "CAUSAL CONV1D(K=4) · L2(Q,K) · RMS*SIGMOID(Z)"
        })
      },
      {
        key: "qwen4:qsa_arcs",
        entityId: qsaArcs.entity.id,
        focusId: "hybrid_stack",
        layerIndex: 3,
        label: "QSA 1M SPARSE INDEXER",
        anchor: [QSA_RAIL_X, 1.45, QSA_RAIL_Z],
        bounds: {
          entityId: qsaArcs.entity.id,
          min: [QSA_RAIL_X - 2.9, 0, QSA_RAIL_Z - 1.2],
          max: [QSA_RAIL_X + 2.9, 2.2, QSA_RAIL_Z + 1.2],
          label: "QSA 1M SPARSE INDEXER"
        },
        summarize: (f) => ({
          subtitle: `MQA 4-TOK K-POOL · TOP-${f.metrics.qsaActiveBlocks}/512 KV BLOCKS`,
          line1: `BUDGET ${f.metrics.qsaBudgetTokens} TOK · CACHE ${Math.round(f.metrics.cacheHitRate * 100)}%`,
          line2: `16Q/2KV (d=256) · 3D M-ROPE [11,11,10] THETA=1E7`
        })
      },
      {
        key: "qwen4:moe_256",
        entityId: expertField.entity.id,
        focusId: "moe_256",
        label: "256-EXPERT + 1 SHARED MOE",
        anchor: [MOE_FIELD_X, 1.45, MOE_FIELD_Z],
        bounds: {
          entityId: expertField.entity.id,
          min: [MOE_FIELD_X - 2.2, 0, MOE_FIELD_Z - 2.2],
          max: [MOE_FIELD_X + 2.2, 2.0, MOE_FIELD_Z + 2.2],
          label: "256-EXPERT + 1 SHARED MOE"
        },
        summarize: (f) => ({
          subtitle: `35B TOTAL -> 3.0B ACTIVE (~${f.metrics.activeWeightsGb.toFixed(2)} GB/TOK)`,
          line1: "TOP-8 SOFTMAX ROUTED + 1 SIGMOID SHARED SWIGLU",
          line2: `16×16=256 EXPERTS · N_FF=512 · ${f.hardware.quantization}`
        })
      },
      {
        key: "qwen4:moe_shared",
        entityId: sharedExpertPylon.entityId,
        focusId: "moe_256",
        label: "SHARED SWIGLU EXPERT",
        anchor: [SHARED_PYLON_X, 1.5, SHARED_PYLON_Z],
        bounds: {
          entityId: sharedExpertPylon.entityId,
          min: [SHARED_PYLON_X - 0.75, 0, SHARED_PYLON_Z - 0.75],
          max: [SHARED_PYLON_X + 0.75, 2.1, SHARED_PYLON_Z + 0.75],
          label: "SHARED SWIGLU EXPERT"
        },
        summarize: () => ({
          subtitle: "ALWAYS-ON SIGMOID-GATED SHARED EXPERT",
          line1: "y_sh = sigmoid(w_shared^T x) * SwiGLU_shared(x)",
          line2: "ANCHORS COMMON SYNTAX WHILE 256 EXPERTS SPECIALIZE"
        })
      }
    ]

    const update: HybridAndMoeHandle["update"] = (
      frame,
      elapsed,
      dt,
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
      const activeSweepLayer = isBusy
        ? Math.floor((elapsed * (frame.phase === "prefill" ? 18 : 28)) % QWEN4_ARCH_CONSTANTS.trunkLayers)
        : selectedLayer

      // Update all 40 hybrid layers (30 GDN + 10 QSA + blk.1 PLE highlight)
      for (let l = 0; l < QWEN4_ARCH_CONSTANTS.trunkLayers; l += 1) {
        const z = TRUNK_START_Z - l * LAYER_STEP_Z
        const isQsa = isQwen4QsaLayer(l)
        const isPickedLayer = l === selectedLayer
        const dist = Math.abs(l - activeSweepLayer)
        const sweepBoost = dist === 0 ? 1.0 : dist === 1 ? 0.55 : dist === 2 ? 0.25 : 0
        const baseH = isQsa ? 0.92 : l === 1 ? 0.72 : 0.46
        const h = baseH + sweepBoost * 0.22 + (isPickedLayer ? 0.18 : 0)
        const w = (isQsa ? 2.48 : 2.12) + (isPickedLayer ? 0.22 : 0)
        layerBatch.setInstanceTransform(l, 0, h * 0.5, z, 0, 0, 0, w, h, 0.22)

        const flags =
          isPickedLayer || selectedKey === "qwen4:hybrid_stack"
            ? INSTANCE_FLAG_UNLIT | INSTANCE_FLAG_HIGHLIGHT
            : INSTANCE_FLAG_UNLIT

        if (isPickedLayer) {
          layerBatch.setInstanceColor(l, accent[0], accent[1], accent[2], 1.0, 1.45)
        } else if (isQsa) {
          layerBatch.setInstanceColor(
            l,
            accent[0],
            accent[1],
            accent[2],
            0.94,
            0.85 + sweepBoost * 0.65
          )
        } else if (l === 1) {
          layerBatch.setInstanceColor(l, 0.9, 0.96, 0.96, 0.95, 0.85 + sweepBoost * 0.55)
        } else {
          const lum = 0.42 + sweepBoost * 0.45
          layerBatch.setInstanceColor(l, lum, lum * 1.04, lum * 1.08, 0.88, 0.48 + sweepBoost * 0.55)
        }
        layerBatch.setInstanceState(l, clamp(0.35 + sweepBoost, 0, 1), flags, stackAnchor.id)
      }

      // GDN S_t delta update wavefront (2D GEMM in prefill, rank-1 delta rule sweep in decode)
      const layerDesc = describeQwen4Layer(selectedLayer)
      gdnStateMatrix.stepWavefront(
        elapsed,
        frame.phase === "prefill" ? "gemm" : "gemv",
        {
          speed: isBusy ? 2.2 : 0.55,
          accentMix: monochrome ? 0 : 0.65
        }
      )
      if (layerDesc.archetype === "gdn" || layerDesc.archetype === "gdn_ple") {
        gdnStateMatrix.setHighlightBand("col", selectedLayer % 16, 1, 0.9)
      }
      gdnConduit.setState(isBusy ? "active" : "idle")

      // QSA 1M Sparse Attention rail + cached prefix wall
      const totalSeq = Math.max(64, frame.metrics.promptTokens + frame.metrics.completionTokens)
      const mappedPos = clamp(Math.round((totalSeq / Math.max(4096, frame.hardware.contextMaxTokens)) * 4096), 96, 4095)
      qsaArcs.setAttentionState(
        mappedPos,
        clamp(frame.metrics.cacheHitRate, 0, 1),
        (elapsed * (isBusy ? 1.8 : 0.4)) % 1
      )
      qsaConduit.setState(isBusy ? "active" : "idle")

      // 256-Expert Routed + 1 Shared SwiGLU MoE
      const routeTick = isBusy
        ? Math.floor(elapsed * Math.max(4, Math.min(20, frame.metrics.decodeTokPerSec * 0.4 || 8)))
        : Math.floor(elapsed * 0.8) + frame.metrics.completionTokens
      if (routeTick !== lastExpertRouteTick) {
        lastExpertRouteTick = routeTick
        let wSum = 0
        for (let k = 0; k < QWEN4_ARCH_CONSTANTS.activeRoutedExperts; k += 1) {
          // Ensure 8 distinct expert IDs in [0, 255]
          const baseId = hashStepSeed(routeTick + selectedLayer * 13, k + 1) % 256
          expertIdsBuf[k] = (baseId + k * 29) % 256
          const w = Math.exp(-k * 0.28) * (0.75 + ((hashStepSeed(routeTick, k + 31) % 100) / 400))
          expertWeightsBuf[k] = w
          wSum += w
        }
        if (wSum > 0) {
          for (let k = 0; k < QWEN4_ARCH_CONSTANTS.activeRoutedExperts; k += 1) {
            expertWeightsBuf[k] = (expertWeightsBuf[k]! / wSum) * 1.9
          }
        }
        expertField.updateRouting(
          expertIdsBuf,
          expertWeightsBuf,
          QWEN4_ARCH_CONSTANTS.activeRoutedExperts
        )
      }
      expertField.stepDecay(dt * 1000, elapsed * (isBusy ? 1.9 : 0.5))

      sharedExpertPylon.setStatus(isBusy ? "busy" : "online")
      sharedExpertPylon.setLoad(isBusy ? 0.92 : 0.54)
      sharedExpertPylon.setSelected(
        selectedKey === "qwen4:moe_shared" || selectedKey === "qwen4:moe_256"
      )
      moeConduit.setState(isBusy ? "active" : "idle")
    }

    return {
      entities,
      update
    }
  })
