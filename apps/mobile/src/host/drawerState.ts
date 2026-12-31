import { getPlatformBridge } from "@openagentsinc/app-contracts";
import type { RemoteSessionSummary } from "./hostClient.ts";
import { formatModelDisplayName } from "./psionicPrefs.ts";
import { formatRelativeTime } from "./transcriptParser.ts";

export type DrawerFilterMode = "all" | "pinned" | "scheduled" | "paired_mac";

export interface DrawerFilterOption {
  readonly id: DrawerFilterMode;
  readonly label: string;
}

export const DRAWER_FILTER_OPTIONS: ReadonlyArray<DrawerFilterOption> = [
  { id: "all", label: "All" },
  { id: "pinned", label: "Pinned" },
  { id: "scheduled", label: "Scheduled" },
  { id: "paired_mac", label: "Paired Mac" },
];

export const DRAWER_ROUTINES_STORAGE_KEY = "openagents.routines.v1";
export const DRAWER_PINNED_STORAGE_KEY = "openagents.drawer_pinned.v1";
export const PRIMARY_ASSISTANT_ID = "openagents-primary";

export const SPLIT_SIDEBAR_BREAKPOINT = 840;
export const SPLIT_SIDEBAR_WIDTH = 320;
export const PHONE_DRAWER_WIDTH_RATIO = 0.78;
export const PHONE_DRAWER_MIN_WIDTH = 264;
export const PHONE_DRAWER_MAX_WIDTH = 360;

export interface DrawerRoutineItem {
  readonly id: string;
  readonly title: string;
  readonly scheduleLabel: string;
  readonly nextRunLabel: string;
  readonly enabled: boolean;
  readonly sessionId?: string;
  readonly cronExpression?: string;
  readonly description?: string;
  readonly gateCommand?: string;
}

export const DEFAULT_DRAWER_ROUTINES: ReadonlyArray<DrawerRoutineItem> = [
  {
    id: "routine-morning-briefing",
    title: "Morning Briefing",
    scheduleLabel: "Every day 8:00 AM",
    nextRunLabel: "Tomorrow 8:00 AM",
    enabled: true,
  },
  {
    id: "routine-repo-watcher",
    title: "Repo Watcher",
    scheduleLabel: "Weekdays 9:00 AM",
    nextRunLabel: "Next weekday 9:00 AM",
    enabled: false,
  },
];

export type DrawerSessionInput = RemoteSessionSummary & {
  readonly unread?: boolean;
  readonly needsApproval?: boolean;
  readonly hostServerId?: string;
  readonly hostName?: string;
  readonly isScheduled?: boolean;
  readonly scheduleLabel?: string;
  readonly isPrimaryAssistant?: boolean;
};

export type DrawerSessionBadgeKind = "needs_approval" | "running" | "unread" | "idle";

export interface DrawerSessionItem {
  readonly session: DrawerSessionInput;
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly relativeTime: string;
  readonly isPinned: boolean;
  readonly isRunning: boolean;
  readonly needsApproval: boolean;
  readonly unread: boolean;
  readonly badgeKind: DrawerSessionBadgeKind;
  readonly badgeLabel: string | null;
  readonly isPairedMac: boolean;
  readonly isScheduled: boolean;
}

export interface FilteredDrawerItems {
  readonly pinned: ReadonlyArray<DrawerSessionItem>;
  readonly recent: ReadonlyArray<DrawerSessionItem>;
  readonly totalMatched: number;
}

export interface FilterDrawerOptions {
  readonly routines?: ReadonlyArray<DrawerRoutineItem>;
  readonly nowMs?: number;
}

export interface DrawerSecureStorage {
  readonly getSecureItem: (key: string) => string | undefined;
  readonly setSecureItem: (key: string, value: string) => void;
}

function getDefaultStorage(): DrawerSecureStorage {
  return {
    getSecureItem: (key) => getPlatformBridge()?.getSecureItem(key),
    setSecureItem: (key, value) => {
      getPlatformBridge()?.setSecureItem(key, value);
    },
  };
}

export function nextDrawerFilterMode(current: DrawerFilterMode): DrawerFilterMode {
  const idx = DRAWER_FILTER_OPTIONS.findIndex((o) => o.id === current);
  const nextIdx = idx < 0 ? 0 : (idx + 1) % DRAWER_FILTER_OPTIONS.length;
  return DRAWER_FILTER_OPTIONS[nextIdx]!.id;
}

