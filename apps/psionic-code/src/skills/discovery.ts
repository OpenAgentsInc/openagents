/**
 * Layer 3 — Full-featured Skills (`SKILL.md` + `agents/openai.yaml` sidecars)
 * and custom Markdown slash commands loader for Psionic Code.
 *
 * Delegates YAML frontmatter parsing, ancestor root discovery, glob matching,
 * `agents/openai.yaml` sidecar parsing, layered enable/disable rules, and
 * bounded directory discovery to `@openagentsinc/agent/skills/index.ts` (direct
 * subpath import — pulls zero cloud/BYOK/remote modules into `local-psionic`).
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_ADMIN_SKILLS_DIR,
  DEFAULT_PROJECT_ROOT_MARKERS,
  GLOBAL_EXTRA_SKILL_SUBDIRS,
  MAX_SCAN_DEPTH,
  MAX_SKILLS_DIRS_PER_ROOT,
  SKILL_SUBDIRS,
  collectAncestorDirsToGitRoot,
  collectAncestorDirsToProjectRoot,
  discoverSkillsWithReport as sharedDiscoverSkillsWithReport,
  expandHomePrefix,
  findEnclosingGitRoot,
  findProjectRoot,
  isFilesystemRoot,
  matchesSkillPaths,
  matchesWorkspaceGlob,
  normalizeFrontmatterBoolean,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  parseSkillFile as sharedParseSkillFile,
  parseSkillSidecar,
  parseYamlFrontmatter,
  resolveCandidateSkillRoots,
  resolveEffectiveDisableModelInvocation,
  resolveSkillEnabled,
  safeRealpathSync,
  splitTopLevelYaml,
  type DiscoverSkillsOptions as SharedDiscoverSkillsOptions,
  type DiscoveredSkillEntry as SharedDiscoveredSkillEntry,
  type ParseSkillFileMeta as SharedParseSkillFileMeta,
  type ParseSkillSidecarResult,
  type ParsedYamlFrontmatter,
  type PluginSkillRootInput,
  type ProjectRootWalkOptions,
  type ResolveSkillRootsOptions,
  type ResolvedSkillRoot,
  type SkillContextMode,
  type SkillDiagnostic,
  type SkillDiscoveryResult as SharedSkillDiscoveryResult,
  type SkillEnableRule,
  type SkillEnablementTarget,
  type SkillInterfaceMetadata,
  type SkillMetadata as SharedSkillMetadata,
  type SkillPolicyMetadata,
  type SkillScope,
  type SkillSidecarMetadata,
  type SkillSource,
  type SkillToolDependency,
  type SkillsSettings
} from "@openagentsinc/agent/skills/index.ts"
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
  BUNDLED_SKILL_NAMES,
  getCuratedBundledSkillContent,
  getCuratedBundledSkills,
  type BundledSkillName
} from "./bundled/index.ts"

export {
  BUNDLED_SKILL_NAMES,
  DEFAULT_ADMIN_SKILLS_DIR,
  DEFAULT_PROJECT_ROOT_MARKERS,
  GLOBAL_EXTRA_SKILL_SUBDIRS,
  MAX_SCAN_DEPTH,
  MAX_SKILLS_DIRS_PER_ROOT,
  SKILL_SUBDIRS,
  collectAncestorDirsToGitRoot,
  collectAncestorDirsToProjectRoot,
  expandHomePrefix,
  findEnclosingGitRoot,
  findProjectRoot,
  getCuratedBundledSkillContent,
  getCuratedBundledSkills,
  isFilesystemRoot,
  matchesSkillPaths,
  matchesWorkspaceGlob,
  normalizeFrontmatterBoolean,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  parseSkillSidecar,
  parseYamlFrontmatter,
  resolveCandidateSkillRoots,
  resolveEffectiveDisableModelInvocation,
  resolveSkillEnabled,
  safeRealpathSync,
  splitTopLevelYaml
}
export type {
  BundledSkillName,
  ParseSkillSidecarResult,
  ParsedYamlFrontmatter,
  PluginSkillRootInput,
  ProjectRootWalkOptions,
  ResolveSkillRootsOptions,
  ResolvedSkillRoot,
  SkillContextMode,
  SkillDiagnostic,
  SkillEnableRule,
  SkillEnablementTarget,
  SkillInterfaceMetadata,
  SkillPolicyMetadata,
  SkillScope,
  SkillSidecarMetadata,
  SkillSource,
  SkillToolDependency,
  SkillsSettings
}

export type DiscoveredSkillEntry = SharedDiscoveredSkillEntry<HookDefinition>
export type SkillMetadata = SharedSkillMetadata<HookDefinition>
export type SkillDiscoveryResult = SharedSkillDiscoveryResult<HookDefinition>
export type DiscoverSkillsOptions = SharedDiscoverSkillsOptions<HookDefinition>
export type ParseSkillFileMeta = SharedParseSkillFileMeta<HookDefinition>

export const DEFAULT_SKILL_LIST_BUDGET_CHARS = 6_000
const MAX_SKILL_BODY_CHARS = 12_000
const MAX_INVOKED_SKILLS_BLOCK_CHARS = 16_000
const DEFAULT_SKILL_PREPROCESS_TIMEOUT_MS = 5_000
const MAX_SKILL_PREPROCESS_TIMEOUT_MS = 15_000
const MAX_SKILL_PREPROCESS_OUTPUT_CHARS = 4_000

const COMMAND_SUBDIRS = [
  path.join(".psionic", "commands"),
  path.join(".openagents", "commands"),
  path.join(".claude", "commands"),
  path.join(".agents", "commands"),
  path.join(".opencode", "commands")
] as const

export interface DiscoveredCustomCommand {
  readonly name: string
  readonly description: string
  readonly filePath: string
  readonly scope: "workspace" | "global"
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

export function parseSkillFile(
  skillMdPath: string,
  meta: ParseSkillFileMeta
): DiscoveredSkillEntry | undefined {
  return sharedParseSkillFile<HookDefinition>(skillMdPath, {
    ...meta,
    parseHooks: meta.parseHooks ?? parseSkillFrontmatterHooks
  })
}

/**
 * Structured skill discovery returning deduplicated skills (with `enabled` and
 * `sidecar` attached), non-fatal diagnostics (`warnings`), and active `roots`.
 */
