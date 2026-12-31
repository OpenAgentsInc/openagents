import { getPlatformBridge } from "@openagentsinc/app-contracts";

export const PINNED_SESSIONS_STORAGE_KEY = "openagents.pinned_sessions.v1";
export const TRIAGE_UNDO_WINDOW_MS = 3500;

export interface SessionTriageStorage {
  readonly getItem: (key: string) => string | undefined;
  readonly setItem: (key: string, value: string) => void;
}

export type HapticTrigger = (kind: string) => void;

const defaultStorage: SessionTriageStorage = {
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
      // Ignore storage failures outside native runtime.
    }
  },
};

const defaultHaptic: HapticTrigger = (kind) => {
  try {
    getPlatformBridge()?.haptic(kind);
  } catch {
    // Ignore haptic failures outside native runtime.
  }
};

/**
 * Loads the persisted set of pinned session IDs from Keychain (`openagents.pinned_sessions.v1`).
 */
export function loadPinnedSessionIds(
  storage: SessionTriageStorage = defaultStorage,
): ReadonlySet<string> {
  try {
    const raw = storage.getItem(PINNED_SESSIONS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed.length > 0) ids.add(trimmed);
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

/**
 * Persists a deduplicated list of pinned session IDs to Keychain.
 */
export function savePinnedSessionIds(
  ids: Iterable<string>,
  storage: SessionTriageStorage = defaultStorage,
): ReadonlyArray<string> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      unique.push(trimmed);
    }
  }
  storage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify(unique));
  return unique;
}

/**
 * Toggles pin state for `sessionId`, persists to Keychain, and triggers subtle tactile feedback.
 */
export function togglePinSession(
  sessionId: string,
  storage: SessionTriageStorage = defaultStorage,
  haptic: HapticTrigger = defaultHaptic,
): { readonly pinned: boolean; readonly pinnedIds: ReadonlySet<string> } {
  const trimmed = sessionId.trim();
  const next = new Set(loadPinnedSessionIds(storage));
  let pinned: boolean;
  if (trimmed.length > 0 && next.has(trimmed)) {
    next.delete(trimmed);
    pinned = false;
  } else if (trimmed.length > 0) {
    next.add(trimmed);
    pinned = true;
  } else {
    pinned = false;
  }
  savePinnedSessionIds(next, storage);
  haptic("light");
  return { pinned, pinnedIds: next };
}

/**
 * Sorts sessions with pinned threads first, then by most recent `updatedAt` descending.
 * Ties preserve the input array's relative order.
 */
export function sortSessionsWithPins<
  T extends { readonly id: string; readonly updatedAt?: string },
>(sessions: ReadonlyArray<T>, pinnedIds: ReadonlySet<string>): ReadonlyArray<T> {
  return sessions
    .map((session, index) => ({
      session,
      index,
      pinned: pinnedIds.has(session.id) ? 1 : 0,
      updatedMs: session.updatedAt ? Date.parse(session.updatedAt) || 0 : 0,
    }))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return b.pinned - a.pinned;
      if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs;
      return a.index - b.index;
    })
    .map((entry) => entry.session);
}

export type TriageActionKind = "archive" | "delete";

export interface TriageSessionRef {
  readonly id: string;
  readonly title: string;
}

export interface PendingTriageAction {
  readonly kind: TriageActionKind;
  readonly session: TriageSessionRef;
  readonly scheduledAtMs: number;
  readonly expiresAtMs: number;
}

export type TriageCommitHandler = (
  session: TriageSessionRef,
) => Promise<boolean | void> | boolean | void;

export interface SessionTriageUndoOptions {
  /** Delay before committing daemon archive/delete. Defaults to 3500 ms. */
  readonly undoWindowMs?: number;
  readonly haptic?: HapticTrigger;
  readonly now?: () => number;
  readonly onStateChange?: (
    pending: PendingTriageAction | null,
    hiddenIds: ReadonlySet<string>,
  ) => void;
}

interface ActivePendingEntry {
  readonly action: PendingTriageAction;
  readonly onCommit: TriageCommitHandler;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Manages optimistic Archive / Delete session triage with a 3.5-second Undo window.
 *
 * - `scheduleArchive` / `scheduleDelete` immediately hide the row, flush any prior pending triage
 *   action cleanly, and start a 3500 ms timer before invoking the daemon commit callback.
 * - `undo()` cancels the timer, restores the row to its exact original list position, and fires a
 *   light haptic.
 * - `flushPendingOnUnmount()` immediately commits any non-undone pending action on screen teardown.
 */
export class SessionTriageUndoController {
  private readonly undoWindowMs: number;
  private readonly haptic: HapticTrigger;
  private readonly now: () => number;
  private readonly onStateChange?: (
    pending: PendingTriageAction | null,
    hiddenIds: ReadonlySet<string>,
  ) => void;

  private active: ActivePendingEntry | null = null;
  private readonly hiddenIds = new Set<string>();
  private readonly inflightCommits = new Set<Promise<void>>();

  constructor(options: SessionTriageUndoOptions = {}) {
    this.undoWindowMs = options.undoWindowMs ?? TRIAGE_UNDO_WINDOW_MS;
    this.haptic = options.haptic ?? defaultHaptic;
    this.now = options.now ?? (() => Date.now());
    this.onStateChange = options.onStateChange;
  }

  getPending(): PendingTriageAction | null {
    return this.active?.action ?? null;
  }

  getHiddenSessionIds(): ReadonlySet<string> {
    return new Set(this.hiddenIds);
  }

  isHidden(sessionId: string): boolean {
    return this.hiddenIds.has(sessionId);
  }

