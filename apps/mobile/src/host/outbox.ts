import { getPlatformBridge, resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import { redactSecrets } from "@openagentsinc/shared/app";
import type { PairedHostRecord, PromptImageAttachment } from "./hostClient.ts";
import { normalizeHostBaseUrl } from "./shared.ts";

/** Durable path inside `Documents/outbox/queue.json` (never `Library/Caches/`). */
export const OUTBOX_DOCUMENT_PATH = "outbox/queue.json" as const;

/** Fallback Keychain/secure-storage key used only if document-file bridge methods are absent. */
export const OUTBOX_SECURE_FALLBACK_KEY = "openagents.durable_outbox.v1" as const;

/** 5-minute active-only retry budget (paused while the app is backgrounded). */
export const OUTBOX_ACTIVE_BUDGET_MS = 300_000;

/** Equal-jitter exponential backoff base (`500 ms`) and cap (`15_000 ms`). */
export const OUTBOX_BACKOFF_BASE_MS = 500;
export const OUTBOX_BACKOFF_CAP_MS = 15_000;

/** Maximum delivery attempts before dead-lettering an item to `"failed"`. */
export const OUTBOX_MAX_ATTEMPTS = 50;

/** Maximum number of queued/failed items retained in durable storage. */
export const OUTBOX_MAX_QUEUE_SIZE = 200;

const OUTBOX_MAX_DELIVERED_IDS = 512;
const OUTBOX_MAX_ERROR_LENGTH = 500;
const DEFAULT_PERMISSION_MODE = "bypassPermissions";

/**
 * Redacts embedded credentials/tokens and bounds length before persisting or surfacing
 * outbox error strings.
 */
export function sanitizeOutboxError(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  if (trimmed.length === 0) return undefined;
  const scrubbed = redactSecrets(trimmed)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [REDACTED]")
    .replace(/\b(?:pss1\.[A-Za-z0-9._-]{8,}|oa_pair_[A-Za-z0-9._-]{8,})\b/g, "[REDACTED]");
  if (scrubbed.length <= OUTBOX_MAX_ERROR_LENGTH) {
    return scrubbed;
  }
  return `${scrubbed.slice(0, OUTBOX_MAX_ERROR_LENGTH - 1)}…`;
}

export type OutboxMutationKind = "new_thread" | "followup" | "steer" | "approval";

export type OutboxApprovalDecision = "allow" | "allow-session" | "deny";

export type OutboxItemStatus = "pending" | "sending" | "sent" | "failed";

export interface NewThreadOutboxMutation {
  readonly kind: "new_thread";
  readonly title?: string | undefined;
  readonly cwd?: string | undefined;
  readonly model?: string | undefined;
  readonly permissionMode?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly initialPrompt?: string | undefined;
  readonly images?: ReadonlyArray<PromptImageAttachment> | undefined;
  readonly sessionId?: string | undefined;
}

export interface FollowupOutboxMutation {
  readonly kind: "followup";
  readonly sessionId: string;
  readonly prompt: string;
  readonly images?: ReadonlyArray<PromptImageAttachment> | undefined;
}

export interface SteerOutboxMutation {
  readonly kind: "steer";
  readonly sessionId: string;
  readonly prompt: string;
  readonly images?: ReadonlyArray<PromptImageAttachment> | undefined;
}

export interface ApprovalOutboxMutation {
  readonly kind: "approval";
  readonly sessionId: string;
  readonly approvalId: string;
  readonly decision: OutboxApprovalDecision;
}

export type OutboxMutation =
  | NewThreadOutboxMutation
  | FollowupOutboxMutation
  | SteerOutboxMutation
  | ApprovalOutboxMutation;

export type EnqueueOutboxInput = OutboxMutation & {
  readonly clientMessageId?: string | undefined;
};

export interface OutboxItemBase {
  readonly id: string;
  readonly clientMessageId: string;
  readonly status: OutboxItemStatus;
  readonly createdAtMs: number;
  readonly activeElapsedMs: number;
  readonly lastActiveTickMs: number;
  readonly attempts: number;
  readonly nextRetryAtMs?: number | undefined;
  readonly lastError?: string | undefined;
  readonly lastHttpStatus?: number | undefined;
}

export type OutboxItem = OutboxItemBase & OutboxMutation;

type MutableOutboxRecord = {
  readonly id: string;
  readonly clientMessageId: string;
  status: OutboxItemStatus;
  readonly createdAtMs: number;
  activeElapsedMs: number;
  lastActiveTickMs: number;
  attempts: number;
  nextRetryAtMs?: number | undefined;
  lastError?: string | undefined;
  lastHttpStatus?: number | undefined;
} & OutboxMutation;

export interface OutboxStorageAdapter {
  readSync(): string | null;
  write(content: string): void | Promise<void>;
}

export type OutboxSendResult =
  | { readonly ok: true; readonly sessionId?: string | undefined }
  | {
      readonly ok: false;
      readonly status?: number | undefined;
      readonly permanent?: boolean | undefined;
      readonly error?: string | undefined;
    };

export type OutboxSendFn = (item: OutboxItem) => Promise<OutboxSendResult>;

export type OutboxListener = (items: ReadonlyArray<OutboxItem>) => void;

export interface DurableOutboxOptions {
  readonly send: OutboxSendFn;
  readonly storage?: OutboxStorageAdapter | undefined;
  readonly activeBudgetMs?: number | undefined;
  readonly backoffBaseMs?: number | undefined;
  readonly backoffCapMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly maxQueueSize?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly random?: (() => number) | undefined;
  readonly initialHidden?: boolean | undefined;
  readonly autoFlush?: boolean | undefined;
  readonly onItemSent?: ((item: OutboxItem, result: { readonly sessionId?: string | undefined }) => void) | undefined;
}

interface PersistedOutboxDocumentV1 {
  readonly schemaVersion: 1;
  readonly order: ReadonlyArray<string>;
  readonly items: ReadonlyArray<OutboxItem>;
  readonly deliveredIds: ReadonlyArray<string>;
}

export interface OABridgeDocumentLike {
  readonly readDocumentFileSync?: (relativePath: string) => string | null | undefined;
  readonly writeDocumentFile?: (relativePath: string, content: string) => void | Promise<void>;
  readonly getSecureItem?: (key: string) => string | undefined;
  readonly setSecureItem?: (key: string, value: string) => void;
}

let monotonicSeq = 0;

/**
 * Mints a time-sortable idempotency ID (`msg_<base36ts>_<seq>_<rand>`).
 * Lexicographical order matches chronological enqueue order.
 */
export function mintClientMessageId(
  nowMs: number = Date.now(),
  randomFn: () => number = Math.random,
): string {
  monotonicSeq = (monotonicSeq + 1) % 1_679_616;
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36).padStart(9, "0");
  const seqPart = monotonicSeq.toString(36).padStart(4, "0");
  const rawRand = randomFn();
  const clampedRand = Number.isFinite(rawRand) ? Math.max(0, Math.min(0.999999999, rawRand)) : 0;
  const randPart = Math.floor(clampedRand * 1_679_616)
    .toString(36)
    .padStart(4, "0");
  return `msg_${tsPart}_${seqPart}_${randPart}`;
}

