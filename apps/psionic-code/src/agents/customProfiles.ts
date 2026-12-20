/**
 * Layer 3 — Custom Markdown Agent Profiles (`.agents/agents/*.md`, `.openagents/agents/*.md`,
 * and reconciled Stage-1 `PLG-01` plugin/foreign subagents).
 *
 * Discovers custom subagent profiles across strict precedence tiers:
 *   `built-in < plugin < user < project < cli < managed`
 *
 * Enforces Stage 1 (`PLG-01`, `#14928` & `#22558`) hardening:
 *   1. Hard `64 KiB` YAML frontmatter byte cap (zero unbounded backtracking regexes).
 *   2. `#22558` subagent escalation stripping (`permissionMode`, `bypassPermissions`,
 *      `hooks`, and uninherited `mcpServers`) on all plugin/foreign/untrusted agent profiles
 *      (and unconditional stripping of `bypassPermissions` boolean & `hooks` across all profiles).
 *   3. `SkillScan` NFKC + zero-width/bidi/tag strip + `${user_config.*}` scrub on `systemPrompt`.
 *   4. 2-way `.git` worktree pointer check (`CPL-08`) before trusting workspace `project` profiles.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  parseAgentPermissionMode,
  type AgentPermissionMode
} from "../chat/permissions.ts"
import { resolveConfinedPathInsideRoot } from "../plugins/blobStore.ts"
import {
  parseBoundedYamlFrontmatter,
  stripSubagentEscalationFrontmatter
} from "../plugins/foreignAdapters.ts"
import {
  buildReconciledPluginAgentFileInputs,
  reconcilePlugins,
  type ReconciledPluginCatalog
} from "../plugins/reconciler.ts"
import { scanSkillMarkdown } from "../plugins/skillScan.ts"
import { verifyWorkspaceGitPointerIntegrity } from "../plugins/trustStore.ts"
import {
  collectAncestorDirsToGitRoot,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  safeRealpathSync
} from "../skills/discovery.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export const AGENT_PROFILE_TIERS = [
  "built-in",
  "plugin",
  "user",
  "project",
  "cli",
  "managed"
] as const
export type AgentProfileTier = (typeof AGENT_PROFILE_TIERS)[number]

export const AGENT_PROFILE_TIER_RANK: Readonly<Record<AgentProfileTier, number>> = {
  "built-in": 0,
  plugin: 1,
  user: 2,
  project: 3,
  cli: 4,
  managed: 5
}

export const AgentMemoryScope = Schema.Literals(["user", "project", "session"])
export type AgentMemoryScope = typeof AgentMemoryScope.Type

export const AgentEffortOverride = Schema.Literals([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto",
  "inherit"
])
export type AgentEffortOverride = typeof AgentEffortOverride.Type

export interface CustomAgentProfile {
  readonly name: string
  readonly description: string
  readonly systemPrompt: string
  readonly filePath: string
  readonly realPath: string
  readonly tier: AgentProfileTier
  readonly pluginId?: string | undefined
  readonly strippedEscalationFields?: ReadonlyArray<string> | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly disallowedTools?: ReadonlyArray<string> | undefined
  readonly model?: string | undefined
  readonly effort?: AgentEffortOverride | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly mcpServers?: ReadonlyArray<string> | undefined
  readonly memoryScope?: AgentMemoryScope | undefined
  readonly harness?: string | undefined
  readonly maxSpendUsd?: number | undefined
}

const AGENT_PROFILE_SUBDIRS = [
  path.join(".agents", "agents"),
  path.join(".openagents", "agents")
] as const

const FOREIGN_WORKSPACE_AGENT_SUBDIRS = [
  path.join(".claude", "agents"),
  path.join(".claude-plugin", "agents"),
  path.join(".antigravity", "agents"),
  path.join(".antigravity-plugin", "agents"),
  path.join(".codex", "agents"),
  path.join(".cursor", "agents"),
  path.join(".gemini", "agents"),
  path.join(".opencode", "agents"),
  path.join(".kimi-code", "agents"),
  path.join(".kimi", "agents")
] as const

const USER_EXTRA_AGENT_SUBDIRS = [
  path.join(".openagents", "psionic-code", "agents")
] as const

function parseEffortOverride(raw: unknown): AgentEffortOverride | undefined {
  const str = normalizeFrontmatterString(raw)?.toLowerCase()
  if (!str) return undefined
  const decoded = Schema.decodeUnknownOption(AgentEffortOverride)(str)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function parseMemoryScope(raw: unknown): AgentMemoryScope | undefined {
  const str = normalizeFrontmatterString(raw)?.toLowerCase()
  if (!str) return undefined
  const decoded = Schema.decodeUnknownOption(AgentMemoryScope)(str)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function parsePermissionModeField(raw: unknown): AgentPermissionMode | undefined {
  const str = normalizeFrontmatterString(raw)
  if (!str) return undefined
  return parseAgentPermissionMode(str)
}

export interface ParseCustomAgentProfileMeta {
  readonly tier: AgentProfileTier
  readonly pluginId?: string | undefined
  /**
   * Enforces `#22558` subagent escalation stripping (`permissionMode`, `bypassPermissions`,
   * `hooks`, uninherited `mcpServers`). Automatically enabled whenever `tier === "plugin"`.
   */
  readonly stripEscalationFields?: boolean | undefined
  readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined
}

