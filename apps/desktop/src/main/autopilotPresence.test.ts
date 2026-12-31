import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AutopilotNotificationGate,
  evaluateAutopilotPresence,
  isWithinQuietHours,
  MASKED_NOTIFICATION_BODY,
  parseMacIdleSeconds,
  parseMacInCallOutput,
  parseMacScreenSharingOutput,
  type AutopilotNotification,
  type AutopilotPresenceSnapshot,
} from "./autopilotPresence.ts";
import { DesktopRoutineCoordinator } from "./routineBridge.ts";
import { DesktopSessionDb } from "./sessionDb.ts";

const tempDirs: string[] = [];

function createTempDb(): DesktopSessionDb {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-presence-bridge-"));
  tempDirs.push(dir);
  return new DesktopSessionDb(path.join(dir, "test.sqlite"));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("isWithinQuietHours", () => {
  it("handles midnight wrap-around windows (22:00 -> 07:30) with [start, end) semantics", () => {
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 21, 59), "22:00", "07:30", "UTC")).toBe(false);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 22, 0), "22:00", "07:30", "UTC")).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 23, 45), "22:00", "07:30", "UTC")).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 11, 0, 0), "22:00", "07:30", "UTC")).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 11, 7, 29), "22:00", "07:30", "UTC")).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 11, 7, 30), "22:00", "07:30", "UTC")).toBe(false);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 11, 14, 0), "22:00", "07:30", "UTC")).toBe(false);
  });

  it("handles same-day quiet-hours windows (13:00 -> 14:30)", () => {
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 12, 59), "13:00", "14:30", "UTC")).toBe(false);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 13, 0), "13:00", "14:30", "UTC")).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 14, 29), "13:00", "14:30", "UTC")).toBe(true);
    expect(isWithinQuietHours(Date.UTC(2026, 6, 10, 14, 30), "13:00", "14:30", "UTC")).toBe(false);
  });

  it("evaluates quiet hours accurately across IANA timezones", () => {
    // 2026-07-10T05:30:00Z is:
    // - 22:30 in America/Los_Angeles (PDT, UTC-7) -> inside 22:00-07:30
    // - 01:30 in America/New_York (EDT, UTC-4) -> inside 22:00-07:30
    // - 14:30 in Asia/Tokyo (JST, UTC+9) -> outside 22:00-07:30
    const instant = Date.UTC(2026, 6, 10, 5, 30, 0);
    expect(isWithinQuietHours(instant, "22:00", "07:30", "America/Los_Angeles")).toBe(true);
    expect(isWithinQuietHours(instant, "22:00", "07:30", "America/New_York")).toBe(true);
    expect(isWithinQuietHours(instant, "22:00", "07:30", "Asia/Tokyo")).toBe(false);

    // 2026-07-10T15:00:00Z is 08:00 PDT (outside) and 00:00 JST next day (inside)
    const morningPdt = Date.UTC(2026, 6, 10, 15, 0, 0);
    expect(isWithinQuietHours(morningPdt, "22:00", "07:30", "America/Los_Angeles")).toBe(false);
    expect(isWithinQuietHours(morningPdt, "22:00", "07:30", "Asia/Tokyo")).toBe(true);
  });

  it("returns false safely on invalid times, equal bounds, or invalid dates", () => {
    const now = Date.UTC(2026, 6, 10, 23, 0);
    expect(isWithinQuietHours(now, "22:00", "22:00", "UTC")).toBe(false);
    expect(isWithinQuietHours(now, "25:00", "07:30", "UTC")).toBe(false);
    expect(isWithinQuietHours(now, "22:00", "bad", "UTC")).toBe(false);
    expect(isWithinQuietHours(Number.NaN, "22:00", "07:30", "UTC")).toBe(false);
    // Invalid timezone falls back to UTC safely without throwing
    expect(isWithinQuietHours(now, "22:00", "07:30", "Invalid/Zone")).toBe(true);
  });
});

