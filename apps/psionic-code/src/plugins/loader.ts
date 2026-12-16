/**
 * Layer 3 — 3-Layer Declarative Plugin Loader, Versioned Manifest Cache,
 * Path-Confinement Guard, and Managed Allowlist/Denylist Policy Enforcement.
 *
 * Discovery layers (lowest -> highest precedence):
 *   1. User:    `<homeDir>/.openagents/psionic-code/plugins/<name>/plugin.json`
 *   2. Project: `<cwd>/.openagents/plugins/<name>/plugin.json` (trusted workspaces only)
 *   3. Managed: `<managedDir>/plugins/<name>/plugin.json` (plus explicit `managedPluginDirs`)
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type {
  DiscoveredLocalMcpServer,
  DiscoveredMcpVariable
} from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  parseCustomAgentProfileFile,
  type CustomAgentProfile
} from "../agents/customProfiles.ts"
import {
  parseHookDefinitionsFromSettingsJson,
  type HookDefinition
} from "../hooks/schema.ts"
import {
  parseOutputStyleFile,
  type OutputStyleDefinition
} from "../outputStyles/loader.ts"
import {
  normalizeFrontmatterString,
  parseSkillFile,
  parseYamlFrontmatter,
  safeRealpathSync,
  type DiscoveredCustomCommand,
  type DiscoveredSkillEntry
} from "../skills/discovery.ts"
import { createStdioLspBackend } from "../tools/lspStdioClient.ts"
import type { ExternalLspBackend, SessionLspBridge } from "../tools/lspTools.ts"
import {
  PLUGIN_MANIFEST_SCHEMA_VERSION,
  PluginManagedPolicySchema,
  PluginManifestFromJson,
  PluginMcpServerSpecSchema,
  validatePluginName,
  type PluginCommandSpec,
  type PluginLayerName,
  type PluginLspServerSpec,
  type PluginManagedPolicy,
  type PluginManifest,
  type PluginMcpServerSpec
} from "./schema.ts"

const PLUGIN_LAYER_RANK: Readonly<Record<PluginLayerName, number>> = {
  user: 1,
  project: 2,
  managed: 3
}

export type PluginRejectionCode =
  | "invalid_name"
  | "invalid_manifest"
  | "unsupported_schema_version"
  | "path_escape"
  | "disabled_by_policy"
  | "denied_by_policy"
  | "not_in_allowlist"
  | "read_error"

export interface RejectedPluginRecord {
  readonly name: string
  readonly layer: PluginLayerName
  readonly manifestPath: string
  readonly code: PluginRejectionCode
  readonly reason: string
}

export interface ResolvedPluginLspServer {
  readonly id: string
  readonly pluginName: string
  readonly pluginRootDir: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly extensions: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly initializationOptions?: Readonly<Record<string, unknown>> | undefined
  readonly spec: PluginLspServerSpec
}

export interface CreatePluginLspBackendsOptions {
  readonly requestTimeoutMs?: number | undefined
  readonly diagnosticsWaitMs?: number | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
}

export interface LoadedPluginBundle {
  readonly name: string
  readonly version: string
  readonly description: string
  readonly layer: PluginLayerName
  readonly rootDir: string
  readonly manifestPath: string
  readonly contentSha256: string
  readonly cached: boolean
  readonly commands: ReadonlyArray<DiscoveredCustomCommand>
  readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  readonly agents: ReadonlyArray<CustomAgentProfile>
  readonly namespacedCommands: ReadonlyArray<DiscoveredCustomCommand>
  readonly namespacedSkills: ReadonlyArray<DiscoveredSkillEntry>
  readonly namespacedAgents: ReadonlyArray<CustomAgentProfile>
  readonly hooks: ReadonlyArray<HookDefinition>
  readonly mcpServers: ReadonlyArray<DiscoveredLocalMcpServer>
  readonly lspServers: ReadonlyArray<PluginLspServerSpec>
  readonly resolvedLspServers: ReadonlyArray<ResolvedPluginLspServer>
  readonly outputStyles: ReadonlyArray<OutputStyleDefinition>
}

export interface PluginLoadResult {
  readonly cacheVersion: number
  readonly plugins: ReadonlyArray<LoadedPluginBundle>
  readonly rejected: ReadonlyArray<RejectedPluginRecord>
  readonly commands: ReadonlyArray<DiscoveredCustomCommand>
  readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  readonly agents: ReadonlyArray<CustomAgentProfile>
  readonly namespacedCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
  readonly namespacedSkills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  readonly namespacedAgents?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly hooks: ReadonlyArray<HookDefinition>
  readonly mcpServers: ReadonlyArray<DiscoveredLocalMcpServer>
  readonly lspServers: ReadonlyArray<PluginLspServerSpec>
  readonly resolvedLspServers?: ReadonlyArray<ResolvedPluginLspServer> | undefined
  readonly outputStyles: ReadonlyArray<OutputStyleDefinition>
}

interface CachedPluginEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly contentSha256: string
  readonly manifestVersion: string
  readonly strictNamespacing: boolean
  readonly bundle: LoadedPluginBundle
}

/**
 * Versioned manifest cache avoiding redundant JSON/Schema parsing when a
 * plugin's `plugin.json` mtime, size, version, and SHA-256 hash are unchanged.
 */
