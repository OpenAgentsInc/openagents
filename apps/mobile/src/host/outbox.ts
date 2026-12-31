import { getPlatformBridge, resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import { PlatformBridgeService } from "@openagentsinc/client-runtime";
import { redactSecrets } from "@openagentsinc/shared/app";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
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

// ============================================================================
// Typed Effect Errors
// ============================================================================

export class OutboxDeliveryError extends Data.TaggedError("OutboxDeliveryError")<{
  readonly status?: number | undefined;
  readonly permanent: boolean;
  readonly message: string;
}> {}

export class OutboxStorageError extends Data.TaggedError("OutboxStorageError")<{
  readonly operation: "read" | "write";
  readonly message: string;
}> {}

// ============================================================================
// Effect Schema Decoders for Persisted `Documents/outbox/queue.json`
// ============================================================================

export const OutboxPromptImageSchema = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  dataBase64: Schema.String,
  width: Schema.optional(Schema.Finite),
  height: Schema.optional(Schema.Finite),
});

export const OutboxApprovalDecisionSchema = Schema.Literals(["allow", "allow-session", "deny"]);

export const OutboxItemStatusSchema = Schema.Literals(["pending", "sending", "sent", "failed"]);

const PersistedOutboxEnvelopeSchema = Schema.Struct({
  schemaVersion: Schema.optional(Schema.Number),
  order: Schema.optional(Schema.Array(Schema.Unknown)),
  items: Schema.optional(Schema.Array(Schema.Unknown)),
  deliveredIds: Schema.optional(Schema.Array(Schema.Unknown)),
});

const PersistedOutboxRawItemSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  clientMessageId: Schema.optional(Schema.String),
  status: Schema.optional(OutboxItemStatusSchema),
  kind: Schema.Literals(["new_thread", "followup", "steer", "approval"]),
  createdAtMs: Schema.optional(Schema.Finite),
  activeElapsedMs: Schema.optional(Schema.Finite),
  attempts: Schema.optional(Schema.Finite),
  lastError: Schema.optional(Schema.String),
  lastHttpStatus: Schema.optional(Schema.Finite),
  images: Schema.optional(Schema.Array(Schema.Unknown)),
  title: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  permissionMode: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.String),
  initialPrompt: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  approvalId: Schema.optional(Schema.String),
  decision: Schema.optional(OutboxApprovalDecisionSchema),
});

const decodeOutboxEnvelope = Schema.decodeUnknownOption(PersistedOutboxEnvelopeSchema);
const decodeOutboxRawItem = Schema.decodeUnknownOption(PersistedOutboxRawItemSchema);
const decodeOutboxPromptImage = Schema.decodeUnknownOption(OutboxPromptImageSchema);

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
  readonly onItemSent?: (
    item: OutboxItem,
    result: { readonly sessionId?: string | undefined },
  ) => void;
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
  const safeCap =
    Number.isFinite(capMs) && capMs >= safeBase ? capMs : Math.max(safeBase, OUTBOX_BACKOFF_CAP_MS);
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const exp = Math.min(safeCap, safeBase * Math.pow(2, safeAttempt));
  const half = Math.floor(exp / 2);
  const clampedRand = Number.isFinite(randomUnit) ? Math.max(0, Math.min(1, randomUnit)) : 0.5;
  return half + Math.floor(clampedRand * half);
}

/**
 * Effect `4.2.0` `Schedule` for bounded equal-jitter exponential backoff (`500 ms` -> `15 s`).
 */
