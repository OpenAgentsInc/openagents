/**
 * Settings environment variable parsing (`PSIONIC_*`), `--bare` isolation policy,
 * and cross-platform settings layer path resolution.
 */
import os from "node:os"
import path from "node:path"
import type { ReasoningEffortProfile } from "../../chat/preferences.ts"
import type { ToolSurfaceMode } from "../../systemone/toolSurface.ts"
import {
  ALL_SETTING_SOURCES,
  type BareIsolationPolicy,
  type PsionicEnvOverrides,
  type SettingSourceName
} from "./types.ts"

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
  if (
    lower === "0" ||
    lower === "infinite" ||
    lower === "unlimited" ||
    lower === "inf" ||
    lower === "none"
  ) {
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
    ...(rawFallbackModel && rawFallbackModel.length > 0 ? { fallbackModel: rawFallbackModel } : {}),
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
  if (explicit && explicit.length > 0) return path.resolve(explicit)
  const envMap = options?.env ?? process.env
  const envDir = envMap["PSIONIC_CONFIG_DIR"]?.trim()
  if (envDir && envDir.length > 0) return path.resolve(envDir)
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
  return { ok: true, sources: ALL_SETTING_SOURCES.filter((s) => seen.has(s)) }
}

export function resolveBareIsolationPolicy(
  options: {
    readonly bare?: boolean | undefined
    readonly settingSources?: ReadonlyArray<SettingSourceName> | undefined
    readonly hasExplicitMcpConfig?: boolean | undefined
  } = {}
): BareIsolationPolicy {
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

export function resolveUserSettingsPath(
  homeDir: string = os.homedir(),
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly configDir?: string | undefined
  }
): string {
  return path.join(
    resolvePsionicConfigDir({ homeDir, env: options?.env, configDir: options?.configDir }),
    "settings.json"
  )
}

export function resolveManagedSettingsPath(
  platform: NodeJS.Platform = process.platform,
  overridePath?: string
): string {
  if (overridePath && overridePath.trim().length > 0) return path.resolve(overridePath)
  if (platform === "darwin") return "/Library/Application Support/OpenAgents/managed-settings.json"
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
