/**
 * Context-scaled skill catalog budget computation, root-path aliasing,
 * precedence ordering, and two-stage overflow degradation (#14870 CS-01).
 *
 * Pure structural module with zero runtime imports from `discovery.ts` or
 * `sessionSubsystems.ts` so `DiscoveredSkillEntry` satisfies `CatalogSkillInput`
 * structurally without circular dependencies.
 */
import path from "node:path"
import {
  CAPABILITY_BUDGET_HIGH_WATERMARK_RATIO,
  CAPABILITY_BUDGET_LOW_WATERMARK_RATIO,
  computeWorkspaceMcpHysteresisWatermarks,
  DEFAULT_MAX_CAPABILITY_BUDGET_TOKENS,
  WorkspaceMcpBudget,
  type ActiveCapabilityBudgetSlot,
  type BudgetAdmitResult,
  type DisclosedCapabilitySchemaEntry,
  type HysteresisWatermarks,
  type WorkspaceMcpBudgetSnapshot
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"

export {
  CAPABILITY_BUDGET_HIGH_WATERMARK_RATIO,
  CAPABILITY_BUDGET_LOW_WATERMARK_RATIO,
  computeWorkspaceMcpHysteresisWatermarks,
  DEFAULT_MAX_CAPABILITY_BUDGET_TOKENS,
  WorkspaceMcpBudget,
  type ActiveCapabilityBudgetSlot,
  type BudgetAdmitResult,
  type DisclosedCapabilitySchemaEntry,
  type HysteresisWatermarks,
  type WorkspaceMcpBudgetSnapshot
}

export const WORKSPACE_MCP_BUDGET_WINDOW_FRACTION = 0.04
export const MIN_WORKSPACE_MCP_BUDGET_TOKENS = 1_024
export const MAX_WORKSPACE_MCP_BUDGET_TOKENS = 16_000

/**
 * Computes the dynamic `WorkspaceMcpBudget` token ceiling for in-history
 * `select_tools` / `unload_tools` capability schemas (`75% / 37.5%` hysteresis).
 */
export function computeSessionCapabilityBudgetTokens(options?: {
  readonly contextWindowTokens?: number | undefined
  readonly explicitMaxTokens?: number | undefined
}): number {
  if (
    options?.explicitMaxTokens !== undefined &&
    Number.isFinite(options.explicitMaxTokens) &&
    options.explicitMaxTokens >= 64
  ) {
    return Math.floor(options.explicitMaxTokens)
  }
  if (
    options?.contextWindowTokens !== undefined &&
    Number.isFinite(options.contextWindowTokens) &&
    options.contextWindowTokens > 0
  ) {
    const scaled = Math.floor(options.contextWindowTokens * WORKSPACE_MCP_BUDGET_WINDOW_FRACTION)
    return Math.max(
      MIN_WORKSPACE_MCP_BUDGET_TOKENS,
      Math.min(MAX_WORKSPACE_MCP_BUDGET_TOKENS, scaled)
    )
  }
  return DEFAULT_MAX_CAPABILITY_BUDGET_TOKENS
}

export const DEFAULT_FALLBACK_CATALOG_CHARS = 8_000
export const MAX_CATALOG_CONTEXT_TOKENS = 10_000
export const CATALOG_CONTEXT_WINDOW_FRACTION = 0.02
export const CHARS_PER_TOKEN = 4
export const MAX_SKILL_DESCRIPTION_CHARS = 200
export const MAX_DISPLAYED_SKILL_PATHS = 3

export type SkillPrecedenceTier = "workspace" | "admin" | "global" | "plugin" | "bundled"

export type SkillCatalogDegradation = "none" | "descriptions_omitted" | "entries_truncated"

export type SkillCatalogBudgetReason =
  | "explicit_chars"
  | "max_context_tokens"
  | "context_window_2pct"
  | "fallback_default"

export interface CatalogSkillSidecarInterface {
  readonly displayName?: string | undefined
  readonly shortDescription?: string | undefined
}

export interface CatalogSkillSidecarPolicy {
  readonly allowImplicitInvocation?: boolean | undefined
}

export interface CatalogSkillSidecar {
  readonly interface?: CatalogSkillSidecarInterface | undefined
  readonly policy?: CatalogSkillSidecarPolicy | undefined
}

export interface CatalogSkillInput {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly scope?: string | undefined
  readonly source?: string | undefined
  readonly sourceDir?: string | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly context?: "inline" | "fork" | undefined
  readonly disableModelInvocation?: boolean | undefined
  readonly enabled?: boolean | undefined
  readonly sidecar?: CatalogSkillSidecar | undefined
}

export interface SkillCatalogBudgetOptions {
  readonly contextWindowTokens?: number | undefined
  readonly maxContextTokens?: number | undefined
  readonly budgetChars?: number | undefined
  readonly fallbackCatalogChars?: number | undefined
}

export interface SkillCatalogBudget {
  readonly budgetChars: number
  readonly budgetTokens: number
  readonly reason: SkillCatalogBudgetReason
  readonly reasonSummary: string
}

export interface SkillRootAlias {
  readonly alias: string
  readonly rootPath: string
}

export interface SkillCatalogRenderOptions extends SkillCatalogBudgetOptions {
  readonly homeDir?: string | undefined
  readonly headerTitle?: string | undefined
  readonly includeInvokeHint?: boolean | undefined
}

export interface SkillRenderReport<TSkill extends CatalogSkillInput = CatalogSkillInput> {
  readonly text: string
  readonly includedSkills: ReadonlyArray<TSkill>
  readonly includedCount: number
  readonly omittedCount: number
  readonly totalEligible: number
  readonly omitDescriptions: boolean
  readonly degradation: SkillCatalogDegradation
  readonly budgetChars: number
  readonly rootAliases: ReadonlyArray<SkillRootAlias>
  readonly warningMessage: string | undefined
}

const PRECEDENCE_RANK: Readonly<Record<SkillPrecedenceTier, number>> = {
  workspace: 0,
  admin: 1,
  global: 2,
  plugin: 3,
  bundled: 4
}

function parseTierToken(raw: string | undefined): SkillPrecedenceTier | undefined {
  if (!raw) return undefined
  const normalized = raw.trim().toLowerCase()
  switch (normalized) {
    case "workspace":
    case "project":
    case "local":
      return "workspace"
    case "admin":
    case "managed":
    case "enterprise":
    case "system":
      return "admin"
    case "global":
    case "user":
      return "global"
    case "plugin":
    case "extension":
      return "plugin"
    case "bundled":
    case "builtin":
    case "built-in":
      return "bundled"
    default:
      return undefined
  }
}

export function isBundledSkillLocation(skill: Pick<CatalogSkillInput, "source" | "sourceDir" | "skillPath">): boolean {
  if (parseTierToken(skill.source) === "bundled") return true
  if (skill.sourceDir?.trim() === "<bundled>") return true
  const rawPath = skill.skillPath.trim()
  return (
    rawPath === "<bundled>" ||
    rawPath.startsWith("<bundled>:") ||
    rawPath.startsWith("bundled://")
  )
}

export function resolveSkillPrecedenceTier(skill: CatalogSkillInput): SkillPrecedenceTier {
  const fromSource = parseTierToken(skill.source)
  if (fromSource !== undefined) return fromSource
  if (isBundledSkillLocation(skill)) return "bundled"
  const fromScope = parseTierToken(skill.scope)
  if (fromScope !== undefined) return fromScope
  return "global"
}

export function isCatalogSkillEligible(skill: CatalogSkillInput): boolean {
  if (skill.name.trim().length === 0) return false
  if (skill.enabled === false) return false
  if (skill.disableModelInvocation === true) return false
  if (skill.sidecar?.policy?.allowImplicitInvocation === false) return false
  return true
}

/**
 * Deterministically sort skills by precedence (`workspace > admin > global > plugin > bundled`)
 * while preserving original discovery order within each tier.
 */
export function sortSkillsByPrecedence<TSkill extends CatalogSkillInput>(
  skills: ReadonlyArray<TSkill>
): ReadonlyArray<TSkill> {
  return skills
    .map((skill, index) => ({
      skill,
      index,
      rank: PRECEDENCE_RANK[resolveSkillPrecedenceTier(skill)]
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.skill)
}

/**
 * Resolve precedence overrides by normalized skill name (highest-precedence tier wins,
 * preserving discovery order on ties) and filter to model-invocable eligible skills.
 *
 * Resolving name shadowing before eligibility filtering ensures a higher-precedence
 * skill configured with `enabled: false` or `disableModelInvocation: true` suppresses
 * any lower-precedence skill of the same name rather than letting the lower tier leak through.
 */
export function filterEligibleCatalogSkills<TSkill extends CatalogSkillInput>(
  skills: ReadonlyArray<TSkill>
): ReadonlyArray<TSkill> {
  const ordered = sortSkillsByPrecedence(skills)
  const seenNames = new Set<string>()
  const eligible: Array<TSkill> = []

  for (const skill of ordered) {
    const key = skill.name.trim().toLowerCase()
    if (key.length === 0 || seenNames.has(key)) continue
    seenNames.add(key)
    if (isCatalogSkillEligible(skill)) {
      eligible.push(skill)
    }
  }

  return eligible
}

/**
 * Compute dynamic skill catalog character and token budgets:
 * - Explicit `budgetChars` override when provided (`>= 0`).
 * - Explicit `maxContextTokens` override (`> 0`), capped at `MAX_CATALOG_CONTEXT_TOKENS` (`10_000`)
 *   and bounded by `contextWindowTokens` when smaller.
 * - Dynamic `2%` of `contextWindowTokens` (`Math.floor(contextWindowTokens * 0.02)`),
 *   capped at `MAX_CATALOG_CONTEXT_TOKENS` (`10_000` tokens = `40_000` chars).
 * - Fallback `DEFAULT_FALLBACK_CATALOG_CHARS` (`8_000` chars) when window metadata is absent.
 */
export function computeSkillCatalogBudget(
  options: SkillCatalogBudgetOptions = {}
): SkillCatalogBudget {
  if (
    options.budgetChars !== undefined &&
    Number.isFinite(options.budgetChars) &&
    options.budgetChars >= 0
  ) {
    const budgetChars = Math.floor(options.budgetChars)
    const budgetTokens = Math.floor(budgetChars / CHARS_PER_TOKEN)
    return {
      budgetChars,
      budgetTokens,
      reason: "explicit_chars",
      reasonSummary: `explicit ${budgetChars}-char budget`
    }
  }

  const rawWindow = options.contextWindowTokens
  const windowTokens =
    rawWindow !== undefined && Number.isFinite(rawWindow) && rawWindow > 0
      ? Math.max(1, Math.floor(rawWindow))
      : undefined

  if (
    options.maxContextTokens !== undefined &&
    Number.isFinite(options.maxContextTokens) &&
    options.maxContextTokens > 0
  ) {
    const requestedTokens = Math.max(1, Math.floor(options.maxContextTokens))
    const cappedTokens = Math.min(MAX_CATALOG_CONTEXT_TOKENS, requestedTokens)
    const budgetTokens =
      windowTokens !== undefined ? Math.min(cappedTokens, windowTokens) : cappedTokens
    const budgetChars = budgetTokens * CHARS_PER_TOKEN
    return {
      budgetChars,
      budgetTokens,
      reason: "max_context_tokens",
      reasonSummary: `maxContextTokens=${budgetTokens} (${budgetChars} chars)`
    }
  }

  if (windowTokens !== undefined) {
    const rawTwoPct = Math.floor(windowTokens * CATALOG_CONTEXT_WINDOW_FRACTION)
    const budgetTokens = Math.min(MAX_CATALOG_CONTEXT_TOKENS, Math.max(1, rawTwoPct))
    const budgetChars = budgetTokens * CHARS_PER_TOKEN
    const reasonSummary =
      rawTwoPct > MAX_CATALOG_CONTEXT_TOKENS
        ? `10000-token cap on 2% of ${windowTokens}-token window (${budgetChars} chars)`
        : `2% of ${windowTokens}-token window (${budgetTokens} tokens / ${budgetChars} chars)`
    return {
      budgetChars,
      budgetTokens,
      reason: "context_window_2pct",
      reasonSummary
    }
  }

  const fallbackChars =
    options.fallbackCatalogChars !== undefined &&
    Number.isFinite(options.fallbackCatalogChars) &&
    options.fallbackCatalogChars > 0
      ? Math.floor(options.fallbackCatalogChars)
      : DEFAULT_FALLBACK_CATALOG_CHARS
  const budgetTokens = Math.floor(fallbackChars / CHARS_PER_TOKEN)

  return {
    budgetChars: fallbackChars,
    budgetTokens,
    reason: "fallback_default",
    reasonSummary: `default ${fallbackChars}-char fallback`
  }
}

export function collapseSkillText(raw: string | undefined): string {
  if (!raw) return ""
  return raw.replace(/\s+/g, " ").trim()
}

export function resolveEffectiveSkillDescription(
  skill: Pick<CatalogSkillInput, "description" | "whenToUse" | "sidecar">,
  maxChars: number = MAX_SKILL_DESCRIPTION_CHARS
): string {
  const candidates = [
    skill.sidecar?.interface?.shortDescription,
    skill.whenToUse,
    skill.description
  ]
  let chosen = ""
  for (const candidate of candidates) {
    const cleaned = collapseSkillText(candidate)
    if (cleaned.length > 0) {
      chosen = cleaned
      break
    }
  }
  if (chosen.length === 0) return ""
  const cap = Math.max(16, Math.floor(maxChars))
  if (chosen.length <= cap) return chosen
  return `${chosen.slice(0, cap - 3).trimEnd()}...`
}

function normalizeSlashes(rawPath: string): string {
  const forward = rawPath.trim().replaceAll("\\", "/")
  if (forward === "/") return "/"
  return forward.replace(/\/+$/, "")
}

export function formatPathWithHomeTilde(
  rawPath: string,
  homeDir: string | undefined = undefined
): string {
  const normalized = normalizeSlashes(rawPath)
  if (!homeDir || homeDir.trim().length === 0) return normalized
  const home = normalizeSlashes(homeDir)
  if (home.length === 0 || home === "/") return normalized
  if (normalized === home) return "~"
  if (normalized.startsWith(`${home}/`)) {
    return `~${normalized.slice(home.length)}`
  }
  return normalized
}

interface ParsedSkillLocation {
  readonly kind: "bundled" | "aliased" | "literal"
  readonly rootPath?: string | undefined
  readonly relativePath: string
}

function parseSkillLocation(
  skill: CatalogSkillInput,
  homeDir: string | undefined = undefined
): ParsedSkillLocation {
  if (isBundledSkillLocation(skill)) {
    return { kind: "bundled", relativePath: "<bundled>" }
  }

  const formattedPath = formatPathWithHomeTilde(skill.skillPath, homeDir)
  if (formattedPath.length === 0) {
    return { kind: "literal", relativePath: "<unknown>" }
  }

  const posix = path.posix
  const baseName = posix.basename(formattedPath)
  const parentDir = posix.dirname(formattedPath)

  if (baseName.toLowerCase() === "skill.md" && parentDir !== "." && parentDir !== "/") {
    const grandParent = posix.dirname(parentDir)
    const skillFolder = posix.basename(parentDir)
    if (grandParent !== "." && grandParent !== "/" && skillFolder.length > 0) {
      return {
        kind: "aliased",
        rootPath: grandParent,
        relativePath: `${skillFolder}/${baseName}`
      }
    }
    if (grandParent === "." && skill.sourceDir && skill.sourceDir.trim() !== "<bundled>") {
      const formattedSourceDir = formatPathWithHomeTilde(skill.sourceDir, homeDir)
      if (formattedSourceDir.length > 0 && formattedSourceDir !== ".") {
        return {
          kind: "aliased",
          rootPath: formattedSourceDir,
          relativePath: `${skillFolder}/${baseName}`
        }
      }
    }
  }

  if (parentDir !== "." && parentDir !== "/") {
    return {
      kind: "aliased",
      rootPath: parentDir,
      relativePath: baseName
    }
  }

  if (skill.sourceDir && skill.sourceDir.trim() !== "<bundled>") {
    const formattedSourceDir = formatPathWithHomeTilde(skill.sourceDir, homeDir)
    if (formattedSourceDir.length > 0 && formattedSourceDir !== ".") {
      return {
        kind: "aliased",
        rootPath: formattedSourceDir,
        relativePath: formattedPath
      }
    }
  }

  return { kind: "literal", relativePath: formattedPath }
}

interface ResolvedSkillsLocations {
  readonly rootAliases: ReadonlyArray<SkillRootAlias>
  readonly formattedLocations: ReadonlyArray<string>
}

function buildRootAliasesAndLocations(
  skills: ReadonlyArray<CatalogSkillInput>,
  homeDir: string | undefined = undefined
): ResolvedSkillsLocations {
  const parsed = skills.map((skill) => parseSkillLocation(skill, homeDir))
  const aliasByRoot = new Map<string, string>()
  const rootAliases: Array<SkillRootAlias> = []

  for (const item of parsed) {
    if (item.kind !== "aliased" || !item.rootPath) continue
    if (!aliasByRoot.has(item.rootPath)) {
      const alias = `r${rootAliases.length}`
      aliasByRoot.set(item.rootPath, alias)
      rootAliases.push({ alias, rootPath: item.rootPath })
    }
  }

  const formattedLocations = parsed.map((item) => {
    if (item.kind === "bundled") return "<bundled>"
    if (item.kind === "aliased" && item.rootPath) {
      const alias = aliasByRoot.get(item.rootPath)
      return alias ? `${alias}/${item.relativePath}` : item.relativePath
    }
    return item.relativePath
  })

  return { rootAliases, formattedLocations }
}

function formatSkillTags(skill: CatalogSkillInput): string {
  const tags: Array<string> = []
  if (skill.context === "fork") {
    tags.push("[fork]")
  }
  if (skill.paths && skill.paths.length > 0) {
    const cleanedPaths = skill.paths
      .map((p) => collapseSkillText(p))
      .filter((p) => p.length > 0)
    if (cleanedPaths.length > 0) {
      const shown = cleanedPaths.slice(0, MAX_DISPLAYED_SKILL_PATHS).join(",")
      const extra =
        cleanedPaths.length > MAX_DISPLAYED_SKILL_PATHS
          ? `,+${cleanedPaths.length - MAX_DISPLAYED_SKILL_PATHS}`
          : ""
      tags.push(`[paths:${shown}${extra}]`)
    }
  }
  return tags.length > 0 ? ` ${tags.join(" ")}` : ""
}

function formatSkillLine(
  skill: CatalogSkillInput,
  location: string,
  omitDescriptions: boolean
): string {
  const name = skill.name.trim()
  const displayNameRaw = collapseSkillText(skill.sidecar?.interface?.displayName)
  const displaySuffix =
    !omitDescriptions &&
    displayNameRaw.length > 0 &&
    displayNameRaw.toLowerCase() !== name.toLowerCase()
      ? ` "${displayNameRaw}"`
      : ""
  const tags = formatSkillTags(skill)

  if (omitDescriptions) {
    return `- ${name} (${location})${tags}`
  }

  const desc = resolveEffectiveSkillDescription(skill)
  if (desc.length === 0) {
    return `- ${name}${displaySuffix} (${location})${tags}`
  }
  return `- ${name}${displaySuffix} (${location})${tags}: ${desc}`
}

interface RenderedCandidate {
  readonly text: string
  readonly rootAliases: ReadonlyArray<SkillRootAlias>
  readonly warningMessage: string | undefined
}

function renderCatalogCandidate(params: {
  readonly includedSkills: ReadonlyArray<CatalogSkillInput>
  readonly omittedCount: number
  readonly omitDescriptions: boolean
  readonly degradation: SkillCatalogDegradation
  readonly budget: SkillCatalogBudget
  readonly homeDir: string | undefined
  readonly headerTitle: string
  readonly includeInvokeHint: boolean
}): RenderedCandidate {
  const { rootAliases, formattedLocations } = buildRootAliasesAndLocations(
    params.includedSkills,
    params.homeDir
  )

  const lines: Array<string> = [params.headerTitle]
  let warningMessage: string | undefined

  if (params.degradation === "none") {
    if (params.includeInvokeHint) {
      lines.push("Invoke a skill on demand with `skill({ name })`.")
    }
  } else if (params.degradation === "descriptions_omitted") {
    warningMessage = `Skill descriptions omitted to fit catalog budget (${params.budget.reasonSummary}); call \`skill({ name })\` to inspect full instructions.`
    lines.push(`Note: ${warningMessage}`)
  } else {
    warningMessage = `+${params.omittedCount} lower-precedence skill${params.omittedCount === 1 ? "" : "s"} omitted due to catalog budget (${params.budget.reasonSummary}); call \`skill_list\` or \`skill({ name })\` to inspect.`
  }

  if (rootAliases.length > 0) {
    lines.push("### Skill roots")
    for (const root of rootAliases) {
      lines.push(`${root.alias} = ${root.rootPath}`)
    }
  }

  if (params.includedSkills.length > 0) {
    lines.push("### Skills")
    for (let i = 0; i < params.includedSkills.length; i += 1) {
      const skill = params.includedSkills[i]
      const loc = formattedLocations[i]
      if (skill !== undefined && loc !== undefined) {
        lines.push(formatSkillLine(skill, loc, params.omitDescriptions))
      }
    }
  }

  if (params.degradation === "entries_truncated" && warningMessage !== undefined) {
    lines.push(`Warning: ${warningMessage}`)
  }

  return {
    text: lines.join("\n"),
    rootAliases,
    warningMessage
  }
}

/**
 * Render discovered skills within a context-scaled character budget using
 * root-path aliasing (`r0`, `r1`, ...) and two-stage graceful overflow degradation:
 *
 * - Stage 0 (`"none"`): Full concise descriptions + tags + aliased paths.
 * - Stage 1 (`"descriptions_omitted"`): Strip descriptions so 100% of eligible skill
 *   names, aliased paths, and `[fork]`/`[paths:...]` tags survive before dropping any entry.
 * - Stage 2 (`"entries_truncated"`): Deterministically drop lowest-precedence tail entries
 *   (`workspace > admin > global > plugin > bundled`) with an explicit warning naming
 *   `omittedCount`, budget reason, and `skill_list` / `skill({ name })`.
 */
export function renderSkillCatalog<TSkill extends CatalogSkillInput = CatalogSkillInput>(
  skills: ReadonlyArray<TSkill>,
  options: SkillCatalogRenderOptions = {}
): SkillRenderReport<TSkill> {
  const budget = computeSkillCatalogBudget(options)
  const budgetChars = budget.budgetChars
  const eligible = filterEligibleCatalogSkills(skills)
  const totalEligible = eligible.length

  if (totalEligible === 0) {
    return {
      text: "",
      includedSkills: [],
      includedCount: 0,
      omittedCount: 0,
      totalEligible: 0,
      omitDescriptions: false,
      degradation: "none",
      budgetChars,
      rootAliases: [],
      warningMessage: undefined
    }
  }

  const headerTitle = options.headerTitle ?? "## Available skills"
  const includeInvokeHint = options.includeInvokeHint !== false

  // Stage 0: Full catalog with descriptions
  const stage0 = renderCatalogCandidate({
    includedSkills: eligible,
    omittedCount: 0,
    omitDescriptions: false,
    degradation: "none",
    budget,
    homeDir: options.homeDir,
    headerTitle,
    includeInvokeHint
  })
  if (stage0.text.length <= budgetChars) {
    return {
      text: stage0.text,
      includedSkills: eligible,
      includedCount: totalEligible,
      omittedCount: 0,
      totalEligible,
      omitDescriptions: false,
      degradation: "none",
      budgetChars,
      rootAliases: stage0.rootAliases,
      warningMessage: undefined
    }
  }

  // Stage 1: Omit descriptions first before dropping any eligible skill
  const stage1 = renderCatalogCandidate({
    includedSkills: eligible,
    omittedCount: 0,
    omitDescriptions: true,
    degradation: "descriptions_omitted",
    budget,
    homeDir: options.homeDir,
    headerTitle,
    includeInvokeHint
  })
  if (stage1.text.length <= budgetChars) {
    return {
      text: stage1.text,
      includedSkills: eligible,
      includedCount: totalEligible,
      omittedCount: 0,
      totalEligible,
      omitDescriptions: true,
      degradation: "descriptions_omitted",
      budgetChars,
      rootAliases: stage1.rootAliases,
      warningMessage: stage1.warningMessage
    }
  }

  // Stage 2: Deterministically truncate lowest-precedence tail entries via binary search
  let low = 0
  let high = totalEligible - 1
  let bestCount = -1
  let bestRendered: RenderedCandidate | undefined

  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidate = renderCatalogCandidate({
      includedSkills: eligible.slice(0, mid),
      omittedCount: totalEligible - mid,
      omitDescriptions: true,
      degradation: "entries_truncated",
      budget,
      homeDir: options.homeDir,
      headerTitle,
      includeInvokeHint
    })
    if (candidate.text.length <= budgetChars) {
      bestCount = mid
      bestRendered = candidate
      low = mid + 1
    } else {
      high = mid - 1
    }
  }

  if (bestCount >= 0 && bestRendered !== undefined) {
    const includedSkills = eligible.slice(0, bestCount)
    return {
      text: bestRendered.text,
      includedSkills,
      includedCount: bestCount,
      omittedCount: totalEligible - bestCount,
      totalEligible,
      omitDescriptions: true,
      degradation: "entries_truncated",
      budgetChars,
      rootAliases: bestRendered.rootAliases,
      warningMessage: bestRendered.warningMessage
    }
  }

  // Tiny extreme budget fallback (`budgetChars` smaller than full Stage 2 header + warning)
  const fullWarning = `+${totalEligible} lower-precedence skill${totalEligible === 1 ? "" : "s"} omitted due to catalog budget (${budget.reasonSummary}); call \`skill_list\` or \`skill({ name })\` to inspect.`
  const fallbackCompact = `+${totalEligible} skills omitted (${budget.reason}); use skill_list / skill({ name }).`
  const compactCandidates = [
    `${headerTitle}\nWarning: +${totalEligible} skills omitted (${budget.reasonSummary}); call \`skill_list\` or \`skill({ name })\`.`,
    `Warning: +${totalEligible} skills omitted (${budget.reason}); call skill_list or skill({ name }).`,
    fallbackCompact
  ]
  const fittingCompact = compactCandidates.find((line) => line.length <= budgetChars)
  const tinyText =
    fittingCompact !== undefined
      ? fittingCompact
      : fallbackCompact.slice(0, Math.max(0, budgetChars))

  return {
    text: tinyText,
    includedSkills: [],
    includedCount: 0,
    omittedCount: totalEligible,
    totalEligible,
    omitDescriptions: true,
    degradation: "entries_truncated",
    budgetChars,
    rootAliases: [],
    warningMessage: fullWarning
  }
}
