/**
 * Layer 3 — Full-featured Skills (`SKILL.md`) and custom Markdown slash commands loader.
 *
 * Supports:
 * - Full YAML frontmatter parsing (`name`, `description`, `when_to_use`, `paths`,
 *   `context`, `agent`, `model`, `effort`, `allowed-tools`, `hooks`, `argument-hint`,
 *   `disable-model-invocation`, `user-invocable`).
 * - Ancestor-directory discovery walking up from `cwd` to the nearest `.git` root.
 * - `fs.realpathSync()` symlink deduplication so symlinked skills never duplicate.
 * - Character-budgeted incremental skill listing (`DEFAULT_SKILL_LIST_BUDGET_CHARS`)
 *   with clean overflow advertisement instead of hardcoded truncation.
 * - Conditional `paths:` glob matching for automatic once-per-session skill activation.
 * - `context: fork` isolated subagent execution hook with override forwarding.
 * - Compaction-immune `<invoked_skills>` block formatting.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { ToolApprovalHandler } from "../chat/permissions.ts"
import {
  parseHookDefinitionsFromSettingsJson,
  type HookDefinition
} from "../hooks/schema.ts"
import type {
  WorkspaceTool,
  WorkspaceToolContext,
  WorkspaceToolOutput
} from "../tools/workspaceTools.ts"
import type { SlashCommandDescriptor } from "../tui/autocomplete.ts"
import {
  getBundledWorkflowSkillContent,
  getBundledWorkflowSkills
} from "../workflows/authoringSkill.ts"
import {
  BUNDLED_SKILL_NAMES,
  getCuratedBundledSkillContent,
  getCuratedBundledSkills,
  type BundledSkillName
} from "./bundled/index.ts"

export { BUNDLED_SKILL_NAMES, getCuratedBundledSkillContent, getCuratedBundledSkills }
export type { BundledSkillName }

export const DEFAULT_SKILL_LIST_BUDGET_CHARS = 6_000
const MAX_SKILL_BODY_CHARS = 12_000
const MAX_INVOKED_SKILLS_BLOCK_CHARS = 16_000

const SKILL_SUBDIRS = [
  ".agents/skills",
  ".openagents/skills",
  ".claude/skills",
  ".opencode/skills"
] as const

const GLOBAL_EXTRA_SKILL_SUBDIRS = [
  path.join(".openagents", "psionic-code", "skills")
] as const

const COMMAND_SUBDIRS = [
  path.join(".agents", "commands"),
  path.join(".openagents", "commands"),
  path.join(".claude", "commands"),
  path.join(".opencode", "commands")
] as const

export type SkillContextMode = "inline" | "fork"

export type SkillSource = "workspace" | "global" | "plugin" | "bundled"

export interface DiscoveredSkillEntry {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly scope: "workspace" | "global" | "plugin"
  readonly source?: SkillSource | undefined
  readonly sourceDir: string
  readonly pluginName?: string | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly context?: SkillContextMode | undefined
  readonly agent?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly hooks?: ReadonlyArray<HookDefinition> | undefined
  readonly argumentHint?: string | undefined
  readonly disableModelInvocation?: boolean | undefined
  readonly userInvocable?: boolean | undefined
}

export interface DiscoveredCustomCommand {
  readonly name: string
  readonly description: string
  readonly filePath: string
  readonly scope: "workspace" | "global" | "plugin"
  readonly pluginName?: string | undefined
  readonly inlinePrompt?: string | undefined
  readonly argumentHint?: string | undefined
}

export interface InvokedSkillRecord {
  readonly name: string
  readonly skillPath: string
  readonly content: string
  readonly source: "tool" | "slash" | "paths"
  readonly matchedPath?: string | undefined
  readonly invokedAt: number
}

export interface ParsedYamlFrontmatter {
  readonly frontmatter: Record<string, unknown>
  readonly body: string
  readonly hasFrontmatter: boolean
}

// ---------------------------------------------------------------------------
// Zero-dependency YAML Frontmatter Parser (shared by skills, agents, styles)
// ---------------------------------------------------------------------------

function stripInlineComment(raw: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && inDouble && i + 1 < raw.length) {
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return raw.slice(0, i).trimEnd()
    }
  }
  return raw.trimEnd()
}

function splitTopLevel(raw: string, delimiter: string): Array<string> {
  const parts: Array<string> = []
  let current = ""
  let inSingle = false
  let inDouble = false
  let braceDepth = 0
  let bracketDepth = 0

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && inDouble && i + 1 < raw.length) {
      current += ch + raw[i + 1]!
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      current += ch
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      current += ch
      continue
    }
    if (!inSingle && !inDouble) {
      if (ch === "{") braceDepth += 1
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1
      else if (ch === "[") bracketDepth += 1
      else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1
      else if (ch === delimiter && braceDepth === 0 && bracketDepth === 0) {
        parts.push(current.trim())
        current = ""
        continue
      }
    }
    current += ch
  }
  const tail = current.trim()
  if (tail.length > 0 || parts.length > 0) {
    parts.push(tail)
  }
  return parts
}

function parseYamlScalar(rawInput: string): unknown {
  const raw = stripInlineComment(rawInput).trim()
  if (raw.length === 0) return ""
  if (raw === "true" || raw === "True" || raw === "TRUE") return true
  if (raw === "false" || raw === "False" || raw === "FALSE") return false
  if (raw === "null" || raw === "Null" || raw === "NULL" || raw === "~") return null

  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    if (raw.startsWith('"')) {
      try {
        return JSON.parse(raw)
      } catch {
        return raw.slice(1, -1)
      }
    }
    return raw.slice(1, -1).replace(/''/g, "'")
  }

  if (raw.startsWith("[") && raw.endsWith("]")) {
    try {
      return JSON.parse(raw)
    } catch {
      const inner = raw.slice(1, -1).trim()
      if (inner.length === 0) return []
      return splitTopLevel(inner, ",")
        .filter((item) => item.length > 0)
        .map((item) => parseYamlScalar(item))
    }
  }

  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      return JSON.parse(raw)
    } catch {
      const inner = raw.slice(1, -1).trim()
      if (inner.length === 0) return {}
      const obj: Record<string, unknown> = {}
      for (const pair of splitTopLevel(inner, ",")) {
        const colonIdx = findKeyValueColon(pair)
        if (colonIdx <= 0) continue
        const key = String(parseYamlScalar(pair.slice(0, colonIdx))).trim()
        const val = parseYamlScalar(pair.slice(colonIdx + 1))
        if (key.length > 0) obj[key] = val
      }
      return obj
    }
  }

  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw)
    if (Number.isFinite(num)) return num
  }

  return raw
}

function findKeyValueColon(line: string): number {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (ch === "\\" && inDouble && i + 1 < line.length) {
      i += 1
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      continue
    }
    if (ch === ":" && !inSingle && !inDouble) {
      const next = line[i + 1]
      if (next === undefined || next === " " || next === "\t") {
        return i
      }
    }
  }
  return -1
}

function lineIndent(line: string): number {
  let count = 0
  while (count < line.length && line[count] === " ") {
    count += 1
  }
  return count
}

function parseYamlBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
  minIndent: number
): { readonly value: unknown; readonly nextIndex: number } {
  let idx = startIndex
  while (idx < lines.length) {
    const trimmed = lines[idx]!.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }
    break
  }
  if (idx >= lines.length) {
    return { value: {}, nextIndex: idx }
  }
  const firstIndent = lineIndent(lines[idx]!)
  if (firstIndent < minIndent) {
    return { value: {}, nextIndex: idx }
  }
  const firstTrimmed = lines[idx]!.trim()
  if (firstTrimmed.startsWith("- ") || firstTrimmed === "-") {
    return parseYamlSequence(lines, idx, firstIndent)
  }
  return parseYamlMapping(lines, idx, firstIndent)
}

function parseYamlSequence(
  lines: ReadonlyArray<string>,
  startIndex: number,
  seqIndent: number
): { readonly value: Array<unknown>; readonly nextIndex: number } {
  const items: Array<unknown> = []
  let idx = startIndex

  while (idx < lines.length) {
    const line = lines[idx]!
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }
    const indent = lineIndent(line)
    if (indent < seqIndent) break
    if (indent > seqIndent) {
      idx += 1
      continue
    }
    if (!trimmed.startsWith("- ") && trimmed !== "-") break

    const afterDash = trimmed === "-" ? "" : trimmed.slice(2).trim()
    if (afterDash.length === 0) {
      const nested = parseYamlBlock(lines, idx + 1, seqIndent + 1)
      items.push(nested.value)
      idx = nested.nextIndex
      continue
    }

    const colonIdx = findKeyValueColon(afterDash)
    if (colonIdx > 0 && !afterDash.startsWith("{") && !afterDash.startsWith("[")) {
      const key = String(parseYamlScalar(afterDash.slice(0, colonIdx))).trim()
      const rawRest = afterDash.slice(colonIdx + 1).trim()
      const obj: Record<string, unknown> = {}
      if (rawRest.length === 0) {
        const nested = parseYamlBlock(lines, idx + 1, seqIndent + 2)
        obj[key] = nested.value
        idx = nested.nextIndex
      } else {
        obj[key] = parseYamlScalar(rawRest)
        idx += 1
      }
      // Continue reading sibling keys indented deeper than the dash
      while (idx < lines.length) {
        const subLine = lines[idx]!
        const subTrimmed = subLine.trim()
        if (subTrimmed.length === 0 || subTrimmed.startsWith("#")) {
          idx += 1
          continue
        }
        const subIndent = lineIndent(subLine)
        if (subIndent <= seqIndent) break
        const subColon = findKeyValueColon(subTrimmed)
        if (subColon <= 0) {
          idx += 1
          continue
        }
        const subKey = String(parseYamlScalar(subTrimmed.slice(0, subColon))).trim()
        const subRawVal = subTrimmed.slice(subColon + 1).trim()
        if (subRawVal.length === 0) {
          const nested = parseYamlBlock(lines, idx + 1, subIndent + 1)
          obj[subKey] = nested.value
          idx = nested.nextIndex
        } else {
          obj[subKey] = parseYamlScalar(subRawVal)
          idx += 1
        }
      }
      items.push(obj)
      continue
    }

    items.push(parseYamlScalar(afterDash))
    idx += 1
  }

  return { value: items, nextIndex: idx }
}

function parseYamlMapping(
  lines: ReadonlyArray<string>,
  startIndex: number,
  mapIndent: number
): { readonly value: Record<string, unknown>; readonly nextIndex: number } {
  const out: Record<string, unknown> = {}
  let idx = startIndex

  while (idx < lines.length) {
    const line = lines[idx]!
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      idx += 1
      continue
    }
    const indent = lineIndent(line)
    if (indent < mapIndent) break
    if (indent > mapIndent) {
      idx += 1
      continue
    }
    const colonIdx = findKeyValueColon(trimmed)
    if (colonIdx <= 0) {
      idx += 1
      continue
    }
    const key = String(parseYamlScalar(trimmed.slice(0, colonIdx))).trim()
    const rawVal = trimmed.slice(colonIdx + 1).trim()

    if (rawVal === "|" || rawVal === "|-" || rawVal === ">" || rawVal === ">-") {
      const folded = rawVal.startsWith(">")
      const blockLines: Array<string> = []
      let blockIndent: number | undefined
      idx += 1
      while (idx < lines.length) {
        const candidate = lines[idx]!
        if (candidate.trim().length === 0) {
          blockLines.push("")
          idx += 1
          continue
        }
        const candIndent = lineIndent(candidate)
        if (candIndent <= mapIndent) break
        if (blockIndent === undefined) blockIndent = candIndent
        blockLines.push(candidate.slice(Math.min(blockIndent, candIndent)))
        idx += 1
      }
      const joined = folded ? blockLines.join(" ").replace(/\s+/g, " ") : blockLines.join("\n")
      out[key] = joined.trim()
      continue
    }

    if (rawVal.length === 0) {
      // Peek ahead for indented child block (or sequence at same indent)
      let look = idx + 1
      while (look < lines.length) {
        const t = lines[look]!.trim()
        if (t.length === 0 || t.startsWith("#")) {
          look += 1
          continue
        }
        break
      }
      if (look < lines.length) {
        const nextIndent = lineIndent(lines[look]!)
        const nextTrimmed = lines[look]!.trim()
        if (nextIndent > mapIndent) {
          const nested = parseYamlBlock(lines, look, nextIndent)
          out[key] = nested.value
          idx = nested.nextIndex
          continue
        }
        if (nextIndent === mapIndent && (nextTrimmed.startsWith("- ") || nextTrimmed === "-")) {
          const nested = parseYamlSequence(lines, look, nextIndent)
          out[key] = nested.value
          idx = nested.nextIndex
          continue
        }
      }
      out[key] = ""
      idx += 1
      continue
    }

    out[key] = parseYamlScalar(rawVal)
    idx += 1
  }

  return { value: out, nextIndex: idx }
}

/**
 * Parse YAML frontmatter delimited by leading `---` ... `---` from a Markdown file.
 * Supports scalars, booleans, arrays (inline & block), nested objects/mappings,
 * and folded/literal multiline strings without external dependencies.
 */
