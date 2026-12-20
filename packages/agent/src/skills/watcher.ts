/**
 * Debounced `SkillsWatcher`, cached `SkillsRegistryService`, and atomic
 * `writeSkillConfigRule` helper (`#14876` CS-07).
 *
 * Subpath-pure (`@openagentsinc/agent/skills/watcher.ts`): imports ONLY Node
 * builtins (`node:crypto`, `node:fs`, `node:os`, `node:path`), `effect/*`,
 * and sibling `./*` modules — zero cloud/BYOK/remote dependencies.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as PubSub from "effect/PubSub"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { discoverSkillsWithReport, type DiscoverSkillsOptions } from "./discovery.ts"
import { resolveSkillEnabled, type SkillEnablementTarget } from "./enablement.ts"
import {
  SKILL_SUBDIRS,
  collectAncestorDirsToProjectRoot,
  expandHomePrefix,
  isFilesystemRoot,
  resolveCandidateSkillRoots,
  safeRealpathSync,
  type PluginSkillRootInput,
  type ResolveSkillRootsOptions
} from "./roots.ts"
import type {
  DiscoveredSkillEntry,
  SkillContextMode,
  SkillDiagnostic,
  SkillDiscoveryResult,
  SkillEnableRule,
  SkillScope,
  SkillSidecarMetadata,
  SkillSource,
  SkillsSettings
} from "./types.ts"

export const DEFAULT_SKILLS_WATCHER_DEBOUNCE_MS = 1_000
export const MIN_SKILLS_WATCHER_DEBOUNCE_MS = 10
export const DEFAULT_MAX_SKILL_FS_WATCHERS = 256

export type SkillConfigScope = "user" | "project" | "local"

export interface SkillsChangedEvent {
  readonly cwd: string
  readonly roots: ReadonlyArray<string>
  readonly changedPath?: string | undefined
  readonly timestamp: number
  readonly revision: number
}

export interface SkillSummary {
  readonly name: string
  readonly description: string
  readonly shortDescription?: string | undefined
  readonly displayName?: string | undefined
  readonly skillPath: string
  readonly scope: SkillScope
  readonly source: SkillSource
  readonly sourceDir: string
  readonly enabled: boolean
  readonly disableModelInvocation?: boolean | undefined
  readonly userInvocable?: boolean | undefined
  readonly context?: SkillContextMode | undefined
  readonly argumentHint?: string | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly sidecar?: SkillSidecarMetadata | undefined
}

export interface SkillsListInput {
  readonly cwd?: string | undefined
  readonly forceReload?: boolean | undefined
  readonly extraRoots?: ReadonlyArray<string> | undefined
  readonly includeDisabled?: boolean | undefined
}

export interface SkillsListResult {
  readonly skills: ReadonlyArray<SkillSummary>
  readonly warnings: ReadonlyArray<SkillDiagnostic>
  readonly roots: ReadonlyArray<string>
}

export interface WriteSkillConfigRuleInput {
  readonly cwd?: string | undefined
  readonly scope: SkillConfigScope
  readonly rule: SkillEnableRule
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly managedSettingsPath?: string | null | undefined
}

export interface WriteSkillConfigRuleResult {
  readonly effectiveEnabled: boolean
  readonly writtenPath: string
}

export interface SetSkillExtraRootsInput {
  readonly cwd?: string | undefined
  readonly roots: ReadonlyArray<string>
}

export interface SetSkillExtraRootsResult {
  readonly roots: ReadonlyArray<string>
}

export class SkillConfigWriteError extends Schema.TaggedError<SkillConfigWriteError>()(
  "Skills.ConfigWriteError",
  {
    scope: Schema.String,
    filePath: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

// ---------------------------------------------------------------------------
// Pure Summary Mapping
// ---------------------------------------------------------------------------

export function toSkillSummary(entry: DiscoveredSkillEntry<unknown>): SkillSummary {
  const shortDescription = entry.sidecar?.interface?.shortDescription
  const displayName = entry.sidecar?.interface?.displayName
  const isVirtual =
    entry.skillPath.startsWith("<bundled>:") || entry.skillPath.startsWith("bundled://")
  const source: SkillSource =
    entry.source ?? (entry.sourceDir === "<bundled>" || isVirtual ? "bundled" : entry.scope)

  return {
    name: entry.name,
    description: entry.description,
    ...(shortDescription !== undefined ? { shortDescription } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    skillPath: entry.skillPath,
    scope: entry.scope,
    source,
    sourceDir: entry.sourceDir,
    enabled: entry.enabled !== false,
    ...(entry.disableModelInvocation !== undefined
      ? { disableModelInvocation: entry.disableModelInvocation }
      : {}),
    ...(entry.userInvocable !== undefined ? { userInvocable: entry.userInvocable } : {}),
    ...(entry.context !== undefined ? { context: entry.context } : {}),
    ...(entry.argumentHint !== undefined ? { argumentHint: entry.argumentHint } : {}),
    ...(entry.whenToUse !== undefined ? { whenToUse: entry.whenToUse } : {}),
    ...(entry.paths !== undefined ? { paths: [...entry.paths] } : {}),
    ...(entry.sidecar !== undefined ? { sidecar: entry.sidecar } : {})
  }
}

// ---------------------------------------------------------------------------
// Settings File Resolution, Layered Reading & Atomic `O_EXCL` Rule Writer
// ---------------------------------------------------------------------------

const DEFAULT_LOCK_TIMEOUT_MS = 5_000
const DEFAULT_STALE_LOCK_MS = 10_000
const DEFAULT_LOCK_RETRY_MS = 10
const syncWaitBuffer = new Int32Array(new SharedArrayBuffer(4))

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function sleepSyncBoundedMs(ms: number): void {
  if (ms <= 0) return
  try {
    Atomics.wait(syncWaitBuffer, 0, 0, ms)
  } catch {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      // Bounded fallback when Atomics.wait is unavailable on main thread
    }
  }
}

function acquireOExclLockOnce(
  lockPath: string
): { readonly acquired: true; readonly token: string } | { readonly acquired: false } {
  const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`
  try {
    const fd = fs.openSync(
      lockPath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      0o600
    )
    try {
      fs.writeFileSync(
        fd,
        `${JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() })}\n`,
        "utf8"
      )
    } finally {
      fs.closeSync(fd)
    }
    return { acquired: true, token }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "EEXIST") {
      return { acquired: false }
    }
    throw err
  }
}

function tryReclaimStaleOExclLock(lockPath: string, staleMs: number): boolean {
  try {
    const stat = fs.statSync(lockPath)
    if (Date.now() - stat.mtimeMs >= staleMs) {
      fs.unlinkSync(lockPath)
      return true
    }
  } catch {
    return true
  }
  return false
}

function releaseOExclLock(lockPath: string, token: string): void {
  try {
    const raw = fs.readFileSync(lockPath, "utf8")
    if (!raw.includes(token)) return
  } catch {
    return
  }
  try {
    fs.unlinkSync(lockPath)
  } catch {
    // Already unlinked
  }
}

function withAtomicSettingsLockSync<T>(targetPath: string, fn: () => T): T {
  const lockPath = `${targetPath}.lock`
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + DEFAULT_LOCK_TIMEOUT_MS
  let token: string | undefined

  while (token === undefined) {
    const attempt = acquireOExclLockOnce(lockPath)
    if (attempt.acquired) {
      token = attempt.token
      break
    }
    if (tryReclaimStaleOExclLock(lockPath, DEFAULT_STALE_LOCK_MS)) {
      continue
    }
    if (Date.now() >= deadline) {
      throw new SkillConfigWriteError({
        scope: "lock",
        filePath: targetPath,
        message: `Timed out acquiring settings lock '${lockPath}' after ${DEFAULT_LOCK_TIMEOUT_MS}ms.`
      })
    }
    sleepSyncBoundedMs(DEFAULT_LOCK_RETRY_MS)
  }

  try {
    return fn()
  } finally {
    releaseOExclLock(lockPath, token)
  }
}

function writeJsonWithBackupAtomicSync(filePath: string, serialized: string): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

  if (fs.existsSync(filePath)) {
    const bak1 = `${filePath}.bak`
    const bak2 = `${filePath}.bak.1`
    try {
      if (fs.existsSync(bak1)) {
        fs.copyFileSync(bak1, bak2)
      }
      fs.copyFileSync(filePath, bak1)
      try {
        fs.chmodSync(bak1, 0o600)
      } catch {
        // Best-effort POSIX chmod
      }
    } catch {
      // Best-effort backup rotation
    }
  }

  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // Best-effort POSIX chmod
  }
}

export function resolveSkillUserConfigDir(options?: {
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): string {
  if (options?.configDir && options.configDir.trim().length > 0) {
    return path.resolve(expandHomePrefix(options.configDir, options.homeDir))
  }
  const env = options?.env ?? process.env
  const envConfigDir = env["PSIONIC_CONFIG_DIR"]?.trim()
  if (envConfigDir && envConfigDir.length > 0) {
    return path.resolve(expandHomePrefix(envConfigDir, options?.homeDir))
  }
  const home = (options?.homeDir !== undefined ? options.homeDir : os.homedir()).trim()
  return path.join(path.resolve(home || os.homedir()), ".openagents", "psionic-code")
}

export function resolveSkillSettingsFilePath(options: {
  readonly scope: SkillConfigScope
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): string {
  if (options.scope === "user") {
    return path.join(
      resolveSkillUserConfigDir({
        homeDir: options.homeDir,
        configDir: options.configDir,
        env: options.env
      }),
      "settings.json"
    )
  }
  const resolvedCwd = path.resolve(
    options.cwd && options.cwd.trim().length > 0 ? options.cwd : process.cwd()
  )
  if (options.scope === "project") {
    return path.join(resolvedCwd, ".openagents", "settings.json")
  }
  return path.join(resolvedCwd, ".openagents", "settings.local.json")
}

function resolveDefaultManagedSettingsPath(
  managedSettingsPath?: string | null | undefined
): string | undefined {
  if (managedSettingsPath === null || managedSettingsPath === "") {
    return undefined
  }
  if (typeof managedSettingsPath === "string" && managedSettingsPath.trim().length > 0) {
    return path.resolve(managedSettingsPath.trim())
  }
  if (process.platform === "darwin") {
    return "/Library/Application Support/OpenAgents/managed-settings.json"
  }
  if (process.platform === "win32") {
    const programData = process.env["ProgramData"] || "C:\\ProgramData"
    return path.join(programData, "OpenAgents", "managed-settings.json")
  }
  return "/etc/openagents/managed-settings.json"
}

function parseSkillsSettingsFromJsonObject(raw: Record<string, unknown>): SkillsSettings | undefined {
  const skillsRaw = raw["skills"]
  if (!isPlainRecord(skillsRaw)) return undefined

  const bundledRaw = isPlainRecord(skillsRaw["bundled"]) ? skillsRaw["bundled"] : undefined
  const bundled =
    bundledRaw && typeof bundledRaw["enabled"] === "boolean"
      ? { enabled: bundledRaw["enabled"] }
      : undefined

  const maxContextTokens =
    typeof skillsRaw["maxContextTokens"] === "number" &&
    Number.isFinite(skillsRaw["maxContextTokens"]) &&
    skillsRaw["maxContextTokens"] > 0
      ? Math.floor(skillsRaw["maxContextTokens"])
      : undefined

  const extraDirs = Array.isArray(skillsRaw["extraDirs"])
    ? skillsRaw["extraDirs"]
        .filter((d): d is string => typeof d === "string")
        .map((d) => d.trim())
        .filter((d) => d.length > 0)
    : undefined

  const required = Array.isArray(skillsRaw["required"])
    ? skillsRaw["required"]
        .filter((r): r is string => typeof r === "string")
        .map((r) => r.trim())
        .filter((r) => r.length > 0)
    : undefined

  const rules: Array<SkillEnableRule> = []
  if (Array.isArray(skillsRaw["rules"])) {
    for (const item of skillsRaw["rules"]) {
      if (!isPlainRecord(item) || typeof item["enabled"] !== "boolean") continue
      const name = typeof item["name"] === "string" && item["name"].trim().length > 0
        ? item["name"].trim()
        : undefined
      const rulePath = typeof item["path"] === "string" && item["path"].trim().length > 0
        ? item["path"].trim()
        : undefined
      if (!name && !rulePath) continue
      rules.push({
        ...(name !== undefined ? { name } : {}),
        ...(rulePath !== undefined ? { path: rulePath } : {}),
        enabled: item["enabled"]
      })
    }
  }

  return {
    ...(bundled !== undefined ? { bundled } : {}),
    ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
    ...(extraDirs !== undefined ? { extraDirs } : {}),
    ...(rules.length > 0 ? { rules } : {}),
    ...(required !== undefined ? { required } : {})
  }
}

function readSkillsLayerFileIfPresent(filePath: string): SkillsSettings | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) return undefined
    return parseSkillsSettingsFromJsonObject(parsed)
  } catch {
    return undefined
  }
}

export interface LoadLayeredSkillsSettingsOptions {
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly extraLayers?: ReadonlyArray<SkillsSettings | undefined> | undefined
}

/**
 * Read `skills` configuration blocks across `user < project < local < extraLayers < managed`
 * without coupling to CLI-specific settings modules.
 */
