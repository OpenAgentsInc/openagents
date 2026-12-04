// Firm reason: 6 (Shared leaf interfaces for sandbox harness drivers to prevent circular imports #14343).
import type { AttachAcpClientCapabilitiesOptions } from "../acp/index.ts"
import type {
  AcpHarnessFlavor,
  CanonicalCloudEventInput,
  ProviderCapabilities,
  ProviderHarness,
  ProviderPermissionMode
} from "@openagentsinc/shared/provider-adapter-core.ts"

export type NativeProviderHarness = Exclude<ProviderHarness, "oa-worker">

/**
 * Per-runtime multi-instance ACP launch configuration (#44 / ACP-3).
 * Allows multiple distinct ACP agents (e.g. `grok-build`, `devin`, `muse-code`,
 * `hermes -p research`, `hermes -p ops`, `openclaw`) to run concurrently inside
 * the same sandbox process without colliding on a global `OA_ACP_BIN` env var.
 */
export interface AcpRuntimeLaunchSpec {
  readonly runtimeId?: string | undefined
  readonly registryAgentId?: string | undefined
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface SandboxDriverStartTurnInput {
  readonly sessionId: string
  readonly turnId: string
  readonly task: string
  readonly cwd: string
  readonly model: string
  readonly effort?: string | undefined
  readonly permissionMode: ProviderPermissionMode
  readonly gated: boolean
  readonly pinnedContext?: string | undefined
  readonly memoryDoc?: string | undefined
  readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
  readonly provider: "anthropic" | "openai" | "google" | "openagents"
  readonly providerAccountId?: string | undefined
  readonly authKind?:
    | "oauth_subscription"
    | "api_key"
    | "setup_token"
    | "vertex_adc"
    | "local_cli_discovered"
    | "managed_credits"
    | undefined
  readonly loopbackBaseUrl: string
  readonly providerProxySecret: string
  readonly providerTokenSecret: string
  readonly desktopAuthFile?: string | undefined
  readonly mcpGatewayUrl: string
  readonly mcpGatewaySecret: string
  readonly localConfigDir?: string | undefined
  readonly resumeSessionId?: string | undefined
  readonly forkSession?: boolean | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly attachments?: ReadonlyArray<{
    readonly path?: string | undefined
    readonly mimeType?: string | undefined
    readonly base64Data?: string | undefined
    readonly textContent?: string | undefined
    readonly name?: string | undefined
  }> | undefined
  readonly runtimeLaunch?: AcpRuntimeLaunchSpec | undefined
  readonly uid?: number | undefined
  readonly gid?: number | undefined
  readonly isolationEnv?: Readonly<Record<string, string>> | undefined
}

export interface SandboxDriverApproveInput {
  readonly ticket: number
  readonly answer: boolean
  readonly option?: string | undefined
  readonly why?: string | undefined
}

export interface SandboxDriverSteerInput {
  readonly id: string
  readonly steer: string
  readonly turn: number
}

export interface SandboxDriverHandle {
  readonly harness: NativeProviderHarness
  readonly runtimeId?: string | undefined
  readonly capabilities: ProviderCapabilities
  readonly sendTurn: (input: SandboxDriverStartTurnInput) => Promise<void>
  readonly approve: (req: SandboxDriverApproveInput) => Promise<void>
  readonly steer: (req: SandboxDriverSteerInput) => Promise<void>
  readonly stop: (req?: { readonly interrupt?: boolean | undefined }) => Promise<void>
  readonly forkThread?: (opts?: { readonly threadId?: string | undefined }) => Promise<{ readonly threadId: string }>
  readonly rollbackThread?: (opts: { readonly turnId?: string | undefined; readonly count?: number | undefined }) => Promise<void>
  readonly dispose: () => Promise<void>
}

export interface CreateSandboxDriverOptions {
  readonly onEvent: (ev: CanonicalCloudEventInput) => void
  readonly onExit?: ((code: number | null, signal: NodeJS.Signals | null, stderr: string) => void) | undefined
  readonly binary?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly runtimeLaunch?: AcpRuntimeLaunchSpec | undefined
  readonly acpCapabilities?: AttachAcpClientCapabilitiesOptions | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly tempRoot?: string | undefined
  readonly rpcTimeoutMs?: number | undefined
  readonly now?: (() => number) | undefined
}

export interface MultiInstanceAcpDriverPool {
  readonly getOrCreate: (
    sessionKey: string,
    harness: AcpHarnessFlavor,
    opts: CreateSandboxDriverOptions
  ) => SandboxDriverHandle
  readonly get: (sessionKey: string) => SandboxDriverHandle | undefined
  readonly size: () => number
  readonly disposeOne: (sessionKey: string) => Promise<void>
  readonly disposeAll: () => Promise<void>
}
