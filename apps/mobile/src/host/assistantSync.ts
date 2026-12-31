import {
  AssistantSyncError,
  createAssistantSyncClient,
  mergeLwwRecords,
  sanitizeAssistantSyncErrorMessage,
  type AssistantBridgeCapabilities,
  type AssistantSyncClient,
  type AssistantSyncErrorCode,
  type CreateRoutineInput,
  type RunRoutineNowOptions,
} from "@openagentsinc/client-runtime";
import {
  getPlatformBridge,
  type AgentPersonaRecord,
  type MemoryCategory,
  type MemoryRecord,
  type MemoryScope,
  type PairedHostRecord,
  type RoutineApprovalPolicy,
  type RoutineExecutionTarget,
  type RoutineRecord,
  type RoutineRunRecord,
  type RoutineRunStatus,
} from "@openagentsinc/app-contracts";
import { loadSavedHost } from "./hostClient.ts";

export const ASSISTANT_SYNC_STORAGE_KEY = "openagents.assistant_sync.v1";

// ============================================================================
// Storage & State Types
// ============================================================================

export interface AssistantSyncStorageAdapter {
  readonly getItem: (key: string) => string | undefined;
  readonly setItem: (key: string, value: string) => void;
  readonly deleteItem?: (key: string) => void;
}

export interface AssistantSyncState {
  readonly routines: readonly RoutineRecord[];
  readonly memory: readonly MemoryRecord[];
  readonly personas: readonly AgentPersonaRecord[];
  readonly memoryCursor: number;
  readonly personasCursor: number;
  readonly lastSyncedAt: number | null;
}

export type AssistantSyncFailureCode =
  | AssistantSyncErrorCode
  | "NOT_PAIRED"
  | "UNSUPPORTED";

export interface AssistantSyncFailure {
  readonly code: AssistantSyncFailureCode;
  readonly status: number;
  readonly message: string;
  readonly offline: boolean;
  readonly unauthorized: boolean;
}

export interface AssistantSyncConnectionOptions {
  /** Pre-configured sync client (takes precedence over `host` and `baseUrl`/`token`). */
  readonly client?: AssistantSyncClient;
  /** Explicit paired desktop host (defaults to `loadSavedHost(serverId)`). */
  readonly host?: PairedHostRecord | null;
  /** Optional host serverId to look up via `loadSavedHost(serverId)`. */
  readonly serverId?: string;
  /** Explicit desktop bridge URL when not using `client` or `host`. */
  readonly baseUrl?: string;
  /** Explicit bearer token when not using `client` or `host`. */
  readonly token?: string;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  /** Optional Ed25519 host-proof preflight gate before sending bearer auth. */
  readonly verifyBeforeAuth?: () => Promise<boolean>;
}

export interface AssistantSyncOptions extends AssistantSyncConnectionOptions {
  readonly storage?: AssistantSyncStorageAdapter;
  readonly storageKey?: string;
  readonly now?: () => number;
}

export interface AssistantSyncResult {
  readonly ok: boolean;
  readonly state: AssistantSyncState;
  readonly capabilities: AssistantBridgeCapabilities | null;
  readonly synced: {
    readonly routines: boolean;
    readonly memory: boolean;
    readonly personas: boolean;
  };
  readonly error?: AssistantSyncFailure;
}

export interface AssistantMutationResult<T> {
  readonly ok: boolean;
  readonly synced: boolean;
  readonly item: T | null;
  readonly state: AssistantSyncState;
  readonly error?: AssistantSyncFailure;
}

export interface AssistantRunResult {
  readonly ok: boolean;
  readonly run: RoutineRunRecord | null;
  readonly state: AssistantSyncState;
  readonly error?: AssistantSyncFailure;
}

export type UpsertMemoryInput = Omit<MemoryRecord, "id" | "updatedAt" | "deletedAt"> & {
  readonly id?: string;
  readonly updatedAt?: number;
};

export type UpsertPersonaInput = Omit<AgentPersonaRecord, "id" | "updatedAt" | "deletedAt"> & {
  readonly id?: string;
  readonly updatedAt?: number;
};

export type AssistantSyncListener = (state: AssistantSyncState) => void;

// ============================================================================
// Default Storage Adapter (Mobile Keychain / PlatformBridge — Zero DOM/Node)
// ============================================================================

