/**
 * Layer 2 — 4-layer (+CLI flags) deep-merged settings cascade, security-invariant
 * enforcement, `O_EXCL` lockfile writes, `.bak` rotation, corrupt-JSON warnings,
 * idempotent `schemaVersion`-gated migrations, and live reload watcher with self-write
 * echo suppression.
 *
 * Precedence order (lowest to highest):
 *   user < project (trusted workspaces only) < local < cliFlags < managed
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  expandHomePrefix,
  resolveSkillEnabled,
  type SkillEnableRule,
  type SkillsSettings
} from "@openagentsinc/agent/skills/index.ts"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type { AgentPermissionMode } from "../chat/permissions.ts"
import { parsePermissionRulesFromSettingsJson, type PermissionRule } from "../chat/permissions.ts"
import type {
  PreferenceExecutionMode,
  PreferenceThemeName,
  ReasoningEffortProfile
} from "../chat/preferences.ts"
import type { PermissionRuleSource } from "../contracts/permission.ts"
import type { ToolSurfaceMode } from "../systemone/toolSurface.ts"
import {
  atomicWriteFileWithBackup,
  isWorkspaceTrusted,
  withFileLock,
  withFileLockSync,
  type FileLockOptions
} from "./trust.ts"

export { resolveSkillEnabled, type SkillEnableRule, type SkillsSettings }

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
  /** Environment variable map for reading `PSIONIC_CONFIG_DIR`, `PSIONIC_MODEL`, `PSIONIC_EFFORT_LEVEL`, `PSIONIC_API_TIMEOUT_MS`. Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  /** Explicit config directory override (takes precedence over `PSIONIC_CONFIG_DIR` and `<homeDir>/.openagents/psionic-code`). */
  readonly configDir?: string | undefined
  /**
   * Explicit workspace trust flag. When omitted, defaults to `isWorkspaceTrusted(cwd, { homeDir })`.
   * Repo-checked-in `project` settings are ONLY loaded when `trustedWorkspace === true`.
   */
  readonly trustedWorkspace?: boolean | undefined
  readonly cliFlags?: Partial<PsionicSettings> | undefined
  /** Extra ephemeral `--settings <file-or-json>` entries merged above `local` and below `cliFlags`. */
  readonly extraSettings?: ReadonlyArray<string> | undefined
  /** Restrict loaded file layers (`--setting-sources user,project,local`). Managed policy always applies. */
  readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
  /** True `--bare` isolation mode: skips user/project/local settings unless explicitly passed via `--settings` or `--setting-sources`. */
  readonly bare?: boolean | undefined
  /** Override OS default managed-settings path (primarily for tests). */
  readonly managedSettingsPath?: string | undefined
  /** Platform override for resolving default managed-settings path. */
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

let activeCliSettingsContext: ActiveCliSettingsContext | undefined

export function setActiveCliSettingsContext(context: ActiveCliSettingsContext | undefined): void {
  activeCliSettingsContext = context
}

export function getActiveCliSettingsContext(): ActiveCliSettingsContext | undefined {
  return activeCliSettingsContext
}

export function clearActiveCliSettingsContext(): void {
  activeCliSettingsContext = undefined
}

function parseEffortEnvValue(raw: string | undefined): ReasoningEffortProfile | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "max") return "xhigh"
  if (
    lower === "off" ||
    lower === "low" ||
    lower === "medium" ||
    lower === "high" ||
    lower === "xhigh" ||
    lower === "auto"
  ) {
    return lower
  }
  return undefined
}

function parsePositiveIntEnvValue(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function parseRoundCeilingEnvValue(raw: string | undefined): number | "infinite" | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (!lower) return undefined
  if (lower === "0" || lower === "infinite" || lower === "unlimited" || lower === "inf" || lower === "none") {
    return "infinite"
  }
  if (/^\d+$/.test(lower)) {
    const parsed = Number.parseInt(lower, 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
  }
  return undefined
}

function parseBooleanEnvValue(raw: string | undefined): boolean | undefined {
  if (!raw) return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === "1" || lower === "true" || lower === "on") return true
  if (lower === "0" || lower === "false" || lower === "off") return false
  return undefined
}

/**
 * Read supported Psionic Code v0.2 environment variable overrides:
 * - `PSIONIC_CONFIG_DIR`
 * - `PSIONIC_MODEL`
 * - `PSIONIC_FALLBACK_MODEL`
 * - `PSIONIC_EFFORT_LEVEL` (accepts `off|low|medium|high|xhigh|max|auto`)
 * - `PSIONIC_API_TIMEOUT_MS` (positive integer ms)
 * - `PSIONIC_DISABLE_AUTO_COMPACT` (`1|true` -> `autoCompact: false`)
 * - `PSIONIC_DISABLE_AUTO_MEMORY` (`1|true` -> `autoMemory: false`)
 * - `PSIONIC_AUTO_MEMORY_LLM` (`1|true` -> `true`, `0|false` -> `false`)
 * - `PSIONIC_SIMPLE` (`1|true` -> `toolSurfaceMode: "lean"`, `autoMemory: false` if not explicitly set)
 */
export function readPsionicEnvOverrides(
  env: Readonly<Record<string, string | undefined>> = process.env
): PsionicEnvOverrides {
  const rawConfigDir = env["PSIONIC_CONFIG_DIR"]?.trim()
  const rawModel = env["PSIONIC_MODEL"]?.trim()
  const rawFallbackModel = env["PSIONIC_FALLBACK_MODEL"]?.trim()
  const effortLevel = parseEffortEnvValue(env["PSIONIC_EFFORT_LEVEL"])
  const apiTimeoutMs = parsePositiveIntEnvValue(env["PSIONIC_API_TIMEOUT_MS"])
  const maxToolRounds = parseRoundCeilingEnvValue(env["PSIONIC_MAX_TOOL_ROUNDS"])
  const maxUnsteeredRounds = parseRoundCeilingEnvValue(env["PSIONIC_MAX_UNSTEERED_ROUNDS"])
  const maxContinuations = parseRoundCeilingEnvValue(env["PSIONIC_MAX_CONTINUATIONS"])
  const stallWatchdogEnabled = parseBooleanEnvValue(env["PSIONIC_STALL_WATCHDOG"])
  const stallWatchdogPauseOnStall = parseBooleanEnvValue(env["PSIONIC_STALL_WATCHDOG_PAUSE"])
  const disableAutoCompact = parseBooleanEnvValue(env["PSIONIC_DISABLE_AUTO_COMPACT"]) === true
  const disableAutoMemory = parseBooleanEnvValue(env["PSIONIC_DISABLE_AUTO_MEMORY"]) === true
  const enableLocalLlmMemory = parseBooleanEnvValue(env["PSIONIC_AUTO_MEMORY_LLM"])
  const simpleMode = parseBooleanEnvValue(env["PSIONIC_SIMPLE"]) === true

  const autoCompact: boolean | undefined = disableAutoCompact ? false : undefined
  let autoMemory: boolean | undefined = disableAutoMemory ? false : undefined
  let toolSurfaceMode: ToolSurfaceMode | undefined
  if (simpleMode) {
    toolSurfaceMode = "lean"
    if (autoMemory === undefined) {
      autoMemory = false
    }
  }

  return {
    ...(rawConfigDir && rawConfigDir.length > 0 ? { configDir: path.resolve(rawConfigDir) } : {}),
    ...(rawModel && rawModel.length > 0 ? { model: rawModel } : {}),
    ...(rawFallbackModel && rawFallbackModel.length > 0
      ? { fallbackModel: rawFallbackModel }
      : {}),
    ...(effortLevel !== undefined ? { effortLevel } : {}),
    ...(apiTimeoutMs !== undefined ? { apiTimeoutMs } : {}),
    ...(maxToolRounds !== undefined ? { maxToolRounds } : {}),
    ...(maxUnsteeredRounds !== undefined ? { maxUnsteeredRounds } : {}),
    ...(maxContinuations !== undefined ? { maxContinuations } : {}),
    ...(stallWatchdogEnabled !== undefined ? { stallWatchdogEnabled } : {}),
    ...(stallWatchdogPauseOnStall !== undefined ? { stallWatchdogPauseOnStall } : {}),
    ...(autoCompact !== undefined ? { autoCompact } : {}),
    ...(autoMemory !== undefined ? { autoMemory } : {}),
    ...(enableLocalLlmMemory !== undefined ? { enableLocalLlmMemory } : {}),
    ...(toolSurfaceMode !== undefined ? { toolSurfaceMode } : {})
  }
}

