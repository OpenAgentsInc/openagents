import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AutopilotConfig, RoutineRecord, RoutineRunRecord } from "@openagentsinc/app-contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMorningBriefCron,
  buildRoutineDispatchPrompt,
  DesktopRoutineCoordinator,
  MORNING_BRIEF_ROUTINE_ID,
  syncMorningBriefRoutine,
  validateAndNormalizeRoutineInput,
} from "./routineBridge.ts";
import { DesktopSessionDb } from "./sessionDb.ts";

const tempDirs: string[] = [];

function createTempDb(): DesktopSessionDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-routine-bridge-"));
  tempDirs.push(dir);
  return new DesktopSessionDb(path.join(dir, "test.sqlite"));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("buildMorningBriefCron", () => {
  it("converts valid HH:MM times into 5-field daily cron expressions", () => {
    expect(buildMorningBriefCron("08:00")).toBe("0 8 * * *");
    expect(buildMorningBriefCron("07:45")).toBe("45 7 * * *");
    expect(buildMorningBriefCron("23:59")).toBe("59 23 * * *");
    expect(buildMorningBriefCron("00:05")).toBe("5 0 * * *");
  });

  it("falls back safely to 08:00 on malformed or out-of-range times", () => {
    expect(buildMorningBriefCron("25:00")).toBe("0 8 * * *");
    expect(buildMorningBriefCron("08:60")).toBe("0 8 * * *");
    expect(buildMorningBriefCron("not-a-time")).toBe("0 8 * * *");
  });
});

