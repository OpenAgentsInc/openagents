import { Ref } from "@confect/core";
import { RegisteredConvexFunction } from "@confect/server";
import workpoolTest from "@convex-dev/workpool/test";
import { describe, expect, it } from "@effect/vitest";
import { convexTest } from "convex-test";
import type { UserIdentity } from "convex/server";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vitest";
import convexSchema from "../../confect/_generated/convexSchema";
import refs from "../../confect/_generated/refs";
import confectSchema from "../../confect/_generated/schema";
import { DatabaseWriter } from "../../confect/_generated/services";
import crons from "../../confect/crons";
import {
  computeNextCronRunMs as confectComputeNextCronRunMs,
  inferCronFromScheduleLabel as confectInferCronFromScheduleLabel,
  normalizeTimezone as confectNormalizeTimezone,
  validateCronExpression as confectValidateCronExpression,
} from "../../confect/shared/cron";
import {
  DEFAULT_ROUTINE_MISFIRE_WINDOW_MS,
  ROUTINE_EXECUTION_LEASE_MS,
} from "../../confect/shared/schemas";
import {
  computeNextCronRunMs,
  inferCronFromScheduleLabel,
  normalizeTimezone,
  validateCronExpression,
} from "@openagentsinc/shared/cron-schedule.ts";

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*",
  ]),
  "../../convex/_generated/api.js": async () => ({}),
};

const aliceIdentity: Partial<UserIdentity> = {
  subject: "acct_alice_cron",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_cron",
  tokenIdentifier: "https://openagents.com|acct_alice_cron",
};