export class PluginManifestCache {
  private readonly entries = new Map<string, CachedPluginEntry>()
  private version = 0

  getVersion(): number {
    return this.version
  }

  bumpVersion(): number {
    this.version += 1
    return this.version
  }

  get(
    realManifestPath: string,
    mtimeMs: number,
    size: number,
    contentSha256: string,
    strictNamespacing: boolean = false
  ): LoadedPluginBundle | undefined {
    const hit = this.entries.get(realManifestPath)
    if (!hit) return undefined
    if (
      hit.mtimeMs === mtimeMs &&
      hit.size === size &&
      hit.contentSha256 === contentSha256 &&
      hit.strictNamespacing === strictNamespacing
    ) {
      return { ...hit.bundle, cached: true }
    }
    return undefined
  }

  set(
    realManifestPath: string,
    meta: {
      readonly mtimeMs: number
      readonly size: number
      readonly contentSha256: string
      readonly manifestVersion: string
      readonly strictNamespacing?: boolean | undefined
    },
    bundle: LoadedPluginBundle
  ): void {
    this.entries.set(realManifestPath, {
      mtimeMs: meta.mtimeMs,
      size: meta.size,
      contentSha256: meta.contentSha256,
      manifestVersion: meta.manifestVersion,
      strictNamespacing: meta.strictNamespacing === true,
      bundle
    })
  }

  invalidate(realManifestPath?: string): void {
    if (realManifestPath !== undefined) {
      this.entries.delete(realManifestPath)
    } else {
      this.entries.clear()
    }
    this.version += 1
  }

  size(): number {
    return this.entries.size
  }
}

export interface LoadPluginsOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly managedSettingsPath?: string | undefined
  readonly managedPluginDirs?: ReadonlyArray<string> | undefined
  readonly managedPolicy?: PluginManagedPolicy | undefined
  readonly rawManagedPolicyBlock?: Readonly<Record<string, unknown>> | undefined
  readonly cache?: PluginManifestCache | undefined
  readonly bypassCache?: boolean | undefined
  /**
   * When `true`, strictly enforce `plugin:item` namespacing on all plugin-contributed
   * commands, skills, and agents (never emitting flat un-namespaced names).
   * Note: `namespacedCommands`, `namespacedSkills`, and `namespacedAgents` are always populated.
   */
  readonly strictNamespacing?: boolean | undefined
}

/**
 * Canonicalize a plugin-contributed command, skill, or agent identifier into strict
 * `<plugin>:<item>` form.
 *
 * - Idempotent when `rawItemName` already starts with `<plugin>:`.
 * - Prevents cross-plugin namespace spoofing by stripping any foreign `<otherPlugin>:` prefix
 *   and enforcing `<plugin>:<leaf>`.
 */
export function formatPluginNamespacedId(pluginName: string, rawItemName: string): string {
  const cleanPlugin = pluginName.trim().toLowerCase()
  const cleanRaw = rawItemName.trim().toLowerCase()
  const prefix = `${cleanPlugin}:`
  if (cleanRaw.startsWith(prefix)) {
    const rest = cleanRaw.slice(prefix.length).replace(/^:+/, "")
    return rest.length > 0 ? `${cleanPlugin}:${rest}` : cleanPlugin
  }
  const colonIdx = cleanRaw.lastIndexOf(":")
  const leaf = colonIdx >= 0 ? cleanRaw.slice(colonIdx + 1).trim() : cleanRaw
  return leaf.length > 0 ? `${cleanPlugin}:${leaf}` : cleanPlugin
}

export function parsePluginNamespacedId(
  id: string
): { readonly pluginName: string; readonly itemName: string } | undefined {
  const clean = id.trim().toLowerCase()
  const colonIdx = clean.indexOf(":")
  if (colonIdx <= 0 || colonIdx === clean.length - 1) return undefined
  const pluginName = clean.slice(0, colonIdx)
  const itemName = clean.slice(colonIdx + 1)
  if (!validatePluginName(pluginName).ok || itemName.length === 0) return undefined
  return { pluginName, itemName }
}

export function isStrictPluginNamespacedId(pluginName: string, id: string): boolean {
  const parsed = parsePluginNamespacedId(id)
  if (!parsed) return false
  return parsed.pluginName === pluginName.trim().toLowerCase() && parsed.itemName.length > 0
}

