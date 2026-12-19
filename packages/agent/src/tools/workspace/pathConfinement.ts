import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  isWorkspaceConfined,
  resolveAllowedRootsList,
  type AllowedRootsOption
} from "./types.ts"

export { isWorkspaceConfined, resolveAllowedRootsList }

export function expandHomePrefix(rawPath: string): string {
  const home = os.homedir()
  if (rawPath === "~" || rawPath === "~/" || rawPath === "~\\") return home
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) return path.join(home, rawPath.slice(2))
  if (rawPath === "$HOME" || rawPath === "${HOME}") return home
  if (rawPath.startsWith("$HOME/") || rawPath.startsWith("$HOME\\")) return path.join(home, rawPath.slice(6))
  if (rawPath.startsWith("${HOME}/") || rawPath.startsWith("${HOME}\\")) return path.join(home, rawPath.slice(8))
  return rawPath
}

export function isPathInsideCanonicalRoot(candidate: string, canonicalRoot: string): boolean {
  const rel = path.relative(canonicalRoot, candidate)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

export function canonicalizeExistingOrMissingRoot(absPath: string): string {
  if (fs.existsSync(absPath)) {
    return fs.realpathSync(absPath)
  }
  const suffixParts: Array<string> = []
  let cur = absPath
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) return absPath
    suffixParts.unshift(path.basename(cur))
    cur = parent
  }
  const realAncestor = fs.realpathSync(cur)
  return suffixParts.length > 0 ? path.join(realAncestor, ...suffixParts) : realAncestor
}

export function resolveCanonicalAllowedRoots(
  workspaceRoot: string,
  allowedRoots?: AllowedRootsOption
): ReadonlyArray<string> {
  const rootReal = fs.realpathSync(workspaceRoot)
  const canonicalRoots: Array<string> = [rootReal]
  for (const extra of resolveAllowedRootsList(allowedRoots)) {
    const expanded = expandHomePrefix(extra)
    const abs = path.isAbsolute(expanded)
      ? path.resolve(expanded)
      : path.resolve(rootReal, expanded)
    try {
      const canon = canonicalizeExistingOrMissingRoot(abs)
      if (!canonicalRoots.includes(canon)) {
        canonicalRoots.push(canon)
      }
    } catch {
      // Ignore unreadable or broken allowedRoot entry
    }
  }
  return canonicalRoots
}

function confineTargetAgainstCanonicalRoots(
  lexicalTarget: string,
  requestedLabel: string,
  canonicalRoots: ReadonlyArray<string>,
  depth = 0
): string {
  if (depth > 16) {
    throw new Error(`Symlink loop while resolving workspace path: ${requestedLabel}`)
  }

  if (fs.existsSync(lexicalTarget)) {
    const targetReal = fs.realpathSync(lexicalTarget)
    if (!canonicalRoots.some((root) => isPathInsideCanonicalRoot(targetReal, root))) {
      let isSymlinkEscape = false
      try {
        if (fs.lstatSync(lexicalTarget).isSymbolicLink()) {
          isSymlinkEscape = true
        } else {
          const parentReal = canonicalizeExistingOrMissingRoot(path.dirname(lexicalTarget))
          isSymlinkEscape = canonicalRoots.some((root) =>
            isPathInsideCanonicalRoot(parentReal, root)
          )
        }
      } catch {
        isSymlinkEscape = canonicalRoots.some((root) =>
          isPathInsideCanonicalRoot(lexicalTarget, root)
        )
      }
      throw new Error(
        isSymlinkEscape
          ? `Symlink target escapes workspace root: ${requestedLabel}`
          : `Path escapes workspace root: ${requestedLabel}`
      )
    }
    return targetReal
  }

  // Walk missing suffix segments, catching dangling symlinks at leaf or intermediate ancestors
  const suffixSegments: Array<string> = []
  let cur = lexicalTarget
  while (!fs.existsSync(cur)) {
    let curLstat: fs.Stats | undefined
    try {
      curLstat = fs.lstatSync(cur)
    } catch {
      curLstat = undefined
    }
    if (curLstat?.isSymbolicLink()) {
      const rawLink = fs.readlinkSync(cur)
      const resolvedLink = path.resolve(path.dirname(cur), rawLink)
      const confinedLink = confineTargetAgainstCanonicalRoots(
        resolvedLink,
        requestedLabel,
        canonicalRoots,
        depth + 1
      )
      const combined =
        suffixSegments.length > 0 ? path.join(confinedLink, ...suffixSegments) : confinedLink
      if (!canonicalRoots.some((root) => isPathInsideCanonicalRoot(combined, root))) {
        throw new Error(`Symlink target escapes workspace root: ${requestedLabel}`)
      }
      return combined
    }
    const parent = path.dirname(cur)
    if (parent === cur) break
    suffixSegments.unshift(path.basename(cur))
    cur = parent
  }

  const ancestorReal = fs.existsSync(cur) ? fs.realpathSync(cur) : cur
  const canonicalTarget =
    suffixSegments.length > 0 ? path.join(ancestorReal, ...suffixSegments) : ancestorReal

  if (!canonicalRoots.some((root) => isPathInsideCanonicalRoot(canonicalTarget, root))) {
    const wasLexicallyInAnyRoot = canonicalRoots.some((root) =>
      isPathInsideCanonicalRoot(lexicalTarget, root)
    )
    throw new Error(
      wasLexicallyInAnyRoot
        ? `Parent symlink escapes workspace root: ${requestedLabel}`
        : `Path escapes workspace root: ${requestedLabel}`
    )
  }

  return canonicalTarget
}

/**
 * Resolve a path strictly within `workspaceRoot` OR any canonicalized directory in
 * `allowedRoots`, rejecting `..` traversal and symlink escapes (including dangling symlinks)
 * outside all allowed roots.
 */
export function confineToAllowedRoots(
  workspaceRoot: string,
  requestedPath?: string,
  allowedRoots?: AllowedRootsOption
): string {
  const canonicalRoots = resolveCanonicalAllowedRoots(workspaceRoot, allowedRoots)
  const rootReal = canonicalRoots[0]!
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal
  const expanded = expandHomePrefix(raw)
  const lexicalTarget = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(rootReal, expanded)
  return confineTargetAgainstCanonicalRoots(lexicalTarget, requestedPath ?? ".", canonicalRoots)
}

export const confineToRoot = confineToAllowedRoots

/**
 * Resolve a tool path: strictly confined when `confine === true` (permitting `workspaceRoot`
 * and any `allowedRoots`), or allowing explicit absolute, `~/`, and relative paths anywhere
 * on disk when unconfined (default).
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
  const rootReal = fs.realpathSync(workspaceRoot)
  const raw = requestedPath?.trim()
  if (!raw || raw === ".") return rootReal
  const expanded = expandHomePrefix(raw)
  const target = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(rootReal, expanded)
  if (fs.existsSync(target)) {
    try {
      return fs.realpathSync(target)
    } catch {
      return target
    }
  }
  return target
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