export function parseYamlFrontmatter(rawMarkdown: string): ParsedYamlFrontmatter {
  const normalized = rawMarkdown.charCodeAt(0) === 0xfeff ? rawMarkdown.slice(1) : rawMarkdown
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized)
  if (!match) {
    return { frontmatter: {}, body: normalized, hasFrontmatter: false }
  }
  const yamlText = match[1]!
  const body = normalized.slice(match[0].length)
  const lines = yamlText.replace(/\r\n/g, "\n").split("\n")
  const parsed = parseYamlMapping(lines, 0, 0)
  return {
    frontmatter: parsed.value,
    body,
    hasFrontmatter: true
  }
}

export function normalizeFrontmatterStringList(
  value: unknown,
  options: { readonly splitCommas?: boolean | undefined } = {}
): ReadonlyArray<string> | undefined {
  const splitCommas = options.splitCommas !== false
  if (Array.isArray(value)) {
    const out: Array<string> = []
    for (const item of value) {
      if (typeof item === "string") {
        const trimmed = item.trim()
        if (trimmed.length > 0) out.push(trimmed)
      }
    }
    return out.length > 0 ? out : undefined
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed.length === 0) return undefined
    if (!splitCommas) return [trimmed]
    const parts = splitTopLevel(trimmed, ",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
    return parts.length > 0 ? parts : undefined
  }
  return undefined
}

