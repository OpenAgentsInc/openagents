/**
 * Tear Effect 4 Model-Based Concurrency & Crash-Recovery Suite (`@anomaly/tear/mbt` +
 * `EffectHostScheduler`) for SQLite-Persisted `SessionHost` (`#15034`).
 *
 * Drives REAL `makeSessionHost` + `EventFeed` + `makeSqliteSessionHostStore` (`.sqlite` file) +
 * `PromptOutboxQueue` under PCT & random fiber scheduling (`concurrency: 2`):
 *   1. Session creation & lazy `O(1)` startup rehydration (`getRawSession(id) === undefined`
 *      immediately after restart until next prompt/rewind/config).
 *   2. Abrupt `SIGKILL` daemon restart mid-turn (`status === "running"`) and mid-approval
 *      (`status === "waiting_approval"`): deterministically transitions session to `"idle"`,
 *      appends synthesized `turn_aborted` at `latest_seq + 1`, marks orphaned approvals as
 *      `aborted` (`409 ApprovalAlreadySettledError` on stale settlement), and preserves
 *      monotonic `after=<seq>` SSE log continuity.
 *   3. `PromptOutboxQueue` retries across lost HTTP acknowledgments & daemon restarts +
 *      overlapping concurrent `promptSession` calls carrying identical `(sessionID, clientMessageId)`:
 *      executes the turn at most once and returns the exact original admission receipt.
 *
 * Planted bug (`--plant-bug`): `skip-client-message-id-dedup` disables `(sessionID, clientMessageId)`
 * receipt deduplication so retried or concurrent prompts execute duplicate turns.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { sqliteLayer } from "../../psionic-engine/sqlite/index.ts"
import {
  EventFeed,
  SessionHost,
  makeEventFeedLayer,
  makeSessionHostLayer,
  type PsionicSessionDriver,
  type SessionHostShape
} from "../index.ts"

export type SessionHostRestartAction =
  | { readonly op: "createSession"; readonly slot: 1 | 2 }
  | {
      readonly op: "outboxEnqueuePrompt"
      readonly sessionID: string
      readonly msgSlot: number
      readonly mode: "fast" | "holdTurn" | "holdApproval"
      readonly dropWireAckOnce: boolean
    }
  | { readonly op: "flushOutbox" }
  | {
      readonly op: "raceSameClientMessageId"
      readonly sessionID: string
      readonly msgSlot: number
    }
  | {
      readonly op: "releaseHeldTurn"
      readonly sessionID: string
    }
  | {
      readonly op: "settlePendingApproval"
      readonly sessionID: string
      readonly approvalID: string
      readonly decision: "allow" | "deny"
    }
  | {
      readonly op: "killAndRestartDaemon"
      readonly sigkill: boolean
    }
  | {
      readonly op: "verifyLogContinuity"
      readonly sessionID: string
    }

export interface SessionHostRestartReply {
  readonly op: SessionHostRestartAction["op"]
  readonly ok: boolean
}

export interface SessionHostRestartSnapshot {
  readonly knownSessionIDs: readonly string[]
  readonly heldTurnSessions: readonly string[]
  readonly pendingApprovals: readonly { readonly sessionID: string; readonly approvalID: string }[]
  readonly outboxSize: number
  readonly restartCount: number
  readonly duplicateTurnExecutions: number
  readonly receiptMismatchViolations: number
  readonly missingPersistedSessionViolations: number
  readonly phantomActiveAfterRestartViolations: number
  readonly orphanedApprovalNotAbortedViolations: number
  readonly seqContinuityViolations: number
  readonly lazyHydrationViolations: number
  readonly historyContinuityViolations: number
}

interface AcceptedReceiptExpectation {
  readonly turnNumber: number
  readonly startSeq: number
}

interface OutboxEntry {
  readonly clientMessageId: string
  readonly hostId: string
  readonly sessionId: string
  readonly prompt: string
  readonly enqueuedAtMs: number
  activeElapsedMs: number
  attempts: number
  lastTickMs: number
  status: "queued" | "sending" | "failed"
}

const OUTBOX_MAX_ACTIVE_RETRY_MS = 5 * 60 * 1_000

/**
 * Pure Effect-scheduled equivalent of `PromptOutboxQueue` (`OPC-22`) so every retry
 * yield point is interleaved by `EffectHostScheduler` without importing upward into `apps/`.
 */
