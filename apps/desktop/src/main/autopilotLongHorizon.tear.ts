/**
 * Tear Long-Horizon Model & DST Suite (`@anomaly/tear/mbt`) for OpenAgents Autopilot:
 * `DesktopAutopilotRuntime` + `DesktopSessionDb` + `DesktopRoutineCoordinator` +
 * `AutopilotNotificationGate`.
 *
 * Exercises multi-day Autopilot reliability invariants:
 *   - Per-harness `knownSessions` isolation across `antigravity`, `maple`, `psionic`, `opencode`
 *   - Immediate `<AUTOPILOT_CONTEXT_UPDATE>` refresh on memory/persona mutation & 15-turn anchor
 *   - Headless routine execution honoring `target.harness` normalization (`psionic-code` -> `psionic`)
 *   - Zero-token `$0` gate skip, execution timeout isolation, and crash/restart in-flight recovery
 *   - Presence-aware notification masking (`screen-sharing`) and deferred queue flushing (`quiet-hours`)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentPersonaRecord,
  MemoryRecord,
  RoutineRecord,
} from "@openagentsinc/app-contracts";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  AutopilotNotificationGate,
  type AutopilotPresenceSnapshot,
  MASKED_NOTIFICATION_BODY,
} from "./autopilotPresence.ts";
import {
  AUTOPILOT_CONTEXT_REFRESH_INTERVAL,
  DesktopAutopilotRuntime,
} from "./autopilotRuntime.ts";
import {
  DesktopRoutineCoordinator,
  normalizeRoutineHarnessId,
} from "./routineBridge.ts";
import { DesktopSessionDb } from "./sessionDb.ts";

type HarnessId = "antigravity" | "maple" | "psionic" | "opencode";
type PresenceMode = "at-desk" | "screen-sharing" | "quiet-hours";

export type AutopilotHorizonAction =
  | { readonly op: "sendTurn"; readonly harness: HarnessId }
  | { readonly op: "addMemory"; readonly label: string }
  | { readonly op: "togglePersona"; readonly pinned: boolean }
  | { readonly op: "tickAdvance"; readonly minutes: number }
  | { readonly op: "runRoutine"; readonly harness: "maple" | "psionic-code" | "antigravity" }
  | { readonly op: "toggleGate"; readonly shouldTrigger: boolean }
  | { readonly op: "setPresence"; readonly mode: PresenceMode }
  | { readonly op: "simulateCrashAndRestart" };

export type AutopilotHorizonReply =
  | {
      readonly op: "sendTurn";
      readonly harness: HarnessId;
      readonly isFirstForHarness: boolean;
      readonly hadIdentityBootstrap: boolean;
      readonly hadContextUpdate: boolean;
      readonly leakedForeignConversation: boolean;
      readonly expectedContextUpdate: boolean;
    }
  | { readonly op: "addMemory"; readonly memoryCount: number }
  | { readonly op: "togglePersona"; readonly pinned: boolean }
  | { readonly op: "tickAdvance"; readonly runsCount: number }
  | {
      readonly op: "runRoutine";
      readonly status: string | null;
      readonly normalizedHarness: string | undefined;
    }
  | { readonly op: "toggleGate"; readonly shouldTrigger: boolean }
  | { readonly op: "setPresence"; readonly mode: PresenceMode; readonly flushedCount: number }
  | { readonly op: "simulateCrashAndRestart"; readonly recoveredCount: number };

export interface AutopilotHorizonSnapshot {
  readonly leakedForeignConversationCount: number;
  readonly missedIdentityBootstrapCount: number;
  readonly missedContextUpdateCount: number;
  readonly unmaskedScreenShareDeliveries: number;
  readonly quietHoursNormalDeliveries: number;
  readonly pendingNotifications: number;
  readonly unrecoveredInFlightCount: number;
  readonly totalRoutinesExecuted: number;
}

interface AutopilotHorizonState {
  step: number;
  memorySeq: number;
}

const INITIAL_NOW_MS = Date.UTC(2026, 11, 29, 9, 0, 0);

class AutopilotHorizonHarness {
  private readonly plantCrossHarnessLeak: boolean;
  private tmpDir = "";
  private dbPath = "";
  private db!: DesktopSessionDb;
  private runtime!: DesktopAutopilotRuntime;
  private gate!: AutopilotNotificationGate;
  private coordinator!: DesktopRoutineCoordinator;

  private nowMs = INITIAL_NOW_MS;
  private gateShouldTrigger = true;
  private presenceMode: PresenceMode = "at-desk";
  private memories: MemoryRecord[] = [];
  private personaPinned = false;
  private activeConversationId: string | undefined = undefined;
  private activeConversationOwner: HarnessId | undefined = undefined;
  private seenHarnesses = new Set<HarnessId>();
  private lastHashByHarness = new Map<HarnessId, string>();
  private turnCountByHarness = new Map<HarnessId, number>();

  private leakedForeignConversationCount = 0;
  private missedIdentityBootstrapCount = 0;
  private missedContextUpdateCount = 0;
  private unmaskedScreenShareDeliveries = 0;
  private quietHoursNormalDeliveries = 0;
  private unrecoveredInFlightCount = 0;
  private totalRoutinesExecuted = 0;

  constructor(plantCrossHarnessLeak: boolean) {
    this.plantCrossHarnessLeak = plantCrossHarnessLeak;
  }

  private getPersonas(): readonly AgentPersonaRecord[] {
    if (!this.personaPinned) return [];
    return [
      {
        id: "persona-chief",
        name: "Chief of Staff",
        role: "Executive operator",
        instructions: "Keep updates crisp and action-oriented.",
        icon: "sparkles",
        accentColor: "#ffffff",
        allowedConnectors: [],
        skillIds: [],
        pinned: true,
        updatedAt: this.nowMs,
      },
    ];
  }

  private currentPresence(): AutopilotPresenceSnapshot {
    const iso = new Date(this.nowMs).toISOString();
    if (this.presenceMode === "screen-sharing") {
      return {
        state: "screen-sharing",
        allowProactiveNotification: true,
        suppressVisualPreview: true,
        checkedAt: iso,
      };
    }
    if (this.presenceMode === "quiet-hours") {
      return {
        state: "quiet-hours",
        allowProactiveNotification: false,
        suppressVisualPreview: false,
        checkedAt: iso,
      };
    }
    return {
      state: "at-desk",
      allowProactiveNotification: true,
      suppressVisualPreview: false,
      checkedAt: iso,
    };
  }

  private buildCoordinator(): DesktopRoutineCoordinator {
    const self = this;
    return new DesktopRoutineCoordinator({
      db: self.db,
      now: () => self.nowMs,
      notificationGate: self.gate,
      presenceEvaluator: async () => self.currentPresence(),
      runGate: async () => ({
        shouldTrigger: self.gateShouldTrigger,
        exitCode: self.gateShouldTrigger ? 0 : 1,
        stdout: self.gateShouldTrigger ? "delta" : "",
        stderr: "",
        timedOut: false,
      }),
      executeRoutineTurn: async (_prompt, routine) => {
        self.totalRoutinesExecuted += 1;
        const harness =
          routine.target.kind === "paired-desktop"
            ? normalizeRoutineHarnessId(routine.target.harness)
            : "antigravity";
        return {
          status: "succeeded",
          threadId: "autopilot-main",
          summary: `ran:${harness ?? "antigravity"}`,
        };
      },
      onNotification: (notification, presence) => {
        if (presence.state === "screen-sharing" && notification.body !== MASKED_NOTIFICATION_BODY) {
          self.unmaskedScreenShareDeliveries += 1;
        }
        if (presence.state === "quiet-hours" && notification.urgency === "normal") {
          self.quietHoursNormalDeliveries += 1;
        }
      },
    });
  }

  async open(): Promise<void> {
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-autopilot-horizon-tear-"));
    this.dbPath = path.join(this.tmpDir, "session.sqlite");
    this.db = new DesktopSessionDb(this.dbPath);
    this.runtime = new DesktopAutopilotRuntime(this.tmpDir);
    this.gate = new AutopilotNotificationGate();
    this.coordinator = this.buildCoordinator();

    const baseRoutine: RoutineRecord = {
      id: "rtn-horizon-pulse",
      title: "Horizon Pulse",
      personaId: "autopilot",
      target: { kind: "paired-desktop", harness: "maple", cwd: this.tmpDir },
      cronExpression: "*/15 * * * *",
      timezone: "UTC",
      prompt: "Check workspace.",
      gateCommand: "echo ok",
      enabled: true,
      approvalPolicy: "auto",
      nextRunAt: INITIAL_NOW_MS + 15 * 60_000,
      updatedAt: INITIAL_NOW_MS,
    };
    this.db.upsertRoutine(baseRoutine);
  }

  async act(action: AutopilotHorizonAction): Promise<AutopilotHorizonReply> {
    switch (action.op) {
      case "sendTurn": {
        const personas = this.getPersonas();
        const currentHash = this.runtime.computeContextHash(this.memories, personas);
        const passedConvId = this.activeConversationId;
        const isKnown = this.plantCrossHarnessLeak
          ? Boolean(passedConvId)
          : this.runtime.hasKnownSession(passedConvId, action.harness);
        const effectiveConvId = isKnown ? passedConvId : undefined;
        const leakedForeignConversation = Boolean(
          effectiveConvId &&
            this.activeConversationOwner &&
            this.activeConversationOwner !== action.harness,
        );
        if (leakedForeignConversation) {
          this.leakedForeignConversationCount += 1;
        }

        const isFirstForHarness = !effectiveConvId;
        const wirePrompt = this.runtime.buildWirePrompt(
          `status check for ${action.harness}`,
          isFirstForHarness,
          this.memories,
          personas,
          { agentId: action.harness, conversationId: effectiveConvId },
        );

        const hadIdentityBootstrap = wirePrompt.includes("<AUTOPILOT_IDENTITY>");
        const hadContextUpdate = wirePrompt.includes("<AUTOPILOT_CONTEXT_UPDATE>");

        const prevHash = this.lastHashByHarness.get(action.harness);
        const nextTurnNum = isFirstForHarness
          ? 1
          : (this.turnCountByHarness.get(action.harness) ?? 1) + 1;
        const expectedContextUpdate =
          !isFirstForHarness &&
          prevHash !== undefined &&
          (prevHash !== currentHash || nextTurnNum % AUTOPILOT_CONTEXT_REFRESH_INTERVAL === 0);

        if (!this.seenHarnesses.has(action.harness) && !hadIdentityBootstrap) {
          this.missedIdentityBootstrapCount += 1;
        }
        if (expectedContextUpdate && !hadContextUpdate) {
          this.missedContextUpdateCount += 1;
        }

        const newConvId = effectiveConvId ?? `conv_${action.harness}_${this.nowMs}`;
        this.runtime.recordKnownSession(newConvId, action.harness, currentHash);
        this.activeConversationId = newConvId;
        this.activeConversationOwner = action.harness;
        this.seenHarnesses.add(action.harness);
        this.lastHashByHarness.set(action.harness, currentHash);
        this.turnCountByHarness.set(action.harness, nextTurnNum);
        this.nowMs += 1_000;

        return {
          op: "sendTurn",
          harness: action.harness,
          isFirstForHarness,
          hadIdentityBootstrap,
          hadContextUpdate,
          leakedForeignConversation,
          expectedContextUpdate,
        };
      }

      case "addMemory": {
        this.nowMs += 1_000;
        this.memories.push({
          id: `mem_${this.memories.length + 1}`,
          text: `Preference ${action.label} at ${this.nowMs}`,
          category: "preference",
          scope: "global",
          source: "explicit",
          updatedAt: this.nowMs,
        });
        return { op: "addMemory", memoryCount: this.memories.length };
      }

      case "togglePersona": {
        this.nowMs += 1_000;
        this.personaPinned = action.pinned;
        return { op: "togglePersona", pinned: this.personaPinned };
      }

      case "tickAdvance": {
        this.nowMs += action.minutes * 60_000;
        const runs = await this.coordinator.tick(this.nowMs);
        return { op: "tickAdvance", runsCount: runs.length };
      }

      case "runRoutine": {
        this.nowMs += 5_000;
        const id = `rtn_${action.harness}`;
        this.coordinator.upsertRoutine({
          id,
          title: `Routine ${action.harness}`,
          target: { kind: "paired-desktop", harness: action.harness, cwd: this.tmpDir },
          cronExpression: "0 * * * *",
          timezone: "UTC",
          prompt: "Check status.",
          enabled: true,
          approvalPolicy: "auto",
        });
        const run = await this.coordinator.runRoutineNow(id, { bypassGate: true });
        return {
          op: "runRoutine",
          status: run?.status ?? null,
          normalizedHarness: normalizeRoutineHarnessId(action.harness),
        };
      }

      case "toggleGate": {
        this.gateShouldTrigger = action.shouldTrigger;
        return { op: "toggleGate", shouldTrigger: this.gateShouldTrigger };
      }

      case "setPresence": {
        this.presenceMode = action.mode;
        const flushed = await this.coordinator.flushDeferredNotifications();
        return { op: "setPresence", mode: action.mode, flushedCount: flushed.length };
      }

      case "simulateCrashAndRestart": {
        this.nowMs += 2_000;
        const crashedRunId = `run_crash_${this.nowMs}`;
        this.db.recordInFlightRoutineRun(crashedRunId, "rtn-horizon-pulse", this.nowMs - 1_000);
        this.coordinator.stop();
        this.db.close();

        // Reopen persisted SQLite + runtime cleanly and verify startup recovery.
        this.db = new DesktopSessionDb(this.dbPath);
        this.runtime = new DesktopAutopilotRuntime(this.tmpDir);
        const recovered = this.db.recoverInterruptedRoutineRuns(this.nowMs);
        const stillInFlight = this.db.recoverInterruptedRoutineRuns(this.nowMs + 1);
        if (recovered.length !== 1 || stillInFlight.length !== 0) {
          this.unrecoveredInFlightCount += 1;
        }
        this.coordinator = this.buildCoordinator();
        return { op: "simulateCrashAndRestart", recoveredCount: recovered.length };
      }
    }
  }

  observe(): AutopilotHorizonSnapshot {
    return {
      leakedForeignConversationCount: this.leakedForeignConversationCount,
      missedIdentityBootstrapCount: this.missedIdentityBootstrapCount,
      missedContextUpdateCount: this.missedContextUpdateCount,
      unmaskedScreenShareDeliveries: this.unmaskedScreenShareDeliveries,
      quietHoursNormalDeliveries: this.quietHoursNormalDeliveries,
      pendingNotifications: this.coordinator.getPendingNotificationCount(),
      unrecoveredInFlightCount: this.unrecoveredInFlightCount,
      totalRoutinesExecuted: this.totalRoutinesExecuted,
    };
  }

  async close(): Promise<void> {
    this.coordinator?.stop();
    this.db?.close();
    if (this.tmpDir) {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      this.tmpDir = "";
    }
  }
}

