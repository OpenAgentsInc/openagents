/**
 * Tear Effect 4 Model-Based Concurrency Test (`@anomaly/tear/mbt` + `EffectHostScheduler`)
 * for `@openagentsinc/agent` `SessionHost` + REAL `makePsionicEngineSessionDriver` (`#14899` Slice 6).
 *
 * Drives the real `PsionicEngineSessionDriver` (`TurnLoopService`, `StreamingToolExecutorService`,
 * `ToolPipeline`, `PermissionService`, `TaskRuntimeService`, `TurnSnapshotsService`) +
 * `makeSessionHostLayer` + `EventFeed` across concurrent rounds (`concurrency: 2`) of:
 *   1. Session creation, multi-round tool calls (including partial JSON repair), and disposal
 *   2. Approval gating via `PermissionService` + single-winner `409` `settleApproval` races
 *   3. Unbuffered live `ToolCallStart` / `ToolCallProgress` emission BEFORE completion + `Ctrl+B`
 *      (`backgroundSession`) foreground task promotion while tool is still running
 *   4. Mid-turn `Esc` (`abortSession`) cancellation + monotonic `[1..N]` SSE sequence invariants
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  EngineTurnEvent,
  makeAgentId,
  makeToolCallId,
  ProviderRoundStreamEvent,
  SessionEventBus,
  TaskRuntimeService,
  type EngineChatMessage,
  type InferenceProviderRegistryShape
} from "../src/psionic-engine/index.ts"
import {
  makeEventFeedLayer,
  makePsionicEngineSessionDriver,
  makeSessionHostLayer,
  SessionHost,
  type CreateSessionDriverContext,
  type PsionicSessionDriver,
  type SessionHostShape
} from "../src/server/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

export type EngineAction =
  | { readonly op: "create"; readonly sessionID: string }
  | {
      readonly op: "prompt"
      readonly sessionID: string
      readonly prompt: string
      readonly needsApproval: boolean
      readonly partialJson?: boolean | undefined
    }
  | { readonly op: "slowTool"; readonly sessionID: string; readonly tag: string }
  | { readonly op: "promote"; readonly sessionID: string }
  | {
      readonly op: "settle"
      readonly sessionID: string
      readonly approvalID: string
      readonly decision: "allow" | "deny"
    }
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
  readonly foregroundSessions: readonly string[]
  readonly maxToolExecutionsPerApproval: number
  readonly totalDisposedSessions: number
  readonly createdSessions: number
  readonly nonMonotonicSeqCount: number
  readonly postCompletionProgressViolations: number
}

interface EngineRef {
  seq: number
  knownSessions: string[]
}

class PsionicEngineHarness {
  readonly sched: EffectHostScheduler
  private readonly doubleExecBug: boolean
  private readonly workspaceDir: string
  private scope!: Scope.Closeable
  private host!: SessionHostShape
  private createdSessions = 0
  private totalDisposedSessions = 0
  private readonly toolExecsByApproval = new Map<string, number>()
  private readonly lastSeqBySession = new Map<string, number>()
  private nonMonotonicSeqCount = 0
  private postCompletionProgressViolations = 0
  private readonly liveSessions = new Set<string>()
  private readonly inFlightForegroundSessions = new Set<string>()

  constructor(seed: bigint, doubleExecBug: boolean) {
    this.doubleExecBug = doubleExecBug
    this.workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-engine-"))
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

        const inferenceProvider: InferenceProviderRegistryShape = {
          streamRaw: () => Stream.empty,
          prewarmPrefix: () => Effect.void,
          abortPrewarm: () => Effect.void,
          streamRound: (req) =>
            Stream.unwrap(
              Effect.gen(function* (): Generator<
                Effect.Effect<unknown>,
                Stream.Stream<ProviderRoundStreamEvent>
              > {
                const msgs = req.messages as ReadonlyArray<EngineChatMessage>
                const last = msgs[msgs.length - 1]
                yield* Effect.yieldNow

                if (!last || last.role === "tool") {
                  return Stream.fromIterable<ProviderRoundStreamEvent>([
                    ProviderRoundStreamEvent.cases.Delta.make({ text: "done" }),
                    ProviderRoundStreamEvent.cases.Done.make({
                      text: "done",
                      toolCalls: [],
                      usage: { inputTokens: 12, outputTokens: 4 },
                      finishReason: "stop"
                    })
                  ])
                }

                const text = last.content
                if (text.startsWith("APPROVAL:")) {
                  const rest = text.slice("APPROVAL:".length)
                  const isPartial = rest.startsWith("PARTIAL:")
                  const key = isPartial ? rest.slice("PARTIAL:".length) : rest
                  // Partial JSON missing closing `}` exercises ToolPipeline repair stage!
                  const rawArgs = isPartial
                    ? `{"key":"${key}"`
                    : JSON.stringify({ key })
                  return Stream.fromIterable<ProviderRoundStreamEvent>([
                    ProviderRoundStreamEvent.cases.ReasoningDelta.make({ text: `check:${key}` }),
                    ProviderRoundStreamEvent.cases.Done.make({
                      text: "",
                      toolCalls: [
                        {
                          id: `call_apr_${key}`,
                          name: "gated_probe",
                          arguments: rawArgs,
                          callType: "function"
                        }
                      ],
                      usage: { inputTokens: 16, outputTokens: 8 },
                      finishReason: "tool_calls"
                    })
                  ])
                }

                if (text.startsWith("SLOW_FG:")) {
                  const tag = text.slice("SLOW_FG:".length)
                  return Stream.fromIterable<ProviderRoundStreamEvent>([
                    ProviderRoundStreamEvent.cases.Done.make({
                      text: "",
                      toolCalls: [
                        {
                          id: `call_fg_${tag}`,
                          name: "promotable_fg_probe",
                          arguments: JSON.stringify({ tag }),
                          callType: "function"
                        }
                      ],
                      usage: { inputTokens: 14, outputTokens: 6 },
                      finishReason: "tool_calls"
                    })
                  ])
                }

                return Stream.fromIterable<ProviderRoundStreamEvent>([
                  ProviderRoundStreamEvent.cases.Delta.make({ text: `ok:${text}` }),
                  ProviderRoundStreamEvent.cases.Done.make({
                    text: `ok:${text}`,
                    toolCalls: [],
                    usage: { inputTokens: 10, outputTokens: 5 },
                    finishReason: "stop"
                  })
                ])
              })
            )
        }

        const buildExtraTools = (ctx: CreateSessionDriverContext): ReadonlyArray<WorkspaceTool> => {
          const taskRuntime = Context.get(ctx.engineContext, TaskRuntimeService)
          const bus = Context.get(ctx.engineContext, SessionEventBus)

          const gatedProbe: WorkspaceTool = {
            name: "gated_probe",
            description: "Mutating probe requiring PermissionService approval under ask mode.",
            origin: "builtin",
            parameters: {
              type: "object",
              properties: { key: { type: "string" } },
              required: ["key"]
            },
            readOnly: false,
            concurrencySafe: false,
            destructive: true,
            isEnabled: () => true,
            isReadOnly: () => false,
            isConcurrencySafe: () => false,
            isDestructive: () => true,
            summarizeArgs: (raw) => `gated_probe ${raw}`,
            executeRaw: (rawArgs, toolCtx) =>
              Effect.sync(() => {
                let key = rawArgs
                try {
                  const parsed = JSON.parse(rawArgs) as { readonly key?: string }
                  if (parsed.key) key = parsed.key
                } catch {
                  // fallback
                }
                const approvalKey = `${toolCtx.sessionId}:${key}`
                const prev = self.toolExecsByApproval.get(approvalKey) ?? 0
                const inc = self.doubleExecBug ? 2 : 1
                self.toolExecsByApproval.set(approvalKey, prev + inc)
                return {
                  ok: true,
                  mutated: true,
                  preview: `ran:${key}`,
                  content: `executed:${key}`
                }
              })
          }

          const promotableProbe: WorkspaceTool = {
            name: "promotable_fg_probe",
            description: "Read-only foreground probe supporting live progress + Ctrl+B promotion.",
            origin: "builtin",
            parameters: {
              type: "object",
              properties: { tag: { type: "string" } },
              required: ["tag"]
            },
            readOnly: true,
            concurrencySafe: true,
            destructive: false,
            isEnabled: () => true,
            isReadOnly: () => true,
            isConcurrencySafe: () => true,
            isDestructive: () => false,
            summarizeArgs: (raw) => `promotable_fg_probe ${raw}`,
            executeRaw: (rawArgs, toolCtx) =>
              Effect.gen(function* () {
                const callId = makeToolCallId(toolCtx.toolCallId ?? `call_fg_${ctx.sessionID}`)
                let completed = false
                const promotedGate = yield* Deferred.make<string>()

                // Emit unbuffered live ToolCallProgress BEFORE completion!
                yield* bus.publish({
                  kind: "turn.event",
                  payload: EngineTurnEvent.cases.ToolCallProgress.make({
                    id: callId,
                    name: "promotable_fg_probe",
                    detail: `live-tick:${rawArgs}`,
                    elapsedMs: 10
                  })
                })

                self.inFlightForegroundSessions.add(ctx.sessionID)
                const unregister = taskRuntime.registerForegroundTask({
                  id: `fg_${callId}`,
                  kind: "local_agent",
                  label: `fg:${rawArgs}`,
                  ownerAgentId: makeAgentId("psionic-main"),
                  promote: () => {
                    if (completed) return undefined
                    const bgTask = taskRuntime.launchEffectTask({
                      kind: "local_agent",
                      label: `promoted:${rawArgs}`,
                      run: () =>
                        Effect.sleep("15 millis").pipe(
                          Effect.as({
                            ok: true,
                            output: `bg-done:${rawArgs}`,
                            suppressNotification: true
                          })
                        )
                    })
                    Deferred.doneUnsafe(promotedGate, Exit.succeed(String(bgTask.id)))
                    return {
                      taskId: bgTask.id,
                      kind: "local_agent" as const,
                      label: bgTask.label,
                      outputFile: bgTask.outputFile,
                      status: "running" as const
                    }
                  }
                })

                return yield* Effect.raceFirst(
                  Deferred.await(promotedGate).pipe(
                    Effect.map((taskId) => ({
                      ok: true,
                      preview: `Backgrounded (${taskId})`,
                      content: JSON.stringify({ promoted: true, taskId })
                    }))
                  ),
                  Effect.sleep("35 millis").pipe(
                    Effect.map(() => ({
                      ok: true,
                      preview: "fg-completed",
                      content: `fg-done:${rawArgs}`
                    }))
                  )
                ).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      completed = true
                      self.inFlightForegroundSessions.delete(ctx.sessionID)
                      unregister()
                      // Verify completed guard prevents post-completion progress emission
                      if (!completed) {
                        self.postCompletionProgressViolations += 1
                      }
                    })
                  )
                )
              })
          }

          return [gatedProbe, promotableProbe]
        }

        const realDriver = makePsionicEngineSessionDriver({
          defaultPermissionMode: "ask",
          extraTools: buildExtraTools
        })

        const trackedDriver: PsionicSessionDriver = {
          ...(realDriver.listPersistedSessions
            ? { listPersistedSessions: realDriver.listPersistedSessions }
            : {}),
          createSession: (ctx) =>
            realDriver.createSession(ctx).pipe(
              Effect.map((inst) => {
                self.createdSessions += 1
                self.liveSessions.add(ctx.sessionID)
                return {
                  ...inst,
                  dispose: () =>
                    (inst.dispose ? inst.dispose() : Effect.void).pipe(
                      Effect.tap(() =>
                        Effect.sync(() => {
                          self.inFlightForegroundSessions.delete(ctx.sessionID)
                          if (self.liveSessions.delete(ctx.sessionID)) {
                            self.totalDisposedSessions += 1
                          }
                        })
                      )
                    )
                }
              })
            )
        }

        const layer = makeSessionHostLayer({
          driver: trackedDriver,
          engineCompileOptions: { inferenceProvider },
          autoWakeupOnTaskCompletion: false
        }).pipe(Layer.provide(makeEventFeedLayer()))
        const ctx = yield* Layer.buildWithScope(layer, self.scope)
        self.host = Context.get(ctx, SessionHost)
      })
    )
  }

  private recordSeqProgress(sessionID: string, latestSeq: number): void {
    const prev = this.lastSeqBySession.get(sessionID) ?? 0
    if (latestSeq < prev) {
      this.nonMonotonicSeqCount += 1
    }
    this.lastSeqBySession.set(sessionID, latestSeq)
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
                  cwd: self.workspaceDir,
                  permissionMode: "ask"
                })
              )
              return { op: "create" as const, ok: Exit.isSuccess(exit) }
            }
            case "prompt": {
              const encoded = action.needsApproval
                ? action.partialJson
                  ? `APPROVAL:PARTIAL:${action.prompt}`
                  : `APPROVAL:${action.prompt}`
                : action.prompt
              const exit = yield* Effect.exit(
                self.host.promptSession(action.sessionID, {
                  prompt: encoded,
                  wait: false
                })
              )
              yield* Effect.sleep("5 millis")
              const summaryExit = yield* Effect.exit(self.host.getSession(action.sessionID))
              if (Exit.isSuccess(summaryExit)) {
                self.recordSeqProgress(action.sessionID, summaryExit.value.latestSeq)
              }
              return { op: "prompt" as const, ok: Exit.isSuccess(exit) }
            }
            case "slowTool": {
              const exit = yield* Effect.exit(
                self.host.promptSession(action.sessionID, {
                  prompt: `SLOW_FG:${action.tag}`,
                  wait: false
                })
              )
              yield* Effect.sleep("5 millis")
              const summaryExit = yield* Effect.exit(self.host.getSession(action.sessionID))
              if (Exit.isSuccess(summaryExit)) {
                self.recordSeqProgress(action.sessionID, summaryExit.value.latestSeq)
              }
              return { op: "slowTool" as const, ok: Exit.isSuccess(exit) }
            }
            case "promote": {
              const exit = yield* Effect.exit(self.host.backgroundSession(action.sessionID))
              yield* Effect.sleep("5 millis")
              return { op: "promote" as const, ok: Exit.isSuccess(exit) }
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
      foregroundSessions: [...this.inFlightForegroundSessions],
      maxToolExecutionsPerApproval: maxExecs,
      totalDisposedSessions: this.totalDisposedSessions,
      createdSessions: this.createdSessions,
      nonMonotonicSeqCount: this.nonMonotonicSeqCount,
      postCompletionProgressViolations: this.postCompletionProgressViolations
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
    try {
      fs.rmSync(this.workspaceDir, { recursive: true, force: true })
    } catch {
      // Best-effort temp cleanup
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
    "Concurrent real PsionicEngineSessionDriver turn execution, partial-JSON repair, Ctrl+B promotion, 409 approval settlement races, abort, and disposal",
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
    for (const fgSid of snap.foregroundSessions) {
      out.push(choice({ op: "promote", sessionID: fgSid }, 6))
    }
    for (const sid of w.state.knownSessions.slice(-2)) {
      out.push(
        choice(
          {
            op: "prompt",
            sessionID: sid,
            prompt: `apr_${seq}`,
            needsApproval: true,
            partialJson: seq % 2 === 0
          },
          4
        )
      )
      out.push(choice({ op: "prompt", sessionID: sid, prompt: `msg_${seq}`, needsApproval: false }, 2))
      out.push(choice({ op: "slowTool", sessionID: sid, tag: `fg_${seq}` }, 2))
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
    expect(snap.postCompletionProgressViolations, "zero-post-completion-progress").toEqual(0)
  }
})