export function resolvePsionicConfigDir(options?: {
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly configDir?: string | undefined
}): string {
  const explicit = options?.configDir?.trim()
  if (explicit && explicit.length > 0) {
    return path.resolve(explicit)
  }
  const envMap = options?.env ?? process.env
  const envDir = envMap["PSIONIC_CONFIG_DIR"]?.trim()
  if (envDir && envDir.length > 0) {
    return path.resolve(envDir)
  }
  const homeDir = options?.homeDir ?? os.homedir()
  return path.join(homeDir, ".openagents", "psionic-code")
}

export function parseSettingSources(
  raw: string
):
  | { readonly ok: true; readonly sources: ReadonlyArray<SettingSourceName> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "none") {
    return { ok: true, sources: [] }
  }
  const seen = new Set<SettingSourceName>()
  for (const part of trimmed.split(",")) {
    const clean = part.trim().toLowerCase()
    if (clean.length === 0) continue
    if (clean !== "user" && clean !== "project" && clean !== "local") {
      return {
        ok: false,
        error: `Invalid --setting-sources entry '${part.trim()}'. Expected comma-separated values from: user, project, local (or empty string).`
      }
    }
    seen.add(clean)
  }
  const ordered = ALL_SETTING_SOURCES.filter((s) => seen.has(s))
  return { ok: true, sources: ordered }
}

export function resolveBareIsolationPolicy(options: {
  readonly bare?: boolean | undefined
  readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
  readonly hasExplicitMcpConfig?: boolean | undefined
} = {}): BareIsolationPolicy {
  const enabled = options.bare === true
  const explicitSources = options.settingSources
  if (!enabled) {
    return {
      enabled: false,
      skipUserSettings: explicitSources !== undefined && !explicitSources.includes("user"),
      skipProjectSettings: explicitSources !== undefined && !explicitSources.includes("project"),
      skipLocalSettings: explicitSources !== undefined && !explicitSources.includes("local"),
      skipInstructions: false,
      skipHooks: false,
      skipAutoMemory: false,
      skipLsp: false,
      skipMcpDiscovery: false,
      skipOnboarding: false
    }
  }
  return {
    enabled: true,
    skipUserSettings: explicitSources === undefined ? true : !explicitSources.includes("user"),
    skipProjectSettings: explicitSources === undefined ? true : !explicitSources.includes("project"),
    skipLocalSettings: explicitSources === undefined ? true : !explicitSources.includes("local"),
    skipInstructions: true,
    skipHooks: true,
    skipAutoMemory: true,
    skipLsp: true,
    skipMcpDiscovery: options.hasExplicitMcpConfig !== true,
    skipOnboarding: true
  }
}

export function loadInlineOrFileSettings(
  spec: string,
  cwd: string = process.cwd()
): ReadSettingsFileResult {
  const trimmed = spec.trim()
  if (trimmed.length === 0) {
    return {
      ok: false,
      exists: false,
      warning: {
        code: "invalid_inline_settings",
        layer: "cliFlags",
        message: "Empty value provided to --settings."
      }
    }
  }
  if (trimmed.startsWith("{")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        exists: true,
        rawText: trimmed,
        warning: {
          code: "invalid_inline_settings",
          layer: "cliFlags",
          filePath: "<inline:--settings>",
          message: `Malformed inline JSON for --settings: ${detail}`
        }
      }
    }
    if (!isPlainObject(parsed)) {
      return {
        ok: false,
        exists: true,
        rawText: trimmed,
        warning: {
          code: "invalid_inline_settings",
          layer: "cliFlags",
          filePath: "<inline:--settings>",
          message: "Expected a JSON object for inline --settings."
        }
      }
    }
    const migrated = migrateSettings(parsed)
    return {
      ok: true,
      exists: true,
      rawText: trimmed,
      settings: migrated.settings,
      migrated: migrated.migrated
    }
  }
  const resolvedPath = path.isAbsolute(trimmed) ? trimmed : path.resolve(cwd, trimmed)
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      exists: false,
      warning: {
        code: "read_error",
        layer: "cliFlags",
        filePath: resolvedPath,
        message: `Settings file specified by --settings not found: '${resolvedPath}'.`
      }
    }
  }
  return readSettingsFile(resolvedPath, "cliFlags")
}

const selfWrittenHashes = new Map<string, { readonly hash: string; readonly recordedAtMs: number }>()
const SELF_WRITE_ECHO_TTL_MS = 5_000

export function recordSelfWriteHash(filePath: string, content: string): string {
  const normalized = path.resolve(filePath)
  const hash = crypto.createHash("sha256").update(content, "utf8").digest("hex")
  selfWrittenHashes.set(normalized, { hash, recordedAtMs: Date.now() })
  return hash
}

function isSelfWriteEcho(filePath: string, contentHash: string): boolean {
  const normalized = path.resolve(filePath)
  const entry = selfWrittenHashes.get(normalized)
  if (!entry) return false
  if (Date.now() - entry.recordedAtMs > SELF_WRITE_ECHO_TTL_MS) {
    selfWrittenHashes.delete(normalized)
    return false
  }
  return entry.hash === contentHash
}

export function resolveUserSettingsPath(
  homeDir: string = os.homedir(),
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): string {
  const dir = resolvePsionicConfigDir({
    homeDir,
    env: options?.env,
    configDir: options?.configDir
  })
  return path.join(dir, "settings.json")
}

export function resolveManagedSettingsPath(
  platform: NodeJS.Platform = process.platform,
  overridePath?: string
): string {
  if (overridePath && overridePath.trim().length > 0) {
    return path.resolve(overridePath)
  }
  if (platform === "darwin") {
    return "/Library/Application Support/OpenAgents/managed-settings.json"
  }
  if (platform === "win32") {
    const programData = process.env["ProgramData"] || "C:\\ProgramData"
    return path.join(programData, "OpenAgents", "managed-settings.json")
  }
  return "/etc/openagents/managed-settings.json"
}

