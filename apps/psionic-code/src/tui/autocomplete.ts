/**
 * Layer 7 — Interactive `/` slash command palette (with fixed-width popup metadata &
 * progressive argument hints), cursor-relative `@file` / `@dir/` / `@agent` /
 * `@mcp-resource` fuzzy autocomplete (with quoted spaces, Unicode paths, `.ignore`/
 * `.rgignore` filtering, `.git/index` mtime invalidation, and LCP Tab completion),
 * and CS-03 inline `$skill` fuzzy autocomplete with disambiguated `skill://` insertion.
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { BoxRenderable, TextRenderable, bold, fg, t, type CliRenderer } from "@opentui/core"
import type { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer-tbench.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import { tbenchUiCapabilities } from "#capabilities/tbench-ui"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import { BUILTIN_COMMANDS, type CommandDescriptor } from "../contracts/command.ts"
import type { AvailableModelOption } from "../chat/provider.ts"
import { formatSkillMentionInsertion, toSkillMentionUri } from "../skills/mentions.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export interface SlashCommandDescriptor {
  readonly name: string
  readonly argsHint?: string | undefined
  readonly description: string
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly submitImmediately?: boolean | undefined
  readonly category?: string | undefined
}

function toSlashCommandDescriptor(cmd: CommandDescriptor): SlashCommandDescriptor {
  return {
    name: cmd.name,
    ...(cmd.argumentHint ? { argsHint: cmd.argumentHint } : {}),
    description: cmd.description,
    ...(cmd.aliases && cmd.aliases.length > 0 ? { aliases: cmd.aliases } : {}),
    ...(cmd.submitImmediately === true ? { submitImmediately: true } : {})
  }
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<SlashCommandDescriptor> =
  BUILTIN_COMMANDS.map(toSlashCommandDescriptor)

export type AutocompleteItemKind =
  | "slash"
  | "file"
  | "directory"
  | "agent"
  | "mcp-resource"
  | "skill"

export interface AutocompleteItem {
  readonly kind: AutocompleteItemKind
  readonly id?: string | undefined
  readonly label: string
  readonly detail: string
  readonly replacement: string
  readonly replaceStart: number
  readonly replaceEnd: number
  readonly submitImmediately: boolean
  readonly matchedAlias?: string | undefined
  readonly category?: string | undefined
  readonly isHint?: boolean | undefined
  readonly skillKey?: string | undefined
}

export interface AgentAutocompleteOption {
  readonly name: string
  readonly description?: string | undefined
  readonly source?: string | undefined
}

export interface McpResourceAutocompleteOption {
  readonly server: string
  readonly uri: string
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly mimeType?: string | undefined
}

export interface SkillAutocompleteSidecarInterface {
  readonly displayName?: string | undefined
  readonly shortDescription?: string | undefined
}

export interface SkillAutocompleteSidecar {
  readonly interface?: SkillAutocompleteSidecarInterface | undefined
}

export interface SkillAutocompleteOption {
  readonly name: string
  readonly description?: string | undefined
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly scope?: "workspace" | "global" | string | undefined
  readonly source?: "workspace" | "admin" | "global" | "plugin" | "bundled" | string | undefined
  readonly enabled?: boolean | undefined
  readonly userInvocable?: boolean | undefined
  readonly argumentHint?: string | undefined
  readonly context?: "inline" | "fork" | string | undefined
  readonly sidecar?: SkillAutocompleteSidecar | undefined
}

export interface ProgressiveArgHint {
  readonly commandName: string
  readonly argsHint: string
  readonly activeArgIndex: number
  readonly activeArgToken?: string | undefined
  readonly formattedHint: string
  readonly description: string
}

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
  ".cache",
  ".venv",
  "__pycache__"
])

const execFileAsync = promisify(execFile)

/** Lifted from 2,500 so large monorepos index cleanly without premature truncation. */
export const MAX_INDEXED_FILES = 50_000
const FILE_INDEX_TTL_MS = 15_000
const GIT_LS_FILES_TIMEOUT_MS = 4_000
export const FIXED_AUTOCOMPLETE_LABEL_WIDTH = 28

// ============================================================================
// `.ignore` / `.rgignore` / `.gitignore` Matcher & `.git/index` Mtime Probe
// ============================================================================

interface CompiledIgnoreRule {
  readonly negated: boolean
  readonly directoryOnly: boolean
  readonly anchored: boolean
  readonly hasSlash: boolean
  readonly regex: RegExp
}

function globSegmentToRegex(pattern: string): string {
  let out = ""
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?"
          i += 2
        } else {
          out += ".*"
          i += 1
        }
      } else {
        out += "[^/]*"
      }
      continue
    }
    if (ch === "?") {
      out += "[^/]"
      continue
    }
    if (/[.+^${}()|[\]\\]/.test(ch)) {
      out += `\\${ch}`
      continue
    }
    out += ch
  }
  return out
}

export function compileIgnoreRules(rawLines: ReadonlyArray<string>): ReadonlyArray<CompiledIgnoreRule> {
  const rules: Array<CompiledIgnoreRule> = []
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    let pattern = trimmed
    let negated = false
    if (pattern.startsWith("!")) {
      negated = true
      pattern = pattern.slice(1)
    }
    if (pattern.length === 0) continue
    let directoryOnly = false
    if (pattern.endsWith("/")) {
      directoryOnly = true
      pattern = pattern.slice(0, -1)
    }
    let anchored = false
    if (pattern.startsWith("/")) {
      anchored = true
      pattern = pattern.slice(1)
    }
    if (pattern.length === 0) continue
    const hasSlash = pattern.includes("/")
    const body = globSegmentToRegex(pattern)
    const regexStr =
      anchored || hasSlash
        ? directoryOnly
          ? `^${body}(?:/.*)?$`
          : `^${body}$`
        : directoryOnly
          ? `(?:^|/)${body}(?:/.*)?$`
          : `(?:^|/)${body}(?:/.*)?$`
    try {
      rules.push({
        negated,
        directoryOnly,
        anchored,
        hasSlash,
        regex: new RegExp(regexStr)
      })
    } catch {
      // Ignore malformed patterns
    }
  }
  return rules
}

export function isPathIgnored(
  relPath: string,
  rules: ReadonlyArray<CompiledIgnoreRule>,
  isDirectory: boolean = false
): boolean {
  if (rules.length === 0) return false
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "")
  let ignored = false
  for (const rule of rules) {
    if (rule.directoryOnly && !isDirectory) {
      // A directory-only rule still ignores files *inside* that directory
      if (rule.regex.test(normalized) && normalized.includes("/")) {
        ignored = !rule.negated
      }
      continue
    }
    if (rule.regex.test(normalized)) {
      ignored = !rule.negated
    }
  }
  return ignored
}

function loadIgnoreRulesForCwd(
  cwd: string,
  includeGitignore: boolean
): ReadonlyArray<CompiledIgnoreRule> {
  const files = includeGitignore ? [".gitignore", ".ignore", ".rgignore"] : [".ignore", ".rgignore"]
  const lines: Array<string> = []
  for (const name of files) {
    const full = path.join(cwd, name)
    try {
      if (fs.existsSync(full)) {
        const raw = fs.readFileSync(full, "utf8")
        lines.push(...raw.split(/\r?\n/))
      }
    } catch {
      // ignore unreadable ignore-files
    }
  }
  return compileIgnoreRules(lines)
}

/**
 * Resolves `.git/index` path for both standard repositories and linked git worktrees
 * (where `.git` is a file pointing to `gitdir: ...`).
 */