const defaultStorage: AssistantSyncStorageAdapter = {
  getItem: (key) => {
    try {
      return getPlatformBridge()?.getSecureItem(key);
    } catch {
      return undefined;
    }
  },
  setItem: (key, value) => {
    try {
      getPlatformBridge()?.setSecureItem(key, value);
    } catch {
      // Ignore storage errors outside native runtime.
    }
  },
  deleteItem: (key) => {
    try {
      getPlatformBridge()?.deleteSecureItem(key);
    } catch {
      // Ignore storage errors outside native runtime.
    }
  },
};

export function createEmptyAssistantSyncState(): AssistantSyncState {
  return {
    routines: [],
    memory: [],
    personas: [],
    memoryCursor: 0,
    personasCursor: 0,
    lastSyncedAt: null,
  };
}

// ============================================================================
// Validation & Corrupt Cache Recovery
// ============================================================================

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "project",
  "work",
  "fact",
]);

const VALID_APPROVAL_POLICIES = new Set<RoutineApprovalPolicy>([
  "auto",
  "always",
  "once",
]);

const VALID_RUN_STATUSES = new Set<RoutineRunStatus>([
  "skipped-gate",
  "succeeded",
  "awaiting-approval",
  "failed",
]);

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function sanitizeCursor(value: unknown): number {
  return isFiniteNonNegativeNumber(value) ? Math.floor(value) : 0;
}

function sanitizeScope(value: unknown): MemoryScope {
  if (
    value === "global" ||
    (typeof value === "string" && (value.startsWith("agent:") || value.startsWith("project:")))
  ) {
    return value as MemoryScope;
  }
  return "global";
}

function sanitizeTarget(value: unknown): RoutineExecutionTarget | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (obj.kind === "cloud-eve") {
    return { kind: "cloud-eve" };
  }
  if (obj.kind === "paired-desktop") {
    const harness =
      obj.harness === "psionic-code" ||
      obj.harness === "antigravity" ||
      obj.harness === "opencode" ||
      obj.harness === "droid" ||
      obj.harness === "maple"
        ? obj.harness
        : undefined;
    return {
      kind: "paired-desktop",
      ...(typeof obj.hostId === "string" && obj.hostId.trim() ? { hostId: obj.hostId } : {}),
      ...(harness ? { harness } : {}),
      ...(typeof obj.cwd === "string" && obj.cwd.trim() ? { cwd: obj.cwd } : {}),
    };
  }
  if (obj.kind === "auto-hybrid") {
    return {
      kind: "auto-hybrid",
      ...(typeof obj.preferredHostId === "string" && obj.preferredHostId.trim()
        ? { preferredHostId: obj.preferredHostId }
        : {}),
    };
  }
  return null;
}

function sanitizeMemoryRecord(raw: unknown): MemoryRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.text !== "string") return null;
  if (!isFiniteNonNegativeNumber(obj.updatedAt)) return null;
  const category: MemoryCategory =
    typeof obj.category === "string" && VALID_MEMORY_CATEGORIES.has(obj.category as MemoryCategory)
      ? (obj.category as MemoryCategory)
      : "fact";
  return {
    id: obj.id,
    text: obj.text,
    category,
    scope: sanitizeScope(obj.scope),
    ...(typeof obj.source === "string" && obj.source.trim() ? { source: obj.source } : {}),
    updatedAt: Math.floor(obj.updatedAt),
    ...(isFiniteNonNegativeNumber(obj.deletedAt) ? { deletedAt: Math.floor(obj.deletedAt) } : {}),
  };
}

function sanitizePersonaRecord(raw: unknown): AgentPersonaRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.name !== "string") return null;
  if (!isFiniteNonNegativeNumber(obj.updatedAt)) return null;
  const defaultTarget = sanitizeTarget(obj.defaultTarget);
  return {
    id: obj.id,
    name: obj.name,
    role: typeof obj.role === "string" ? obj.role : "",
    instructions: typeof obj.instructions === "string" ? obj.instructions : "",
    icon: typeof obj.icon === "string" && obj.icon.trim() ? obj.icon : "sparkles",
    accentColor:
      typeof obj.accentColor === "string" && obj.accentColor.trim() ? obj.accentColor : "#22D3EE",
    ...(defaultTarget ? { defaultTarget } : {}),
    allowedConnectors: Array.isArray(obj.allowedConnectors)
      ? obj.allowedConnectors.filter((c): c is string => typeof c === "string")
      : [],
    skillIds: Array.isArray(obj.skillIds)
      ? obj.skillIds.filter((s): s is string => typeof s === "string")
      : [],
    pinned: Boolean(obj.pinned),
    updatedAt: Math.floor(obj.updatedAt),
    ...(isFiniteNonNegativeNumber(obj.deletedAt) ? { deletedAt: Math.floor(obj.deletedAt) } : {}),
  };
}

