import type { AssistantSyncClient } from "@openagentsinc/client-runtime";
import type {
  AgentPersonaRecord,
  MemoryRecord,
  PairedHostRecord,
  RoutineRecord,
  RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import { buildRoutineInputFromPreset, ROUTINE_PRESETS } from "@openagentsinc/shared/app";
import { describe, expect, it, vi } from "vitest";
import {
  AssistantSyncStore,
  type AssistantSyncFailure,
  type AssistantSyncStorageAdapter,
} from "../host/assistantSync.ts";
import {
  formatMemorySubtitle,
  formatPersonaSubtitle,
  formatRelativeTime,
  formatRoutineSubtitle,
  getUninstalledPresets,
  resolveOfflineNotice,
  sortMemoriesForDisplay,
  sortRoutinesForDisplay,
  sortSyncedPersonas,
} from "./routinesScreenModel.ts";

const NOW_MS = 1_700_005_000_000;

const SAMPLE_HOST: PairedHostRecord = {
  serverId: "desktop-mac-1",
  hostName: "Christopher's Mac",
  version: "1.0.0",
  activeUrl: "https://mac.local:8443",
  activeKind: "tailscale",
  sessionToken: "tok_test_123",
  deviceId: "iphone-16-pro",
  expiresAt: "2027-01-01T00:00:00.000Z",
  candidateUrls: [{ kind: "tailscale", url: "https://mac.local:8443" }],
};

function makeRoutine(overrides: Partial<RoutineRecord> & { id: string; title: string }): RoutineRecord {
  return {
    id: overrides.id,
    title: overrides.title,
    target: { kind: "paired-desktop" },
    cronExpression: overrides.cronExpression ?? "0 8 * * *",
    timezone: "UTC",
    prompt: "Run check",
    enabled: overrides.enabled ?? true,
    approvalPolicy: "auto",
    updatedAt: overrides.updatedAt ?? NOW_MS,
    ...(overrides.lastRunAt !== undefined ? { lastRunAt: overrides.lastRunAt } : {}),
    ...(overrides.lastRunStatus !== undefined ? { lastRunStatus: overrides.lastRunStatus } : {}),
    ...(overrides.deletedAt !== undefined ? { deletedAt: overrides.deletedAt } : {}),
  };
}

function makeMemory(overrides: Partial<MemoryRecord> & { id: string; text: string }): MemoryRecord {
  return {
    id: overrides.id,
    text: overrides.text,
    category: overrides.category ?? "fact",
    scope: "global",
    updatedAt: overrides.updatedAt ?? NOW_MS,
    ...(overrides.deletedAt !== undefined ? { deletedAt: overrides.deletedAt } : {}),
  };
}

function makePersona(
  overrides: Partial<AgentPersonaRecord> & { id: string; name: string },
): AgentPersonaRecord {
  return {
    id: overrides.id,
    name: overrides.name,
    role: overrides.role ?? "Chief of Staff",
    instructions: overrides.instructions ?? "Keep updates brief and action-oriented.",
    icon: overrides.icon ?? "sparkles",
    accentColor: overrides.accentColor ?? "#FFFFFF",
    allowedConnectors: overrides.allowedConnectors ?? [],
    skillIds: overrides.skillIds ?? [],
    pinned: overrides.pinned ?? false,
    updatedAt: overrides.updatedAt ?? NOW_MS,
    ...(overrides.deletedAt !== undefined ? { deletedAt: overrides.deletedAt } : {}),
  };
}

function makeMemoryStorage(): AssistantSyncStorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key),
    setItem: (key, value) => {
      map.set(key, value);
    },
    deleteItem: (key) => {
      map.delete(key);
    },
  };
}

