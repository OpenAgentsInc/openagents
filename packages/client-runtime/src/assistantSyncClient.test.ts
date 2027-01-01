import type {
  AgentPersonaRecord,
  MemoryRecord,
  RoutineRecord,
  RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  AssistantSyncError,
  createAssistantSyncClient,
  mergeLwwRecords,
  normalizeAssistantSyncBaseUrl,
} from "./assistantSyncClient.ts";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly auth: string | null;
  readonly contentType: string | null;
  readonly body: unknown;
}

const SAMPLE_ROUTINE: RoutineRecord = {
  id: "routine-morning",
  title: "Morning Repo Brief",
  personaId: "persona-chief",
  target: { kind: "paired-desktop", harness: "psionic-code", cwd: "/Users/dev/app" },
  cronExpression: "0 8 * * 1-5",
  timezone: "America/Los_Angeles",
  prompt: "Summarize git status and failing tests.",
  gateCommand: "git status --porcelain",
  enabled: true,
  approvalPolicy: "auto",
  updatedAt: 1_700_000_100_000,
};

const SAMPLE_RUN: RoutineRunRecord = {
  id: "run-1",
  routineId: "routine-morning",
  startedAt: 1_700_000_200_000,
  finishedAt: 1_700_000_205_000,
  status: "succeeded",
  summary: "All checks green.",
};

const SAMPLE_MEMORY: MemoryRecord = {
  id: "mem-1",
  text: "Prefers concise morning briefs under 6 bullets.",
  category: "preference",
  scope: "global",
  updatedAt: 1_700_000_300_000,
};

const SAMPLE_PERSONA: AgentPersonaRecord = {
  id: "persona-chief",
  name: "Autopilot",
  role: "Chief of Staff",
  instructions: "Keep briefs crisp and actionable.",
  icon: "sparkles",
  accentColor: "#22D3EE",
  defaultTarget: { kind: "paired-desktop", harness: "psionic-code" },
  allowedConnectors: ["github", "calendar"],
  skillIds: ["morning-briefing"],
  pinned: true,
  updatedAt: 1_700_000_400_000,
};

