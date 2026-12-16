/**
 * Disabled `#capabilities/cloud` adapter shipped in Psionic Code v0.2 (`local-psionic`).
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of auth, customProviders,
 * remote, proxy, otel, updater, or rsiCloud modules, enabling 0-byte Bun DCE.
 */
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

export const cloudCapabilities: CloudCapabilities = {
  cloudEnabled: false,
  remoteEnabled: false,
  otelEnabled: false,
  updaterEnabled: false,

  async discoverCloudAndCustomModels() {
    return { models: [], cloudAuth: undefined }
  },

  async probeThirdPartyLocalServers() {
    return []
  },

  async refreshOpenAgentsAccessToken() {
    return undefined
  },

  isOpenCodeInferenceUrl() {
    return false
  },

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

  async invokeRsiCloudAction(options) {
    return {
      ok: false,
      action: `rsi.${options.verb}`,
      error: "Cloud RSI actions are not included in Psionic Code v0.2 (local Psionic build)."
    }
  }
}
