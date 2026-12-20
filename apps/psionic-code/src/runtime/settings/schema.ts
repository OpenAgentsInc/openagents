/**
 * Canonical Core User Config JSON Schema (`<= 4,096` UTF-8 bytes) and Namespaced Plugin
 * Config Schema (`plugins.<namespace>.<name>`) Validator & Loader (`TC-05`, `#14958`).
 *
 * Keeps core user configuration 1-turn AI-configurable while isolating plugin-specific
 * settings onto manifest-paired `config.schema.json` descriptors under
 * `settings.plugins.<namespace>.<name>`.
 */
import fs from "node:fs"
import path from "node:path"
import type {
  PluginConfigPropertySchema,
  PluginConfigSchemaDefinition,
  PluginConfigValidationResult,
  PsionicSettings
} from "./types.ts"

export const MAX_CANONICAL_CORE_CONFIG_SCHEMA_BYTES = 4_096 as const

export const PLUGIN_CONFIG_SCHEMA_FILENAMES = [
  "config.schema.json",
  "settings.schema.json"
] as const

export const CANONICAL_CORE_USER_CONFIG_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "PsionicUserSettings",
  type: "object",
  additionalProperties: false,
  properties: {
    schemaVersion: { type: "integer", const: 2 },
    mode: { type: "string", enum: ["local", "auto"] },
    model: { type: "string" },
    fallbackModel: { type: "string" },
    subagentModel: { type: "string" },
    subagentEffort: {
      type: "string",
      enum: ["inherit", "off", "low", "medium", "high", "xhigh", "auto"]
    },
    theme: { type: "string", enum: ["dark", "light", "dim", "contrast"] },
    tuiScreenMode: { type: "string", enum: ["alt", "inline"] },
    outputStyle: { type: "string" },
    color: { type: "boolean" },
    prefersReducedMotion: { type: "boolean" },
    swarmSeeding: { type: "boolean" },
    reasoningEffort: {
      type: "string",
      enum: ["off", "low", "medium", "high", "xhigh", "auto"]
    },
    apiTimeoutMs: { type: "integer", minimum: 1000 },
    maxToolRounds: { oneOf: [{ type: "integer", minimum: 1 }, { const: "infinite" }] },
    maxUnsteeredRounds: { oneOf: [{ type: "integer", minimum: 1 }, { const: "infinite" }] },
    maxContinuations: { oneOf: [{ type: "integer", minimum: 1 }, { const: "infinite" }] },
    permissionMode: {
      type: "string",
      enum: ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]
    },
    permissions: {
      type: "object",
      additionalProperties: false,
      properties: {
        allow: { type: "array", items: { type: "string" } },
        ask: { type: "array", items: { type: "string" } },
        deny: { type: "array", items: { type: "string" } }
      }
    },
    toolSurfaceMode: { type: "string", enum: ["lean", "all"] },
    autoCompact: { type: "boolean" },
    autoCompactThresholdPct: { type: "number", minimum: 20, maximum: 98 },
    autoMemory: { type: "boolean" },
    enableLocalLlmMemory: { type: "boolean" },
    verbose: { type: "boolean" },
    additionalDirectories: { type: "array", items: { type: "string" } },
    skills: {
      type: "object",
      additionalProperties: false,
      properties: {
        bundled: {
          type: "object",
          additionalProperties: false,
          properties: { enabled: { type: "boolean" } }
        },
        maxContextTokens: { type: "integer", minimum: 1 },
        extraDirs: { type: "array", items: { type: "string" } },
        required: { type: "array", items: { type: "string" } }
      }
    },
    plugins: {
      type: "object",
      description: "Namespaced plugin config: plugins.<namespace>.<name>",
      additionalProperties: {
        type: "object",
        additionalProperties: { type: "object" }
      }
    }
  }
} as const

export const USER_SETTINGS_JSON_SCHEMA = CANONICAL_CORE_USER_CONFIG_SCHEMA

