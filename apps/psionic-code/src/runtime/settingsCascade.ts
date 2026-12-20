/**
 * Layer 2 — Core 4-layer (+CLI flags) deep-merged settings cascade (`<= 800` LOC core,
 * canonical core config JSON Schema `<= 4,096` bytes, plugin settings isolated under
 * `plugins.<namespace>.<name>`).
 *
 * Precedence order (lowest to highest):
 *   user < project (trusted workspaces only) < local < cliFlags < managed
 */
import fs from "node:fs"
import path from "node:path"
import {
  resolveSkillEnabled,
  type SkillEnableRule,
  type SkillsSettings
} from "@openagentsinc/agent/skills/index.ts"
import { parsePermissionRulesFromSettingsJson, type PermissionRule } from "../chat/permissions.ts"
import type { PermissionRuleSource } from "../contracts/permission.ts"
import { isWorkspaceTrusted } from "./trust.ts"
import {
  SkillRulePersistenceError,
  canonicalizeSkillRulePath,
  loadInlineOrFileSettings,
  readSettingsFile,
  recordSelfWriteHash,
  resolveSkillSettingsFilePath,
  updateSettingsFile,
  updateSettingsFileSync,
  upsertSkillEnableRule,
  writePluginSettingsSync,
  writeSkillEnableRule,
  writeSkillEnableRuleEffect,
  writeSkillEnableRuleSync
} from "./settings/fileStore.ts"
import {
  clonePlainSettingsValue,
  deepMergeSettings,
  isPlainSettingsObject,
  mergeSkillsSettings,
  migrateSettings,
  parseSettingSources,
  parseSkillsSettings,
  readPsionicEnvOverrides,
  resolveBareIsolationPolicy,
  resolveManagedSettingsPath,
  resolvePsionicConfigDir,
  resolveSettingsLayerPaths,
  resolveUserSettingsPath,
  sanitizeProjectLayerSettings
} from "./settings/migrationsAndMerge.ts"
import {
  CANONICAL_CORE_USER_CONFIG_SCHEMA,
  MAX_CANONICAL_CORE_CONFIG_SCHEMA_BYTES,
  PLUGIN_CONFIG_SCHEMA_FILENAMES,
  USER_SETTINGS_JSON_SCHEMA,
  getCanonicalCoreConfigSchemaByteLength,
  loadPluginConfigSchemaFromDir,
  resolvePluginConfigFromSettings,
  serializeCanonicalCoreConfigSchema,
  setNamespacedPluginConfigInObject,
  splitPluginIdParts,
  validatePluginConfigValue
} from "./settings/schema.ts"
import {
  ALL_SETTING_SOURCES,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  type ActiveCliSettingsContext,
  type BareIsolationPolicy,
  type LoadSettingsCascadeOptions,
  type PluginConfigPropertySchema,
  type PluginConfigSchemaDefinition,
  type PluginConfigValidationResult,
  type PluginSettingsNamespaceMap,
  type PsionicEnvOverrides,
  type PsionicSettings,
  type ReadSettingsFileResult,
  type SettingSourceName,
  type SettingsCascadeResult,
  type SettingsCascadeWatcherHandle,
  type SettingsLayerEntry,
  type SettingsLayerName,
  type SettingsMigrationResult,
  type SettingsNetworkBlock,
  type SettingsPermissionsBlock,
  type SettingsStallWatchdogBlock,
  type SettingsWarning,
  type SettingsWarningCode,
  type UpdateSettingsFileResult,
  type WatchSettingsCascadeOptions,
  type WriteSkillEnableRuleOptions,
  type WriteSkillEnableRuleResult
} from "./settings/types.ts"
import { createSettingsCascadeWatcher } from "./settings/watcher.ts"

