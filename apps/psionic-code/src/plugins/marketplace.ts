/**
 * Layer 3 — Local, Git & HTTP Plugin Marketplace Registry, Manifest Validator,
 * and Persistent Install/Enable/Disable/Update Lifecycle Manager.
 *
 * State layout (under `<homeDir>/.openagents/psionic-code/plugins/`):
 *   - `<name>/plugin.json`              Enabled user-scope plugin directory
 *   - `.disabled/<name>/plugin.json`    Disabled user-scope plugin directory (skipped by loader.ts)
 *   - `plugins-state.json`              Atomic install/source/enablement metadata
 *   - `marketplaces.json`               Configured local, git, and HTTP marketplace registries
 *
 * Project-scope plugins live under `<cwd>/.openagents/plugins/` (with `.disabled/` sibling).
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { parseHookDefinitionsFromSettingsJson } from "../hooks/schema.ts"
import { atomicWriteFileWithBackup, withFileLockSync } from "../runtime/trust.ts"
import { safeRealpathSync } from "../skills/discovery.ts"
import {
  PLUGIN_MANIFEST_SCHEMA_VERSION,
  PluginManifestFromJson,
  PluginMcpServerSpecSchema,
  validatePluginName,
  type PluginManifest
} from "./schema.ts"

const execFileAsync = promisify(execFile)

export const MARKETPLACE_SCHEMA_VERSION = 1 as const
export const PLUGIN_STATE_SCHEMA_VERSION = 1 as const
const DISABLED_DIR_NAME = ".disabled"

export const PluginInstallScopeSchema = Schema.Literals(["user", "project"])
export type PluginInstallScope = typeof PluginInstallScopeSchema.Type

export const PluginSourceTypeSchema = Schema.Literals(["local", "git", "http", "marketplace"])
export type PluginSourceType = typeof PluginSourceTypeSchema.Type

export const MarketplacePluginCapabilitiesSchema = Schema.Struct({
  commands: Schema.optionalKey(Schema.Number),
  skills: Schema.optionalKey(Schema.Number),
  agents: Schema.optionalKey(Schema.Number),
  hooks: Schema.optionalKey(Schema.Number),
  mcpServers: Schema.optionalKey(Schema.Number),
  lspServers: Schema.optionalKey(Schema.Number),
  outputStyles: Schema.optionalKey(Schema.Number)
})
export type MarketplacePluginCapabilities = typeof MarketplacePluginCapabilitiesSchema.Type

export const MarketplacePluginEntrySchema = Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
  homepage: Schema.optionalKey(Schema.String),
  source: Schema.NonEmptyString,
  ref: Schema.optionalKey(Schema.String),
  subdir: Schema.optionalKey(Schema.String),
  sha256: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  capabilities: Schema.optionalKey(MarketplacePluginCapabilitiesSchema)
})
export type MarketplacePluginEntry = typeof MarketplacePluginEntrySchema.Type

export const MarketplaceRegistrySchema = Schema.Struct({
  schemaVersion: Schema.optionalKey(Schema.Number),
  name: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(Schema.String),
  plugins: Schema.Array(MarketplacePluginEntrySchema)
})
export type MarketplaceRegistry = typeof MarketplaceRegistrySchema.Type

const MarketplaceRegistryFromJson = Schema.fromJsonString(MarketplaceRegistrySchema)

export const ConfiguredMarketplaceSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  source: Schema.NonEmptyString,
  sourceType: Schema.Literals(["local", "git", "http"]),
  enabled: Schema.Boolean,
  addedAt: Schema.NonEmptyString,
  lastSyncedAt: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String)
})
export type ConfiguredMarketplace = typeof ConfiguredMarketplaceSchema.Type

export const MarketplacesConfigSchema = Schema.Struct({
  schemaVersion: Schema.Number,
  marketplaces: Schema.Array(ConfiguredMarketplaceSchema)
})
export type MarketplacesConfig = typeof MarketplacesConfigSchema.Type

const MarketplacesConfigFromJson = Schema.fromJsonString(MarketplacesConfigSchema)

export const InstalledPluginRecordSchema = Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  description: Schema.optionalKey(Schema.String),
  scope: PluginInstallScopeSchema,
  installDir: Schema.NonEmptyString,
  source: Schema.NonEmptyString,
  sourceType: PluginSourceTypeSchema,
  marketplace: Schema.optionalKey(Schema.String),
  ref: Schema.optionalKey(Schema.String),
  subdir: Schema.optionalKey(Schema.String),
  enabled: Schema.Boolean,
  installedAt: Schema.NonEmptyString,
  updatedAt: Schema.NonEmptyString,
  contentSha256: Schema.NonEmptyString
})
export type InstalledPluginRecord = typeof InstalledPluginRecordSchema.Type

export const PluginRegistryStateSchema = Schema.Struct({
  schemaVersion: Schema.Number,
  plugins: Schema.Record(Schema.String, InstalledPluginRecordSchema)
})
export type PluginRegistryState = typeof PluginRegistryStateSchema.Type

const PluginRegistryStateFromJson = Schema.fromJsonString(PluginRegistryStateSchema)

export interface PluginValidationIssue {
  readonly code: string
  readonly message: string
  readonly path?: string | undefined
}

export interface PluginManifestSummary {
  readonly commands: number
  readonly skills: number
  readonly agents: number
  readonly hooks: number
  readonly mcpServers: number
  readonly lspServers: number
  readonly outputStyles: number
}

export interface PluginValidationResult {
  readonly ok: boolean
  readonly pluginRoot: string
  readonly manifestPath: string
  readonly canonicalName?: string | undefined
  readonly manifest?: PluginManifest | undefined
  readonly contentSha256?: string | undefined
  readonly summary?: PluginManifestSummary | undefined
  readonly errors: ReadonlyArray<PluginValidationIssue>
  readonly warnings: ReadonlyArray<PluginValidationIssue>
}

export interface ListedPluginItem {
  readonly name: string
  readonly version: string
  readonly description: string
  readonly scope: PluginInstallScope
  readonly enabled: boolean
  readonly installDir: string
  readonly manifestPath: string
  readonly source: string
  readonly sourceType: PluginSourceType
  readonly marketplace?: string | undefined
  readonly ref?: string | undefined
  readonly subdir?: string | undefined
  readonly installedAt?: string | undefined
  readonly updatedAt?: string | undefined
  readonly contentSha256?: string | undefined
  readonly valid: boolean
  readonly errors: ReadonlyArray<string>
  readonly summary?: PluginManifestSummary | undefined
}

export interface DiscoveredMarketplacePlugin {
  readonly marketplace: string
  readonly entry: MarketplacePluginEntry
  readonly installed: boolean
  readonly installedVersion?: string | undefined
  readonly enabled?: boolean | undefined
  readonly updateAvailable: boolean
}

export interface PluginExecFileResult {
  readonly stdout: string
  readonly stderr: string
}

export type PluginExecFileFn = (
  file: string,
  args: ReadonlyArray<string>,
  options?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined }
) => Promise<PluginExecFileResult>

export interface PluginMarketplaceOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly execFileImpl?: PluginExecFileFn | undefined
}

export interface InstallPluginOptions extends PluginMarketplaceOptions {
  readonly scope?: PluginInstallScope | undefined
  readonly marketplace?: string | undefined
  readonly ref?: string | undefined
  readonly subdir?: string | undefined
  readonly force?: boolean | undefined
}

export interface InstallPluginResult {
  readonly ok: boolean
  readonly record?: InstalledPluginRecord | undefined
  readonly validation?: PluginValidationResult | undefined
  readonly error?: string | undefined
}

export interface UninstallPluginResult {
  readonly ok: boolean
  readonly name: string
  readonly scope?: PluginInstallScope | undefined
  readonly removedDir?: string | undefined
  readonly error?: string | undefined
}

export interface TogglePluginResult {
  readonly ok: boolean
  readonly name: string
  readonly scope?: PluginInstallScope | undefined
  readonly enabled?: boolean | undefined
  readonly changed?: boolean | undefined
  readonly installDir?: string | undefined
  readonly error?: string | undefined
}

export interface UpdatePluginItemResult {
  readonly name: string
  readonly scope: PluginInstallScope
  readonly ok: boolean
  readonly updated: boolean
  readonly previousVersion?: string | undefined
  readonly nextVersion?: string | undefined
  readonly error?: string | undefined
}

// ---------------------------------------------------------------------------
// Path & State Helpers
// ---------------------------------------------------------------------------

export function resolvePluginsRootDir(options: {
  readonly scope?: PluginInstallScope | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
} = {}): string {
  const scope = options.scope ?? "user"
  if (scope === "project") {
    return path.join(path.resolve(options.cwd ?? process.cwd()), ".openagents", "plugins")
  }
  return path.join(path.resolve(options.homeDir ?? os.homedir()), ".openagents", "psionic-code", "plugins")
}

export function resolveDisabledPluginsDir(options: {
  readonly scope?: PluginInstallScope | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
} = {}): string {
  return path.join(resolvePluginsRootDir(options), DISABLED_DIR_NAME)
}

export function resolvePluginStateFilePath(homeDir: string = os.homedir()): string {
  return path.join(
    path.resolve(homeDir),
    ".openagents",
    "psionic-code",
    "plugins",
    "plugins-state.json"
  )
}

export function resolveMarketplacesConfigPath(homeDir: string = os.homedir()): string {
  return path.join(
    path.resolve(homeDir),
    ".openagents",
    "psionic-code",
    "plugins",
    "marketplaces.json"
  )
}

function stateKeyFor(scope: PluginInstallScope, canonicalName: string, cwd?: string): string {
  if (scope === "project") {
    const projectRoot = safeRealpathSync(path.resolve(cwd ?? process.cwd()))
    return `project:${projectRoot}:${canonicalName}`
  }
  return `user:${canonicalName}`
}

export function readPluginRegistryState(homeDir: string = os.homedir()): PluginRegistryState {
  const filePath = resolvePluginStateFilePath(homeDir)
  if (!fs.existsSync(filePath)) {
    return { schemaVersion: PLUGIN_STATE_SCHEMA_VERSION, plugins: {} }
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(PluginRegistryStateFromJson)(raw)
    if (Option.isSome(decoded)) {
      return decoded.value
    }
  } catch {
    // Fall back to empty state on unreadable file
  }
  return { schemaVersion: PLUGIN_STATE_SCHEMA_VERSION, plugins: {} }
}

export function savePluginRegistryState(
  state: PluginRegistryState,
  homeDir: string = os.homedir()
): PluginRegistryState {
  const filePath = resolvePluginStateFilePath(homeDir)
  return withFileLockSync(filePath, () => {
    const encoded = Schema.decodeSync(PluginRegistryStateSchema)(state)
    atomicWriteFileWithBackup(filePath, `${JSON.stringify(encoded, null, 2)}\n`)
    return encoded
  })
}

export function readMarketplacesConfig(homeDir: string = os.homedir()): MarketplacesConfig {
  const filePath = resolveMarketplacesConfigPath(homeDir)
  if (!fs.existsSync(filePath)) {
    return { schemaVersion: MARKETPLACE_SCHEMA_VERSION, marketplaces: [] }
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(MarketplacesConfigFromJson)(raw)
    if (Option.isSome(decoded)) {
      return decoded.value
    }
  } catch {
    // Fall back to empty marketplaces config
  }
  return { schemaVersion: MARKETPLACE_SCHEMA_VERSION, marketplaces: [] }
}

export function saveMarketplacesConfig(
  config: MarketplacesConfig,
  homeDir: string = os.homedir()
): MarketplacesConfig {
  const filePath = resolveMarketplacesConfigPath(homeDir)
  return withFileLockSync(filePath, () => {
    const encoded = Schema.decodeSync(MarketplacesConfigSchema)(config)
    atomicWriteFileWithBackup(filePath, `${JSON.stringify(encoded, null, 2)}\n`)
    return encoded
  })
}

// ---------------------------------------------------------------------------
// Manifest & Path-Confinement Validation
// ---------------------------------------------------------------------------

function resolveConfinedPath(pluginRealRoot: string, relPath: string): string | undefined {
  if (path.isAbsolute(relPath)) return undefined
  if (relPath.includes("\0")) return undefined
  const candidate = path.resolve(pluginRealRoot, relPath)
  const realCandidate = safeRealpathSync(candidate)
  if (
    realCandidate !== pluginRealRoot &&
    !realCandidate.startsWith(`${pluginRealRoot}${path.sep}`)
  ) {
    return undefined
  }
  return realCandidate
}

function summarizeManifest(manifest: PluginManifest): PluginManifestSummary {
  const hooks = manifest.hooks
    ? parseHookDefinitionsFromSettingsJson(JSON.stringify({ hooks: manifest.hooks }), "plugin")
        .length
    : 0
  const mcpCount = manifest.mcpServers
    ? Array.isArray(manifest.mcpServers)
      ? manifest.mcpServers.length
      : Object.keys(manifest.mcpServers).length
    : 0
  return {
    commands: manifest.commands?.length ?? 0,
    skills: manifest.skills?.length ?? 0,
    agents: manifest.agents?.length ?? 0,
    hooks,
    mcpServers: mcpCount,
    lspServers: manifest.lspServers?.length ?? 0,
    outputStyles: manifest.outputStyles?.length ?? 0
  }
}

/**
 * Validate a plugin directory or `plugin.json` file against `PluginManifestSchema`,
 * Unicode homograph / traversal name guards, path confinement rules, and declared
 * asset references.
 */
