/**
 * Cross-harness skill root resolution and safe upward repository ancestor walk.
 *
 * Precedence order (highest wins):
 *   `cwd > parent repo dirs > projectRoot > admin (/etc/openagents/skills & managed extraDirs)
 *    > user global (~/.psionic/skills, ~/.openagents/skills, ~/.claude/skills, ~/.codex/skills,
 *      ~/.agents/skills, ~/.opencode/skills, ~/.openagents/psionic-code/skills, user extraDirs)
 *    > plugin roots > bundled`
 *
 * Upward walks strictly stop before filesystem root `/` and before `homeDir` (`~`)
 * so `/` or `~` is never treated as a workspace project root.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { SkillScope, SkillSource, SkillsSettings } from "./types.ts"

export const SKILL_SUBDIRS = [
  ".psionic/skills",
  ".openagents/skills",
  ".claude/skills",
  ".codex/skills",
  ".agents/skills",
  ".opencode/skills"
] as const

export const GLOBAL_EXTRA_SKILL_SUBDIRS = [
  path.posix.join(".openagents", "psionic-code", "skills")
] as const

export const DEFAULT_ADMIN_SKILLS_DIR = "/etc/openagents/skills"

export const DEFAULT_PROJECT_ROOT_MARKERS = [".git"] as const

export interface ProjectRootWalkOptions {
  readonly homeDir?: string | undefined
  readonly projectRootMarkers?: ReadonlyArray<string> | undefined
}

export interface PluginSkillRootInput {
  readonly dir: string
  readonly pluginId?: string | undefined
}

export interface ResolveSkillRootsOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly projectRootMarkers?: ReadonlyArray<string> | undefined
  /**
   * Machine-wide admin skills directory. Defaults to `"/etc/openagents/skills"`.
   * Pass `null` or `""` to skip the default admin directory.
   */
  readonly adminSkillsDir?: string | null | undefined
  readonly managedExtraDirs?: ReadonlyArray<string> | undefined
  readonly extraDirs?: ReadonlyArray<string> | undefined
  readonly pluginRoots?: ReadonlyArray<string | PluginSkillRootInput> | undefined
  readonly settings?: SkillsSettings | ReadonlyArray<SkillsSettings | undefined> | undefined
}

export interface ResolvedSkillRoot {
  readonly dir: string
  readonly scope: SkillScope
  readonly source: Exclude<SkillSource, "bundled">
  readonly sourceDir: string
  readonly pluginId?: string | undefined
}