export {
  ALL_SETTING_SOURCES,
  CANONICAL_CORE_USER_CONFIG_SCHEMA,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  MAX_CANONICAL_CORE_CONFIG_SCHEMA_BYTES,
  PLUGIN_CONFIG_SCHEMA_FILENAMES,
  SkillRulePersistenceError,
  USER_SETTINGS_JSON_SCHEMA,
  canonicalizeSkillRulePath,
  deepMergeSettings,
  getCanonicalCoreConfigSchemaByteLength,
  loadInlineOrFileSettings,
  loadPluginConfigSchemaFromDir,
  mergeSkillsSettings,
  migrateSettings,
  parseSettingSources,
  parseSkillsSettings,
  readPsionicEnvOverrides,
  readSettingsFile,
  recordSelfWriteHash,
  resolveBareIsolationPolicy,
  resolveManagedSettingsPath,
  resolvePluginConfigFromSettings,
  resolvePsionicConfigDir,
  resolveSettingsLayerPaths,
  resolveSkillEnabled,
  resolveSkillSettingsFilePath,
  resolveUserSettingsPath,
  sanitizeProjectLayerSettings,
  serializeCanonicalCoreConfigSchema,
  setNamespacedPluginConfigInObject,
  splitPluginIdParts,
  updateSettingsFile,
  updateSettingsFileSync,
  upsertSkillEnableRule,
  validatePluginConfigValue,
  writePluginSettingsSync,
  writeSkillEnableRule,
  writeSkillEnableRuleEffect,
  writeSkillEnableRuleSync,
  type ActiveCliSettingsContext,
  type BareIsolationPolicy,
  type LoadSettingsCascadeOptions,
  type PluginConfigPropertySchema,
  type PluginConfigSchemaDefinition,
  type PluginConfigValidationResult,
  type PluginSettingsNamespaceMap,
  type PsionicEnvOverrides,
  type PsionicSettings,
  type ReadSettingsFileResult,
  type SettingSourceName,
  type SettingsCascadeResult,
  type SettingsCascadeWatcherHandle,
  type SettingsLayerEntry,
  type SettingsLayerName,
  type SettingsMigrationResult,
  type SettingsNetworkBlock,
  type SettingsPermissionsBlock,
  type SettingsStallWatchdogBlock,
  type SettingsWarning,
  type SettingsWarningCode,
  type SkillEnableRule,
  type SkillsSettings,
  type UpdateSettingsFileResult,
  type WatchSettingsCascadeOptions,
  type WriteSkillEnableRuleOptions,
  type WriteSkillEnableRuleResult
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
    options.trustedWorkspace ?? isWorkspaceTrusted(options.cwd, { homeDir: options.homeDir })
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

  processFileLayer("user", paths.user)
  processFileLayer("project", paths.project)
  processFileLayer("local", paths.local)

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

  const mergedCliFlagsBase: Record<string, unknown> = {}
  if (activeCli?.cliFlags) {
    Object.assign(
      mergedCliFlagsBase,
      deepMergeSettings(
        mergedCliFlagsBase,
        clonePlainSettingsValue(activeCli.cliFlags) as Record<string, unknown>
      )
    )
  }
  if (options.cliFlags) {
    Object.assign(
      mergedCliFlagsBase,
      deepMergeSettings(
        mergedCliFlagsBase,
        clonePlainSettingsValue(options.cliFlags) as Record<string, unknown>
      )
    )
  }
  if (bare) {
    mergedCliFlagsBase["bare"] = true
  }
  if (explicitSources !== undefined) {
    mergedCliFlagsBase["settingSources"] = [...activeSources]
  }
  if (
    Array.isArray(mergedCliFlagsBase["allowedTools"]) ||
    Array.isArray(mergedCliFlagsBase["disallowedTools"])
  ) {
    const existingPerms = isPlainSettingsObject(mergedCliFlagsBase["permissions"])
      ? (clonePlainSettingsValue(mergedCliFlagsBase["permissions"]) as Record<string, unknown>)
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

export function watchSettingsCascade(
  options: WatchSettingsCascadeOptions
): SettingsCascadeWatcherHandle {
  return createSettingsCascadeWatcher(options, loadSettingsCascade)
}
