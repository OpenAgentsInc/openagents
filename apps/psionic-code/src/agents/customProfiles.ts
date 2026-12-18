/**
 * Layer 3 — Custom Markdown Agent Profiles (`.agents/agents/*.md` & `.openagents/agents/*.md`).
 *
 * Discovers custom subagent profiles across strict precedence tiers:
 *   `built-in < user < project < cli < managed`
 *
 * Supports YAML frontmatter fields:
 * `name`, `description`, `tools` / `allowed-tools`, `disallowed-tools`,
 * `model`, `effort`, `permissionMode`, `mcpServers`, and `memoryScope`.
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
import {
  collectAncestorDirsToGitRoot,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  parseYamlFrontmatter,
  safeRealpathSync
} from "../skills/discovery.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export const AGENT_PROFILE_TIERS = [
  "built-in",
  "user",
  "project",
  "cli",
  "managed"
] as const
export type AgentProfileTier = (typeof AGENT_PROFILE_TIERS)[number]

export const AGENT_PROFILE_TIER_RANK: Readonly<Record<AgentProfileTier, number>> = {
  "built-in": 0,
  user: 1,
  project: 2,
  cli: 3,
  managed: 4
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

/**
 * Parse a single Markdown agent profile file (`*.md`) with YAML frontmatter.
 */
export function parseCustomAgentProfileFile(
  filePath: string,
  meta: {
    readonly tier: AgentProfileTier
  }
): CustomAgentProfile | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const { frontmatter, body } = parseYamlFrontmatter(raw)
    const fallbackName = path.basename(filePath, path.extname(filePath)).trim()
    const name = normalizeFrontmatterString(frontmatter["name"]) ?? fallbackName
    if (name.length === 0) return undefined

    const trimmedBody = body.trim()
    const firstBodyLine =
      trimmedBody
        .split(/\r?\n/)
        .map((l) => l.replace(/^#+\s*/, "").trim())
        .find((l) => l.length > 0) ?? `Custom agent profile '${name}'`
    const description =
      normalizeFrontmatterString(frontmatter["description"]) ?? firstBodyLine.slice(0, 120)

    const allowedTools = normalizeFrontmatterStringList(
      frontmatter["allowed-tools"] ??
        frontmatter["allowedTools"] ??
        frontmatter["allowed_tools"] ??
        frontmatter["tools"],
      { splitCommas: true }
    )
    const disallowedTools = normalizeFrontmatterStringList(
      frontmatter["disallowed-tools"] ??
        frontmatter["disallowedTools"] ??
        frontmatter["disallowed_tools"],
      { splitCommas: true }
    )
    const model = normalizeFrontmatterString(frontmatter["model"])
    const effort = parseEffortOverride(frontmatter["effort"] ?? frontmatter["reasoning_effort"])
    const permissionMode = parsePermissionModeField(
      frontmatter["permissionMode"] ??
        frontmatter["permission-mode"] ??
        frontmatter["permission_mode"]
    )
    const mcpServers = normalizeFrontmatterStringList(
      frontmatter["mcpServers"] ?? frontmatter["mcp-servers"] ?? frontmatter["mcp_servers"],
      { splitCommas: true }
    )
    const memoryScope = parseMemoryScope(
      frontmatter["memoryScope"] ?? frontmatter["memory-scope"] ?? frontmatter["memory_scope"]
    )
    const harness = normalizeFrontmatterString(
      frontmatter["harness"] ?? frontmatter["subagent-harness"] ?? frontmatter["subagent_harness"]
    )
    const rawMaxSpend =
      frontmatter["maxSpendUsd"] ?? frontmatter["max-spend-usd"] ?? frontmatter["max_spend_usd"]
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

export interface DiscoverCustomAgentProfilesOptions {
  readonly homeDir?: string | undefined
  readonly trustedWorkspace?: boolean | undefined
  readonly cliProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly cliAgentDirs?: ReadonlyArray<string> | undefined
  readonly managedProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly managedAgentDirs?: ReadonlyArray<string> | undefined
  readonly managedSettingsPath?: string | undefined
}

function scanAgentDir(
  dirPath: string,
  tier: AgentProfileTier
): ReadonlyArray<CustomAgentProfile> {
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const found: Array<CustomAgentProfile> = []
  const seenRealPaths = new Set<string>()
  for (const entry of entries) {
    if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue
    const fullPath = path.join(dirPath, entry.name)
    const real = safeRealpathSync(fullPath)
    if (seenRealPaths.has(real)) continue
    seenRealPaths.add(real)
    const parsed = parseCustomAgentProfileFile(fullPath, { tier })
    if (parsed) found.push(parsed)
  }
  return found
}

/**
 * Discover custom Markdown agent profiles across precedence tiers:
 * `built-in < user < project < cli < managed`.
 *
 * Higher-precedence tiers override lower-precedence profiles of the same name
 * (case-insensitive). Within the `project` tier, directories closer to `cwd`
 * override ancestor directories up to the enclosing `.git` root.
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

  // 1. User tier
  const home = options.homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    const resolvedHome = path.resolve(home)
    for (const relSub of [...AGENT_PROFILE_SUBDIRS, ...USER_EXTRA_AGENT_SUBDIRS]) {
      for (const p of scanAgentDir(path.join(resolvedHome, relSub), "user")) {
        upsert(p)
      }
    }
  }

  // 3. Project tier (ancestor git-root -> cwd so closer directory wins!)
  if (options.trustedWorkspace !== false && cwd.trim().length > 0) {
    const ancestors = [...collectAncestorDirsToGitRoot(cwd)].reverse()
    for (const dir of ancestors) {
      for (const relSub of AGENT_PROFILE_SUBDIRS) {
        for (const p of scanAgentDir(path.join(dir, relSub), "project")) {
          upsert(p)
        }
      }
    }
  }

  // 4. CLI tier
  for (const dir of options.cliAgentDirs ?? []) {
    for (const p of scanAgentDir(path.resolve(dir), "cli")) {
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
    for (const p of scanAgentDir(path.resolve(dir), "managed")) {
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