export function normalizeFrontmatterBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value
  if (typeof value === "string") {
    const low = value.trim().toLowerCase()
    if (low === "true" || low === "yes" || low === "1") return true
    if (low === "false" || low === "no" || low === "0") return false
  }
  return undefined
}

export function normalizeFrontmatterString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseSkillFrontmatterHooks(rawHooks: unknown): ReadonlyArray<HookDefinition> | undefined {
  if (rawHooks === undefined || rawHooks === null) return undefined
  try {
    const parsed = parseHookDefinitionsFromSettingsJson(
      JSON.stringify({ hooks: rawHooks }),
      "session"
    )
    return parsed.length > 0 ? parsed : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Ancestor Git-Root Discovery & Symlink Deduplication
// ---------------------------------------------------------------------------

export function safeRealpathSync(filePath: string): string {
  try {
    return fs.realpathSync(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

/**
 * Find the nearest enclosing directory containing `.git` starting from `startDir`.
 * Stops before filesystem root `/` so we never scan root directories.
 */
export function findEnclosingGitRoot(startDir: string): string | undefined {
  let current = path.resolve(startDir)
  while (true) {
    const parent = path.dirname(current)
    if (parent === current) {
      return undefined
    }
    try {
      if (fs.existsSync(path.join(current, ".git"))) {
        return current
      }
    } catch {
      return undefined
    }
    current = parent
  }
}

/**
 * Collect directories from `cwd` walking upward to `gitRoot` (inclusive).
 * If `cwd` is not inside a git repository, returns `[path.resolve(cwd)]`.
 */
export function collectAncestorDirsToGitRoot(cwd: string): ReadonlyArray<string> {
  const resolvedCwd = path.resolve(cwd)
  const gitRoot = findEnclosingGitRoot(resolvedCwd)
  if (!gitRoot) return [resolvedCwd]

  const dirs: Array<string> = []
  let current = resolvedCwd
  while (true) {
    dirs.push(current)
    if (current === gitRoot) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

// ---------------------------------------------------------------------------
// Glob Matching for Conditional `paths:` Activation
// ---------------------------------------------------------------------------

function expandBraces(pattern: string, depth = 0): ReadonlyArray<string> {
  if (depth >= 4) return [pattern]
  const openIdx = pattern.indexOf("{")
  if (openIdx === -1) return [pattern]
  let braceDepth = 0
  let closeIdx = -1
  for (let i = openIdx; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === "{") braceDepth += 1
    else if (ch === "}") {
      braceDepth -= 1
      if (braceDepth === 0) {
        closeIdx = i
        break
      }
    }
  }
  if (closeIdx === -1) return [pattern]
  const prefix = pattern.slice(0, openIdx)
  const suffix = pattern.slice(closeIdx + 1)
  const options = splitTopLevel(pattern.slice(openIdx + 1, closeIdx), ",")
  const expanded: Array<string> = []
  for (const opt of options) {
    for (const tail of expandBraces(`${prefix}${opt}${suffix}`, depth + 1)) {
      expanded.push(tail)
    }
  }
  return expanded
}

function globSingleToRegExp(glob: string): RegExp {
  let out = "^"
  let i = 0
  while (i < glob.length) {
    const ch = glob[i]!
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          out += "(?:.*/)?"
          i += 3
          continue
        }
        out += ".*"
        i += 2
        continue
      }
      out += "[^/]*"
      i += 1
      continue
    }
    if (ch === "?") {
      out += "[^/]"
      i += 1
      continue
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
    i += 1
  }
  out += "$"
  return new RegExp(out)
}

function normalizePosixRelPath(filePath: string, cwd: string): string {
  const trimmed = filePath.trim()
  if (trimmed.length === 0) return ""
  const resolved = path.isAbsolute(trimmed) ? path.relative(cwd, trimmed) : trimmed
  return resolved.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "")
}

export function matchesWorkspaceGlob(pattern: string, relativePosixPath: string): boolean {
  const cleanPattern = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "")
  if (cleanPattern.length === 0 || relativePosixPath.length === 0) return false
  const candidates = expandBraces(cleanPattern)
  const basename = path.posix.basename(relativePosixPath)
  for (const cand of candidates) {
    const re = globSingleToRegExp(cand)
    if (re.test(relativePosixPath)) return true
    if (!cand.includes("/") && re.test(basename)) return true
  }
  return false
}

export function matchesSkillPaths(
  skill: Pick<DiscoveredSkillEntry, "paths">,
  filePath: string,
  cwd: string
): boolean {
  if (!skill.paths || skill.paths.length === 0) return false
  const rel = normalizePosixRelPath(filePath, cwd)
  if (rel.length === 0 || rel.startsWith("..")) return false
  return skill.paths.some((glob) => matchesWorkspaceGlob(glob, rel))
}

// ---------------------------------------------------------------------------
// Skill Parsing & Unified Discovery
// ---------------------------------------------------------------------------

export function parseSkillFile(
  skillMdPath: string,
  meta: {
    readonly fallbackName: string
    readonly scope: "workspace" | "global" | "plugin"
    readonly sourceDir: string
    readonly pluginName?: string | undefined
  }
): DiscoveredSkillEntry | undefined {
  try {
    const raw = fs.readFileSync(skillMdPath, "utf8")
    const { frontmatter } = parseYamlFrontmatter(raw)
    const name = normalizeFrontmatterString(frontmatter["name"]) ?? meta.fallbackName
    const description = normalizeFrontmatterString(frontmatter["description"]) ?? ""
    const whenToUse =
      normalizeFrontmatterString(frontmatter["when_to_use"]) ??
      normalizeFrontmatterString(frontmatter["whenToUse"])
    const paths = normalizeFrontmatterStringList(frontmatter["paths"], { splitCommas: true })
    const rawContext = normalizeFrontmatterString(frontmatter["context"])?.toLowerCase()
    const context: SkillContextMode = rawContext === "fork" ? "fork" : "inline"
    const agent = normalizeFrontmatterString(frontmatter["agent"])
    const model = normalizeFrontmatterString(frontmatter["model"])
    const effort = normalizeFrontmatterString(frontmatter["effort"])
    const allowedTools = normalizeFrontmatterStringList(
      frontmatter["allowed-tools"] ??
        frontmatter["allowedTools"] ??
        frontmatter["allowed_tools"],
      { splitCommas: true }
    )
    const hooks = parseSkillFrontmatterHooks(frontmatter["hooks"])
    const argumentHint =
      normalizeFrontmatterString(frontmatter["argument-hint"]) ??
      normalizeFrontmatterString(frontmatter["argumentHint"]) ??
      normalizeFrontmatterString(frontmatter["argument_hint"])
    const disableModelInvocation = normalizeFrontmatterBoolean(
      frontmatter["disable-model-invocation"] ?? frontmatter["disableModelInvocation"]
    )
    const userInvocable = normalizeFrontmatterBoolean(
      frontmatter["user-invocable"] ?? frontmatter["userInvocable"]
    )
    const realPath = safeRealpathSync(skillMdPath)

    return {
      name,
      description,
      skillPath: skillMdPath,
      realPath,
      scope: meta.scope,
      source: meta.scope,
      sourceDir: meta.sourceDir,
      ...(meta.pluginName !== undefined ? { pluginName: meta.pluginName } : {}),
      ...(whenToUse !== undefined ? { whenToUse } : {}),
      ...(paths !== undefined ? { paths } : {}),
      context,
      ...(agent !== undefined ? { agent } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(allowedTools !== undefined ? { allowedTools } : {}),
      ...(hooks !== undefined ? { hooks } : {}),
      ...(argumentHint !== undefined ? { argumentHint } : {}),
      ...(disableModelInvocation !== undefined ? { disableModelInvocation } : {}),
      ...(userInvocable !== undefined ? { userInvocable } : {})
    }
  } catch {
    return undefined
  }
}

export interface DiscoverSkillsOptions {
  readonly homeDir?: string | undefined
  readonly pluginSkills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  /**
   * Include curated bundled skills (`verify`, `simplify`, `debug`, `batch`, `loop`)
   * registered with `source: "bundled"` at lowest precedence (overridable by
   * workspace, global, or plugin skills). Defaults to `true` in `discoverSkills()`
   * and `false` in legacy `discoverAllSkills()` unless explicitly enabled.
   */
  readonly includeBundled?: boolean | undefined
}

export function discoverAllSkills(
  cwd: string,
  options: DiscoverSkillsOptions = {}
): ReadonlyArray<DiscoveredSkillEntry> {
  const results: Array<DiscoveredSkillEntry> = []
  const seenNames = new Set<string>()
  const seenRealPaths = new Set<string>()
  const scannedBaseDirs = new Set<string>()

  const tryPush = (entry: DiscoveredSkillEntry | undefined, fallbackSource?: SkillSource): void => {
    if (!entry) return
    const key = entry.name.trim().toLowerCase()
    if (key.length === 0 || seenNames.has(key)) return
    const isVirtualPath =
      entry.skillPath.startsWith("<bundled>:") || entry.skillPath.startsWith("bundled://")
    const real = entry.realPath ?? (isVirtualPath ? entry.skillPath : safeRealpathSync(entry.skillPath))
    if (seenRealPaths.has(real)) return
    seenNames.add(key)
    seenRealPaths.add(real)
    const resolvedSource: SkillSource =
      entry.source ??
      fallbackSource ??
      (entry.sourceDir === "<bundled>" || isVirtualPath ? "bundled" : entry.scope)
    results.push({ ...entry, realPath: real, source: resolvedSource })
  }

  const scanSkillSubdir = (
    baseDir: string,
    relSub: string,
    scope: "workspace" | "global"
  ): void => {
    const fullSkillsRoot = path.join(baseDir, relSub)
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(fullSkillsRoot, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const skillMdPath = path.join(fullSkillsRoot, entry.name, "SKILL.md")
      try {
        if (!fs.existsSync(skillMdPath)) continue
      } catch {
        continue
      }
      const parsed = parseSkillFile(skillMdPath, {
        fallbackName: entry.name,
        scope,
        sourceDir: relSub
      })
      tryPush(parsed)
    }
  }

  if (cwd && cwd.trim().length > 0) {
    const ancestorDirs = collectAncestorDirsToGitRoot(cwd)
    for (const dir of ancestorDirs) {
      const realDir = safeRealpathSync(dir)
      if (scannedBaseDirs.has(realDir)) continue
      scannedBaseDirs.add(realDir)
      for (const relSub of SKILL_SUBDIRS) {
        scanSkillSubdir(dir, relSub, "workspace")
      }
    }
  }

  const home = options.homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    const resolvedHome = path.resolve(home)
    const realHome = safeRealpathSync(resolvedHome)
    if (!scannedBaseDirs.has(realHome)) {
      scannedBaseDirs.add(realHome)
      for (const relSub of [...SKILL_SUBDIRS, ...GLOBAL_EXTRA_SKILL_SUBDIRS]) {
        scanSkillSubdir(resolvedHome, relSub, "global")
      }
    }
  }

  for (const pluginSkill of options.pluginSkills ?? []) {
    tryPush(pluginSkill, "plugin")
  }

  for (const bundled of getBundledWorkflowSkills()) {
    tryPush(bundled, "bundled")
  }

  if (options.includeBundled === true) {
    for (const curated of getCuratedBundledSkills()) {
      tryPush(curated, "bundled")
    }
  }

  return results
}

/**
 * Primary v0.2 skill discovery entrypoint: discovers workspace, global, plugin,
 * workflow, and curated bundled skills (`verify`, `simplify`, `debug`, `batch`, `loop`)
 * with `source: "bundled"` (overridable by workspace/global/plugin skills of the same name).
 */
export function discoverSkills(
  cwd: string,
  options: DiscoverSkillsOptions = {}
): ReadonlyArray<DiscoveredSkillEntry> {
  return discoverAllSkills(cwd, {
    includeBundled: true,
    ...options
  })
}

export function discoverCustomSlashCommands(
  cwd: string,
  options: {
    readonly homeDir?: string | undefined
    readonly pluginCommands?: ReadonlyArray<DiscoveredCustomCommand> | undefined
  } = {}
): ReadonlyArray<DiscoveredCustomCommand> {
  const results: Array<DiscoveredCustomCommand> = []
  const seen = new Set<string>()
  const seenRealPaths = new Set<string>()
  const scannedBaseDirs = new Set<string>()

  const scan = (baseDir: string, scope: "workspace" | "global"): void => {
    const realBase = safeRealpathSync(baseDir)
    if (scannedBaseDirs.has(realBase)) return
    scannedBaseDirs.add(realBase)

    for (const relSub of COMMAND_SUBDIRS) {
      const root = path.join(baseDir, relSub)
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue
        const fullPath = path.join(root, entry.name)
        const real = safeRealpathSync(fullPath)
        if (seenRealPaths.has(real)) continue
        const cmdName = entry.name.slice(0, -3).trim().toLowerCase()
        if (cmdName.length === 0 || seen.has(cmdName)) continue
        try {
          const content = fs.readFileSync(fullPath, "utf8").trim()
          const { frontmatter, body } = parseYamlFrontmatter(content)
          const firstLine =
            normalizeFrontmatterString(frontmatter["description"]) ??
            body
              .split("\n")
              .map((l) => l.replace(/^#+\s*/, "").trim())
              .find((l) => l.length > 0 && !l.startsWith("---")) ??
            `Run custom command /${cmdName}`
          const argumentHint =
            normalizeFrontmatterString(frontmatter["argument-hint"]) ??
            normalizeFrontmatterString(frontmatter["argumentHint"])
          seen.add(cmdName)
          seenRealPaths.add(real)
          results.push({
            name: cmdName,
            description: firstLine.slice(0, 72),
            filePath: fullPath,
            scope,
            ...(argumentHint !== undefined ? { argumentHint } : {})
          })
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  if (cwd.trim().length > 0) {
    for (const dir of collectAncestorDirsToGitRoot(cwd)) {
      scan(dir, "workspace")
    }
  }
  const home = options.homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    scan(path.resolve(home), "global")
  }
  for (const pluginCmd of options.pluginCommands ?? []) {
    const key = pluginCmd.name.trim().toLowerCase()
    if (key.length === 0 || seen.has(key)) continue
    seen.add(key)
    results.push({ ...pluginCmd, name: key })
  }
  return results
}

export function expandCustomCommandPrompt(
  command: DiscoveredCustomCommand,
  rawArgs: string
): string | undefined {
  try {
    const raw =
      command.inlinePrompt !== undefined
        ? command.inlinePrompt.trim()
        : fs.readFileSync(command.filePath, "utf8").trim()
    if (raw.length === 0) return undefined
    const { body, hasFrontmatter } = parseYamlFrontmatter(raw)
    const effective = (hasFrontmatter ? body : raw).trim()
    if (effective.length === 0) return undefined
    if (effective.includes("$ARGUMENTS")) {
      return effective.replaceAll("$ARGUMENTS", rawArgs.trim())
    }
    return rawArgs.trim().length > 0
      ? `${effective}\n\nUser arguments: ${rawArgs.trim()}`
      : effective
  } catch {
    return undefined
  }
}

export function readSkillBody(skill: DiscoveredSkillEntry): string | undefined {
  try {
    const bundled =
      getBundledWorkflowSkillContent(skill.skillPath) ??
      getCuratedBundledSkillContent(skill.skillPath)
    const raw =
      bundled !== undefined
        ? bundled.trim()
        : fs.readFileSync(skill.skillPath, "utf8").trim()
    if (raw.length === 0) return undefined
    return raw.length > MAX_SKILL_BODY_CHARS
      ? `${raw.slice(0, MAX_SKILL_BODY_CHARS)}\n…[truncated skill instructions]`
      : raw
  } catch {
    return undefined
  }
}

export function expandSkillPrompt(
  skill: DiscoveredSkillEntry,
  rawArgs: string
): string | undefined {
  const clipped = readSkillBody(skill)
  if (!clipped) return undefined
  const taskPart =
    rawArgs.trim().length > 0
      ? `User request: ${rawArgs.trim()}`
      : `Follow the '${skill.name}' skill instructions for the current workspace.`
  return `<skill name="${skill.name}" path="${skill.skillPath}">\n${clipped}\n</skill>\n\n${taskPart}`
}

// ---------------------------------------------------------------------------
// Character-Budgeted Incremental Skill Listing (replaces hardcoded slice(0,16))
// ---------------------------------------------------------------------------

export interface BudgetedSkillListing {
  readonly text: string
  readonly includedCount: number
  readonly overflowCount: number
  readonly totalEligible: number
}

export function formatBudgetedSkillListing(
  skills: ReadonlyArray<DiscoveredSkillEntry>,
  budgetChars: number = DEFAULT_SKILL_LIST_BUDGET_CHARS
): BudgetedSkillListing {
  const eligible = skills.filter((s) => s.disableModelInvocation !== true)
  if (eligible.length === 0) {
    return {
      text: "none",
      includedCount: 0,
      overflowCount: 0,
      totalEligible: 0
    }
  }

  const effectiveBudget = Math.max(120, Math.floor(budgetChars))
  const reserveForOverflow = 72
  const entries: Array<string> = []
  let usedChars = 0

  for (let i = 0; i < eligible.length; i += 1) {
    const s = eligible[i]!
    const summaryRaw = (s.whenToUse ?? s.description ?? "").replace(/\s+/g, " ").trim()
    const summary = summaryRaw.length > 90 ? `${summaryRaw.slice(0, 87)}...` : summaryRaw
    const tags: Array<string> = []
    if (s.context === "fork") tags.push("fork")
    if (s.paths && s.paths.length > 0) tags.push(`paths:${s.paths.slice(0, 2).join(",")}`)
    const tagPart = tags.length > 0 ? ` [${tags.join(" · ")}]` : ""
    const item = summary.length > 0 ? `${s.name}${tagPart} (${summary})` : `${s.name}${tagPart}`

    const sepLen = entries.length > 0 ? 2 : 0
    const remainingAfter = eligible.length - (i + 1)
    const cap = remainingAfter > 0 ? effectiveBudget - reserveForOverflow : effectiveBudget
    if (entries.length > 0 && usedChars + sepLen + item.length > cap) {
      break
    }
    entries.push(item)
    usedChars += sepLen + item.length
  }

  const includedCount = entries.length
  const overflowCount = eligible.length - includedCount
  const listText = entries.join("; ")
  const text =
    overflowCount > 0
      ? `${listText}; … (+${overflowCount} more skill${overflowCount === 1 ? "" : "s"} available via /skills or skill({ name }))`
      : listText

  return {
    text,
    includedCount,
    overflowCount,
    totalEligible: eligible.length
  }
}

/**
 * Format compaction-immune `<invoked_skills>` block preserving actively invoked
 * skill instructions across context compaction.
 */
export function formatInvokedSkillsBlock(
  invoked: ReadonlyArray<InvokedSkillRecord>,
  maxTotalChars: number = MAX_INVOKED_SKILLS_BLOCK_CHARS
): string {
  if (invoked.length === 0) return ""
  const blocks: Array<string> = []
  let total = 0
  const perSkillBudget = Math.max(1_000, Math.floor(maxTotalChars / Math.max(1, invoked.length)))

  for (const item of invoked) {
    const clipped =
      item.content.length > perSkillBudget
        ? `${item.content.slice(0, perSkillBudget)}\n…[trimmed for compaction survival]`
        : item.content
    const matchedAttr = item.matchedPath ? ` matched_path="${item.matchedPath}"` : ""
    const block = `<skill name="${item.name}" path="${item.skillPath}" source="${item.source}"${matchedAttr}>\n${clipped}\n</skill>`
    if (blocks.length > 0 && total + block.length > maxTotalChars) {
      break
    }
    blocks.push(block)
    total += block.length
  }
  if (blocks.length === 0) return ""
  return `<invoked_skills>\n${blocks.join("\n")}\n</invoked_skills>`
}

// ---------------------------------------------------------------------------
// `skill` Tool (inline + `context: fork` execution)
// ---------------------------------------------------------------------------

const SkillToolArgsJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.NonEmptyString,
    args: Schema.optionalKey(Schema.String)
  })
)

export interface SkillForkInvocationInput {
  readonly skill: DiscoveredSkillEntry
  readonly args: string
  readonly expandedPrompt: string
  readonly body: string
  readonly context: WorkspaceToolContext
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
}

export interface SkillRuntimeHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
}

export interface SkillToolOptions {
  readonly onSkillInvoked?:
    | ((skill: DiscoveredSkillEntry, body: string, source: "tool" | "slash" | "paths") => void)
    | undefined
  readonly executeForkedSkill?:
    | ((input: SkillForkInvocationInput) => Effect.Effect<WorkspaceToolOutput>)
    | undefined
  readonly budgetChars?: number | undefined
}

export interface SkillWorkspaceTool extends WorkspaceTool {
  readonly executeWithHooks: (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks?: SkillRuntimeHooks
  ) => Effect.Effect<WorkspaceToolOutput>
}

export function isSkillTool(tool: WorkspaceTool): tool is SkillWorkspaceTool {
  return tool.name === "skill" && "executeWithHooks" in tool
}

export function createSkillTool(
  skillsOrGetter: ReadonlyArray<DiscoveredSkillEntry> | (() => ReadonlyArray<DiscoveredSkillEntry>),
  options: SkillToolOptions = {}
): SkillWorkspaceTool {
  const resolveSkills = (): ReadonlyArray<DiscoveredSkillEntry> =>
    typeof skillsOrGetter === "function" ? skillsOrGetter() : skillsOrGetter

  const initialListing = formatBudgetedSkillListing(
    resolveSkills(),
    options.budgetChars ?? DEFAULT_SKILL_LIST_BUDGET_CHARS
  )

  const executeWithHooks = (
    rawArgs: string,
    context: WorkspaceToolContext,
    hooks: SkillRuntimeHooks = {}
  ): Effect.Effect<WorkspaceToolOutput> =>
    Effect.suspend(() => {
      const skills = resolveSkills()
      const byName = new Map(skills.map((s) => [s.name.toLowerCase(), s]))
      const decoded = Schema.decodeOption(SkillToolArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) {
        return Effect.succeed({
          ok: false,
          preview: "invalid skill name",
          content: "Invalid `skill` arguments. Expected `{ name: string, args?: string }`."
        })
      }
      const hit = byName.get(decoded.value.name.trim().toLowerCase())
      if (!hit) {
        const listing = formatBudgetedSkillListing(
          skills,
          options.budgetChars ?? DEFAULT_SKILL_LIST_BUDGET_CHARS
        )
        return Effect.succeed({
          ok: false,
          preview: "skill not found",
          content: `Skill '${decoded.value.name}' not found. Available: ${listing.text}.`
        })
      }
      if (hit.disableModelInvocation === true) {
        return Effect.succeed({
          ok: false,
          preview: "model invocation disabled",
          content: `Skill '${hit.name}' has \`disable-model-invocation: true\` and cannot be invoked automatically by the model. Ask the user to run \`/${hit.name}\`.`
        })
      }

      const clipped = readSkillBody(hit)
      if (!clipped) {
        return Effect.succeed({
          ok: false,
          preview: "read failed",
          content: `Failed to read ${hit.skillPath}.`
        })
      }

      options.onSkillInvoked?.(hit, clipped, "tool")

      const userArgs = decoded.value.args?.trim() ?? ""
      if (hit.context === "fork" && options.executeForkedSkill) {
        const expandedPrompt =
          expandSkillPrompt(hit, userArgs) ??
          `<skill name="${hit.name}" path="${hit.skillPath}">\n${clipped}\n</skill>`
        return options.executeForkedSkill({
          skill: hit,
          args: userArgs,
          expandedPrompt,
          body: clipped,
          context,
          signal: hooks.signal,
          fetchImpl: hooks.fetchImpl,
          onApprovalRequest: hooks.onApprovalRequest,
          onProgress: hooks.onProgress
        })
      }

      return Effect.succeed({
        ok: true,
        preview: `${clipped.split("\n").length} lines`,
        content: `<skill name="${hit.name}" path="${hit.skillPath}">\n${clipped}\n</skill>`
      })
    })

  return {
    name: "skill",
    description: `Load full SKILL.md instructions for a discovered workspace, global, or plugin skill (skills marked [fork] execute in an isolated forked subagent). Discovered skills: ${initialListing.text}.`,
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Exact name of the skill to load (see /skills)."
        },
        args: {
          type: "string",
          description: "Optional arguments or task prompt passed to the skill (especially useful for `context: fork` skills)."
        }
      },
      required: ["name"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => resolveSkills().some((s) => s.disableModelInvocation !== true),
    isConcurrencySafe: () => true,
    isReadOnly: (input) => {
      if (typeof input === "object" && input !== null && "name" in input) {
        const rawName = (input as { readonly name?: unknown }).name
        if (typeof rawName === "string") {
          const hit = resolveSkills().find(
            (s) => s.name.toLowerCase() === rawName.trim().toLowerCase()
          )
          if (hit?.context === "fork") return false
        }
      }
      return true
    },
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(SkillToolArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.name : ""
    },
    executeRaw: (rawArgs, context) => executeWithHooks(rawArgs, context),
    executeWithHooks
  }
}

export function buildDynamicSlashDescriptors(
  skills: ReadonlyArray<DiscoveredSkillEntry>,
  commands: ReadonlyArray<DiscoveredCustomCommand>
): ReadonlyArray<SlashCommandDescriptor> {
  const out: Array<SlashCommandDescriptor> = []
  const seen = new Set<string>()
  for (const cmd of commands) {
    seen.add(cmd.name)
    out.push({
      name: cmd.name,
      argsHint: cmd.argumentHint ?? "[args]",
      description: `[cmd] ${cmd.description}`
    })
  }
  for (const skill of skills) {
    if (skill.userInvocable === false) continue
    const key = skill.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      name: key,
      argsHint: skill.argumentHint ?? "[prompt]",
      description: `[skill${skill.context === "fork" ? ":fork" : ""}] ${skill.description || skill.name}`
    })
  }
  return out
}

