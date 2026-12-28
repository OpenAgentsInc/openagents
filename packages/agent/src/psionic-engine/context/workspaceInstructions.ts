/**
 * Layer 2 — Hierarchical & Lazy Workspace Instructions Discovery (`AGENTS.md`,
 * `CLAUDE.md`, `.openagents/instructions.md`), YAML frontmatter `paths:` conditional
 * rules, depth-bounded `@include` expansion, dynamic mid-turn nested instruction &
 * `gotchas.md` injection, and `@path` prompt file-mention expansion (#14769).
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { scrubSubprocessEnv } from "../../sandbox/secretScrub.ts"
import {
  matchesWorkspaceGlob,
  normalizeFrontmatterStringList,
  parseYamlFrontmatter,
  safeRealpathSync
} from "../../skills/index.ts"
interface DiscoveredGotchaFile {
  readonly filePath: string
  readonly relativePath: string
  readonly directory: string
  readonly content: string
}
import { resolveWorkspacePath } from "../../tools/workspaceTools.ts"

export const INSTRUCTION_FILENAMES = [
  "AGENTS.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  path.join(".openagents", "instructions.md")
] as const

export const RULE_SUBDIRS = [
  path.join(".agents", "rules"),
  path.join(".claude", "rules")
] as const

const NESTED_GOTCHA_FILENAMES = ["gotchas.md", path.join(".openagents", "gotchas.md")] as const

/**
 * Advisory threshold (chars) above which a single instruction file emits a non-blocking
 * warning while STILL loading completely intact without silent truncation.
 */
export const LARGE_INSTRUCTION_ADVISORY_CHARS = 40_000
export const MAX_INSTRUCTION_INCLUDE_DEPTH = 4

const MAX_MENTION_FILES = 5
const MAX_MENTION_FILE_BYTES = 6_000

export type InstructionScope = "managed" | "user" | "workspace" | "nested"

export interface DiscoveredInstructionFile {
  readonly filePath: string
  readonly relativePath: string
  readonly content: string
  readonly scope: InstructionScope
  readonly paths?: ReadonlyArray<string> | undefined
  readonly includedPaths?: ReadonlyArray<string> | undefined
  readonly advisoryWarning?: string | undefined
}

export interface DiscoverWorkspaceInstructionsOptions {
  readonly homeDir?: string | undefined
  readonly managedInstructionsPath?: string | undefined
  readonly includeGlobalScopes?: boolean | undefined
  readonly activePaths?: ReadonlyArray<string> | undefined
  readonly largeFileAdvisoryChars?: number | undefined
  readonly maxIncludeDepth?: number | undefined
  readonly platform?: NodeJS.Platform | undefined
  /** Optional hardened pre-trust `git` runner override (primarily for tests). */
  readonly execGit?: PreTrustGitExecFn | undefined
  /** When true, falls back to hardened `git rev-parse --show-toplevel` if `.git` walk misses. */
  readonly probeGitToplevelFallback?: boolean | undefined
}

export type PreTrustGitExecFn = (
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string
    readonly timeoutMs: number
    readonly env: Readonly<Record<string, string | undefined>>
  }
) => string

export interface PreTrustGitProbeOptions {
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly execGit?: PreTrustGitExecFn | undefined
}

export interface PreTrustGitProbeResult {
  readonly ok: boolean
  readonly stdout: string
  readonly args: ReadonlyArray<string>
  readonly error?: string | undefined
}

export interface SafeGitHeadSnapshot {
  readonly isGitRepo: boolean
  readonly gitDir?: string | undefined
  readonly commonDir?: string | undefined
  readonly headBranch?: string | undefined
  readonly headSha?: string | undefined
}

export interface WorkspacePreTrustGitMetadata {
  readonly isGitRepo: boolean
  readonly repoRoot: string
  readonly headBranch?: string | undefined
  readonly headSha?: string | undefined
  readonly recentCommits: ReadonlyArray<string>
}

/**
 * Mandatory pre-trust `git` flags neutralizing `.git/config` `core.fsmonitor`,
 * `core.hooksPath`, `protocol.file`, `gpg.program` / `log.showSignature`, `diff.external`,
 * and index-refresh lock/filter side effects in untrusted repositories (#14906).
 */
export const PRE_TRUST_GIT_GLOBAL_FLAGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.file.allow=never",
  "-c",
  "log.showSignature=false",
  "-c",
  "diff.external="
] as const

export interface ExpandInstructionIncludesOptions {
  readonly allowedRoot: string
  readonly maxDepth?: number | undefined
}

export interface ExpandInstructionIncludesResult {
  readonly content: string
  readonly includedPaths: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}

export interface NestedInstructionTrackerOptions {
  readonly cwd: string
  readonly initialInstructionPaths?: ReadonlyArray<string> | undefined
  readonly initialGotchaPaths?: ReadonlyArray<string> | undefined
  readonly largeFileAdvisoryChars?: number | undefined
  readonly maxIncludeDepth?: number | undefined
  /** When true, disables all mid-session nested instruction and gotcha injections (e.g. `--bare`). */
  readonly disabled?: boolean | undefined
  /**
   * When true, skips `cwd` and every ancestor directory up to `repoRoot`, only injecting
   * nested instruction/gotcha files located strictly below `cwd`.
   */
  readonly onlyStrictlyBelowCwd?: boolean | undefined
}