export function validatePluginDirectory(targetPath: string): PluginValidationResult {
  const resolvedTarget = path.resolve(targetPath)
  let pluginRoot = resolvedTarget
  let manifestPath = path.join(resolvedTarget, "plugin.json")

  try {
    if (fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isFile()) {
      manifestPath = resolvedTarget
      pluginRoot = path.dirname(resolvedTarget)
    }
  } catch {
    // Handled below
  }

  const errors: Array<PluginValidationIssue> = []
  const warnings: Array<PluginValidationIssue> = []

  if (!fs.existsSync(manifestPath)) {
    errors.push({
      code: "missing_manifest",
      message: `Plugin manifest not found at '${manifestPath}'.`,
      path: manifestPath
    })
    return { ok: false, pluginRoot, manifestPath, errors, warnings }
  }

  let rawJson: string
  try {
    rawJson = fs.readFileSync(manifestPath, "utf8")
  } catch (err) {
    errors.push({
      code: "read_error",
      message: `Failed to read '${manifestPath}': ${err instanceof Error ? err.message : String(err)}`,
      path: manifestPath
    })
    return { ok: false, pluginRoot, manifestPath, errors, warnings }
  }

  const contentSha256 = crypto.createHash("sha256").update(rawJson).digest("hex")
  const decoded = Schema.decodeOption(PluginManifestFromJson)(rawJson)
  if (Option.isNone(decoded)) {
    errors.push({
      code: "invalid_manifest",
      message: `Malformed plugin.json schema in '${manifestPath}' (requires non-empty 'name' and 'version' plus valid optional sections).`,
      path: manifestPath
    })
    return { ok: false, pluginRoot, manifestPath, contentSha256, errors, warnings }
  }

  const manifest = decoded.value
  if (
    manifest.schemaVersion !== undefined &&
    manifest.schemaVersion > PLUGIN_MANIFEST_SCHEMA_VERSION
  ) {
    errors.push({
      code: "unsupported_schema_version",
      message: `Unsupported schemaVersion ${manifest.schemaVersion} (max supported: ${PLUGIN_MANIFEST_SCHEMA_VERSION}).`,
      path: manifestPath
    })
  }

  const nameCheck = validatePluginName(manifest.name)
  if (!nameCheck.ok) {
    errors.push({
      code: "invalid_name",
      message: nameCheck.reason,
      path: manifestPath
    })
  }

  const canonicalName = nameCheck.ok ? nameCheck.canonicalName : undefined
  const pluginRealRoot = safeRealpathSync(pluginRoot)

  const checkRelPath = (rel: string, section: string): void => {
    const confined = resolveConfinedPath(pluginRealRoot, rel)
    if (!confined) {
      errors.push({
        code: "path_escape",
        message: `Declared ${section} path '${rel}' escapes plugin root '${pluginRealRoot}'.`,
        path: rel
      })
      return
    }
    if (!fs.existsSync(confined)) {
      warnings.push({
        code: "missing_asset",
        message: `Declared ${section} path '${rel}' does not exist on disk.`,
        path: rel
      })
    }
  }

  for (const cmd of manifest.commands ?? []) {
    if (typeof cmd === "string") {
      checkRelPath(cmd, "command")
    } else if (cmd.file) {
      checkRelPath(cmd.file, `command '${cmd.name}'`)
    } else if (!cmd.prompt) {
      errors.push({
        code: "invalid_command",
        message: `Command '${cmd.name}' must declare either 'file' or 'prompt'.`
      })
    }
  }

  for (const rel of manifest.skills ?? []) {
    checkRelPath(rel, "skill")
  }
  for (const rel of manifest.agents ?? []) {
    checkRelPath(rel, "agent")
  }
  for (const rel of manifest.outputStyles ?? []) {
    checkRelPath(rel, "outputStyle")
  }

  if (manifest.mcpServers && !Array.isArray(manifest.mcpServers)) {
    for (const [serverName, rawObj] of Object.entries(manifest.mcpServers)) {
      const candidate = { ...rawObj, name: rawObj["name"] ?? serverName }
      const serverDecoded = Schema.decodeUnknownOption(PluginMcpServerSpecSchema)(candidate)
      if (Option.isNone(serverDecoded)) {
        errors.push({
          code: "invalid_mcp_server",
          message: `MCP server '${serverName}' has invalid configuration.`
        })
      } else if (!serverDecoded.value.command && !serverDecoded.value.url) {
        errors.push({
          code: "invalid_mcp_server",
          message: `MCP server '${serverName}' must specify either 'command' or 'url'.`
        })
      }
    }
  } else if (Array.isArray(manifest.mcpServers)) {
    for (const srv of manifest.mcpServers) {
      if (!srv.command && !srv.url) {
        errors.push({
          code: "invalid_mcp_server",
          message: `MCP server '${srv.name}' must specify either 'command' or 'url'.`
        })
      }
    }
  }

  for (const lsp of manifest.lspServers ?? []) {
    const cmd = lsp.command.trim()
    const isRelative =
      !path.isAbsolute(cmd) &&
      (cmd.startsWith(".") || cmd.includes("/") || cmd.includes("\\"))
    if (isRelative) {
      const confined = resolveConfinedPath(pluginRealRoot, cmd)
      if (!confined) {
        errors.push({
          code: "path_escape",
          message: `LSP server '${lsp.id}' command '${lsp.command}' escapes plugin root.`,
          path: lsp.command
        })
      } else if (!fs.existsSync(confined)) {
        warnings.push({
          code: "missing_asset",
          message: `LSP server '${lsp.id}' binary '${lsp.command}' does not exist on disk.`,
          path: lsp.command
        })
      }
    }
    if (lsp.extensions.length === 0) {
      errors.push({
        code: "invalid_lsp_server",
        message: `LSP server '${lsp.id}' must declare at least one file extension.`
      })
    }
  }

  const summary = summarizeManifest(manifest)
  return {
    ok: errors.length === 0,
    pluginRoot: pluginRealRoot,
    manifestPath,
    ...(canonicalName !== undefined ? { canonicalName } : {}),
    manifest,
    contentSha256,
    summary,
    errors,
    warnings
  }
}

