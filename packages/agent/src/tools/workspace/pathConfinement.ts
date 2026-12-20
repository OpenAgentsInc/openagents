import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export type AllowedRootsOption = ReadonlyArray<string> | (() => ReadonlyArray<string>)

export function isWorkspaceConfined(ctx: {
  readonly confineWorkspace?: boolean | undefined
}): boolean {
  if (typeof ctx.confineWorkspace === "boolean") {
    return ctx.confineWorkspace
  }
  return process.env["OA_AGENT_CONFINE_CWD"] === "1"
}

export function resolveAllowedRootsList(option?: AllowedRootsOption): ReadonlyArray<string> {
  if (!option) return []
  const raw = typeof option === "function" ? option() : option
  return raw.map((r) => r.trim()).filter((r) => r.length > 0)
}

export const MAX_SYMLINK_EXPANSIONS = 32

export const PROTECTED_WORKSPACE_ROOTS = [
  ".git/hooks",
  ".git/config",
  ".agents",
  ".openagents",
  ".claude",
  ".cursor",
  ".psionic"
] as const

const PROTECTED_STANDALONE_BASENAMES: ReadonlySet<string> = new Set([
  ".gitconfig",
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".profile",
  ".mcp.json"
])

export interface StepByStepResolution {
  readonly canonicalPath: string
  readonly visitedPaths: ReadonlyArray<string>
  readonly traversedSymlink: boolean
}

export interface ProtectedPathStepCheckOptions {
  /** When true, allows `.openagents/plans/...` while still protecting all other `.openagents/*` paths. */
  readonly allowOpenAgentsPlans?: boolean | undefined
}

export interface ProtectedPathStepCheckResult {
  readonly protected: boolean
  readonly matchedRoot?: string | undefined
  readonly matchedPath?: string | undefined
  readonly viaDotDot?: boolean | undefined
}

export function expandHomePrefix(rawPath: string): string {
  const home = os.homedir()
  if (rawPath === "~" || rawPath === "~/" || rawPath === "~\\") return home
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) return path.join(home, rawPath.slice(2))
  if (rawPath === "$HOME" || rawPath === "${HOME}") return home
  if (rawPath.startsWith("$HOME/") || rawPath.startsWith("$HOME\\")) {
    return path.join(home, rawPath.slice(6))
  }
  if (rawPath.startsWith("${HOME}/") || rawPath.startsWith("${HOME}\\")) {
    return path.join(home, rawPath.slice(8))
  }
  return rawPath
}

