/**
 * Lockfile-protected (`O_EXCL`) settings file reader/writer, `.bak` backup rotation,
 * self-write echo suppression, skill enablement persistence, and namespaced plugin
 * settings persistence (`plugins.<namespace>.<name>`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { expandHomePrefix, type SkillEnableRule } from "@openagentsinc/agent/skills/index.ts"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import {
  atomicWriteFileWithBackup,
  withFileLock,
  withFileLockSync,
  type FileLockOptions
} from "../trust.ts"
import {
  clonePlainSettingsValue,
  isPlainSettingsObject,
  migrateSettings,
  normalizeSkillEnableRuleEntry,
  resolveUserSettingsPath
} from "./migrationsAndMerge.ts"
import { setNamespacedPluginConfigInObject } from "./schema.ts"
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  type PluginConfigSchemaDefinition,
  type PsionicSettings,
  type ReadSettingsFileResult,
  type SettingSourceName,
  type SettingsLayerName,
  type UpdateSettingsFileResult,
  type WriteSkillEnableRuleOptions,
  type WriteSkillEnableRuleResult
} from "./types.ts"

const selfWrittenHashes = new Map<string, { readonly hash: string; readonly recordedAtMs: number }>()
const SELF_WRITE_ECHO_TTL_MS = 5_000

export function recordSelfWriteHash(filePath: string, content: string): string {
  const normalized = path.resolve(filePath)
  const hash = crypto.createHash("sha256").update(content, "utf8").digest("hex")
  selfWrittenHashes.set(normalized, { hash, recordedAtMs: Date.now() })
  return hash
}

export function setRecordedSelfWriteHashEntry(filePath: string, hash: string): void {
  selfWrittenHashes.set(path.resolve(filePath), { hash, recordedAtMs: Date.now() })
}

export function isSelfWriteEcho(filePath: string, contentHash: string): boolean {
  const normalized = path.resolve(filePath)
  const entry = selfWrittenHashes.get(normalized)
  if (!entry) return false
  if (Date.now() - entry.recordedAtMs > SELF_WRITE_ECHO_TTL_MS) {
    selfWrittenHashes.delete(normalized)
    return false
  }
  return entry.hash === contentHash
}

export function computeFileHashIfExists(filePath: string): string | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined
    const buf = fs.readFileSync(filePath)
    return crypto.createHash("sha256").update(buf).digest("hex")
  } catch {
    return undefined
  }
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

  if (!isPlainSettingsObject(parsed)) {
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
    if (!isPlainSettingsObject(parsed)) {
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
      const base =
        readRes.ok && readRes.settings
          ? readRes.settings
          : { schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION }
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

export function updateSettingsFile(
  filePath: string,
  updater: (
    current: Record<string, unknown>
  ) => Promise<Record<string, unknown>> | Record<string, unknown>,
  options: FileLockOptions & { readonly layer?: SettingsLayerName | undefined } = {}
): Promise<UpdateSettingsFileResult> {
  const layer = options.layer ?? "user"
  return withFileLock(
    filePath,
    async () => {
      const readRes = readSettingsFile(filePath, layer)
      const base =
        readRes.ok && readRes.settings
          ? readRes.settings
          : { schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION }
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
  const withoutTrailing = expanded.length > 1 ? expanded.replace(/[\\/]+$/, "") : expanded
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
    typeof rule.name === "string" && rule.name.trim().length > 0 ? rule.name.trim() : undefined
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
  const existingSkills = isPlainSettingsObject(current["skills"])
    ? { ...(clonePlainSettingsValue(current["skills"]) as Record<string, unknown>) }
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

export function writePluginSettingsSync(
  pluginId: string,
  configPatch: Readonly<Record<string, unknown>>,
  options: WriteSkillEnableRuleOptions & {
    readonly schema?: PluginConfigSchemaDefinition | undefined
  } = {}
): UpdateSettingsFileResult {
  const scope: SettingSourceName = options.scope ?? "user"
  const filePath = resolveSkillSettingsFilePath(scope, options)
  return updateSettingsFileSync(
    filePath,
    (current) => {
      const applied = setNamespacedPluginConfigInObject(current, pluginId, configPatch, options.schema)
      if (!applied.ok) {
        throw new Error(`Invalid config for '${pluginId}': ${applied.errors.join(" ")}`)
      }
      return applied.nextSettings
    },
    {
      layer: scope,
      timeoutMs: options.timeoutMs,
      staleLockMs: options.staleLockMs,
      retryDelayMs: options.retryDelayMs
    }
  )
}