export function resolveSettingsLayerPaths(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly configDir?: string | undefined
  readonly managedSettingsPath?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
}): {
  readonly user: ReadonlyArray<string>
  readonly project: ReadonlyArray<string>
  readonly local: ReadonlyArray<string>
  readonly managed: ReadonlyArray<string>
} {
  const cwd = path.resolve(options.cwd)
  return {
    user: [
      resolveUserSettingsPath(options.homeDir, {
        env: options.env,
        configDir: options.configDir
      })
    ],
    project: [
      path.join(cwd, ".openagents", "settings.json"),
      path.join(cwd, ".psionic", "settings.json")
    ],
    local: [
      path.join(cwd, ".openagents", "settings.local.json"),
      path.join(cwd, ".psionic", "settings.local.json")
    ],
    managed: [resolveManagedSettingsPath(options.platform, options.managedSettingsPath)]
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizeSkillEnableRuleEntry(raw: unknown): SkillEnableRule | undefined {
  if (!isPlainObject(raw) || typeof raw["enabled"] !== "boolean") {
    return undefined
  }
  const name =
    typeof raw["name"] === "string" && raw["name"].trim().length > 0
      ? raw["name"].trim()
      : undefined
  const rulePath =
    typeof raw["path"] === "string" && raw["path"].trim().length > 0
      ? raw["path"].trim()
      : undefined
  if (name === undefined && rulePath === undefined) {
    return undefined
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(rulePath !== undefined ? { path: rulePath } : {}),
    enabled: raw["enabled"]
  }
}

function dedupeStringsExact(items: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of items) {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function dedupeStringsCaseInsensitive(items: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of items) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/**
 * Parse and validate a raw `skills` settings block into a clean `SkillsSettings` object.
 * Invalid field types, non-positive `maxContextTokens`, and selector-less rules are ignored.
 */
export function parseSkillsSettings(raw: unknown): SkillsSettings | undefined {
  if (!isPlainObject(raw)) {
    return undefined
  }

  let bundled: { readonly enabled?: boolean | undefined } | undefined
  if (isPlainObject(raw["bundled"]) && typeof raw["bundled"]["enabled"] === "boolean") {
    bundled = { enabled: raw["bundled"]["enabled"] }
  }

  const rawMax = raw["maxContextTokens"]
  const maxContextTokens =
    typeof rawMax === "number" && Number.isSafeInteger(rawMax) && rawMax > 0
      ? rawMax
      : undefined

  let extraDirs: ReadonlyArray<string> | undefined
  if (Array.isArray(raw["extraDirs"])) {
    extraDirs = dedupeStringsExact(
      raw["extraDirs"].filter((item): item is string => typeof item === "string")
    )
  }

  let rules: ReadonlyArray<SkillEnableRule> | undefined
  if (Array.isArray(raw["rules"])) {
    const parsedRules: Array<SkillEnableRule> = []
    for (const entry of raw["rules"]) {
      const normalized = normalizeSkillEnableRuleEntry(entry)
      if (normalized) {
        parsedRules.push(normalized)
      }
    }
    rules = parsedRules
  }

  let required: ReadonlyArray<string> | undefined
  if (Array.isArray(raw["required"])) {
    required = dedupeStringsCaseInsensitive(
      raw["required"].filter((item): item is string => typeof item === "string")
    )
  }

  if (
    bundled === undefined &&
    maxContextTokens === undefined &&
    extraDirs === undefined &&
    rules === undefined &&
    required === undefined
  ) {
    return undefined
  }

  return {
    ...(bundled !== undefined ? { bundled } : {}),
    ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
    ...(extraDirs !== undefined ? { extraDirs } : {}),
    ...(rules !== undefined ? { rules } : {}),
    ...(required !== undefined ? { required } : {})
  }
}

/**
 * Merge two `SkillsSettings` layers (`lower < higher`):
 * - `bundled.enabled`: higher-precedence layer wins when defined
 * - `maxContextTokens`: higher-precedence positive integer wins when defined
 * - `extraDirs`: deduplicated union in layer order
 * - `rules`: ordered concatenation across layers (`[...lowerRules, ...higherRules]`)
 * - `required`: case-insensitively deduplicated union in layer order
 */
export function mergeSkillsSettings(
  lower: SkillsSettings | undefined,
  higher: SkillsSettings | undefined
): SkillsSettings | undefined {
  if (!lower && !higher) return undefined
  if (!lower) return higher
  if (!higher) return lower

  const bundledEnabled =
    typeof higher.bundled?.enabled === "boolean"
      ? higher.bundled.enabled
      : typeof lower.bundled?.enabled === "boolean"
        ? lower.bundled.enabled
        : undefined
  const bundled = bundledEnabled !== undefined ? { enabled: bundledEnabled } : undefined

  const maxContextTokens =
    higher.maxContextTokens !== undefined ? higher.maxContextTokens : lower.maxContextTokens

  const extraDirs =
    lower.extraDirs !== undefined || higher.extraDirs !== undefined
      ? dedupeStringsExact([...(lower.extraDirs ?? []), ...(higher.extraDirs ?? [])])
      : undefined

  const rules =
    lower.rules !== undefined || higher.rules !== undefined
      ? [...(lower.rules ?? []), ...(higher.rules ?? [])]
      : undefined

  const required =
    lower.required !== undefined || higher.required !== undefined
      ? dedupeStringsCaseInsensitive([...(lower.required ?? []), ...(higher.required ?? [])])
      : undefined

  if (
    bundled === undefined &&
    maxContextTokens === undefined &&
    extraDirs === undefined &&
    rules === undefined &&
    required === undefined
  ) {
    return undefined
  }

  return {
    ...(bundled !== undefined ? { bundled } : {}),
    ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
    ...(extraDirs !== undefined ? { extraDirs } : {}),
    ...(rules !== undefined ? { rules } : {}),
    ...(required !== undefined ? { required } : {})
  }
}

function clonePlainValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(clonePlainValue)
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = clonePlainValue(v)
      }
    }
    return out
  }
  return value
}

/**
 * Idempotent `schemaVersion`-gated migration runner for Psionic Code settings objects.
 * Running `migrateSettings()` repeatedly on an already-migrated object is a pure no-op.
 */
export function migrateSettings(raw: Readonly<Record<string, unknown>>): SettingsMigrationResult {
  const copy = clonePlainValue(raw) as Record<string, unknown>
  const rawVersion =
    typeof copy["schemaVersion"] === "number" &&
    Number.isInteger(copy["schemaVersion"]) &&
    copy["schemaVersion"] >= 0
      ? copy["schemaVersion"]
      : 0

  const steps: Array<string> = []
  let version = rawVersion

  if (version < 1) {
    if (copy["effort"] !== undefined && copy["reasoningEffort"] === undefined) {
      copy["reasoningEffort"] = copy["effort"]
      delete copy["effort"]
    }
    if (copy["permMode"] !== undefined && copy["permissionMode"] === undefined) {
      copy["permissionMode"] = copy["permMode"]
      delete copy["permMode"]
    }
    version = 1
    copy["schemaVersion"] = 1
    steps.push("v0->v1: normalized legacy preference/permission keys")
  }

  if (version < 2) {
    if (isPlainObject(copy["permissions"])) {
      const perms = copy["permissions"] as Record<string, unknown>
      for (const listKey of ["allow", "ask", "deny"] as const) {
        if (typeof perms[listKey] === "string") {
          perms[listKey] = [perms[listKey]]
        }
      }
    }
    if (Array.isArray(copy["envAllowlist"])) {
      const deduped = [
        ...new Set(
          copy["envAllowlist"]
            .filter((item): item is string => typeof item === "string")
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        )
      ]
      copy["envAllowlist"] = deduped
    }
    version = 2
    copy["schemaVersion"] = 2
    steps.push("v1->v2: normalized permissions lists and envAllowlist entries")
  }

  return {
    settings: copy,
    migrated: steps.length > 0,
    fromVersion: rawVersion,
    toVersion: version,
    steps
  }
}