export function isPathInsideCanonicalRoot(candidate: string, canonicalRoot: string): boolean {
  const rel = path.relative(canonicalRoot, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

function splitRawSegments(rawSubpath: string): Array<string> {
  return rawSubpath.split(/[\\/]+/).filter((seg) => seg.length > 0)
}

function safeLstatOrThrowLoop(
  candidatePath: string,
  requestedLabel: string
): { readonly stat?: fs.Stats | undefined; readonly permissionBlocked?: boolean | undefined } {
  try {
    return { stat: fs.lstatSync(candidatePath) }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ELOOP") {
      throw new Error(`Symlink loop while resolving workspace path: ${requestedLabel}`)
    }
    if (code === "EACCES" || code === "EPERM") {
      return { permissionBlocked: true }
    }
    return {}
  }
}

function safeRealpathExisting(absPath: string, requestedLabel: string): string {
  try {
    return fs.realpathSync(absPath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ELOOP") {
      throw new Error(`Symlink loop while resolving workspace path: ${requestedLabel}`)
    }
    return absPath
  }
}

interface RootMappingPair {
  readonly rawAbs: string
  readonly canonAbs: string
}

/**
 * gVisor / macOS-safe step-by-step POSIX path canonicalizer.
 *
 * Unlike `path.resolve()` followed by `fs.existsSync()`, this walker:
 * 1. Resolves every intermediate and leaf symlink (`lstatSync` + `readlinkSync`) BEFORE
 *    applying subsequent `..` segments — defeating non-confluent `symlink/../...` escapes.
 * 2. Detects dangling symlinks (`existsSync === false` while `lstatSync().isSymbolicLink() === true`)
 *    at both intermediate directories and leaf targets.
 * 3. Rejects `ELOOP` symlink cycles deterministically within `MAX_SYMLINK_EXPANSIONS`.
 * 4. Avoids walking synthetic/unreadable host root prefixes (`/`, `/Users`, `/var`) on
 *    gVisor and macOS TCC when a known canonical root prefix already matches.
 */
function walkPathStepByStep(options: {
  readonly startCanonicalBase: string
  readonly rawTarget: string
  readonly requestedLabel: string
  readonly knownRootMappings: ReadonlyArray<RootMappingPair>
  readonly enforceConfinedRoots?: ReadonlyArray<string> | undefined
  readonly initialSymlinkCount?: number | undefined
}): StepByStepResolution {
  const { startCanonicalBase, rawTarget, requestedLabel, knownRootMappings, enforceConfinedRoots } =
    options
  if (rawTarget.includes("\0")) {
    throw new Error(`Invalid NUL byte in workspace path: ${requestedLabel}`)
  }

  const expanded = expandHomePrefix(rawTarget.trim())
  if (expanded.length === 0 || expanded === ".") {
    return {
      canonicalPath: startCanonicalBase,
      visitedPaths: [startCanonicalBase],
      traversedSymlink: false
    }
  }

  let current: string
  let queue: Array<string>

  if (path.isAbsolute(expanded)) {
    let matchedPrefix: { readonly canonAbs: string; readonly rest: string } | undefined
    for (const pair of knownRootMappings) {
      for (const prefixCandidate of [pair.canonAbs, pair.rawAbs]) {
        if (prefixCandidate.length <= 1) continue
        if (expanded === prefixCandidate) {
          matchedPrefix = { canonAbs: pair.canonAbs, rest: "" }
          break
        }
        const withSep = prefixCandidate.endsWith(path.sep)
          ? prefixCandidate
          : `${prefixCandidate}${path.sep}`
        if (expanded.startsWith(withSep)) {
          const rest = expanded.slice(withSep.length)
          // Only fast-forward over `rawAbs` when `rawAbs` itself has no unexpanded `..` segments
          if (prefixCandidate === pair.canonAbs || !splitRawSegments(pair.rawAbs).includes("..")) {
            if (!matchedPrefix || prefixCandidate.length > matchedPrefix.canonAbs.length) {
              matchedPrefix = { canonAbs: pair.canonAbs, rest }
            }
          }
        }
      }
    }

    if (matchedPrefix) {
      current = matchedPrefix.canonAbs
      queue = splitRawSegments(matchedPrefix.rest)
    } else {
      const parsedRoot = path.parse(expanded).root || path.sep
      current = parsedRoot
      queue = splitRawSegments(expanded.slice(parsedRoot.length))
    }
  } else {
    current = startCanonicalBase
    queue = splitRawSegments(expanded)
  }

  const visitedPaths: Array<string> = [current]
  let symlinkCount = options.initialSymlinkCount ?? 0
  let traversedSymlink = symlinkCount > 0
  let inMissingSubtree = false

  while (queue.length > 0) {
    const seg = queue.shift()!
    if (seg === "" || seg === ".") {
      continue
    }

    if (seg === "..") {
      const parent = path.dirname(current)
      current = parent
      visitedPaths.push(current)
      // Re-check existence after `..` in case a missing single segment stepped back to an existing dir
      if (inMissingSubtree) {
        const probe = safeLstatOrThrowLoop(current, requestedLabel)
        if (probe.stat !== undefined) {
          inMissingSubtree = false
        }
      }
      continue
    }

    const candidate = path.join(current, seg)
    if (inMissingSubtree) {
      current = candidate
      visitedPaths.push(current)
      continue
    }

    const lstatRes = safeLstatOrThrowLoop(candidate, requestedLabel)
    if (lstatRes.permissionBlocked) {
      // gVisor / chmod-711 synthetic ancestor fallback: if target or descendant is reachable via realpath, allow canonicalizing existing ancestor
      if (fs.existsSync(candidate)) {
        current = safeRealpathExisting(candidate, requestedLabel)
      } else {
        current = candidate
      }
      visitedPaths.push(current)
      continue
    }

    const stat = lstatRes.stat
    if (!stat) {
      inMissingSubtree = true
      current = candidate
      visitedPaths.push(current)
      continue
    }

    if (stat.isSymbolicLink()) {
      traversedSymlink = true
      symlinkCount += 1
      if (symlinkCount > MAX_SYMLINK_EXPANSIONS) {
        throw new Error(`Symlink loop while resolving workspace path: ${requestedLabel}`)
      }

      let rawLink: string
      try {
        rawLink = fs.readlinkSync(candidate)
      } catch {
        throw new Error(`Symlink target escapes workspace root: ${requestedLabel}`)
      }

      // Verify the symlink target itself against confined roots before any trailing `..` can bounce back
      if (enforceConfinedRoots && enforceConfinedRoots.length > 0) {
        const targetResolution = walkPathStepByStep({
          startCanonicalBase: current,
          rawTarget: rawLink,
          requestedLabel,
          knownRootMappings,
          enforceConfinedRoots,
          initialSymlinkCount: symlinkCount
        })
        visitedPaths.push(...targetResolution.visitedPaths)
        if (
          !enforceConfinedRoots.some((root) =>
            isPathInsideCanonicalRoot(targetResolution.canonicalPath, root)
          )
        ) {
          throw new Error(`Symlink target escapes workspace root: ${requestedLabel}`)
        }
        current = targetResolution.canonicalPath
        inMissingSubtree = safeLstatOrThrowLoop(current, requestedLabel).stat === undefined
        continue
      }

      if (path.isAbsolute(rawLink)) {
        const linkRoot = path.parse(rawLink).root || path.sep
        current = linkRoot
        visitedPaths.push(current)
        queue = [...splitRawSegments(rawLink.slice(linkRoot.length)), ...queue]
      } else {
        queue = [...splitRawSegments(rawLink), ...queue]
      }
      continue
    }

    // Existing non-symlink directory or file: normalize case on macOS APFS/HFS+ when at leaf or existing dir
    if (queue.length === 0) {
      current = safeRealpathExisting(candidate, requestedLabel)
    } else {
      current = candidate
    }
    visitedPaths.push(current)
  }

  // Ensure existing final paths match exact filesystem case (e.g. macOS `/private/var/...`)
  if (!inMissingSubtree && fs.existsSync(current)) {
    const exactReal = safeRealpathExisting(current, requestedLabel)
    if (exactReal !== current) {
      current = exactReal
      visitedPaths.push(current)
    }
  }

  if (enforceConfinedRoots && enforceConfinedRoots.length > 0) {
    if (!enforceConfinedRoots.some((root) => isPathInsideCanonicalRoot(current, root))) {
      const lexicalAbs = path.isAbsolute(expanded)
        ? path.resolve(expanded)
        : path.resolve(startCanonicalBase, expanded)
      const wasLexicallyInRoot = enforceConfinedRoots.some((root) =>
        isPathInsideCanonicalRoot(lexicalAbs, root)
      )
      if (traversedSymlink) {
        throw new Error(`Symlink target escapes workspace root: ${requestedLabel}`)
      }
      throw new Error(
        wasLexicallyInRoot
          ? `Parent symlink escapes workspace root: ${requestedLabel}`
          : `Path escapes workspace root: ${requestedLabel}`
      )
    }
  }

  return {
    canonicalPath: current,
    visitedPaths,
    traversedSymlink
  }
}

/**
 * Canonicalize an existing or not-yet-created root path, following symlinks (including
 * dangling symlinks at leaf or intermediate ancestors) and rejecting `ELOOP` cycles.
 */
export function canonicalizeExistingOrMissingRoot(absPath: string): string {
  const resolvedAbs = path.resolve(expandHomePrefix(absPath))
  const res = walkPathStepByStep({
    startCanonicalBase: path.parse(resolvedAbs).root || path.sep,
    rawTarget: resolvedAbs,
    requestedLabel: absPath,
    knownRootMappings: []
  })
  return res.canonicalPath
}

function resolveRootMappingPairs(
  workspaceRoot: string,
  allowedRoots?: AllowedRootsOption
): {
  readonly canonicalRoots: ReadonlyArray<string>
  readonly mappings: ReadonlyArray<RootMappingPair>
} {
  const rawWsAbs = path.resolve(expandHomePrefix(workspaceRoot))
  const rootReal = fs.existsSync(rawWsAbs)
    ? fs.realpathSync(rawWsAbs)
    : canonicalizeExistingOrMissingRoot(rawWsAbs)

  const canonicalRoots: Array<string> = [rootReal]
  const mappings: Array<RootMappingPair> = [{ rawAbs: rawWsAbs, canonAbs: rootReal }]

  for (const extra of resolveAllowedRootsList(allowedRoots)) {
    const expanded = expandHomePrefix(extra)
    const abs = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(rootReal, expanded)
    try {
      const canon = canonicalizeExistingOrMissingRoot(abs)
      if (!canonicalRoots.includes(canon)) {
        canonicalRoots.push(canon)
      }
      mappings.push({ rawAbs: abs, canonAbs: canon })
    } catch {
      // Ignore unreadable or broken allowedRoot entry
    }
  }

  return { canonicalRoots, mappings }
}

export function resolveCanonicalAllowedRoots(
  workspaceRoot: string,
  allowedRoots?: AllowedRootsOption
): ReadonlyArray<string> {
  return resolveRootMappingPairs(workspaceRoot, allowedRoots).canonicalRoots
}

/**
 * Resolve `requestedPath` step-by-step against `workspaceRoot` (without throwing on outside paths),
 * returning both the canonical target path and every intermediate visited path so callers can
 * inspect non-confluent `..` and `symlink/../.git/hooks` traversals.
 */
export function resolveStepByStepPath(
  workspaceRoot: string,
  requestedPath?: string,
  allowedRoots?: AllowedRootsOption
): StepByStepResolution {
  const { canonicalRoots, mappings } = resolveRootMappingPairs(workspaceRoot, allowedRoots)
  const rootReal = canonicalRoots[0]!
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") {
    return {
      canonicalPath: rootReal,
      visitedPaths: [rootReal],
      traversedSymlink: false
    }
  }
  return walkPathStepByStep({
    startCanonicalBase: rootReal,
    rawTarget: raw,
    requestedLabel: requestedPath ?? ".",
    knownRootMappings: mappings
  })
}