/**
 * Responsive layout breakpoint:
 * - `viewportWidth >= 840`: persistent 320pt left sidebar beside the active chat surface (iPad/foldable).
 * - `viewportWidth < 840`: ~78% slide-over drawer over the active chat surface (phones).
 */
export function isSplitSidebarLayout(viewportWidth: number): boolean {
  return Number.isFinite(viewportWidth) && viewportWidth >= SPLIT_SIDEBAR_BREAKPOINT;
}

export function computeDrawerWidth(viewportWidth: number): number {
  if (isSplitSidebarLayout(viewportWidth)) {
    return SPLIT_SIDEBAR_WIDTH;
  }
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return 304;
  }
  const raw = Math.round(viewportWidth * PHONE_DRAWER_WIDTH_RATIO);
  const maxAllowed = Math.max(
    PHONE_DRAWER_MIN_WIDTH,
    Math.min(PHONE_DRAWER_MAX_WIDTH, viewportWidth - 48),
  );
  return Math.max(Math.min(PHONE_DRAWER_MIN_WIDTH, viewportWidth), Math.min(raw, maxAllowed));
}

function sanitizePinnedIds(raw: unknown): ReadonlyArray<string> {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function loadPinnedIds(storage: DrawerSecureStorage = getDefaultStorage()): ReadonlyArray<string> {
  try {
    const raw = storage.getSecureItem(DRAWER_PINNED_STORAGE_KEY);
    if (!raw) return [];
    return sanitizePinnedIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function savePinnedIds(
  ids: ReadonlyArray<string>,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<string> {
  const clean = sanitizePinnedIds(ids);
  try {
    storage.setSecureItem(DRAWER_PINNED_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage errors outside native runtime.
  }
  return clean;
}

export function togglePinnedId(
  sessionId: string,
  currentIds?: ReadonlyArray<string>,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<string> {
  const trimmed = sessionId.trim();
  const base = sanitizePinnedIds(currentIds ?? loadPinnedIds(storage));
  if (!trimmed) return base;
  const exists = base.includes(trimmed);
  const next = exists ? base.filter((id) => id !== trimmed) : [...base, trimmed];
  return savePinnedIds(next, storage);
}

function sanitizeRoutineItem(raw: unknown): DrawerRoutineItem | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  const scheduleLabel = typeof obj.scheduleLabel === "string" ? obj.scheduleLabel.trim() : "";
  const nextRunLabel = typeof obj.nextRunLabel === "string" ? obj.nextRunLabel.trim() : "";
  if (!id || !title || !scheduleLabel) return null;
  const sessionId =
    typeof obj.sessionId === "string" && obj.sessionId.trim().length > 0
      ? obj.sessionId.trim()
      : undefined;
  return {
    id,
    title,
    scheduleLabel,
    nextRunLabel: nextRunLabel || scheduleLabel,
    enabled: Boolean(obj.enabled),
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

export function loadDrawerRoutines(
  fallback: ReadonlyArray<DrawerRoutineItem> = DEFAULT_DRAWER_ROUTINES,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<DrawerRoutineItem> {
  try {
    const raw = storage.getSecureItem(DRAWER_ROUTINES_STORAGE_KEY);
    if (raw === undefined || raw === "") return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return fallback;
    const out: Array<DrawerRoutineItem> = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const clean = sanitizeRoutineItem(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      out.push(clean);
    }
    return out;
  } catch {
    return fallback;
  }
}

export function saveDrawerRoutines(
  routines: ReadonlyArray<DrawerRoutineItem>,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<DrawerRoutineItem> {
  const out: Array<DrawerRoutineItem> = [];
  const seen = new Set<string>();
  for (const item of routines) {
    const clean = sanitizeRoutineItem(item);
    if (!clean || seen.has(clean.id)) continue;
    seen.add(clean.id);
    out.push(clean);
  }
  try {
    storage.setSecureItem(DRAWER_ROUTINES_STORAGE_KEY, JSON.stringify(out));
  } catch {
    // Ignore storage errors outside native runtime.
  }
  return out;
}

export function toggleDrawerRoutine(
  routineId: string,
  currentRoutines?: ReadonlyArray<DrawerRoutineItem>,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<DrawerRoutineItem> {
  const base = currentRoutines ?? loadDrawerRoutines(DEFAULT_DRAWER_ROUTINES, storage);
  const next = base.map((item) =>
    item.id === routineId ? { ...item, enabled: !item.enabled } : item,
  );
  return saveDrawerRoutines(next, storage);
}

export function upsertDrawerRoutine(
  routine: DrawerRoutineItem,
  currentRoutines?: ReadonlyArray<DrawerRoutineItem>,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<DrawerRoutineItem> {
  const base = currentRoutines ?? loadDrawerRoutines(DEFAULT_DRAWER_ROUTINES, storage);
  const exists = base.some((item) => item.id === routine.id);
  const next = exists
    ? base.map((item) => (item.id === routine.id ? routine : item))
    : [...base, routine];
  return saveDrawerRoutines(next, storage);
}

export function removeDrawerRoutine(
  routineId: string,
  currentRoutines?: ReadonlyArray<DrawerRoutineItem>,
  storage: DrawerSecureStorage = getDefaultStorage(),
): ReadonlyArray<DrawerRoutineItem> {
  const base = currentRoutines ?? loadDrawerRoutines(DEFAULT_DRAWER_ROUTINES, storage);
  const next = base.filter((item) => item.id !== routineId);
  return saveDrawerRoutines(next, storage);
}

export function filterDrawerRoutines(
  routines: ReadonlyArray<DrawerRoutineItem>,
  query: string,
): ReadonlyArray<DrawerRoutineItem> {
  const q = query.trim().toLowerCase();
  if (!q) return routines;
  return routines.filter(
    (r) =>
      r.title.toLowerCase().includes(q) ||
      r.scheduleLabel.toLowerCase().includes(q) ||
      r.nextRunLabel.toLowerCase().includes(q),
  );
}

export function formatDrawerCwd(cwd: string): string {
  const clean = cwd.trim();
  if (!clean) return "";
  const parts = clean.split("/").filter(Boolean);
  if (parts.length >= 2) return parts.slice(-2).join("/");
  return parts[0] ?? clean;
}

export function formatUsdCredits(
  balanceUsdMicros?: number | null,
  fallbackLabel = "Local Mode",
): string {
  if (typeof balanceUsdMicros === "number" && Number.isFinite(balanceUsdMicros) && balanceUsdMicros >= 0) {
    return `$${(balanceUsdMicros / 1_000_000).toFixed(2)}`;
  }
  return fallbackLabel;
}

function detectNeedsApproval(session: DrawerSessionInput): boolean {
  if (session.needsApproval) return true;
  const s = (session.status ?? "").trim().toLowerCase();
  return (
    s === "approval" ||
    s === "needs_approval" ||
    s === "awaiting_approval" ||
    s === "waiting_approval" ||
    s === "pending_approval"
  );
}

function detectIsRunning(session: DrawerSessionInput): boolean {
  if (session.hasForegroundTask) return true;
  if ((session.runningTaskCount ?? 0) > 0) return true;
  const s = (session.status ?? "").trim().toLowerCase();
  return (
    s === "running" ||
    s === "working" ||
    s === "streaming" ||
    s === "in_progress" ||
    s === "active_turn"
  );
}

function detectIsPairedMac(session: DrawerSessionInput): boolean {
  if ((session.hostServerId ?? "").trim().length > 0) return true;
  if ((session.hostName ?? "").trim().length > 0) return true;
  const provider = (session.provider ?? "").trim().toLowerCase();
  const baseUrl = (session.baseUrl ?? "").trim().toLowerCase();
  if (provider === "cloud" || baseUrl.includes("/api/v1/cloud-agents")) {
    return false;
  }
  const cwd = (session.cwd ?? "").trim();
  if (cwd.startsWith("/") || cwd.startsWith("~")) return true;
  const model = (session.model ?? "").trim().toLowerCase();
  if (model.startsWith("local/") || provider.includes("local")) return true;
  return false;
}

function buildSubtitle(session: DrawerSessionInput): string {
  const parts: Array<string> = [];
  if (session.scheduleLabel && session.scheduleLabel.trim().length > 0) {
    parts.push(session.scheduleLabel.trim());
  }
  const shortCwd = formatDrawerCwd(session.cwd ?? "");
  if (shortCwd) {
    parts.push(shortCwd);
  } else if (session.hostName && session.hostName.trim().length > 0) {
    parts.push(session.hostName.trim());
  }
  const modelLabel = formatModelDisplayName(session.model ?? "");
  if (modelLabel) {
    parts.push(modelLabel);
  }
  return parts.join(" · ");
}

function parseUpdatedMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function matchesSearchQuery(session: DrawerSessionInput, q: string): boolean {
  if (!q) return true;
  return (
    (session.title ?? "").toLowerCase().includes(q) ||
    (session.cwd ?? "").toLowerCase().includes(q) ||
    (session.model ?? "").toLowerCase().includes(q) ||
    (session.provider ?? "").toLowerCase().includes(q) ||
    (session.hostName ?? "").toLowerCase().includes(q) ||
    (session.scheduleLabel ?? "").toLowerCase().includes(q)
  );
}

/**
 * Filters and partitions drawer sessions into `{ pinned, recent }` lists with
 * unread, running, and needs-approval status badges.
 */
export function filterDrawerItems(
  sessions: ReadonlyArray<DrawerSessionInput>,
  pinnedIds: ReadonlyArray<string>,
  filter: DrawerFilterMode,
  query: string,
  options?: FilterDrawerOptions,
): FilteredDrawerItems {
  const pinnedOrder = new Map<string, number>();
  pinnedIds.forEach((id, index) => {
    const trimmed = id.trim();
    if (trimmed && !pinnedOrder.has(trimmed)) {
      pinnedOrder.set(trimmed, index);
    }
  });

  const routineSessionIds = new Set<string>();
  if (options?.routines) {
    for (const r of options.routines) {
      if (r.sessionId) routineSessionIds.add(r.sessionId);
    }
  }

  const q = query.trim().toLowerCase();
  const nowMs = options?.nowMs ?? Date.now();

  const pinned: Array<DrawerSessionItem> = [];
  const recent: Array<DrawerSessionItem> = [];

  for (const session of sessions) {
    if (session.archived) continue;
    if (!matchesSearchQuery(session, q)) continue;

    const isPinned = Boolean(session.isPrimaryAssistant) || pinnedOrder.has(session.id);
    const isPairedMac = detectIsPairedMac(session);
    const isScheduled =
      Boolean(session.isScheduled) ||
      Boolean(session.scheduleLabel && session.scheduleLabel.trim().length > 0) ||
      routineSessionIds.has(session.id);

    if (filter === "pinned" && !isPinned) continue;
    if (filter === "scheduled" && !isScheduled) continue;
    if (filter === "paired_mac" && !isPairedMac) continue;

    const needsApproval = detectNeedsApproval(session);
    const isRunning = detectIsRunning(session);
    const unread = Boolean(session.unread);

    let badgeKind: DrawerSessionBadgeKind = "idle";
    let badgeLabel: string | null = null;
    if (needsApproval) {
      badgeKind = "needs_approval";
      badgeLabel = "Needs approval";
    } else if (isRunning) {
      badgeKind = "running";
      badgeLabel = "Working...";
    } else if (unread) {
      badgeKind = "unread";
      badgeLabel = "New";
    }

    const item: DrawerSessionItem = {
      session,
      id: session.id,
      title: session.title.trim() || "Untitled chat",
      subtitle: buildSubtitle(session),
      relativeTime: formatRelativeTime(session.updatedAt, nowMs),
      isPinned,
      isRunning,
      needsApproval,
      unread,
      badgeKind,
      badgeLabel,
      isPairedMac,
      isScheduled,
    };

    if (isPinned) {
      pinned.push(item);
    } else {
      recent.push(item);
    }
  }

  pinned.sort((a, b) => {
    const aPrimary = a.session.isPrimaryAssistant ? 1 : 0;
    const bPrimary = b.session.isPrimaryAssistant ? 1 : 0;
    if (aPrimary !== bPrimary) return bPrimary - aPrimary;
    const timeDiff = parseUpdatedMs(b.session.updatedAt) - parseUpdatedMs(a.session.updatedAt);
    if (timeDiff !== 0) return timeDiff;
    const orderA = pinnedOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const orderB = pinnedOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.title.localeCompare(b.title);
  });

  recent.sort((a, b) => {
    const timeDiff = parseUpdatedMs(b.session.updatedAt) - parseUpdatedMs(a.session.updatedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.title.localeCompare(b.title);
  });

  return {
    pinned,
    recent,
    totalMatched: pinned.length + recent.length,
  };
}
