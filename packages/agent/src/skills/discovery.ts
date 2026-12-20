/**
 * Unified skill discovery (`SKILL.md` + `agents/openai.yaml` sidecars) with
 * bounded scan depth/directory caps, symlink deduplication, glob `paths:`
 * matching, and layered enablement filtering.
 */
import fs from "node:fs"
import path from "node:path"
import { resolveSkillEnabled } from "./enablement.ts"
import {
  resolveCandidateSkillRoots,
  safeRealpathSync,
  type PluginSkillRootInput,
  type ResolvedSkillRoot
} from "./roots.ts"
import {
  normalizeFrontmatterBoolean,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  parseSkillSidecar,
  parseYamlFrontmatter,
  resolveEffectiveDisableModelInvocation,
  splitTopLevelYaml
} from "./sidecar.ts"
import type {
  DiscoveredSkillEntry,
  SkillContextMode,
  SkillDiagnostic,
  SkillDiscoveryResult,
  SkillScope,
  SkillSource,
  SkillsSettings
} from "./types.ts"

export const MAX_SCAN_DEPTH = 4
export const MAX_SKILLS_DIRS_PER_ROOT = 2_000

const IGNORED_SCAN_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  ".trash",
  ".Trash",
  ".cache",
  ".tmp",
  "__pycache__"
])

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
  const options = splitTopLevelYaml(pattern.slice(openIdx + 1, closeIdx), ",")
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
  skill: Pick<DiscoveredSkillEntry<unknown>, "paths">,
  filePath: string,
  cwd: string
): boolean {
  if (!skill.paths || skill.paths.length === 0) return false
  const rel = normalizePosixRelPath(filePath, cwd)
  if (rel.length === 0 || rel.startsWith("..")) return false
  return skill.paths.some((glob) => matchesWorkspaceGlob(glob, rel))
}

// ---------------------------------------------------------------------------
// Single `SKILL.md` + Optional Sidecar Loader
// ---------------------------------------------------------------------------

export interface ParseSkillFileMeta<THook = unknown> {
  readonly fallbackName: string
  readonly scope: SkillScope
  readonly source?: SkillSource | undefined
  readonly sourceDir: string
  readonly pluginId?: string | undefined
  readonly parseHooks?: ((rawHooks: unknown) => ReadonlyArray<THook> | undefined) | undefined
  readonly warnings?: Array<SkillDiagnostic> | undefined
}