function classifyProtectedRelativePath(
  relPosix: string,
  allowOpenAgentsPlans: boolean
): string | undefined {
  const clean = relPosix.replace(/^\/+|\/+$/g, "")
  if (clean.length === 0 || clean.startsWith("..")) return undefined
  const segments = clean.split("/").filter((s) => s.length > 0 && s !== ".")
  if (segments.length === 0) return undefined
  const lowerSegments = segments.map((s) => s.toLowerCase())

  const base = lowerSegments[lowerSegments.length - 1]!
  if (PROTECTED_STANDALONE_BASENAMES.has(base)) {
    return base
  }

  const gitIdx = lowerSegments.lastIndexOf(".git")
  if (gitIdx !== -1) {
    const afterGit = lowerSegments.slice(gitIdx + 1)
    if (afterGit.length > 0) {
      if (afterGit[0] === "hooks" || afterGit.includes("hooks")) {
        return ".git/hooks"
      }
      if (
        afterGit[0] === "config" ||
        afterGit[0] === "config.lock" ||
        afterGit[afterGit.length - 1] === "config" ||
        afterGit[afterGit.length - 1] === "config.lock"
      ) {
        return ".git/config"
      }
    }
  }

  const top = lowerSegments[0]!
  if (top === ".agents") return ".agents"
  if (top === ".claude") return ".claude"
  if (top === ".cursor") return ".cursor"
  if (top === ".psionic") return ".psionic"
  if (top === ".openagents") {
    if (allowOpenAgentsPlans && lowerSegments[1] === "plans") {
      return undefined
    }
    return ".openagents"
  }

  // Also catch nested `<subdir>/.agents`, `<subdir>/.claude`, `<subdir>/.cursor`, `<subdir>/.openagents`, `<subdir>/.psionic`
  for (let i = 1; i < lowerSegments.length; i += 1) {
    const seg = lowerSegments[i]!
    if (seg === ".agents" || seg === ".claude" || seg === ".cursor" || seg === ".psionic") {
      return seg
    }
    if (seg === ".openagents") {
      if (allowOpenAgentsPlans && lowerSegments[i + 1] === "plans") {
        continue
      }
      return ".openagents"
    }
  }

  return undefined
}