describe("RoutinesScreen pure helpers", () => {
  it("sortRoutinesForDisplay excludes deleted routines and orders enabled first then alphabetically", () => {
    const sorted = sortRoutinesForDisplay([
      makeRoutine({ id: "r3", title: "Zebra Check", enabled: true }),
      makeRoutine({ id: "r1", title: "Alpha Disabled", enabled: false }),
      makeRoutine({ id: "r2", title: "Morning Brief", enabled: true }),
      makeRoutine({ id: "r4", title: "Deleted Routine", enabled: true, deletedAt: NOW_MS }),
    ]);

    expect(sorted.map((r) => r.id)).toEqual(["r2", "r3", "r1"]);
  });

  it("sortMemoriesForDisplay excludes deleted memories and orders newest-first", () => {
    const sorted = sortMemoriesForDisplay([
      makeMemory({ id: "m1", text: "Oldest", updatedAt: NOW_MS - 10_000 }),
      makeMemory({ id: "m2", text: "Newest", updatedAt: NOW_MS }),
      makeMemory({ id: "m3", text: "Deleted", updatedAt: NOW_MS + 10_000, deletedAt: NOW_MS + 10_000 }),
    ]);

    expect(sorted.map((m) => m.id)).toEqual(["m2", "m1"]);
  });

  it("sortSyncedPersonas excludes deleted personas and orders pinned first then newest updatedAt", () => {
    const sorted = sortSyncedPersonas([
      makePersona({ id: "p1", name: "Unpinned New", pinned: false, updatedAt: NOW_MS + 5_000 }),
      makePersona({ id: "p2", name: "Pinned Older", pinned: true, updatedAt: NOW_MS - 5_000 }),
      makePersona({ id: "p3", name: "Pinned Newer", pinned: true, updatedAt: NOW_MS }),
      makePersona({ id: "p4", name: "Unpinned Old", pinned: false, updatedAt: NOW_MS - 10_000 }),
      makePersona({ id: "p5", name: "Deleted Pinned", pinned: true, updatedAt: NOW_MS + 10_000, deletedAt: NOW_MS + 10_000 }),
    ]);

    expect(sorted.map((p) => p.id)).toEqual(["p3", "p2", "p1", "p4"]);
  });

  it("getUninstalledPresets hides presets already installed by routineId or title", () => {
    const existing = [
      makeRoutine({ id: "autopilot-morning-brief", title: "Morning Brief" }),
      makeRoutine({ id: "custom-id", title: "PR Review Watch" }),
      makeRoutine({
        id: "autopilot-inbox-triage",
        title: "Inbox Triage (Draft-Only)",
        deletedAt: NOW_MS,
      }),
    ];

    const remaining = getUninstalledPresets(existing, ROUTINE_PRESETS);
    expect(remaining.map((p) => p.id)).toEqual(["inbox-triage", "eod-repo-wrap"]);
  });

  it("formatRelativeTime formats seconds, minutes, hours, and days cleanly", () => {
    expect(formatRelativeTime(NOW_MS - 15_000, NOW_MS)).toBe("just now");
    expect(formatRelativeTime(NOW_MS - 5 * 60_000, NOW_MS)).toBe("5m ago");
    expect(formatRelativeTime(NOW_MS - 3 * 3_600_000, NOW_MS)).toBe("3h ago");
    expect(formatRelativeTime(NOW_MS - 2 * 86_400_000, NOW_MS)).toBe("2d ago");
  });

  it("formatRoutineSubtitle combines cron schedule with last run status when present", () => {
    expect(formatRoutineSubtitle({ cronExpression: "0 8 * * *" }, NOW_MS)).toBe("0 8 * * *");
    expect(
      formatRoutineSubtitle(
        {
          cronExpression: "0 8 * * *",
          lastRunStatus: "succeeded",
          lastRunAt: NOW_MS - 5 * 60_000,
        },
        NOW_MS,
      ),
    ).toBe("0 8 * * * · Ran 5m ago");
    expect(
      formatRoutineSubtitle(
        {
          cronExpression: "*/30 9-18 * * 1-5",
          lastRunStatus: "skipped-gate",
          lastRunAt: NOW_MS - 120_000,
        },
        NOW_MS,
      ),
    ).toBe("*/30 9-18 * * 1-5 · Skipped 2m ago");
    expect(
      formatRoutineSubtitle(
        {
          cronExpression: "0 12 * * *",
          lastRunStatus: "awaiting-approval",
        },
        NOW_MS,
      ),
    ).toBe("0 12 * * * · Needs approval");
  });

  it("formatMemorySubtitle formats category label and relative time", () => {
    expect(
      formatMemorySubtitle({ category: "preference", updatedAt: NOW_MS - 3_600_000 }, NOW_MS),
    ).toBe("Preference · 1h ago");
    expect(
      formatMemorySubtitle({ category: "project", updatedAt: NOW_MS - 30_000 }, NOW_MS),
    ).toBe("Project · just now");
  });

  it("formatPersonaSubtitle shows Active indicator when pinned and trims/truncates instructions", () => {
    expect(
      formatPersonaSubtitle({
        pinned: true,
        role: "Reviewer",
        instructions: "Focus on regressions.\nKeep comments concise.",
      }),
    ).toBe("Active · Focus on regressions. Keep comments concise.");

    expect(
      formatPersonaSubtitle({
        pinned: false,
        role: "Release Manager",
        instructions: "   ",
      }),
    ).toBe("Release Manager");

    expect(
      formatPersonaSubtitle({
        pinned: true,
        role: "",
        instructions: "",
      }),
    ).toBe("Active");

    expect(
      formatPersonaSubtitle({
        pinned: false,
        role: "",
        instructions: "",
      }),
    ).toBe("No instructions");

    const longInstructions = "A".repeat(100);
    const formatted = formatPersonaSubtitle({
      pinned: false,
      role: "",
      instructions: longInstructions,
    });
    expect(formatted.length).toBe(80);
    expect(formatted.endsWith("…")).toBe(true);
  });

  it("resolveOfflineNotice returns null when paired and healthy, and consumer copy when offline/unpaired", () => {
    expect(
      resolveOfflineNotice({ host: SAMPLE_HOST, error: null, hasCachedData: true }),
    ).toBeNull();

    const unpaired = resolveOfflineNotice({ host: null, error: null, hasCachedData: false });
    expect(unpaired?.tone).toBe("muted");
    expect(unpaired?.message).toContain("Pair your Mac");

    const offlineErr: AssistantSyncFailure = {
      code: "NETWORK_ERROR",
      status: 0,
      message: "Failed to fetch https://mac.local:8443",
      offline: true,
      unauthorized: false,
    };
    const offline = resolveOfflineNotice({
      host: SAMPLE_HOST,
      error: offlineErr,
      hasCachedData: true,
    });
    expect(offline?.tone).toBe("warn");
    expect(offline?.message).toBe("Desktop is offline. Showing cached data.");
    expect(offline?.message).not.toContain("https://");

    const unauthErr: AssistantSyncFailure = {
      code: "UNAUTHORIZED",
      status: 401,
      message: "Unauthorized",
      offline: false,
      unauthorized: true,
    };
    const unauth = resolveOfflineNotice({
      host: SAMPLE_HOST,
      error: unauthErr,
      hasCachedData: true,
    });
    expect(unauth?.tone).toBe("danger");
    expect(unauth?.message).toContain("Re-pair your Mac");
  });
});