function sanitizeRoutineRecord(raw: unknown): RoutineRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.title !== "string") return null;
  if (typeof obj.cronExpression !== "string") return null;
  if (typeof obj.prompt !== "string") return null;
  if (!isFiniteNonNegativeNumber(obj.updatedAt)) return null;
  const target = sanitizeTarget(obj.target) ?? { kind: "paired-desktop" };
  const approvalPolicy: RoutineApprovalPolicy =
    typeof obj.approvalPolicy === "string" &&
    VALID_APPROVAL_POLICIES.has(obj.approvalPolicy as RoutineApprovalPolicy)
      ? (obj.approvalPolicy as RoutineApprovalPolicy)
      : "auto";
  const lastRunStatus =
    typeof obj.lastRunStatus === "string" &&
    VALID_RUN_STATUSES.has(obj.lastRunStatus as RoutineRunStatus)
      ? (obj.lastRunStatus as RoutineRunStatus)
      : undefined;
  return {
    id: obj.id,
    title: obj.title,
    ...(typeof obj.personaId === "string" && obj.personaId.trim()
      ? { personaId: obj.personaId }
      : {}),
    target,
    cronExpression: obj.cronExpression,
    timezone: typeof obj.timezone === "string" && obj.timezone.trim() ? obj.timezone : "UTC",
    prompt: obj.prompt,
    ...(typeof obj.gateCommand === "string" && obj.gateCommand.trim()
      ? { gateCommand: obj.gateCommand }
      : {}),
    enabled: Boolean(obj.enabled),
    approvalPolicy,
    ...(isFiniteNonNegativeNumber(obj.nextRunAt) ? { nextRunAt: Math.floor(obj.nextRunAt) } : {}),
    ...(isFiniteNonNegativeNumber(obj.lastRunAt) ? { lastRunAt: Math.floor(obj.lastRunAt) } : {}),
    ...(lastRunStatus ? { lastRunStatus } : {}),
    updatedAt: Math.floor(obj.updatedAt),
    ...(isFiniteNonNegativeNumber(obj.deletedAt) ? { deletedAt: Math.floor(obj.deletedAt) } : {}),
  };
}

function sanitizeAssistantSyncState(raw: unknown): AssistantSyncState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createEmptyAssistantSyncState();
  }
  const obj = raw as Record<string, unknown>;
  const routines: RoutineRecord[] = [];
  if (Array.isArray(obj.routines)) {
    for (const item of obj.routines) {
      const sanitized = sanitizeRoutineRecord(item);
      if (sanitized) routines.push(sanitized);
    }
  }
  const memory: MemoryRecord[] = [];
  if (Array.isArray(obj.memory)) {
    for (const item of obj.memory) {
      const sanitized = sanitizeMemoryRecord(item);
      if (sanitized) memory.push(sanitized);
    }
  }
  const personas: AgentPersonaRecord[] = [];
  if (Array.isArray(obj.personas)) {
    for (const item of obj.personas) {
      const sanitized = sanitizePersonaRecord(item);
      if (sanitized) personas.push(sanitized);
    }
  }

  return {
    routines,
    memory,
    personas,
    memoryCursor: sanitizeCursor(obj.memoryCursor),
    personasCursor: sanitizeCursor(obj.personasCursor),
    lastSyncedAt: isFiniteNonNegativeNumber(obj.lastSyncedAt)
      ? Math.floor(obj.lastSyncedAt)
      : null,
  };
}

// ============================================================================
// Local Cache Persistence & Selectors
// ============================================================================

export function loadAssistantSyncState(
  storage: AssistantSyncStorageAdapter = defaultStorage,
  storageKey: string = ASSISTANT_SYNC_STORAGE_KEY,
): AssistantSyncState {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw || !raw.trim()) {
      return createEmptyAssistantSyncState();
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeAssistantSyncState(parsed);
  } catch {
    return createEmptyAssistantSyncState();
  }
}

export function saveAssistantSyncState(
  state: AssistantSyncState,
  storage: AssistantSyncStorageAdapter = defaultStorage,
  storageKey: string = ASSISTANT_SYNC_STORAGE_KEY,
): void {
  try {
    storage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Never crash mobile runtime if secure storage write fails.
  }
}