export function discoverSkillsWithReport(
  cwd: string,
  options: DiscoverSkillsOptions = {}
): SkillDiscoveryResult {
  return sharedDiscoverSkillsWithReport<HookDefinition>(cwd, {
    includeBundled: true,
    bundledSkills: getCuratedBundledSkills(),
    parseHooks: parseSkillFrontmatterHooks,
    ...options
  })
}

export function discoverAllSkills(
  cwd: string,
  options: DiscoverSkillsOptions = {}
): ReadonlyArray<DiscoveredSkillEntry> {
  return discoverSkillsWithReport(cwd, {
    includeBundled: false,
    ...options
  }).skills
}

/**
 * Primary v0.2 skill discovery entrypoint: discovers workspace ancestor, admin,
 * global, plugin, and curated bundled skills (`verify`, `simplify`, `debug`, `batch`, `loop`)
 * with `source: "bundled"` (overridable by higher-precedence skills and filterable via `settings`).
 */
export function discoverSkills(
  cwd: string,
  options: DiscoverSkillsOptions = {}
): ReadonlyArray<DiscoveredSkillEntry> {
  return discoverSkillsWithReport(cwd, {
    includeBundled: true,
    ...options
  }).skills
}

export function discoverCustomSlashCommands(
  cwd: string,
  options: {
    readonly homeDir?: string | undefined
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
    for (const dir of collectAncestorDirsToProjectRoot(cwd, { homeDir: options.homeDir })) {
      scan(dir, "workspace")
    }
  }
  const home = options.homeDir ?? os.homedir()
  if (home && home.trim().length > 0) {
    scan(path.resolve(home), "global")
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
    const bundled = getCuratedBundledSkillContent(skill.skillPath)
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

// ---------------------------------------------------------------------------
// Skill Template Interpolation & Trust-Gated `!`command`` Preprocessing
// ---------------------------------------------------------------------------

export interface ExpandSkillPromptOptions {
  /**
   * When `true`, executes inline `` !`command` `` shell preprocessing directives
   * with a bounded timeout before substituting user arguments. When `false` or
   * omitted, `` !`command` `` directives are NEVER executed.
   */
  readonly trustedWorkspace?: boolean | undefined
  readonly cwd?: string | undefined
  readonly commandTimeoutMs?: number | undefined
}

function tokenizeSkillArguments(rawArgs: string): ReadonlyArray<string> {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return []
  const tokens: Array<string> = []
  let current = ""
  let inSingle = false
  let inDouble = false

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (ch === "\\" && inDouble && i + 1 < trimmed.length) {
      current += trimmed[i + 1]!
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
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) {
    tokens.push(current)
  }
  return tokens
}

function resolveSkillDirectory(skillPath: string): string {
  if (skillPath.startsWith("<bundled>:") || skillPath.startsWith("bundled://")) {
    return path.posix.dirname(skillPath)
  }
  return path.dirname(skillPath)
}

function runTrustedInlineCommand(
  command: string,
  opts: {
    readonly cwd: string
    readonly skillDir: string
    readonly timeoutMs: number
  }
): string {
  const shellBin = process.platform === "win32" ? "cmd.exe" : "/bin/sh"
  const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command]
  const res = spawnSync(shellBin, shellArgs, {
    cwd: opts.cwd,
    timeout: opts.timeoutMs,
    maxBuffer: 256 * 1024,
    encoding: "utf8",
    env: {
      ...process.env,
      SSH_CONNECTION: "1",
      PSIONIC_SKILL_DIR: opts.skillDir,
      CLAUDE_SKILL_DIR: opts.skillDir
    }
  })

  if (res.error) {
    return `[command error: ${res.error.message}]`
  }
  const stdout = (res.stdout ?? "").trim()
  const stderr = (res.stderr ?? "").trim()
  if (res.status !== 0) {
    const detail = stderr || stdout || `exit ${String(res.status)}`
    return `[command failed: ${detail.slice(0, 200)}]`
  }
  return stdout.length > MAX_SKILL_PREPROCESS_OUTPUT_CHARS
    ? `${stdout.slice(0, MAX_SKILL_PREPROCESS_OUTPUT_CHARS)}\n…[truncated command output]`
    : stdout
}

function interpolateSkillTemplateBody(
  bodyText: string,
  skill: DiscoveredSkillEntry,
  rawArgs: string,
  options: ExpandSkillPromptOptions
): string {
  const skillDir = resolveSkillDirectory(skill.skillPath)
  const isVirtual =
    skill.skillPath.startsWith("<bundled>:") || skill.skillPath.startsWith("bundled://")

  // 1. Substitute host-controlled skill directory variables first
  let out = bodyText.replace(
    /\$\{(?:PSIONIC_SKILL_DIR|CLAUDE_SKILL_DIR)\}/g,
    () => skillDir
  )

  // 2. Trust-gated `!`command`` preprocessing runs BEFORE user argument substitution
  // so untrusted `$ARGUMENTS` / `$0..$N` can never inject shell commands.
  if (options.trustedWorkspace === true && out.includes("!`")) {
    const timeoutMs = Math.max(
      100,
      Math.min(
        Math.floor(options.commandTimeoutMs ?? DEFAULT_SKILL_PREPROCESS_TIMEOUT_MS),
        MAX_SKILL_PREPROCESS_TIMEOUT_MS
      )
    )
    const execCwd =
      options.cwd && options.cwd.trim().length > 0
        ? options.cwd
        : !isVirtual && fs.existsSync(skillDir)
          ? skillDir
          : process.cwd()

    out = out.replace(/(?<![\\`])!`([^`\r\n]+)`(?!`)/g, (_match, rawCmd: string) => {
      const cmd = rawCmd.trim()
      if (cmd.length === 0) return ""
      return runTrustedInlineCommand(cmd, { cwd: execCwd, skillDir, timeoutMs })
    })
  }

  // 3. Single-pass `$ARGUMENTS`, `${ARGUMENTS}`, `$ARGUMENTS[N]`, and `$0..$N` substitution
  const trimmedArgs = rawArgs.trim()
  const tokens = tokenizeSkillArguments(trimmedArgs)
  out = out.replace(
    /\$ARGUMENTS\[(\d+)\]|\$\{ARGUMENTS\}|\$ARGUMENTS\b|\$(\d+)\b/g,
    (fullMatch, bracketIdx?: string, positionalIdx?: string) => {
      if (bracketIdx !== undefined) {
        const idx = Number(bracketIdx)
        return Number.isInteger(idx) && idx >= 0 ? (tokens[idx] ?? "") : fullMatch
      }
      if (positionalIdx !== undefined) {
        const idx = Number(positionalIdx)
        if (!Number.isInteger(idx) || idx < 0) return fullMatch
        // Interpolate $0..$9 unconditionally when present in template, and $10+ when matching arg exists
        if (idx < 10 || idx < tokens.length) {
          return tokens[idx] ?? ""
        }
        return fullMatch
      }
      return trimmedArgs
    }
  )

  return out
}

export function expandSkillPrompt(
  skill: DiscoveredSkillEntry,
  rawArgs: string,
  options: ExpandSkillPromptOptions = {}
): string | undefined {
  const clipped = readSkillBody(skill)
  if (!clipped) return undefined

  const fmMatch = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(clipped)
  const expandedContent = fmMatch
    ? `${clipped.slice(0, fmMatch[0].length)}${interpolateSkillTemplateBody(
        clipped.slice(fmMatch[0].length),
        skill,
        rawArgs,
        options
      )}`
    : interpolateSkillTemplateBody(clipped, skill, rawArgs, options)

  const taskPart =
    rawArgs.trim().length > 0
      ? `User request: ${rawArgs.trim()}`
      : `Follow the '${skill.name}' skill instructions for the current workspace.`
  return `<skill name="${skill.name}" path="${skill.skillPath}">\n${expandedContent}\n</skill>\n\n${taskPart}`
}

// ---------------------------------------------------------------------------
// Character-Budgeted Incremental Skill Listing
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
  const eligible = skills.filter(
    (s) => s.enabled !== false && s.disableModelInvocation !== true
  )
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
    const summaryRaw = (
      s.whenToUse ??
      s.sidecar?.interface?.shortDescription ??
      s.description ??
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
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

export const buildInvokedSkillsCompactionAttachment = formatInvokedSkillsBlock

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
  readonly trustedWorkspace?: boolean | (() => boolean) | undefined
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
    (typeof skillsOrGetter === "function" ? skillsOrGetter() : skillsOrGetter).filter(
      (s) => s.enabled !== false
    )

  const initialListing = formatBudgetedSkillListing(
    resolveSkills(),
    options.budgetChars ?? DEFAULT_SKILL_LIST_BUDGET_CHARS
  )

  const resolveTrustedWorkspace = (): boolean =>
    typeof options.trustedWorkspace === "function"
      ? options.trustedWorkspace()
      : options.trustedWorkspace === true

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
          expandSkillPrompt(hit, userArgs, {
            trustedWorkspace: resolveTrustedWorkspace(),
            cwd: context.cwd
          }) ?? `<skill name="${hit.name}" path="${hit.skillPath}">\n${clipped}\n</skill>`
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
    description: `Load full SKILL.md instructions for a discovered workspace, global, or bundled skill (skills marked [fork] execute in an isolated forked subagent). Discovered skills: ${initialListing.text}.`,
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
          description:
            "Optional arguments or task prompt passed to the skill (especially useful for `context: fork` skills)."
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
    if (skill.enabled === false) continue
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
    return "No skills or custom commands discovered in .agents/{skills,commands} or .openagents/{skills,commands}."
  }
  if (skills.length > 0) {
    lines.push(`Skills (${skills.length}):`)
    for (const s of skills) {
      const desc = s.description ? ` — ${s.description.slice(0, 72)}` : ""
      const badges: Array<string> = [s.source ?? s.scope, s.sourceDir]
      if (s.context === "fork") badges.push("fork")
      if (s.paths && s.paths.length > 0) badges.push(`paths:${s.paths.join(",")}`)
      if (s.disableModelInvocation) badges.push("manual-only")
      if (s.enabled === false) badges.push("disabled")
      lines.push(`  /${s.name} [${badges.join(" · ")}]${desc}`)
    }
  }
  if (commands.length > 0) {
    if (lines.length > 0) lines.push("")
    lines.push(`Custom commands (${commands.length}):`)
    for (const c of commands) {
      lines.push(`  /${c.name} [${c.scope}] — ${c.description}`)
    }
  }
  lines.push("")
  lines.push("Invoke any skill or command directly with `/<name> [args]`.")
  return lines.join("\n")
}

// ---------------------------------------------------------------------------
// Debounced `fs.watch` SKILL.md + Sidecar Hot-Reload Watcher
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
  readonly adminSkillsDir?: string | null | undefined
  readonly includeBundled?: boolean | undefined
  readonly includeDisabled?: boolean | undefined
  readonly settings?: SkillsSettings | ReadonlyArray<SkillsSettings | undefined> | undefined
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
  options: CreateSkillHotReloadWatcherOptions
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

  const resolvedCandidates = resolveCandidateSkillRoots({
    cwd: options.cwd,
    homeDir: options.homeDir,
    adminSkillsDir: options.adminSkillsDir,
    extraDirs: options.extraWatchDirs,
    settings: options.settings
  })
  for (const cand of resolvedCandidates) {
    addIfExistingDir(cand.dir)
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
            const realChild = safeRealpathSync(child)
            dirs.add(realChild)
            const agentsSubdir = path.join(realChild, "agents")
            if (fs.existsSync(agentsSubdir) && fs.statSync(agentsSubdir).isDirectory()) {
              dirs.add(safeRealpathSync(agentsSubdir))
            }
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
    const sidecarSig = skill.sidecar ? JSON.stringify(skill.sidecar) : ""
    parts.push(
      `${skill.name}|${skill.source ?? skill.scope}|${String(skill.enabled !== false)}|${String(skill.disableModelInvocation === true)}|${skill.description}|${skill.skillPath}|${mtimeKey}|${sidecarSig}`
    )
  }
  return parts.join("\n")
}

function isRelevantSkillWatchFilename(filename: string | undefined): boolean {
  if (!filename || filename.trim().length === 0) return true
  const base = path.basename(filename)
  if (base === "SKILL.md" || base === "openai.yaml" || base === "openagents.yaml") return true
  if (!base.includes(".")) return true
  return false
}

export function createSkillHotReloadWatcher(
  options: CreateSkillHotReloadWatcherOptions
): SkillHotReloadWatcher {
  const debounceMs = Math.max(
    10,
    Math.floor(options.debounceMs ?? DEFAULT_SKILL_HOT_RELOAD_DEBOUNCE_MS)
  )
  const includeBundled = options.includeBundled !== false

  const runDiscovery = (): ReadonlyArray<DiscoveredSkillEntry> =>
    discoverAllSkills(options.cwd, {
      homeDir: options.homeDir,
      adminSkillsDir: options.adminSkillsDir,
      includeBundled,
      includeDisabled: options.includeDisabled,
      settings: options.settings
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
    const roots = collectCandidateSkillWatchRoots(options)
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

    const desiredFiles = new Set<string>()
    for (const dir of desiredDirs) {
      for (const fname of ["SKILL.md", "openai.yaml", "openagents.yaml"]) {
        const candidateFile = path.join(dir, fname)
        try {
          if (fs.statSync(candidateFile).isFile()) {
            desiredFiles.add(candidateFile)
          }
        } catch {
          // Ignore missing or unreadable file
        }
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
