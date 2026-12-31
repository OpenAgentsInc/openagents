/**
 * Tear Effect 4 Concurrent Model & DST Suite (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for OpenAgents Desktop main-process Effect services (`DesktopRoutineRunner`,
 * `DesktopAuthManager`, and `DesktopSessionDb` under `Scope`).
 *
 * Exercises:
 *   - Overlapping `tickEffect` / `handleSystemResumeEffect` / `runNowEffect` scheduling
 *     with zero concurrent overlap per routine (`Semaphore(1)` + `#inFlight` guard)
 *   - Sleep/wake catch-up within `catchUpWindowMs` vs stale overdue advancement
 *   - Zero-token `gateCommand` skip (`skipped-gate` never invokes routine execution)
 *   - Concurrent `DesktopAuthManager.getFreshAccessTokenEffect()` single-flight refresh
 *     deduplication (`Semaphore(1)`)
 *   - Deterministic `Scope` teardown with zero leaked fibers/handles
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RoutineRecord } from "@openagentsinc/app-contracts";
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { DesktopAuthManager } from "./desktopAuth.ts";
import { DesktopRoutineRunner, makeRoutineRunnerScoped } from "./routineRunner.ts";
import { DesktopSecureStore, type SafeStorageCipher } from "./secureStore.ts";
import { type DesktopSessionDb, makeDesktopSessionDbScoped } from "./sessionDb.ts";

export type DesktopMainAction =
  | { readonly op: "tick" }
  | { readonly op: "resumeWake"; readonly advanceMs: number }
  | { readonly op: "runNow"; readonly bypassGate: boolean }
  | { readonly op: "toggleGate"; readonly shouldTrigger: boolean }
  | { readonly op: "refreshToken" }
  | { readonly op: "refreshBurst" }
  | { readonly op: "expireToken" }
  | { readonly op: "scopedShutdown" };

export type DesktopMainReply =
  | { readonly op: "tick"; readonly runCount: number; readonly statuses: readonly string[] }
  | { readonly op: "resumeWake"; readonly runCount: number; readonly statuses: readonly string[] }
  | { readonly op: "runNow"; readonly status: string | null }
  | { readonly op: "toggleGate"; readonly shouldTrigger: boolean }
  | { readonly op: "refreshToken"; readonly token: string | null }
  | { readonly op: "refreshBurst"; readonly tokens: readonly (string | null)[] }
  | { readonly op: "expireToken" }
  | { readonly op: "scopedShutdown"; readonly closed: boolean };

export interface DesktopMainSnapshot {
  readonly peakRoutineConcurrency: number;
  readonly activeRoutineExecutions: number;
  readonly peakRefreshConcurrency: number;
  readonly activeRefreshRequests: number;
  readonly totalRefreshCalls: number;
  readonly maxRefreshesPerEpoch: number;
  readonly executedWithBlockedGate: number;
  readonly totalRunsRecorded: number;
}

interface DesktopMainRef {
  step: number;
  expectedExpiryEpochs: number;
}

const ROUTINE_ID = "rtn-tear-concurrent";
const INITIAL_NOW_MS = Date.UTC(2026, 11, 28, 8, 29, 0);

function makeMemoryCipher(): SafeStorageCipher {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => Buffer.from(plainText, "utf8"),
    decryptString: (encrypted: Buffer) => encrypted.toString("utf8"),
  };
}

class DesktopMainEffectHarness {
  readonly sched: EffectHostScheduler;
  private readonly bypassSingleFlight: boolean;
  private tmpDir = "";
  private scope!: Scope.Closeable;
  private db!: DesktopSessionDb;
  private runner!: DesktopRoutineRunner;
  private store!: DesktopSecureStore;
  private authManager!: DesktopAuthManager;
  private nowMs = INITIAL_NOW_MS;
  private gateShouldTrigger = true;
  private activeRoutineExecutions = 0;
  private peakRoutineConcurrency = 0;
  private activeRefreshRequests = 0;
  private peakRefreshConcurrency = 0;
  private totalRefreshCalls = 0;
  private tokenEpoch = 1;
  private refreshesInCurrentEpoch = 0;
  private maxRefreshesPerEpoch = 0;
  private executedWithBlockedGate = 0;
  private totalRunsRecorded = 0;

  constructor(seed: bigint, bypassSingleFlight: boolean) {
    this.bypassSingleFlight = bypassSingleFlight;
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 8,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: INITIAL_NOW_MS,
      },
    });
  }

  private createAuthManager(): DesktopAuthManager {
    const self = this;
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/auth/refresh")) {
        self.activeRefreshRequests += 1;
        if (self.activeRefreshRequests > self.peakRefreshConcurrency) {
          self.peakRefreshConcurrency = self.activeRefreshRequests;
        }
        self.totalRefreshCalls += 1;
        self.refreshesInCurrentEpoch += 1;
        if (self.refreshesInCurrentEpoch > self.maxRefreshesPerEpoch) {
          self.maxRefreshesPerEpoch = self.refreshesInCurrentEpoch;
        }
        // Yield across microtask turns so concurrent refresh fibers overlap deterministically.
        await Promise.resolve();
        await Promise.resolve();
        self.activeRefreshRequests -= 1;
        return new Response(
          JSON.stringify({
            access_token: `oa_tok_epoch_${self.tokenEpoch}_${self.totalRefreshCalls}`,
            refresh_token: `oa_ref_epoch_${self.tokenEpoch}`,
            expires_in: 3600,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    return new DesktopAuthManager({
      secureStore: self.store,
      fetchImpl: mockFetch,
      requestTimeoutMs: 5_000,
      openExternal: () => undefined,
    });
  }

  private seedNearExpiryAuth(): void {
    this.tokenEpoch += 1;
    this.refreshesInCurrentEpoch = 0;
    this.store.set(
      "openagents.desktop.auth.v1",
      JSON.stringify({
        accessToken: `oa_tok_expiring_${this.tokenEpoch}`,
        refreshToken: `oa_ref_seed_${this.tokenEpoch}`,
        expiresAtMs: Date.now() + 10_000, // Within 2-minute refresh buffer
        session: {
          accountId: "acct_tear",
          email: "tear@openagents.com",
          displayName: "Tear",
          origin: "https://openagents.com",
          signedInAt: new Date(INITIAL_NOW_MS).toISOString(),
        },
      }),
    );
  }

  async open(): Promise<void> {
    const self = this;
    self.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-tear-"));
    self.store = new DesktopSecureStore(
      path.join(self.tmpDir, "secure-store.v1.json"),
      makeMemoryCipher(),
    );
    self.seedNearExpiryAuth();
    self.authManager = self.createAuthManager();

    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make();
        self.db = yield* makeDesktopSessionDbScoped(":memory:").pipe(Scope.provide(self.scope));

        const routine: RoutineRecord = {
          id: ROUTINE_ID,
          title: "Tear Concurrent Pulse",
          target: { kind: "paired-desktop", harness: "psionic-code", cwd: self.tmpDir },
          cronExpression: "*/5 * * * *",
          timezone: "UTC",
          prompt: "Check repo status.",
          gateCommand: "echo delta",
          enabled: true,
          approvalPolicy: "auto",
          nextRunAt: INITIAL_NOW_MS + 60_000,
          updatedAt: INITIAL_NOW_MS,
        };
        self.db.upsertRoutine(routine);

        self.runner = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new DesktopRoutineRunner({
                db: self.db,
                tickIntervalMs: 60_000,
                now: () => self.nowMs,
                executeRoutine: async () => ({ status: "succeeded", summary: "unused" }),
                runGateEffect: () =>
                  labelTask(
                    "routine:gate",
                    Effect.gen(function* () {
                      yield* Effect.yieldNow;
                      return {
                        shouldTrigger: self.gateShouldTrigger,
                        exitCode: self.gateShouldTrigger ? 0 : 1,
                        stdout: self.gateShouldTrigger ? "delta-ready" : "",
                        stderr: "",
                        timedOut: false,
                      };
                    }),
                  ),
                executeRoutineEffect: (_routine, ctx) =>
                  labelTask(
                    "routine:exec",
                    Effect.gen(function* () {
                      self.activeRoutineExecutions += 1;
                      if (self.activeRoutineExecutions > self.peakRoutineConcurrency) {
                        self.peakRoutineConcurrency = self.activeRoutineExecutions;
                      }
                      if (ctx.triggerReason !== "manual" && !ctx.gateOutput) {
                        self.executedWithBlockedGate += 1;
                      }
                      yield* Effect.sleep("2 millis");
                      self.activeRoutineExecutions -= 1;
                      return {
                        status: "succeeded" as const,
                        summary: `done:${ctx.triggerReason}`,
                      };
                    }),
                  ),
                onRunRecorded: () => {
                  self.totalRunsRecorded += 1;
                },
              }),
          ),
          (r) =>
            Effect.sync(() => {
              r.stop();
            }),
        ).pipe(Scope.provide(self.scope));
      }),
    );
  }

  act(action: DesktopMainAction): Promise<DesktopMainReply> {
    const self = this;
    switch (action.op) {
      case "tick":
        return self.sched.run(
          labelTask(
            "desktop:tick",
            Effect.gen(function* () {
              self.nowMs += 5 * 60_000;
              const runs = yield* self.runner.tickEffect(self.nowMs);
              return {
                op: "tick" as const,
                runCount: runs.length,
                statuses: runs.map((r) => r.status),
              };
            }),
          ),
        );

      case "resumeWake":
        return self.sched.run(
          labelTask(
            "desktop:resume",
            Effect.gen(function* () {
              self.nowMs += action.advanceMs;
              const runs = yield* self.runner.handleSystemResumeEffect(self.nowMs);
              return {
                op: "resumeWake" as const,
                runCount: runs.length,
                statuses: runs.map((r) => r.status),
              };
            }),
          ),
        );

      case "runNow":
        return self.sched.run(
          labelTask(
            "desktop:runNow",
            Effect.gen(function* () {
              const run = yield* self.runner.runNowEffect(ROUTINE_ID, {
                bypassGate: action.bypassGate,
              });
              return { op: "runNow" as const, status: run?.status ?? null };
            }),
          ),
        );

      case "toggleGate":
        return self.sched.run(
          Effect.sync(() => {
            self.gateShouldTrigger = action.shouldTrigger;
            return { op: "toggleGate" as const, shouldTrigger: self.gateShouldTrigger };
          }),
        );

      case "expireToken":
        return self.sched.run(
          Effect.sync(() => {
            self.seedNearExpiryAuth();
            return { op: "expireToken" as const };
          }),
        );

      case "refreshToken":
        return self.sched.run(
          labelTask(
            "desktop:refreshToken",
            Effect.gen(function* () {
              const mgr = self.bypassSingleFlight ? self.createAuthManager() : self.authManager;
              const token = yield* mgr.getFreshAccessTokenEffect(false);
              return { op: "refreshToken" as const, token };
            }),
          ),
        );

      case "refreshBurst":
        return self.sched.run(
          labelTask(
            "desktop:refreshBurst",
            Effect.gen(function* () {
              const mgrA = self.bypassSingleFlight ? self.createAuthManager() : self.authManager;
              const mgrB = self.bypassSingleFlight ? self.createAuthManager() : self.authManager;
              const [tokA, tokB] = yield* Effect.all(
                [
                  labelTask("desktop:refresh:a", mgrA.getFreshAccessTokenEffect(false)),
                  labelTask("desktop:refresh:b", mgrB.getFreshAccessTokenEffect(false)),
                ],
                { concurrency: 2 },
              );
              return { op: "refreshBurst" as const, tokens: [tokA, tokB] };
            }),
          ),
        );

      case "scopedShutdown":
        return self.sched.run(
          labelTask(
            "desktop:scopedShutdown",
            Effect.gen(function* () {
              const tempScope = yield* Scope.make();
              const tempDb = yield* makeDesktopSessionDbScoped(":memory:").pipe(
                Scope.provide(tempScope),
              );
              yield* makeRoutineRunnerScoped({
                db: tempDb,
                tickIntervalMs: 50,
                executeRoutine: async () => ({ status: "succeeded" }),
              }).pipe(Scope.provide(tempScope));
              yield* Effect.yieldNow;
              yield* Scope.close(tempScope, Exit.void);
              return { op: "scopedShutdown" as const, closed: true };
            }),
          ),
        );
    }
  }

  observe(): DesktopMainSnapshot {
    return {
      peakRoutineConcurrency: this.peakRoutineConcurrency,
      activeRoutineExecutions: this.activeRoutineExecutions,
      peakRefreshConcurrency: this.peakRefreshConcurrency,
      activeRefreshRequests: this.activeRefreshRequests,
      totalRefreshCalls: this.totalRefreshCalls,
      maxRefreshesPerEpoch: this.maxRefreshesPerEpoch,
      executedWithBlockedGate: this.executedWithBlockedGate,
      totalRunsRecorded: this.totalRunsRecorded,
    };
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void));
    }
    if (this.tmpDir) {
      fs.rmSync(this.tmpDir, { recursive: true, force: true });
      this.tmpDir = "";
    }
  }
}

