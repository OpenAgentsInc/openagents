import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RoutineRecord } from "@openagentsinc/app-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSanitizedGateEnv,
  computeNextRunAt,
  DesktopRoutineRunner,
  parseCronExpression,
  runGateCommand,
} from "./routineRunner.ts";
import { DesktopSessionDb } from "./sessionDb.ts";

const tempDirs: string[] = [];

function createTempDb(): DesktopSessionDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-routine-runner-"));
  tempDirs.push(dir);
  return new DesktopSessionDb(path.join(dir, "openagents.sqlite"));
}

function makeRoutine(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: "rtn-morning",
    title: "Weekday Repo Pulse",
    target: { kind: "paired-desktop", harness: "psionic-code", cwd: os.tmpdir() },
    cronExpression: "30 8 * * 1-5",
    timezone: "UTC",
    prompt: "Check git status and summarize any dirty files.",
    enabled: true,
    approvalPolicy: "auto",
    updatedAt: Date.UTC(2026, 11, 28, 7, 0, 0),
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("cron expression parser & next-run calculation", () => {
  it("parses ranges, steps, lists, and Sunday 0/7 normalization", () => {
    const parsed = parseCronExpression("*/15 9-17 * * 0,7");
    expect([...parsed.minute.values]).toEqual([0, 15, 30, 45]);
    expect([...parsed.hour.values]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...parsed.dayOfWeek.values]).toEqual([0]);
  });

  it("rejects malformed cron expressions", () => {
    expect(() => parseCronExpression("* * *")).toThrow(/5-field/);
    expect(() => parseCronExpression("60 * * * *")).toThrow(/out of bounds/);
    expect(() => parseCronExpression("*/0 * * * *")).toThrow(/Invalid cron step/);
  });

  it("computes the next weekday run accurately in UTC and IANA timezones", () => {
    // 2026-12-25 is a Friday. After 08:30 UTC Friday, next Mon-Fri 08:30 UTC is Monday 2026-12-28 08:30 UTC.
    const fridayAfter = Date.UTC(2026, 11, 25, 8, 30, 0);
    const nextUtc = computeNextRunAt("30 8 * * 1-5", fridayAfter, "UTC");
    expect(nextUtc).toBe(Date.UTC(2026, 11, 28, 8, 30, 0));

    // In America/New_York (EST = UTC-5 in December), 08:00 EST is 13:00 UTC.
    const beforeEst = Date.UTC(2026, 11, 28, 12, 45, 0);
    const nextEst = computeNextRunAt("0 8 * * *", beforeEst, "America/New_York");
    expect(nextEst).toBe(Date.UTC(2026, 11, 28, 13, 0, 0));
  });
});

