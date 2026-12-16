/**
 * Shared TypeScript contract for `#capabilities/cloud` subpath imports.
 *
 * Resolved to `cloud.disabled.ts` under default (v0.2 `local-psionic`) conditions
 * and `cloud.live.ts` under `--conditions=psionic-cloud` (v0.3+ / `test:cloud`).
 */
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { AvailableModelOption } from "../chat/provider.ts"
import type {
  InvokeOpenAgentsRsiActionOptions,
  InvokeOpenAgentsRsiActionResult
} from "../chat/rsiCloud.ts"
import type { RsiLoopStore } from "../chat/rsiMode.ts"
import type {
  RemoteControlBridge,
  RemoteControlBridgeOptions
} from "../remote/remoteControl.ts"
import type {
  LazyOtlpExporterOptions,
  OtelMetricInput,
  OtelSpanInput,
  OtlpFlushResult
} from "../telemetry/otel.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export interface ProbedModelSummary {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
  readonly contextLimit?: number | undefined
}

export type ProbeOpenAiModelsFn = (
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  extraHeaders?: Readonly<Record<string, string>>
) => Promise<ReadonlyArray<ProbedModelSummary>>

export interface CloudOtelExporterLike {
  readonly enabled: boolean
  readonly tracesEndpoint: string | undefined
  readonly metricsEndpoint: string | undefined
  recordSpan(span: OtelSpanInput): void
  recordMetric(metric: OtelMetricInput): void
  getPendingCounts(): { readonly spans: number; readonly metrics: number }
  flush(): Promise<OtlpFlushResult>
}

export interface CloudDiscoveryInput {
  readonly includeLocal: boolean
  readonly includeCloud: boolean
  readonly env: Readonly<Record<string, string | undefined>>
  readonly homeDir: string
  readonly fetchImpl: typeof fetch
  readonly probeOpenAiModels: ProbeOpenAiModelsFn
}

export interface CloudDiscoveryResult {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}

export interface CloudCapabilities {
  readonly cloudEnabled: boolean
  readonly remoteEnabled: boolean
  readonly otelEnabled: boolean
  readonly updaterEnabled: boolean
  readonly discoverCloudAndCustomModels: (
    input: CloudDiscoveryInput
  ) => Promise<CloudDiscoveryResult>
  readonly probeThirdPartyLocalServers: (
    fetchImpl: typeof fetch,
    probeOpenAiModels: ProbeOpenAiModelsFn
  ) => Promise<ReadonlyArray<AvailableModelOption>>
  readonly refreshOpenAgentsAccessToken: (
    fetchImpl: typeof fetch
  ) => Promise<string | undefined>
  readonly isOpenCodeInferenceUrl: (normalizedBaseUrl: string) => boolean
  readonly executeCustomProviderSlashCommand: (
    args: ReadonlyArray<string>,
    homeDir?: string
  ) => { readonly ok: boolean; readonly output: string; readonly changed?: boolean | undefined }
  readonly createOtelExporter: (options?: LazyOtlpExporterOptions) => CloudOtelExporterLike
  readonly createRemoteSessionBridge: (
    options: RemoteControlBridgeOptions
  ) => RemoteControlBridge | undefined
  readonly createRsiCloudTool: (options: {
    readonly store: RsiLoopStore
    readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
    readonly getCwd: () => string
  }) => WorkspaceTool | undefined
  readonly invokeRsiCloudAction: (
    options: InvokeOpenAgentsRsiActionOptions
  ) => Promise<InvokeOpenAgentsRsiActionResult>
}
