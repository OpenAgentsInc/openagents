import type { WebSocketClient } from "@confect/js"
import { TestConfect as TestConfect_ } from "@confect/test"
import { Query } from "effect/ui"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, PubSub, Redacted, Stream } from "effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { UnauthenticatedError } from "../../confect/middleware/RequireAccount.spec"
import type { SessionSnapshotPayload } from "../../confect/snapshots.spec"
import {
  TURN_STATE_COMPLETED,
  TURN_STATE_RUNNING
} from "../../confect/shared/schemas"
import {
  foldConvexSnapshotToSessionSnapshot,
  SessionStream
} from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  ConversationsQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  ProjectsQuery
} from "../client/queries/WorkspaceQueries.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { ConvexAdminClient, type ConvexDesktopExecDoc } from "../server/ConvexAdminClient.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, modules)

const aliceIdentity = {
  subject: "acct_alice_p2a",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_p2a",
  trust: "L2",
  orgId: "org_openagents"
}

const bobIdentity = {
  subject: "acct_bob_p2a",
  issuer: "https://openagents.com",
  email: "bob@openagents.com",
  sid: "sid_bob_p2a",
  trust: "L1"
}

interface RecordedConvexHttpCall {
  readonly endpoint: "query" | "mutation" | "action"
  readonly path: string
  readonly args: Record<string, unknown>
  readonly authHeader: string
  readonly format: string
}

const makeMockConvexFetch = (
  handler: (call: RecordedConvexHttpCall) => unknown
): {
  readonly fetchImpl: typeof fetch
  readonly calls: Array<RecordedConvexHttpCall>
} => {
  const calls: Array<RecordedConvexHttpCall> = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString()
    const endpoint = url.endsWith("/api/query")
      ? "query"
      : url.endsWith("/api/mutation")
        ? "mutation"
        : "action"
    const headers = new Headers(init?.headers)
    const rawBody = typeof init?.body === "string" ? init.body : "{}"
    const parsed = JSON.parse(rawBody) as {
      readonly path: string
      readonly args: Record<string, unknown>
      readonly format: string
    }
    const call: RecordedConvexHttpCall = {
      endpoint,
      path: parsed.path,
      args: parsed.args ?? {},
      authHeader: headers.get("authorization") ?? "",
      format: parsed.format ?? ""
    }
    calls.push(call)
    const value = handler(call)
    return new Response(JSON.stringify({ status: "success", value }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })
  }) as typeof fetch
  return { fetchImpl, calls }
}