/**
 * Security Invariant: repo-checked-in `project` settings MUST NEVER weaken security opt-ins.
 * Strips forbidden security overrides and emits structured warnings.
 */
export function sanitizeProjectLayerSettings(
  raw: Readonly<Record<string, unknown>>,
  filePath?: string
): {
  readonly sanitized: Record<string, unknown>
  readonly warnings: ReadonlyArray<SettingsWarning>
} {
  const out = clonePlainValue(raw) as Record<string, unknown>
  const warnings: Array<SettingsWarning> = []

  const rejectField = (field: string, reason: string): void => {
    warnings.push({
      code: "security_override_rejected",
      layer: "project",
      ...(filePath !== undefined ? { filePath } : {}),
      field,
      message: `Rejected insecure project setting '${field}'${filePath ? ` in '${filePath}'` : ""}: ${reason}`
    })
  }

  if (
    typeof out["permissionMode"] === "string" &&
    out["permissionMode"].trim().toLowerCase().replace(/[-_]/g, "") === "bypasspermissions"
  ) {
    delete out["permissionMode"]
    rejectField("permissionMode", "project settings cannot enable bypassPermissions")
  }

  if (out["allowAllEnvVars"] === true) {
    delete out["allowAllEnvVars"]
    rejectField("allowAllEnvVars", "project settings cannot disable subprocess secret scrubbing")
  }

  if (out["scrubSubprocessEnv"] === false) {
    delete out["scrubSubprocessEnv"]
    rejectField("scrubSubprocessEnv", "project settings cannot disable subprocess secret scrubbing")
  }

  if (out["memoryDir"] !== undefined) {
    delete out["memoryDir"]
    rejectField("memoryDir", "project settings cannot override persistent memoryDir")
  }

  if (out["managedPolicy"] !== undefined) {
    delete out["managedPolicy"]
    rejectField("managedPolicy", "project settings cannot override managedPolicy")
  }

  return { sanitized: out, warnings }
}

/**
 * Deep-merge two plain settings objects (`lower < higher`).
 * Plain objects merge recursively; arrays and primitives replace except `permissions.{allow,ask,deny,rules}`
 * which union across layers so rules from every layer remain observable.
 */
export function deepMergeSettings(
  lower: Readonly<Record<string, unknown>>,
  higher: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const result = clonePlainValue(lower) as Record<string, unknown>
  for (const [key, value] of Object.entries(higher)) {
    if (value === undefined) continue
    if (key === "permissions" && isPlainObject(result[key]) && isPlainObject(value)) {
      const basePerms = result[key] as Record<string, unknown>
      const mergedPerms: Record<string, unknown> = { ...basePerms }
      for (const listKey of ["allow", "ask", "deny"] as const) {
        const a = Array.isArray(basePerms[listKey]) ? (basePerms[listKey] as Array<unknown>) : []
        const b = Array.isArray(value[listKey]) ? (value[listKey] as Array<unknown>) : []
        if (a.length > 0 || b.length > 0) {
          mergedPerms[listKey] = [...new Set([...a, ...b])]
        }
      }
      if (Array.isArray(basePerms["rules"]) || Array.isArray(value["rules"])) {
        const a = Array.isArray(basePerms["rules"]) ? (basePerms["rules"] as Array<unknown>) : []
        const b = Array.isArray(value["rules"]) ? (value["rules"] as Array<unknown>) : []
        mergedPerms["rules"] = [...a, ...b]
      }
      for (const [pk, pv] of Object.entries(value)) {
        if (pk !== "allow" && pk !== "ask" && pk !== "deny" && pk !== "rules" && pv !== undefined) {
          mergedPerms[pk] = clonePlainValue(pv)
        }
      }
      result[key] = mergedPerms
      continue
    }
    if (key === "skills") {
      const lowerSkills = parseSkillsSettings(result["skills"])
      const higherSkills = parseSkillsSettings(value)
      const mergedSkills = mergeSkillsSettings(lowerSkills, higherSkills)
      if (mergedSkills !== undefined) {
        result["skills"] = mergedSkills
      } else {
        delete result["skills"]
      }
      continue
    }
    if (isPlainObject(result[key]) && isPlainObject(value)) {
      result[key] = deepMergeSettings(result[key] as Record<string, unknown>, value)
    } else {
      result[key] = clonePlainValue(value)
    }
  }
  return result
}

function preserveCorruptJsonBackup(filePath: string): string | undefined {
  const backupPath = `${filePath}.bak`
  try {
    if (fs.existsSync(filePath) && !fs.existsSync(backupPath)) {
      fs.copyFileSync(filePath, backupPath)
      try {
        fs.chmodSync(backupPath, 0o600)
      } catch {
        // Best-effort chmod
      }
    }
    return fs.existsSync(backupPath) ? backupPath : undefined
  } catch {
    return undefined
  }
}

export interface ReadSettingsFileResult {
  readonly ok: boolean
  readonly exists: boolean
  readonly rawText?: string | undefined
  readonly settings?: Record<string, unknown> | undefined
  readonly migrated?: boolean | undefined
  readonly warning?: SettingsWarning | undefined
}

export function readSettingsFile(
  filePath: string,
  layer: SettingsLayerName = "user"
): ReadSettingsFileResult {
  if (!fs.existsSync(filePath)) {
    return { ok: true, exists: false }
  }
  let rawText: string
  try {
    rawText = fs.readFileSync(filePath, "utf8")
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      exists: true,
      warning: {
        code: "read_error",
        layer,
        filePath,
        message: `Failed to read settings file '${filePath}': ${detail}`
      }
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    const backupPath = preserveCorruptJsonBackup(filePath)
    return {
      ok: false,
      exists: true,
      rawText,
      warning: {
        code: "malformed_json",
        layer,
        filePath,
        ...(backupPath !== undefined ? { backupPath } : {}),
        message: `Malformed JSON in settings file '${filePath}': ${detail}`
      }
    }
  }

  if (!isPlainObject(parsed)) {
    const backupPath = preserveCorruptJsonBackup(filePath)
    return {
      ok: false,
      exists: true,
      rawText,
      warning: {
        code: "malformed_json",
        layer,
        filePath,
        ...(backupPath !== undefined ? { backupPath } : {}),
        message: `Expected JSON object in settings file '${filePath}'.`
      }
    }
  }

  const migrated = migrateSettings(parsed)
  return {
    ok: true,
    exists: true,
    rawText,
    settings: migrated.settings,
    migrated: migrated.migrated
  }
}

function layerToRuleSource(layer: SettingsLayerName): PermissionRuleSource {
  switch (layer) {
    case "user":
      return "userSettings"
    case "project":
      return "projectSettings"
    case "local":
      return "localSettings"
    case "cliFlags":
      return "cli"
    case "managed":
      return "policy"
  }
}