export function formatSkillsAndCommandsList(
  skills: ReadonlyArray<DiscoveredSkillEntry>,
  commands: ReadonlyArray<DiscoveredCustomCommand>
): string {
  const lines: Array<string> = []
  if (skills.length === 0 && commands.length === 0) {
    return "No skills or custom commands discovered in .agents/{skills,commands}, .openagents/{skills,commands}, or plugins."
  }
  if (skills.length > 0) {
    lines.push(`Skills (${skills.length}):`)
    for (const s of skills) {
      const desc = s.description ? ` — ${s.description.slice(0, 72)}` : ""
      const badges: Array<string> = [s.scope]
      if (s.pluginName) badges.push(`plugin:${s.pluginName}`)
      else badges.push(s.sourceDir)
      if (s.context === "fork") badges.push("fork")
      if (s.paths && s.paths.length > 0) badges.push(`paths:${s.paths.join(",")}`)
      if (s.disableModelInvocation) badges.push("manual-only")
      lines.push(`  /${s.name} [${badges.join(" · ")}]${desc}`)
    }
  }
  if (commands.length > 0) {
    if (lines.length > 0) lines.push("")
    lines.push(`Custom commands (${commands.length}):`)
    for (const c of commands) {
      const scopeTag = c.pluginName ? `plugin:${c.pluginName}` : c.scope
      lines.push(`  /${c.name} [${scopeTag}] — ${c.description}`)
    }
  }
  lines.push("")
  lines.push("Invoke any skill or command directly with `/<name> [args]`.")
  return lines.join("\n")
}

