// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench practice container & verifier contracts for Agent Q).
import type { TBenchSuiteFilter } from "@openagentsinc/shared/composer.ts"

export const GCP_TBENCH_FLEET_PLAN_SCHEMA = "openagents.gcp.tbench-fleet-plan.v1" as const
export type GcpTBenchFleetPlanSchema = typeof GCP_TBENCH_FLEET_PLAN_SCHEMA

export const TBENCH_WORKERS_MANIFEST_SCHEMA = "openagents.tbench-workers.v1" as const
export type TBenchWorkersManifestSchema = typeof TBENCH_WORKERS_MANIFEST_SCHEMA

export type TBenchSuiteId = "tb4" | "tb2" | "custom"

export type TBenchCh247SplitId =
  | "tb41_dev"
  | "tb41_confirm"
  | "tb41_vault"
  | "tb2_anchor12_dev"
  | "tb2_vault10_holdout"
  | "unassigned"

export interface TBenchSplitsTaskMeta {
  readonly name: string
  readonly digest: string
  readonly category: string
  readonly split: "tb41_dev" | "tb41_confirm" | "tb41_vault"
  readonly gpus: number
  readonly cpus: number
  readonly verifierMode: string
  readonly historicalInSample: boolean
}

export interface TBenchSplitsManifest {
  readonly schema: string
  readonly sealedAt: string
  readonly upstreamRepo: string
  readonly upstreamTag: string
  readonly upstreamCommit: string
  readonly totalTb41Tasks: number
  readonly splits: {
    readonly tb41_dev: ReadonlyArray<string>
    readonly tb41_dev_canary8: ReadonlyArray<string>
    readonly tb41_confirm: ReadonlyArray<string>
    readonly tb41_vault: ReadonlyArray<string>
    readonly tb2_anchor12_dev: ReadonlyArray<string>
    readonly tb2_vault10_holdout: ReadonlyArray<string>
  }
  readonly tasks: Readonly<Record<string, TBenchSplitsTaskMeta>>
}

export interface TBenchArtifactSpec {
  readonly source: string
  readonly service?: string | undefined
  readonly target?: string | undefined
}

export interface TBenchVerifierCollectSpec {
  readonly service: string
  readonly command: string
  readonly timeoutSec?: number | undefined
}

export interface TBenchComposeCommandSpec {
  readonly bin: string
  readonly prefixArgs: ReadonlyArray<string>
  readonly version: "v2" | "v1"
}

export interface TBenchComposeServiceStatus {
  readonly service: string
  readonly containerId?: string | undefined
  readonly name?: string | undefined
  readonly state: string
  readonly health?: string | undefined
  readonly ports?: string | undefined
}

export interface TBenchTaskDescriptor {
  readonly id: string
  readonly slug: string
  readonly suite: TBenchSuiteId
  readonly suiteLabel: string
  readonly taskDir: string
  readonly name: string
  readonly version: string
  readonly description: string
  readonly category: string
  readonly subcategory: string
  readonly difficulty: string
  readonly tags: ReadonlyArray<string>
  readonly artifacts: ReadonlyArray<string>
  readonly serviceArtifacts?: ReadonlyArray<TBenchArtifactSpec> | undefined
  readonly verifierEnv?: Readonly<Record<string, string>> | undefined
  readonly verifierCollect?: ReadonlyArray<TBenchVerifierCollectSpec> | undefined
  readonly dockerImage: string | null
  readonly hasEnvironmentDockerfile: boolean
  readonly composeFilePath?: string | undefined
  readonly composeServices?: ReadonlyArray<string> | undefined
  readonly primaryService?: string | undefined
  readonly verifierEnvironmentMode: "same" | "separate"
  readonly hasSeparateVerifierDockerfile: boolean
  readonly hasVerifyScript: boolean
  readonly cpus: number
  readonly gpus: number
  readonly gpuTypes: ReadonlyArray<string>
  readonly memoryMb: number
  readonly buildTimeoutSec: number
  readonly agentTimeoutSec: number
  readonly verifierTimeoutSec: number
  readonly ch247Split?: TBenchCh247SplitId | undefined
  readonly instruction: string
}

export interface TBenchRuntimeInfo {
  readonly dockerBin: string
  readonly dockerHost: string | null
  readonly endpointLabel: string
  readonly serverVersion: string
  readonly osArch: string
  readonly startedColimaProfile: string | null
  readonly hasNvidiaGpu?: boolean | undefined
  readonly composeCommand?: TBenchComposeCommandSpec | undefined
}

export interface TBenchTestCriterionResult {
  readonly name: string
  readonly status: "passed" | "failed" | "other"
  readonly message: string
}

export interface TBenchVerificationResult {
  readonly passed: boolean
  readonly reward: number
  readonly exitCode: number
  readonly timedOut: boolean
  readonly durationMs: number
  readonly mode: "same" | "separate"
  readonly testsPassed: number
  readonly testsTotal: number
  readonly criteria: ReadonlyArray<TBenchTestCriterionResult>
  readonly outputTail: string
  readonly verifiedAtMs: number
}

export interface TBenchActiveContainerSession {
  readonly trialId: string
  readonly conversationId: string
  readonly task: TBenchTaskDescriptor
  readonly runtime: TBenchRuntimeInfo
  readonly imageTag: string
  readonly imageSource: "cached" | "pulled" | "built"
  readonly containerName: string
  readonly containerId: string
  readonly containerWorkdir: string
  readonly trialDir?: string | undefined
  readonly hostMirrorDir: string
  readonly launcherDir: string
  readonly initialFiles: ReadonlyArray<string>
  readonly startedAtMs: number
  readonly composeProjectName?: string | undefined
  readonly composeFilePath?: string | undefined
  readonly composeBaseFilePath?: string | undefined
  readonly composeEnvFilePath?: string | undefined
  readonly composeServices?: ReadonlyArray<string> | undefined
  readonly primaryService?: string | undefined
  readonly vnc?:
    | {
        readonly host: string
        readonly port: number
      }
    | undefined
  lastVerification: TBenchVerificationResult | null
}

export interface TBenchProgressCallbacks {
  readonly onStatus?: ((phase: string, detail?: string) => void) | undefined
  readonly onStepStart?: ((stepId: string, commandLabel: string) => void) | undefined
  readonly onStepOutput?: ((stepId: string, line: string) => void) | undefined
  readonly onStepFinish?: (
    stepId: string,
    result: {
      readonly commandLabel: string
      readonly exitCode: number
      readonly timedOut?: boolean | undefined
      readonly output: string
    }
  ) => void
  readonly onMarkdownNotice?: ((markdown: string) => void) | undefined
}

export interface TBenchCatalogOptions {
  readonly extraRoots?: ReadonlyArray<{
    readonly suite: TBenchSuiteId
    readonly suiteLabel: string
    readonly dir: string
  }> | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly splitsFilePath?: string | undefined
}

export interface ResolveTBenchTaskInput {
  readonly query: string
  readonly suite?: TBenchSuiteFilter | undefined
  readonly random?: boolean | undefined
  readonly includeSealedHoldouts?: boolean | undefined
  readonly catalogOptions?: TBenchCatalogOptions | undefined
}