// ---------------------------------------------------------------------------
// Source Classification & Remote Fetch / Git / Archive Helpers
// ---------------------------------------------------------------------------

function defaultExecFile(
  file: string,
  args: ReadonlyArray<string>,
  options?: { readonly cwd?: string | undefined; readonly timeoutMs?: number | undefined }
): Promise<PluginExecFileResult> {
  return execFileAsync(file, [...args], {
    cwd: options?.cwd,
    timeout: options?.timeoutMs ?? 60_000,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  })
}

export function classifyPluginSource(
  source: string
): "local" | "git" | "http" | "marketplace-ref" {
  const trimmed = source.trim()
  if (
    trimmed.startsWith("git+") ||
    trimmed.startsWith("git@") ||
    trimmed.startsWith("ssh://") ||
    /\.git(?:[#?].*)?$/i.test(trimmed)
  ) {
    return "git"
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return "http"
  }
  if (trimmed.startsWith("file://")) {
    return "local"
  }
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    return "local"
  }
  if (fs.existsSync(path.resolve(trimmed))) {
    return "local"
  }
  return "marketplace-ref"
}

function classifyMarketplaceSource(source: string): "local" | "git" | "http" {
  const kind = classifyPluginSource(source)
  if (kind === "git") return "git"
  if (kind === "http") return "http"
  return "local"
}

function stripGitPrefix(raw: string): {
  readonly url: string
  readonly ref?: string | undefined
  readonly subdir?: string | undefined
} {
  let clean = raw.trim()
  if (clean.startsWith("git+")) {
    clean = clean.slice("git+".length)
  }
  let subdir: string | undefined
  const doubleColonIdx = clean.indexOf("::")
  if (doubleColonIdx > 0) {
    subdir = clean.slice(doubleColonIdx + 2).trim()
    clean = clean.slice(0, doubleColonIdx)
  }
  let ref: string | undefined
  const hashIdx = clean.indexOf("#")
  if (hashIdx > 0) {
    ref = clean.slice(hashIdx + 1).trim()
    clean = clean.slice(0, hashIdx)
  }
  return {
    url: clean,
    ...(ref ? { ref } : {}),
    ...(subdir ? { subdir } : {})
  }
}

function resolveFileUrlOrPath(raw: string, baseDir?: string): string {
  if (raw.startsWith("file://")) {
    return new URL(raw).pathname
  }
  if (path.isAbsolute(raw)) return raw
  return path.resolve(baseDir ?? process.cwd(), raw)
}

function copyDirectoryConfined(srcRoot: string, destDir: string): void {
  const realSrcRoot = safeRealpathSync(srcRoot)
  fs.mkdirSync(destDir, { recursive: true })

  const copyRecursive = (currentSrc: string, currentDest: string): void => {
    const entries = fs.readdirSync(currentSrc, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === ".DS_Store") continue
      const srcPath = path.join(currentSrc, entry.name)
      const destPath = path.join(currentDest, entry.name)

      if (entry.isSymbolicLink()) {
        const realTarget = safeRealpathSync(srcPath)
        if (
          realTarget !== realSrcRoot &&
          !realTarget.startsWith(`${realSrcRoot}${path.sep}`)
        ) {
          throw new Error(`Refusing to copy symlink '${entry.name}' escaping plugin root.`)
        }
        const stat = fs.statSync(realTarget)
        if (stat.isDirectory()) {
          fs.mkdirSync(destPath, { recursive: true })
          copyRecursive(realTarget, destPath)
        } else if (stat.isFile()) {
          fs.copyFileSync(realTarget, destPath)
        }
      } else if (entry.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true })
        copyRecursive(srcPath, destPath)
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, destPath)
      }
    }
  }

  copyRecursive(realSrcRoot, destDir)
}

