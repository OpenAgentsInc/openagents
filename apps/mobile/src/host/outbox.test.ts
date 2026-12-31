import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeEqualJitterBackoffMs,
  createDefaultOutboxStorage,
  createHostOutboxSender,
  createMemoryOutboxStorage,
  deliverOutboxItemWithRetryEffect,
  DurableOutbox,
  isPermanentHttpStatus,
  mintClientMessageId,
  OUTBOX_ACTIVE_BUDGET_MS,
  OUTBOX_BACKOFF_BASE_MS,
  OUTBOX_BACKOFF_CAP_MS,
  OUTBOX_DOCUMENT_PATH,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_QUEUE_SIZE,
  OUTBOX_SECURE_FALLBACK_KEY,
  sanitizeOutboxError,
  type OABridgeDocumentLike,
  type OutboxItem,
  type OutboxSendResult,
  type OutboxStorageAdapter,
} from "./outbox.ts";

describe("DurableOutbox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T10:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("mints strictly time-sortable clientMessageId values (msg_<base36ts>_<seq>_<rand>)", () => {
    const id1 = mintClientMessageId(1_700_000_000_000, () => 0.25);
    const id2 = mintClientMessageId(1_700_000_000_000, () => 0.25);
    const id3 = mintClientMessageId(1_700_000_000_500, () => 0.01);

    const pattern = /^msg_[0-9a-z]{9}_[0-9a-z]{4}_[0-9a-z]{4}$/;
    expect(id1).toMatch(pattern);
    expect(id2).toMatch(pattern);
    expect(id3).toMatch(pattern);
    expect(id1 < id2).toBe(true);
    expect(id2 < id3).toBe(true);
  });

  it("computes equal-jitter exponential backoff bounded by 500ms base -> 15000ms cap", () => {
    // Attempt 0: exp = 500 -> half = 250 -> [250, 500]
    expect(computeEqualJitterBackoffMs(0, 0)).toBe(250);
    expect(computeEqualJitterBackoffMs(0, 1)).toBe(500);

    // Attempt 1: exp = 1000 -> [500, 1000]
    expect(computeEqualJitterBackoffMs(1, 0)).toBe(500);
    expect(computeEqualJitterBackoffMs(1, 0.5)).toBe(750);
    expect(computeEqualJitterBackoffMs(1, 1)).toBe(1000);

    // Attempt 4: exp = 8000 -> [4000, 8000]
    expect(computeEqualJitterBackoffMs(4, 0)).toBe(4000);
    expect(computeEqualJitterBackoffMs(4, 1)).toBe(8000);

    // Attempt 5+: capped at 15_000 -> [7500, 15000]
    expect(computeEqualJitterBackoffMs(5, 0)).toBe(7500);
    expect(computeEqualJitterBackoffMs(5, 1)).toBe(OUTBOX_BACKOFF_CAP_MS);
    expect(computeEqualJitterBackoffMs(12, 0)).toBe(7500);
    expect(computeEqualJitterBackoffMs(12, 1)).toBe(OUTBOX_BACKOFF_CAP_MS);

    // Randomized bounds check across all attempts
    for (let attempt = 0; attempt <= 10; attempt++) {
      const expectedExp = Math.min(OUTBOX_BACKOFF_CAP_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** attempt);
      const half = Math.floor(expectedExp / 2);
      for (const r of [0, 0.13, 0.5, 0.87, 1]) {
        const delay = computeEqualJitterBackoffMs(attempt, r);
        expect(delay).toBeGreaterThanOrEqual(half);
        expect(delay).toBeLessThanOrEqual(expectedExp);
      }
    }
  });

  it("supports all 4 mutation kinds (new_thread, followup, steer, approval) and prunes once sent", async () => {
    const delivered: OutboxItem[] = [];
    const sentCallbacks: OutboxItem[] = [];
    const storage = createMemoryOutboxStorage();

    const outbox = new DurableOutbox({
      storage,
      now: () => Date.now(),
      random: () => 0.5,
      send: async (item) => {
        delivered.push(item);
        return { ok: true, sessionId: item.sessionId ?? "ses_created_1" };
      },
      onItemSent: (item) => {
        sentCallbacks.push(item);
      },
    });

    const newThread = outbox.enqueue({
      kind: "new_thread",
      title: "Fix offline queue",
      cwd: "/repo",
      model: "psionic/zeratul",
      reasoningEffort: "medium",
      initialPrompt: "Inspect the outbox tests",
      images: [{ name: "snap.png", mimeType: "image/png", dataBase64: "AAAA" }],
    });
    expect(newThread.kind).toBe("new_thread");
    if (newThread.kind === "new_thread") {
      expect(newThread.permissionMode).toBe("bypassPermissions");
    }

    outbox.enqueue({
      kind: "followup",
      sessionId: "ses_1",
      prompt: "Follow up message",
      images: [{ name: "err.png", mimeType: "image/png", dataBase64: "BBBB" }],
    });
    outbox.enqueue({
      kind: "steer",
      sessionId: "ses_1",
      prompt: "Focus on unit tests first",
    });
    outbox.enqueue({
      kind: "approval",
      sessionId: "ses_1",
      approvalId: "apr_42",
      decision: "allow-session",
    });

    await outbox.flushNow();

    expect(delivered.map((i) => i.kind)).toEqual(["new_thread", "followup", "steer", "approval"]);
    expect(delivered[0]?.kind === "new_thread" && delivered[0].permissionMode).toBe(
      "bypassPermissions",
    );
    expect(delivered[0]?.kind === "new_thread" && delivered[0].initialPrompt).toBe(
      "Inspect the outbox tests",
    );
    expect(delivered[1]?.kind === "followup" && delivered[1].images?.length).toBe(1);
    expect(delivered[2]?.kind === "steer" && delivered[2].prompt).toBe("Focus on unit tests first");
    expect(delivered[3]?.kind === "approval" && delivered[3].decision).toBe("allow-session");

    // All sent items are pruned from queue and reported as "sent" via callback.
    expect(outbox.listItems()).toEqual([]);
    expect(sentCallbacks.every((i) => i.status === "sent")).toBe(true);
    expect(sentCallbacks).toHaveLength(4);

    outbox.dispose();
  });

  it("preserves exact clientMessageId across retries and deduplicates duplicate enqueues", async () => {
    const seenIds: string[] = [];
    let attempt = 0;

    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => Date.now(),
      random: () => 0,
      send: async (item) => {
        seenIds.push(item.clientMessageId);
        attempt += 1;
        if (attempt < 3) {
          return { ok: false, status: 503, error: "Host restarting" };
        }
        return { ok: true };
      },
    });

    const first = outbox.enqueue({
      kind: "followup",
      sessionId: "ses_idem",
      prompt: "Run checks",
    });
    // Re-enqueuing with the same clientMessageId returns the existing item without duplication.
    const dup = outbox.enqueue({
      kind: "followup",
      sessionId: "ses_idem",
      prompt: "Run checks",
      clientMessageId: first.clientMessageId,
    });
    expect(dup.id).toBe(first.id);
    expect(outbox.listItems("ses_idem")).toHaveLength(1);

    // First attempt already triggered by enqueue; advance timers for retry 2 and retry 3.
    await vi.advanceTimersByTimeAsync(250);
    await vi.advanceTimersByTimeAsync(500);

    expect(seenIds).toEqual([first.clientMessageId, first.clientMessageId, first.clientMessageId]);
    expect(outbox.listItems()).toHaveLength(0);

    // Re-enqueuing an already-delivered clientMessageId is a no-op (never re-sent).
    const afterSent = outbox.enqueue({
      kind: "followup",
      sessionId: "ses_idem",
      prompt: "Run checks",
      clientMessageId: first.clientMessageId,
    });
    expect(afterSent.status).toBe("sent");
    expect(outbox.listItems()).toHaveLength(0);
    expect(seenIds).toHaveLength(3);

    outbox.dispose();
  });

  it("restores persisted queue.json on cold boot, resets prior-crash sending items to pending, and schedules flush", async () => {
    const crashDoc = JSON.stringify({
      schemaVersion: 1,
      order: ["msg_000000001_0001_aaaa", "msg_000000002_0002_bbbb"],
      items: [
        {
          id: "msg_000000001_0001_aaaa",
          clientMessageId: "msg_000000001_0001_aaaa",
          kind: "followup",
          sessionId: "ses_crash",
          prompt: "Mid-flight prompt",
          status: "sending",
          createdAtMs: Date.now() - 60_000,
          activeElapsedMs: 12_000,
          lastActiveTickMs: Date.now() - 60_000,
          attempts: 2,
        },
        {
          id: "msg_000000002_0002_bbbb",
          clientMessageId: "msg_000000002_0002_bbbb",
          kind: "approval",
          sessionId: "ses_crash",
          approvalId: "apr_crash",
          decision: "allow",
          status: "failed",
          createdAtMs: Date.now() - 50_000,
          activeElapsedMs: 300_000,
          lastActiveTickMs: Date.now() - 50_000,
          attempts: 8,
          lastError: "Timed out",
        },
      ],
      deliveredIds: [],
    });

    const storage = createMemoryOutboxStorage(crashDoc);
    const sentIds: string[] = [];

    const outbox = new DurableOutbox({
      storage,
      now: () => Date.now(),
      send: async (item) => {
        sentIds.push(item.clientMessageId);
        return { ok: true };
      },
    });

    // Immediately after construction (before scheduled flush fires):
    // prior-crash "sending" item was reset to "pending", while "failed" stays "failed".
    const restored = outbox.listItems("ses_crash");
    expect(restored).toHaveLength(2);
    expect(restored[0]?.status).toBe("pending");
    expect(restored[0]?.clientMessageId).toBe("msg_000000001_0001_aaaa");
    expect(restored[0]?.activeElapsedMs).toBe(12_000);
    expect(restored[1]?.status).toBe("failed");

    // Scheduled cold-boot flush delivers the restored pending item automatically.
    await vi.advanceTimersByTimeAsync(1);
    expect(sentIds).toEqual(["msg_000000001_0001_aaaa"]);
    expect(outbox.listItems("ses_crash").map((i) => i.id)).toEqual(["msg_000000002_0002_bbbb"]);

    outbox.dispose();
  });

  it("pauses 5-minute active retry budget while backgrounded and auto-flushes on foreground", async () => {
    let online = false;
    let sendCalls = 0;

    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => Date.now(),
      random: () => 1, // max jitter so timing is deterministic
      send: async () => {
        sendCalls += 1;
        return online ? { ok: true } : { ok: false, error: "Offline" };
      },
    });

    outbox.enqueue({
      kind: "steer",
      sessionId: "ses_bg",
      prompt: "Stay alive across background",
    });

    // Allow initial enqueue attempt to settle.
    await Promise.resolve();
    expect(sendCalls).toBe(1);

    // Spend 10 seconds active foreground time, then background the app.
    await vi.advanceTimersByTimeAsync(10_000);
    outbox.setHidden(true);

    const activeBeforeBg = outbox.listItems("ses_bg")[0]?.activeElapsedMs ?? 0;
    expect(activeBeforeBg).toBeGreaterThan(0);
    expect(activeBeforeBg).toBeLessThan(OUTBOX_ACTIVE_BUDGET_MS);
    const callsBeforeBg = sendCalls;

    // Background for 20 FULL MINUTES (4x the 5-minute budget)!
    await vi.advanceTimersByTimeAsync(20 * 60 * 1_000);

    // Zero retries fired while backgrounded, item is STILL pending (not failed!).
    expect(sendCalls).toBe(callsBeforeBg);
    const itemDuringBg = outbox.listItems("ses_bg")[0];
    expect(itemDuringBg?.status).toBe("pending");
    expect(itemDuringBg?.activeElapsedMs).toBe(activeBeforeBg);

    // Host comes back online and user returns to foreground -> immediate auto-flush!
    online = true;
    outbox.setHidden(false);
    await Promise.resolve();
    await Promise.resolve();

    expect(sendCalls).toBe(callsBeforeBg + 1);
    expect(outbox.listItems("ses_bg")).toHaveLength(0);

    outbox.dispose();
  });

  it("marks item failed once 5-minute active retry budget is exhausted", async () => {
    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => Date.now(),
      random: () => 1,
      send: async () => ({ ok: false, status: 503, error: "Host unreachable" }),
    });

    outbox.enqueue({
      kind: "followup",
      sessionId: "ses_budget",
      prompt: "Will time out after 5m active",
    });

    // Advance 5 minutes + one cap window of active foreground time.
    await vi.advanceTimersByTimeAsync(OUTBOX_ACTIVE_BUDGET_MS + OUTBOX_BACKOFF_CAP_MS);

    const items = outbox.listItems("ses_budget");
    expect(items).toHaveLength(1);
    expect(items[0]?.status).toBe("failed");
    expect(items[0]?.activeElapsedMs).toBeGreaterThanOrEqual(OUTBOX_ACTIVE_BUDGET_MS);

    outbox.dispose();
  });

  it("fails immediately on permanent 4xx errors and supports manual Retry and Discard", async () => {
    expect(isPermanentHttpStatus(400)).toBe(true);
    expect(isPermanentHttpStatus(401)).toBe(true);
    expect(isPermanentHttpStatus(404)).toBe(true);
    expect(isPermanentHttpStatus(422)).toBe(true);
    expect(isPermanentHttpStatus(408)).toBe(false);
    expect(isPermanentHttpStatus(429)).toBe(false);
    expect(isPermanentHttpStatus(500)).toBe(false);
    expect(isPermanentHttpStatus(503)).toBe(false);

    let mode: "perm400" | "ok" = "perm400";
    let calls = 0;
    const snapshots: Array<ReadonlyArray<OutboxItem>> = [];

    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => Date.now(),
      send: async (): Promise<OutboxSendResult> => {
        calls += 1;
        if (mode === "perm400") {
          return { ok: false, status: 400, error: "Invalid session payload" };
        }
        return { ok: true };
      },
    });
    const unsub = outbox.subscribe((items) => snapshots.push(items));

    const item = outbox.enqueue({
      kind: "followup",
      sessionId: "ses_4xx",
      prompt: "Bad request initially",
    });
    await outbox.flushNow();

    // Immediately failed after 1 attempt — no automatic retries.
    expect(calls).toBe(1);
    const failed = outbox.listItems("ses_4xx")[0];
    expect(failed?.status).toBe("failed");
    expect(failed?.lastHttpStatus).toBe(400);
    expect(failed?.lastError).toBe("Invalid session payload");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1);

    // Manual Retry succeeds once server accepts it.
    mode = "ok";
    expect(outbox.retryItem(item.id)).toBe(true);
    await outbox.flushNow();
    expect(calls).toBe(2);
    expect(outbox.listItems("ses_4xx")).toHaveLength(0);

    // Enqueue another permanent-4xx failure and Discard it.
    mode = "perm400";
    const doomed = outbox.enqueue({
      kind: "approval",
      sessionId: "ses_4xx",
      approvalId: "apr_gone",
      decision: "deny",
    });
    await outbox.flushNow();
    expect(outbox.listItems("ses_4xx")[0]?.status).toBe("failed");

    expect(outbox.discardItem(doomed.id)).toBe(true);
    expect(outbox.listItems("ses_4xx")).toHaveLength(0);
    expect(snapshots.length).toBeGreaterThan(0);

    unsub();
    outbox.dispose();
  });

  it("default storage prefers OABridge document file APIs and safely falls back to secure item or memory", () => {
    // 1. Document file APIs present (Documents/outbox/queue.json)
    const files = new Map<string, string>();
    const docBridge: OABridgeDocumentLike = {
      readDocumentFileSync: (path) => files.get(path) ?? null,
      writeDocumentFile: (path, content) => {
        files.set(path, content);
      },
    };
    const docStorage = createDefaultOutboxStorage(OUTBOX_DOCUMENT_PATH, () => docBridge);
    expect(docStorage.readSync()).toBeNull();
    docStorage.write('{"schemaVersion":1}');
    expect(files.get(OUTBOX_DOCUMENT_PATH)).toBe('{"schemaVersion":1}');
    expect(docStorage.readSync()).toBe('{"schemaVersion":1}');

    // 2. Fallback to getSecureItem / setSecureItem
    const secure = new Map<string, string>();
    const secureBridge: OABridgeDocumentLike = {
      getSecureItem: (key) => secure.get(key),
      setSecureItem: (key, value) => {
        secure.set(key, value);
      },
    };
    const secureStorage = createDefaultOutboxStorage(OUTBOX_DOCUMENT_PATH, () => secureBridge);
    secureStorage.write('{"fallback":"secure"}');
    expect(secure.get(OUTBOX_SECURE_FALLBACK_KEY)).toBe('{"fallback":"secure"}');
    expect(secureStorage.readSync()).toBe('{"fallback":"secure"}');

    // 3. Fallback to in-memory when bridge unavailable
    const memStorage: OutboxStorageAdapter = createDefaultOutboxStorage(
      OUTBOX_DOCUMENT_PATH,
      () => null,
    );
    expect(memStorage.readSync()).toBeNull();
    memStorage.write('{"fallback":"memory"}');
    expect(memStorage.readSync()).toBe('{"fallback":"memory"}');
  });

  it("createHostOutboxSender dispatches all 4 mutation kinds with X-Idempotency-Key and handles offline host", async () => {
    const requests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      requests.push({ url, headers, body });
      if (url.endsWith("/api/session")) {
        return new Response(JSON.stringify({ id: "ses_new_99" }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;

    let currentHost: {
      readonly serverId: string;
      readonly hostName: string;
      readonly version: string;
      readonly activeUrl: string;
      readonly activeKind: "lan";
      readonly sessionToken: string;
      readonly deviceId: string;
      readonly expiresAt: string;
      readonly candidateUrls: ReadonlyArray<{ readonly kind: "lan"; readonly url: string }>;
    } | null = null;

    const sender = createHostOutboxSender({
      getHost: () => currentHost,
      fetchImpl: mockFetch,
    });

    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => Date.now(),
      send: sender,
    });

    // While host is null, enqueued item stays pending.
    const item = outbox.enqueue({
      kind: "new_thread",
      title: "Offline Thread",
      initialPrompt: "Hello from offline",
    });
    await outbox.flushNow();
    expect(outbox.listItems()[0]?.status).toBe("pending");

    // Once host reconnects, new_thread creates session + sends initialPrompt with same clientMessageId.
    currentHost = {
      serverId: "srv_1",
      hostName: "Mac",
      version: "0.7.0",
      activeUrl: "http://192.168.1.5:49375",
      activeKind: "lan",
      sessionToken: "tok_secret",
      deviceId: "dev_1",
      expiresAt: "",
      candidateUrls: [{ kind: "lan", url: "http://192.168.1.5:49375" }],
    };

    await outbox.flushNow();
    expect(outbox.listItems()).toHaveLength(0);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.url).toBe("http://192.168.1.5:49375/api/session");
    expect(requests[0]?.headers["X-Idempotency-Key"]).toBe(item.clientMessageId);
    expect(requests[0]?.body.permissionMode).toBe("bypassPermissions");
    expect(requests[1]?.url).toBe("http://192.168.1.5:49375/api/session/ses_new_99/prompt");
    expect(requests[1]?.body.clientMessageId).toBe(item.clientMessageId);
    expect(requests[1]?.body.delivery).toBe("prompt");

    // Verify followup, steer, and approval endpoints too.
    const followup = outbox.enqueue({
      kind: "followup",
      sessionId: "ses_new_99",
      prompt: "Next step",
    });
    const steer = outbox.enqueue({
      kind: "steer",
      sessionId: "ses_new_99",
      prompt: "Pivot now",
    });
    const approval = outbox.enqueue({
      kind: "approval",
      sessionId: "ses_new_99",
      approvalId: "apr_7",
      decision: "allow",
    });
    await outbox.flushNow();

    expect(outbox.listItems()).toHaveLength(0);
    expect(requests).toHaveLength(5);
    expect(requests[2]?.url).toBe("http://192.168.1.5:49375/api/session/ses_new_99/prompt");
    expect(requests[2]?.body.delivery).toBe("prompt");
    expect(requests[2]?.body.clientMessageId).toBe(followup.clientMessageId);
    expect(requests[3]?.url).toBe("http://192.168.1.5:49375/api/session/ses_new_99/prompt");
    expect(requests[3]?.body.delivery).toBe("steer");
    expect(requests[3]?.body.clientMessageId).toBe(steer.clientMessageId);
    expect(requests[4]?.url).toBe("http://192.168.1.5:49375/api/session/ses_new_99/approval/apr_7");
    expect(requests[4]?.body.decision).toBe("allow");
    expect(requests[4]?.body.clientMessageId).toBe(approval.clientMessageId);

    outbox.dispose();
  });

  it("recovers cleanly from corrupt queue.json and ignores stale send results after discardItem", async () => {
    // 1. Corrupt JSON does not crash construction.
    const corrupt = new DurableOutbox({
      storage: createMemoryOutboxStorage("{not-valid-json"),
      send: async () => ({ ok: true }),
    });
    expect(corrupt.listItems()).toEqual([]);
    corrupt.dispose();

    // 2. Discarding an in-flight sending item prevents stale failure/success from resurrecting it.
    let resolveSend!: (res: OutboxSendResult) => void;
    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => Date.now(),
      send: () =>
        new Promise<OutboxSendResult>((resolve) => {
          resolveSend = resolve;
        }),
    });

    const item = outbox.enqueue({
      kind: "followup",
      sessionId: "ses_race",
      prompt: "Cancel me mid-flight",
    });
    // Flush started synchronously on enqueue -> item is currently "sending".
    expect(outbox.listItems("ses_race")[0]?.status).toBe("sending");

    expect(outbox.discardItem(item.id)).toBe(true);
    expect(outbox.listItems("ses_race")).toHaveLength(0);

    // Late resolution from the abandoned network call must not resurrect the item.
    resolveSend({ ok: false, status: 500, error: "Late failure" });
    await Promise.resolve();
    await Promise.resolve();
    expect(outbox.listItems("ses_race")).toHaveLength(0);

    outbox.dispose();
  });

  it("recovers gracefully from truncated, non-object, top-level-array, and throwing storage", () => {
    const badPayloads = [
      '{"schemaVersion":1,"items":[',
      "null",
      "42",
      '"just-a-string"',
      "true",
      '[{"id":"msg_1","kind":"followup"}]',
    ];
    for (const payload of badPayloads) {
      const ob = new DurableOutbox({
        storage: createMemoryOutboxStorage(payload),
        send: async () => ({ ok: true }),
      });
      expect(ob.listItems()).toEqual([]);
      ob.dispose();
    }

    const throwingStorage: OutboxStorageAdapter = {
      readSync: () => {
        throw new Error("EIO: disk unreadable");
      },
      write: () => {
        throw new Error("ENOSPC: disk full");
      },
    };
    const ob = new DurableOutbox({
      storage: throwingStorage,
      initialHidden: true,
      send: async () => ({ ok: true }),
    });
    expect(ob.listItems()).toEqual([]);
    expect(() =>
      ob.enqueue({ kind: "followup", sessionId: "ses_io", prompt: "survives write error" }),
    ).not.toThrow();
    ob.dispose();
  });

  it("filters malformed restored entries, sanitizes restored images, and scrubs legacy lastError", () => {
    const dirtyDoc = JSON.stringify({
      schemaVersion: 1,
      order: ["msg_valid_1", "msg_bad_kind", "msg_valid_2"],
      items: [
        null,
        42,
        ["not-an-object"],
        { id: "   ", kind: "followup", sessionId: "ses_1", prompt: "blank id" },
        { id: "msg_bad_kind", kind: "unknown_kind", status: "pending" },
        { id: "msg_bad_status", kind: "followup", sessionId: "ses_1", prompt: "hi", status: "bogus" },
        { id: "msg_no_session", kind: "followup", prompt: "missing sessionId", status: "pending" },
        {
          id: "msg_bad_approval",
          kind: "approval",
          sessionId: "ses_1",
          approvalId: "apr_1",
          decision: "maybe",
          status: "pending",
        },
        {
          id: "msg_valid_1",
          clientMessageId: "msg_valid_1",
          kind: "followup",
          sessionId: "ses_1",
          prompt: "Valid with mixed images",
          status: "pending",
          images: [
            null,
            "corrupt",
            { name: 123, mimeType: "image/png", dataBase64: "AA==" },
            { name: "ok.png", mimeType: "image/png", dataBase64: "AAAA", width: 10 },
          ],
        },
        {
          id: "msg_valid_2",
          clientMessageId: "msg_valid_2",
          kind: "followup",
          sessionId: "ses_1",
          prompt: "Legacy failed with secret",
          status: "failed",
          lastError: "Auth failed: Authorization Bearer pss1.super_secret_session_tok and sk-ant-api03-abcdefghijklmnopqrstuvwx",
        },
      ],
      deliveredIds: ["msg_del_1", 123, ""],
    });

    const storage = createMemoryOutboxStorage(dirtyDoc);
    const outbox = new DurableOutbox({
      storage,
      initialHidden: true,
      send: async () => ({ ok: true }),
    });

    const items = outbox.listItems();
    expect(items.map((i) => i.id)).toEqual(["msg_valid_1", "msg_valid_2"]);
    expect(items[0]?.kind === "followup" && items[0].images).toEqual([
      { name: "ok.png", mimeType: "image/png", dataBase64: "AAAA", width: 10 },
    ]);
    expect(items[1]?.lastError).not.toContain("pss1.super_secret_session_tok");
    expect(items[1]?.lastError).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwx");
    expect(items[1]?.lastError).toContain("[REDACTED]");

    outbox.dispose();
  });

  it("dead-letters items once maxAttempts is reached even without active budget elapsing", async () => {
    expect(OUTBOX_MAX_ATTEMPTS).toBeGreaterThanOrEqual(25);
    expect(computeEqualJitterBackoffMs(Number.NaN, 0.5, -10, 0)).toBeGreaterThan(0);

    let sendCalls = 0;
    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      now: () => 1_700_000_000_000, // frozen clock: activeElapsedMs stays 0
      random: () => 0.5,
      maxAttempts: 3,
      send: async () => {
        sendCalls += 1;
        return { ok: false, status: 503, error: "Temporary outage" };
      },
    });

    outbox.enqueue({
      kind: "followup",
      sessionId: "ses_cap",
      prompt: "Bounded retries",
    });

    // Attempt 1 ran on enqueue; force 2 more attempts via flushNow() while clock is frozen.
    await outbox.flushNow();
    await outbox.flushNow();

    expect(sendCalls).toBe(3);
    const item = outbox.listItems("ses_cap")[0];
    expect(item?.status).toBe("failed");
    expect(item?.attempts).toBe(3);
    expect(item?.nextRetryAtMs).toBeUndefined();

    // Further flushes or timers do NOT hot-loop the dead-lettered item.
    await outbox.flushNow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendCalls).toBe(3);

    outbox.dispose();
  });

  it("enforces maxQueueSize cap on enqueue and restore, evicting failed items before pending items", () => {
    expect(OUTBOX_MAX_QUEUE_SIZE).toBeGreaterThanOrEqual(50);

    const outbox = new DurableOutbox({
      storage: createMemoryOutboxStorage(),
      initialHidden: true,
      maxQueueSize: 3,
      send: async () => ({ ok: false, status: 400, error: "Bad request" }),
    });

    const a = outbox.enqueue({ kind: "followup", sessionId: "s", prompt: "a", clientMessageId: "m1" });
    const b = outbox.enqueue({ kind: "followup", sessionId: "s", prompt: "b", clientMessageId: "m2" });
    const c = outbox.enqueue({ kind: "followup", sessionId: "s", prompt: "c", clientMessageId: "m3" });
    expect([a.id, b.id, c.id]).toEqual(["m1", "m2", "m3"]);

    // Enqueuing 4th item evicts oldest pending ("m1").
    outbox.enqueue({ kind: "followup", sessionId: "s", prompt: "d", clientMessageId: "m4" });
    expect(outbox.listItems().map((i) => i.id)).toEqual(["m2", "m3", "m4"]);
    outbox.dispose();

    // Restoring 5 items with maxQueueSize=3 evicts failed items first, then oldest pending.
    const bloated = JSON.stringify({
      schemaVersion: 1,
      order: ["p1", "f1", "p2", "f2", "p3"],
      items: [
        { id: "p1", kind: "followup", sessionId: "s", prompt: "p1", status: "pending" },
        { id: "f1", kind: "followup", sessionId: "s", prompt: "f1", status: "failed" },
        { id: "p2", kind: "followup", sessionId: "s", prompt: "p2", status: "pending" },
        { id: "f2", kind: "followup", sessionId: "s", prompt: "f2", status: "failed" },
        { id: "p3", kind: "followup", sessionId: "s", prompt: "p3", status: "pending" },
      ],
      deliveredIds: [],
    });
    const restored = new DurableOutbox({
      storage: createMemoryOutboxStorage(bloated),
      initialHidden: true,
      maxQueueSize: 3,
      send: async () => ({ ok: true }),
    });
    expect(restored.listItems().map((i) => i.id)).toEqual(["p1", "p2", "p3"]);
    restored.dispose();
  });

  it("redacts secrets from thrown errors, send result errors, and persisted queue.json", async () => {
    const fakeGithub = "ghp_1234567890abcdefghijklmnopqrstuvwxyz1234";
    const fakeOpenAi = "sk-proj-abcdefghijklmnopqrstuvwxyz1234567890";
    const fakeSession = "pss1.secret_mobile_session_token_999";

    expect(sanitizeOutboxError(`Bearer ${fakeSession}`)).toBe("Bearer [REDACTED]");
    expect(sanitizeOutboxError(`oa_pair_secretcode999`)).toBe("[REDACTED]");
    expect(sanitizeOutboxError("x".repeat(800))?.length).toBeLessThanOrEqual(500);

    const storage = createMemoryOutboxStorage();
    const outbox = new DurableOutbox({
      storage,
      now: () => Date.now(),
      send: async () => {
        throw Object.assign(
          new Error(`Upstream rejected ${fakeGithub} and ${fakeOpenAi} (Bearer ${fakeSession})`),
          { status: 401 },
        );
      },
    });

    outbox.enqueue({
      kind: "followup",
      sessionId: "ses_secret",
      prompt: "Do not leak secrets in error logs",
    });
    await outbox.flushNow();

    const item = outbox.listItems("ses_secret")[0];
    expect(item?.status).toBe("failed");
    expect(item?.lastError).toBeDefined();
    expect(item?.lastError).not.toContain(fakeGithub);
    expect(item?.lastError).not.toContain(fakeOpenAi);
    expect(item?.lastError).not.toContain(fakeSession);

    const persisted = storage.readSync() ?? "";
    expect(persisted).not.toContain(fakeGithub);
    expect(persisted).not.toContain(fakeOpenAi);
    expect(persisted).not.toContain(fakeSession);

    outbox.dispose();
  });

  it("deliverOutboxItemWithRetryEffect retries transient failures via Effect Schedule and stops immediately on permanent 4xx", async () => {
    vi.useRealTimers();
    const item: OutboxItem = {
      id: "msg_eff_1",
      clientMessageId: "msg_eff_1",
      kind: "followup",
      sessionId: "ses_eff",
      prompt: "Retry via Effect Schedule",
      status: "pending",
      createdAtMs: Date.now(),
      activeElapsedMs: 0,
      lastActiveTickMs: Date.now(),
      attempts: 0,
    };

    let transientAttempts = 0;
    const okResult = await Effect.runPromise(
      deliverOutboxItemWithRetryEffect(
        item,
        async () => {
          transientAttempts += 1;
          if (transientAttempts < 3) {
            return { ok: false, status: 503, error: "Temporary outage" };
          }
          return { ok: true, sessionId: "ses_eff" };
        },
        { baseMs: 1, capMs: 5, maxRetries: 4, random: () => 0 },
      ),
    );
    expect(transientAttempts).toBe(3);
    expect(okResult.sessionId).toBe("ses_eff");

    let permanentAttempts = 0;
    const failExit = await Effect.runPromiseExit(
      deliverOutboxItemWithRetryEffect(
        item,
        async () => {
          permanentAttempts += 1;
          return { ok: false, status: 400, error: "Invalid payload" };
        },
        { baseMs: 1, capMs: 5, maxRetries: 4, random: () => 0 },
      ),
    );
    expect(permanentAttempts).toBe(1);
    expect(failExit._tag).toBe("Failure");
  });
});
