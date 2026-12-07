import { TestConfect as TestConfect_ } from "@confect/test";
import { assert, describe, expect, expectTypeOf, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { vi } from "vitest";
import * as accountsConvex from "../../convex/accounts";
import * as githubConvex from "../../convex/github";
import convexSchema from "../../confect/_generated/convexSchema";
import refs from "../../confect/_generated/refs";
import confectSchema from "../../confect/_generated/schema";
import { DatabaseReader, Storage } from "../../confect/_generated/services";
import { DesktopRefusalError } from "../../confect/desktop.spec";
import { InvalidEnvironmentError } from "../../confect/environments.spec";
import { PayloadTooLargeError } from "../../confect/events.spec";
import {
  SessionRevokedError,
  UnauthenticatedError,
} from "../../confect/middleware/RequireAccount.spec";
import {
  InvalidProjectError,
  ProjectNotFoundError,
} from "../../confect/projects.spec";
import {
  DESKTOP_STDOUT_INLINE_CAP_BYTES,
  INLINE_PAYLOAD_CAP_BYTES,
  sha256Hex,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
} from "../../confect/shared/schemas";
import { SyncConflictError } from "../../confect/sync.spec";
import {
  CheckpointPayloadTooLargeError,
  InvalidComputeCostError,
} from "../../confect/turns.spec";

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>();

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*",
  ]),
  // `convex-test` uses the `_generated` segment solely to infer the `convex/`
  // root prefix when `convex codegen` has not been run against a live deployment.
  "../../convex/_generated/api.js": async () => ({}),
};

const makeTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, modules);

const expectFailure = <A, E>(result: Result.Result<A, E>): E => {
  const isFail = Result.isFailure(result);
  assert(isFail);
  return result.failure;
};

const aliceIdentity = {
  subject: "acct_alice_001",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_1",
  trust: "L2",
  orgId: "org_openagents",
};

const bobIdentity = {
  subject: "acct_bob_002",
  issuer: "https://openagents.com",
  email: "bob@openagents.com",
  sid: "sid_bob_1",
  trust: "L1",
};

