/**
 * Disabled `#capabilities/cloud` adapter shipped in Psionic Code v0.2 (`local-psionic`).
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of auth, customProviders,
 * providerCloud, remote, proxy, otel, updater, or rsiCloud modules, enabling 0-byte Bun DCE.
 */
import * as Effect from "effect/Effect"
import type { CloudCapabilities, CloudOtelExporterLike } from "./cloud.types.ts"

const NOOP_OTEL_EXPORTER: CloudOtelExporterLike = {
  enabled: false,
  tracesEndpoint: undefined,
  metricsEndpoint: undefined,
  recordSpan(): void {
    // no-op in local-psionic v0.2
  },
  recordMetric(): void {
    // no-op in local-psionic v0.2
  },
  getPendingCounts() {
    return { spans: 0, metrics: 0 }
  },
  async flush() {
    return { ok: true, skipped: true, tracesSent: 0, metricsSent: 0, errors: [] }
  }
}

const failClosedNonLocalProtocol = (): never => {
  throw new Error(
    "Non-OpenAI wire protocol 'anthropic' is not included in Psionic Code v0.2 (local Psionic build)."
  )
}

export const cloudCapabilities: CloudCapabilities = {
  cloudEnabled: false,
  remoteEnabled: false,
  otelEnabled: false,
  updaterEnabled: false,

  resolveNotifyRelayOrigin() {
    return undefined
  },

  async discoverCloudAndCustomModels() {
    return { models: [], cloudAuth: undefined }
  },

  async probeThirdPartyLocalServers() {
    return []
  },

  async refreshOpenAgentsAccessToken() {
    return undefined
  },

  readStoredCloudAuth() {
    return undefined
  },

  isOpenCodeInferenceUrl() {
    return false
  },

  isApprovedOpenAgentsPsionicCloudUrl() {
    return false
  },

  applyCloudPsionicWireHeaders() {
    // no-op in local-psionic v0.2
  },

  buildOpenAgentsCloudEndpoint() {
    throw new Error(
      "Cloud endpoints are not included in Psionic Code v0.2 (local Psionic build)."
    )
  },

  getLoggedOutPickerCloudModels() {
    return []
  },

  selectDefaultCloudCatalogEndpoint() {
    return undefined
  },

  resolveExplicitCloudSelection() {
    return undefined
  },

  isVisionCapableEndpoint() {
    return false
  },

  serializeVisionOpenAiMessages: failClosedNonLocalProtocol,

  resolveCloudOpenAiReasoningEffort(_normalizedBaseUrl, _isDeepSeek, effort) {
    return effort !== undefined && effort !== "auto" ? effort : undefined
  },

  parseAnthropicSsePayload: failClosedNonLocalProtocol,
  serializeAnthropicSystemBlocks: failClosedNonLocalProtocol,
  serializeAnthropicMessages: failClosedNonLocalProtocol,
  buildAnthropicRequestSpec: failClosedNonLocalProtocol,
  parseAnthropicNonStreamingResponse: failClosedNonLocalProtocol,

  executeCustomProviderSlashCommand() {
    return {
      ok: false,
      changed: false,
      output: "Custom providers are not included in Psionic Code v0.2 (local Psionic build)."
    }
  },

  createOtelExporter() {
    return NOOP_OTEL_EXPORTER
  },

  createRemoteSessionBridge() {
    return undefined
  },

  createRsiCloudTool() {
    return undefined
  },

  createCloudApiTool() {
    return undefined
  },

  async invokeRsiCloudAction(options) {
    return {
      ok: false,
      action: `rsi.${options.verb}`,
      error: "Cloud RSI actions are not included in Psionic Code v0.2 (local Psionic build)."
    }
  },

  createEngineProviderRegistry() {
    return undefined
  },

  createAcpSessionDriver() {
    return undefined
  },

  async discoverAcpDefaultModels() {
    return undefined
  },

  async generateImage() {
    return {
      ok: false,
      code: "cloud_disabled",
      error:
        "Cloud image generation is not included in local-only mode. Run a cloud-enabled Psionic Code build and authenticate to generate images."
    }
  },

  async prepareImageGenLastHop() {
    return {
      ok: false,
      code: "cloud_disabled",
      error:
        "Cloud image generation is not included in local-only mode. Run a cloud-enabled Psionic Code build and authenticate to generate images."
    }
  },

  resolveRemoteTunnelEndpoint() {
    return undefined
  },

  startDaemonCloudMirrorEffect() {
    return Effect.succeed(undefined)
  },

  warmCloudHttpsConnectionBestEffort() {},

  createSetupAuthControlAdapter() {
    return undefined
  }
}
