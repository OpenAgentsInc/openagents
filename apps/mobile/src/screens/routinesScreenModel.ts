import type {
  AgentPersonaRecord,
  MemoryCategory,
  MemoryRecord,
  PairedHostRecord,
  RoutineRecord,
  RoutineRunStatus,
} from "@openagentsinc/app-contracts";
import {
  isPresetInstalled,
  ROUTINE_PRESETS,
  type RoutinePreset,
} from "@openagentsinc/shared/app";
import type { AssistantSyncFailure } from "../host/assistantSync.ts";

export interface OfflineNotice {
  readonly message: string;
  readonly tone: "muted" | "warn" | "danger";
}

const MEMORY_CATEGORY_LABELS: Readonly<Record<MemoryCategory, string>> = {
  preference: "Preference",
  project: "Project",
  work: "Work",
  fact: "Fact",
};

const RUN_STATUS_LABELS: Readonly<Record<RoutineRunStatus, string>> = {
  succeeded: "Ran",
  "skipped-gate": "Skipped",
  "awaiting-approval": "Needs approval",
  failed: "Failed",
};

/**
 * Returns active (non-deleted) routines sorted with enabled routines first,
 * then alphabetically by title for a calm, stable list order.
 */
export function sortRoutinesForDisplay(
  routines: readonly RoutineRecord[],
): readonly RoutineRecord[] {
  return routines
    .filter((r) => r.deletedAt === undefined)
    .slice()
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const titleCmp = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
      if (titleCmp !== 0) return titleCmp;
      return a.id.localeCompare(b.id);
    });
}

/**
 * Returns active (non-deleted) memory records sorted newest-first by `updatedAt`.
 */
export function sortMemoriesForDisplay(
  memories: readonly MemoryRecord[],
): readonly MemoryRecord[] {
  return memories
    .filter((m) => m.deletedAt === undefined)
    .slice()
    .sort((a, b) => {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.id.localeCompare(b.id);
    });
}

/**
 * Returns active (non-deleted) synced personas sorted with pinned personas first,
 * then newest-first by `updatedAt`.
 */
export function sortSyncedPersonas(
  personas: readonly AgentPersonaRecord[],
): readonly AgentPersonaRecord[] {
  return personas
    .filter((p) => p.deletedAt === undefined)
    .slice()
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return a.id.localeCompare(b.id);
    });
}

/**
 * Filters canonical `ROUTINE_PRESETS` down to presets not yet installed in `routines`.
 */
export function getUninstalledPresets(
  routines: readonly RoutineRecord[],
  presets: readonly RoutinePreset[] = ROUTINE_PRESETS,
): readonly RoutinePreset[] {
  return presets.filter((preset) => !isPresetInstalled(preset, routines));
}

/**
 * Formats a compact relative timestamp (`just now`, `5m ago`, `2h ago`, `3d ago`).
 */
export function formatRelativeTime(timestampMs: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const deltaSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (deltaSec < 60) return "just now";
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `${deltaMin}m ago`;
  const deltaHours = Math.floor(deltaMin / 60);
  if (deltaHours < 24) return `${deltaHours}h ago`;
  const deltaDays = Math.floor(deltaHours / 24);
  return `${deltaDays}d ago`;
}

/**
 * Formats a concise single-line subtitle for a routine row:
 * cron schedule + optional last-run status and relative timestamp.
 */
export function formatRoutineSubtitle(
  routine: Pick<RoutineRecord, "cronExpression" | "lastRunStatus" | "lastRunAt">,
  nowMs: number = Date.now(),
): string {
  const cron = routine.cronExpression.trim();
  if (!routine.lastRunStatus) return cron;
  const statusLabel = RUN_STATUS_LABELS[routine.lastRunStatus];
  if (routine.lastRunAt != null && Number.isFinite(routine.lastRunAt) && routine.lastRunAt > 0) {
    const rel = formatRelativeTime(routine.lastRunAt, nowMs);
    return rel ? `${cron} · ${statusLabel} ${rel}` : `${cron} · ${statusLabel}`;
  }
  return `${cron} · ${statusLabel}`;
}

/**
 * Formats a concise single-line subtitle for a memory row:
 * human-readable category + optional relative timestamp.
 */
export function formatMemorySubtitle(
  memory: Pick<MemoryRecord, "category" | "updatedAt">,
  nowMs: number = Date.now(),
): string {
  const category = MEMORY_CATEGORY_LABELS[memory.category] ?? "Fact";
  const rel = formatRelativeTime(memory.updatedAt, nowMs);
  return rel ? `${category} · ${rel}` : category;
}

const MAX_PERSONA_SUMMARY_CHARS = 80;

/**
 * Formats a concise single-line subtitle for a synced persona row:
 * plain monochrome `"Active"` prefix when pinned + compact instruction summary.
 */
export function formatPersonaSubtitle(
  persona: Pick<AgentPersonaRecord, "pinned" | "role" | "instructions">,
): string {
  const rawSummary = persona.instructions.trim() || persona.role.trim();
  const normalized = rawSummary.replace(/\s+/g, " ");
  const summary =
    normalized.length > MAX_PERSONA_SUMMARY_CHARS
      ? `${normalized.slice(0, MAX_PERSONA_SUMMARY_CHARS - 1).trimEnd()}…`
      : normalized;

  if (persona.pinned) {
    return summary ? `Active · ${summary}` : "Active";
  }
  return summary || "No instructions";
}

/**
 * Resolves a quiet, consumer-friendly notice when Desktop is unpaired or unreachable.
 * Returns `null` when paired and healthy (silent success per DESIGN_GUIDE.md).
 */
export function resolveOfflineNotice(params: {
  readonly host: PairedHostRecord | null;
  readonly error: AssistantSyncFailure | null;
  readonly hasCachedData: boolean;
}): OfflineNotice | null {
  const cacheSuffix = params.hasCachedData ? " Showing cached data." : "";

  if (!params.host) {
    return {
      message: `Pair your Mac to sync Autopilot routines and memory.${cacheSuffix}`,
      tone: "muted",
    };
  }

  if (!params.error) {
    return null;
  }

  if (params.error.unauthorized) {
    return {
      message: `Desktop session expired. Re-pair your Mac to resume sync.${cacheSuffix}`,
      tone: "danger",
    };
  }

  if (params.error.code === "NOT_PAIRED") {
    return {
      message: `Pair your Mac to sync Autopilot routines and memory.${cacheSuffix}`,
      tone: "muted",
    };
  }

  if (params.error.offline) {
    return {
      message: `Desktop is offline.${cacheSuffix}`,
      tone: "warn",
    };
  }

  return {
    message: `Couldn't reach Desktop.${cacheSuffix}`,
    tone: "warn",
  };
}