/**
 * Equal-jitter exponential backoff (`500 ms` base -> `15_000 ms` cap):
 * `half + random * half`, where `exp = min(capMs, baseMs * 2^attempt)`.
 */
export function computeEqualJitterBackoffMs(
  attempt: number,
  randomUnit: number = Math.random(),
  baseMs: number = OUTBOX_BACKOFF_BASE_MS,
  capMs: number = OUTBOX_BACKOFF_CAP_MS,
): number {
  const safeBase = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : OUTBOX_BACKOFF_BASE_MS;
  const safeCap = Number.isFinite(capMs) && capMs >= safeBase ? capMs : Math.max(safeBase, OUTBOX_BACKOFF_CAP_MS);
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const exp = Math.min(safeCap, safeBase * Math.pow(2, safeAttempt));
  const half = Math.floor(exp / 2);
  const clampedRand = Number.isFinite(randomUnit) ? Math.max(0, Math.min(1, randomUnit)) : 0.5;
  return half + Math.floor(clampedRand * half);
}

/**
 * Returns true for permanent HTTP 4xx errors that should fail immediately rather than retry.
 * `408 Request Timeout` and `429 Too Many Requests` remain transient/retryable.
 */
export function isPermanentHttpStatus(status: number | undefined): boolean {
  if (status === undefined || !Number.isFinite(status)) return false;
  if (status < 400 || status >= 500) return false;
  return status !== 408 && status !== 429;
}

export function createMemoryOutboxStorage(initial: string | null = null): OutboxStorageAdapter {
  let content: string | null = initial;
  return {
    readSync(): string | null {
      return content;
    },
    write(next: string): void {
      content = next;
    },
  };
}

function resolveDefaultBridge(): OABridgeDocumentLike | null {
  try {
    return getPlatformBridge() as unknown as OABridgeDocumentLike | null;
  } catch {
    return null;
  }
}

/**
 * Default durable storage targeting `Documents/outbox/queue.json` via
 * `OABridge.readDocumentFileSync` / `OABridge.writeDocumentFile` when available,
 * with safe fallback to `OABridge.getSecureItem` / `setSecureItem` or in-memory storage.
 */