export function serializeCanonicalCoreConfigSchema(pretty = false): string {
  return pretty
    ? JSON.stringify(CANONICAL_CORE_USER_CONFIG_SCHEMA, null, 2)
    : JSON.stringify(CANONICAL_CORE_USER_CONFIG_SCHEMA)
}

export function getCanonicalCoreConfigSchemaByteLength(pretty = false): number {
  return Buffer.byteLength(serializeCanonicalCoreConfigSchema(pretty), "utf8")
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function splitPluginIdParts(
  pluginId: string
): { readonly namespace: string; readonly name: string } | null {
  const clean = pluginId.trim().toLowerCase()
  const parts = clean.split("/")
  if (parts.length !== 2) return null
  const namespace = parts[0]!.trim()
  const name = parts[1]!.trim()
  if (!/^[a-z0-9-]+$/.test(namespace) || !/^[a-z0-9-]+$/.test(name)) {
    return null
  }
  return { namespace, name }
}

export function loadPluginConfigSchemaFromDir(
  pluginDir: string
): PluginConfigSchemaDefinition | undefined {
  const root = path.resolve(pluginDir)
  for (const filename of PLUGIN_CONFIG_SCHEMA_FILENAMES) {
    const candidate = path.join(root, filename)
    try {
      const stat = fs.lstatSync(candidate)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) continue
      const parsed: unknown = JSON.parse(fs.readFileSync(candidate, "utf8"))
      if (
        isPlainRecord(parsed) &&
        parsed["type"] === "object" &&
        isPlainRecord(parsed["properties"])
      ) {
        return parsed as unknown as PluginConfigSchemaDefinition
      }
    } catch {
      // Ignore missing or unreadable optional plugin config schema
    }
  }
  return undefined
}

function validateSinglePropertyValue(
  key: string,
  spec: PluginConfigPropertySchema,
  value: unknown
): string | null {
  if (spec.type === "string") {
    if (typeof value !== "string") return `'${key}' must be a string.`
    if (spec.maxLength !== undefined && value.length > spec.maxLength) {
      return `'${key}' exceeds maxLength ${spec.maxLength}.`
    }
  } else if (spec.type === "boolean") {
    if (typeof value !== "boolean") return `'${key}' must be a boolean.`
  } else if (spec.type === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      return `'${key}' must be an integer.`
    }
    if (spec.minimum !== undefined && value < spec.minimum) {
      return `'${key}' must be >= ${spec.minimum}.`
    }
    if (spec.maximum !== undefined && value > spec.maximum) {
      return `'${key}' must be <= ${spec.maximum}.`
    }
  } else if (spec.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `'${key}' must be a finite number.`
    }
    if (spec.minimum !== undefined && value < spec.minimum) {
      return `'${key}' must be >= ${spec.minimum}.`
    }
    if (spec.maximum !== undefined && value > spec.maximum) {
      return `'${key}' must be <= ${spec.maximum}.`
    }
  } else if (spec.type === "array") {
    if (!Array.isArray(value)) return `'${key}' must be an array.`
  } else if (spec.type === "object") {
    if (!isPlainRecord(value)) return `'${key}' must be an object.`
  }

  if (spec.enum && spec.enum.length > 0) {
    if (!spec.enum.includes(value as string | number | boolean)) {
      return `'${key}' must be one of: ${spec.enum.map(String).join(", ")}.`
    }
  }
  return null
}

