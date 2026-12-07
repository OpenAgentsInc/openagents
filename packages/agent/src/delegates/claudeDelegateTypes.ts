// Firm reason: 6 (Approved apps/desktop TypeScript Effect v4 Electron-main Claude Agent SDK delegate types, #14283).

export const CLAUDE_DELEGATE_SUBAGENT_PREFIX = "ext_claude_"
export const CLAUDE_DELEGATE_PERMISSION_PREFIX = "extperm_claude_"
export const CLAUDE_DELEGATE_API_KEY_SECRET_NAME = "claude_delegate.apiKey"
export const CLAUDE_DELEGATE_DYNAMIC_NAMESPACE = "external_agents"
export const CLAUDE_DELEGATE_TOOL_NAME = "delegate_claude"
export const CLAUDE_DELEGATE_RUNTIME_TAG = "claude-sdk"
export const CLAUDE_DELEGATE_MIN_MCP_INIT_VERSION = "2.1.326"
export const DEFAULT_CLAUDE_DELEGATE_MAX_BUDGET_USD = 5
export const DEFAULT_CLAUDE_DELEGATE_MAX_TURNS = 40

export type ClaudeDelegateAuthMode = "local_cli" | "api_key"
export type ClaudeDelegatePermissionMode = "default" | "acceptEdits" | "plan"

export interface ClaudeDelegateConfig {
  readonly enabled: boolean
  readonly binaryPath: string
  readonly authMode: ClaudeDelegateAuthMode
  readonly model: string
  readonly permissionMode: ClaudeDelegatePermissionMode
  readonly maxBudgetUsd: number
  readonly maxTurns?: number | undefined
  readonly worktreeByDefault: boolean
  readonly disableNonessentialTraffic?: boolean | undefined
}

export const DEFAULT_CLAUDE_DELEGATE_CONFIG: ClaudeDelegateConfig = {
  enabled: false,
  binaryPath: "",
  authMode: "local_cli",
  model: "",
  permissionMode: "default",
  maxBudgetUsd: DEFAULT_CLAUDE_DELEGATE_MAX_BUDGET_USD,
  maxTurns: DEFAULT_CLAUDE_DELEGATE_MAX_TURNS,
  worktreeByDefault: false,
  disableNonessentialTraffic: true
}

export interface ClaudeDelegateStatus {
  readonly enabled: boolean
  readonly configured: boolean
  readonly ready: boolean
  readonly binaryPath: string | null
  readonly detectedVersion: string | null
  readonly minMcpInitializeVersionMet: boolean
  readonly authMode: ClaudeDelegateAuthMode
  readonly hasApiKey: boolean
  readonly hasLocalCliAuth: boolean
  readonly activeRuns: number
  readonly error: string | null
  readonly checkedAtMs: number
}

export interface ClaudeDelegateRunRequest {
  readonly conversationId?: string | undefined
  readonly parentSessionId?: string | undefined
  readonly description: string
  readonly prompt: string
  readonly cwd?: string | undefined
  readonly model?: string | undefined
  readonly worktree?: boolean | string | undefined
  readonly sessionId?: string | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly maxTurns?: number | undefined
  readonly permissionMode?: ClaudeDelegatePermissionMode | undefined
  readonly effort?: "low" | "medium" | "high" | "max" | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly systemPromptAppend?: string | undefined
  readonly mcpServers?: Readonly<Record<string, Record<string, unknown>>> | undefined
  readonly disallowedTools?: ReadonlyArray<string> | undefined
  readonly envOverrides?: Readonly<Record<string, string>> | undefined
  readonly autoApproveConfinedWorktree?: boolean | undefined
  /** True when invoked directly by the user via `/claude` or leading `@claude`. */
  readonly direct?: boolean | undefined
  /** True when triggered by an automatic/background idle wake rather than an explicit user turn (#48683). */
  readonly isBackgroundWake?: boolean | undefined
}

export interface ClaudeDelegateRunOutcome {
  readonly ok: boolean
  readonly subagentId: string
  readonly claudeSessionId: string | null
  readonly status: "completed" | "failed" | "stopped"
  readonly reply: string
  readonly errorText: string
  readonly cwd: string
  readonly worktreePath?: string | undefined
  readonly costUsd?: number | undefined
  readonly turns?: number | undefined
}