/**
 * Inspect `requestedPath` step-by-step (resolving symlinks BEFORE `..` segments and checking
 * every intermediate visited directory as well as the raw lexical step trace) against protected
 * workspace roots (`.git/hooks`, `.git/config`, `.agents`, `.openagents`, `.claude`, `.cursor`,
 * `.psionic`, `.mcp.json`, and shell startup files).
 *
 * Defeats `symlink/../.git/hooks/pre-commit` and `.git/hooks/../config` non-confluent `..` bypasses.
 */
export function checkStepByStepProtectedPath(
  workspaceRoot: string,
  requestedPath: string,
  options: ProtectedPathStepCheckOptions = {}
): ProtectedPathStepCheckResult {
  const trimmed = requestedPath.trim()
  if (trimmed.length === 0) return { protected: false }
  const allowOpenAgentsPlans = options.allowOpenAgentsPlans === true
  const rawSegments = splitRawSegments(trimmed)
  const hasDotDot = rawSegments.includes("..")

  // 1. Step-by-step lexical walk (without collapsing `..` ahead of time) to catch `.agents/../foo`
  if (!path.isAbsolute(trimmed) && !trimmed.startsWith("~") && !trimmed.startsWith("$")) {
    const lexStack: Array<string> = []
    for (let i = 0; i < rawSegments.length; i += 1) {
      const seg = rawSegments[i]!
      if (seg === ".") continue
      if (seg === "..") {
        if (lexStack.length > 0) {
          lexStack.pop()
        }
        continue
      }
      lexStack.push(seg)
      // When stepping through `.openagents` directly into `plans/...` (`allowOpenAgentsPlans`), wait for `plans` segment
      if (
        allowOpenAgentsPlans &&
        seg.toLowerCase() === ".openagents" &&
        rawSegments[i + 1]?.toLowerCase() === "plans"
      ) {
        continue
      }
      const partialRel = lexStack.join("/")
      const matched = classifyProtectedRelativePath(partialRel, allowOpenAgentsPlans)
      if (matched !== undefined) {
        return {
          protected: true,
          matchedRoot: matched,
          matchedPath: partialRel,
          viaDotDot: hasDotDot
        }
      }
    }
  }

  // 2. Filesystem symlink-aware step-by-step walk (defeats `symlink/../.git/hooks/pre-commit`)
  try {
    const { canonicalRoots } = resolveRootMappingPairs(workspaceRoot)
    const rootReal = canonicalRoots[0]!
    const stepRes = resolveStepByStepPath(workspaceRoot, trimmed)

    // Check final canonical path first
    const finalRel = path.relative(rootReal, stepRes.canonicalPath).replace(/\\/g, "/")
    const finalMatched = classifyProtectedRelativePath(finalRel, allowOpenAgentsPlans)
    if (finalMatched !== undefined) {
      return {
        protected: true,
        matchedRoot: finalMatched,
        matchedPath: stepRes.canonicalPath,
        viaDotDot: hasDotDot || stepRes.traversedSymlink
      }
    }

    // Check every intermediate step visited during `..` / symlink traversal inside `rootReal`
    if (hasDotDot || stepRes.traversedSymlink) {
      for (let vIdx = 0; vIdx < stepRes.visitedPaths.length; vIdx += 1) {
        const visited = stepRes.visitedPaths[vIdx]!
        const rel = path.relative(rootReal, visited).replace(/\\/g, "/")
        if (
          allowOpenAgentsPlans &&
          rel.toLowerCase().endsWith(".openagents") &&
          stepRes.visitedPaths[vIdx + 1]
            ?.replace(/\\/g, "/")
            .toLowerCase()
            .endsWith(".openagents/plans")
        ) {
          continue
        }
        const matched = classifyProtectedRelativePath(rel, allowOpenAgentsPlans)
        if (matched !== undefined) {
          return {
            protected: true,
            matchedRoot: matched,
            matchedPath: visited,
            viaDotDot: true
          }
        }
      }
    }
  } catch {
    // Unresolvable / loop path — check normalized basename fallback
  }

  // 3. Direct normalized fallback when `workspaceRoot` does not exist on disk
  const normPosix = path.posix.normalize(trimmed.replace(/\\/g, "/"))
  const fallbackMatch = classifyProtectedRelativePath(normPosix, allowOpenAgentsPlans)
  if (fallbackMatch !== undefined) {
    return {
      protected: true,
      matchedRoot: fallbackMatch,
      matchedPath: normPosix,
      viaDotDot: hasDotDot
    }
  }

  return { protected: false }
}

