// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench practice container & verifier contracts for Agent Q).
import type { TBenchSuiteFilter } from "@openagentsinc/shared/composer.ts"

export type TBenchSuiteId = "tb4" | "tb2" | "custom"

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
  readonly dockerImage: string | null
  readonly hasEnvironmentDockerfile: boolean
  readonly verifierEnvironmentMode: "same" | "separate"
  readonly hasSeparateVerifierDockerfile: boolean
  readonly hasVerifyScript: boolean
  readonly cpus: number
  readonly memoryMb: number
  readonly buildTimeoutSec: number
  readonly agentTimeoutSec: number
  readonly verifierTimeoutSec: number
  readonly instruction: string
}

export interface TBenchRuntimeInfo {
  readonly dockerBin: string
  readonly dockerHost: string | null
  readonly endpointLabel: string
  readonly serverVersion: string
  readonly osArch: string
  readonly startedColimaProfile: string | null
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
  readonly hostMirrorDir: string
  readonly launcherDir: string
  readonly initialFiles: ReadonlyArray<string>
  readonly startedAtMs: number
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
}

export interface ResolveTBenchTaskInput {
  readonly query: string
  readonly suite?: TBenchSuiteFilter | undefined
  readonly random?: boolean | undefined
  readonly catalogOptions?: TBenchCatalogOptions | undefined
}