export function resolveGitIndexPath(cwd: string): string | undefined {
  const dotGit = path.join(cwd, ".git")
  try {
    const stat = fs.statSync(dotGit)
    if (stat.isDirectory()) {
      const idx = path.join(dotGit, "index")
      return fs.existsSync(idx) ? idx : undefined
    }
    if (stat.isFile()) {
      const raw = fs.readFileSync(dotGit, "utf8").trim()
      const match = /^gitdir:\s*(.+)$/i.exec(raw)
      if (match && match[1]) {
        const gitDir = path.resolve(cwd, match[1].trim())
        const idx = path.join(gitDir, "index")
        return fs.existsSync(idx) ? idx : undefined
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

function readGitIndexMtimeMs(cwd: string): number | undefined {
  const indexPath = resolveGitIndexPath(cwd)
  if (!indexPath) return undefined
  try {
    return fs.statSync(indexPath).mtimeMs
  } catch {
    return undefined
  }
}

export function deriveDirectoriesFromFiles(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const dirs = new Set<string>()
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/")
    let slashIdx = normalized.indexOf("/")
    while (slashIdx > 0) {
      dirs.add(`${normalized.slice(0, slashIdx)}/`)
      slashIdx = normalized.indexOf("/", slashIdx + 1)
    }
  }
  return [...dirs].sort()
}

async function listFilesViaGitAsync(
  cwd: string,
  maxFiles: number,
  extraIgnoreRules: ReadonlyArray<CompiledIgnoreRule>
): Promise<Array<string> | undefined> {
  try {
    const res = await execFileAsync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      {
        cwd,
        maxBuffer: 32 * 1024 * 1024,
        timeout: GIT_LS_FILES_TIMEOUT_MS
      }
    )
    const stdout = String(res.stdout ?? "")
    if (stdout.length === 0) return []
    const files: Array<string> = []
    for (const rawEntry of stdout.split("\0")) {
      if (rawEntry.length === 0) continue
      const firstSeg = rawEntry.split("/")[0] ?? ""
      if (SKIP_DIRS.has(firstSeg)) continue
      if (extraIgnoreRules.length > 0 && isPathIgnored(rawEntry, extraIgnoreRules, false)) {
        continue
      }
      files.push(rawEntry)
      if (files.length >= maxFiles) break
    }
    files.sort()
    return files
  } catch {
    return undefined
  }
}

async function listFilesViaFsAsync(
  cwd: string,
  maxFiles: number,
  ignoreRules: ReadonlyArray<CompiledIgnoreRule>
): Promise<Array<string>> {
  const files: Array<string> = []
  const queue: Array<{ readonly dir: string; readonly depth: number }> = [{ dir: cwd, depth: 0 }]
  while (queue.length > 0 && files.length < maxFiles) {
    const current = queue.shift()!
    if (current.depth > 10) continue
    let entries: Array<fs.Dirent>
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break
      if (SKIP_DIRS.has(entry.name)) continue
      const full = path.join(current.dir, entry.name)
      const rel = path.relative(cwd, full).replace(/\\/g, "/")
      if (entry.isDirectory()) {
        if (isPathIgnored(rel, ignoreRules, true)) continue
        queue.push({ dir: full, depth: current.depth + 1 })
      } else if (entry.isFile()) {
        if (isPathIgnored(rel, ignoreRules, false)) continue
        files.push(rel)
      }
    }
  }
  files.sort()
  return files
}

export interface WorkspaceFileIndexOptions {
  readonly ttlMs?: number | undefined
  readonly maxFiles?: number | undefined
  readonly useGit?: boolean | undefined
}

export class WorkspaceFileIndex {
  private readonly cwd: string
  private readonly ttlMs: number
  private readonly maxFiles: number
  private readonly useGit: boolean
  private cachedFiles: Array<string> = []
  private cachedDirs: ReadonlyArray<string> = []
  private cachedAt = 0
  private cachedGitIndexMtimeMs: number | undefined
  private inFlight: Promise<ReadonlyArray<string>> | undefined
  private readonly updateListeners = new Set<() => void>()

  constructor(cwd: string, options: WorkspaceFileIndexOptions = {}) {
    this.cwd = path.resolve(cwd)
    this.ttlMs = options.ttlMs ?? FILE_INDEX_TTL_MS
    this.maxFiles = options.maxFiles ?? MAX_INDEXED_FILES
    this.useGit = options.useGit ?? true
  }

  isWarm(now: number = Date.now()): boolean {
    if (this.cachedAt <= 0 || now - this.cachedAt >= this.ttlMs) {
      return false
    }
    if (this.useGit) {
      const currentMtime = readGitIndexMtimeMs(this.cwd)
      if (currentMtime !== this.cachedGitIndexMtimeMs) {
        return false
      }
    }
    return true
  }

  isRefreshing(): boolean {
    return this.inFlight !== undefined
  }

  invalidate(): void {
    this.cachedAt = 0
    this.cachedGitIndexMtimeMs = undefined
  }

  getDirectories(): ReadonlyArray<string> {
    return this.cachedDirs
  }

  /**
   * Non-blocking async refresh using `git ls-files` (filtered by `.ignore`/`.rgignore`)
   * with async `fs.promises.readdir` fallback. Deduplicates concurrent callers, caches
   * results for `ttlMs`, and auto-invalidates whenever `.git/index` mtime changes.
   */
  warmAsync(options?: { readonly force?: boolean | undefined }): Promise<ReadonlyArray<string>> {
    const now = Date.now()
    if (!options?.force && this.isWarm(now)) {
      return Promise.resolve(this.cachedFiles)
    }
    if (this.inFlight) {
      return this.inFlight
    }
    const task = (async (): Promise<ReadonlyArray<string>> => {
      const gitMtimeBefore = this.useGit ? readGitIndexMtimeMs(this.cwd) : undefined
      const extraRules = loadIgnoreRulesForCwd(this.cwd, false)
      const viaGit = this.useGit
        ? await listFilesViaGitAsync(this.cwd, this.maxFiles, extraRules)
        : undefined
      const files =
        viaGit ?? (await listFilesViaFsAsync(this.cwd, this.maxFiles, loadIgnoreRulesForCwd(this.cwd, true)))
      this.cachedFiles = files
      this.cachedDirs = deriveDirectoriesFromFiles(files)
      this.cachedAt = Date.now()
      this.cachedGitIndexMtimeMs = this.useGit
        ? (readGitIndexMtimeMs(this.cwd) ?? gitMtimeBefore)
        : undefined
      return this.cachedFiles
    })().finally(() => {
      this.inFlight = undefined
      if (this.updateListeners.size > 0) {
        const listeners = [...this.updateListeners]
        this.updateListeners.clear()
        for (const fn of listeners) {
          fn()
        }
      }
    })
    this.inFlight = task
    return task
  }

  /**
   * Non-blocking synchronous cache lookup for the UI thread. Never blocks on
   * filesystem I/O; triggers a background `warmAsync()` when stale, cold, or when
   * `.git/index` mtime changed, and invokes `onUpdated` once fresh results land.
   */
  querySync(
    query?: string,
    options?: { readonly limit?: number | undefined; readonly onUpdated?: (() => void) | undefined }
  ): ReadonlyArray<string> {
    if (!this.isWarm()) {
      if (options?.onUpdated) {
        this.updateListeners.add(options.onUpdated)
      }
      void this.warmAsync()
    }
    if (!query || query.trim().length === 0) {
      return options?.limit !== undefined
        ? this.cachedFiles.slice(0, options.limit)
        : this.cachedFiles
    }
    const scored: Array<{ readonly score: number; readonly file: string }> = []
    for (const file of this.cachedFiles) {
      const score = fuzzyScore(file, query)
      if (score > 0) scored.push({ score, file })
    }
    scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length)
    const limit = options?.limit ?? scored.length
    return scored.slice(0, limit).map((s) => s.file)
  }

  /**
   * Legacy synchronous accessor retained for non-UI callers/tests.
   * Interactive TUI callers should use `warmAsync()` + `querySync()`.
   */
  getFiles(): ReadonlyArray<string> {
    const now = Date.now()
    if (this.cachedFiles.length > 0 && this.isWarm(now)) {
      return this.cachedFiles
    }
    const ignoreRules = loadIgnoreRulesForCwd(this.cwd, true)
    const files: Array<string> = []
    const walk = (dir: string, depth: number): void => {
      if (depth > 10 || files.length >= this.maxFiles) return
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (files.length >= this.maxFiles) break
        if (SKIP_DIRS.has(entry.name)) continue
        const full = path.join(dir, entry.name)
        const rel = path.relative(this.cwd, full).replace(/\\/g, "/")
        if (entry.isDirectory()) {
          if (isPathIgnored(rel, ignoreRules, true)) continue
          walk(full, depth + 1)
        } else if (entry.isFile()) {
          if (isPathIgnored(rel, ignoreRules, false)) continue
          files.push(rel)
        }
      }
    }
    walk(this.cwd, 0)
    files.sort()
    this.cachedFiles = files
    this.cachedDirs = deriveDirectoriesFromFiles(files)
    this.cachedAt = now
    this.cachedGitIndexMtimeMs = this.useGit ? readGitIndexMtimeMs(this.cwd) : undefined
    return files
  }
}

