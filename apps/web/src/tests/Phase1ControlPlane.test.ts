import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { ApiRoutes } from "../server/apiRoutes.ts"
import {
  Auth,
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifyNip98AuthHeader,
  verifySessionToken
} from "../server/Auth.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { ChatAuthGuard, isProtectedChatPagePath } from "../server/chatAuthGuard.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  DEFAULT_ENV_ID,
  parseRepoSpec,
  validateEnvironmentRepos
} from "@openagentsinc/shared/environments.ts"
import {
  admitSandboxTurn,
  buildRecallHistory,
  foldCloudEventsToSnapshot,
  isComputeValid,
  isConversationId,
  isEphemeralEnvPathValid,
  isGitRefValid,
  isRepoSlugValid,
  isTurnId,
  makeConversationId,
  makeTurnId,
  validateSandboxTtl
} from "@openagentsinc/shared/cloud-wire.ts"

describe("Phase 1 Cloud Wire & Policy Invariants", () => {
  it("enforces compute/cost provenance (local => costMsat === 0 strictly)", () => {
    assert.isTrue(isComputeValid("local", 0))
    assert.isFalse(isComputeValid("local", 1))
    assert.isFalse(isComputeValid("local", -1))
    assert.isTrue(isComputeValid("cloud", 0))
    assert.isTrue(isComputeValid("cloud", 2500))
    assert.isTrue(isComputeValid("sandbox", 42000))
    assert.isFalse(isComputeValid("sandbox", -5))
    assert.isFalse(isComputeValid("unknown", 0))
  })

  it("validates conversation/turn IDs, repo slugs, git refs, env paths, and sandbox admission", () => {
    const cid = makeConversationId()
    const tid = makeTurnId()
    assert.isTrue(isConversationId(cid))
    assert.isTrue(isTurnId(tid))
    assert.isFalse(isConversationId(tid))

    assert.isTrue(isRepoSlugValid("OpenAgentsInc/openagents.com"))
    assert.isFalse(isRepoSlugValid("..evil/repo"))
    assert.isFalse(isRepoSlugValid("owner/repo;rm -rf /"))

    assert.isTrue(isGitRefValid(""))
    assert.isTrue(isGitRefValid("feat/phase1-cloud"))
    assert.isFalse(isGitRefValid("-evil"))
    assert.isFalse(isGitRefValid("main..other"))

    assert.isTrue(isEphemeralEnvPathValid("/tmp/oa-run-abc123.env"))
    assert.isFalse(isEphemeralEnvPathValid("/home/user/oa-run-abc123.env"))

    assert.strictEqual(validateSandboxTtl(0), 3600)
    assert.strictEqual(validateSandboxTtl(900), 900)
    assert.strictEqual(validateSandboxTtl(899), -1)
    assert.strictEqual(validateSandboxTtl(43201), -1)

    const ok = admitSandboxTurn({
      kind: "person",
      acctUp: 1,
      globalUp: 4,
      canStart: true,
      size: "default",
      ttlSeconds: 3600,
      spentMc: 0,
      committedMc: 0
    })
    assert.strictEqual(ok.code, "ok")

    const acctFull = admitSandboxTurn({
      kind: "person",
      acctUp: 8,
      globalUp: 4,
      canStart: true,
      size: "default",
      ttlSeconds: 3600,
      spentMc: 0,
      committedMc: 0
    })
    assert.strictEqual(acctFull.code, "account_limit")

    const capHit = admitSandboxTurn({
      kind: "person",
      acctUp: 0,
      globalUp: 0,
      canStart: true,
      size: "large",
      ttlSeconds: 3600,
      spentMc: 495_000,
      committedMc: 0
    })
    assert.strictEqual(capHit.code, "daily_cap")
  })
})

describe("Phase 1 Auth", () => {
  it("signs and verifies HMAC HttpOnly session tokens and rejects tampered/expired tokens", () => {
    const secret = "test-secret-key-32-bytes-minimum!!"
    const now = 1_750_000_000_000
    const token = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice" },
      secret,
      { nowMs: now, ttlSeconds: 60 }
    )
    const ok = verifySessionToken(token, secret, now + 30_000)
    assert.isNotNull(ok)
    assert.strictEqual(ok?.accountId, "acct_alice")
    assert.strictEqual(ok?.kind, "person")

    // Expired
    assert.isNull(verifySessionToken(token, secret, now + 61_000))
    // Tampered
    assert.isNull(verifySessionToken(`${token}x`, secret, now + 1000))
    // Wrong secret
    assert.isNull(verifySessionToken(token, "wrong-secret", now + 1000))
  })

  it("verifies cryptographically signed NIP-98 Authorization header and rejects forged, wrong-method, or stale events", () => {
    const now = 1_750_000_000_000
    const kp = generateNostrKeypair()
    const signed = signNostrEvent(
      {
        pubkey: kp.pubkeyHex,
        created_at: Math.floor(now / 1000),
        kind: 27235,
        tags: [
          ["u", "https://openagents.com/api/v1/conversations"],
          ["method", "GET"]
        ],
        content: ""
      },
      kp.privateKeyHex
    )
    const header = `Nostr ${Buffer.from(JSON.stringify(signed)).toString("base64")}`
    const verified = verifyNip98AuthHeader(header, {
      expectedMethod: "GET",
      expectedUrl: "https://openagents.com/api/v1/conversations",
      nowMs: now
    })
    assert.isNotNull(verified)
    assert.strictEqual(verified?.pubkey, kp.pubkeyHex)
    assert.isNull(verifyNip98AuthHeader(header, { expectedMethod: "POST", nowMs: now }))
    assert.isNull(verifyNip98AuthHeader(header, { expectedMethod: "GET", nowMs: now + 300_000 }))

    // Forged unsigned/random-hex signature MUST be rejected
    const forged = {
      id: "a".repeat(64),
      pubkey: "b".repeat(64),
      sig: "c".repeat(128),
      kind: 27235,
      created_at: Math.floor(now / 1000),
      tags: [
        ["u", "https://openagents.com/api/v1/conversations"],
        ["method", "GET"]
      ],
      content: ""
    }
    const forgedHeader = `Nostr ${Buffer.from(JSON.stringify(forged)).toString("base64")}`
    assert.isNull(verifyNip98AuthHeader(forgedHeader, { expectedMethod: "GET", nowMs: now }))
  })
})