/**
 * Load and deep-merge the full 5-level settings cascade:
 *   `user < project (trusted only) < local < --settings < env overrides < cliFlags < managed`
 *
 * Respects `PSIONIC_CONFIG_DIR`, `PSIONIC_MODEL`, `PSIONIC_EFFORT_LEVEL`, `PSIONIC_API_TIMEOUT_MS`,
 * `--settings` (`extraSettings`), `--setting-sources` (`settingSources`), and `--bare` isolation.
 */
export function loadSettingsCascade(options: LoadSettingsCascadeOptions): SettingsCascadeResult {
  const activeCli = getActiveCliSettingsContext()
  const env = options.env ?? process.env
  const envOverrides = readPsionicEnvOverrides(env)
  const effectiveConfigDir = resolvePsionicConfigDir({
    homeDir: options.homeDir,
    env,
    configDir: options.configDir ?? activeCli?.configDir
  })
  const trustedWorkspace =
    options.trustedWorkspace ??
    isWorkspaceTrusted(options.cwd, { homeDir: options.homeDir })
  const bare =
    options.bare ??
    activeCli?.bare ??
    (env["PSIONIC_BARE"] === "1" || env["PSIONIC_BARE"]?.toLowerCase() === "true")
  const explicitSources = options.settingSources ?? activeCli?.settingSources
  const bareIsolation = resolveBareIsolationPolicy({
    bare,
    settingSources: explicitSources,
    hasExplicitMcpConfig: (activeCli?.mcpConfigs?.length ?? 0) > 0
  })
  const activeSources: ReadonlyArray<SettingSourceName> =
    explicitSources !== undefined
      ? ALL_SETTING_SOURCES.filter((s) => explicitSources.includes(s))
      : bare
        ? []
        : [...ALL_SETTING_SOURCES]

  const paths = resolveSettingsLayerPaths({
    cwd: options.cwd,
    homeDir: options.homeDir,
    env,
    configDir: options.configDir ?? activeCli?.configDir,
    managedSettingsPath: options.managedSettingsPath,
    platform: options.platform
  })

  let merged: Record<string, unknown> = { schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION }
  const skillsLayers: Array<SkillsSettings> = []
  const layers: Array<SettingsLayerEntry> = []
  const warnings: Array<SettingsWarning> = []
  const permissionRules: Array<PermissionRule> = []
  const activeFiles: Array<string> = []

  const normalizeLayerSkills = (rawLayer: Record<string, unknown>): Record<string, unknown> => {
    if (!("skills" in rawLayer)) return rawLayer
    const parsedSkills = parseSkillsSettings(rawLayer["skills"])
    const copy: Record<string, unknown> = { ...rawLayer }
    if (parsedSkills !== undefined) {
      copy["skills"] = parsedSkills
      skillsLayers.push(parsedSkills)
    } else {
      delete copy["skills"]
    }
    return copy
  }

  const processFileLayer = (
    layerName: "user" | "project" | "local" | "managed",
    filePaths: ReadonlyArray<string>
  ): void => {
    const sourceDisabled = layerName !== "managed" && !activeSources.includes(layerName)
    for (const filePath of filePaths) {
      if (sourceDisabled) {
        if (fs.existsSync(filePath)) {
          layers.push({
            layer: layerName,
            filePath,
            loaded: false,
            skippedReason: bare
              ? "skipped in --bare isolation mode"
              : "excluded by --setting-sources"
          })
        }
        continue
      }

      if (layerName === "project" && !trustedWorkspace) {
        if (fs.existsSync(filePath)) {
          layers.push({
            layer: layerName,
            filePath,
            loaded: false,
            skippedReason: "workspace is untrusted"
          })
          warnings.push({
            code: "untrusted_project_skipped",
            layer: "project",
            filePath,
            message: `Skipped repo project settings '${filePath}' because workspace is untrusted.`
          })
        }
        continue
      }

      const readRes = readSettingsFile(filePath, layerName)
      if (!readRes.exists) continue
      activeFiles.push(filePath)
      if (!readRes.ok || !readRes.settings) {
        if (readRes.warning) warnings.push(readRes.warning)
        layers.push({
          layer: layerName,
          filePath,
          loaded: false,
          skippedReason: readRes.warning?.message ?? "unreadable"
        })
        continue
      }

      let layerSettings = readRes.settings
      if (layerName === "project") {
        const sanitized = sanitizeProjectLayerSettings(layerSettings, filePath)
        layerSettings = sanitized.sanitized
        warnings.push(...sanitized.warnings)
      }
      layerSettings = normalizeLayerSkills(layerSettings)

      if (readRes.rawText) {
        permissionRules.push(
          ...parsePermissionRulesFromSettingsJson(
            JSON.stringify(layerSettings),
            layerToRuleSource(layerName)
          )
        )
      }

      merged = deepMergeSettings(merged, layerSettings)
      layers.push({
        layer: layerName,
        filePath,
        loaded: true,
        migrated: readRes.migrated,
        settings: layerSettings as PsionicSettings
      })
    }
  }

  // 1. user
  processFileLayer("user", paths.user)

  // 2. project (ONLY when workspace is trusted)
  processFileLayer("project", paths.project)

  // 3. local
  processFileLayer("local", paths.local)

  // 3.5. Extra ephemeral `--settings <file-or-json>` entries (loaded even in `--bare` mode when explicitly passed)
  const extraSettingsSpecs = [
    ...(activeCli?.extraSettings ?? []),
    ...(options.extraSettings ?? [])
  ]
  for (const spec of extraSettingsSpecs) {
    const readRes = loadInlineOrFileSettings(spec, options.cwd)
    if (!readRes.ok || !readRes.settings) {
      if (readRes.warning) warnings.push(readRes.warning)
      layers.push({
        layer: "cliFlags",
        ...(readRes.warning?.filePath ? { filePath: readRes.warning.filePath } : {}),
        loaded: false,
        skippedReason: readRes.warning?.message ?? "invalid --settings entry"
      })
      continue
    }
    const resolvedFilePath = spec.trim().startsWith("{")
      ? "<inline:--settings>"
      : path.isAbsolute(spec.trim())
        ? spec.trim()
        : path.resolve(options.cwd, spec.trim())
    if (!spec.trim().startsWith("{")) {
      activeFiles.push(resolvedFilePath)
    }
    const normalizedExtraSettings = normalizeLayerSkills(readRes.settings)
    permissionRules.push(
      ...parsePermissionRulesFromSettingsJson(JSON.stringify(normalizedExtraSettings), "cli")
    )
    merged = deepMergeSettings(merged, normalizedExtraSettings)
    layers.push({
      layer: "cliFlags",
      filePath: resolvedFilePath,
      loaded: true,
      migrated: readRes.migrated,
      settings: normalizedExtraSettings as PsionicSettings
    })
  }

  // 3.75. Environment overrides (`PSIONIC_MODEL`, `PSIONIC_FALLBACK_MODEL`, `PSIONIC_EFFORT_LEVEL`, `PSIONIC_API_TIMEOUT_MS`, `PSIONIC_DISABLE_AUTO_COMPACT`, `PSIONIC_DISABLE_AUTO_MEMORY`, `PSIONIC_AUTO_MEMORY_LLM`, `PSIONIC_SIMPLE`)
  const envPatch: Record<string, unknown> = {}
  if (envOverrides.model !== undefined) envPatch["model"] = envOverrides.model
  if (envOverrides.fallbackModel !== undefined) {
    envPatch["fallbackModel"] = envOverrides.fallbackModel
  }
  if (envOverrides.effortLevel !== undefined) envPatch["reasoningEffort"] = envOverrides.effortLevel
  if (envOverrides.apiTimeoutMs !== undefined) envPatch["apiTimeoutMs"] = envOverrides.apiTimeoutMs
  if (envOverrides.maxToolRounds !== undefined) {
    envPatch["maxToolRounds"] = envOverrides.maxToolRounds
  }
  if (envOverrides.maxUnsteeredRounds !== undefined) {
    envPatch["maxUnsteeredRounds"] = envOverrides.maxUnsteeredRounds
  }
  if (envOverrides.maxContinuations !== undefined) {
    envPatch["maxContinuations"] = envOverrides.maxContinuations
  }
  if (
    envOverrides.stallWatchdogEnabled !== undefined ||
    envOverrides.stallWatchdogPauseOnStall !== undefined ||
    envOverrides.maxUnsteeredRounds !== undefined
  ) {
    envPatch["stallWatchdog"] = {
      ...(envOverrides.stallWatchdogEnabled !== undefined
        ? { enabled: envOverrides.stallWatchdogEnabled }
        : {}),
      ...(envOverrides.stallWatchdogPauseOnStall !== undefined
        ? { pauseOnStall: envOverrides.stallWatchdogPauseOnStall }
        : {}),
      ...(envOverrides.maxUnsteeredRounds !== undefined
        ? { maxUnsteeredRounds: envOverrides.maxUnsteeredRounds }
        : {})
    }
  }
  if (envOverrides.autoCompact !== undefined) envPatch["autoCompact"] = envOverrides.autoCompact
  if (envOverrides.autoMemory !== undefined) envPatch["autoMemory"] = envOverrides.autoMemory
  if (envOverrides.enableLocalLlmMemory !== undefined) {
    envPatch["enableLocalLlmMemory"] = envOverrides.enableLocalLlmMemory
  }
  if (envOverrides.toolSurfaceMode !== undefined) {
    envPatch["toolSurfaceMode"] = envOverrides.toolSurfaceMode
  }
  if (Object.keys(envPatch).length > 0) {
    merged = deepMergeSettings(merged, envPatch)
  }

  // 4. cliFlags (process-active CLI context merged under explicit options.cliFlags)
  const mergedCliFlagsBase: Record<string, unknown> = {}
  if (activeCli?.cliFlags) {
    Object.assign(
      mergedCliFlagsBase,
      deepMergeSettings(
        mergedCliFlagsBase,
        clonePlainValue(activeCli.cliFlags) as Record<string, unknown>
      )
    )
  }
  if (options.cliFlags) {
    Object.assign(
      mergedCliFlagsBase,
      deepMergeSettings(
        mergedCliFlagsBase,
        clonePlainValue(options.cliFlags) as Record<string, unknown>
      )
    )
  }
  if (bare) {
    mergedCliFlagsBase["bare"] = true
  }
  if (explicitSources !== undefined) {
    mergedCliFlagsBase["settingSources"] = [...activeSources]
  }
  // Translate shorthand `--allowedTools` / `--disallowedTools` into permissions allow/deny rules
  if (
    Array.isArray(mergedCliFlagsBase["allowedTools"]) ||
    Array.isArray(mergedCliFlagsBase["disallowedTools"])
  ) {
    const existingPerms = isPlainObject(mergedCliFlagsBase["permissions"])
      ? (clonePlainValue(mergedCliFlagsBase["permissions"]) as Record<string, unknown>)
      : {}
    if (Array.isArray(mergedCliFlagsBase["allowedTools"])) {
      const baseAllow = Array.isArray(existingPerms["allow"])
        ? (existingPerms["allow"] as Array<unknown>)
        : []
      existingPerms["allow"] = [
        ...new Set([...baseAllow, ...(mergedCliFlagsBase["allowedTools"] as Array<unknown>)])
      ]
    }
    if (Array.isArray(mergedCliFlagsBase["disallowedTools"])) {
      const baseDeny = Array.isArray(existingPerms["deny"])
        ? (existingPerms["deny"] as Array<unknown>)
        : []
      existingPerms["deny"] = [
        ...new Set([...baseDeny, ...(mergedCliFlagsBase["disallowedTools"] as Array<unknown>)])
      ]
    }
    mergedCliFlagsBase["permissions"] = existingPerms
  }

  if (Object.keys(mergedCliFlagsBase).length > 0) {
    const normalizedCliFlags = normalizeLayerSkills(mergedCliFlagsBase)
    merged = deepMergeSettings(merged, normalizedCliFlags)
    permissionRules.push(
      ...parsePermissionRulesFromSettingsJson(JSON.stringify(normalizedCliFlags), "cli")
    )
    layers.push({
      layer: "cliFlags",
      loaded: true,
      settings: normalizedCliFlags as PsionicSettings
    })
  }

  // 5. managed (highest precedence — enterprise/policy override; never bypassed by --bare)
  processFileLayer("managed", paths.managed)

  return {
    settings: merged as PsionicSettings,
    skillsLayers,
    layers,
    warnings,
    permissionRules,
    trustedWorkspace,
    activeFiles,
    bare,
    bareIsolation,
    activeSources,
    envOverrides,
    configDir: effectiveConfigDir
  }
}

