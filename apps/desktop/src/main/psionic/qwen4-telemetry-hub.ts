// Firm reason: 6 (Electron main Qwen4-35B-A3B exclusive live telemetry hub projecting Psionic Qwen4 server & SSE math metrics to the 3D HUD).
import {
  isAgentQModelSelection,
  type OpenAgentsEngineEvent,
  type PsionicStreamProgress,
  type PsionicTurnTelemetry
} from "@openagentsinc/agent"
import {
  QWEN4_ARCH_CONSTANTS,
  QWEN4_CANONICAL_MODEL_ID,
  computeQwen4DerivedMathMetrics,
  isQwen4ModelId,
  type Qwen4ActiveChannel,
  type Qwen4InferencePhase,
  type Qwen4InferenceTelemetryFrame
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { getVariantById, resolveVariantModelFamily } from "./catalog.ts"
import type { PsionicLocalModelManager } from "./index.ts"
import type { Qwen4LocalSupervisor } from "./qwen4-local.ts"

export interface Qwen4TelemetryHubDeps {
  readonly getSelectedModel: () => string
  readonly psionic: PsionicLocalModelManager
  readonly qwen4Local: Qwen4LocalSupervisor
  readonly pushFrame: (frame: Qwen4InferenceTelemetryFrame) => void
  readonly onNonQwen4ModelSelected?: (() => void) | undefined
}

export class Qwen4TelemetryHub {
  private readonly deps: Qwen4TelemetryHubDeps
  private subscribed = false
  private seq = 0
  private activeConversationId = ""
  private activeTurnId = ""
  private activeTurnModelId = ""
  private phase: Qwen4InferencePhase = "idle"
  private activeChannel: Qwen4ActiveChannel = "none"
  private promptTokens = 0
  private cachedTokens = 0
  private completionTokens = 0
  private reasoningTokens = 0
  private decodeTokPerSec = 0
  private ttftMs = 0
  private prefillMs = 0
  private decodeMs = 0
  private elapsedMs = 0
  private avgAccept = 0
  private draftK = 0
  private visionTokens = 0
  private imageCount = 0
  private toolCallCount = 0
  private activeToolName: string | null = null
  private latestTokenPreview = ""
  private lastBroadcastAtMs = 0
  private remoteLocation:
    | "local"
    | "remote_tailnet"
    | "remote_relay"
    | "cloud_e2ee_tunnel"
    | "cloud_https_pinned" = "local"
  private remoteHostId: string | undefined = undefined
  private remoteHostLabel: string | undefined = undefined
  private remoteBackend: "metal" | "cuda" | undefined = undefined
  private remoteGpuName: string | undefined = undefined
  private remoteZdr: boolean | undefined = undefined
  private remoteAttestationKind: "none" | "tdx" | "sev_snp" | "nvidia_cc" | undefined = undefined
  private remoteRttMs: number | undefined = undefined
  private remoteQueuePosition: number | undefined = undefined
  private executionHostLabel: string | undefined = undefined

  constructor(deps: Qwen4TelemetryHubDeps) {
    this.deps = deps
  }

  public setRemoteInferenceRoute(info: {
    readonly location:
      | "local"
      | "remote_tailnet"
      | "remote_relay"
      | "cloud_e2ee_tunnel"
      | "cloud_https_pinned"
    readonly hostId?: string | undefined
    readonly hostLabel?: string | undefined
    readonly backend?: "metal" | "cuda" | "unknown" | undefined
    readonly gpuName?: string | undefined
    readonly zdr?: boolean | undefined
    readonly attestationKind?: "none" | "tdx" | "sev_snp" | "nvidia_cc" | undefined
    readonly rttMs?: number | undefined
    readonly queuePosition?: number | undefined
    readonly executionHostLabel?: string | undefined
  }): void {
    this.remoteLocation = info.location
    this.remoteHostId = info.hostId
    this.remoteHostLabel = info.hostLabel
    this.remoteBackend =
      info.backend === "metal" || info.backend === "cuda" ? info.backend : undefined
    this.remoteGpuName = info.gpuName
    this.remoteZdr = info.zdr
    this.remoteAttestationKind = info.attestationKind
    this.remoteRttMs = info.rttMs
    this.remoteQueuePosition = info.queuePosition
    if (info.executionHostLabel !== undefined) {
      this.executionHostLabel = info.executionHostLabel
    }
    this.maybeBroadcast(true)
  }

  private isQwen4OrAgentQ(modelId: string): boolean {
    return isQwen4ModelId(modelId) || isAgentQModelSelection(modelId)
  }

  public isQwen4Active(): boolean {
    return (
      this.isQwen4OrAgentQ(this.deps.getSelectedModel()) ||
      (this.phase !== "idle" && this.isQwen4OrAgentQ(this.activeTurnModelId))
    )
  }

  public setSubscribed(subscribed: boolean): Qwen4InferenceTelemetryFrame | null {
    this.subscribed = subscribed
    if (!subscribed || !this.isQwen4Active()) {
      return null
    }
    return this.buildFrame()
  }

  public isSubscribed(): boolean {
    return this.subscribed
  }

  public getLatestFrame(): Qwen4InferenceTelemetryFrame | null {
    if (!this.isQwen4Active()) {
      return null
    }
    return this.buildFrame()
  }

  public notifySelectedModelChanged(modelId: string): void {
    if (!isQwen4ModelId(modelId)) {
      if (this.phase === "idle" || !isQwen4ModelId(this.activeTurnModelId)) {
        this.activeTurnModelId = ""
        this.deps.onNonQwen4ModelSelected?.()
      }
      return
    }
    this.maybeBroadcast(true)
  }

  public recordEngineEvent(event: OpenAgentsEngineEvent): void {
    const selected = this.deps.getSelectedModel()
    if (!isQwen4ModelId(selected) && !isQwen4ModelId(this.activeTurnModelId)) {
      return
    }

    switch (event.kind) {
      case "turn_started": {
        if (!isQwen4ModelId(selected)) {
          this.activeTurnModelId = ""
          return
        }
        this.activeTurnModelId = selected
        this.activeConversationId = event.conversationId ?? ""
        this.activeTurnId = event.sessionId
        this.phase = "prefill"
        this.activeChannel = "none"
        this.completionTokens = 0
        this.reasoningTokens = 0
        this.toolCallCount = 0
        this.activeToolName = null
        this.latestTokenPreview = ""
        this.maybeBroadcast(true)
        return
      }
      case "thought": {
        this.phase = "reasoning"
        this.activeChannel = "thinking"
        this.latestTokenPreview = event.text.slice(-20).replace(/\s+/g, " ").trim()
        this.maybeBroadcast(false)
        return
      }
      case "command": {
        this.phase = "tool_call"
        this.activeChannel = "tool_xml"
        this.toolCallCount += 1
        this.activeToolName = event.command.slice(0, 36)
        this.maybeBroadcast(true)
        return
      }
      case "view": {
        this.phase = "tool_call"
        this.activeChannel = "tool_xml"
        this.toolCallCount += 1
        this.activeToolName = event.path.slice(-36)
        this.maybeBroadcast(true)
        return
      }
      case "reply": {
        this.phase = "streaming"
        this.activeChannel = "text"
        this.latestTokenPreview = event.text.slice(-20).replace(/\s+/g, " ").trim()
        this.maybeBroadcast(false)
        return
      }
      case "ended": {
        this.phase = event.ending === "error" || event.ending === "failed" ? "error" : "idle"
        this.activeChannel = "none"
        this.activeToolName = null
        if (event.stats && isQwen4ModelId(event.stats.model)) {
          this.ttftMs = event.stats.ttftMs
          this.decodeMs = event.stats.decodeMs
          this.completionTokens = event.stats.outputTokens
          this.decodeTokPerSec = event.stats.tokPerSec
          if (event.stats.promptTokens !== undefined) this.promptTokens = event.stats.promptTokens
          if (event.stats.cachedTokens !== undefined) this.cachedTokens = event.stats.cachedTokens
          if (event.stats.reasoningTokens !== undefined) {
            this.reasoningTokens = event.stats.reasoningTokens
          }
          if (event.stats.avgAccept !== undefined) this.avgAccept = event.stats.avgAccept
          if (event.stats.draftK !== undefined) this.draftK = event.stats.draftK
          if (event.stats.visionTokens !== undefined) this.visionTokens = event.stats.visionTokens
        }
        this.maybeBroadcast(true)
        if (!isQwen4ModelId(this.deps.getSelectedModel())) {
          this.activeTurnModelId = ""
          this.deps.onNonQwen4ModelSelected?.()
        }
        return
      }
      default:
        return
    }
  }

  public recordStreamProgress(progress: PsionicStreamProgress): void {
    if (progress.modelId && !isQwen4ModelId(progress.modelId)) {
      return
    }
    if (!this.isQwen4Active()) {
      return
    }
    this.activeTurnModelId = progress.modelId || QWEN4_CANONICAL_MODEL_ID
    this.phase = progress.isToolCall
      ? "tool_call"
      : progress.isReasoning
        ? "reasoning"
        : "streaming"
    this.activeChannel = progress.isToolCall
      ? "tool_xml"
      : progress.isReasoning
        ? "thinking"
        : "text"
    this.completionTokens = progress.completionTokens
    this.reasoningTokens = progress.reasoningTokens
    if (progress.ttftMs > 0) {
      this.ttftMs = progress.ttftMs
      this.prefillMs = progress.ttftMs
    }
    if (progress.instantTokPerSec > 0) {
      this.decodeTokPerSec = progress.instantTokPerSec
    }
    if (progress.latestPiece.length > 0) {
      this.latestTokenPreview = progress.latestPiece.replace(/\s+/g, " ").trim()
    }
    this.maybeBroadcast(false)
  }

  public recordTurnTelemetry(telemetry: PsionicTurnTelemetry): void {
    if (
      !this.isQwen4OrAgentQ(telemetry.modelId ?? "") &&
      !this.isQwen4OrAgentQ(this.deps.getSelectedModel())
    ) {
      return
    }
    this.promptTokens = telemetry.promptTokens
    this.cachedTokens = telemetry.cachedTokens
    this.completionTokens = telemetry.completionTokens
    this.reasoningTokens = telemetry.reasoningTokens
    this.decodeTokPerSec = telemetry.decodeTokPerSec
    this.ttftMs = telemetry.prefillMs
    this.prefillMs = telemetry.prefillMs
    this.decodeMs = telemetry.decodeMs
    this.elapsedMs = telemetry.elapsedMs
    if (telemetry.avgAccept !== undefined) {
      this.avgAccept = telemetry.avgAccept
    }
    if (telemetry.draftK !== undefined) {
      this.draftK = telemetry.draftK
    }
    if (telemetry.visionTokens !== undefined) {
      this.visionTokens = telemetry.visionTokens
      this.imageCount = telemetry.visionTokens > 0 ? Math.max(1, this.imageCount) : 0
    }
    this.maybeBroadcast(true)
  }

  private maybeBroadcast(force: boolean): void {
    if (!this.subscribed || !this.isQwen4Active()) return
    const now = Date.now()
    if (!force && now - this.lastBroadcastAtMs < 65) return
    this.lastBroadcastAtMs = now
    this.deps.pushFrame(this.buildFrame())
  }

  private buildFrame(): Qwen4InferenceTelemetryFrame {
    this.seq += 1
    const hw = this.deps.psionic.getLastHardwareReport()
    const srv = this.deps.qwen4Local.getServerSnapshot()
    const paths = this.deps.qwen4Local.resolvePaths()
    const catalog = this.deps.psionic.getCatalog()
    const variant =
      (paths.variantId ? getVariantById(paths.variantId, catalog) : undefined) ??
      catalog.find((v) => resolveVariantModelFamily(v) === "qwen4-35b-a3b")

    const backend =
      this.remoteLocation !== "local" && this.remoteBackend
        ? this.remoteBackend
        : paths.backend === "metal" || paths.backend === "cuda"
          ? paths.backend
          : hw?.backend === "metal" || hw?.backend === "cuda"
            ? hw.backend
            : "none"
    const gpuResidentMb =
      variant?.gpuResidentBytes !== undefined && variant.gpuResidentBytes > 0
        ? Math.round(variant.gpuResidentBytes / (1024 * 1024))
        : 19_200
    const pleMmapMb =
      variant?.pleMmapBytes !== undefined && variant.pleMmapBytes > 0
        ? Math.round(variant.pleMmapBytes / (1024 * 1024))
        : Math.round(QWEN4_ARCH_CONSTANTS.pleMmapGb * 1024)

    const mtpActive = srv.mtpActive || this.deps.qwen4Local.isMtpActive()
    const visionReady = srv.visionReady || this.deps.qwen4Local.isVisionReady()
    const effectivePhase: Qwen4InferencePhase =
      srv.state === "starting" && this.phase === "idle" ? "booting" : this.phase

    return {
      schemaVersion: 1,
      seq: this.seq,
      timestampMs: Date.now(),
      conversationId: this.activeConversationId,
      turnId: this.activeTurnId,
      modelId: isQwen4ModelId(this.deps.getSelectedModel())
        ? this.deps.getSelectedModel()
        : this.activeTurnModelId || QWEN4_CANONICAL_MODEL_ID,
      phase: effectivePhase,
      activeChannel: this.activeChannel,
      serverState: srv.state,
      hardware: {
        backend,
        deviceName:
          (this.remoteLocation !== "local" && this.remoteGpuName) ||
          hw?.deviceName ||
          "Local GPU",
        quantization: variant?.quantization || "Q4_K_M",
        gpuResidentMb,
        pleMmapMb,
        pleGpuVramMb: 0,
        gdnStateMb: QWEN4_ARCH_CONSTANTS.gdnTotalStateMb,
        contextMaxTokens: srv.ctx ?? this.deps.qwen4Local.getEffectiveContextTokens()
      },
      ...(this.remoteLocation ? { inferenceLocation: this.remoteLocation } : {}),
      ...(this.remoteHostId ? { inferenceHostId: this.remoteHostId } : {}),
      ...(this.remoteHostLabel ? { inferenceHostLabel: this.remoteHostLabel } : {}),
      ...(this.remoteBackend ? { inferenceBackend: this.remoteBackend } : {}),
      ...(this.remoteGpuName ? { inferenceGpuName: this.remoteGpuName } : {}),
      ...(this.remoteZdr !== undefined ? { inferenceZdr: this.remoteZdr } : {}),
      ...(this.remoteAttestationKind ? { inferenceAttestationKind: this.remoteAttestationKind } : {}),
      ...(this.remoteRttMs !== undefined ? { networkRttMs: this.remoteRttMs } : {}),
      ...(this.remoteQueuePosition !== undefined
        ? { remoteQueuePosition: this.remoteQueuePosition }
        : {}),
      ...(this.executionHostLabel ? { executionHostLabel: this.executionHostLabel } : {}),
      metrics: computeQwen4DerivedMathMetrics({
        promptTokens: this.promptTokens,
        cachedTokens: this.cachedTokens,
        completionTokens: this.completionTokens,
        reasoningTokens: this.reasoningTokens,
        decodeTokPerSec: this.decodeTokPerSec,
        ttftMs: this.ttftMs,
        prefillMs: this.prefillMs,
        decodeMs: this.decodeMs,
        elapsedMs: this.elapsedMs,
        mtpEnabled: mtpActive,
        mtpActive,
        draftK: this.draftK > 0 ? this.draftK : undefined,
        avgAccept: this.avgAccept > 0 ? this.avgAccept : undefined,
        visionReady,
        visionTokens: this.visionTokens,
        imageCount: this.imageCount,
        toolCallCount: this.toolCallCount,
        activeToolName: this.activeToolName,
        latestTokenPreview: this.latestTokenPreview
      })
    }
  }
}