describe("RoutinesScreen AssistantSyncStore integration", () => {
  it("installs a preset, toggles, runs, and deletes memory through AssistantSyncStore", async () => {
    const storage = makeMemoryStorage();
    const runRecord: RoutineRunRecord = {
      id: "run-1",
      routineId: "autopilot-morning-brief",
      status: "succeeded",
      startedAt: NOW_MS,
      finishedAt: NOW_MS + 1000,
    };

    const mockClient: AssistantSyncClient = {
      baseUrl: "https://mac.local:8443",
      getCapabilities: vi.fn(async () => ({
        routines: true,
        memory: true,
        personas: false,
        desktopVersion: "1.0.0",
      })),
      listRoutines: vi.fn(async () => []),
      getRoutine: vi.fn(async (id: string) => makeRoutine({ id, title: "Morning Brief" })),
      createRoutine: vi.fn(async (input) => ({
        ...input,
        id: input.id ?? "autopilot-morning-brief",
        updatedAt: input.updatedAt ?? NOW_MS,
      })),
      updateRoutine: vi.fn(async (id: string, patch: Partial<RoutineRecord>) =>
        makeRoutine({
          id,
          title: "Morning Brief",
          enabled: patch.enabled ?? false,
          updatedAt: patch.updatedAt ?? NOW_MS + 2000,
        }),
      ),
      deleteRoutine: vi.fn(async (id: string) => ({ deleted: true, id })),
      runRoutineNow: vi.fn(async () => runRecord),
      listRoutineRuns: vi.fn(async () => []),
      listMemory: vi.fn(async () => ({
        items: [makeMemory({ id: "mem-1", text: "Keep briefs under 6 bullets", category: "preference" })],
        cursor: NOW_MS,
      })),
      putMemory: vi.fn(async (items: readonly MemoryRecord[]) => ({
        applied: items.length,
        items: [...items],
        cursor: NOW_MS + 5000,
      })),
      listPersonas: vi.fn(async () => ({ personas: [], cursor: 0 })),
      putPersonas: vi.fn(async () => ({ applied: 0, personas: [], cursor: 0 })),
    };

    const store = new AssistantSyncStore({
      client: mockClient,
      storage,
      now: () => NOW_MS,
    });

    const synced = await store.sync();
    expect(synced.ok).toBe(true);
    expect(sortMemoriesForDisplay(store.getState().memory)).toHaveLength(1);
    expect(getUninstalledPresets(store.getState().routines)).toHaveLength(ROUTINE_PRESETS.length);

    const presetInput = buildRoutineInputFromPreset("morning-brief", "UTC", NOW_MS);
    const added = await store.createAndSyncRoutine(presetInput);
    expect(added.ok).toBe(true);
    expect(getUninstalledPresets(store.getState().routines)).toHaveLength(ROUTINE_PRESETS.length - 1);

    const toggled = await store.toggleAndSyncRoutine("autopilot-morning-brief", false);
    expect(toggled.ok).toBe(true);
    expect(sortRoutinesForDisplay(store.getState().routines)[0]?.enabled).toBe(false);

    const ran = await store.runDesktopRoutineNow("autopilot-morning-brief");
    expect(ran.ok).toBe(true);
    expect(sortRoutinesForDisplay(store.getState().routines)[0]?.lastRunStatus).toBe("succeeded");

    const deleted = await store.deleteAndSyncMemory("mem-1");
    expect(deleted.ok).toBe(true);
    expect(sortMemoriesForDisplay(store.getState().memory)).toHaveLength(0);
  });

  it("syncs, pins/unpins, and deletes personas through AssistantSyncStore", async () => {
    const storage = makeMemoryStorage();
    let now = NOW_MS;

    const initialPersonas: AgentPersonaRecord[] = [
      makePersona({
        id: "persona-reviewer",
        name: "Code Reviewer",
        instructions: "Flag security regressions first.",
        pinned: false,
        updatedAt: NOW_MS - 10_000,
      }),
      makePersona({
        id: "persona-chief",
        name: "Chief of Staff",
        instructions: "Keep morning briefs under 6 bullets.",
        pinned: true,
        updatedAt: NOW_MS - 5_000,
      }),
    ];

    const putPersonas = vi.fn(async (personas: readonly AgentPersonaRecord[]) => ({
      applied: personas.length,
      personas: [...personas],
      cursor: now,
    }));

    const mockClient: AssistantSyncClient = {
      baseUrl: "https://mac.local:8443",
      getCapabilities: vi.fn(async () => ({
        routines: false,
        memory: false,
        personas: true,
        desktopVersion: "1.0.0",
      })),
      listRoutines: vi.fn(async () => []),
      getRoutine: vi.fn(async (id: string) => makeRoutine({ id, title: "Routine" })),
      createRoutine: vi.fn(async (input) => ({
        ...input,
        id: input.id ?? "r-1",
        updatedAt: input.updatedAt ?? now,
      })),
      updateRoutine: vi.fn(async (id: string) => makeRoutine({ id, title: "Routine" })),
      deleteRoutine: vi.fn(async (id: string) => ({ deleted: true, id })),
      runRoutineNow: vi.fn(async () => ({
        id: "run-1",
        routineId: "r-1",
        status: "succeeded" as const,
        startedAt: now,
        finishedAt: now,
      })),
      listRoutineRuns: vi.fn(async () => []),
      listMemory: vi.fn(async () => ({ items: [], cursor: 0 })),
      putMemory: vi.fn(async () => ({ applied: 0, items: [], cursor: 0 })),
      listPersonas: vi.fn(async () => ({
        personas: initialPersonas,
        cursor: NOW_MS,
      })),
      putPersonas,
    };

    const store = new AssistantSyncStore({
      client: mockClient,
      storage,
      now: () => now,
    });

    const synced = await store.sync();
    expect(synced.ok).toBe(true);
    expect(sortSyncedPersonas(store.getState().personas).map((p) => p.id)).toEqual([
      "persona-chief",
      "persona-reviewer",
    ]);

    // Pin Code Reviewer -> becomes newest pinned persona (moves to top)
    now += 1_000;
    const reviewer = sortSyncedPersonas(store.getState().personas).find(
      (p) => p.id === "persona-reviewer",
    )!;
    const { updatedAt: _u1, deletedAt: _d1, ...reviewerRest } = reviewer;
    const pinned = await store.upsertAndSyncPersona({ ...reviewerRest, pinned: true });
    expect(pinned.ok).toBe(true);
    expect(pinned.item?.pinned).toBe(true);
    expect(sortSyncedPersonas(store.getState().personas).map((p) => p.id)).toEqual([
      "persona-reviewer",
      "persona-chief",
    ]);

    // Unpin Code Reviewer -> moves below pinned Chief of Staff
    now += 1_000;
    const { updatedAt: _u2, deletedAt: _d2, ...reviewerUnpinRest } = pinned.item!;
    const unpinned = await store.upsertAndSyncPersona({ ...reviewerUnpinRest, pinned: false });
    expect(unpinned.ok).toBe(true);
    expect(unpinned.item?.pinned).toBe(false);
    expect(sortSyncedPersonas(store.getState().personas).map((p) => p.id)).toEqual([
      "persona-chief",
      "persona-reviewer",
    ]);

    // Delete Chief of Staff -> tombstoned and hidden from active list
    now += 1_000;
    const deleted = await store.deleteAndSyncPersona("persona-chief");
    expect(deleted.ok).toBe(true);
    expect(deleted.item?.deletedAt).toBeDefined();
    expect(sortSyncedPersonas(store.getState().personas).map((p) => p.id)).toEqual([
      "persona-reviewer",
    ]);
    expect(putPersonas).toHaveBeenCalledTimes(3);
  });
});
