import type { AgyEffortLevel, AgyModelInfo } from "@openagentsinc/app-contracts";

export interface AgyModelFamily {
  readonly familyId: string;
  readonly label: string;
  readonly efforts: readonly AgyEffortLevel[];
  readonly variantByEffort: Partial<Record<AgyEffortLevel, string>>;
  readonly defaultEffort: AgyEffortLevel;
}

export const EFFORT_ORDER: readonly AgyEffortLevel[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const EFFORT_LABELS: Record<AgyEffortLevel, string> = {
  none: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;
const LABEL_SUFFIX_RE = /\s*\((?:None|Off|Low|Medium|High|Extra High|Max)\)\s*$/i;

export const DEFAULT_AGY_MODEL_ID = "gemini-4-neon";
export const DEFAULT_AGY_EFFORT: AgyEffortLevel = "medium";

export function isAntigravityAgentId(agentId?: string | null): boolean {
  return agentId === "antigravity" || Boolean(agentId && agentId.startsWith("antigravity:"));
}

export const DEFAULT_AGY_FAMILY: AgyModelFamily = {
  familyId: DEFAULT_AGY_MODEL_ID,
  label: "Gemini Neon",
  efforts: ["low", "medium", "high", "xhigh"],
  variantByEffort: {
    low: "gemini-4-neon-low",
    medium: "gemini-4-neon-medium",
    high: "gemini-4-neon-high",
    xhigh: "gemini-4-neon-xhigh",
  },
  defaultEffort: DEFAULT_AGY_EFFORT,
};

/**
 * Excludes Argon, Hydrogen, and any model generation < 4 from the model picker.
 */
export function isAllowedPickerModel(id: string, label: string): boolean {
  const combined = `${id} ${label}`.toLowerCase();
  if (combined.includes("argon") || combined.includes("hydrogen")) return false;
  if (/\bgemini[-_\s]*[1-3](?:\.\d+)?\b/i.test(combined)) return false;
  if (id.toLowerCase() === "gemini-pro-orchestrator") return false;
  if (/\b(?:claude|gpt|glm|qwen|deepseek)[-_\s]*(?:v)?[1-3](?:\.\d+)?\b/i.test(combined)) return false;
  return true;
}

/**
 * Groups flat model entries (e.g. `gemini-4-neon-high`, `gemini-4-neon-medium`)
 * into clean model families with supported thinking/effort levels, filtering out
 * Argon, Hydrogen, and <4 models, and placing Gemini Neon first as default.
 */
export function groupAgyModels(
  models: readonly AgyModelInfo[],
  agentId = "antigravity",
): readonly AgyModelFamily[] {
  const familyMap = new Map<
    string,
    {
      label: string;
      efforts: Set<AgyEffortLevel>;
      variantByEffort: Partial<Record<AgyEffortLevel, string>>;
    }
  >();

  for (const model of models) {
    if (!isAllowedPickerModel(model.id, model.label)) continue;

    const match = model.id.match(SUFFIX_RE);
    if (match && match[1]) {
      const effort = match[1].toLowerCase() as AgyEffortLevel;
      const familyId = model.id.slice(0, -match[0].length);
      const label = model.label.replace(LABEL_SUFFIX_RE, "").trim() || familyId;
      const existing = familyMap.get(familyId);
      if (existing) {
        existing.efforts.add(effort);
        existing.variantByEffort[effort] = model.id;
      } else {
        familyMap.set(familyId, {
          label,
          efforts: new Set<AgyEffortLevel>([effort]),
          variantByEffort: { [effort]: model.id },
        });
      }
    } else {
      const existing = familyMap.get(model.id);
      if (!existing) {
        familyMap.set(model.id, {
          label: model.label || model.id,
          efforts: new Set<AgyEffortLevel>(["low", "medium", "high"]),
          variantByEffort: {},
        });
      }
    }
  }

  const families: AgyModelFamily[] = [];
  for (const [familyId, entry] of familyMap.entries()) {
    const sortedEfforts = EFFORT_ORDER.filter((e) => entry.efforts.has(e));
    const defaultEffort: AgyEffortLevel = sortedEfforts.includes("medium")
      ? "medium"
      : sortedEfforts.includes("high")
        ? "high"
        : (sortedEfforts[0] ?? "medium");
    families.push({
      familyId,
      label: entry.label,
      efforts: sortedEfforts,
      variantByEffort: entry.variantByEffort,
      defaultEffort,
    });
  }

  if (isAntigravityAgentId(agentId)) {
    if (families.length === 0) {
      return [DEFAULT_AGY_FAMILY];
    }
    // Pin Gemini Neon at the top as default, followed by Carbon & Helium.
    const priority = (id: string) =>
      id === "gemini-4-neon" ? 0 : id === "gemini-4-carbon" ? 1 : id === "gemini-helium" ? 2 : 10;
    families.sort((a, b) => priority(a.familyId) - priority(b.familyId));
    return families;
  }

  return families.length > 0 ? families : [DEFAULT_AGY_FAMILY];
}

/**
 * Resolves the concrete `--model` and `--effort` flags for a selected family + thinking level.
 */
export function resolveAgyCliSelection(
  families: readonly AgyModelFamily[],
  familyId: string,
  effort: AgyEffortLevel,
): { readonly model?: string | undefined; readonly effort?: AgyEffortLevel | undefined } {
  const family =
    families.find((f) => f.familyId === familyId) ??
    families.find((f) => f.familyId === DEFAULT_AGY_MODEL_ID) ??
    families[0] ??
    DEFAULT_AGY_FAMILY;

  const exactVariant = family.variantByEffort[effort];
  if (exactVariant) {
    return { model: exactVariant, effort };
  }
  return { model: family.familyId || undefined, effort };
}

/**
 * Computes bar count and filled bars for the rising `EffortGlyph` icon.
 */
export function computeEffortBars(
  efforts: readonly AgyEffortLevel[],
  activeEffort: AgyEffortLevel,
): { readonly count: number; readonly filled: number } {
  const nonOff = efforts.filter((e) => e !== "none");
  const count = Math.max(2, Math.min(nonOff.length, 5));
  if (activeEffort === "none") return { count, filled: 0 };
  const idx = nonOff.indexOf(activeEffort);
  if (idx < 0) return { count, filled: Math.ceil(count / 2) };
  return { count, filled: Math.min(count, idx + 1) };
}
