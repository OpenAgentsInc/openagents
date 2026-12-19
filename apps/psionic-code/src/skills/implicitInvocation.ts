/**
 * CS-09 — Implicit Skill Invocation Detector, Post-Compaction Survival Merger,
 * and Zero-Secret Local Telemetry Formatter.
 *
 * Detects when the model accesses a discovered skill implicitly via file-read tools
 * (`read`, `view`, `cat`, `read_file`, `notebook_read`) or shell executions (`bash`,
 * `shell`, `sh`) targeting `<skill-dir>/SKILL.md` or `<skill-dir>/scripts/*` without
 * going through explicit `/skill`, `$skill`, or `skill(...)` tool calls.
 *
 * Strictly pure/read-only path & AST inspection: never executes commands, never throws
 * on malformed shell syntax, and emits telemetry with zero secrets, zero raw arguments,
 * and zero file contents.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  safeRealpathSync,
  type SkillScope,
  type SkillSource
} from "@openagentsinc/agent/skills/index.ts"
import { parseShellCommandAst } from "../contracts/permission.ts"
import {
  readSkillBody,
  type DiscoveredSkillEntry,
  type InvokedSkillRecord
} from "./discovery.ts"

export interface ImplicitDetectableSkill {
  readonly name: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly scope: SkillScope
  readonly source?: SkillSource | undefined
  readonly pluginId?: string | undefined
  readonly enabled?: boolean | undefined
}

export type ImplicitSkillMatchedTarget = "skill_md" | "script"

export interface DetectedImplicitSkillInvocation<
  TSkill extends ImplicitDetectableSkill = DiscoveredSkillEntry
> {
  readonly skill: TSkill
  readonly matchedTarget: ImplicitSkillMatchedTarget
  readonly matchedPath: string
  readonly invocationKind: "implicit"
}

export type SkillInvocationTrigger =
  | "slash"
  | "mention"
  | "skill_tool"
  | "paths"
  | "read"
  | "bash"

/**
 * Strictly sanitized local skill invocation telemetry event.
 * Never includes raw command arguments, file paths, environment variables, or file contents.
 */
export interface SkillInvocationTelemetryEvent {
  readonly event: "skill_invocation"
  readonly name: string
  readonly scope: SkillScope
  readonly source: SkillSource
  readonly invocationKind: "explicit" | "implicit"
  readonly trigger: SkillInvocationTrigger
  readonly pluginId?: string | undefined
  readonly timestamp: number
}

export interface ImplicitAwareInvokedSkillRecord extends InvokedSkillRecord {
  readonly invocationKind?: "explicit" | "implicit" | undefined
}

export interface DetectImplicitSkillOptions {
  readonly homeDir?: string | undefined
  readonly includeDisabled?: boolean | undefined
}

const FILE_READ_TOOL_NAMES = new Set([
  "read",
  "view",
  "cat",
  "read_file",
  "notebook_read"
])

const SHELL_EXEC_TOOL_NAMES = new Set([
  "bash",
  "shell",
  "sh",
  "terminal",
  "exec_command"
])

const PURE_PRINT_BUILTINS = new Set(["echo", "printf"])

const URL_LIKE_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//

interface IndexedSkillDirectories<TSkill extends ImplicitDetectableSkill> {
  readonly skill: TSkill
  readonly canonicalDir?: string | undefined
  readonly lexicalDir?: string | undefined
  readonly virtualPrefix?: string | undefined
}

function isVirtualBundledPath(skillPath: string): boolean {
  const lower = skillPath.trim().toLowerCase()
  return lower.startsWith("<bundled>:") || lower.startsWith("bundled://")
}

function expandHomeCandidate(rawPath: string, homeDir: string): string {
  if (rawPath === "~" || rawPath === "~/" || rawPath === "~\\") {
    return homeDir
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(homeDir, rawPath.slice(2))
  }
  if (rawPath === "$HOME" || rawPath === "${HOME}") {
    return homeDir
  }
  if (rawPath.startsWith("$HOME/")) {
    return path.join(homeDir, rawPath.slice("$HOME/".length))
  }
  if (rawPath.startsWith("${HOME}/")) {
    return path.join(homeDir, rawPath.slice("${HOME}/".length))
  }
  return rawPath
}

function stripSurroundingQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).trim()
    }
  }
  return trimmed
}