/**
 * Resolve a path strictly within `workspaceRoot` OR any canonicalized directory in
 * `allowedRoots`, rejecting `..` traversal, non-confluent `symlink/..` escapes,
 * dangling symlinks (at leaf or intermediate ancestors), and `ELOOP` cycles outside
 * all allowed roots.
 */
export function confineToAllowedRoots(
  workspaceRoot: string,
  requestedPath?: string,
  allowedRoots?: AllowedRootsOption
): string {
  const { canonicalRoots, mappings } = resolveRootMappingPairs(workspaceRoot, allowedRoots)
  const rootReal = canonicalRoots[0]!
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal

  const res = walkPathStepByStep({
    startCanonicalBase: rootReal,
    rawTarget: raw,
    requestedLabel: requestedPath ?? ".",
    knownRootMappings: mappings,
    enforceConfinedRoots: canonicalRoots
  })
  return res.canonicalPath
}

export const confineToRoot = confineToAllowedRoots

export const HARD_PROTECTED_HOOK_SEGMENTS = [
  ".psionic",
  ".openagents",
  ".claude",
  ".agents",
  ".cursor",
  ".git/hooks",
  ".git/config"
] as const

function matchesHardProtectedPosixPath(posixPath: string): boolean {
  const lower = posixPath.replace(/\/+$/g, "").toLowerCase()
  for (const seg of HARD_PROTECTED_HOOK_SEGMENTS) {
    if (lower.endsWith(`/${seg}`) || lower.includes(`/${seg}/`)) {
      return true
    }
  }
  if (lower.endsWith("/.git/config.lock")) {
    return true
  }
  // Git linked worktrees & submodules: `.git/worktrees/<id>/{hooks,config}` and `.git/modules/<id>/{hooks,config}`
  if (
    /\/\.git\/(?:worktrees|modules)\/[^/]+\/(?:hooks(?:\/|$)|config(?:\.lock)?$)/.test(lower)
  ) {
    return true
  }
  return false
}