export function clearAssistantSyncState(
  storage: AssistantSyncStorageAdapter = defaultStorage,
  storageKey: string = ASSISTANT_SYNC_STORAGE_KEY,
): void {
  try {
    if (storage.deleteItem) {
      storage.deleteItem(storageKey);
    } else {
      storage.setItem(storageKey, JSON.stringify(createEmptyAssistantSyncState()));
    }
  } catch {
    // Ignore storage errors outside native runtime.
  }
}

export function getActiveMemory(state: AssistantSyncState): readonly MemoryRecord[] {
  return state.memory.filter((m) => m.deletedAt === undefined);
}

export function getActivePersonas(state: AssistantSyncState): readonly AgentPersonaRecord[] {
  return state.personas.filter((p) => p.deletedAt === undefined);
}

export function getActiveRoutines(state: AssistantSyncState): readonly RoutineRecord[] {
  return state.routines.filter((r) => r.deletedAt === undefined);
}

// ============================================================================
// Error Mapping & Client Resolution
// ============================================================================

function toAssistantSyncFailure(err: unknown): AssistantSyncFailure {
  if (err instanceof AssistantSyncError) {
    return {
      code: err.code,
      status: err.status,
      message: err.message,
      offline: err.code === "NETWORK_ERROR" || err.code === "TIMEOUT",
      unauthorized: err.code === "UNAUTHORIZED" || err.status === 401 || err.status === 403,
    };
  }
  const message = sanitizeAssistantSyncErrorMessage(
    err instanceof Error ? err.message : String(err ?? "Assistant sync failed"),
  );
  return {
    code: "NETWORK_ERROR",
    status: 0,
    message,
    offline: true,
    unauthorized: false,
  };
}

function makeNotPairedFailure(): AssistantSyncFailure {
  return {
    code: "NOT_PAIRED",
    status: 0,
    message: "No paired desktop host configured.",
    offline: true,
    unauthorized: false,
  };
}

function resolveClient(
  options?: AssistantSyncConnectionOptions,
): { readonly client: AssistantSyncClient } | { readonly error: AssistantSyncFailure } {
  if (options?.client) {
    return { client: options.client };
  }

  let baseUrl = options?.baseUrl?.trim() ?? "";
  let token = options?.token?.trim() ?? "";

  if (!baseUrl || !token) {
    const host = options?.host !== undefined ? options.host : loadSavedHost(options?.serverId);
    if (!host || !host.activeUrl?.trim() || !host.sessionToken?.trim()) {
      return { error: makeNotPairedFailure() };
    }
    baseUrl = host.activeUrl;
    token = host.sessionToken;
  }

  try {
    const client = createAssistantSyncClient({
      baseUrl,
      token,
      ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.verifyBeforeAuth ? { verifyBeforeAuth: options.verifyBeforeAuth } : {}),
    });
    return { client };
  } catch (err) {
    return { error: toAssistantSyncFailure(err) };
  }
}