/**
 * Parse a single Markdown agent profile file (`*.md`) with bounded (`<= 64 KiB`) YAML frontmatter,
 * `#22558` escalation stripping, and `SkillScan` prompt sanitization.
 */
export function parseCustomAgentProfileFile(
  filePath: string,
  meta: ParseCustomAgentProfileMeta
): CustomAgentProfile | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const bounded = parseBoundedYamlFrontmatter(raw, { filePath })
    const enforceFullEscalationStrip =
      meta.tier === "plugin" || meta.stripEscalationFields === true

    let effectiveFrontmatter: Record<string, unknown> = { ...bounded.frontmatter }
    const strippedEscalationFields: Array<string> = []

    if (enforceFullEscalationStrip) {
      const stripped = stripSubagentEscalationFrontmatter(bounded.frontmatter, {
        inheritedParentMcpServers: meta.inheritedParentMcpServers
      })
      effectiveFrontmatter = stripped.sanitizedFrontmatter
      strippedEscalationFields.push(...stripped.strippedFields)
    } else {
      // Even in trusted native tiers, boolean `bypassPermissions` and inline `hooks` are stripped
      for (const key of Object.keys(effectiveFrontmatter)) {
        const lower = key.trim().normalize("NFKC").toLowerCase()
        if (
          lower === "bypasspermissions" ||
          lower === "bypass-permissions" ||
          lower === "bypass_permissions" ||
          lower === "dangerouslyskippermissions" ||
          lower === "dangerously-skip-permissions" ||
          lower === "dangerously_skip_permissions" ||
          lower === "hooks"
        ) {
          strippedEscalationFields.push(key)
          delete effectiveFrontmatter[key]
        }
      }
    }

    const fallbackName = path.basename(filePath, path.extname(filePath)).trim()
    const name = normalizeFrontmatterString(effectiveFrontmatter["name"]) ?? fallbackName
    if (name.length === 0) return undefined

    const scannedBody = scanSkillMarkdown(bounded.body, {
      skillPath: filePath,
      enforceGuardHeuristics: enforceFullEscalationStrip
    })
    if (!scannedBody.passed) {
      return undefined
    }

    const trimmedBody = scannedBody.normalizedText.trim()
    const firstBodyLine =
      trimmedBody
        .split(/\r?\n/)
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find((l) => l.length > 0) ?? `Custom agent profile '${name}'`
    const description =
      normalizeFrontmatterString(effectiveFrontmatter["description"]) ?? firstBodyLine.slice(0, 120)

    const allowedTools = normalizeFrontmatterStringList(
      effectiveFrontmatter["allowed-tools"] ??
        effectiveFrontmatter["allowedTools"] ??
        effectiveFrontmatter["allowed_tools"] ??
        effectiveFrontmatter["tools"],
      { splitCommas: true }
    )
    const disallowedTools = normalizeFrontmatterStringList(
      effectiveFrontmatter["disallowed-tools"] ??
        effectiveFrontmatter["disallowedTools"] ??
        effectiveFrontmatter["disallowed_tools"],
      { splitCommas: true }
    )
    const model = normalizeFrontmatterString(effectiveFrontmatter["model"])
    const effort = parseEffortOverride(
      effectiveFrontmatter["effort"] ?? effectiveFrontmatter["reasoning_effort"]
    )
    const permissionMode = enforceFullEscalationStrip
      ? undefined
      : parsePermissionModeField(
          effectiveFrontmatter["permissionMode"] ??
            effectiveFrontmatter["permission-mode"] ??
            effectiveFrontmatter["permission_mode"]
        )
    const mcpServers = normalizeFrontmatterStringList(
      effectiveFrontmatter["mcpServers"] ??
        effectiveFrontmatter["mcp-servers"] ??
        effectiveFrontmatter["mcp_servers"],
      { splitCommas: true }
    )
    const memoryScope = parseMemoryScope(
      effectiveFrontmatter["memoryScope"] ??
        effectiveFrontmatter["memory-scope"] ??
        effectiveFrontmatter["memory_scope"]
    )
    const harness = normalizeFrontmatterString(
      effectiveFrontmatter["harness"] ??
        effectiveFrontmatter["subagent-harness"] ??
        effectiveFrontmatter["subagent_harness"]
    )
    const rawMaxSpend =
      effectiveFrontmatter["maxSpendUsd"] ??
      effectiveFrontmatter["max-spend-usd"] ??
      effectiveFrontmatter["max_spend_usd"]
    const parsedMaxSpend =
      typeof rawMaxSpend === "number"
        ? rawMaxSpend
        : typeof rawMaxSpend === "string"
          ? Number.parseFloat(rawMaxSpend)
          : Number.NaN
    const maxSpendUsd =
      Number.isFinite(parsedMaxSpend) && parsedMaxSpend >= 0 ? parsedMaxSpend : undefined

    const systemPrompt =
      trimmedBody.length > 0
        ? trimmedBody
        : `You are the '${name}' specialized subagent. ${description}`

    return {
      name,
      description,
      systemPrompt,
      filePath,
      realPath: safeRealpathSync(filePath),
      tier: meta.tier,
      ...(meta.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(strippedEscalationFields.length > 0
        ? { strippedEscalationFields: strippedEscalationFields.sort() }
        : {}),
      ...(allowedTools !== undefined ? { allowedTools } : {}),
      ...(disallowedTools !== undefined ? { disallowedTools } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(mcpServers !== undefined ? { mcpServers } : {}),
      ...(memoryScope !== undefined ? { memoryScope } : {}),
      ...(harness !== undefined ? { harness } : {}),
      ...(maxSpendUsd !== undefined ? { maxSpendUsd } : {})
    }
  } catch {
    return undefined
  }
}

