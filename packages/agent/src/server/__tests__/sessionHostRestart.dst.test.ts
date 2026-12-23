/**
 * Vitest Tear DST Suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for SQLite-Persisted `SessionHost` (`#15034`).
 *
 * Verifies with `failOnLeakedTimers: true` (0 leaked timers, 0 dangling fibers, 0 leaked SQLite handles):
 *   1. Abrupt `SIGKILL` mid-turn and mid-approval transitions sessions to `idle`, appends
 *      `turn_aborted` at `latest_seq + 1`, marks orphaned approvals `aborted` (`409` on stale settle),
 *      and preserves `after=<seq>` continuity.
 *   2. `PromptOutboxQueue` retries across lost HTTP acknowledgments and daemon restarts execute
 *      each `(sessionId, clientMessageId)` at most once and return the identical admission receipt.
 *   3. Batched background pruning bounds `daemon_session_events` to `<= maxEventBufferSize` with
 *      zero leaked timers.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  SessionHost,
  makeEventFeedLayer,
  makeSessionHostLayer,
  type PsionicSessionDriver
} from "../index.ts"

interface TestOutboxItem {
  readonly clientMessageId: string
  readonly hostId: string
  readonly sessionId: string
  readonly prompt: string
}

class TestPromptOutbox {
  private readonly items = new Map<string, TestOutboxItem>()
  private readonly sendFn: (item: TestOutboxItem) => Promise<boolean>

  constructor(sendFn: (item: TestOutboxItem) => Promise<boolean>) {
    this.sendFn = sendFn
  }

  enqueue(item: TestOutboxItem): void {
    if (!this.items.has(item.clientMessageId)) {
      this.items.set(item.clientMessageId, item)
    }
  }

  size(): number {
    return this.items.size
  }

  async flushNow(): Promise<void> {
    for (const [id, item] of [...this.items.entries()]) {
      const ok = await this.sendFn(item)
      if (ok) {
        this.items.delete(id)
      }
    }
  }
}

const tempDirs: Array<string> = []

function makeDstDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("SessionHost SQLite Persistence, Crash Recovery & Outbox Dedup DST (#15034)", () => {
  it("recovers mid-turn and mid-approval crashes, deduplicates PromptOutboxQueue retries, and prunes events with 0 leaked timers", async () => {
    const root = makeDstDir("oa-sh-dst-")
    const dbPath = path.join(root, "catalog.sqlite")
    let simulateSigkill = false
    let turnExecutionsForDedupMsg = 0
    const approvalReached = Effect.runSync(Deferred.make<string>())

    const makeTestDriver = (): PsionicSessionDriver => ({
      createSession: (ctx) =>
        Effect.sync(() => {
          const prevPrompts = Array.isArray(ctx.driverMeta?.["prompts"])
            ? [...(ctx.driverMeta["prompts"] as ReadonlyArray<string>)]
            : []
          let prompts = prevPrompts
          return {
            getTitle: () => ctx.request.title ?? "DST Session",
            getModel: () => "local/pq4a",
            getProvider: () => "psionic-pq4a",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => "ask",
            getDriverKind: () => "psionic",
            getDriverMeta: () => ({ prompts: [...prompts] }),
            raw: { getPrompts: () => [...prompts] },
            runTurn: (turnCtx) =>
              Effect.gen(function* () {
                if (turnCtx.metadata?.["clientMessageId"] === "msg_outbox_1") {
                  turnExecutionsForDedupMsg += 1
                }
                for (let i = 0; i < 12; i += 1) {
                  yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: `chunk-${i} ` })
                }
                if (turnCtx.prompt.includes("REQUIRE_APPROVAL")) {
                  const approvalID = `apr_dst_${turnCtx.turnNumber}`
                  yield* Deferred.succeed(approvalReached, approvalID).pipe(Effect.ignore)
                  const settled = yield* turnCtx.requestApproval({
                    approvalID,
                    toolName: "bash",
                    summary: "rm -rf build",
                    rawArgs: '{"command":"rm -rf build"}',
                    kind: "permission"
                  })
                  if (turnCtx.signal.aborted || settled.source === "abort") {
                    return { text: "" }
                  }
                }
                prompts = [...prompts, turnCtx.prompt]
                return {
                  text: `completed:${prompts.join("|")}`,
                  usage: { inputTokens: 12, outputTokens: 8 }
                }
              })
          }
        })
    })

    // Boot Generation 1
    let scope1: Scope.Closeable | undefined
    const host1 = await Effect.runPromise(
      Effect.gen(function* () {
        const s = yield* Scope.make()
        scope1 = s
        const ctx = yield* Layer.buildWithScope(
          makeSessionHostLayer({
            stateDbPath: dbPath,
            maxEventBufferSize: 16,
            driver: makeTestDriver(),
            simulateSigkillOnShutdown: () => simulateSigkill
          }).pipe(Layer.provideMerge(makeEventFeedLayer())),
          s
        )
        return Context.get(ctx, SessionHost)
      })
    )

    const created = await Effect.runPromise(
      host1.createSession({ sessionID: "ses_dst_1", cwd: root, title: "Mobile Outbox Session" })
    )
    expect(created.id).toBe("ses_dst_1")

    // Drive PromptOutboxQueue where first wire ack drops AFTER server admitted Turn 1
    let wireDropOnce = true
    const receiptsSeen: Array<{ turnNumber: number; startSeq: number }> = []
    const outbox = new TestPromptOutbox(async (item) => {
      const res = await Effect.runPromise(
        host1.promptSession(item.sessionId, {
          prompt: item.prompt,
          wait: true,
          metadata: { clientMessageId: item.clientMessageId }
        })
      )
      receiptsSeen.push({ turnNumber: res.turnNumber, startSeq: res.startSeq })
      if (wireDropOnce) {
        wireDropOnce = false
        return false
      }
      return res.accepted
    })

    outbox.enqueue({
      clientMessageId: "msg_outbox_1",
      hostId: "host_dst",
      sessionId: "ses_dst_1",
      prompt: "First outbox turn"
    })
    await outbox.flushNow()
    // First attempt succeeded on server but wire ack dropped -> item still queued!
    expect(outbox.size()).toBe(1)
    await outbox.flushNow()
    expect(outbox.size()).toBe(0)
    expect(turnExecutionsForDedupMsg).toBe(1)
    expect(receiptsSeen).toHaveLength(2)
    expect(receiptsSeen[1]).toEqual(receiptsSeen[0])

    // Start Turn 2 requiring approval, then simulate SIGKILL mid-approval!
    await Effect.runPromise(
      host1.promptSession("ses_dst_1", {
        prompt: "REQUIRE_APPROVAL",
        clientMessageId: "msg_approval_2",
        wait: false
      })
    )
    const pendingApprovalId = await Effect.runPromise(Deferred.await(approvalReached))
    const preCrashSummary = await Effect.runPromise(host1.getSession("ses_dst_1"))
    expect(preCrashSummary.status).toBe("waiting_approval")
    expect(preCrashSummary.pendingApprovals).toHaveLength(1)

    simulateSigkill = true
    await Effect.runPromise(Scope.close(scope1!, Exit.void))
    simulateSigkill = false

    // Boot Generation 2 against the same SQLite DB
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ctx2 = yield* Layer.build(
            makeSessionHostLayer({
              stateDbPath: dbPath,
              maxEventBufferSize: 16,
              driver: makeTestDriver()
            }).pipe(Layer.provideMerge(makeEventFeedLayer()))
          )
          const host2 = Context.get(ctx2, SessionHost)

          // Cold boot is O(1) lazy: raw instance is undefined before next prompt
          expect(host2.getRawSession("ses_dst_1")).toBeUndefined()

          const recovered = yield* host2.getSession("ses_dst_1")
          expect(recovered.status).toBe("idle")
          expect(recovered.pendingApprovals).toEqual([])
          expect(recovered.latestSeq).toBe(preCrashSummary.latestSeq + 1)

          // Tail log after preCrashSummary.latestSeq contains synthesized turn_aborted
          const tailStream = yield* host2.followSessionLog("ses_dst_1", {
            after: preCrashSummary.latestSeq,
            follow: false
          })
          const tailEntries = Array.from(yield* Stream.runCollect(tailStream))
          expect(tailEntries).toHaveLength(1)
          expect(tailEntries[0]?.type).toBe("turn_aborted")
          expect(tailEntries[0]?.seq).toBe(preCrashSummary.latestSeq + 1)

          // Stale settlement of orphaned approval returns 409 ApprovalAlreadySettledError
          const staleExit = yield* host2
            .settleApproval("ses_dst_1", pendingApprovalId, { decision: "allow" })
            .pipe(Effect.exit)
          expect(Exit.isFailure(staleExit)).toBe(true)

          // Retrying pre-crash clientMessageId ("msg_outbox_1") after restart STILL deduplicates!
          const dedupAfterRestart = yield* host2.promptSession("ses_dst_1", {
            prompt: "First outbox turn",
            clientMessageId: "msg_outbox_1",
            wait: true
          })
          expect(dedupAfterRestart.turnNumber).toBe(receiptsSeen[0]!.turnNumber)
          expect(dedupAfterRestart.startSeq).toBe(receiptsSeen[0]!.startSeq)
          expect(turnExecutionsForDedupMsg).toBe(1)

          // Next fresh prompt lazily hydrates prior history ("First outbox turn") and runs Turn 3!
          const turn3 = yield* host2.promptSession("ses_dst_1", {
            prompt: "Follow up after crash",
            clientMessageId: "msg_turn_3",
            wait: true
          })
          expect(turn3.accepted).toBe(true)
          const raw = host2.getRawSession("ses_dst_1") as { getPrompts: () => ReadonlyArray<string> }
          expect(raw.getPrompts()).toEqual(["First outbox turn", "Follow up after crash"])
        })
      )
    )

    // Verify batched background pruning bounded daemon_session_events on disk
    const verifyDb = new DatabaseSync(dbPath, { open: true, readOnly: true })
    try {
      const countRow = verifyDb
        .prepare("SELECT COUNT(*) AS cnt FROM daemon_session_events WHERE session_id = ?")
        .get("ses_dst_1") as { cnt: number }
      expect(Number(countRow.cnt)).toBeLessThanOrEqual(16)
    } finally {
      verifyDb.close()
    }
  })

  it("linearizes promptSession admission against concurrent Scope.close so uncommitted receipts are never returned", async () => {
    const root = makeDstDir("oa-sh-dst-race-")
    const dbPath = path.join(root, "catalog.sqlite")
    const hydrationStarted = Effect.runSync(Deferred.make<void>())
    const allowHydrationToFinish = Effect.runSync(Deferred.make<void>())

    const slowHydrationDriver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.gen(function* () {
          if (ctx.isRehydration) {
            yield* Deferred.succeed(hydrationStarted, undefined).pipe(Effect.ignore)
            yield* Deferred.await(allowHydrationToFinish)
          }
          return {
            getTitle: () => ctx.request.title ?? "Race Session",
            getModel: () => "local/pq4a",
            getProvider: () => "psionic-pq4a",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => "ask",
            runTurn: () => Effect.succeed({ text: "ok", usage: { inputTokens: 1, outputTokens: 1 } })
          }
        })
    }

    // Gen 1: create session and close cleanly so Gen 2 boots unhydrated
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ctx1 = yield* Layer.build(
            makeSessionHostLayer({
              stateDbPath: dbPath,
              driver: slowHydrationDriver
            }).pipe(Layer.provideMerge(makeEventFeedLayer()))
          )
          const h1 = Context.get(ctx1, SessionHost)
          yield* h1.createSession({ sessionID: "ses_race_1", cwd: root })
        })
      )
    )

    // Gen 2: start promptSession (pauses in ensureHydrated), close Gen 2 scope, then release hydration!
    let scope2: Scope.Closeable | undefined
    const host2 = await Effect.runPromise(
      Effect.gen(function* () {
        const s = yield* Scope.make()
        scope2 = s
        const ctx2 = yield* Layer.buildWithScope(
          makeSessionHostLayer({
            stateDbPath: dbPath,
            driver: slowHydrationDriver
          }).pipe(Layer.provideMerge(makeEventFeedLayer())),
          s
        )
        return Context.get(ctx2, SessionHost)
      })
    )

    const inFlightPrompt = Effect.runPromise(
      host2
        .promptSession("ses_race_1", {
          prompt: "race shutdown",
          clientMessageId: "msg_shutdown_race"
        })
        .pipe(Effect.exit)
    )

    await Effect.runPromise(Deferred.await(hydrationStarted))
    await Effect.runPromise(Scope.close(scope2!, Exit.void))
    await Effect.runPromise(Deferred.succeed(allowHydrationToFinish, undefined))

    const raceExit = await inFlightPrompt
    expect(Exit.isFailure(raceExit)).toBe(true)

    // Gen 3: retry with the exact same clientMessageId succeeds cleanly and persists receipt
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const ctx3 = yield* Layer.build(
            makeSessionHostLayer({
              stateDbPath: dbPath,
              driver: {
                createSession: (ctx) =>
                  Effect.succeed({
                    getTitle: () => ctx.request.title ?? "Race Session",
                    getModel: () => "local/pq4a",
                    getProvider: () => "psionic-pq4a",
                    getBaseUrl: () => "http://127.0.0.1:8093/v1",
                    getPermissionMode: () => "ask",
                    runTurn: () =>
                      Effect.succeed({ text: "ok", usage: { inputTokens: 1, outputTokens: 1 } })
                  })
              }
            }).pipe(Layer.provideMerge(makeEventFeedLayer()))
          )
          const h3 = Context.get(ctx3, SessionHost)
          const first = yield* h3.promptSession("ses_race_1", {
            prompt: "race shutdown",
            clientMessageId: "msg_shutdown_race",
            wait: true
          })
          const second = yield* h3.promptSession("ses_race_1", {
            prompt: "race shutdown",
            clientMessageId: "msg_shutdown_race",
            wait: true
          })
          expect(second).toEqual(first)
        })
      )
    )
  })
})
