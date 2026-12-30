import type { PsiPlatform } from "psi-platform";
import { getPsiPlatform, hostLink, type HostLinkClient } from "./hostLink.ts";

export type OutboxOperationKind = "new_thread" | "followup" | "steer" | "approval";

export type OutboxApprovalDecision = "allow" | "deny" | "allow_always";

export type OutboxItemStatus = "queued" | "sending" | "failed";

export interface OutboxAttachmentRef {
  readonly id: string;
  readonly fileName: string;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly storedPath?: string | undefined;
  readonly base64Data?: string | undefined;
}

export interface DurableOutboxItem {
  readonly clientMessageId: string;
  readonly kind: OutboxOperationKind;
  readonly hostId: string;
  readonly sessionId: string;
  readonly prompt?: string | undefined;
  readonly attachments?: ReadonlyArray<OutboxAttachmentRef> | undefined;
  readonly sessionTitle?: string | undefined;
  readonly model?: string | undefined;
  readonly worktreeName?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly useWorktree?: boolean | undefined;
  readonly permissionMode?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly approvalId?: string | undefined;
  readonly approvalDecision?: OutboxApprovalDecision | undefined;
  readonly approvalReason?: string | undefined;
  readonly enqueuedAtMs: number;
  activeElapsedMs: number;
  attempts: number;
  lastTickMs: number;
  status: OutboxItemStatus;
  lastError?: string | undefined;
}

export interface EnqueueOutboxInput {
  readonly clientMessageId?: string | undefined;
  readonly kind: OutboxOperationKind;
  readonly hostId: string;
  readonly sessionId: string;
  readonly prompt?: string | undefined;
  readonly attachments?: ReadonlyArray<OutboxAttachmentRef> | undefined;
  readonly sessionTitle?: string | undefined;
  readonly model?: string | undefined;
  readonly worktreeName?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly useWorktree?: boolean | undefined;
  readonly permissionMode?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly approvalId?: string | undefined;
  readonly approvalDecision?: OutboxApprovalDecision | undefined;
  readonly approvalReason?: string | undefined;
  readonly nowMs?: number | undefined;
}

interface PersistedOutboxDocumentV1 {
  readonly schemaVersion: 1;
  readonly order: ReadonlyArray<string>;
  readonly items: ReadonlyArray<DurableOutboxItem>;
  readonly deliveredIds: ReadonlyArray<string>;
}

/** Stored inside durable `Documents/outbox/queue.json` (never `Library/Caches/`). */
export const OUTBOX_DOCUMENT_PATH = "outbox/queue.json" as const;

/** 5-minute active-only retry budget (paused while the app is backgrounded). */
export const OUTBOX_MAX_ACTIVE_RETRY_MS = 5 * 60 * 1_000;

export const OUTBOX_BACKOFF_BASE_MS = 500;
export const OUTBOX_BACKOFF_CAP_MS = 15_000;
const OUTBOX_MAX_DELIVERED_DEDUPE_IDS = 512;

let monotonicCounter = 0;

/** Time-sortable client-minted idempotency ID (`msg_<ts>_<seq>_<rand>`). */
export function mintClientSortableId(
  prefix: "ses" | "msg" | "sse" = "msg",
  nowMs: number = Date.now(),
): string {
  monotonicCounter = (monotonicCounter + 1) % 1_679_616;
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36).padStart(9, "0");
  const seqPart = monotonicCounter.toString(36).padStart(4, "0");
  const randPart = Math.floor(Math.random() * 1_679_616)
    .toString(36)
    .padStart(4, "0");
  return `${prefix}_${tsPart}_${seqPart}_${randPart}`;
}