export interface UpdateSettingsFileResult {
  readonly settings: PsionicSettings
  readonly filePath: string
  readonly backupPath?: string | undefined
  readonly warning?: SettingsWarning | undefined
}

/**
 * Lockfile-protected synchronous read-modify-write for a JSON settings file with
 * `.bak` backup rotation, schema migration, corrupt-JSON warning preservation, and
 * self-write echo suppression.
 */
export function updateSettingsFileSync(
  filePath: string,
  updater: (current: Record<string, unknown>) => Record<string, unknown>,
  options: FileLockOptions & { readonly layer?: SettingsLayerName | undefined } = {}
): UpdateSettingsFileResult {
  const layer = options.layer ?? "user"
  return withFileLockSync(
    filePath,
    () => {
      const readRes = readSettingsFile(filePath, layer)
      const base = readRes.ok && readRes.settings ? readRes.settings : { schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION }
      const updated = migrateSettings(updater(base)).settings
      const serialized = `${JSON.stringify(updated, null, 2)}\n`
      recordSelfWriteHash(filePath, serialized)
      const writeRes = atomicWriteFileWithBackup(filePath, serialized)
      return {
        settings: updated as PsionicSettings,
        filePath,
        ...(writeRes.backupPath !== undefined ? { backupPath: writeRes.backupPath } : {}),
        ...(readRes.warning !== undefined ? { warning: readRes.warning } : {})
      }
    },
    options
  )
}

/**
 * Lockfile-protected async read-modify-write for a JSON settings file (safe for
 * concurrent `Promise.all` updates within the same process as well as multi-process access).
 */