// ============================================================================
// Fuzzy Scoring, Cursor-Relative `@` Mention Extraction & LCP Tab Completion
// ============================================================================

function matchBoundaryInitials(candidate: string, lowerQuery: string): boolean {
  if (lowerQuery.length < 2) return false
  const initials: Array<string> = []
  for (let i = 0; i < candidate.length; i += 1) {
    const ch = candidate[i]!
    const prev = i > 0 ? candidate[i - 1]! : ""
    const isStart = i === 0 || /[/._\-\s:]/.test(prev)
    const isCamel = i > 0 && /[a-z]/.test(prev) && /[A-Z]/.test(ch)
    if (isStart || isCamel) {
      initials.push(ch.toLowerCase())
    }
  }
  const joined = initials.join("")
  let qi = 0
  for (let i = 0; i < joined.length && qi < lowerQuery.length; i += 1) {
    if (joined[i] === lowerQuery[qi]) qi += 1
  }
  return qi === lowerQuery.length
}

function fuzzyScore(candidate: string, query: string): number {
  if (query.length === 0) return 1
  const lowerCand = candidate.toLowerCase()
  const lowerQuery = query.toLowerCase()
  if (lowerCand === lowerQuery) return 100
  if (lowerCand.startsWith(lowerQuery)) return 85
  const baseName = path.basename(lowerCand.endsWith("/") ? lowerCand.slice(0, -1) : lowerCand)
  if (baseName === lowerQuery) return 82
  if (baseName.startsWith(lowerQuery)) return 72
  if (matchBoundaryInitials(candidate, lowerQuery)) return 62
  const idx = lowerCand.indexOf(lowerQuery)
  if (idx >= 0) return 52 - Math.min(20, idx)
  // Ordered subsequence match
  let qi = 0
  for (let ci = 0; ci < lowerCand.length && qi < lowerQuery.length; ci += 1) {
    if (lowerCand[ci] === lowerQuery[qi]) qi += 1
  }
  return qi === lowerQuery.length ? 20 : 0
}

export interface AtMentionMatch {
  readonly query: string
  readonly quoted: boolean
  readonly replaceStart: number
  readonly replaceEnd: number
}

