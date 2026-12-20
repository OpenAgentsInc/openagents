/**
 * Core types for Psionic Code's 4-layer (+CLI flags) settings cascade and namespaced
 * plugin configuration (`plugins.<namespace>.<name>`).
 */
import type { SkillEnableRule, SkillsSettings } from "@openagentsinc/agent/skills/index.ts"
import type { AgentPermissionMode, PermissionRule } from "../../chat/permissions.ts"
import type {
  PreferenceExecutionMode,
  PreferenceThemeName,
  ReasoningEffortProfile
} from "../../chat/preferences.ts"
import type { ToolSurfaceMode } from "../../systemone/toolSurface.ts"
import type { FileLockOptions } from "../trust.ts"

export const CURRENT_SETTINGS_SCHEMA_VERSION = 2

export type SettingsLayerName = "user" | "project" | "local" | "cliFlags" | "managed"

export type SettingSourceName = "user" | "project" | "local"

export const ALL_SETTING_SOURCES: ReadonlyArray<SettingSourceName> = ["user", "project", "local"]

export interface SettingsStallWatchdogBlock {
  readonly enabled?: boolean | undefined
  readonly maxUnsteeredRounds?: number | "infinite" | "unlimited" | null | undefined
  readonly pauseOnStall?: boolean | undefined
}

export interface PsionicEnvOverrides {
  readonly configDir?: string | undefined
  readonly model?: string | undefined
  readonly fallbackModel?: string | undefined
  readonly effortLevel?: ReasoningEffortProfile | undefined
  readonly apiTimeoutMs?: number | undefined
  readonly maxToolRounds?: number | "infinite" | undefined
  readonly maxUnsteeredRounds?: number | "infinite" | undefined
  readonly maxContinuations?: number | "infinite" | undefined
  readonly stallWatchdogEnabled?: boolean | undefined
  readonly stallWatchdogPauseOnStall?: boolean | undefined
  readonly autoCompact?: boolean | undefined
  readonly autoMemory?: boolean | undefined
  readonly enableLocalLlmMemory?: boolean | undefined
  readonly toolSurfaceMode?: ToolSurfaceMode | undefined
}

export interface BareIsolationPolicy {
  readonly enabled: boolean
  readonly skipUserSettings: boolean
  readonly skipProjectSettings: boolean
  readonly skipLocalSettings: boolean
  readonly skipInstructions: boolean
  readonly skipHooks: boolean
  readonly skipAutoMemory: boolean
  readonly skipLsp: boolean
  readonly skipMcpDiscovery: boolean
  readonly skipOnboarding: boolean
}

export interface ActiveCliSettingsContext {
  readonly cliFlags?: Partial<PsionicSettings> | undefined
  readonly extraSettings?: ReadonlyArray<string> | undefined
  readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
  readonly bare?: boolean | undefined
  readonly configDir?: string | undefined
  readonly mcpConfigs?: ReadonlyArray<string> | undefined
  readonly strictMcpConfig?: boolean | undefined
}

export interface SettingsPermissionsBlock {
  readonly allow?: ReadonlyArray<string> | undefined
  readonly ask?: ReadonlyArray<string> | undefined
  readonly deny?: ReadonlyArray<string> | undefined
  readonly rules?:
    | ReadonlyArray<{
        readonly toolName: string
        readonly behavior: "allow" | "ask" | "deny"
        readonly pattern?: string | undefined
      }>
    | undefined
}

export interface SettingsNetworkBlock {
  readonly httpProxy?: string | undefined
  readonly httpsProxy?: string | undefined
  readonly noProxy?: string | undefined
  readonly caCertPath?: string | undefined
  readonly clientCertPath?: string | undefined
  readonly clientKeyPath?: string | undefined
}

export type PluginSettingsNamespaceMap = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
>

export interface PluginConfigPropertySchema {
  readonly type: "string" | "number" | "integer" | "boolean" | "array" | "object"
  readonly description?: string | undefined
  readonly default?: unknown
  readonly enum?: ReadonlyArray<string | number | boolean> | undefined
  readonly minimum?: number | undefined
  readonly maximum?: number | undefined
  readonly maxLength?: number | undefined
}

export interface PluginConfigSchemaDefinition {
  readonly $schema?: string | undefined
  readonly pluginId?: string | undefined
  readonly type: "object"
  readonly properties: Readonly<Record<string, PluginConfigPropertySchema>>
  readonly required?: ReadonlyArray<string> | undefined
  readonly additionalProperties?: boolean | undefined
}

export interface PluginConfigValidationResult {
  readonly ok: boolean
  readonly normalized: Record<string, unknown>
  readonly errors: ReadonlyArray<string>
}

