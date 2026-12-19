/**
 * Layered skill enable/disable resolution (`user < project < local < cliFlags < managed`).
 *
 * Evaluates bundled defaults (`bundled.enabled`) first, then applies `rules`
 * in layer order and declaration order within each layer so later rules override
 * earlier ones.
 */
import fs from "node:fs"
import path from "node:path"
import { expandHomePrefix } from "./roots.ts"
import type { DiscoveredSkillEntry, SkillEnableRule, SkillsSettings } from "./types.ts"

export type SkillEnablementTarget = Pick<DiscoveredSkillEntry<unknown>, "name" | "skillPath"> & {
  readonly realPath?: string | undefined
  readonly source?: DiscoveredSkillEntry<unknown>["source"]
  readonly sourceDir?: string | undefined
}

function isVirtualSkillPath(p: string): boolean {
  return p.startsWith("<bundled>:") || p.startsWith("bundled://")
}

function normalizeVirtualSkillBase(rawPath: string): string {
  let clean = rawPath.trim().replace(/\\/g, "/").replace(/\/+$/, "")
  if (clean.toLowerCase().endsWith("/skill.md")) {
    clean = clean.slice(0, -"/skill.md".length)
  }
  return clean.toLowerCase()
}

function canonicalizeFilesystemPathWithNearestRealAncestor(rawPath: string): string {
  const resolved = path.resolve(rawPath)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const tailSegments: Array<string> = []
    let current = resolved
    while (true) {
      const parent = path.dirname(current)
      if (parent === current) {
        return resolved
      }
      tailSegments.unshift(path.basename(current))
      current = parent
      try {
        const realAncestor = fs.realpathSync(current)
        return path.join(realAncestor, ...tailSegments)
      } catch {
        // Keep walking up to the nearest existing ancestor
      }
    }
  }
}

function stripFileOrSkillScheme(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.startsWith("skill:///")) {
    return trimmed.slice("skill://".length)
  }
  if (trimmed.startsWith("file:///")) {
    return trimmed.slice("file://".length)
  }
  return trimmed
}

function canonicalizeSkillBaseDir(rawPath: string, homeDir?: string | undefined): string {
  const stripped = stripFileOrSkillScheme(rawPath)
  if (isVirtualSkillPath(stripped)) {
    return normalizeVirtualSkillBase(stripped)
  }
  const expanded = expandHomePrefix(stripped, homeDir)
  const withoutTrailingSlash =
    expanded.length > 1 ? expanded.replace(/[\\/]+$/, "") : expanded
  const canonical = canonicalizeFilesystemPathWithNearestRealAncestor(withoutTrailingSlash)
  if (path.basename(canonical).toLowerCase() === "skill.md") {
    return path.dirname(canonical)
  }
  return canonical
}

function doesRulePathMatchSkill(
  rawRulePath: string,
  skill: SkillEnablementTarget,
  homeDir?: string | undefined
): boolean {
  const ruleBase = canonicalizeSkillBaseDir(rawRulePath, homeDir)
  if (ruleBase.length === 0) return false

  const skillPathBase = canonicalizeSkillBaseDir(skill.skillPath, homeDir)
  if (ruleBase === skillPathBase) return true

  if (skill.realPath !== undefined && skill.realPath.trim().length > 0) {
    const realBase = canonicalizeSkillBaseDir(skill.realPath, homeDir)
    if (ruleBase === realBase) return true
  }

  return false
}

function evaluateRuleMatch(
  rule: SkillEnableRule,
  skill: SkillEnablementTarget,
  homeDir?: string | undefined
): boolean {
  const cleanName = typeof rule.name === "string" ? rule.name.trim().toLowerCase() : ""
  const cleanPath = typeof rule.path === "string" ? rule.path.trim() : ""
  const hasName = cleanName.length > 0
  const hasPath = cleanPath.length > 0

  if (!hasName && !hasPath) {
    return false
  }

  if (hasName && skill.name.trim().toLowerCase() !== cleanName) {
    return false
  }

  if (hasPath && !doesRulePathMatchSkill(cleanPath, skill, homeDir)) {
    return false
  }

  return true
}

function normalizeLayers(
  settingsOrLayers: SkillsSettings | ReadonlyArray<SkillsSettings | undefined> | undefined
): ReadonlyArray<SkillsSettings> {
  if (settingsOrLayers === undefined) return []
  if (Array.isArray(settingsOrLayers)) {
    const out: Array<SkillsSettings> = []
    for (const layer of settingsOrLayers) {
      if (layer !== undefined) out.push(layer)
    }
    return out
  }
  return [settingsOrLayers as SkillsSettings]
}

function isBundledSkill(skill: SkillEnablementTarget): boolean {
  return (
    skill.source === "bundled" ||
    skill.sourceDir === "<bundled>" ||
    isVirtualSkillPath(skill.skillPath)
  )
}

/**
 * Resolve whether `skill` is enabled across a single `SkillsSettings` object or
 * an ordered cascade of `SkillsSettings` layers (`user < project < local < cliFlags < managed`).
 */
export function resolveSkillEnabled(
  skill: SkillEnablementTarget,
  settingsOrLayers?: SkillsSettings | ReadonlyArray<SkillsSettings | undefined> | undefined,
  options: { readonly homeDir?: string | undefined } = {}
): boolean {
  const layers = normalizeLayers(settingsOrLayers)
  if (layers.length === 0) {
    return true
  }

  let effectiveBundledEnabled = true
  for (const layer of layers) {
    if (typeof layer.bundled?.enabled === "boolean") {
      effectiveBundledEnabled = layer.bundled.enabled
    }
  }

  let enabled = isBundledSkill(skill) ? effectiveBundledEnabled : true

  for (const layer of layers) {
    for (const rule of layer.rules ?? []) {
      if (evaluateRuleMatch(rule, skill, options.homeDir)) {
        enabled = rule.enabled
      }
    }
  }

  return enabled
}