function isAtMentionBoundary(ch: string | undefined): boolean {
  if (ch === undefined) return true
  return /[\s([{"',;]/.test(ch)
}

/**
 * Extracts a cursor-relative `@mention` token (supporting mid-prompt cursors,
 * `@"quoted paths with spaces"`, and full Unicode filenames) while rejecting email
 * addresses like `user@example.com`.
 */
export function extractAtMentionAtCursor(
  inputText: string,
  cursorOffset: number = inputText.length
): AtMentionMatch | undefined {
  const clampedCursor = Math.max(0, Math.min(inputText.length, cursorOffset))
  const before = inputText.slice(0, clampedCursor)
  if (before.length === 0) return undefined

  // Scan backwards for the nearest `@` on the same line
  for (let i = before.length - 1; i >= 0; i -= 1) {
    const ch = before[i]!
    if (ch === "\n") return undefined
    if (ch !== "@") continue
    if (!isAtMentionBoundary(i > 0 ? before[i - 1] : undefined)) {
      return undefined
    }

    const tail = before.slice(i + 1)
    // Quoted mention: `@"path with spaces`
    if (tail.startsWith('"')) {
      const inner = tail.slice(1)
      // If there's already a closing quote before the cursor, this mention is finished
      if (inner.includes('"')) return undefined
      // Consume a matching closing quote immediately after the cursor if present
      const replaceEnd = inputText[clampedCursor] === '"' ? clampedCursor + 1 : clampedCursor
      return {
        query: inner,
        quoted: true,
        replaceStart: i,
        replaceEnd
      }
    }

    // Unquoted mention: allow any Unicode path/URI characters except whitespace and enclosing brackets
    if (/[\s()[\]{},;'"`]/.test(tail)) {
      return undefined
    }
    return {
      query: tail,
      quoted: false,
      replaceStart: i,
      replaceEnd: clampedCursor
    }
  }
  return undefined
}

// ============================================================================
// CS-03 Cursor-Relative `$skill` Trigger Detection, Fuzzy Ranking & MRU History
// ============================================================================

export interface SkillMentionMatch {
  readonly query: string
  readonly replaceStart: number
  readonly replaceEnd: number
}

const ALLOWED_SKILL_PREFIX_PUNCT = new Set<string>(["(", "[", "{", '"', "'", ",", ";", ":"])
const DISALLOWED_SKILL_SUFFIX_CHARS = new Set<string>([
  "/",
  "\\",
  "=",
  "(",
  "$",
  "@",
  "`",
  "{",
  "["
])
const SKILL_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/
const SKILL_FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const SKILL_BLOCKQUOTE_LINE_RE = /^\s*>/
const SKILL_BLANK_LINE_RE = /^[ \t]*$/
const ALL_CAPS_ENV_QUERY_RE = /^[A-Z][A-Z0-9_]+$/
const BLOCKED_SHELL_ENV_NAMES = new Set<string>([
  "ARGUMENTS",
  "HOME",
  "PATH",
  "USER",
  "PWD",
  "SHELL",
  "TMPDIR",
  "TERM",
  "LANG",
  "EDITOR",
  "NODE_OPTIONS",
  "SSH_CONNECTION"
])

interface SkillInputLineSpan {
  readonly content: string
  readonly startOffset: number
  readonly endOffset: number
}

function splitSkillInputLines(text: string): ReadonlyArray<SkillInputLineSpan> {
  const lines: Array<SkillInputLineSpan> = []
  let lineStart = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      const hasCr = i > lineStart && text[i - 1] === "\r"
      const lineEnd = hasCr ? i - 1 : i
      lines.push({
        content: text.slice(lineStart, lineEnd),
        startOffset: lineStart,
        endOffset: lineEnd
      })
      lineStart = i + 1
    }
  }
  lines.push({
    content: text.slice(lineStart),
    startOffset: lineStart,
    endOffset: text.length
  })
  return lines
}

function isEscapedAt(text: string, boundStart: number, index: number): boolean {
  let backslashes = 0
  let p = index - 1
  while (p >= boundStart && text[p] === "\\") {
    backslashes += 1
    p -= 1
  }
  return backslashes % 2 === 1
}

function isAllowedSkillTriggerPrefix(prev: string | undefined): boolean {
  if (prev === undefined) return true
  if (/\s/.test(prev)) return true
  return ALLOWED_SKILL_PREFIX_PUNCT.has(prev)
}

function isCurrencyOrNumericQuery(query: string): boolean {
  if (query.length === 0 || !/^[0-9]/.test(query)) return false
  if (/^\d+(?:[.,_]\d*)*(?:[kmgtb]i?b?|[kmb]|e\d*)?$/i.test(query)) return true
  if (/^0[xob][0-9a-f_]*$/i.test(query)) return true
  return false
}

function isCursorInsideInlineCodeSpan(
  text: string,
  paraStart: number,
  paraEnd: number,
  cursor: number
): boolean {
  let i = paraStart
  while (i < cursor) {
    if (text[i] === "`" && !isEscapedAt(text, paraStart, i)) {
      let tickEnd = i
      while (tickEnd < paraEnd && text[tickEnd] === "`") {
        tickEnd += 1
      }
      if (cursor <= tickEnd) {
        return true
      }
      const tickLen = tickEnd - i
      let search = tickEnd
      let closingEnd = -1
      while (search < paraEnd) {
        if (text[search] === "`") {
          let runEnd = search
          while (runEnd < paraEnd && text[runEnd] === "`") {
            runEnd += 1
          }
          if (runEnd - search === tickLen) {
            closingEnd = runEnd
            break
          }
          search = runEnd
          continue
        }
        search += 1
      }
      if (closingEnd === -1 || cursor < closingEnd) {
        return true
      }
      i = closingEnd
      continue
    }
    i += 1
  }
  return false
}

/**
 * Extracts a cursor-relative `$query` skill mention trigger while rejecting
 * `!bash` escapes, fenced code blocks, inline backtick spans, Markdown `>`
 * blockquotes, `${...}`, `$(...)`, escaped `\$`, and currency/numeric literals.
 */
export function extractSkillMentionAtCursor(
  inputText: string,
  cursorOffset: number = inputText.length
): SkillMentionMatch | undefined {
  if (inputText.length === 0 || inputText.startsWith("!")) {
    return undefined
  }

  let clampedCursor = Math.max(0, Math.min(inputText.length, cursorOffset))
  const lines = splitSkillInputLines(inputText)
  let cursorLineIdx = lines.length - 1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const nextStart = i + 1 < lines.length ? lines[i + 1]!.startOffset : inputText.length + 1
    if (clampedCursor >= line.startOffset && clampedCursor < nextStart) {
      cursorLineIdx = i
      if (clampedCursor > line.endOffset) {
        clampedCursor = line.endOffset
      }
      break
    }
  }

  let openFence: { readonly char: string; readonly length: number } | undefined
  let paraStart: number | undefined

  for (let idx = 0; idx <= cursorLineIdx; idx += 1) {
    const line = lines[idx]!
    if (openFence !== undefined) {
      if (idx === cursorLineIdx) {
        return undefined
      }
      const closeMatch = SKILL_FENCE_CLOSE_RE.exec(line.content)
      if (
        closeMatch?.[1] !== undefined &&
        closeMatch[1][0] === openFence.char &&
        closeMatch[1].length >= openFence.length
      ) {
        openFence = undefined
      }
      paraStart = undefined
      continue
    }

    if (SKILL_BLOCKQUOTE_LINE_RE.test(line.content)) {
      if (idx === cursorLineIdx) {
        return undefined
      }
      paraStart = undefined
      continue
    }

    const fenceMatch = SKILL_FENCE_OPEN_RE.exec(line.content)
    if (fenceMatch?.[1] !== undefined) {
      const fenceRun = fenceMatch[1]
      const fenceChar = fenceRun[0]!
      const infoString = fenceMatch[2] ?? ""
      if (fenceChar !== "`" || !infoString.includes("`")) {
        if (idx === cursorLineIdx) {
          return undefined
        }
        openFence = { char: fenceChar, length: fenceRun.length }
        paraStart = undefined
        continue
      }
    }

    if (SKILL_BLANK_LINE_RE.test(line.content)) {
      paraStart = undefined
      continue
    }

    if (paraStart === undefined) {
      paraStart = line.startOffset
    }
  }

  const cursorLine = lines[cursorLineIdx]!
  const effectiveParaStart = paraStart ?? cursorLine.startOffset
  let effectiveParaEnd = cursorLine.endOffset
  for (let idx = cursorLineIdx + 1; idx < lines.length; idx += 1) {
    const line = lines[idx]!
    if (SKILL_BLANK_LINE_RE.test(line.content) || SKILL_BLOCKQUOTE_LINE_RE.test(line.content)) {
      break
    }
    const fenceMatch = SKILL_FENCE_OPEN_RE.exec(line.content)
    if (fenceMatch?.[1] !== undefined) {
      const fenceChar = fenceMatch[1][0]!
      const infoString = fenceMatch[2] ?? ""
      if (fenceChar !== "`" || !infoString.includes("`")) {
        break
      }
    }
    effectiveParaEnd = line.endOffset
  }

  if (isCursorInsideInlineCodeSpan(inputText, effectiveParaStart, effectiveParaEnd, clampedCursor)) {
    return undefined
  }

  for (let pos = clampedCursor - 1; pos >= cursorLine.startOffset; pos -= 1) {
    const ch = inputText[pos]!
    if (ch === "$") {
      const prev = pos > 0 ? inputText[pos - 1] : undefined
      if (!isAllowedSkillTriggerPrefix(prev) || isEscapedAt(inputText, cursorLine.startOffset, pos)) {
        return undefined
      }

      const query = inputText.slice(pos + 1, clampedCursor)
      if (query.length > 0 && !/^[A-Za-z0-9]/.test(query[0]!)) {
        return undefined
      }
      if (isCurrencyOrNumericQuery(query)) {
        return undefined
      }

      let tokenEnd = clampedCursor
      while (tokenEnd < cursorLine.endOffset && /[A-Za-z0-9._-]/.test(inputText[tokenEnd]!)) {
        tokenEnd += 1
      }

      // Check comma-grouped currency numbers right after cursor (e.g. `$1|,000.50`)
      let numericProbeEnd = tokenEnd
      while (
        numericProbeEnd < cursorLine.endOffset &&
        inputText[numericProbeEnd] === "," &&
        numericProbeEnd > pos + 1 &&
        /[0-9]/.test(inputText[numericProbeEnd - 1]!) &&
        numericProbeEnd + 1 < cursorLine.endOffset &&
        /[0-9]/.test(inputText[numericProbeEnd + 1]!)
      ) {
        numericProbeEnd += 1
        while (
          numericProbeEnd < cursorLine.endOffset &&
          /[0-9._]/.test(inputText[numericProbeEnd]!)
        ) {
          numericProbeEnd += 1
        }
      }
      const fullTokenBody = inputText.slice(pos + 1, numericProbeEnd)
      if (fullTokenBody.length > 0 && isCurrencyOrNumericQuery(fullTokenBody)) {
        return undefined
      }

      if (
        tokenEnd < cursorLine.endOffset &&
        DISALLOWED_SKILL_SUFFIX_CHARS.has(inputText[tokenEnd]!)
      ) {
        return undefined
      }
      if (prev === "[" && inputText.slice(tokenEnd, tokenEnd + 2) === "](") {
        return undefined
      }

      return {
        query,
        replaceStart: pos,
        replaceEnd: tokenEnd
      }
    }

    if (/[A-Za-z0-9._-]/.test(ch)) {
      continue
    }
    return undefined
  }

  return undefined
}

function normalizeSkillSelectionEntry(raw: string): string {
  let trimmed = raw.trim()
  if (trimmed.length === 0) return ""
  if (trimmed.startsWith("skill-item:")) {
    trimmed = trimmed.slice("skill-item:".length).trim()
  } else if (trimmed.startsWith("skill:") && !trimmed.startsWith("skill://")) {
    trimmed = trimmed.slice("skill:".length).trim()
  }
  if (trimmed.startsWith("$") && !trimmed.includes("/") && !trimmed.includes(":")) {
    trimmed = trimmed.slice(1).trim()
  }
  if (trimmed.includes("/") || trimmed.startsWith("<bundled>:") || trimmed.startsWith("bundled://") || trimmed.startsWith("skill://")) {
    return toSkillMentionUri(trimmed).toLowerCase()
  }
  return trimmed.toLowerCase()
}

export class SkillSelectionHistory {
  private readonly maxEntries: number
  private entries: Array<string> = []

  constructor(maxEntries: number = 32) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries))
  }

  recordSkillSelection(skillIdOrPath: string): void {
    const normalized = normalizeSkillSelectionEntry(skillIdOrPath)
    if (normalized.length === 0) return
    this.entries = [
      normalized,
      ...this.entries.filter((entry) => entry !== normalized)
    ].slice(0, this.maxEntries)
  }

  getRecentSelections(): ReadonlyArray<string> {
    return this.entries
  }

  clear(): void {
    this.entries = []
  }
}

export function formatSkillSourceBadge(skill: SkillAutocompleteOption): string {
  const rawSource = (skill.source ?? skill.scope ?? "workspace").trim() || "workspace"
  const forkSuffix = skill.context === "fork" ? ":fork" : ""
  return `[${rawSource}${forkSuffix}]`
}