describe("assistantSyncClient", () => {
  it("normalizes baseUrl and rejects invalid config", () => {
    expect(normalizeAssistantSyncBaseUrl("  http://127.0.0.1:49377///  ")).toBe(
      "http://127.0.0.1:49377",
    );
    expect(() => normalizeAssistantSyncBaseUrl("")).toThrow(AssistantSyncError);
    expect(() => normalizeAssistantSyncBaseUrl("ftp://example.com")).toThrow(AssistantSyncError);

    expect(() =>
      createAssistantSyncClient({
        baseUrl: "http://127.0.0.1:49377",
        token: "   ",
      }),
    ).toThrow(AssistantSyncError);
  });

  it("exercises all routines, memory, personas, and capabilities endpoints with Bearer auth", async () => {
    const requests: RecordedRequest[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body =
        typeof init?.body === "string" && init.body.length > 0 ? JSON.parse(init.body) : undefined;

      requests.push({
        url,
        method,
        auth: headers.get("Authorization"),
        contentType: headers.get("Content-Type"),
        body,
      });

      const parsed = new URL(url);
      const p = parsed.pathname;

      if (method === "GET" && p === "/api/routines") {
        return new Response(JSON.stringify({ ok: true, routines: [SAMPLE_ROUTINE] }), {
          status: 200,
        });
      }
      if (method === "POST" && p === "/api/routines") {
        return new Response(JSON.stringify({ ok: true, routine: SAMPLE_ROUTINE }), { status: 200 });
      }
      if (method === "GET" && p === "/api/routines/routine%2Fspecial") {
        return new Response(
          JSON.stringify({ ok: true, routine: { ...SAMPLE_ROUTINE, id: "routine/special" } }),
          { status: 200 },
        );
      }
      if (method === "PATCH" && p === "/api/routines/routine-morning") {
        return new Response(
          JSON.stringify({ ok: true, routine: { ...SAMPLE_ROUTINE, enabled: false } }),
          { status: 200 },
        );
      }
      if (method === "DELETE" && p === "/api/routines/routine-morning") {
        return new Response(
          JSON.stringify({ ok: true, deleted: true, id: "routine-morning" }),
          { status: 200 },
        );
      }
      if (method === "POST" && p === "/api/routines/routine-morning/run") {
        return new Response(JSON.stringify({ ok: true, run: SAMPLE_RUN }), { status: 200 });
      }
      if (method === "GET" && p === "/api/routines/routine-morning/runs") {
        return new Response(JSON.stringify({ ok: true, runs: [SAMPLE_RUN] }), { status: 200 });
      }
      if (method === "GET" && p === "/api/memory") {
        return new Response(
          JSON.stringify({ ok: true, items: [SAMPLE_MEMORY], cursor: SAMPLE_MEMORY.updatedAt }),
          { status: 200 },
        );
      }
      if (method === "PUT" && p === "/api/memory") {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [SAMPLE_MEMORY],
            applied: 1,
            cursor: SAMPLE_MEMORY.updatedAt,
          }),
          { status: 200 },
        );
      }
      if (method === "GET" && p === "/api/personas") {
        return new Response(
          JSON.stringify({
            ok: true,
            personas: [SAMPLE_PERSONA],
            cursor: SAMPLE_PERSONA.updatedAt,
          }),
          { status: 200 },
        );
      }
      if (method === "PUT" && p === "/api/personas") {
        return new Response(
          JSON.stringify({
            ok: true,
            personas: [SAMPLE_PERSONA],
            applied: 1,
            cursor: SAMPLE_PERSONA.updatedAt,
          }),
          { status: 200 },
        );
      }
      if (method === "GET" && p === "/api/capabilities") {
        return new Response(
          JSON.stringify({
            ok: true,
            hostKind: "openagents-desktop",
            hostName: "MacBook-Pro",
            version: "1.2.0",
            routines: true,
            memory: true,
            personas: true,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false, error: "Not found" }), { status: 404 });
    });

    const client = createAssistantSyncClient({
      baseUrl: "http://127.0.0.1:49377/",
      token: "oa_pair_abcdef1234567890",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(client.baseUrl).toBe("http://127.0.0.1:49377");

    // Routines API
    const routines = await client.listRoutines();
    expect(routines).toEqual([SAMPLE_ROUTINE]);

    const created = await client.createRoutine({
      title: SAMPLE_ROUTINE.title,
      target: SAMPLE_ROUTINE.target,
      cronExpression: SAMPLE_ROUTINE.cronExpression,
      timezone: SAMPLE_ROUTINE.timezone,
      prompt: SAMPLE_ROUTINE.prompt,
      enabled: true,
      approvalPolicy: "auto",
    });
    expect(created.id).toBe("routine-morning");

    const fetched = await client.getRoutine("routine/special");
    expect(fetched.id).toBe("routine/special");

    const updated = await client.updateRoutine("routine-morning", { enabled: false });
    expect(updated.enabled).toBe(false);

    const deleted = await client.deleteRoutine("routine-morning");
    expect(deleted).toEqual({ deleted: true, id: "routine-morning" });

    const run = await client.runRoutineNow("routine-morning", { bypassGate: true });
    expect(run).toEqual(SAMPLE_RUN);

    const runs = await client.listRoutineRuns("routine-morning", 25);
    expect(runs).toEqual([SAMPLE_RUN]);

    // Memory API with ?since= & ?includeDeleted=1
    const memList = await client.listMemory({ since: 1_700_000_000_000, includeDeleted: true });
    expect(memList).toEqual({ items: [SAMPLE_MEMORY], cursor: SAMPLE_MEMORY.updatedAt });

    const memPut = await client.putMemory([SAMPLE_MEMORY]);
    expect(memPut).toEqual({
      items: [SAMPLE_MEMORY],
      applied: 1,
      cursor: SAMPLE_MEMORY.updatedAt,
    });

    // Personas API with ISO ?since= & ?includeDeleted=1
    const personaList = await client.listPersonas({
      since: "2026-12-30T10:00:00.000Z",
      includeDeleted: true,
    });
    expect(personaList).toEqual({
      personas: [SAMPLE_PERSONA],
      cursor: SAMPLE_PERSONA.updatedAt,
    });

    const personaPut = await client.putPersonas([SAMPLE_PERSONA]);
    expect(personaPut).toEqual({
      personas: [SAMPLE_PERSONA],
      applied: 1,
      cursor: SAMPLE_PERSONA.updatedAt,
    });

    // Capabilities probe
    const caps = await client.getCapabilities();
    expect(caps).toEqual({
      routines: true,
      memory: true,
      personas: true,
      hostKind: "openagents-desktop",
      hostName: "MacBook-Pro",
      version: "1.2.0",
    });

    // Verify strict Bearer header on every single request
    expect(requests.length).toBe(12);
    for (const req of requests) {
      expect(req.auth).toBe("Bearer oa_pair_abcdef1234567890");
    }

    // Verify exact URL query encodings & payloads
    expect(requests[5]?.body).toEqual({ bypassGate: true });
    expect(requests[6]?.url).toBe(
      "http://127.0.0.1:49377/api/routines/routine-morning/runs?limit=25",
    );
    expect(requests[7]?.url).toBe(
      "http://127.0.0.1:49377/api/memory?since=1700000000000&includeDeleted=1",
    );
    expect(requests[8]?.body).toEqual({ items: [SAMPLE_MEMORY] });
    expect(requests[9]?.url).toBe(
      "http://127.0.0.1:49377/api/personas?since=2026-12-30T10%3A00%3A00.000Z&includeDeleted=1",
    );
    expect(requests[10]?.body).toEqual({ personas: [SAMPLE_PERSONA] });
  });

  it("throws structured, secret-redacted AssistantSyncError on HTTP 401, 400, and 500", async () => {
    const makeClient = (status: number, body: unknown) =>
      createAssistantSyncClient({
        baseUrl: "https://desktop.tailnet.ts.net:49377",
        token: "oa_pair_1111222233334444",
        fetchImpl: (async () =>
          new Response(JSON.stringify(body), { status })) as unknown as typeof fetch,
      });

    // HTTP 401
    await expect(makeClient(401, { ok: false, error: "Unauthorized" }).listRoutines()).rejects.toMatchObject({
      name: "AssistantSyncError",
      status: 401,
      code: "UNAUTHORIZED",
      message: "Unauthorized",
    });

    // HTTP 400
    await expect(
      makeClient(400, { ok: false, error: "Invalid memory item" }).putMemory([]),
    ).rejects.toMatchObject({
      name: "AssistantSyncError",
      status: 400,
      code: "BAD_REQUEST",
      message: "Invalid memory item",
    });

    // HTTP 409 Conflict (routine already running)
    await expect(
      makeClient(409, { ok: false, error: "Routine is already running", code: "ALREADY_RUNNING" }).runRoutineNow("r1"),
    ).rejects.toMatchObject({
      name: "AssistantSyncError",
      status: 409,
      code: "CONFLICT",
      message: "Routine is already running",
    });

    // HTTP 500 with leaked credentials & bridge token
    const leakedSecret = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890";
    const leakedBridgeToken = "oa_local_0123456789abcdef0123456789abcdef";
    let caught: unknown = null;
    try {
      await makeClient(500, {
        ok: false,
        error: `Upstream crash with ${leakedSecret} and ${leakedBridgeToken}\n    at internalStack()`,
      }).getCapabilities();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AssistantSyncError);
    const syncErr = caught as AssistantSyncError;
    expect(syncErr.status).toBe(500);
    expect(syncErr.code).toBe("SERVER_ERROR");
    expect(syncErr.message).not.toContain(leakedSecret);
    expect(syncErr.message).not.toContain(leakedBridgeToken);
    expect(syncErr.message).not.toContain("internalStack");
    expect(syncErr.message).toContain("[Redacted");
  });

  it("enforces AbortController timeout and throws TIMEOUT AssistantSyncError", async () => {
    const abortSignals: AbortSignal[] = [];

    const hangingFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal;
      if (signal) abortSignals.push(signal);
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          const abortErr = new Error("The operation was aborted.");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    });

    const client = createAssistantSyncClient({
      baseUrl: "http://127.0.0.1:49377",
      token: "oa_pair_abcdef1234567890",
      timeoutMs: 25,
      fetchImpl: hangingFetch as unknown as typeof fetch,
    });

    await expect(client.listRoutines()).rejects.toMatchObject({
      name: "AssistantSyncError",
      status: 0,
      code: "TIMEOUT",
    });
    expect(abortSignals[0]?.aborted).toBe(true);

    // runRoutineNow() must NOT abort at the short 25ms list timeout when a slow routine succeeds in 50ms,
    // while still honoring an explicit runOptions.timeoutMs override.
    const slowRoutineFetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return new Response(
        JSON.stringify({
          ok: true,
          run: {
            id: "run_slow",
            routineId: "r1",
            startedAt: 1,
            finishedAt: 51,
            status: "succeeded",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const slowClient = createAssistantSyncClient({
      baseUrl: "http://127.0.0.1:49377",
      token: "oa_pair_abcdef1234567890",
      timeoutMs: 25,
      fetchImpl: slowRoutineFetch as unknown as typeof fetch,
    });
    const slowRun = await slowClient.runRoutineNow("r1");
    expect(slowRun.id).toBe("run_slow");
    await expect(client.runRoutineNow("r1", { timeoutMs: 20 })).rejects.toMatchObject({
      name: "AssistantSyncError",
      code: "TIMEOUT",
    });
  });

  it("blocks requests when Ed25519 host-proof verifyBeforeAuth fails", async () => {
    const fetchSpy = vi.fn();
    const client = createAssistantSyncClient({
      baseUrl: "http://127.0.0.1:49377",
      token: "oa_pair_abcdef1234567890",
      fetchImpl: fetchSpy as unknown as typeof fetch,
      verifyBeforeAuth: async () => false,
    });

    await expect(client.getCapabilities()).rejects.toMatchObject({
      name: "AssistantSyncError",
      status: 0,
      code: "UNAUTHORIZED",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("mergeLwwRecords", () => {
  it("resolves conflicts by ISO updatedAt, propagates tombstones, and returns latestCursor", () => {
    interface SyncDoc {
      readonly id: string;
      readonly text: string;
      readonly updatedAt: string;
      readonly deletedAt?: string | null;
    }

    const local: SyncDoc[] = [
      { id: "a", text: "local newer", updatedAt: "2026-12-30T10:05:00.000Z" },
      { id: "b", text: "local stale", updatedAt: "2026-12-30T10:01:00.000Z" },
      { id: "c", text: "live on local", updatedAt: "2026-12-30T10:02:00.000Z", deletedAt: null },
      { id: "d", text: "tie local", updatedAt: "2026-12-30T10:03:00.000Z" },
      { id: "e", text: "local only", updatedAt: "2026-12-30T10:00:00.000Z" },
    ];

    const remote: SyncDoc[] = [
      { id: "a", text: "remote older", updatedAt: "2026-12-30T10:04:00.000Z" },
      { id: "b", text: "remote newer", updatedAt: "2026-12-30T10:06:00.000Z" },
      {
        id: "c",
        text: "",
        updatedAt: "2026-12-30T10:02:00.000Z",
        deletedAt: "2026-12-30T10:02:00.000Z",
      },
      { id: "d", text: "tie remote", updatedAt: "2026-12-30T10:03:00.000Z" },
      { id: "f", text: "remote only", updatedAt: "2026-12-30T10:07:00.000Z" },
    ];

    const { merged, latestCursor } = mergeLwwRecords(local, remote);
    const byId = new Map(merged.map((r) => [r.id, r]));

    expect(merged).toHaveLength(6);
    expect(byId.get("a")?.text).toBe("local newer");
    expect(byId.get("b")?.text).toBe("remote newer");
    // On identical updatedAt, tombstone wins over live record so delete propagates cleanly
    expect(byId.get("c")?.deletedAt).toBe("2026-12-30T10:02:00.000Z");
    // On exact non-tombstone tie, remote wins deterministically
    expect(byId.get("d")?.text).toBe("tie remote");
    expect(byId.get("e")?.text).toBe("local only");
    expect(byId.get("f")?.text).toBe("remote only");
    expect(latestCursor).toBe("2026-12-30T10:07:00.000Z");
  });

  it("supports numeric Unix ms timestamps used by MemoryRecord and AgentPersonaRecord", () => {
    const local: MemoryRecord[] = [
      {
        id: "mem-1",
        text: "Local edit",
        category: "preference",
        scope: "global",
        updatedAt: 2000,
      },
      {
        id: "mem-2",
        text: "",
        category: "fact",
        scope: "global",
        updatedAt: 4000,
        deletedAt: 4000,
      },
    ];
    const remote: MemoryRecord[] = [
      {
        id: "mem-1",
        text: "Older remote",
        category: "preference",
        scope: "global",
        updatedAt: 1500,
      },
      {
        id: "mem-2",
        text: "Older live remote",
        category: "fact",
        scope: "global",
        updatedAt: 3000,
      },
    ];

    const result = mergeLwwRecords(local, remote);
    expect(result.latestCursor).toBe(4000);
    expect(result.merged.map((m) => m.id)).toEqual(["mem-1", "mem-2"]);
    expect(result.merged[0]?.text).toBe("Local edit");
    expect(result.merged[1]?.deletedAt).toBe(4000);
  });

  it("returns empty array and null cursor when both inputs are empty", () => {
    expect(mergeLwwRecords([], [])).toEqual({ merged: [], latestCursor: null });
  });
});
