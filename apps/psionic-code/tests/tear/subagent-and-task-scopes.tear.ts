/**
 * Tear Effect 4 fiber-schedule model test (`EffectHostScheduler`, `--schedule random`, `concurrency: 2`)
 * for `FiberMap`-backed `TaskRuntime` (`TaskRuntime.makeScoped` + `PubSub` + `Scope` finalizers) and
 * scoped subagent/task child lifecycles.
 *
 * Exercises:
 * 1. Background `FiberMap` task launches (`local_agent`, `local_workflow`, `mcp_task`) across multi-yield steps.
 * 2. Foreground `Ctrl+B` promotion (`registerForegroundTask` -> `promoteForegroundTask`) detaching an in-flight
 *    foreground execution into `FiberMap` without aborting the parent turn.
 * 3. Explicit `stopTask(taskId)` (`FiberMap.remove`) racing with task completion & concurrent CAS
 *    `drainPendingNotifications` (`at-most-once` `<task-notification>` delivery).
 * 4. Interrupting/closing parent subagent `Scope`s at random fiber yield points, asserting `0` orphaned
 *    running tasks or leaked fibers.
 *
 * Planted bug (`--plant-bug`): `detach-child-fiber` forks a child task fiber outside `FiberMap`/parent `Scope`
 * (`Effect.forkDaemon`) during subagent scope execution so closing the parent `Scope` leaves an orphaned running
 * fiber behind, proving deterministic detection and `--replay <token> --twice` reproduction.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import { makeAgentId } from "../../src/contracts/ids.ts"
import { TaskRuntime } from "../../src/runtime/taskRuntime.ts"

export type TaskScopeAction =
  | {
      readonly op: "spawnBgTask"
      readonly seq: number
      readonly kind: "local_agent" | "local_workflow" | "mcp_task"
      readonly yields: number
    }
  | { readonly op: "promoteForeground"; readonly seq: number }
  | { readonly op: "stopLatestTask"; readonly seq: number }
  | { readonly op: "drainNotifications"; readonly seq: number }
  | { readonly op: "interruptSubagentScope"; readonly seq: number; readonly yieldsBeforeInterrupt: number }

export type TaskScopeReply =
  | { readonly op: "spawnBgTask"; readonly seq: number; readonly taskId: string }
  | { readonly op: "promoteForeground"; readonly seq: number; readonly promoted: boolean; readonly taskId: string }
  | { readonly op: "stopLatestTask"; readonly seq: number; readonly stoppedAny: boolean }
  | { readonly op: "drainNotifications"; readonly seq: number; readonly count: number }
  | {
      readonly op: "interruptSubagentScope"
      readonly seq: number
      readonly childDisposed: boolean
      readonly childActiveFibers: number
    }

export interface TaskScopeSnapshot {
  readonly rootActiveFibers: number
  readonly rootRunningTasks: number
  readonly duplicateNotifications: number
  readonly closedSubagentActiveFibers: number
  readonly closedSubagentRunningTasks: number
  readonly liveOrphanEffects: number
}

interface TaskScopeModelState {
  nextSeq: number
}

class TaskScopesHarness {
  readonly sched: EffectHostScheduler
  private readonly plantDetachChildFiber: boolean
  private tmpDir!: string
  private rootScope!: Scope.Closeable
  private rootRuntime!: TaskRuntime
  private readonly launchedTaskIds: Array<string> = []
  private readonly seenNotificationTaskIds = new Set<string>()
  private duplicateNotifications = 0
  private readonly closedChildRuntimes: Array<TaskRuntime> = []
  private liveSubagentChildEffects = 0
  private readonly cleanupFibers: Array<Fiber.Fiber<void, never>> = []

  constructor(seed: bigint, plantBug: boolean) {
    this.plantDetachChildFiber = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 8,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_700_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-task-scopes-"))
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.rootScope = yield* Scope.make("sequential")
        self.rootRuntime = yield* Effect.provideService(
          TaskRuntime.makeScoped({
            sessionId: "ses-task-scopes",
            defaultOwnerAgentId: "agent-main",
            tasksDir: path.join(self.tmpDir, "root-tasks"),
            processGroupGraceMs: 25
          }),
          Scope.Scope,
          self.rootScope
        )
      })
    )
  }

  act(action: TaskScopeAction): Promise<TaskScopeReply> {
    const self = this
    switch (action.op) {
      case "spawnBgTask":
        return self.sched.run(
          labelTask(
            `task:spawn:${action.seq}`,
            Effect.gen(function* () {
              const launched = self.rootRuntime.launchEffectTask({
                kind: action.kind,
                label: `${action.kind}-${action.seq}`,
                ownerAgentId: "agent-main",
                run: ({ appendOutput }) =>
                  labelTask(
                    `bg:${action.kind}:${action.seq}`,
                    Effect.gen(function* () {
                      for (let i = 0; i < action.yields; i += 1) {
                        yield* Effect.yieldNow
                        yield* Effect.sleep(Duration.millis(2))
                        appendOutput(`step-${i}\n`)
                      }
                      return { ok: true, output: `done-${action.seq}` }
                    })
                  )
              })
              self.launchedTaskIds.push(launched.id)
              yield* Effect.yieldNow
              return {
                op: "spawnBgTask" as const,
                seq: action.seq,
                taskId: launched.id
              }
            })
          )
        )

      case "promoteForeground":
        return self.sched.run(
          labelTask(
            `task:promote:${action.seq}`,
            Effect.gen(function* () {
              let promotedId = ""
              const unregister = self.rootRuntime.registerForegroundTask({
                id: `fg-${action.seq}`,
                kind: "local_agent",
                label: `fg-subagent-${action.seq}`,
                ownerAgentId: makeAgentId("agent-main"),
                promote: () => {
                  const bg = self.rootRuntime.launchEffectTask({
                    kind: "local_agent",
                    label: `promoted-subagent-${action.seq}`,
                    ownerAgentId: "agent-main",
                    run: ({ appendOutput }) =>
                      labelTask(
                        `promoted:agent:${action.seq}`,
                        Effect.gen(function* () {
                          yield* Effect.yieldNow
                          yield* Effect.sleep(Duration.millis(3))
                          appendOutput(`promoted-${action.seq}-complete\n`)
                          return { ok: true }
                        })
                      )
                  })
                  promotedId = bg.id
                  self.launchedTaskIds.push(bg.id)
                  return {
                    taskId: bg.id,
                    kind: "local_agent",
                    label: bg.label,
                    outputFile: bg.outputFile,
                    status: "running"
                  }
                }
              })
              yield* Effect.yieldNow
              const promoted = yield* Effect.promise(() => self.rootRuntime.promoteForegroundTask())
              unregister()
              return {
                op: "promoteForeground" as const,
                seq: action.seq,
                promoted: promoted !== undefined,
                taskId: promoted?.taskId ?? promotedId
              }
            })
          )
        )

      case "stopLatestTask":
        return self.sched.run(
          labelTask(
            `task:stop:${action.seq}`,
            Effect.gen(function* () {
              const running = self.rootRuntime.listTasks({ status: "running" })
              const target =
                running[0]?.id ?? self.launchedTaskIds[self.launchedTaskIds.length - 1]
              if (!target) {
                return { op: "stopLatestTask" as const, seq: action.seq, stoppedAny: false }
              }
              const res = yield* self.rootRuntime.stopTask(target)
              return {
                op: "stopLatestTask" as const,
                seq: action.seq,
                stoppedAny: res.ok
              }
            })
          )
        )

      case "drainNotifications":
        return self.sched.run(
          labelTask(
            `task:drain:${action.seq}`,
            Effect.gen(function* () {
              yield* Effect.yieldNow
              const batch = self.rootRuntime.drainPendingNotifications("agent-main")
              for (const note of batch) {
                if (self.seenNotificationTaskIds.has(note.taskId)) {
                  self.duplicateNotifications += 1
                } else {
                  self.seenNotificationTaskIds.add(note.taskId)
                }
              }
              return {
                op: "drainNotifications" as const,
                seq: action.seq,
                count: batch.length
              }
            })
          )
        )

      case "interruptSubagentScope":
        return self.sched.run(
          labelTask(
            `subagent:scope:${action.seq}`,
            Effect.gen(function* () {
              const parentSubagentScope = yield* Scope.make("sequential")
              const childRuntime = yield* Effect.provideService(
                TaskRuntime.makeScoped({
                  sessionId: `subagent-ses-${action.seq}`,
                  defaultOwnerAgentId: `subagent-${action.seq}`,
                  tasksDir: path.join(self.tmpDir, `sub-${action.seq}`),
                  processGroupGraceMs: 20
                }),
                Scope.Scope,
                parentSubagentScope
              )

              // Launch two scoped child tasks inside the subagent's FiberMap
              for (let idx = 0; idx < 2; idx += 1) {
                childRuntime.launchEffectTask({
                  kind: idx === 0 ? "local_agent" : "local_workflow",
                  label: `sub-${action.seq}-worker-${idx}`,
                  run: ({ appendOutput }) =>
                    labelTask(
                      `subworker:${action.seq}:${idx}`,
                      Effect.acquireUseRelease(
                        Effect.sync(() => {
                          self.liveSubagentChildEffects += 1
                        }),
                        () =>
                          Effect.gen(function* () {
                            for (let step = 0; step < 6; step += 1) {
                              yield* Effect.yieldNow
                              yield* Effect.sleep(Duration.millis(4))
                              appendOutput(`tick-${step}\n`)
                            }
                            return { ok: true }
                          }),
                        () =>
                          Effect.sync(() => {
                            self.liveSubagentChildEffects -= 1
                          })
                      )
                    )
                })
              }

              // Planted bug (test harness only): fork an untracked child fiber into `rootScope`
              // instead of `FiberMap` / `parentSubagentScope` so closing `parentSubagentScope`
              // leaves an orphaned running fiber behind!
              if (self.plantDetachChildFiber) {
                const leaked = yield* Effect.forkIn(
                  Effect.acquireUseRelease(
                    Effect.sync(() => {
                      self.liveSubagentChildEffects += 1
                    }),
                    () => Effect.never,
                    () =>
                      Effect.sync(() => {
                        self.liveSubagentChildEffects -= 1
                      })
                  ),
                  self.rootScope
                )
                self.cleanupFibers.push(leaked)
              }

              for (let y = 0; y < action.yieldsBeforeInterrupt; y += 1) {
                yield* Effect.yieldNow
              }
              yield* Effect.sleep(Duration.millis(2))

              // Interrupt / close the parent subagent Scope at a scheduled fiber yield boundary!
              yield* Scope.close(parentSubagentScope, Exit.void)
              self.closedChildRuntimes.push(childRuntime)

              return {
                op: "interruptSubagentScope" as const,
                seq: action.seq,
                childDisposed: childRuntime.isDisposed(),
                childActiveFibers: childRuntime.getActiveFiberCount()
              }
            })
          )
        )
    }
  }

  observe(): TaskScopeSnapshot {
    let closedActiveFibers = 0
    let closedRunningTasks = 0
    for (const child of this.closedChildRuntimes) {
      closedActiveFibers += child.getActiveFiberCount()
      closedRunningTasks += child.listTasks({ status: "running" }).length
    }
    return {
      rootActiveFibers: this.rootRuntime.getActiveFiberCount(),
      rootRunningTasks: this.rootRuntime.listTasks({ status: "running" }).length,
      duplicateNotifications: this.duplicateNotifications,
      closedSubagentActiveFibers: closedActiveFibers,
      closedSubagentRunningTasks: closedRunningTasks,
      liveOrphanEffects: this.liveSubagentChildEffects
    }
  }

  async close(): Promise<void> {
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        if (self.cleanupFibers.length > 0) {
          yield* Fiber.interruptAll(self.cleanupFibers)
        }
        if (self.rootRuntime) {
          yield* self.rootRuntime.disposeEffect()
        }
        if (self.rootScope) {
          yield* Scope.close(self.rootScope, Exit.void).pipe(Effect.ignore)
        }
      })
    )
    if (this.tmpDir) {
      fs.rmSync(this.tmpDir, { recursive: true, force: true })
    }
  }
}

const taskScopesHost = host<
  TaskScopesHarness,
  TaskScopeAction,
  TaskScopeReply,
  TaskScopeSnapshot
>({
  open: async (ctx) => {
    const h = new TaskScopesHarness(ctx.seed, ctx.bug === "detach-child-fiber")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<TaskScopeAction, TaskScopeModelState, { tasks: typeof taskScopesHost }>({
  id: "psionic-subagent-and-task-scopes",
  description:
    "FiberMap TaskRuntime & subagent Scope interruption across Ctrl+B promotion, stopTask, CAS notifications, and random yield-point cancellation",
  bug: "detach-child-fiber",
  maxSteps: 10,
  concurrency: 2,
  hosts: { tasks: taskScopesHost },

  state: () => ({
    nextSeq: 1
  }),

  choices(w): Choice<TaskScopeAction>[] {
    const seq = w.state.nextSeq
    const kinds = ["local_agent", "local_workflow", "mcp_task"] as const
    const kind = kinds[seq % kinds.length]!
    return [
      choice<TaskScopeAction>({ op: "spawnBgTask", seq, kind, yields: (seq % 3) + 1 }, 3),
      choice<TaskScopeAction>({ op: "promoteForeground", seq }, 2),
      choice<TaskScopeAction>({ op: "stopLatestTask", seq }, 2),
      choice<TaskScopeAction>({ op: "drainNotifications", seq }, 2),
      choice<TaskScopeAction>(
        { op: "interruptSubagentScope", seq, yieldsBeforeInterrupt: (seq % 3) + 1 },
        3
      )
    ]
  },

  act(w, action) {
    w.state.nextSeq += 1
    w.hosts.tasks.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as TaskScopeReply
    if (sent.action.op === "spawnBgTask") {
      assert(
        reply.op === "spawnBgTask" && reply.taskId.startsWith("task_"),
        "bg-task-spawned",
        "spawnBgTask must allocate a valid taskId"
      )
    } else if (sent.action.op === "interruptSubagentScope") {
      assert(
        reply.op === "interruptSubagentScope" &&
          reply.childDisposed &&
          reply.childActiveFibers === 0,
        "subagent-scope-closed-cleanly",
        "closing parent subagent Scope must dispose child TaskRuntime and interrupt all FiberMap fibers"
      )
    }
  },

  check(w) {
    const snap = w.snapshots.tasks
    // At step settle (after virtual clock advances past background 2-3ms sleeps), all root tasks
    // have either completed or been stopped, and every closed subagent scope has 0 orphan fibers.
    expect(snap.duplicateNotifications, "at-most-once-cas-notifications").toEqual(0)
    expect(snap.closedSubagentActiveFibers, "zero-closed-subagent-fibers").toEqual(0)
    expect(snap.closedSubagentRunningTasks, "zero-closed-subagent-running-tasks").toEqual(0)
    expect(snap.liveOrphanEffects, "zero-orphaned-subagent-fibers").toEqual(0)
    expect(snap.rootActiveFibers, "zero-leaked-root-fibers-at-quiet").toEqual(0)
    expect(snap.rootRunningTasks, "zero-stuck-root-tasks-at-quiet").toEqual(0)
  }
})