export function createDefaultOutboxStorage(
  relativePath: string = OUTBOX_DOCUMENT_PATH,
  bridgeProvider: () => OABridgeDocumentLike | null = resolveDefaultBridge,
): OutboxStorageAdapter {
  let memoryFallback: string | null = null;

  return {
    readSync(): string | null {
      const bridge = bridgeProvider();
      if (bridge && typeof bridge.readDocumentFileSync === "function") {
        try {
          const raw = bridge.readDocumentFileSync(relativePath);
          if (typeof raw === "string" && raw.length > 0) {
            return raw;
          }
          return null;
        } catch {
          // Fall through to secure storage / in-memory fallback.
        }
      }
      if (bridge && typeof bridge.getSecureItem === "function") {
        try {
          const raw = bridge.getSecureItem(OUTBOX_SECURE_FALLBACK_KEY);
          if (typeof raw === "string" && raw.length > 0) {
            return raw;
          }
          return null;
        } catch {
          // Fall through to in-memory fallback.
        }
      }
      return memoryFallback;
    },

    write(content: string): void | Promise<void> {
      memoryFallback = content;
      const bridge = bridgeProvider();
      if (bridge && typeof bridge.writeDocumentFile === "function") {
        try {
          return bridge.writeDocumentFile(relativePath, content);
        } catch {
          // Fall through to secure storage fallback.
        }
      }
      if (bridge && typeof bridge.setSecureItem === "function") {
        try {
          bridge.setSecureItem(OUTBOX_SECURE_FALLBACK_KEY, content);
        } catch {
          // Keep in-memory fallback value.
        }
      }
    },
  };
}

function isValidApprovalDecision(value: unknown): value is OutboxApprovalDecision {
  return value === "allow" || value === "allow-session" || value === "deny";
}

function cloneImages(
  images: ReadonlyArray<PromptImageAttachment> | undefined,
): ReadonlyArray<PromptImageAttachment> | undefined {
  if (!images || images.length === 0) return undefined;
  return images.map((img) => ({ ...img }));
}

function cloneItem(item: OutboxItem): OutboxItem {
  if (item.kind === "approval") {
    return { ...item };
  }
  const clonedImages = cloneImages(item.images);
  return clonedImages ? { ...item, images: clonedImages } : { ...item, images: undefined };
}

function sanitizeRestoredImages(raw: unknown): ReadonlyArray<PromptImageAttachment> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const valid: PromptImageAttachment[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    if (
      typeof obj.name !== "string" ||
      typeof obj.mimeType !== "string" ||
      typeof obj.dataBase64 !== "string"
    ) {
      continue;
    }
    valid.push({
      name: obj.name,
      mimeType: obj.mimeType,
      dataBase64: obj.dataBase64,
      ...(typeof obj.width === "number" && Number.isFinite(obj.width) ? { width: obj.width } : {}),
      ...(typeof obj.height === "number" && Number.isFinite(obj.height) ? { height: obj.height } : {}),
    });
  }
  return valid.length > 0 ? valid : undefined;
}

function normalizeRestoredItem(raw: unknown, nowMs: number): MutableOutboxRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const clientMessageId =
    typeof obj.clientMessageId === "string" && obj.clientMessageId.trim().length > 0
      ? obj.clientMessageId.trim()
      : typeof obj.id === "string" && obj.id.trim().length > 0
        ? obj.id.trim()
        : null;
  if (!clientMessageId) return null;

  const rawStatus = obj.status;
  if (rawStatus === "sent") return null;
  if (
    rawStatus !== undefined &&
    rawStatus !== "pending" &&
    rawStatus !== "sending" &&
    rawStatus !== "failed"
  ) {
    return null;
  }
  // Reset any in-flight "sending" item from a prior crash back to "pending".
  const status: OutboxItemStatus = rawStatus === "failed" ? "failed" : "pending";

  const createdAtMs =
    typeof obj.createdAtMs === "number" && Number.isFinite(obj.createdAtMs)
      ? obj.createdAtMs
      : nowMs;
  const activeElapsedMs =
    typeof obj.activeElapsedMs === "number" && Number.isFinite(obj.activeElapsedMs)
      ? Math.max(0, obj.activeElapsedMs)
      : 0;
  const attempts =
    typeof obj.attempts === "number" && Number.isFinite(obj.attempts)
      ? Math.max(0, Math.floor(obj.attempts))
      : 0;
  const lastError =
    typeof obj.lastError === "string" ? sanitizeOutboxError(obj.lastError) : undefined;
  const lastHttpStatus =
    typeof obj.lastHttpStatus === "number" && Number.isFinite(obj.lastHttpStatus)
      ? obj.lastHttpStatus
      : undefined;

  const base = {
    id: clientMessageId,
    clientMessageId,
    status,
    createdAtMs,
    activeElapsedMs,
    lastActiveTickMs: nowMs,
    attempts,
    nextRetryAtMs: undefined,
    lastError,
    lastHttpStatus,
  };

  const images = sanitizeRestoredImages(obj.images);

  if (obj.kind === "new_thread") {
    return {
      ...base,
      kind: "new_thread",
      title: typeof obj.title === "string" ? obj.title : undefined,
      cwd: typeof obj.cwd === "string" ? obj.cwd : undefined,
      model: typeof obj.model === "string" ? obj.model : undefined,
      permissionMode:
        typeof obj.permissionMode === "string" && obj.permissionMode.length > 0
          ? obj.permissionMode
          : DEFAULT_PERMISSION_MODE,
      reasoningEffort: typeof obj.reasoningEffort === "string" ? obj.reasoningEffort : undefined,
      initialPrompt: typeof obj.initialPrompt === "string" ? obj.initialPrompt : undefined,
      images,
      sessionId: typeof obj.sessionId === "string" ? obj.sessionId : undefined,
    };
  }

  if (obj.kind === "followup" || obj.kind === "steer") {
    if (typeof obj.sessionId !== "string" || obj.sessionId.length === 0) return null;
    if (typeof obj.prompt !== "string") return null;
    return {
      ...base,
      kind: obj.kind,
      sessionId: obj.sessionId,
      prompt: obj.prompt,
      images,
    };
  }

  if (obj.kind === "approval") {
    if (typeof obj.sessionId !== "string" || obj.sessionId.length === 0) return null;
    if (typeof obj.approvalId !== "string" || obj.approvalId.length === 0) return null;
    if (!isValidApprovalDecision(obj.decision)) return null;
    return {
      ...base,
      kind: "approval",
      sessionId: obj.sessionId,
      approvalId: obj.approvalId,
      decision: obj.decision,
    };
  }

  return null;
}

