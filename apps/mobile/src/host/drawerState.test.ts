import { createMemoryPlatformBridge, registerPlatformBridge } from "@openagentsinc/app-contracts";
import { beforeEach, describe, expect, it } from "vitest";

const memoryStore = new Map<string, string>();

registerPlatformBridge({
  ...createMemoryPlatformBridge("Drawer Test"),
  getSecureItem: (key: string) => memoryStore.get(key),
  setSecureItem: (key: string, value: string) => {
    memoryStore.set(key, value);
  },
  deleteSecureItem: (key: string) => {
    memoryStore.delete(key);
  },
});

import {
  computeDrawerWidth,
  DEFAULT_DRAWER_ROUTINES,
  DRAWER_PINNED_STORAGE_KEY,
  DRAWER_ROUTINES_STORAGE_KEY,
  type DrawerRoutineItem,
  type DrawerSessionInput,
  filterDrawerItems,
  filterDrawerRoutines,
  formatUsdCredits,
  isSplitSidebarLayout,
  loadDrawerRoutines,
  loadPinnedIds,
  nextDrawerFilterMode,
  removeDrawerRoutine,
  saveDrawerRoutines,
  SPLIT_SIDEBAR_BREAKPOINT,
  SPLIT_SIDEBAR_WIDTH,
  toggleDrawerRoutine,
  togglePinnedId,
  upsertDrawerRoutine,
} from "./drawerState.ts";

const NOW_MS = Date.parse("2026-12-30T12:00:00.000Z");

const SAMPLE_SESSIONS: ReadonlyArray<DrawerSessionInput> = [
  {
    id: "sess-primary",
    title: "OpenAgents",
    status: "settled",
    cwd: "",
    model: "psionic/zeratul",
    provider: "cloud",
    turns: 12,
    updatedAt: "2026-12-30T11:55:00.000Z",
    isPrimaryAssistant: true,
  },
  {
    id: "sess-mac-running",
    title: "Fix Nitro UI spring drawer",
    status: "running",
    cwd: "/Users/chris/work/app",
    model: "local/pq4a",
    hostServerId: "mac-studio-1",
    hostName: "MacBook Pro",
    turns: 4,
    updatedAt: "2026-12-30T11:58:00.000Z",
    hasForegroundTask: true,
    runningTaskCount: 1,
  },
  {
    id: "sess-mac-approval",
    title: "Deploy Cloud Run migration",
    status: "needs_approval",
    cwd: "/Users/chris/work/openagents",
    model: "google/gemini-4-neon",
    hostServerId: "mac-studio-1",
    hostName: "MacBook Pro",
    turns: 7,
    updatedAt: "2026-12-30T11:30:00.000Z",
    unread: true,
  },
  {
    id: "sess-cloud-scheduled",
    title: "Daily PR Triage Digest",
    status: "settled",
    cwd: "",
    model: "google/gemini-4-carbon",
    provider: "cloud",
    turns: 18,
    updatedAt: "2026-12-30T08:00:00.000Z",
    isScheduled: true,
    scheduleLabel: "Every day 8:00 AM",
    unread: true,
  },
  {
    id: "sess-routine-linked",
    title: "Repo Watcher Thread",
    status: "settled",
    cwd: "",
    model: "psionic/zeratul",
    provider: "cloud",
    turns: 3,
    updatedAt: "2026-12-29T09:00:00.000Z",
  },
  {
    id: "sess-archived",
    title: "Old Archived Thread",
    status: "settled",
    cwd: "/Users/chris/work/old",
    model: "local/pq4a",
    turns: 2,
    updatedAt: "2026-12-28T09:00:00.000Z",
    archived: true,
  },
];

const SAMPLE_ROUTINES: ReadonlyArray<DrawerRoutineItem> = [
  {
    id: "r-morning",
    title: "Morning Briefing",
    scheduleLabel: "Every day 8:00 AM",
    nextRunLabel: "Tomorrow 8:00 AM",
    enabled: true,
    sessionId: "sess-cloud-scheduled",
  },
  {
    id: "r-repo",
    title: "Repo Watcher",
    scheduleLabel: "Weekdays 9:00 AM",
    nextRunLabel: "Mon 9:00 AM",
    enabled: false,
    sessionId: "sess-routine-linked",
  },
];