function hashDirectoryContents(rootDir: string): string {
  const hash = crypto.createHash("sha256")
  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === ".DS_Store") continue
      const full = path.join(dir, entry.name)
      const rel = path.relative(rootDir, full).replace(/\\/g, "/")
      if (entry.isDirectory()) {
        hash.update(`dir:${rel}\n`)
        walk(full)
      } else if (entry.isFile()) {
        hash.update(`file:${rel}\n`)
        hash.update(fs.readFileSync(full))
      }
    }
  }
  walk(rootDir)
  return hash.digest("hex")
}

function compareSemverLoose(a: string, b: string): number {
  const parse = (v: string): readonly [number, number, number] | undefined => {
    const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(v.trim())
    if (!m) return undefined
    return [
      Number.parseInt(m[1]!, 10),
      Number.parseInt(m[2]!, 10),
      m[3] ? Number.parseInt(m[3], 10) : 0
    ]
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return a.localeCompare(b)
  if (pa[0] !== pb[0]) return pa[0] - pb[0]
  if (pa[1] !== pb[1]) return pa[1] - pb[1]
  return pa[2] - pb[2]
}

// ---------------------------------------------------------------------------
// Marketplace Registry Loading & Management
// ---------------------------------------------------------------------------

export function listMarketplaces(
  options: { readonly homeDir?: string | undefined } = {}
): ReadonlyArray<ConfiguredMarketplace> {
  return readMarketplacesConfig(options.homeDir).marketplaces
}

export function addMarketplace(
  name: string,
  source: string,
  options: {
    readonly homeDir?: string | undefined
    readonly cwd?: string | undefined
    readonly description?: string | undefined
  } = {}
): { readonly ok: true; readonly marketplace: ConfiguredMarketplace } | { readonly ok: false; readonly error: string } {
  const nameCheck = validatePluginName(name)
  if (!nameCheck.ok) {
    return { ok: false, error: `Invalid marketplace name '${name}': ${nameCheck.reason}` }
  }
  const trimmedSource = source.trim()
  if (trimmedSource.length === 0) {
    return { ok: false, error: "Marketplace source must be non-empty." }
  }
  const sourceType = classifyMarketplaceSource(trimmedSource)
  const normalizedSource =
    sourceType === "local" ? resolveFileUrlOrPath(trimmedSource, options.cwd) : trimmedSource

  const config = readMarketplacesConfig(options.homeDir)
  const now = new Date().toISOString()
  const entry: ConfiguredMarketplace = {
    name: nameCheck.canonicalName,
    source: normalizedSource,
    sourceType,
    enabled: true,
    addedAt: now,
    ...(options.description ? { description: options.description } : {})
  }
  const filtered = config.marketplaces.filter((m) => m.name !== nameCheck.canonicalName)
  saveMarketplacesConfig(
    {
      schemaVersion: MARKETPLACE_SCHEMA_VERSION,
      marketplaces: [...filtered, entry].sort((a, b) => a.name.localeCompare(b.name))
    },
    options.homeDir
  )
  return { ok: true, marketplace: entry }
}

export function removeMarketplace(
  name: string,
  options: { readonly homeDir?: string | undefined } = {}
): { readonly ok: boolean; readonly error?: string | undefined } {
  const clean = name.trim().toLowerCase()
  const config = readMarketplacesConfig(options.homeDir)
  const next = config.marketplaces.filter((m) => m.name !== clean)
  if (next.length === config.marketplaces.length) {
    return { ok: false, error: `Marketplace '${name}' is not configured.` }
  }
  saveMarketplacesConfig(
    {
      schemaVersion: MARKETPLACE_SCHEMA_VERSION,
      marketplaces: next
    },
    options.homeDir
  )
  return { ok: true }
}

export async function loadMarketplaceRegistry(
  source: string,
  options: PluginMarketplaceOptions = {}
): Promise<
  | { readonly ok: true; readonly registry: MarketplaceRegistry; readonly baseLocation: string }
  | { readonly ok: false; readonly error: string }
> {
  const sourceType = classifyMarketplaceSource(source)
  const fetchFn = options.fetchImpl ?? fetch
  const execFn = options.execFileImpl ?? defaultExecFile

  let rawJson: string
  let baseLocation: string

  if (sourceType === "local") {
    const resolved = resolveFileUrlOrPath(source, options.cwd)
    let jsonPath = resolved
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      jsonPath = path.join(resolved, "marketplace.json")
      baseLocation = resolved
    } else {
      baseLocation = path.dirname(resolved)
    }
    if (!fs.existsSync(jsonPath)) {
      return { ok: false, error: `Marketplace registry not found at '${jsonPath}'.` }
    }
    try {
      rawJson = fs.readFileSync(jsonPath, "utf8")
    } catch (err) {
      return {
        ok: false,
        error: `Failed to read marketplace registry '${jsonPath}': ${err instanceof Error ? err.message : String(err)}`
      }
    }
  } else if (sourceType === "http") {
    let parsedUrl: URL
    try {
      parsedUrl = new URL(source)
    } catch {
      return { ok: false, error: `Invalid marketplace URL '${source}'.` }
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return { ok: false, error: `Unsupported marketplace URL protocol '${parsedUrl.protocol}'.` }
    }
    const targetUrl = parsedUrl.pathname.endsWith(".json")
      ? parsedUrl.href
      : `${parsedUrl.href.replace(/\/+$/, "")}/marketplace.json`
    baseLocation = targetUrl.replace(/\/[^/]*$/, "")
    try {
      const res = await fetchFn(targetUrl, {
        headers: { Accept: "application/json", "User-Agent": "PsionicCode/0.2" }
      })
      if (!res.ok) {
        return {
          ok: false,
          error: `Marketplace HTTP fetch failed (${res.status} ${res.statusText}) for '${targetUrl}'.`
        }
      }
      rawJson = await res.text()
    } catch (err) {
      return {
        ok: false,
        error: `Failed to fetch marketplace '${targetUrl}': ${err instanceof Error ? err.message : String(err)}`
      }
    }
  } else {
    const gitSpec = stripGitPrefix(source)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-mkt-"))
    try {
      const cloneArgs = ["clone", "--depth", "1"]
      if (gitSpec.ref) {
        cloneArgs.push("--branch", gitSpec.ref)
      }
      cloneArgs.push(gitSpec.url, tmpDir)
      await execFn("git", cloneArgs, { timeoutMs: 60_000 })
      const registryDir = gitSpec.subdir ? path.join(tmpDir, gitSpec.subdir) : tmpDir
      const jsonPath = path.join(registryDir, "marketplace.json")
      if (!fs.existsSync(jsonPath)) {
        return { ok: false, error: `Git marketplace '${gitSpec.url}' does not contain marketplace.json.` }
      }
      rawJson = fs.readFileSync(jsonPath, "utf8")
      baseLocation = gitSpec.url
    } catch (err) {
      return {
        ok: false,
        error: `Failed to clone git marketplace '${gitSpec.url}': ${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  const decoded = Schema.decodeOption(MarketplaceRegistryFromJson)(rawJson)
  if (Option.isNone(decoded)) {
    return { ok: false, error: `Invalid marketplace.json schema at '${source}'.` }
  }
  const registry = decoded.value
  if (
    registry.schemaVersion !== undefined &&
    registry.schemaVersion > MARKETPLACE_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      error: `Unsupported marketplace schemaVersion ${registry.schemaVersion} (max supported: ${MARKETPLACE_SCHEMA_VERSION}).`
    }
  }

  for (const plugin of registry.plugins) {
    const nameCheck = validatePluginName(plugin.name)
    if (!nameCheck.ok) {
      return {
        ok: false,
        error: `Marketplace '${registry.name}' contains invalid plugin name '${plugin.name}': ${nameCheck.reason}`
      }
    }
  }

  return { ok: true, registry, baseLocation }
}

export async function discoverMarketplacePlugins(
  options: PluginMarketplaceOptions & {
    readonly marketplace?: string | undefined
    readonly query?: string | undefined
  } = {}
): Promise<{
  readonly plugins: ReadonlyArray<DiscoveredMarketplacePlugin>
  readonly errors: ReadonlyArray<{ readonly marketplace: string; readonly error: string }>
}> {
  const configured = listMarketplaces({ homeDir: options.homeDir }).filter(
    (m) =>
      m.enabled &&
      (!options.marketplace || m.name === options.marketplace.trim().toLowerCase())
  )
  const installedList = listInstalledPlugins({
    cwd: options.cwd,
    homeDir: options.homeDir
  })
  const installedByName = new Map(installedList.map((p) => [p.name, p]))
  const q = options.query?.trim().toLowerCase()

  const plugins: Array<DiscoveredMarketplacePlugin> = []
  const errors: Array<{ readonly marketplace: string; readonly error: string }> = []

  for (const mkt of configured) {
    const loaded = await loadMarketplaceRegistry(mkt.source, options)
    if (!loaded.ok) {
      errors.push({ marketplace: mkt.name, error: loaded.error })
      continue
    }
    for (const entry of loaded.registry.plugins) {
      const canonical = entry.name.trim().toLowerCase()
      if (q && q.length > 0) {
        const hay = `${canonical} ${entry.description ?? ""} ${(entry.tags ?? []).join(" ")}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      const existing = installedByName.get(canonical)
      const updateAvailable = Boolean(
        existing && compareSemverLoose(entry.version, existing.version) > 0
      )
      plugins.push({
        marketplace: mkt.name,
        entry,
        installed: existing !== undefined,
        ...(existing ? { installedVersion: existing.version, enabled: existing.enabled } : {}),
        updateAvailable
      })
    }
  }

  plugins.sort((a, b) => a.entry.name.localeCompare(b.entry.name) || a.marketplace.localeCompare(b.marketplace))
  return { plugins, errors }
}

// ---------------------------------------------------------------------------
// Installed Plugin Discovery & Lifecycle (List / Install / Uninstall / Toggle / Update)
// ---------------------------------------------------------------------------

function scanScopePluginDirs(
  scope: PluginInstallScope,
  options: { readonly cwd?: string | undefined; readonly homeDir?: string | undefined }
): ReadonlyArray<{
  readonly dirName: string
  readonly pluginDir: string
  readonly enabled: boolean
}> {
  const out: Array<{ readonly dirName: string; readonly pluginDir: string; readonly enabled: boolean }> = []
  const rootDir = resolvePluginsRootDir({ scope, cwd: options.cwd, homeDir: options.homeDir })
  const disabledDir = resolveDisabledPluginsDir({ scope, cwd: options.cwd, homeDir: options.homeDir })

  const scan = (baseDir: string, enabled: boolean): void => {
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.name === DISABLED_DIR_NAME) continue
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const pluginDir = path.join(baseDir, entry.name)
      const manifestPath = path.join(pluginDir, "plugin.json")
      if (!fs.existsSync(manifestPath)) continue
      out.push({ dirName: entry.name, pluginDir, enabled })
    }
  }

  scan(rootDir, true)
  scan(disabledDir, false)
  return out
}