/** Equal-jitter exponential backoff (`500 ms` base -> `15 s` cap). */
export function computeEqualJitterDelayMs(
  attempt: number,
  randomUnit: number = Math.random(),
  baseMs: number = OUTBOX_BACKOFF_BASE_MS,
  capMs: number = OUTBOX_BACKOFF_CAP_MS,
): number {
  const exp = Math.min(capMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  const half = Math.floor(exp / 2);
  const clampedRand = Math.max(0, Math.min(1, randomUnit));
  return half + Math.floor(clampedRand * half);
}

function isValidKind(raw: unknown): raw is OutboxOperationKind {
  return raw === "new_thread" || raw === "followup" || raw === "steer" || raw === "approval";
}

function cloneOutboxItem(item: DurableOutboxItem): DurableOutboxItem {
  return {
    ...item,
    ...(item.attachments ? { attachments: item.attachments.map((a) => ({ ...a })) } : {}),
  };
}

/**
 * Default transport sender dispatching all 4 durable outbox operations (`new_thread`, `followup`,
 * `steer`, `approval`) over `HostLinkClient.authenticatedRequest`.
 */
export function createHostLinkOutboxSender(
  client: HostLinkClient = hostLink,
): (item: DurableOutboxItem) => Promise<boolean> {
  return async (item) => {
    const encodedSessionId = encodeURIComponent(item.sessionId);
    const permissionMode = item.permissionMode ?? "bypassPermissions";

    if (item.kind === "new_thread") {
      const createRes = await client.authenticatedRequest<unknown>(
        item.hostId,
        "POST",
        "/api/sessions",
        {
          body: {
            sessionId: item.sessionId,
            clientMessageId: item.clientMessageId,
            title: item.sessionTitle,
            model: item.model,
            worktreeName: item.worktreeName,
            baseBranch: item.baseBranch,
            useWorktree: item.useWorktree,
            permissionMode,
            reasoningEffort: item.reasoningEffort,
          },
        },
      );
      if (createRes.status >= 400 && createRes.status !== 409) {
        return false;
      }
      const promptRes = await client.authenticatedRequest<unknown>(
        item.hostId,
        "POST",
        `/api/sessions/${encodedSessionId}/messages`,
        {
          body: {
            clientMessageId: item.clientMessageId,
            prompt: item.prompt ?? "",
            attachments: item.attachments ?? [],
            model: item.model,
            permissionMode,
            reasoningEffort: item.reasoningEffort,
          },
        },
      );
      return promptRes.status >= 200 && promptRes.status < 300;
    }

    if (item.kind === "followup") {
      const res = await client.authenticatedRequest<unknown>(
        item.hostId,
        "POST",
        `/api/sessions/${encodedSessionId}/messages`,
        {
          body: {
            clientMessageId: item.clientMessageId,
            prompt: item.prompt ?? "",
            attachments: item.attachments ?? [],
            model: item.model,
            permissionMode,
            reasoningEffort: item.reasoningEffort,
          },
        },
      );
      return res.status >= 200 && res.status < 300;
    }

    if (item.kind === "steer") {
      const res = await client.authenticatedRequest<unknown>(
        item.hostId,
        "POST",
        `/api/sessions/${encodedSessionId}/steer`,
        {
          body: {
            clientMessageId: item.clientMessageId,
            prompt: item.prompt ?? "",
          },
        },
      );
      return res.status >= 200 && res.status < 300;
    }

    // kind === "approval"
    const approvalId = encodeURIComponent(item.approvalId ?? item.clientMessageId);
    const res = await client.authenticatedRequest<unknown>(
      item.hostId,
      "POST",
      `/api/sessions/${encodedSessionId}/approvals/${approvalId}`,
      {
        body: {
          clientMessageId: item.clientMessageId,
          decision: item.approvalDecision ?? "allow",
          reason: item.approvalReason,
        },
      },
    );
    return res.status >= 200 && res.status < 300;
  };
}

export interface DurableOutboxOptions {
  readonly sendFn: (item: DurableOutboxItem) => Promise<boolean>;
  readonly platformProvider?: (() => PsiPlatform) | undefined;
  readonly onStateChange?: ((items: ReadonlyArray<DurableOutboxItem>) => void) | undefined;
  readonly onDelivered?: ((item: DurableOutboxItem) => void) | undefined;
}

/**
 * Durable `Documents/outbox/queue.json`-persisted idempotent outbox supporting all 4 mutation
 * kinds (`new_thread`, `followup`, `steer`, `approval`), with 5-minute active-only retry budget
 * paused while backgrounded and equal-jitter exponential backoff (`500 ms` -> `15 s`).
 */
export class DurableOutboxQueue {
  private readonly items = new Map<string, DurableOutboxItem>();
  private readonly order: Array<string> = [];
  private readonly cancelledIds = new Set<string>();
  private readonly deliveredIds = new Set<string>();
  private readonly listeners = new Set<(items: ReadonlyArray<DurableOutboxItem>) => void>();
  private hidden = false;
  private flushing = false;
  private pendingImmediateFlush = false;
  private restored = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private persistChain: Promise<void> = Promise.resolve();

  private readonly sendFn: (item: DurableOutboxItem) => Promise<boolean>;
  private readonly platformProvider: () => PsiPlatform;
  private readonly onDelivered: ((item: DurableOutboxItem) => void) | undefined;

  constructor(options: DurableOutboxOptions) {
    this.sendFn = options.sendFn;
    this.platformProvider = options.platformProvider ?? getPsiPlatform;
    this.onDelivered = options.onDelivered;
    if (options.onStateChange) {
      this.listeners.add(options.onStateChange);
    }
  }

  subscribe(listener: (items: ReadonlyArray<DurableOutboxItem>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Restores pending outbox items synchronously from `Documents/outbox/queue.json` on cold boot.
   * Any item left in `"sending"` from a prior termination resets to `"queued"` and reuses its
   * idempotent `clientMessageId`.
   */
  restoreSync(nowMs: number = Date.now()): ReadonlyArray<DurableOutboxItem> {
    if (this.restored) {
      return this.listAll();
    }
    this.restored = true;
    try {
      const raw = this.platformProvider().readDocumentFileSync(OUTBOX_DOCUMENT_PATH);
      if (!raw || raw.trim().length === 0) {
        return this.listAll();
      }
      const parsed = JSON.parse(raw) as Partial<PersistedOutboxDocumentV1>;
      if (Array.isArray(parsed.deliveredIds)) {
        for (const id of parsed.deliveredIds) {
          if (typeof id === "string" && id.length > 0) {
            this.deliveredIds.add(id);
          }
        }
      }
      if (Array.isArray(parsed.items)) {
        const byId = new Map<string, DurableOutboxItem>();
        for (const candidate of parsed.items) {
          if (
            !candidate ||
            typeof candidate !== "object" ||
            typeof candidate.clientMessageId !== "string" ||
            candidate.clientMessageId.length === 0 ||
            !isValidKind(candidate.kind) ||
            typeof candidate.hostId !== "string" ||
            typeof candidate.sessionId !== "string"
          ) {
            continue;
          }
          if (this.deliveredIds.has(candidate.clientMessageId)) continue;
          const restoredStatus: OutboxItemStatus =
            candidate.status === "failed" ? "failed" : "queued";
          byId.set(candidate.clientMessageId, {
            ...cloneOutboxItem(candidate),
            status: restoredStatus,
            lastTickMs: nowMs,
            activeElapsedMs:
              typeof candidate.activeElapsedMs === "number" &&
              Number.isFinite(candidate.activeElapsedMs)
                ? Math.max(0, candidate.activeElapsedMs)
                : 0,
            attempts:
              typeof candidate.attempts === "number" && Number.isFinite(candidate.attempts)
                ? Math.max(0, Math.floor(candidate.attempts))
                : 0,
          });
        }

        const orderedIds = Array.isArray(parsed.order) ? parsed.order : [];
        const added = new Set<string>();
        for (const id of orderedIds) {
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
      }
    } catch {
      // Corrupt or unreadable queue file starts clean without crashing cold boot
    }
    this.emitStateChange();
    return this.listAll();
  }

  /** Pauses active retry budget while backgrounded; resumes and flushes on foreground. */
  setHidden(isHidden: boolean, nowMs: number = Date.now()): void {
    if (this.hidden === isHidden) return;
    for (const item of this.items.values()) {
      if (!this.hidden && isHidden) {
        item.activeElapsedMs += Math.max(0, nowMs - item.lastTickMs);
      }
      item.lastTickMs = nowMs;
    }
    this.hidden = isHidden;
    if (!isHidden) {
      void this.flushNow(nowMs);
    } else if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.schedulePersist();
  }

  enqueue(input: EnqueueOutboxInput): DurableOutboxItem {
    const nowMs = input.nowMs ?? Date.now();
    const id = input.clientMessageId ?? mintClientSortableId("msg", nowMs);
    const existing = this.items.get(id);
    if (existing) return cloneOutboxItem(existing);

    if (this.deliveredIds.has(id) || this.cancelledIds.has(id)) {
      return {
        clientMessageId: id,
        kind: input.kind,
        hostId: input.hostId,
        sessionId: input.sessionId,
        prompt: input.prompt,
        attachments: input.attachments ? input.attachments.map((a) => ({ ...a })) : undefined,
        sessionTitle: input.sessionTitle,
        model: input.model,
        worktreeName: input.worktreeName,
        baseBranch: input.baseBranch,
        useWorktree: input.useWorktree,
        permissionMode: input.permissionMode ?? "bypassPermissions",
        reasoningEffort: input.reasoningEffort,
        approvalId: input.approvalId,
        approvalDecision: input.approvalDecision,
        approvalReason: input.approvalReason,
        enqueuedAtMs: nowMs,
        activeElapsedMs: 0,
        attempts: 1,
        lastTickMs: nowMs,
        status: "queued",
      };
    }

    const created: DurableOutboxItem = {
      clientMessageId: id,
      kind: input.kind,
      hostId: input.hostId,
      sessionId: input.sessionId,
      prompt: input.prompt,
      attachments: input.attachments ? input.attachments.map((a) => ({ ...a })) : undefined,
      sessionTitle: input.sessionTitle,
      model: input.model,
      worktreeName: input.worktreeName,
      baseBranch: input.baseBranch,
      useWorktree: input.useWorktree,
      permissionMode: input.permissionMode ?? "bypassPermissions",
      reasoningEffort: input.reasoningEffort,
      approvalId: input.approvalId,
      approvalDecision: input.approvalDecision,
      approvalReason: input.approvalReason,
      enqueuedAtMs: nowMs,
      activeElapsedMs: 0,
      attempts: 0,
      lastTickMs: nowMs,
      status: "queued",
    };

    this.items.set(id, created);
    this.order.push(id);
    this.schedulePersist();
    this.emitStateChange();
    void this.flushNow(nowMs);
    return cloneOutboxItem(created);
  }

  pullForEdit(clientMessageId: string): DurableOutboxItem | undefined {
    const item = this.items.get(clientMessageId);
    if (!item) return undefined;
    this.items.delete(clientMessageId);
    this.removeOrderId(clientMessageId);
    this.cancelledIds.add(clientMessageId);
    this.schedulePersist();
    this.emitStateChange();
    return cloneOutboxItem(item);
  }

  remove(clientMessageId: string): boolean {
    const item = this.items.get(clientMessageId);
    if (!item) return false;
    this.items.delete(clientMessageId);
    this.removeOrderId(clientMessageId);
    this.cancelledIds.add(clientMessageId);
    this.schedulePersist();
    this.emitStateChange();
    return true;
  }

  retryFailed(clientMessageId?: string, nowMs: number = Date.now()): void {
    let changed = false;
    for (const item of this.items.values()) {
      if (clientMessageId !== undefined && item.clientMessageId !== clientMessageId) continue;
      if (item.status === "failed") {
        item.status = "queued";
        item.activeElapsedMs = 0;
        item.attempts = 0;
        item.lastTickMs = nowMs;
        item.lastError = undefined;
        changed = true;
      }
    }
    if (changed) {
      this.schedulePersist();
      this.emitStateChange();
      void this.flushNow(nowMs);
    }
  }

  listAll(): ReadonlyArray<DurableOutboxItem> {
    const out: DurableOutboxItem[] = [];
    for (const id of this.order) {
      const item = this.items.get(id);
      if (item) out.push(cloneOutboxItem(item));
    }
    return out;
  }

  listForSession(hostId: string, sessionId: string): ReadonlyArray<DurableOutboxItem> {
    const out: DurableOutboxItem[] = [];
    for (const id of this.order) {
      const item = this.items.get(id);
      if (item && item.hostId === hostId && item.sessionId === sessionId) {
        out.push(cloneOutboxItem(item));
      }
    }
    return out;
  }

  size(): number {
    return this.items.size;
  }

  notifyServerContact(nowMs: number = Date.now()): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    void this.flushNow(nowMs);
  }

  async flushNow(nowMs: number = Date.now()): Promise<void> {
    if (this.hidden) return;
    if (this.flushing) {
      this.pendingImmediateFlush = true;
      return;
    }
    this.flushing = true;
    let needsReschedule = false;
    let maxAttempts = 0;

    try {
      const snapshotIds = [...this.order];
      for (const id of snapshotIds) {
        const item = this.items.get(id);
        if (!item) continue;
        if (item.status === "sending" || item.status === "failed") continue;
        if (this.cancelledIds.has(id)) {
          this.items.delete(id);
          this.removeOrderId(id);
          continue;
        }

        item.activeElapsedMs += Math.max(0, nowMs - item.lastTickMs);
        item.lastTickMs = nowMs;

        if (item.activeElapsedMs >= OUTBOX_MAX_ACTIVE_RETRY_MS) {
          item.status = "failed";
          item.lastError = "Delivery timed out after 5 minutes of active retries";
          this.schedulePersist();
          this.emitStateChange();
          continue;
        }

        item.status = "sending";
        item.attempts += 1;
        this.emitStateChange();

        try {
          const delivered = await this.sendFn(cloneOutboxItem(item));
          if (this.cancelledIds.has(id) || this.items.get(id) !== item) {
            continue;
          }
          if (delivered) {
            this.items.delete(id);
            this.removeOrderId(id);
            this.deliveredIds.add(id);
            if (this.deliveredIds.size > OUTBOX_MAX_DELIVERED_DEDUPE_IDS) {
              const oldest = this.deliveredIds.values().next().value;
              if (oldest !== undefined) this.deliveredIds.delete(oldest);
            }
            this.schedulePersist();
            this.onDelivered?.(cloneOutboxItem(item));
            this.emitStateChange();
            continue;
          }
          item.status = "queued";
          item.lastTickMs = Date.now();
          needsReschedule = true;
          maxAttempts = Math.max(maxAttempts, item.attempts);
        } catch (err) {
          if (this.cancelledIds.has(id) || this.items.get(id) !== item) {
            continue;
          }
          item.status = "queued";
          item.lastError = err instanceof Error ? err.message : String(err);
          item.lastTickMs = Date.now();
          needsReschedule = true;
          maxAttempts = Math.max(maxAttempts, item.attempts);
        }
        this.schedulePersist();
        this.emitStateChange();
      }
    } finally {
      this.flushing = false;
    }

    if (this.pendingImmediateFlush && !this.hidden) {
      this.pendingImmediateFlush = false;
      await this.flushNow();
      return;
    }

    if (needsReschedule && !this.hidden && this.retryTimer === undefined) {
      const waitMs = computeEqualJitterDelayMs(maxAttempts);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        void this.flushNow();
      }, waitMs);
    }
  }

  /** Waits for any in-flight atomic write to `Documents/outbox/queue.json` to finish. */
  async waitForPersistence(): Promise<void> {
    await this.persistChain;
  }

  dispose(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.items.clear();
    this.order.length = 0;
    this.cancelledIds.clear();
    this.deliveredIds.clear();
    this.listeners.clear();
  }

  private removeOrderId(clientMessageId: string): void {
    const idx = this.order.indexOf(clientMessageId);
    if (idx >= 0) {
      this.order.splice(idx, 1);
    }
  }

  private emitStateChange(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.listAll();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private schedulePersist(): void {
    const doc: PersistedOutboxDocumentV1 = {
      schemaVersion: 1,
      order: [...this.order],
      items: this.listAll(),
      deliveredIds: Array.from(this.deliveredIds),
    };
    const serialized = JSON.stringify(doc);
    this.persistChain = this.persistChain
      .catch(() => undefined)
      .then(() => this.platformProvider().writeDocumentFile(OUTBOX_DOCUMENT_PATH, serialized))
      .catch(() => undefined);
  }
}

export const durableOutbox = new DurableOutboxQueue({
  sendFn: createHostLinkOutboxSender(hostLink),
});