function matchesPolicyPattern(pattern: string, pluginName: string): boolean {
  const cleanPat = pattern.trim().toLowerCase()
  const cleanName = pluginName.trim().toLowerCase()
  if (cleanPat.length === 0) return false
  if (cleanPat === "*") return true
  if (!cleanPat.includes("*") && !cleanPat.includes("?")) {
    return cleanPat === cleanName
  }
  let regexSrc = "^"
  for (let i = 0; i < cleanPat.length; i += 1) {
    const ch = cleanPat[i]!
    if (ch === "*") regexSrc += ".*"
    else if (ch === "?") regexSrc += "."
    else if (/[.+^${}()|[\]\\]/.test(ch)) regexSrc += `\\${ch}`
    else regexSrc += ch
  }
  regexSrc += "$"
  return new RegExp(regexSrc).test(cleanName)
}

export function extractPluginManagedPolicy(
  rawManagedPolicyBlock: Readonly<Record<string, unknown>> | undefined
): PluginManagedPolicy | undefined {
  if (!rawManagedPolicyBlock) return undefined
  const pluginsField = rawManagedPolicyBlock["plugins"]
  if (typeof pluginsField === "object" && pluginsField !== null && !Array.isArray(pluginsField)) {
    const decoded = Schema.decodeUnknownOption(PluginManagedPolicySchema)(pluginsField)
    if (Option.isSome(decoded)) return decoded.value
  }
  const allowlist = Array.isArray(rawManagedPolicyBlock["allowedPlugins"])
    ? rawManagedPolicyBlock["allowedPlugins"].filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0
      )
    : undefined
  const denylist = Array.isArray(rawManagedPolicyBlock["deniedPlugins"])
    ? rawManagedPolicyBlock["deniedPlugins"].filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0
      )
    : undefined
  const disabled =
    typeof rawManagedPolicyBlock["disablePlugins"] === "boolean"
      ? rawManagedPolicyBlock["disablePlugins"]
      : undefined
  if (allowlist === undefined && denylist === undefined && disabled === undefined) {
    return undefined
  }
  return {
    ...(allowlist !== undefined ? { allowlist } : {}),
    ...(denylist !== undefined ? { denylist } : {}),
    ...(disabled !== undefined ? { disabled } : {})
  }
}