/**
 * List all installed plugins across user and/or project scopes (including both
 * enabled plugins in `<pluginsRoot>/<name>` and disabled plugins in `<pluginsRoot>/.disabled/<name>`).
 */
export function listInstalledPlugins(options: {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly scope?: PluginInstallScope | undefined
  readonly enabledFilter?: boolean | undefined
} = {}): ReadonlyArray<ListedPluginItem> {
  const homeDir = options.homeDir ?? os.homedir()
  const cwd = options.cwd ?? process.cwd()
  const state = readPluginRegistryState(homeDir)
  const scopes: ReadonlyArray<PluginInstallScope> = options.scope
    ? [options.scope]
    : ["user", "project"]

  const items: Array<ListedPluginItem> = []
  const seen = new Set<string>()

  for (const scope of scopes) {
    const discovered = scanScopePluginDirs(scope, { cwd, homeDir })
    for (const d of discovered) {
      const validation = validatePluginDirectory(d.pluginDir)
      const name = validation.canonicalName ?? d.dirName.toLowerCase()
      const key = stateKeyFor(scope, name, cwd)
      if (seen.has(key)) continue
      seen.add(key)

      const rec = state.plugins[key]
      const enabled = d.enabled
      if (options.enabledFilter !== undefined && enabled !== options.enabledFilter) {
        continue
      }

      items.push({
        name,
        version: validation.manifest?.version ?? rec?.version ?? "0.0.0",
        description: validation.manifest?.description ?? rec?.description ?? "",
        scope,
        enabled,
        installDir: d.pluginDir,
        manifestPath: validation.manifestPath,
        source: rec?.source ?? d.pluginDir,
        sourceType: rec?.sourceType ?? "local",
        ...(rec?.marketplace !== undefined ? { marketplace: rec.marketplace } : {}),
        ...(rec?.ref !== undefined ? { ref: rec.ref } : {}),
        ...(rec?.subdir !== undefined ? { subdir: rec.subdir } : {}),
        ...(rec?.installedAt !== undefined ? { installedAt: rec.installedAt } : {}),
        ...(rec?.updatedAt !== undefined ? { updatedAt: rec.updatedAt } : {}),
        ...(validation.contentSha256 !== undefined ? { contentSha256: validation.contentSha256 } : {}),
        valid: validation.ok,
        errors: validation.errors.map((e) => e.message),
        ...(validation.summary !== undefined ? { summary: validation.summary } : {})
      })
    }
  }

  items.sort((a, b) => a.name.localeCompare(b.name) || a.scope.localeCompare(b.scope))
  return items
}

async function stageSourceToTempDir(
  source: string,
  sourceType: "local" | "git" | "http",
  options: {
    readonly cwd?: string | undefined
    readonly ref?: string | undefined
    readonly subdir?: string | undefined
    readonly expectedSha256?: string | undefined
    readonly fetchImpl: typeof fetch
    readonly execFileImpl: PluginExecFileFn
  }
): Promise<
  | { readonly ok: true; readonly stagedPluginDir: string; readonly cleanupDir: string }
  | { readonly ok: false; readonly error: string }