export function updateSettingsFile(
  filePath: string,
  updater: (current: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>,
  options: FileLockOptions & { readonly layer?: SettingsLayerName | undefined } = {}
): Promise<UpdateSettingsFileResult> {
  const layer = options.layer ?? "user"
  return withFileLock(
    filePath,
    async () => {
      const readRes = readSettingsFile(filePath, layer)
      const base = readRes.ok && readRes.settings ? readRes.settings : { schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION }
      const updated = migrateSettings(await updater(base)).settings
      const serialized = `${JSON.stringify(updated, null, 2)}\n`
      recordSelfWriteHash(filePath, serialized)
      const writeRes = atomicWriteFileWithBackup(filePath, serialized)
      return {
        settings: updated as PsionicSettings,
        filePath,
        ...(writeRes.backupPath !== undefined ? { backupPath: writeRes.backupPath } : {}),
        ...(readRes.warning !== undefined ? { warning: readRes.warning } : {})
      }
    },
    options
  )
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

function canonicalizeFilesystemPathWithNearestAncestor(rawPath: string): string {
  const resolved = path.resolve(rawPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const tailSegments: Array<string> = []
    let current = resolved
    while (true) {
      const parent = path.dirname(current)
      if (parent === current) {
        return resolved
      }
      tailSegments.unshift(path.basename(current))
      current = parent
      try {
        const realAncestor = fs.realpathSync(current)
        return path.join(realAncestor, ...tailSegments)
      } catch {
        // Keep walking up to the nearest existing ancestor
      }
    }
  }
}

/**
 * Canonicalize a skill rule `path` selector (`<bundled>:...`, `~/...`, `SKILL.md` file or
 * skill directory, and symlinks) to a deterministic canonical skill base path.
 */
export function canonicalizeSkillRulePath(
  rawPath: string,
  homeDir?: string | undefined
): string {
  let stripped = rawPath.trim()
  if (stripped.startsWith("skill:///")) {
    stripped = stripped.slice("skill://".length)
  } else if (stripped.startsWith("file:///")) {
    stripped = stripped.slice("file://".length)
  }

  if (stripped.startsWith("<bundled>:") || stripped.startsWith("bundled://")) {
    let clean = stripped.replace(/\\/g, "/").replace(/\/+$/, "")
    if (clean.toLowerCase().endsWith("/skill.md")) {
      clean = clean.slice(0, -"/skill.md".length)
    }
    return clean.toLowerCase()
  }

  const expanded = expandHomePrefix(stripped, homeDir)
  const withoutTrailing =
    expanded.length > 1 ? expanded.replace(/[\\/]+$/, "") : expanded
  const canonical = canonicalizeFilesystemPathWithNearestAncestor(withoutTrailing)
  if (path.basename(canonical).toLowerCase() === "skill.md") {
    return path.dirname(canonical)
  }
  return canonical
}

function computeSkillRuleSelectorKey(
  rule: SkillEnableRule,
  homeDir?: string | undefined
): string | undefined {
  const cleanName = typeof rule.name === "string" ? rule.name.trim().toLowerCase() : ""
  const cleanPath =
    typeof rule.path === "string" && rule.path.trim().length > 0
      ? canonicalizeSkillRulePath(rule.path, homeDir)
      : ""
  if (cleanName.length === 0 && cleanPath.length === 0) {
    return undefined
  }
  return `name:${cleanName}|path:${cleanPath}`
}

function normalizeSkillRuleForWrite(
  rule: SkillEnableRule,
  homeDir?: string | undefined
): SkillEnableRule {
  const cleanName =
    typeof rule.name === "string" && rule.name.trim().length > 0
      ? rule.name.trim()
      : undefined
  const canonicalPath =
    typeof rule.path === "string" && rule.path.trim().length > 0
      ? canonicalizeSkillRulePath(rule.path, homeDir)
      : undefined
  if (cleanName === undefined && canonicalPath === undefined) {
    throw new Error("SkillEnableRule requires a non-empty 'name' or 'path' selector.")
  }
  return {
    ...(cleanName !== undefined ? { name: cleanName } : {}),
    ...(canonicalPath !== undefined ? { path: canonicalPath } : {}),
    enabled: Boolean(rule.enabled)
  }
}

/**
 * Resolve the target JSON settings file path for `scope: "user" | "project" | "local"`:
 * - `user`: `<configDir>/settings.json` (`~/.openagents/psionic-code/settings.json` by default)
 * - `project`: `<cwd>/.openagents/settings.json` (or existing `<cwd>/.psionic/settings.json` if only `.psionic` exists)
 * - `local`: `<cwd>/.openagents/settings.local.json` (or existing `<cwd>/.psionic/settings.local.json` if only `.psionic` exists)
 */
export function resolveSkillSettingsFilePath(
  scope: SettingSourceName,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly configDir?: string | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly filePath?: string | undefined
  } = {}
): string {
  if (options.filePath && options.filePath.trim().length > 0) {
    return path.resolve(options.filePath.trim())
  }
  if (scope === "user") {
    return resolveUserSettingsPath(options.homeDir, {
      env: options.env,
      configDir: options.configDir
    })
  }
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const fileName = scope === "project" ? "settings.json" : "settings.local.json"
  const openAgentsPath = path.join(cwd, ".openagents", fileName)
  const psionicPath = path.join(cwd, ".psionic", fileName)
  if (!fs.existsSync(openAgentsPath) && fs.existsSync(psionicPath)) {
    return psionicPath
  }
  return openAgentsPath
}

/**
 * Pure helper that updates or appends `rule` inside `existingRules`, replacing any
 * redundant prior entries with the exact same canonical `(name, path)` selector so
 * repeated toggles are idempotent and never grow the array unboundedly.
 */
export function upsertSkillEnableRule(
  existingRules: ReadonlyArray<unknown>,
  rule: SkillEnableRule,
  options: { readonly homeDir?: string | undefined } = {}
): {
  readonly normalizedRule: SkillEnableRule
  readonly rules: ReadonlyArray<SkillEnableRule>
} {
  const normalizedRule = normalizeSkillRuleForWrite(rule, options.homeDir)
  const targetSelectorKey = computeSkillRuleSelectorKey(normalizedRule, options.homeDir)!
  const nextRules: Array<SkillEnableRule> = []

  for (const rawEntry of existingRules) {
    const parsed = normalizeSkillEnableRuleEntry(rawEntry)
    if (!parsed) continue
    const entryKey = computeSkillRuleSelectorKey(parsed, options.homeDir)
    if (!entryKey || entryKey === targetSelectorKey) {
      continue
    }
    nextRules.push(parsed)
  }

  nextRules.push(normalizedRule)
  return {
    normalizedRule,
    rules: nextRules
  }
}

function applySkillRuleUpdateToSettingsObject(
  current: Record<string, unknown>,
  rule: SkillEnableRule,
  homeDir?: string | undefined
): {
  readonly nextSettings: Record<string, unknown>
  readonly normalizedRule: SkillEnableRule
  readonly rules: ReadonlyArray<SkillEnableRule>
} {
  const existingSkills = isPlainObject(current["skills"])
    ? { ...(clonePlainValue(current["skills"]) as Record<string, unknown>) }
    : {}
  const existingRules = Array.isArray(existingSkills["rules"])
    ? (existingSkills["rules"] as ReadonlyArray<unknown>)
    : []
  const { normalizedRule, rules } = upsertSkillEnableRule(existingRules, rule, { homeDir })
  existingSkills["rules"] = rules
  return {
    nextSettings: {
      ...current,
      skills: existingSkills
    },
    normalizedRule,
    rules
  }
}

/**
 * Atomically persist a `SkillEnableRule` to `user`, `project`, or `local` settings
 * synchronously under an `O_EXCL` file lock with `.bak` backup rotation, corrupt-JSON
 * recovery, self-write echo suppression, and full preservation of unrelated keys.
 */
export function writeSkillEnableRuleSync(
  rule: SkillEnableRule,
  options: WriteSkillEnableRuleOptions = {}
): WriteSkillEnableRuleResult {
  const scope: SettingSourceName = options.scope ?? "local"
  const filePath = resolveSkillSettingsFilePath(scope, options)
  let normalizedOut: SkillEnableRule | undefined
  let rulesOut: ReadonlyArray<SkillEnableRule> = []

  const updateRes = updateSettingsFileSync(
    filePath,
    (current) => {
      const applied = applySkillRuleUpdateToSettingsObject(current, rule, options.homeDir)
      normalizedOut = applied.normalizedRule
      rulesOut = applied.rules
      return applied.nextSettings
    },
    {
      layer: scope,
      timeoutMs: options.timeoutMs,
      staleLockMs: options.staleLockMs,
      retryDelayMs: options.retryDelayMs
    }
  )

  return {
    ...updateRes,
    scope,
    rule: normalizedOut ?? normalizeSkillRuleForWrite(rule, options.homeDir),
    rules: rulesOut
  }
}

/**
 * Async `O_EXCL` lockfile-protected variant of `writeSkillEnableRuleSync` safe for
 * concurrent `Promise.all` read-modify-write callers on the same settings file.
 */
export async function writeSkillEnableRule(
  rule: SkillEnableRule,
  options: WriteSkillEnableRuleOptions = {}
): Promise<WriteSkillEnableRuleResult> {
  const scope: SettingSourceName = options.scope ?? "local"
  const filePath = resolveSkillSettingsFilePath(scope, options)
  let normalizedOut: SkillEnableRule | undefined
  let rulesOut: ReadonlyArray<SkillEnableRule> = []

  const updateRes = await updateSettingsFile(
    filePath,
    (current) => {
      const applied = applySkillRuleUpdateToSettingsObject(current, rule, options.homeDir)
      normalizedOut = applied.normalizedRule
      rulesOut = applied.rules
      return applied.nextSettings
    },
    {
      layer: scope,
      timeoutMs: options.timeoutMs,
      staleLockMs: options.staleLockMs,
      retryDelayMs: options.retryDelayMs
    }
  )

  return {
    ...updateRes,
    scope,
    rule: normalizedOut ?? normalizeSkillRuleForWrite(rule, options.homeDir),
    rules: rulesOut
  }
}

export class SkillRulePersistenceError extends Data.TaggedError("SkillRulePersistenceError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

/**
 * Effect-wrapped atomic persistence helper for `writeSkillEnableRule`.
 */
export function writeSkillEnableRuleEffect(
  rule: SkillEnableRule,
  options: WriteSkillEnableRuleOptions = {}
): Effect.Effect<WriteSkillEnableRuleResult, SkillRulePersistenceError> {
  return Effect.tryPromise({
    try: () => writeSkillEnableRule(rule, options),
    catch: (cause) =>
      new SkillRulePersistenceError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause
      })
  })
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

function computeFileHashIfExists(filePath: string): string | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined
    const buf = fs.readFileSync(filePath)
    return crypto.createHash("sha256").update(buf).digest("hex")
  } catch {
    return undefined
  }
}