function hasWordSegmentPrefix(candidate: string, lowerQuery: string): boolean {
  const segments = candidate.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  for (let i = 0; i < segments.length; i += 1) {
    if (segments[i]!.startsWith(lowerQuery)) return true
  }
  return false
}

function orderedSubsequenceScore(lowerCandidate: string, lowerQuery: string): number {
  if (lowerQuery.length < 2 || lowerCandidate.length === 0) return 0
  let qi = 0
  let firstMatch = -1
  let lastMatch = -1
  for (let ci = 0; ci < lowerCandidate.length && qi < lowerQuery.length; ci += 1) {
    if (lowerCandidate[ci] === lowerQuery[qi]) {
      if (firstMatch === -1) firstMatch = ci
      lastMatch = ci
      qi += 1
    }
  }
  if (qi < lowerQuery.length || firstMatch === -1 || lastMatch === -1) return 0
  const span = Math.max(1, lastMatch - firstMatch + 1)
  const compactness = lowerQuery.length / span
  return Math.round(compactness * 4 * 10) / 10
}

function scoreSkillAutocompleteOption(skill: SkillAutocompleteOption, query: string): number {
  if (query.length === 0) return 10

  const name = skill.name.trim()
  const lowerName = name.toLowerCase()
  const displayName = skill.sidecar?.interface?.displayName?.trim()
  const lowerDisplay =
    displayName !== undefined && displayName.length > 0 ? displayName.toLowerCase() : undefined
  const summary = (skill.sidecar?.interface?.shortDescription ?? skill.description ?? "").trim()
  const lowerSummary = summary.toLowerCase()
  const lowerQuery = query.toLowerCase()

  // Guard 2+ char ALL_CAPS env-var tokens (`$HOME`, `$PATH`, `$API_KEY`) from hijacking shell vars
  if (ALL_CAPS_ENV_QUERY_RE.test(query)) {
    if (BLOCKED_SHELL_ENV_NAMES.has(query)) {
      return lowerName === lowerQuery ? 120 : 0
    }
    if (lowerName === lowerQuery) return 120
    if (lowerName.startsWith(lowerQuery)) return 105
    if (lowerDisplay !== undefined && lowerDisplay === lowerQuery) return 98
    if (lowerDisplay !== undefined && lowerDisplay.startsWith(lowerQuery)) return 90
    return 0
  }

  // Tier 1: Exact / prefix on `skill.name`
  if (lowerName === lowerQuery) return 120
  if (lowerName.startsWith(lowerQuery)) return 105

  // Tier 2: Exact / prefix on `sidecar.interface.displayName`
  if (lowerDisplay !== undefined) {
    if (lowerDisplay === lowerQuery) return 98
    if (lowerDisplay.startsWith(lowerQuery)) return 90
  }

  // Tier 3: Word-boundary / substring match on `name` or `displayName`
  if (hasWordSegmentPrefix(name, lowerQuery)) return 82
  if (matchBoundaryInitials(name, lowerQuery)) return 76
  const nameIdx = lowerName.indexOf(lowerQuery)
  if (nameIdx > 0) return 72 - Math.min(8, nameIdx * 0.5)

  if (lowerDisplay !== undefined && displayName !== undefined) {
    if (hasWordSegmentPrefix(displayName, lowerQuery)) return 68
    if (matchBoundaryInitials(displayName, lowerQuery)) return 64
    const dispIdx = lowerDisplay.indexOf(lowerQuery)
    if (dispIdx > 0) return 60 - Math.min(6, dispIdx * 0.3)
  }

  // Tier 4: Fuzzy subsequence on `name` (or `displayName`)
  const subseqName = orderedSubsequenceScore(lowerName, lowerQuery)
  if (subseqName > 0) return 42 + subseqName

  if (lowerDisplay !== undefined) {
    const subseqDisplay = orderedSubsequenceScore(lowerDisplay, lowerQuery)
    if (subseqDisplay > 0) return 36 + subseqDisplay * 0.5
  }

  // Tier 5: Match on `shortDescription` / `description`
  if (lowerSummary.length > 0 && lowerQuery.length >= 2) {
    if (lowerSummary.startsWith(lowerQuery)) return 28
    if (hasWordSegmentPrefix(summary, lowerQuery)) return 24
    const descIdx = lowerSummary.indexOf(lowerQuery)
    if (descIdx >= 0) return 20
  }

  return 0
}

function computeSkillRecencyBoost(
  skill: SkillAutocompleteOption,
  normalizedRecent: ReadonlyArray<string>,
  hasQuery: boolean
): number {
  if (normalizedRecent.length === 0) return 0
  const uriKey = toSkillMentionUri(skill.skillPath).toLowerCase()
  const pathKey = skill.skillPath.trim().toLowerCase()
  const realKey = skill.realPath ? toSkillMentionUri(skill.realPath).toLowerCase() : undefined
  const nameKey = skill.name.trim().toLowerCase()

  for (let i = 0; i < normalizedRecent.length; i += 1) {
    const entry = normalizedRecent[i]!
    const matched =
      entry === uriKey ||
      entry === pathKey ||
      (realKey !== undefined && entry === realKey) ||
      entry === nameKey
    if (matched) {
      if (!hasQuery) {
        return Math.max(5, 50 - i)
      }
      return Math.max(0.5, 4 - i * 0.5)
    }
  }
  return 0
}

function formatSkillAutocompleteDetail(skill: SkillAutocompleteOption): string {
  const badge = formatSkillSourceBadge(skill)
  const name = skill.name.trim()
  const rawDisplay = skill.sidecar?.interface?.displayName?.trim()
  const distinctDisplay =
    rawDisplay !== undefined && rawDisplay.length > 0 && rawDisplay.toLowerCase() !== name.toLowerCase()
      ? rawDisplay
      : undefined
  const rawSummary = (skill.sidecar?.interface?.shortDescription ?? skill.description ?? "")
    .replace(/\s+/g, " ")
    .trim()
  const summary = rawSummary.length > 96 ? `${rawSummary.slice(0, 93)}…` : rawSummary

  if (distinctDisplay !== undefined && summary.length > 0) {
    return `${badge} ${distinctDisplay} · ${summary}`
  }
  if (distinctDisplay !== undefined) {
    return `${badge} ${distinctDisplay}`
  }
  if (summary.length > 0) {
    return `${badge} ${summary}`
  }
  return badge
}

export function computeLongestCommonPrefix(candidates: ReadonlyArray<string>): string {
  if (candidates.length === 0) return ""
  let prefix = candidates[0]!
  for (let i = 1; i < candidates.length; i += 1) {
    const cur = candidates[i]!
    let j = 0
    const max = Math.min(prefix.length, cur.length)
    while (j < max && prefix[j] === cur[j]) {
      j += 1
    }
    prefix = prefix.slice(0, j)
    if (prefix.length === 0) return ""
  }
  return prefix
}

export function applyAutocompleteItem(inputText: string, item: AutocompleteItem): string {
  return `${inputText.slice(0, item.replaceStart)}${item.replacement}${inputText.slice(item.replaceEnd)}`
}

/**
 * Longest-common-prefix Tab completion:
 * - Single item -> completes that item in full
 * - Multiple items sharing a longer common prefix than the typed token -> expands to LCP
 * - Otherwise -> applies the currently selected item (`selectedIndex`, default 0)
 */