export function makeOutboxBackoffSchedule(options?: {
  readonly baseMs?: number | undefined;
  readonly capMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly random?: (() => number) | undefined;
}): Schedule.Schedule<Duration.Duration> {
  const safeBase =
    options?.baseMs !== undefined && Number.isFinite(options.baseMs) && options.baseMs > 0
      ? options.baseMs
      : OUTBOX_BACKOFF_BASE_MS;
  const safeCap =
    options?.capMs !== undefined && Number.isFinite(options.capMs) && options.capMs >= safeBase
      ? options.capMs
      : Math.max(safeBase, OUTBOX_BACKOFF_CAP_MS);
  const maxRetries =
    options?.maxRetries !== undefined && Number.isFinite(options.maxRetries)
      ? Math.max(0, Math.floor(options.maxRetries))
      : OUTBOX_MAX_ATTEMPTS - 1;
  const randomFn = options?.random ?? Math.random;

  const backoff = Schedule.exponential(Duration.millis(safeBase)).pipe(
    Schedule.modifyDelay(({ attempt }) =>
      Effect.succeed(
        Duration.millis(
          computeEqualJitterBackoffMs(Math.max(0, attempt - 1), randomFn(), safeBase, safeCap),
        ),
      ),
    ),
  );
  return Schedule.max([backoff, Schedule.recurs(maxRetries)]);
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
 * Single-attempt Effect `4.2.0` outbox delivery returning a typed `OutboxDeliveryError`.
 */
export function deliverOutboxItemEffect(
  item: OutboxItem,
  send: OutboxSendFn,
): Effect.Effect<{ readonly sessionId?: string | undefined }, OutboxDeliveryError> {
  return Effect.tryPromise({
    try: () => send(item),
    catch: (err) => {
      const status = extractThrownStatus(err);
      return new OutboxDeliveryError({
        status,
        permanent: isPermanentHttpStatus(status),
        message: sanitizeOutboxError(err instanceof Error ? err.message : String(err)) ?? "Delivery failed",
      });
    },
  }).pipe(
    Effect.flatMap((result) => {
      if (result.ok) {
        return Effect.succeed({ sessionId: result.sessionId });
      }
      const permanent = result.permanent === true || isPermanentHttpStatus(result.status);
      const message =
        sanitizeOutboxError(result.error) ??
        (result.status !== undefined
          ? `Request failed (HTTP ${result.status})`
          : "Outbox delivery failed");
      return Effect.fail(
        new OutboxDeliveryError({
          status: result.status,
          permanent,
          message,
        }),
      );
    }),
  );
}

/**
 * Retries a single outbox item using Effect `4.2.0` `Effect.retry` + `makeOutboxBackoffSchedule`,
 * halting immediately on permanent 4xx errors (`!err.permanent`).
 */
export function deliverOutboxItemWithRetryEffect(
  item: OutboxItem,
  send: OutboxSendFn,
  options?: {
    readonly baseMs?: number | undefined;
    readonly capMs?: number | undefined;
    readonly maxRetries?: number | undefined;
    readonly random?: (() => number) | undefined;
  },
): Effect.Effect<{ readonly sessionId?: string | undefined }, OutboxDeliveryError> {
  return deliverOutboxItemEffect(item, send).pipe(
    Effect.retry({
      schedule: makeOutboxBackoffSchedule(options),
      while: (err) => !err.permanent,
    }),
  );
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
 * Effect Layer-backed outbox storage resolving `PlatformBridgeService` without
 * reading global singletons.
 */
export const createPlatformBridgeOutboxStorageEffect = (
  relativePath: string = OUTBOX_DOCUMENT_PATH,
): Effect.Effect<OutboxStorageAdapter, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService;
    return createDefaultOutboxStorage(relativePath, () => bridge as unknown as OABridgeDocumentLike);
  });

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