describe("Phase 1 SessionEventStore (Memory) & Folding", () => {
  it.effect("persists events, supports cursor replay, idempotent sync, and snapshot folding", () =>
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const conv = yield* store.createConversation("acct_alice", {
        title: "Build Phase 1",
        workspace: "/workspace/openagents.com"
      })
      const turnId = makeTurnId()

      const e1 = yield* store.appendEvent("acct_alice", {
        conversation: conv.id,
        turn: turnId,
        event: { kind: "user_message", text: "Check package.json" },
        compute: "sandbox",
        model: "google/gemini-4-neon"
      })
      const e2 = yield* store.appendEvent("acct_alice", {
        conversation: conv.id,
        turn: turnId,
        event: { kind: "thinking_delta", text: "Reading package.json" },
        compute: "sandbox",
        model: "google/gemini-4-neon"
      })
      const e3 = yield* store.appendEvent("acct_alice", {
        conversation: conv.id,
        turn: turnId,
        event: {
          kind: "tool_result",
          toolName: "Read",
          toolArgs: "package.json",
          failed: false
        },
        compute: "sandbox",
        model: "google/gemini-4-neon"
      })
      const e4 = yield* store.appendEvent("acct_alice", {
        conversation: conv.id,
        turn: turnId,
        event: { kind: "text_delta", text: "Found openagents.com." },
        compute: "sandbox",
        model: "google/gemini-4-neon"
      })
      const e5 = yield* store.appendEvent("acct_alice", {
        conversation: conv.id,
        turn: turnId,
        event: { kind: "completed", text: "Found openagents.com.", stopReason: "finished" },
        compute: "sandbox",
        model: "google/gemini-4-neon"
      })

      assert.strictEqual(e1.sequence, 1)
      assert.strictEqual(e4.sequence, 4)
      assert.strictEqual(e5.sequence, 5)
      assert.isTrue(e5.eventId > e4.eventId && e4.eventId > e1.eventId)

      // Cursor replay strictly after e2 returns e3, e4, e5
      const replayed = yield* store.listEvents("acct_alice", conv.id, e2.eventId)
      assert.strictEqual(replayed.length, 3)
      assert.strictEqual(replayed[0]!.eventId, e3.eventId)
      assert.strictEqual(replayed[2]!.eventId, e5.eventId)

      // Fold back to SessionSnapshot & recall history
      const allEvents = yield* store.listEvents("acct_alice", conv.id, 0)
      const snap = foldCloudEventsToSnapshot(conv.id, conv, allEvents)
      assert.strictEqual(snap.status, "ready")
      assert.strictEqual(snap.messages.length, 2)
      assert.strictEqual(snap.messages[0]!.text, "Check package.json")
      assert.strictEqual(snap.messages[1]!.thinking, "Reading package.json")
      assert.strictEqual(snap.messages[1]!.text, "Found openagents.com.")
      assert.strictEqual(snap.messages[1]!.tools.length, 1)
      assert.deepStrictEqual(buildRecallHistory(snap.messages), [
        { task: "Check package.json", reply: "Found openagents.com." }
      ])

      // Recall history preserves orphan/split-turn completed assistant messages,
      // consecutive assistant messages, attachment-only user prompts, and interrupted user turns,
      // always emitting a non-empty task string required by oa-worker fww_hist_recall.
      assert.deepStrictEqual(
        buildRecallHistory([
          {
            id: "msg-orphan",
            role: "assistant",
            turn: 1,
            thinking: "",
            text: "Implemented Pilot Wave 1, Issue #14155.",
            tools: [],
            ending: "finished",
            streaming: false
          },
          {
            id: "msg-attach-user",
            role: "user",
            turn: 2,
            thinking: "",
            text: "",
            attachments: [
              {
                id: "att-1",
                name: "screenshot.png",
                mimeType: "image/png",
                data: "iVBORw0KGgo="
              }
            ],
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "msg-attach-reply",
            role: "assistant",
            turn: 2,
            thinking: "",
            text: "Looks like a recall bug.",
            tools: [],
            ending: "finished",
            streaming: false
          },
          {
            id: "msg-extra-asst",
            role: "assistant",
            turn: 3,
            thinking: "",
            text: "Follow-up summary.",
            tools: [],
            ending: "finished",
            streaming: false
          },
          {
            id: "msg-interrupted-u1",
            role: "user",
            turn: 4,
            thinking: "",
            text: "First attempt",
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "msg-u2",
            role: "user",
            turn: 5,
            thinking: "",
            text: "Retry attempt",
            tools: [],
            ending: null,
            streaming: false
          },
          {
            id: "msg-a2-streaming",
            role: "assistant",
            turn: 5,
            thinking: "",
            text: "Working...",
            tools: [],
            ending: null,
            streaming: true
          }
        ]),
        [
          { task: "[Prior conversation turn]", reply: "Implemented Pilot Wave 1, Issue #14155." },
          { task: "[User sent an attachment]", reply: "Looks like a recall bug." },
          { task: "[Prior conversation turn]", reply: "Follow-up summary." },
          { task: "First attempt", reply: "(interrupted)" }
        ]
      )

      // Idempotent sync: fresh -> replay -> 409 conflict
      const syncReq = {
        operation: "op_sync_001",
        conversation: conv.id,
        compute: "local" as const,
        costMsat: 0,
        userText: "Synced from desktop",
        output: "Desktop reply"
      }
      const first = yield* store.applySync("acct_alice", syncReq)
      assert.isFalse(first.replayed)

      const second = yield* store.applySync("acct_alice", syncReq)
      assert.isTrue(second.replayed)
      assert.strictEqual(second.lastEventId, first.lastEventId)

      const conflict = yield* Effect.exit(
        store.applySync("acct_alice", { ...syncReq, output: "Tampered reply" })
      )
      assert.isTrue(Exit.isFailure(conflict))
    }).pipe(Effect.provide(SessionEventStore.layerMemory)))
})

