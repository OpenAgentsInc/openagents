import type {
  PsionicPluginSnapshot,
  PsionicSkillSummary,
} from "./hostClient.ts";
import {
  EXECUTION_STRATEGY_OPTIONS,
  type ExecutionStrategyId,
  type PermissionModeId,
  type PsionicMobilePrefs,
  type ReasoningEffortId,
} from "./psionicPrefs.ts";

export type PsionicSettingsTab = "Session" | "Profile" | "Plugins" | "Skills";

export const SETTINGS_TABS: ReadonlyArray<PsionicSettingsTab> = [
  "Session",
  "Profile",
  "Plugins",
  "Skills",
];

export const BUDGET_PRESETS: ReadonlyArray<number> = [10, 25, 50, 100, 250];

export type PsionicSettingsPickerKey =
  | null
  | "model"
  | "permission"
  | "effort"
  | "strategy"
  | "workspace"
  | "profile"
  | "budget";

export interface PsionicSessionPatch {
  readonly model?: string;
  readonly permissionMode?: PermissionModeId;
  readonly reasoningEffort?: ReasoningEffortId;
  readonly executionStrategy?: ExecutionStrategyId;
}

export type PsionicPluginItem = PsionicPluginSnapshot["plugins"][number];

/**
 * Collects unique available models in display order, always falling back to
 * `psionic/zeratul` if no models are reported by the session, host, or prefs.
 */
export function collectAvailableModels(input: {
  readonly activeSessionModels?: ReadonlyArray<string> | null;
  readonly activeSessionModel?: string | null;
  readonly capabilityModels?: ReadonlyArray<string> | null;
  readonly defaultModel?: string | null;
}): string[] {
  const set = new Set<string>();
  for (const m of input.activeSessionModels ?? []) set.add(m);
  for (const m of input.capabilityModels ?? []) set.add(m);
  if (input.activeSessionModel) set.add(input.activeSessionModel);
  if (input.defaultModel) set.add(input.defaultModel);
  if (set.size === 0) set.add("psionic/zeratul");
  return Array.from(set);
}

/**
 * Maps a session settings patch into the persisted `PsionicMobilePrefs` partial update.
 */
export function buildSessionPrefsPatch(patch: PsionicSessionPatch): Partial<PsionicMobilePrefs> {
  return {
    ...(patch.model ? { defaultModel: patch.model } : {}),
    ...(patch.permissionMode ? { defaultPermissionMode: patch.permissionMode } : {}),
    ...(patch.reasoningEffort ? { defaultReasoningEffort: patch.reasoningEffort } : {}),
    ...(patch.executionStrategy ? { executionStrategy: patch.executionStrategy } : {}),
  };
}

/**
 * Maps a session settings patch into the payload sent to `configureHostSession`.
 * `"auto"` execution strategy is omitted so the daemon uses its default routing.
 */
export function buildHostSessionConfigPatch(patch: PsionicSessionPatch): {
  readonly model?: string;
  readonly permissionMode?: PermissionModeId;
  readonly reasoningEffort?: ReasoningEffortId;
  readonly executionStrategy?: Exclude<ExecutionStrategyId, "auto">;
} {
  return {
    ...(patch.model ? { model: patch.model } : {}),
    ...(patch.permissionMode ? { permissionMode: patch.permissionMode } : {}),
    ...(patch.reasoningEffort ? { reasoningEffort: patch.reasoningEffort } : {}),
    ...(patch.executionStrategy && patch.executionStrategy !== "auto"
      ? { executionStrategy: patch.executionStrategy }
      : {}),
  };
}

/**
 * Filters Psionic plugins case-insensitively across title, pluginId, and description.
 */
export function filterPsionicPlugins(
  plugins: ReadonlyArray<PsionicPluginItem>,
  query: string,
): ReadonlyArray<PsionicPluginItem> {
  const q = query.trim().toLowerCase();
  if (!q) return plugins;
  return plugins.filter(
    (p) =>
      p.title.toLowerCase().includes(q) ||
      p.pluginId.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q),
  );
}

/**
 * Filters Psionic skills case-insensitively across name and description.
 */
export function filterPsionicSkills(
  skills: ReadonlyArray<PsionicSkillSummary>,
  query: string,
): ReadonlyArray<PsionicSkillSummary> {
  const q = query.trim().toLowerCase();
  if (!q) return skills;
  return skills.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      (s.description ?? "").toLowerCase().includes(q),
  );
}

export function resolveExecutionStrategyLabel(strategy: ExecutionStrategyId): string {
  return EXECUTION_STRATEGY_OPTIONS.find((o) => o.id === strategy)?.label ?? "Auto";
}