export function safeRealpathSync(filePath: string): string {
  try {
    return fs.realpathSync(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

export function isFilesystemRoot(dirPath: string): boolean {
  const resolved = path.resolve(dirPath)
  return path.dirname(resolved) === resolved
}

function isSameDir(dirPath: string, targetResolved: string, targetReal: string): boolean {
  const resolved = path.resolve(dirPath)
  if (resolved === targetResolved) return true
  return safeRealpathSync(resolved) === targetReal
}

export function expandHomePrefix(rawPath: string, homeDir?: string | undefined): string {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return ""
  const home = (homeDir !== undefined ? homeDir : os.homedir()).trim()
  if (home.length > 0) {
    if (trimmed === "~") return path.resolve(home)
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return path.join(path.resolve(home), trimmed.slice(2))
    }
  }
  return trimmed
}

/**
 * Walk upward from `startDir` looking for `projectRootMarkers` (default `[".git"]`),
 * stopping strictly before filesystem root `/` and before `homeDir` (`~`).
 */
export function findProjectRoot(
  startDir: string,
  options: ProjectRootWalkOptions = {}
): string | undefined {
  if (!startDir || startDir.trim().length === 0) return undefined
  const markers = options.projectRootMarkers ?? DEFAULT_PROJECT_ROOT_MARKERS
  if (markers.length === 0) return undefined

  const homeRaw = (options.homeDir !== undefined ? options.homeDir : os.homedir()).trim()
  const resolvedHome = homeRaw.length > 0 ? path.resolve(homeRaw) : undefined
  const realHome = resolvedHome !== undefined ? safeRealpathSync(resolvedHome) : undefined

  let current = path.resolve(startDir)
  while (true) {
    if (isFilesystemRoot(current)) {
      return undefined
    }
    if (
      resolvedHome !== undefined &&
      realHome !== undefined &&
      isSameDir(current, resolvedHome, realHome)
    ) {
      return undefined
    }
    try {
      for (const marker of markers) {
        const cleanMarker = marker.trim()
        if (cleanMarker.length > 0 && fs.existsSync(path.join(current, cleanMarker))) {
          return current
        }
      }
    } catch {
      return undefined
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return undefined
    }
    current = parent
  }
}

/**
 * Backwards-compatible alias for `findProjectRoot` using `.git` marker.
 */
export function findEnclosingGitRoot(
  startDir: string,
  options: Omit<ProjectRootWalkOptions, "projectRootMarkers"> = {}
): string | undefined {
  return findProjectRoot(startDir, {
    ...options,
    projectRootMarkers: DEFAULT_PROJECT_ROOT_MARKERS
  })
}

/**
 * Collect workspace directories ordered `cwd -> parent -> ... -> projectRoot`
 * (nearest subdirectory first so deeper workspace skills override repo-root skills).
 *
 * Never treats `/` or `homeDir` (`~`) as a workspace directory. If no project root
 * marker is found before `/` or `~`, returns `[resolvedCwd]` (unless `resolvedCwd`
 * itself is `/` or `~`, in which case returns `[]`).
 */
export function collectAncestorDirsToProjectRoot(
  cwd: string,
  options: ProjectRootWalkOptions = {}
): ReadonlyArray<string> {
  if (!cwd || cwd.trim().length === 0) return []
  const resolvedCwd = path.resolve(cwd)
  if (isFilesystemRoot(resolvedCwd)) return []

  const homeRaw = (options.homeDir !== undefined ? options.homeDir : os.homedir()).trim()
  const resolvedHome = homeRaw.length > 0 ? path.resolve(homeRaw) : undefined
  const realHome = resolvedHome !== undefined ? safeRealpathSync(resolvedHome) : undefined
  if (
    resolvedHome !== undefined &&
    realHome !== undefined &&
    isSameDir(resolvedCwd, resolvedHome, realHome)
  ) {
    return []
  }

  const projectRoot = findProjectRoot(resolvedCwd, options)
  if (!projectRoot) {
    return [resolvedCwd]
  }

  const dirs: Array<string> = []
  let current = resolvedCwd
  while (true) {
    if (isFilesystemRoot(current)) break
    if (
      resolvedHome !== undefined &&
      realHome !== undefined &&
      isSameDir(current, resolvedHome, realHome)
    ) {
      break
    }
    dirs.push(current)
    if (current === projectRoot) break
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

/**
 * Backwards-compatible alias for `collectAncestorDirsToProjectRoot` using `.git` marker.
 */
export function collectAncestorDirsToGitRoot(
  cwd: string,
  options: Omit<ProjectRootWalkOptions, "projectRootMarkers"> = {}
): ReadonlyArray<string> {
  return collectAncestorDirsToProjectRoot(cwd, {
    ...options,
    projectRootMarkers: DEFAULT_PROJECT_ROOT_MARKERS
  })
}

function normalizeSettingsLayers(
  settings: SkillsSettings | ReadonlyArray<SkillsSettings | undefined> | undefined
): ReadonlyArray<SkillsSettings> {
  if (!settings) return []
  if (Array.isArray(settings)) {
    const out: Array<SkillsSettings> = []
    for (const item of settings) {
      if (item !== undefined) out.push(item)
    }
    return out
  }
  return [settings as SkillsSettings]
}

/**
 * Resolve all candidate host skill root directories in strict precedence order:
 *   `cwd -> parent repo dirs -> projectRoot -> admin -> user global -> plugin`
 */
export function resolveCandidateSkillRoots(
  options: ResolveSkillRootsOptions = {}
): ReadonlyArray<ResolvedSkillRoot> {
  const roots: Array<ResolvedSkillRoot> = []
  const scannedWorkspaceBases = new Set<string>()
  const homeRaw = (options.homeDir !== undefined ? options.homeDir : os.homedir()).trim()
  const resolvedHome = homeRaw.length > 0 ? path.resolve(homeRaw) : undefined
  const realHome = resolvedHome !== undefined ? safeRealpathSync(resolvedHome) : undefined
  const baseForRelative = options.cwd && options.cwd.trim().length > 0 ? path.resolve(options.cwd) : undefined

  const isBlockedGuardDir = (candidate: string): boolean => {
    if (isFilesystemRoot(candidate)) return true
    if (
      resolvedHome !== undefined &&
      realHome !== undefined &&
      isSameDir(candidate, resolvedHome, realHome)
    ) {
      return true
    }
    return false
  }

  // 1. Workspace ancestors: cwd -> parent -> ... -> projectRoot
  if (options.cwd && options.cwd.trim().length > 0) {
    const ancestors = collectAncestorDirsToProjectRoot(options.cwd, {
      homeDir: options.homeDir,
      projectRootMarkers: options.projectRootMarkers
    })
    for (const ancestor of ancestors) {
      const realAncestor = safeRealpathSync(ancestor)
      if (scannedWorkspaceBases.has(realAncestor)) continue
      scannedWorkspaceBases.add(realAncestor)
      for (const relSub of SKILL_SUBDIRS) {
        roots.push({
          dir: path.join(ancestor, ...relSub.split("/")),
          scope: "workspace",
          source: "workspace",
          sourceDir: relSub
        })
      }
    }
  }

  // 2. Admin roots: /etc/openagents/skills (unless disabled) + managedExtraDirs
  const adminDirRaw =
    options.adminSkillsDir === undefined ? DEFAULT_ADMIN_SKILLS_DIR : options.adminSkillsDir
  if (typeof adminDirRaw === "string" && adminDirRaw.trim().length > 0) {
    const expandedAdmin = expandHomePrefix(adminDirRaw, options.homeDir)
    const resolvedAdmin = path.resolve(expandedAdmin)
    if (!isBlockedGuardDir(resolvedAdmin)) {
      roots.push({
        dir: resolvedAdmin,
        scope: "global",
        source: "admin",
        sourceDir: adminDirRaw.trim()
      })
    }
  }

  for (const managedDir of options.managedExtraDirs ?? []) {
    const expanded = expandHomePrefix(managedDir, options.homeDir)
    if (expanded.length === 0) continue
    const resolved = baseForRelative ? path.resolve(baseForRelative, expanded) : path.resolve(expanded)
    if (isBlockedGuardDir(resolved)) continue
    roots.push({
      dir: resolved,
      scope: "global",
      source: "admin",
      sourceDir: managedDir.trim()
    })
  }

  // 3. User global roots (~/.psionic/skills, ..., ~/.openagents/psionic-code/skills, user extraDirs)
  if (resolvedHome !== undefined && realHome !== undefined && !scannedWorkspaceBases.has(realHome)) {
    for (const relSub of [...SKILL_SUBDIRS, ...GLOBAL_EXTRA_SKILL_SUBDIRS]) {
      roots.push({
        dir: path.join(resolvedHome, ...relSub.split("/")),
        scope: "global",
        source: "global",
        sourceDir: relSub
      })
    }
  }

  const settingsExtraDirs: Array<string> = []
  for (const layer of normalizeSettingsLayers(options.settings)) {
    for (const dir of layer.extraDirs ?? []) {
      settingsExtraDirs.push(dir)
    }
  }
  for (const extraDir of [...(options.extraDirs ?? []), ...settingsExtraDirs]) {
    const expanded = expandHomePrefix(extraDir, options.homeDir)
    if (expanded.length === 0) continue
    const resolved = baseForRelative ? path.resolve(baseForRelative, expanded) : path.resolve(expanded)
    if (isBlockedGuardDir(resolved)) continue
    roots.push({
      dir: resolved,
      scope: "global",
      source: "global",
      sourceDir: extraDir.trim()
    })
  }

  // 4. Plugin roots
  for (const pluginEntry of options.pluginRoots ?? []) {
    const rawDir = typeof pluginEntry === "string" ? pluginEntry : pluginEntry.dir
    const pluginId = typeof pluginEntry === "string" ? undefined : pluginEntry.pluginId
    const expanded = expandHomePrefix(rawDir, options.homeDir)
    if (expanded.length === 0) continue
    const resolved = baseForRelative ? path.resolve(baseForRelative, expanded) : path.resolve(expanded)
    if (isBlockedGuardDir(resolved)) continue
    roots.push({
      dir: resolved,
      scope: "global",
      source: "plugin",
      sourceDir: rawDir.trim(),
      ...(pluginId !== undefined && pluginId.trim().length > 0 ? { pluginId: pluginId.trim() } : {})
    })
  }

  return roots
}