function resolveConfinedPluginPath(
  pluginRealRoot: string,
  relPath: string
): string | undefined {
  if (path.isAbsolute(relPath)) return undefined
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

function collectPluginCommands(
  pluginName: string,
  pluginRealRoot: string,
  specs: ReadonlyArray<string | PluginCommandSpec> | undefined
): ReadonlyArray<DiscoveredCustomCommand> {
  if (!specs || specs.length === 0) return []
  const out: Array<DiscoveredCustomCommand> = []
  const seen = new Set<string>()

  const loadCommandMdFile = (filePath: string, overrideName?: string, overrideDesc?: string, overrideHint?: string): void => {
    try {
      const content = fs.readFileSync(filePath, "utf8").trim()
      if (content.length === 0) return
      const { frontmatter, body } = parseYamlFrontmatter(content)
      const cmdName = (
        overrideName ??
        normalizeFrontmatterString(frontmatter["name"]) ??
        path.basename(filePath, ".md")
      )
        .trim()
        .toLowerCase()
      if (cmdName.length === 0 || seen.has(cmdName)) return
      const desc =
        overrideDesc ??
        normalizeFrontmatterString(frontmatter["description"]) ??
        body
          .split("\n")
          .map((l) => l.replace(/^#+\s*/, "").trim())
          .find((l) => l.length > 0) ??
        `Run plugin command /${cmdName}`
      const argumentHint =
        overrideHint ??
        normalizeFrontmatterString(frontmatter["argument-hint"]) ??
        normalizeFrontmatterString(frontmatter["argumentHint"])
      seen.add(cmdName)
      out.push({
        name: cmdName,
        description: desc.slice(0, 72),
        filePath,
        scope: "plugin",
        pluginName,
        ...(argumentHint !== undefined ? { argumentHint } : {})
      })
    } catch {
      // Skip unreadable command file
    }
  }

  for (const spec of specs) {
    if (typeof spec === "string") {
      const resolved = resolveConfinedPluginPath(pluginRealRoot, spec)
      if (!resolved || !fs.existsSync(resolved)) continue
      const stat = fs.statSync(resolved)
      if (stat.isDirectory()) {
        const entries = fs.readdirSync(resolved, { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const e of entries) {
          if (!e.name.endsWith(".md")) continue
          const target = resolveConfinedPluginPath(pluginRealRoot, path.join(spec, e.name))
          if (target) loadCommandMdFile(target)
        }
      } else if (stat.isFile() && resolved.endsWith(".md")) {
        loadCommandMdFile(resolved)
      }
    } else {
      const cmdName = spec.name.trim().toLowerCase()
      if (cmdName.length === 0 || seen.has(cmdName)) continue
      if (spec.file) {
        const resolved = resolveConfinedPluginPath(pluginRealRoot, spec.file)
        if (resolved && fs.existsSync(resolved)) {
          loadCommandMdFile(resolved, cmdName, spec.description, spec.argumentHint)
        }
      } else if (spec.prompt) {
        seen.add(cmdName)
        out.push({
          name: cmdName,
          description: spec.description.slice(0, 72),
          filePath: path.join(pluginRealRoot, "plugin.json"),
          scope: "plugin",
          pluginName,
          inlinePrompt: spec.prompt,
          ...(spec.argumentHint !== undefined ? { argumentHint: spec.argumentHint } : {})
        })
      }
    }
  }

  return out
}

function collectPluginSkills(
  pluginName: string,
  pluginRealRoot: string,
  specs: ReadonlyArray<string> | undefined
): ReadonlyArray<DiscoveredSkillEntry> {
  if (!specs || specs.length === 0) return []
  const out: Array<DiscoveredSkillEntry> = []
  const seenNames = new Set<string>()
  const seenRealPaths = new Set<string>()

  const pushSkill = (skillMdPath: string, fallbackName: string): void => {
    const parsed = parseSkillFile(skillMdPath, {
      fallbackName,
      scope: "plugin",
      sourceDir: `plugin:${pluginName}`,
      pluginName
    })
    if (!parsed) return
    const key = parsed.name.toLowerCase()
    const real = parsed.realPath ?? safeRealpathSync(skillMdPath)
    if (seenNames.has(key) || seenRealPaths.has(real)) return
    seenNames.add(key)
    seenRealPaths.add(real)
    out.push(parsed)
  }

  for (const rel of specs) {
    const resolved = resolveConfinedPluginPath(pluginRealRoot, rel)
    if (!resolved || !fs.existsSync(resolved)) continue
    const stat = fs.statSync(resolved)
    if (stat.isFile() && path.basename(resolved) === "SKILL.md") {
      pushSkill(resolved, path.basename(path.dirname(resolved)))
    } else if (stat.isDirectory()) {
      const directSkill = path.join(resolved, "SKILL.md")
      if (fs.existsSync(directSkill)) {
        pushSkill(directSkill, path.basename(resolved))
      } else {
        const entries = fs.readdirSync(resolved, { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const e of entries) {
          if (!e.isDirectory() && !e.isSymbolicLink()) continue
          const nestedMd = resolveConfinedPluginPath(
            pluginRealRoot,
            path.join(rel, e.name, "SKILL.md")
          )
          if (nestedMd && fs.existsSync(nestedMd)) {
            pushSkill(nestedMd, e.name)
          }
        }
      }
    }
  }

  return out
}

function collectPluginAgents(
  pluginName: string,
  pluginRealRoot: string,
  specs: ReadonlyArray<string> | undefined
): ReadonlyArray<CustomAgentProfile> {
  if (!specs || specs.length === 0) return []
  const out: Array<CustomAgentProfile> = []
  const seenNames = new Set<string>()
  const seenRealPaths = new Set<string>()

  const pushAgent = (filePath: string): void => {
    const parsed = parseCustomAgentProfileFile(filePath, {
      tier: "plugin",
      pluginName
    })
    if (!parsed) return
    const key = parsed.name.toLowerCase()
    if (seenNames.has(key) || seenRealPaths.has(parsed.realPath)) return
    seenNames.add(key)
    seenRealPaths.add(parsed.realPath)
    out.push(parsed)
  }

  for (const rel of specs) {
    const resolved = resolveConfinedPluginPath(pluginRealRoot, rel)
    if (!resolved || !fs.existsSync(resolved)) continue
    const stat = fs.statSync(resolved)
    if (stat.isFile() && resolved.endsWith(".md")) {
      pushAgent(resolved)
    } else if (stat.isDirectory()) {
      const entries = fs.readdirSync(resolved, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const e of entries) {
        if (!e.name.endsWith(".md")) continue
        const target = resolveConfinedPluginPath(pluginRealRoot, path.join(rel, e.name))
        if (target && fs.existsSync(target)) pushAgent(target)
      }
    }
  }

  return out
}

function collectPluginOutputStyles(
  pluginName: string,
  pluginRealRoot: string,
  specs: ReadonlyArray<string> | undefined
): ReadonlyArray<OutputStyleDefinition> {
  if (!specs || specs.length === 0) return []
  const out: Array<OutputStyleDefinition> = []
  const seenNames = new Set<string>()

  const pushStyle = (filePath: string): void => {
    const parsed = parseOutputStyleFile(filePath, {
      source: "plugin",
      pluginName
    })
    if (!parsed) return
    const key = parsed.name.toLowerCase()
    if (seenNames.has(key)) return
    seenNames.add(key)
    out.push(parsed)
  }

  for (const rel of specs) {
    const resolved = resolveConfinedPluginPath(pluginRealRoot, rel)
    if (!resolved || !fs.existsSync(resolved)) continue
    const stat = fs.statSync(resolved)
    if (stat.isFile() && resolved.endsWith(".md")) {
      pushStyle(resolved)
    } else if (stat.isDirectory()) {
      const entries = fs.readdirSync(resolved, { withFileTypes: true })
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const e of entries) {
        if (!e.name.endsWith(".md")) continue
        const target = resolveConfinedPluginPath(pluginRealRoot, path.join(rel, e.name))
        if (target && fs.existsSync(target)) pushStyle(target)
      }
    }
  }

  return out
}

function collectPluginHooks(
  pluginName: string,
  rawHooks: PluginManifest["hooks"]
): ReadonlyArray<HookDefinition> {
  if (!rawHooks) return []
  const parsed = parseHookDefinitionsFromSettingsJson(
    JSON.stringify({ hooks: rawHooks }),
    "plugin"
  )
  return parsed.map((h) => ({
    ...h,
    name: h.name ? `${pluginName}:${h.name}` : `${pluginName}:${h.event}`,
    source: "plugin" as const
  }))
}

function toMcpVariables(
  record: Readonly<Record<string, string>> | undefined
): ReadonlyArray<DiscoveredMcpVariable> | undefined {
  if (!record) return undefined
  const entries = Object.entries(record)
  if (entries.length === 0) return undefined
  return entries.map(([name, value]) => ({
    name,
    value,
    sensitive: /token|secret|key|auth|pass/i.test(name)
  }))
}

function convertPluginMcpServer(
  pluginName: string,
  manifestPath: string,
  spec: PluginMcpServerSpec
): DiscoveredLocalMcpServer | undefined {
  const transport: "stdio" | "http" | undefined =
    spec.transport ?? (spec.url ? "http" : spec.command ? "stdio" : undefined)
  if (!transport) return undefined
  const envVars = toMcpVariables(spec.env)
  const headerVars = toMcpVariables(spec.headers)
  const name = spec.name.trim()
  return {
    key: name.toLowerCase(),
    name,
    transport,
    ...(spec.command !== undefined ? { command: spec.command } : {}),
    ...(spec.args !== undefined ? { args: spec.args } : {}),
    ...(envVars !== undefined ? { env: envVars } : {}),
    ...(spec.url !== undefined ? { url: spec.url } : {}),
    ...(headerVars !== undefined ? { headers: headerVars } : {}),
    valuesToEnter: [],
    dropped: [],
    disabled: spec.disabled === true,
    sources: [
      {
        agent: "workspace",
        filePath: manifestPath,
        displayPath: `plugin:${pluginName}`
      }
    ]
  }
}

function collectPluginMcpServers(
  pluginName: string,
  manifestPath: string,
  rawServers: PluginManifest["mcpServers"]
): ReadonlyArray<DiscoveredLocalMcpServer> {
  if (!rawServers) return []
  const specs: Array<PluginMcpServerSpec> = []

  if (Array.isArray(rawServers)) {
    specs.push(...rawServers)
  } else {
    for (const [serverName, rawObj] of Object.entries(rawServers)) {
      const candidate = { ...rawObj, name: rawObj["name"] ?? serverName }
      const decoded = Schema.decodeUnknownOption(PluginMcpServerSpecSchema)(candidate)
      if (Option.isSome(decoded)) {
        specs.push(decoded.value)
      }
    }
  }

  const out: Array<DiscoveredLocalMcpServer> = []
  const seen = new Set<string>()
  for (const spec of specs) {
    const converted = convertPluginMcpServer(pluginName, manifestPath, spec)
    if (!converted || seen.has(converted.key)) continue
    seen.add(converted.key)
    out.push(converted)
  }
  return out
}

function collectPluginLspServers(
  pluginName: string,
  pluginRealRoot: string,
  specs: ReadonlyArray<PluginLspServerSpec> | undefined
):
  | { readonly ok: true; readonly servers: ReadonlyArray<ResolvedPluginLspServer> }
  | { readonly ok: false; readonly escapedPath: string } {
  if (!specs || specs.length === 0) return { ok: true, servers: [] }
  const out: Array<ResolvedPluginLspServer> = []
  const seenIds = new Set<string>()

  for (const spec of specs) {
    const id = spec.id.trim()
    if (id.length === 0) continue
    const key = id.toLowerCase()
    if (seenIds.has(key)) continue

    let resolvedCommand = spec.command.trim()
    const isRelativeCommand =
      !path.isAbsolute(resolvedCommand) &&
      (resolvedCommand.startsWith(".") ||
        resolvedCommand.includes("/") ||
        resolvedCommand.includes("\\"))
    if (isRelativeCommand) {
      const confined = resolveConfinedPluginPath(pluginRealRoot, resolvedCommand)
      if (!confined) {
        return { ok: false, escapedPath: spec.command }
      }
      resolvedCommand = confined
    }

    const normalizedExts: Array<string> = []
    const seenExts = new Set<string>()
    for (const rawExt of spec.extensions) {
      const clean = rawExt.trim().toLowerCase()
      if (clean.length === 0) continue
      const ext = clean.startsWith(".") ? clean : `.${clean}`
      if (!seenExts.has(ext)) {
        seenExts.add(ext)
        normalizedExts.push(ext)
      }
    }
    if (normalizedExts.length === 0) continue

    seenIds.add(key)
    out.push({
      id,
      pluginName,
      pluginRootDir: pluginRealRoot,
      command: resolvedCommand,
      args: spec.args ?? [],
      extensions: normalizedExts,
      ...(spec.env !== undefined ? { env: spec.env } : {}),
      ...(spec.initializationOptions !== undefined
        ? { initializationOptions: spec.initializationOptions }
        : {}),
      spec
    })
  }

  return { ok: true, servers: out }
}

/**
 * Create lazy auto-spawning stdio `ExternalLspBackend` instances from plugin-declared
 * `lspServers` definitions. Child language servers are not spawned until the first
 * LSP request or passive diagnostic check touches a matching file extension.
 */
export function createPluginLspBackends(
  servers: ReadonlyArray<PluginLspServerSpec | ResolvedPluginLspServer>,
  options: CreatePluginLspBackendsOptions = {}
): ReadonlyArray<ExternalLspBackend> {
  const backends: Array<ExternalLspBackend> = []
  const seenIds = new Set<string>()
  for (const srv of servers) {
    const id = srv.id.trim()
    if (id.length === 0) continue
    const key = id.toLowerCase()
    if (seenIds.has(key)) continue
    seenIds.add(key)
    backends.push(
      createStdioLspBackend({
        id,
        command: srv.command,
        args: srv.args,
        extensions: srv.extensions,
        env: srv.env,
        initializationOptions: srv.initializationOptions,
        requestTimeoutMs: options.requestTimeoutMs,
        diagnosticsWaitMs: options.diagnosticsWaitMs,
        scrubEnv: options.scrubEnv,
        envAllowlist: options.envAllowlist
      })
    )
  }
  return backends
}

/**
 * Convenience helper for registering all plugin-declared `lspServers` onto a
 * `SessionLspBridge` so they auto-spawn lazily on demand.
 */
export function registerPluginLspBackends(
  bridge: SessionLspBridge,
  servers: ReadonlyArray<PluginLspServerSpec | ResolvedPluginLspServer>,
  options: CreatePluginLspBackendsOptions = {}
): ReadonlyArray<ExternalLspBackend> {
  const backends = createPluginLspBackends(servers, options)
  for (const backend of backends) {
    bridge.registerExternalBackend(backend)
  }
  return backends
}

function checkPolicyForPlugin(
  pluginName: string,
  policy: PluginManagedPolicy | undefined
): { readonly allowed: true } | { readonly allowed: false; readonly code: PluginRejectionCode; readonly reason: string } {
  if (!policy) return { allowed: true }
  if (policy.disabled === true) {
    return {
      allowed: false,
      code: "disabled_by_policy",
      reason: `Plugin '${pluginName}' blocked: plugins are disabled by managed policy.`
    }
  }
  if (policy.denylist && policy.denylist.some((p) => matchesPolicyPattern(p, pluginName))) {
    return {
      allowed: false,
      code: "denied_by_policy",
      reason: `Plugin '${pluginName}' is explicitly denied by managed policy.`
    }
  }
  if (policy.allowlist !== undefined) {
    const allowed = policy.allowlist.some((p) => matchesPolicyPattern(p, pluginName))
    if (!allowed) {
      return {
        allowed: false,
        code: "not_in_allowlist",
        reason: `Plugin '${pluginName}' is not in the managed policy allowlist.`
      }
    }
  }
  return { allowed: true }
}

/**
 * Discover and load declarative plugins across 3 layers (`user < project < managed`),
 * enforcing Unicode homograph/confusable & path-traversal name guards, path confinement,
 * managed allowlist/denylist policies, and versioned manifest caching.
 */
export function loadDeclarativePlugins(options: LoadPluginsOptions): PluginLoadResult {
  const cache = options.cache
  const strictNamespacing = options.strictNamespacing === true
  const effectivePolicy =
    options.managedPolicy ?? extractPluginManagedPolicy(options.rawManagedPolicyBlock)
  const home = options.homeDir ?? os.homedir()

  const layerRoots: Array<{ readonly layer: PluginLayerName; readonly rootDir: string }> = []
  if (home && home.trim().length > 0) {
    layerRoots.push({
      layer: "user",
      rootDir: path.join(path.resolve(home), ".openagents", "psionic-code", "plugins")
    })
  }
  if (options.trustedWorkspace !== false && options.cwd.trim().length > 0) {
    layerRoots.push({
      layer: "project",
      rootDir: path.join(path.resolve(options.cwd), ".openagents", "plugins")
    })
  }
  const managedDirs: Array<string> = [...(options.managedPluginDirs ?? [])]
  if (options.managedSettingsPath) {
    managedDirs.push(path.join(path.dirname(path.resolve(options.managedSettingsPath)), "plugins"))
  }
  for (const dir of managedDirs) {
    layerRoots.push({
      layer: "managed",
      rootDir: path.resolve(dir)
    })
  }

  const loadedByName = new Map<string, LoadedPluginBundle>()
  const rejected: Array<RejectedPluginRecord> = []

  for (const { layer, rootDir } of layerRoots) {
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const pluginDir = path.join(rootDir, entry.name)
      const manifestPath = path.join(pluginDir, "plugin.json")
      if (!fs.existsSync(manifestPath)) continue

      // 1. Validate directory name against homographs, invisible chars, and traversal
      const dirNameCheck = validatePluginName(entry.name)
      if (!dirNameCheck.ok) {
        rejected.push({
          name: entry.name,
          layer,
          manifestPath,
          code: "invalid_name",
          reason: dirNameCheck.reason
        })
        continue
      }

      // 2. Read & stat manifest for versioned cache lookup
      let rawJson: string
      let stat: fs.Stats
      try {
        stat = fs.statSync(manifestPath)
        rawJson = fs.readFileSync(manifestPath, "utf8")
      } catch (err) {
        rejected.push({
          name: entry.name,
          layer,
          manifestPath,
          code: "read_error",
          reason: `Failed to read plugin manifest: ${err instanceof Error ? err.message : String(err)}`
        })
        continue
      }

      const realManifestPath = safeRealpathSync(manifestPath)
      const contentSha256 = crypto.createHash("sha256").update(rawJson).digest("hex")

      let bundle: LoadedPluginBundle | undefined
      if (cache && options.bypassCache !== true) {
        const cached = cache.get(
          realManifestPath,
          stat.mtimeMs,
          stat.size,
          contentSha256,
          strictNamespacing
        )
        if (cached && cached.layer === layer) {
          const policyCheck = checkPolicyForPlugin(cached.name, effectivePolicy)
          if (!policyCheck.allowed) {
            rejected.push({
              name: cached.name,
              layer,
              manifestPath,
              code: policyCheck.code,
              reason: policyCheck.reason
            })
            continue
          }
          bundle = cached
        }
      }

      if (!bundle) {
        const decoded = Schema.decodeOption(PluginManifestFromJson)(rawJson)
        if (Option.isNone(decoded)) {
          rejected.push({
            name: entry.name,
            layer,
            manifestPath,
            code: "invalid_manifest",
            reason: `Malformed plugin.json schema in '${manifestPath}'.`
          })
          continue
        }
        const manifest = decoded.value

        if (
          manifest.schemaVersion !== undefined &&
          manifest.schemaVersion > PLUGIN_MANIFEST_SCHEMA_VERSION
        ) {
          rejected.push({
            name: manifest.name,
            layer,
            manifestPath,
            code: "unsupported_schema_version",
            reason: `Unsupported plugin manifest schemaVersion ${manifest.schemaVersion} (max supported: ${PLUGIN_MANIFEST_SCHEMA_VERSION}).`
          })
          continue
        }

        // 3. Validate manifest.name against homographs, invisible chars, and traversal
        const manifestNameCheck = validatePluginName(manifest.name)
        if (!manifestNameCheck.ok) {
          rejected.push({
            name: manifest.name,
            layer,
            manifestPath,
            code: "invalid_name",
            reason: manifestNameCheck.reason
          })
          continue
        }

        const canonicalName = manifestNameCheck.canonicalName

        // 4. Enforce optional managed allowlist / denylist policy
        const policyCheck = checkPolicyForPlugin(canonicalName, effectivePolicy)
        if (!policyCheck.allowed) {
          rejected.push({
            name: canonicalName,
            layer,
            manifestPath,
            code: policyCheck.code,
            reason: policyCheck.reason
          })
          continue
        }

        const pluginRealRoot = safeRealpathSync(pluginDir)

        // Check for path escape attempts on any declared relative path
        const declaredPaths: Array<string> = [
          ...(manifest.skills ?? []),
          ...(manifest.agents ?? []),
          ...(manifest.outputStyles ?? []),
          ...(manifest.commands ?? []).flatMap((c) =>
            typeof c === "string" ? [c] : c.file ? [c.file] : []
          )
        ]
        let escapedPath: string | undefined
        for (const p of declaredPaths) {
          if (resolveConfinedPluginPath(pluginRealRoot, p) === undefined) {
            escapedPath = p
            break
          }
        }
        if (escapedPath !== undefined) {
          rejected.push({
            name: canonicalName,
            layer,
            manifestPath,
            code: "path_escape",
            reason: `Plugin '${canonicalName}' references path '${escapedPath}' outside its plugin root.`
          })
          continue
        }

        const rawCommands = collectPluginCommands(canonicalName, pluginRealRoot, manifest.commands)
        const rawSkills = collectPluginSkills(canonicalName, pluginRealRoot, manifest.skills)
        const rawAgents = collectPluginAgents(canonicalName, pluginRealRoot, manifest.agents)

        const namespacedCommands: ReadonlyArray<DiscoveredCustomCommand> = rawCommands.map((c) => ({
          ...c,
          name: formatPluginNamespacedId(canonicalName, c.name)
        }))
        const namespacedSkills: ReadonlyArray<DiscoveredSkillEntry> = rawSkills.map((s) => ({
          ...s,
          name: formatPluginNamespacedId(canonicalName, s.name)
        }))
        const namespacedAgents: ReadonlyArray<CustomAgentProfile> = rawAgents.map((a) => ({
          ...a,
          name: formatPluginNamespacedId(canonicalName, a.name)
        }))

        const commands = strictNamespacing ? namespacedCommands : rawCommands
        const skills = strictNamespacing ? namespacedSkills : rawSkills
        const agents = strictNamespacing ? namespacedAgents : rawAgents

        const hooks = collectPluginHooks(canonicalName, manifest.hooks)
        const mcpServers = collectPluginMcpServers(
          canonicalName,
          manifestPath,
          manifest.mcpServers
        )
        const lspResolved = collectPluginLspServers(
          canonicalName,
          pluginRealRoot,
          manifest.lspServers
        )
        if (!lspResolved.ok) {
          rejected.push({
            name: canonicalName,
            layer,
            manifestPath,
            code: "path_escape",
            reason: `Plugin '${canonicalName}' references LSP command '${lspResolved.escapedPath}' outside its plugin root.`
          })
          continue
        }
        const lspServers = manifest.lspServers ?? []
        const resolvedLspServers = lspResolved.servers
        const outputStyles = collectPluginOutputStyles(
          canonicalName,
          pluginRealRoot,
          manifest.outputStyles
        )

        bundle = {
          name: canonicalName,
          version: manifest.version,
          description: manifest.description ?? "",
          layer,
          rootDir: pluginRealRoot,
          manifestPath,
          contentSha256,
          cached: false,
          commands,
          skills,
          agents,
          namespacedCommands,
          namespacedSkills,
          namespacedAgents,
          hooks,
          mcpServers,
          lspServers,
          resolvedLspServers,
          outputStyles
        }

        cache?.set(
          realManifestPath,
          {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            contentSha256,
            manifestVersion: manifest.version,
            strictNamespacing
          },
          bundle
        )
      }

      const existing = loadedByName.get(bundle.name)
      if (!existing || PLUGIN_LAYER_RANK[bundle.layer] >= PLUGIN_LAYER_RANK[existing.layer]) {
        loadedByName.set(bundle.name, bundle)
      }
    }
  }

  const plugins = [...loadedByName.values()].sort((a, b) => a.name.localeCompare(b.name))
  const commands: Array<DiscoveredCustomCommand> = []
  const skills: Array<DiscoveredSkillEntry> = []
  const agents: Array<CustomAgentProfile> = []
  const namespacedCommands: Array<DiscoveredCustomCommand> = []
  const namespacedSkills: Array<DiscoveredSkillEntry> = []
  const namespacedAgents: Array<CustomAgentProfile> = []
  const hooks: Array<HookDefinition> = []
  const mcpServers: Array<DiscoveredLocalMcpServer> = []
  const lspServers: Array<PluginLspServerSpec> = []
  const resolvedLspServers: Array<ResolvedPluginLspServer> = []
  const outputStyles: Array<OutputStyleDefinition> = []

  for (const p of plugins) {
    commands.push(...p.commands)
    skills.push(...p.skills)
    agents.push(...p.agents)
    namespacedCommands.push(...p.namespacedCommands)
    namespacedSkills.push(...p.namespacedSkills)
    namespacedAgents.push(...p.namespacedAgents)
    hooks.push(...p.hooks)
    mcpServers.push(...p.mcpServers)
    lspServers.push(...p.lspServers)
    resolvedLspServers.push(...p.resolvedLspServers)
    outputStyles.push(...p.outputStyles)
  }

  const cacheVersion = cache ? cache.getVersion() : 0
  return {
    cacheVersion,
    plugins,
    rejected,
    commands,
    skills,
    agents,
    namespacedCommands,
    namespacedSkills,
    namespacedAgents,
    hooks,
    mcpServers,
    lspServers,
    resolvedLspServers,
    outputStyles
  }
}