function extractThrownStatus(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { readonly status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) {
      return status;
    }
  }
  return undefined;
}

/**
 * Durable offline outbox backed by `Documents/outbox/queue.json`.
 *
 * Supports all 4 mutation kinds (`new_thread`, `followup`, `steer`, `approval`),
 * time-sortable `clientMessageId` idempotency, 5-minute active-only retry budget
 * paused while backgrounded, and equal-jitter exponential backoff (`500 ms` -> `15 s`).
 */
export class DurableOutbox {
  private readonly items = new Map<string, MutableOutboxRecord>();
  private readonly order: Array<string> = [];
  private readonly cancelledIds = new Set<string>();
  private readonly deliveredIds = new Set<string>();
  private readonly listeners = new Set<OutboxListener>();

  private readonly send: OutboxSendFn;
  private readonly storage: OutboxStorageAdapter;
  private readonly activeBudgetMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffCapMs: number;
  private readonly maxAttempts: number;
  private readonly maxQueueSize: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onItemSent: DurableOutboxOptions["onItemSent"];

  private hidden: boolean;
  private disposed = false;
  private activeFlushPromise: Promise<void> | null = null;
  private pendingFlushRequested = false;
  private pendingFlushForce = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(options: DurableOutboxOptions) {
    this.send = options.send;
    this.storage = options.storage ?? createDefaultOutboxStorage();
    this.activeBudgetMs = options.activeBudgetMs ?? OUTBOX_ACTIVE_BUDGET_MS;
    this.backoffBaseMs = options.backoffBaseMs ?? OUTBOX_BACKOFF_BASE_MS;
    this.backoffCapMs = options.backoffCapMs ?? OUTBOX_BACKOFF_CAP_MS;
    this.maxAttempts =
      options.maxAttempts !== undefined && Number.isFinite(options.maxAttempts)
        ? Math.max(1, Math.floor(options.maxAttempts))
        : OUTBOX_MAX_ATTEMPTS;
    this.maxQueueSize =
      options.maxQueueSize !== undefined && Number.isFinite(options.maxQueueSize)
        ? Math.max(1, Math.floor(options.maxQueueSize))
        : OUTBOX_MAX_QUEUE_SIZE;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.hidden = options.initialHidden === true;
    this.onItemSent = options.onItemSent;

    const hasPendingAfterRestore = this.restoreFromStorageSync();
    if (hasPendingAfterRestore && !this.hidden && options.autoFlush !== false) {
      this.scheduleFlushSoon();
    }
  }

  /** Enqueues a mutation with a time-sortable `clientMessageId`, persists it, and flushes. */
  enqueue(input: EnqueueOutboxInput): OutboxItem {
    const nowMs = this.now();
    const id = input.clientMessageId ?? mintClientMessageId(nowMs, this.random);

    const existing = this.items.get(id);
    if (existing) {
      return cloneItem(existing);
    }

    const base = {
      id,
      clientMessageId: id,
      createdAtMs: nowMs,
      activeElapsedMs: 0,
      lastActiveTickMs: nowMs,
      attempts: 0,
      nextRetryAtMs: undefined,
      lastError: undefined,
      lastHttpStatus: undefined,
    };

    const record = this.buildRecord(input, {
      ...base,
      status: this.deliveredIds.has(id) ? "sent" : "pending",
    });

    if (this.deliveredIds.has(id)) {
      return cloneItem(record);
    }

    this.cancelledIds.delete(id);
    this.enforceQueueCap(this.maxQueueSize - 1);
    this.items.set(id, record);
    this.order.push(id);
    this.persist();
    this.emit();

    if (!this.hidden && !this.disposed) {
      void this.flushInternal(false);
    }

    return cloneItem(record);
  }

