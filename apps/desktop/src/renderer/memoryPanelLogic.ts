import type {
  MemoryCategory,
  MemoryRecord,
  MemoryScope,
} from "@openagentsinc/app-contracts";
import { detectSecrets } from "@openagentsinc/shared/app";

export const MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  "preference",
  "project",
  "work",
  "fact",
] as const;

export type MemoryCategoryFilter = "all" | MemoryCategory;

export const MEMORY_FILTER_TABS: readonly {
  readonly id: MemoryCategoryFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "All" },
  { id: "preference", label: "Preferences" },
  { id: "project", label: "Projects" },
  { id: "work", label: "Work" },
  { id: "fact", label: "Facts" },
] as const;

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>(MEMORY_CATEGORIES);
export const MAX_MEMORY_TEXT_LENGTH = 2_000;

export interface NewMemoryFormInput {
  readonly category: MemoryCategory;
  readonly text: string;
  readonly scope?: MemoryScope;
}

export type NewMemoryValidationResult =
  | {
      readonly ok: true;
      readonly value: {
        readonly category: MemoryCategory;
        readonly text: string;
        readonly scope: MemoryScope;
      };
    }
  | { readonly ok: false; readonly error: string };

export function formatMemoryCategory(category: MemoryCategory): string {
  switch (category) {
    case "preference":
      return "Preference";
    case "project":
      return "Project";
    case "work":
      return "Work";
    case "fact":
      return "Fact";
  }
}

export function formatMemoryScope(scope: MemoryScope): string {
  const trimmed = scope.trim();
  if (trimmed === "global") return "Global";
  if (trimmed.startsWith("agent:")) {
    const name = trimmed.slice("agent:".length).trim();
    return name ? `Agent · ${name}` : "Agent";
  }
  if (trimmed.startsWith("project:")) {
    const name = trimmed.slice("project:".length).trim();
    return name ? `Project · ${name}` : "Project";
  }
  return trimmed || "Global";
}

export function formatMemoryUpdatedAt(
  updatedAt: number,
  nowMs: number = Date.now(),
): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
  const deltaMs = Math.max(0, nowMs - updatedAt);
  const mins = Math.floor(deltaMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(updatedAt).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function sortMemoryRecords(
  items: readonly MemoryRecord[],
): readonly MemoryRecord[] {
  return items
    .filter((item) => item.deletedAt === undefined)
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function filterMemoryRecords(
  items: readonly MemoryRecord[],
  category: MemoryCategoryFilter = "all",
  query: string = "",
): readonly MemoryRecord[] {
  const sorted = sortMemoryRecords(items);
  const normalizedQuery = query.trim().toLowerCase();
  return sorted.filter((item) => {
    if (category !== "all" && item.category !== category) {
      return false;
    }
    if (!normalizedQuery) return true;
    const haystack = [
      item.text,
      formatMemoryCategory(item.category),
      formatMemoryScope(item.scope),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export function validateNewMemoryForm(
  input: NewMemoryFormInput,
): NewMemoryValidationResult {
  if (!VALID_MEMORY_CATEGORIES.has(input.category)) {
    return { ok: false, error: "Select a valid memory category." };
  }

  const text = input.text.replace(/\r\n/g, "\n").trim();
  if (!text) {
    return { ok: false, error: "Memory content is required." };
  }
  if (text.length > MAX_MEMORY_TEXT_LENGTH) {
    return {
      ok: false,
      error: `Memory must be ${MAX_MEMORY_TEXT_LENGTH} characters or fewer.`,
    };
  }
  const detected = detectSecrets(text);
  if (detected.length > 0) {
    return {
      ok: false,
      error: `Remove sensitive credentials (${detected[0]!.label}) before saving to memory.`,
    };
  }

  const rawScope = (input.scope ?? "global").trim();
  let scope: MemoryScope;
  if (rawScope === "global" || rawScope === "") {
    scope = "global";
  } else if (
    (rawScope.startsWith("agent:") && rawScope.length > "agent:".length) ||
    (rawScope.startsWith("project:") && rawScope.length > "project:".length)
  ) {
    scope = rawScope as MemoryScope;
  } else {
    return { ok: false, error: "Invalid memory scope." };
  }

  return {
    ok: true,
    value: { category: input.category, text, scope },
  };
}