function sanitizeRestoredImages(
  raw: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<PromptImageAttachment> | undefined {
  if (!raw || raw.length === 0) return undefined;
  const valid: PromptImageAttachment[] = [];
  for (const entry of raw) {
    const decoded = decodeOutboxPromptImage(entry);
    if (Option.isNone(decoded)) continue;
    const img = decoded.value;
    valid.push({
      name: img.name,
      mimeType: img.mimeType,
      dataBase64: img.dataBase64,
      ...(img.width !== undefined ? { width: img.width } : {}),
      ...(img.height !== undefined ? { height: img.height } : {}),
    });
  }
  return valid.length > 0 ? valid : undefined;
}

function normalizeRestoredItem(raw: unknown, nowMs: number): MutableOutboxRecord | null {
  const decoded = decodeOutboxRawItem(raw);
  if (Option.isNone(decoded)) return null;
  const obj = decoded.value;

  const clientMessageId =
    obj.clientMessageId && obj.clientMessageId.trim().length > 0
      ? obj.clientMessageId.trim()
      : obj.id && obj.id.trim().length > 0
        ? obj.id.trim()
        : null;
  if (!clientMessageId) return null;

  if (obj.status === "sent") return null;
  // Reset any in-flight "sending" item from a prior crash back to "pending".
  const status: OutboxItemStatus = obj.status === "failed" ? "failed" : "pending";

  const base = {
    id: clientMessageId,
    clientMessageId,
    status,
    createdAtMs: obj.createdAtMs ?? nowMs,
    activeElapsedMs: Math.max(0, obj.activeElapsedMs ?? 0),
    lastActiveTickMs: nowMs,
    attempts: Math.max(0, Math.floor(obj.attempts ?? 0)),
    nextRetryAtMs: undefined,
    lastError: sanitizeOutboxError(obj.lastError),
    lastHttpStatus: obj.lastHttpStatus,
  };

  const images = sanitizeRestoredImages(obj.images);

  if (obj.kind === "new_thread") {
    return {
      ...base,
      kind: "new_thread",
      title: obj.title,
      cwd: obj.cwd,
      model: obj.model,
      permissionMode:
        obj.permissionMode && obj.permissionMode.length > 0
          ? obj.permissionMode
          : DEFAULT_PERMISSION_MODE,
      reasoningEffort: obj.reasoningEffort,
      initialPrompt: obj.initialPrompt,
      images,
      sessionId: obj.sessionId,
    };
  }

  if (obj.kind === "followup" || obj.kind === "steer") {
    if (!obj.sessionId || obj.sessionId.length === 0) return null;
    if (obj.prompt === undefined) return null;
    return {
      ...base,
      kind: obj.kind,
      sessionId: obj.sessionId,
      prompt: obj.prompt,
      images,
    };
  }

  if (!obj.sessionId || obj.sessionId.length === 0) return null;
  if (!obj.approvalId || obj.approvalId.length === 0) return null;
  if (!obj.decision) return null;
  return {
    ...base,
    kind: "approval",
    sessionId: obj.sessionId,
    approvalId: obj.approvalId,
    decision: obj.decision,
  };
}

/**
 * Durable offline outbox backed by `Documents/outbox/queue.json` and powered by
 * Effect `4.2.0` (`Schema` decoding, `Semaphore(1)` flush serialization, typed
 * `OutboxDeliveryError`, and `Fiber`-scoped `Effect.sleep` backoff timers).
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
  private readonly flushSemaphore = Semaphore.makeUnsafe(1);

  private hidden: boolean;
  private disposed = false;
  private activeFlushPromise: Promise<void> | null = null;
  private pendingFlushRequested = false;
  private pendingFlushForce = false;
  private retryFiber: Fiber.Fiber<void, never> | undefined;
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

  /** Stops all retry fibers and clears active subscribers. */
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
      const decodedEnvelope = decodeOutboxEnvelope(JSON.parse(raw) as unknown);
      if (Option.isNone(decodedEnvelope)) {
        return false;
      }
      const parsed = decodedEnvelope.value;

      if (parsed.deliveredIds) {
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

      if (parsed.items) {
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

        const orderedIds = parsed.order ?? [];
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

    const self = this;
    const flushEffect = this.flushSemaphore.withPermits(1)(
      Effect.gen(function* () {
        let nextForce = force;
        while (!self.disposed && !self.hidden) {
          self.pendingFlushRequested = false;
          self.pendingFlushForce = false;
          yield* self.runFlushPassEffect(nextForce);
          if (!self.pendingFlushRequested || self.disposed || self.hidden) {
            break;
          }
          nextForce = self.pendingFlushForce;
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            self.activeFlushPromise = null;
            self.pendingFlushRequested = false;
            self.pendingFlushForce = false;
            if (!self.disposed && !self.hidden) {
              self.scheduleNextRetryTimer();
            }
          }),
        ),
      ),
    );

    const run = Effect.runPromise(flushEffect);
    this.activeFlushPromise = run;
    return run;
  }

  private runFlushPassEffect(force: boolean): Effect.Effect<void> {
    const self = this;
    return Effect.gen(function* () {
      self.clearRetryTimer();

      const snapshotIds = [...self.order];
      for (const id of snapshotIds) {
        if (self.disposed || self.hidden) break;

        const item = self.items.get(id);
        if (!item) continue;
        if (item.status !== "pending") continue;
        if (self.cancelledIds.has(id)) {
          self.items.delete(id);
          self.removeOrderId(id);
          continue;
        }

        const nowBefore = self.now();
        item.activeElapsedMs += Math.max(0, nowBefore - item.lastActiveTickMs);
        item.lastActiveTickMs = nowBefore;

        if (item.activeElapsedMs >= self.activeBudgetMs || item.attempts >= self.maxAttempts) {
          item.status = "failed";
          item.nextRetryAtMs = undefined;
          item.lastError =
            item.lastError ??
            (item.attempts >= self.maxAttempts
              ? `Delivery failed after ${self.maxAttempts} attempts`
              : "Delivery timed out after 5 minutes of active retries");
          self.persist();
          self.emit();
          continue;
        }

        if (!force && item.nextRetryAtMs !== undefined && nowBefore < item.nextRetryAtMs) {
          continue;
        }

        item.status = "sending";
        item.attempts += 1;
        item.nextRetryAtMs = undefined;
        self.persist();
        self.emit();

        const deliveryOutcome = yield* Effect.result(
          deliverOutboxItemEffect(cloneItem(item), self.send),
        );

        if (self.disposed || self.cancelledIds.has(id) || self.items.get(id) !== item) {
          continue;
        }

        if (deliveryOutcome._tag === "Success") {
          const sentSnapshot: OutboxItem = cloneItem({ ...item, status: "sent" });
          self.items.delete(id);
          self.removeOrderId(id);
          self.recordDeliveredId(id);
          self.persist();
          try {
            self.onItemSent?.(sentSnapshot, { sessionId: deliveryOutcome.success.sessionId });
          } catch {
            // Isolate callback errors so remaining queued items still flush.
          }
          self.emit();
          continue;
        }

        const err = deliveryOutcome.failure;
        const nowAfter = self.now();
        if (!self.hidden) {
          item.activeElapsedMs += Math.max(0, nowAfter - item.lastActiveTickMs);
        }
        item.lastActiveTickMs = nowAfter;
        item.lastHttpStatus = err.status;
        item.lastError = err.message;

        const budgetExhausted = item.activeElapsedMs >= self.activeBudgetMs;
        const attemptsExhausted = item.attempts >= self.maxAttempts;

        if (err.permanent || budgetExhausted || attemptsExhausted) {
          item.status = "failed";
          item.nextRetryAtMs = undefined;
          if (!item.lastError) {
            item.lastError = attemptsExhausted
              ? `Delivery failed after ${self.maxAttempts} attempts`
              : "Delivery timed out after 5 minutes of active retries";
          }
        } else {
          item.status = "pending";
          const delayMs = computeEqualJitterBackoffMs(
            Math.max(0, item.attempts - 1),
            self.random(),
            self.backoffBaseMs,
            self.backoffCapMs,
          );
          item.nextRetryAtMs = nowAfter + delayMs;
        }

        self.persist();
        self.emit();
      }
    });
  }

  private scheduleRetryAfter(delayMs: number, force: boolean): void {
    if (this.disposed || this.hidden || this.retryFiber !== undefined) return;
    const fiber = Effect.runFork(
      Effect.sleep(Duration.millis(Math.max(0, delayMs))).pipe(
        Effect.andThen(
          Effect.sync(() => {
            if (this.retryFiber === fiber) {
              this.retryFiber = undefined;
            }
            if (!this.disposed && !this.hidden) {
              void this.flushInternal(force);
            }
          }),
        ),
      ),
    );
    this.retryFiber = fiber;
  }

  private scheduleFlushSoon(): void {
    this.scheduleRetryAfter(0, true);
  }

  private scheduleNextRetryTimer(): void {
    if (this.disposed || this.hidden || this.retryFiber !== undefined) return;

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
    this.scheduleRetryAfter(waitMs, false);
  }

  private clearRetryTimer(): void {
    if (this.retryFiber !== undefined) {
      const fiber = this.retryFiber;
      this.retryFiber = undefined;
      Effect.runFork(Fiber.interrupt(fiber));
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
