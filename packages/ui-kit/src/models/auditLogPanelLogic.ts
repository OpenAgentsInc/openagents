import type {
  AutopilotAuditAction,
  AutopilotAuditEntry,
} from "@openagentsinc/app-contracts";
import type { AuditStatusFilter } from "../contracts/index.ts";

export type { AuditStatusFilter };

export const DEFAULT_AUDIT_LIMIT = 30;

export function formatAuditActionLabel(action: AutopilotAuditAction): string {
  switch (action) {
    case "routine.run":
      return "Routine run";
    case "routine.skipped_gate":
      return "Gate skipped";
    case "routine.failed":
      return "Routine failed";
    case "morning_brief.dispatched":
      return "Morning Brief";
    case "memory.upsert":
      return "Memory saved";
    case "memory.delete":
      return "Memory deleted";
    case "persona.upsert":
      return "Persona updated";
    case "persona.delete":
      return "Persona deleted";
    case "secret.saved":
      return "Secret saved";
    case "config.updated":
      return "Config updated";
    case "storage.recovered":
      return "Storage recovered";
  }
}

export function formatAuditTimestamp(
  timestamp: string,
  nowMs: number = Date.now(),
): string {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return "";
  const deltaMs = Math.max(0, nowMs - ms);
  const mins = Math.floor(deltaMs / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function filterAuditEntries(
  entries: readonly AutopilotAuditEntry[],
  status: AuditStatusFilter = "all",
  limit?: number,
): readonly AutopilotAuditEntry[] {
  const filtered =
    status === "all"
      ? entries.slice()
      : entries.filter((entry) => entry.status === status);
  filtered.sort((a, b) => {
    const aMs = Date.parse(a.timestamp);
    const bMs = Date.parse(b.timestamp);
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });
  return limit !== undefined && limit >= 0 ? filtered.slice(0, limit) : filtered;
}