describe("zero-token gateCommand pre-check", () => {
  it("strips secret env vars from sanitized gate environment", () => {
    const env = buildSanitizedGateEnv({
      PATH: "/usr/bin",
      HOME: "/tmp/home",
      OPENAI_API_KEY: "sk-secret",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      GITHUB_TOKEN: "ghp_secret",
    });
    expect(env.OPENAGENTS_ROUTINE_GATE).toBe("1");
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it("triggers only when exit code is 0 and stdout is non-empty", async () => {
    const emptyRes = await runGateCommand("printf ''");
    expect(emptyRes.shouldTrigger).toBe(false);
    expect(emptyRes.exitCode).toBe(0);

    const failRes = await runGateCommand("echo 'ignored' && exit 1");
    expect(failRes.shouldTrigger).toBe(false);
    expect(failRes.exitCode).toBe(1);

    const hitRes = await runGateCommand("echo 'M src/index.ts'");
    expect(hitRes.shouldTrigger).toBe(true);
    expect(hitRes.exitCode).toBe(0);
    expect(hitRes.stdout).toBe("M src/index.ts");
  });

  it("enforces strict timeout on hung gate commands", async () => {
    const timedOut = await runGateCommand("sleep 2", { timeoutMs: 80 });
    expect(timedOut.shouldTrigger).toBe(false);
    expect(timedOut.timedOut).toBe(true);
  });
});

describe("DesktopRoutineRunner", () => {
  it("skips LLM execution at $0 cost when gateCommand reports no delta", async () => {
    const db = createTempDb();
    const now = Date.UTC(2026, 11, 28, 8, 30, 5);
    db.upsertRoutine(
      makeRoutine({
        gateCommand: "printf ''",
        nextRunAt: Date.UTC(2026, 11, 28, 8, 30, 0),
      }),
    );

    const executeRoutine = vi.fn();
    const runner = new DesktopRoutineRunner({
      db,
      executeRoutine,
      now: () => now,
    });

    const runs = await runner.tick();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("skipped-gate");
    expect(runs[0]?.tokenCostUsd).toBe(0);
    expect(executeRoutine).not.toHaveBeenCalled();

    const updated = db.getRoutine("rtn-morning");
    expect(updated?.lastRunStatus).toBe("skipped-gate");
    expect(updated?.nextRunAt).toBe(Date.UTC(2026, 11, 29, 8, 30, 0));
    expect(db.listRoutineRuns("rtn-morning")).toHaveLength(1);
    db.close();
  });

  it("executes due routine and passes gateOutput when gateCommand detects changes", async () => {
    const db = createTempDb();
    const now = Date.UTC(2026, 11, 28, 8, 30, 5);
    db.upsertRoutine(
      makeRoutine({
        gateCommand: "echo '2 failing tests'",
        nextRunAt: Date.UTC(2026, 11, 28, 8, 30, 0),
      }),
    );

    const executeRoutine = vi.fn(async () => ({
      status: "succeeded" as const,
      threadId: "thread-42",
      summary: "Summarized 2 failing tests.",
      tokenCostUsd: 0.012,
    }));

    const runner = new DesktopRoutineRunner({
      db,
      executeRoutine,
      now: () => now,
    });

    const runs = await runner.tick();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe("succeeded");
    expect(runs[0]?.gateOutput).toBe("2 failing tests");
    expect(runs[0]?.threadId).toBe("thread-42");
    expect(executeRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rtn-morning" }),
      { triggerReason: "schedule", gateOutput: "2 failing tests" },
    );
    db.close();
  });

  it("handles sleep/wake catch-up within window and ignores cloud-only routines", async () => {
    const db = createTempDb();
    const wakeTime = Date.UTC(2026, 11, 28, 10, 0, 0);
    db.upsertRoutine(
      makeRoutine({
        id: "rtn-local",
        nextRunAt: Date.UTC(2026, 11, 28, 8, 30, 0),
      }),
    );
    db.upsertRoutine(
      makeRoutine({
        id: "rtn-cloud",
        target: { kind: "cloud-eve" },
        nextRunAt: Date.UTC(2026, 11, 28, 8, 30, 0),
      }),
    );
    db.upsertRoutine(
      makeRoutine({
        id: "rtn-stale",
        nextRunAt: Date.UTC(2026, 11, 20, 8, 30, 0), // > 24h overdue
      }),
    );

    const executeRoutine = vi.fn(async () => ({
      status: "succeeded" as const,
      summary: "Caught up after wake.",
    }));

    const runner = new DesktopRoutineRunner({
      db,
      executeRoutine,
      now: () => wakeTime,
    });

    const runs = await runner.handleSystemResume();
    expect(runs.map((r) => r.routineId)).toEqual(["rtn-local"]);
    expect(executeRoutine).toHaveBeenCalledWith(
      expect.objectContaining({ id: "rtn-local" }),
      { triggerReason: "resume-catchup", gateOutput: undefined },
    );
    // Stale routine advanced cleanly without firing.
    expect(db.getRoutine("rtn-stale")?.nextRunAt).toBeGreaterThan(wakeTime);
    db.close();
  });

  it("supports manual runNow with optional gate bypass and prevents concurrent overlap", async () => {
    const db = createTempDb();
    db.upsertRoutine(
      makeRoutine({
        gateCommand: "exit 1",
        nextRunAt: Date.UTC(2026, 11, 29, 8, 30, 0),
      }),
    );

    let resolveExec!: () => void;
    const executeRoutine = vi.fn(
      () =>
        new Promise<{ readonly status: "succeeded"; readonly summary: string }>((resolve) => {
          resolveExec = () => resolve({ status: "succeeded", summary: "Manual run done" });
        }),
    );

    const runner = new DesktopRoutineRunner({
      db,
      executeRoutine,
      now: () => Date.UTC(2026, 11, 28, 12, 0, 0),
    });

    const firstPromise = runner.runNow("rtn-morning", { bypassGate: true });
    expect(runner.isRunning("rtn-morning")).toBe(true);
    // Second overlapping invocation is rejected cleanly.
    const overlap = await runner.runNow("rtn-morning", { bypassGate: true });
    expect(overlap).toBeNull();

    resolveExec();
    const first = await firstPromise;
    expect(first?.status).toBe("succeeded");
    expect(runner.isRunning("rtn-morning")).toBe(false);
    db.close();
  });

  it("enforces executionTimeoutMs so a wedged routine never deadlocks the scheduler and recovers interrupted runs on restart", async () => {
    const db = createTempDb();
    const nowMs = Date.UTC(2026, 11, 28, 13, 0, 0);
    db.upsertRoutine(
      makeRoutine({
        id: "rtn-hung",
        title: "Hung Routine",
        nextRunAt: nowMs - 1000,
      }),
    );
    db.upsertRoutine(
      makeRoutine({
        id: "rtn-fast",
        title: "Fast Routine",
        nextRunAt: nowMs - 1000,
      }),
    );

    const runner = new DesktopRoutineRunner({
      db,
      executionTimeoutMs: 60,
      maxConcurrentRoutines: 2,
      now: () => nowMs,
      executeRoutine: async (routine) => {
        if (routine.id === "rtn-hung") {
          return new Promise(() => {
            // Never resolves — simulates hung network/harness.
          });
        }
        return { status: "succeeded", summary: "Fast completed" };
      },
    });

    const runs = await runner.tick(nowMs);
    expect(runs).toHaveLength(2);
    const byId = new Map(runs.map((r) => [r.routineId, r]));
    expect(byId.get("rtn-fast")?.status).toBe("succeeded");
    expect(byId.get("rtn-hung")?.status).toBe("failed");
    expect(byId.get("rtn-hung")?.summary).toContain("timed out");

    // Simulate a crash leaving an in-flight marker in SQLite and verify startup recovery.
    db.recordInFlightRoutineRun("run_crashed_1", "rtn-fast", nowMs + 500);
    const recovered = runner.recoverInterruptedRuns(nowMs + 1000);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({
      id: "run_crashed_1",
      routineId: "rtn-fast",
      status: "failed",
    });
    expect(db.listRoutineRuns("rtn-fast")[0]?.id).toBe("run_crashed_1");
    db.close();
  });
});
