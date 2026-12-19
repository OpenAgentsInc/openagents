/**
 * Layer 3 — Curated Bundled Skills Pack
 * (`verify`, `simplify`, `debug`, `batch`, `loop`, `skill-creator`, `skill-installer`).
 *
 * Registered automatically via `discoverSkills` with `source: "bundled"` and
 * `sourceDir: "<bundled>"` (lower precedence than workspace, global, and plugin skills
 * so user/workspace skills cleanly override any bundled skill of the same name).
 */
import type { DiscoveredSkillEntry } from "../discovery.ts"
import { BATCH_SKILL_CONTENT, BATCH_SKILL_ENTRY, BATCH_SKILL_NAME, BATCH_SKILL_PATH } from "./batch.ts"
import { DEBUG_SKILL_CONTENT, DEBUG_SKILL_ENTRY, DEBUG_SKILL_NAME, DEBUG_SKILL_PATH } from "./debug.ts"
import { LOOP_SKILL_CONTENT, LOOP_SKILL_ENTRY, LOOP_SKILL_NAME, LOOP_SKILL_PATH } from "./loop.ts"
import {
  SIMPLIFY_SKILL_CONTENT,
  SIMPLIFY_SKILL_ENTRY,
  SIMPLIFY_SKILL_NAME,
  SIMPLIFY_SKILL_PATH
} from "./simplify.ts"
import {
  SKILL_CREATOR_FRONTMATTER_CHECKLIST_MD,
  SKILL_CREATOR_OPENAI_YAML_SCHEMA_MD,
  SKILL_CREATOR_RESOURCES,
  SKILL_CREATOR_SKILL_CONTENT,
  SKILL_CREATOR_SKILL_DESCRIPTION,
  SKILL_CREATOR_SKILL_ENTRY,
  SKILL_CREATOR_SKILL_NAME,
  SKILL_CREATOR_SKILL_PATH
} from "./skillCreator.ts"
import {
  SKILL_INSTALLER_RESOURCES,
  SKILL_INSTALLER_SECURITY_AUDIT_CHECKLIST_MD,
  SKILL_INSTALLER_SKILL_CONTENT,
  SKILL_INSTALLER_SKILL_DESCRIPTION,
  SKILL_INSTALLER_SKILL_ENTRY,
  SKILL_INSTALLER_SKILL_NAME,
  SKILL_INSTALLER_SKILL_PATH,
  SKILL_SLUG_REGEX,
  auditStagedSkillDirectory,
  isValidSkillSlug,
  parseGitHubSkillSpec,
  resolveSafeSkillInstallTarget,
  scanSkillMarkdownDirectives,
  type GitHubSkillSpecErrorReason,
  type GitHubSkillSpecParseResult,
  type ResolveSkillInstallTargetOptions,
  type SkillDynamicDirective,
  type SkillInstallScope,
  type SkillInstallTargetErrorReason,
  type SkillInstallTargetResult,
  type StagedScriptEntry,
  type StagedSkillSecurityAudit
} from "./skillInstaller.ts"
import {
  VERIFY_SKILL_CONTENT,
  VERIFY_SKILL_ENTRY,
  VERIFY_SKILL_NAME,
  VERIFY_SKILL_PATH
} from "./verify.ts"

export const BUNDLED_SKILL_NAMES = [
  VERIFY_SKILL_NAME,
  SIMPLIFY_SKILL_NAME,
  DEBUG_SKILL_NAME,
  BATCH_SKILL_NAME,
  LOOP_SKILL_NAME,
  SKILL_CREATOR_SKILL_NAME,
  SKILL_INSTALLER_SKILL_NAME
] as const

export type BundledSkillName = (typeof BUNDLED_SKILL_NAMES)[number]

export interface CuratedBundledSkillDefinition {
  readonly entry: DiscoveredSkillEntry
  readonly content: string
  readonly resources?: Readonly<Record<string, string>> | undefined
}

export const CURATED_BUNDLED_SKILLS: ReadonlyArray<CuratedBundledSkillDefinition> = [
  { entry: VERIFY_SKILL_ENTRY, content: VERIFY_SKILL_CONTENT },
  { entry: SIMPLIFY_SKILL_ENTRY, content: SIMPLIFY_SKILL_CONTENT },
  { entry: DEBUG_SKILL_ENTRY, content: DEBUG_SKILL_CONTENT },
  { entry: BATCH_SKILL_ENTRY, content: BATCH_SKILL_CONTENT },
  { entry: LOOP_SKILL_ENTRY, content: LOOP_SKILL_CONTENT },
  {
    entry: SKILL_CREATOR_SKILL_ENTRY,
    content: SKILL_CREATOR_SKILL_CONTENT,
    resources: SKILL_CREATOR_RESOURCES
  },
  {
    entry: SKILL_INSTALLER_SKILL_ENTRY,
    content: SKILL_INSTALLER_SKILL_CONTENT,
    resources: SKILL_INSTALLER_RESOURCES
  }
]

const CONTENT_BY_KEY = new Map<string, string>()
const RESOURCES_BY_KEY = new Map<string, Readonly<Record<string, string>>>()

