import { getPlatformBridge } from "@openagentsinc/app-contracts";

export type PermissionModeId =
  | "bypassPermissions"
  | "acceptEdits"
  | "plan"
  | "ask"
  | "manual"
  | "dontAsk";

export type ReasoningEffortId = "auto" | "off" | "low" | "medium" | "high" | "xhigh";

export type ExecutionStrategyId = "auto" | "kv-append" | "zeratul-crafted";

export type DayToDayProfileId = "frugal" | "balanced" | "max_speed";

export interface PermissionModeOption {
  readonly id: PermissionModeId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const PERMISSION_MODE_OPTIONS: ReadonlyArray<PermissionModeOption> = [
  {
    id: "bypassPermissions",
    label: "Allow all",
    shortLabel: "Allow all",
    description: "Default Psionic Code mode — runs tools and edits without approval prompts.",
  },
  {
    id: "acceptEdits",
    label: "Auto-edit",
    shortLabel: "Auto-edit",
    description: "Auto-approves file edits; prompts for shell commands.",
  },
  {
    id: "plan",
    label: "Plan",
    shortLabel: "Plan",
    description: "Read-only research and planning before mutating workspace files.",
  },
  {
    id: "ask",
    label: "Ask",
    shortLabel: "Ask",
    description: "Prompts before edits and shell tool calls.",
  },
  {
    id: "manual",
    label: "Manual",
    shortLabel: "Manual",
    description: "Strict approval gate for every mutating action.",
  },
  {
    id: "dontAsk",
    label: "Don't Ask",
    shortLabel: "Don't Ask",
    description: "Denies unapproved actions silently without interrupting.",
  },
];

export interface ReasoningEffortOption {
  readonly id: ReasoningEffortId;
  readonly label: string;
  readonly description: string;
}

export const REASONING_EFFORT_OPTIONS: ReadonlyArray<ReasoningEffortOption> = [
  { id: "auto", label: "Auto", description: "Adaptive thinking budget chosen by Psionic Code." },
  { id: "off", label: "Off", description: "Minimal latency, skips extended reasoning tokens." },
  { id: "low", label: "Low", description: "Light reasoning for fast edits and quick questions." },
  { id: "medium", label: "Medium", description: "Balanced reasoning for everyday coding tasks." },
  { id: "high", label: "High", description: "Deep multi-step reasoning for refactors and debugging." },
  { id: "xhigh", label: "Max", description: "Maximum thinking depth for hard architecture problems." },
];

export interface ExecutionStrategyOption {
  readonly id: ExecutionStrategyId;
  readonly label: string;
  readonly description: string;
}

export const EXECUTION_STRATEGY_OPTIONS: ReadonlyArray<ExecutionStrategyOption> = [
  { id: "auto", label: "Auto", description: "Let Psionic Code choose the optimal engine path." },
  { id: "kv-append", label: "KV Append", description: "Prefix-cached linear KV turn execution." },
  { id: "zeratul-crafted", label: "Zeratul Crafted", description: "3-tier System-1/1.5/2 Zeratul routing." },
];

export interface DayToDayProfileOption {
  readonly id: DayToDayProfileId;
  readonly label: string;
  readonly description: string;
}

export const DAYTODAY_PROFILE_OPTIONS: ReadonlyArray<DayToDayProfileOption> = [
  { id: "frugal", label: "Frugal", description: "Maximizes local S1/S1.5 execution; lowest escalation." },
  { id: "balanced", label: "Balanced", description: "Default local-first with targeted S2 escalation." },
  { id: "max_speed", label: "Max-Speed", description: "Fastest turnaround with higher escalation headroom." },
];

export interface PsionicMobilePrefs {
  readonly defaultModel: string;
  readonly defaultCwd: string;
  readonly defaultPermissionMode: PermissionModeId;
  readonly defaultReasoningEffort: ReasoningEffortId;
  readonly executionStrategy: ExecutionStrategyId;
  readonly showThinking: boolean;
  readonly verboseTranscript: boolean;
  readonly collapsedReadGroups: boolean;
  readonly showTokenSpeed: boolean;
  readonly codeWrap: boolean;
  readonly reducedMotion: boolean;
}

export const DEFAULT_PSIONIC_PREFS: PsionicMobilePrefs = {
  defaultModel: "psionic/zeratul",
  defaultCwd: "",
  defaultPermissionMode: "bypassPermissions",
  defaultReasoningEffort: "auto",
  executionStrategy: "kv-append",
  showThinking: true,
  verboseTranscript: false,
  collapsedReadGroups: true,
  showTokenSpeed: true,
  codeWrap: true,
  reducedMotion: false,
};

const PREFS_KEY = "openagents.psionic_prefs.v1";

export function formatPermissionModeLabel(mode: string | undefined): string {
  const norm = (mode ?? "").trim();
  const hit = PERMISSION_MODE_OPTIONS.find((m) => m.id === norm);
  if (hit) return hit.label;
  if (norm === "auto") return "Auto";
  return "Allow all";
}

export function formatReasoningEffortLabel(effort: string | undefined): string {
  const norm = (effort ?? "auto").trim().toLowerCase();
  const hit = REASONING_EFFORT_OPTIONS.find((e) => e.id === norm);
  return hit ? hit.label : "Auto";
}

export function formatDayToDayProfileLabel(profile: string | undefined): string {
  const norm = (profile ?? "balanced").trim().toLowerCase();
  const hit = DAYTODAY_PROFILE_OPTIONS.find((p) => p.id === norm);
  return hit ? hit.label : "Balanced";
}

export function formatModelDisplayName(modelId: string): string {
  const clean = modelId.trim();
  if (!clean) return "Zeratul";
  if (clean === "psionic/zeratul") return "Zeratul (3-Tier)";
  if (clean === "local/pq4a" || clean === "psionic/pq4a") return "PQ4A (Local)";
  if (clean === "local/muse-glimmer-1.5" || clean === "muse-glimmer-1.5") return "Muse Glimmer 1.5";
  if (clean === "local/nemotron-decision-8b" || clean === "nemotron-decision-8b") {
    return "Nemotron Decision 8B";
  }
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

export interface PsionicPrefsStorage {
  readonly getSecureItem: (key: string) => string | undefined;
  readonly setSecureItem: (key: string, value: string) => void;
}

export function loadPsionicPrefs(storage?: PsionicPrefsStorage | null): PsionicMobilePrefs {
  try {
    const raw = (storage ?? getPlatformBridge())?.getSecureItem(PREFS_KEY);
    if (!raw) return DEFAULT_PSIONIC_PREFS;
    const parsed = JSON.parse(raw) as Partial<PsionicMobilePrefs>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_PSIONIC_PREFS;
    const validPerm = PERMISSION_MODE_OPTIONS.some((m) => m.id === parsed.defaultPermissionMode)
      ? parsed.defaultPermissionMode!
      : DEFAULT_PSIONIC_PREFS.defaultPermissionMode;
    const validEffort = REASONING_EFFORT_OPTIONS.some((e) => e.id === parsed.defaultReasoningEffort)
      ? parsed.defaultReasoningEffort!
      : DEFAULT_PSIONIC_PREFS.defaultReasoningEffort;
    const validStrat = EXECUTION_STRATEGY_OPTIONS.some((s) => s.id === parsed.executionStrategy)
      ? parsed.executionStrategy!
      : DEFAULT_PSIONIC_PREFS.executionStrategy;
    return {
      defaultModel:
        typeof parsed.defaultModel === "string" && parsed.defaultModel.trim().length > 0
          ? parsed.defaultModel.trim()
          : DEFAULT_PSIONIC_PREFS.defaultModel,
      defaultCwd: typeof parsed.defaultCwd === "string" ? parsed.defaultCwd : "",
      defaultPermissionMode: validPerm,
      defaultReasoningEffort: validEffort,
      executionStrategy: validStrat,
      showThinking:
        typeof parsed.showThinking === "boolean"
          ? parsed.showThinking
          : DEFAULT_PSIONIC_PREFS.showThinking,
      verboseTranscript:
        typeof parsed.verboseTranscript === "boolean"
          ? parsed.verboseTranscript
          : DEFAULT_PSIONIC_PREFS.verboseTranscript,
      collapsedReadGroups:
        typeof parsed.collapsedReadGroups === "boolean"
          ? parsed.collapsedReadGroups
          : DEFAULT_PSIONIC_PREFS.collapsedReadGroups,
      showTokenSpeed:
        typeof parsed.showTokenSpeed === "boolean"
          ? parsed.showTokenSpeed
          : DEFAULT_PSIONIC_PREFS.showTokenSpeed,
      codeWrap:
        typeof parsed.codeWrap === "boolean" ? parsed.codeWrap : DEFAULT_PSIONIC_PREFS.codeWrap,
      reducedMotion:
        typeof parsed.reducedMotion === "boolean"
          ? parsed.reducedMotion
          : DEFAULT_PSIONIC_PREFS.reducedMotion,
    };
  } catch {
    return DEFAULT_PSIONIC_PREFS;
  }
}

export function savePsionicPrefs(
  prefs: PsionicMobilePrefs,
  storage?: PsionicPrefsStorage | null,
): void {
  try {
    (storage ?? getPlatformBridge())?.setSecureItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors on unsupported runtimes.
  }
}
