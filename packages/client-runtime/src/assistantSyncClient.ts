import {
  resolveRuntimeFetch,
  type AgentPersonaRecord,
  type MemoryRecord,
  type RoutineRecord,
  type RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import { redactSecrets, scrubDiagnosticRoute } from "@openagentsinc/shared/secretMasking";

export const DEFAULT_ASSISTANT_SYNC_TIMEOUT_MS = 15_000;
/** Headless multi-tool Autopilot routines routinely run 15-120s; give runRoutineNow a 3-minute budget. */
export const DEFAULT_RUN_ROUTINE_TIMEOUT_MS = 180_000;

const MAX_ERROR_MESSAGE_CHARS = 500;
const BRIDGE_TOKEN_RE = /\boa_(?:local|pair)_[0-9a-f]{12,}\b/gi;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

export type AssistantSyncErrorCode =
  | "UNAUTHORIZED"
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "SERVER_ERROR"
  | "HTTP_ERROR"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "INVALID_CONFIG"
  | "INVALID_RESPONSE";

export function sanitizeAssistantSyncErrorMessage(
  raw: string,
  maxChars = MAX_ERROR_MESSAGE_CHARS,
): string {
  const input = typeof raw === "string" ? raw : "";
  if (!input.trim()) {
    return "Assistant sync request failed";
  }
  const redacted = redactSecrets(scrubDiagnosticRoute(input))
    .replace(BRIDGE_TOKEN_RE, "[Redacted Bridge Token]")
    .replace(BEARER_TOKEN_RE, "Bearer [Redacted Token]");
  const firstLine = redacted.split(/\r?\n/)[0]?.trim() ?? "";
  const normalized = firstLine || redacted.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "Assistant sync request failed";
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const suffix = "...[truncated]";
  const budget = Math.max(1, maxChars - suffix.length);
  return `${normalized.slice(0, budget)}${suffix}`;
}

export interface AssistantSyncErrorInit {
  readonly status: number;
  readonly code: AssistantSyncErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export class AssistantSyncError extends Error {
  readonly status: number;
  readonly code: AssistantSyncErrorCode;

  constructor(init: AssistantSyncErrorInit) {
    super(sanitizeAssistantSyncErrorMessage(init.message), {
      ...(init.cause !== undefined ? { cause: init.cause } : {}),
    });
    this.name = "AssistantSyncError";
    this.status = init.status;
    this.code = init.code;
  }
}

export function normalizeAssistantSyncBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || !/^https?:\/\/[^/\s]+/i.test(trimmed)) {
    throw new AssistantSyncError({
      status: 0,
      code: "INVALID_CONFIG",
      message: "Assistant sync baseUrl must be a valid http(s) URL.",
    });
  }
  return trimmed;
}

export interface AssistantSyncClientOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  /**
   * Optional preflight gate invoked before sending `Authorization: Bearer <token>`
   * (e.g. Ed25519 host-proof pinning).
   */
  readonly verifyBeforeAuth?: () => Promise<boolean>;
}

export type CreateRoutineInput = Omit<RoutineRecord, "id" | "updatedAt"> & {
  readonly id?: string;
  readonly updatedAt?: number;
};

export type RoutinePatch = Partial<Omit<RoutineRecord, "id">>;

export interface RunRoutineNowOptions {
  readonly bypassGate?: boolean;
  /** Optional per-request timeout override (defaults to at least `DEFAULT_RUN_ROUTINE_TIMEOUT_MS`). */
  readonly timeoutMs?: number;
}

export interface DeltaSyncQueryOptions {
  readonly since?: number | string;
  readonly includeDeleted?: boolean;
}

export interface MemorySyncResponse {
  readonly items: readonly MemoryRecord[];
  readonly cursor: number;
}

export interface MemoryPutResponse {
  readonly items: readonly MemoryRecord[];
  readonly applied: number;
  readonly cursor: number;
}

export interface PersonasSyncResponse {
  readonly personas: readonly AgentPersonaRecord[];
  readonly cursor: number;
}

export interface PersonasPutResponse {
  readonly personas: readonly AgentPersonaRecord[];
  readonly applied: number;
  readonly cursor: number;
}