/**
 * Canonicalize an absolute path via `fs.realpathSync` when it exists, or by
 * resolving symlinks on its deepest existing ancestor directory and appending the
 * remaining path segments. Returns `undefined` on broken symlinks or NUL bytes.
 */
function canonicalizePathSafe(absPath: string, depth = 0): string | undefined {
  if (depth > 24 || absPath.length === 0 || absPath.includes("\0")) {
    return undefined
  }
  try {
    if (fs.existsSync(absPath)) {
      return fs.realpathSync(absPath)
    }
  } catch {
    // Fall through to ancestor walk
  }

  const suffixParts: Array<string> = []
  let current = absPath
  for (let step = 0; step < 48; step += 1) {
    let lstat: fs.Stats | undefined
    try {
      lstat = fs.lstatSync(current)
    } catch {
      lstat = undefined
    }
    if (lstat?.isSymbolicLink()) {
      try {
        const linkTarget = path.resolve(path.dirname(current), fs.readlinkSync(current))
        const canonLink = canonicalizePathSafe(linkTarget, depth + 1)
        if (!canonLink) return undefined
        return suffixParts.length > 0 ? path.join(canonLink, ...suffixParts) : canonLink
      } catch {
        return undefined
      }
    }
    try {
      if (fs.existsSync(current)) {
        const realCur = fs.realpathSync(current)
        return suffixParts.length > 0 ? path.join(realCur, ...suffixParts) : realCur
      }
    } catch {
      return undefined
    }
    const parent = path.dirname(current)
    if (parent === current) break
    suffixParts.unshift(path.basename(current))
    current = parent
  }

  return path.resolve(absPath)
}

