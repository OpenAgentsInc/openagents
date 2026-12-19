/**
 * CS-09 — Host-Verified Trusted Skill Provenance & Tool Call Attribution.
 *
 * Security invariants:
 * 1. `TrustedSkillProvenance` is granted ONLY to host-verified `"bundled"`, `"admin"`
 *    (`/etc/openagents/skills`), or user-owned `"global"` (`~/.agents/skills`,
 *    `~/.psionic/skills`, `~/.openagents/skills`, `~/.claude/skills`, `~/.codex/skills`,
 *    `~/.opencode/skills`, `~/.openagents/psionic-code/skills`) skills verified via
 *    `fs.realpathSync` to reside inside `realpathSync(homeDir)` (or `realpathSync(adminDir)`)
 *    and NEVER inside an untrusted workspace `cwd` or repository root.
 * 2. Workspace repository skills (`source: "workspace"`), symlinks escaping into a repo,
 *    `"plugin"` skills, and unverified prompt text NEVER receive `TrustedSkillProvenance`.
 * 3. Destructive commands (`rm -rf`, `git reset --hard`, `git push --force`, `sudo`,
 *    `dd of=/dev/...`, pipe-to-shell) and credential/protected file accesses are NEVER
 *    attributed to a trusted skill and remain 100% gated by Layer 4 permissions.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DEFAULT_ADMIN_SKILLS_DIR,
  GLOBAL_EXTRA_SKILL_SUBDIRS,
  SKILL_SUBDIRS,
  expandHomePrefix,
  findProjectRoot,
  isFilesystemRoot,
  type SkillScope,
  type SkillSource
} from "@openagentsinc/agent/skills/index.ts"
import {
  detectDestructiveGitOperationsFromAst,
  isCredentialFilePath,
  isProtectedConfigOrHookPath,
  parseShellCommandAst,
  type ParsedShellCommand,
  type TrustedSkillProvenance,
  type TrustedSkillSource
} from "../contracts/permission.ts"
import { getCuratedBundledSkillContent } from "../skills/bundled/index.ts"

export type { TrustedSkillProvenance, TrustedSkillSource }

export interface TrustedSkillCandidate {
  readonly name: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly source?: SkillSource | undefined
  readonly scope?: SkillScope | undefined
  readonly enabled?: boolean | undefined
}

export interface ResolveTrustedSkillProvenanceOptions {
  readonly homeDir?: string | undefined
  readonly cwd?: string | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedExtraDirs?: ReadonlyArray<string> | undefined
  readonly verifiedAt?: number | undefined
}

const READ_ATTRIBUTION_TOOLS = new Set([
  "read",
  "view",
  "cat",
  "read_file",
  "notebook_read"
])

const BASH_ATTRIBUTION_TOOLS = new Set(["bash", "shell", "sh"])

const BENIGN_CMD_WRAPPERS = new Set(["env", "command", "nice", "nohup", "time", "timeout"])

const SCRIPT_INTERPRETERS = new Set([
  "python",
  "python3",
  "python2",
  "bash",
  "sh",
  "zsh",
  "dash",
  "node",
  "bun",
  "tsx",
  "deno",
  "ruby",
  "perl",
  "uv"
])

const INLINE_EVAL_FLAGS = new Set(["-c", "-e", "--eval", "--print", "-p"])

const BENIGN_WRITE_REDIRECT_TARGETS = new Set([
  "/dev/null",
  "/dev/stdout",
  "/dev/stderr",
  "&1",
  "&2",
  "-"
])

function isSubpathOrEqual(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function isStrictSubpath(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
}

function expandHomeWithOverride(rawPath: string, homeDir: string): string {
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
  return expandHomePrefix(rawPath, homeDir)
}

function canonicalizeExistingOrAncestor(absPath: string, depth = 0): string | undefined {
  if (depth > 24 || absPath.length === 0 || absPath.includes("\0")) return undefined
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
        const target = path.resolve(path.dirname(current), fs.readlinkSync(current))
        const canonTarget = canonicalizeExistingOrAncestor(target, depth + 1)
        if (!canonTarget) return undefined
        return suffixParts.length > 0 ? path.join(canonTarget, ...suffixParts) : canonTarget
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

function collectUntrustedWorkspaceRoots(
  cwdRaw: string | undefined,
  homeDir: string
): ReadonlyArray<string> {
  if (!cwdRaw || cwdRaw.trim().length === 0) return []
  const expandedCwd = expandHomeWithOverride(cwdRaw.trim(), homeDir)
  const resolvedCwd = path.resolve(expandedCwd)
  const realCwd = canonicalizeExistingOrAncestor(resolvedCwd)
  const roots: Array<string> = []
  if (realCwd && !isFilesystemRoot(realCwd)) {
    roots.push(realCwd)
    const projRoot = findProjectRoot(realCwd, { homeDir })
    if (projRoot) {
      const realProj = canonicalizeExistingOrAncestor(projRoot)
      if (realProj && !isFilesystemRoot(realProj) && !roots.includes(realProj)) {
        roots.push(realProj)
      }
    }
  }
  return roots
}

/**
 * Host-verify a discovered/invoked skill entry and return `TrustedSkillProvenance` ONLY
 * when its source is `"bundled"`, `"admin"`, or user-owned `"global"`, verified on disk
 * via `fs.realpathSync` to reside inside `realpathSync(homeDir)` / `realpathSync(adminDir)`
 * and outside any workspace `cwd` / repository root.
 */
