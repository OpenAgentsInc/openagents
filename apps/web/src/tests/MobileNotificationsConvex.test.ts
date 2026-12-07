import { generateKeyPairSync } from "node:crypto";
import { Ref } from "@confect/core";
import workpoolTest from "@convex-dev/workpool/test";
import { describe, expect, it } from "@effect/vitest";
import { convexTest } from "convex-test";
import type { UserIdentity } from "convex/server";
import * as Effect from "effect/Effect";
import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { afterEach, vi } from "vitest";
import convexSchema from "../../confect/_generated/convexSchema";
import refs from "../../confect/_generated/refs";
import {
  buildApnsLiveActivityPayload,
  isWithinQuietHours,
} from "../../confect/shared/notifications";
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts";
import { MobilePushService } from "../server/MobilePushService.ts";
import {
  MOBILE_PUSH_ROUTE_SPECS,
  MobilePushRoutes,
} from "../server/routes/mobilePushRoutes.ts";
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts";
import { formatNotificationCopy } from "../../confect/shared/notifications.ts";
import {
  buildNotificationDeepLink,
  DEFAULT_NOTIFICATION_PREFERENCES,
  parseOpenAgentsDeepLink,
} from "@openagentsinc/shared/mobile-notifications.ts";

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*",
  ]),
  "../../convex/_generated/api.js": async () => ({}),
};

const aliceIdentity: Partial<UserIdentity> = {
  subject: "acct_notif_alice",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_notif_alice",
  tokenIdentifier: "https://openagents.com|acct_notif_alice",
};

const bobIdentity: Partial<UserIdentity> = {
  subject: "acct_notif_bob",
  issuer: "https://openagents.com",
  email: "bob@openagents.com",
  sid: "sid_notif_bob",
  tokenIdentifier: "https://openagents.com|acct_notif_bob",
};

const { privateKey: TEST_EC_PRIVATE_PEM } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const makeWorkpoolHarness = () => {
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
    finishAllScheduledFunctions: (advanceTimers: () => void) =>
      Effect.promise(() => t.finishAllScheduledFunctions(advanceTimers)),
  });

  return {
    ...wrap(t),
    withIdentity: (id: Partial<UserIdentity>) => wrap(t.withIdentity(id)),
    raw: t,
  };
};

interface CapturedFetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

const originalFetch = globalThis.fetch;
const savedEnv = { ...process.env };

const restoreEnvAndMocks = () => {
  globalThis.fetch = originalFetch;
  for (const key of [
    "OA_APNS_KEY_ID",
    "OA_APNS_TEAM_ID",
    "OA_APNS_PRIVATE_KEY",
    "OA_APNS_BUNDLE_ID",
    "OA_APNS_ENVIRONMENT",
    "OA_FCM_PROJECT_ID",
    "OA_FCM_ACCESS_TOKEN",
  ]) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
  vi.useRealTimers();
};

const configureTestPushEnv = () => {
  process.env["OA_APNS_KEY_ID"] = "KEY1234567";
  process.env["OA_APNS_TEAM_ID"] = "TEAM123456";
  process.env["OA_APNS_PRIVATE_KEY"] = String(TEST_EC_PRIVATE_PEM);
  process.env["OA_APNS_BUNDLE_ID"] = "com.openagents.mobile";
  process.env["OA_APNS_ENVIRONMENT"] = "production";
  process.env["OA_FCM_PROJECT_ID"] = "openagents-mobile-prod";
  process.env["OA_FCM_ACCESS_TOKEN"] = "fcm_test_oauth_token";
};