function buildSkillDirectoryIndex<TSkill extends ImplicitDetectableSkill>(
  skills: ReadonlyArray<TSkill>,
  homeDir: string,
  includeDisabled: boolean
): ReadonlyArray<IndexedSkillDirectories<TSkill>> {
  const indexed: Array<IndexedSkillDirectories<TSkill>> = []

  for (const skill of skills) {
    if (!includeDisabled && skill.enabled === false) continue
    const rawSkillPath = skill.skillPath.trim()
    if (rawSkillPath.length === 0) continue

    if (isVirtualBundledPath(rawSkillPath)) {
      const normalized = rawSkillPath
        .replace(/^bundled:\/\//i, "<bundled>:")
        .replace(/\/+$/, "")
      const slashIdx = normalized.lastIndexOf("/")
      const virtualPrefix = slashIdx > 0 ? normalized.slice(0, slashIdx) : normalized
      indexed.push({ skill, virtualPrefix })
      continue
    }

    const expandedSkillPath = expandHomeCandidate(rawSkillPath, homeDir)
    const lexicalSkillMd = path.resolve(expandedSkillPath)
    const lexicalDir = path.dirname(lexicalSkillMd)
    const realCandidate = skill.realPath
      ? canonicalizePathSafe(path.resolve(expandHomeCandidate(skill.realPath, homeDir)))
      : canonicalizePathSafe(lexicalSkillMd)
    const canonicalDir = realCandidate ? path.dirname(realCandidate) : safeRealpathSync(lexicalDir)

    indexed.push({
      skill,
      canonicalDir,
      lexicalDir
    })
  }

  return indexed
}

function classifyRelativeSkillTarget(relPosix: string): ImplicitSkillMatchedTarget | undefined {
  if (relPosix.length === 0 || relPosix.startsWith("..") || relPosix.startsWith("/")) {
    return undefined
  }
  if (relPosix.toLowerCase() === "skill.md") {
    return "skill_md"
  }
  if (relPosix.startsWith("scripts/") && relPosix.length > "scripts/".length) {
    const scriptRest = relPosix.slice("scripts/".length)
    if (!scriptRest.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
      return "script"
    }
  }
  return undefined
}

function matchCandidateAgainstSkillIndex<TSkill extends ImplicitDetectableSkill>(
  rawCandidate: string,
  resolvedCwd: string,
  homeDir: string,
  indexedSkills: ReadonlyArray<IndexedSkillDirectories<TSkill>>
): DetectedImplicitSkillInvocation<TSkill> | undefined {
  const unquoted = stripSurroundingQuotes(rawCandidate)
  if (unquoted.length === 0 || unquoted.includes("\0")) return undefined

  // Handle virtual `<bundled>:` / `bundled://` skill paths directly
  if (isVirtualBundledPath(unquoted)) {
    const normalized = unquoted.replace(/^bundled:\/\//i, "<bundled>:").replace(/\/+$/, "")
    for (const entry of indexedSkills) {
      if (!entry.virtualPrefix) continue
      const prefixLower = `${entry.virtualPrefix.toLowerCase()}/`
      if (normalized.toLowerCase().startsWith(prefixLower)) {
        const rel = normalized.slice(prefixLower.length)
        const targetKind = classifyRelativeSkillTarget(rel)
        if (targetKind) {
          return {
            skill: entry.skill,
            matchedTarget: targetKind,
            matchedPath: normalized,
            invocationKind: "implicit"
          }
        }
      }
    }
    return undefined
  }

  if (URL_LIKE_RE.test(unquoted) && !unquoted.toLowerCase().startsWith("file://")) {
    return undefined
  }

  let candidateFsPath = unquoted
  if (candidateFsPath.toLowerCase().startsWith("file://")) {
    try {
      const parsedUrl = new URL(candidateFsPath)
      candidateFsPath = decodeURIComponent(parsedUrl.pathname)
    } catch {
      return undefined
    }
  }

  const expanded = expandHomeCandidate(candidateFsPath, homeDir)
  const lexicalTarget = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(resolvedCwd, expanded)
  const canonicalTarget = canonicalizePathSafe(lexicalTarget)
  if (!canonicalTarget) return undefined

  // Track whether the target exists on disk so escaping symlinks inside a skill dir
  // are evaluated strictly via their realpath target (never falling back to lexicalDir).
  let targetExistsOrSymlink = false
  try {
    fs.lstatSync(lexicalTarget)
    targetExistsOrSymlink = true
  } catch {
    targetExistsOrSymlink = false
  }

  for (const entry of indexedSkills) {
    if (entry.canonicalDir) {
      const relCanon = path.relative(entry.canonicalDir, canonicalTarget).replace(/\\/g, "/")
      const matchedCanon = classifyRelativeSkillTarget(relCanon)
      if (matchedCanon) {
        return {
          skill: entry.skill,
          matchedTarget: matchedCanon,
          matchedPath: canonicalTarget,
          invocationKind: "implicit"
        }
      }
    }

    // Fallback to lexicalDir ONLY when neither the skill dir nor the target exists on disk
    // (e.g. pure synthetic unit tests with non-existent paths), never bypassing real symlinks.
    if (
      !targetExistsOrSymlink &&
      entry.lexicalDir &&
      entry.lexicalDir !== entry.canonicalDir &&
      !fs.existsSync(entry.lexicalDir)
    ) {
      const relLex = path.relative(entry.lexicalDir, lexicalTarget).replace(/\\/g, "/")
      const matchedLex = classifyRelativeSkillTarget(relLex)
      if (matchedLex) {
        return {
          skill: entry.skill,
          matchedTarget: matchedLex,
          matchedPath: lexicalTarget,
          invocationKind: "implicit"
        }
      }
    }
  }

  return undefined
}

/**
 * Detect whether a single file path (from `read`, `view`, `cat`, etc.) accesses a
 * discovered skill's `<skill-dir>/SKILL.md` or `<skill-dir>/scripts/*`.
 */
export function detectImplicitSkillInvocationFromPath<
  TSkill extends ImplicitDetectableSkill = DiscoveredSkillEntry
>(
  candidatePath: string,
  cwd: string,
  skills: ReadonlyArray<TSkill>,
  options: DetectImplicitSkillOptions = {}
): DetectedImplicitSkillInvocation<TSkill> | undefined {
  try {
    if (typeof candidatePath !== "string" || candidatePath.trim().length === 0) {
      return undefined
    }
    if (skills.length === 0) return undefined
    const rawHome = (options.homeDir ?? os.homedir()).trim()
    const homeDir = rawHome.length > 0 ? (canonicalizePathSafe(path.resolve(rawHome)) ?? path.resolve(rawHome)) : os.homedir()
    const rawCwd = cwd.trim().length > 0 ? expandHomeCandidate(cwd.trim(), homeDir) : process.cwd()
    const resolvedCwd = canonicalizePathSafe(path.resolve(rawCwd)) ?? path.resolve(rawCwd)
    const indexed = buildSkillDirectoryIndex(skills, homeDir, options.includeDisabled === true)
    if (indexed.length === 0) return undefined

    return matchCandidateAgainstSkillIndex(candidatePath, resolvedCwd, homeDir, indexed)
  } catch {
    return undefined
  }
}

function extractFallbackTokensOnParseError(rawCommand: string): ReadonlyArray<string> {
  const tokens: Array<string> = []
  const lines = rawCommand.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    const matches = trimmed.matchAll(/"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s;|&<>()#]+)/g)
    for (const m of matches) {
      const tok = (m[1] ?? m[2] ?? m[3] ?? "").trim()
      if (tok.length > 0) tokens.push(tok)
    }
  }
  return tokens
}

function baseExeName(rawExe: string): string {
  const trimmed = stripSurroundingQuotes(rawExe).toLowerCase()
  const idx = trimmed.lastIndexOf("/")
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

/**
 * Detect implicit skill invocations inside a shell command string (e.g.
 * `python3 ~/.agents/skills/foo/scripts/run.py` or `bash "./.agents/skills/bar/scripts/check.sh"`).
 *
 * Never executes any subprocess and never throws on malformed shell syntax.
 */
export function detectImplicitSkillInvocationsFromBash<
  TSkill extends ImplicitDetectableSkill = DiscoveredSkillEntry
>(
  command: string,
  cwd: string,
  skills: ReadonlyArray<TSkill>,
  options: DetectImplicitSkillOptions = {}
): ReadonlyArray<DetectedImplicitSkillInvocation<TSkill>> {
  try {
    if (typeof command !== "string" || command.trim().length === 0 || skills.length === 0) {
      return []
    }

    const rawHome = (options.homeDir ?? os.homedir()).trim()
    const homeDir =
      rawHome.length > 0
        ? (canonicalizePathSafe(path.resolve(rawHome)) ?? path.resolve(rawHome))
        : os.homedir()
    const baseCwdRaw =
      cwd.trim().length > 0 ? expandHomeCandidate(cwd.trim(), homeDir) : process.cwd()
    const initialCwd = canonicalizePathSafe(path.resolve(baseCwdRaw)) ?? path.resolve(baseCwdRaw)
    const indexed = buildSkillDirectoryIndex(skills, homeDir, options.includeDisabled === true)
    if (indexed.length === 0) return []

    const detections: Array<DetectedImplicitSkillInvocation<TSkill>> = []
    const seen = new Set<string>()
    const recordHit = (hit: DetectedImplicitSkillInvocation<TSkill> | undefined): void => {
      if (!hit) return
      const key = `${hit.skill.name.toLowerCase()}:${hit.matchedTarget}`
      if (!seen.has(key)) {
        seen.add(key)
        detections.push(hit)
      }
    }

    const ast = parseShellCommandAst(command)
    let trackedCwd = initialCwd

    for (const sub of ast.commands) {
      const argv = sub.argv
      if (argv.length > 0) {
        const exeBase = baseExeName(argv[0]!)
        if (exeBase === "cd" && argv[1] && sub.origin === "top-level") {
          const cdTarget = stripSurroundingQuotes(argv[1])
          if (cdTarget !== "-") {
            const expandedCd = expandHomeCandidate(cdTarget, homeDir)
            const nextAbs = path.isAbsolute(expandedCd)
              ? path.resolve(expandedCd)
              : path.resolve(trackedCwd, expandedCd)
            trackedCwd = canonicalizePathSafe(nextAbs) ?? nextAbs
          }
          continue
        }

        // Pure printing builtins (`echo`, `printf`) should not trigger implicit skill invocation
        // unless an input redirect on the command explicitly reads from a skill file.
        if (!PURE_PRINT_BUILTINS.has(exeBase)) {
          for (const rawWord of argv) {
            if (rawWord.startsWith("-")) {
              const eqIdx = rawWord.indexOf("=")
              if (eqIdx > 1 && eqIdx + 1 < rawWord.length) {
                const flagValue = rawWord.slice(eqIdx + 1)
                recordHit(matchCandidateAgainstSkillIndex(flagValue, trackedCwd, homeDir, indexed))
              }
              continue
            }
            recordHit(matchCandidateAgainstSkillIndex(rawWord, trackedCwd, homeDir, indexed))
          }
        }
      }

      // Check input redirects (`< ~/.agents/skills/foo/SKILL.md`)
      for (const redir of sub.redirects) {
        if (!redir.isWrite && redir.target.length > 0) {
          recordHit(matchCandidateAgainstSkillIndex(redir.target, trackedCwd, homeDir, indexed))
        }
      }
    }

    // Non-throwing fallback token inspection if malformed shell syntax prevented full AST extraction
    if (ast.hasParseError && detections.length === 0) {
      const fallbackTokens = extractFallbackTokensOnParseError(command)
      if (fallbackTokens.length > 0 && !PURE_PRINT_BUILTINS.has(baseExeName(fallbackTokens[0]!))) {
        for (const tok of fallbackTokens) {
          recordHit(matchCandidateAgainstSkillIndex(tok, trackedCwd, homeDir, indexed))
        }
      }
    }

    return detections
  } catch {
    return []
  }
}

function extractParsedRecord(
  parsedInput: unknown,
  rawArgs: string | undefined
): Record<string, unknown> | undefined {
  if (typeof parsedInput === "object" && parsedInput !== null && !Array.isArray(parsedInput)) {
    return parsedInput as Record<string, unknown>
  }
  if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim()
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>
        }
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

export interface DetectToolCallImplicitSkillsInput<
  TSkill extends ImplicitDetectableSkill = DiscoveredSkillEntry
> {
  readonly toolName: string
  readonly rawArgs?: string | undefined
  readonly parsedInput?: unknown
  readonly cwd: string
  readonly skills: ReadonlyArray<TSkill>
  readonly homeDir?: string | undefined
  readonly includeDisabled?: boolean | undefined
  readonly alreadyExplicitSkillNames?: ReadonlySet<string> | ReadonlyArray<string> | undefined
}

/**
 * Inspect a model tool call (`read` / `view` / `cat` or `bash` / `shell`) and return
 * any implicit skill invocations detected. Explicit `skill` tool calls always return `[]`.
 */
export function detectImplicitSkillInvocationsForToolCall<
  TSkill extends ImplicitDetectableSkill = DiscoveredSkillEntry
>(
  input: DetectToolCallImplicitSkillsInput<TSkill>
): ReadonlyArray<DetectedImplicitSkillInvocation<TSkill>> {
  const lowerTool = input.toolName.trim().toLowerCase()
  if (lowerTool === "skill") return []

  const explicitSet = new Set<string>()
  if (input.alreadyExplicitSkillNames) {
    for (const n of input.alreadyExplicitSkillNames) {
      explicitSet.add(n.trim().toLowerCase())
    }
  }

  const filterExplicit = (
    items: ReadonlyArray<DetectedImplicitSkillInvocation<TSkill>>
  ): ReadonlyArray<DetectedImplicitSkillInvocation<TSkill>> =>
    explicitSet.size === 0
      ? items
      : items.filter((item) => !explicitSet.has(item.skill.name.trim().toLowerCase()))

  const obj = extractParsedRecord(input.parsedInput, input.rawArgs)

  if (FILE_READ_TOOL_NAMES.has(lowerTool)) {
    let targetPath: string | undefined
    if (obj) {
      for (const key of ["filePath", "file_path", "path", "notebook_path", "notebookPath"] as const) {
        const val = obj[key]
        if (typeof val === "string" && val.trim().length > 0) {
          targetPath = val
          break
        }
      }
    } else if (typeof input.rawArgs === "string" && !input.rawArgs.trim().startsWith("{")) {
      targetPath = input.rawArgs.trim()
    }
    if (!targetPath) return []
    const hit = detectImplicitSkillInvocationFromPath(targetPath, input.cwd, input.skills, {
      homeDir: input.homeDir,
      includeDisabled: input.includeDisabled
    })
    return hit ? filterExplicit([hit]) : []
  }

  if (SHELL_EXEC_TOOL_NAMES.has(lowerTool)) {
    let cmd: string | undefined
    if (obj) {
      if (typeof obj["command"] === "string") cmd = obj["command"]
      else if (typeof obj["cmd"] === "string") cmd = obj["cmd"]
    } else if (typeof input.rawArgs === "string" && !input.rawArgs.trim().startsWith("{")) {
      cmd = input.rawArgs
    }
    if (!cmd) return []
    const hits = detectImplicitSkillInvocationsFromBash(cmd, input.cwd, input.skills, {
      homeDir: input.homeDir,
      includeDisabled: input.includeDisabled
    })
    return filterExplicit(hits)
  }

  return []
}

// ---------------------------------------------------------------------------
// Sanitized Local Telemetry Formatting & `InvokedSkillRecord` Merger
// ---------------------------------------------------------------------------

export interface BuildSkillInvocationTelemetryInput {
  readonly skill: Pick<ImplicitDetectableSkill, "name" | "scope" | "source" | "pluginId">
  readonly invocationKind: "explicit" | "implicit"
  readonly trigger: SkillInvocationTrigger
  readonly timestamp?: number | undefined
}

/**
 * Format a strictly sanitized `SkillInvocationTelemetryEvent` containing ONLY metadata
 * identifiers (`event`, `name`, `scope`, `source`, `invocationKind`, `trigger`, optional
 * `pluginId`, and `timestamp`) — zero secrets, zero raw arguments, zero file contents.
 */
export function buildSkillInvocationTelemetryEvent(
  input: BuildSkillInvocationTelemetryInput
): SkillInvocationTelemetryEvent {
  const resolvedSource: SkillSource =
    input.skill.source ?? (input.skill.scope === "global" ? "global" : "workspace")
  const trimmedPluginId = input.skill.pluginId?.trim()

  return {
    event: "skill_invocation",
    name: input.skill.name.trim(),
    scope: input.skill.scope,
    source: resolvedSource,
    invocationKind: input.invocationKind,
    trigger: input.trigger,
    ...(trimmedPluginId && trimmedPluginId.length > 0 ? { pluginId: trimmedPluginId } : {}),
    timestamp: input.timestamp ?? Date.now()
  }
}

export function formatImplicitSkillTelemetryEvents(
  detections: ReadonlyArray<DetectedImplicitSkillInvocation<ImplicitDetectableSkill>>,
  trigger: "read" | "bash",
  timestamp?: number
): ReadonlyArray<SkillInvocationTelemetryEvent> {
  const ts = timestamp ?? Date.now()
  return detections.map((det) =>
    buildSkillInvocationTelemetryEvent({
      skill: det.skill,
      invocationKind: "implicit",
      trigger,
      timestamp: ts
    })
  )
}

export interface MergeImplicitInvokedSkillOptions {
  readonly content?: string | undefined
  readonly readContent?: ((skill: DiscoveredSkillEntry) => string | undefined) | undefined
  readonly invokedAt?: number | undefined
}

/**
 * Merge a detected implicit skill invocation into an existing `InvokedSkillRecord` list
 * for post-compaction `<invoked_skills>` survival:
 * - Never downgrades an already-recorded `"explicit"` invocation to `"implicit"`.
 * - Deduplicates repeated `"implicit"` detections of the same skill.
 * - Loads `SKILL.md` content via `readSkillBody` (unless `options.content` is supplied).
 */
export function mergeImplicitInvokedSkillRecord(
  existing: ReadonlyArray<ImplicitAwareInvokedSkillRecord>,
  detection: DetectedImplicitSkillInvocation<DiscoveredSkillEntry>,
  options: MergeImplicitInvokedSkillOptions = {}
): ReadonlyArray<ImplicitAwareInvokedSkillRecord> {
  const key = detection.skill.name.trim().toLowerCase()
  const existingIdx = existing.findIndex((item) => item.name.trim().toLowerCase() === key)

  if (existingIdx !== -1) {
    const prev = existing[existingIdx]!
    // Explicit invocations (`source: "tool" | "slash" | "mention"` or `invocationKind === "explicit"`) keep priority
    if (
      prev.invocationKind === "explicit" ||
      (prev.invocationKind === undefined &&
        (prev.source === "tool" || prev.source === "slash" || prev.source === "mention"))
    ) {
      return existing
    }
  }

  const content =
    options.content !== undefined
      ? options.content.trim()
      : (options.readContent ?? readSkillBody)(detection.skill)?.trim()
  if (!content || content.length === 0) {
    return existing
  }

  const nextRecord: ImplicitAwareInvokedSkillRecord = {
    name: detection.skill.name,
    skillPath: detection.skill.skillPath,
    content,
    source: "implicit",
    matchedPath: detection.matchedPath,
    invokedAt: options.invokedAt ?? Date.now(),
    invocationKind: "implicit"
  }

  if (existingIdx !== -1) {
    const updated = existing.slice()
    updated[existingIdx] = nextRecord
    return updated
  }

  return [...existing, nextRecord]
}