  /** Immediately attempts delivery of all pending outbox items. */
  async flushNow(): Promise<void> {
    await this.flushInternal(true);
  }

  /** Resets a failed (or backed-off) item with a fresh 5-minute active budget and retries now. */
  retryItem(id: string): boolean {
    if (this.disposed) return false;
    const item = this.items.get(id);
    if (!item) return false;
    if (item.status === "sending") return false;

    const nowMs = this.now();
    item.status = "pending";
    item.activeElapsedMs = 0;
    item.attempts = 0;
    item.lastActiveTickMs = nowMs;
    item.nextRetryAtMs = undefined;
    item.lastError = undefined;
    item.lastHttpStatus = undefined;

    this.persist();
    this.emit();

    if (!this.hidden) {
      void this.flushNow();
    }
    return true;
  }

  /** Permanently discards an item from the outbox and persists the updated queue. */
  discardItem(id: string): boolean {
    const item = this.items.get(id);
    if (!item) return false;

    this.items.delete(id);
    this.removeOrderId(id);
    this.cancelledIds.add(id);
    this.persist();
    this.emit();
    return true;
  }

  /** Lists outbox items in FIFO order, optionally filtered to a single `sessionId`. */
  listItems(sessionId?: string): ReadonlyArray<OutboxItem> {
    const out: OutboxItem[] = [];
    for (const id of this.order) {
      const item = this.items.get(id);
      if (!item) continue;
      if (sessionId !== undefined && item.sessionId !== sessionId) continue;
      out.push(cloneItem(item));
    }
    return out;
  }

  /** Subscribes to outbox state transitions and returns an unsubscribe handle. */
  subscribe(listener: OutboxListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Pauses the 5-minute active retry budget while the app is backgrounded (`hidden = true`),
   * and resumes + immediately flushes pending items when foregrounded (`hidden = false`).
   */
  setHidden(hidden: boolean): void {
    if (this.disposed || this.hidden === hidden) return;
    const nowMs = this.now();

    if (hidden) {
      // Bank elapsed active time up to the moment we enter background.
      for (const item of this.items.values()) {
        if (item.status === "pending" || item.status === "sending") {
          item.activeElapsedMs += Math.max(0, nowMs - item.lastActiveTickMs);
        }
        item.lastActiveTickMs = nowMs;
      }
      this.hidden = true;
      this.clearRetryTimer();
      this.persist();
      return;
    }

    // Returning to foreground: do NOT charge background wall time against active budget.
    for (const item of this.items.values()) {
      item.lastActiveTickMs = nowMs;
      if (item.status === "pending") {
        item.nextRetryAtMs = undefined;
      }
    }
    this.hidden = false;
    this.persist();
    void this.flushNow();
  }

  isHidden(): boolean {
    return this.hidden;
  }

  /** Waits for any queued asynchronous storage writes to finish. */
  async waitForPersistence(): Promise<void> {
    await this.persistChain;
  }

  /** Stops all retry timers and clears active subscribers. */
  dispose(): void {
    this.disposed = true;
    this.clearRetryTimer();
    this.listeners.clear();
  }

  private buildRecord(
    input: EnqueueOutboxInput,
    base: Omit<MutableOutboxRecord, keyof OutboxMutation>,
  ): MutableOutboxRecord {
    if (input.kind === "new_thread") {
      return {
        ...base,
        kind: "new_thread",
        title: input.title,
        cwd: input.cwd,
        model: input.model,
        permissionMode: input.permissionMode ?? DEFAULT_PERMISSION_MODE,
        reasoningEffort: input.reasoningEffort,
        initialPrompt: input.initialPrompt,
        images: cloneImages(input.images),
        sessionId: input.sessionId,
      };
    }
    if (input.kind === "followup") {
      return {
        ...base,
        kind: "followup",
        sessionId: input.sessionId,
        prompt: input.prompt,
        images: cloneImages(input.images),
      };
    }
    if (input.kind === "steer") {
      return {
        ...base,
        kind: "steer",
        sessionId: input.sessionId,
        prompt: input.prompt,
        images: cloneImages(input.images),
      };
    }
    return {
      ...base,
      kind: "approval",
      sessionId: input.sessionId,
      approvalId: input.approvalId,
      decision: input.decision,
    };
  }

  private enforceQueueCap(maxAllowed: number): boolean {
    const cap = Math.max(0, maxAllowed);
    let evicted = false;
    while (this.order.length > cap) {
      let evictIdx = this.order.findIndex((id) => this.items.get(id)?.status === "failed");
      if (evictIdx < 0) {
        evictIdx = this.order.findIndex((id) => this.items.get(id)?.status !== "sending");
      }
      if (evictIdx < 0) {
        evictIdx = 0;
      }
      const evictId = this.order[evictIdx];
      if (evictId === undefined) break;
      this.order.splice(evictIdx, 1);
      this.items.delete(evictId);
      this.cancelledIds.add(evictId);
      evicted = true;
    }
    return evicted;
  }

  private restoreFromStorageSync(): boolean {
    const nowMs = this.now();
    let needsRepairPersist = false;
    let hasPending = false;

    try {
      const raw = this.storage.readSync();
      if (!raw || raw.trim().length === 0) {
        return false;
      }
      const parsed = JSON.parse(raw) as Partial<PersistedOutboxDocumentV1>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return false;
      }

      if (Array.isArray(parsed.deliveredIds)) {
        const validDelivered: string[] = [];
        for (const id of parsed.deliveredIds) {
          if (typeof id === "string" && id.length > 0) {
            validDelivered.push(id);
          }
        }
        const tail =
          validDelivered.length > OUTBOX_MAX_DELIVERED_IDS
            ? validDelivered.slice(validDelivered.length - OUTBOX_MAX_DELIVERED_IDS)
            : validDelivered;
        for (const id of tail) {
          this.deliveredIds.add(id);
        }
      }

      if (Array.isArray(parsed.items)) {
        const byId = new Map<string, MutableOutboxRecord>();
        for (const candidate of parsed.items) {
          if (
            candidate &&
            typeof candidate === "object" &&
            !Array.isArray(candidate) &&
            (candidate as { readonly status?: unknown }).status === "sending"
          ) {
            needsRepairPersist = true;
          }
          const normalized = normalizeRestoredItem(candidate, nowMs);
          if (!normalized) {
            needsRepairPersist = true;
            continue;
          }
          if (this.deliveredIds.has(normalized.clientMessageId)) continue;
          byId.set(normalized.clientMessageId, normalized);
          if (normalized.status === "pending") {
            hasPending = true;
          }
        }

        const orderedIds = Array.isArray(parsed.order) ? parsed.order : [];
        const added = new Set<string>();
        for (const id of orderedIds) {
          if (typeof id !== "string") continue;
          const item = byId.get(id);
          if (item && !added.has(id)) {
            this.items.set(id, item);
            this.order.push(id);
            added.add(id);
          }
        }
        for (const [id, item] of byId.entries()) {
          if (!added.has(id)) {
            this.items.set(id, item);
            this.order.push(id);
          }
        }

        if (this.enforceQueueCap(this.maxQueueSize)) {
          needsRepairPersist = true;
          hasPending = Array.from(this.items.values()).some((item) => item.status === "pending");
        }
      }
    } catch {
      // Corrupt or unreadable queue.json starts clean without crashing cold boot.
      return false;
    }

    if (needsRepairPersist) {
      this.persist();
    }
    return hasPending;
  }