const sampleSnapshot = (overrides: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  sessionId: "cnv_phase2a",
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: "Cached Phase 2A Chat",
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [
    {
      id: "msg-1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Cached prompt",
      tools: [],
      ending: null,
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null,
  ...overrides
})

describe("Phase 2A: Web Confect Snapshots, IndexedDB LocalCache, Server Convex Adapters & Reactive Streams", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "Confect snapshots:getSessionSnapshot & server-bridge internal functions",
    (test) => {
      test.effect(
        "guards getSessionSnapshot with RequireAccount, isolates tenants, and folds live streamDeltas + compacted turnEvents cleanly",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)
            const bob = c.withIdentity(bobIdentity)

            // 1. Unauthenticated caller rejected
            const unauth = yield* Effect.result(
              c.query(refs.public.snapshots.getSessionSnapshot, {
                conversationId: "cnv_snap_1"
              })
            )
            expect(unauth._tag).toBe("Failure")
            if (unauth._tag === "Failure") {
              expect(unauth.failure).toBeInstanceOf(UnauthenticatedError)
            }

            // 2. Seed conversation, running turn, durable user_message + started, and ephemeral streamDeltas
            yield* alice.mutation(refs.public.conversations.ensure, {
              externalId: "cnv_snap_1",
              title: "Phase 2A Live Sync",
              workspace: "/workspace/openagents.com",
              sourceDevice: "web"
            })
            yield* alice.mutation(refs.public.turns.recordStart, {
              turnId: "trn_snap_1",
              conversationId: "cnv_snap_1",
              request: { task: "Verify Convex snapshot", cwd: "/workspace/openagents.com" },
              model: "google/gemini-4-neon",
              compute: "sandbox"
            })
            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              kind: "user_message",
              text: "Verify Convex snapshot",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })
            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              kind: "started",
              text: "",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              kind: "thinking_delta",
              text: "Checking Confect snapshot query..."
            })
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              kind: "text_delta",
              text: "Streaming live over "
            })
            yield* alice.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              kind: "text_delta",
              text: "self-hosted Convex!"
            })

            const livePayload = yield* alice.query(
              refs.public.snapshots.getSessionSnapshot,
              { conversationId: "cnv_snap_1" }
            )
            expect(livePayload.conversation?.title).toBe("Phase 2A Live Sync")
            expect(livePayload.events).toHaveLength(2)
            expect(livePayload.streamDeltas).toHaveLength(3)
            expect(livePayload.latestTurn?.turnId).toBe("trn_snap_1")
            expect(livePayload.latestTurn?.state).toBe(TURN_STATE_RUNNING)

            const liveFolded = foldConvexSnapshotToSessionSnapshot("cnv_snap_1", livePayload)
            expect(liveFolded.status).toBe("running")
            expect(liveFolded.title).toBe("Phase 2A Live Sync")
            expect(liveFolded.messages).toHaveLength(2)
            expect(liveFolded.messages[0]!.text).toBe("Verify Convex snapshot")
            expect(liveFolded.messages[1]!.thinking).toBe("Checking Confect snapshot query...")
            expect(liveFolded.messages[1]!.text).toBe("Streaming live over self-hosted Convex!")
            expect(liveFolded.messages[1]!.streaming).toBe(true)

            // 3. Tenant isolation: Bob sees empty payload for Alice's conversation
            const bobPayload = yield* bob.query(
              refs.public.snapshots.getSessionSnapshot,
              { conversationId: "cnv_snap_1" }
            )
            expect(bobPayload.conversation).toBeNull()
            expect(bobPayload.events).toHaveLength(0)
            expect(bobPayload.streamDeltas).toHaveLength(0)
            expect(bobPayload.latestTurn).toBeNull()

            // 4. Compact deltas and complete turn -> settled ready snapshot
            yield* alice.mutation(refs.public.events.compactStreamDeltas, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })
            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: "cnv_snap_1",
              turnId: "trn_snap_1",
              kind: "completed",
              text: "Streaming live over self-hosted Convex!",
              stopReason: "finished",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })

            const finalPayload = yield* alice.query(
              refs.public.snapshots.getSessionSnapshot,
              { conversationId: "cnv_snap_1" }
            )
            expect(finalPayload.streamDeltas).toHaveLength(0)
            expect(finalPayload.latestTurn?.state).toBe(TURN_STATE_COMPLETED)

            const finalFolded = foldConvexSnapshotToSessionSnapshot("cnv_snap_1", finalPayload)
            expect(finalFolded.status).toBe("ready")
            expect(finalFolded.messages[1]!.streaming).toBe(false)
            expect(finalFolded.messages[1]!.ending).toBe("finished")
            expect(finalFolded.messages[1]!.text).toBe("Streaming live over self-hosted Convex!")
          })
      )

      test(
        "interleaves live thinking_delta streamDeltas chronologically around durable tool_call/tool_result events",
        () => {
          const payload = {
            conversation: {
              externalId: "cnv_order_1",
              title: "Doc Read Order",
              workspace: "/workspace/cnv_order_1",
              sourceDevice: "web",
              lastEventSeq: 4,
              updatedMs: 5000,
              createdMs: 1000
            },
            events: [
              {
                conversationId: "cnv_order_1",
                turnId: "trn_order_1",
                sequence: 1,
                kind: "user_message",
                text: "can you read the doc",
                toolId: "",
                toolName: "",
                toolArgs: "",
                diff: "",
                failed: false,
                approvalStatus: "",
                compute: "sandbox",
                model: "google/gemini-4-neon",
                costMsat: 0,
                sourceDevice: "web",
                workspace: "",
                usage: null,
                stopReason: "",
                createdMs: 1000
              },
              {
                conversationId: "cnv_order_1",
                turnId: "trn_order_1",
                sequence: 2,
                kind: "started",
                text: "",
                toolId: "",
                toolName: "",
                toolArgs: "",
                diff: "",
                failed: false,
                approvalStatus: "",
                compute: "sandbox",
                model: "google/gemini-4-neon",
                costMsat: 0,
                sourceDevice: "cloud-sandbox",
                workspace: "",
                usage: null,
                stopReason: "",
                createdMs: 1010
              },
              {
                conversationId: "cnv_order_1",
                turnId: "trn_order_1",
                sequence: 3,
                kind: "tool_call",
                text: "",
                toolId: "tool-1",
                toolName: "Bash",
                toolArgs: "oa-mcp call openagents.docs.list '{}'",
                diff: "",
                failed: false,
                approvalStatus: "",
                compute: "sandbox",
                model: "google/gemini-4-neon",
                costMsat: 0,
                sourceDevice: "cloud-sandbox",
                workspace: "",
                usage: null,
                stopReason: "",
                createdMs: 2000
              },
              {
                conversationId: "cnv_order_1",
                turnId: "trn_order_1",
                sequence: 4,
                kind: "tool_result",
                text: "{\"docs\":[{\"id\":\"doc_1\"}]}",
                toolId: "tool-1",
                toolName: "Bash",
                toolArgs: "oa-mcp call openagents.docs.list '{}'",
                diff: "",
                failed: false,
                approvalStatus: "",
                compute: "sandbox",
                model: "google/gemini-4-neon",
                costMsat: 0,
                sourceDevice: "cloud-sandbox",
                workspace: "",
                usage: null,
                stopReason: "0",
                createdMs: 2500
              }
            ],
            streamDeltas: [
              {
                conversationId: "cnv_order_1",
                turnId: "trn_order_1",
                deltaSeq: 1,
                kind: "thinking_delta",
                text: "**Checking docs** First list the team docs.",
                createdMs: 1500
              },
              {
                conversationId: "cnv_order_1",
                turnId: "trn_order_1",
                deltaSeq: 2,
                kind: "thinking_delta",
                text: "**Reading doc** Now fetch doc_1.",
                createdMs: 3000
              }
            ],
            latestTurn: {
              turnId: "trn_order_1",
              state: TURN_STATE_RUNNING,
              model: "google/gemini-4-neon",
              compute: "sandbox",
              workspace: "",
              createdMs: 1000,
              updatedMs: 3000
            }
          } as unknown as Parameters<typeof foldConvexSnapshotToSessionSnapshot>[1]

          const folded = foldConvexSnapshotToSessionSnapshot("cnv_order_1", payload, {
            nowMs: 3500
          })
          const assistant = folded.messages[1]!
          expect(assistant.activity?.map((item) => item.kind)).toEqual([
            "thought",
            "command",
            "thought"
          ])
          expect(assistant.activity?.[0]?.text).toContain("Checking docs")
          expect(assistant.activity?.[1]?.command).toContain("openagents.docs.list")
          expect(assistant.activity?.[2]?.text).toContain("Reading doc")
          expect(assistant.activity?.[2]?.running).toBe(true)
        }
      )

      test.effect(
        "follows canonical conversationId via turnId when an in-flight worker appends with a pre-migration legacy conversationId",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const acct = "acct_split_guard"
            const legacyId = "thr_legacy_inflight_1"
            const turnId = "trn_inflight_split_1"

            // 1. Start a conversation + active turn under a legacy thr_* ID
            yield* c.mutation(refs.internal.snapshots.ensureConversationInternal, {
              accountId: acct,
              externalId: legacyId,
              title: "Original In-Flight Thread",
              workspace: `/workspace/${legacyId}`,
              sourceDevice: "web"
            })
            yield* c.mutation(refs.internal.snapshots.recordTurnStartInternal, {
              accountId: acct,
              conversationId: legacyId,
              turnId,
              request: { task: "Implement #14155", cwd: `/workspace/${legacyId}` },
              model: "google/gemini-4-neon",
              compute: "sandbox"
            })
            yield* c.mutation(refs.internal.snapshots.appendEventInternal, {
              accountId: acct,
              conversationId: legacyId,
              turnId,
              kind: "user_message",
              text: "Implement #14155",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })

            // 2. Run the UUID migration while the turn is still in flight
            const mig = yield* c.mutation(
              refs.internal.maintenance.migrateUserFacingIdsToUuids,
              { dryRun: false }
            )
            const rewrite = mig.conversationRewrites.find((r) => r.oldId === legacyId)
            expect(rewrite).toBeDefined()
            const migratedUuid = rewrite!.newId
            expect(migratedUuid).not.toBe(legacyId)

            // 3. In-flight worker continues appending events with the stale legacyId + same turnId
            const completedEv = yield* c.mutation(refs.internal.snapshots.appendEventInternal, {
              accountId: acct,
              conversationId: legacyId,
              turnId,
              kind: "completed",
              text: "Implemented Pilot Wave 1, Issue #14155.",
              stopReason: "finished",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })

            // Event must land on the migrated UUID conversation, NOT recreate a split-brain legacyId thread
            expect(completedEv.conversationId).toBe(migratedUuid)
            expect(completedEv.sequence).toBe(2)

            const orphanConv = yield* c.query(refs.internal.snapshots.getConversationInternal, {
              accountId: acct,
              externalId: legacyId
            })
            expect(orphanConv).toBeNull()

            const canonicalConv = yield* c.query(refs.internal.snapshots.getConversationInternal, {
              accountId: acct,
              externalId: migratedUuid
            })
            expect(canonicalConv?.title).toBe("Original In-Flight Thread")
            expect(canonicalConv?.lastEventSeq).toBe(2)

            const canonicalEvents = yield* c.query(refs.internal.snapshots.listEventsInternal, {
              accountId: acct,
              conversationId: migratedUuid
            })
            expect(canonicalEvents).toHaveLength(2)
            expect(canonicalEvents[0]!.kind).toBe("user_message")
            expect(canonicalEvents[1]!.kind).toBe("completed")
          })
      )

      test.effect(
        "executes server-bridge internal functions for conversations, sync, turns, environments, github, and desktop relay",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const acct = "acct_bridge_srv"

            // Conversations + Events + Sync idempotency & conflict
            const conv = yield* c.mutation(refs.internal.snapshots.ensureConversationInternal, {
              accountId: acct,
              externalId: "cnv_srv_1",
              title: "Server Bridge Thread",
              workspace: "/workspace",
              sourceDevice: "web"
            })
            expect(conv.externalId).toBe("cnv_srv_1")

            const ev = yield* c.mutation(refs.internal.snapshots.appendEventInternal, {
              accountId: acct,
              conversationId: "cnv_srv_1",
              turnId: "trn_srv_1",
              kind: "user_message",
              text: "Hello from server",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })
            expect(ev.sequence).toBe(1)

            const sync1 = yield* c.mutation(refs.internal.snapshots.applySyncInternal, {
              accountId: acct,
              operation: "op_srv_1",
              conversation: "cnv_srv_1",
              turn: "trn_srv_1",
              compute: "sandbox",
              events: [{ kind: "completed", text: "Done!", stopReason: "finished" }]
            })
            expect(sync1.ok).toBe(true)
            expect(sync1.reply?.replayed).toBe(false)
            expect(sync1.reply?.lastEventSeq).toBe(2)

            const syncReplay = yield* c.mutation(refs.internal.snapshots.applySyncInternal, {
              accountId: acct,
              operation: "op_srv_1",
              conversation: "cnv_srv_1",
              turn: "trn_srv_1",
              compute: "sandbox",
              events: [{ kind: "completed", text: "Done!", stopReason: "finished" }]
            })
            expect(syncReplay.ok).toBe(true)
            expect(syncReplay.reply?.replayed).toBe(true)

            const syncConflict = yield* c.mutation(refs.internal.snapshots.applySyncInternal, {
              accountId: acct,
              operation: "op_srv_1",
              conversation: "cnv_srv_1",
              turn: "trn_srv_1",
              compute: "sandbox",
              events: [{ kind: "completed", text: "DIFFERENT!", stopReason: "finished" }]
            })
            expect(syncConflict.ok).toBe(false)
            expect(syncConflict.status).toBe(409)

            // Environments internal bridge (atomic default toggle + fallback on delete)
            yield* c.mutation(refs.internal.snapshots.upsertEnvironmentInternal, {
              accountId: acct,
              envId: "env_openagents_default",
              name: "Default",
              description: "Built-in",
              image: "oa-sandbox:trixie-coax",
              repos: [],
              setupCommand: "",
              isDefault: true
            })
            yield* c.mutation(refs.internal.snapshots.upsertEnvironmentInternal, {
              accountId: acct,
              envId: "env_custom_1",
              name: "Custom",
              description: "Custom env",
              image: "oa-sandbox:trixie-coax",
              repos: [{ slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" }],
              setupCommand: "pnpm install",
              isDefault: true
            })
            const envsAfterCustom = yield* c.query(
              refs.internal.snapshots.listEnvironmentsInternal,
              { accountId: acct }
            )
            expect(envsAfterCustom.find((e) => e.envId === "env_custom_1")?.isDefault).toBe(true)
            expect(envsAfterCustom.find((e) => e.envId === "env_openagents_default")?.isDefault).toBe(false)

            const removed = yield* c.mutation(refs.internal.snapshots.removeEnvironmentInternal, {
              accountId: acct,
              envId: "env_custom_1",
              fallbackDefaultEnvId: "env_openagents_default"
            })
            expect(removed).toBe(true)
            const defEnv = yield* c.query(refs.internal.snapshots.getEnvironmentInternal, {
              accountId: acct,
              envId: "env_openagents_default"
            })
            expect(defEnv?.isDefault).toBe(true)

            // GitHub internal bridge
            yield* c.mutation(refs.internal.github.setConnectionInternal, {
              accountId: acct,
              connected: true,
              login: "octocat",
              scopes: ["repo", "read:user"],
              needsReauth: false,
              tokenEnc: "v1:enc",
              keyVersion: "v2-json"
            })
            const ghStatus = yield* c.query(refs.internal.snapshots.getGitHubStatusInternal, {
              accountId: acct
            })
            expect(ghStatus?.connected).toBe(true)
            expect(ghStatus?.login).toBe("octocat")
            yield* c.mutation(refs.internal.snapshots.disconnectGitHubInternal, {
              accountId: acct
            })
            const ghTokenAfter = yield* c.query(refs.internal.github.getTokenInternal, {
              accountId: acct
            })
            expect(ghTokenAfter).toBeNull()

            // Desktop Host internal bridge (register -> grant -> enqueue -> claim -> complete -> revoke)
            const hostSummary = yield* c.mutation(
              refs.internal.snapshots.registerDesktopHostInternal,
              {
                accountId: acct,
                hostId: "host_mbp_001",
                label: "MacBook Pro",
                hostname: "mbp.local",
                platform: "darwin",
                arch: "arm64",
                generation: 1,
                workspaceRoots: ["/Users/dev/work/openagents"],
                capabilities: ["terminal"]
              }
            )
            expect(hostSummary.online).toBe(true)
            expect(hostSummary.host.epoch).toBe(0)

            const grantRes = yield* c.mutation(refs.internal.snapshots.issueDesktopGrantInternal, {
              accountId: acct,
              hostId: "host_mbp_001",
              grantId: "gr_001",
              rights: ["terminal"],
              ttlMs: 3_600_000
            })
            expect(grantRes.ok).toBe(true)

            const enq = yield* c.mutation(refs.internal.snapshots.enqueueDesktopExecInternal, {
              accountId: acct,
              hostId: "host_mbp_001",
              grantId: "gr_001",
              execId: "req_001",
              command: "git status",
              cwd: "/Users/dev/work/openagents",
              timeoutMs: 30_000
            })
            expect(enq.ok).toBe(true)

            const claimed = yield* c.mutation(
              refs.internal.snapshots.claimNextDesktopExecInternal,
              { accountId: acct, hostId: "host_mbp_001" }
            )
            expect(claimed.ok).toBe(true)
            expect(claimed.request?.execId).toBe("req_001")
            expect(claimed.request?.status).toBe("claimed")

            const completed = yield* c.mutation(
              refs.internal.snapshots.completeDesktopExecInternal,
              {
                accountId: acct,
                hostId: "host_mbp_001",
                execId: "req_001",
                status: "completed",
                exitCode: 0,
                stdout: "nothing to commit\n",
                stderr: "",
                truncated: false
              }
            )
            expect(completed).toBe(true)

            const fetchedExec = yield* c.query(refs.internal.snapshots.getDesktopExecInternal, {
              accountId: acct,
              execId: "req_001"
            })
            expect(fetchedExec?.status).toBe("completed")
            expect(fetchedExec?.stdout).toBe("nothing to commit\n")

            const revoked = yield* c.mutation(
              refs.internal.snapshots.revokeDesktopHostInternal,
              { accountId: acct, hostId: "host_mbp_001", reason: "rotate" }
            )
            expect(revoked.ok).toBe(true)
            expect(revoked.epoch).toBe(1)
            expect(revoked.revokedCount).toBe(1)
          })
      )
    }
  )

  it.effect("LocalCache reads, writes, isolates accounts, and clears cleanly", () =>
    Effect.gen(function*() {
      const cache = LocalCache.makeMemory()
      const aliceConvs: ReadonlyArray<ConversationSummary> = [
        {
          id: "cnv_alice_1",
          account: "acct_alice",
          revision: 1,
          title: "Alice Private Chat",
          sourceDevice: "web",
          workspace: "/workspace",
          pinned: true,
          archived: false,
          lastEventId: 5,
          createdAtMs: 1000,
          updatedAtMs: 2000
        }
      ]
      const bobConvs: ReadonlyArray<ConversationSummary> = [
        {
          id: "cnv_bob_1",
          account: "acct_bob",
          revision: 1,
          title: "Bob Private Chat",
          sourceDevice: "ios",
          workspace: "/workspace",
          pinned: false,
          archived: false,
          lastEventId: 2,
          createdAtMs: 1000,
          updatedAtMs: 3000
        }
      ]

      yield* cache.setConversations("acct_alice", aliceConvs)
      yield* cache.setConversations("acct_bob", bobConvs)
      yield* cache.setSnapshot("acct_alice", "cnv_alice_1", sampleSnapshot({ sessionId: "cnv_alice_1", title: "Alice Snap" }))
      yield* cache.setSnapshot("acct_bob", "cnv_alice_1", sampleSnapshot({ sessionId: "cnv_alice_1", title: "Bob Snap" }))
      yield* cache.setLastAccountId("acct_alice")

      assert.strictEqual((yield* cache.getConversations("acct_alice"))?.[0]?.title, "Alice Private Chat")
      assert.strictEqual((yield* cache.getConversations("acct_bob"))?.[0]?.title, "Bob Private Chat")
      assert.strictEqual((yield* cache.getSnapshot("acct_alice", "cnv_alice_1"))?.title, "Alice Snap")
      assert.strictEqual((yield* cache.getSnapshot("acct_bob", "cnv_alice_1"))?.title, "Bob Snap")
      assert.strictEqual(yield* cache.getLastAccountId(), "acct_alice")

      // Clear Alice only -> Bob stays intact
      yield* cache.clearAccount("acct_alice")
      assert.isNull(yield* cache.getConversations("acct_alice"))
      assert.isNull(yield* cache.getSnapshot("acct_alice", "cnv_alice_1"))
      assert.isNull(yield* cache.getLastAccountId())
      assert.strictEqual((yield* cache.getConversations("acct_bob"))?.[0]?.title, "Bob Private Chat")
      assert.strictEqual((yield* cache.getSnapshot("acct_bob", "cnv_alice_1"))?.title, "Bob Snap")

      // Clear all
      yield* cache.clearAll()
      assert.isNull(yield* cache.getConversations("acct_bob"))
      assert.isNull(yield* cache.getSnapshot("acct_bob", "cnv_alice_1"))
    })
  )

  it.effect("SessionEventStore.layerConvex sends exact Convex HTTP payloads and maps resume reasons", () =>
    Effect.gen(function*() {
      const { fetchImpl, calls } = makeMockConvexFetch((call) => {
        switch (call.path) {
          case "snapshots:ensureConversationInternal":
            return {
              accountId: call.args["accountId"],
              externalId: call.args["externalId"],
              revision: 1,
              title: call.args["title"] ?? "",
              sourceDevice: "web",
              workspace: call.args["workspace"] ?? "",
              pinned: false,
              archived: false,
              lastEventSeq: 0,
              createdMs: 1000,
              updatedMs: 1000
            }
          case "snapshots:appendEventInternal":
            return {
              conversationId: call.args["conversationId"],
              turnId: call.args["turnId"],
              sequence: 4,
              kind: call.args["kind"],
              text: call.args["text"] ?? "",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: call.args["compute"] ?? "sandbox",
              model: call.args["model"] ?? "",
              costMsat: call.args["costMsat"] ?? 0,
              sourceDevice: "web",
              workspace: "/workspace",
              usage: null,
              stopReason: "",
              createdMs: 1500
            }
          case "turns:claimTurnForResumeInternal":
            return {
              claimed: false,
              reason: "max_attempts_reached",
              attempt: 3,
              turn: null
            }
          default:
            return null
        }
      })

      const storeLayer = SessionEventStore.layerConvex({
        convexUrl: "https://convex-staging.openagents.com/",
        deployKey: "prod:deploy_secret_123",
        fetchImpl
      })

      yield* Effect.gen(function*() {
        const store = yield* SessionEventStore
        assert.strictEqual(store.mode, "convex")

        const conv = yield* store.ensureConversation("acct_1", "cnv_1", {
          title: "Convex Store Test",
          workspace: "/workspace"
        })
        assert.strictEqual(conv.id, "cnv_1")
        assert.strictEqual(conv.title, "Convex Store Test")

        const ev = yield* store.appendEvent("acct_1", {
          conversation: "cnv_1",
          turn: "trn_1",
          event: { kind: "user_message", text: "Ship Phase 2A" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
        assert.strictEqual(ev.eventId, 4)
        assert.strictEqual(ev.text, "Ship Phase 2A")

        const claim = yield* store.claimTurnForResume("acct_1", "trn_1", {
          reason: "sigterm",
          maxAttempts: 3
        })
        assert.isFalse(claim.claimed)
        assert.strictEqual(claim.reason, "exhausted")
      }).pipe(Effect.provide(storeLayer))

      assert.strictEqual(calls.length, 3)
      assert.strictEqual(calls[0]!.endpoint, "mutation")
      assert.strictEqual(calls[0]!.path, "snapshots:ensureConversationInternal")
      assert.strictEqual(calls[0]!.authHeader, "Convex prod:deploy_secret_123")
      assert.strictEqual(calls[0]!.format, "json")
      assert.strictEqual(calls[1]!.path, "snapshots:appendEventInternal")
      assert.strictEqual(calls[2]!.path, "turns:claimTurnForResumeInternal")
    })
  )

  it.effect("EnvironmentStore.layerConvex, GitHubConnectionStore.layerConvex, and DesktopHostHub.layerConvex use Convex with zero SQL polling", () =>
    Effect.gen(function*() {
      const ghStoreMem = new Map<string, { tokenEnc: string; keyVersion: string; login?: string; scopes: ReadonlyArray<string> }>()
      let watchCalled = 0

      const { fetchImpl, calls } = makeMockConvexFetch((call) => {
        switch (call.path) {
          case "snapshots:listEnvironmentsInternal":
            return [
              {
                envId: "env_custom_99",
                name: "OpenAgents Convex",
                description: "Custom",
                image: "oa-sandbox:trixie-coax",
                repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main", dir: "openagents.com" }],
                setupCommand: "pnpm install",
                isDefault: true,
                updatedMs: 5000
              }
            ]
          case "snapshots:upsertEnvironmentInternal":
            return {
              envId: call.args["envId"],
              name: call.args["name"],
              description: call.args["description"],
              image: call.args["image"],
              repos: call.args["repos"],
              setupCommand: call.args["setupCommand"],
              isDefault: call.args["isDefault"],
              updatedMs: 6000
            }
          case "github:setConnectionInternal":
            ghStoreMem.set(String(call.args["accountId"]), {
              tokenEnc: String(call.args["tokenEnc"]),
              keyVersion: String(call.args["keyVersion"]),
              ...(typeof call.args["login"] === "string" ? { login: call.args["login"] } : {}),
              scopes: (call.args["scopes"] as ReadonlyArray<string>) ?? []
            })
            return { accountId: call.args["accountId"], connected: true, scopes: call.args["scopes"], needsReauth: false, updatedMs: 1 }
          case "github:getTokenInternal": {
            const entry = ghStoreMem.get(String(call.args["accountId"]))
            return entry ? { accountId: call.args["accountId"], tokenEnc: entry.tokenEnc, keyVersion: entry.keyVersion } : null
          }
          case "snapshots:getGitHubStatusInternal": {
            const entry = ghStoreMem.get(String(call.args["accountId"]))
            return entry ? { accountId: call.args["accountId"], connected: true, login: entry.login, scopes: entry.scopes, needsReauth: false } : null
          }
          case "snapshots:disconnectGitHubInternal":
            ghStoreMem.delete(String(call.args["accountId"]))
            return null
          case "snapshots:listDesktopHostsInternal":
            return {
              hosts: [
                {
                  host: {
                    accountId: "acct_desk",
                    hostId: "host_mbp_convex",
                    label: "Chris MBP",
                    hostname: "mbp.local",
                    platform: "darwin",
                    arch: "arm64",
                    generation: 1,
                    epoch: 1,
                    workspaceRoots: ["/Users/chris/work/openagents"],
                    capabilities: ["terminal"],
                    lastSeenMs: Date.now(),
                    updatedMs: Date.now()
                  },
                  online: true,
                  activeGrants: [
                    {
                      accountId: "acct_desk",
                      hostId: "host_mbp_convex",
                      grantId: "gr_convex_1",
                      epoch: 1,
                      rights: ["terminal"],
                      workspaceRoots: ["/Users/chris/work/openagents"],
                      issuedMs: Date.now() - 1000,
                      expiresMs: Date.now() + 60_000
                    }
                  ]
                }
              ],
              audit: []
            }
          case "snapshots:enqueueDesktopExecInternal":
            return {
              ok: true,
              status: 200,
              message: "",
              exec: {
                accountId: "acct_desk",
                hostId: "host_mbp_convex",
                execId: call.args["execId"],
                grantId: "gr_convex_1",
                epoch: 1,
                status: "pending",
                command: call.args["command"],
                cwd: call.args["cwd"],
                timeoutMs: call.args["timeoutMs"],
                exitCode: null,
                signal: null,
                stdout: "",
                stderr: "",
                truncated: false,
                createdMs: Date.now()
              }
            }
          case "snapshots:recordDesktopAuditInternal":
            return null
          default:
            return null
        }
      })

      // 1. EnvironmentStore.layerConvex
      const envs = yield* Effect.gen(function*() {
        const store = yield* EnvironmentStore
        assert.strictEqual(store.mode, "convex")
        const list = yield* store.list("acct_env")
        const removedBuiltIn = yield* store.remove("acct_env", "env_openagents_default")
        assert.isFalse(removedBuiltIn)
        return list
      }).pipe(
        Effect.provide(
          EnvironmentStore.layerConvex({
            convexUrl: "https://convex.openagents.com",
            deployKey: "deploy_key_env",
            fetchImpl
          })
        )
      )
      assert.strictEqual(envs[0]!.id, "env_custom_99")

      // 2. GitHubConnectionStore.layerConvex (encrypted token + metadata lossless round-trip)
      yield* Effect.gen(function*() {
        const gh = yield* GitHubConnectionStore
        assert.strictEqual(gh.mode, "convex")
        yield* gh.save("acct_gh", {
          token: "gho_secret_token_xyz",
          login: "chrisdavid",
          name: "Chris David",
          email: "chris@openagents.com",
          scopes: ["repo", "read:user"]
        })
        const stored = yield* gh.get("acct_gh")
        assert.isNotNull(stored)
        assert.strictEqual(Redacted.value(stored!.token), "gho_secret_token_xyz")
        assert.strictEqual(stored!.login, "chrisdavid")
        assert.strictEqual(stored!.name, "Chris David")
        assert.strictEqual(stored!.email, "chris@openagents.com")
        assert.deepStrictEqual(stored!.scopes, ["repo", "read:user"])
        yield* gh.remove("acct_gh")
        assert.isNull(yield* gh.get("acct_gh"))
      }).pipe(
        Effect.provide(
          GitHubConnectionStore.layerConvex({
            convexUrl: "https://convex.openagents.com",
            deployKey: "deploy_key_gh",
            encryptionKey: "test-aes-key-32-bytes-minimum!!",
            fetchImpl
          })
        )
      )

      // 3. DesktopHostHub.layerConvex using reactive watchDesktopExec (ZERO SQL poll loop!)
      const desktopAdmin = ConvexAdminClient.make({
        convexUrl: "https://convex.openagents.com",
        deployKey: "deploy_key_desk",
        fetchImpl,
        watchExecImpl: ({ accountId, execId }) =>
          Effect.sync((): ConvexDesktopExecDoc => {
            watchCalled += 1
            return {
              accountId,
              hostId: "host_mbp_convex",
              execId,
              grantId: "gr_convex_1",
              epoch: 1,
              status: "completed",
              command: "uname -a",
              cwd: "/Users/chris/work/openagents",
              timeoutMs: 30_000,
              exitCode: 0,
              signal: null,
              stdout: "Darwin arm64\n",
              stderr: "",
              truncated: false,
              durationMs: 18,
              createdMs: Date.now()
            }
          })
      })

      const deskHub = DesktopHostHub.makeConvex(desktopAdmin)
      assert.strictEqual(deskHub.mode, "convex")
      const execResult = yield* deskHub.execCommand("acct_desk", {
        hostId: "Chris MBP",
        command: "uname -a",
        cwd: "/Users/chris/work/openagents"
      })
      assert.strictEqual(watchCalled, 1)
      assert.strictEqual(execResult.status, "completed")
      assert.strictEqual(execResult.exitCode, 0)
      assert.strictEqual(execResult.stdout, "Darwin arm64\n")

      // Verify zero HTTP polling occurred for getDesktopExecInternal
      assert.isFalse(calls.some((c) => c.path === "snapshots:getDesktopExecInternal"))
      assert.isTrue(calls.some((c) => c.path === "snapshots:enqueueDesktopExecInternal"))
    })
  )

  it.effect("layerFromEnv selects Convex when CONVEX_URL + CONVEX_DEPLOY_KEY are set, and SessionHub reports storageMode='convex'", () =>
    Effect.gen(function*() {
      const prevConvexUrl = process.env["CONVEX_URL"]
      const prevDeployKey = process.env["CONVEX_DEPLOY_KEY"]
      process.env["CONVEX_URL"] = "https://convex.openagents.com"
      process.env["CONVEX_DEPLOY_KEY"] = "prod:test_deploy_key"

      try {
        const modes = yield* Effect.gen(function*() {
          const eventStore = yield* SessionEventStore
          const envStore = yield* EnvironmentStore
          const ghStore = yield* GitHubConnectionStore
          const desktopHub = yield* DesktopHostHub
          const hub = yield* SessionHub
          const health = yield* hub.health()
          return {
            eventMode: eventStore.mode,
            envMode: envStore.mode,
            ghMode: ghStore.mode,
            desktopMode: desktopHub.mode,
            healthStorageMode: health.storageMode
          }
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              SessionHub.layer.pipe(
                Layer.provideMerge(
                  Layer.mergeAll(
                    SessionEventStore.layerFromEnv,
                    EnvironmentStore.layerFromEnv,
                    GitHubConnectionStore.layerFromEnv,
                    WorkerBackend.layerUnattached()
                  )
                )
              ),
              DesktopHostHub.layerFromEnv
            )
          )
        )

        assert.strictEqual(modes.eventMode, "convex")
        assert.strictEqual(modes.envMode, "convex")
        assert.strictEqual(modes.ghMode, "convex")
        assert.strictEqual(modes.desktopMode, "convex")
        assert.strictEqual(modes.healthStorageMode, "convex")
      } finally {
        if (prevConvexUrl === undefined) delete process.env["CONVEX_URL"]
        else process.env["CONVEX_URL"] = prevConvexUrl
        if (prevDeployKey === undefined) delete process.env["CONVEX_DEPLOY_KEY"]
        else process.env["CONVEX_DEPLOY_KEY"] = prevDeployKey
      }
    })
  )

  it.effect("SessionStream.layerConvex emits cached LocalCache snapshot first, then live reactive Convex updates, and persists back to LocalCache", () =>
    Effect.gen(function*() {
      const cache = LocalCache.makeMemory()
      yield* cache.setLastAccountId("acct_stream_1")
      yield* cache.setSnapshot(
        "acct_stream_1",
        "cnv_live_1",
        sampleSnapshot({
          sessionId: "cnv_live_1",
          seq: 1,
          title: "Instant Cached Title",
          messages: [
            {
              id: "msg-1",
              role: "user",
              turn: 1,
              thinking: "",
              text: "Cached prompt from cold boot",
              tools: [],
              ending: null,
              streaming: false
            }
          ]
        })
      )

      const payloadPubSub = yield* PubSub.unbounded<SessionSnapshotPayload>()

      const fakeWs = {
        url: "https://convex.openagents.com",
        setAuth: () => Effect.void,
        query: () => Effect.die("unused"),
        mutation: () => Effect.die("unused"),
        action: () => Effect.die("unused"),
        reactiveQuery: () => Stream.fromPubSub(payloadPubSub),
        reactiveQueryResult: () => Stream.empty
      } as unknown as WebSocketClient.WebSocketClient

      const mockConvexLayer = Layer.succeed(
        ConvexBrowserClient,
        ConvexBrowserClient.of({
          configuredUrl: "https://convex.openagents.com",
          fetchSyncToken: () =>
            Effect.succeed({
              token: "jwt_test",
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_stream_1",
              sid: "ses_1",
              convexUrl: "https://convex.openagents.com"
            }),
          getAccountId: () => Effect.succeed("acct_stream_1"),
          getClient: () =>
            Effect.succeed({
              client: fakeWs,
              accountId: "acct_stream_1",
              convexUrl: "https://convex.openagents.com"
            }),
          clearAuthCache: () => Effect.void
        })
      )

      const layer = SessionStream.layerConvex.pipe(
        Layer.provide(Layer.mergeAll(mockConvexLayer, Layer.succeed(LocalCache, cache)))
      )

      const emitted = yield* Effect.gen(function*() {
        const streamSvc = yield* SessionStream
        const stream = streamSvc({ sessionId: "cnv_live_1" })
        const fiber = yield* Stream.runCollect(Stream.take(stream, 3)).pipe(Effect.forkChild)

        // Allow subscription to attach, then publish streaming update + completed update
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 25)))
        yield* PubSub.publish(payloadPubSub, {
          conversation: {
            _id: "conv_id" as never,
            _creationTime: 1000,
            accountId: "acct_stream_1",
            externalId: "cnv_live_1",
            title: "Live Reactive Title",
            pinned: false,
            archived: false,
            revision: 2,
            sourceDevice: "web",
            workspace: "/workspace",
            lastEventSeq: 1,
            activeTurnId: "trn_live_1",
            createdMs: 1000,
            updatedMs: 2000
          },
          events: [
            {
              _id: "ev_1" as never,
              _creationTime: 1000,
              accountId: "acct_stream_1",
              conversationId: "cnv_live_1",
              turnId: "trn_live_1",
              sequence: 1,
              kind: "user_message",
              text: "Cached prompt from cold boot",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              costMsat: 0,
              sourceDevice: "web",
              workspace: "/workspace",
              usage: null,
              stopReason: "",
              createdMs: 1000
            }
          ],
          streamDeltas: [
            {
              _id: "d_1" as never,
              _creationTime: 1500,
              accountId: "acct_stream_1",
              conversationId: "cnv_live_1",
              turnId: "trn_live_1",
              deltaSeq: 1,
              kind: "text_delta",
              text: "Live streaming delta...",
              createdMs: 1500
            }
          ],
          latestTurn: {
            _id: "t_1" as never,
            _creationTime: 1000,
            accountId: "acct_stream_1",
            turnId: "trn_live_1",
            conversationId: "cnv_live_1",
            ordinal: 1,
            state: TURN_STATE_RUNNING,
            stopRequested: false,
            request: { task: "Cached prompt from cold boot", cwd: "/workspace" },
            snapshot: { resumeAttempts: 0 },
            model: "google/gemini-4-neon",
            compute: "sandbox",
            costMsat: 0,
            workspace: "/workspace",
            stopReason: "",
            error: "",
            createdMs: 1000,
            updatedMs: 1500
          }
        })

        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 15)))
        yield* PubSub.publish(payloadPubSub, {
          conversation: {
            _id: "conv_id" as never,
            _creationTime: 1000,
            accountId: "acct_stream_1",
            externalId: "cnv_live_1",
            title: "Live Reactive Title",
            pinned: false,
            archived: false,
            revision: 2,
            sourceDevice: "web",
            workspace: "/workspace",
            lastEventSeq: 2,
            createdMs: 1000,
            updatedMs: 3000
          },
          events: [
            {
              _id: "ev_1" as never,
              _creationTime: 1000,
              accountId: "acct_stream_1",
              conversationId: "cnv_live_1",
              turnId: "trn_live_1",
              sequence: 1,
              kind: "user_message",
              text: "Cached prompt from cold boot",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              costMsat: 0,
              sourceDevice: "web",
              workspace: "/workspace",
              usage: null,
              stopReason: "",
              createdMs: 1000
            },
            {
              _id: "ev_2" as never,
              _creationTime: 3000,
              accountId: "acct_stream_1",
              conversationId: "cnv_live_1",
              turnId: "trn_live_1",
              sequence: 2,
              kind: "completed",
              text: "All done via Convex WebSocket!",
              toolId: "",
              toolName: "",
              toolArgs: "",
              diff: "",
              failed: false,
              approvalStatus: "",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              costMsat: 0,
              sourceDevice: "web",
              workspace: "/workspace",
              usage: null,
              stopReason: "finished",
              createdMs: 3000
            }
          ],
          streamDeltas: [],
          latestTurn: {
            _id: "t_1" as never,
            _creationTime: 1000,
            accountId: "acct_stream_1",
            turnId: "trn_live_1",
            conversationId: "cnv_live_1",
            ordinal: 1,
            state: TURN_STATE_COMPLETED,
            stopRequested: false,
            request: { task: "Cached prompt from cold boot", cwd: "/workspace" },
            snapshot: { resumeAttempts: 0 },
            model: "google/gemini-4-neon",
            compute: "sandbox",
            costMsat: 0,
            workspace: "/workspace",
            stopReason: "finished",
            error: "",
            createdMs: 1000,
            updatedMs: 3000
          }
        })

        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(Layer.mergeAll(Query.layer(), layer)))

      assert.strictEqual(emitted.length, 3)
      // Element 0: instant cached snapshot from LocalCache (zero spinner!)
      assert.strictEqual(emitted[0]!.title, "Instant Cached Title")
      // Element 1: live streaming delta from Convex reactiveQuery
      assert.strictEqual(emitted[1]!.title, "Live Reactive Title")
      assert.strictEqual(emitted[1]!.status, "running")
      assert.strictEqual(emitted[1]!.messages[1]!.text, "Live streaming delta...")
      // Element 2: completed turn
      assert.strictEqual(emitted[2]!.status, "ready")
      assert.strictEqual(emitted[2]!.messages[1]!.text, "All done via Convex WebSocket!")

      // LocalCache was updated with the latest completed live snapshot
      const persisted = yield* cache.getSnapshot("acct_stream_1", "cnv_live_1")
      assert.strictEqual(persisted?.title, "Live Reactive Title")
      assert.strictEqual(persisted?.messages[1]?.text, "All done via Convex WebSocket!")
    })
  )

  it.effect("WorkspaceQueries Convex layers stream conversations, environments, desktop hosts, projects & balances + honor ConvexBrowserClient token refresh", () =>
    Effect.gen(function*() {
      let tokenFetchCalls = 0
      const mockTokenFetch = (async () => {
        tokenFetchCalls += 1
        return new Response(
          JSON.stringify({
            token: `jwt_token_v${tokenFetchCalls}`,
            expiresAtMs: Date.now() + 600_000,
            issuer: "https://openagents.com",
            audience: "openagents-sync",
            accountId: "acct_ws_q",
            sid: "ses_ws_q",
            convexUrl: "https://convex.openagents.com"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch

      const fakeWs = {
        url: "https://convex.openagents.com",
        setAuth: () => Effect.void,
        query: (ref: { readonly convexFunctionName: string }) => {
          if (ref.convexFunctionName === "desktop:listAudit") {
            return Effect.succeed([])
          }
          return Effect.succeed([])
        },
        mutation: () => Effect.die("unused"),
        action: () => Effect.die("unused"),
        reactiveQuery: (ref: { readonly convexFunctionName: string }) => {
          switch (ref.convexFunctionName) {
            case "conversations:list":
              return Stream.succeed([
                {
                  externalId: "cnv_ws_1",
                  accountId: "acct_ws_q",
                  revision: 1,
                  title: "Reactive Sidebar Chat",
                  sourceDevice: "web",
                  workspace: "/workspace",
                  pinned: true,
                  archived: false,
                  lastEventSeq: 3,
                  createdMs: 1000,
                  updatedMs: 2000
                }
              ])
            case "environments:list":
              return Stream.succeed([
                {
                  envId: "env_ws_1",
                  name: "Convex Env",
                  description: "Synced",
                  image: "oa-sandbox:trixie-coax",
                  repos: [{ slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" }],
                  setupCommand: "",
                  isDefault: true,
                  updatedMs: 2000
                }
              ])
            case "desktop:listHosts":
              return Stream.succeed([
                {
                  host: {
                    hostId: "host_ws_1",
                    accountId: "acct_ws_q",
                    label: "Studio Mac",
                    hostname: "studio.local",
                    platform: "darwin",
                    arch: "arm64",
                    generation: 1,
                    epoch: 1,
                    workspaceRoots: ["/Users/chris/work"],
                    capabilities: ["terminal"],
                    lastSeenMs: 2000,
                    updatedMs: 2000
                  },
                  online: true,
                  activeGrants: []
                }
              ])
            case "projects:list":
              return Stream.succeed([
                {
                  projectId: "prj_1",
                  name: "OpenAgents",
                  githubRepo: "OpenAgentsInc/openagents",
                  instructions: "Use Coax",
                  defaultEnvironmentId: "env_ws_1",
                  createdMs: 1000,
                  updatedMs: 2000
                }
              ])
            case "accounts:getBalance":
              return Stream.succeed({
                accountId: "acct_ws_q",
                paidMsat: 250_000,
                promoMicros: 5_000_000,
                promoNearestExpiryMs: null,
                updatedMs: 2000
              })
            default:
              return Stream.empty
          }
        },
        reactiveQueryResult: () => Stream.empty
      } as unknown as WebSocketClient.WebSocketClient

      const convexLayer = ConvexBrowserClient.layer({
        fetchImpl: mockTokenFetch,
        buildWebSocketClient: () => Effect.succeed(fakeWs)
      })
      const cacheLayer = LocalCache.layerMemory
      const deps = Layer.mergeAll(convexLayer, cacheLayer)

      const results = yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        // Token caching + forceRefreshToken verification
        const t1 = yield* convex.fetchSyncToken()
        const t2 = yield* convex.fetchSyncToken()
        assert.strictEqual(t1?.token, t2?.token)
        assert.strictEqual(tokenFetchCalls, 1)
        const t3 = yield* convex.fetchSyncToken({ forceRefreshToken: true })
        assert.strictEqual(t3?.token, "jwt_token_v2")
        assert.strictEqual(tokenFetchCalls, 2)

        const convSvc = yield* ConversationsQuery
        const convStreamSvc = yield* ConversationsStreamQuery
        const envSvc = yield* EnvironmentsQuery
        const deskSvc = yield* DesktopHostsQuery
        const projSvc = yield* ProjectsQuery
        const balSvc = yield* AccountBalancesQuery

        const convs = yield* convSvc({ refresh: 1 })
        const convStreamFirst = yield* Stream.runCollect(Stream.take(convStreamSvc({}), 1))
        const envs = yield* envSvc({ refresh: 1 })
        const desks = yield* deskSvc({ refresh: 1 })
        const projs = yield* Stream.runCollect(Stream.take(projSvc({ refresh: 1 }), 1))
        const bals = yield* Stream.runCollect(Stream.take(balSvc({ refresh: 1 }), 1))

        return { convs, convStreamFirst, envs, desks, projs, bals }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            Query.layer(),
            deps,
            ConversationsQuery.layerConvex.pipe(Layer.provide(deps)),
            ConversationsStreamQuery.layerConvex.pipe(Layer.provide(deps)),
            EnvironmentsQuery.layerConvex.pipe(Layer.provide(deps)),
            DesktopHostsQuery.layerConvex.pipe(Layer.provide(deps)),
            ProjectsQuery.layerConvex.pipe(Layer.provide(deps)),
            AccountBalancesQuery.layerConvex.pipe(Layer.provide(deps))
          )
        )
      )

      assert.strictEqual(results.convs.conversations[0]?.title, "Reactive Sidebar Chat")
      assert.strictEqual(results.convStreamFirst[0]?.conversations[0]?.id, "cnv_ws_1")
      assert.strictEqual(results.envs.environments[0]?.name, "Convex Env")
      assert.strictEqual(results.desks.hosts[0]?.label, "Studio Mac")
      assert.strictEqual(results.projs[0]?.projects[0]?.githubRepo, "OpenAgentsInc/openagents")
      assert.strictEqual(results.bals[0]?.balance?.paidMsat, 250_000)
    })
  )

  it("ConvexBrowserClient handles logged out 401 cleanly and SessionStream.layerConvex falls back to SSE", async () => {
    const encoder = new TextEncoder()
    const origFetch = globalThis.fetch
    let sseCalls = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.includes("/api/auth/sync-token")) {
        return new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 })
      }
      sseCalls += 1
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(
            encoder.encode(
              `event: snapshot\nid: 7\ndata: ${JSON.stringify(
                sampleSnapshot({
                  sessionId: "cnv_sse_fallback",
                  seq: 7,
                  title: "SSE Fallback Works"
                })
              )}\n\n`
            )
          )
        }
      })
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }) as typeof fetch

    try {
      const deps = Layer.mergeAll(
        ConvexBrowserClient.layer({ fetchImpl: globalThis.fetch }),
        LocalCache.layerMemory
      )
      const received = await Effect.runPromise(
        Effect.gen(function*() {
          const convex = yield* ConvexBrowserClient
          assert.isNull(yield* convex.fetchSyncToken())
          assert.isNull(yield* convex.getClient())

          const streamSvc = yield* SessionStream
          return yield* Stream.runCollect(
            Stream.take(streamSvc({ sessionId: "cnv_sse_fallback" }), 1)
          )
        }).pipe(
          Effect.provide(
            Layer.mergeAll(Query.layer(), deps, SessionStream.layerConvex.pipe(Layer.provide(deps)))
          )
        )
      )

      assert.strictEqual(sseCalls, 1)
      assert.strictEqual(received.length, 1)
      assert.strictEqual(received[0]!.title, "SSE Fallback Works")
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it.effect("ConvexBrowserClient accepts wos_ WorkOS subjects so logged-in team members use live Convex WebSocket sync", () =>
    Effect.gen(function*() {
      const fakeWs = {
        url: "https://convex.openagents.com",
        setAuth: () => Effect.void,
        query: () => Effect.succeed([]),
        mutation: () => Effect.die("unused"),
        action: () => Effect.die("unused"),
        reactiveQuery: () => Stream.empty,
        reactiveQueryResult: () => Stream.empty
      } as unknown as WebSocketClient.WebSocketClient

      const mockFetch = (async () =>
        new Response(
          JSON.stringify({
            token: "jwt_wos_member",
            expiresAtMs: Date.now() + 600_000,
            issuer: "https://openagents.com",
            audience: "openagents-sync",
            accountId: "wos_user_01M8F83C2EETXJT4CMJJ9HEF6Y",
            sid: "ses_wos_1",
            convexUrl: "https://convex.openagents.com"
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )) as typeof fetch

      const conn = yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return yield* convex.getClient()
      }).pipe(
        Effect.provide(
          ConvexBrowserClient.layer({
            fetchImpl: mockFetch,
            buildWebSocketClient: () => Effect.succeed(fakeWs)
          })
        )
      )

      assert.isNotNull(conn)
      assert.strictEqual(conn!.accountId, "wos_user_01M8F83C2EETXJT4CMJJ9HEF6Y")
    })
  )
})