export function applyAutocompleteTabLcp(
  inputText: string,
  items: ReadonlyArray<AutocompleteItem>,
  selectedIndex: number = 0
): {
  readonly applied: boolean
  readonly text: string
  readonly cursor: number
  readonly lcpExpanded: boolean
  readonly exactItem?: AutocompleteItem | undefined
} {
  const usable = items.filter((item) => !item.isHint)
  if (usable.length === 0) {
    return { applied: false, text: inputText, cursor: inputText.length, lcpExpanded: false }
  }
  if (usable.length === 1) {
    const only = usable[0]!
    const nextText = applyAutocompleteItem(inputText, only)
    return {
      applied: true,
      text: nextText,
      cursor: only.replaceStart + only.replacement.length,
      lcpExpanded: false,
      exactItem: only
    }
  }

  const first = usable[0]!
  const sameSpan = usable.every(
    (item) => item.replaceStart === first.replaceStart && item.replaceEnd === first.replaceEnd
  )
  if (sameSpan && first.kind !== "skill") {
    const typed = inputText.slice(first.replaceStart, first.replaceEnd)
    const strippedReplacements = usable.map((item) => item.replacement.trimEnd())
    const lcp = computeLongestCommonPrefix(strippedReplacements)
    if (lcp.length > typed.length) {
      const nextText = `${inputText.slice(0, first.replaceStart)}${lcp}${inputText.slice(first.replaceEnd)}`
      return {
        applied: true,
        text: nextText,
        cursor: first.replaceStart + lcp.length,
        lcpExpanded: true
      }
    }
  }

  const chosen = usable[Math.max(0, Math.min(usable.length - 1, selectedIndex))] ?? first
  const nextText = applyAutocompleteItem(inputText, chosen)
  return {
    applied: true,
    text: nextText,
    cursor: chosen.replaceStart + chosen.replacement.length,
    lcpExpanded: false,
    exactItem: chosen
  }
}

/**
 * Preserves the highlighted popup item by stable ID/label across keystrokes instead
 * of snapping selection back to row 0.
 */
export function preserveAutocompleteSelection(
  prevItems: ReadonlyArray<AutocompleteItem>,
  prevSelectedIndex: number,
  nextItems: ReadonlyArray<AutocompleteItem>
): number {
  if (nextItems.length === 0) return 0
  const prevItem = prevItems[prevSelectedIndex]
  if (!prevItem) return 0
  const prevKey = prevItem.id ?? prevItem.label
  const foundIdx = nextItems.findIndex((item) => (item.id ?? item.label) === prevKey)
  return foundIdx >= 0 ? foundIdx : 0
}

// ============================================================================
// Progressive `/command <arg1> <arg2>` Hints & Enum Argument Popovers
// ============================================================================

const BUILTIN_ARG_POPOVERS: Readonly<
  Record<string, ReadonlyArray<{ readonly value: string; readonly detail: string }>>
> = {
  effort: [
    { value: "auto", detail: "Default reasoning effort" },
    { value: "low", detail: "Fast responses with minimal thinking" },
    { value: "medium", detail: "Balanced reasoning depth" },
    { value: "high", detail: "Deep multi-step reasoning" }
  ],
  mode: [
    { value: "ask", detail: "Prompt before mutating tools" },
    { value: "acceptEdits", detail: "Auto-accept file edits" },
    { value: "dontAsk", detail: "Allow without prompting (deny unknown)" },
    { value: "bypassPermissions", detail: "Skip all tool permission prompts" }
  ],
  theme: [
    { value: "auto", detail: "Match terminal background automatically" },
    { value: "dark", detail: "Psionic Dark palette" },
    { value: "light", detail: "Light Psionic palette" },
    { value: "dark-daltonized", detail: "Colorblind-safe dark palette" },
    { value: "light-daltonized", detail: "Colorblind-safe light palette" },
    { value: "dark-ansi", detail: "16-color ANSI dark palette" },
    { value: "light-ansi", detail: "16-color ANSI light palette" },
    { value: "none", detail: "Monochrome / NO_COLOR" }
  ]
}

function splitArgHintSlots(argsHint: string): ReadonlyArray<string> {
  const slots: Array<string> = []
  let current = ""
  let depth = 0
  for (let i = 0; i < argsHint.length; i += 1) {
    const ch = argsHint[i]!
    if (ch === "[" || ch === "<" || ch === "(") {
      depth += 1
      current += ch
    } else if (ch === "]" || ch === ">" || ch === ")") {
      depth = Math.max(0, depth - 1)
      current += ch
    } else if (/\s/.test(ch) && depth === 0) {
      if (current.length > 0) {
        slots.push(current)
        current = ""
      }
    } else {
      current += ch
    }
  }
  if (current.length > 0) slots.push(current)
  return slots
}

/**
 * Computes a progressive inline argument hint when the user has typed `/command `
 * (plus zero or more arguments), highlighting the currently active argument slot.
 */
export function computeProgressiveArgHint(
  inputText: string,
  commands: ReadonlyArray<SlashCommandDescriptor> = BUILTIN_SLASH_COMMANDS
): ProgressiveArgHint | undefined {
  if (!inputText.startsWith("/") || inputText.includes("\n")) return undefined
  const match = /^\/([^\s]+)\s(.*)$/.exec(inputText)
  if (!match) return undefined
  const rawName = (match[1] ?? "").toLowerCase()
  const argTail = match[2] ?? ""
  const cmd = commands.find(
    (c) =>
      c.name.toLowerCase() === rawName ||
      (c.aliases?.some((a) => a.toLowerCase() === rawName) ?? false)
  )
  if (!cmd || !cmd.argsHint) return undefined

  const slots = splitArgHintSlots(cmd.argsHint)
  const trimmedTail = argTail.trimStart()
  const hasTrailingSpace = argTail.length > 0 && /\s$/.test(argTail)
  const enteredArgs = trimmedTail.length === 0 ? [] : trimmedTail.trim().split(/\s+/)
  const activeArgIndex =
    enteredArgs.length === 0 ? 0 : hasTrailingSpace ? enteredArgs.length : enteredArgs.length - 1
  const activeArgToken = slots[Math.min(activeArgIndex, Math.max(0, slots.length - 1))]

  const formattedSlots = slots.map((slot, idx) =>
    idx === activeArgIndex ? `▶ ${slot}` : slot
  )
  return {
    commandName: cmd.name,
    argsHint: cmd.argsHint,
    activeArgIndex,
    ...(activeArgToken ? { activeArgToken } : {}),
    formattedHint: `/${cmd.name} ${formattedSlots.join(" ")}`,
    description: cmd.description
  }
}

function formatMentionReplacement(rawPath: string, isDir: boolean): string {
  const needsQuotes = /\s/.test(rawPath)
  if (isDir) {
    return needsQuotes ? `@"${rawPath}` : `@${rawPath}`
  }
  return needsQuotes ? `@"${rawPath}" ` : `@${rawPath} `
}