> {
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-plugin-stage-"))
  try {
    if (sourceType === "local") {
      const resolved = resolveFileUrlOrPath(source, options.cwd)
      const targetDir = options.subdir ? path.resolve(resolved, options.subdir) : resolved
      if (!fs.existsSync(targetDir)) {
        fs.rmSync(stagingRoot, { recursive: true, force: true })
        return { ok: false, error: `Plugin source path '${targetDir}' does not exist.` }
      }
      const stat = fs.statSync(targetDir)
      if (stat.isFile() && path.basename(targetDir) === "plugin.json") {
        copyDirectoryConfined(path.dirname(targetDir), stagingRoot)
      } else if (stat.isDirectory()) {
        copyDirectoryConfined(targetDir, stagingRoot)
      } else {
        fs.rmSync(stagingRoot, { recursive: true, force: true })
        return { ok: false, error: `Plugin source '${targetDir}' must be a directory or plugin.json file.` }
      }
      return { ok: true, stagedPluginDir: stagingRoot, cleanupDir: stagingRoot }
    }

    if (sourceType === "git") {
      const gitSpec = stripGitPrefix(source)
      const ref = options.ref ?? gitSpec.ref
      const subdir = options.subdir ?? gitSpec.subdir
      const cloneDir = path.join(stagingRoot, "repo")
      const cloneArgs = ["clone", "--depth", "1"]
      if (ref) {
        cloneArgs.push("--branch", ref)
      }
      cloneArgs.push(gitSpec.url, cloneDir)
      await options.execFileImpl("git", cloneArgs, { timeoutMs: 60_000 })
      const resolvedSub = subdir ? resolveConfinedPath(safeRealpathSync(cloneDir), subdir) : cloneDir
      if (!resolvedSub || !fs.existsSync(resolvedSub)) {
        fs.rmSync(stagingRoot, { recursive: true, force: true })
        return { ok: false, error: `Subdirectory '${subdir ?? ""}' not found inside git repository '${gitSpec.url}'.` }
      }
      const cleanCopy = path.join(stagingRoot, "plugin")
      copyDirectoryConfined(resolvedSub, cleanCopy)
      return { ok: true, stagedPluginDir: cleanCopy, cleanupDir: stagingRoot }
    }

    // HTTP/HTTPS source: supports direct `plugin.json` OR `.tar.gz`/`.tgz` tarball
    let parsedUrl: URL
    try {
      parsedUrl = new URL(source)
    } catch {
      fs.rmSync(stagingRoot, { recursive: true, force: true })
      return { ok: false, error: `Invalid HTTP plugin URL '${source}'.` }
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      fs.rmSync(stagingRoot, { recursive: true, force: true })
      return { ok: false, error: `Unsupported URL protocol '${parsedUrl.protocol}'.` }
    }

    const res = await options.fetchImpl(parsedUrl.href, {
      headers: { "User-Agent": "PsionicCode/0.2" }
    })
    if (!res.ok) {
      fs.rmSync(stagingRoot, { recursive: true, force: true })
      return {
        ok: false,
        error: `HTTP download failed (${res.status} ${res.statusText}) for '${parsedUrl.href}'.`
      }
    }
    const bytes = Buffer.from(await res.arrayBuffer())
    if (options.expectedSha256) {
      const actualSha = crypto.createHash("sha256").update(bytes).digest("hex")
      if (actualSha.toLowerCase() !== options.expectedSha256.trim().toLowerCase()) {
        fs.rmSync(stagingRoot, { recursive: true, force: true })
        return {
          ok: false,
          error: `SHA-256 checksum mismatch for '${parsedUrl.href}' (expected ${options.expectedSha256}, got ${actualSha}).`
        }
      }
    }

    const lowerPath = parsedUrl.pathname.toLowerCase()
    if (lowerPath.endsWith(".json") || (res.headers.get("content-type") ?? "").includes("json")) {
      const pluginDir = path.join(stagingRoot, "plugin")
      fs.mkdirSync(pluginDir, { recursive: true })
      fs.writeFileSync(path.join(pluginDir, "plugin.json"), bytes)
      return { ok: true, stagedPluginDir: pluginDir, cleanupDir: stagingRoot }
    }

    if (lowerPath.endsWith(".tar.gz") || lowerPath.endsWith(".tgz")) {
      const archivePath = path.join(stagingRoot, "plugin.tar.gz")
      const extractDir = path.join(stagingRoot, "extract")
      fs.mkdirSync(extractDir, { recursive: true })
      fs.writeFileSync(archivePath, bytes)

      // Inspect tar listing first to reject path traversal entries before extraction
      const listRes = await options.execFileImpl("tar", ["-tzf", archivePath], { timeoutMs: 30_000 })
      const archiveEntries = listRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      for (const entryPath of archiveEntries) {
        if (
          entryPath.startsWith("/") ||
          entryPath.includes("..") ||
          entryPath.startsWith("\\")
        ) {
          fs.rmSync(stagingRoot, { recursive: true, force: true })
          return {
            ok: false,
            error: `Refusing to extract archive with unsafe path entry '${entryPath}'.`
          }
        }
      }

      await options.execFileImpl("tar", ["-xzf", archivePath, "-C", extractDir], { timeoutMs: 30_000 })

      let pluginRoot = extractDir
      if (options.subdir) {
        const sub = resolveConfinedPath(safeRealpathSync(extractDir), options.subdir)
        if (!sub || !fs.existsSync(sub)) {
          fs.rmSync(stagingRoot, { recursive: true, force: true })
          return { ok: false, error: `Subdirectory '${options.subdir}' not found in archive.` }
        }
        pluginRoot = sub
      } else if (!fs.existsSync(path.join(extractDir, "plugin.json"))) {
        // Support single top-level directory wrapping inside tarballs (e.g. `my-plugin-1.0.0/plugin.json`)
        const children = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory())
        if (children.length === 1 && fs.existsSync(path.join(extractDir, children[0]!.name, "plugin.json"))) {
          pluginRoot = path.join(extractDir, children[0]!.name)
        }
      }

      const cleanCopy = path.join(stagingRoot, "plugin")
      copyDirectoryConfined(pluginRoot, cleanCopy)
      return { ok: true, stagedPluginDir: cleanCopy, cleanupDir: stagingRoot }
    }

    fs.rmSync(stagingRoot, { recursive: true, force: true })
    return {
      ok: false,
      error: `Unsupported HTTP plugin artifact '${parsedUrl.href}'. Expected a plugin.json URL or .tar.gz/.tgz archive.`
    }
  } catch (err) {
    fs.rmSync(stagingRoot, { recursive: true, force: true })
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

function resolveMarketplaceEntrySource(
  entrySource: string,
  baseLocation: string
): { readonly resolvedSource: string; readonly sourceType: "local" | "git" | "http" } {
  const kind = classifyPluginSource(entrySource)
  if (kind === "git") {
    return { resolvedSource: entrySource, sourceType: "git" }
  }
  if (kind === "http") {
    return { resolvedSource: entrySource, sourceType: "http" }
  }
  if (/^https?:\/\//i.test(baseLocation)) {
    const cleanRel = entrySource.replace(/^\.\/+/, "")
    return {
      resolvedSource: `${baseLocation.replace(/\/+$/, "")}/${cleanRel}`,
      sourceType: "http"
    }
  }
  if (classifyMarketplaceSource(baseLocation) === "git") {
    return {
      resolvedSource: `${baseLocation}::${entrySource}`,
      sourceType: "git"
    }
  }
  return {
    resolvedSource: resolveFileUrlOrPath(entrySource, baseLocation),
    sourceType: "local"
  }
}

/**
 * Install a plugin from a local directory, git URL, HTTP(S) archive/manifest URL,
 * or configured marketplace (`<name>` or `<name>@<marketplace>`).
 */
export async function installPlugin(
  spec: string,
  options: InstallPluginOptions = {}
): Promise<InstallPluginResult> {
  const trimmedSpec = spec.trim()
  if (trimmedSpec.length === 0) {
    return { ok: false, error: "Plugin source or name must be non-empty." }
  }

  const scope: PluginInstallScope = options.scope ?? "user"
  const homeDir = options.homeDir ?? os.homedir()
  const cwd = options.cwd ?? process.cwd()
  const fetchImpl = options.fetchImpl ?? fetch
  const execFileImpl = options.execFileImpl ?? defaultExecFile

  let sourceType: PluginSourceType
  let downloadType: "local" | "git" | "http"
  let resolvedSource: string
  let marketplaceName: string | undefined = options.marketplace
  let ref = options.ref
  let subdir = options.subdir
  let expectedSha256: string | undefined

  const initialKind = classifyPluginSource(trimmedSpec)
  if (initialKind === "marketplace-ref" || options.marketplace) {
    let lookupName = trimmedSpec
    if (!marketplaceName && trimmedSpec.includes("@")) {
      const atIdx = trimmedSpec.lastIndexOf("@")
      lookupName = trimmedSpec.slice(0, atIdx).trim()
      marketplaceName = trimmedSpec.slice(atIdx + 1).trim()
    }
    const nameCheck = validatePluginName(lookupName)
    if (!nameCheck.ok) {
      return { ok: false, error: `Invalid plugin name '${lookupName}': ${nameCheck.reason}` }
    }

    const configured = listMarketplaces({ homeDir }).filter(
      (m) =>
        m.enabled &&
        (!marketplaceName || m.name === marketplaceName.toLowerCase())
    )
    if (configured.length === 0) {
      return {
        ok: false,
        error: marketplaceName
          ? `Marketplace '${marketplaceName}' is not configured. Add it with 'psionic-code plugin marketplace add ${marketplaceName} <source>'.`
          : `Plugin '${lookupName}' not found locally and no plugin marketplaces are configured.`
      }
    }

    let found: {
      readonly marketplace: string
      readonly entry: MarketplacePluginEntry
      readonly baseLocation: string
    } | undefined
    const loadErrors: Array<string> = []

    for (const mkt of configured) {
      const loaded = await loadMarketplaceRegistry(mkt.source, {
        cwd,
        homeDir,
        fetchImpl,
        execFileImpl
      })
      if (!loaded.ok) {
        loadErrors.push(`${mkt.name}: ${loaded.error}`)
        continue
      }
      const match = loaded.registry.plugins.find(
        (p) => p.name.trim().toLowerCase() === nameCheck.canonicalName
      )
      if (match) {
        found = { marketplace: mkt.name, entry: match, baseLocation: loaded.baseLocation }
        break
      }
    }

    if (!found) {
      const detail = loadErrors.length > 0 ? ` (${loadErrors.join("; ")})` : ""
      return {
        ok: false,
        error: `Plugin '${nameCheck.canonicalName}' not found in configured marketplaces${detail}.`
      }
    }

    const mapped = resolveMarketplaceEntrySource(found.entry.source, found.baseLocation)
    sourceType = "marketplace"
    downloadType = mapped.sourceType
    resolvedSource = mapped.resolvedSource
    marketplaceName = found.marketplace
    ref = ref ?? found.entry.ref
    subdir = subdir ?? found.entry.subdir
    expectedSha256 = found.entry.sha256
  } else {
    sourceType = initialKind
    downloadType = initialKind
    resolvedSource =
      initialKind === "local" ? resolveFileUrlOrPath(trimmedSpec, cwd) : trimmedSpec
  }

  const staged = await stageSourceToTempDir(resolvedSource, downloadType, {
    cwd,
    ref,
    subdir,
    expectedSha256,
    fetchImpl,
    execFileImpl
  })
  if (!staged.ok) {
    return { ok: false, error: staged.error }
  }

  try {
    const validation = validatePluginDirectory(staged.stagedPluginDir)
    if (!validation.ok || !validation.canonicalName || !validation.manifest) {
      return {
        ok: false,
        validation,
        error: `Plugin validation failed: ${validation.errors.map((e) => e.message).join("; ")}`
      }
    }

    const canonicalName = validation.canonicalName
    const pluginsRoot = resolvePluginsRootDir({ scope, cwd, homeDir })
    const disabledRoot = resolveDisabledPluginsDir({ scope, cwd, homeDir })
    const enabledDest = path.join(pluginsRoot, canonicalName)
    const disabledDest = path.join(disabledRoot, canonicalName)

    const existingEnabled = fs.existsSync(enabledDest)
    const existingDisabled = fs.existsSync(disabledDest)
    if ((existingEnabled || existingDisabled) && options.force !== true) {
      return {
        ok: false,
        validation,
        error: `Plugin '${canonicalName}' is already installed in ${scope} scope. Pass --force to overwrite or run 'psionic-code plugin update ${canonicalName}'.`
      }
    }

    const keepDisabled = existingDisabled && !existingEnabled && options.force === true
    const finalDest = keepDisabled ? disabledDest : enabledDest
    fs.mkdirSync(path.dirname(finalDest), { recursive: true })
    if (existingEnabled) fs.rmSync(enabledDest, { recursive: true, force: true })
    if (existingDisabled) fs.rmSync(disabledDest, { recursive: true, force: true })

    copyDirectoryConfined(staged.stagedPluginDir, finalDest)

    const now = new Date().toISOString()
    const state = readPluginRegistryState(homeDir)
    const key = stateKeyFor(scope, canonicalName, cwd)
    const prev = state.plugins[key]
    const contentSha256 = hashDirectoryContents(finalDest)

    const record: InstalledPluginRecord = {
      name: canonicalName,
      version: validation.manifest.version,
      ...(validation.manifest.description !== undefined
        ? { description: validation.manifest.description }
        : {}),
      scope,
      installDir: finalDest,
      source: sourceType === "marketplace" ? `${canonicalName}@${marketplaceName}` : resolvedSource,
      sourceType,
      ...(marketplaceName !== undefined ? { marketplace: marketplaceName } : {}),
      ...(ref !== undefined ? { ref } : {}),
      ...(subdir !== undefined ? { subdir } : {}),
      enabled: !keepDisabled,
      installedAt: prev?.installedAt ?? now,
      updatedAt: now,
      contentSha256
    }

    savePluginRegistryState(
      {
        schemaVersion: PLUGIN_STATE_SCHEMA_VERSION,
        plugins: {
          ...state.plugins,
          [key]: record
        }
      },
      homeDir
    )

    return { ok: true, record, validation }
  } finally {
    fs.rmSync(staged.cleanupDir, { recursive: true, force: true })
  }
}

function locateInstalledPlugin(
  rawName: string,
  options: {
    readonly scope?: PluginInstallScope | undefined
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  }
):
  | {
      readonly ok: true
      readonly canonicalName: string
      readonly scope: PluginInstallScope
      readonly enabledDir: string
      readonly disabledDir: string
      readonly currentlyEnabled: boolean
      readonly currentDir: string
    }
  | { readonly ok: false; readonly error: string } {
  const nameCheck = validatePluginName(rawName)
  if (!nameCheck.ok) {
    return { ok: false, error: `Invalid plugin name '${rawName}': ${nameCheck.reason}` }
  }
  const canonicalName = nameCheck.canonicalName
  const scopes: ReadonlyArray<PluginInstallScope> = options.scope
    ? [options.scope]
    : ["user", "project"]

  for (const scope of scopes) {
    const enabledDir = path.join(
      resolvePluginsRootDir({ scope, cwd: options.cwd, homeDir: options.homeDir }),
      canonicalName
    )
    const disabledDir = path.join(
      resolveDisabledPluginsDir({ scope, cwd: options.cwd, homeDir: options.homeDir }),
      canonicalName
    )
    if (fs.existsSync(enabledDir)) {
      return {
        ok: true,
        canonicalName,
        scope,
        enabledDir,
        disabledDir,
        currentlyEnabled: true,
        currentDir: enabledDir
      }
    }
    if (fs.existsSync(disabledDir)) {
      return {
        ok: true,
        canonicalName,
        scope,
        enabledDir,
        disabledDir,
        currentlyEnabled: false,
        currentDir: disabledDir
      }
    }
  }

  return {
    ok: false,
    error: `Plugin '${canonicalName}' is not installed${options.scope ? ` in ${options.scope} scope` : ""}.`
  }
}

export function uninstallPlugin(
  name: string,
  options: {
    readonly scope?: PluginInstallScope | undefined
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  } = {}
): UninstallPluginResult {
  const homeDir = options.homeDir ?? os.homedir()
  const cwd = options.cwd ?? process.cwd()
  const located = locateInstalledPlugin(name, { scope: options.scope, cwd, homeDir })
  if (!located.ok) {
    return { ok: false, name, error: located.error }
  }

  fs.rmSync(located.currentDir, { recursive: true, force: true })

  const state = readPluginRegistryState(homeDir)
  const key = stateKeyFor(located.scope, located.canonicalName, cwd)
  if (key in state.plugins) {
    const nextPlugins = { ...state.plugins }
    delete nextPlugins[key]
    savePluginRegistryState(
      {
        schemaVersion: PLUGIN_STATE_SCHEMA_VERSION,
        plugins: nextPlugins
      },
      homeDir
    )
  }

  return {
    ok: true,
    name: located.canonicalName,
    scope: located.scope,
    removedDir: located.currentDir
  }
}

export function setPluginEnabled(
  name: string,
  enabled: boolean,
  options: {
    readonly scope?: PluginInstallScope | undefined
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  } = {}
): TogglePluginResult {
  const homeDir = options.homeDir ?? os.homedir()
  const cwd = options.cwd ?? process.cwd()
  const located = locateInstalledPlugin(name, { scope: options.scope, cwd, homeDir })
  if (!located.ok) {
    return { ok: false, name, error: located.error }
  }

  const targetDir = enabled ? located.enabledDir : located.disabledDir
  const changed = located.currentlyEnabled !== enabled
  if (changed) {
    fs.mkdirSync(path.dirname(targetDir), { recursive: true })
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true })
    }
    fs.renameSync(located.currentDir, targetDir)
  }

  const state = readPluginRegistryState(homeDir)
  const key = stateKeyFor(located.scope, located.canonicalName, cwd)
  const existing = state.plugins[key]
  const validation = validatePluginDirectory(targetDir)
  const now = new Date().toISOString()

  const updatedRecord: InstalledPluginRecord = {
    name: located.canonicalName,
    version: validation.manifest?.version ?? existing?.version ?? "0.0.0",
    ...(validation.manifest?.description !== undefined
      ? { description: validation.manifest.description }
      : existing?.description !== undefined
        ? { description: existing.description }
        : {}),
    scope: located.scope,
    installDir: targetDir,
    source: existing?.source ?? targetDir,
    sourceType: existing?.sourceType ?? "local",
    ...(existing?.marketplace !== undefined ? { marketplace: existing.marketplace } : {}),
    ...(existing?.ref !== undefined ? { ref: existing.ref } : {}),
    ...(existing?.subdir !== undefined ? { subdir: existing.subdir } : {}),
    enabled,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    contentSha256: existing?.contentSha256 ?? validation.contentSha256 ?? hashDirectoryContents(targetDir)
  }

  savePluginRegistryState(
    {
      schemaVersion: PLUGIN_STATE_SCHEMA_VERSION,
      plugins: {
        ...state.plugins,
        [key]: updatedRecord
      }
    },
    homeDir
  )

  return {
    ok: true,
    name: located.canonicalName,
    scope: located.scope,
    enabled,
    changed,
    installDir: targetDir
  }
}

