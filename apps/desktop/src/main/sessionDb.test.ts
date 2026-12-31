import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DesktopSessionDb } from "./sessionDb.ts";

describe("DesktopSessionDb", () => {
  it("persists workspace state and bridge sessions in SQLite and migrates legacy JSON", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-"));
    try {
      const legacyThreads = path.join(tmpDir, "agy-threads.v1.json");
      const legacyProjects = path.join(tmpDir, "agy-projects.v1.json");
      const legacySessions = path.join(tmpDir, "bridge-sessions.v1.json");
      fs.writeFileSync(legacyThreads, JSON.stringify([{ id: "t-1", title: "Legacy" }]));
      fs.writeFileSync(legacyProjects, JSON.stringify([{ id: "p-1", cwd: "/tmp/proj" }]));
      fs.writeFileSync(legacySessions, JSON.stringify([{ id: "s-1", title: "Mobile sess" }]));

      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const db = new DesktopSessionDb(dbPath, {
        threadsJsonPath: legacyThreads,
        projectsJsonPath: legacyProjects,
        bridgeSessionsJsonPath: legacySessions,
      });

      const migrated = db.loadWorkspaceState();
      expect(migrated.threadsJson).toContain("Legacy");
      expect(migrated.projectsJson).toContain("/tmp/proj");
      expect(db.listBridgeSessions()).toHaveLength(1);
      expect(db.listBridgeSessions()[0]?.id).toBe("s-1");

      db.saveWorkspaceState(JSON.stringify([{ id: "t-2", title: "Updated" }]), "[]");
      db.upsertBridgeSession("s-2", JSON.stringify({ id: "s-2", title: "Two" }), 12345);
      db.deleteBridgeSession("s-1");
      db.close();

      // Reopen to verify WAL persistence across restarts.
      const reopened = new DesktopSessionDb(dbPath);
      expect(reopened.loadWorkspaceState().threadsJson).toContain("Updated");
      expect(reopened.listBridgeSessions().map((r) => r.id)).toEqual(["s-2"]);
      reopened.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("persists routines with soft-delete tombstones and ordered routine_runs history", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-routines-"));
    try {
      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const db = new DesktopSessionDb(dbPath);

      db.upsertRoutine({
        id: "rtn-1",
        title: "Morning Repo Check",
        target: { kind: "paired-desktop", harness: "psionic-code", cwd: "/tmp/repo" },
        cronExpression: "30 8 * * 1-5",
        timezone: "UTC",
        prompt: "Summarize git status and failing tests.",
        gateCommand: "git status --porcelain",
        enabled: true,
        approvalPolicy: "auto",
        updatedAt: 1000,
      });

      db.recordRoutineRun({
        id: "run-1",
        routineId: "rtn-1",
        startedAt: 2000,
        finishedAt: 2100,
        status: "skipped-gate",
        tokenCostUsd: 0,
      });
      db.recordRoutineRun({
        id: "run-2",
        routineId: "rtn-1",
        startedAt: 3000,
        finishedAt: 3500,
        status: "succeeded",
        gateOutput: "M README.md",
        threadId: "thread-9",
        summary: "1 modified file found",
      });

      expect(db.listRoutines()).toHaveLength(1);
      expect(db.getRoutine("rtn-1")?.title).toBe("Morning Repo Check");
      expect(db.listRoutineRuns("rtn-1").map((r) => r.id)).toEqual(["run-2", "run-1"]);

      db.deleteRoutine("rtn-1", 4000);
      expect(db.listRoutines()).toHaveLength(0);
      const withDeleted = db.listRoutines({ includeDeleted: true });
      expect(withDeleted).toHaveLength(1);
      expect(withDeleted[0]?.deletedAt).toBe(4000);
      expect(withDeleted[0]?.enabled).toBe(false);

      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("persists memory_items and personas with LWW conflict resolution, cursor filtering, and tombstones", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-mem-personas-"));
    try {
      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const db = new DesktopSessionDb(dbPath);

      db.upsertMemoryItems([
        {
          id: "mem-1",
          text: "Keep Morning Briefs under 6 bullets",
          category: "preference",
          scope: "global",
          source: "user",
          updatedAt: 2000,
        },
        {
          id: "mem-2",
          text: "Primary repo is /Users/chris/work/app",
          category: "project",
          scope: "project:/Users/chris/work/app",
          updatedAt: 3000,
        },
      ]);

      // Stale LWW write must not overwrite newer record.
      const staleResult = db.upsertMemoryItem({
        id: "mem-1",
        text: "Stale outdated text",
        category: "preference",
        scope: "global",
        updatedAt: 1500,
      });
      expect(staleResult.text).toBe("Keep Morning Briefs under 6 bullets");
      expect(db.getMemoryItem("mem-1")?.updatedAt).toBe(2000);

      // Cursor filtering returns only items strictly newer than `since`.
      expect(db.listMemoryItems({ since: 2000 }).map((m) => m.id)).toEqual(["mem-2"]);

      // Soft-delete tombstone hides item by default and surfaces with includeDeleted.
      expect(db.deleteMemoryItem("mem-1", 4000)).toBe(true);
      expect(db.deleteMemoryItem("mem-1", 4500)).toBe(false);
      expect(db.listMemoryItems().map((m) => m.id)).toEqual(["mem-2"]);
      const allMem = db.listMemoryItems({ includeDeleted: true, since: 3500 });
      expect(allMem).toHaveLength(1);
      expect(allMem[0]?.id).toBe("mem-1");
      expect(allMem[0]?.deletedAt).toBe(4000);

      // Personas persistence, LWW, and tombstone.
      db.upsertPersonas([
        {
          id: "persona-cos",
          name: "Chief of Staff",
          role: "Daily Briefing",
          instructions: "Keep briefs crisp.",
          icon: "sparkles",
          accentColor: "#22D3EE",
          defaultTarget: { kind: "paired-desktop", harness: "psionic-code" },
          allowedConnectors: ["gmail", "github"],
          skillIds: ["morning-briefing"],
          pinned: true,
          updatedAt: 5000,
        },
      ]);

      const stalePersona = db.upsertPersona({
        id: "persona-cos",
        name: "Old Name",
        role: "Old",
        instructions: "Old",
        icon: "sparkles",
        accentColor: "#000000",
        allowedConnectors: [],
        skillIds: [],
        pinned: false,
        updatedAt: 4000,
      });
      expect(stalePersona.name).toBe("Chief of Staff");

      db.close();

      // Reopen DB to verify WAL durability.
      const reopened = new DesktopSessionDb(dbPath);
      expect(reopened.listMemoryItems().map((m) => m.id)).toEqual(["mem-2"]);
      expect(reopened.listPersonas().map((p) => p.name)).toEqual(["Chief of Staff"]);
      expect(reopened.deletePersona("persona-cos", 6000)).toBe(true);
      expect(reopened.listPersonas()).toHaveLength(0);
      expect(reopened.listPersonas({ includeDeleted: true })[0]?.deletedAt).toBe(6000);
      reopened.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports null recovery info when opening a healthy database", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-healthy-"));
    try {
      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const db = new DesktopSessionDb(dbPath);
      expect(db.getRecoveryInfo()).toBeNull();
      db.setKv("health", "ok");
      db.close();

      const reopened = new DesktopSessionDb(dbPath);
      expect(reopened.getRecoveryInfo()).toBeNull();
      expect(reopened.getKv("health")).toBe("ok");
      reopened.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("quarantines corrupt database and WAL/SHM sidecars on startup and recovers cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-corrupt-"));
    try {
      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const walPath = `${dbPath}-wal`;
      const shmPath = `${dbPath}-shm`;
      const corruptBytes = Buffer.from("NOT-A-VALID-SQLITE-HEADER-GARBAGE-BYTES-1234567890");
      fs.writeFileSync(dbPath, corruptBytes);
      fs.writeFileSync(walPath, Buffer.from("CORRUPT-WAL-SIDECAR"));
      fs.writeFileSync(shmPath, Buffer.from("CORRUPT-SHM-SIDECAR"));

      const db = new DesktopSessionDb(dbPath);
      const recovery = db.getRecoveryInfo();
      expect(recovery).not.toBeNull();
      expect(recovery?.recoveredFromCorruptDb).toBe(true);
      expect(recovery?.quarantinedPath).toBeTruthy();
      expect(recovery?.quarantinedPath).toContain(`${dbPath}.corrupt-`);
      expect(recovery?.reason).toBeTruthy();
      expect(typeof recovery?.recoveredAt).toBe("number");

      // Quarantined main DB and sidecars should exist with original corrupt contents preserved.
      expect(fs.existsSync(recovery!.quarantinedPath!)).toBe(true);
      expect(fs.readFileSync(recovery!.quarantinedPath!)).toEqual(corruptBytes);

      const files = fs.readdirSync(tmpDir);
      const quarantinedWal = files.find((f) => f.startsWith("openagents-desktop.sqlite-wal.corrupt-"));
      const quarantinedShm = files.find((f) => f.startsWith("openagents-desktop.sqlite-shm.corrupt-"));
      expect(quarantinedWal).toBeDefined();
      expect(quarantinedShm).toBeDefined();
      expect(fs.readFileSync(path.join(tmpDir, quarantinedWal!), "utf8")).toBe("CORRUPT-WAL-SIDECAR");
      expect(fs.readFileSync(path.join(tmpDir, quarantinedShm!), "utf8")).toBe("CORRUPT-SHM-SIDECAR");

      // Fresh DB must be fully functional for reads and writes.
      db.saveWorkspaceState(JSON.stringify([{ id: "t-recovered", title: "Fresh" }]), "[]");
      db.upsertBridgeSession("s-recovered", JSON.stringify({ id: "s-recovered" }), 999);
      expect(db.loadWorkspaceState().threadsJson).toContain("t-recovered");
      expect(db.listBridgeSessions().map((r) => r.id)).toEqual(["s-recovered"]);
      db.close();

      // Subsequent open should be completely healthy with null recovery info.
      const reopened = new DesktopSessionDb(dbPath);
      expect(reopened.getRecoveryInfo()).toBeNull();
      expect(reopened.loadWorkspaceState().threadsJson).toContain("t-recovered");
      expect(reopened.listBridgeSessions().map((r) => r.id)).toEqual(["s-recovered"]);
      reopened.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("detects and recovers from mid-file SQLite page corruption via quick_check", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-page-corrupt-"));
    try {
      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const initial = new DesktopSessionDb(dbPath);
      initial.saveWorkspaceState(JSON.stringify([{ id: "t-1", title: "Before corruption" }]), "[]");
      initial.close();

      // Keep the 16-byte SQLite header intact but overwrite schema/B-tree page bytes with garbage.
      const raw = fs.readFileSync(dbPath);
      expect(raw.length).toBeGreaterThan(200);
      raw.fill(0xff, 100, Math.min(raw.length, 4096));
      fs.writeFileSync(dbPath, raw);

      const recovered = new DesktopSessionDb(dbPath);
      const info = recovered.getRecoveryInfo();
      expect(info).not.toBeNull();
      expect(info?.recoveredFromCorruptDb).toBe(true);
      expect(info?.quarantinedPath).toContain(`${dbPath}.corrupt-`);
      expect(fs.existsSync(info!.quarantinedPath!)).toBe(true);

      recovered.setKv("post_recovery", "healthy");
      expect(recovered.getKv("post_recovery")).toBe("healthy");
      recovered.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("persists headless routine turns to threads_json while locking Autopilot title and bounding message history", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-session-db-headless-"));
    try {
      const dbPath = path.join(tmpDir, "openagents-desktop.sqlite");
      const db = new DesktopSessionDb(dbPath);

      for (let i = 1; i <= 8; i++) {
        db.appendCompletedTurnToThread({
          threadId: "autopilot-main",
          title: "Should Be Ignored",
          projectCwd: tmpDir,
          agentId: i % 2 === 0 ? "maple" : "psionic",
          model: i % 2 === 0 ? "deepseek-v4-1-flash-1214" : "psionic/zeratul",
          prompt: `Prompt ${i}`,
          assistantText: `Reply ${i}`,
          nowMs: 10_000 + i * 100,
          maxMessages: 10,
        });
      }

      const state = db.loadWorkspaceState();
      const threads = JSON.parse(state.threadsJson ?? "[]") as Array<{
        id: string;
        title: string;
        agentId: string;
        messages: Array<{ role: string; text: string }>;
      }>;
      expect(threads).toHaveLength(1);
      expect(threads[0]?.id).toBe("autopilot-main");
      expect(threads[0]?.title).toBe("Autopilot");
      expect(threads[0]?.agentId).toBe("maple");
      // 8 turns = 16 messages, bounded cleanly to maxMessages = 10 (last 5 turns).
      expect(threads[0]?.messages).toHaveLength(10);
      expect(threads[0]?.messages[0]?.text).toBe("Prompt 4");
      expect(threads[0]?.messages[9]?.text).toBe("Reply 8");
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