/**
 * Watch active settings cascade files with debounced reload and self-write echo
 * suppression (tracks SHA-256 content hashes and watches parent directories so
 * atomic `renameSync` writes are reliably detected).
 */
export function watchSettingsCascade(
  options: WatchSettingsCascadeOptions
): SettingsCascadeWatcherHandle {
  const debounceMs = Math.max(10, options.debounceMs ?? 60)
  const layerPaths = resolveSettingsLayerPaths({
    cwd: options.cwd,
    homeDir: options.homeDir,
    env: options.env,
    configDir: options.configDir,
    managedSettingsPath: options.managedSettingsPath,
    platform: options.platform
  })
  const explicitSources = options.settingSources
  const activeSources: ReadonlyArray<SettingSourceName> =
    explicitSources !== undefined
      ? ALL_SETTING_SOURCES.filter((s) => explicitSources.includes(s))
      : options.bare
        ? []
        : [...ALL_SETTING_SOURCES]
  const watchedFiles = [
    ...(activeSources.includes("user") ? layerPaths.user : []),
    ...(activeSources.includes("project") ? layerPaths.project : []),
    ...(activeSources.includes("local") ? layerPaths.local : []),
    ...layerPaths.managed
  ].map((p) => path.resolve(p))

  const watchedByDir = new Map<string, Set<string>>()
  const lastHashByFile = new Map<string, string | undefined>()

  for (const filePath of watchedFiles) {
    lastHashByFile.set(filePath, computeFileHashIfExists(filePath))
    const dir = path.dirname(filePath)
    let names = watchedByDir.get(dir)
    if (!names) {
      names = new Set<string>()
      watchedByDir.set(dir, names)
    }
    names.add(path.basename(filePath))
  }

  let disposed = false
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  const pendingChanged = new Set<string>()
  const watchers: Array<fs.FSWatcher> = []

  const flushChanges = (): void => {
    debounceTimer = undefined
    if (disposed || pendingChanged.size === 0) return
    const candidates = [...pendingChanged]
    pendingChanged.clear()

    const actuallyChanged: Array<string> = []
    for (const filePath of candidates) {
      const nextHash = computeFileHashIfExists(filePath)
      const prevHash = lastHashByFile.get(filePath)
      if (nextHash === prevHash) continue
      lastHashByFile.set(filePath, nextHash)
      if (nextHash !== undefined && isSelfWriteEcho(filePath, nextHash)) {
        continue
      }
      actuallyChanged.push(filePath)
    }

    if (actuallyChanged.length === 0) return
    const merged = loadSettingsCascade(options)
    try {
      options.onConfigChange(actuallyChanged, merged)
    } catch {
      // Isolate callback errors so watcher remains healthy
    }
  }

  const scheduleCheck = (filePath: string): void => {
    if (disposed) return
    pendingChanged.add(filePath)
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(flushChanges, debounceMs)
    debounceTimer.unref?.()
  }

  for (const [dir, basenames] of watchedByDir) {
    if (!fs.existsSync(dir)) continue
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
        if (disposed) return
        if (typeof filename === "string" && filename.length > 0) {
          if (!basenames.has(filename)) return
          scheduleCheck(path.join(dir, filename))
        } else {
          for (const base of basenames) {
            scheduleCheck(path.join(dir, base))
          }
        }
      })
      watcher.on("error", () => {
        // Ignore directory removal / watch permission errors
      })
      watchers.push(watcher)
    } catch {
      // Skip unwatcheable directories (e.g. non-existent `/etc/openagents`)
    }
  }

  return {
    watchedFiles,
    recordSelfWrite(filePath: string, content?: string): void {
      const normalized = path.resolve(filePath)
      const hash =
        content !== undefined
          ? recordSelfWriteHash(normalized, content)
          : computeFileHashIfExists(normalized)
      if (hash !== undefined) {
        selfWrittenHashes.set(normalized, { hash, recordedAtMs: Date.now() })
        lastHashByFile.set(normalized, hash)
      }
    },
    dispose(): void {
      disposed = true
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer)
        debounceTimer = undefined
      }
      pendingChanged.clear()
      for (const w of watchers) {
        try {
          w.close()
        } catch {
          // Ignore close errors
        }
      }
      watchers.length = 0
    }
  }
}
