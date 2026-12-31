import { createMemoryPlatformBridge, registerPlatformBridge } from "@openagentsinc/app-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockKeychain = new Map<string, string>();
const mockHaptics: string[] = [];

registerPlatformBridge({
  ...createMemoryPlatformBridge("Triage Test"),
  getSecureItem: (key: string) => mockKeychain.get(key),
  setSecureItem: (key: string, value: string) => {
    mockKeychain.set(key, value);
  },
  deleteSecureItem: (key: string) => {
    mockKeychain.delete(key);
  },
  haptic: (kind: string) => {
    mockHaptics.push(kind);
  },
});

import {
  buildHomeSessionSwipeActions,
  loadPinnedSessionIds,
  PINNED_SESSIONS_STORAGE_KEY,
  SessionTriageUndoController,
  type SessionTriageStorage,
  sortSessionsWithPins,
  togglePinSession,
  TRIAGE_UNDO_WINDOW_MS,
} from "./sessionTriage.ts";

function createMemoryStorage(): SessionTriageStorage & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key),
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("sessionTriage — pinned sessions", () => {
  beforeEach(() => {
    mockKeychain.clear();
    mockHaptics.length = 0;
  });

  it("persists pin and unpin via default OABridge Keychain storage", () => {
    expect(loadPinnedSessionIds().size).toBe(0);
    const pinned = togglePinSession("sess-keychain");
    expect(pinned.pinned).toBe(true);
    expect(mockKeychain.get(PINNED_SESSIONS_STORAGE_KEY)).toBe('["sess-keychain"]');
    expect(mockHaptics).toEqual(["light"]);
    expect(loadPinnedSessionIds()).toEqual(new Set(["sess-keychain"]));

    const unpinned = togglePinSession("sess-keychain");
    expect(unpinned.pinned).toBe(false);
    expect(loadPinnedSessionIds().size).toBe(0);
  });

  it("persists pin and unpin state under openagents.pinned_sessions.v1", () => {
    const storage = createMemoryStorage();
    const haptics: string[] = [];

    expect(loadPinnedSessionIds(storage).size).toBe(0);

    const pin1 = togglePinSession("sess-a", storage, (k) => haptics.push(k));
    expect(pin1.pinned).toBe(true);
    expect(Array.from(pin1.pinnedIds)).toEqual(["sess-a"]);
    expect(storage.map.get(PINNED_SESSIONS_STORAGE_KEY)).toBe('["sess-a"]');
    expect(haptics).toEqual(["light"]);

    const pin2 = togglePinSession("sess-b", storage, (k) => haptics.push(k));
    expect(pin2.pinned).toBe(true);
    expect(loadPinnedSessionIds(storage)).toEqual(new Set(["sess-a", "sess-b"]));

    const unpin1 = togglePinSession("sess-a", storage, (k) => haptics.push(k));
    expect(unpin1.pinned).toBe(false);
    expect(loadPinnedSessionIds(storage)).toEqual(new Set(["sess-b"]));
    expect(haptics).toEqual(["light", "light", "light"]);
  });

  it("handles corrupted or non-array Keychain values gracefully", () => {
    const storage = createMemoryStorage();
    storage.setItem(PINNED_SESSIONS_STORAGE_KEY, "{not-valid-json");
    expect(loadPinnedSessionIds(storage).size).toBe(0);

    storage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify({ nope: true }));
    expect(loadPinnedSessionIds(storage).size).toBe(0);
  });

  it("sorts pinned sessions first and orders each group by recency descending", () => {
    const sessions = [
      { id: "s1", title: "Old unpinned", updatedAt: "2026-12-28T10:00:00.000Z" },
      { id: "s2", title: "Newest unpinned", updatedAt: "2026-12-30T05:00:00.000Z" },
      { id: "s3", title: "Older pinned", updatedAt: "2026-12-27T08:00:00.000Z" },
      { id: "s4", title: "Newer pinned", updatedAt: "2026-12-29T12:00:00.000Z" },
    ];
    const pinned = new Set(["s3", "s4"]);

    const sorted = sortSessionsWithPins(sessions, pinned);
    expect(sorted.map((s) => s.id)).toEqual(["s4", "s3", "s2", "s1"]);
  });

  it("builds swipe-right Pin/Unpin and swipe-left Archive/Delete actions", () => {
    const unpinnedConfig = buildHomeSessionSwipeActions(false);
    expect(unpinnedConfig.leadingActions.map((a) => a.id)).toEqual(["pin"]);
    expect(unpinnedConfig.actions.map((a) => a.id)).toEqual(["archive", "delete"]);
    expect(unpinnedConfig.actions[1]?.destructive).toBe(true);

    const pinnedConfig = buildHomeSessionSwipeActions(true);
    expect(pinnedConfig.leadingActions.map((a) => a.id)).toEqual(["unpin"]);
  });
});