export function loadLayeredSkillsSettings(
  cwd: string,
  options: LoadLayeredSkillsSettingsOptions = {}
): ReadonlyArray<SkillsSettings> {
  const resolvedCwd = path.resolve(cwd && cwd.trim().length > 0 ? cwd : process.cwd())
  const candidateFiles: Array<string> = [
    resolveSkillSettingsFilePath({
      scope: "user",
      cwd: resolvedCwd,
      homeDir: options.homeDir,
      configDir: options.configDir,
      env: options.env
    }),
    path.join(resolvedCwd, ".psionic", "settings.json"),
    path.join(resolvedCwd, ".openagents", "settings.json"),
    path.join(resolvedCwd, ".psionic", "settings.local.json"),
    path.join(resolvedCwd, ".openagents", "settings.local.json")
  ]

  const layers: Array<SkillsSettings> = []
  for (const filePath of candidateFiles) {
    const loaded = readSkillsLayerFileIfPresent(filePath)
    if (loaded) layers.push(loaded)
  }

  if (options.extraLayers) {
    for (const extra of options.extraLayers) {
      if (extra !== undefined) layers.push(extra)
    }
  }

  const managedPath = resolveDefaultManagedSettingsPath(options.managedSettingsPath)
  if (managedPath) {
    const managedLayer = readSkillsLayerFileIfPresent(managedPath)
    if (managedLayer) layers.push(managedLayer)
  }

  return layers
}