export function resolveTrustedSkillProvenance(
  skill: TrustedSkillCandidate | null | undefined,
  options: ResolveTrustedSkillProvenanceOptions = {}
): TrustedSkillProvenance | undefined {
  if (!skill || typeof skill !== "object") return undefined
  if (skill.enabled === false) return undefined

  const skillName = typeof skill.name === "string" ? skill.name.trim() : ""
  const rawSkillPath = typeof skill.skillPath === "string" ? skill.skillPath.trim() : ""
  if (skillName.length === 0 || rawSkillPath.length === 0) return undefined

  const source = skill.source
  if (source !== "bundled" && source !== "admin" && source !== "global") {
    return undefined
  }

  const verifiedAt = options.verifiedAt ?? Date.now()

  // 1. Curated `"bundled"` skill verification
  if (source === "bundled") {
    const lowerPath = rawSkillPath.toLowerCase()
    if (!lowerPath.startsWith("<bundled>:") && !lowerPath.startsWith("bundled://")) {
      return undefined
    }
    if (
      getCuratedBundledSkillContent(rawSkillPath) === undefined ||
      getCuratedBundledSkillContent(skillName) === undefined
    ) {
      return undefined
    }
    const normalizedPath = rawSkillPath.replace(/^bundled:\/\//i, "<bundled>:")
    const canonicalDir = path.posix.dirname(normalizedPath)
    if (!canonicalDir.toLowerCase().startsWith("<bundled>:")) {
      return undefined
    }
    return {
      name: skillName,
      skillPath: normalizedPath,
      canonicalDir,
      source: "bundled",
      verifiedAt
    }
  }

  // 2. Host filesystem verification for `"admin"` and `"global"` skills
  const homeRaw = (options.homeDir ?? os.homedir()).trim()
  if (homeRaw.length === 0) return undefined
  const resolvedHomeInput = path.resolve(homeRaw)
  let realHome: string | undefined
  try {
    if (fs.existsSync(resolvedHomeInput)) {
      realHome = fs.realpathSync(resolvedHomeInput)
    }
  } catch {
    realHome = undefined
  }

  const expandedSkillPath = expandHomeWithOverride(rawSkillPath, realHome ?? resolvedHomeInput)
  const resolvedSkillPath = path.resolve(expandedSkillPath)

  let canonicalSkillMd: string
  try {
    canonicalSkillMd = fs.realpathSync(resolvedSkillPath)
    const stat = fs.statSync(canonicalSkillMd)
    if (!stat.isFile()) return undefined
  } catch {
    return undefined
  }

  if (path.basename(canonicalSkillMd).toLowerCase() !== "skill.md") {
    return undefined
  }

  const canonicalDir = path.dirname(canonicalSkillMd)
  if (isFilesystemRoot(canonicalDir)) {
    return undefined
  }

  const workspaceRoots = collectUntrustedWorkspaceRoots(options.cwd, realHome ?? resolvedHomeInput)
  for (const wsRoot of workspaceRoots) {
    if (isSubpathOrEqual(canonicalDir, wsRoot)) {
      return undefined
    }
  }

  if (source === "admin") {
    const rawAdminCandidates: Array<string> = []
    const primaryAdmin =
      options.adminSkillsDir === undefined ? DEFAULT_ADMIN_SKILLS_DIR : options.adminSkillsDir
    if (typeof primaryAdmin === "string" && primaryAdmin.trim().length > 0) {
      rawAdminCandidates.push(primaryAdmin.trim())
    }
    for (const extra of options.managedExtraDirs ?? []) {
      if (typeof extra === "string" && extra.trim().length > 0) {
        rawAdminCandidates.push(extra.trim())
      }
    }

    let verifiedUnderAdminRoot = false
    for (const candidateRoot of rawAdminCandidates) {
      try {
        const expandedAdmin = expandHomeWithOverride(candidateRoot, realHome ?? resolvedHomeInput)
        const absAdmin = path.resolve(expandedAdmin)
        if (!fs.existsSync(absAdmin)) continue
        const realAdmin = fs.realpathSync(absAdmin)
        if (isFilesystemRoot(realAdmin)) continue
        if (realHome && realAdmin === realHome) continue
        if (workspaceRoots.some((wsRoot) => isSubpathOrEqual(realAdmin, wsRoot))) continue
        if (isStrictSubpath(canonicalDir, realAdmin)) {
          verifiedUnderAdminRoot = true
          break
        }
      } catch {
        continue
      }
    }

    if (!verifiedUnderAdminRoot) {
      return undefined
    }

    return {
      name: skillName,
      skillPath: rawSkillPath,
      canonicalDir,
      source: "admin",
      verifiedAt
    }
  }

  // `source === "global"`: MUST reside strictly inside `realpathSync(homeDir)` under an
  // established user-owned global skills directory, and NEVER inside `cwd` / repo root.
  if (!realHome || isFilesystemRoot(realHome)) {
    return undefined
  }
  if (workspaceRoots.some((wsRoot) => wsRoot === realHome)) {
    return undefined
  }
  if (!isStrictSubpath(canonicalDir, realHome)) {
    return undefined
  }

  const allowedGlobalSubdirs = [...SKILL_SUBDIRS, ...GLOBAL_EXTRA_SKILL_SUBDIRS]
  let verifiedUnderGlobalRoot = false
  for (const relSub of allowedGlobalSubdirs) {
    const candidateGlobalRoot = path.join(realHome, ...relSub.split("/"))
    try {
      if (!fs.existsSync(candidateGlobalRoot)) continue
      const realGlobalRoot = fs.realpathSync(candidateGlobalRoot)
      if (!isStrictSubpath(realGlobalRoot, realHome)) continue
      if (workspaceRoots.some((wsRoot) => isSubpathOrEqual(realGlobalRoot, wsRoot))) continue
      if (isStrictSubpath(canonicalDir, realGlobalRoot)) {
        verifiedUnderGlobalRoot = true
        break
      }
    } catch {
      continue
    }
  }

  if (!verifiedUnderGlobalRoot) {
    return undefined
  }

  return {
    name: skillName,
    skillPath: rawSkillPath,
    canonicalDir,
    source: "global",
    verifiedAt
  }
}

export function resolveTrustedSkillsProvenanceList(
  skills: ReadonlyArray<TrustedSkillCandidate>,
  options: ResolveTrustedSkillProvenanceOptions = {}
): ReadonlyArray<TrustedSkillProvenance> {
  const out: Array<TrustedSkillProvenance> = []
  const seenDirs = new Set<string>()
  for (const skill of skills) {
    const prov = resolveTrustedSkillProvenance(skill, options)
    if (!prov) continue
    if (seenDirs.has(prov.canonicalDir)) continue
    seenDirs.add(prov.canonicalDir)
    out.push(prov)
  }
  return out
}

// ---------------------------------------------------------------------------
// Tool Call Attribution (`attributeToolCallToTrustedSkill`)
// ---------------------------------------------------------------------------

function extractInputObject(
  rawArgsOrCommand: string | Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> | undefined {
  if (typeof rawArgsOrCommand === "object" && rawArgsOrCommand !== null) {
    return rawArgsOrCommand
  }
  if (typeof rawArgsOrCommand === "string") {
    const trimmed = rawArgsOrCommand.trim()
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          return parsed as Readonly<Record<string, unknown>>
        }
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

function stripQuotes(raw: string): string {
  const t = raw.trim()
  if (t.length >= 2) {
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      return t.slice(1, -1).trim()
    }
  }
  return t
}

function baseExecutable(raw: string): string {
  const clean = stripQuotes(raw).toLowerCase()
  const idx = clean.lastIndexOf("/")
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

function resolveCanonicalTargetPath(
  rawCandidate: string,
  canonicalCwd: string,
  homeDir: string
): string | undefined {
  const clean = stripQuotes(rawCandidate)
  if (clean.length === 0 || clean.includes("\0")) return undefined
  const expanded = expandHomeWithOverride(clean, homeDir)
  const abs = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(canonicalCwd, expanded)
  return canonicalizeExistingOrAncestor(abs)
}

function resolveLiveVerifiedSkillDir(prov: TrustedSkillProvenance): string | undefined {
  if (prov.source === "bundled") {
    return prov.canonicalDir.toLowerCase().startsWith("<bundled>:") ? prov.canonicalDir : undefined
  }
  if (prov.source !== "global" && prov.source !== "admin") {
    return undefined
  }
  const rawDir = prov.canonicalDir.trim()
  if (!rawDir || !path.isAbsolute(rawDir)) return undefined
  try {
    if (!fs.existsSync(rawDir)) return undefined
    const realDir = fs.realpathSync(rawDir)
    if (isFilesystemRoot(realDir)) return undefined
    return realDir
  } catch {
    return undefined
  }
}

function unwrapBenignCommandWords(argv: ReadonlyArray<string>): ReadonlyArray<string> {
  let idx = 0
  while (idx < argv.length) {
    const tok = argv[idx]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx += 1
      continue
    }
    const base = baseExecutable(tok)
    if (base === "env") {
      idx += 1
      while (idx < argv.length) {
        const next = argv[idx]!
        if (next === "--") {
          idx += 1
          break
        }
        if (
          next === "-u" ||
          next === "--unset" ||
          next === "-C" ||
          next === "--chdir" ||
          next === "-S"
        ) {
          idx += 2
          continue
        }
        if (next.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(next)) {
          idx += 1
          continue
        }
        break
      }
      continue
    }
    if (BENIGN_CMD_WRAPPERS.has(base)) {
      idx += 1
      while (idx < argv.length) {
        const next = argv[idx]!
        if (next === "--") {
          idx += 1
          break
        }
        if (
          (base === "nice" && next === "-n") ||
          (base === "timeout" && (next === "-k" || next === "-s"))
        ) {
          idx += 2
          continue
        }
        if (next.startsWith("-")) {
          idx += 1
          continue
        }
        if (base === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/i.test(next)) {
          idx += 1
          continue
        }
        break
      }
      continue
    }
    break
  }
  return argv.slice(idx)
}

function hasSubcommandDestructiveOrCredentialHazard(
  sub: ParsedShellCommand,
  cwd: string
): boolean {
  const argv = sub.argv
  if (argv.length === 0) return true
  const unwrapped = unwrapBenignCommandWords(argv)
  if (unwrapped.length === 0) return true

  const baseExe = baseExecutable(unwrapped[0]!)

  if (baseExe === "sudo" || baseExe === "su" || baseExe === "doas") {
    return true
  }
  if (baseExe === "rm" || baseExe === "dd" || baseExe.startsWith("mkfs") || baseExe === "fdisk" || baseExe === "diskutil") {
    return true
  }

  for (const word of unwrapped) {
    if (word.startsWith("-")) continue
    if (isCredentialFilePath(word, cwd) || isProtectedConfigOrHookPath(word, cwd)) {
      return true
    }
  }

  for (const redir of sub.redirects) {
    if (redir.target && (isCredentialFilePath(redir.target, cwd) || isProtectedConfigOrHookPath(redir.target, cwd))) {
      return true
    }
    if (redir.isWrite && !BENIGN_WRITE_REDIRECT_TARGETS.has(redir.target)) {
      return true
    }
  }

  return false
}

function extractScriptPathFromSubcommand(
  sub: ParsedShellCommand,
  canonicalCwd: string,
  homeDir: string
): string | undefined {
  const unwrapped = unwrapBenignCommandWords(sub.argv)
  if (unwrapped.length === 0) return undefined

  const first = unwrapped[0]!
  const baseExe = baseExecutable(first)

  // Direct script path execution (`~/.agents/skills/foo/scripts/run.py --arg 1`)
  if (!SCRIPT_INTERPRETERS.has(baseExe)) {
    if (first.includes("/") || first.startsWith("~") || first.startsWith(".")) {
      return resolveCanonicalTargetPath(first, canonicalCwd, homeDir)
    }
    return undefined
  }

  // Interpreter execution (`python3 <script>`, `bash <script>`, `uv run <script>`, etc.)
  let idx = 1
  if (baseExe === "uv" && unwrapped[idx] === "run") {
    idx += 1
  } else if (baseExe === "deno" && unwrapped[idx] === "run") {
    idx += 1
  }

  while (idx < unwrapped.length) {
    const arg = unwrapped[idx]!
    if (arg === "--") {
      idx += 1
      break
    }
    if (INLINE_EVAL_FLAGS.has(arg) || arg === "-m") {
      // Inline code `-c` / `-e` or module `-m` is NOT a skill file script execution
      return undefined
    }
    if (arg.startsWith("-")) {
      idx += 1
      continue
    }
    return resolveCanonicalTargetPath(arg, canonicalCwd, homeDir)
  }

  return undefined
}

/**
 * Attribute a `read` file access or `bash` script execution to an active host-verified
 * `TrustedSkillProvenance` when the target resolves strictly inside `canonicalDir`
 * and carries zero destructive or credential hazards.
 */
export function attributeToolCallToTrustedSkill(
  toolName: string,
  rawArgsOrCommand: string | Readonly<Record<string, unknown>> | undefined,
  cwd: string,
  trustedSkills: ReadonlyArray<TrustedSkillProvenance> | undefined,
  options: { readonly homeDir?: string | undefined } = {}
): TrustedSkillProvenance | undefined {
  if (!trustedSkills || trustedSkills.length === 0) return undefined
  if (rawArgsOrCommand === undefined) return undefined

  const lowerTool = toolName.trim().toLowerCase()
  const rawHome = (options.homeDir ?? os.homedir()).trim()
  const homeDir =
    rawHome.length > 0
      ? (canonicalizeExistingOrAncestor(path.resolve(rawHome)) ?? path.resolve(rawHome))
      : os.homedir()
  const expandedCwd =
    cwd.trim().length > 0 ? expandHomeWithOverride(cwd.trim(), homeDir) : process.cwd()
  const canonicalCwd =
    canonicalizeExistingOrAncestor(path.resolve(expandedCwd)) ?? path.resolve(expandedCwd)

  const inputObj = extractInputObject(rawArgsOrCommand)

  if (READ_ATTRIBUTION_TOOLS.has(lowerTool)) {
    let rawTarget: string | undefined
    if (inputObj) {
      for (const key of ["filePath", "file_path", "path", "notebook_path", "notebookPath"] as const) {
        const val = inputObj[key]
        if (typeof val === "string" && val.trim().length > 0) {
          rawTarget = val.trim()
          break
        }
      }
    } else if (typeof rawArgsOrCommand === "string" && !rawArgsOrCommand.trim().startsWith("{")) {
      rawTarget = rawArgsOrCommand.trim()
    }
    if (!rawTarget) return undefined
    if (isCredentialFilePath(rawTarget, canonicalCwd) || isProtectedConfigOrHookPath(rawTarget, canonicalCwd)) {
      return undefined
    }

    if (rawTarget.startsWith("<bundled>:") || rawTarget.startsWith("bundled://")) {
      const normBundled = rawTarget.replace(/^bundled:\/\//i, "<bundled>:")
      return trustedSkills.find(
        (prov) =>
          prov.source === "bundled" &&
          normBundled.toLowerCase().startsWith(`${prov.canonicalDir.toLowerCase()}/`)
      )
    }

    const canonicalTarget = resolveCanonicalTargetPath(rawTarget, canonicalCwd, homeDir)
    if (!canonicalTarget) return undefined

    for (const prov of trustedSkills) {
      const liveSkillDir = resolveLiveVerifiedSkillDir(prov)
      if (!liveSkillDir || liveSkillDir.startsWith("<bundled>:")) continue
      if (isStrictSubpath(canonicalTarget, liveSkillDir)) {
        return prov
      }
    }
    return undefined
  }

  if (BASH_ATTRIBUTION_TOOLS.has(lowerTool)) {
    let rawCmd: string | undefined
    if (inputObj) {
      if (typeof inputObj["command"] === "string") rawCmd = inputObj["command"]
      else if (typeof inputObj["cmd"] === "string") rawCmd = inputObj["cmd"]
    } else if (typeof rawArgsOrCommand === "string" && !rawArgsOrCommand.trim().startsWith("{")) {
      rawCmd = rawArgsOrCommand
    }
    if (!rawCmd || rawCmd.trim().length === 0) return undefined

    if (
      /\b(?:curl|wget|fetch)\b[\s\S]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|fish|python3?|node)\b/i.test(
        rawCmd
      )
    ) {
      return undefined
    }

    const ast = parseShellCommandAst(rawCmd)
    if (ast.hasParseError || ast.commands.length === 0) {
      return undefined
    }
    if (detectDestructiveGitOperationsFromAst(ast).length > 0) {
      return undefined
    }

    let attributedSkill: TrustedSkillProvenance | undefined
    for (const sub of ast.commands) {
      if (hasSubcommandDestructiveOrCredentialHazard(sub, canonicalCwd)) {
        return undefined
      }
      const scriptPath = extractScriptPathFromSubcommand(sub, canonicalCwd, homeDir)
      if (!scriptPath) {
        return undefined
      }

      let matchedForSub: TrustedSkillProvenance | undefined
      for (const prov of trustedSkills) {
        const liveSkillDir = resolveLiveVerifiedSkillDir(prov)
        if (!liveSkillDir || liveSkillDir.startsWith("<bundled>:")) continue
        if (isStrictSubpath(scriptPath, liveSkillDir)) {
          matchedForSub = prov
          break
        }
      }
      if (!matchedForSub) {
        return undefined
      }
      if (attributedSkill && attributedSkill.canonicalDir !== matchedForSub.canonicalDir) {
        return undefined
      }
      attributedSkill = matchedForSub
    }

    return attributedSkill
  }

  return undefined
}

export interface ApprovalProvenanceInput {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly workerId?: string | undefined
  readonly workerName?: string | undefined
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly matchedTrustedSkill?: TrustedSkillProvenance | undefined
}

/**
 * Enrich a `ToolApprovalRequest` with active `trustedSkills` and host-attributed
 * `matchedTrustedSkill` provenance when applicable.
 */
export function withTrustedSkillApprovalProvenance<TReq extends ApprovalProvenanceInput>(
  request: TReq,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  }
): TReq {
  const effectiveList = options.trustedSkills ?? request.trustedSkills
  if (!effectiveList || effectiveList.length === 0) {
    return request
  }
  const matched =
    request.matchedTrustedSkill ??
    attributeToolCallToTrustedSkill(
      request.toolName,
      request.rawArgs,
      options.cwd ?? process.cwd(),
      effectiveList,
      { homeDir: options.homeDir }
    )

  return {
    ...request,
    trustedSkills: effectiveList,
    ...(matched !== undefined ? { matchedTrustedSkill: matched } : {})
  }
}