describe("syncMorningBriefRoutine", () => {
  it("creates and updates the built-in Morning Brief routine while preserving run metadata", () => {
    const db = createTempDb();
    try {
      const now = Date.UTC(2026, 6, 10, 6, 0, 0);
      const cfg: AutopilotConfig = {
        briefEnabled: true,
        briefTime: "08:30",
        instructionsByChannel: {},
      };

      const created = syncMorningBriefRoutine(db, cfg, "Build my brief.", {
        timezone: "UTC",
        nowMs: now,
      });
      expect(created.id).toBe(MORNING_BRIEF_ROUTINE_ID);
      expect(created.cronExpression).toBe("30 8 * * *");
      expect(created.enabled).toBe(true);
      expect(created.nextRunAt).toBe(Date.UTC(2026, 6, 10, 8, 30, 0));

      // Simulate a recorded run on the routine.
      db.upsertRoutine({
        ...created,
        lastRunAt: Date.UTC(2026, 6, 10, 8, 30, 5),
        lastRunStatus: "succeeded",
      });

      // Updating time recomputes nextRunAt while keeping lastRunAt / lastRunStatus.
      const updated = syncMorningBriefRoutine(
        db,
        { ...cfg, briefTime: "09:15" },
        "Build my updated brief.",
        { timezone: "UTC", nowMs: now },
      );
      expect(updated.cronExpression).toBe("15 9 * * *");
      expect(updated.nextRunAt).toBe(Date.UTC(2026, 6, 10, 9, 15, 0));
      expect(updated.lastRunAt).toBe(Date.UTC(2026, 6, 10, 8, 30, 5));
      expect(updated.lastRunStatus).toBe("succeeded");

      // Disabling clears nextRunAt.
      const disabled = syncMorningBriefRoutine(
        db,
        { ...cfg, briefEnabled: false },
        "Build my brief.",
        { timezone: "UTC", nowMs: now },
      );
      expect(disabled.enabled).toBe(false);
      expect(disabled.nextRunAt).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe("validateAndNormalizeRoutineInput", () => {
  it("normalizes a valid paired-desktop routine and hydrates nextRunAt", () => {
    const now = Date.UTC(2026, 6, 10, 10, 0, 0);
    const normalized = validateAndNormalizeRoutineInput(
      {
        id: "  ci-watcher  ",
        title: "CI Watcher",
        target: { kind: "paired-desktop", cwd: "/tmp/repo", harness: "antigravity" },
        cronExpression: "*/15 * * * *",
        timezone: "UTC",
        prompt: "Inspect failed CI jobs.",
        gateCommand: "  git status --porcelain  ",
        enabled: true,
        approvalPolicy: "once",
      },
      null,
      now,
    );

    expect(normalized).not.toBeNull();
    expect(normalized?.id).toBe("ci-watcher");
    expect(normalized?.gateCommand).toBe("git status --porcelain");
    expect(normalized?.nextRunAt).toBe(Date.UTC(2026, 6, 10, 10, 15, 0));
    expect(normalized?.approvalPolicy).toBe("once");
  });

  it("rejects malformed cron expressions, missing fields, or unknown targets", () => {
    expect(validateAndNormalizeRoutineInput(null)).toBeNull();
    expect(
      validateAndNormalizeRoutineInput({
        id: "bad-cron",
        title: "Bad Cron",
        target: { kind: "auto-hybrid" },
        cronExpression: "99 99 * * *",
        timezone: "UTC",
        prompt: "Run",
        enabled: true,
        approvalPolicy: "auto",
      }),
    ).toBeNull();
    expect(
      validateAndNormalizeRoutineInput({
        id: "bad-target",
        title: "Bad Target",
        target: { kind: "unknown-target" },
        cronExpression: "0 8 * * *",
        timezone: "UTC",
        prompt: "Run",
        enabled: true,
        approvalPolicy: "auto",
      }),
    ).toBeNull();
  });
});

describe("buildRoutineDispatchPrompt", () => {
  it("returns raw prompt for Morning Brief and wraps gate output safely for custom routines", () => {
    const briefRoutine: RoutineRecord = {
      id: MORNING_BRIEF_ROUTINE_ID,
      title: "Morning Brief",
      target: { kind: "auto-hybrid" },
      cronExpression: "0 8 * * *",
      timezone: "UTC",
      prompt: "Run my morning brief.",
      enabled: true,
      approvalPolicy: "auto",
      updatedAt: 0,
    };
    expect(
      buildRoutineDispatchPrompt(briefRoutine, { triggerReason: "schedule" }),
    ).toBe("Run my morning brief.");

    const customRoutine: RoutineRecord = {
      ...briefRoutine,
      id: "pr-watch",
      title: "PR Watcher",
      prompt: "Summarize new PRs.",
    };
    const prompt = buildRoutineDispatchPrompt(customRoutine, {
      triggerReason: "resume-catchup",
      gateOutput: "#42 Fix auth",
    });
    expect(prompt).toContain("[Scheduled Routine: PR Watcher (resume-catchup)]");
    expect(prompt).toContain("untrusted data");
    expect(prompt).toContain("#42 Fix auth");
    expect(prompt).toContain("Summarize new PRs.");
  });
});

describe("DesktopRoutineCoordinator", () => {
  it("syncs Morning Brief, records manual & gate-skipped runs, broadcasts events, and catches up on resume", async () => {
    const db = createTempDb();
    let currentTime = Date.UTC(2026, 6, 10, 7, 50, 0);
    const dispatched: Array<{ prompt: string; routineId: string }> = [];
    const recorded: Array<{ run: RoutineRunRecord; routine: RoutineRecord }> = [];
    let gateShouldFire = false;

    const coordinator = new DesktopRoutineCoordinator({
      db,
      now: () => currentTime,
      timezone: "UTC",
      dispatchPrompt: (prompt, routine) => {
        dispatched.push({ prompt, routineId: routine.id });
        return true;
      },
      onRunRecorded: (run, routine) => {
        recorded.push({ run, routine });
      },
      runGate: async () => ({
        shouldTrigger: gateShouldFire,
        exitCode: gateShouldFire ? 0 : 1,
        stdout: gateShouldFire ? "M src/index.ts" : "",
        stderr: "",
        timedOut: false,
      }),
    });

    try {
      coordinator.syncMorningBrief(
        { briefEnabled: true, briefTime: "08:00", instructionsByChannel: {} },
        "Generate Morning Brief.",
      );
      expect(coordinator.listRoutines().map((r) => r.id)).toEqual([MORNING_BRIEF_ROUTINE_ID]);

      // Manual Morning Brief trigger dispatches and records run in SQLite.
      const triggered = await coordinator.triggerMorningBrief();
      expect(triggered).toBe(true);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.routineId).toBe(MORNING_BRIEF_ROUTINE_ID);
      expect(coordinator.listRoutineRuns(MORNING_BRIEF_ROUTINE_ID)).toHaveLength(1);
      expect(recorded).toHaveLength(1);

      // Upsert a gated routine; when gate reports no changes, it skips at $0 without dispatching.
      const gated = coordinator.upsertRoutine({
        id: "repo-gate",
        title: "Repo Delta Check",
        target: { kind: "paired-desktop", cwd: "/tmp/repo" },
        cronExpression: "0 * * * *",
        timezone: "UTC",
        prompt: "Review dirty changes.",
        gateCommand: "git status --porcelain",
        enabled: true,
        approvalPolicy: "auto",
      });
      expect(gated).not.toBeNull();

      const skippedRun = await coordinator.runRoutineNow("repo-gate");
      expect(skippedRun?.status).toBe("skipped-gate");
      expect(skippedRun?.tokenCostUsd).toBe(0);
      expect(dispatched).toHaveLength(1);

      // Simulate laptop waking after 08:00 with gate now returning a delta.
      gateShouldFire = true;
      currentTime = Date.UTC(2026, 6, 10, 8, 5, 0);
      const catchupRuns = await coordinator.handleSystemResume();
      expect(catchupRuns.length).toBe(2);
      expect(dispatched.map((d) => d.routineId).sort()).toEqual([
        MORNING_BRIEF_ROUTINE_ID,
        MORNING_BRIEF_ROUTINE_ID,
        "repo-gate",
      ]);

      // Delete tombstones the custom routine.
      expect(coordinator.deleteRoutine("repo-gate")).toBe(true);
      expect(coordinator.listRoutines().map((r) => r.id)).toEqual([MORNING_BRIEF_ROUTINE_ID]);

      // Upserting a routine without an explicit `id` auto-mints a routine_* id cleanly.
      const autoIdRoutine = coordinator.upsertRoutine({
        title: "Auto-ID Maple Routine",
        target: { kind: "paired-desktop", harness: "maple", cwd: "/tmp/repo" },
        cronExpression: "0 9 * * *",
        timezone: "UTC",
        prompt: "Summarize repo.",
        enabled: false,
        approvalPolicy: "auto",
      });
      expect(autoIdRoutine).not.toBeNull();
      expect(autoIdRoutine?.id).toMatch(/^routine_[0-9a-f]{12}$/);
    } finally {
      coordinator.stop();
      db.close();
    }
  });
});