export function computeAutocompleteItems(
  inputText: string,
  options: {
    readonly cursorOffset?: number | undefined
    readonly commands?: ReadonlyArray<SlashCommandDescriptor> | undefined
    readonly workspaceFiles?: ReadonlyArray<string> | undefined
    readonly workspaceDirs?: ReadonlyArray<string> | undefined
    readonly includeDirectories?: boolean | undefined
    readonly agents?: ReadonlyArray<AgentAutocompleteOption> | undefined
    readonly mcpResources?: ReadonlyArray<McpResourceAutocompleteOption> | undefined
    readonly skills?: ReadonlyArray<SkillAutocompleteOption> | undefined
    readonly recentSkillSelections?: ReadonlyArray<string> | undefined
    readonly recentCommands?: ReadonlyArray<string> | undefined
    readonly tbenchTasks?: ReadonlyArray<ComposerTBenchTaskOption> | undefined
    readonly models?: ReadonlyArray<AvailableModelOption> | undefined
    readonly activeModel?: { readonly id: string; readonly baseUrl: string } | undefined
    readonly limit?: number | undefined
  } = {}
): ReadonlyArray<AutocompleteItem> {
  const limit = options.limit ?? 7
  const commands = options.commands ?? BUILTIN_SLASH_COMMANDS
  const cursorOffset = options.cursorOffset ?? inputText.length

  // Mode 0b: Interactive `/model ` argument picker popover
  const modelMatch = /^\/models?\s+(.*)$/i.exec(inputText)
  const visibleModels =
    options.models && !cloudCapabilities.cloudEnabled
      ? options.models.filter(
          (m) =>
            m.status !== "cloud" &&
            m.status !== "login-required" &&
            (m.provider === "psionic" ||
              m.provider === "local" ||
              m.provider.startsWith("psionic-")) &&
            isStrictLoopbackUrl(m.baseUrl)
        )
      : options.models
  if (modelMatch && !inputText.includes("\n") && visibleModels && visibleModels.length > 0) {
    const query = (modelMatch[1] ?? "").trim()
    const formatModelItem = (model: AvailableModelOption, index: number): AutocompleteItem => {
      const isActive =
        options.activeModel !== undefined &&
        options.activeModel.id === model.id &&
        options.activeModel.baseUrl === model.baseUrl
      const statusTag =
        model.status === "local-installed"
          ? `${model.provider} · auto-boot`
          : model.status === "not-installed"
            ? `${model.provider} · download`
            : model.status === "login-required"
              ? `${model.provider} · login required`
              : model.provider
      const detail =
        model.label !== model.id ? `${model.label} [${statusTag}]` : `[${statusTag}]`
      const hasDuplicateId = visibleModels.filter((m) => m.id === model.id).length > 1
      return {
        kind: "slash" as const,
        id: `model:${model.provider}:${model.id}:${index}`,
        label: isActive ? `* ${index + 1}. ${model.id}` : `${index + 1}. ${model.id}`,
        detail,
        replacement: hasDuplicateId ? `/model ${index + 1}` : `/model ${model.id}`,
        replaceStart: 0,
        replaceEnd: inputText.length,
        submitImmediately: true
      }
    }

    // Pure numeric queries (e.g. `/model 4`) match `/model`'s 1-based catalog index
    // verbatim instead of fuzzy-matching digits inside model IDs/aliases like `pq4a`.
    if (/^\d+$/.test(query)) {
      const idx = Number.parseInt(query, 10) - 1
      if (idx >= 0 && idx < visibleModels.length) {
        return [formatModelItem(visibleModels[idx]!, idx)]
      }
      return []
    }

    const scored: Array<{
      readonly score: number
      readonly index: number
      readonly model: AvailableModelOption
    }> = []
    for (let i = 0; i < visibleModels.length; i += 1) {
      const model = visibleModels[i]!
      if (query.length === 0) {
        scored.push({ score: 1, index: i, model })
        continue
      }
      const candidates = [
        model.id,
        model.label,
        model.provider,
        `${model.provider}/${model.id}`,
        ...(model.aliases ?? [])
      ]
      let best = 0
      for (const cand of candidates) {
        const s = fuzzyScore(cand, query)
        if (s > best) best = s
      }
      if (best > 0) {
        scored.push({ score: best, index: i, model })
      }
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index)
    const modelLimit = Math.max(limit, 10)
    return scored.slice(0, modelLimit).map(({ model, index }) => formatModelItem(model, index))
  }

  // Mode 0: Dev-only Terminal-Bench task/subcommand argument completion (gated via #capabilities/tbench)
  if (tbenchUiCapabilities.tbenchEnabled) {
    const scoreFn = (candidate: string, rawQuery: string): number | null => {
      const score = fuzzyScore(candidate, rawQuery)
      return score > 0 ? 100 - score : null
    }
    const tbItems = tbenchUiCapabilities.buildTBenchAutocompleteItems(
      inputText,
      options.tbenchTasks,
      limit,
      scoreFn
    )
    if (tbItems) {
      return tbItems.map((item) => ({
        kind: "slash" as const,
        id: `tbench:${item.label}`,
        label: item.label,
        detail: item.detail,
        replacement: item.replacement,
        replaceStart: item.replaceStart,
        replaceEnd: item.replaceEnd,
        submitImmediately: item.submitImmediately
      }))
    }
  }

  // Mode 1: Slash command completion at start of single-line input (`/comp`)
  if (inputText.startsWith("/") && !inputText.includes("\n") && !inputText.includes(" ")) {
    const query = inputText.slice(1)
    const recentBoostMap = new Map<string, number>()
    if (options.recentCommands) {
      for (let i = 0; i < options.recentCommands.length; i += 1) {
        const name = options.recentCommands[i]!.replace(/^\//, "").toLowerCase()
        if (!recentBoostMap.has(name)) {
          recentBoostMap.set(name, Math.max(1, 10 - i))
        }
      }
    }

    const scored: Array<{
      readonly score: number
      readonly cmd: SlashCommandDescriptor
      readonly matchedAlias?: string | undefined
    }> = []
    for (const cmd of commands) {
      const nameScore = fuzzyScore(cmd.name, query)
      let bestScore = nameScore
      let matchedAlias: string | undefined

      if (cmd.aliases) {
        for (const alias of cmd.aliases) {
          const aliasScore = fuzzyScore(alias, query)
          if (aliasScore > bestScore) {
            bestScore = aliasScore
            matchedAlias = alias
          }
        }
      }

      if (bestScore === 0 && query.length >= 2) {
        const descScore = fuzzyScore(cmd.description, query)
        if (descScore >= 32) {
          bestScore = Math.min(25, Math.floor(descScore * 0.4))
        }
      }

      if (bestScore > 0) {
        const recency = recentBoostMap.get(cmd.name.toLowerCase()) ?? 0
        scored.push({
          score: bestScore + (query.length > 0 ? Math.min(4, recency * 0.4) : recency),
          cmd,
          matchedAlias
        })
      }
    }
    scored.sort((a, b) => b.score - a.score || a.cmd.name.localeCompare(b.cmd.name))
    return scored.slice(0, limit).map(({ cmd, matchedAlias }) => ({
      kind: "slash",
      id: `slash:${cmd.name}`,
      label: cmd.argsHint ? `/${cmd.name} ${cmd.argsHint}` : `/${cmd.name}`,
      detail: matchedAlias ? `(alias /${matchedAlias}) ${cmd.description}` : cmd.description,
      replacement: cmd.submitImmediately ? `/${cmd.name}` : `/${cmd.name} `,
      replaceStart: 0,
      replaceEnd: inputText.length,
      submitImmediately: cmd.submitImmediately === true,
      ...(matchedAlias ? { matchedAlias } : {}),
      ...(cmd.category ? { category: cmd.category } : {})
    }))
  }

  // Mode 2: Cursor-relative `@` mention (`@file`, `@dir/`, `@agent`, `@mcp-resource`)
  // Evaluated before progressive `/cmd ` hints so `/review @src/foo` still completes `@file`!
  const mention = extractAtMentionAtCursor(inputText, cursorOffset)
  if (mention) {
    const query = mention.query
    const candidates: Array<{ readonly score: number; readonly sortKey: string; readonly item: AutocompleteItem }> = []

    // 2a. Workspace files
    if (options.workspaceFiles && options.workspaceFiles.length > 0) {
      for (const file of options.workspaceFiles) {
        const score = fuzzyScore(file, query)
        if (score > 0) {
          candidates.push({
            score: score + 2, // slight preference for files over parent directories on ties
            sortKey: file,
            item: {
              kind: "file",
              id: `file:${file}`,
              label: `@${file}`,
              detail: path.dirname(file) === "." ? "root" : path.dirname(file),
              replacement: formatMentionReplacement(file, false),
              replaceStart: mention.replaceStart,
              replaceEnd: mention.replaceEnd,
              submitImmediately: false
            }
          })
        }
      }

      // 2b. Workspace directories (`@dir/`)
      if (options.includeDirectories !== false) {
        const dirs = options.workspaceDirs ?? deriveDirectoriesFromFiles(options.workspaceFiles)
        for (const rawDir of dirs) {
          const dir = rawDir.endsWith("/") ? rawDir : `${rawDir}/`
          const score = fuzzyScore(dir, query)
          if (score > 0) {
            candidates.push({
              score,
              sortKey: dir,
              item: {
                kind: "directory",
                id: `dir:${dir}`,
                label: `@${dir}`,
                detail: "directory",
                replacement: formatMentionReplacement(dir, true),
                replaceStart: mention.replaceStart,
                replaceEnd: mention.replaceEnd,
                submitImmediately: false
              }
            })
          }
        }
      }
    }

    // 2c. Subagent profiles (`@agent`)
    if (options.agents && options.agents.length > 0) {
      for (const agent of options.agents) {
        const nameScore = fuzzyScore(agent.name, query)
        const descScore =
          nameScore === 0 && agent.description && query.length >= 2
            ? Math.floor(fuzzyScore(agent.description, query) * 0.4)
            : 0
        const score = Math.max(nameScore, descScore)
        if (score > 0) {
          const detailParts = [agent.description, agent.source].filter(
            (p): p is string => Boolean(p && p.length > 0)
          )
          candidates.push({
            score: score + 1,
            sortKey: agent.name,
            item: {
              kind: "agent",
              id: `agent:${agent.name}`,
              label: `@${agent.name} (agent)`,
              detail: detailParts.length > 0 ? detailParts.join(" · ") : "subagent",
              replacement: `@${agent.name} `,
              replaceStart: mention.replaceStart,
              replaceEnd: mention.replaceEnd,
              submitImmediately: false
            }
          })
        }
      }
    }

    // 2d. Connected MCP server resources (`@server:uri`)
    if (options.mcpResources && options.mcpResources.length > 0) {
      for (const res of options.mcpResources) {
        const qualified = `${res.server}:${res.uri}`
        let best = fuzzyScore(qualified, query)
        if (res.name) {
          const s = fuzzyScore(res.name, query)
          if (s > best) best = s
        }
        if (best === 0 && res.description && query.length >= 2) {
          const s = Math.floor(fuzzyScore(res.description, query) * 0.4)
          if (s > best) best = s
        }
        if (best > 0) {
          const detail = [res.name, res.description, res.mimeType]
            .filter((p): p is string => Boolean(p && p.length > 0))
            .join(" · ")
          candidates.push({
            score: best,
            sortKey: qualified,
            item: {
              kind: "mcp-resource",
              id: `mcp:${qualified}`,
              label: `@${qualified}`,
              detail: detail.length > 0 ? detail : `mcp (${res.server})`,
              replacement: formatMentionReplacement(qualified, false),
              replaceStart: mention.replaceStart,
              replaceEnd: mention.replaceEnd,
              submitImmediately: false
            }
          })
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score || a.sortKey.length - b.sortKey.length || a.sortKey.localeCompare(b.sortKey))
      return candidates.slice(0, limit).map((c) => c.item)
    }
  }

  // Mode 2b: Cursor-relative `$` inline skill mention (`$skill-name` / `[$skill](skill:///...)`)
  if (options.skills && options.skills.length > 0) {
    const skillMention = extractSkillMentionAtCursor(inputText, cursorOffset)
    if (skillMention) {
      const enabledSkills = options.skills.filter(
        (skill) =>
          skill.enabled !== false &&
          skill.userInvocable !== false &&
          skill.name.trim().length > 0
      )
      if (enabledSkills.length > 0) {
        const normalizedRecent = (options.recentSkillSelections ?? [])
          .map(normalizeSkillSelectionEntry)
          .filter((entry) => entry.length > 0)
        const hasQuery = skillMention.query.length > 0
        const scoredSkills: Array<{
          readonly score: number
          readonly recency: number
          readonly index: number
          readonly skill: SkillAutocompleteOption
        }> = []

        for (let i = 0; i < enabledSkills.length; i += 1) {
          const skill = enabledSkills[i]!
          const baseScore = scoreSkillAutocompleteOption(skill, skillMention.query)
          if (baseScore <= 0) continue
          const recency = computeSkillRecencyBoost(skill, normalizedRecent, hasQuery)
          scoredSkills.push({
            score: baseScore + recency,
            recency,
            index: i,
            skill
          })
        }

        if (scoredSkills.length > 0) {
          scoredSkills.sort(
            (a, b) =>
              b.score - a.score ||
              b.recency - a.recency ||
              (hasQuery
                ? a.skill.name.length - b.skill.name.length ||
                  a.skill.name.localeCompare(b.skill.name) ||
                  a.index - b.index
                : a.index - b.index)
          )
          return scoredSkills.slice(0, limit).map(({ skill }) => {
            const name = skill.name.trim()
            const uriKey = toSkillMentionUri(skill.skillPath)
            const argHint = skill.argumentHint?.trim()
            return {
              kind: "skill" as const,
              id: `skill-item:${uriKey}`,
              skillKey: uriKey,
              label: argHint && argHint.length > 0 ? `$${name} ${argHint}` : `$${name}`,
              detail: formatSkillAutocompleteDetail(skill),
              replacement: formatSkillMentionInsertion(skill, enabledSkills),
              replaceStart: skillMention.replaceStart,
              replaceEnd: skillMention.replaceEnd,
              submitImmediately: false
            }
          })
        }
      }
    }
  }

  // Mode 1b: Built-in enum argument popovers (`/effort `, `/mode `, `/theme `) & progressive arg hints
  if (inputText.startsWith("/") && !inputText.includes("\n") && inputText.includes(" ")) {
    const argMatch = /^\/([^\s]+)\s+(.*)$/.exec(inputText)
    if (argMatch) {
      const cmdName = (argMatch[1] ?? "").toLowerCase()
      const argQuery = (argMatch[2] ?? "").trim()
      const enumOptions = BUILTIN_ARG_POPOVERS[cmdName]
      if (enumOptions && !argQuery.includes(" ")) {
        const scored = enumOptions
          .map((opt) => ({ opt, score: fuzzyScore(opt.value, argQuery) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
        if (scored.length > 0) {
          return scored.slice(0, limit).map(({ opt }) => ({
            kind: "slash" as const,
            id: `arg:${cmdName}:${opt.value}`,
            label: `/${cmdName} ${opt.value}`,
            detail: opt.detail,
            replacement: `/${cmdName} ${opt.value}`,
            replaceStart: 0,
            replaceEnd: inputText.length,
            submitImmediately: true
          }))
        }
      }
    }

    const hint = computeProgressiveArgHint(inputText, commands)
    if (hint) {
      return [
        {
          kind: "slash",
          id: `hint:${hint.commandName}:${hint.activeArgIndex}`,
          label: hint.formattedHint,
          detail: hint.description,
          replacement: inputText,
          replaceStart: 0,
          replaceEnd: inputText.length,
          submitImmediately: false,
          isHint: true
        }
      ]
    }
  }

  return []
}

function truncateFixedWidth(text: string, width: number): string {
  if (width <= 1) return text.slice(0, Math.max(0, width))
  if (text.length <= width) return text.padEnd(width, " ")
  return `${text.slice(0, width - 1)}…`
}

export function renderAutocompletePopup(
  renderer: CliRenderer,
  popupBox: BoxRenderable,
  theme: PsionicThemeTokens,
  items: ReadonlyArray<AutocompleteItem>,
  selectedIndex: number,
  options?: { readonly labelWidth?: number | undefined }
): void {
  for (const child of [...popupBox.getChildren()]) {
    popupBox.remove(child)
  }
  if (items.length === 0) {
    popupBox.border = false
    return
  }

  popupBox.border = ["top"]
  popupBox.borderStyle = "single"
  popupBox.borderColor = theme.border.subtle

  // Fixed-width label column prevents horizontal jitter while typing
  const fixedLabelWidth = Math.max(16, Math.min(40, options?.labelWidth ?? FIXED_AUTOCOMPLETE_LABEL_WIDTH))
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!item) continue
    const selected = i === selectedIndex && !item.isHint
    const prefix = item.isHint ? "  " : selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
    const paddedLabel = `${truncateFixedWidth(item.label, fixedLabelWidth)}  `
    const prefixColor = selected ? theme.text.accent : theme.text.muted
    const labelColor = item.isHint
      ? theme.text.accent
      : selected
        ? theme.text.primary
        : theme.text.secondary
    const detailColor = selected ? theme.text.secondary : theme.text.muted

    popupBox.add(
      new TextRenderable(renderer, {
        content: selected
          ? t`${fg(prefixColor)(prefix)}${bold(fg(labelColor)(paddedLabel))}${fg(detailColor)(item.detail)}`
          : t`${fg(prefixColor)(prefix)}${fg(labelColor)(paddedLabel)}${fg(detailColor)(item.detail)}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
}