const makeWorkpoolConfectHarness = () => {
  const t = convexTest(convexSchema, confectModules);
  workpoolTest.register(t, "workpool");

  const wrap = (tc: ReturnType<typeof t.withIdentity> | typeof t) => ({
    query: <Q extends Ref.AnyQuery>(ref: Q, ...args: Ref.OptionalArgs<Q>) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<Q>,
        (fnRef, encodedArgs) =>
          (tc.query as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
    mutation: <M extends Ref.AnyMutation>(
      ref: M,
      ...args: Ref.OptionalArgs<M>
    ) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<M>,
        (fnRef, encodedArgs) =>
          (tc.mutation as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
    action: <A extends Ref.AnyAction>(ref: A, ...args: Ref.OptionalArgs<A>) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<A>,
        (fnRef, encodedArgs) =>
          (tc.action as (fn: unknown, a: unknown) => Promise<unknown>)(
            fnRef,
            encodedArgs,
          ),
      ),
    run: <A>(
      handler: Effect.Effect<
        A,
        never,
        RegisteredConvexFunction.MutationServices<typeof confectSchema>
      >,
    ) =>
      Effect.promise(() =>
        t.run((mutationCtx) =>
          Effect.runPromise(
            handler.pipe(
              Effect.provide(
                RegisteredConvexFunction.mutationLayer(
                  confectSchema,
                  mutationCtx,
                ),
              ),
            ),
          ),
        ),
      ),
    finishAllScheduledFunctions: (advanceTimers: () => void) =>
      Effect.promise(() => t.finishAllScheduledFunctions(advanceTimers)),
  });

  return {
    ...wrap(t),
    withIdentity: (id: Partial<UserIdentity>) => wrap(t.withIdentity(id)),
    raw: t,
  };
};

describe("Cron Schedule Engine — src/shared/cron-schedule.ts & confect/shared/cron.ts", () => {
  it("validates standard 5-field cron syntax, ranges, steps, lists, named months/weekdays, and Sunday 0/7", () => {
    const everyMin = validateCronExpression("* * * * *");
    expect(everyMin.ok).toBe(true);
    if (everyMin.ok) {
      expect(everyMin.fields.minutes).toHaveLength(60);
      expect(everyMin.fields.hours).toHaveLength(24);
      expect(everyMin.fields.daysOfMonth).toHaveLength(31);
      expect(everyMin.fields.months).toHaveLength(12);
      expect(everyMin.fields.daysOfWeek).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(everyMin.fields.dayOfMonthWildcard).toBe(true);
      expect(everyMin.fields.dayOfWeekWildcard).toBe(true);
    }

    const every15 = validateCronExpression("*/15 * * * *");
    expect(every15.ok).toBe(true);
    if (every15.ok) {
      expect(every15.fields.minutes).toEqual([0, 15, 30, 45]);
    }

    const weekdays = validateCronExpression("0 9 * * 1-5");
    expect(weekdays.ok).toBe(true);
    if (weekdays.ok) {
      expect(weekdays.fields.minutes).toEqual([0]);
      expect(weekdays.fields.hours).toEqual([9]);
      expect(weekdays.fields.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
      expect(weekdays.fields.dayOfMonthWildcard).toBe(true);
      expect(weekdays.fields.dayOfWeekWildcard).toBe(false);
    }

    const named = validateCronExpression("5-35/10 8,16 1,15 JAN-DEC/3 MON-FRI");
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.fields.minutes).toEqual([5, 15, 25, 35]);
      expect(named.fields.hours).toEqual([8, 16]);
      expect(named.fields.daysOfMonth).toEqual([1, 15]);
      expect(named.fields.months).toEqual([1, 4, 7, 10]);
      expect(named.fields.daysOfWeek).toEqual([1, 2, 3, 4, 5]);
      expect(named.fields.dayOfMonthWildcard).toBe(false);
      expect(named.fields.dayOfWeekWildcard).toBe(false);
    }

    const sun0 = validateCronExpression("0 9 * * 0");
    const sun7 = validateCronExpression("0 9 * * 7");
    const sunName = validateCronExpression("0 9 * * sun");
    const friToSunNum = validateCronExpression("0 9 * * 5-7");
    const friToSunNamed = validateCronExpression("0 9 * * FRI-SUN");
    expect(sun0.ok && sun0.fields.daysOfWeek).toEqual([0]);
    expect(sun7.ok && sun7.fields.daysOfWeek).toEqual([0]);
    expect(sunName.ok && sunName.fields.daysOfWeek).toEqual([0]);
    expect(friToSunNum.ok && friToSunNum.fields.daysOfWeek).toEqual([0, 5, 6]);
    expect(friToSunNamed.ok && friToSunNamed.fields.daysOfWeek).toEqual([
      0, 5, 6,
    ]);
  });

  it("rejects invalid cron expressions with descriptive errors", () => {
    const invalidCases = [
      "",
      "   ",
      "* * *",
      "* * * * * *",
      "60 * * * *",
      "* 24 * * *",
      "* * 0 * *",
      "* * 32 * *",
      "* * * 0 *",
      "* * * 13 *",
      "* * * * 8",
      "*/0 * * * *",
      "*/-5 * * * *",
      "*/abc * * * *",
      "1/2/3 * * * *",
      "10-5 * * * *",
      "* * * DEC-JAN *",
      "1,,2 * * * *",
      ",1 * * * *",
      "1, * * * *",
      "foo * * * *",
      "* * ? * *",
      "-1 * * * *",
    ];

    for (const expr of invalidCases) {
      const res = validateCronExpression(expr);
      expect(res.ok, `Expected "${expr}" to fail validation`).toBe(false);
      expect(computeNextCronRunMs(expr, "UTC", Date.UTC(2025, 0, 1))).toBeNull();
    }
  });

  it("computes accurate next runs in UTC across minute, step, weekday, monthly, leap-year, and DOM/DOW OR semantics", () => {
    expect(
      computeNextCronRunMs("* * * * *", "UTC", Date.UTC(2025, 0, 15, 10, 0, 0, 0)),
    ).toBe(Date.UTC(2025, 0, 15, 10, 1, 0, 0));
    expect(
      computeNextCronRunMs(
        "* * * * *",
        "UTC",
        Date.UTC(2025, 0, 15, 10, 0, 42, 500),
      ),
    ).toBe(Date.UTC(2025, 0, 15, 10, 1, 0, 0));

    expect(
      computeNextCronRunMs("*/15 * * * *", "UTC", Date.UTC(2025, 0, 15, 10, 0)),
    ).toBe(Date.UTC(2025, 0, 15, 10, 15));
    expect(
      computeNextCronRunMs("*/15 * * * *", "UTC", Date.UTC(2025, 0, 15, 10, 45)),
    ).toBe(Date.UTC(2025, 0, 15, 11, 0));

    expect(
      computeNextCronRunMs("0 9 * * 1-5", "UTC", Date.UTC(2025, 0, 17, 9, 0)),
    ).toBe(Date.UTC(2025, 0, 20, 9, 0));
    expect(
      computeNextCronRunMs(
        "0 9 * * MON-FRI",
        "UTC",
        Date.UTC(2025, 0, 17, 9, 0),
      ),
    ).toBe(Date.UTC(2025, 0, 20, 9, 0));

    expect(
      computeNextCronRunMs("30 14 1 * *", "UTC", Date.UTC(2025, 11, 1, 14, 30)),
    ).toBe(Date.UTC(2026, 0, 1, 14, 30));

    expect(
      computeNextCronRunMs("0 0 29 2 *", "UTC", Date.UTC(2024, 1, 28, 23, 59)),
    ).toBe(Date.UTC(2024, 1, 29, 0, 0));
    expect(
      computeNextCronRunMs("0 0 29 2 *", "UTC", Date.UTC(2024, 1, 29, 0, 0)),
    ).toBe(Date.UTC(2028, 1, 29, 0, 0));

    expect(
      computeNextCronRunMs("0 0 31 2 *", "UTC", Date.UTC(2025, 0, 1, 0, 0)),
    ).toBeNull();

    const fromSat = Date.UTC(2025, 0, 18, 12, 0);
    expect(computeNextCronRunMs("0 9 * * 0", "UTC", fromSat)).toBe(
      Date.UTC(2025, 0, 19, 9, 0),
    );
    expect(computeNextCronRunMs("0 9 * * 7", "UTC", fromSat)).toBe(
      Date.UTC(2025, 0, 19, 9, 0),
    );

    expect(
      computeNextCronRunMs("0 9 15 * 1", "UTC", Date.UTC(2025, 0, 12, 10, 0)),
    ).toBe(Date.UTC(2025, 0, 13, 9, 0));
    expect(
      computeNextCronRunMs("0 9 15 * 1", "UTC", Date.UTC(2025, 0, 13, 9, 0)),
    ).toBe(Date.UTC(2025, 0, 15, 9, 0));
    expect(
      computeNextCronRunMs("0 9 15 * 1", "UTC", Date.UTC(2025, 0, 15, 9, 0)),
    ).toBe(Date.UTC(2025, 0, 20, 9, 0));
  });

  it("handles IANA timezones, DST spring-forward/fall-back transitions, and invalid timezone fallback to UTC", () => {
    expect(
      computeNextCronRunMs(
        "0 9 * * *",
        "America/Chicago",
        Date.UTC(2025, 0, 15, 14, 0),
      ),
    ).toBe(Date.UTC(2025, 0, 15, 15, 0));

    expect(
      computeNextCronRunMs(
        "0 9 * * *",
        "America/Chicago",
        Date.UTC(2025, 6, 15, 13, 0),
      ),
    ).toBe(Date.UTC(2025, 6, 15, 14, 0));

    const beforeSpring = Date.UTC(2025, 2, 8, 15, 0);
    const afterSpring = computeNextCronRunMs(
      "0 9 * * *",
      "America/Chicago",
      beforeSpring,
    );
    expect(afterSpring).toBe(Date.UTC(2025, 2, 9, 14, 0));
    expect((afterSpring! - beforeSpring) / (60 * 60 * 1000)).toBe(23);

    expect(
      computeNextCronRunMs(
        "30 2 * * *",
        "America/Chicago",
        Date.UTC(2025, 2, 9, 7, 0),
      ),
    ).toBe(Date.UTC(2025, 2, 10, 7, 30));

    const beforeFall = Date.UTC(2025, 10, 1, 14, 0);
    const afterFall = computeNextCronRunMs(
      "0 9 * * *",
      "America/Chicago",
      beforeFall,
    );
    expect(afterFall).toBe(Date.UTC(2025, 10, 2, 15, 0));
    expect((afterFall! - beforeFall) / (60 * 60 * 1000)).toBe(25);

    expect(
      computeNextCronRunMs(
        "0 8 * * *",
        "America/Los_Angeles",
        Date.UTC(2025, 0, 15, 15, 0),
      ),
    ).toBe(Date.UTC(2025, 0, 15, 16, 0));
    expect(
      computeNextCronRunMs(
        "0 8 * * *",
        "America/Los_Angeles",
        Date.UTC(2025, 6, 15, 14, 0),
      ),
    ).toBe(Date.UTC(2025, 6, 15, 15, 0));

    expect(normalizeTimezone("Mars/Olympus_Mons")).toBe("UTC");
    expect(normalizeTimezone("")).toBe("UTC");
    expect(normalizeTimezone(undefined)).toBe("UTC");
    expect(
      computeNextCronRunMs(
        "0 9 * * *",
        "Invalid/Zone",
        Date.UTC(2025, 0, 15, 8, 0),
      ),
    ).toBe(Date.UTC(2025, 0, 15, 9, 0));
  });

  it("infers cron expressions from natural-language schedule descriptions", () => {
    expect(inferCronFromScheduleLabel("every 15 minutes")).toEqual({
      cronExpression: "*/15 * * * *",
      scheduleLabel: "Every 15 minutes",
    });
    expect(inferCronFromScheduleLabel("every minute")).toEqual({
      cronExpression: "* * * * *",
      scheduleLabel: "Every minute",
    });
    expect(inferCronFromScheduleLabel("hourly")).toEqual({
      cronExpression: "0 * * * *",
      scheduleLabel: "Every hour",
    });
    expect(inferCronFromScheduleLabel("every 4 hours")).toEqual({
      cronExpression: "0 */4 * * *",
      scheduleLabel: "Every 4 hours",
    });
    expect(inferCronFromScheduleLabel("weekdays at 9am")).toEqual({
      cronExpression: "0 9 * * 1-5",
      scheduleLabel: "Weekdays at 9:00 AM",
    });
    expect(inferCronFromScheduleLabel("weekly on monday at 8:30am")).toEqual({
      cronExpression: "30 8 * * 1",
      scheduleLabel: "Mondays at 8:30 AM",
    });
    expect(inferCronFromScheduleLabel("daily at 9:00 AM")).toEqual({
      cronExpression: "0 9 * * *",
      scheduleLabel: "Daily at 9:00 AM",
    });
    expect(inferCronFromScheduleLabel("weekends at 10:15 PM")).toEqual({
      cronExpression: "15 22 * * 0,6",
      scheduleLabel: "Weekends at 10:15 PM",
    });
    expect(inferCronFromScheduleLabel("monthly on the 15th at 14:30")).toEqual({
      cronExpression: "30 14 15 * *",
      scheduleLabel: "Monthly on day 15 at 2:30 PM",
    });
    expect(inferCronFromScheduleLabel("daily at midnight")).toEqual({
      cronExpression: "0 0 * * *",
      scheduleLabel: "Daily at 12:00 AM",
    });
    expect(inferCronFromScheduleLabel("*/10 * * * *")).toEqual({
      cronExpression: "*/10 * * * *",
      scheduleLabel: "*/10 * * * *",
    });
  });

  it("keeps src/shared/cron-schedule.ts and confect/shared/cron.ts 100% identical", () => {
    const expressions = [
      "* * * * *",
      "*/15 * * * *",
      "0 9 * * 1-5",
      "30 14 1 * *",
      "0 0 29 2 *",
      "0 9 15 * 1",
      "0 9 * JAN,JUN MON-FRI",
      "0 9 * * 7",
      "0 0 31 2 *",
      "invalid cron",
    ];
    const zones = ["UTC", "America/Chicago", "America/Los_Angeles", "Bad/TZ"];
    const baseMs = Date.UTC(2025, 2, 8, 15, 0);

    for (const expr of expressions) {
      expect(confectValidateCronExpression(expr)).toEqual(
        validateCronExpression(expr),
      );
      for (const tz of zones) {
        expect(confectNormalizeTimezone(tz)).toBe(normalizeTimezone(tz));
        expect(confectComputeNextCronRunMs(expr, tz, baseMs)).toBe(
          computeNextCronRunMs(expr, tz, baseMs),
        );
      }
    }

    const labels = [
      "every 15 minutes",
      "hourly",
      "weekdays at 9am",
      "weekly on monday at 8:30am",
      "daily at 9:00 AM",
      "monthly on the 1st at 6pm",
      "every 3 hours",
    ];
    for (const label of labels) {
      expect(confectInferCronFromScheduleLabel(label)).toEqual(
        inferCronFromScheduleLabel(label),
      );
    }
  });
});