class EffectPromptOutboxQueue {
  private readonly items = new Map<string, OutboxEntry>()

  enqueue(input: {
    readonly clientMessageId: string
    readonly hostId: string
    readonly sessionId: string
    readonly prompt: string
    readonly nowMs: number
  }): OutboxEntry {
    const existing = this.items.get(input.clientMessageId)
    if (existing) return existing
    const created: OutboxEntry = {
      clientMessageId: input.clientMessageId,
      hostId: input.hostId,
      sessionId: input.sessionId,
      prompt: input.prompt,
      enqueuedAtMs: input.nowMs,
      activeElapsedMs: 0,
      attempts: 0,
      lastTickMs: input.nowMs,
      status: "queued"
    }
    this.items.set(input.clientMessageId, created)
    return created
  }

  size(): number {
    return this.items.size
  }

  clear(): void {
    this.items.clear()
  }

  flushNowEffect(
    nowMs: number,
    sendEffect: (item: OutboxEntry) => Effect.Effect<boolean>
  ): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      for (const [id, item] of [...self.items.entries()]) {
        if (item.status === "sending" || item.status === "failed") continue
        item.activeElapsedMs += Math.max(0, nowMs - item.lastTickMs)
        item.lastTickMs = nowMs
        if (item.activeElapsedMs >= OUTBOX_MAX_ACTIVE_RETRY_MS) {
          item.status = "failed"
          continue
        }
        item.status = "sending"
        item.attempts += 1
        const exit = yield* sendEffect(item).pipe(Effect.exit)
        if (Exit.isSuccess(exit) && exit.value) {
          self.items.delete(id)
        } else {
          item.status = "queued"
        }
      }
    })
  }
}

class SessionHostRestartTearHarness {
  readonly sched: EffectHostScheduler
  private readonly plantSkipDedupBug: boolean
  private readonly tempDir: string
  private readonly dbPath: string

  private daemonScope: Scope.Closeable | undefined
  private host!: SessionHostShape
  private readonly restartMutex = Semaphore.makeUnsafe(1)
  private simulateSigkill = false
  private restartCount = 0
  private clockMs = 1_766_500_000_000

  private readonly knownSessions = new Set<string>()
  private readonly heldTurnGates = new Map<string, Deferred.Deferred<void>>()
  private readonly dropAckOnceKeys = new Set<string>()
  private readonly abortedOnCrashApprovals: Array<{
    readonly sessionID: string
    readonly approvalID: string
  }> = []

  private readonly executionsByMessageKey = new Map<string, number>()
  private readonly firstReceiptByMessageKey = new Map<string, AcceptedReceiptExpectation>()
  private readonly lastVerifiedSeqBySession = new Map<string, number>()
  private readonly completedPromptsBySession = new Map<string, Array<string>>()

  private duplicateTurnExecutions = 0
  private receiptMismatchViolations = 0
  private missingPersistedSessionViolations = 0
  private phantomActiveAfterRestartViolations = 0
  private orphanedApprovalNotAbortedViolations = 0
  private seqContinuityViolations = 0
  private lazyHydrationViolations = 0
  private historyContinuityViolations = 0

  private readonly outboxMutex = Semaphore.makeUnsafe(1)
  private readonly outbox = new EffectPromptOutboxQueue()