describe("Phase 1 HTTP Control Plane (Vercel Unattached + v2 Routes)", () => {
  it("serves 200 health, clean 200 SSE stream in unattached Vercel mode, auth enforcement, and v2 API", async () => {
    const secret = "phase1-test-cookie-secret-key-!!"
    const testLayer = Layer.mergeAll(
      ApiRoutes,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "required",
                  sessionSecret: secret,
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_dev"
                })
              ),
              SessionEventStore.layerMemory,
              WorkerBackend.layerUnattached(),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(testLayer)
    try {
      // 1. Public unauthenticated /api/health returns minimal liveness ONLY (no worker URL, activeSessions, or storage/backend internals, #14204)
      const healthRes = await handler(new Request("http://localhost/api/health"))
      assert.strictEqual(healthRes.status, 200)
      const healthBody = (await healthRes.json()) as Record<string, unknown>
      assert.strictEqual(healthBody["controlPlaneOk"], true)
      assert.isUndefined(healthBody["worker"])
      assert.isUndefined(healthBody["activeSessions"])
      assert.isUndefined(healthBody["backendMode"])
      assert.isUndefined(healthBody["storageMode"])
      assert.isUndefined(healthBody["cachedRepos"])

      // Authenticated admin gets full diagnostics without exposing raw internal Cloud Run hostnames
      const adminToken = signSessionToken(
        { accountId: "acct_admin", kind: "person", label: "Chris", email: "chris@openagents.com" },
        secret
      )
      const adminHealthRes = await handler(
        new Request("http://localhost/api/health", {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${adminToken}` }
        })
      )
      assert.strictEqual(adminHealthRes.status, 200)
      const adminHealthBody = (await adminHealthRes.json()) as Record<string, unknown>
      assert.strictEqual(adminHealthBody["controlPlaneOk"], true)
      assert.strictEqual(adminHealthBody["backendMode"], "unattached")
      assert.strictEqual(adminHealthBody["storageMode"], "memory")

      // 2. Unauthenticated request rejected when mode=required; /api/v2/* is retired (404)
      const unauth = await handler(new Request("http://localhost/api/v1/conversations"))
      assert.strictEqual(unauth.status, 401)
      const retiredV2 = await handler(new Request("http://localhost/api/v2/conversations"))
      assert.strictEqual(retiredV2.status, 404)

      // 3. Authenticated with signed HttpOnly cookie
      const token = signSessionToken(
        { accountId: "acct_chris", kind: "person", label: "Chris" },
        secret
      )
      const cookieHeader = { cookie: `${SESSION_COOKIE_NAME}=${token}` }

      const meRes = await handler(
        new Request("http://localhost/api/auth/me", { headers: cookieHeader })
      )
      assert.strictEqual(meRes.status, 200)
      const me = (await meRes.json()) as { principal: { accountId: string } }
      assert.strictEqual(me.principal.accountId, "acct_chris")

      // 4. Create conversation, sync turn, update meta, query events
      const createRes = await handler(
        new Request("http://localhost/api/v1/conversations", {
          method: "POST",
          headers: { ...cookieHeader, "content-type": "application/json" },
          body: JSON.stringify({ title: "Cloud Chat 1" })
        })
      )
      assert.strictEqual(createRes.status, 201)
      const created = (await createRes.json()) as { conversation: { id: string } }
      const cid = created.conversation.id

      const syncRes = await handler(
        new Request("http://localhost/api/v1/sync", {
          method: "POST",
          headers: { ...cookieHeader, "content-type": "application/json" },
          body: JSON.stringify({
            operation: "op_web_1",
            conversation: cid,
            compute: "cloud",
            costMsat: 500,
            userText: "Hello cloud",
            output: "Hi from Phase 1"
          })
        })
      )
      assert.strictEqual(syncRes.status, 200)
      const syncReply = (await syncRes.json()) as { replayed: boolean; lastEventId: number }
      assert.isFalse(syncReply.replayed)
      assert.isTrue(syncReply.lastEventId >= 2)

      // 5. Session stream in unattached Vercel mode returns 200 text/event-stream cleanly (NO 500 ENOENT!)
      const abort = new AbortController()
      const streamRes = await handler(
        new Request(`http://localhost/api/sessions/${cid}/stream`, {
          headers: cookieHeader,
          signal: abort.signal
        })
      )
      assert.strictEqual(streamRes.status, 200)
      assert.include(streamRes.headers.get("content-type") ?? "", "text/event-stream")
      const reader = streamRes.body!.getReader()
      const firstChunk = await reader.read()
      const frame = new TextDecoder().decode(firstChunk.value)
      abort.abort()
      await reader.cancel().catch(() => undefined)
      assert.include(frame, "event: snapshot")
      assert.include(frame, "Hello cloud")

      // 6. Submitting a turn in unattached mode returns clean 503 with setup instructions
      const turnRes = await handler(
        new Request(`http://localhost/api/sessions/${cid}/turn`, {
          method: "POST",
          headers: { ...cookieHeader, "content-type": "application/json" },
          body: JSON.stringify({ task: "Run tests" })
        })
      )
      assert.strictEqual(turnRes.status, 503)
      const turnErr = (await turnRes.json()) as { error: string }
      assert.include(turnErr.error, "OA_SANDBOX_BRIDGE_URL")
    } finally {
      await dispose()
    }
  })

  it("streams remote sandbox bridge NDJSON events into SessionEventStore and forwards recall", async () => {
    const encoder = new TextEncoder()
    const posted: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = []
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString()
      const headers = new Headers(init?.headers)
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, label: "Mock Linux Sandbox" }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/stream")) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller
            controller.enqueue(encoder.encode(`${JSON.stringify({ kind: "ready" })}\n`))
          }
        })
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/x-ndjson" }
        })
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      posted.push({ url, body: parsed, auth: headers.get("x-oa-sandbox-token") ?? headers.get("authorization") })
      if (url.endsWith("/turn") && streamController) {
        streamController.enqueue(
          encoder.encode(
            `${JSON.stringify({ kind: "turn", turn: 1 })}\n` +
              `${JSON.stringify({ kind: "reply", text: "Done from Linux sandbox." })}\n` +
              `${JSON.stringify({ kind: "ended", ending: "finished", text: "Done from Linux sandbox." })}\n`
          )
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 202 })
    }

    const remoteLayer = SessionHub.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          SessionEventStore.layerMemory,
          Layer.succeed(
            WorkerBackend,
            WorkerBackend.makeRemote({
              baseUrl: "https://sandbox.openagents.test",
              token: "sbx_secret_token",
              fetchImpl: mockFetch
            })
          )
        )
      )
    )

    await Effect.runPromise(
      Effect.gen(function*() {
        const hub = yield* SessionHub
        const store = yield* SessionEventStore
        const health = yield* hub.health()
        assert.strictEqual(health.backendMode, "remote_sandbox")
        assert.isTrue(health.ok)

        yield* hub.startTurn("sbx_demo", { task: "Verify Linux bridge" }, {
          accountId: "acct_chris",
          accountKind: "person"
        })

        // Allow microtasks to drain the NDJSON mock stream
        yield* Effect.sleep("50 millis")

        const snap = yield* hub.getSnapshot("sbx_demo", {
          accountId: "acct_chris",
          accountKind: "person"
        })
        assert.strictEqual(snap.status, "ready")
        assert.strictEqual(snap.messages.length, 2)
        assert.strictEqual(snap.messages[1]!.text, "Done from Linux sandbox.")

        const persisted = yield* store.listEvents("acct_chris", "sbx_demo", 0)
        assert.isTrue(persisted.some((e) => e.kind === "user_message"))
        assert.isTrue(persisted.some((e) => e.kind === "completed"))
        assert.strictEqual(posted.length, 1)
        assert.strictEqual(posted[0]!.auth, "sbx_secret_token")

        // Verify split-Lambda follow-up user turn broadcast immediately appends user bubble
        streamController!.enqueue(
          encoder.encode(
            `${JSON.stringify({ kind: "turn", turn: 2, source: "user", text: "What repos are cloned?" })}\n` +
              `${JSON.stringify({ kind: "reply", text: "openagents and openagents.com" })}\n` +
              `${JSON.stringify({ kind: "ended", ending: "finished", text: "openagents and openagents.com" })}\n`
          )
        )
        yield* Effect.sleep("50 millis")
        const snap2 = yield* hub.getSnapshot("sbx_demo", {
          accountId: "acct_chris",
          accountKind: "person"
        })
        assert.strictEqual(snap2.messages.length, 4)
        assert.strictEqual(snap2.messages[2]!.role, "user")
        assert.strictEqual(snap2.messages[2]!.text, "What repos are cloned?")
        assert.strictEqual(snap2.messages[3]!.text, "openagents and openagents.com")

        // Verify opening 3+ sequential conversations on same account evicts idle sessions (no 429)
        yield* hub.startTurn("sbx_demo_2", { task: "Second session" }, {
          accountId: "acct_chris",
          accountKind: "person"
        })
        yield* Effect.sleep("40 millis")
        yield* hub.startTurn("sbx_demo_3", { task: "Third session" }, {
          accountId: "acct_chris",
          accountKind: "person"
        })
        yield* Effect.sleep("40 millis")
        const snap3 = yield* hub.getSnapshot("sbx_demo_3", {
          accountId: "acct_chris",
          accountKind: "person"
        })
        assert.strictEqual(snap3.status, "ready")
      }).pipe(Effect.provide(remoteLayer))
    )
  })

  it("manages configurable Sandbox Environments with pre-cloned repos via /api/environments", async () => {
    assert.deepStrictEqual(parseRepoSpec("https://github.com/OpenAgentsInc/openagents.git"), {
      slug: "OpenAgentsInc/openagents",
      ref: "main",
      dir: "openagents"
    })
    assert.deepStrictEqual(parseRepoSpec("Effect-TS/effect@next"), {
      slug: "Effect-TS/effect",
      ref: "next",
      dir: "effect"
    })
    assert.isNull(parseRepoSpec("../evil/repo"))
    assert.isString(
      validateEnvironmentRepos([
        { slug: "OpenAgentsInc/openagents", ref: "main", dir: "same" },
        { slug: "OpenAgentsInc/openagents.com", ref: "main", dir: "same" }
      ])
    )

    const envLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "dev",
                  sessionSecret: "env-test-secret",
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_env_test"
                })
              ),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              WorkerBackend.layerUnattached(),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(envLayer)
    try {
      const listRes = await handler(new Request("http://localhost/api/environments"))
      assert.strictEqual(listRes.status, 200)
      const listed = (await listRes.json()) as {
        environments: ReadonlyArray<{ id: string; repos: ReadonlyArray<{ slug: string }> }>
      }
      const def = listed.environments.find((e) => e.id === DEFAULT_ENV_ID)
      assert.isDefined(def)
      assert.deepStrictEqual(
        def!.repos.map((r) => r.slug),
        []
      )
      assert.isFalse(
        listed.environments.some((e) =>
          e.repos.some((r) => r.slug.toLowerCase() === "openagentsinc/openagents.com")
        )
      )

      const createRes = await handler(
        new Request("http://localhost/api/environments", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Effect + OpenAgents",
            repos: [
              { slug: "OpenAgentsInc/openagents", ref: "main" },
              { slug: "Effect-TS/effect", ref: "main" }
            ],
            setupCommand: "echo ready"
          })
        })
      )
      assert.strictEqual(createRes.status, 200)
      const created = (await createRes.json()) as {
        environment: { id: string; name: string; repos: ReadonlyArray<{ slug: string }> }
      }
      assert.strictEqual(created.environment.name, "Effect + OpenAgents")
      assert.strictEqual(created.environment.repos.length, 2)

      const delRes = await handler(
        new Request(`http://localhost/api/environments/${created.environment.id}`, {
          method: "DELETE"
        })
      )
      assert.strictEqual(delRes.status, 200)
    } finally {
      await dispose()
    }
  })

  it("drives WorkOS AuthKit login callback, Pipes GitHub connect, and forwards short-lived gitAuth to sandbox", async () => {
    const { Redacted } = await import("effect")
    const secret = "workos-test-session-secret-key-!!"
    const postedBodies: Array<Record<string, unknown>> = []
    const encoder = new TextEncoder()

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, label: "Mock Sandbox", cachedRepos: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/stream")) {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`${JSON.stringify({ kind: "ready" })}\n`))
          }
        })
        return new Response(body, {
          status: 200,
          headers: { "content-type": "application/x-ndjson" }
        })
      }
      postedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
      return new Response(JSON.stringify({ ok: true }), { status: 202 })
    }

    const mockWorkOS = WorkOSService.of({
      enabled: true,
      clientId: "client_test_123",
      actionSecretConfigured: true,
      webhookSecretConfigured: true,
      getAuthKitUrl: ({ redirectUri, state, provider }) =>
        Effect.succeed(
          `https://api.workos.com/user_management/authorize?provider=${encodeURIComponent(provider ?? "authkit")}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`
        ),
      authenticateWithCode: ({ code }) =>
        Effect.succeed({
          id: `user_workos_${code}`,
          email: "chris@openagents.com",
          firstName: "Chris",
          lastName: "David",
          profilePictureUrl: null,
          organizationId: null
        }),
      startMagicAuth: ({ email }) =>
        Effect.succeed({ id: "magic_auth_1", email }),
      verifyMagicAuth: ({ email, code }) =>
        Effect.succeed({
          id: `user_magic_${code}`,
          email,
          firstName: "Chris",
          lastName: "David",
          profilePictureUrl: null,
          organizationId: null
        }),
      handleAction: () =>
        Effect.succeed({
          object: "authentication_action_response",
          payload: { timestamp: Date.now(), verdict: "Allow" },
          signature: "sig_test"
        }),
      verifyWebhook: () =>
        Effect.succeed({ id: "wh_1", event: "user.created" }),
      getGitHubAuthorizeUrl: ({ userId, returnTo }) =>
        Effect.succeed(`https://api.workos.com/data-integrations/github/authorize?user=${userId}&return_to=${encodeURIComponent(returnTo)}`),
      getGitHubStatus: () =>
        Effect.succeed({
          connected: true,
          needsReauth: false,
          scopes: ["repo", "read:user"],
          missingScopes: [],
          login: "AtlantisPleb",
          accountIdentifier: "AtlantisPleb"
        }),
      getGitHubCredentials: () =>
        Effect.succeed({
          token: Redacted.make("gho_ephemeral_pipes_token"),
          login: "AtlantisPleb",
          name: "Chris David",
          email: "chris@openagents.com",
          scopes: ["repo", "read:user"],
          missingScopes: []
        }),
      disconnectGitHub: () => Effect.void
    })

    const wosLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "dev",
                  sessionSecret: secret,
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_local_dev"
                })
              ),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              Layer.succeed(WorkOSService, mockWorkOS),
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({
                  baseUrl: "https://sandbox.test",
                  token: "sbx_tok",
                  fetchImpl: mockFetch
                })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(wosLayer)
    try {
      // 1. GET /api/auth/login redirects to WorkOS AuthKit with signed state cookie
      const loginRes = await handler(new Request("https://openagents.test/api/auth/login?return_to=/chat/123"))
      assert.strictEqual(loginRes.status, 302)
      const loc = loginRes.headers.get("location") ?? ""
      assert.include(loc, "https://api.workos.com/user_management/authorize")
      const stateParam = new URL(loc).searchParams.get("state")!
      const stateCookieHeader = loginRes.headers.get("set-cookie")!.split(";")[0]!

      // 1b. GET /api/auth/workos/callback forwards strict RFC 8252 desktop loopback states to 127.0.0.1:<port>
      const loopbackState = "oa_loopback:43123:abcdefghijklmnopqrstuvwxyz0123456789"
      const lbRes = await handler(
        new Request(
          `https://openagents.test/api/auth/workos/callback?code=pkce_code_42&state=${encodeURIComponent(loopbackState)}`
        )
      )
      assert.strictEqual(lbRes.status, 302)
      assert.strictEqual(lbRes.headers.get("referrer-policy"), "no-referrer")
      const lbLoc = new URL(lbRes.headers.get("location")!)
      assert.strictEqual(lbLoc.origin, "http://127.0.0.1:43123")
      assert.strictEqual(lbLoc.pathname, "/auth/callback")
      assert.strictEqual(lbLoc.searchParams.get("code"), "pkce_code_42")
      assert.strictEqual(lbLoc.searchParams.get("state"), loopbackState)

      // Reject privileged or out-of-range loopback ports (falls through to web state check -> /login?error=oauth_failed)
      const badPortRes = await handler(
        new Request(
          "https://openagents.test/api/auth/workos/callback?code=bad&state=oa_loopback:80:abcdefghijklmnopqrstuvwxyz0123456789"
        )
      )
      assert.strictEqual(badPortRes.status, 302)
      assert.strictEqual(badPortRes.headers.get("location"), "/login?error=oauth_failed")

      // 2. GET /api/auth/workos/callback verifies state, exchanges code, sets signed oa_session cookie
      const cbRes = await handler(
        new Request(`https://openagents.test/api/auth/workos/callback?code=ok123&state=${encodeURIComponent(stateParam)}`, {
          headers: { cookie: stateCookieHeader }
        })
      )
      assert.strictEqual(cbRes.status, 302)
      assert.strictEqual(cbRes.headers.get("location"), "/chat/123")
      // RFC 6265 invariant: oa_session and cleared oa_oauth_state MUST be separate Set-Cookie headers
      // (never comma-joined, otherwise oa_oauth_state's Max-Age=0 deletes oa_session in Chrome!)
      const cbCookies = cbRes.headers.getSetCookie()
      assert.strictEqual(cbCookies.length, 2)
      const sessionSetCookie = cbCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))!
      assert.isDefined(sessionSetCookie)
      assert.notInclude(sessionSetCookie, "Max-Age=0")
      assert.notInclude(sessionSetCookie, "oa_oauth_state=")
      assert.include(sessionSetCookie, "HttpOnly")
      assert.include(sessionSetCookie, "Secure")
      assert.include(sessionSetCookie, "SameSite=Lax")
      const sessionCookie = sessionSetCookie.split(";")[0]!
      assert.include(sessionCookie, `${SESSION_COOKIE_NAME}=`)

      // 3. GET /api/auth/me reports signedIn + GitHub connected via WorkOS Pipes
      const meRes = await handler(
        new Request("https://openagents.test/api/auth/me", { headers: { cookie: sessionCookie } })
      )
      assert.strictEqual(meRes.status, 200)
      const me = (await meRes.json()) as {
        signedIn: boolean
        workosEnabled: boolean
        github: { connected: boolean; login: string | null }
      }
      assert.isTrue(me.signedIn)
      assert.isTrue(me.workosEnabled)
      assert.isTrue(me.github.connected)
      assert.strictEqual(me.github.login, "AtlantisPleb")

      // 4. GET /api/auth/github/connect uses WorkOS Pipes PKCE (direct 302 to GitHub, no interstitial)
      const ghRes = await handler(
        new Request("https://openagents.test/api/auth/github/connect?return_to=/chat/thread-99", {
          headers: { cookie: sessionCookie }
        })
      )
      assert.strictEqual(ghRes.status, 302)
      assert.include(ghRes.headers.get("location") ?? "", "/data-integrations/github/authorize")
      const ghCookies = ghRes.headers.get("set-cookie") ?? ""
      assert.include(ghCookies, "oa_gh_pkce=")
      const pkceMatch = /oa_gh_pkce=([^;]+)/.exec(ghCookies)
      assert.isNotNull(pkceMatch)
      const pipesCbRes = await handler(
        new Request("https://openagents.test/api/auth/workos/callback?connect_code=cc_test_123&state=st_1", {
          headers: { cookie: `${sessionCookie}; oa_gh_pkce=${pkceMatch![1]}` }
        })
      )
      assert.strictEqual(pipesCbRes.status, 302)
      assert.strictEqual(pipesCbRes.headers.get("location"), "/chat/thread-99")

      // 5. POST /api/sessions/:id/turn vends short-lived GitHub token & forwards gitAuth to sandbox bridge
      const turnRes = await handler(
        new Request("https://openagents.test/api/sessions/test-git-push/turn", {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({ task: "Push my commit" })
        })
      )
      assert.strictEqual(turnRes.status, 202)
      assert.strictEqual(postedBodies.length, 1)
      assert.deepStrictEqual(postedBodies[0]!["gitAuth"], {
        token: "gho_ephemeral_pipes_token",
        login: "AtlantisPleb",
        name: "Chris David",
        email: "chris@openagents.com"
      })

      // 6. GET /api/auth/workos/config + direct Google/Apple OAuth start + Magic Auth start/verify
      const cfgRes = await handler(new Request("https://openagents.test/api/auth/workos/config"))
      assert.strictEqual(cfgRes.status, 200)
      const cfg = (await cfgRes.json()) as { enabled: boolean; client_id: string; providers: ReadonlyArray<string> }
      assert.isTrue(cfg.enabled)
      assert.strictEqual(cfg.client_id, "client_test_123")
      assert.include(cfg.providers, "google")
      assert.include(cfg.providers, "apple")
      assert.include(cfg.providers, "magic")

      const googleStart = await handler(
        new Request("https://openagents.test/api/auth/workos/oauth/start?provider=GoogleOAuth&next=/chat/abc")
      )
      assert.strictEqual(googleStart.status, 302)
      assert.include(googleStart.headers.get("location") ?? "", "provider=GoogleOAuth")

      const appleStart = await handler(
        new Request("https://openagents.test/api/auth/workos/oauth/start?provider=apple")
      )
      assert.strictEqual(appleStart.status, 302)
      assert.include(appleStart.headers.get("location") ?? "", "provider=AppleOAuth")

      const badMagic = await handler(
        new Request("https://openagents.test/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "not-an-email" })
        })
      )
      assert.strictEqual(badMagic.status, 400)

      const startMagic = await handler(
        new Request("https://openagents.test/api/auth/workos/magic/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "chris@openagents.com" })
        })
      )
      assert.strictEqual(startMagic.status, 200)
      const startMagicJson = (await startMagic.json()) as { ok: boolean; state: string }
      assert.isTrue(startMagicJson.ok)
      assert.strictEqual(startMagicJson.state, "sent")

      const verifyMagic = await handler(
        new Request("https://openagents.test/api/auth/workos/magic/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "chris@openagents.com", code: "654321", next: "/chat/abc" })
        })
      )
      assert.strictEqual(verifyMagic.status, 200)
      const magicSetCookie = verifyMagic.headers.get("set-cookie") ?? ""
      assert.include(magicSetCookie, `${SESSION_COOKIE_NAME}=`)
      assert.include(magicSetCookie, "HttpOnly")
      assert.include(magicSetCookie, "Secure")
      assert.include(magicSetCookie, "SameSite=Lax")
      const verifyJson = (await verifyMagic.json()) as { ok: boolean; next: string }
      assert.isTrue(verifyJson.ok)
      assert.strictEqual(verifyJson.next, "/chat/abc")

      // Per-email magic-verify brute-force cap (5 attempts / 600s, even across rotating IPs)
      for (let i = 0; i < 5; i++) {
        const badAttempt = await handler(
          new Request("https://openagents.test/api/auth/workos/magic/verify", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": `203.0.113.${10 + i}`
            },
            body: JSON.stringify({ email: "victim@openagents.com", code: "12345" })
          })
        )
        assert.strictEqual(badAttempt.status, 400)
      }
      const lockedEmail = await handler(
        new Request("https://openagents.test/api/auth/workos/magic/verify", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.99"
          },
          body: JSON.stringify({ email: "victim@openagents.com", code: "654321" })
        })
      )
      assert.strictEqual(lockedEmail.status, 429)
      assert.include(lockedEmail.headers.get("content-type") ?? "", "application/problem+json")
      assert.isAbove(Number(lockedEmail.headers.get("retry-after")), 0)

      // 7. GET /api/auth/account (JSON & ?as=lines) matches previous OpenAgents contract
      const acctRes = await handler(
        new Request("https://openagents.test/api/auth/account", { headers: { cookie: sessionCookie } })
      )
      assert.strictEqual(acctRes.status, 200)
      const acctJson = (await acctRes.json()) as { logged_in: boolean; email: string; github_connected: boolean }
      assert.isTrue(acctJson.logged_in)
      assert.strictEqual(acctJson.email, "chris@openagents.com")
      assert.isTrue(acctJson.github_connected)

      const acctLinesRes = await handler(
        new Request("https://openagents.test/api/auth/account?as=lines", { headers: { cookie: sessionCookie } })
      )
      assert.strictEqual(acctLinesRes.status, 200)
      const acctLines = await acctLinesRes.text()
      assert.include(acctLines, "logged_in 1\n")
      assert.include(acctLines, "primary chris@openagents.com\n")
    } finally {
      await dispose()
    }
  })

  it("redirects unauthenticated /chat, /chat/:id, and /c/:id to /login?next=... and rejects chat APIs with 401", async () => {
    const secret = "auth-guard-test-secret-key-32b!!"

    const StubPages = HttpRouter.addAll([
      HttpRouter.route("GET", "/", () => Effect.succeed(HttpServerResponse.text("home", { status: 200 }))),
      HttpRouter.route("GET", "/login", () => Effect.succeed(HttpServerResponse.text("login", { status: 200 }))),
      HttpRouter.route("GET", "/chat", () => Effect.succeed(HttpServerResponse.text("chat-page", { status: 200 }))),
      HttpRouter.route("GET", "/chat/:id", () => Effect.succeed(HttpServerResponse.text("chat-thread", { status: 200 }))),
      HttpRouter.route("GET", "/c/:id", () => Effect.succeed(HttpServerResponse.text("legacy-chat", { status: 200 }))),
      HttpRouter.route("GET", "/ui", () => Effect.succeed(HttpServerResponse.text("ui-showcase", { status: 200 }))),
      HttpRouter.route("GET", "/ui/sidebar", () => Effect.succeed(HttpServerResponse.text("ui-sidebar", { status: 200 }))),
      HttpRouter.route("GET", "/ui/composer", () => Effect.succeed(HttpServerResponse.text("ui-composer", { status: 200 }))),
      HttpRouter.route("GET", "/ui/desktop-kit", () => Effect.succeed(HttpServerResponse.text("ui-desktop-kit", { status: 200 })))
    ])

    const appLayer = Layer.mergeAll(
      ChatAuthGuard,
      ApiRoutes,
      StubPages,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "required",
                  sessionSecret: secret,
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_dev"
                })
              ),
              SessionEventStore.layerMemory,
              SyncTokenService.layer(),
              WorkOSService.layerDisabled,
              WorkerBackend.layerUnattached(),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
    try {
      assert.isTrue(isProtectedChatPagePath("/chat"))
      assert.isTrue(isProtectedChatPagePath("/chat/abc-123"))
      assert.isTrue(isProtectedChatPagePath("/c/cnv_old"))
      assert.isTrue(isProtectedChatPagePath("/projects"))
      assert.isTrue(isProtectedChatPagePath("/teams"))
      assert.isTrue(isProtectedChatPagePath("/environments"))
      assert.isTrue(isProtectedChatPagePath("/settings"))
      assert.isTrue(isProtectedChatPagePath("/settings/voice"))
      assert.isTrue(isProtectedChatPagePath("/settings/automation"))
      assert.isTrue(isProtectedChatPagePath("/settings/usage"))
      assert.isFalse(isProtectedChatPagePath("/"))
      assert.isFalse(isProtectedChatPagePath("/login"))

      const rChat = await handler(new Request("https://openagents.test/chat"))
      assert.strictEqual(rChat.status, 302)
      assert.strictEqual(rChat.headers.get("location"), "/login?next=%2Fchat")

      const rThread = await handler(
        new Request("https://openagents.test/chat/f0aeb081-1421-4912-bfef-ebd7415989ce")
      )
      assert.strictEqual(rThread.status, 302)
      assert.strictEqual(
        rThread.headers.get("location"),
        "/login?next=%2Fchat%2Ff0aeb081-1421-4912-bfef-ebd7415989ce"
      )

      const rLegacy = await handler(new Request("https://openagents.test/c/cnv_123"))
      assert.strictEqual(rLegacy.status, 302)
      assert.strictEqual(rLegacy.headers.get("location"), "/login?next=%2Fc%2Fcnv_123")

      const rHomeUnauth = await handler(new Request("https://openagents.test/"))
      assert.strictEqual(rHomeUnauth.status, 200)
      assert.strictEqual(await rHomeUnauth.text(), "home")
      const rHomeTampered = await handler(
        new Request("https://openagents.test/", {
          headers: { cookie: `${SESSION_COOKIE_NAME}=invalid.token.value` }
        })
      )
      assert.strictEqual(rHomeTampered.status, 200)
      assert.strictEqual(await rHomeTampered.text(), "home")
      assert.strictEqual((await handler(new Request("https://openagents.test/login"))).status, 200)

      const meUnauth = await handler(new Request("https://openagents.test/api/auth/me"))
      assert.strictEqual(meUnauth.status, 200)
      const meBody = (await meUnauth.json()) as {
        authenticated: boolean
        signedIn: boolean
        isAdmin: boolean
        mode: string
      }
      assert.isFalse(meBody.authenticated)
      assert.isFalse(meBody.signedIn)
      assert.isFalse(meBody.isAdmin)
      assert.strictEqual(meBody.mode, "required")

      // Unauthenticated requests to /ui* return 404 (not registered to non-admins)
      for (const uiPath of ["/ui", "/ui/sidebar", "/ui/composer", "/ui/desktop-kit"]) {
        const res = await handler(new Request(`https://openagents.test${uiPath}`))
        assert.strictEqual(res.status, 404, `unauthenticated ${uiPath} should 404`)
      }

      const turnUnauth = await handler(
        new Request("https://openagents.test/api/sessions/demo/turn", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ task: "hello" })
        })
      )
      assert.strictEqual(turnUnauth.status, 401)
      const streamUnauth = await handler(
        new Request("https://openagents.test/api/sessions/demo/stream")
      )
      assert.strictEqual(streamUnauth.status, 401)

      const token = signSessionToken(
        {
          accountId: "wos_user_1",
          kind: "person",
          label: "Chris",
          workosUserId: "user_1",
          email: "chris@openagents.com"
        },
        secret
      )
      const cookie = { cookie: `${SESSION_COOKIE_NAME}=${token}` }
      // Authenticated visitors on / redirect straight to /chat before SSR renders the landing page.
      const rAuthedHome = await handler(new Request("https://openagents.test/", { headers: cookie }))
      assert.strictEqual(rAuthedHome.status, 302)
      assert.strictEqual(rAuthedHome.headers.get("location"), "/chat")
      assert.strictEqual(rAuthedHome.headers.get("cache-control"), "no-store")

      const rAuthedHomeHead = await handler(
        new Request("https://openagents.test/", { method: "HEAD", headers: cookie })
      )
      assert.strictEqual(rAuthedHomeHead.status, 302)
      assert.strictEqual(rAuthedHomeHead.headers.get("location"), "/chat")
      assert.strictEqual(rAuthedHomeHead.headers.get("cache-control"), "no-store")

      // Authenticated bare /chat redirects to a fresh per-user UUID (/chat/<uuid>) so accounts
      // never collide on a shared "demo" conversation ID.
      const rAuthedChat = await handler(
        new Request(`https://openagents.test${rAuthedHome.headers.get("location")}`, {
          headers: cookie
        })
      )
      assert.strictEqual(rAuthedChat.status, 302)
      const authedLoc = rAuthedChat.headers.get("location") ?? ""
      assert.match(
        authedLoc,
        /^\/chat\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
      )

      const rAuthedThread = await handler(
        new Request(`https://openagents.test${authedLoc}`, { headers: cookie })
      )
      assert.strictEqual(rAuthedThread.status, 200)
      assert.strictEqual(await rAuthedThread.text(), "chat-thread")

      // Multi-account isolation: two distinct accounts both list/upsert built-in & custom
      // environments and open their own /chat/<uuid> streams with zero collisions or 500s.
      const token2 = signSessionToken(
        {
          accountId: "wos_user_2",
          kind: "person",
          label: "Alice",
          workosUserId: "user_2",
          email: "alice@openagents.com"
        },
        secret
      )
      const cookie2 = { cookie: `${SESSION_COOKIE_NAME}=${token2}` }

      // Admin (chris@openagents.com) gets isAdmin=true and 200 on /ui* routes
      const meAdmin = await handler(new Request("https://openagents.test/api/auth/me", { headers: cookie }))
      assert.strictEqual(meAdmin.status, 200)
      const meAdminBody = (await meAdmin.json()) as { isAdmin: boolean }
      assert.isTrue(meAdminBody.isAdmin)
      for (const uiPath of ["/ui", "/ui/sidebar", "/ui/composer", "/ui/desktop-kit"]) {
        const res = await handler(new Request(`https://openagents.test${uiPath}`, { headers: cookie }))
        assert.strictEqual(res.status, 200, `admin ${uiPath} should 200`)
      }

      // Non-admin (alice@openagents.com) gets isAdmin=false and 404 on /ui* routes
      const meNonAdmin = await handler(new Request("https://openagents.test/api/auth/me", { headers: cookie2 }))
      assert.strictEqual(meNonAdmin.status, 200)
      const meNonAdminBody = (await meNonAdmin.json()) as { isAdmin: boolean }
      assert.isFalse(meNonAdminBody.isAdmin)
      for (const uiPath of ["/ui", "/ui/sidebar", "/ui/composer", "/ui/desktop-kit"]) {
        const res = await handler(new Request(`https://openagents.test${uiPath}`, { headers: cookie2 }))
        assert.strictEqual(res.status, 404, `non-admin ${uiPath} should 404`)
      }

      const env1 = await handler(new Request("https://openagents.test/api/environments", { headers: cookie }))
      assert.strictEqual(env1.status, 200)
      const env1Body = (await env1.json()) as { environments: ReadonlyArray<{ id: string }> }
      assert.isTrue(env1Body.environments.some((e) => e.id === DEFAULT_ENV_ID))

      const env2 = await handler(new Request("https://openagents.test/api/environments", { headers: cookie2 }))
      assert.strictEqual(env2.status, 200)
      const env2Body = (await env2.json()) as { environments: ReadonlyArray<{ id: string }> }
      assert.isTrue(env2Body.environments.some((e) => e.id === DEFAULT_ENV_ID))

      const rAuthedHome2 = await handler(new Request("https://openagents.test/", { headers: cookie2 }))
      assert.strictEqual(rAuthedHome2.status, 302)
      assert.strictEqual(rAuthedHome2.headers.get("location"), "/chat")
      assert.strictEqual(rAuthedHome2.headers.get("cache-control"), "no-store")

      const rAuthedChat2 = await handler(new Request("https://openagents.test/chat", { headers: cookie2 }))
      assert.strictEqual(rAuthedChat2.status, 302)
      const authedLoc2 = rAuthedChat2.headers.get("location") ?? ""
      assert.notStrictEqual(authedLoc2, authedLoc)

      // Logging out revokes the session; replaying the revoked cookie on / must not redirect.
      const logoutRes = await handler(
        new Request("https://openagents.test/api/auth/logout", {
          method: "POST",
          headers: cookie2
        })
      )
      assert.strictEqual(logoutRes.status, 200)
      const rRevokedHome = await handler(new Request("https://openagents.test/", { headers: cookie2 }))
      assert.strictEqual(rRevokedHome.status, 200)
      assert.strictEqual(await rRevokedHome.text(), "home")
    } finally {
      await dispose()
    }
  })

  it("keeps / accessible in local dev mode without a cookie while redirecting logged-in sessions to /chat", async () => {
    const secret = "dev-home-redirect-test-secret-32b!"
    const StubHome = HttpRouter.addAll([
      HttpRouter.route("GET", "/", () => Effect.succeed(HttpServerResponse.text("home", { status: 200 })))
    ])
    const devLayer = Layer.mergeAll(ChatAuthGuard, StubHome, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            Auth,
            Auth.make({
              mode: "dev",
              sessionSecret: secret,
              apiTokens: new Map(),
              defaultDevAccount: "acct_local_dev"
            })
          ),
          HttpServer.layerServices
        )
      )
    )
    const { handler, dispose } = HttpRouter.toWebHandler(devLayer)
    try {
      const rDevUnauth = await handler(new Request("http://localhost:5173/"))
      assert.strictEqual(rDevUnauth.status, 200)
      assert.strictEqual(await rDevUnauth.text(), "home")

      const signedToken = signSessionToken(
        {
          accountId: "wos_user_dev",
          kind: "person",
          label: "Chris",
          workosUserId: "user_dev",
          email: "chris@openagents.com"
        },
        secret
      )
      const rDevAuthed = await handler(
        new Request("http://localhost:5173/", {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${signedToken}` }
        })
      )
      assert.strictEqual(rDevAuthed.status, 302)
      assert.strictEqual(rDevAuthed.headers.get("location"), "/chat")
      assert.strictEqual(rDevAuthed.headers.get("cache-control"), "no-store")
    } finally {
      await dispose()
    }
  })

  it("never directs authenticated /chat or /chat/:id to non-UUID IDs (e.g. thr_*) and redirects to canonical UUIDs", async () => {
    const secret = "uuid-only-chat-redirect-secret-32b!"
    const store = await Effect.runPromise(
      Effect.gen(function*() {
        return yield* SessionEventStore
      }).pipe(Effect.provide(SessionEventStore.layerMemory))
    )
    const acct = "wos_user_uuid_guard"
    const validUuid = "11111111-2222-4333-8444-555555555555"

    // Seed an older valid UUID chat with events AND a newer legacy thr_* chat with events
    await Effect.runPromise(
      Effect.gen(function*() {
        yield* store.ensureConversation(acct, validUuid, { title: "Real UUID Chat" })
        yield* store.appendEvent(acct, {
          conversation: validUuid,
          turn: "trn_00000000000000000000000000000001",
          event: { kind: "user_message", text: "hello" }
        })
        yield* store.ensureConversation(acct, "thr_e988c6cdd83f4015", { title: "Legacy Thread" })
        yield* store.appendEvent(acct, {
          conversation: "thr_e988c6cdd83f4015",
          turn: "trn_00000000000000000000000000000002",
          event: { kind: "user_message", text: "legacy" }
        })
      })
    )

    const StubPages = HttpRouter.addAll([
      HttpRouter.route("GET", "/chat/:id", () =>
        Effect.succeed(HttpServerResponse.text("chat-thread", { status: 200 }))
      ),
      HttpRouter.route("GET", "/c/:id", () =>
        Effect.succeed(HttpServerResponse.text("legacy-chat", { status: 200 }))
      )
    ])
    const guardLayer = Layer.mergeAll(ChatAuthGuard, StubPages, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(
            Auth,
            Auth.make({
              mode: "required",
              sessionSecret: secret,
              apiTokens: new Map(),
              defaultDevAccount: "acct_dev"
            })
          ),
          Layer.succeed(SessionEventStore, store),
          HttpServer.layerServices
        )
      )
    )
    const { handler, dispose } = HttpRouter.toWebHandler(guardLayer)
    try {
      const token = signSessionToken(
        {
          accountId: acct,
          kind: "person",
          label: "Chris",
          workosUserId: "user_uuid_guard",
          email: "chris@openagents.com"
        },
        secret
      )
      const headers = { cookie: `${SESSION_COOKIE_NAME}=${token}` }

      // 1. Bare /chat skips newer legacy thr_* conversation and redirects to valid UUID
      const rAppChat = await handler(new Request("https://openagents.test/chat", { headers }))
      assert.strictEqual(rAppChat.status, 302)
      assert.strictEqual(rAppChat.headers.get("location"), `/chat/${validUuid}`)
      assert.strictEqual(rAppChat.headers.get("cache-control"), "no-store")

      // 2. Direct /chat/thr_* never renders — redirects 302 to canonical UUID
      const rThr = await handler(
        new Request("https://openagents.test/chat/thr_e988c6cdd83f4015", { headers })
      )
      assert.strictEqual(rThr.status, 302)
      assert.strictEqual(rThr.headers.get("location"), `/chat/${validUuid}`)
      assert.strictEqual(rThr.headers.get("cache-control"), "no-store")

      // 3. Direct /chat/demo and /c/cnv_legacy redirect 302 to canonical UUID
      for (const badPath of ["/chat/demo", "/c/cnv_legacy_123"]) {
        const res = await handler(new Request(`https://openagents.test${badPath}`, { headers }))
        assert.strictEqual(res.status, 302, `${badPath} should redirect`)
        assert.strictEqual(res.headers.get("location"), `/chat/${validUuid}`)
      }

      // 4. Legacy /c/<valid-uuid> redirects to canonical /chat/<valid-uuid>
      const rLegacyUuid = await handler(
        new Request(`https://openagents.test/c/${validUuid}`, { headers })
      )
      assert.strictEqual(rLegacyUuid.status, 302)
      assert.strictEqual(rLegacyUuid.headers.get("location"), `/chat/${validUuid}`)

      // 5. Canonical /chat/<valid-uuid> renders 200
      const rCanonical = await handler(
        new Request(`https://openagents.test/chat/${validUuid}`, { headers })
      )
      assert.strictEqual(rCanonical.status, 200)
      assert.strictEqual(await rCanonical.text(), "chat-thread")
    } finally {
      await dispose()
    }
  })

  it("connects GitHub via direct OAuth /auth/github/callback, syncs WorkOS Pipes, vends gitAuth to sandbox, and disconnects cleanly", async () => {
    const secret = "gh-oauth-test-secret-key-32bytes!"
    const syncedToPipes: Array<{ userId: string; login: string; scopes: ReadonlyArray<string> }> = []
    const postedBodies: Array<Record<string, unknown>> = []

    const mockGhFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url === "https://github.com/login/oauth/access_token") {
        return new Response(
          JSON.stringify({ access_token: "gho_direct_write_token_123", scope: "repo,read:user" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://api.github.com/user") {
        return new Response(
          JSON.stringify({ login: "AtlantisPleb", name: "Christopher David", email: "chris@openagents.com" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      throw new Error(`Unexpected GitHub fetch: ${url}`)
    }

    const mockSandboxFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString()
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ ok: true, label: "Mock Sandbox" }), { status: 200 })
      }
      if (url.includes("/stream")) {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(`${JSON.stringify({ kind: "ready" })}\n`))
          }
        })
        return new Response(body, { status: 200 })
      }
      if (url.includes("/turn")) {
        postedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        return new Response(JSON.stringify({ ok: true }), { status: 202 })
      }
      if (url.includes("/steer")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response("not found", { status: 404 })
    }

    const ghStore = GitHubConnectionStore.makeMemory({
      clientId: "Ov23lirHI1DWTzZ1zT1u",
      clientSecret: "gh_test_secret",
      encryptionKey: secret,
      fetchImpl: mockGhFetch
    })

    const mockWorkOS = WorkOSService.makeDisabled()

    const ghLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(
                Auth,
                Auth.make({
                  mode: "required",
                  sessionSecret: secret,
                  apiTokens: new Map(),
                  defaultDevAccount: "acct_dev"
                })
              ),
              SessionEventStore.layerMemory,
              Layer.succeed(GitHubConnectionStore, ghStore),
              Layer.succeed(WorkOSService, mockWorkOS),
              Layer.succeed(
                WorkerBackend,
                WorkerBackend.makeRemote({
                  baseUrl: "https://sandbox.test",
                  token: "tok",
                  fetchImpl: mockSandboxFetch
                })
              ),
              WorkspaceService.layerFromEnv
            )
          )
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(ghLayer)
    try {
      const token = signSessionToken(
        {
          accountId: "wos_user_chris",
          kind: "person",
          label: "Christopher David",
          workosUserId: "user_chris",
          email: "chris@openagents.com"
        },
        secret
      )
      const sessionCookie = `${SESSION_COOKIE_NAME}=${token}`

      // 1. /api/auth/github/connect redirects straight to GitHub OAuth WITHOUT redirect_uri mismatch
      const connectRes = await handler(
        new Request("https://openagents.com/api/auth/github/connect?return_to=/chat/thread-42", {
          headers: { cookie: sessionCookie }
        })
      )
      assert.strictEqual(connectRes.status, 302)
      const ghUrl = new URL(connectRes.headers.get("location") ?? "")
      assert.strictEqual(ghUrl.origin + ghUrl.pathname, "https://github.com/login/oauth/authorize")
      assert.strictEqual(ghUrl.searchParams.get("client_id"), "Ov23lirHI1DWTzZ1zT1u")
      assert.isNull(ghUrl.searchParams.get("redirect_uri"))
      assert.include(ghUrl.searchParams.get("scope") ?? "", "repo")
      const state = ghUrl.searchParams.get("state") ?? ""
      assert.isTrue(state.length > 10)
      const setCookie = connectRes.headers.get("set-cookie") ?? ""
      assert.include(setCookie, `oa_gh_oauth_state=${state}`)

      // 2. /auth/github/callback exchanges code, encrypts in store, syncs WorkOS Pipes, redirects to return_to
      const cbRes = await handler(
        new Request(`https://openagents.com/auth/github/callback?code=gh_code_ok&state=${encodeURIComponent(state)}`, {
          headers: { cookie: `${sessionCookie}; oa_gh_oauth_state=${state}` }
        })
      )
      assert.strictEqual(cbRes.status, 302)
      assert.strictEqual(cbRes.headers.get("location"), "/chat/thread-42")
      assert.strictEqual(syncedToPipes.length, 0)

      // 3. /api/auth/me reports github.connected=true with login AtlantisPleb
      const meRes = await handler(
        new Request("https://openagents.com/api/auth/me", { headers: { cookie: sessionCookie } })
      )
      const me = (await meRes.json()) as { github: { connected: boolean; login: string | null; scopes: ReadonlyArray<string> } }
      assert.isTrue(me.github.connected)
      assert.strictEqual(me.github.login, "AtlantisPleb")
      assert.include(me.github.scopes, "repo")

      // 4. POST /api/sessions/:id/turn vends write-scoped gitAuth token to sandbox
      const turnRes = await handler(
        new Request("https://openagents.com/api/sessions/thread-42/turn", {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({ task: "git push origin main" })
        })
      )
      assert.strictEqual(turnRes.status, 202)
      assert.strictEqual(postedBodies.length, 1)
      assert.deepStrictEqual(postedBodies[0]!["gitAuth"], {
        token: "gho_direct_write_token_123",
        login: "AtlantisPleb",
        name: "Christopher David",
        email: "chris@openagents.com"
      })

      // 5. Disconnect removes connection
      const discRes = await handler(
        new Request("https://openagents.com/api/auth/github/disconnect", {
          method: "POST",
          headers: { cookie: sessionCookie }
        })
      )
      assert.strictEqual(discRes.status, 200)
      const meAfter = (await (
        await handler(new Request("https://openagents.com/api/auth/me", { headers: { cookie: sessionCookie } }))
      ).json()) as { github: { connected: boolean } }
      assert.isFalse(meAfter.github.connected)

      // 6. Steer appears immediately in the SessionHub snapshot and persists cleanly across event folds
      const steerRes = await handler(
        new Request("https://openagents.com/api/sessions/thread-42/steer", {
          method: "POST",
          headers: { cookie: sessionCookie, "content-type": "application/json" },
          body: JSON.stringify({ steer: "Actually push to main too" })
        })
      )
      assert.strictEqual(steerRes.status, 200)
      const steerSnap = (await steerRes.json()) as { messages: ReadonlyArray<{ role: string; text: string }> }
      assert.isTrue(
        steerSnap.messages.some((m) => m.role === "user" && m.text === "Actually push to main too")
      )

      const detailRes = await handler(
        new Request("https://openagents.com/api/v1/conversations/thread-42", {
          headers: { cookie: sessionCookie }
        })
      )
      assert.strictEqual(detailRes.status, 200)
      const detailBody = (await detailRes.json()) as {
        snapshot: { messages: ReadonlyArray<{ role: string; text: string }> }
      }
      assert.isTrue(
        detailBody.snapshot.messages.some((m) => m.role === "user" && m.text === "Actually push to main too")
      )
    } finally {
      await dispose()
    }
  })
})