// ---------------------------------------------------------------------------
// Debounced `fs.watch` SKILL.md Hot-Reload Watcher
// ---------------------------------------------------------------------------

export const DEFAULT_SKILL_HOT_RELOAD_DEBOUNCE_MS = 150

export interface SkillHotReloadEvent {
  readonly skills: ReadonlyArray<DiscoveredSkillEntry>
  readonly changedPath?: string | undefined
  readonly eventType?: string | undefined
  readonly revision: number
}

export interface CreateSkillHotReloadWatcherOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly pluginSkills?:
    | ReadonlyArray<DiscoveredSkillEntry>
    | (() => ReadonlyArray<DiscoveredSkillEntry>)
    | undefined
  readonly includeBundled?: boolean | undefined
  readonly extraWatchDirs?: ReadonlyArray<string> | undefined
  readonly debounceMs?: number | undefined
  readonly onReload: (event: SkillHotReloadEvent) => void
  readonly onError?: ((error: unknown, dir: string) => void) | undefined
}

export interface SkillHotReloadWatcher {
  readonly getSkills: () => ReadonlyArray<DiscoveredSkillEntry>
  readonly refreshNow: (changedPath?: string, eventType?: string) => ReadonlyArray<DiscoveredSkillEntry>
  readonly getWatchedDirs: () => ReadonlyArray<string>
  readonly isDisposed: () => boolean
  readonly dispose: () => void
}