const desktopMainHost = host<
  DesktopMainEffectHarness,
  DesktopMainAction,
  DesktopMainReply,
  DesktopMainSnapshot
>({
  open: async (ctx) => {
    const h = new DesktopMainEffectHarness(ctx.seed, ctx.bug === "bypass-single-flight");
    await h.open();
    return h;
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close(),
});

export default test<DesktopMainAction, DesktopMainRef, { desktop: typeof desktopMainHost }>({
  id: "desktop-main-effect-services",
  description:
    "Desktop main-process Effect services: routine overlap exclusion, sleep/wake catch-up, gate skip, and single-flight OAuth refresh",
  bug: "bypass-single-flight",
  maxSteps: 12,
  concurrency: 2,
  hosts: { desktop: desktopMainHost },

  state: () => ({
    step: 0,
    expectedExpiryEpochs: 1,
  }),

  choices(): Choice<DesktopMainAction>[] {
    return [
      choice<DesktopMainAction>({ op: "refreshBurst" }, 4),
      choice<DesktopMainAction>({ op: "refreshToken" }, 3),
      choice<DesktopMainAction>({ op: "expireToken" }, 3),
      choice<DesktopMainAction>({ op: "tick" }, 3),
      choice<DesktopMainAction>({ op: "resumeWake", advanceMs: 10 * 60_000 }, 2),
      choice<DesktopMainAction>({ op: "resumeWake", advanceMs: 26 * 60 * 60_000 }, 1),
      choice<DesktopMainAction>({ op: "runNow", bypassGate: false }, 2),
      choice<DesktopMainAction>({ op: "runNow", bypassGate: true }, 2),
      choice<DesktopMainAction>({ op: "toggleGate", shouldTrigger: false }, 1),
      choice<DesktopMainAction>({ op: "toggleGate", shouldTrigger: true }, 1),
      choice<DesktopMainAction>({ op: "scopedShutdown" }, 1),
    ];
  },

  act(w, action) {
    w.state.step += 1;
    if (action.op === "expireToken") {
      w.state.expectedExpiryEpochs += 1;
    }
    w.hosts.desktop.send(action);
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as DesktopMainReply;
    if (sent.action.op === "refreshToken") {
      assert(
        reply.op === "refreshToken" && typeof reply.token === "string" && reply.token.length > 0,
        "refresh-returns-valid-token",
        "single-flight refresh must always return a non-empty access token",
      );
    } else if (sent.action.op === "refreshBurst") {
      assert(
        reply.op === "refreshBurst" &&
          reply.tokens.length === 2 &&
          reply.tokens.every((t) => typeof t === "string" && t.length > 0),
        "refresh-burst-returns-valid-tokens",
        "concurrent single-flight refresh burst must return valid tokens to both callers",
      );
    }
  },

  check(w) {
    const snap = w.snapshots.desktop;
    assert(
      snap.peakRoutineConcurrency <= 1,
      "routine-no-concurrent-overlap",
      `routine executed concurrently (${snap.peakRoutineConcurrency} > 1)`,
    );
    expect(snap.activeRoutineExecutions, "no-leaked-routine-executions").toEqual(0);
    assert(
      snap.peakRefreshConcurrency <= 1,
      "auth-refresh-single-flight",
      `concurrent auth refreshes overlapped (${snap.peakRefreshConcurrency} > 1)`,
    );
    assert(
      snap.maxRefreshesPerEpoch <= 1,
      "auth-refresh-deduplicated-per-epoch",
      `duplicate auth refreshes fired in one expiry epoch (${snap.maxRefreshesPerEpoch} > 1)`,
    );
    expect(snap.activeRefreshRequests, "no-leaked-refresh-requests").toEqual(0);
    expect(snap.executedWithBlockedGate, "gate-skip-never-invokes-llm").toEqual(0);
  },
});