/**
 * Returns `true` when `candidatePath` (lexically OR through any existing ancestor symlink such as
 * `link_psionic/sub/hooks.json` where `link_psionic -> .psionic` and `sub/` does not yet exist)
 * targets `.psionic/`, `.openagents/`, `.claude/`, `.agents/`, `.cursor/`, `.git/hooks`,
 * `.git/config`, or `.git/worktrees/<id>/{hooks,config}` (`PLG-02` `[hook_write_deny]`).
 */
export function isHardProtectedHookWritePath(candidatePath: string, cwd?: string): boolean {
  const trimmed = candidatePath.trim()
  if (trimmed.length === 0) return false
  const baseCwd = cwd ?? process.cwd()
  const expanded = expandHomePrefix(trimmed)
  const lexical = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(baseCwd, expanded)

  if (matchesHardProtectedPosixPath(lexical.replace(/\\/g, "/"))) {
    return true
  }

  try {
    const ancestorResolved = canonicalizeExistingOrMissingRoot(lexical)
    if (matchesHardProtectedPosixPath(ancestorResolved.replace(/\\/g, "/"))) {
      return true
    }
  } catch {
    // Fall through to step-by-step check
  }

  try {
    const stepRes = resolveStepByStepPath(baseCwd, trimmed)
    if (matchesHardProtectedPosixPath(stepRes.canonicalPath.replace(/\\/g, "/"))) {
      return true
    }
    for (const visited of stepRes.visitedPaths) {
      if (matchesHardProtectedPosixPath(visited.replace(/\\/g, "/"))) {
        return true
      }
    }
  } catch {
    // Ignore loop/ENOENT errors — lexical + ancestor symlink checks already ran
  }

  return false
}

/**
 * Resolve a tool path: strictly confined when `confine === true` (permitting `workspaceRoot`
 * and any `allowedRoots`), or allowing explicit absolute, `~/`, and relative paths anywhere
 * on disk when unconfined (default) while still canonicalizing existing ancestor symlinks.
 */
export function resolveToolPath(
  workspaceRoot: string,
  requestedPath?: string,
  confine = false,
  allowedRoots?: AllowedRootsOption
): string {
  if (confine) {
    return confineToAllowedRoots(workspaceRoot, requestedPath, allowedRoots)
  }
  const rootReal = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : canonicalizeExistingOrMissingRoot(workspaceRoot)
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal
  const expanded = expandHomePrefix(raw)
  const target = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(rootReal, expanded)
  return canonicalizeExistingOrMissingRoot(target)
}

export function formatToolDisplayPath(workspaceRoot: string, resolvedPath: string): string {
  try {
    const rootReal = fs.realpathSync(workspaceRoot)
    const rel = path.relative(rootReal, resolvedPath)
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel || "."
    }
  } catch {
    // fall through to absolute path
  }
  return resolvedPath
}

/**
 * Resolve a path strictly within `workspaceRoot` (and optional `allowedRoots`), rejecting
 * `..` traversal and symlink escapes outside all allowed roots (including for not-yet-created files).
 */
export function resolveWorkspacePath(
  workspaceRoot: string,
  requestedPath?: string,
  allowedRoots?: AllowedRootsOption
): string {
  return confineToAllowedRoots(workspaceRoot, requestedPath, allowedRoots)
}