function collectCandidateSkillWatchRoots(
  cwd: string,
  homeDir: string | undefined,
  extraWatchDirs: ReadonlyArray<string> | undefined
): ReadonlyArray<string> {
  const roots = new Set<string>()
  const addIfExistingDir = (dir: string): void => {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        roots.add(safeRealpathSync(dir))
      }
    } catch {
      // Skip inaccessible directories
    }
  }

  if (cwd.trim().length > 0) {
    for (const ancestor of collectAncestorDirsToGitRoot(cwd)) {
      for (const relSub of SKILL_SUBDIRS) {
        addIfExistingDir(path.join(ancestor, relSub))
      }
    }
  }

  const home = homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    const resolvedHome = path.resolve(home)
    for (const relSub of [...SKILL_SUBDIRS, ...GLOBAL_EXTRA_SKILL_SUBDIRS]) {
      addIfExistingDir(path.join(resolvedHome, relSub))
    }
  }

  for (const extra of extraWatchDirs ?? []) {
    if (extra.trim().length > 0) {
      addIfExistingDir(path.resolve(extra))
    }
  }

  return [...roots]
}

function collectSkillWatchDirs(roots: ReadonlyArray<string>): ReadonlyArray<string> {
  const dirs = new Set<string>()
  for (const root of roots) {
    dirs.add(root)
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
        const child = path.join(root, entry.name)
        try {
          if (fs.statSync(child).isDirectory()) {
            dirs.add(safeRealpathSync(child))
          }
        } catch {
          // Ignore broken symlinks or vanishing directories
        }
      }
    } catch {
      // Ignore vanishing root
    }
  }
  return [...dirs]
}