  constructor(seed: bigint, plantSkipDedupBug: boolean) {
    this.plantSkipDedupBug = plantSkipDedupBug
    this.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sh-restart-tear-"))
    this.dbPath = path.join(this.tempDir, "catalog.sqlite")
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_766_500_000_000
      }
    })
  }

  private recordAndVerifyReceipt(msgKey: string, got: AcceptedReceiptExpectation): void {
    const prev = this.firstReceiptByMessageKey.get(msgKey)
    if (!prev) {
      this.firstReceiptByMessageKey.set(msgKey, got)
      return
    }
    if (prev.turnNumber !== got.turnNumber || prev.startSeq !== got.startSeq) {
      this.receiptMismatchViolations += 1
    }
  }

  private buildDriver(): PsionicSessionDriver {
    const self = this
    return {
      createSession: (ctx) =>
        Effect.sync(() => {
          const rawHistory = ctx.driverMeta?.["prompts"] ?? ctx.request.driverMeta?.["prompts"]
          let historyPrompts: Array<string> = Array.isArray(rawHistory)
            ? rawHistory.filter((x): x is string => typeof x === "string")
            : []
          let model = ctx.request.model ?? "local/pq4a"
          let title = ctx.request.title ?? `Thread ${ctx.sessionID}`

          return {
            getTitle: () => title,
            setTitle: (next) => {
              title = next
            },
            getModel: () => model,
            setModel: (next) => {
              model = next
            },
            getProvider: () => "psionic-pq4a",
            getBaseUrl: () => "http://127.0.0.1:8093/v1",
            getPermissionMode: () => ctx.request.permissionMode ?? "ask",
            getDriverKind: () => "psionic",
            getDriverMeta: () => ({ prompts: [...historyPrompts] }),
            raw: { hydratedGeneration: self.restartCount, getPrompts: () => [...historyPrompts] },
            runTurn: (turnCtx) =>
              Effect.gen(function* () {
                const rawMsgId =
                  turnCtx.metadata?.["logicalClientMessageId"] ??
                  turnCtx.metadata?.["clientMessageId"]
                if (typeof rawMsgId === "string" && rawMsgId.length > 0) {
                  const msgKey = `${turnCtx.sessionID}:${rawMsgId}`
                  const nextCount = (self.executionsByMessageKey.get(msgKey) ?? 0) + 1
                  self.executionsByMessageKey.set(msgKey, nextCount)
                  if (nextCount > 1) {
                    self.duplicateTurnExecutions += 1
                  }
                }

                // Verify conversation history survived any prior daemon restarts!
                const expectedPrior = self.completedPromptsBySession.get(turnCtx.sessionID) ?? []
                if (historyPrompts.length !== expectedPrior.length) {
                  self.historyContinuityViolations += 1
                } else {
                  for (let i = 0; i < expectedPrior.length; i += 1) {
                    if (historyPrompts[i] !== expectedPrior[i]) {
                      self.historyContinuityViolations += 1
                      break
                    }
                  }
                }

                yield* Effect.yieldNow
                yield* turnCtx.emitTurnEvent({
                  _tag: "Delta",
                  text: `ack:${turnCtx.prompt}`
                })

                if (turnCtx.signal.aborted) {
                  return { text: "" }
                }

                const mode = turnCtx.metadata?.["mode"]
                if (mode === "holdTurn") {
                  const gate = Deferred.makeUnsafe<void>()
                  self.heldTurnGates.set(turnCtx.sessionID, gate)
                  const onAbort = (): void => {
                    self.heldTurnGates.delete(turnCtx.sessionID)
                    Deferred.doneUnsafe(gate, Exit.void)
                  }
                  if (turnCtx.signal.aborted) {
                    onAbort()
                  } else {
                    turnCtx.signal.addEventListener("abort", onAbort, { once: true })
                  }
                  yield* Deferred.await(gate).pipe(
                    Effect.ensuring(
                      Effect.sync(() => {
                        self.heldTurnGates.delete(turnCtx.sessionID)
                        turnCtx.signal.removeEventListener("abort", onAbort)
                      })
                    )
                  )
                  if (turnCtx.signal.aborted) {
                    return { text: "" }
                  }
                } else if (mode === "holdApproval") {
                  const approvalID = `apr_${turnCtx.sessionID}_t${turnCtx.turnNumber}`
                  const settled = yield* turnCtx.requestApproval({
                    approvalID,
                    toolName: "bash",
                    summary: `exec ${turnCtx.prompt}`,
                    rawArgs: JSON.stringify({ cmd: turnCtx.prompt }),
                    kind: "permission"
                  })
                  if (turnCtx.signal.aborted || settled.source === "abort") {
                    return { text: "" }
                  }
                  yield* turnCtx.emitTurnEvent({
                    _tag: "Delta",
                    text: `decision:${settled.decision}`
                  })
                }

                if (turnCtx.signal.aborted || self.simulateSigkill) {
                  return { text: "" }
                }

                historyPrompts = [...historyPrompts, turnCtx.prompt]
                const committed = self.completedPromptsBySession.get(turnCtx.sessionID) ?? []
                committed.push(turnCtx.prompt)
                self.completedPromptsBySession.set(turnCtx.sessionID, committed)

                return {
                  text: `done:${turnCtx.prompt}`,
                  usage: { inputTokens: 10, outputTokens: 6 }
                }
              })
          }
        })
    }
  }

  private bootDaemonEffect(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function* () {
      const scope = yield* Scope.make()
      const feedLayer = makeEventFeedLayer({ capacity: 1024 })
      const hostLayer = makeSessionHostLayer({
        serverId: `srv_gen_${self.restartCount}`,
        defaultDirectory: "/workspace/tear",
        maxEventBufferSize: 32,
        stateDbPath: self.dbPath,
        driver: self.buildDriver(),
        simulateSigkillOnShutdown: () => self.simulateSigkill
      }).pipe(Layer.provideMerge(feedLayer))

      const ctx = yield* Layer.buildWithScope(hostLayer, scope)
      self.daemonScope = scope
      self.host = Context.get(ctx, SessionHost)
      void Context.get(ctx, EventFeed)
    })
  }

  async open(): Promise<void> {
    await this.sched.run(this.bootDaemonEffect())
  }

  private flushOutboxEffect(): Effect.Effect<boolean> {
    const self = this
    return self.outboxMutex.withPermits(1)(
      Effect.gen(function* () {
        self.clockMs += 50
        yield* self.outbox.flushNowEffect(self.clockMs, (ev) =>
          Effect.gen(function* () {
            const msgKey = `${ev.sessionId}:${ev.clientMessageId}`
            const modeMeta = ev.prompt.startsWith("holdApproval:")
              ? "holdApproval"
              : ev.prompt.startsWith("holdTurn:")
                ? "holdTurn"
                : "fast"

            const wireClientMessageId = self.plantSkipDedupBug
              ? undefined
              : ev.clientMessageId
            const resExit = yield* self.host
              .promptSession(ev.sessionId, {
                prompt: ev.prompt,
                ...(wireClientMessageId !== undefined
                  ? { clientMessageId: wireClientMessageId }
                  : {}),
                metadata: {
                  ...(wireClientMessageId !== undefined
                    ? { clientMessageId: wireClientMessageId }
                    : {}),
                  logicalClientMessageId: ev.clientMessageId,
                  mode: modeMeta
                }
              })
              .pipe(Effect.exit)

            if (Exit.isFailure(resExit)) {
              return false
            }

            self.recordAndVerifyReceipt(msgKey, {
              turnNumber: resExit.value.turnNumber,
              startSeq: resExit.value.startSeq
            })

            if (self.dropAckOnceKeys.delete(msgKey)) {
              return false
            }
            return resExit.value.accepted
          })
        )
        yield* Effect.sleep("5 millis")
        return self.outbox.size() === 0
      })
    )
  }

  act(action: SessionHostRestartAction): Promise<SessionHostRestartReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `shRestart:${action.op}`,
        Effect.gen(function* () {
          yield* Effect.yieldNow

          switch (action.op) {
            case "createSession": {
              const sessionID = `ses_tear_${action.slot}`
              if (self.knownSessions.has(sessionID)) {
                const listed = yield* self.host.listSessions()
                if (!listed.some((s) => s.id === sessionID)) {
                  self.missingPersistedSessionViolations += 1
                  return { op: action.op, ok: false }
                }
                return { op: action.op, ok: true }
              }
              const exit = yield* self.host
                .createSession({
                  sessionID,
                  cwd: "/workspace/tear",
                  title: `Session ${action.slot}`,
                  permissionMode: "ask"
                })
                .pipe(Effect.exit)
              if (Exit.isSuccess(exit)) {
                self.knownSessions.add(sessionID)
                return { op: action.op, ok: true }
              }
              return { op: action.op, ok: false }
            }

            case "outboxEnqueuePrompt": {
              const clientMessageId = `msg_${action.sessionID}_${action.msgSlot}`
              const msgKey = `${action.sessionID}:${clientMessageId}`
              if (action.dropWireAckOnce && !self.firstReceiptByMessageKey.has(msgKey)) {
                self.dropAckOnceKeys.add(msgKey)
              }
              const prompt = `${action.mode}:p${action.msgSlot}`
              self.clockMs += 25
              self.outbox.enqueue({
                clientMessageId,
                hostId: "host_local",
                sessionId: action.sessionID,
                prompt,
                nowMs: self.clockMs
              })
              const flushed = yield* self.flushOutboxEffect()
              return { op: action.op, ok: flushed }
            }

            case "flushOutbox": {
              const flushed = yield* self.flushOutboxEffect()
              return { op: action.op, ok: flushed }
            }

            case "raceSameClientMessageId": {
              const clientMessageId = `msg_race_${action.sessionID}_${action.msgSlot}`
              const msgKey = `${action.sessionID}:${clientMessageId}`
              const prompt = `fast:race_${action.msgSlot}`
              const runRacer = Effect.gen(function* () {
                yield* Effect.yieldNow
                const alreadyAdmittedBeforeCall = self.firstReceiptByMessageKey.has(msgKey)
                const wireClientMessageId = self.plantSkipDedupBug
                  ? undefined
                  : clientMessageId
                const exit = yield* self.host
                  .promptSession(action.sessionID, {
                    prompt,
                    ...(wireClientMessageId !== undefined
                      ? { clientMessageId: wireClientMessageId }
                      : {}),
                    metadata: {
                      ...(wireClientMessageId !== undefined
                        ? { clientMessageId: wireClientMessageId }
                        : {}),
                      logicalClientMessageId: clientMessageId,
                      mode: "fast"
                    }
                  })
                  .pipe(Effect.exit)
                if (Exit.isSuccess(exit)) {
                  self.recordAndVerifyReceipt(msgKey, {
                    turnNumber: exit.value.turnNumber,
                    startSeq: exit.value.startSeq
                  })
                } else if (alreadyAdmittedBeforeCall) {
                  const err = Cause.squash(exit.cause) as { readonly _tag?: string }
                  if (err?._tag !== "ServerShuttingDownError") {
                    // Once a clientMessageId has been admitted, subsequent retries MUST return 200 OK receipt even while busy!
                    self.receiptMismatchViolations += 1
                  }
                }
                return exit
              })
              const [e1, e2] = yield* Effect.all([runRacer, runRacer], { concurrency: 2 })
              yield* Effect.sleep("5 millis")
              return { op: action.op, ok: Exit.isSuccess(e1) || Exit.isSuccess(e2) }
            }

            case "releaseHeldTurn": {
              const gate = self.heldTurnGates.get(action.sessionID)
              if (!gate) return { op: action.op, ok: false }
              self.heldTurnGates.delete(action.sessionID)
              Deferred.doneUnsafe(gate, Exit.void)
              yield* Effect.sleep("5 millis")
              return { op: action.op, ok: true }
            }

            case "settlePendingApproval": {
              const exit = yield* self.host
                .settleApproval(action.sessionID, action.approvalID, {
                  decision: action.decision,
                  source: "mobile"
                })
                .pipe(Effect.exit)
              yield* Effect.sleep("5 millis")
              return { op: action.op, ok: Exit.isSuccess(exit) }
            }

            case "killAndRestartDaemon": {
              return yield* self.restartMutex.withPermits(1)(
                Effect.gen(function* () {
                  self.simulateSigkill = action.sigkill
                  if (self.daemonScope) {
                    yield* Scope.close(self.daemonScope, Exit.void)
                    self.daemonScope = undefined
                  }
                  self.heldTurnGates.clear()
                  self.simulateSigkill = false

                  // Inspect exact persisted SQLite state at the instant the old daemon died
                  const diskPreBoot = yield* Effect.scoped(
                    Effect.gen(function* () {
                      const sqlCtx = yield* Layer.build(
                        sqliteLayer({ filename: self.dbPath, readonly: true, disableWAL: true })
                      )
                      const sql = Context.get(sqlCtx, SqlClient.SqlClient)
                      const sessRows = yield* sql<{
                        readonly session_id: string
                        readonly status: string
                        readonly latest_seq: number
                      }>`SELECT session_id, status, latest_seq FROM daemon_sessions`
                      const pendingRows = yield* sql<{
                        readonly session_id: string
                        readonly approval_id: string
                      }>`SELECT session_id, approval_id FROM daemon_pending_approvals WHERE status = 'pending'`
                      return { sessRows, pendingRows }
                    })
                  )

                  const diskStatusBySession = new Map<string, string>()
                  const diskSeqBySession = new Map<string, number>()
                  for (const r of diskPreBoot.sessRows) {
                    diskStatusBySession.set(r.session_id, r.status)
                    diskSeqBySession.set(r.session_id, Number(r.latest_seq))
                  }

                  self.abortedOnCrashApprovals.length = 0
                  for (const p of diskPreBoot.pendingRows) {
                    self.abortedOnCrashApprovals.push({
                      sessionID: p.session_id,
                      approvalID: p.approval_id
                    })
                  }

                  self.restartCount += 1
                  yield* self.bootDaemonEffect()

                  // 1. Lazy hydration check: rehydrated sessions must NOT instantiate raw engine/driver on boot
                  for (const sid of self.knownSessions) {
                    if (self.host.getRawSession(sid) !== undefined) {
                      self.lazyHydrationViolations += 1
                    }
                  }

                  // 2. All persisted sessions must survive, transition running/waiting_approval -> idle, and append turn_aborted at latest_seq + 1
                  const postList = yield* self.host.listSessions()
                  const postById = new Map(postList.map((s) => [s.id, s] as const))
                  for (const [sid, preStatus] of diskStatusBySession.entries()) {
                    const found = postById.get(sid)
                    if (!found) {
                      self.missingPersistedSessionViolations += 1
                      continue
                    }
                    if (found.status === "running" || found.status === "waiting_approval") {
                      self.phantomActiveAfterRestartViolations += 1
                    }
                    if (found.pendingApprovals.length > 0) {
                      self.orphanedApprovalNotAbortedViolations += 1
                    }
                    const prevSeq = diskSeqBySession.get(sid) ?? 0
                    const hadOrphanApproval = diskPreBoot.pendingRows.some(
                      (p) => p.session_id === sid
                    )
                    if (
                      preStatus === "running" ||
                      preStatus === "waiting_approval" ||
                      hadOrphanApproval
                    ) {
                      if (found.status !== "idle") {
                        self.phantomActiveAfterRestartViolations += 1
                      }
                      if (found.latestSeq < prevSeq + 1) {
                        self.seqContinuityViolations += 1
                      }
                      const tailArr = yield* Effect.scoped(
                        Effect.gen(function* () {
                          const s = yield* self.host.followSessionLog(sid, {
                            after: prevSeq,
                            follow: false
                          })
                          return Array.from(yield* Stream.runCollect(s))
                        })
                      )
                      if (!tailArr.some((e) => e.type === "turn_aborted" && e.seq === prevSeq + 1)) {
                        self.seqContinuityViolations += 1
                      }
                    } else if (found.latestSeq < prevSeq) {
                      self.seqContinuityViolations += 1
                    }
                  }

                  // 3. Stale settlement on pre-crash orphaned approvals must return 409 ApprovalAlreadySettledError
                  for (const orphan of self.abortedOnCrashApprovals) {
                    const settleExit = yield* self.host
                      .settleApproval(orphan.sessionID, orphan.approvalID, {
                        decision: "allow",
                        source: "stale-mobile"
                      })
                      .pipe(Effect.exit)
                    if (
                      Exit.isSuccess(settleExit) ||
                      (Exit.isFailure(settleExit) &&
                        Cause.squash(settleExit.cause) instanceof Error &&
                        (Cause.squash(settleExit.cause) as { readonly _tag?: string })._tag !==
                          "ApprovalAlreadySettledError")
                    ) {
                      self.orphanedApprovalNotAbortedViolations += 1
                    }
                  }

                  return { op: action.op, ok: true }
                })
              )
            }

            case "verifyLogContinuity": {
              const afterSeq = self.lastVerifiedSeqBySession.get(action.sessionID) ?? 0
              const entries = yield* Effect.scoped(
                Effect.gen(function* () {
                  const s = yield* self.host.followSessionLog(action.sessionID, {
                    after: afterSeq,
                    follow: false
                  })
                  return Array.from(yield* Stream.runCollect(s))
                })
              )
              let prev = afterSeq
              for (const item of entries) {
                if (item.seq <= prev) {
                  self.seqContinuityViolations += 1
                }
                prev = item.seq
              }
              if (entries.length > 0) {
                self.lastVerifiedSeqBySession.set(
                  action.sessionID,
                  entries[entries.length - 1]!.seq
                )
              }
              return { op: action.op, ok: true }
            }
          }
        })
      )
    )
  }

  observe(): SessionHostRestartSnapshot {
    const pendingApprovals: Array<{ readonly sessionID: string; readonly approvalID: string }> = []
    for (const sid of this.knownSessions) {
      for (const p of this.host.pendingApprovalsSnapshot(sid)) {
        pendingApprovals.push({ sessionID: sid, approvalID: p.approvalID })
      }
    }
    return {
      knownSessionIDs: [...this.knownSessions].sort(),
      heldTurnSessions: [...this.heldTurnGates.keys()].sort(),
      pendingApprovals,
      outboxSize: this.outbox.size(),
      restartCount: this.restartCount,
      duplicateTurnExecutions: this.duplicateTurnExecutions,
      receiptMismatchViolations: this.receiptMismatchViolations,
      missingPersistedSessionViolations: this.missingPersistedSessionViolations,
      phantomActiveAfterRestartViolations: this.phantomActiveAfterRestartViolations,
      orphanedApprovalNotAbortedViolations: this.orphanedApprovalNotAbortedViolations,
      seqContinuityViolations: this.seqContinuityViolations,
      lazyHydrationViolations: this.lazyHydrationViolations,
      historyContinuityViolations: this.historyContinuityViolations
    }
  }

  async close(): Promise<void> {
    this.outbox.clear()
    for (const gate of this.heldTurnGates.values()) {
      Deferred.doneUnsafe(gate, Exit.void)
    }
    this.heldTurnGates.clear()
    if (this.daemonScope) {
      await this.sched.run(Scope.close(this.daemonScope, Exit.void))
      this.daemonScope = undefined
    }
    fs.rmSync(this.tempDir, { recursive: true, force: true })
  }
}