export function parseSkillFile<THook = unknown>(
  skillMdPath: string,
  meta: ParseSkillFileMeta<THook>
): DiscoveredSkillEntry<THook> | undefined {
  let raw: string
  try {
    raw = fs.readFileSync(skillMdPath, "utf8")
  } catch (err) {
    meta.warnings?.push({
      code: "SKILL_UNREADABLE",
      message: `Failed to read '${skillMdPath}': ${err instanceof Error ? err.message : String(err)}`,
      skillPath: skillMdPath
    })
    return undefined
  }

  try {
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
    const rawHooks =
      frontmatter["hooks"] !== undefined && frontmatter["hooks"] !== null
        ? frontmatter["hooks"]
        : undefined
    const hooks =
      rawHooks !== undefined && meta.parseHooks !== undefined
        ? meta.parseHooks(rawHooks)
        : undefined
    const argumentHint =
      normalizeFrontmatterString(frontmatter["argument-hint"]) ??
      normalizeFrontmatterString(frontmatter["argumentHint"]) ??
      normalizeFrontmatterString(frontmatter["argument_hint"])
    const frontmatterDisableModelInvocation = normalizeFrontmatterBoolean(
      frontmatter["disable-model-invocation"] ?? frontmatter["disableModelInvocation"]
    )
    const userInvocable = normalizeFrontmatterBoolean(
      frontmatter["user-invocable"] ?? frontmatter["userInvocable"]
    )

    const sidecarResult = parseSkillSidecar(path.dirname(skillMdPath), {
      skillPath: skillMdPath
    })
    if (meta.warnings && sidecarResult.warnings.length > 0) {
      meta.warnings.push(...sidecarResult.warnings)
    }

    const disableModelInvocation = resolveEffectiveDisableModelInvocation(
      frontmatterDisableModelInvocation,
      sidecarResult.sidecar
    )
    const realPath = safeRealpathSync(skillMdPath)
    const source: SkillSource = meta.source ?? meta.scope

    return {
      name,
      description,
      skillPath: skillMdPath,
      realPath,
      scope: meta.scope,
      source,
      sourceDir: meta.sourceDir,
      ...(meta.pluginId !== undefined ? { pluginId: meta.pluginId } : {}),
      ...(whenToUse !== undefined ? { whenToUse } : {}),
      ...(paths !== undefined ? { paths } : {}),
      context,
      ...(agent !== undefined ? { agent } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(allowedTools !== undefined ? { allowedTools } : {}),
      ...(hooks !== undefined ? { hooks } : {}),
      ...(rawHooks !== undefined ? { rawHooks } : {}),
      ...(argumentHint !== undefined ? { argumentHint } : {}),
      ...(disableModelInvocation !== undefined ? { disableModelInvocation } : {}),
      ...(userInvocable !== undefined ? { userInvocable } : {}),
      ...(sidecarResult.sidecar !== undefined ? { sidecar: sidecarResult.sidecar } : {})
    }
  } catch (err) {
    meta.warnings?.push({
      code: "SKILL_PARSE_ERROR",
      message: `Failed to parse '${skillMdPath}': ${err instanceof Error ? err.message : String(err)}`,
      skillPath: skillMdPath
    })
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Bounded Root Scanner & Unified Multi-Tier Discovery
// ---------------------------------------------------------------------------

export interface DiscoverSkillsOptions<THook = unknown> {
  readonly homeDir?: string | undefined
  readonly projectRootMarkers?: ReadonlyArray<string> | undefined
  readonly adminSkillsDir?: string | null | undefined
  readonly managedExtraDirs?: ReadonlyArray<string> | undefined
  readonly extraDirs?: ReadonlyArray<string> | undefined
  readonly pluginRoots?: ReadonlyArray<string | PluginSkillRootInput> | undefined
  readonly settings?: SkillsSettings | ReadonlyArray<SkillsSettings | undefined> | undefined
  readonly includeDisabled?: boolean | undefined
  readonly includeBundled?: boolean | undefined
  readonly bundledSkills?: ReadonlyArray<DiscoveredSkillEntry<THook>> | undefined
  readonly parseHooks?: ((rawHooks: unknown) => ReadonlyArray<THook> | undefined) | undefined
  readonly maxScanDepth?: number | undefined
  readonly maxSkillsDirsPerRoot?: number | undefined
}

function hasRegularSkillMd(dirPath: string): string | undefined {
  const candidate = path.join(dirPath, "SKILL.md")
  try {
    if (fs.statSync(candidate).isFile()) {
      return candidate
    }
  } catch {
    // Missing or unreadable SKILL.md
  }
  return undefined
}

function scanSingleSkillsRoot<THook>(
  root: ResolvedSkillRoot,
  opts: {
    readonly maxScanDepth: number
    readonly maxSkillsDirsPerRoot: number
    readonly parseHooks?: ((rawHooks: unknown) => ReadonlyArray<THook> | undefined) | undefined
    readonly warnings: Array<SkillDiagnostic>
    readonly onSkillDiscovered: (entry: DiscoveredSkillEntry<THook>) => void
  }
): string | undefined {
  let rootRealPath: string
  try {
    const stat = fs.statSync(root.dir)
    if (!stat.isDirectory()) return undefined
    rootRealPath = fs.realpathSync(root.dir)
  } catch {
    return undefined
  }

  // Support single-skill extra/plugin root that directly contains SKILL.md
  const directRootSkillMd = hasRegularSkillMd(root.dir)
  if (directRootSkillMd) {
    const parsed = parseSkillFile<THook>(directRootSkillMd, {
      fallbackName: path.basename(root.dir),
      scope: root.scope,
      source: root.source,
      sourceDir: root.sourceDir,
      pluginId: root.pluginId,
      parseHooks: opts.parseHooks,
      warnings: opts.warnings
    })
    if (parsed) opts.onSkillDiscovered(parsed)
    return rootRealPath
  }

  const visitedDirs = new Set<string>([rootRealPath])
  let scannedDirs = 0
  let hitDirCap = false

  // Breadth-first scan up to MAX_SCAN_DEPTH so direct `<root>/<name>/SKILL.md`
  // entries always take precedence over nested `<root>/<group>/<name>/SKILL.md`.
  let frontier: Array<{ readonly dirPath: string; readonly depth: number }> = [
    { dirPath: root.dir, depth: 0 }
  ]

  while (frontier.length > 0 && !hitDirCap) {
    const nextFrontier: Array<{ readonly dirPath: string; readonly depth: number }> = []

    for (const current of frontier) {
      if (current.depth >= opts.maxScanDepth) continue

      let entries: Array<fs.Dirent>
      try {
        entries = fs.readdirSync(current.dirPath, { withFileTypes: true })
      } catch {
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))

      for (const entry of entries) {
        if (IGNORED_SCAN_DIR_NAMES.has(entry.name)) continue
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue

        const childDir = path.join(current.dirPath, entry.name)
        let childReal: string
        try {
          if (!fs.statSync(childDir).isDirectory()) continue
          childReal = fs.realpathSync(childDir)
        } catch {
          continue
        }

        if (visitedDirs.has(childReal)) continue
        visitedDirs.add(childReal)

        scannedDirs += 1
        if (scannedDirs > opts.maxSkillsDirsPerRoot) {
          hitDirCap = true
          opts.warnings.push({
            code: "SKILL_SCAN_CAP_REACHED",
            message: `Stopped scanning '${root.dir}' after ${opts.maxSkillsDirsPerRoot} directories.`
          })
          break
        }

        const childDepth = current.depth + 1
        const skillMdPath = hasRegularSkillMd(childDir)
        if (skillMdPath) {
          const parsed = parseSkillFile<THook>(skillMdPath, {
            fallbackName: entry.name,
            scope: root.scope,
            source: root.source,
            sourceDir: root.sourceDir,
            pluginId: root.pluginId,
            parseHooks: opts.parseHooks,
            warnings: opts.warnings
          })
          if (parsed) opts.onSkillDiscovered(parsed)
          // Never descend inside an already-matched skill directory (`references/`, `assets/`, etc.)
          continue
        }

        if (childDepth < opts.maxScanDepth) {
          nextFrontier.push({ dirPath: childDir, depth: childDepth })
        }
      }

      if (hitDirCap) break
    }

    frontier = nextFrontier
  }

  return rootRealPath
}

/**
 * Primary structured discovery entrypoint returning deduplicated skills (with `enabled`
 * state attached), non-fatal diagnostics (`warnings`), and active scanned `roots`.
 */
export function discoverSkillsWithReport<THook = unknown>(
  cwd: string,
  options: DiscoverSkillsOptions<THook> = {}
): SkillDiscoveryResult<THook> {
  const deduplicated: Array<DiscoveredSkillEntry<THook>> = []
  const warnings: Array<SkillDiagnostic> = []
  const activeRoots: Array<string> = []
  const seenRootRealPaths = new Set<string>()
  const seenNames = new Set<string>()
  const seenSkillRealPaths = new Set<string>()

  const maxScanDepth = Math.max(
    1,
    Math.floor(options.maxScanDepth ?? MAX_SCAN_DEPTH)
  )
  const maxSkillsDirsPerRoot = Math.max(
    1,
    Math.floor(options.maxSkillsDirsPerRoot ?? MAX_SKILLS_DIRS_PER_ROOT)
  )

  const tryPush = (
    entry: DiscoveredSkillEntry<THook> | undefined,
    fallbackSource?: SkillSource
  ): void => {
    if (!entry) return
    const key = entry.name.trim().toLowerCase()
    if (key.length === 0 || seenNames.has(key)) return

    const isVirtual =
      entry.skillPath.startsWith("<bundled>:") || entry.skillPath.startsWith("bundled://")
    const real =
      entry.realPath ?? (isVirtual ? entry.skillPath : safeRealpathSync(entry.skillPath))
    if (seenSkillRealPaths.has(real)) return

    seenNames.add(key)
    seenSkillRealPaths.add(real)

    const resolvedSource: SkillSource =
      entry.source ??
      fallbackSource ??
      (entry.sourceDir === "<bundled>" || isVirtual ? "bundled" : entry.scope)

    const withSource: DiscoveredSkillEntry<THook> = {
      ...entry,
      realPath: real,
      source: resolvedSource
    }
    const enabled = resolveSkillEnabled(withSource, options.settings, {
      homeDir: options.homeDir
    })
    deduplicated.push({
      ...withSource,
      enabled
    })
  }

  const candidateRoots = resolveCandidateSkillRoots({
    cwd,
    homeDir: options.homeDir,
    projectRootMarkers: options.projectRootMarkers,
    adminSkillsDir: options.adminSkillsDir,
    managedExtraDirs: options.managedExtraDirs,
    extraDirs: options.extraDirs,
    pluginRoots: options.pluginRoots,
    settings: options.settings
  })

  for (const candidate of candidateRoots) {
    let realCandidateDir: string | undefined
    try {
      if (fs.statSync(candidate.dir).isDirectory()) {
        realCandidateDir = fs.realpathSync(candidate.dir)
      }
    } catch {
      realCandidateDir = undefined
    }
    if (!realCandidateDir || seenRootRealPaths.has(realCandidateDir)) continue
    seenRootRealPaths.add(realCandidateDir)

    const scannedRoot = scanSingleSkillsRoot<THook>(candidate, {
      maxScanDepth,
      maxSkillsDirsPerRoot,
      parseHooks: options.parseHooks,
      warnings,
      onSkillDiscovered: (entry) => tryPush(entry, candidate.source)
    })
    if (scannedRoot) {
      activeRoots.push(scannedRoot)
    }
  }

  const includeBundled = options.includeBundled !== false
  if (includeBundled && options.bundledSkills) {
    for (const curated of options.bundledSkills) {
      tryPush(curated, "bundled")
    }
  }

  const skills =
    options.includeDisabled === true
      ? deduplicated
      : deduplicated.filter((s) => s.enabled !== false)

  return {
    skills,
    warnings,
    roots: activeRoots
  }
}

/**
 * Discover skills across workspace ancestors, admin, user global, plugin, and
 * bundled tiers (`includeBundled` defaults to `true`). Filters out disabled skills
 * unless `options.includeDisabled === true`.
 */
export function discoverSkills<THook = unknown>(
  cwd: string,
  options: DiscoverSkillsOptions<THook> = {}
): ReadonlyArray<DiscoveredSkillEntry<THook>> {
  return discoverSkillsWithReport<THook>(cwd, {
    includeBundled: true,
    ...options
  }).skills
}

/**
 * Legacy-compatible skill discovery (`includeBundled` defaults to `false` unless
 * explicitly enabled). Filters out disabled skills unless `options.includeDisabled === true`.
 */
export function discoverAllSkills<THook = unknown>(
  cwd: string,
  options: DiscoverSkillsOptions<THook> = {}
): ReadonlyArray<DiscoveredSkillEntry<THook>> {
  return discoverSkillsWithReport<THook>(cwd, {
    includeBundled: false,
    ...options
  }).skills
}
