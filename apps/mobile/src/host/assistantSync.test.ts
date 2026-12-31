import {
  createMemoryPlatformBridge,
  registerPlatformBridge,
  type AgentPersonaRecord,
  type MemoryRecord,
  type PairedHostRecord,
  type RoutineRecord,
  type RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ASSISTANT_SYNC_STORAGE_KEY,
  AssistantSyncStore,
  clearAssistantSyncState,
  createAndSyncRoutine,
  deleteAndSyncMemory,
  deleteAndSyncPersona,
  getActiveMemory,
  getActivePersonas,
  getActiveRoutines,
  loadAssistantSyncState,
  runDesktopRoutineNow,
  saveAssistantSyncState,
  syncAssistantState,
  toggleAndSyncRoutine,
  upsertAndSyncMemory,
  upsertAndSyncPersona,
  type AssistantSyncStorageAdapter,
} from "./assistantSync.ts";
import { savePairedHost } from "./hostClient.ts";

interface RecordedRequest {
  readonly method: string;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly auth: string | null;
  readonly body: unknown;
}

function makeMemoryStorage(): {
  readonly map: Map<string, string>;
  readonly adapter: AssistantSyncStorageAdapter;
} {
  const map = new Map<string, string>();
  return {
    map,
    adapter: {
      getItem: (key) => map.get(key),
      setItem: (key, value) => {
        map.set(key, value);
      },
      deleteItem: (key) => {
        map.delete(key);
      },
    },
  };
}

const PAIRED_HOST: PairedHostRecord = {
  serverId: "desktop-mac-1",
  hostName: "Chris MacBook Pro",
  version: "1.0.0",
  activeUrl: "http://127.0.0.1:49377",
  activeKind: "loopback",
  sessionToken: "oa_local_1234567890abcdef",
  deviceId: "iphone-16-pro",
  expiresAt: "2027-01-01T00:00:00.000Z",
  candidateUrls: [{ kind: "loopback", url: "http://127.0.0.1:49377" }],
};

const ROUTINE_MORNING: RoutineRecord = {
  id: "routine-morning",
  title: "Morning Repo Brief",
  personaId: "persona-chief",
  target: { kind: "paired-desktop", harness: "psionic-code", cwd: "/Users/dev/app" },
  cronExpression: "0 8 * * 1-5",
  timezone: "America/Los_Angeles",
  prompt: "Summarize git status and PRs.",
  gateCommand: "git status --porcelain",
  enabled: true,
  approvalPolicy: "auto",
  updatedAt: 1_700_000_100_000,
};

const MEM_ONE: MemoryRecord = {
  id: "mem-1",
  text: "Keep morning briefs under 6 bullets.",
  category: "preference",
  scope: "global",
  updatedAt: 1_700_000_200_000,
};

const MEM_TWO: MemoryRecord = {
  id: "mem-2",
  text: "Active repo is /Users/dev/app.",
  category: "project",
  scope: "project:/Users/dev/app",
  updatedAt: 1_700_000_250_000,
};

const PERSONA_CHIEF: AgentPersonaRecord = {
  id: "persona-chief",
  name: "Autopilot",
  role: "Chief of Staff",
  instructions: "Be concise and proactive.",
  icon: "sparkles",
  accentColor: "#22D3EE",
  defaultTarget: { kind: "paired-desktop", harness: "psionic-code" },
  allowedConnectors: ["github", "calendar"],
  skillIds: ["morning-briefing"],
  pinned: true,
  updatedAt: 1_700_000_300_000,
};