export interface AssistantBridgeCapabilities {
  readonly routines: boolean;
  readonly memory: boolean;
  readonly personas: boolean;
  readonly hostKind?: string;
  readonly hostName?: string;
  readonly version?: string;
  readonly defaultCwd?: string;
  readonly defaultModel?: string;
}

export interface AssistantSyncClient {
  readonly baseUrl: string;
  listRoutines(): Promise<readonly RoutineRecord[]>;
  createRoutine(input: CreateRoutineInput): Promise<RoutineRecord>;
  getRoutine(id: string): Promise<RoutineRecord>;
  updateRoutine(id: string, patch: RoutinePatch): Promise<RoutineRecord>;
  deleteRoutine(id: string): Promise<{ readonly deleted: boolean; readonly id: string }>;
  runRoutineNow(id: string, options?: RunRoutineNowOptions): Promise<RoutineRunRecord>;
  listRoutineRuns(id: string, limit?: number): Promise<readonly RoutineRunRecord[]>;
  listMemory(options?: DeltaSyncQueryOptions): Promise<MemorySyncResponse>;
  putMemory(items: readonly MemoryRecord[]): Promise<MemoryPutResponse>;
  listPersonas(options?: DeltaSyncQueryOptions): Promise<PersonasSyncResponse>;
  putPersonas(items: readonly AgentPersonaRecord[]): Promise<PersonasPutResponse>;
  getCapabilities(): Promise<AssistantBridgeCapabilities>;
}

function mapHttpStatusToErrorCode(status: number): AssistantSyncErrorCode {
  if (status === 401 || status === 403) return "UNAUTHORIZED";
  if (status === 400) return "BAD_REQUEST";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status >= 500) return "SERVER_ERROR";
  return "HTTP_ERROR";
}

function extractErrorMessage(parsed: unknown, fallbackText: string, status: number): string {
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) {
      return obj.error;
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      return obj.message;
    }
  }
  if (fallbackText.trim()) {
    return fallbackText;
  }
  return `Assistant sync HTTP ${status}`;
}