describe("macOS probe parsers", () => {
  it("parses HIDIdleTime nanoseconds into seconds", () => {
    expect(parseMacIdleSeconds('  |   "HIDIdleTime" = 425000000000')).toBe(425);
    expect(parseMacIdleSeconds("no idle field")).toBeNull();
  });

  it("detects active microphone/call assertions and screen-sharing output", () => {
    expect(
      parseMacInCallOutput(
        "pid 412(coreaudiod): [0x0001] 00:05:10 PreventUserIdleSystemSleep named: \"com.apple.audio.AppleHDAEngineInput\"",
      ),
    ).toBe(true);
    expect(parseMacInCallOutput("Listed by owning process:\n  pid 99(powerd): idle")).toBe(false);
    expect(
      parseMacInCallOutput(
        "",
        '  "IOAudioEngineInputChannelLayout" = ...\n  "IOAudioEngineState" = 1',
      ),
    ).toBe(true);

    expect(parseMacScreenSharingOutput("", "4192\n")).toBe(true);
    expect(
      parseMacScreenSharingOutput(
        "pid 220(WindowServer): ScreenCaptureKit active display stream",
      ),
    ).toBe(true);
    expect(parseMacScreenSharingOutput("no active assertions", "")).toBe(false);
  });
});

describe("evaluateAutopilotPresence", () => {
  const daytimeUtc = Date.UTC(2026, 6, 10, 14, 0, 0);

  it("returns at-desk when all probes are clear and outside quiet hours", async () => {
    const snap = await evaluateAutopilotPresence({
      now: daytimeUtc,
      platform: "darwin",
      quietHours: { startHHMM: "22:00", endHHMM: "07:30", timezone: "UTC" },
      probes: {
        detectScreenSharing: async () => false,
        detectInCall: async () => false,
        getIdleSeconds: async () => 12,
      },
    });
    expect(snap).toEqual({
      state: "at-desk",
      allowProactiveNotification: true,
      suppressVisualPreview: false,
      checkedAt: new Date(daytimeUtc).toISOString(),
    });
  });

  it("prioritizes screen-sharing over in-call and quiet-hours with visual preview suppression", async () => {
    const snap = await evaluateAutopilotPresence({
      now: Date.UTC(2026, 6, 10, 23, 0, 0),
      platform: "darwin",
      quietHours: { startHHMM: "22:00", endHHMM: "07:30", timezone: "UTC" },
      probes: {
        detectScreenSharing: async () => true,
        detectInCall: async () => true,
        getIdleSeconds: async () => 500,
      },
    });
    expect(snap.state).toBe("screen-sharing");
    expect(snap.allowProactiveNotification).toBe(false);
    expect(snap.suppressVisualPreview).toBe(true);
    expect(snap.reason).toContain("Screen sharing");
  });

  it("reports in-call, quiet-hours, and away states accurately", async () => {
    const inCallSnap = await evaluateAutopilotPresence({
      now: daytimeUtc,
      platform: "darwin",
      probes: {
        detectScreenSharing: async () => false,
        detectInCall: async () => true,
        getIdleSeconds: async () => 0,
      },
    });
    expect(inCallSnap.state).toBe("in-call");
    expect(inCallSnap.allowProactiveNotification).toBe(false);
    expect(inCallSnap.suppressVisualPreview).toBe(false);

    const quietSnap = await evaluateAutopilotPresence({
      now: Date.UTC(2026, 6, 10, 23, 15, 0),
      platform: "darwin",
      quietHours: { startHHMM: "22:00", endHHMM: "07:30", timezone: "UTC" },
      probes: {
        detectScreenSharing: async () => false,
        detectInCall: async () => false,
        getIdleSeconds: async () => 5,
      },
    });
    expect(quietSnap.state).toBe("quiet-hours");
    expect(quietSnap.allowProactiveNotification).toBe(false);
    expect(quietSnap.suppressVisualPreview).toBe(false);

    const awaySnap = await evaluateAutopilotPresence({
      now: daytimeUtc,
      platform: "darwin",
      awayThresholdSeconds: 300,
      probes: {
        detectScreenSharing: async () => false,
        detectInCall: async () => false,
        getIdleSeconds: async () => 420,
      },
    });
    expect(awaySnap.state).toBe("away");
    expect(awaySnap.allowProactiveNotification).toBe(false);
    expect(awaySnap.suppressVisualPreview).toBe(false);
    expect(awaySnap.reason).toContain("420s");
  });

  it("falls back safely to at-desk on non-macOS platforms without invoking macOS probes", async () => {
    let called = false;
    const snap = await evaluateAutopilotPresence({
      now: daytimeUtc,
      platform: "linux",
      quietHours: { startHHMM: "22:00", endHHMM: "07:30", timezone: "UTC" },
      probes: {
        detectScreenSharing: async () => {
          called = true;
          return true;
        },
        detectInCall: async () => {
          called = true;
          return true;
        },
        getIdleSeconds: async () => {
          called = true;
          return 999;
        },
      },
    });
    expect(called).toBe(false);
    expect(snap.state).toBe("at-desk");
    expect(snap.allowProactiveNotification).toBe(true);
    expect(snap.suppressVisualPreview).toBe(false);
  });

  it("degrades gracefully to at-desk when probes throw or exceed timeout", async () => {
    const snap = await evaluateAutopilotPresence({
      now: daytimeUtc,
      platform: "darwin",
      probeTimeoutMs: 25,
      probes: {
        detectScreenSharing: async () => {
          throw new Error("permission denied");
        },
        detectInCall: () =>
          new Promise<boolean>((resolve) => {
            const t = setTimeout(() => resolve(true), 500);
            t.unref?.();
          }),
        getIdleSeconds: async () => {
          throw new Error("ioreg unavailable");
        },
      },
    });
    expect(snap.state).toBe("at-desk");
    expect(snap.allowProactiveNotification).toBe(true);
    expect(snap.suppressVisualPreview).toBe(false);
  });
});

