// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)

export const ANTIGRAVITY_DELEGATE_SUBAGENT_PREFIX = "ext_agy_" as const
export const ANTIGRAVITY_DELEGATE_PERMISSION_PREFIX = "extperm_agy_" as const
export const ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME = "antigravity_delegate.apiKey" as const
export const ANTIGRAVITY_DELEGATE_DYNAMIC_NAMESPACE = "external_agents" as const
export const ANTIGRAVITY_DELEGATE_TOOL_NAME = "delegate_antigravity" as const
export const ANTIGRAVITY_DELEGATE_RUNTIME_TAG = "antigravity-acp" as const
export const MIN_ANTIGRAVITY_ACP_VERSION = "1.5.1" as const
export const RECOMMENDED_ANTIGRAVITY_ACP_VERSION = "1.5.22" as const
export const MAX_ACP_TOOL_TERMINAL_BYTES = 1_310_720 as const

export const ANTIGRAVITY_AUTO_RESUME_PROMPT =
  "Continue from where you left off. Your previous turn stopped because the usage limit was reached; it has reset." as const

export type AntigravityAuthMode =
  | "oauth_personal"
  | "oauth_business"
  | "vertex_adc"
  | "api_key"

export type AntigravityProfileMode = "shared" | "isolated"

export type AntigravityExecutionMode = "default" | "accept-edits" | "auto" | "plan"

export type AntigravityEffortLevel = "low" | "medium" | "high" | "xhigh" | "max"

export interface AntigravityQuotaBucket {
  readonly modelGroup: string
  readonly bucketName: string
  readonly window: "5h" | "weekly"
  readonly windowDurationMins: 300 | 10080
  readonly usedPercent: number
  readonly remainingFraction: number
  readonly resetsAtMs: number | null
  readonly disabled: boolean
}

export interface AntigravityTierMetadata {
  readonly id: string | null
  readonly name: string
  readonly upgradeUri: string | null
}

export interface AntigravityDiscoveredModel {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
  readonly supportedEfforts: ReadonlyArray<AntigravityEffortLevel>
  readonly defaultEffort?: AntigravityEffortLevel | undefined
}

export interface AntigravityDelegateConfig {
  readonly enabled: boolean
  readonly binaryPath: string
  readonly authMode: AntigravityAuthMode
  readonly profileMode: AntigravityProfileMode
  readonly model: string
  readonly effort: AntigravityEffortLevel | ""
  readonly executionMode: AntigravityExecutionMode
  readonly enableSandbox: boolean
  readonly gcpProject: string
  readonly gcpLocation: string
  readonly shareMcpServers: boolean
  readonly worktreeByDefault: boolean
  readonly autoResumeAfterUsageLimit: boolean
  readonly disableTelemetry: boolean
}

export const DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG: AntigravityDelegateConfig = {
  enabled: false,
  binaryPath: "",
  authMode: "oauth_personal",
  profileMode: "shared",
  model: "",
  effort: "",
  executionMode: "auto",
  enableSandbox: true,
  gcpProject: "",
  gcpLocation: "global",
  shareMcpServers: true,
  worktreeByDefault: false,
  autoResumeAfterUsageLimit: false,
  disableTelemetry: true
}

export interface AntigravityDelegateStatus {
  readonly enabled: boolean
  readonly installed: boolean
  readonly configured: boolean
  readonly ready: boolean
  readonly binaryPath: string | null
  readonly binarySource: "custom" | "managed" | "system" | null
  readonly detectedVersion: string | null
  readonly latestAvailableVersion: string | null
  readonly minVersionMet: boolean
  readonly authMode: AntigravityAuthMode
  readonly profileMode: AntigravityProfileMode
  readonly hasApiKey: boolean
  readonly tierName: string | null
  readonly tierId: string | null
  readonly tierUpgradeUri: string | null
  readonly quotaBuckets: ReadonlyArray<AntigravityQuotaBucket>
  readonly availableModels: ReadonlyArray<AntigravityDiscoveredModel>
  readonly availableModes: ReadonlyArray<AntigravityExecutionMode>
  readonly activeRuns: number
  readonly installInProgress: boolean
  readonly loginInProgress: boolean
  readonly awaitingAuthCodePaste: boolean
  readonly error: string | null
  readonly checkedAtMs: number
}

export interface AntigravityDelegateRunRequest {
  readonly parentSessionId?: string | null | undefined
  readonly conversationId?: string | undefined
  readonly cwd?: string | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly description: string
  readonly prompt: string
  readonly model?: string | undefined
  readonly effort?: AntigravityEffortLevel | undefined
  readonly executionMode?: AntigravityExecutionMode | undefined
  readonly worktree?: boolean | string | undefined
  readonly sessionId?: string | undefined
  readonly direct?: boolean | undefined
  readonly attachmentPaths?: ReadonlyArray<string> | undefined
  readonly systemPromptAppend?: string | undefined
  readonly envOverrides?: Readonly<Record<string, string>> | undefined
  readonly autoApproveConfinedWorktree?: boolean | undefined
  readonly readOnlyConfinement?: boolean | undefined
}

export interface AntigravityDelegateRunOutcome {
  readonly ok: boolean
  readonly subagentId: string
  readonly agySessionId: string | null
  readonly status: "completed" | "failed" | "stopped"
  readonly cwd: string
  readonly worktreePath?: string | undefined
  readonly reply: string
  readonly errorText?: string | undefined
  readonly errorCode?: "quota_exhausted" | "circuit_breaker_open" | string | undefined
  readonly outputTokens?: number | undefined
  readonly thoughtTokens?: number | undefined
  readonly contextUsedTokens?: number | undefined
  readonly contextWindowSize?: number | undefined
  readonly usageLimitResetAtMs?: number | undefined
}