export function enablePlugin(
  name: string,
  options: {
    readonly scope?: PluginInstallScope | undefined
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  } = {}
): TogglePluginResult {
  return setPluginEnabled(name, true, options)
}

export function disablePlugin(
  name: string,
  options: {
    readonly scope?: PluginInstallScope | undefined
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  } = {}
): TogglePluginResult {
  return setPluginEnabled(name, false, options)
}

/**
 * Update one installed plugin (by name) or all installed plugins (when `name` is omitted)
 * from their recorded source or marketplace entry while preserving enabled/disabled state.
 */
export async function updatePlugins(
  name: string | undefined,
  options: PluginMarketplaceOptions & {
    readonly scope?: PluginInstallScope | undefined
  } = {}
): Promise<ReadonlyArray<UpdatePluginItemResult>> {
  const homeDir = options.homeDir ?? os.homedir()
  const cwd = options.cwd ?? process.cwd()
  const installed = listInstalledPlugins({
    cwd,
    homeDir,
    scope: options.scope
  })
  const state = readPluginRegistryState(homeDir)

  const targets =
    name !== undefined
      ? installed.filter((p) => p.name === name.trim().toLowerCase())
      : installed

  if (name !== undefined && targets.length === 0) {
    return [
      {
        name,
        scope: options.scope ?? "user",
        ok: false,
        updated: false,
        error: `Plugin '${name}' is not installed${options.scope ? ` in ${options.scope} scope` : ""}.`
      }
    ]
  }

  const results: Array<UpdatePluginItemResult> = []

  for (const item of targets) {
    const key = stateKeyFor(item.scope, item.name, cwd)
    const rec = state.plugins[key]
    if (!rec) {
      results.push({
        name: item.name,
        scope: item.scope,
        ok: false,
        updated: false,
        previousVersion: item.version,
        error: `Plugin '${item.name}' was installed manually without recorded source metadata.`
      })
      continue
    }

    const prevSha = rec.contentSha256
    const prevVersion = item.version
    const installRes = await installPlugin(rec.source, {
      cwd,
      homeDir,
      env: options.env,
      scope: item.scope,
      marketplace: rec.marketplace,
      ref: rec.ref,
      subdir: rec.subdir,
      force: true,
      fetchImpl: options.fetchImpl,
      execFileImpl: options.execFileImpl
    })

    if (!installRes.ok || !installRes.record) {
      results.push({
        name: item.name,
        scope: item.scope,
        ok: false,
        updated: false,
        previousVersion: prevVersion,
        error: installRes.error ?? "Update failed."
      })
      continue
    }

    const changed =
      installRes.record.version !== prevVersion || installRes.record.contentSha256 !== prevSha
    results.push({
      name: item.name,
      scope: item.scope,
      ok: true,
      updated: changed,
      previousVersion: prevVersion,
      nextVersion: installRes.record.version
    })
  }

  return results
}