function generateLocalId(prefix: string, nowMs: number): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${nowMs.toString(36)}_${rand}`;
}

function resolveNow(options?: AssistantSyncOptions): number {
  const ts = options?.now ? options.now() : Date.now();
  return Number.isFinite(ts) && ts >= 0 ? Math.floor(ts) : Date.now();
}

function monotonicCursor(
  previous: number,
  serverCursor: number,
  mergedLatest: number | null,
): number {
  return Math.max(
    sanitizeCursor(previous),
    sanitizeCursor(serverCursor),
    sanitizeCursor(mergedLatest ?? 0),
  );
}

// ============================================================================
// Core Offline-First Delta Sync
// ============================================================================

/**
 * Probes the paired Desktop host's `/api/capabilities`, fetches delta updates
 * (`?since=<cursor>&includeDeleted=1`) for each supported domain, merges via
 * deterministic LWW (`mergeLwwRecords`), advances cursors monotonically, and
 * atomically persists the updated cache.
 *
 * Never throws when the Desktop host is unreachable, returns 401/5xx, or the
 * local cache is corrupt.
 */
export async function syncAssistantState(
  options?: AssistantSyncOptions,
): Promise<AssistantSyncResult> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const localState = loadAssistantSyncState(storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      state: localState,
      capabilities: null,
      synced: { routines: false, memory: false, personas: false },
      error: resolved.error,
    };
  }
  const { client } = resolved;

  let capabilities: AssistantBridgeCapabilities;
  try {
    capabilities = await client.getCapabilities();
  } catch (err) {
    return {
      ok: false,
      state: localState,
      capabilities: null,
      synced: { routines: false, memory: false, personas: false },
      error: toAssistantSyncFailure(err),
    };
  }

  let nextRoutines = localState.routines;
  let nextMemory = localState.memory;
  let nextPersonas = localState.personas;
  let nextMemoryCursor = localState.memoryCursor;
  let nextPersonasCursor = localState.personasCursor;
  let routinesSynced = false;
  let memorySynced = false;
  let personasSynced = false;
  let firstError: AssistantSyncFailure | undefined;

  if (capabilities.routines) {
    try {
      const remoteRoutines = await client.listRoutines();
      nextRoutines = mergeLwwRecords(localState.routines, remoteRoutines).merged;
      routinesSynced = true;
    } catch (err) {
      firstError ??= toAssistantSyncFailure(err);
    }
  }

  if (capabilities.memory) {
    try {
      const res = await client.listMemory({
        since: localState.memoryCursor,
        includeDeleted: true,
      });
      const merged = mergeLwwRecords(localState.memory, res.items);
      nextMemory = merged.merged;
      nextMemoryCursor = monotonicCursor(
        localState.memoryCursor,
        res.cursor,
        merged.latestCursor,
      );
      memorySynced = true;
    } catch (err) {
      firstError ??= toAssistantSyncFailure(err);
    }
  }

  if (capabilities.personas) {
    try {
      const res = await client.listPersonas({
        since: localState.personasCursor,
        includeDeleted: true,
      });
      const merged = mergeLwwRecords(localState.personas, res.personas);
      nextPersonas = merged.merged;
      nextPersonasCursor = monotonicCursor(
        localState.personasCursor,
        res.cursor,
        merged.latestCursor,
      );
      personasSynced = true;
    } catch (err) {
      firstError ??= toAssistantSyncFailure(err);
    }
  }

  const anySynced = routinesSynced || memorySynced || personasSynced;
  const nextState: AssistantSyncState = {
    routines: nextRoutines,
    memory: nextMemory,
    personas: nextPersonas,
    memoryCursor: nextMemoryCursor,
    personasCursor: nextPersonasCursor,
    lastSyncedAt: anySynced || !firstError ? resolveNow(options) : localState.lastSyncedAt,
  };

  if (anySynced) {
    saveAssistantSyncState(nextState, storage, storageKey);
  }

  return {
    ok: !firstError,
    state: anySynced ? nextState : localState,
    capabilities,
    synced: {
      routines: routinesSynced,
      memory: memorySynced,
      personas: personasSynced,
    },
    ...(firstError ? { error: firstError } : {}),
  };
}

// ============================================================================
// Optimistic Mutation & Push Helpers
// ============================================================================

export async function upsertAndSyncMemory(
  input: UpsertMemoryInput,
  options?: AssistantSyncOptions,
): Promise<AssistantMutationResult<MemoryRecord>> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const nowMs = resolveNow(options);
  const localState = loadAssistantSyncState(storage, storageKey);

  const id = input.id?.trim() || generateLocalId("mem", nowMs);
  const existing = localState.memory.find((m) => m.id === id);
  const updatedAt =
    input.updatedAt !== undefined && isFiniteNonNegativeNumber(input.updatedAt)
      ? Math.floor(input.updatedAt)
      : Math.max(nowMs, (existing?.updatedAt ?? 0) + (existing ? 1 : 0));

  const record: MemoryRecord = {
    id,
    text: input.text,
    category: input.category,
    scope: input.scope,
    ...(input.source !== undefined ? { source: input.source } : {}),
    updatedAt,
  };

  const optimisticMerged = mergeLwwRecords(localState.memory, [record]);
  const optimisticState: AssistantSyncState = {
    ...localState,
    memory: optimisticMerged.merged,
  };
  saveAssistantSyncState(optimisticState, storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      synced: false,
      item: record,
      state: optimisticState,
      error: resolved.error,
    };
  }

  try {
    const res = await resolved.client.putMemory([record]);
    const syncedMerged = mergeLwwRecords(optimisticState.memory, res.items);
    const syncedState: AssistantSyncState = {
      ...optimisticState,
      memory: syncedMerged.merged,
      memoryCursor: monotonicCursor(
        optimisticState.memoryCursor,
        res.cursor,
        syncedMerged.latestCursor,
      ),
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(syncedState, storage, storageKey);
    const storedItem = syncedState.memory.find((m) => m.id === record.id) ?? record;
    return {
      ok: true,
      synced: true,
      item: storedItem,
      state: syncedState,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      item: record,
      state: optimisticState,
      error: toAssistantSyncFailure(err),
    };
  }
}

export async function deleteAndSyncMemory(
  id: string,
  options?: AssistantSyncOptions,
): Promise<AssistantMutationResult<MemoryRecord>> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const nowMs = resolveNow(options);
  const localState = loadAssistantSyncState(storage, storageKey);

  const existing = localState.memory.find((m) => m.id === id);
  const ts = Math.max(nowMs, (existing?.updatedAt ?? 0) + 1);
  const tombstone: MemoryRecord = {
    id,
    text: existing?.text ?? "",
    category: existing?.category ?? "fact",
    scope: existing?.scope ?? "global",
    ...(existing?.source !== undefined ? { source: existing.source } : {}),
    updatedAt: ts,
    deletedAt: ts,
  };

  const optimisticMerged = mergeLwwRecords(localState.memory, [tombstone]);
  const optimisticState: AssistantSyncState = {
    ...localState,
    memory: optimisticMerged.merged,
  };
  saveAssistantSyncState(optimisticState, storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      synced: false,
      item: tombstone,
      state: optimisticState,
      error: resolved.error,
    };
  }

  try {
    const res = await resolved.client.putMemory([tombstone]);
    const syncedMerged = mergeLwwRecords(optimisticState.memory, res.items);
    const syncedState: AssistantSyncState = {
      ...optimisticState,
      memory: syncedMerged.merged,
      memoryCursor: monotonicCursor(
        optimisticState.memoryCursor,
        res.cursor,
        syncedMerged.latestCursor,
      ),
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(syncedState, storage, storageKey);
    const storedItem = syncedState.memory.find((m) => m.id === id) ?? tombstone;
    return {
      ok: true,
      synced: true,
      item: storedItem,
      state: syncedState,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      item: tombstone,
      state: optimisticState,
      error: toAssistantSyncFailure(err),
    };
  }
}

export async function upsertAndSyncPersona(
  input: UpsertPersonaInput,
  options?: AssistantSyncOptions,
): Promise<AssistantMutationResult<AgentPersonaRecord>> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const nowMs = resolveNow(options);
  const localState = loadAssistantSyncState(storage, storageKey);

  const id = input.id?.trim() || generateLocalId("persona", nowMs);
  const existing = localState.personas.find((p) => p.id === id);
  const updatedAt =
    input.updatedAt !== undefined && isFiniteNonNegativeNumber(input.updatedAt)
      ? Math.floor(input.updatedAt)
      : Math.max(nowMs, (existing?.updatedAt ?? 0) + (existing ? 1 : 0));

  const record: AgentPersonaRecord = {
    id,
    name: input.name,
    role: input.role,
    instructions: input.instructions,
    icon: input.icon,
    accentColor: input.accentColor,
    ...(input.defaultTarget !== undefined ? { defaultTarget: input.defaultTarget } : {}),
    allowedConnectors: [...input.allowedConnectors],
    skillIds: [...input.skillIds],
    pinned: Boolean(input.pinned),
    updatedAt,
  };

  const optimisticMerged = mergeLwwRecords(localState.personas, [record]);
  const optimisticState: AssistantSyncState = {
    ...localState,
    personas: optimisticMerged.merged,
  };
  saveAssistantSyncState(optimisticState, storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      synced: false,
      item: record,
      state: optimisticState,
      error: resolved.error,
    };
  }

  try {
    const res = await resolved.client.putPersonas([record]);
    const syncedMerged = mergeLwwRecords(optimisticState.personas, res.personas);
    const syncedState: AssistantSyncState = {
      ...optimisticState,
      personas: syncedMerged.merged,
      personasCursor: monotonicCursor(
        optimisticState.personasCursor,
        res.cursor,
        syncedMerged.latestCursor,
      ),
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(syncedState, storage, storageKey);
    const storedItem = syncedState.personas.find((p) => p.id === record.id) ?? record;
    return {
      ok: true,
      synced: true,
      item: storedItem,
      state: syncedState,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      item: record,
      state: optimisticState,
      error: toAssistantSyncFailure(err),
    };
  }
}

export async function deleteAndSyncPersona(
  id: string,
  options?: AssistantSyncOptions,
): Promise<AssistantMutationResult<AgentPersonaRecord>> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const nowMs = resolveNow(options);
  const localState = loadAssistantSyncState(storage, storageKey);

  const existing = localState.personas.find((p) => p.id === id);
  const ts = Math.max(nowMs, (existing?.updatedAt ?? 0) + 1);
  const tombstone: AgentPersonaRecord = {
    id,
    name: existing?.name ?? "",
    role: existing?.role ?? "",
    instructions: existing?.instructions ?? "",
    icon: existing?.icon ?? "sparkles",
    accentColor: existing?.accentColor ?? "#22D3EE",
    ...(existing?.defaultTarget !== undefined ? { defaultTarget: existing.defaultTarget } : {}),
    allowedConnectors: existing?.allowedConnectors ? [...existing.allowedConnectors] : [],
    skillIds: existing?.skillIds ? [...existing.skillIds] : [],
    pinned: existing?.pinned ?? false,
    updatedAt: ts,
    deletedAt: ts,
  };

  const optimisticMerged = mergeLwwRecords(localState.personas, [tombstone]);
  const optimisticState: AssistantSyncState = {
    ...localState,
    personas: optimisticMerged.merged,
  };
  saveAssistantSyncState(optimisticState, storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      synced: false,
      item: tombstone,
      state: optimisticState,
      error: resolved.error,
    };
  }

  try {
    const res = await resolved.client.putPersonas([tombstone]);
    const syncedMerged = mergeLwwRecords(optimisticState.personas, res.personas);
    const syncedState: AssistantSyncState = {
      ...optimisticState,
      personas: syncedMerged.merged,
      personasCursor: monotonicCursor(
        optimisticState.personasCursor,
        res.cursor,
        syncedMerged.latestCursor,
      ),
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(syncedState, storage, storageKey);
    const storedItem = syncedState.personas.find((p) => p.id === id) ?? tombstone;
    return {
      ok: true,
      synced: true,
      item: storedItem,
      state: syncedState,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      item: tombstone,
      state: optimisticState,
      error: toAssistantSyncFailure(err),
    };
  }
}

export async function createAndSyncRoutine(
  input: CreateRoutineInput,
  options?: AssistantSyncOptions,
): Promise<AssistantMutationResult<RoutineRecord>> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const nowMs = resolveNow(options);
  const localState = loadAssistantSyncState(storage, storageKey);

  const id = input.id?.trim() || generateLocalId("routine", nowMs);
  const updatedAt =
    input.updatedAt !== undefined && isFiniteNonNegativeNumber(input.updatedAt)
      ? Math.floor(input.updatedAt)
      : nowMs;

  const optimisticRoutine: RoutineRecord = {
    ...input,
    id,
    updatedAt,
  };

  const optimisticMerged = mergeLwwRecords(localState.routines, [optimisticRoutine]);
  const optimisticState: AssistantSyncState = {
    ...localState,
    routines: optimisticMerged.merged,
  };
  saveAssistantSyncState(optimisticState, storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      synced: false,
      item: optimisticRoutine,
      state: optimisticState,
      error: resolved.error,
    };
  }

  try {
    const created = await resolved.client.createRoutine({
      ...input,
      id,
      updatedAt,
    });
    const syncedMerged = mergeLwwRecords(optimisticState.routines, [created]);
    const syncedState: AssistantSyncState = {
      ...optimisticState,
      routines: syncedMerged.merged,
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(syncedState, storage, storageKey);
    return {
      ok: true,
      synced: true,
      item: created,
      state: syncedState,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      item: optimisticRoutine,
      state: optimisticState,
      error: toAssistantSyncFailure(err),
    };
  }
}

export async function toggleAndSyncRoutine(
  id: string,
  enabled?: boolean,
  options?: AssistantSyncOptions,
): Promise<AssistantMutationResult<RoutineRecord>> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const nowMs = resolveNow(options);
  const localState = loadAssistantSyncState(storage, storageKey);

  const existing = localState.routines.find((r) => r.id === id) ?? null;
  const nextEnabled = enabled !== undefined ? enabled : !(existing?.enabled ?? false);
  const nextUpdatedAt = Math.max(nowMs, (existing?.updatedAt ?? 0) + 1);

  let optimisticState = localState;
  let optimisticRoutine: RoutineRecord | null = null;
  if (existing) {
    optimisticRoutine = {
      ...existing,
      enabled: nextEnabled,
      updatedAt: nextUpdatedAt,
    };
    optimisticState = {
      ...localState,
      routines: mergeLwwRecords(localState.routines, [optimisticRoutine]).merged,
    };
    saveAssistantSyncState(optimisticState, storage, storageKey);
  }

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      synced: false,
      item: optimisticRoutine,
      state: optimisticState,
      error: resolved.error,
    };
  }

  try {
    const updated = await resolved.client.updateRoutine(id, {
      enabled: nextEnabled,
      updatedAt: nextUpdatedAt,
    });
    const syncedMerged = mergeLwwRecords(optimisticState.routines, [updated]);
    const syncedState: AssistantSyncState = {
      ...optimisticState,
      routines: syncedMerged.merged,
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(syncedState, storage, storageKey);
    return {
      ok: true,
      synced: true,
      item: updated,
      state: syncedState,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      item: optimisticRoutine,
      state: optimisticState,
      error: toAssistantSyncFailure(err),
    };
  }
}

export async function runDesktopRoutineNow(
  id: string,
  runOptions?: RunRoutineNowOptions,
  options?: AssistantSyncOptions,
): Promise<AssistantRunResult> {
  const storage = options?.storage ?? defaultStorage;
  const storageKey = options?.storageKey ?? ASSISTANT_SYNC_STORAGE_KEY;
  const localState = loadAssistantSyncState(storage, storageKey);

  const resolved = resolveClient(options);
  if ("error" in resolved) {
    return {
      ok: false,
      run: null,
      state: localState,
      error: resolved.error,
    };
  }

  try {
    const run = await resolved.client.runRoutineNow(id, runOptions);
    const existing = localState.routines.find((r) => r.id === id);
    if (!existing) {
      return {
        ok: true,
        run,
        state: localState,
      };
    }

    const runTimestamp = run.finishedAt ?? run.startedAt;
    const updatedRoutine: RoutineRecord = {
      ...existing,
      lastRunAt: runTimestamp,
      lastRunStatus: run.status,
      updatedAt: Math.max(existing.updatedAt, runTimestamp),
    };
    const nextState: AssistantSyncState = {
      ...localState,
      routines: mergeLwwRecords(localState.routines, [updatedRoutine]).merged,
      lastSyncedAt: resolveNow(options),
    };
    saveAssistantSyncState(nextState, storage, storageKey);
    return {
      ok: true,
      run,
      state: nextState,
    };
  } catch (err) {
    return {
      ok: false,
      run: null,
      state: localState,
      error: toAssistantSyncFailure(err),
    };
  }
}

// ============================================================================
// Stateful Offline-First Store Wrapper
// ============================================================================

export class AssistantSyncStore {
  readonly #options: AssistantSyncOptions;
  readonly #listeners = new Set<AssistantSyncListener>();
  #state: AssistantSyncState;

  constructor(options: AssistantSyncOptions = {}) {
    this.#options = options;
    this.#state = loadAssistantSyncState(options.storage, options.storageKey);
  }

  getState(): AssistantSyncState {
    return this.#state;
  }

  reload(): AssistantSyncState {
    const next = loadAssistantSyncState(this.#options.storage, this.#options.storageKey);
    this.#setState(next);
    return next;
  }

  subscribe(listener: AssistantSyncListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async sync(override?: Partial<AssistantSyncOptions>): Promise<AssistantSyncResult> {
    const result = await syncAssistantState(this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async upsertAndSyncMemory(
    input: UpsertMemoryInput,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantMutationResult<MemoryRecord>> {
    const result = await upsertAndSyncMemory(input, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async deleteAndSyncMemory(
    id: string,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantMutationResult<MemoryRecord>> {
    const result = await deleteAndSyncMemory(id, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async upsertAndSyncPersona(
    input: UpsertPersonaInput,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantMutationResult<AgentPersonaRecord>> {
    const result = await upsertAndSyncPersona(input, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async deleteAndSyncPersona(
    id: string,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantMutationResult<AgentPersonaRecord>> {
    const result = await deleteAndSyncPersona(id, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async createAndSyncRoutine(
    input: CreateRoutineInput,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantMutationResult<RoutineRecord>> {
    const result = await createAndSyncRoutine(input, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async toggleAndSyncRoutine(
    id: string,
    enabled?: boolean,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantMutationResult<RoutineRecord>> {
    const result = await toggleAndSyncRoutine(id, enabled, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  async runDesktopRoutineNow(
    id: string,
    runOptions?: RunRoutineNowOptions,
    override?: Partial<AssistantSyncOptions>,
  ): Promise<AssistantRunResult> {
    const result = await runDesktopRoutineNow(id, runOptions, this.#mergeOptions(override));
    this.#setState(result.state);
    return result;
  }

  #mergeOptions(override?: Partial<AssistantSyncOptions>): AssistantSyncOptions {
    return override ? { ...this.#options, ...override } : this.#options;
  }

  #setState(next: AssistantSyncState): void {
    this.#state = next;
    for (const listener of this.#listeners) {
      try {
        listener(next);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
}