function computeSkillSnapshotFingerprint(skills: ReadonlyArray<DiscoveredSkillEntry>): string {
  const parts: Array<string> = []
  for (const skill of skills) {
    let mtimeKey = "virtual"
    if (!skill.skillPath.startsWith("<bundled>:") && !skill.skillPath.startsWith("bundled://")) {
      try {
        const stat = fs.statSync(skill.skillPath)
        mtimeKey = `${Math.trunc(stat.mtimeMs)}:${stat.size}`
      } catch {
        mtimeKey = "missing"
      }
    }
    parts.push(
      `${skill.name}|${skill.source ?? skill.scope}|${skill.description}|${skill.skillPath}|${mtimeKey}`
    )
  }
  return parts.join("\n")
}

function isRelevantSkillWatchFilename(filename: string | undefined): boolean {
  if (!filename || filename.trim().length === 0) return true
  const base = path.basename(filename)
  if (base === "SKILL.md") return true
  // Creating/renaming a skill directory inside a watched skills root has no file extension
  if (!base.includes(".")) return true
  return false
}

/**
 * Create a debounced `fs.watch` hot-reload watcher over discovered skill roots
 * and their immediate skill subdirectories. Automatically re-attaches watchers
 * when new skill folders appear and cleans up all handles on `dispose()`.
 */