function normalizeRulePathSelector(rawPath: string, homeDir?: string | undefined): string {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return ""
  const stripped = trimmed.startsWith("skill:///")
    ? trimmed.slice("skill://".length)
    : trimmed.startsWith("file:///")
      ? trimmed.slice("file://".length)
      : trimmed
  if (stripped.startsWith("<bundled>:") || stripped.startsWith("bundled://")) {
    let clean = stripped.replace(/\\/g, "/").replace(/\/+$/, "")
    if (clean.toLowerCase().endsWith("/skill.md")) {
      clean = clean.slice(0, -"/skill.md".length)
    }
    return clean.toLowerCase()
  }
  const expanded = expandHomePrefix(stripped, homeDir)
  const resolved = safeRealpathSync(path.resolve(expanded))
  if (path.basename(resolved).toLowerCase() === "skill.md") {
    return path.dirname(resolved)
  }
  return resolved
}

function extractRuleSelectorKey(
  rule: { readonly name?: unknown; readonly path?: unknown },
  homeDir?: string | undefined
): string | undefined {
  const normName =
    typeof rule.name === "string" && rule.name.trim().length > 0
      ? rule.name.trim().toLowerCase()
      : ""
  const normPath =
    typeof rule.path === "string" && rule.path.trim().length > 0
      ? normalizeRulePathSelector(rule.path, homeDir)
      : ""
  if (!normName && !normPath) return undefined
  return `${normName}\0${normPath}`
}

/**
 * Atomically write or update `{ name?, path?, enabled }` in `skills.rules` inside
 * the target settings layer (`user`, `project`, or `local`) using an `O_EXCL`
 * lockfile, `.bak` rotation, and temp-file + `fs.renameSync`.
 */
export function writeSkillConfigRule(
  input: WriteSkillConfigRuleInput
): WriteSkillConfigRuleResult {
  if (input.scope !== "user" && input.scope !== "project" && input.scope !== "local") {
    throw new SkillConfigWriteError({
      scope: String(input.scope),
      message: `Invalid skill config scope '${String(input.scope)}'. Expected 'user', 'project', or 'local'.`
    })
  }
  if (!input.rule || typeof input.rule.enabled !== "boolean") {
    throw new SkillConfigWriteError({
      scope: input.scope,
      message: "Skill config rule must specify boolean 'enabled'."
    })
  }

  const cleanName =
    typeof input.rule.name === "string" && input.rule.name.trim().length > 0
      ? input.rule.name.trim()
      : undefined
  const cleanPath =
    typeof input.rule.path === "string" && input.rule.path.trim().length > 0
      ? input.rule.path.trim()
      : undefined

  if (!cleanName && !cleanPath) {
    throw new SkillConfigWriteError({
      scope: input.scope,
      message: "Skill config rule must specify at least one non-empty 'name' or 'path'."
    })
  }

  const resolvedCwd = path.resolve(
    input.cwd && input.cwd.trim().length > 0 ? input.cwd : process.cwd()
  )
  const targetPath = resolveSkillSettingsFilePath({
    scope: input.scope,
    cwd: resolvedCwd,
    homeDir: input.homeDir,
    configDir: input.configDir,
    env: input.env
  })

  const normalizedRule: SkillEnableRule = {
    ...(cleanName !== undefined ? { name: cleanName } : {}),
    ...(cleanPath !== undefined ? { path: cleanPath } : {}),
    enabled: input.rule.enabled
  }
  const targetSelectorKey = extractRuleSelectorKey(normalizedRule, input.homeDir)

  withAtomicSettingsLockSync(targetPath, () => {
    let rootObj: Record<string, unknown> = {}
    if (fs.existsSync(targetPath)) {
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(targetPath, "utf8"))
        if (isPlainRecord(parsed)) {
          rootObj = { ...parsed }
        }
      } catch {
        // Malformed existing file will be preserved into `${targetPath}.bak` by writeJsonWithBackupAtomicSync
        rootObj = {}
      }
    }

    const prevSkills = isPlainRecord(rootObj["skills"]) ? { ...rootObj["skills"] } : {}
    const prevRules = Array.isArray(prevSkills["rules"]) ? prevSkills["rules"] : []
    const nextRules: Array<unknown> = []

    for (const existing of prevRules) {
      if (isPlainRecord(existing)) {
        const existingKey = extractRuleSelectorKey(
          { name: existing["name"], path: existing["path"] },
          input.homeDir
        )
        if (existingKey !== undefined && existingKey === targetSelectorKey) {
          continue
        }
      }
      nextRules.push(existing)
    }
    nextRules.push(normalizedRule)

    const nextRoot: Record<string, unknown> = {
      ...rootObj,
      skills: {
        ...prevSkills,
        rules: nextRules
      }
    }

    writeJsonWithBackupAtomicSync(targetPath, `${JSON.stringify(nextRoot, null, 2)}\n`)
  })

  const layers = loadLayeredSkillsSettings(resolvedCwd, {
    homeDir: input.homeDir,
    configDir: input.configDir,
    env: input.env,
    managedSettingsPath: input.managedSettingsPath
  })

  const fallbackName =
    cleanName ??
    (cleanPath
      ? path.basename(cleanPath.replace(/[\\/]+$/, "").replace(/[\\/]skill\.md$/i, ""))
      : "")
  const syntheticTarget: SkillEnablementTarget = {
    name: fallbackName,
    skillPath: cleanPath ?? `<rule>:${fallbackName}`
  }

  const effectiveEnabled = resolveSkillEnabled(syntheticTarget, layers, {
    homeDir: input.homeDir
  })

  return {
    effectiveEnabled,
    writtenPath: targetPath
  }
}