export function validatePluginConfigValue(
  schema: PluginConfigSchemaDefinition,
  rawValue: unknown
): PluginConfigValidationResult {
  if (rawValue === undefined) {
    const defaultsOnly: Record<string, unknown> = {}
    for (const [key, propSpec] of Object.entries(schema.properties)) {
      if (propSpec.default !== undefined) {
        defaultsOnly[key] = propSpec.default
      }
    }
    return { ok: true, normalized: defaultsOnly, errors: [] }
  }
  if (!isPlainRecord(rawValue)) {
    return {
      ok: false,
      normalized: {},
      errors: ["Plugin config value must be a JSON object."]
    }
  }

  const errors: Array<string> = []
  const normalized: Record<string, unknown> = {}

  for (const [key, propSpec] of Object.entries(schema.properties)) {
    if (key in rawValue && rawValue[key] !== undefined) {
      const err = validateSinglePropertyValue(key, propSpec, rawValue[key])
      if (err) {
        errors.push(err)
      } else {
        normalized[key] = rawValue[key]
      }
    } else if (propSpec.default !== undefined) {
      normalized[key] = propSpec.default
    }
  }

  for (const reqKey of schema.required ?? []) {
    if (!(reqKey in normalized)) {
      errors.push(`Missing required plugin config key '${reqKey}'.`)
    }
  }

  if (schema.additionalProperties === false) {
    for (const key of Object.keys(rawValue)) {
      if (!(key in schema.properties)) {
        errors.push(`Unknown plugin config key '${key}'.`)
      }
    }
  } else {
    for (const [key, val] of Object.entries(rawValue)) {
      if (!(key in schema.properties) && val !== undefined) {
        normalized[key] = val
      }
    }
  }

  return { ok: errors.length === 0, normalized, errors }
}

export function resolvePluginConfigFromSettings<
  T extends Record<string, unknown> = Record<string, unknown>
>(
  settings: PsionicSettings | undefined,
  pluginId: string,
  schema?: PluginConfigSchemaDefinition
): T {
  const split = splitPluginIdParts(pluginId)
  const rawPlugins = settings?.plugins
  const rawScoped =
    split && isPlainRecord(rawPlugins) && isPlainRecord(rawPlugins[split.namespace])
      ? rawPlugins[split.namespace]?.[split.name]
      : undefined
  if (!schema) {
    return (isPlainRecord(rawScoped) ? { ...rawScoped } : {}) as T
  }
  return validatePluginConfigValue(schema, rawScoped).normalized as T
}

export function setNamespacedPluginConfigInObject(
  current: Readonly<Record<string, unknown>>,
  pluginId: string,
  configPatch: Readonly<Record<string, unknown>>,
  schema?: PluginConfigSchemaDefinition
): {
  readonly ok: boolean
  readonly nextSettings: Record<string, unknown>
  readonly errors: ReadonlyArray<string>
} {
  const split = splitPluginIdParts(pluginId)
  if (!split) {
    return {
      ok: false,
      nextSettings: { ...current },
      errors: [`Invalid pluginId '${pluginId}' (expected '<namespace>/<name>').`]
    }
  }

  const existingPlugins = isPlainRecord(current["plugins"])
    ? { ...(current["plugins"] as Record<string, unknown>) }
    : {}
  const existingNs = isPlainRecord(existingPlugins[split.namespace])
    ? { ...(existingPlugins[split.namespace] as Record<string, unknown>) }
    : {}
  const existingPluginCfg = isPlainRecord(existingNs[split.name])
    ? { ...(existingNs[split.name] as Record<string, unknown>) }
    : {}

  const mergedCandidate: Record<string, unknown> = { ...existingPluginCfg }
  for (const [k, v] of Object.entries(configPatch)) {
    if (v === undefined) {
      delete mergedCandidate[k]
    } else {
      mergedCandidate[k] = v
    }
  }

  if (schema) {
    const check = validatePluginConfigValue(schema, mergedCandidate)
    if (!check.ok) {
      return { ok: false, nextSettings: { ...current }, errors: check.errors }
    }
  }

  existingNs[split.name] = mergedCandidate
  existingPlugins[split.namespace] = existingNs
  return {
    ok: true,
    nextSettings: {
      ...current,
      plugins: existingPlugins
    },
    errors: []
  }
}