  private flushInternal(force: boolean): Promise<void> {
    if (this.disposed || this.hidden) return Promise.resolve();
    if (this.activeFlushPromise !== null) {
      this.pendingFlushRequested = true;
      if (force) {
        this.pendingFlushForce = true;
      }
      return this.activeFlushPromise;
    }

    const run = (async () => {
      let nextForce = force;
      try {
        while (!this.disposed && !this.hidden) {
          this.pendingFlushRequested = false;
          this.pendingFlushForce = false;
          await this.runFlushPass(nextForce);
          if (!this.pendingFlushRequested || this.disposed || this.hidden) {
            break;
          }
          nextForce = this.pendingFlushForce;
        }
      } finally {
        this.activeFlushPromise = null;
        this.pendingFlushRequested = false;
        this.pendingFlushForce = false;
      }

      if (!this.disposed && !this.hidden) {
        this.scheduleNextRetryTimer();
      }
    })();

    this.activeFlushPromise = run;
    return run;
  }

  private async runFlushPass(force: boolean): Promise<void> {
    this.clearRetryTimer();

    const snapshotIds = [...this.order];
    for (const id of snapshotIds) {
      if (this.disposed || this.hidden) break;

      const item = this.items.get(id);
      if (!item) continue;
      if (item.status !== "pending") continue;
      if (this.cancelledIds.has(id)) {
        this.items.delete(id);
        this.removeOrderId(id);
        continue;
      }

      const nowBefore = this.now();
      item.activeElapsedMs += Math.max(0, nowBefore - item.lastActiveTickMs);
      item.lastActiveTickMs = nowBefore;

      if (item.activeElapsedMs >= this.activeBudgetMs || item.attempts >= this.maxAttempts) {
        item.status = "failed";
        item.nextRetryAtMs = undefined;
        item.lastError =
          item.lastError ??
          (item.attempts >= this.maxAttempts
            ? `Delivery failed after ${this.maxAttempts} attempts`
            : "Delivery timed out after 5 minutes of active retries");
        this.persist();
        this.emit();
        continue;
      }

      if (!force && item.nextRetryAtMs !== undefined && nowBefore < item.nextRetryAtMs) {
        continue;
      }

      item.status = "sending";
      item.attempts += 1;
      item.nextRetryAtMs = undefined;
      this.persist();
      this.emit();

      let result: OutboxSendResult;
      try {
        result = await this.send(cloneItem(item));
      } catch (err) {
        const thrownStatus = extractThrownStatus(err);
        result = {
          ok: false,
          status: thrownStatus,
          permanent: isPermanentHttpStatus(thrownStatus),
          error: err instanceof Error ? err.message : String(err),
        };
      }

      if (this.disposed || this.cancelledIds.has(id) || this.items.get(id) !== item) {
        continue;
      }

      if (result.ok) {
        const sentSnapshot: OutboxItem = cloneItem({ ...item, status: "sent" });
        this.items.delete(id);
        this.removeOrderId(id);
        this.recordDeliveredId(id);
        this.persist();
        try {
          this.onItemSent?.(sentSnapshot, { sessionId: result.sessionId });
        } catch {
          // Isolate callback errors so remaining queued items still flush.
        }
        this.emit();
        continue;
      }

      const nowAfter = this.now();
      if (!this.hidden) {
        item.activeElapsedMs += Math.max(0, nowAfter - item.lastActiveTickMs);
      }
      item.lastActiveTickMs = nowAfter;
      item.lastHttpStatus = result.status;
      if (result.error) {
        item.lastError = sanitizeOutboxError(result.error);
      } else if (result.status !== undefined) {
        item.lastError = `Request failed (HTTP ${result.status})`;
      }

      const permanent = result.permanent === true || isPermanentHttpStatus(result.status);
      const budgetExhausted = item.activeElapsedMs >= this.activeBudgetMs;
      const attemptsExhausted = item.attempts >= this.maxAttempts;

      if (permanent || budgetExhausted || attemptsExhausted) {
        item.status = "failed";
        item.nextRetryAtMs = undefined;
        if (!item.lastError) {
          item.lastError = attemptsExhausted
            ? `Delivery failed after ${this.maxAttempts} attempts`
            : "Delivery timed out after 5 minutes of active retries";
        }
      } else {
        item.status = "pending";
        const delayMs = computeEqualJitterBackoffMs(
          Math.max(0, item.attempts - 1),
          this.random(),
          this.backoffBaseMs,
          this.backoffCapMs,
        );
        item.nextRetryAtMs = nowAfter + delayMs;
      }

      this.persist();
      this.emit();
    }
  }