// ---------------------------------------------------------------------------
// Canonical `(cwd, extraRoots)` Keying
// ---------------------------------------------------------------------------

export function canonicalizeSkillRootPath(
  rawDir: string,
  baseCwd: string,
  homeDir?: string | undefined
): string | undefined {
  const expanded = expandHomePrefix(rawDir, homeDir)
  if (expanded.length === 0) return undefined
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(baseCwd, expanded)
  if (isFilesystemRoot(resolved)) return undefined
  return safeRealpathSync(resolved)
}

export function normalizeExtraSkillRoots(
  extraRoots: ReadonlyArray<string> | undefined,
  baseCwd: string,
  homeDir?: string | undefined
): ReadonlyArray<string> {
  if (!extraRoots || extraRoots.length === 0) return []
  const seen = new Set<string>()
  const normalized: Array<string> = []
  for (const raw of extraRoots) {
    if (typeof raw !== "string") continue
    const canonical = canonicalizeSkillRootPath(raw, baseCwd, homeDir)
    if (!canonical || seen.has(canonical)) continue
    seen.add(canonical)
    normalized.push(canonical)
  }
  return normalized
}

export function buildSkillsCacheKey(
  canonicalCwd: string,
  normalizedExtraRoots: ReadonlyArray<string>
): string {
  return `${canonicalCwd}\0${normalizedExtraRoots.join("\0")}`
}

// ---------------------------------------------------------------------------
// Debounced `SkillsWatcher`
// ---------------------------------------------------------------------------

const SKILL_CONTAINER_DIR_NAMES = new Set<string>([
  ".psionic",
  ".openagents",
  ".claude",
  ".codex",
  ".agents",
  ".opencode",
  "skills",
  "agents",
  "SKILL.md",
  "openai.yaml",
  "openagents.yaml"
])

function isTemporaryFsArtifact(filename: string): boolean {
  const lower = filename.toLowerCase()
  return (
    lower.endsWith(".lock") ||
    lower.endsWith(".tmp") ||
    lower.endsWith(".bak") ||
    lower.endsWith(".bak.1") ||
    lower.endsWith(".swp") ||
    lower.endsWith("~") ||
    lower === ".ds_store"
  )
}

function isSettingsOnlyArtifact(filename: string): boolean {
  const base = path.basename(filename).toLowerCase()
  return base.startsWith("settings.json") || base.startsWith("settings.local.json")
}

export interface SkillsWatcherOptions extends Omit<ResolveSkillRootsOptions, "cwd" | "extraDirs"> {
  readonly cwd: string
  readonly extraRoots?: ReadonlyArray<string> | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly debounceMs?: number | undefined
  readonly watchFs?: boolean | undefined
  readonly maxWatchers?: number | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onChanged?: ((event: SkillsChangedEvent) => void) | undefined
}

export class SkillsWatcher {
  readonly cwd: string
  readonly debounceMs: number
  private readonly options: SkillsWatcherOptions
  private readonly watchFsEnabled: boolean
  private readonly maxWatchers: number
  private readonly nowMs: () => number
  private extraRoots: ReadonlyArray<string>
  private activeRoots: ReadonlyArray<string> = []
  private readonly watchers = new Map<string, fs.FSWatcher>()
  private readonly subscribers = new Set<(event: SkillsChangedEvent) => void>()
  private debounceTimer: ReturnType<typeof setTimeout> | undefined = undefined
  private pendingChangedPath: string | undefined = undefined
  private revision = 0
  private disposed = false