export interface NestedContextInjection {
  readonly instructions: ReadonlyArray<DiscoveredInstructionFile>
  readonly gotchas: ReadonlyArray<DiscoveredGotchaFile>
  readonly formattedBlock: string
}

export interface ExpandedFileMentions {
  readonly promptForModel: string
  readonly attachedPaths: ReadonlyArray<string>
}

export function resolveDefaultManagedInstructionsPath(
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === "darwin") {
    return "/Library/Application Support/OpenAgents/instructions.md"
  }
  return "/etc/openagents/instructions.md"
}

export function resolveUserGlobalInstructionsPath(homeDir: string = os.homedir()): string {
  return path.join(path.resolve(homeDir), ".openagents", "instructions.md")
}

const SIGNATURE_SENSITIVE_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "log",
  "show",
  "shortlog",
  "whatchanged",
  "diff-tree"
])

const DIFF_FILTER_SENSITIVE_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "diff",
  "show",
  "diff-tree"
])

/**
 * Build hardened pre-trust `git` CLI arguments guaranteeing `-c core.fsmonitor=false`,
 * `-c core.hooksPath=/dev/null`, `-c protocol.file.allow=never`, `--no-optional-locks`,
 * and `--no-show-signature` (plus `--no-ext-diff --no-textconv` on diff-bearing commands).
 */
export function buildPreTrustGitArgs(
  subcommandArgs: ReadonlyArray<string>,
  cwd?: string
): ReadonlyArray<string> {
  const args: Array<string> = []
  if (cwd !== undefined && cwd.trim().length > 0) {
    args.push("-C", path.resolve(cwd))
  }
  args.push(...PRE_TRUST_GIT_GLOBAL_FLAGS)

  if (subcommandArgs.length === 0) {
    return args
  }

  const sub = subcommandArgs[0]!.trim()
  const rest = subcommandArgs.slice(1)
  args.push(sub)

  if (
    SIGNATURE_SENSITIVE_GIT_SUBCOMMANDS.has(sub) &&
    !rest.includes("--no-show-signature") &&
    !rest.includes("--show-signature")
  ) {
    args.push("--no-show-signature")
  }

  const hasPatchFlag = rest.includes("-p") || rest.includes("--patch")
  if (DIFF_FILTER_SENSITIVE_GIT_SUBCOMMANDS.has(sub) || (sub === "log" && hasPatchFlag)) {
    if (!rest.includes("--no-ext-diff")) args.push("--no-ext-diff")
    if (!rest.includes("--no-textconv")) args.push("--no-textconv")
  }

  if (sub === "status" && !rest.includes("--no-renames")) {
    args.push("--no-renames")
  }

  args.push(...rest)
  return args
}

const MAX_SAFE_GIT_CONTROL_FILE_BYTES = 8_192

function readSmallUtf8FileBounded(
  filePath: string,
  maxBytes = MAX_SAFE_GIT_CONTROL_FILE_BYTES
): string | undefined {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > maxBytes) return undefined
    const buf = fs.readFileSync(filePath)
    if (buf.includes(0)) return undefined
    return buf.toString("utf8")
  } catch {
    return undefined
  }
}

/**
 * Resolve `.git/HEAD` (including linked worktree `gitdir:` `.git` files and `packed-refs`)
 * purely via bounded `fs` reads without spawning any `git` subprocess.
 */
export function readGitHeadSafelyWithoutSubprocess(repoRoot: string): SafeGitHeadSnapshot {
  const resolvedRoot = path.resolve(repoRoot)
  const dotGitPath = path.join(resolvedRoot, ".git")
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(dotGitPath)
  } catch {
    return { isGitRepo: false }
  }

  let gitDir: string | undefined
  if (stat.isDirectory()) {
    gitDir = dotGitPath
  } else if (stat.isFile()) {
    const rawGitfile = readSmallUtf8FileBounded(dotGitPath, 1_024)
    const match = rawGitfile ? /^gitdir:\s*(.+)\s*$/m.exec(rawGitfile) : null
    if (match?.[1]) {
      const target = match[1].trim()
      gitDir = path.isAbsolute(target) ? path.resolve(target) : path.resolve(resolvedRoot, target)
    }
  }

  if (!gitDir || !fs.existsSync(gitDir)) {
    return { isGitRepo: false }
  }

  let commonDir = gitDir
  const commonDirRaw = readSmallUtf8FileBounded(path.join(gitDir, "commondir"), 1_024)
  if (commonDirRaw) {
    const trimmedCommon = commonDirRaw.trim()
    if (trimmedCommon.length > 0) {
      commonDir = path.isAbsolute(trimmedCommon)
        ? path.resolve(trimmedCommon)
        : path.resolve(gitDir, trimmedCommon)
    }
  }

  const headRaw = readSmallUtf8FileBounded(path.join(gitDir, "HEAD"), 1_024)?.trim()
  if (!headRaw) {
    return { isGitRepo: true, gitDir, commonDir }
  }

  const refMatch = /^ref:\s*(refs\/[^\s\r\n]+)$/.exec(headRaw)
  if (!refMatch) {
    const detachedSha = /^[0-9a-fA-F]{40,64}$/.test(headRaw) ? headRaw.toLowerCase() : undefined
    return {
      isGitRepo: true,
      gitDir,
      commonDir,
      ...(detachedSha ? { headSha: detachedSha } : {})
    }
  }

  const fullRef = refMatch[1]!
  const headBranch = fullRef.startsWith("refs/heads/")
    ? fullRef.slice("refs/heads/".length)
    : fullRef

  let headSha: string | undefined
  for (const base of [gitDir, commonDir]) {
    const looseRef = readSmallUtf8FileBounded(path.join(base, fullRef), 256)?.trim()
    if (looseRef && /^[0-9a-fA-F]{40,64}$/.test(looseRef)) {
      headSha = looseRef.toLowerCase()
      break
    }
  }

  if (!headSha) {
    const packedRefs = readSmallUtf8FileBounded(path.join(commonDir, "packed-refs"), 262_144)
    if (packedRefs) {
      for (const line of packedRefs.split(/\r?\n/)) {
        if (line.length === 0 || line.startsWith("#") || line.startsWith("^")) continue
        const spaceIdx = line.indexOf(" ")
        if (spaceIdx <= 0) continue
        const sha = line.slice(0, spaceIdx).trim()
        const refName = line.slice(spaceIdx + 1).trim()
        if (refName === fullRef && /^[0-9a-fA-F]{40,64}$/.test(sha)) {
          headSha = sha.toLowerCase()
          break
        }
      }
    }
  }

  return {
    isGitRepo: true,
    gitDir,
    commonDir,
    headBranch,
    ...(headSha ? { headSha } : {})
  }
}