describe("Confect v1 Domain Suite (docs/v1/)", () => {
  it("computes FIPS 180-4 SHA-256 hex deterministically without Node crypto", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "RequireAccount middleware, Option A1 identity & instant revocation",
    (test) => {
      test.effect(
        "rejects unauthenticated callers and non-acct_ subjects with UnauthenticatedError",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;

            const unauthQuery = yield* Effect.result(
              c.query(refs.public.accounts.me),
            );
            expect(expectFailure(unauthQuery)).toBeInstanceOf(
              UnauthenticatedError,
            );

            const unauthMutation = yield* Effect.result(
              c.mutation(refs.public.conversations.ensure, {
                title: "should fail",
              }),
            );
            expect(expectFailure(unauthMutation)).toBeInstanceOf(
              UnauthenticatedError,
            );

            const badSubject = c.withIdentity({
              subject: "user_not_acct_prefix",
              sid: "sid_bad",
            });
            const badResult = yield* Effect.result(
              badSubject.query(refs.public.accounts.me),
            );
            const badErr = expectFailure(badResult);
            expect(badErr).toBeInstanceOf(UnauthenticatedError);
          }),
      );

      test.effect(
        "allows valid acct_ identity, persists profile/devices, and immediately rejects once sid is revoked",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);

            const initialMe = yield* alice.query(refs.public.accounts.me);
            expect(initialMe.accountId).toBe("acct_alice_001");
            expect(initialMe.sid).toBe("sid_alice_1");
            expect(initialMe.trust).toBe("L2");
            expect(initialMe.email).toBe("alice@openagents.com");
            expect(initialMe.orgId).toBe("org_openagents");
            expect(initialMe.profile).toBeNull();

            const profile = yield* alice.mutation(
              refs.public.accounts.upsertProfile,
              {
                displayName: "Alice",
                preferences: {
                  defaultModel: "google/gemini-4-neon",
                  theme: "dark",
                },
              },
            );
            expect(profile.displayName).toBe("Alice");
            expect(profile.preferences?.defaultModel).toBe(
              "google/gemini-4-neon",
            );

            yield* alice.mutation(refs.public.accounts.registerDevice, {
              deviceId: "dev_mbp_1",
              name: "Alice MacBook Pro",
              platform: "macos",
            });
            const devices = yield* alice.query(
              refs.public.accounts.listDevices,
            );
            expect(devices).toHaveLength(1);
            expect(devices[0]!.deviceId).toBe("dev_mbp_1");

            // Revoke current session sid_alice_1
            const rev = yield* alice.mutation(
              refs.public.accounts.revokeSession,
              { reason: "sign_out" },
            );
            expect(rev.sid).toBe("sid_alice_1");

            // Immediate rejection on next query AND mutation
            const revokedQuery = yield* Effect.result(
              alice.query(refs.public.accounts.me),
            );
            const revErr = expectFailure(revokedQuery);
            expect(revErr).toBeInstanceOf(SessionRevokedError);
            if (revErr instanceof SessionRevokedError) {
              expect(revErr.sid).toBe("sid_alice_1");
            }

            const revokedMut = yield* Effect.result(
              alice.mutation(refs.public.conversations.ensure, {
                title: "blocked",
              }),
            );
            expect(expectFailure(revokedMut)).toBeInstanceOf(
              SessionRevokedError,
            );

            // A fresh session (sid_alice_2) for the same account still succeeds
            const aliceFresh = c.withIdentity({
              ...aliceIdentity,
              sid: "sid_alice_2",
            });
            const freshMe = yield* aliceFresh.query(refs.public.accounts.me);
            expect(freshMe.accountId).toBe("acct_alice_001");
            expect(freshMe.profile?.displayName).toBe("Alice");
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Projects CRUD & repository matching",
    (test) => {
      test.effect("creates, matches by repo, validates, and removes projects", () =>
        Effect.gen(function* () {
          const c = yield* TestConfect;
          const alice = c.withIdentity(aliceIdentity);
          const bob = c.withIdentity(bobIdentity);

          const badRepo = yield* Effect.result(
            alice.mutation(refs.public.projects.upsert, {
              name: "Bad",
              githubRepo: "not-a-valid-slug",
            }),
          );
          expect(expectFailure(badRepo)).toBeInstanceOf(InvalidProjectError);

          const proj = yield* alice.mutation(refs.public.projects.upsert, {
            projectId: "prj_oa",
            name: "OpenAgents",
            githubRepo: "OpenAgentsInc/openagents",
            instructions: "Follow AGENTS.md",
          });
          expect(proj.projectId).toBe("prj_oa");

          const matched = yield* alice.query(refs.public.projects.matchByRepo, {
            githubRepo: "OpenAgentsInc/openagents",
          });
          expect(matched?.projectId).toBe("prj_oa");

          // Tenant isolation: Bob cannot see Alice's project
          const bobMatched = yield* bob.query(
            refs.public.projects.matchByRepo,
            { githubRepo: "OpenAgentsInc/openagents" },
          );
          expect(bobMatched).toBeNull();

          yield* alice.mutation(refs.public.projects.remove, {
            projectId: "prj_oa",
          });
          const removeAgain = yield* Effect.result(
            alice.mutation(refs.public.projects.remove, {
              projectId: "prj_oa",
            }),
          );
          expect(expectFailure(removeAgain)).toBeInstanceOf(
            ProjectNotFoundError,
          );
        }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Conversations CRUD, sidebar ordering & batched cascading delete",
    (test) => {
      test.effect(
        "orders sidebar pinned-first then updatedMs-desc, bumps revisions, and cascades deletes in scheduled batches",
        () =>
          Effect.gen(function* () {
            vi.useFakeTimers();
            try {
              vi.setSystemTime(new Date("2026-11-28T10:00:00.000Z"));
              const c = yield* TestConfect;
              const alice = c.withIdentity(aliceIdentity);

              const c1 = yield* alice.mutation(
                refs.public.conversations.ensure,
                { externalId: "cnv_01", title: "Oldest" },
              );
              vi.advanceTimersByTime(1000);
              const c2 = yield* alice.mutation(
                refs.public.conversations.ensure,
                { externalId: "cnv_02", title: "Middle" },
              );
              vi.advanceTimersByTime(1000);
              yield* alice.mutation(refs.public.conversations.ensure, {
                externalId: "cnv_03",
                title: "Newest",
              });

              // Pin c1 (oldest) and bump revision on c2
              vi.advanceTimersByTime(1000);
              const c1Pinned = yield* alice.mutation(
                refs.public.conversations.updateMeta,
                { externalId: c1.externalId, pinned: true },
              );
              expect(c1Pinned.revision).toBe(2);

              vi.advanceTimersByTime(1000);
              const c2Updated = yield* alice.mutation(
                refs.public.conversations.updateMeta,
                { externalId: c2.externalId, title: "Middle Renamed" },
              );
              expect(c2Updated.revision).toBe(2);

              const sidebar = yield* alice.query(
                refs.public.conversations.list,
                {},
              );
              expect(sidebar.map((x) => x.externalId)).toEqual([
                "cnv_01", // pinned first
                "cnv_03", // unpinned, newest message/turn timestamp
                "cnv_02", // unpinned, metadata title rename preserves updatedMs
              ]);

              // Archive c3 and verify archive filter
              yield* alice.mutation(refs.public.conversations.updateMeta, {
                externalId: "cnv_03",
                archived: true,
              });
              const activeList = yield* alice.query(
                refs.public.conversations.list,
                { archived: false },
              );
              expect(activeList.map((x) => x.externalId)).toEqual([
                "cnv_01",
                "cnv_02",
              ]);
              const archivedList = yield* alice.query(
                refs.public.conversations.list,
                { archived: true },
              );
              expect(archivedList.map((x) => x.externalId)).toEqual(["cnv_03"]);

              // Populate cnv_01 with turns, events, and streamDeltas, then cascade-delete with tiny batchSize=2
              yield* alice.mutation(refs.public.turns.recordStart, {
                turnId: "trn_cascade_1",
                conversationId: "cnv_01",
                request: { task: "delete me", cwd: "/workspace" },
                model: "google/gemini-4-neon",
                compute: "sandbox",
                costMsat: 500,
              });
              for (let i = 1; i <= 5; i++) {
                yield* alice.mutation(refs.public.events.appendEvent, {
                  conversationId: "cnv_01",
                  turnId: "trn_cascade_1",
                  kind: "tool_progress",
                  text: `step ${i}`,
                });
              }
              for (let i = 1; i <= 4; i++) {
                yield* alice.mutation(refs.public.events.appendStreamDelta, {
                  conversationId: "cnv_01",
                  turnId: "trn_cascade_1",
                  kind: "text_delta",
                  text: `chunk ${i}`,
                });
              }

              const delRes = yield* alice.mutation(
                refs.public.conversations.deleteConversation,
                { externalId: "cnv_01", batchSize: 2 },
              );
              expect(delRes.scheduled).toBe(true);

              // Immediately hidden from public reads before scheduled batches finish
              expect(
                yield* alice.query(refs.public.conversations.get, {
                  externalId: "cnv_01",
                }),
              ).toBeNull();

              // Drain all scheduled cascade batches
              yield* c.finishAllScheduledFunctions(() => vi.runAllTimers());

              // Verify zero leftover docs for cnv_01 while cnv_02 stays intact
              const counts = yield* c.run(
                Effect.gen(function* () {
                  const reader = yield* DatabaseReader;
                  const convs = yield* reader
                    .table("conversations")
                    .index("by_account_externalId", (q) =>
                      q
                        .eq("accountId", "acct_alice_001")
                        .eq("externalId", "cnv_01"),
                    )
                    .collect()
                    .pipe(Effect.orDie);
                  const turns = yield* reader
                    .table("turns")
                    .index("by_conv_ordinal", (q) =>
                      q
                        .eq("accountId", "acct_alice_001")
                        .eq("conversationId", "cnv_01"),
                    )
                    .collect()
                    .pipe(Effect.orDie);
                  const events = yield* reader
                    .table("turnEvents")
                    .index("by_conv_seq", (q) =>
                      q
                        .eq("accountId", "acct_alice_001")
                        .eq("conversationId", "cnv_01"),
                    )
                    .collect()
                    .pipe(Effect.orDie);
                  const deltas = yield* reader
                    .table("streamDeltas")
                    .index("by_conv", (q) =>
                      q
                        .eq("accountId", "acct_alice_001")
                        .eq("conversationId", "cnv_01"),
                    )
                    .collect()
                    .pipe(Effect.orDie);
                  return {
                    convs: convs.length,
                    turns: turns.length,
                    events: events.length,
                    deltas: deltas.length,
                  };
                }),
                Schema.Struct({
                  convs: Schema.Number,
                  turns: Schema.Number,
                  events: Schema.Number,
                  deltas: Schema.Number,
                }),
              );
              expect(counts).toEqual({
                convs: 0,
                turns: 0,
                events: 0,
                deltas: 0,
              });

              const c2StillThere = yield* alice.query(
                refs.public.conversations.get,
                { externalId: "cnv_02" },
              );
              expect(c2StillThere?.title).toBe("Middle Renamed");
            } finally {
              vi.useRealTimers();
            }
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Durable turns, compute/cost invariant, checkpoints & OCC claimTurnForResume",
    (test) => {
      test.effect(
        "enforces local costMsat===0, checkpoint 64KB offload, and OCC cooldown/stopRequested/maxAttempts guards",
        () =>
          Effect.gen(function* () {
            vi.useFakeTimers();
            try {
              vi.setSystemTime(new Date("2026-11-28T11:00:00.000Z"));
              const c = yield* TestConfect;
              const alice = c.withIdentity(aliceIdentity);

              yield* alice.mutation(refs.public.conversations.ensure, {
                externalId: "cnv_turns",
                title: "Recovery Test",
              });

              // Enforce local compute costMsat === 0 invariant
              const badLocalCost = yield* Effect.result(
                alice.mutation(refs.public.turns.recordStart, {
                  turnId: "trn_bad_local",
                  conversationId: "cnv_turns",
                  request: { task: "local", cwd: "/tmp", local: true },
                  model: "inkling-2-mini",
                  compute: "local",
                  costMsat: 100,
                }),
              );
              expect(expectFailure(badLocalCost)).toBeInstanceOf(
                InvalidComputeCostError,
              );

              const badNegativeCost = yield* Effect.result(
                alice.mutation(refs.public.turns.recordStart, {
                  turnId: "trn_bad_neg",
                  conversationId: "cnv_turns",
                  request: { task: "cloud", cwd: "/tmp" },
                  model: "google/gemini-4-neon",
                  compute: "cloud",
                  costMsat: -5,
                }),
              );
              expect(expectFailure(badNegativeCost)).toBeInstanceOf(
                InvalidComputeCostError,
              );

              // Start valid sandbox turn
              const turn1 = yield* alice.mutation(
                refs.public.turns.recordStart,
                {
                  turnId: "trn_recover_1",
                  conversationId: "cnv_turns",
                  request: { task: "build", cwd: "/workspace" },
                  model: "google/gemini-4-neon",
                  compute: "sandbox",
                  costMsat: 0,
                },
              );
              expect(turn1.state).toBe(TURN_STATE_RUNNING);
              expect(turn1.ordinal).toBe(1);

              // Checkpoint >64KB rejected without checkpointStorageId
              const hugePatch = "x".repeat(70 * 1024);
              const hugeCheckpointErr = yield* Effect.result(
                alice.mutation(refs.public.turns.updateCheckpoint, {
                  turnId: "trn_recover_1",
                  workspace: {
                    version: 1,
                    capturedAtMs: Date.now(),
                    reason: "shutdown",
                    repos: [
                      {
                        dir: "openagents",
                        branch: "main",
                        headSha: "abc123",
                        patch: hugePatch,
                        untrackedFiles: [],
                      },
                    ],
                  },
                }),
              );
              expect(expectFailure(hugeCheckpointErr)).toBeInstanceOf(
                CheckpointPayloadTooLargeError,
              );

              // Store >64KB checkpoint in Convex File Storage and attach checkpointStorageId
              const cpStorageId = yield* c.run(
                Effect.gen(function* () {
                  const storage = yield* Storage;
                  return yield* storage.store(new Blob([hugePatch]));
                }),
                Schema.String,
              );
              const updatedCp = yield* alice.mutation(
                refs.public.turns.updateCheckpoint,
                {
                  turnId: "trn_recover_1",
                  checkpointStorageId: cpStorageId as any,
                },
              );
              expect(updatedCp.checkpointStorageId).toBe(cpStorageId);

              // Recoverable query lists our running turn
              const recoverable = yield* alice.query(
                refs.public.turns.listRecoverable,
                {},
              );
              expect(recoverable.map((t) => t.turnId)).toEqual([
                "trn_recover_1",
              ]);

              // 1st claim succeeds
              const claim1 = yield* alice.mutation(
                refs.public.turns.claimTurnForResume,
                {
                  turnId: "trn_recover_1",
                  reason: "sandbox_restart",
                  maxAttempts: 2,
                  cooldownMs: 10_000,
                },
              );
              expect(claim1.claimed).toBe(true);
              expect(claim1.attempt).toBe(1);

              // Immediate 2nd claim blocked by cooldown
              const claimCooldown = yield* alice.mutation(
                refs.public.turns.claimTurnForResume,
                {
                  turnId: "trn_recover_1",
                  reason: "duplicate_worker",
                  maxAttempts: 2,
                  cooldownMs: 10_000,
                },
              );
              expect(claimCooldown.claimed).toBe(false);
              expect(claimCooldown.reason).toBe("cooldown_active");

              // Advance past cooldown -> 2nd claim succeeds
              vi.advanceTimersByTime(10_500);
              const claim2 = yield* alice.mutation(
                refs.public.turns.claimTurnForResume,
                {
                  turnId: "trn_recover_1",
                  reason: "sandbox_restart_2",
                  maxAttempts: 2,
                  cooldownMs: 10_000,
                },
              );
              expect(claim2.claimed).toBe(true);
              expect(claim2.attempt).toBe(2);

              // Advance past cooldown -> 3rd claim blocked by maxAttempts
              vi.advanceTimersByTime(10_500);
              const claimMaxed = yield* alice.mutation(
                refs.public.turns.claimTurnForResume,
                {
                  turnId: "trn_recover_1",
                  maxAttempts: 2,
                  cooldownMs: 10_000,
                },
              );
              expect(claimMaxed.claimed).toBe(false);
              expect(claimMaxed.reason).toBe("max_attempts_reached");

              // Second turn: requestStop blocks claimTurnForResume immediately
              yield* alice.mutation(refs.public.turns.recordStart, {
                turnId: "trn_stop_me",
                conversationId: "cnv_turns",
                request: { task: "cancel test", cwd: "/workspace" },
                model: "google/gemini-4-neon",
                compute: "sandbox",
                costMsat: 0,
              });
              yield* alice.mutation(refs.public.turns.requestStop, {
                turnId: "trn_stop_me",
                reason: "user_stop",
              });
              const claimStopped = yield* alice.mutation(
                refs.public.turns.claimTurnForResume,
                { turnId: "trn_stop_me" },
              );
              expect(claimStopped.claimed).toBe(false);
              expect(claimStopped.reason).toBe("stop_requested");

              // Third turn: compute="local" Desktop turn must never be listed or claimed for cloud resume (#14237)
              yield* alice.mutation(refs.public.turns.recordStart, {
                turnId: "trn_local_desktop",
                conversationId: "cnv_turns",
                request: { task: "local desktop work", cwd: "/local", local: true },
                model: "google/gemini-4-neon",
                compute: "local",
                costMsat: 0,
              });
              yield* alice.mutation(refs.public.turns.recordStart, {
                turnId: "trn_sandbox_still_recoverable",
                conversationId: "cnv_turns",
                request: { task: "cloud sandbox work", cwd: "/workspace" },
                model: "google/gemini-4-neon",
                compute: "sandbox",
                costMsat: 0,
              });
              const recoverableAfterLocal = yield* alice.query(
                refs.public.turns.listRecoverable,
                { maxAttempts: 2 },
              );
              expect(recoverableAfterLocal.map((t) => t.turnId)).toEqual([
                "trn_sandbox_still_recoverable",
              ]);
              const recoverableInternal = yield* c.query(
                refs.internal.turns.listRecoverableInternal,
                { maxAttempts: 2 },
              );
              expect(recoverableInternal.map((t) => t.turnId)).toEqual([
                "trn_sandbox_still_recoverable",
              ]);
              const claimLocalPublic = yield* alice.mutation(
                refs.public.turns.claimTurnForResume,
                { turnId: "trn_local_desktop", reason: "client_reconnect" },
              );
              expect(claimLocalPublic.claimed).toBe(false);
              expect(claimLocalPublic.reason).toBe("local_compute");
              const claimLocalInternal = yield* c.mutation(
                refs.internal.turns.claimTurnForResumeInternal,
                {
                  accountId: aliceIdentity.subject,
                  turnId: "trn_local_desktop",
                  reason: "bridge_startup",
                },
              );
              expect(claimLocalInternal.claimed).toBe(false);
              expect(claimLocalInternal.reason).toBe("local_compute");
            } finally {
              vi.useRealTimers();
            }
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "streamDeltas compaction, turnEvents state transitions & >128KB File Storage offload",
    (test) => {
      test.effect(
        "appends deltas, compacts into durable turnEvents, and enforces 128KB inline cap with File Storage blob offload",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);

            yield* alice.mutation(refs.public.conversations.ensure, {
              externalId: "cnv_stream",
              title: "Streaming Turn",
            });
            yield* alice.mutation(refs.public.turns.recordStart, {
              turnId: "trn_stream_1",
              conversationId: "cnv_stream",
              request: { task: "stream", cwd: "/workspace" },
              model: "google/gemini-4-neon",
              compute: "cloud",
              costMsat: 0,
            });

            // 250ms batched stream deltas do not touch conversation lastEventSeq
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_1",
              kind: "thinking_delta",
              text: "Analyzing ",
            });
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_1",
              kind: "thinking_delta",
              text: "schema...",
            });
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_1",
              kind: "text_delta",
              text: "Hello ",
            });
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_1",
              kind: "text_delta",
              text: "world!",
            });

            const liveDeltas = yield* alice.query(
              refs.public.events.listStreamDeltas,
              { turnId: "trn_stream_1" },
            );
            expect(liveDeltas).toHaveLength(4);
            expect(liveDeltas.map((d) => d.deltaSeq)).toEqual([1, 2, 3, 4]);

            // Compact ephemeral deltas into durable turnEvents
            const compacted = yield* alice.mutation(
              refs.public.events.compactStreamDeltas,
              {
                conversationId: "cnv_stream",
                turnId: "trn_stream_1",
                model: "google/gemini-4-neon",
              },
            );
            expect(compacted.compactedDeltas).toBe(4);
            expect(compacted.createdEvents).toBe(2);
            expect(compacted.lastEventSeq).toBe(2);

            // Ephemeral streamDeltas are now gone
            const remainingDeltas = yield* alice.query(
              refs.public.events.listStreamDeltas,
              { turnId: "trn_stream_1" },
            );
            expect(remainingDeltas).toHaveLength(0);

            // Durable turnEvents contain the coalesced thinking + text chunks
            const events = yield* alice.query(refs.public.events.listEvents, {
              conversationId: "cnv_stream",
            });
            expect(events.map((e) => [e.kind, e.text])).toEqual([
              ["thinking_delta", "Analyzing schema..."],
              ["text_delta", "Hello world!"],
            ]);

            // >128KB inline event is rejected with PayloadTooLargeError
            const oversized = "A".repeat(INLINE_PAYLOAD_CAP_BYTES + 1024);
            const tooBigRes = yield* Effect.result(
              alice.mutation(refs.public.events.appendEvent, {
                conversationId: "cnv_stream",
                turnId: "trn_stream_1",
                kind: "tool_result",
                toolName: "Bash",
                text: oversized,
              }),
            );
            expect(expectFailure(tooBigRes)).toBeInstanceOf(
              PayloadTooLargeError,
            );

            // Offload >128KB payload to Convex File Storage and reference via blobStorageId
            const uploadUrl = yield* alice.mutation(
              refs.public.events.generateUploadUrl,
            );
            expect(uploadUrl.length).toBeGreaterThan(0);

            const blobStorageId = yield* c.run(
              Effect.gen(function* () {
                const storage = yield* Storage;
                return yield* storage.store(new Blob([oversized]));
              }),
              Schema.String,
            );
            const blobEvent = yield* alice.mutation(
              refs.public.events.appendEvent,
              {
                conversationId: "cnv_stream",
                turnId: "trn_stream_1",
                kind: "tool_result",
                toolName: "Bash",
                text: oversized.slice(0, 256),
                blobStorageId: blobStorageId as any,
                blobByteLength: oversized.length,
              },
            );
            expect(blobEvent.blobStorageId).toBe(blobStorageId);
            expect(blobEvent.blobByteLength).toBe(oversized.length);

            const downloadUrl = yield* alice.query(
              refs.public.events.getBlobUrl,
              { storageId: blobStorageId as any },
            );
            expect(downloadUrl).not.toBeNull();

            // Approval & terminal events advance turn state automatically
            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_1",
              kind: "approval",
              approvalStatus: "requested",
              ticket: 42,
              text: "Allow bash?",
            });
            expect(
              (
                yield* alice.query(refs.public.turns.get, {
                  turnId: "trn_stream_1",
                })
              )?.state,
            ).toBe(TURN_STATE_WAITING_APPROVAL);

            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_1",
              kind: "completed",
              text: "Done",
              compute: "cloud",
              costMsat: 250,
            });
            const doneTurn = yield* alice.query(refs.public.turns.get, {
              turnId: "trn_stream_1",
            });
            expect(doneTurn?.state).toBe(TURN_STATE_COMPLETED);
            expect(doneTurn?.costMsat).toBe(250);

            // Terminal completed events carrying error/interrupted stopReasons map to FAILED/CANCELLED (#14238)
            yield* alice.mutation(refs.public.turns.recordStart, {
              turnId: "trn_stream_err",
              conversationId: "cnv_stream",
              request: { task: "Error stopReason test", cwd: "/workspace" },
              model: "google/gemini-4-neon",
              compute: "sandbox",
              costMsat: 0,
            });
            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: "cnv_stream",
              turnId: "trn_stream_err",
              kind: "completed",
              stopReason: "error",
              text: "Upstream provider error",
              compute: "sandbox",
            });
            const errTurn = yield* alice.query(refs.public.turns.get, {
              turnId: "trn_stream_err",
            });
            expect(errTurn?.state).toBe(TURN_STATE_FAILED);
            expect(errTurn?.stopReason).toBe("error");
            expect(errTurn?.error).toBe("Upstream provider error");

            yield* alice.mutation(refs.public.turns.recordStart, {
              turnId: "trn_stream_int",
              conversationId: "cnv_stream",
              request: { task: "Interrupted stopReason test", cwd: "/workspace" },
              model: "google/gemini-4-neon",
              compute: "sandbox",
              costMsat: 0,
            });
            yield* c.mutation(refs.internal.snapshots.appendEventInternal, {
              accountId: aliceIdentity.subject,
              conversationId: "cnv_stream",
              turnId: "trn_stream_int",
              kind: "completed",
              stopReason: "interrupted",
              text: "",
              compute: "sandbox",
            });
            const intTurn = yield* alice.query(refs.public.turns.get, {
              turnId: "trn_stream_int",
            });
            expect(intTurn?.state).toBe(TURN_STATE_CANCELLED);
            expect(intTurn?.stopReason).toBe("interrupted");
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "syncOperations idempotency replay & SyncConflictError",
    (test) => {
      test.effect(
        "replays identical operation digest and rejects mismatched digest with SyncConflictError",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);

            const payload = {
              operation: "op_offline_inkling_001",
              conversation: "cnv_offline_1",
              turn: "trn_offline_1",
              title: "Offline Inkling Chat",
              compute: "local" as const,
              model: "inkling-2-mini",
              costMsat: 0,
              sourceDevice: "macos-mbp",
              userText: "Summarize my diff",
              output: "Here is your local summary.",
            };

            const first = yield* alice.mutation(
              refs.public.sync.applySync,
              payload,
            );
            expect(first.replayed).toBe(false);
            expect(first.revision).toBe(1);
            expect(first.lastEventSeq).toBe(2);

            // Exact replay returns cached reply without duplicating events
            const replay = yield* alice.mutation(
              refs.public.sync.applySync,
              payload,
            );
            expect(replay.replayed).toBe(true);
            expect(replay.revision).toBe(first.revision);
            expect(replay.lastEventSeq).toBe(first.lastEventSeq);

            const events = yield* alice.query(refs.public.events.listEvents, {
              conversationId: "cnv_offline_1",
            });
            expect(events).toHaveLength(2);

            // Same operation ID with mutated payload triggers SyncConflictError
            const conflict = yield* Effect.result(
              alice.mutation(refs.public.sync.applySync, {
                ...payload,
                output: "TAMPERED OUTPUT",
              }),
            );
            const conflictErr = expectFailure(conflict);
            expect(conflictErr).toBeInstanceOf(SyncConflictError);
            if (conflictErr instanceof SyncConflictError) {
              expect(conflictErr.operation).toBe("op_offline_inkling_001");
              expect(conflictErr.expectedDigest).not.toBe(
                conflictErr.actualDigest,
              );
            }

            // Starting a new local turn supersedes prior orphaned local RUNNING turns (#14239)
            yield* alice.mutation(refs.public.sync.applySync, {
              operation: "app-u:cnv_offline_1:trn_orphan_1",
              conversation: "cnv_offline_1",
              turn: "trn_orphan_1",
              compute: "local",
              model: "psionic/inkling-2-mini",
              costMsat: 0,
              sourceDevice: "desktop-windows",
              userText: "First local prompt interrupted by reload",
              events: [{ kind: "user_message", text: "First local prompt interrupted by reload" }],
            });
            expect(
              (yield* alice.query(refs.public.turns.get, { turnId: "trn_orphan_1" }))?.state,
            ).toBe(TURN_STATE_RUNNING);

            yield* alice.mutation(refs.public.sync.applySync, {
              operation: "app-u:cnv_offline_1:trn_next_2",
              conversation: "cnv_offline_1",
              turn: "trn_next_2",
              compute: "local",
              model: "psionic/inkling-2-mini",
              costMsat: 0,
              sourceDevice: "desktop-windows",
              userText: "Follow-up prompt after reload",
              events: [{ kind: "user_message", text: "Follow-up prompt after reload" }],
            });
            const superseded = yield* alice.query(refs.public.turns.get, {
              turnId: "trn_orphan_1",
            });
            expect(superseded?.state).toBe(TURN_STATE_CANCELLED);
            expect(superseded?.stopReason).toBe("interrupted");
            const activeNext = yield* alice.query(refs.public.turns.get, {
              turnId: "trn_next_2",
            });
            expect(activeNext?.state).toBe(TURN_STATE_RUNNING);
            expect(activeNext?.model).toBe("psionic/inkling-2-mini");
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Environments atomic single-default toggle",
    (test) => {
      test.effect(
        "ensures at most one default environment per account atomically and validates repos",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);

            const bad = yield* Effect.result(
              alice.mutation(refs.public.environments.upsert, {
                name: "Bad Repo",
                repos: [{ slug: "invalid_repo_slug" }],
              }),
            );
            expect(expectFailure(bad)).toBeInstanceOf(InvalidEnvironmentError);

            const envA = yield* alice.mutation(
              refs.public.environments.upsert,
              {
                envId: "env_alpha",
                name: "Alpha",
                repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }],
                isDefault: true,
              },
            );
            expect(envA.isDefault).toBe(true);

            const envB = yield* alice.mutation(
              refs.public.environments.upsert,
              {
                envId: "env_beta",
                name: "Beta",
                repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
                isDefault: true,
              },
            );
            expect(envB.isDefault).toBe(true);

            const envs = yield* alice.query(refs.public.environments.list);
            const defaults = envs.filter((e) => e.isDefault);
            expect(defaults).toHaveLength(1);
            expect(defaults[0]!.envId).toBe("env_beta");

            yield* alice.mutation(refs.public.environments.remove, {
              envId: "env_alpha",
            });
            expect(
              yield* alice.query(refs.public.environments.get, {
                envId: "env_alpha",
              }),
            ).toBeNull();
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "GitHub public status projection vs strictly internal token storage",
    (test) => {
      test.effect(
        "exposes status via public query, keeps tokens strictly internal, and wipes tokens on disconnect",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);

            // Public refs MUST NOT expose token read/write functions at type level
            // and Convex registrations MUST mark them strictly `isInternal: true`.
            expectTypeOf<keyof typeof refs.public.github>().toEqualTypeOf<
              "getStatus" | "disconnect"
            >();
            expect(githubConvex.getTokenInternal.isInternal).toBe(true);
            expect(githubConvex.setConnectionInternal.isInternal).toBe(true);
            expect(githubConvex.getStatus.isPublic).toBe(true);

            yield* c.mutation(refs.internal.github.setConnectionInternal, {
              accountId: "acct_alice_001",
              connected: true,
              login: "alice-dev",
              scopes: ["repo", "read:user"],
              tokenEnc: "aes256gcm:ciphertext",
              keyVersion: "v1",
            });

            const status = yield* alice.query(refs.public.github.getStatus);
            expect(status?.connected).toBe(true);
            expect(status?.login).toBe("alice-dev");
            expect("tokenEnc" in (status ?? {})).toBe(false);

            const internalToken = yield* c.query(
              refs.internal.github.getTokenInternal,
              { accountId: "acct_alice_001" },
            );
            expect(internalToken?.tokenEnc).toBe("aes256gcm:ciphertext");

            yield* alice.mutation(refs.public.github.disconnect);
            const afterDisconnect = yield* alice.query(
              refs.public.github.getStatus,
            );
            expect(afterDisconnect?.connected).toBe(false);
            const tokenAfterDisconnect = yield* c.query(
              refs.internal.github.getTokenInternal,
              { accountId: "acct_alice_001" },
            );
            expect(tokenAfterDisconnect).toBeNull();
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "Desktop host relay lifecycle, >256KB stdout offload & monotonic epoch revocation",
    (test) => {
      test.effect(
        "runs register -> grant -> enqueue -> pendingForHost -> claim -> complete -> audit and rejects stale grant on epoch bump",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);

            const host = yield* alice.mutation(
              refs.public.desktop.registerHost,
              {
                hostId: "host_mbp_alice_01",
                label: "Alice MacBook Pro",
                hostname: "alice-mbp.local",
                platform: "darwin",
                arch: "arm64",
                workspaceRoots: ["/Users/alice/work"],
                capabilities: ["terminal", "git"],
              },
            );
            expect(host.epoch).toBe(1);

            yield* alice.mutation(refs.public.desktop.heartbeatHost, {
              hostId: "host_mbp_alice_01",
            });

            // Reject grant outside admitted workspace roots
            const badGrant = yield* Effect.result(
              alice.mutation(refs.public.desktop.issueGrant, {
                hostId: "host_mbp_alice_01",
                workspaceRoots: ["/etc"],
              }),
            );
            const badGrantErr = expectFailure(badGrant);
            expect(badGrantErr).toBeInstanceOf(DesktopRefusalError);
            if (badGrantErr instanceof DesktopRefusalError) {
              expect(badGrantErr.code).toBe("outside_workspace");
            }

            const grant = yield* alice.mutation(
              refs.public.desktop.issueGrant,
              {
                hostId: "host_mbp_alice_01",
                grantId: "grt_alice_1",
                rights: ["observe", "operate", "terminal"],
                workspaceRoots: ["/Users/alice/work/openagents"],
              },
            );
            expect(grant.epoch).toBe(1);

            const hostsList = yield* alice.query(refs.public.desktop.listHosts);
            expect(hostsList).toHaveLength(1);
            expect(hostsList[0]!.online).toBe(true);
            expect(hostsList[0]!.activeGrants).toHaveLength(1);

            // Reject cwd outside grant root
            const outsideCwd = yield* Effect.result(
              alice.mutation(refs.public.desktop.enqueueExec, {
                hostId: "host_mbp_alice_01",
                grantId: "grt_alice_1",
                command: "ls",
                cwd: "/Users/alice/work/other-repo",
              }),
            );
            const outsideErr = expectFailure(outsideCwd);
            expect(outsideErr).toBeInstanceOf(DesktopRefusalError);
            if (outsideErr instanceof DesktopRefusalError) {
              expect(outsideErr.code).toBe("outside_workspace");
            }

            // Enqueue valid exec
            const enqueued = yield* alice.mutation(
              refs.public.desktop.enqueueExec,
              {
                hostId: "host_mbp_alice_01",
                grantId: "grt_alice_1",
                execId: "exe_001",
                command: "git status -sb",
                cwd: "/Users/alice/work/openagents/apps",
              },
            );
            expect(enqueued.status).toBe("pending");

            const pending = yield* alice.query(
              refs.public.desktop.pendingForHost,
              { hostId: "host_mbp_alice_01" },
            );
            expect(pending.map((e) => e.execId)).toEqual(["exe_001"]);

            // Claim exec
            const claimed = yield* alice.mutation(
              refs.public.desktop.claimExec,
              { execId: "exe_001", claimedBy: "daemon-1" },
            );
            expect(claimed.status).toBe("claimed");

            // Double claim fails
            const doubleClaim = yield* Effect.result(
              alice.mutation(refs.public.desktop.claimExec, {
                execId: "exe_001",
                claimedBy: "daemon-2",
              }),
            );
            expect(expectFailure(doubleClaim)).toBeInstanceOf(
              DesktopRefusalError,
            );

            // >256KB inline stdout rejected; offloaded stdoutStorageId succeeds
            const bigStdout = "Z".repeat(DESKTOP_STDOUT_INLINE_CAP_BYTES + 100);
            const tooBigStdout = yield* Effect.result(
              alice.mutation(refs.public.desktop.completeExec, {
                execId: "exe_001",
                status: "completed",
                exitCode: 0,
                stdout: bigStdout,
              }),
            );
            expect(expectFailure(tooBigStdout)).toBeInstanceOf(
              DesktopRefusalError,
            );

            const stdoutStorageId = yield* c.run(
              Effect.gen(function* () {
                const storage = yield* Storage;
                return yield* storage.store(new Blob([bigStdout]));
              }),
              Schema.String,
            );

            const completed = yield* alice.mutation(
              refs.public.desktop.completeExec,
              {
                execId: "exe_001",
                status: "completed",
                exitCode: 0,
                stdout: bigStdout.slice(0, 128),
                stdoutStorageId: stdoutStorageId as any,
                truncated: true,
                durationMs: 42,
              },
            );
            expect(completed.status).toBe("completed");
            expect(completed.stdoutStorageId).toBe(stdoutStorageId);

            const watched = yield* alice.query(refs.public.desktop.watchExec, {
              execId: "exe_001",
            });
            expect(watched?.exitCode).toBe(0);

            const auditBeforeRevoke = yield* alice.query(
              refs.public.desktop.listAudit,
              {},
            );
            expect(auditBeforeRevoke.map((a) => a.action)).toContain(
              "exec_completed",
            );

            // Revoke host -> bumps epoch 1 -> 2 and revokes active grants
            const rev = yield* alice.mutation(refs.public.desktop.revokeHost, {
              hostId: "host_mbp_alice_01",
              reason: "laptop_lost",
            });
            expect(rev.epoch).toBe(2);
            expect(rev.revokedCount).toBe(1);

            // Reusing stale grant immediately fails with stale_epoch
            const staleAttempt = yield* Effect.result(
              alice.mutation(refs.public.desktop.enqueueExec, {
                hostId: "host_mbp_alice_01",
                grantId: "grt_alice_1",
                command: "whoami",
                cwd: "/Users/alice/work/openagents",
              }),
            );
            const staleErr = expectFailure(staleAttempt);
            expect(staleErr).toBeInstanceOf(DesktopRefusalError);
            if (staleErr instanceof DesktopRefusalError) {
              expect(staleErr.code).toBe("stale_epoch");
            }
          }),
      );
    },
  );

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "accountBalances, referralStats projections, maintenance cleanup & HTTP /health",
    (test) => {
      test.effect(
        "upserts balances/referrals internally and serves account-scoped read-only public queries",
        () =>
          Effect.gen(function* () {
            const c = yield* TestConfect;
            const alice = c.withIdentity(aliceIdentity);
            const bob = c.withIdentity(bobIdentity);

            // Verify read-only boundary on public API & internal-only Convex registration
            expectTypeOf<
              "upsertBalanceInternal" extends keyof typeof refs.public.accounts
                ? true
                : false
            >().toEqualTypeOf<false>();
            expectTypeOf<
              "upsertReferralStatsInternal" extends keyof typeof refs.public.accounts
                ? true
                : false
            >().toEqualTypeOf<false>();
            expect(accountsConvex.upsertBalanceInternal.isInternal).toBe(true);
            expect(accountsConvex.upsertReferralStatsInternal.isInternal).toBe(
              true,
            );
            expect(accountsConvex.getBalance.isPublic).toBe(true);
            expect(accountsConvex.getReferralStats.isPublic).toBe(true);

            yield* c.mutation(refs.internal.accounts.upsertBalanceInternal, {
              accountId: "acct_alice_001",
              paidMsat: 5_000_000,
              promoMicros: 12_500_000,
              promoNearestExpiryMs: 1_800_000_000_000,
            });
            yield* c.mutation(
              refs.internal.accounts.upsertReferralStatsInternal,
              {
                accountId: "acct_alice_001",
                code: "ALICE42",
                vanityHandle: "alice",
                pendingCount: 2,
                activatedCount: 7,
                earnedMicros: 35_000_000,
                kickbackMicros: 1_200_000,
              },
            );

            const aliceBal = yield* alice.query(
              refs.public.accounts.getBalance,
              {},
            );
            expect(aliceBal?.paidMsat).toBe(5_000_000);
            expect(aliceBal?.promoMicros).toBe(12_500_000);

            const aliceRef = yield* alice.query(
              refs.public.accounts.getReferralStats,
            );
            expect(aliceRef?.code).toBe("ALICE42");
            expect(aliceRef?.activatedCount).toBe(7);

            // Tenant isolation: Bob sees null
            expect(
              yield* bob.query(refs.public.accounts.getBalance, {}),
            ).toBeNull();
            expect(
              yield* bob.query(refs.public.accounts.getReferralStats),
            ).toBeNull();
          }),
      );

      test.effect(
        "prunes expired syncOperations, stale revokedSessions, and orphaned streamDeltas while responding to HTTP /health",
        () =>
          Effect.gen(function* () {
            vi.useFakeTimers();
            try {
              vi.setSystemTime(new Date("2026-10-01T00:00:00.000Z"));
              const c = yield* TestConfect;
              const alice = c.withIdentity(aliceIdentity);

              // Seed old records at Oct 1
              yield* alice.mutation(refs.public.sync.applySync, {
                operation: "op_old",
                conversation: "cnv_maint",
                title: "Old",
              });
              yield* alice.mutation(refs.public.events.appendStreamDelta, {
                conversationId: "cnv_maint",
                turnId: "trn_orphan",
                kind: "text_delta",
                text: "stale delta",
              });
              yield* c.mutation(refs.internal.accounts.revokeSessionInternal, {
                accountId: "acct_alice_001",
                sid: "sid_very_old",
              });

              // Advance 35 days to Nov 5 and seed fresh records
              vi.advanceTimersByTime(35 * 24 * 60 * 60 * 1000);
              yield* alice.mutation(refs.public.sync.applySync, {
                operation: "op_fresh",
                conversation: "cnv_maint",
                title: "Fresh",
              });

              const syncClean = yield* c.mutation(
                refs.internal.maintenance.cleanupExpiredSyncOperations,
                {},
              );
              expect(syncClean.deletedCount).toBe(1);

              const revClean = yield* c.mutation(
                refs.internal.maintenance.cleanupStaleRevokedSessions,
                {},
              );
              expect(revClean.deletedCount).toBe(1);

              const deltaClean = yield* c.mutation(
                refs.internal.maintenance.cleanupOrphanedStreamDeltas,
                {},
              );
              expect(deltaClean.deletedCount).toBe(1);

              // Fresh sync op survived
              expect(
                yield* alice.query(refs.public.sync.getOperation, {
                  operation: "op_fresh",
                }),
              ).not.toBeNull();
              expect(
                yield* alice.query(refs.public.sync.getOperation, {
                  operation: "op_old",
                }),
              ).toBeNull();

              // HTTP /health endpoint works via Confect HttpRouter
              const healthRes = yield* c.fetch("/health");
              expect(healthRes.status).toBe(200);
              const body = (yield* Effect.promise(() => healthRes.json())) as {
                ok: boolean;
                service: string;
              };
              expect(body).toEqual({ ok: true, service: "openagents-convex" });

              // HTTP POST /internal/revoke-session enforces OA_CONVEX_INTERNAL_SECRET and immediately revokes sid
              const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"];
              process.env["OA_CONVEX_INTERNAL_SECRET"] = "test_internal_revoke_secret";
              try {
                const unauthRes = yield* c.fetch("/internal/revoke-session", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ accountId: "acct_alice_001", sid: "sid_http_revoked" }),
                });
                expect(unauthRes.status).toBe(401);

                const okRes = yield* c.fetch("/internal/revoke-session", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    authorization: "Bearer test_internal_revoke_secret",
                  },
                  body: JSON.stringify({
                    accountId: "acct_alice_001",
                    sid: "sid_http_revoked",
                    reason: "logout",
                  }),
                });
                expect(okRes.status).toBe(200);

                const revokedSessionClient = c.withIdentity({
                  subject: "acct_alice_001",
                  sid: "sid_http_revoked",
                  trust: "L1",
                });
                const revokedExit = yield* revokedSessionClient
                  .query(refs.public.accounts.me, {})
                  .pipe(Effect.exit);
                expect(revokedExit._tag).toBe("Failure");
              } finally {
                if (prevSecret === undefined) {
                  delete process.env["OA_CONVEX_INTERNAL_SECRET"];
                } else {
                  process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret;
                }
              }
            } finally {
              vi.useRealTimers();
            }
          }),
      );
    },
  );
});