export interface PsionicSettings {
  readonly schemaVersion?: number | undefined
  readonly mode?: PreferenceExecutionMode | undefined
  readonly model?: string | undefined
  readonly fallbackModel?: string | undefined
  readonly subagentModel?: string | undefined
  readonly subagentEffort?: string | undefined
  readonly provider?: string | undefined
  readonly baseUrl?: string | undefined
  readonly theme?: PreferenceThemeName | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly apiTimeoutMs?: number | undefined
  readonly maxToolRounds?: number | "infinite" | "unlimited" | null | undefined
  readonly maxUnsteeredRounds?: number | "infinite" | "unlimited" | null | undefined
  readonly maxContinuations?: number | "infinite" | "unlimited" | null | undefined
  readonly stallWatchdog?: SettingsStallWatchdogBlock | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly permissions?: SettingsPermissionsBlock | undefined
  readonly tools?: ReadonlyArray<string> | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly disallowedTools?: ReadonlyArray<string> | undefined
  readonly allowDangerouslySkipPermissions?: boolean | undefined
  readonly permissionPromptTool?: string | undefined
  readonly appendSystemPrompt?: string | undefined
  readonly additionalDirectories?: ReadonlyArray<string> | undefined
  readonly agent?: string | undefined
  readonly agents?: Readonly<Record<string, unknown>> | undefined
  readonly bare?: boolean | undefined
  readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
  readonly toolSurfaceMode?: ToolSurfaceMode | undefined
  readonly autoCompact?: boolean | undefined
  readonly autoCompactThresholdPct?: number | undefined
  readonly autoMemory?: boolean | undefined
  readonly enableLocalLlmMemory?: boolean | undefined
  readonly verboseTranscript?: boolean | undefined
  readonly verbose?: boolean | undefined
  readonly debug?: string | boolean | undefined
  readonly debugFile?: string | undefined
  readonly statusLine?: Readonly<Record<string, unknown>> | undefined
  readonly allowAllEnvVars?: boolean | undefined
  readonly scrubSubprocessEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly memoryDir?: string | undefined
  readonly managedPolicy?: Readonly<Record<string, unknown>> | undefined
  readonly hooks?: Readonly<Record<string, unknown>> | undefined
  readonly network?: SettingsNetworkBlock | undefined
  readonly skills?: SkillsSettings | undefined
  readonly plugins?: PluginSettingsNamespaceMap | undefined
  readonly [key: string]: unknown
}

export type SettingsWarningCode =
  | "malformed_json"
  | "security_override_rejected"
  | "untrusted_project_skipped"
  | "read_error"
  | "invalid_inline_settings"

export interface SettingsWarning {
  readonly code: SettingsWarningCode
  readonly layer: SettingsLayerName
  readonly filePath?: string | undefined
  readonly field?: string | undefined
  readonly message: string
  readonly backupPath?: string | undefined
}

export interface SettingsLayerEntry {
  readonly layer: SettingsLayerName
  readonly filePath?: string | undefined
  readonly loaded: boolean
  readonly skippedReason?: string | undefined
  readonly migrated?: boolean | undefined
  readonly settings?: PsionicSettings | undefined
}

export interface SettingsMigrationResult {
  readonly settings: Record<string, unknown>
  readonly migrated: boolean
  readonly fromVersion: number
  readonly toVersion: number
  readonly steps: ReadonlyArray<string>
}

export interface LoadSettingsCascadeOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly configDir?: string | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly cliFlags?: Partial<PsionicSettings> | undefined
  readonly extraSettings?: ReadonlyArray<string> | undefined
  readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
  readonly bare?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
}

export interface SettingsCascadeResult {
  readonly settings: PsionicSettings
  readonly skillsLayers: ReadonlyArray<SkillsSettings>
  readonly layers: ReadonlyArray<SettingsLayerEntry>
  readonly warnings: ReadonlyArray<SettingsWarning>
  readonly permissionRules: ReadonlyArray<PermissionRule>
  readonly trustedWorkspace: boolean
  readonly activeFiles: ReadonlyArray<string>
  readonly bare: boolean
  readonly bareIsolation: BareIsolationPolicy
  readonly activeSources: ReadonlyArray<SettingSourceName>
  readonly envOverrides: PsionicEnvOverrides
  readonly configDir: string
}

export interface ReadSettingsFileResult {
  readonly ok: boolean
  readonly exists: boolean
  readonly rawText?: string | undefined
  readonly settings?: Record<string, unknown> | undefined
  readonly migrated?: boolean | undefined
  readonly warning?: SettingsWarning | undefined
}

export interface UpdateSettingsFileResult {
  readonly settings: PsionicSettings
  readonly filePath: string
  readonly backupPath?: string | undefined
  readonly warning?: SettingsWarning | undefined
}

export interface WriteSkillEnableRuleOptions extends FileLockOptions {
  readonly scope?: SettingSourceName | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly filePath?: string | undefined
}

export interface WriteSkillEnableRuleResult extends UpdateSettingsFileResult {
  readonly scope: SettingSourceName
  readonly rule: SkillEnableRule
  readonly rules: ReadonlyArray<SkillEnableRule>
}

export interface WatchSettingsCascadeOptions extends LoadSettingsCascadeOptions {
  readonly debounceMs?: number | undefined
  readonly onConfigChange: (
    changedFiles: ReadonlyArray<string>,
    merged: SettingsCascadeResult
  ) => void
}

export interface SettingsCascadeWatcherHandle {
  readonly watchedFiles: ReadonlyArray<string>
  readonly recordSelfWrite: (filePath: string, content?: string) => void
  readonly dispose: () => void
}