describe("AutopilotNotificationGate", () => {
  const atDesk: AutopilotPresenceSnapshot = {
    state: "at-desk",
    allowProactiveNotification: true,
    suppressVisualPreview: false,
    checkedAt: "2026-07-10T14:00:00.000Z",
  };
  const inCall: AutopilotPresenceSnapshot = {
    state: "in-call",
    allowProactiveNotification: false,
    suppressVisualPreview: false,
    reason: "Active call",
    checkedAt: "2026-07-10T14:05:00.000Z",
  };
  const screenSharing: AutopilotPresenceSnapshot = {
    state: "screen-sharing",
    allowProactiveNotification: false,
    suppressVisualPreview: true,
    reason: "Screen sharing active",
    checkedAt: "2026-07-10T14:10:00.000Z",
  };

  it("delivers urgent notifications immediately and masks body during screen-sharing", () => {
    const gate = new AutopilotNotificationGate();
    const urgent: AutopilotNotification = {
      id: "alert-1",
      title: "Production Build Failed",
      body: "Secret deployment error on main branch",
      urgency: "urgent",
    };

    const duringCall = gate.evaluate(urgent, inCall);
    expect(duringCall.action).toBe("deliver");
    expect(duringCall.masked).toBe(false);
    expect(duringCall.notification.body).toBe(urgent.body);

    const duringShare = gate.evaluate(urgent, screenSharing);
    expect(duringShare.action).toBe("deliver");
    expect(duringShare.masked).toBe(true);
    expect(duringShare.notification.title).toBe(urgent.title);
    expect(duringShare.notification.body).toBe(MASKED_NOTIFICATION_BODY);
    expect(gate.getPendingCount()).toBe(0);
  });

  it("defers normal notifications, deduplicates by id and routineId, bounds queue size, and flushes on at-desk", () => {
    const gate = new AutopilotNotificationGate({ maxQueueSize: 2 });

    const d1 = gate.evaluate(
      {
        id: "run-1",
        routineId: "morning-brief",
        title: "Morning Brief",
        body: "First brief",
        urgency: "normal",
      },
      inCall,
    );
    expect(d1.action).toBe("defer");
    expect(d1.queuedCount).toBe(1);

    // Deduplicate by routineId (latest replaces older)
    const d2 = gate.evaluate(
      {
        id: "run-2",
        routineId: "morning-brief",
        title: "Morning Brief",
        body: "Updated brief",
        urgency: "normal",
      },
      inCall,
    );
    expect(d2.action).toBe("defer");
    expect(d2.queuedCount).toBe(1);
    expect(gate.peekPending()[0]?.body).toBe("Updated brief");

    // Deduplicate by id
    gate.evaluate(
      { id: "n-2", title: "Inbox", body: "v1", urgency: "normal" },
      inCall,
    );
    gate.evaluate(
      { id: "n-2", title: "Inbox", body: "v2", urgency: "normal" },
      inCall,
    );
    expect(gate.getPendingCount()).toBe(2);

    // Exceed maxQueueSize=2 -> evicts oldest ("morning-brief")
    gate.evaluate(
      { id: "n-3", title: "PR Watcher", body: "2 PRs ready", urgency: "normal" },
      inCall,
    );
    expect(gate.getPendingCount()).toBe(2);
    expect(gate.peekPending().map((n) => n.id)).toEqual(["n-2", "n-3"]);

    // Flush while still in-call does nothing
    expect(gate.flush(inCall)).toEqual([]);
    expect(gate.getPendingCount()).toBe(2);

    // Flush once back at-desk drains queue
    const flushed = gate.flush(atDesk);
    expect(flushed.map((n) => n.id)).toEqual(["n-2", "n-3"]);
    expect(flushed[0]?.body).toBe("v2");
    expect(gate.getPendingCount()).toBe(0);
  });
});