for (const item of CURATED_BUNDLED_SKILLS) {
  const nameKey = item.entry.name.toLowerCase()
  const pathKey = item.entry.skillPath.toLowerCase()
  const dirKey = `<bundled>:${nameKey}`
  CONTENT_BY_KEY.set(nameKey, item.content)
  CONTENT_BY_KEY.set(pathKey, item.content)
  CONTENT_BY_KEY.set(dirKey, item.content)
  if (item.resources !== undefined) {
    RESOURCES_BY_KEY.set(nameKey, item.resources)
    RESOURCES_BY_KEY.set(pathKey, item.resources)
    RESOURCES_BY_KEY.set(dirKey, item.resources)
  }
}

export function getCuratedBundledSkills(): ReadonlyArray<DiscoveredSkillEntry> {
  return CURATED_BUNDLED_SKILLS.map((item) => item.entry)
}

export function getCuratedBundledSkillContent(nameOrPath: string): string | undefined {
  const normalized = nameOrPath.trim().toLowerCase()
  if (normalized.length === 0) return undefined
  return CONTENT_BY_KEY.get(normalized)
}

export function getCuratedBundledSkillResources(
  nameOrPath: string
): Readonly<Record<string, string>> | undefined {
  const normalized = nameOrPath.trim().toLowerCase()
  if (normalized.length === 0) return undefined
  return RESOURCES_BY_KEY.get(normalized)
}

function normalizeSafeBundledResourcePath(resourcePath: string): string | undefined {
  const trimmed = resourcePath.trim()
  if (trimmed.length === 0 || trimmed.includes("\0")) return undefined
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    /^[A-Za-z]:/.test(trimmed) ||
    /%(?:2e|2f|5c|00)/i.test(trimmed)
  ) {
    return undefined
  }
  const withoutLeadingDotSlash = trimmed.startsWith("./") ? trimmed.slice(2) : trimmed
  if (withoutLeadingDotSlash.length === 0 || withoutLeadingDotSlash.includes("\\")) {
    return undefined
  }
  const segments = withoutLeadingDotSlash.split("/")
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === ".." || seg.includes("..")) {
      return undefined
    }
  }
  return segments.join("/")
}

export function getCuratedBundledSkillResource(
  nameOrPath: string,
  resourcePath: string
): string | undefined {
  const resources = getCuratedBundledSkillResources(nameOrPath)
  if (!resources) return undefined
  const safePath = normalizeSafeBundledResourcePath(resourcePath)
  if (!safePath) return undefined
  return Object.hasOwn(resources, safePath) ? resources[safePath] : undefined
}

export {
  BATCH_SKILL_CONTENT,
  BATCH_SKILL_ENTRY,
  BATCH_SKILL_NAME,
  BATCH_SKILL_PATH,
  DEBUG_SKILL_CONTENT,
  DEBUG_SKILL_ENTRY,
  DEBUG_SKILL_NAME,
  DEBUG_SKILL_PATH,
  LOOP_SKILL_CONTENT,
  LOOP_SKILL_ENTRY,
  LOOP_SKILL_NAME,
  LOOP_SKILL_PATH,
  SIMPLIFY_SKILL_CONTENT,
  SIMPLIFY_SKILL_ENTRY,
  SIMPLIFY_SKILL_NAME,
  SIMPLIFY_SKILL_PATH,
  SKILL_CREATOR_FRONTMATTER_CHECKLIST_MD,
  SKILL_CREATOR_OPENAI_YAML_SCHEMA_MD,
  SKILL_CREATOR_RESOURCES,
  SKILL_CREATOR_SKILL_CONTENT,
  SKILL_CREATOR_SKILL_DESCRIPTION,
  SKILL_CREATOR_SKILL_ENTRY,
  SKILL_CREATOR_SKILL_NAME,
  SKILL_CREATOR_SKILL_PATH,
  SKILL_INSTALLER_RESOURCES,
  SKILL_INSTALLER_SECURITY_AUDIT_CHECKLIST_MD,
  SKILL_INSTALLER_SKILL_CONTENT,
  SKILL_INSTALLER_SKILL_DESCRIPTION,
  SKILL_INSTALLER_SKILL_ENTRY,
  SKILL_INSTALLER_SKILL_NAME,
  SKILL_INSTALLER_SKILL_PATH,
  SKILL_SLUG_REGEX,
  VERIFY_SKILL_CONTENT,
  VERIFY_SKILL_ENTRY,
  VERIFY_SKILL_NAME,
  VERIFY_SKILL_PATH,
  auditStagedSkillDirectory,
  isValidSkillSlug,
  parseGitHubSkillSpec,
  resolveSafeSkillInstallTarget,
  scanSkillMarkdownDirectives
}

export type {
  GitHubSkillSpecErrorReason,
  GitHubSkillSpecParseResult,
  ResolveSkillInstallTargetOptions,
  SkillDynamicDirective,
  SkillInstallScope,
  SkillInstallTargetErrorReason,
  SkillInstallTargetResult,
  StagedScriptEntry,
  StagedSkillSecurityAudit
}