const restartHost = host<
  SessionHostRestartTearHarness,
  SessionHostRestartAction,
  SessionHostRestartReply,
  SessionHostRestartSnapshot
>({
  async open(ctx) {
    const h = new SessionHostRestartTearHarness(
      ctx.seed,
      ctx.bug === "skip-client-message-id-dedup"
    )
    await h.open()
    return h
  },
  act: (h, a) => h.act(a),
  observe: (h) => h.observe(),
  scheduler: (h) => h.sched,
  close: (h) => h.close()
})

export default test<
  SessionHostRestartAction,
  { seq: number },
  { host: typeof restartHost }
>({
  id: "session-host-sqlite-restart-and-outbox-dedup",
  description:
    "SQLite-persisted SessionHost crash/restart mid-turn & mid-approval with PromptOutboxQueue clientMessageId idempotency and after=<seq> continuity",
  bug: "skip-client-message-id-dedup",
  maxSteps: 14,
  concurrency: 2,
  hosts: { host: restartHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<SessionHostRestartAction>[] {
    const snap = w.snapshots.host
    const out: Choice<SessionHostRestartAction>[] = [
      choice({ op: "createSession", slot: 1 }, snap.knownSessionIDs.length === 0 ? 12 : 2),
      choice({ op: "createSession", slot: 2 }, 3)
    ]

    for (const sid of snap.knownSessionIDs) {
      const msgSlot = (w.state.seq % 3) + 1
      out.push(
        choice(
          {
            op: "outboxEnqueuePrompt",
            sessionID: sid,
            msgSlot,
            mode: "fast",
            dropWireAckOnce: true
          },
          7
        ),
        choice(
          {
            op: "outboxEnqueuePrompt",
            sessionID: sid,
            msgSlot: msgSlot + 10,
            mode: "holdTurn",
            dropWireAckOnce: true
          },
          4
        ),
        choice(
          {
            op: "outboxEnqueuePrompt",
            sessionID: sid,
            msgSlot: msgSlot + 20,
            mode: "holdApproval",
            dropWireAckOnce: false
          },
          4
        ),
        choice({ op: "raceSameClientMessageId", sessionID: sid, msgSlot }, 6),
        choice({ op: "verifyLogContinuity", sessionID: sid }, 3)
      )
    }

    if (snap.outboxSize > 0) {
      out.push(choice({ op: "flushOutbox" }, 8))
    }

    for (const sid of snap.heldTurnSessions) {
      out.push(choice({ op: "releaseHeldTurn", sessionID: sid }, 5))
    }

    for (const p of snap.pendingApprovals) {
      out.push(
        choice(
          {
            op: "settlePendingApproval",
            sessionID: p.sessionID,
            approvalID: p.approvalID,
            decision: "allow"
          },
          5
        ),
        choice(
          {
            op: "settlePendingApproval",
            sessionID: p.sessionID,
            approvalID: p.approvalID,
            decision: "deny"
          },
          3
        )
      )
    }

    if (snap.knownSessionIDs.length > 0) {
      out.push(
        choice({ op: "killAndRestartDaemon", sigkill: true }, 6),
        choice({ op: "killAndRestartDaemon", sigkill: false }, 2)
      )
    }

    return out
  },

  act(w, a) {
    w.state.seq += 1
    w.hosts.host.send(a)
  },

  check(w) {
    const snap = w.snapshots.host
    expect(snap.duplicateTurnExecutions, "at-most-once-execution-per-client-message-id").toEqual(0)
    expect(snap.receiptMismatchViolations, "identical-admission-receipt-on-retry").toEqual(0)
    expect(snap.missingPersistedSessionViolations, "sessions-survive-daemon-restart").toEqual(0)
    expect(
      snap.phantomActiveAfterRestartViolations,
      "unclean-exit-transitions-active-sessions-to-idle"
    ).toEqual(0)
    expect(
      snap.orphanedApprovalNotAbortedViolations,
      "orphaned-approvals-aborted-with-409-on-stale-settle"
    ).toEqual(0)
    expect(snap.seqContinuityViolations, "monotonic-after-seq-log-continuity").toEqual(0)
    expect(snap.lazyHydrationViolations, "o1-cold-startup-lazy-hydration").toEqual(0)
    expect(snap.historyContinuityViolations, "conversation-history-preserved-across-restart").toEqual(
      0
    )
    assert(snap.duplicateTurnExecutions === 0, "zero-duplicate-turns-under-outbox-retries")
  }
})
