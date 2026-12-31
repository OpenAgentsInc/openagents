import type {
  AgentPersonaRecord,
  MemoryCategory,
  MemoryRecord,
  MemoryScope,
  RoutineExecutionTarget,
} from "@openagentsinc/app-contracts";
import { redactSecrets } from "@openagentsinc/shared/app";

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "project",
  "work",
  "fact",
]);

const VALID_HARNESSES = new Set(["psionic-code", "antigravity", "opencode", "droid", "maple"]);

export interface SyncListOptions {
  readonly includeDeleted?: boolean;
  readonly since?: number;
}

export function normalizeSyncListOptions(raw: unknown): SyncListOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const includeDeleted = obj.includeDeleted === true;
  const since =
    typeof obj.since === "number" && Number.isFinite(obj.since) && obj.since >= 0
      ? Math.floor(obj.since)
      : undefined;
  return {
    ...(includeDeleted ? { includeDeleted: true } : {}),
    ...(since !== undefined ? { since } : {}),
  };
}

export function normalizeEntityId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!id || id.length > 200) return null;
  return id;
}

function normalizeMemoryScope(raw: unknown): MemoryScope | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length > 200) return null;
  if (trimmed === "global") return "global";
  if (trimmed.startsWith("agent:") && trimmed.length > "agent:".length) {
    return trimmed as MemoryScope;
  }
  if (trimmed.startsWith("project:") && trimmed.length > "project:".length) {
    return trimmed as MemoryScope;
  }
  return null;
}

function normalizeExecutionTarget(raw: unknown): RoutineExecutionTarget | undefined | null {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "cloud-eve") {
    return { kind: "cloud-eve" };
  }
  if (obj.kind === "auto-hybrid") {
    const preferredHostId =
      typeof obj.preferredHostId === "string" && obj.preferredHostId.trim()
        ? obj.preferredHostId.trim().slice(0, 200)
        : undefined;
    return preferredHostId ? { kind: "auto-hybrid", preferredHostId } : { kind: "auto-hybrid" };
  }
  if (obj.kind === "paired-desktop") {
    const hostId =
      typeof obj.hostId === "string" && obj.hostId.trim()
        ? obj.hostId.trim().slice(0, 200)
        : undefined;
    const harness =
      typeof obj.harness === "string" && VALID_HARNESSES.has(obj.harness)
        ? (obj.harness as "psionic-code" | "antigravity" | "opencode" | "droid" | "maple")
        : undefined;
    const cwd =
      typeof obj.cwd === "string" && obj.cwd.trim() ? obj.cwd.trim().slice(0, 1000) : undefined;
    return {
      kind: "paired-desktop",
      ...(hostId ? { hostId } : {}),
      ...(harness ? { harness } : {}),
      ...(cwd ? { cwd } : {}),
    };
  }
  return null;
}

function normalizeStringList(raw: unknown, maxItems = 64): readonly string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > maxItems) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed.slice(0, 120));
    }
  }
  return out;
}

/**
 * Strictly validates, normalizes, and secret-redacts a `MemoryRecord` before
 * persisting it to SQLite via sender-verified desktop IPC.
 */
export function normalizeMemoryRecordForIpc(raw: unknown): MemoryRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = normalizeEntityId(obj.id);
  if (!id) return null;
  const deletedAt =
    typeof obj.deletedAt === "number" && Number.isFinite(obj.deletedAt) && obj.deletedAt > 0
      ? Math.floor(obj.deletedAt)
      : undefined;
  const rawText = typeof obj.text === "string" ? obj.text.trim() : "";
  if ((!rawText && deletedAt === undefined) || rawText.length > 10_000) return null;
  const text = rawText ? redactSecrets(rawText) : "";
  const category =
    typeof obj.category === "string" && VALID_MEMORY_CATEGORIES.has(obj.category as MemoryCategory)
      ? (obj.category as MemoryCategory)
      : null;
  if (!category) return null;
  const scope = normalizeMemoryScope(obj.scope ?? "global");
  if (!scope) return null;
  const source =
    typeof obj.source === "string" && obj.source.trim()
      ? redactSecrets(obj.source.trim()).slice(0, 200)
      : undefined;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
      ? Math.floor(obj.updatedAt)
      : Date.now();
  return {
    id,
    text,
    category,
    scope,
    ...(source ? { source } : {}),
    updatedAt,
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}

/**
 * Strictly validates, normalizes, and secret-redacts an `AgentPersonaRecord`
 * before persisting it to SQLite via sender-verified desktop IPC.
 */
export function normalizePersonaRecordForIpc(raw: unknown): AgentPersonaRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = normalizeEntityId(obj.id);
  if (!id) return null;
  const deletedAt =
    typeof obj.deletedAt === "number" && Number.isFinite(obj.deletedAt) && obj.deletedAt > 0
      ? Math.floor(obj.deletedAt)
      : undefined;
  const rawName = typeof obj.name === "string" ? obj.name.trim() : "";
  if ((!rawName && deletedAt === undefined) || rawName.length > 200) return null;
  const name = rawName ? redactSecrets(rawName) : "";
  const role =
    typeof obj.role === "string" ? redactSecrets(obj.role.trim()).slice(0, 500) : "";
  const instructions =
    typeof obj.instructions === "string"
      ? redactSecrets(obj.instructions.trim()).slice(0, 20_000)
      : "";
  const icon =
    typeof obj.icon === "string" && obj.icon.trim()
      ? obj.icon.trim().slice(0, 120)
      : "sparkles";
  const accentColor =
    typeof obj.accentColor === "string" && obj.accentColor.trim()
      ? obj.accentColor.trim().slice(0, 64)
      : "#22D3EE";
  const defaultTarget = normalizeExecutionTarget(obj.defaultTarget);
  if (defaultTarget === null) return null;
  const allowedConnectors = normalizeStringList(obj.allowedConnectors);
  if (!allowedConnectors) return null;
  const skillIds = normalizeStringList(obj.skillIds);
  if (!skillIds) return null;
  const pinned = Boolean(obj.pinned) && deletedAt === undefined;
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
      ? Math.floor(obj.updatedAt)
      : Date.now();
  return {
    id,
    name,
    role,
    instructions,
    icon,
    accentColor,
    ...(defaultTarget ? { defaultTarget } : {}),
    allowedConnectors,
    skillIds,
    pinned,
    updatedAt,
    ...(deletedAt !== undefined ? { deletedAt } : {}),
  };
}