  private scheduleFlushSoon(): void {
    if (this.disposed || this.hidden || this.retryTimer !== undefined) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.flushInternal(true);
    }, 0);
  }

  private scheduleNextRetryTimer(): void {
    if (this.disposed || this.hidden || this.retryTimer !== undefined) return;

    let earliestAtMs: number | undefined;
    const nowMs = this.now();

    for (const item of this.items.values()) {
      if (item.status !== "pending") continue;
      const targetAt =
        item.nextRetryAtMs !== undefined
          ? item.nextRetryAtMs
          : nowMs +
            computeEqualJitterBackoffMs(
              Math.max(0, item.attempts - 1),
              this.random(),
              this.backoffBaseMs,
              this.backoffCapMs,
            );
      if (earliestAtMs === undefined || targetAt < earliestAtMs) {
        earliestAtMs = targetAt;
      }
    }

    if (earliestAtMs === undefined) return;

    const waitMs = Math.max(0, earliestAtMs - nowMs);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.flushInternal(false);
    }, waitMs);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private recordDeliveredId(id: string): void {
    this.deliveredIds.add(id);
    if (this.deliveredIds.size > OUTBOX_MAX_DELIVERED_IDS) {
      const oldest = this.deliveredIds.values().next().value;
      if (oldest !== undefined) {
        this.deliveredIds.delete(oldest);
      }
    }
  }

  private removeOrderId(id: string): void {
    const idx = this.order.indexOf(id);
    if (idx >= 0) {
      this.order.splice(idx, 1);
    }
  }

  private emit(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.listItems();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors so outbox state transitions never fail.
      }
    }
  }

  private persist(): void {
    const doc: PersistedOutboxDocumentV1 = {
      schemaVersion: 1,
      order: [...this.order],
      items: this.listItems(),
      deliveredIds: Array.from(this.deliveredIds),
    };
    const serialized = JSON.stringify(doc);
    try {
      const writeResult = this.storage.write(serialized);
      if (writeResult && typeof (writeResult as Promise<void>).then === "function") {
        this.persistChain = this.persistChain
          .catch(() => undefined)
          .then(() => writeResult)
          .catch(() => undefined);
      }
    } catch {
      // Never crash runtime on storage write error.
    }
  }
}