describe("sessionTriage — SessionTriageUndoController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("optimistically hides on archive and restores to exact position on Undo within 3500 ms without committing", async () => {
    const haptics: string[] = [];
    const onCommit = vi.fn().mockResolvedValue(true);
    const sessions = [
      { id: "a", title: "First" },
      { id: "b", title: "Second" },
      { id: "c", title: "Third" },
    ];

    const controller = new SessionTriageUndoController({
      haptic: (k) => haptics.push(k),
    });

    const scheduled = controller.scheduleArchive(sessions[1]!, onCommit);
    expect(scheduled.kind).toBe("archive");
    expect(scheduled.expiresAtMs - scheduled.scheduledAtMs).toBe(TRIAGE_UNDO_WINDOW_MS);
    expect(controller.isHidden("b")).toBe(true);
    expect(controller.filterVisible(sessions).map((s) => s.id)).toEqual(["a", "c"]);
    expect(onCommit).not.toHaveBeenCalled();

    // Advance near expiry (3499 ms) — still not committed.
    await vi.advanceTimersByTimeAsync(TRIAGE_UNDO_WINDOW_MS - 1);
    expect(onCommit).not.toHaveBeenCalled();

    // User taps Undo before expiry.
    const undone = controller.undo();
    expect(undone?.session.id).toBe("b");
    expect(controller.getPending()).toBeNull();
    expect(controller.isHidden("b")).toBe(false);
    // Restored to exact index 1.
    expect(controller.filterVisible(sessions).map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(haptics).toEqual(["medium", "light"]);

    // Advancing well past the original window must NEVER trigger the daemon commit.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits daemon delete call automatically after 3500 ms expiry when Undo is not tapped", async () => {
    const haptics: string[] = [];
    const onCommit = vi.fn().mockResolvedValue(true);
    const controller = new SessionTriageUndoController({
      haptic: (k) => haptics.push(k),
    });

    controller.scheduleDelete({ id: "del-1", title: "Old debug thread" }, onCommit);
    expect(controller.isHidden("del-1")).toBe(true);
    expect(haptics).toEqual(["warning"]);

    await vi.advanceTimersByTimeAsync(TRIAGE_UNDO_WINDOW_MS - 1);
    expect(onCommit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith({ id: "del-1", title: "Old debug thread" });
    expect(controller.getPending()).toBeNull();
    expect(controller.isHidden("del-1")).toBe(true);
  });

  it("restores a row if the daemon commit returns false or rejects", async () => {
    const onCommitFail = vi.fn().mockResolvedValue(false);
    const controller = new SessionTriageUndoController({ haptic: () => {} });

    controller.scheduleArchive({ id: "s-fail", title: "Fails" }, onCommitFail);
    expect(controller.isHidden("s-fail")).toBe(true);

    await vi.advanceTimersByTimeAsync(TRIAGE_UNDO_WINDOW_MS);
    expect(onCommitFail).toHaveBeenCalledTimes(1);
    expect(controller.isHidden("s-fail")).toBe(false);
  });

  it("sequential triage flushes the prior pending action cleanly and opens a fresh Undo window", async () => {
    const commitA = vi.fn().mockResolvedValue(true);
    const commitB = vi.fn().mockResolvedValue(true);
    const controller = new SessionTriageUndoController({ haptic: () => {} });

    controller.scheduleArchive({ id: "a", title: "Session A" }, commitA);
    await vi.advanceTimersByTimeAsync(1200);
    expect(commitA).not.toHaveBeenCalled();

    // Triage Session B while Session A is still within its Undo window.
    controller.scheduleDelete({ id: "b", title: "Session B" }, commitB);

    // Prior pending action A must flush immediately without waiting for its timer.
    await Promise.resolve();
    expect(commitA).toHaveBeenCalledTimes(1);
    expect(commitA).toHaveBeenCalledWith({ id: "a", title: "Session A" });
    expect(commitB).not.toHaveBeenCalled();
    expect(controller.getPending()?.session.id).toBe("b");

    // Undoing now cancels B only; A remains committed & hidden.
    controller.undo();
    expect(controller.isHidden("a")).toBe(true);
    expect(controller.isHidden("b")).toBe(false);

    await vi.advanceTimersByTimeAsync(TRIAGE_UNDO_WINDOW_MS * 2);
    expect(commitA).toHaveBeenCalledTimes(1);
    expect(commitB).not.toHaveBeenCalled();
  });

  it("flushPendingOnUnmount commits pending triage immediately without double-firing on timer", async () => {
    const onCommit = vi.fn().mockResolvedValue(true);
    const controller = new SessionTriageUndoController({ haptic: () => {} });

    controller.scheduleArchive({ id: "u1", title: "Unmount test" }, onCommit);
    await vi.advanceTimersByTimeAsync(500);
    expect(onCommit).not.toHaveBeenCalled();

    await controller.flushPendingOnUnmount();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(controller.getPending()).toBeNull();

    // Advancing past the original window must not double-commit.
    await vi.advanceTimersByTimeAsync(TRIAGE_UNDO_WINDOW_MS);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