describe("assistantSync (Mobile offline-first sync host)", () => {
  beforeEach(() => {
    registerPlatformBridge(createMemoryPlatformBridge("AssistantSync Test"));
  });

  describe("initial & incremental delta sync with LWW merge and tombstones", () => {
    it("performs initial sync, advances cursors monotonically, and merges incremental deltas + tombstones", async () => {
      const { adapter } = makeMemoryStorage();
      const requests: RecordedRequest[] = [];
      let syncPass = 0;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        const method = init?.method ?? "GET";
        const headers = new Headers(init?.headers);
        const body =
          typeof init?.body === "string" && init.body.length > 0 ? JSON.parse(init.body) : undefined;
        requests.push({
          method,
          pathname: url.pathname,
          searchParams: url.searchParams,
          auth: headers.get("Authorization"),
          body,
        });

        if (method === "GET" && url.pathname === "/api/capabilities") {
          return new Response(
            JSON.stringify({
              ok: true,
              routines: true,
              memory: true,
              personas: true,
              hostName: "Chris MacBook Pro",
            }),
            { status: 200 },
          );
        }

        if (method === "GET" && url.pathname === "/api/routines") {
          return new Response(JSON.stringify({ ok: true, routines: [ROUTINE_MORNING] }), {
            status: 200,
          });
        }

        if (method === "GET" && url.pathname === "/api/memory") {
          if (syncPass === 0) {
            return new Response(
              JSON.stringify({
                ok: true,
                items: [MEM_ONE, MEM_TWO],
                cursor: 1_700_000_250_000,
              }),
              { status: 200 },
            );
          }
          if (syncPass === 1) {
            // Incremental delta: update MEM_ONE, tombstone MEM_TWO
            return new Response(
              JSON.stringify({
                ok: true,
                items: [
                  {
                    ...MEM_ONE,
                    text: "Keep morning briefs under 5 bullets.",
                    updatedAt: 1_700_000_400_000,
                  },
                  {
                    ...MEM_TWO,
                    updatedAt: 1_700_000_450_000,
                    deletedAt: 1_700_000_450_000,
                  },
                ],
                cursor: 1_700_000_450_000,
              }),
              { status: 200 },
            );
          }
          // Empty delta returns cursor 0 — client cursor must remain monotonic!
          return new Response(JSON.stringify({ ok: true, items: [], cursor: 0 }), { status: 200 });
        }

        if (method === "GET" && url.pathname === "/api/personas") {
          if (syncPass === 0) {
            return new Response(
              JSON.stringify({
                ok: true,
                personas: [PERSONA_CHIEF],
                cursor: 1_700_000_300_000,
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ ok: true, personas: [], cursor: 0 }), {
            status: 200,
          });
        }

        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      });

      // Pass 0: initial sync
      const first = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_000_350_000,
      });

      expect(first.ok).toBe(true);
      expect(first.synced).toEqual({ routines: true, memory: true, personas: true });
      expect(first.state.routines).toHaveLength(1);
      expect(getActiveMemory(first.state)).toHaveLength(2);
      expect(getActivePersonas(first.state)).toHaveLength(1);
      expect(first.state.memoryCursor).toBe(1_700_000_250_000);
      expect(first.state.personasCursor).toBe(1_700_000_300_000);
      expect(first.state.lastSyncedAt).toBe(1_700_000_350_000);

      // Verify initial delta query parameters
      const firstMemReq = requests.find((r) => r.pathname === "/api/memory")!;
      expect(firstMemReq.searchParams.get("since")).toBe("0");
      expect(firstMemReq.searchParams.get("includeDeleted")).toBe("1");
      expect(firstMemReq.auth).toBe(`Bearer ${PAIRED_HOST.sessionToken}`);

      // Pass 1: incremental delta sync with update + tombstone
      syncPass = 1;
      requests.length = 0;

      const second = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_000_500_000,
      });

      expect(second.ok).toBe(true);
      const secondMemReq = requests.find((r) => r.pathname === "/api/memory")!;
      expect(secondMemReq.searchParams.get("since")).toBe("1700000250000");
      expect(secondMemReq.searchParams.get("includeDeleted")).toBe("1");

      const secondPersonaReq = requests.find((r) => r.pathname === "/api/personas")!;
      expect(secondPersonaReq.searchParams.get("since")).toBe("1700000300000");
      expect(secondPersonaReq.searchParams.get("includeDeleted")).toBe("1");

      // Active memory has updated MEM_ONE and excludes tombstoned MEM_TWO
      const activeMem = getActiveMemory(second.state);
      expect(activeMem).toHaveLength(1);
      expect(activeMem[0]?.id).toBe("mem-1");
      expect(activeMem[0]?.text).toBe("Keep morning briefs under 5 bullets.");
      // Tombstone is still retained in raw cache for LWW convergence
      expect(second.state.memory.find((m) => m.id === "mem-2")?.deletedAt).toBe(1_700_000_450_000);
      expect(second.state.memoryCursor).toBe(1_700_000_450_000);
      // Personas cursor stays monotonic even when server returns empty delta with cursor: 0
      expect(second.state.personasCursor).toBe(1_700_000_300_000);

      // Pass 2: empty delta does not regress cursors
      syncPass = 2;
      const third = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_000_600_000,
      });
      expect(third.ok).toBe(true);
      expect(third.state.memoryCursor).toBe(1_700_000_450_000);
      expect(third.state.personasCursor).toBe(1_700_000_300_000);

      // Persisted state reloads identically from storage
      const reloaded = loadAssistantSyncState(adapter);
      expect(reloaded).toEqual(third.state);
    });
  });

  describe("capability gating", () => {
    it("skips unsupported endpoints cleanly on older hosts", async () => {
      const { adapter } = makeMemoryStorage();
      const calledPaths: string[] = [];

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        calledPaths.push(url.pathname);

        if (url.pathname === "/api/capabilities") {
          return new Response(
            JSON.stringify({
              ok: true,
              routines: true,
              memory: false,
              personas: false,
            }),
            { status: 200 },
          );
        }
        if (url.pathname === "/api/routines") {
          return new Response(JSON.stringify({ ok: true, routines: [ROUTINE_MORNING] }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ error: "Should not be called" }), { status: 500 });
      });

      const res = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_000_700_000,
      });

      expect(res.ok).toBe(true);
      expect(res.synced).toEqual({ routines: true, memory: false, personas: false });
      expect(calledPaths).toEqual(["/api/capabilities", "/api/routines"]);
      expect(res.state.routines).toHaveLength(1);
    });

    it("succeeds cleanly without calling any sync endpoints when all capabilities are false", async () => {
      const { adapter } = makeMemoryStorage();
      saveAssistantSyncState(
        {
          routines: [ROUTINE_MORNING],
          memory: [MEM_ONE],
          personas: [PERSONA_CHIEF],
          memoryCursor: 100,
          personasCursor: 200,
          lastSyncedAt: 300,
        },
        adapter,
      );

      const calledPaths: string[] = [];
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        calledPaths.push(url.pathname);
        return new Response(
          JSON.stringify({ ok: true, routines: false, memory: false, personas: false }),
          { status: 200 },
        );
      });

      const res = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
      });

      expect(res.ok).toBe(true);
      expect(res.synced).toEqual({ routines: false, memory: false, personas: false });
      expect(calledPaths).toEqual(["/api/capabilities"]);
      // Preserves existing cached records untouched
      expect(res.state.memory).toEqual([MEM_ONE]);
      expect(res.state.personas).toEqual([PERSONA_CHIEF]);
    });
  });

  describe("corrupt local cache recovery", () => {
    it("recovers to empty state without throwing on corrupt JSON, wrong types, or throwing storage", () => {
      const { map, adapter } = makeMemoryStorage();

      map.set(ASSISTANT_SYNC_STORAGE_KEY, "{not-valid-json");
      expect(loadAssistantSyncState(adapter)).toEqual({
        routines: [],
        memory: [],
        personas: [],
        memoryCursor: 0,
        personasCursor: 0,
        lastSyncedAt: null,
      });

      map.set(ASSISTANT_SYNC_STORAGE_KEY, JSON.stringify(["unexpected", "array"]));
      expect(loadAssistantSyncState(adapter).memory).toEqual([]);

      // Partially corrupt arrays drop invalid records while keeping valid ones
      map.set(
        ASSISTANT_SYNC_STORAGE_KEY,
        JSON.stringify({
          routines: [{ broken: true }, ROUTINE_MORNING],
          memory: [null, { id: "" }, MEM_ONE],
          personas: ["bad", PERSONA_CHIEF],
          memoryCursor: -50,
          personasCursor: "nan",
          lastSyncedAt: "invalid",
        }),
      );
      const recovered = loadAssistantSyncState(adapter);
      expect(recovered.routines).toHaveLength(1);
      expect(recovered.memory).toHaveLength(1);
      expect(recovered.personas).toHaveLength(1);
      expect(recovered.memoryCursor).toBe(0);
      expect(recovered.personasCursor).toBe(0);
      expect(recovered.lastSyncedAt).toBeNull();

      // Throwing storage adapter never crashes
      const throwingStorage: AssistantSyncStorageAdapter = {
        getItem: () => {
          throw new Error("Keychain locked");
        },
        setItem: () => {
          throw new Error("Keychain read-only");
        },
      };
      expect(() => loadAssistantSyncState(throwingStorage)).not.toThrow();
      expect(() => saveAssistantSyncState(recovered, throwingStorage)).not.toThrow();
      expect(() => clearAssistantSyncState(throwingStorage)).not.toThrow();
    });
  });

  describe("offline & 401 graceful failure", () => {
    it("preserves local cached data on network offline error without throwing", async () => {
      const { adapter } = makeMemoryStorage();
      const seeded = {
        routines: [ROUTINE_MORNING],
        memory: [MEM_ONE],
        personas: [PERSONA_CHIEF],
        memoryCursor: MEM_ONE.updatedAt,
        personasCursor: PERSONA_CHIEF.updatedAt,
        lastSyncedAt: 1_700_000_300_000,
      };
      saveAssistantSyncState(seeded, adapter);

      const offlineFetch = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      });

      const res = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl: offlineFetch,
      });

      expect(res.ok).toBe(false);
      expect(res.error?.offline).toBe(true);
      expect(res.error?.code).toBe("NETWORK_ERROR");
      expect(res.state).toEqual(seeded);
      expect(loadAssistantSyncState(adapter)).toEqual(seeded);
    });

    it("preserves local cached data and reports unauthorized on 401", async () => {
      const { adapter } = makeMemoryStorage();
      const seeded = {
        routines: [ROUTINE_MORNING],
        memory: [MEM_ONE],
        personas: [PERSONA_CHIEF],
        memoryCursor: MEM_ONE.updatedAt,
        personasCursor: PERSONA_CHIEF.updatedAt,
        lastSyncedAt: 1_700_000_300_000,
      };
      saveAssistantSyncState(seeded, adapter);

      const unauthorizedFetch = vi.fn(
        async () => new Response(JSON.stringify({ error: "Token expired" }), { status: 401 }),
      );

      const res = await syncAssistantState({
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl: unauthorizedFetch,
      });

      expect(res.ok).toBe(false);
      expect(res.error?.unauthorized).toBe(true);
      expect(res.error?.status).toBe(401);
      expect(res.error?.code).toBe("UNAUTHORIZED");
      expect(res.state).toEqual(seeded);
      expect(loadAssistantSyncState(adapter)).toEqual(seeded);
    });

    it("reports NOT_PAIRED cleanly when no paired host is configured", async () => {
      const { adapter } = makeMemoryStorage();
      const res = await syncAssistantState({
        host: null,
        storage: adapter,
      });

      expect(res.ok).toBe(false);
      expect(res.error?.code).toBe("NOT_PAIRED");
      expect(res.error?.offline).toBe(true);
      expect(res.state.memory).toEqual([]);
    });
  });

  describe("memory, persona, and routine mutations", () => {
    it("upserts and deletes memory items optimistically and pushes to Desktop", async () => {
      const { adapter } = makeMemoryStorage();
      const pushedPayloads: unknown[] = [];

      const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { items: MemoryRecord[] };
        pushedPayloads.push(body);
        const maxCursor = Math.max(0, ...body.items.map((i) => i.updatedAt));
        return new Response(
          JSON.stringify({
            ok: true,
            items: body.items,
            applied: body.items.length,
            cursor: maxCursor,
          }),
          { status: 200 },
        );
      });

      const created = await upsertAndSyncMemory(
        {
          id: "mem-pref",
          text: "Prefer TypeScript strict mode.",
          category: "preference",
          scope: "global",
        },
        {
          host: PAIRED_HOST,
          storage: adapter,
          fetchImpl,
          now: () => 1_700_001_000_000,
        },
      );

      expect(created.ok).toBe(true);
      expect(created.synced).toBe(true);
      expect(getActiveMemory(created.state)).toHaveLength(1);
      expect(created.state.memoryCursor).toBe(1_700_001_000_000);

      const deleted = await deleteAndSyncMemory("mem-pref", {
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_001_000_000, // same ms — tombstone timestamp still bumps strictly +1
      });

      expect(deleted.ok).toBe(true);
      expect(deleted.synced).toBe(true);
      expect(getActiveMemory(deleted.state)).toHaveLength(0);
      expect(deleted.item?.deletedAt).toBe(1_700_001_000_001);
      expect(deleted.state.memoryCursor).toBe(1_700_001_000_001);
      expect(pushedPayloads).toHaveLength(2);
    });

    it("preserves optimistic local memory edit when Desktop is offline", async () => {
      const { adapter } = makeMemoryStorage();
      const offlineFetch = vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      });

      const res = await upsertAndSyncMemory(
        {
          id: "mem-offline",
          text: "Saved while on airplane mode.",
          category: "fact",
          scope: "global",
        },
        {
          host: PAIRED_HOST,
          storage: adapter,
          fetchImpl: offlineFetch,
          now: () => 1_700_002_000_000,
        },
      );

      expect(res.ok).toBe(false);
      expect(res.synced).toBe(false);
      expect(res.error?.offline).toBe(true);
      // Local cache STILL retains the optimistic edit
      const persisted = loadAssistantSyncState(adapter);
      expect(getActiveMemory(persisted)).toHaveLength(1);
      expect(getActiveMemory(persisted)[0]?.text).toBe("Saved while on airplane mode.");
    });

    it("upserts and deletes personas optimistically and pushes to Desktop", async () => {
      const { adapter } = makeMemoryStorage();

      const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          personas: AgentPersonaRecord[];
        };
        const maxCursor = Math.max(0, ...body.personas.map((p) => p.updatedAt));
        return new Response(
          JSON.stringify({
            ok: true,
            personas: body.personas,
            applied: body.personas.length,
            cursor: maxCursor,
          }),
          { status: 200 },
        );
      });

      const upserted = await upsertAndSyncPersona(
        {
          id: "persona-reviewer",
          name: "Code Reviewer",
          role: "Diff Auditor",
          instructions: "Check race conditions and tests.",
          icon: "chevron.left.forwardslash.chevron.right",
          accentColor: "#22C55E",
          allowedConnectors: ["github"],
          skillIds: ["code-review"],
          pinned: false,
        },
        {
          host: PAIRED_HOST,
          storage: adapter,
          fetchImpl,
          now: () => 1_700_003_000_000,
        },
      );

      expect(upserted.ok).toBe(true);
      expect(upserted.synced).toBe(true);
      expect(getActivePersonas(upserted.state)).toHaveLength(1);
      expect(upserted.state.personasCursor).toBe(1_700_003_000_000);

      const deleted = await deleteAndSyncPersona("persona-reviewer", {
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_003_005_000,
      });

      expect(deleted.ok).toBe(true);
      expect(deleted.synced).toBe(true);
      expect(getActivePersonas(deleted.state)).toHaveLength(0);
      expect(deleted.state.personasCursor).toBe(1_700_003_005_000);
    });

    it("creates, toggles, and runs desktop routines and updates local cache", async () => {
      const { adapter } = makeMemoryStorage();
      let storedRoutine: RoutineRecord | null = null;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string" && init.body.length > 0 ? JSON.parse(init.body) : undefined;

        if (method === "POST" && url.pathname === "/api/routines") {
          storedRoutine = body as RoutineRecord;
          return new Response(JSON.stringify({ ok: true, routine: storedRoutine }), {
            status: 200,
          });
        }
        if (method === "PATCH" && url.pathname === "/api/routines/routine-ci") {
          storedRoutine = {
            ...storedRoutine!,
            ...(body as Partial<RoutineRecord>),
          };
          return new Response(JSON.stringify({ ok: true, routine: storedRoutine }), {
            status: 200,
          });
        }
        if (method === "POST" && url.pathname === "/api/routines/routine-ci/run") {
          const run: RoutineRunRecord = {
            id: "run-42",
            routineId: "routine-ci",
            startedAt: 1_700_004_100_000,
            finishedAt: 1_700_004_105_000,
            status: "succeeded",
            summary: "CI green across all packages.",
          };
          return new Response(JSON.stringify({ ok: true, run }), { status: 200 });
        }

        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      });

      const created = await createAndSyncRoutine(
        {
          id: "routine-ci",
          title: "CI Watch",
          target: { kind: "paired-desktop", harness: "psionic-code", cwd: "/Users/dev/app" },
          cronExpression: "*/30 * * * *",
          timezone: "UTC",
          prompt: "Check CI status.",
          enabled: true,
          approvalPolicy: "auto",
        },
        {
          host: PAIRED_HOST,
          storage: adapter,
          fetchImpl,
          now: () => 1_700_004_000_000,
        },
      );

      expect(created.ok).toBe(true);
      expect(created.synced).toBe(true);
      expect(getActiveRoutines(created.state)).toHaveLength(1);
      expect(getActiveRoutines(created.state)[0]?.enabled).toBe(true);

      const toggled = await toggleAndSyncRoutine("routine-ci", undefined, {
        host: PAIRED_HOST,
        storage: adapter,
        fetchImpl,
        now: () => 1_700_004_050_000,
      });

      expect(toggled.ok).toBe(true);
      expect(toggled.synced).toBe(true);
      expect(toggled.item?.enabled).toBe(false);
      expect(loadAssistantSyncState(adapter).routines[0]?.enabled).toBe(false);

      const ran = await runDesktopRoutineNow(
        "routine-ci",
        { bypassGate: true },
        {
          host: PAIRED_HOST,
          storage: adapter,
          fetchImpl,
          now: () => 1_700_004_110_000,
        },
      );

      expect(ran.ok).toBe(true);
      expect(ran.run?.id).toBe("run-42");
      expect(ran.run?.status).toBe("succeeded");
      expect(ran.state.routines[0]?.lastRunStatus).toBe("succeeded");
      expect(ran.state.routines[0]?.lastRunAt).toBe(1_700_004_105_000);

      const mapleRoutine = await createAndSyncRoutine(
        {
          id: "routine-maple",
          title: "Maple Sub Check",
          target: { kind: "paired-desktop", harness: "maple", cwd: "/Users/dev/app" },
          cronExpression: "0 9 * * *",
          timezone: "UTC",
          prompt: "Summarize overnight commits.",
          enabled: true,
          approvalPolicy: "auto",
        },
        {
          host: PAIRED_HOST,
          storage: adapter,
          fetchImpl,
          now: () => 1_700_004_160_000,
        },
      );
      expect(mapleRoutine.ok).toBe(true);
      expect(
        loadAssistantSyncState(adapter).routines.find((r) => r.id === "routine-maple")?.target,
      ).toEqual({ kind: "paired-desktop", harness: "maple", cwd: "/Users/dev/app" });
    });
  });

  describe("AssistantSyncStore wrapper & paired host resolution", () => {
    it("reads the active paired host from hostClient storage and notifies subscribers", async () => {
      savePairedHost(PAIRED_HOST);
      const { adapter } = makeMemoryStorage();

      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        if (url.pathname === "/api/capabilities") {
          return new Response(
            JSON.stringify({ ok: true, routines: true, memory: true, personas: true }),
            { status: 200 },
          );
        }
        if (url.pathname === "/api/routines") {
          return new Response(JSON.stringify({ ok: true, routines: [ROUTINE_MORNING] }), {
            status: 200,
          });
        }
        if (url.pathname === "/api/memory") {
          return new Response(
            JSON.stringify({ ok: true, items: [MEM_ONE], cursor: MEM_ONE.updatedAt }),
            { status: 200 },
          );
        }
        if (url.pathname === "/api/personas") {
          return new Response(
            JSON.stringify({ ok: true, personas: [PERSONA_CHIEF], cursor: PERSONA_CHIEF.updatedAt }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      });

      const store = new AssistantSyncStore({
        storage: adapter,
        fetchImpl,
        now: () => 1_700_005_000_000,
      });

      const seenStates: number[] = [];
      const unsubscribe = store.subscribe((s) => {
        seenStates.push(s.memory.length);
      });

      const res = await store.sync();
      expect(res.ok).toBe(true);
      expect(store.getState().memory).toHaveLength(1);
      expect(store.getState().personas).toHaveLength(1);
      expect(store.getState().routines).toHaveLength(1);
      expect(seenStates).toEqual([1]);

      unsubscribe();
      await store.sync();
      expect(seenStates).toEqual([1]);
    });
  });
});