function buildDeltaSyncQuery(options?: DeltaSyncQueryOptions): string {
  if (!options) return "";
  const params = new URLSearchParams();
  if (options.since !== undefined) {
    if (typeof options.since === "number") {
      if (Number.isFinite(options.since) && options.since >= 0) {
        params.set("since", String(Math.floor(options.since)));
      }
    } else if (typeof options.since === "string" && options.since.trim() !== "") {
      params.set("since", options.since.trim());
    }
  }
  if (options.includeDeleted) {
    params.set("includeDeleted", "1");
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function normalizeNumericCursor(value: unknown, records: ReadonlyArray<{ readonly updatedAt: number }>): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  let max = 0;
  for (const r of records) {
    if (typeof r.updatedAt === "number" && r.updatedAt > max) {
      max = r.updatedAt;
    }
  }
  return max;
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

export function createAssistantSyncClient(
  options: AssistantSyncClientOptions,
): AssistantSyncClient {
  const baseUrl = normalizeAssistantSyncBaseUrl(options.baseUrl);
  const token = options.token.trim();
  if (!token) {
    throw new AssistantSyncError({
      status: 0,
      code: "INVALID_CONFIG",
      message: "Assistant sync bearer token is required.",
    });
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_ASSISTANT_SYNC_TIMEOUT_MS;

  const getFetch = () => resolveRuntimeFetch(options.fetchImpl);
  let preflightVerified = !options.verifyBeforeAuth;

  async function ensureVerified(): Promise<void> {
    if (preflightVerified || !options.verifyBeforeAuth) return;
    const ok = await options.verifyBeforeAuth();
    if (!ok) {
      throw new AssistantSyncError({
        status: 0,
        code: "UNAUTHORIZED",
        message:
          "Host Ed25519 identity proof verification failed; refusing to send bearer token.",
      });
    }
    preflightVerified = true;
  }

  async function requestJson<T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
    requestTimeoutMs: number = timeoutMs,
  ): Promise<T> {
    await ensureVerified();

    const effectiveTimeoutMs =
      typeof requestTimeoutMs === "number" &&
      Number.isFinite(requestTimeoutMs) &&
      requestTimeoutMs > 0
        ? Math.floor(requestTimeoutMs)
        : timeoutMs;

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);

    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    let response: Response;
    try {
      response = await getFetch()(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (timedOut || controller.signal.aborted || isAbortLikeError(err)) {
        throw new AssistantSyncError({
          status: 0,
          code: "TIMEOUT",
          message: `Assistant sync request timed out after ${effectiveTimeoutMs}ms`,
          cause: err,
        });
      }
      throw new AssistantSyncError({
        status: 0,
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Assistant sync network request failed",
        cause: err,
      });
    }

    let rawText = "";
    try {
      rawText = await response.text();
    } catch (err) {
      if (timedOut || controller.signal.aborted || isAbortLikeError(err)) {
        throw new AssistantSyncError({
          status: 0,
          code: "TIMEOUT",
          message: `Assistant sync response timed out after ${effectiveTimeoutMs}ms`,
          cause: err,
        });
      }
      throw new AssistantSyncError({
        status: 0,
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Failed to read assistant sync response",
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }

    let parsed: unknown = null;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch (err) {
        if (response.ok) {
          throw new AssistantSyncError({
            status: response.status,
            code: "INVALID_RESPONSE",
            message: "Assistant sync server returned invalid JSON",
            cause: err,
          });
        }
      }
    }

    if (!response.ok) {
      throw new AssistantSyncError({
        status: response.status,
        code: mapHttpStatusToErrorCode(response.status),
        message: extractErrorMessage(parsed, rawText, response.status),
      });
    }

    return parsed as T;
  }

  return {
    baseUrl,

    async listRoutines(): Promise<readonly RoutineRecord[]> {
      const data = await requestJson<{ readonly routines?: readonly RoutineRecord[] }>(
        "GET",
        "/api/routines",
      );
      return Array.isArray(data?.routines) ? data.routines : [];
    },

    async createRoutine(input: CreateRoutineInput): Promise<RoutineRecord> {
      const data = await requestJson<{ readonly routine?: RoutineRecord }>(
        "POST",
        "/api/routines",
        input,
      );
      if (!data?.routine) {
        throw new AssistantSyncError({
          status: 200,
          code: "INVALID_RESPONSE",
          message: "Missing routine in createRoutine response",
        });
      }
      return data.routine;
    },

    async getRoutine(id: string): Promise<RoutineRecord> {
      const data = await requestJson<{ readonly routine?: RoutineRecord }>(
        "GET",
        `/api/routines/${encodeURIComponent(id)}`,
      );
      if (!data?.routine) {
        throw new AssistantSyncError({
          status: 200,
          code: "INVALID_RESPONSE",
          message: "Missing routine in getRoutine response",
        });
      }
      return data.routine;
    },

    async updateRoutine(id: string, patch: RoutinePatch): Promise<RoutineRecord> {
      const data = await requestJson<{ readonly routine?: RoutineRecord }>(
        "PATCH",
        `/api/routines/${encodeURIComponent(id)}`,
        patch,
      );
      if (!data?.routine) {
        throw new AssistantSyncError({
          status: 200,
          code: "INVALID_RESPONSE",
          message: "Missing routine in updateRoutine response",
        });
      }
      return data.routine;
    },

    async deleteRoutine(id: string): Promise<{ readonly deleted: boolean; readonly id: string }> {
      const data = await requestJson<{ readonly deleted?: boolean; readonly id?: string }>(
        "DELETE",
        `/api/routines/${encodeURIComponent(id)}`,
      );
      return {
        deleted: data?.deleted !== false,
        id: typeof data?.id === "string" ? data.id : id,
      };
    },

    async runRoutineNow(
      id: string,
      runOptions?: RunRoutineNowOptions,
    ): Promise<RoutineRunRecord> {
      const runTimeoutMs =
        typeof runOptions?.timeoutMs === "number" &&
        Number.isFinite(runOptions.timeoutMs) &&
        runOptions.timeoutMs > 0
          ? Math.floor(runOptions.timeoutMs)
          : Math.max(timeoutMs, DEFAULT_RUN_ROUTINE_TIMEOUT_MS);
      const data = await requestJson<{ readonly run?: RoutineRunRecord }>(
        "POST",
        `/api/routines/${encodeURIComponent(id)}/run`,
        { bypassGate: Boolean(runOptions?.bypassGate) },
        runTimeoutMs,
      );
      if (!data?.run) {
        throw new AssistantSyncError({
          status: 200,
          code: "INVALID_RESPONSE",
          message: "Missing run in runRoutineNow response",
        });
      }
      return data.run;
    },

    async listRoutineRuns(id: string, limit?: number): Promise<readonly RoutineRunRecord[]> {
      const qs =
        typeof limit === "number" && Number.isFinite(limit)
          ? `?limit=${Math.max(1, Math.floor(limit))}`
          : "";
      const data = await requestJson<{ readonly runs?: readonly RoutineRunRecord[] }>(
        "GET",
        `/api/routines/${encodeURIComponent(id)}/runs${qs}`,
      );
      return Array.isArray(data?.runs) ? data.runs : [];
    },

    async listMemory(queryOptions?: DeltaSyncQueryOptions): Promise<MemorySyncResponse> {
      const qs = buildDeltaSyncQuery(queryOptions);
      const data = await requestJson<{
        readonly items?: readonly MemoryRecord[];
        readonly cursor?: number;
      }>("GET", `/api/memory${qs}`);
      const items = Array.isArray(data?.items) ? data.items : [];
      return {
        items,
        cursor: normalizeNumericCursor(data?.cursor, items),
      };
    },

    async putMemory(items: readonly MemoryRecord[]): Promise<MemoryPutResponse> {
      const data = await requestJson<{
        readonly items?: readonly MemoryRecord[];
        readonly applied?: number;
        readonly cursor?: number;
      }>("PUT", "/api/memory", { items });
      const stored = Array.isArray(data?.items) ? data.items : [];
      return {
        items: stored,
        applied:
          typeof data?.applied === "number" && Number.isFinite(data.applied)
            ? data.applied
            : stored.length,
        cursor: normalizeNumericCursor(data?.cursor, stored),
      };
    },

    async listPersonas(queryOptions?: DeltaSyncQueryOptions): Promise<PersonasSyncResponse> {
      const qs = buildDeltaSyncQuery(queryOptions);
      const data = await requestJson<{
        readonly personas?: readonly AgentPersonaRecord[];
        readonly cursor?: number;
      }>("GET", `/api/personas${qs}`);
      const personas = Array.isArray(data?.personas) ? data.personas : [];
      return {
        personas,
        cursor: normalizeNumericCursor(data?.cursor, personas),
      };
    },

    async putPersonas(items: readonly AgentPersonaRecord[]): Promise<PersonasPutResponse> {
      const data = await requestJson<{
        readonly personas?: readonly AgentPersonaRecord[];
        readonly applied?: number;
        readonly cursor?: number;
      }>("PUT", "/api/personas", { personas: items });
      const stored = Array.isArray(data?.personas) ? data.personas : [];
      return {
        personas: stored,
        applied:
          typeof data?.applied === "number" && Number.isFinite(data.applied)
            ? data.applied
            : stored.length,
        cursor: normalizeNumericCursor(data?.cursor, stored),
      };
    },

    async getCapabilities(): Promise<AssistantBridgeCapabilities> {
      const data = await requestJson<Record<string, unknown>>("GET", "/api/capabilities");
      return {
        routines: Boolean(data?.routines),
        memory: Boolean(data?.memory),
        personas: Boolean(data?.personas),
        ...(typeof data?.hostKind === "string" ? { hostKind: data.hostKind } : {}),
        ...(typeof data?.hostName === "string" ? { hostName: data.hostName } : {}),
        ...(typeof data?.version === "string" ? { version: data.version } : {}),
        ...(typeof data?.defaultCwd === "string" ? { defaultCwd: data.defaultCwd } : {}),
        ...(typeof data?.defaultModel === "string" ? { defaultModel: data.defaultModel } : {}),
      };
    },
  };
}

// ============================================================================
// Pure Last-Write-Wins (LWW) Delta-Sync Merge Helpers
// ============================================================================

export type LwwTimestamp = number | string;

export interface LwwRecord {
  readonly id: string;
  readonly updatedAt: LwwTimestamp;
  readonly deletedAt?: LwwTimestamp | null | undefined;
}

export interface LwwMergeResult<T extends LwwRecord> {
  readonly merged: readonly T[];
  readonly latestCursor: T["updatedAt"] | null;
}

function toNumericTimestamp(ts: LwwTimestamp): number {
  if (typeof ts === "number") {
    return Number.isFinite(ts) ? ts : Number.NEGATIVE_INFINITY;
  }
  const asNum = Number(ts);
  if (ts.trim() !== "" && Number.isFinite(asNum)) {
    return asNum;
  }
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function compareLwwTimestamps(a: LwwTimestamp, b: LwwTimestamp): number {
  if (typeof a === "number" && typeof b === "number") {
    const na = Number.isFinite(a) ? a : Number.NEGATIVE_INFINITY;
    const nb = Number.isFinite(b) ? b : Number.NEGATIVE_INFINITY;
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  if (typeof a === "string" && typeof b === "string") {
    const pa = Date.parse(a);
    const pb = Date.parse(b);
    if (Number.isFinite(pa) && Number.isFinite(pb) && pa !== pb) {
      return pa < pb ? -1 : 1;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const na = toNumericTimestamp(a);
  const nb = toNumericTimestamp(b);
  return na < nb ? -1 : na > nb ? 1 : 0;
}

function hasTombstone(record: LwwRecord): record is LwwRecord & { readonly deletedAt: LwwTimestamp } {
  return record.deletedAt !== undefined && record.deletedAt !== null && record.deletedAt !== "";
}

function chooseLwwWinner<T extends LwwRecord>(
  current: T,
  candidate: T,
  preferCandidateOnTie: boolean,
): T {
  const updatedCmp = compareLwwTimestamps(candidate.updatedAt, current.updatedAt);
  if (updatedCmp > 0) return candidate;
  if (updatedCmp < 0) return current;

  const currentDeleted = hasTombstone(current);
  const candidateDeleted = hasTombstone(candidate);
  if (candidateDeleted && !currentDeleted) return candidate;
  if (currentDeleted && !candidateDeleted) return current;
  if (candidateDeleted && currentDeleted) {
    const delCmp = compareLwwTimestamps(candidate.deletedAt, current.deletedAt);
    if (delCmp > 0) return candidate;
    if (delCmp < 0) return current;
  }

  return preferCandidateOnTie ? candidate : current;
}

/**
 * Deterministic Last-Write-Wins (LWW) delta-sync merge across `local` and `remote`
 * records (supports both ISO-8601 string and Unix millisecond numeric timestamps).
 *
 * Conflict resolution rules:
 * 1. Newer `updatedAt` wins.
 * 2. On identical `updatedAt`, soft tombstones (`deletedAt`) win over live records
 *    (and newer `deletedAt` wins over older `deletedAt`) so deletes propagate cleanly.
 * 3. On exact ties, `remote` wins deterministically so all clients converge.
 */
export function mergeLwwRecords<T extends LwwRecord>(
  local: readonly T[],
  remote: readonly T[],
): LwwMergeResult<T> {
  const byId = new Map<string, T>();

  for (const item of local) {
    const existing = byId.get(item.id);
    byId.set(item.id, existing ? chooseLwwWinner(existing, item, true) : item);
  }

  for (const item of remote) {
    const existing = byId.get(item.id);
    byId.set(item.id, existing ? chooseLwwWinner(existing, item, true) : item);
  }

  const merged = Array.from(byId.values()).sort((a, b) => {
    const tsCmp = compareLwwTimestamps(a.updatedAt, b.updatedAt);
    if (tsCmp !== 0) return tsCmp;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const latestCursor: T["updatedAt"] | null =
    merged.length > 0 ? merged[merged.length - 1]!.updatedAt : null;

  return { merged, latestCursor };
}
