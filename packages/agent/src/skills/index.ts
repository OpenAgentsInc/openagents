/**
 * Shared `@openagentsinc/agent` Skills core barrel.
 *
 * Safe for direct subpath import (`@openagentsinc/agent/skills/index.ts`) from
 * `local-psionic` builds — pulls zero cloud/BYOK/remote dependencies.
 */
export {
  MAX_SCAN_DEPTH,
  MAX_SKILLS_DIRS_PER_ROOT,
  discoverAllSkills,
  discoverSkills,
  discoverSkillsWithReport,
  matchesSkillPaths,
  matchesWorkspaceGlob,
  parseSkillFile,
  type DiscoverSkillsOptions,
  type ParseSkillFileMeta
} from "./discovery.ts"
export {
  resolveSkillEnabled,
  type SkillEnablementTarget
} from "./enablement.ts"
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
  safeRealpathSync,
  type PluginSkillRootInput,
  type ProjectRootWalkOptions,
  type ResolveSkillRootsOptions,
  type ResolvedSkillRoot
} from "./roots.ts"
export {
  normalizeFrontmatterBoolean,
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  parseSkillSidecar,
  parseYamlFrontmatter,
  resolveEffectiveDisableModelInvocation,
  splitTopLevelYaml,
  type ParseSkillSidecarResult
} from "./sidecar.ts"
export type {
  DiscoveredSkillEntry,
  ParsedYamlFrontmatter,
  SkillContextMode,
  SkillDiagnostic,
  SkillDiscoveryResult,
  SkillEnableRule,
  SkillInterfaceMetadata,
  SkillMetadata,
  SkillPolicyMetadata,
  SkillScope,
  SkillSidecarMetadata,
  SkillSource,
  SkillToolDependency,
  SkillsSettings
} from "./types.ts"
export {
  DEFAULT_MAX_SKILL_FS_WATCHERS,
  DEFAULT_SKILLS_WATCHER_DEBOUNCE_MS,
  MIN_SKILLS_WATCHER_DEBOUNCE_MS,
  SkillConfigWriteError,
  SkillsRegistry,
  SkillsRegistryService,
  SkillsWatcher,
  buildSkillsCacheKey,
  canonicalizeSkillRootPath,
  createSkillsRegistry,
  createSkillsWatcher,
  loadLayeredSkillsSettings,
  makeSkillsRegistryLayer,
  makeSkillsRegistryService,
  makeSkillsWatcherScoped,
  normalizeExtraSkillRoots,
  resolveSkillSettingsFilePath,
  resolveSkillUserConfigDir,
  toSkillSummary,
  writeSkillConfigRule,
  type LoadLayeredSkillsSettingsOptions,
  type SetSkillExtraRootsInput,
  type SetSkillExtraRootsResult,
  type SkillConfigScope,
  type SkillSummary,
  type SkillsChangedEvent,
  type SkillsListInput,
  type SkillsListResult,
  type SkillsRegistryOptions,
  type SkillsRegistryServiceShape,
  type SkillsWatcherOptions,
  type WriteSkillConfigRuleInput,
  type WriteSkillConfigRuleResult
} from "./watcher.ts"