export function createSkillHotReloadWatcher(
  options: CreateSkillHotReloadWatcherOptions
): SkillHotReloadWatcher {
  const debounceMs = Math.max(10, Math.floor(options.debounceMs ?? DEFAULT_SKILL_HOT_RELOAD_DEBOUNCE_MS))
  const includeBundled = options.includeBundled !== false
  const resolvePluginSkills = (): ReadonlyArray<DiscoveredSkillEntry> | undefined =>
    typeof options.pluginSkills === "function" ? options.pluginSkills() : options.pluginSkills

  const runDiscovery = (): ReadonlyArray<DiscoveredSkillEntry> =>
    discoverAllSkills(options.cwd, {
      homeDir: options.homeDir,
      pluginSkills: resolvePluginSkills(),
      includeBundled
    })

  let disposed = false
  let revision = 0
  let currentSkills: ReadonlyArray<DiscoveredSkillEntry> = runDiscovery()
  let currentFingerprint = computeSkillSnapshotFingerprint(currentSkills)
  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let pendingChangedPath: string | undefined
  let pendingEventType: string | undefined
  const watchers = new Map<string, fs.FSWatcher>()
  const fileWatchers = new Map<string, fs.FSWatcher>()

  const closeWatcherForDir = (dir: string): void => {
    const existing = watchers.get(dir)
    if (!existing) return
    watchers.delete(dir)
    try {
      existing.close()
    } catch {
      // Ignore already-closed watcher
    }
  }

  const closeWatcherForFile = (filePath: string): void => {
    const existing = fileWatchers.get(filePath)
    if (!existing) return
    fileWatchers.delete(filePath)
    try {
      existing.close()
    } catch {
      // Ignore already-closed watcher
    }
  }

  const syncWatchers = (): void => {
    if (disposed) return
    const roots = collectCandidateSkillWatchRoots(
      options.cwd,
      options.homeDir,
      options.extraWatchDirs
    )
    const desiredDirs = new Set(collectSkillWatchDirs(roots))

    for (const activeDir of [...watchers.keys()]) {
      if (!desiredDirs.has(activeDir)) {
        closeWatcherForDir(activeDir)
      }
    }

    for (const dir of desiredDirs) {
      if (watchers.has(dir)) continue
      try {
        const watcher = fs.watch(dir, { persistent: false }, (eventType, filename) => {
          if (disposed) return
          const rawName = typeof filename === "string" ? filename : undefined
          if (!isRelevantSkillWatchFilename(rawName)) return
          pendingChangedPath = rawName ? path.join(dir, rawName) : dir
          pendingEventType = eventType
          scheduleReload()
        })
        watcher.on("error", (err) => {
          closeWatcherForDir(dir)
          try {
            options.onError?.(err, dir)
          } catch {
            // Never crash on observer error
          }
        })
        watchers.set(dir, watcher)
      } catch (err) {
        try {
          options.onError?.(err, dir)
        } catch {
          // Never crash on observer error
        }
      }
    }

    // Also attach direct file watchers (`kqueue` on macOS) to discovered `SKILL.md` files
    // so immediate edits never race asynchronous FSEvents directory stream startup under heavy load.
    const desiredFiles = new Set<string>()
    for (const dir of desiredDirs) {
      const candidateFile = path.join(dir, "SKILL.md")
      try {
        if (fs.statSync(candidateFile).isFile()) {
          desiredFiles.add(candidateFile)
        }
      } catch {
        // Ignore missing or unreadable SKILL.md
      }
    }
    for (const activeFile of [...fileWatchers.keys()]) {
      if (!desiredFiles.has(activeFile)) {
        closeWatcherForFile(activeFile)
      }
    }
    for (const filePath of desiredFiles) {
      if (fileWatchers.has(filePath)) continue
      try {
        const fw = fs.watch(filePath, { persistent: false }, (eventType) => {
          if (disposed) return
          pendingChangedPath = filePath
          pendingEventType = eventType
          scheduleReload()
        })
        fw.on("error", () => {
          closeWatcherForFile(filePath)
        })
        fileWatchers.set(filePath, fw)
      } catch {
        // Ignore vanished file
      }
    }
  }

  const emitReloadIfChanged = (
    changedPath?: string,
    eventType?: string,
    forceEmit = false
  ): ReadonlyArray<DiscoveredSkillEntry> => {
    if (disposed) return currentSkills
    syncWatchers()
    const nextSkills = runDiscovery()
    const nextFingerprint = computeSkillSnapshotFingerprint(nextSkills)
    const changed = nextFingerprint !== currentFingerprint
    currentSkills = nextSkills
    currentFingerprint = nextFingerprint
    if (changed || forceEmit) {
      revision += 1
      try {
        options.onReload({
          skills: currentSkills,
          ...(changedPath !== undefined ? { changedPath } : {}),
          ...(eventType !== undefined ? { eventType } : {}),
          revision
        })
      } catch {
        // Never allow observer errors to break watcher lifecycle
      }
    }
    return currentSkills
  }

  const scheduleReload = (): void => {
    if (disposed) return
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      if (disposed) return
      const changedPath = pendingChangedPath
      const eventType = pendingEventType
      pendingChangedPath = undefined
      pendingEventType = undefined
      emitReloadIfChanged(changedPath, eventType, false)
    }, debounceMs)
    debounceTimer.unref?.()
  }

  syncWatchers()

  return {
    getSkills: () => currentSkills,
    refreshNow: (changedPath?: string, eventType?: string) =>
      emitReloadIfChanged(changedPath, eventType, true),
    getWatchedDirs: () => [...watchers.keys()].sort(),
    isDisposed: () => disposed,
    dispose: () => {
      if (disposed) return
      disposed = true
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer)
        debounceTimer = undefined
      }
      pendingChangedPath = undefined
      pendingEventType = undefined
      for (const dir of [...watchers.keys()]) {
        closeWatcherForDir(dir)
      }
      for (const filePath of [...fileWatchers.keys()]) {
        closeWatcherForFile(filePath)
      }
    }
  }
}
