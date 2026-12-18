/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/agent` `SessionHost` + `PsionicEngine` lifecycle.
 *
 * Drives the real `makeSessionHostLayer` + `EventFeed` across concurrent rounds
 * (`concurrency: 2`) of session creation, turn execution, approval gating & racing
 * settlement, abort, removal, and graceful shutdown.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  makeEventFeedLayer,
  makeSessionHostLayer,
  SessionHost,
  type PsionicSessionDriver,
  type SessionHostShape
} from "../src/server/index.ts"

export type EngineAction =
  | { readonly op: "create"; readonly sessionID: string }
  | { readonly op: "prompt"; readonly sessionID: string; readonly prompt: string; readonly needsApproval: boolean }
  | { readonly op: "settle"; readonly sessionID: string; readonly approvalID: string; readonly decision: "allow" | "deny" }
  | { readonly op: "abort"; readonly sessionID: string }
  | { readonly op: "remove"; readonly sessionID: string }

export interface EngineReply {
  readonly op: EngineAction["op"]
  readonly ok: boolean
  readonly code?: string | undefined
}

export interface EngineSnapshot {
  readonly activeSessionCount: number
  readonly pendingApprovals: readonly { readonly sessionID: string; readonly approvalID: string }[]
  readonly maxToolExecutionsPerApproval: number
  readonly totalDisposedSessions: number
  readonly createdSessions: number
  readonly nonMonotonicSeqCount: number
}

interface EngineRef {
  seq: number
  knownSessions: string[]
}

class PsionicEngineHarness {
  readonly sched: EffectHostScheduler
  private readonly doubleExecBug: boolean
  private scope!: Scope.Closeable
  private host!: SessionHostShape
  private createdSessions = 0
  private totalDisposedSessions = 0
  private readonly toolExecsByApproval = new Map<string, number>()
  private readonly lastSeqBySession = new Map<string, number>()
  private nonMonotonicSeqCount = 0
  private readonly liveSessions = new Set<string>()

  constructor(seed: bigint, doubleExecBug: boolean) {
    this.doubleExecBug = doubleExecBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 6,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        const driver: PsionicSessionDriver = {
          createSession: ({ sessionID }) =>
            Effect.sync(() => {
              self.createdSessions += 1
              self.liveSessions.add(sessionID)
              return {
                getModel: () => "psionic-test",
                getProvider: () => "psionic",
                getBaseUrl: () => "http://localhost:8080/v1",
                getPermissionMode: () => "default",
                runTurn: (ctx) =>
                  Effect.gen(function* () {
                    yield* ctx.emitTurnEvent({ type: "text_delta", delta: `start:${ctx.prompt}` })
                    yield* Effect.yieldNow
                    if (ctx.prompt.startsWith("APPROVAL:")) {
                      const approvalID = ctx.prompt.slice("APPROVAL:".length)
                      const settled = yield* ctx.requestApproval({
                        approvalID,
                        toolName: "shell",
                        summary: `Run ${approvalID}`,
                        rawArgs: "{}"
                      })
                      if (settled.decision === "allow") {
                        const key = `${ctx.sessionID}:${approvalID}`
                        const prev = self.toolExecsByApproval.get(key) ?? 0
                        const inc = self.doubleExecBug ? 2 : 1
                        self.toolExecsByApproval.set(key, prev + inc)
                      }
                    }
                    yield* Effect.yieldNow
                    yield* ctx.emitTurnEvent({ type: "text_delta", delta: `done:${ctx.prompt}` })
                    return { text: `ok:${ctx.prompt}` }
                  }),
                dispose: () =>
                  Effect.sync(() => {
                    if (self.liveSessions.delete(sessionID)) {
                      self.totalDisposedSessions += 1
                    }
                  })
              }
            })
        }

        const layer = makeSessionHostLayer({ driver }).pipe(Layer.provide(makeEventFeedLayer()))
        const ctx = yield* Layer.buildWithScope(layer, self.scope)
        self.host = Context.get(ctx, SessionHost)
      })
    )
  }

  async act(action: EngineAction): Promise<EngineReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `engine:${action.op}`,
        Effect.gen(function* () {
          switch (action.op) {
            case "create": {
              const exit = yield* Effect.exit(
                self.host.createSession({
                  sessionID: action.sessionID,
                  cwd: "/tmp/tear-workspace"
                })
              )
              return { op: "create" as const, ok: Exit.isSuccess(exit) }
            }
            case "prompt": {
              const exit = yield* Effect.exit(
                self.host.promptSession(action.sessionID, {
                  prompt: action.needsApproval ? `APPROVAL:${action.prompt}` : action.prompt,
                  wait: false
                })
              )
              // Let async turn advance at least a step so approval/events register cleanly
              yield* Effect.sleep("5 millis")
              const summaryExit = yield* Effect.exit(self.host.getSession(action.sessionID))
              if (Exit.isSuccess(summaryExit)) {
                const prev = self.lastSeqBySession.get(action.sessionID) ?? 0
                if (summaryExit.value.latestSeq < prev) {
                  self.nonMonotonicSeqCount += 1
                }
                self.lastSeqBySession.set(action.sessionID, summaryExit.value.latestSeq)
              }
              return { op: "prompt" as const, ok: Exit.isSuccess(exit) }
            }
            case "settle": {
              const exit = yield* Effect.exit(
                self.host.settleApproval(action.sessionID, action.approvalID, {
                  decision: action.decision,
                  source: "tear"
                })
              )
              yield* Effect.sleep("5 millis")
              if (Exit.isSuccess(exit)) {
                return { op: "settle" as const, ok: true }
              }
              const errStr = String(exit.cause)
              const code = errStr.includes("ApprovalAlreadySettledError")
                ? "already_settled"
                : "other_error"
              return { op: "settle" as const, ok: false, code }
            }
            case "abort": {
              const exit = yield* Effect.exit(self.host.abortSession(action.sessionID, {}))
              yield* Effect.sleep("5 millis")
              return { op: "abort" as const, ok: Exit.isSuccess(exit) }
            }
            case "remove": {
              const exit = yield* Effect.exit(self.host.removeSession(action.sessionID))
              return { op: "remove" as const, ok: Exit.isSuccess(exit) }
            }
          }
        })
      )
    )
  }

  observe(): EngineSnapshot {
    const pending: Array<{ readonly sessionID: string; readonly approvalID: string }> = []
    for (const sid of this.liveSessions) {
      for (const p of this.host.pendingApprovalsSnapshot(sid)) {
        pending.push({ sessionID: sid, approvalID: p.approvalID })
      }
    }
    let maxExecs = 0
    for (const n of this.toolExecsByApproval.values()) {
      if (n > maxExecs) maxExecs = n
    }
    return {
      activeSessionCount: this.liveSessions.size,
      pendingApprovals: pending,
      maxToolExecutionsPerApproval: maxExecs,
      totalDisposedSessions: this.totalDisposedSessions,
      createdSessions: this.createdSessions,
      nonMonotonicSeqCount: this.nonMonotonicSeqCount
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const engineHost = host<PsionicEngineHarness, EngineAction, EngineReply, EngineSnapshot>({
  open: async (ctx) => {
    const h = new PsionicEngineHarness(ctx.seed, ctx.bug === "double-execute-approved-tool")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<EngineAction, EngineRef, { engine: typeof engineHost }>({
  id: "agent-psionic-engine-lifecycle",
  description:
    "Concurrent PsionicEngine SessionHost turn execution, approval settlement races, abort, and disposal",
  bug: "double-execute-approved-tool",
  maxSteps: 12,
  concurrency: 2,
  hosts: { engine: engineHost },

  state: () => ({ seq: 1, knownSessions: [] }),

  choices(w): Choice<EngineAction>[] {
    const seq = w.state.seq
    const snap = w.snapshots.engine
    const out: Choice<EngineAction>[] = []

    if (snap.activeSessionCount < 2) {
      out.push(choice({ op: "create", sessionID: `ses_${seq}` }, 5))
    }
    for (const p of snap.pendingApprovals) {
      out.push(
        choice(
          { op: "settle", sessionID: p.sessionID, approvalID: p.approvalID, decision: "allow" },
          5
        )
      )
      out.push(
        choice(
          { op: "settle", sessionID: p.sessionID, approvalID: p.approvalID, decision: "deny" },
          2
        )
      )
    }
    for (const sid of w.state.knownSessions.slice(-2)) {
      out.push(choice({ op: "prompt", sessionID: sid, prompt: `apr_${seq}`, needsApproval: true }, 4))
      out.push(choice({ op: "prompt", sessionID: sid, prompt: `msg_${seq}`, needsApproval: false }, 3))
      out.push(choice({ op: "abort", sessionID: sid }, 2))
      out.push(choice({ op: "remove", sessionID: sid }, 1))
    }
    return out
  },

  act(w, action) {
    w.state.seq += 1
    if (action.op === "create" && !w.state.knownSessions.includes(action.sessionID)) {
      w.state.knownSessions.push(action.sessionID)
    }
    w.hosts.engine.send(action)
  },

  check(w) {
    const snap = w.snapshots.engine
    assert(
      snap.maxToolExecutionsPerApproval <= 1,
      "at-most-one-tool-execution-per-approval",
      `observed ${snap.maxToolExecutionsPerApproval} executions for a single approval`
    )
    expect(
      snap.activeSessionCount + snap.totalDisposedSessions,
      "created-equals-active-plus-disposed"
    ).toEqual(snap.createdSessions)
    expect(snap.nonMonotonicSeqCount, "monotonic-session-event-seq").toEqual(0)
  }
})