const autopilotHorizonHost = host<
  AutopilotHorizonHarness,
  AutopilotHorizonAction,
  AutopilotHorizonReply,
  AutopilotHorizonSnapshot
>({
  open: async (ctx) => {
    const h = new AutopilotHorizonHarness(ctx.bug === "cross-harness-session-leak");
    await h.open();
    return h;
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
});

export default test<
  AutopilotHorizonAction,
  AutopilotHorizonState,
  { autopilot: typeof autopilotHorizonHost }
>({
  id: "autopilot-long-horizon",
  description:
    "Long-horizon Autopilot model: per-harness session isolation, context drift refresh, crash recovery, and presence-gated notifications",
  bug: "cross-harness-session-leak",
  maxSteps: 16,
  hosts: { autopilot: autopilotHorizonHost },

  state: () => ({ step: 0, memorySeq: 0 }),

  choices(w): Choice<AutopilotHorizonAction>[] {
    return [
      choice<AutopilotHorizonAction>({ op: "sendTurn", harness: "antigravity" }, 3),
      choice<AutopilotHorizonAction>({ op: "sendTurn", harness: "maple" }, 3),
      choice<AutopilotHorizonAction>({ op: "sendTurn", harness: "psionic" }, 3),
      choice<AutopilotHorizonAction>({ op: "sendTurn", harness: "opencode" }, 2),
      choice<AutopilotHorizonAction>({ op: "addMemory", label: `m${w.state.memorySeq + 1}` }, 2),
      choice<AutopilotHorizonAction>({ op: "togglePersona", pinned: true }, 1),
      choice<AutopilotHorizonAction>({ op: "togglePersona", pinned: false }, 1),
      choice<AutopilotHorizonAction>({ op: "tickAdvance", minutes: 15 }, 3),
      choice<AutopilotHorizonAction>({ op: "runRoutine", harness: "maple" }, 2),
      choice<AutopilotHorizonAction>({ op: "runRoutine", harness: "psionic-code" }, 2),
      choice<AutopilotHorizonAction>({ op: "toggleGate", shouldTrigger: false }, 1),
      choice<AutopilotHorizonAction>({ op: "toggleGate", shouldTrigger: true }, 1),
      choice<AutopilotHorizonAction>({ op: "setPresence", mode: "quiet-hours" }, 1),
      choice<AutopilotHorizonAction>({ op: "setPresence", mode: "screen-sharing" }, 1),
      choice<AutopilotHorizonAction>({ op: "setPresence", mode: "at-desk" }, 2),
      choice<AutopilotHorizonAction>({ op: "simulateCrashAndRestart" }, 2),
    ];
  },

  act(w, action) {
    w.state.step += 1;
    if (action.op === "addMemory") w.state.memorySeq += 1;
    w.hosts.autopilot.send(action);
  },

  reply(_w, _sent, rawReply) {
    const reply = rawReply as AutopilotHorizonReply;
    if (reply.op === "sendTurn") {
      assert(
        !reply.leakedForeignConversation,
        "no-cross-harness-conversation-leak",
        `foreign conversationId leaked into ${reply.harness}`,
      );
      if (reply.expectedContextUpdate) {
        assert(
          reply.hadContextUpdate,
          "context-update-emitted-on-drift",
          `missing <AUTOPILOT_CONTEXT_UPDATE> on ${reply.harness}`,
        );
      }
    } else if (reply.op === "runRoutine") {
      expect(reply.status, "headless-routine-succeeded").toEqual("succeeded");
      assert(
        reply.normalizedHarness !== "psionic-code",
        "routine-harness-normalized",
        "psionic-code must normalize to psionic",
      );
    } else if (reply.op === "simulateCrashAndRestart") {
      expect(reply.recoveredCount, "crash-recovery-marks-inflight-failed").toEqual(1);
    }
  },

  check(w) {
    const snap = w.snapshots.autopilot;
    expect(snap.leakedForeignConversationCount, "zero-foreign-conv-leaks").toEqual(0);
    expect(snap.missedIdentityBootstrapCount, "zero-missed-identity-bootstraps").toEqual(0);
    expect(snap.missedContextUpdateCount, "zero-missed-context-updates").toEqual(0);
    expect(snap.unmaskedScreenShareDeliveries, "screen-share-notifications-masked").toEqual(0);
    expect(snap.quietHoursNormalDeliveries, "quiet-hours-defers-normal-notifications").toEqual(0);
    expect(snap.unrecoveredInFlightCount, "zero-unrecovered-inflight-runs").toEqual(0);
  },
});