describe("DesktopRoutineCoordinator presence notification wiring", () => {
  it("defers normal routine notifications during screen-sharing, masks urgent failure alerts, and flushes on return to at-desk", async () => {
    const db = createTempDb();
    let currentPresence: AutopilotPresenceSnapshot = {
      state: "screen-sharing",
      allowProactiveNotification: false,
      suppressVisualPreview: true,
      reason: "Screen sharing active",
      checkedAt: "2026-07-10T14:00:00.000Z",
    };
    const delivered: AutopilotNotification[] = [];
    let shouldDispatchSucceed = true;

    const coordinator = new DesktopRoutineCoordinator({
      db,
      now: () => Date.UTC(2026, 6, 10, 14, 0, 0),
      timezone: "UTC",
      presenceEvaluator: async () => currentPresence,
      onNotification: (notification) => {
        delivered.push(notification);
      },
      dispatchPrompt: () => shouldDispatchSucceed,
    });

    try {
      coordinator.syncMorningBrief(
        { briefEnabled: true, briefTime: "08:00", instructionsByChannel: {} },
        "Generate Morning Brief.",
      );

      // Normal Morning Brief run during screen-sharing is deferred.
      await coordinator.triggerMorningBrief();
      await Promise.resolve();
      expect(delivered).toHaveLength(0);
      expect(coordinator.getPendingNotificationCount()).toBe(1);

      // Failed routine run (urgent) during screen-sharing delivers immediately with masked body.
      shouldDispatchSucceed = false;
      coordinator.upsertRoutine({
        id: "ci-watch",
        title: "CI Watch",
        target: { kind: "auto-hybrid" },
        cronExpression: "0 * * * *",
        timezone: "UTC",
        prompt: "Check CI",
        enabled: true,
        approvalPolicy: "auto",
      });
      await coordinator.runRoutineNow("ci-watch");
      await Promise.resolve();
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.title).toBe("CI Watch");
      expect(delivered[0]?.body).toBe(MASKED_NOTIFICATION_BODY);
      expect(delivered[0]?.urgency).toBe("urgent");

      // Presence returns to at-desk -> tick() flushes the deferred Morning Brief notification.
      currentPresence = {
        state: "at-desk",
        allowProactiveNotification: true,
        suppressVisualPreview: false,
        checkedAt: "2026-07-10T14:20:00.000Z",
      };
      await coordinator.tick(Date.UTC(2026, 6, 10, 14, 20, 0));
      expect(delivered).toHaveLength(2);
      expect(delivered[1]?.title).toBe("Morning Brief");
      expect(coordinator.getPendingNotificationCount()).toBe(0);
    } finally {
      coordinator.stop();
      db.close();
    }
  });
});