const installPushFetchMock = (
  responder?: (call: CapturedFetchCall) => { status: number; body: string },
) => {
  const calls: Array<CapturedFetchCall> = [];
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    }
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    let parsedBody: Record<string, unknown> = {};
    try {
      parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      parsedBody = {};
    }
    const call: CapturedFetchCall = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers,
      body: parsedBody,
    };
    calls.push(call);
    const reply = responder ? responder(call) : { status: 200, body: "{}" };
    return new Response(reply.body, {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  return calls;
};

afterEach(() => {
  restoreEnvAndMocks();
});

describe("WP-4.4 Mobile Push Notifications & iOS Live Activities (Convex + Workpool + HTTP Routes)", () => {
  it("keeps push bodies under 10 words with no IDs", () => {
    const long = formatNotificationCopy({
      triggerKind: "approval_pending",
      threadTitle: "Deploy production API",
      projectTitle: "Core Platform",
      detail:
        "Codex · Approval needed: run the database migration for cnv_8f3a2c91 and then restart every worker in the pool",
    });
    expect(long.title).toBe("Deploy production API");
    expect(long.body.split(" ").length).toBeLessThan(10);
    expect(long.body).not.toContain("cnv_8f3a2c91");
    expect(long.body.endsWith("…")).toBe(true);

    expect(
      formatNotificationCopy({
        triggerKind: "turn_completed",
        threadTitle: "Deploy production API",
        projectTitle: "Core Platform",
      }).body,
    ).toBe("Finished: Core Platform");
    expect(
      formatNotificationCopy({
        triggerKind: "turn_failed",
        threadTitle: "Deploy production API",
        detail: "Error: secret_key at /etc/private",
      }).body,
    ).toBe("The run failed.");
  });

  it("evaluates quiet hours accurately across overnight and daytime windows with timezone/UTC offset and deep links", () => {
    // Overnight window: 22:00 -> 07:00 UTC
    const overnight = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: true,
      quietHoursStartMinute: 22 * 60,
      quietHoursEndMinute: 7 * 60,
      utcOffsetMinutes: 0,
    };
    expect(isWithinQuietHours(overnight, Date.UTC(2026, 10, 29, 23, 15))).toBe(true);
    expect(isWithinQuietHours(overnight, Date.UTC(2026, 10, 29, 6, 59))).toBe(true);
    expect(isWithinQuietHours(overnight, Date.UTC(2026, 10, 29, 7, 0))).toBe(false);
    expect(isWithinQuietHours(overnight, Date.UTC(2026, 10, 29, 14, 0))).toBe(false);

    // Daytime window: 09:00 -> 17:00 in UTC-6 (America/Chicago CST)
    const daytime = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: true,
      quietHoursStartMinute: 9 * 60,
      quietHoursEndMinute: 17 * 60,
      utcOffsetMinutes: -360,
    };
    // 16:00 UTC = 10:00 local (inside 09:00..17:00)
    expect(isWithinQuietHours(daytime, Date.UTC(2026, 10, 29, 16, 0))).toBe(true);
    // 00:00 UTC = 18:00 local (outside 09:00..17:00)
    expect(isWithinQuietHours(daytime, Date.UTC(2026, 10, 29, 0, 0))).toBe(false);

    // Deep links round-trip cleanly
    expect(buildNotificationDeepLink({ conversationId: "cnv_42" })).toBe(
      "openagents://chat/cnv_42",
    );
    expect(
      buildNotificationDeepLink({ conversationId: "thr_9", projectId: "proj_alpha" }),
    ).toBe("openagents://projects/proj_alpha/threads/thr_9");
    expect(parseOpenAgentsDeepLink("openagents://chat/cnv_42")).toEqual({
      kind: "conversation",
      conversationId: "cnv_42",
    });
    expect(
      parseOpenAgentsDeepLink("openagents://projects/proj_alpha/threads/thr_9"),
    ).toEqual({
      kind: "project_thread",
      projectId: "proj_alpha",
      conversationId: "thr_9",
    });
  });

  it("fits APNs Live Activity payload strictly under 4096 bytes even with many long threads", () => {
    const manyActivities = Array.from({ length: 12 }, (_, idx) => ({
      conversationId: `conv_${idx}`,
      projectId: `proj_${idx}`,
      threadTitle: `Long thread title ${idx} `.repeat(8),
      projectTitle: `Project Workspace ${idx} `.repeat(4),
      phase: idx === 0 ? ("waiting_for_approval" as const) : ("running" as const),
      status: idx === 0 ? "Needs approval" : "Working",
      detail: `Detailed command output ${idx} `.repeat(10),
      deepLink: `openagents://projects/proj_${idx}/threads/conv_${idx}`,
      updatedAtMs: 1_700_000_000_000 + idx * 1000,
    }));
    const built = buildApnsLiveActivityPayload({
      event: "update",
      aggregate: {
        title: "Needs approval",
        subtitle: "12 active threads",
        activeCount: 12,
        waitingCount: 1,
        activities: manyActivities,
        updatedAtMs: 1_700_000_050_000,
      },
      alert: { title: "Thread 0", body: "Approval required for shell command" },
      nowEpochSeconds: 1_700_000_050,
    });
    expect(Buffer.byteLength(JSON.stringify(built.payload), "utf8")).toBeLessThanOrEqual(4096);
    expect(built.priority).toBe("10");
  });

  it.effect(
    "registers devices, rotates APNs + Live Activity tokens, enforces cross-device token ownership, and unregisters cleanly",
    () =>
      Effect.gen(function* () {
        const h = makeWorkpoolHarness();
        const alice = h.withIdentity(aliceIdentity);
        const bob = h.withIdentity(bobIdentity);

        const dev1 = yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "ios_iphone_16",
          platform: "ios",
          deviceName: "Alice iPhone",
          appVersion: "1.4.0",
          bundleId: "com.openagents.mobile",
          apsEnvironment: "production",
          pushToken: "apns_token_initial_1234567890",
          liveActivityPushToStartToken: "la_start_token_initial",
        });

        expect(dev1.deviceId).toBe("ios_iphone_16");
        expect(dev1.hasPushToken).toBe(true);
        expect(dev1.pushTokenSuffix).toContain("34567890");
        expect(dev1.hasLiveActivityPushToStartToken).toBe(true);
        expect(dev1.hasLiveActivityUpdateToken).toBe(false);

        const rotated = yield* alice.mutation(refs.public.notifications.rotateTokens, {
          deviceId: "ios_iphone_16",
          pushToken: "apns_token_rotated_abcdef12",
          liveActivityUpdateToken: "la_update_token_active_1",
          liveActivityId: "la_activity_42",
        });
        expect(rotated.pushTokenSuffix).toContain("abcdef12");
        expect(rotated.hasLiveActivityUpdateToken).toBe(true);
        expect(rotated.liveActivityId).toBe("la_activity_42");

        // Re-claiming the same push token on Bob's device clears it from Alice's device
        yield* bob.mutation(refs.public.notifications.registerDevice, {
          deviceId: "ios_bob_device",
          platform: "ios",
          pushToken: "apns_token_rotated_abcdef12",
        });
        const aliceAfterClaim = yield* alice.query(
          refs.public.notifications.getSettings,
        );
        expect(aliceAfterClaim.devices).toHaveLength(1);
        expect(aliceAfterClaim.devices[0]!.hasPushToken).toBe(false);
        expect(aliceAfterClaim.devices[0]!.hasLiveActivityUpdateToken).toBe(true);

        const removed = yield* alice.mutation(
          refs.public.notifications.unregisterDevice,
          { deviceId: "ios_iphone_16" },
        );
        expect(removed.removed).toBe(true);
        const empty = yield* alice.query(refs.public.notifications.getSettings);
        expect(empty.devices).toHaveLength(0);
      }),
  );

  it.effect(
    "dispatches real ES256-signed APNs alert, Live Activity update, and FCM push on CC_EV_APPROVAL with deep link and zero duplicate bursts",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-11-29T15:00:00.000Z"));
        configureTestPushEnv();
        const fetchCalls = installPushFetchMock();

        const h = makeWorkpoolHarness();
        const alice = h.withIdentity(aliceIdentity);

        // Register 1 iOS device (with Live Activity update token + push token) and 1 Android device
        yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "ios_primary",
          platform: "ios",
          deviceName: "Alice iPhone",
          bundleId: "com.openagents.mobile",
          apsEnvironment: "production",
          pushToken: "ios_push_tok_001",
          liveActivityUpdateToken: "ios_la_upd_tok_001",
          liveActivityId: "la_1",
        });
        yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "android_pixel",
          platform: "android",
          deviceName: "Alice Pixel",
          pushToken: "fcm_tok_001",
        });

        // Create a conversation so events.appendEvent can attach cleanly
        yield* alice.mutation(refs.public.conversations.ensure, {
          externalId: "cnv_deploy_prod",
          title: "Deploy production API",
        });

        // Fire rapid burst of events on the same thread within the coalesce window:
        // 1) turn_started, 2) turn_completed, 3) CC_EV_APPROVAL pending -> MUST coalesce into 1 dispatch prioritized as approval_pending!
        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: "cnv_deploy_prod",
          turnId: "turn_1",
          kind: "started",
          text: "Running deploy",
        });
        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: "cnv_deploy_prod",
          turnId: "turn_1",
          kind: "approval",
          approvalStatus: "requested",
          ticket: 77,
          toolName: "shell",
          text: "Confirm git push origin main",
        });
        // Duplicate identical approval event -> deduped cleanly!
        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: "cnv_deploy_prod",
          turnId: "turn_1",
          kind: "approval",
          approvalStatus: "requested",
          ticket: 77,
          toolName: "shell",
          text: "Confirm git push origin main",
        });

        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        // Verify coalescing: exactly 1 dispatch row for this thread
        const dispatches = yield* h.query(
          refs.internal.notifications.listDispatchesInternal,
          { accountId: "acct_notif_alice", conversationId: "cnv_deploy_prod" },
        );
        expect(dispatches).toHaveLength(1);
        const dispatch = dispatches[0]!;
        expect(dispatch.status).toBe("dispatched");
        expect(dispatch.triggerKind).toBe("approval_pending");
        expect(dispatch.coalescedCount).toBeGreaterThanOrEqual(2);
        expect(dispatch.deepLink).toBe("openagents://chat/cnv_deploy_prod");

        // Verify real APNs + FCM HTTP deliveries:
        // - iOS receives 1 Live Activity update carrying the alert (zero duplicate standalone APNs alert!)
        // - Android receives 1 FCM message carrying notification + openagents://chat/cnv_deploy_prod deep link
        const apnsCalls = fetchCalls.filter((c) =>
          c.url.startsWith("https://api.push.apple.com/3/device/"),
        );
        const fcmCalls = fetchCalls.filter((c) =>
          c.url.includes("fcm.googleapis.com/v1/projects/openagents-mobile-prod/messages:send"),
        );
        expect(apnsCalls).toHaveLength(1);
        expect(fcmCalls).toHaveLength(1);

        const apns = apnsCalls[0]!;
        expect(apns.url).toContain("ios_la_upd_tok_001");
        expect(apns.headers["apns-push-type"]).toBe("liveactivity");
        expect(apns.headers["apns-topic"]).toBe(
          "com.openagents.mobile.push-type.liveactivity",
        );
        expect(apns.headers["apns-priority"]).toBe("10");
        // Verify valid 3-part ES256 JWT authorization header
        const authHdr = apns.headers["authorization"] ?? "";
        expect(authHdr.startsWith("bearer ")).toBe(true);
        const jwtParts = authHdr.slice("bearer ".length).split(".");
        expect(jwtParts).toHaveLength(3);
        const jwtHeader = JSON.parse(
          Buffer.from(jwtParts[0]!, "base64url").toString("utf8"),
        ) as { alg: string; kid: string };
        expect(jwtHeader).toEqual({ alg: "ES256", kid: "KEY1234567" });

        const aps = apns.body["aps"] as Record<string, unknown>;
        expect(aps["event"]).toBe("update");
        expect(aps["alert"]).toBeDefined();
        const contentState = aps["content-state"] as {
          waitingCount: number;
          activities: Array<{ deepLink: string; phase: string }>;
        };
        expect(contentState.waitingCount).toBe(1);
        expect(contentState.activities[0]!.deepLink).toBe(
          "openagents://chat/cnv_deploy_prod",
        );
        expect(contentState.activities[0]!.phase).toBe("waiting_for_approval");

        const fcmMsg = (fcmCalls[0]!.body["message"] ?? {}) as {
          token: string;
          notification?: { title: string; body: string };
          data: Record<string, string>;
        };
        expect(fcmMsg.token).toBe("fcm_tok_001");
        expect(fcmMsg.notification?.title).toBe("Deploy production API");
        expect(fcmMsg.data["deep_link"]).toBe("openagents://chat/cnv_deploy_prod");
        expect(fcmMsg.data["trigger_kind"]).toBe("approval_pending");
      }),
  );

  it.effect(
    "triggers project-thread deep links on triageState waiting_on_user and ready_for_review, and redacts raw error stacks on failure",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-11-29T16:00:00.000Z"));
        configureTestPushEnv();
        const fetchCalls = installPushFetchMock();

        const h = makeWorkpoolHarness();
        const alice = h.withIdentity(aliceIdentity);

        // Register iOS device with standard push token only (tests standalone APNs alert path)
        yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "ios_push_only",
          platform: "ios",
          pushToken: "apns_alert_only_tok",
        });

        // Create a project and a thread inside it
        const project = yield* alice.mutation(refs.public.projects.upsert, {
          name: "Mobile Push Engine",
          description: "End-to-end notifications",
        });
        const spawned = yield* alice.mutation(refs.public.projectWorkspace.spawnThread, {
          projectId: project.projectId,
          title: "Implement APNs signer",
        });

        // Transition triageState -> waiting_on_user
        yield* alice.mutation(refs.public.projectWorkspace.updateThreadState, {
          projectId: project.projectId,
          conversationId: spawned.externalId,
          triageState: "waiting_on_user",
          blockedQuestion: "Should we target sandbox or production APNs first?",
        });

        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0]!.headers["apns-push-type"]).toBe("alert");
        expect(fetchCalls[0]!.headers["apns-topic"]).toBe("com.openagents.mobile");
        const openagentsMeta = fetchCalls[0]!.body["openagents"] as {
          deepLink: string;
          projectId: string;
          triggerKind: string;
        };
        expect(openagentsMeta.deepLink).toBe(
          `openagents://projects/${encodeURIComponent(project.projectId)}/threads/${encodeURIComponent(spawned.externalId)}`,
        );
        expect(openagentsMeta.triggerKind).toBe("waiting_on_user");

        // Advance past coalesce window and transition -> ready_for_review
        vi.advanceTimersByTime(5_000);
        yield* alice.mutation(refs.public.projectWorkspace.updateThreadState, {
          projectId: project.projectId,
          conversationId: spawned.externalId,
          triageState: "ready_for_review",
          triageSummary: "PR #142 ready with green verification",
        });

        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        expect(fetchCalls).toHaveLength(2);
        const reviewMeta = fetchCalls[1]!.body["openagents"] as {
          triggerKind: string;
        };
        expect(reviewMeta.triggerKind).toBe("ready_for_review");

        // Trigger turn_failed with a verbose stack trace -> body must redact stack trace!
        vi.advanceTimersByTime(5_000);
        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: spawned.externalId,
          turnId: "turn_fail_9",
          kind: "failed",
          failed: true,
          text: "Error: ENOENT secret_key=/etc/private/apns.p8 at Object.<anonymous> (/srv/worker.ts:99:4)",
        });

        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        expect(fetchCalls).toHaveLength(3);
        const failAps = fetchCalls[2]!.body["aps"] as {
          alert: { title: string; body: string };
        };
        expect(failAps.alert.body).toBe("The run failed.");
        expect(failAps.alert.body).not.toContain("secret_key");
        expect(failAps.alert.body).not.toContain("/etc/private");
      }),
  );

  it.effect(
    "respects opt-out preferences, suppresses audible alerts during quiet hours while silently refreshing Live Activities, and invalidates 410 APNs tokens",
    () =>
      Effect.gen(function* () {
        vi.useFakeTimers();
        // 23:30 UTC -> inside quiet hours 22:00..07:00 UTC
        vi.setSystemTime(new Date("2026-11-29T23:30:00.000Z"));
        configureTestPushEnv();

        let force410ForToken: string | null = null;
        const fetchCalls = installPushFetchMock((call) => {
          if (force410ForToken && call.url.includes(force410ForToken)) {
            return { status: 410, body: JSON.stringify({ reason: "Unregistered" }) };
          }
          return { status: 200, body: "{}" };
        });

        const h = makeWorkpoolHarness();
        const alice = h.withIdentity(aliceIdentity);

        yield* alice.mutation(refs.public.notifications.registerDevice, {
          deviceId: "ios_quiet_dev",
          platform: "ios",
          pushToken: "apns_quiet_push_tok",
          liveActivityUpdateToken: "apns_quiet_la_tok",
          liveActivityId: "la_quiet_1",
          preferences: {
            quietHoursEnabled: true,
            quietHoursStartMinute: 22 * 60,
            quietHoursEndMinute: 7 * 60,
            utcOffsetMinutes: 0,
          },
        });

        yield* alice.mutation(refs.public.conversations.ensure, {
          externalId: "cnv_quiet_test",
          title: "Nightly refactor",
        });

        // 1) During quiet hours: approval still silently updates Live Activity (no `alert` dict, priority 5), and sends ZERO audible push alerts!
        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: "cnv_quiet_test",
          turnId: "turn_q1",
          kind: "approval",
          approvalStatus: "requested",
          ticket: 10,
          toolName: "shell",
          text: "Approve nightly build",
        });
        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0]!.headers["apns-push-type"]).toBe("liveactivity");
        expect(fetchCalls[0]!.headers["apns-priority"]).toBe("5");
        const quietAps = fetchCalls[0]!.body["aps"] as Record<string, unknown>;
        expect(quietAps["alert"]).toBeUndefined();

        // 2) Move outside quiet hours (10:00 UTC) and disable notifyOnCompletion + liveActivitiesEnabled ->
        //    First a completion is suppressed by opt-out, while live_activity_end tears down the old Live Activity
        vi.setSystemTime(new Date("2026-11-30T10:00:00.000Z"));
        yield* alice.mutation(refs.public.notifications.updatePreferences, {
          preferences: {
            notifyOnCompletion: false,
            liveActivitiesEnabled: false,
          },
        });

        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: "cnv_quiet_test",
          turnId: "turn_q2",
          kind: "completed",
          failed: false,
        });
        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        // Should have sent 1 live_activity_end (to clear disabled Live Activity) and ZERO push_notification alerts!
        expect(fetchCalls).toHaveLength(2);
        const endAps = fetchCalls[1]!.body["aps"] as Record<string, unknown>;
        expect(endAps["event"]).toBe("end");
        expect(fetchCalls.filter((c) => c.headers["apns-push-type"] === "alert")).toHaveLength(0);

        // 3) Re-trigger an approval outside quiet hours with APNs returning 410 Unregistered ->
        //    push token must be permanently invalidated in mobilePushDevices!
        force410ForToken = "apns_quiet_push_tok";
        vi.advanceTimersByTime(5_000);
        yield* alice.mutation(refs.public.events.appendEvent, {
          conversationId: "cnv_quiet_test",
          turnId: "turn_q3",
          kind: "approval",
          approvalStatus: "requested",
          ticket: 11,
          toolName: "shell",
          text: "Approve release tag",
        });
        yield* h.finishAllScheduledFunctions(() => {
          vi.runAllTimers();
        });

        const settingsAfter410 = yield* alice.query(
          refs.public.notifications.getSettings,
        );
        expect(settingsAfter410.devices).toHaveLength(1);
        expect(settingsAfter410.devices[0]!.hasPushToken).toBe(false);
        expect(settingsAfter410.devices[0]!.hasLiveActivityUpdateToken).toBe(false);

        // 4) Daily retention cleanup cron purges stale dispatches cleanly
        const cleanup = yield* h.mutation(
          refs.internal.notifications.cleanupStaleDispatchesInternal,
          { nowMs: Date.now() + 20 * 24 * 60 * 60 * 1000 },
        );
        expect(cleanup.deletedDispatches).toBeGreaterThanOrEqual(3);
      }),
  );

  it("enforces authenticated route policy and CRUD lifecycle on /api/mobile/push/* HTTP routes", async () => {
    for (const spec of MOBILE_PUSH_ROUTE_SPECS) {
      expect(isValidRouteAuthScope(spec.authScope)).toBe(true);
      expect(spec.authScope).toBe("authenticated");
    }

    const secret = "test-mobile-push-route-secret-32chars!";
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: secret,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev",
      }),
    );
    const appLayer = MobilePushRoutes.pipe(
      Layer.provide([
        authLayer,
        MobilePushService.layerMemory,
        HttpServer.layerServices,
      ]),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(appLayer);
    const cookie = `${SESSION_COOKIE_NAME}=${signSessionToken(
      {
        accountId: "acct_http_alice",
        kind: "person",
        label: "Alice",
        email: "alice@openagents.com",
      },
      secret,
    )}`;

    try {
      // Unauthenticated request is rejected with 401
      const unauth = await handler(
        new Request("https://openagents.com/api/mobile/push/devices"),
      );
      expect(unauth.status).toBe(401);

      // Register iOS device
      const regRes = await handler(
        new Request("https://openagents.com/api/mobile/push/devices", {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({
            deviceId: "ios_http_1",
            platform: "ios",
            deviceName: "iPhone 16 Pro",
            pushToken: "tok_http_initial_999",
            liveActivityPushToStartToken: "la_start_http_1",
          }),
        }),
      );
      expect(regRes.status).toBe(200);
      const regBody = (await regRes.json()) as {
        ok: boolean;
        device: { deviceId: string; hasPushToken: boolean };
      };
      expect(regBody.ok).toBe(true);
      expect(regBody.device.hasPushToken).toBe(true);

      // Rotate tokens
      const rotRes = await handler(
        new Request(
          "https://openagents.com/api/mobile/push/devices/ios_http_1/tokens",
          {
            method: "PATCH",
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify({
              liveActivityUpdateToken: "la_upd_http_2",
              liveActivityId: "la_http_active",
            }),
          },
        ),
      );
      expect(rotRes.status).toBe(200);
      const rotBody = (await rotRes.json()) as {
        device: { hasLiveActivityUpdateToken: boolean; liveActivityId: string };
      };
      expect(rotBody.device.hasLiveActivityUpdateToken).toBe(true);
      expect(rotBody.device.liveActivityId).toBe("la_http_active");

      // Update preferences & quiet hours
      const prefRes = await handler(
        new Request("https://openagents.com/api/mobile/push/preferences", {
          method: "PUT",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({
            preferences: {
              quietHoursEnabled: true,
              quietHoursStartMinute: 21 * 60,
              quietHoursEndMinute: 8 * 60,
              notifyOnCompletion: false,
            },
          }),
        }),
      );
      expect(prefRes.status).toBe(200);
      const prefBody = (await prefRes.json()) as {
        preferences: {
          quietHoursEnabled: boolean;
          quietHoursStartMinute: number;
          notifyOnCompletion: boolean;
        };
      };
      expect(prefBody.preferences.quietHoursEnabled).toBe(true);
      expect(prefBody.preferences.quietHoursStartMinute).toBe(21 * 60);
      expect(prefBody.preferences.notifyOnCompletion).toBe(false);

      // Delete device
      const delRes = await handler(
        new Request("https://openagents.com/api/mobile/push/devices/ios_http_1", {
          method: "DELETE",
          headers: { cookie },
        }),
      );
      expect(delRes.status).toBe(200);
      const listAfter = await handler(
        new Request("https://openagents.com/api/mobile/push/devices", {
          headers: { cookie },
        }),
      );
      const listJson = (await listAfter.json()) as { devices: Array<unknown> };
      expect(listJson.devices).toHaveLength(0);
    } finally {
      await dispose();
    }
  });
});