/**
 * Execute a read-only `git` metadata probe with mandatory pre-trust config hardening
 * (`--no-optional-locks`, `-c core.fsmonitor=false`, `-c core.hooksPath=/dev/null`,
 * `-c protocol.file.allow=never`, `--no-show-signature`) and scrubbed child environment.
 */
export function runPreTrustGitProbe(
  cwd: string,
  subcommandArgs: ReadonlyArray<string>,
  options: PreTrustGitProbeOptions = {}
): PreTrustGitProbeResult {
  const resolvedCwd = path.resolve(cwd)
  const timeoutMs = Math.max(250, Math.min(15_000, Math.floor(options.timeoutMs ?? 2_500)))
  const args = buildPreTrustGitArgs(subcommandArgs, resolvedCwd)
  const scrubbedEnv: Record<string, string | undefined> = {
    ...scrubSubprocessEnv(options.env ?? process.env),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ATTR_NOSYSTEM: "1"
  }

  const runner: PreTrustGitExecFn =
    options.execGit ??
    ((gitArgs, runOpts) =>
      execFileSync("git", [...gitArgs], {
        cwd: runOpts.cwd,
        encoding: "utf8",
        timeout: runOpts.timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
        env: runOpts.env as NodeJS.ProcessEnv
      }))

  try {
    const stdout = runner(args, { cwd: resolvedCwd, timeoutMs, env: scrubbedEnv })
    return {
      ok: true,
      stdout,
      args
    }
  } catch (err) {
    return {
      ok: false,
      stdout: "",
      args,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

function findRepoRoot(
  startDir: string,
  options?: {
    readonly execGit?: PreTrustGitExecFn | undefined
    readonly probeGitToplevelFallback?: boolean | undefined
  }
): string {
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 16; depth += 1) {
    if (fs.existsSync(path.join(current, ".git"))) {
      if (options?.execGit) {
        const probe = runPreTrustGitProbe(current, ["rev-parse", "--show-toplevel"], {
          execGit: options.execGit
        })
        if (probe.ok && probe.stdout.trim().length > 0) {
          return path.resolve(probe.stdout.trim())
        }
      }
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  if (options?.probeGitToplevelFallback || options?.execGit) {
    const probe = runPreTrustGitProbe(startDir, ["rev-parse", "--show-toplevel"], {
      execGit: options.execGit
    })
    if (probe.ok && probe.stdout.trim().length > 0) {
      return path.resolve(probe.stdout.trim())
    }
  }

  return path.resolve(startDir)
}

/**
 * Discover repository root, HEAD branch/SHA (via zero-subprocess `.git/HEAD` read), and
 * recent commit summaries (via pre-trust hardened `git log --no-show-signature`) safely
 * inside untrusted directories before workspace trust is granted.
 */
export function probeWorkspaceGitMetadataPreTrust(
  cwd: string,
  options: PreTrustGitProbeOptions & { readonly maxRecentCommits?: number | undefined } = {}
): WorkspacePreTrustGitMetadata {
  const resolvedCwd = path.resolve(cwd)
  const repoRoot = findRepoRoot(resolvedCwd, {
    execGit: options.execGit,
    probeGitToplevelFallback: true
  })
  const headInfo = readGitHeadSafelyWithoutSubprocess(repoRoot)
  if (!headInfo.isGitRepo && !options.execGit) {
    return {
      isGitRepo: false,
      repoRoot,
      recentCommits: []
    }
  }

  const maxCommits = Math.max(0, Math.min(25, Math.floor(options.maxRecentCommits ?? 5)))
  let recentCommits: ReadonlyArray<string> = []
  if (maxCommits > 0) {
    const logRes = runPreTrustGitProbe(
      repoRoot,
      ["log", "--no-show-signature", `-n`, String(maxCommits), "--format=%h %s"],
      options
    )
    if (logRes.ok && logRes.stdout.trim().length > 0) {
      recentCommits = logRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
    }
  }

  return {
    isGitRepo: true,
    repoRoot,
    ...(headInfo.headBranch ? { headBranch: headInfo.headBranch } : {}),
    ...(headInfo.headSha ? { headSha: headInfo.headSha } : {}),
    recentCommits
  }
}

function isPathConfinedWithin(candidatePath: string, rootDir: string): boolean {
  const realRoot = safeRealpathSync(rootDir)
  const resolvedCandidate = path.resolve(candidatePath)
  if (
    resolvedCandidate !== path.resolve(rootDir) &&
    !resolvedCandidate.startsWith(`${path.resolve(rootDir)}${path.sep}`) &&
    resolvedCandidate !== realRoot &&
    !resolvedCandidate.startsWith(`${realRoot}${path.sep}`)
  ) {
    return false
  }
  const realCandidate = safeRealpathSync(resolvedCandidate)
  return realCandidate === realRoot || realCandidate.startsWith(`${realRoot}${path.sep}`)
}

function isStrictlyBelowDir(candidateDir: string, baseDir: string): boolean {
  const realBase = safeRealpathSync(baseDir)
  const realCandidate = safeRealpathSync(candidateDir)
  if (realCandidate === realBase) return false
  const prefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`
  return realCandidate.startsWith(prefix)
}

function toPosixRelative(fromDir: string, targetPath: string): string {
  const resolvedFrom = safeRealpathSync(fromDir)
  const resolvedTarget = path.isAbsolute(targetPath)
    ? safeRealpathSync(targetPath)
    : safeRealpathSync(path.resolve(fromDir, targetPath))
  const rel = path.relative(resolvedFrom, resolvedTarget)
  return rel.replace(/\\/g, "/").replace(/^\.\//, "")
}

export function matchesInstructionPaths(
  pathGlobs: ReadonlyArray<string> | undefined,
  targetFilePath: string,
  workspaceRoot: string,
  instructionDir: string
): boolean {
  if (!pathGlobs || pathGlobs.length === 0) return true
  const candidates = new Set<string>()

  const relToRoot = toPosixRelative(workspaceRoot, targetFilePath)
  if (relToRoot.length > 0 && !relToRoot.startsWith("..")) {
    candidates.add(relToRoot)
  }

  const relToInstrDir = toPosixRelative(instructionDir, targetFilePath)
  if (relToInstrDir.length > 0 && !relToInstrDir.startsWith("..")) {
    candidates.add(relToInstrDir)
  }

  if (!path.isAbsolute(targetFilePath)) {
    const cleanRel = targetFilePath.trim().replace(/\\/g, "/").replace(/^\.\//, "")
    if (cleanRel.length > 0 && !cleanRel.startsWith("..")) {
      candidates.add(cleanRel)
    }
  }

  for (const rel of candidates) {
    if (pathGlobs.some((glob) => matchesWorkspaceGlob(glob, rel))) {
      return true
    }
  }
  return false
}

const INCLUDE_DIRECTIVE_RE = /^(\s*)@include\s+(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*$/

/**
 * Expands standalone `@include <relpath>` lines inside an instruction file with:
 * - strict path traversal & symlink confinement inside `allowedRoot`,
 * - cycle detection via canonical realpath ancestor chain,
 * - bounded recursion depth (`maxDepth`, default 4), and
 * - fenced code block awareness (never expands `@include` examples inside code fences).
 */
export function expandInstructionIncludes(
  rawContent: string,
  sourceFilePath: string,
  options: ExpandInstructionIncludesOptions
): ExpandInstructionIncludesResult {
  const maxDepth = Math.max(0, Math.floor(options.maxDepth ?? MAX_INSTRUCTION_INCLUDE_DEPTH))
  const allowedRoot = safeRealpathSync(options.allowedRoot)
  const includedPaths: Array<string> = []
  const warnings: Array<string> = []

  const expandRecursive = (
    text: string,
    currentFile: string,
    depth: number,
    ancestors: ReadonlySet<string>
  ): string => {
    const lines = text.split(/\r?\n/)
    const out: Array<string> = []
    let activeFence: string | null = null

    for (const line of lines) {
      const trimmed = line.trim()
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
      if (fenceMatch) {
        const marker = fenceMatch[1]![0]!
        if (activeFence === null) {
          activeFence = marker
        } else if (activeFence === marker) {
          activeFence = null
        }
        out.push(line)
        continue
      }

      if (activeFence !== null) {
        out.push(line)
        continue
      }

      const match = INCLUDE_DIRECTIVE_RE.exec(line)
      if (!match) {
        out.push(line)
        continue
      }

      const targetRaw = (match[2] ?? match[3] ?? match[4] ?? "").trim()
      if (targetRaw.length === 0 || targetRaw.includes("\0")) {
        warnings.push(`Skipped invalid @include target in ${currentFile}`)
        out.push(`<!-- @include invalid target skipped -->`)
        continue
      }

      if (depth >= maxDepth) {
        warnings.push(
          `Skipped @include '${targetRaw}' in ${currentFile}: max depth (${maxDepth}) exceeded`
        )
        out.push(`<!-- @include max depth (${maxDepth}) exceeded: ${targetRaw} -->`)
        continue
      }

      const resolvedTarget = path.isAbsolute(targetRaw)
        ? path.resolve(targetRaw)
        : path.resolve(path.dirname(currentFile), targetRaw)

      if (!isPathConfinedWithin(resolvedTarget, allowedRoot)) {
        warnings.push(
          `Blocked @include '${targetRaw}' in ${currentFile}: escapes allowed root ${allowedRoot}`
        )
        out.push(`<!-- @include blocked outside scope: ${targetRaw} -->`)
        continue
      }

      if (!fs.existsSync(resolvedTarget)) {
        warnings.push(`@include target not found: '${targetRaw}' (from ${currentFile})`)
        out.push(`<!-- @include not found: ${targetRaw} -->`)
        continue
      }

      let stat: fs.Stats
      try {
        stat = fs.statSync(resolvedTarget)
      } catch {
        warnings.push(`@include target unreadable: '${targetRaw}' (from ${currentFile})`)
        out.push(`<!-- @include unreadable: ${targetRaw} -->`)
        continue
      }
      if (!stat.isFile()) {
        warnings.push(`@include target is not a file: '${targetRaw}' (from ${currentFile})`)
        out.push(`<!-- @include not a file: ${targetRaw} -->`)
        continue
      }

      const targetReal = safeRealpathSync(resolvedTarget)
      if (ancestors.has(targetReal)) {
        warnings.push(`Cycle detected while expanding @include '${targetRaw}' in ${currentFile}`)
        out.push(`<!-- @include cycle skipped: ${targetRaw} -->`)
        continue
      }

      let childRaw = ""
      try {
        childRaw = fs.readFileSync(targetReal, "utf8")
      } catch {
        warnings.push(`Failed reading @include target '${targetRaw}'`)
        out.push(`<!-- @include read failed: ${targetRaw} -->`)
        continue
      }

      const childParsed = parseYamlFrontmatter(childRaw)
      const childBody = childParsed.body.trim()
      if (!includedPaths.includes(targetReal)) {
        includedPaths.push(targetReal)
      }

      const nextAncestors = new Set(ancestors)
      nextAncestors.add(targetReal)
      const expandedChild = expandRecursive(childBody, targetReal, depth + 1, nextAncestors)
      out.push(expandedChild)
    }

    return out.join("\n")
  }

  const rootReal = safeRealpathSync(sourceFilePath)
  const expanded = expandRecursive(rawContent, rootReal, 0, new Set([rootReal]))
  return {
    content: expanded,
    includedPaths,
    warnings
  }
}

function loadInstructionFile(input: {
  readonly fullPath: string
  readonly displayRelativePath: string
  readonly scope: InstructionScope
  readonly allowedIncludeRoot: string
  readonly workspaceRoot: string
  readonly activePaths?: ReadonlyArray<string> | undefined
  readonly largeFileAdvisoryChars: number
  readonly maxIncludeDepth: number
}): DiscoveredInstructionFile | undefined {
  if (!fs.existsSync(input.fullPath)) return undefined
  let stat: fs.Stats
  try {
    stat = fs.statSync(input.fullPath)
  } catch {
    return undefined
  }
  if (!stat.isFile()) return undefined

  let raw = ""
  try {
    raw = fs.readFileSync(input.fullPath, "utf8")
  } catch {
    return undefined
  }

  const parsed = parseYamlFrontmatter(raw)
  const pathGlobs = normalizeFrontmatterStringList(parsed.frontmatter["paths"])
  const body = parsed.body.trim()
  if (body.length === 0) return undefined

  if (pathGlobs && pathGlobs.length > 0) {
    const active = input.activePaths ?? []
    const matched = active.some((target) =>
      matchesInstructionPaths(pathGlobs, target, input.workspaceRoot, path.dirname(input.fullPath))
    )
    if (!matched) {
      return undefined
    }
  }

  const expanded = expandInstructionIncludes(body, input.fullPath, {
    allowedRoot: input.allowedIncludeRoot,
    maxDepth: input.maxIncludeDepth
  })
  const finalContent = expanded.content.trim()
  if (finalContent.length === 0) return undefined

  const advisoryWarning =
    finalContent.length > input.largeFileAdvisoryChars
      ? `Large instruction file '${input.displayRelativePath}' (${finalContent.length.toLocaleString("en-US")} chars > ${input.largeFileAdvisoryChars.toLocaleString("en-US")} char advisory threshold) loaded intact; consider splitting into scoped subdirectory instructions or conditional 'paths:' rules.`
      : undefined

  return {
    filePath: input.fullPath,
    relativePath: input.displayRelativePath,
    content: finalContent,
    scope: input.scope,
    ...(pathGlobs && pathGlobs.length > 0 ? { paths: pathGlobs } : {}),
    ...(expanded.includedPaths.length > 0 ? { includedPaths: expanded.includedPaths } : {}),
    ...(advisoryWarning !== undefined ? { advisoryWarning } : {})
  }
}

/**
 * Discovers hierarchical instruction files across:
 *   1. Managed scope (`/Library/Application Support/OpenAgents/instructions.md` on macOS,
 *      `/etc/openagents/instructions.md` on Linux, overridable via `managedInstructionsPath`)
 *   2. User-global scope (`~/.openagents/instructions.md`, overridable via `homeDir`)
 *   3. Workspace scope (git-root -> CWD, root-first: `AGENTS.md`, `CLAUDE.md`,
 *      `.openagents/instructions.md`)
 *
 * Files load completely intact without silent truncation; oversized files emit a non-blocking
 * `advisoryWarning`. YAML frontmatter `paths:` conditional rules and depth-bounded `@include`
 * directives are evaluated cleanly.
 */
export function discoverWorkspaceInstructions(
  cwd: string,
  options: DiscoverWorkspaceInstructionsOptions = {}
): ReadonlyArray<DiscoveredInstructionFile> {
  const resolvedCwd = path.resolve(cwd)
  const repoRoot = findRepoRoot(resolvedCwd, {
    execGit: options.execGit,
    probeGitToplevelFallback: options.probeGitToplevelFallback
  })
  const includeGlobalScopes =
    options.includeGlobalScopes !== undefined
      ? options.includeGlobalScopes
      : options.homeDir !== undefined || options.managedInstructionsPath !== undefined
  const largeFileAdvisoryChars = Math.max(
    1_000,
    Math.floor(options.largeFileAdvisoryChars ?? LARGE_INSTRUCTION_ADVISORY_CHARS)
  )
  const maxIncludeDepth = Math.max(
    0,
    Math.floor(options.maxIncludeDepth ?? MAX_INSTRUCTION_INCLUDE_DEPTH)
  )

  const seenRealPaths = new Set<string>()
  const found: Array<DiscoveredInstructionFile> = []

  const tryPush = (candidate: {
    readonly fullPath: string
    readonly displayRelativePath: string
    readonly scope: InstructionScope
    readonly allowedIncludeRoot: string
  }): void => {
    if (!fs.existsSync(candidate.fullPath)) return
    const realPath = safeRealpathSync(candidate.fullPath)
    if (seenRealPaths.has(realPath)) return
    const loaded = loadInstructionFile({
      fullPath: candidate.fullPath,
      displayRelativePath: candidate.displayRelativePath,
      scope: candidate.scope,
      allowedIncludeRoot: candidate.allowedIncludeRoot,
      workspaceRoot: repoRoot,
      activePaths: options.activePaths,
      largeFileAdvisoryChars,
      maxIncludeDepth
    })
    if (!loaded) return
    seenRealPaths.add(realPath)
    found.push(loaded)
  }

  if (includeGlobalScopes) {
    const managedPath =
      options.managedInstructionsPath ?? resolveDefaultManagedInstructionsPath(options.platform)
    tryPush({
      fullPath: managedPath,
      displayRelativePath: managedPath,
      scope: "managed",
      allowedIncludeRoot: path.dirname(managedPath)
    })

    const userPath = resolveUserGlobalInstructionsPath(options.homeDir)
    tryPush({
      fullPath: userPath,
      displayRelativePath: "~/.openagents/instructions.md",
      scope: "user",
      allowedIncludeRoot: path.dirname(userPath)
    })
  }

  const dirsToCheck: Array<string> = []
  let cursor = resolvedCwd
  while (true) {
    dirsToCheck.push(cursor)
    if (cursor === repoRoot) break
    const parent = path.dirname(cursor)
    if (parent === cursor || !parent.startsWith(repoRoot)) break
    cursor = parent
  }
  // Root-first order so closer subdirectory instructions override/supplement root rules
  dirsToCheck.reverse()

  const listScopedRuleFiles = (dir: string): ReadonlyArray<string> => {
    const out: Array<string> = []
    for (const relSub of RULE_SUBDIRS) {
      const rulesDir = path.join(dir, relSub)
      if (!fs.existsSync(rulesDir)) continue
      let dirStat: fs.Stats
      try {
        dirStat = fs.lstatSync(rulesDir)
      } catch {
        continue
      }
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue
      if (!isPathConfinedWithin(rulesDir, repoRoot)) continue
      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(rulesDir, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue
        const fullPath = path.join(rulesDir, entry.name)
        if (!isPathConfinedWithin(fullPath, repoRoot)) continue
        out.push(fullPath)
      }
    }
    return out
  }

  for (const dir of dirsToCheck) {
    for (const relName of INSTRUCTION_FILENAMES) {
      const fullPath = path.join(dir, relName)
      tryPush({
        fullPath,
        displayRelativePath: path.relative(resolvedCwd, fullPath) || relName,
        scope: "workspace",
        allowedIncludeRoot: repoRoot
      })
    }
    for (const fullPath of listScopedRuleFiles(dir)) {
      tryPush({
        fullPath,
        displayRelativePath: path.relative(resolvedCwd, fullPath) || path.basename(fullPath),
        scope: "workspace",
        allowedIncludeRoot: repoRoot
      })
    }
  }

  return found
}

export function formatWorkspaceInstructionsBlock(
  files: ReadonlyArray<DiscoveredInstructionFile>
): string {
  if (files.length === 0) return ""
  const blocks = files.map((file) => {
    const scopeAttr = file.scope !== "workspace" ? ` scope="${file.scope}"` : ""
    return `<workspace_instructions path="${file.relativePath}"${scopeAttr}>\n${file.content}\n</workspace_instructions>`
  })
  return blocks.join("\n\n")
}

export function formatNestedContextInjectionBlock(
  instructions: ReadonlyArray<DiscoveredInstructionFile>,
  gotchas: ReadonlyArray<DiscoveredGotchaFile>
): string {
  const parts: Array<string> = []
  for (const inst of instructions) {
    parts.push(
      `<nested_workspace_instructions path="${inst.relativePath}">\n${inst.content}\n</nested_workspace_instructions>`
    )
  }
  for (const g of gotchas) {
    parts.push(`<nested_gotchas path="${g.relativePath}">\n${g.content}\n</nested_gotchas>`)
  }
  return parts.join("\n\n")
}

/**
 * Watches workspace paths touched mid-session by `read`, `edit`, or `write`, walks up to
 * the repository root, and dynamically yields any newly encountered subdirectory
 * `AGENTS.md`/`CLAUDE.md`/`.openagents/instructions.md` (honoring YAML `paths:` rules)
 * and `gotchas.md` exactly once per session — keeping the static system prompt prefix
 * 100% cache-stable.
 */
export class NestedInstructionTracker {
  private readonly cwd: string
  private readonly repoRoot: string
  private readonly largeFileAdvisoryChars: number
  private readonly maxIncludeDepth: number
  private readonly disabled: boolean
  private readonly onlyStrictlyBelowCwd: boolean
  private readonly injectedInstructionRealPaths = new Set<string>()
  private readonly injectedGotchaRealPaths = new Set<string>()
  private readonly injectedInstructions: Array<DiscoveredInstructionFile> = []
  private readonly injectedGotchas: Array<DiscoveredGotchaFile> = []
  private readonly warnings: Array<string> = []

  constructor(options: NestedInstructionTrackerOptions) {
    this.cwd = path.resolve(options.cwd)
    this.repoRoot = findRepoRoot(this.cwd)
    this.largeFileAdvisoryChars = Math.max(
      1_000,
      Math.floor(options.largeFileAdvisoryChars ?? LARGE_INSTRUCTION_ADVISORY_CHARS)
    )
    this.maxIncludeDepth = Math.max(
      0,
      Math.floor(options.maxIncludeDepth ?? MAX_INSTRUCTION_INCLUDE_DEPTH)
    )
    this.disabled = options.disabled === true
    this.onlyStrictlyBelowCwd = options.onlyStrictlyBelowCwd === true
    for (const p of options.initialInstructionPaths ?? []) {
      if (p.trim().length > 0) {
        this.injectedInstructionRealPaths.add(safeRealpathSync(p))
      }
    }
    for (const p of options.initialGotchaPaths ?? []) {
      if (p.trim().length > 0) {
        this.injectedGotchaRealPaths.add(safeRealpathSync(p))
      }
    }
  }

  isDisabled(): boolean {
    return this.disabled
  }

  markGotchasInjected(filePaths: ReadonlyArray<string>): void {
    for (const p of filePaths) {
      if (p.trim().length > 0) {
        this.injectedGotchaRealPaths.add(safeRealpathSync(p))
      }
    }
  }

  getInjectedInstructionPaths(): ReadonlyArray<string> {
    return [...this.injectedInstructionRealPaths]
  }

  getInjectedGotchaPaths(): ReadonlyArray<string> {
    return [...this.injectedGotchaRealPaths]
  }

  getDiscoveredNestedInstructions(): ReadonlyArray<DiscoveredInstructionFile> {
    return [...this.injectedInstructions]
  }

  getDiscoveredNestedGotchas(): ReadonlyArray<DiscoveredGotchaFile> {
    return [...this.injectedGotchas]
  }

  getWarnings(): ReadonlyArray<string> {
    return [...this.warnings]
  }

  recordTouchedPath(filePath: string, toolCwd?: string): NestedContextInjection {
    if (this.disabled) {
      return { instructions: [], gotchas: [], formattedBlock: "" }
    }
    const trimmed = filePath.trim()
    if (trimmed.length === 0) {
      return { instructions: [], gotchas: [], formattedBlock: "" }
    }

    const baseDir = toolCwd ? path.resolve(toolCwd) : this.cwd
    const absTarget = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(baseDir, trimmed)

    if (!isPathConfinedWithin(absTarget, this.repoRoot)) {
      return { instructions: [], gotchas: [], formattedBlock: "" }
    }

    const realTarget = safeRealpathSync(absTarget)

    let startDir = path.dirname(absTarget)
    try {
      if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
        startDir = absTarget
      }
    } catch {
      // Keep parent directory
    }

    const realRepoRoot = safeRealpathSync(this.repoRoot)
    const dirsToWalk: Array<string> = []
    let cursor = path.resolve(startDir)
    while (true) {
      if (!isPathConfinedWithin(cursor, this.repoRoot)) break
      dirsToWalk.push(cursor)
      if (safeRealpathSync(cursor) === realRepoRoot || cursor === this.repoRoot) break
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
    // Root-first order so ancestor rules appear before nested overrides
    dirsToWalk.reverse()

    const eligibleDirs = this.onlyStrictlyBelowCwd
      ? dirsToWalk.filter((dir) => isStrictlyBelowDir(dir, this.cwd))
      : dirsToWalk

    const newInstructions: Array<DiscoveredInstructionFile> = []
    const newGotchas: Array<DiscoveredGotchaFile> = []

    for (const dir of eligibleDirs) {
      for (const relName of INSTRUCTION_FILENAMES) {
        const fullPath = path.join(dir, relName)
        if (!fs.existsSync(fullPath)) continue
        const realPath = safeRealpathSync(fullPath)
        if (this.injectedInstructionRealPaths.has(realPath)) continue
        if (realPath === realTarget) {
          this.injectedInstructionRealPaths.add(realPath)
          continue
        }

        const loaded = loadInstructionFile({
          fullPath,
          displayRelativePath: path.relative(this.cwd, fullPath) || relName,
          scope: "nested",
          allowedIncludeRoot: this.repoRoot,
          workspaceRoot: this.repoRoot,
          activePaths: [absTarget],
          largeFileAdvisoryChars: this.largeFileAdvisoryChars,
          maxIncludeDepth: this.maxIncludeDepth
        })
        if (!loaded) continue

        this.injectedInstructionRealPaths.add(realPath)
        this.injectedInstructions.push(loaded)
        if (loaded.advisoryWarning) {
          this.warnings.push(loaded.advisoryWarning)
        }
        newInstructions.push(loaded)
      }

      for (const relSub of RULE_SUBDIRS) {
        const rulesDir = path.join(dir, relSub)
        if (!fs.existsSync(rulesDir)) continue
        let dirStat: fs.Stats
        try {
          dirStat = fs.lstatSync(rulesDir)
        } catch {
          continue
        }
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue
        if (!isPathConfinedWithin(rulesDir, this.repoRoot)) continue
        let entries: Array<fs.Dirent>
        try {
          entries = fs.readdirSync(rulesDir, { withFileTypes: true })
        } catch {
          continue
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith(".md")) continue
          const fullPath = path.join(rulesDir, entry.name)
          if (!isPathConfinedWithin(fullPath, this.repoRoot)) continue
          const realPath = safeRealpathSync(fullPath)
          if (this.injectedInstructionRealPaths.has(realPath)) continue
          if (realPath === realTarget) {
            this.injectedInstructionRealPaths.add(realPath)
            continue
          }

          const loaded = loadInstructionFile({
            fullPath,
            displayRelativePath: path.relative(this.cwd, fullPath) || entry.name,
            scope: "nested",
            allowedIncludeRoot: this.repoRoot,
            workspaceRoot: this.repoRoot,
            activePaths: [absTarget],
            largeFileAdvisoryChars: this.largeFileAdvisoryChars,
            maxIncludeDepth: this.maxIncludeDepth
          })
          if (!loaded) continue

          this.injectedInstructionRealPaths.add(realPath)
          this.injectedInstructions.push(loaded)
          if (loaded.advisoryWarning) {
            this.warnings.push(loaded.advisoryWarning)
          }
          newInstructions.push(loaded)
        }
      }

      for (const gotchaName of NESTED_GOTCHA_FILENAMES) {
        const fullPath = path.join(dir, gotchaName)
        if (!fs.existsSync(fullPath)) continue
        const realPath = safeRealpathSync(fullPath)
        if (this.injectedGotchaRealPaths.has(realPath)) continue
        if (realPath === realTarget) {
          this.injectedGotchaRealPaths.add(realPath)
          continue
        }

        try {
          const stat = fs.statSync(fullPath)
          if (!stat.isFile()) continue
          const raw = fs.readFileSync(fullPath, "utf8").trim()
          if (raw.length === 0) continue

          const gotcha: DiscoveredGotchaFile = {
            filePath: fullPath,
            relativePath: path.relative(this.cwd, fullPath) || gotchaName,
            directory: path.relative(this.cwd, dir) || ".",
            content: raw
          }
          this.injectedGotchaRealPaths.add(realPath)
          this.injectedGotchas.push(gotcha)
          newGotchas.push(gotcha)
        } catch {
          // Ignore unreadable gotcha files
        }
      }
    }

    return {
      instructions: newInstructions,
      gotchas: newGotchas,
      formattedBlock: formatNestedContextInjectionBlock(newInstructions, newGotchas)
    }
  }
}

/**
 * Expands `@relative/file.ts` mentions in a user prompt into inline `<attached_file>` context
 * blocks while validating strict workspace confinement. Ignores email addresses (`user@host`).
 */
export function expandPromptFileMentions(prompt: string, cwd: string): ExpandedFileMentions {
  const mentionRegex = /(?:^|[\s([{"'])@([A-Za-z0-9._/\-~]+)/g
  const candidates: Array<string> = []
  const seen = new Set<string>()

  let match = mentionRegex.exec(prompt)
  while (match !== null) {
    const rawRel = (match[1] ?? "").replace(/[.,;:!?)\]}"']+$/, "")
    if (rawRel.length > 0 && !seen.has(rawRel)) {
      seen.add(rawRel)
      candidates.push(rawRel)
    }
    match = mentionRegex.exec(prompt)
  }

  if (candidates.length === 0) {
    return { promptForModel: prompt, attachedPaths: [] }
  }

  const attachedPaths: Array<string> = []
  const blocks: Array<string> = []
  let rootReal = path.resolve(cwd)
  try {
    rootReal = fs.realpathSync(rootReal)
  } catch {
    // Keep resolved path
  }

  for (const rel of candidates) {
    if (attachedPaths.length >= MAX_MENTION_FILES) break
    try {
      const resolved = resolveWorkspacePath(cwd, rel)
      if (!resolved) continue
      const stat = fs.statSync(resolved)
      if (!stat.isFile()) continue
      const buf = fs.readFileSync(resolved)
      const slice = buf.subarray(0, MAX_MENTION_FILE_BYTES)
      // Skip likely binary files containing NUL bytes
      if (slice.includes(0)) continue
      const text = slice.toString("utf8")
      const truncatedNote =
        buf.byteLength > MAX_MENTION_FILE_BYTES
          ? `\n…[truncated ${buf.byteLength - MAX_MENTION_FILE_BYTES} bytes]`
          : ""
      const displayRel = path.relative(rootReal, resolved) || rel
      attachedPaths.push(displayRel)
      blocks.push(`<attached_file path="${displayRel}">\n${text}${truncatedNote}\n</attached_file>`)
    } catch {
      // Non-existent mention token (e.g. `@scope/pkg` or handle) — leave prompt untouched
    }
  }

  if (blocks.length === 0) {
    return { promptForModel: prompt, attachedPaths: [] }
  }

  return {
    promptForModel: `${prompt}\n\n${blocks.join("\n\n")}`,
    attachedPaths
  }
}