  filterVisible<T extends { readonly id: string }>(sessions: ReadonlyArray<T>): ReadonlyArray<T> {
    if (this.hiddenIds.size === 0) return sessions;
    return sessions.filter((s) => !this.hiddenIds.has(s.id));
  }

  scheduleArchive(session: TriageSessionRef, onCommit: TriageCommitHandler): PendingTriageAction {
    return this.schedule("archive", session, onCommit);
  }

  scheduleDelete(session: TriageSessionRef, onCommit: TriageCommitHandler): PendingTriageAction {
    return this.schedule("delete", session, onCommit);
  }

  /**
   * Cancels the active pending timer, restores the hidden row to its exact position, and triggers
   * a light haptic. Returns the restored action or `null` if nothing was pending.
   */
  undo(): PendingTriageAction | null {
    const entry = this.active;
    if (!entry) return null;
    clearTimeout(entry.timer);
    this.active = null;
    this.hiddenIds.delete(entry.action.session.id);
    this.haptic("light");
    this.emitState();
    return entry.action;
  }

  /**
   * Commits any pending non-undone triage action immediately (e.g. when unmounting HomeScreen).
   */
  flushPendingOnUnmount(): Promise<void> {
    const entry = this.active;
    if (!entry) {
      return Promise.all(this.inflightCommits).then(() => undefined);
    }
    const commitPromise = this.commitEntry(entry);
    return Promise.all([commitPromise, ...this.inflightCommits]).then(() => undefined);
  }

  /**
   * Marks a session ID as reconciled after the parent list has removed it from daemon state.
   */
  reconcileRemoved(sessionId: string): void {
    if (this.active?.action.session.id === sessionId) return;
    if (this.hiddenIds.delete(sessionId)) {
      this.emitState();
    }
  }

  private schedule(
    kind: TriageActionKind,
    session: TriageSessionRef,
    onCommit: TriageCommitHandler,
  ): PendingTriageAction {
    // Sequential triage flushes any prior pending action cleanly before starting a new window.
    if (this.active) {
      void this.commitEntry(this.active);
    }

    const scheduledAtMs = this.now();
    const action: PendingTriageAction = {
      kind,
      session: {
        id: session.id,
        title: session.title.trim() || "Untitled session",
      },
      scheduledAtMs,
      expiresAtMs: scheduledAtMs + this.undoWindowMs,
    };

    this.hiddenIds.add(session.id);
    this.haptic(kind === "delete" ? "warning" : "medium");

    const entry: ActivePendingEntry = {
      action,
      onCommit,
      timer: setTimeout(() => {
        if (this.active === entry) {
          void this.commitEntry(entry);
        }
      }, this.undoWindowMs),
    };

    this.active = entry;
    this.emitState();
    return action;
  }

  private commitEntry(entry: ActivePendingEntry): Promise<void> {
    clearTimeout(entry.timer);
    if (this.active === entry) {
      this.active = null;
      this.emitState();
    }

    const sessionId = entry.action.session.id;
    const task = Promise.resolve()
      .then(() => entry.onCommit(entry.action.session))
      .then((result) => {
        if (result === false) {
          // Restore row if daemon commit reported explicit failure.
          this.hiddenIds.delete(sessionId);
          this.emitState();
        }
      })
      .catch(() => {
        // Restore row if daemon commit threw an error.
        this.hiddenIds.delete(sessionId);
        this.emitState();
      })
      .finally(() => {
        this.inflightCommits.delete(task);
      });

    this.inflightCommits.add(task);
    return task;
  }

  private emitState(): void {
    this.onStateChange?.(this.getPending(), this.getHiddenSessionIds());
  }
}

export interface SessionSwipeActionDescriptor {
  readonly id: "pin" | "unpin" | "archive" | "delete";
  readonly title: string;
  readonly accessibilityLabel: string;
  readonly systemImage: string;
  readonly fill: string;
  readonly iconColor: string;
  readonly fullSwipe: "dismiss" | "close" | "none";
  readonly destructive: boolean;
}

/**
 * Returns canonical swipe-right (`leadingActions`: Pin/Unpin) and swipe-left (`actions`: Archive,
 * Delete) configurations for Home session rows.
 */
export function buildHomeSessionSwipeActions(pinned: boolean): {
  readonly leadingActions: ReadonlyArray<SessionSwipeActionDescriptor>;
  readonly actions: ReadonlyArray<SessionSwipeActionDescriptor>;
} {
  return {
    leadingActions: [
      pinned
        ? {
            id: "unpin",
            title: "Unpin",
            accessibilityLabel: "Unpin session",
            systemImage: "pin.slash.fill",
            fill: "#334155",
            iconColor: "#F4F6F8",
            fullSwipe: "close",
            destructive: false,
          }
        : {
            id: "pin",
            title: "Pin",
            accessibilityLabel: "Pin session",
            systemImage: "pin.fill",
            fill: "#0E7490",
            iconColor: "#F4F6F8",
            fullSwipe: "close",
            destructive: false,
          },
    ],
    actions: [
      {
        id: "archive",
        title: "Archive",
        accessibilityLabel: "Archive session",
        systemImage: "archivebox.fill",
        fill: "#1E3A8A",
        iconColor: "#F4F6F8",
        fullSwipe: "dismiss",
        destructive: false,
      },
      {
        id: "delete",
        title: "Delete",
        accessibilityLabel: "Delete session",
        systemImage: "trash.fill",
        fill: "#DC2626",
        iconColor: "#FFFFFF",
        fullSwipe: "none",
        destructive: true,
      },
    ],
  };
}