describe("drawerState", () => {
  beforeEach(() => {
    memoryStore.clear();
  });

  describe("filter modes", () => {
    it("cycles through all 4 drawer filter modes in order", () => {
      expect(nextDrawerFilterMode("all")).toBe("pinned");
      expect(nextDrawerFilterMode("pinned")).toBe("scheduled");
      expect(nextDrawerFilterMode("scheduled")).toBe("paired_mac");
      expect(nextDrawerFilterMode("paired_mac")).toBe("all");
    });

    it("partitions pinned and recent in 'all' mode and excludes archived sessions", () => {
      const res = filterDrawerItems(SAMPLE_SESSIONS, ["sess-mac-approval"], "all", "", {
        routines: SAMPLE_ROUTINES,
        nowMs: NOW_MS,
      });

      expect(res.totalMatched).toBe(5);
      // Primary assistant always sorts first in pinned, followed by user-pinned sessions.
      expect(res.pinned.map((i) => i.id)).toEqual(["sess-primary", "sess-mac-approval"]);
      // Recent sorts newest updatedAt first.
      expect(res.recent.map((i) => i.id)).toEqual([
        "sess-mac-running",
        "sess-cloud-scheduled",
        "sess-routine-linked",
      ]);
    });

    it("returns only pinned items in 'pinned' mode", () => {
      const res = filterDrawerItems(SAMPLE_SESSIONS, ["sess-cloud-scheduled"], "pinned", "", {
        nowMs: NOW_MS,
      });

      expect(res.pinned.map((i) => i.id)).toEqual(["sess-primary", "sess-cloud-scheduled"]);
      expect(res.recent).toEqual([]);
      expect(res.totalMatched).toBe(2);
    });

    it("returns scheduled sessions including routine-linked sessions in 'scheduled' mode", () => {
      const res = filterDrawerItems(SAMPLE_SESSIONS, ["sess-cloud-scheduled"], "scheduled", "", {
        routines: SAMPLE_ROUTINES,
        nowMs: NOW_MS,
      });

      expect(res.pinned.map((i) => i.id)).toEqual(["sess-cloud-scheduled"]);
      expect(res.recent.map((i) => i.id)).toEqual(["sess-routine-linked"]);
      expect(res.totalMatched).toBe(2);
    });

    it("returns only paired Mac/Linux sessions in 'paired_mac' mode", () => {
      const res = filterDrawerItems(SAMPLE_SESSIONS, ["sess-mac-approval"], "paired_mac", "", {
        nowMs: NOW_MS,
      });

      expect(res.pinned.map((i) => i.id)).toEqual(["sess-mac-approval"]);
      expect(res.recent.map((i) => i.id)).toEqual(["sess-mac-running"]);
      expect(res.totalMatched).toBe(2);
    });
  });

  describe("search filtering & status badges", () => {
    it("filters case-insensitively across title, cwd, and model", () => {
      const byTitle = filterDrawerItems(SAMPLE_SESSIONS, [], "all", "  NITRO ui ", {
        nowMs: NOW_MS,
      });
      expect([...byTitle.pinned, ...byTitle.recent].map((i) => i.id)).toEqual(["sess-mac-running"]);

      const byCwd = filterDrawerItems(SAMPLE_SESSIONS, [], "all", "work/openagents", {
        nowMs: NOW_MS,
      });
      expect([...byCwd.pinned, ...byCwd.recent].map((i) => i.id)).toEqual(["sess-mac-approval"]);

      const byModel = filterDrawerItems(SAMPLE_SESSIONS, [], "all", "gemini-4-carbon", {
        nowMs: NOW_MS,
      });
      expect([...byModel.pinned, ...byModel.recent].map((i) => i.id)).toEqual([
        "sess-cloud-scheduled",
      ]);

      const noMatch = filterDrawerItems(SAMPLE_SESSIONS, [], "all", "does-not-exist", {
        nowMs: NOW_MS,
      });
      expect(noMatch.totalMatched).toBe(0);
    });

    it("computes needs-approval, running, and unread badges with correct priority", () => {
      const res = filterDrawerItems(SAMPLE_SESSIONS, [], "all", "", { nowMs: NOW_MS });
      const all = [...res.pinned, ...res.recent];

      const approval = all.find((i) => i.id === "sess-mac-approval")!;
      expect(approval.needsApproval).toBe(true);
      expect(approval.unread).toBe(true);
      expect(approval.badgeKind).toBe("needs_approval");
      expect(approval.badgeLabel).toBe("Needs approval");

      const running = all.find((i) => i.id === "sess-mac-running")!;
      expect(running.isRunning).toBe(true);
      expect(running.badgeKind).toBe("running");
      expect(running.badgeLabel).toBe("Working...");
      expect(running.relativeTime).toBe("2m");

      const unread = all.find((i) => i.id === "sess-cloud-scheduled")!;
      expect(unread.unread).toBe(true);
      expect(unread.badgeKind).toBe("unread");
      expect(unread.badgeLabel).toBe("New");
      expect(unread.relativeTime).toBe("4h");

      const idle = all.find((i) => i.id === "sess-primary")!;
      expect(idle.badgeKind).toBe("idle");
      expect(idle.badgeLabel).toBeNull();
    });
  });

  describe("pin toggling & sorting", () => {
    it("persists pinned IDs, toggles cleanly, and deduplicates storage", () => {
      expect(loadPinnedIds()).toEqual([]);

      const afterPinA = togglePinnedId("sess-mac-running");
      expect(afterPinA).toEqual(["sess-mac-running"]);
      expect(loadPinnedIds()).toEqual(["sess-mac-running"]);

      const afterPinB = togglePinnedId("sess-mac-approval");
      expect(afterPinB).toEqual(["sess-mac-running", "sess-mac-approval"]);
      expect(memoryStore.get(DRAWER_PINNED_STORAGE_KEY)).toBe(
        JSON.stringify(["sess-mac-running", "sess-mac-approval"]),
      );

      // Unpin A
      const afterUnpinA = togglePinnedId("sess-mac-running");
      expect(afterUnpinA).toEqual(["sess-mac-approval"]);
      expect(loadPinnedIds()).toEqual(["sess-mac-approval"]);
    });

    it("sorts pinned items with primary assistant first, then newest updatedAt descending", () => {
      const pinned = ["sess-cloud-scheduled", "sess-mac-running", "sess-mac-approval"];
      const res = filterDrawerItems(SAMPLE_SESSIONS, pinned, "pinned", "", { nowMs: NOW_MS });

      expect(res.pinned.map((i) => i.id)).toEqual([
        "sess-primary",
        "sess-mac-running",
        "sess-mac-approval",
        "sess-cloud-scheduled",
      ]);
    });
  });

  describe("routine persistence & toggling", () => {
    it("loads defaults when unset, persists toggles to openagents.routines.v1, and survives reload", () => {
      expect(DRAWER_ROUTINES_STORAGE_KEY).toBe("openagents.routines.v1");
      expect(loadDrawerRoutines()).toEqual(DEFAULT_DRAWER_ROUTINES);

      saveDrawerRoutines(SAMPLE_ROUTINES);
      expect(loadDrawerRoutines()).toEqual(SAMPLE_ROUTINES);

      const toggled = toggleDrawerRoutine("r-repo");
      expect(toggled.find((r) => r.id === "r-repo")?.enabled).toBe(true);
      expect(toggled.find((r) => r.id === "r-morning")?.enabled).toBe(true);

      // Re-reading from secure storage reflects persisted toggle.
      const reloaded = loadDrawerRoutines();
      expect(reloaded.find((r) => r.id === "r-repo")?.enabled).toBe(true);

      const toggledBack = toggleDrawerRoutine("r-morning", reloaded);
      expect(toggledBack.find((r) => r.id === "r-morning")?.enabled).toBe(false);
    });

    it("supports upsert, remove, empty-list persistence, and corrupt JSON fallback", () => {
      saveDrawerRoutines([]);
      expect(loadDrawerRoutines()).toEqual([]);

      const added = upsertDrawerRoutine({
        id: "r-standup",
        title: "Weekly Standup",
        scheduleLabel: "Mondays 9:30 AM",
        nextRunLabel: "Mon 9:30 AM",
        enabled: true,
      });
      expect(added.length).toBe(1);
      expect(filterDrawerRoutines(added, "standup").length).toBe(1);
      expect(filterDrawerRoutines(added, "invoice").length).toBe(0);

      const removed = removeDrawerRoutine("r-standup");
      expect(removed).toEqual([]);

      memoryStore.set(DRAWER_ROUTINES_STORAGE_KEY, "{not-valid-json");
      expect(loadDrawerRoutines()).toEqual(DEFAULT_DRAWER_ROUTINES);
    });
  });

  describe("responsive layout & USD credits", () => {
    it("switches to persistent split-sidebar at exact 840pt breakpoint (839 vs 840)", () => {
      expect(SPLIT_SIDEBAR_BREAKPOINT).toBe(840);
      expect(isSplitSidebarLayout(390)).toBe(false);
      expect(isSplitSidebarLayout(839)).toBe(false);
      expect(isSplitSidebarLayout(840)).toBe(true);
      expect(isSplitSidebarLayout(1194)).toBe(true);
      expect(isSplitSidebarLayout(Number.NaN)).toBe(false);
    });

    it("computes ~78% drawer width on phones and 320pt persistent sidebar on >= 840pt", () => {
      expect(computeDrawerWidth(390)).toBe(Math.round(390 * 0.78));
      expect(computeDrawerWidth(430)).toBe(Math.round(430 * 0.78));
      expect(computeDrawerWidth(839)).toBeLessThanOrEqual(360);
      expect(computeDrawerWidth(840)).toBe(SPLIT_SIDEBAR_WIDTH);
      expect(computeDrawerWidth(1024)).toBe(SPLIT_SIDEBAR_WIDTH);
    });

    it("formats USD credits cleanly and defaults to Local Mode", () => {
      expect(formatUsdCredits(12_400_000)).toBe("$12.40");
      expect(formatUsdCredits(0)).toBe("$0.00");
      expect(formatUsdCredits(null)).toBe("Local Mode");
      expect(formatUsdCredits(undefined)).toBe("Local Mode");
    });
  });
});