  constructor(options: SkillsWatcherOptions) {
    const rawCwd = options.cwd && options.cwd.trim().length > 0 ? options.cwd : process.cwd()
    this.cwd = safeRealpathSync(path.resolve(rawCwd))
    this.options = options
    this.debounceMs = Math.max(
      MIN_SKILLS_WATCHER_DEBOUNCE_MS,
      Math.floor(options.debounceMs ?? DEFAULT_SKILLS_WATCHER_DEBOUNCE_MS)
    )
    this.watchFsEnabled = options.watchFs !== false
    this.maxWatchers = Math.max(8, Math.floor(options.maxWatchers ?? DEFAULT_MAX_SKILL_FS_WATCHERS))
    this.nowMs = options.nowMs ?? (() => Date.now())
    this.extraRoots = normalizeExtraSkillRoots(options.extraRoots, this.cwd, options.homeDir)

    if (options.onChanged) {
      this.subscribers.add(options.onChanged)
    }

    this.syncWatches()
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getRevision(): number {
    return this.revision
  }

  getExtraRoots(): ReadonlyArray<string> {
    return this.extraRoots
  }

  getWatchedRoots(): ReadonlyArray<string> {
    return this.activeRoots
  }

  getWatcherCount(): number {
    return this.watchers.size
  }

  hasPendingDebounce(): boolean {
    return this.debounceTimer !== undefined
  }

  subscribe(listener: (event: SkillsChangedEvent) => void): () => void {
    if (this.disposed) {
      return () => {}
    }
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }

  setExtraRoots(
    roots: ReadonlyArray<string>,
    emitOptions: { readonly emit?: boolean | undefined } = {}
  ): ReadonlyArray<string> {
    if (this.disposed) return this.extraRoots
    this.extraRoots = normalizeExtraSkillRoots(roots, this.cwd, this.options.homeDir)
    this.syncWatches()
    if (emitOptions.emit !== false) {
      this.emitImmediate(undefined)
    }
    return this.extraRoots
  }

  /**
   * Coalesce rapid filesystem or simulated change notifications into a single
   * `SkillsChangedEvent` emitted after `debounceMs` of quiet time.
   */
  notifyChange(changedPath?: string | undefined): void {
    if (this.disposed) return
    if (changedPath !== undefined && changedPath.trim().length > 0) {
      this.pendingChangedPath = changedPath
    }
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    this.debounceTimer = setTimeout(() => {
      this.flushPendingChange()
    }, this.debounceMs)
  }

  /**
   * Immediately cancel any in-flight debounce timer, re-sync watched roots, and
   * broadcast a `SkillsChangedEvent` synchronously to all subscribers.
   */
  emitImmediate(changedPath?: string | undefined): SkillsChangedEvent | undefined {
    if (this.disposed) return undefined
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    const effectiveChangedPath = changedPath ?? this.pendingChangedPath
    this.pendingChangedPath = undefined
    this.syncWatches()
    return this.broadcast(effectiveChangedPath)
  }

  /**
   * Close every `fs.FSWatcher`, cancel any pending `setTimeout`, and clear all
   * subscribers so zero timers or file descriptors leak on shutdown.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = undefined
    }
    this.pendingChangedPath = undefined

    for (const watcher of this.watchers.values()) {
      try {
        watcher.removeAllListeners()
        watcher.close()
      } catch {
        // Ignore close errors on already-closed OS descriptors
      }
    }
    this.watchers.clear()
    this.subscribers.clear()
  }

  private flushPendingChange(): void {
    this.debounceTimer = undefined
    if (this.disposed) return
    const changedPath = this.pendingChangedPath
    this.pendingChangedPath = undefined
    this.syncWatches()
    this.broadcast(changedPath)
  }

  private broadcast(changedPath?: string | undefined): SkillsChangedEvent {
    this.revision += 1
    const event: SkillsChangedEvent = {
      cwd: this.cwd,
      roots: [...this.activeRoots],
      ...(changedPath !== undefined ? { changedPath } : {}),
      timestamp: this.nowMs(),
      revision: this.revision
    }
    for (const listener of [...this.subscribers]) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber errors so all listeners receive notifications
      }
    }
    return event
  }

  private computeWatchTargets(): {
    readonly existingSkillRoots: ReadonlyArray<string>
    readonly watchSpecs: ReadonlyArray<{
      readonly dir: string
      readonly recursive: boolean
      readonly parentFilterOnly: boolean
    }>
  } {
    const layeredSettings = loadLayeredSkillsSettings(this.cwd, {
      homeDir: this.options.homeDir,
      configDir: this.options.configDir,
      env: this.options.env,
      managedSettingsPath: this.options.managedSettingsPath,
      extraLayers: Array.isArray(this.options.settings)
        ? this.options.settings
        : this.options.settings
          ? [this.options.settings]
          : undefined
    })

    const candidates = resolveCandidateSkillRoots({
      cwd: this.cwd,
      homeDir: this.options.homeDir,
      projectRootMarkers: this.options.projectRootMarkers,
      adminSkillsDir: this.options.adminSkillsDir,
      managedExtraDirs: this.options.managedExtraDirs,
      extraDirs: this.extraRoots,
      pluginRoots: this.options.pluginRoots,
      settings: layeredSettings
    })

    const existingRoots: Array<string> = []
    const seenRoots = new Set<string>()
    const watchSpecsMap = new Map<
      string,
      { readonly dir: string; readonly recursive: boolean; readonly parentFilterOnly: boolean }
    >()

    const addWatchSpec = (
      dirPath: string,
      recursive: boolean,
      parentFilterOnly: boolean
    ): void => {
      if (watchSpecsMap.size >= this.maxWatchers && !watchSpecsMap.has(dirPath)) return
      const existing = watchSpecsMap.get(dirPath)
      if (!existing) {
        watchSpecsMap.set(dirPath, { dir: dirPath, recursive, parentFilterOnly })
        return
      }
      if (!parentFilterOnly && existing.parentFilterOnly) {
        watchSpecsMap.set(dirPath, {
          dir: dirPath,
          recursive: recursive || existing.recursive,
          parentFilterOnly: false
        })
      } else if (recursive && !existing.recursive) {
        watchSpecsMap.set(dirPath, {
          dir: dirPath,
          recursive: true,
          parentFilterOnly: existing.parentFilterOnly
        })
      }
    }

    const homeRaw = (this.options.homeDir !== undefined ? this.options.homeDir : os.homedir()).trim()
    const realHome = homeRaw.length > 0 ? safeRealpathSync(path.resolve(homeRaw)) : undefined
    const workspaceAncestors = new Set<string>(
      collectAncestorDirsToProjectRoot(this.cwd, {
        homeDir: this.options.homeDir,
        projectRootMarkers: this.options.projectRootMarkers
      }).map((d) => safeRealpathSync(d))
    )

    for (const cand of candidates) {
      let isExistingDir = false
      let realRoot: string | undefined
      try {
        if (fs.statSync(cand.dir).isDirectory()) {
          isExistingDir = true
          realRoot = fs.realpathSync(cand.dir)
        }
      } catch {
        isExistingDir = false
      }

      if (isExistingDir && realRoot) {
        if (!seenRoots.has(realRoot)) {
          seenRoots.add(realRoot)
          existingRoots.push(realRoot)
        }
        addWatchSpec(realRoot, true, false)

        // Also watch immediate skill subdirectories + `agents/` sidecar dirs so
        // platforms without recursive `fs.watch` (Linux inotify) and symlinked
        // skill directories reliably emit events on `SKILL.md` / `agents/openai.yaml` edits.
        try {
          const entries = fs.readdirSync(realRoot, { withFileTypes: true })
          for (const entry of entries) {
            if (watchSpecsMap.size >= this.maxWatchers) break
            if (
              entry.name === ".git" ||
              entry.name === "node_modules" ||
              entry.name === ".trash" ||
              entry.name === ".Trash" ||
              entry.name === ".cache" ||
              entry.name === ".tmp" ||
              entry.name === "__pycache__"
            ) {
              continue
            }
            if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
            const childDir = path.join(realRoot, entry.name)
            try {
              if (!fs.statSync(childDir).isDirectory()) continue
              const realChild = fs.realpathSync(childDir)
              addWatchSpec(realChild, false, false)
              const agentsSubdir = path.join(realChild, "agents")
              if (fs.existsSync(agentsSubdir) && fs.statSync(agentsSubdir).isDirectory()) {
                addWatchSpec(fs.realpathSync(agentsSubdir), false, false)
              }
            } catch {
              // Skip broken symlinks or transient removals
            }
          }
        } catch {
          // Unreadable root directory
        }
        continue
      }

      // Root does not exist yet: watch nearest safe existing parent (e.g. `<repo>/.agents`
      // or `<repo>`) non-recursively so `mkdir -p .agents/skills/foo` attaches immediately.
      const parent1 = path.dirname(cand.dir)
      const parent2 = path.dirname(parent1)
      for (const fallbackParent of [parent1, parent2]) {
        if (isFilesystemRoot(fallbackParent)) continue
        try {
          if (!fs.statSync(fallbackParent).isDirectory()) continue
          const realFallback = fs.realpathSync(fallbackParent)
          // Never attach broad watchers directly to `~` (`realHome`); only watch
          // workspace ancestors or explicit `.openagents`/`.psionic`/etc. containers.
          if (realHome && realFallback === realHome) continue
          const baseName = path.basename(realFallback)
          const isContainer = SKILL_SUBDIRS.some((sub) => sub.startsWith(`${baseName}/`))
          if (workspaceAncestors.has(realFallback) || isContainer) {
            addWatchSpec(realFallback, false, true)
          }
          break
        } catch {
          // Try next parent
        }
      }
    }

    return {
      existingSkillRoots: existingRoots,
      watchSpecs: [...watchSpecsMap.values()]
    }
  }

  syncWatches(): void {
    if (this.disposed) return
    const { existingSkillRoots, watchSpecs } = this.computeWatchTargets()
    this.activeRoots = existingSkillRoots

    if (!this.watchFsEnabled) {
      return
    }

    const desiredKeys = new Set<string>()
    for (const spec of watchSpecs) {
      desiredKeys.add(spec.dir)
      if (this.watchers.has(spec.dir)) continue
      if (this.watchers.size >= this.maxWatchers) break

      const watcher = this.tryAttachFsWatcher(spec.dir, spec.recursive, spec.parentFilterOnly)
      if (watcher) {
        this.watchers.set(spec.dir, watcher)
      }
    }

    for (const [dir, existingWatcher] of [...this.watchers.entries()]) {
      if (!desiredKeys.has(dir)) {
        this.watchers.delete(dir)
        try {
          existingWatcher.removeAllListeners()
          existingWatcher.close()
        } catch {
          // Ignore close error
        }
      }
    }
  }

  private tryAttachFsWatcher(
    dirPath: string,
    preferRecursive: boolean,
    parentFilterOnly: boolean
  ): fs.FSWatcher | undefined {
    const onFsEvent = (_eventType: string, rawFilename: string | Buffer | null): void => {
      if (this.disposed) return
      const filename =
        typeof rawFilename === "string"
          ? rawFilename
          : Buffer.isBuffer(rawFilename)
            ? rawFilename.toString("utf8")
            : ""

      if (filename.length > 0) {
        const base = path.basename(filename)
        if (isTemporaryFsArtifact(base) || isSettingsOnlyArtifact(base)) {
          return
        }
        if (parentFilterOnly) {
          const firstSeg = filename.split(/[\\/]/)[0] ?? ""
          if (firstSeg.length > 0 && !SKILL_CONTAINER_DIR_NAMES.has(firstSeg)) {
            return
          }
        }
      }

      // Re-sync immediately when new skill subdirectories or roots appear so subsequent
      // file writes inside newly created folders are never missed.
      this.syncWatches()
      const resolvedPath = filename.length > 0 ? path.resolve(dirPath, filename) : dirPath
      this.notifyChange(resolvedPath)
    }

    const attachErrorCleanup = (w: fs.FSWatcher): fs.FSWatcher => {
      w.on("error", () => {
        if (this.watchers.get(dirPath) === w) {
          this.watchers.delete(dirPath)
        }
        try {
          w.close()
        } catch {
          // Ignore
        }
      })
      return w
    }

    if (preferRecursive) {
      try {
        return attachErrorCleanup(
          fs.watch(dirPath, { persistent: false, recursive: true }, onFsEvent)
        )
      } catch {
        // Recursive `fs.watch` is unsupported on some Linux kernels/platforms — fall back cleanly
      }
    }

    try {
      return attachErrorCleanup(fs.watch(dirPath, { persistent: false }, onFsEvent))
    } catch {
      // Directory vanished concurrently or hit OS watcher limit (`EMFILE`/`ENOSPC`)
      return undefined
    }
  }
}

export function createSkillsWatcher(options: SkillsWatcherOptions): SkillsWatcher {
  return new SkillsWatcher(options)
}

export const makeSkillsWatcherScoped = Effect.fn("SkillsWatcher.makeScoped")(function* (
  options: SkillsWatcherOptions
) {
  return yield* Effect.acquireRelease(
    Effect.sync(() => new SkillsWatcher(options)),
    (watcher) => Effect.sync(() => watcher.dispose())
  )
})

// ---------------------------------------------------------------------------
// Cached `SkillsRegistry` & Effect `SkillsRegistryService`
// ---------------------------------------------------------------------------

interface CachedSkillsDiscoveryEntry<THook> {
  readonly cwd: string
  readonly extraRoots: ReadonlyArray<string>
  readonly discovered: SkillDiscoveryResult<THook>
  readonly summaries: ReadonlyArray<SkillSummary>
}

export interface SkillsRegistryOptions<THook = unknown> {
  readonly defaultCwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly configDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly projectRootMarkers?: ReadonlyArray<string> | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedExtraDirs?: ReadonlyArray<string> | undefined
  readonly managedSettingsPath?: string | null | undefined
  readonly pluginRoots?: ReadonlyArray<string | PluginSkillRootInput> | undefined
  readonly includeBundled?: boolean | undefined
  readonly bundledSkills?: ReadonlyArray<DiscoveredSkillEntry<THook>> | undefined
  readonly parseHooks?: DiscoverSkillsOptions<THook>["parseHooks"]
  readonly debounceMs?: number | undefined
  readonly watchFs?: boolean | undefined
  readonly autoWatchOnList?: boolean | undefined
  readonly nowMs?: (() => number) | undefined
}

export class SkillsRegistry<THook = unknown> {
  private readonly options: SkillsRegistryOptions<THook>
  private readonly cache = new Map<string, CachedSkillsDiscoveryEntry<THook>>()
  private readonly extraRootsByCwd = new Map<string, ReadonlyArray<string>>()
  private readonly watchersByCwd = new Map<string, SkillsWatcher>()
  private readonly subscribers = new Set<(event: SkillsChangedEvent) => void>()
  private readonly nowMs: () => number
  private revision = 0
  private disposed = false

  constructor(options: SkillsRegistryOptions<THook> = {}) {
    this.options = options
    this.nowMs = options.nowMs ?? (() => Date.now())
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getCacheSize(): number {
    return this.cache.size
  }

  getWatcherCount(): number {
    let total = 0
    for (const w of this.watchersByCwd.values()) {
      total += w.getWatcherCount()
    }
    return total
  }

  resolveCanonicalCwd(cwd?: string | undefined): string {
    const raw =
      cwd && cwd.trim().length > 0
        ? cwd
        : this.options.defaultCwd && this.options.defaultCwd.trim().length > 0
          ? this.options.defaultCwd
          : process.cwd()
    return safeRealpathSync(path.resolve(raw))
  }

  getExtraRoots(cwd?: string | undefined): ReadonlyArray<string> {
    const canonicalCwd = this.resolveCanonicalCwd(cwd)
    return this.extraRootsByCwd.get(canonicalCwd) ?? []
  }

  onChanged(listener: (event: SkillsChangedEvent) => void): () => void {
    if (this.disposed) return () => {}
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }

  ensureWatcher(cwd?: string | undefined, extraRoots?: ReadonlyArray<string>): SkillsWatcher {
    const canonicalCwd = this.resolveCanonicalCwd(cwd)
    const configuredRoots = this.extraRootsByCwd.get(canonicalCwd) ?? []
    const effectiveRoots = normalizeExtraSkillRoots(
      extraRoots !== undefined ? [...configuredRoots, ...extraRoots] : configuredRoots,
      canonicalCwd,
      this.options.homeDir
    )

    const existing = this.watchersByCwd.get(canonicalCwd)
    if (existing && !existing.isDisposed()) {
      const prev = existing.getExtraRoots()
      if (
        prev.length !== effectiveRoots.length ||
        prev.some((r, idx) => r !== effectiveRoots[idx])
      ) {
        existing.setExtraRoots(effectiveRoots, { emit: false })
      }
      return existing
    }

    const watcher = new SkillsWatcher({
      cwd: canonicalCwd,
      extraRoots: effectiveRoots,
      homeDir: this.options.homeDir,
      configDir: this.options.configDir,
      env: this.options.env,
      projectRootMarkers: this.options.projectRootMarkers,
      adminSkillsDir: this.options.adminSkillsDir,
      managedExtraDirs: this.options.managedExtraDirs,
      managedSettingsPath: this.options.managedSettingsPath,
      pluginRoots: this.options.pluginRoots,
      debounceMs: this.options.debounceMs,
      watchFs: this.options.watchFs,
      nowMs: this.nowMs,
      onChanged: (watcherEvent) => {
        this.invalidateCwd(canonicalCwd)
        this.broadcast({
          cwd: canonicalCwd,
          roots: watcherEvent.roots,
          changedPath: watcherEvent.changedPath,
          timestamp: watcherEvent.timestamp
        })
      }
    })
    if (!this.disposed) {
      this.watchersByCwd.set(canonicalCwd, watcher)
    } else {
      watcher.dispose()
    }
    return watcher
  }

  discover(input: SkillsListInput = {}): SkillDiscoveryResult<THook> {
    return this.getOrComputeEntry(input).discovered
  }

  listSkills(input: SkillsListInput = {}): SkillsListResult {
    const entry = this.getOrComputeEntry(input)
    const skills =
      input.includeDisabled === true
        ? entry.summaries
        : entry.summaries.filter((s) => s.enabled)
    return {
      skills,
      warnings: entry.discovered.warnings,
      roots: entry.discovered.roots
    }
  }

  setExtraRoots(input: SetSkillExtraRootsInput): SetSkillExtraRootsResult {
    const canonicalCwd = this.resolveCanonicalCwd(input.cwd)
    const normalized = normalizeExtraSkillRoots(input.roots, canonicalCwd, this.options.homeDir)
    this.extraRootsByCwd.set(canonicalCwd, normalized)
    this.invalidateCwd(canonicalCwd)

    let activeRoots: ReadonlyArray<string> = normalized
    const existingWatcher = this.watchersByCwd.get(canonicalCwd)
    if (existingWatcher && !existingWatcher.isDisposed()) {
      existingWatcher.setExtraRoots(normalized, { emit: false })
      activeRoots = existingWatcher.getWatchedRoots()
    } else if (this.options.watchFs !== false && this.options.autoWatchOnList !== false) {
      const watcher = this.ensureWatcher(canonicalCwd, normalized)
      activeRoots = watcher.getWatchedRoots()
    } else {
      const refreshed = this.getOrComputeEntry({ cwd: canonicalCwd, forceReload: true })
      activeRoots = refreshed.discovered.roots
    }

    this.broadcast({
      cwd: canonicalCwd,
      roots: activeRoots,
      timestamp: this.nowMs()
    })

    return { roots: normalized }
  }

  writeConfigRule(
    input: Omit<
      WriteSkillConfigRuleInput,
      "homeDir" | "configDir" | "env" | "managedSettingsPath"
    > & {
      readonly homeDir?: string | undefined
      readonly configDir?: string | undefined
    }
  ): WriteSkillConfigRuleResult {
    const canonicalCwd = this.resolveCanonicalCwd(input.cwd)
    const result = writeSkillConfigRule({
      cwd: canonicalCwd,
      scope: input.scope,
      rule: input.rule,
      homeDir: input.homeDir ?? this.options.homeDir,
      configDir: input.configDir ?? this.options.configDir,
      env: this.options.env,
      managedSettingsPath: this.options.managedSettingsPath
    })

    if (input.scope === "user") {
      this.cache.clear()
    } else {
      this.invalidateCwd(canonicalCwd)
    }

    // Recompute effectiveEnabled against actual discovered skill metadata if present
    // (for example, bundled skills honoring `skills.bundled.enabled`).
    const refreshed = this.getOrComputeEntry({ cwd: canonicalCwd, forceReload: true })
    const cleanName = input.rule.name?.trim().toLowerCase()
    const cleanPath = input.rule.path?.trim()
      ? normalizeRulePathSelector(input.rule.path, input.homeDir ?? this.options.homeDir)
      : undefined
    const matched = refreshed.discovered.skills.find((s) => {
      if (cleanName && s.name.trim().toLowerCase() !== cleanName) return false
      if (cleanPath) {
        const sBase = normalizeRulePathSelector(
          s.skillPath,
          input.homeDir ?? this.options.homeDir
        )
        const rBase = s.realPath
          ? normalizeRulePathSelector(s.realPath, input.homeDir ?? this.options.homeDir)
          : undefined
        if (cleanPath !== sBase && cleanPath !== rBase) return false
      }
      return Boolean(cleanName || cleanPath)
    })

    const effectiveEnabled =
      matched !== undefined ? matched.enabled !== false : result.effectiveEnabled

    this.broadcast({
      cwd: canonicalCwd,
      roots: refreshed.discovered.roots,
      changedPath: result.writtenPath,
      timestamp: this.nowMs()
    })

    return {
      effectiveEnabled,
      writtenPath: result.writtenPath
    }
  }

  invalidateCwd(cwd?: string | undefined): void {
    const canonicalCwd = this.resolveCanonicalCwd(cwd)
    const prefix = `${canonicalCwd}\0`
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key)
      }
    }
  }

  invalidateAll(): void {
    this.cache.clear()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const watcher of this.watchersByCwd.values()) {
      watcher.dispose()
    }
    this.watchersByCwd.clear()
    this.cache.clear()
    this.extraRootsByCwd.clear()
    this.subscribers.clear()
  }

  private getOrComputeEntry(input: SkillsListInput): CachedSkillsDiscoveryEntry<THook> {
    const canonicalCwd = this.resolveCanonicalCwd(input.cwd)
    const configuredRoots = this.extraRootsByCwd.get(canonicalCwd) ?? []
    const effectiveExtraRoots = normalizeExtraSkillRoots(
      input.extraRoots !== undefined
        ? [...configuredRoots, ...input.extraRoots]
        : configuredRoots,
      canonicalCwd,
      this.options.homeDir
    )
    const cacheKey = buildSkillsCacheKey(canonicalCwd, effectiveExtraRoots)

    if (!this.disposed && this.options.watchFs !== false && this.options.autoWatchOnList !== false) {
      this.ensureWatcher(canonicalCwd, effectiveExtraRoots)
    }

    if (input.forceReload !== true) {
      const cached = this.cache.get(cacheKey)
      if (cached) return cached
    }

    const settingsLayers = loadLayeredSkillsSettings(canonicalCwd, {
      homeDir: this.options.homeDir,
      configDir: this.options.configDir,
      env: this.options.env,
      managedSettingsPath: this.options.managedSettingsPath
    })

    const discovered = discoverSkillsWithReport<THook>(canonicalCwd, {
      homeDir: this.options.homeDir,
      projectRootMarkers: this.options.projectRootMarkers,
      adminSkillsDir: this.options.adminSkillsDir,
      managedExtraDirs: this.options.managedExtraDirs,
      extraDirs: effectiveExtraRoots,
      pluginRoots: this.options.pluginRoots,
      settings: settingsLayers,
      includeDisabled: true,
      includeBundled: this.options.includeBundled ?? Boolean(this.options.bundledSkills),
      bundledSkills: this.options.bundledSkills,
      parseHooks: this.options.parseHooks
    })

    const summaries = discovered.skills.map((s) => toSkillSummary(s))
    const entry: CachedSkillsDiscoveryEntry<THook> = {
      cwd: canonicalCwd,
      extraRoots: effectiveExtraRoots,
      discovered,
      summaries
    }
    if (!this.disposed) {
      this.cache.set(cacheKey, entry)
    }
    return entry
  }

  private broadcast(partial: {
    readonly cwd: string
    readonly roots: ReadonlyArray<string>
    readonly changedPath?: string | undefined
    readonly timestamp: number
  }): SkillsChangedEvent {
    this.revision += 1
    const event: SkillsChangedEvent = {
      cwd: partial.cwd,
      roots: [...partial.roots],
      ...(partial.changedPath !== undefined ? { changedPath: partial.changedPath } : {}),
      timestamp: partial.timestamp,
      revision: this.revision
    }
    for (const listener of [...this.subscribers]) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber failures
      }
    }
    return event
  }
}

export function createSkillsRegistry<THook = unknown>(
  options: SkillsRegistryOptions<THook> = {}
): SkillsRegistry<THook> {
  return new SkillsRegistry<THook>(options)
}

export interface SkillsRegistryServiceShape {
  readonly listSkills: (input?: SkillsListInput) => Effect.Effect<SkillsListResult>
  readonly discover: (input?: SkillsListInput) => Effect.Effect<SkillDiscoveryResult<unknown>>
  readonly writeConfigRule: (
    input: WriteSkillConfigRuleInput
  ) => Effect.Effect<WriteSkillConfigRuleResult, SkillConfigWriteError>
  readonly setExtraRoots: (input: SetSkillExtraRootsInput) => Effect.Effect<SetSkillExtraRootsResult>
  readonly watch: (
    cwd?: string,
    extraRoots?: ReadonlyArray<string>
  ) => Effect.Effect<SkillsWatcher>
  readonly invalidate: (cwd?: string) => Effect.Effect<void>
  readonly changes: Stream.Stream<SkillsChangedEvent>
  readonly subscribeChanges: Effect.Effect<
    PubSub.Subscription<SkillsChangedEvent>,
    never,
    Scope.Scope
  >
  readonly addChangeListener: (listener: (event: SkillsChangedEvent) => void) => () => void
  readonly dispose: Effect.Effect<void>
}

export class SkillsRegistryService extends Context.Service<
  SkillsRegistryService,
  SkillsRegistryServiceShape
>()("@openagentsinc/agent/skills/SkillsRegistryService") {}

export const makeSkillsRegistryService = Effect.fn("SkillsRegistryService.make")(function* (
  options: SkillsRegistryOptions<unknown> = {}
) {
  const pubsub = yield* PubSub.unbounded<SkillsChangedEvent>()
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => new SkillsRegistry<unknown>(options)),
    (reg) =>
      Effect.sync(() => {
        reg.dispose()
      }).pipe(Effect.andThen(PubSub.shutdown(pubsub)), Effect.ignore)
  )

  registry.onChanged((event) => {
    PubSub.publishUnsafe(pubsub, event)
  })

  const listSkills = Effect.fn("SkillsRegistryService.listSkills")(function* (
    input: SkillsListInput = {}
  ) {
    return yield* Effect.sync(() => registry.listSkills(input))
  })

  const discover = Effect.fn("SkillsRegistryService.discover")(function* (
    input: SkillsListInput = {}
  ) {
    return yield* Effect.sync(() => registry.discover(input))
  })

  const writeConfigRuleEffect = Effect.fn("SkillsRegistryService.writeConfigRule")(function* (
    input: WriteSkillConfigRuleInput
  ) {
    return yield* Effect.try({
      try: () => registry.writeConfigRule(input),
      catch: (err) =>
        err instanceof SkillConfigWriteError
          ? err
          : new SkillConfigWriteError({
              scope: input.scope,
              message: err instanceof Error ? err.message : String(err)
            })
    })
  })

  const setExtraRoots = Effect.fn("SkillsRegistryService.setExtraRoots")(function* (
    input: SetSkillExtraRootsInput
  ) {
    return yield* Effect.sync(() => registry.setExtraRoots(input))
  })

  const watch = Effect.fn("SkillsRegistryService.watch")(function* (
    cwd?: string,
    extraRoots?: ReadonlyArray<string>
  ) {
    return yield* Effect.sync(() => registry.ensureWatcher(cwd, extraRoots))
  })

  const invalidate = Effect.fn("SkillsRegistryService.invalidate")(function* (cwd?: string) {
    yield* Effect.sync(() => {
      if (cwd !== undefined) {
        registry.invalidateCwd(cwd)
      } else {
        registry.invalidateAll()
      }
    })
  })

  const dispose = Effect.fn("SkillsRegistryService.dispose")(function* () {
    yield* Effect.sync(() => registry.dispose())
    yield* PubSub.shutdown(pubsub).pipe(Effect.ignore)
  })

  return SkillsRegistryService.of({
    listSkills,
    discover,
    writeConfigRule: writeConfigRuleEffect,
    setExtraRoots,
    watch,
    invalidate,
    changes: Stream.fromPubSub(pubsub),
    subscribeChanges: PubSub.subscribe(pubsub),
    addChangeListener: (listener) => registry.onChanged(listener),
    dispose: dispose()
  })
})

export const makeSkillsRegistryLayer = (
  options: SkillsRegistryOptions<unknown> = {}
): Layer.Layer<SkillsRegistryService> =>
  Layer.effect(SkillsRegistryService, makeSkillsRegistryService(options))
