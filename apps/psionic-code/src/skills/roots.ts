/**
 * Stage 1 (`PLG-01`, `#14928`) —Psionic Code Skill Root & Foreign-Source Classifiers.
 *
 * Centralizes detection of foreign data-only skill directories (`.claude`, `.claude-plugin`,
 * `.antigravity`, `.antigravity-plugin`, `.codex`, `.cursor`, `.gemini`, `.opencode`,
 * `.kimi-code`, `.kimi`) and `source === "plugin"` entries so inline `!` shell directives
 * and unquarantined frontmatter `hooks:` never execute on foreign or plugin skills (`R3` #1, `C2-05`, `C2-07`).
 */
import path from "node:path"
import {
  DEFAULT_ADMIN_SKILLS_DIR,
  DEFAULT_PROJECT_ROOT_MARKERS,
  GLOBAL_EXTRA_SKILL_SUBDIRS,
  SKILL_SUBDIRS,
  collectAncestorDirsToGitRoot,
  collectAncestorDirsToProjectRoot,
  expandHomePrefix,
  findEnclosingGitRoot,
  findProjectRoot,
  isFilesystemRoot,
  resolveCandidateSkillRoots,
  safeRealpathSync,
  type PluginSkillRootInput,
  type ProjectRootWalkOptions,
  type ResolveSkillRootsOptions,
  type ResolvedSkillRoot,
  type SkillMetadata
} from "@openagentsinc/agent/skills/index.ts"

export {
  DEFAULT_ADMIN_SKILLS_DIR,
  DEFAULT_PROJECT_ROOT_MARKERS,
  GLOBAL_EXTRA_SKILL_SUBDIRS,
  SKILL_SUBDIRS,
  collectAncestorDirsToGitRoot,
  collectAncestorDirsToProjectRoot,
  expandHomePrefix,
  findEnclosingGitRoot,
  findProjectRoot,
  isFilesystemRoot,
  resolveCandidateSkillRoots,
  safeRealpathSync
}
export type {
  PluginSkillRootInput,
  ProjectRootWalkOptions,
  ResolveSkillRootsOptions,
  ResolvedSkillRoot
}

export const FOREIGN_DOT_DIRECTORY_SEGMENTS: ReadonlySet<string> = new Set([
  ".claude",
  ".claude-plugin",
  ".antigravity",
  ".antigravity-plugin",
  ".codex",
  ".cursor",
  ".gemini",
  ".opencode",
  ".kimi-code",
  ".kimi"
])

export const FOREIGN_COMMAND_SUBDIRS: ReadonlyArray<string> = [
  path.join(".claude", "commands"),
  path.join(".claude-plugin", "commands"),
  path.join(".antigravity", "commands"),
  path.join(".antigravity-plugin", "commands"),
  path.join(".codex", "commands"),
  path.join(".cursor", "commands"),
  path.join(".gemini", "commands"),
  path.join(".opencode", "commands"),
  path.join(".kimi-code", "commands"),
  path.join(".kimi", "commands")
]

/**
 * Returns `true` when `rawPath` (a `sourceDir` or `skillPath`) traverses any foreign
 * extension dot-directory (`.claude`, `.codex`, `.cursor`, `.gemini`, `.opencode`, `.kimi-code`, etc.).
 */
export function hasForeignDotDirectorySegment(rawPath: string | undefined): boolean {
  if (!rawPath || rawPath.trim().length === 0) return false
  const normalized = rawPath.replaceAll("\\", "/")
  for (const seg of normalized.split("/")) {
    if (FOREIGN_DOT_DIRECTORY_SEGMENTS.has(seg.toLowerCase())) {
      return true
    }
  }
  return false
}

/**
 * Returns `true` when a discovered skill originates from `source === "plugin"` OR from any
 * foreign ecosystem dot-directory (`C2-05`, `C2-07`, `R3` #1).
 */
export function isForeignOrPluginSkill(
  skill: Pick<SkillMetadata<unknown>, "source" | "skillPath"> & {
    readonly sourceDir?: string | undefined
  }
): boolean {
  if (skill.source === "plugin") return true
  if (hasForeignDotDirectorySegment(skill.sourceDir)) return true
  if (hasForeignDotDirectorySegment(skill.skillPath)) return true
  return false
}