export interface HostOutboxTransport {
  readonly getHost: () => PairedHostRecord | null;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
}

async function postHostJson(
  fetchImpl: typeof globalThis.fetch,
  host: PairedHostRecord,
  path: string,
  clientMessageId: string,
  body: Record<string, unknown>,
): Promise<{ readonly status: number; readonly data: Record<string, unknown> | null }> {
  const baseUrl = normalizeHostBaseUrl(host.activeUrl);
  const res = await fetchImpl(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${host.sessionToken}`,
      "X-Idempotency-Key": clientMessageId,
    },
    body: JSON.stringify(body),
  });
  let data: Record<string, unknown> | null = null;
  try {
    const parsed = (await res.json()) as unknown;
    if (parsed && typeof parsed === "object") {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

function extractErrorMessage(data: Record<string, unknown> | null, status: number): string {
  if (typeof data?.message === "string" && data.message.length > 0) {
    return sanitizeOutboxError(data.message) ?? `Host returned HTTP ${status}`;
  }
  if (typeof data?.error === "string" && data.error.length > 0) {
    return sanitizeOutboxError(data.error) ?? `Host returned HTTP ${status}`;
  }
  return `Host returned HTTP ${status}`;
}

/**
 * Default HTTP sender wiring all 4 outbox mutation kinds to the paired OpenAgents daemon host.
 */
export function createHostOutboxSender(transport: HostOutboxTransport): OutboxSendFn {
  return async (item) => {
    const host = transport.getHost();
    if (!host) {
      return { ok: false, error: "Waiting for host" };
    }
    const fetchImpl = resolveRuntimeFetch(transport.fetchImpl);

    if (item.kind === "new_thread") {
      const createRes = await postHostJson(fetchImpl, host, "/api/session", item.clientMessageId, {
        clientMessageId: item.clientMessageId,
        ...(item.title ? { title: item.title } : {}),
        ...(item.cwd ? { cwd: item.cwd } : {}),
        ...(item.model ? { model: item.model } : {}),
        permissionMode: item.permissionMode ?? DEFAULT_PERMISSION_MODE,
        ...(item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {}),
      });
      if (createRes.status < 200 || createRes.status >= 300) {
        return {
          ok: false,
          status: createRes.status,
          error: extractErrorMessage(createRes.data, createRes.status),
        };
      }
      const sessionObj =
        createRes.data?.session && typeof createRes.data.session === "object"
          ? (createRes.data.session as Record<string, unknown>)
          : createRes.data;
      const createdSessionId =
        typeof sessionObj?.id === "string" ? sessionObj.id : item.sessionId;

      if (item.initialPrompt && item.initialPrompt.trim().length > 0 && createdSessionId) {
        const promptRes = await postHostJson(
          fetchImpl,
          host,
          `/api/session/${encodeURIComponent(createdSessionId)}/prompt`,
          item.clientMessageId,
          {
            clientMessageId: item.clientMessageId,
            prompt: item.initialPrompt,
            delivery: "prompt",
            ...(item.images && item.images.length > 0
              ? {
                  images: item.images.map((img) => ({
                    name: img.name,
                    mimeType: img.mimeType,
                    dataBase64: img.dataBase64,
                  })),
                }
              : {}),
          },
        );
        if (promptRes.status < 200 || promptRes.status >= 300) {
          return {
            ok: false,
            status: promptRes.status,
            error: extractErrorMessage(promptRes.data, promptRes.status),
          };
        }
      }
      return { ok: true, sessionId: createdSessionId };
    }

    if (item.kind === "followup" || item.kind === "steer") {
      const delivery = item.kind === "steer" ? "steer" : "prompt";
      const res = await postHostJson(
        fetchImpl,
        host,
        `/api/session/${encodeURIComponent(item.sessionId)}/prompt`,
        item.clientMessageId,
        {
          clientMessageId: item.clientMessageId,
          prompt: item.prompt,
          delivery,
          ...(item.images && item.images.length > 0
            ? {
                images: item.images.map((img) => ({
                  name: img.name,
                  mimeType: img.mimeType,
                  dataBase64: img.dataBase64,
                })),
              }
            : {}),
        },
      );
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, sessionId: item.sessionId };
      }
      return {
        ok: false,
        status: res.status,
        error: extractErrorMessage(res.data, res.status),
      };
    }

    // kind === "approval"
    const res = await postHostJson(
      fetchImpl,
      host,
      `/api/session/${encodeURIComponent(item.sessionId)}/approval/${encodeURIComponent(item.approvalId)}`,
      item.clientMessageId,
      {
        clientMessageId: item.clientMessageId,
        decision: item.decision,
      },
    );
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, sessionId: item.sessionId };
    }
    return {
      ok: false,
      status: res.status,
      error: extractErrorMessage(res.data, res.status),
    };
  };
}