describe("Confect Durable Project Routines — routineRuns Ledger, Workpool, Misfire/Overlap & Lease Watchdog", () => {
  it("registers a 1-minute interval cron job for dispatchDueRoutinesInternal", () => {
    const job = crons.cronJobs["dispatch due project routines"];
    expect(job).toBeDefined();
    expect(crons.convexCronJobs.crons["dispatch due project routines"]).toEqual(
      expect.objectContaining({
        name: "projectWorkspace:dispatchDueRoutinesInternal",
        schedule: { type: "interval", minutes: 1 },
      }),
    );
  });

  it.effect(
    "evaluates exact cron + IANA timezone firing with TestClock, skips paused/archived/disabled projects, enqueues via @convex-dev/workpool, and records receipts without leaking secrets",
    () =>
      Effect.gen(function* () {
        const harness = makeWorkpoolConfectHarness();
        const alice = harness.withIdentity(aliceIdentity);
        const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
        const prevBaseUrl = process.env["OA_APP_BASE_URL"];
        const origFetch = globalThis.fetch;

        // 2025-01-15 14:58:00 UTC = 08:58:00 CST in America/Chicago (2m before 09:00 CST)
        const startMs = Date.UTC(2025, 0, 15, 14, 58, 0);
        vi.useFakeTimers({
          toFake: [
            "Date",
            "setTimeout",
            "clearTimeout",
            "setInterval",
            "clearInterval",
          ],
        });
        vi.setSystemTime(startMs);
        yield* TestClock.setTime(startMs);

        try {
          const activeProj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Active Cron Project",
            githubRepo: "OpenAgentsInc/openagents.com",
          });
          const pausedProj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Paused Cron Project",
            githubRepo: "OpenAgentsInc/openagents",
            paused: true,
          });
          const archivedProj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Archived Cron Project",
            githubRepo: "OpenAgentsInc/SPLICEBOTS",
          });
          yield* alice.mutation(refs.public.projects.setArchived, {
            projectId: archivedProj.projectId,
            archived: true,
          });

          // 1. Create a routine at 09:00 America/Chicago (15:00 UTC in Jan winter CST)
          const chicagoRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: activeProj.projectId,
              name: "Chicago Morning Sweep",
              scheduleLabel: "Daily at 9:00 AM",
              cronExpression: "0 9 * * *",
              timezone: "America/Chicago",
              prompt: "Audit overnight CI and PRs",
              misfireWindowMs: DEFAULT_ROUTINE_MISFIRE_WINDOW_MS,
              overlapPolicy: "skip_if_running",
              maxRetries: 3,
            },
          );
          expect(chicagoRoutine.nextRunMs).toBe(Date.UTC(2025, 0, 15, 15, 0, 0));
          expect(chicagoRoutine.misfireWindowMs).toBe(900_000);
          expect(chicagoRoutine.overlapPolicy).toBe("skip_if_running");
          expect(chicagoRoutine.maxRetries).toBe(3);

          // Seed paused, archived, and disabled routines that are ALREADY due at startMs
          yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
            projectId: activeProj.projectId,
            name: "Disabled Routine",
            cronExpression: "*/15 * * * *",
            timezone: "UTC",
            prompt: "Never runs",
            enabled: false,
            nextRunMs: startMs - 60_000,
          });
          yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
            projectId: pausedProj.projectId,
            name: "Paused Project Routine",
            cronExpression: "*/15 * * * *",
            timezone: "UTC",
            prompt: "Skipped while paused",
            enabled: true,
            nextRunMs: startMs - 60_000,
          });
          yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
            projectId: archivedProj.projectId,
            name: "Archived Project Routine",
            cronExpression: "*/15 * * * *",
            timezone: "UTC",
            prompt: "Skipped while archived",
            enabled: true,
            nextRunMs: startMs - 60_000,
          });

          // Tick at 14:58 UTC (before 09:00 CST = 15:00 UTC): nothing due for active project
          const beforeDueNow = yield* Clock.currentTimeMillis;
          const beforeDueRes = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: beforeDueNow, retryInitialBackoffMs: 10 },
          );
          expect(beforeDueRes.claimed).toBe(0);
          expect(beforeDueRes.enqueued).toBe(0);

          // Advance TestClock & system clock 2 minutes -> exact 15:00:00 UTC (09:00 CST)
          yield* TestClock.adjust(Duration.minutes(2));
          const exactSlotUtc = yield* Clock.currentTimeMillis;
          expect(exactSlotUtc).toBe(Date.UTC(2025, 0, 15, 15, 0, 0));
          vi.setSystemTime(exactSlotUtc);

          const testSecret = "oa_super_secret_workpool_token_42";
          process.env["OA_CONVEX_INTERNAL_SECRET"] = testSecret;
          process.env["OA_APP_BASE_URL"] = "https://preview.openagents.com/";

          const capturedRequests: Array<{
            url: string;
            method: string;
            secretHeader: string;
            idempotencyHeader: string;
            body: Record<string, unknown>;
          }> = [];

          globalThis.fetch = (async (
            input: string | URL | Request,
            init?: RequestInit,
          ) => {
            const headers = new Headers(init?.headers);
            const body = JSON.parse(
              typeof init?.body === "string" ? init.body : "{}",
            ) as Record<string, unknown>;
            capturedRequests.push({
              url: String(input),
              method: init?.method ?? "GET",
              secretHeader: headers.get("x-oa-convex-secret") ?? "",
              idempotencyHeader: headers.get("x-idempotency-key") ?? "",
              body,
            });
            return new Response(
              JSON.stringify({
                ok: true,
                dispatched: 1,
                failed: [],
                results: [
                  {
                    routineId: chicagoRoutine.routineId,
                    conversationId: "thr_chicago_0900",
                  },
                ],
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            );
          }) as typeof fetch;

          const dispatchRes = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: exactSlotUtc, retryInitialBackoffMs: 10 },
          );
          expect(dispatchRes.claimed).toBe(1);
          expect(dispatchRes.enqueued).toBe(1);
          expect(dispatchRes.enqueuedRunIds).toHaveLength(1);

          // Immediately verify transactional ledger insert + nextRunMs advancement BEFORE workpool drains
          const queuedRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            {
              projectId: activeProj.projectId,
              routineId: chicagoRoutine.routineId,
            },
          );
          expect(queuedRuns).toHaveLength(1);
          expect(queuedRuns[0]!.state).toBe("queued");
          expect(queuedRuns[0]!.scheduledSlotUtc).toBe(exactSlotUtc);
          expect(queuedRuns[0]!.idempotencyKey).toBe(
            `${chicagoRoutine.routineId}:${exactSlotUtc}`,
          );
          expect(queuedRuns[0]!.workId).toBeDefined();

          const wsBeforeDrain = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: activeProj.projectId },
          );
          const updatedRoutine = wsBeforeDrain?.routines.find(
            (r) => r.routineId === chicagoRoutine.routineId,
          );
          // Advanced to next day 09:00 CST = 2025-01-16 15:00:00 UTC
          expect(updatedRoutine?.nextRunMs).toBe(Date.UTC(2025, 0, 16, 15, 0, 0));

          // Drain @convex-dev/workpool to execute the enqueued action + onComplete mutation
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          expect(capturedRequests).toHaveLength(1);
          expect(capturedRequests[0]!.url).toBe(
            "https://preview.openagents.com/api/internal/projects/routines/tick",
          );
          expect(capturedRequests[0]!.method).toBe("POST");
          expect(capturedRequests[0]!.secretHeader).toBe(testSecret);
          expect(capturedRequests[0]!.idempotencyHeader).toBe(
            `${chicagoRoutine.routineId}:${exactSlotUtc}`,
          );

          // Verify final routineRuns receipt + routine lastStatus/lastSpawnedConversationId
          const completedRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            {
              projectId: activeProj.projectId,
              routineId: chicagoRoutine.routineId,
            },
          );
          expect(completedRuns).toHaveLength(1);
          expect(completedRuns[0]!.state).toBe("succeeded");
          expect(completedRuns[0]!.attempt).toBe(1);
          expect(completedRuns[0]!.conversationId).toBe("thr_chicago_0900");
          expect(completedRuns[0]!.receiptSummary).toContain("thr_chicago_0900");
          expect(JSON.stringify(completedRuns[0])).not.toContain(testSecret);

          const wsAfterDrain = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: activeProj.projectId },
          );
          const finalRoutine = wsAfterDrain?.routines.find(
            (r) => r.routineId === chicagoRoutine.routineId,
          );
          expect(finalRoutine?.lastStatus).toBe("succeeded");
          expect(finalRoutine?.lastSpawnedConversationId).toBe("thr_chicago_0900");

          // Verify unconfigured secret branch fails gracefully without throwing or posting dead_letter alert
          delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          const nextSlot = Date.UTC(2025, 0, 16, 15, 0, 0);
          vi.setSystemTime(nextSlot);
          const unconfDispatch = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: nextSlot, retryInitialBackoffMs: 10 },
          );
          expect(unconfDispatch.enqueued).toBe(1);
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          const runsAfterUnconf = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            {
              projectId: activeProj.projectId,
              routineId: chicagoRoutine.routineId,
            },
          );
          expect(runsAfterUnconf).toHaveLength(2);
          const unconfRun = runsAfterUnconf.find(
            (r) => r.scheduledSlotUtc === nextSlot,
          );
          expect(unconfRun?.state).toBe("failed");
          expect(unconfRun?.error).toBe("internal_secret_unconfigured");
        } finally {
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });
          vi.useRealTimers();
          globalThis.fetch = origFetch;
          if (prevSecret === undefined) {
            delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          } else {
            process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
          }
          if (prevBaseUrl === undefined) {
            delete process.env["OA_APP_BASE_URL"];
          } else {
            process.env["OA_APP_BASE_URL"] = prevBaseUrl;
          }
        }
      }),
  );

  it.effect(
    "guarantees zero duplicate runs on double-tick and restart/nextRunMs replay via routineRuns.by_idempotencyKey",
    () =>
      Effect.gen(function* () {
        const harness = makeWorkpoolConfectHarness();
        const alice = harness.withIdentity(aliceIdentity);
        const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
        const origFetch = globalThis.fetch;

        const slotUtc = Date.UTC(2025, 5, 10, 14, 0, 0);
        vi.useFakeTimers();
        vi.setSystemTime(slotUtc);

        try {
          process.env["OA_CONVEX_INTERNAL_SECRET"] = "test_secret_idempotent";
          let fetchCalls = 0;
          globalThis.fetch = (async () => {
            fetchCalls += 1;
            return new Response(
              JSON.stringify({
                ok: true,
                dispatched: 1,
                failed: [],
                results: [{ conversationId: `thr_idem_${fetchCalls}` }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }) as typeof fetch;

          const proj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Idempotency Project",
            githubRepo: "OpenAgentsInc/openagents.com",
          });
          const routine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Quarter-Hour Idempotent Routine",
              cronExpression: "*/15 * * * *",
              timezone: "UTC",
              prompt: "Check build status",
              nextRunMs: slotUtc,
            },
          );

          // Tick 1 at exact slotUtc -> enqueues once
          const tick1 = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: slotUtc, retryInitialBackoffMs: 10 },
          );
          expect(tick1.enqueued).toBe(1);
          expect(tick1.deduplicated).toBe(0);

          // Immediate double-tick at same timestamp -> nothing due
          const tick2 = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: slotUtc, retryInitialBackoffMs: 10 },
          );
          expect(tick2.enqueued).toBe(0);
          expect(tick2.claimed).toBe(0);

          // Simulate a backend rollback/replay where nextRunMs is reset back to the SAME slotUtc
          yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
            projectId: proj.projectId,
            routineId: routine.routineId,
            name: routine.name,
            cronExpression: routine.cronExpression,
            timezone: routine.timezone,
            prompt: routine.prompt,
            nextRunMs: slotUtc,
          });

          // Tick 3 sees the existing routineRuns row via by_idempotencyKey and refuses to double-fire
          const tick3 = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: slotUtc + 15_000, retryInitialBackoffMs: 10 },
          );
          expect(tick3.enqueued).toBe(0);
          expect(tick3.deduplicated).toBe(1);

          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          // Fetch fired EXACTLY once and exactly 1 routineRuns ledger row exists for this slot
          expect(fetchCalls).toBe(1);
          const runs = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: routine.routineId },
          );
          expect(runs).toHaveLength(1);
          expect(runs[0]!.idempotencyKey).toBe(`${routine.routineId}:${slotUtc}`);
          expect(runs[0]!.state).toBe("succeeded");

          // Verify nextRunMs was cleanly advanced past slotUtc even after the deduplicated replay
          const ws = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: proj.projectId },
          );
          const doc = ws?.routines.find((r) => r.routineId === routine.routineId);
          expect(doc?.nextRunMs).toBe(Date.UTC(2025, 5, 10, 14, 15, 0));
        } finally {
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });
          vi.useRealTimers();
          globalThis.fetch = origFetch;
          if (prevSecret === undefined) {
            delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          } else {
            process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
          }
        }
      }),
  );

  it.effect(
    "enforces misfire policy: catches up once within misfireWindowMs and records skipped_misfire past window",
    () =>
      Effect.gen(function* () {
        const harness = makeWorkpoolConfectHarness();
        const alice = harness.withIdentity(aliceIdentity);
        const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
        const origFetch = globalThis.fetch;

        const scheduledSlot = Date.UTC(2025, 5, 10, 14, 0, 0);
        vi.useFakeTimers();
        vi.setSystemTime(scheduledSlot);

        try {
          process.env["OA_CONVEX_INTERNAL_SECRET"] = "test_secret_misfire";
          const firedRoutines: Array<string> = [];
          globalThis.fetch = (async (_input, init) => {
            const body = JSON.parse(
              typeof init?.body === "string" ? init.body : "{}",
            ) as { routines: Array<{ routineId: string }> };
            for (const r of body.routines) firedRoutines.push(r.routineId);
            return new Response(
              JSON.stringify({ ok: true, dispatched: 1, failed: [] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }) as typeof fetch;

          const proj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Misfire Policy Project",
            githubRepo: "OpenAgentsInc/openagents.com",
          });

          // Default 15m window: 10 minutes late -> should catch up ONCE
          const catchUpRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Catch-Up Within 15m",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Run hourly check",
              nextRunMs: scheduledSlot,
            },
          );

          // Tight 5m window: 10 minutes late -> should skip as skipped_misfire
          const staleCustomRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Stale Past 5m Window",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Time-sensitive sweep",
              misfireWindowMs: 5 * 60 * 1000,
              nextRunMs: scheduledSlot,
            },
          );

          // Default 15m window: 20 minutes late (scheduled 13:50, now 14:10) -> should skip as skipped_misfire
          const staleDefaultRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Stale Past Default 15m",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Late sweep",
              nextRunMs: scheduledSlot - 10 * 60 * 1000, // 13:50:00Z
            },
          );

          // Advance clock to 14:10:00Z (10m after scheduledSlot, 20m after 13:50:00Z)
          const tickAt1410 = scheduledSlot + 10 * 60 * 1000;
          vi.setSystemTime(tickAt1410);

          const res = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: tickAt1410, retryInitialBackoffMs: 10 },
          );
          expect(res.enqueued).toBe(1);
          expect(res.skippedMisfire).toBe(2);

          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          expect(firedRoutines).toEqual([catchUpRoutine.routineId]);

          const allRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId },
          );
          expect(allRuns).toHaveLength(3);

          const runCatchUp = allRuns.find(
            (r) => r.routineId === catchUpRoutine.routineId,
          );
          const runStaleCustom = allRuns.find(
            (r) => r.routineId === staleCustomRoutine.routineId,
          );
          const runStaleDefault = allRuns.find(
            (r) => r.routineId === staleDefaultRoutine.routineId,
          );
          expect(runCatchUp?.state).toBe("succeeded");
          expect(runCatchUp?.scheduledSlotUtc).toBe(scheduledSlot);
          expect(runStaleCustom?.state).toBe("skipped_misfire");
          expect(runStaleCustom?.error).toBe("misfire_window_exceeded");
          expect(runStaleDefault?.state).toBe("skipped_misfire");
          expect(runStaleDefault?.error).toBe("misfire_window_exceeded");

          // All 3 routines advanced nextRunMs strictly into the future (15:00:00Z)
          const ws = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: proj.projectId },
          );
          for (const r of ws!.routines) {
            expect(r.nextRunMs).toBe(Date.UTC(2025, 5, 10, 15, 0, 0));
          }
          expect(
            ws!.activity.filter((a) => a.action === "routine_skipped"),
          ).toHaveLength(2);
        } finally {
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });
          vi.useRealTimers();
          globalThis.fetch = origFetch;
          if (prevSecret === undefined) {
            delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          } else {
            process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
          }
        }
      }),
  );

  it.effect(
    "enforces overlap policies: skip_if_running (default), queue, and cancel_previous",
    () =>
      Effect.gen(function* () {
        const harness = makeWorkpoolConfectHarness();
        const alice = harness.withIdentity(aliceIdentity);
        const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
        const origFetch = globalThis.fetch;

        const slot1 = Date.UTC(2025, 5, 10, 14, 0, 0);
        const slot2 = Date.UTC(2025, 5, 10, 14, 5, 0);
        vi.useFakeTimers();
        vi.setSystemTime(slot2);

        try {
          process.env["OA_CONVEX_INTERNAL_SECRET"] = "test_secret_overlap";
          const executedKeys: Array<string> = [];
          globalThis.fetch = (async (_input, init) => {
            const body = JSON.parse(
              typeof init?.body === "string" ? init.body : "{}",
            ) as { routines: Array<{ idempotencyKey: string }> };
            for (const r of body.routines) executedKeys.push(r.idempotencyKey);
            return new Response(
              JSON.stringify({ ok: true, dispatched: 1, failed: [] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }) as typeof fetch;

          const proj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Overlap Policy Project",
            githubRepo: "OpenAgentsInc/openagents.com",
          });

          const skipRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Skip Overlap Routine",
              cronExpression: "*/5 * * * *",
              timezone: "UTC",
              prompt: "Skip if active",
              overlapPolicy: "skip_if_running",
              nextRunMs: slot2,
            },
          );
          const queueRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Queue Overlap Routine",
              cronExpression: "*/5 * * * *",
              timezone: "UTC",
              prompt: "Queue behind active",
              overlapPolicy: "queue",
              nextRunMs: slot2,
            },
          );
          const cancelRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Cancel Previous Routine",
              cronExpression: "*/5 * * * *",
              timezone: "UTC",
              prompt: "Cancel prior and run fresh",
              overlapPolicy: "cancel_previous",
              nextRunMs: slot2,
            },
          );

          // Seed an active unexpired `running` run for slot1 on each of the 3 routines
          yield* harness.run(
            Effect.gen(function* () {
              const writer = yield* DatabaseWriter;
              for (const [prefix, rtn] of [
                ["skip", skipRoutine],
                ["queue", queueRoutine],
                ["cancel", cancelRoutine],
              ] as const) {
                yield* writer
                  .table("routineRuns")
                  .insert({
                    runId: `run_active_${prefix}`,
                    routineId: rtn.routineId,
                    projectId: proj.projectId,
                    accountId: "acct_alice_cron",
                    scheduledSlotUtc: slot1,
                    idempotencyKey: `${rtn.routineId}:${slot1}`,
                    state: "running",
                    attempt: 1,
                    maxAttempts: 3,
                    leaseExpiresMs: slot2 + ROUTINE_EXECUTION_LEASE_MS,
                    createdMs: slot1,
                    updatedMs: slot1,
                  })
                  .pipe(Effect.orDie);
              }
            }),
          );

          const res = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: slot2, retryInitialBackoffMs: 10 },
          );
          expect(res.skippedOverlap).toBe(1);
          expect(res.cancelledPrevious).toBe(1);
          expect(res.enqueued).toBe(2); // queueRoutine + cancelRoutine

          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          // Only queueRoutine and cancelRoutine executed slot2
          expect(executedKeys.sort()).toEqual(
            [
              `${queueRoutine.routineId}:${slot2}`,
              `${cancelRoutine.routineId}:${slot2}`,
            ].sort(),
          );

          // 1. skip_if_running: prior run still running, slot2 recorded as skipped_overlap + activity logged
          const skipRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: skipRoutine.routineId },
          );
          expect(skipRuns).toHaveLength(2);
          expect(
            skipRuns.find((r) => r.runId === "run_active_skip")?.state,
          ).toBe("running");
          expect(
            skipRuns.find((r) => r.scheduledSlotUtc === slot2)?.state,
          ).toBe("skipped_overlap");

          // 2. queue: prior run untouched (still running), slot2 succeeded cleanly
          const queueRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: queueRoutine.routineId },
          );
          expect(queueRuns).toHaveLength(2);
          expect(
            queueRuns.find((r) => r.runId === "run_active_queue")?.state,
          ).toBe("running");
          expect(
            queueRuns.find((r) => r.scheduledSlotUtc === slot2)?.state,
          ).toBe("succeeded");

          // 3. cancel_previous: prior run marked failed/cancelled, slot2 succeeded cleanly
          const cancelRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: cancelRoutine.routineId },
          );
          expect(cancelRuns).toHaveLength(2);
          const cancelledPrior = cancelRuns.find(
            (r) => r.runId === "run_active_cancel",
          );
          expect(cancelledPrior?.state).toBe("failed");
          expect(cancelledPrior?.error).toBe("cancelled_by_overlap_policy");
          expect(
            cancelRuns.find((r) => r.scheduledSlotUtc === slot2)?.state,
          ).toBe("succeeded");

          const ws = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: proj.projectId },
          );
          expect(
            ws!.activity.some(
              (a) =>
                a.action === "routine_skipped" &&
                a.summary.includes("Skip Overlap Routine"),
            ),
          ).toBe(true);

          // 4. Live @convex-dev/workpool cancel_previous: enqueued slotA is cancelled BEFORE draining when slotB fires
          for (const rtn of [skipRoutine, queueRoutine, cancelRoutine]) {
            yield* alice.mutation(refs.public.projectWorkspace.toggleRoutine, {
              projectId: proj.projectId,
              routineId: rtn.routineId,
              enabled: false,
            });
          }
          const liveCancelSlotA = Date.UTC(2025, 5, 10, 15, 0, 0);
          const liveCancelSlotB = Date.UTC(2025, 5, 10, 15, 5, 0);
          const liveCancelRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Live Workpool Cancel Routine",
              cronExpression: "*/5 * * * *",
              timezone: "UTC",
              prompt: "Cancel pending queued workpool item",
              overlapPolicy: "cancel_previous",
              nextRunMs: liveCancelSlotA,
            },
          );
          executedKeys.length = 0;

          vi.setSystemTime(liveCancelSlotA);
          const enqA = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: liveCancelSlotA, retryInitialBackoffMs: 10 },
          );
          expect(enqA.enqueued).toBe(1);

          // Advance to slotB BEFORE slotA finishes executing: cancel_previous cancels slotA's workpool job
          vi.setSystemTime(liveCancelSlotB);
          const enqB = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: liveCancelSlotB, retryInitialBackoffMs: 10 },
          );
          expect(enqB.cancelledPrevious).toBe(1);
          expect(enqB.enqueued).toBe(1);

          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          // Only slotB executed HTTP; cancelled slotA never executed!
          expect(executedKeys).toEqual([
            `${liveCancelRoutine.routineId}:${liveCancelSlotB}`,
          ]);
          const liveCancelRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: liveCancelRoutine.routineId },
          );
          expect(liveCancelRuns).toHaveLength(2);
          expect(
            liveCancelRuns.find((r) => r.scheduledSlotUtc === liveCancelSlotA)
              ?.state,
          ).toBe("failed");
          expect(
            liveCancelRuns.find((r) => r.scheduledSlotUtc === liveCancelSlotB)
              ?.state,
          ).toBe("succeeded");
        } finally {
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });
          vi.useRealTimers();
          globalThis.fetch = origFetch;
          if (prevSecret === undefined) {
            delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          } else {
            process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
          }
        }
      }),
  );

  it.effect(
    "retries transient failures with @convex-dev/workpool exponential backoff, moves exhausted runs to dead_letter with projectActivity alert, and halts immediately on NonRetryableError",
    () =>
      Effect.gen(function* () {
        const harness = makeWorkpoolConfectHarness();
        const alice = harness.withIdentity(aliceIdentity);
        const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
        const origFetch = globalThis.fetch;

        const slotUtc = Date.UTC(2025, 5, 10, 14, 0, 0);
        vi.useFakeTimers();
        vi.setSystemTime(slotUtc);

        try {
          const testSecret = "oa_retry_secret_do_not_leak";
          process.env["OA_CONVEX_INTERNAL_SECRET"] = testSecret;

          const proj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Retry & Dead-Letter Project",
            githubRepo: "OpenAgentsInc/openagents.com",
          });

          const flakyRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Flaky Recovers On Attempt 2",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Flaky check",
              maxRetries: 3,
              nextRunMs: slotUtc,
            },
          );
          const doomedRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Exhausted Dead-Letter Routine",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Always 503",
              maxRetries: 3,
              nextRunMs: slotUtc,
            },
          );
          const authFailRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "NonRetryable 401 Routine",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Permanent 401",
              maxRetries: 3,
              nextRunMs: slotUtc,
            },
          );

          const attemptCounts = new Map<string, number>();
          globalThis.fetch = (async (_input, init) => {
            const body = JSON.parse(
              typeof init?.body === "string" ? init.body : "{}",
            ) as { routines: Array<{ routineId: string }> };
            const rid = body.routines[0]!.routineId;
            const n = (attemptCounts.get(rid) ?? 0) + 1;
            attemptCounts.set(rid, n);

            if (rid === flakyRoutine.routineId) {
              if (n === 1) {
                return new Response("temporary outage", { status: 503 });
              }
              return new Response(
                JSON.stringify({
                  ok: true,
                  dispatched: 1,
                  failed: [],
                  results: [{ conversationId: "thr_flaky_recovered" }],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            if (rid === doomedRoutine.routineId) {
              return new Response("still unavailable", { status: 503 });
            }
            return new Response("unauthorized", { status: 401 });
          }) as typeof fetch;

          const res = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: slotUtc, retryInitialBackoffMs: 10 },
          );
          expect(res.enqueued).toBe(3);

          // Drain all retries & onComplete mutations through @convex-dev/workpool
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          // 1. Flaky succeeded on attempt 2
          expect(attemptCounts.get(flakyRoutine.routineId)).toBe(2);
          const flakyRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: flakyRoutine.routineId },
          );
          expect(flakyRuns).toHaveLength(1);
          expect(flakyRuns[0]!.state).toBe("succeeded");
          expect(flakyRuns[0]!.attempt).toBe(2);
          expect(flakyRuns[0]!.conversationId).toBe("thr_flaky_recovered");

          // 2. Doomed exhausted all 3 attempts -> dead_letter + projectActivity alert
          expect(attemptCounts.get(doomedRoutine.routineId)).toBe(3);
          const doomedRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: doomedRoutine.routineId },
          );
          expect(doomedRuns).toHaveLength(1);
          expect(doomedRuns[0]!.state).toBe("dead_letter");
          expect(doomedRuns[0]!.attempt).toBe(3);
          expect(doomedRuns[0]!.maxAttempts).toBe(3);
          expect(doomedRuns[0]!.error).toBe("tick_http_503");

          // 3. Permanent 401 halted immediately after 1 attempt -> dead_letter + projectActivity alert
          expect(attemptCounts.get(authFailRoutine.routineId)).toBe(1);
          const authFailRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            { projectId: proj.projectId, routineId: authFailRoutine.routineId },
          );
          expect(authFailRuns).toHaveLength(1);
          expect(authFailRuns[0]!.state).toBe("dead_letter");
          expect(authFailRuns[0]!.attempt).toBe(1);
          expect(authFailRuns[0]!.error).toBe("tick_http_401");

          const ws = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: proj.projectId },
          );
          const deadLetterAlerts = ws!.activity.filter(
            (a) => a.action === "routine_dead_letter",
          );
          expect(deadLetterAlerts).toHaveLength(2);
          expect(
            deadLetterAlerts.some((a) =>
              a.summary.includes("Exhausted Dead-Letter Routine"),
            ),
          ).toBe(true);
          expect(
            deadLetterAlerts.some((a) =>
              a.summary.includes("NonRetryable 401 Routine"),
            ),
          ).toBe(true);
          expect(JSON.stringify(ws!.activity)).not.toContain(testSecret);
          expect(
            ws!.routines.find((r) => r.routineId === doomedRoutine.routineId)
              ?.lastStatus,
          ).toBe("dead_letter");
        } finally {
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });
          vi.useRealTimers();
          globalThis.fetch = origFetch;
          if (prevSecret === undefined) {
            delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          } else {
            process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
          }
        }
      }),
  );

  it.effect(
    "recovers expired running leases across restart via the 1-minute tick watchdog and dead-letters exhausted expired leases",
    () =>
      Effect.gen(function* () {
        const harness = makeWorkpoolConfectHarness();
        const alice = harness.withIdentity(aliceIdentity);
        const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
        const origFetch = globalThis.fetch;

        const crashedAtMs = Date.UTC(2025, 5, 10, 14, 0, 0);
        const recoveredTickMs = crashedAtMs + ROUTINE_EXECUTION_LEASE_MS + 60_000;
        vi.useFakeTimers();
        vi.setSystemTime(recoveredTickMs);

        try {
          process.env["OA_CONVEX_INTERNAL_SECRET"] = "test_secret_lease_recovery";
          const recoveredCalls: Array<{ runId: string; attempt: number }> = [];
          globalThis.fetch = (async (_input, init) => {
            const body = JSON.parse(
              typeof init?.body === "string" ? init.body : "{}",
            ) as { routines: Array<{ runId: string; attempt: number }> };
            const item = body.routines[0]!;
            recoveredCalls.push({ runId: item.runId, attempt: item.attempt });
            return new Response(
              JSON.stringify({
                ok: true,
                dispatched: 1,
                failed: [],
                results: [{ conversationId: "thr_recovered_after_restart" }],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }) as typeof fetch;

          const proj = yield* alice.mutation(refs.public.projects.upsert, {
            name: "Lease Watchdog Project",
            githubRepo: "OpenAgentsInc/openagents.com",
          });

          const recoverableRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Recoverable Crashed Routine",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Resume after worker crash",
              maxRetries: 3,
              nextRunMs: recoveredTickMs + 60 * 60 * 1000, // next regular slot is in the future
            },
          );
          const exhaustedRoutine = yield* alice.mutation(
            refs.public.projectWorkspace.upsertRoutine,
            {
              projectId: proj.projectId,
              name: "Exhausted Crashed Routine",
              cronExpression: "0 * * * *",
              timezone: "UTC",
              prompt: "Already used all 3 attempts before crash",
              maxRetries: 3,
              nextRunMs: recoveredTickMs + 60 * 60 * 1000,
            },
          );

          // Seed two expired running runs simulating a Convex/worker restart mid-execution
          yield* harness.run(
            Effect.gen(function* () {
              const writer = yield* DatabaseWriter;
              yield* writer
                .table("routineRuns")
                .insert({
                  runId: "run_crashed_recoverable",
                  routineId: recoverableRoutine.routineId,
                  projectId: proj.projectId,
                  accountId: "acct_alice_cron",
                  scheduledSlotUtc: crashedAtMs,
                  idempotencyKey: `${recoverableRoutine.routineId}:${crashedAtMs}`,
                  state: "running",
                  attempt: 1,
                  maxAttempts: 3,
                  leaseExpiresMs: crashedAtMs + ROUTINE_EXECUTION_LEASE_MS,
                  createdMs: crashedAtMs,
                  updatedMs: crashedAtMs,
                })
                .pipe(Effect.orDie);
              yield* writer
                .table("routineRuns")
                .insert({
                  runId: "run_crashed_exhausted",
                  routineId: exhaustedRoutine.routineId,
                  projectId: proj.projectId,
                  accountId: "acct_alice_cron",
                  scheduledSlotUtc: crashedAtMs,
                  idempotencyKey: `${exhaustedRoutine.routineId}:${crashedAtMs}`,
                  state: "running",
                  attempt: 3,
                  maxAttempts: 3,
                  leaseExpiresMs: crashedAtMs + ROUTINE_EXECUTION_LEASE_MS,
                  createdMs: crashedAtMs,
                  updatedMs: crashedAtMs,
                })
                .pipe(Effect.orDie);
            }),
          );

          // 1-minute cron tick runs the stale-lease watchdog automatically
          const tickRes = yield* harness.mutation(
            refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
            { nowMs: recoveredTickMs, retryInitialBackoffMs: 10 },
          );
          expect(tickRes.recoveredExpiredLeases).toBe(1);
          expect(tickRes.deadLetteredExpiredLeases).toBe(1);

          // Drain workpool to execute the recovered run
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });

          // Recoverable run re-executed as attempt 2 and succeeded with zero duplicate rows
          expect(recoveredCalls).toEqual([
            { runId: "run_crashed_recoverable", attempt: 2 },
          ]);
          const recoverableRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            {
              projectId: proj.projectId,
              routineId: recoverableRoutine.routineId,
            },
          );
          expect(recoverableRuns).toHaveLength(1);
          expect(recoverableRuns[0]!.state).toBe("succeeded");
          expect(recoverableRuns[0]!.attempt).toBe(2);
          expect(recoverableRuns[0]!.conversationId).toBe(
            "thr_recovered_after_restart",
          );

          // Exhausted run moved directly to dead_letter + alerted in projectActivity
          const exhaustedRuns = yield* alice.query(
            refs.public.projectWorkspace.listRoutineRuns,
            {
              projectId: proj.projectId,
              routineId: exhaustedRoutine.routineId,
            },
          );
          expect(exhaustedRuns).toHaveLength(1);
          expect(exhaustedRuns[0]!.state).toBe("dead_letter");
          expect(exhaustedRuns[0]!.error).toBe("lease_expired_max_attempts");

          const ws = yield* alice.query(
            refs.public.projectWorkspace.getWorkspace,
            { projectId: proj.projectId },
          );
          expect(
            ws!.activity.some(
              (a) =>
                a.action === "routine_recovered" &&
                a.summary.includes("Recoverable Crashed Routine"),
            ),
          ).toBe(true);
          expect(
            ws!.activity.some(
              (a) =>
                a.action === "routine_dead_letter" &&
                a.summary.includes("Exhausted Crashed Routine"),
            ),
          ).toBe(true);
        } finally {
          yield* harness.finishAllScheduledFunctions(() => {
            vi.runAllTimers();
          });
          vi.useRealTimers();
          globalThis.fetch = origFetch;
          if (prevSecret === undefined) {
            delete process.env["OA_CONVEX_INTERNAL_SECRET"];
          } else {
            process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
          }
        }
      }),
  );
});
