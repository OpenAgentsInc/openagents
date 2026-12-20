/**
 * Settings environment parsing, file-layer path resolution, skills block merging,
 * `schemaVersion` migrations (including legacy plugin key relocation to `plugins.<ns>.<name>`),
 * untrusted/project security sanitization, and deep layer merging.
 */
import type { SkillEnableRule, SkillsSettings } from "@openagentsinc/agent/skills/index.ts"
import {
  parseSettingSources,
  readPsionicEnvOverrides,
  resolveBareIsolationPolicy,
  resolveManagedSettingsPath,
  resolvePsionicConfigDir,
  resolveSettingsLayerPaths,
  resolveUserSettingsPath
} from "./envAndLayerPaths.ts"
import type { SettingsMigrationResult, SettingsWarning } from "./types.ts"

export {
  parseSettingSources,
  readPsionicEnvOverrides,
  resolveBareIsolationPolicy,
  resolveManagedSettingsPath,
  resolvePsionicConfigDir,
  resolveSettingsLayerPaths,
  resolveUserSettingsPath
}

export function isPlainSettingsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function clonePlainSettingsValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(clonePlainSettingsValue)
  }
  if (isPlainSettingsObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = clonePlainSettingsValue(v)
      }
    }
    return out
  }
  return value
}

export function normalizeSkillEnableRuleEntry(raw: unknown): SkillEnableRule | undefined {
  if (!isPlainSettingsObject(raw) || typeof raw["enabled"] !== "boolean") {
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

export function parseSkillsSettings(raw: unknown): SkillsSettings | undefined {
  if (!isPlainSettingsObject(raw)) {
    return undefined
  }

  let bundled: { readonly enabled?: boolean | undefined } | undefined
  if (
    isPlainSettingsObject(raw["bundled"]) &&
    typeof raw["bundled"]["enabled"] === "boolean"
  ) {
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

const LEGACY_ROOT_PLUGIN_KEYS: Readonly<Record<string, readonly [string, string]>> = {
  imageGen: ["psionic", "oa-image-gen"],
  notebooks: ["psionic", "oa-notebooks"],
  pdf: ["psionic", "oa-pdf"],
  scheduler: ["psionic", "oa-scheduler"],
  containers: ["psionic", "oa-containers"]
}

export function migrateSettings(raw: Readonly<Record<string, unknown>>): SettingsMigrationResult {
  const copy = clonePlainSettingsValue(raw) as Record<string, unknown>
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
    if (isPlainSettingsObject(copy["permissions"])) {
      const perms = copy["permissions"] as Record<string, unknown>
      for (const listKey of ["allow", "ask", "deny"] as const) {
        if (typeof perms[listKey] === "string") {
          perms[listKey] = [perms[listKey]]
        }
      }
    }
    if (Array.isArray(copy["envAllowlist"])) {
      copy["envAllowlist"] = [
        ...new Set(
          copy["envAllowlist"]
            .filter((item): item is string => typeof item === "string")
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        )
      ]
    }
    version = 2
    copy["schemaVersion"] = 2
    steps.push("v1->v2: normalized permissions lists and envAllowlist entries")
  }

  // Relocate legacy top-level plugin blocks (`imageGen`, `notebooks`, `pdf`, `scheduler`, `containers`)
  // into `plugins.<namespace>.<name>` so core settings stay strictly focused on core fields.
  let relocatedPluginKeys = false
  for (const [legacyKey, [ns, pluginName]] of Object.entries(LEGACY_ROOT_PLUGIN_KEYS)) {
    if (isPlainSettingsObject(copy[legacyKey])) {
      const pluginsObj = isPlainSettingsObject(copy["plugins"])
        ? { ...(copy["plugins"] as Record<string, unknown>) }
        : {}
      const nsObj = isPlainSettingsObject(pluginsObj[ns])
        ? { ...(pluginsObj[ns] as Record<string, unknown>) }
        : {}
      const existingCfg = isPlainSettingsObject(nsObj[pluginName])
        ? (nsObj[pluginName] as Record<string, unknown>)
        : {}
      nsObj[pluginName] = { ...(copy[legacyKey] as Record<string, unknown>), ...existingCfg }
      pluginsObj[ns] = nsObj
      copy["plugins"] = pluginsObj
      delete copy[legacyKey]
      relocatedPluginKeys = true
    }
  }
  if (relocatedPluginKeys) {
    steps.push("plugins: relocated legacy root plugin blocks to plugins.<namespace>.<name>")
  }

  return {
    settings: copy,
    migrated: steps.length > 0,
    fromVersion: rawVersion,
    toVersion: version,
    steps
  }
}

export function sanitizeProjectLayerSettings(
  raw: Readonly<Record<string, unknown>>,
  filePath?: string
): {
  readonly sanitized: Record<string, unknown>
  readonly warnings: ReadonlyArray<SettingsWarning>
} {
  const out = clonePlainSettingsValue(raw) as Record<string, unknown>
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

export function deepMergeSettings(
  lower: Readonly<Record<string, unknown>>,
  higher: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const result = clonePlainSettingsValue(lower) as Record<string, unknown>
  for (const [key, value] of Object.entries(higher)) {
    if (value === undefined) continue
    if (
      key === "permissions" &&
      isPlainSettingsObject(result[key]) &&
      isPlainSettingsObject(value)
    ) {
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
          mergedPerms[pk] = clonePlainSettingsValue(pv)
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
    if (isPlainSettingsObject(result[key]) && isPlainSettingsObject(value)) {
      result[key] = deepMergeSettings(result[key] as Record<string, unknown>, value)
    } else {
      result[key] = clonePlainSettingsValue(value)
    }
  }
  return result
}
