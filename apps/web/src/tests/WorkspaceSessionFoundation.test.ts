import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitSessionFork,
  admitSessionHistoryLimit,
  admitSessionWaitingCas,
  admitSessionWaitingEnqueue,
  admitSessionWaitingMove,
  paginateSessionHistoryEvents,
  SESSION_FORK_MAX_DEPTH,
  SESSION_HISTORY_PAGE_MAX_BYTES,
  SESSION_QUEUE_MAX_ITEMS
} from "@openagentsinc/shared/workspace-sessions.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceSessionService } from "../server/WorkspaceSessionService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Cloud Agent Session Action Bus (#14527): Reply-Point Forking, CAS Waiting Queue & 768 KiB History Pagination", () => {
  it("mirrors #authority workspace-session-policy.coax CAS queue lanes, fork bounds, and 768 KiB page slicing", () => {
    expect(admitSessionWaitingCas({ currentRevision: 3 }).ok).toBe(true)
    expect(admitSessionWaitingCas({ expectedRevision: 3, currentRevision: 3 }).ok).toBe(true)
    const badCas = admitSessionWaitingCas({ expectedRevision: 2, currentRevision: 3 })
    expect(!badCas.ok && badCas.code === "revision_conflict" && badCas.status === 409).toBe(true)

    expect(
      admitSessionWaitingEnqueue({
        currentRevision: 0,
        lane: "up_now",
        totalQueued: SESSION_QUEUE_MAX_ITEMS - 1,
        messageBytes: 120
      }).ok
    ).toBe(true)
    const fullQueue = admitSessionWaitingEnqueue({
      currentRevision: 0,
      lane: "up_next",
      totalQueued: SESSION_QUEUE_MAX_ITEMS,
      messageBytes: 120
    })
    expect(!fullQueue.ok && fullQueue.code === "queue_full").toBe(true)

    const badLane = admitSessionWaitingMove({
      expectedRevision: 1,
      currentRevision: 1,
      targetLane: "sideways",
      targetIndex: 0,
      targetLaneLenAfterRemove: 2
    })
    expect(!badLane.ok && badLane.code === "invalid_lane").toBe(true)

    expect(
      admitSessionFork({
        replySeq: 4,
        currentEventCount: 4,
        parentForkDepth: SESSION_FORK_MAX_DEPTH - 1
      }).ok
    ).toBe(true)
    const deepFork = admitSessionFork({
      replySeq: 4,
      currentEventCount: 4,
      parentForkDepth: SESSION_FORK_MAX_DEPTH
    })
    expect(!deepFork.ok && deepFork.code === "fork_depth_exceeded").toBe(true)
    expect(admitSessionHistoryLimit(500).ok).toBe(true)
    expect(admitSessionHistoryLimit(501).ok).toBe(false)

    const bigChunk = "x".repeat(300_000)
    const page = paginateSessionHistoryEvents({
      allEventsAfterCursor: [
        { eventId: 1, text: bigChunk },
        { eventId: 2, text: bigChunk },
        { eventId: 3, text: bigChunk },
        { eventId: 4, text: bigChunk }
      ],
      limit: 10
    })
    expect(page.items.length).toBe(2)
    expect(page.byte_length).toBeLessThanOrEqual(SESSION_HISTORY_PAGE_MAX_BYTES)
    expect(page.has_more).toBe(true)
    expect(page.next_cursor).toBe(2)
    expect(page.omitted_updates).toBe(2)
  })

  it("enforces CAS waiting_move/waiting_remove, reply_seq branching, 768 KiB history pages, protected holdouts, USD cutoffs, and SQLite WAL persistence", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-session-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const secret = "wave4-session-action-bus-secret-0123456789!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const bobToken = signSessionToken(
      { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
      secret
    )

    const sharedStoreCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(SessionEventStore.layerMemory))
    )
    const sharedEventStore = Context.get(sharedStoreCtx, SessionEventStore)

    const bootInstance = async () => {
      const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
      const actionInvoke = ActionInvokeService.makeMemory({ persistence })
      WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
      const autonomousSubstrate = AutonomousSubstrateService.makeMemory({
        actionInvoke,
        persistence
      })
      WorkspaceSessionService.makeMemory({
        actionInvoke,
        sessionEventStore: sharedEventStore,
        autonomousSubstrate,
        persistence
      })

      const auth = Auth.make({
        mode: "required",
        sessionSecret: secret,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
      const baseStores = Layer.mergeAll(
        Layer.succeed(Auth, auth),
        Layer.succeed(SessionEventStore, sharedEventStore),
        Layer.succeed(ActionInvokeService, actionInvoke),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
      const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
      const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
      const serverLayer = Layer.mergeAll(ActionInvokeRoutes, HttpServer.layerServices).pipe(
        Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
        Layer.provide(HttpServer.layerServices)
      )

      const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
      const server = http.createServer(async (req, res) => {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.from(c))
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
        const addr = server.address() as { port: number }
        const init: RequestInit = {
          method: req.method ?? "GET",
          headers: req.headers as Record<string, string>,
          ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
            ? { body: new Uint8Array(body) }
            : {})
        }
        const webRes = await handler(
          new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
        )
        res.statusCode = webRes.status
        webRes.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(Buffer.from(await webRes.arrayBuffer()))
      })
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

      const invokeAs = async (
        bearer: string,
        action: string,
        input: Record<string, unknown> = {},
        idempotencyKey?: string
      ) => {
        const r = await fetch(`${origin}/api/v1/invoke`, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify({
            action,
            scope: "project",
            scope_id: "proj_ses",
            input,
            options: {
              version: 1,
              ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {})
            }
          }),
          signal: AbortSignal.timeout(10_000)
        })
        return { status: r.status, body: (await r.json()) as Record<string, any> }
      }

      return {
        origin,
        invokeAs,
        shutdown: async () => {
          await new Promise<void>((r) => server.close(() => r()))
          await dispose()
          persistence.close()
        }
      }
    }

    let inst = await bootInstance()
    try {
      // 1. Create workspace session with system tag + protected holdout session
      const created = await inst.invokeAs(aliceToken, "openagents.agent_session.create", {
        session_id: "agses_main_1",
        title: "Primary Autonomous Session",
        model: "gemini-4-pro",
        system_tags: ["system:session-fleet"]
      })
      expect(created.status).toBe(200)
      expect(created.body.result.session.session_id).toBe("agses_main_1")

      const createdProtected = await inst.invokeAs(
        aliceToken,
        "openagents.agent_session.create",
        {
          session_id: "agses_holdout_1",
          title: "Secret Eval Holdout",
          visibility: "protected"
        }
      )
      expect(createdProtected.status).toBe(200)

      // Bob cannot see protected holdout in list or get (404)
      const bobList = await inst.invokeAs(bobToken, "openagents.agent_session.list")
      expect(bobList.status).toBe(200)
      expect(bobList.body.result.sessions.map((s: any) => s.session_id)).toEqual([
        "agses_main_1"
      ])
      const bobHoldoutGet = await inst.invokeAs(bobToken, "openagents.agent_session.get", {
        session_id: "agses_holdout_1"
      })
      expect(bobHoldoutGet.status).toBe(404)

      // View-only collaborator key gets redacted rows
      const collabCreated = await inst.invokeAs(aliceToken, "openagents.credential.create", {
        label: "Viewer Collab",
        max_effect: "view",
        allowed_actions: ["openagents.agent_session.list"],
        ttl_seconds: 3600
      })
      expect(collabCreated.status).toBe(200)
      const viewToken = collabCreated.body.result.token as string
      const collabList = await inst.invokeAs(viewToken, "openagents.agent_session.list")
      expect(collabList.status).toBe(200)
      expect(collabList.body.result.sessions[0].redacted).toBe(true)
      expect(collabList.body.result.sessions[0].waiting_counts).toBeUndefined()

      // 2. Send two turns (4 events total: user+assistant x2) with idempotent deduplication
      const send1 = await inst.invokeAs(aliceToken, "openagents.agent_session.send", {
        session_id: "agses_main_1",
        prompt: "Step 1: inspect schema",
        synthetic_assistant_reply: "Inspected schema cleanly.",
        message_idempotency_key: "msg-1",
        estimated_usd_micros: 15_000
      })
      expect(send1.status).toBe(200)
      expect(send1.body.result.deduplicated).toBe(false)

      const send1Dup = await inst.invokeAs(aliceToken, "openagents.agent_session.send", {
        session_id: "agses_main_1",
        prompt: "Step 1: inspect schema",
        synthetic_assistant_reply: "Inspected schema cleanly.",
        message_idempotency_key: "msg-1"
      })
      expect(send1Dup.status).toBe(200)
      expect(send1Dup.body.result.deduplicated).toBe(true)
      expect(send1Dup.body.result.turn_id).toBe(send1.body.result.turn_id)

      const send2 = await inst.invokeAs(aliceToken, "openagents.agent_session.send", {
        session_id: "agses_main_1",
        prompt: "Step 2: run migration",
        synthetic_assistant_reply: "Migration applied."
      })
      expect(send2.status).toBe(200)

      // 3. Fork at reply_seq = 2 (after Step 1's user + assistant events, before Step 2!)
      const forked = await inst.invokeAs(aliceToken, "openagents.agent_session.fork", {
        session_id: "agses_main_1",
        new_session_id: "agses_branch_1",
        reply_seq: 2
      })
      expect(forked.status).toBe(200)
      expect(forked.body.result.copied_events).toBe(2)
      expect(forked.body.result.fork_depth).toBe(1)

      // Append a 3rd turn to parent; child history must remain untouched at 2 events!
      await inst.invokeAs(aliceToken, "openagents.agent_session.send", {
        session_id: "agses_main_1",
        prompt: "Step 3: parent-only turn",
        synthetic_assistant_reply: "Parent continued."
      })

      const childHist = await inst.invokeAs(aliceToken, "openagents.agent_session.history", {
        session_id: "agses_branch_1"
      })
      expect(childHist.status).toBe(200)
      expect(childHist.body.result.events.length).toBe(2)
      expect(childHist.body.result.omitted_updates).toBe(0)

      // Cacheable GET /api/v1/invoke/... for history (ETag + 304)
      const getUrl = `${inst.origin}/api/v1/invoke/project/proj_ses/v1/openagents.agent_session.history?input=${encodeURIComponent(
        JSON.stringify({ session_id: "agses_main_1", max_page_bytes: 1024 })
      )}`
      const getRes1 = await fetch(getUrl, {
        headers: { authorization: `Bearer ${aliceToken}` },
        signal: AbortSignal.timeout(10_000)
      })
      expect(getRes1.status).toBe(200)
      const etag = getRes1.headers.get("etag")
      expect(etag).toBeTruthy()
      const getRes304 = await fetch(getUrl, {
        headers: {
          authorization: `Bearer ${aliceToken}`,
          "if-none-match": etag!
        },
        signal: AbortSignal.timeout(10_000)
      })
      expect(getRes304.status).toBe(304)

      // 4. Two-lane CAS waiting queue (up_now / up_next + 409 revision_conflict)
      const enq1 = await inst.invokeAs(aliceToken, "openagents.agent_session.waiting_enqueue", {
        session_id: "agses_main_1",
        lane: "up_next",
        text: "Run regression suite next",
        expected_waiting_revision: 0
      })
      expect(enq1.status).toBe(200)
      expect(enq1.body.result.waiting_revision).toBe(1)
      const item1Id = enq1.body.result.item.item_id as string

      const enq2 = await inst.invokeAs(aliceToken, "openagents.agent_session.waiting_enqueue", {
        session_id: "agses_main_1",
        lane: "up_next",
        text: "Urgent hotfix steer",
        expected_waiting_revision: 1
      })
      expect(enq2.status).toBe(200)
      expect(enq2.body.result.waiting_revision).toBe(2)
      const item2Id = enq2.body.result.item.item_id as string

      // Stale CAS revision fails with 409 revision_conflict
      const staleMove = await inst.invokeAs(aliceToken, "openagents.agent_session.waiting_move", {
        session_id: "agses_main_1",
        item_id: item2Id,
        target_lane: "up_now",
        target_index: 0,
        expected_waiting_revision: 1
      })
      expect(staleMove.status).toBe(409)
      expect(staleMove.body.error.code).toBe("revision_conflict")

      // Fresh CAS revision moves item2 into up_now!
      const okMove = await inst.invokeAs(aliceToken, "openagents.agent_session.waiting_move", {
        session_id: "agses_main_1",
        item_id: item2Id,
        target_lane: "up_now",
        target_index: 0,
        expected_waiting_revision: 2
      })
      expect(okMove.status).toBe(200)
      expect(okMove.body.result.waiting_revision).toBe(3)
      expect(okMove.body.result.up_now.map((i: any) => i.item_id)).toEqual([item2Id])
      expect(okMove.body.result.up_next.map((i: any) => i.item_id)).toEqual([item1Id])

      // 5. Cold SQLite WAL restart preserves session metadata, fork lineage, and CAS queue!
      await inst.shutdown()
      inst = await bootInstance()

      const afterRestartQueue = await inst.invokeAs(
        aliceToken,
        "openagents.agent_session.waiting_list",
        { session_id: "agses_main_1" }
      )
      expect(afterRestartQueue.status).toBe(200)
      expect(afterRestartQueue.body.result.waiting_revision).toBe(3)
      expect(afterRestartQueue.body.result.up_now.map((i: any) => i.item_id)).toEqual([
        item2Id
      ])

      const rem = await inst.invokeAs(aliceToken, "openagents.agent_session.waiting_remove", {
        session_id: "agses_main_1",
        item_id: item1Id,
        expected_waiting_revision: 3
      })
      expect(rem.status).toBe(200)
      expect(rem.body.result.waiting_revision).toBe(4)
      expect(rem.body.result.up_next).toEqual([])

      // 6. USD spend cutoff blocks agent_session.send with 402 spend_cutoff_exceeded
      await inst.invokeAs(aliceToken, "openagents.guard.configure_cutoff", {
        tag: "system:session-fleet",
        tag_monthly_cap_usd_micros: 10_000,
        min_balance_floor_usd_micros: 1_000,
        max_consecutive_failures: 3
      })
      const blockedSend = await inst.invokeAs(aliceToken, "openagents.agent_session.send", {
        session_id: "agses_main_1",
        prompt: "Should be halted by monthly tag cap (15,000 >= 10,000 micros)"
      })
      expect(blockedSend.status).toBe(402)
      expect(blockedSend.body.error.code).toBe("spend_cutoff_exceeded")
    } finally {
      await inst.shutdown()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