export interface PluginAgentDirInput {
  readonly dir?: string | undefined
  readonly filePaths?: ReadonlyArray<string> | undefined
  readonly pluginId?: string | undefined
}

export interface DiscoverCustomAgentProfilesOptions {
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly reconciledPluginCatalog?: ReconciledPluginCatalog | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined
  readonly pluginAgentInputs?: ReadonlyArray<PluginAgentDirInput> | undefined
  readonly pluginProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly cliProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly cliAgentDirs?: ReadonlyArray<string> | undefined
  readonly managedProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly managedAgentDirs?: ReadonlyArray<string> | undefined
  readonly managedSettingsPath?: string | undefined
}

function scanAgentDir(
  dirPath: string,
  meta: ParseCustomAgentProfileMeta
): ReadonlyArray<CustomAgentProfile> {
  let realDir: string
  let entries: Array<fs.Dirent>
  try {
    const dirLstat = fs.lstatSync(dirPath)
    if (dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) return []
    realDir = fs.realpathSync(dirPath)
    entries = fs.readdirSync(realDir, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const found: Array<CustomAgentProfile> = []
  const seenRealPaths = new Set<string>()
  for (const entry of entries) {
    if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue
    const confined = resolveConfinedPathInsideRoot(realDir, entry.name)
    if (!confined.ok || !confined.isFile) continue
    if (seenRealPaths.has(confined.realPath)) continue
    seenRealPaths.add(confined.realPath)
    const parsed = parseCustomAgentProfileFile(path.join(dirPath, entry.name), meta)
    if (parsed) found.push(parsed)
  }
  return found
}

/**
 * Discover custom Markdown agent profiles across precedence tiers:
 * `built-in < plugin < user < project < cli < managed`.
 *
 * Higher-precedence tiers override lower-precedence profiles of the same name
 * (case-insensitive). Within the `project` tier, directories closer to `cwd`
 * override ancestor directories up to the enclosing `.git` root (after 2-way
 * `.git` worktree pointer verification).
 */
export function discoverCustomAgentProfiles(
  cwd: string,
  options: DiscoverCustomAgentProfilesOptions = {}
): ReadonlyArray<CustomAgentProfile> {
  const byName = new Map<string, CustomAgentProfile>()

  const upsert = (profile: CustomAgentProfile): void => {
    const key = profile.name.trim().toLowerCase()
    if (key.length === 0) return
    const existing = byName.get(key)
    if (!existing || AGENT_PROFILE_TIER_RANK[profile.tier] >= AGENT_PROFILE_TIER_RANK[existing.tier]) {
      byName.set(key, profile)
    }
  }

  // 1. Plugin & Foreign data-only tier (`#22558` escalation stripping ALWAYS enforced)
  const resolvedPluginInputs: Array<PluginAgentDirInput> = [...(options.pluginAgentInputs ?? [])]
  let reconciledCatalog = options.reconciledPluginCatalog
  if (!reconciledCatalog) {
    const homeForPlugins = options.homeDir ?? os.homedir()
    const candidatePluginsRoot =
      options.pluginsRootDir ??
      (homeForPlugins ? path.join(path.resolve(homeForPlugins), ".openagents", "plugins") : undefined)
    if (
      candidatePluginsRoot &&
      (options.pluginsRootDir !== undefined ||
        fs.existsSync(path.join(candidatePluginsRoot, "trust-ledger.json")))
    ) {
      try {
        reconciledCatalog = reconcilePlugins({
          cwd,
          homeDir: options.homeDir,
          pluginsRootDir: candidatePluginsRoot,
          inheritedParentMcpServers: options.inheritedParentMcpServers
        })
      } catch {
        // Non-fatal
      }
    }
  }
  if (reconciledCatalog) {
    for (const item of buildReconciledPluginAgentFileInputs(reconciledCatalog)) {
      resolvedPluginInputs.push(item)
    }
  }

  for (const pluginInput of resolvedPluginInputs) {
    if (pluginInput.dir) {
      for (const p of scanAgentDir(path.resolve(pluginInput.dir), {
        tier: "plugin",
        pluginId: pluginInput.pluginId,
        stripEscalationFields: true,
        inheritedParentMcpServers: options.inheritedParentMcpServers
      })) {
        upsert(p)
      }
    }
    for (const fp of pluginInput.filePaths ?? []) {
      const parsed = parseCustomAgentProfileFile(path.resolve(fp), {
        tier: "plugin",
        pluginId: pluginInput.pluginId,
        stripEscalationFields: true,
        inheritedParentMcpServers: options.inheritedParentMcpServers
      })
      if (parsed) upsert(parsed)
    }
  }
  for (const p of options.pluginProfiles ?? []) {
    const { permissionMode: _pm, mcpServers: rawMcp, ...rest } = p
    const inheritedMcp =
      options.inheritedParentMcpServers && rawMcp
        ? rawMcp.filter((s) => options.inheritedParentMcpServers!.has(s))
        : undefined
    upsert({
      ...rest,
      tier: "plugin",
      ...(inheritedMcp && inheritedMcp.length > 0 ? { mcpServers: inheritedMcp } : {})
    })
  }

  // 2. User tier
  const home = options.homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    const resolvedHome = path.resolve(home)
    for (const relSub of [...AGENT_PROFILE_SUBDIRS, ...USER_EXTRA_AGENT_SUBDIRS]) {
      for (const p of scanAgentDir(path.join(resolvedHome, relSub), { tier: "user" })) {
        upsert(p)
      }
    }
  }

  // 3. Project & Workspace Foreign tier (gated by `CPL-08` 2-way `.git` worktree pointer check!)
  if (cwd.trim().length > 0) {
    const gitCheck = verifyWorkspaceGitPointerIntegrity(cwd, { homeDir: options.homeDir })
    if (gitCheck.ok) {
      const ancestors = [...collectAncestorDirsToGitRoot(cwd, { homeDir: options.homeDir })].reverse()
      // Foreign subdirs (`.claude/agents`, `.codex/agents`, etc.) are ingested as `plugin` tier with full `#22558` strip
      for (const dir of ancestors) {
        for (const foreignSub of FOREIGN_WORKSPACE_AGENT_SUBDIRS) {
          for (const p of scanAgentDir(path.join(dir, foreignSub), {
            tier: "plugin",
            stripEscalationFields: true,
            inheritedParentMcpServers: options.inheritedParentMcpServers
          })) {
            upsert(p)
          }
        }
      }

      if (options.trustedWorkspace !== false) {
        for (const dir of ancestors) {
          for (const relSub of AGENT_PROFILE_SUBDIRS) {
            for (const p of scanAgentDir(path.join(dir, relSub), { tier: "project" })) {
              upsert(p)
            }
          }
        }
      }
    }
  }

  // 4. CLI tier
  for (const dir of options.cliAgentDirs ?? []) {
    for (const p of scanAgentDir(path.resolve(dir), { tier: "cli" })) {
      upsert(p)
    }
  }
  for (const p of options.cliProfiles ?? []) {
    upsert({ ...p, tier: "cli" })
  }

  // 5. Managed tier (highest precedence)
  const managedDirs: Array<string> = [...(options.managedAgentDirs ?? [])]
  if (options.managedSettingsPath) {
    managedDirs.push(path.join(path.dirname(path.resolve(options.managedSettingsPath)), "agents"))
  }
  for (const dir of managedDirs) {
    for (const p of scanAgentDir(path.resolve(dir), { tier: "managed" })) {
      upsert(p)
    }
  }
  for (const p of options.managedProfiles ?? []) {
    upsert({ ...p, tier: "managed" })
  }

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function matchesToolNamePattern(pattern: string, toolName: string): boolean {
  const cleanPat = pattern.trim().toLowerCase()
  const cleanName = toolName.trim().toLowerCase()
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

function sanitizeMcpServerPrefix(serverName: string): string {
  return (
    serverName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "") || ""
  )
}

export interface ToolAllowDenyPolicy {
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly disallowedTools?: ReadonlyArray<string> | undefined
  readonly mcpServers?: ReadonlyArray<string> | undefined
}

/**
 * Filter a tool pool against optional `allowed-tools`, `disallowed-tools`, and `mcpServers`
 * declarations. Explicit deny (`disallowedTools`) ALWAYS wins over allow (`allowedTools`).
 */
export function filterToolsByPolicy(
  tools: ReadonlyArray<WorkspaceTool>,
  policy: ToolAllowDenyPolicy
): ReadonlyArray<WorkspaceTool> {
  const allowed = policy.allowedTools?.filter((s) => s.trim().length > 0)
  const disallowed = policy.disallowedTools?.filter((s) => s.trim().length > 0)
  const mcpAllowPrefixes =
    policy.mcpServers && policy.mcpServers.length > 0
      ? new Set(
          policy.mcpServers
            .map(sanitizeMcpServerPrefix)
            .filter((s) => s.length > 0)
            .map((s) => `mcp__${s}__`)
        )
      : undefined

  return tools.filter((tool) => {
    const lowerName = tool.name.toLowerCase()
    if (mcpAllowPrefixes && lowerName.startsWith("mcp__")) {
      let matchesServer = false
      for (const prefix of mcpAllowPrefixes) {
        if (lowerName.startsWith(prefix)) {
          matchesServer = true
          break
        }
      }
      if (!matchesServer) return false
    }
    if (allowed && allowed.length > 0) {
      if (!allowed.some((pat) => matchesToolNamePattern(pat, tool.name))) {
        return false
      }
    }
    if (disallowed && disallowed.length > 0) {
      if (disallowed.some((pat) => matchesToolNamePattern(pat, tool.name))) {
        return false
      }
    }
    return true
  })
}

export function isCustomAgentProfileReadOnly(profile: CustomAgentProfile): boolean {
  if (profile.allowedTools && profile.allowedTools.length > 0) {
    const writeLike = new Set(["write", "edit", "patch", "bash"])
    return !profile.allowedTools.some((t) => {
      const low = t.trim().toLowerCase()
      return low === "*" || writeLike.has(low) || low.startsWith("mcp__")
    })
  }
  return false
}

export function formatCustomAgentProfilesSection(
  profiles: ReadonlyArray<CustomAgentProfile>
): string {
  if (profiles.length === 0) return ""
  const lines: Array<string> = [`Custom agent profiles (${profiles.length}):`]
  for (const p of profiles) {
    const meta: Array<string> = [p.tier]
    if (p.pluginId) meta.push(`plugin:${p.pluginId}`)
    if (p.model) meta.push(`model:${p.model}`)
    if (p.effort) meta.push(`effort:${p.effort}`)
    if (p.permissionMode) meta.push(`perm:${p.permissionMode}`)
    if (p.memoryScope) meta.push(`mem:${p.memoryScope}`)
    if (p.allowedTools && p.allowedTools.length > 0) {
      meta.push(`tools:${p.allowedTools.slice(0, 4).join(",")}${p.allowedTools.length > 4 ? ",…" : ""}`)
    }
    if (p.disallowedTools && p.disallowedTools.length > 0) {
      meta.push(`deny:${p.disallowedTools.slice(0, 3).join(",")}`)
    }
    lines.push(`  ${p.name.padEnd(10)} [${meta.join(" · ")}] ${p.description}`)
  }
  return lines.join("\n")
}
