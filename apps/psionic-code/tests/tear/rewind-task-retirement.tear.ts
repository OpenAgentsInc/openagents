/**
 * Tear Effect 4 fiber-schedule model test (`EffectHostScheduler`, `--schedule pct|random`,
 * `failOnLeakedTimers: true` compatible, `0` `Request.arrayBuffer()` / `Response.json()`)
 * for `#15043`:
 *   1. Post-target background task (`TaskRuntime`) & subagent (`SubagentRegistry`) retirement
 *      and full drain (`turnNumber > targetTurn`) BEFORE `/rewind` restores workspace files.
 *   2. Multi-session shared-checkout restore safety (`DirtyCheckoutConflictError` when a
 *      concurrent sibling session sharing `realpathSync(cwd)` has overlapping file edits,
 *      with `conversation-only` and `force: true` overrides).
 *
 * Planted bug (`--plant-bug`): `restore-before-drain` restores snapshot files on disk without
 * draining post-target background tasks/subagents first, allowing an in-flight post-target
 * worker fiber to wake up and clobber the restored workspace file after `/rewind`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import { SubagentRegistry, type SubagentSessionLike } from "../../src/chat/subagent.ts"
import {
  DirtyCheckoutConflictError,
  TurnSnapshotStore,
  registerActiveCheckoutSession,
  type RewindMode
} from "../../src/chat/turnSnapshots.ts"
import { TaskRuntime } from "../../src/runtime/taskRuntime.ts"
import {
  FileStateCache,
  computeFileContentHash,
  normalizeFileStatePath
} from "@openagentsinc/agent/tools/fileStateCache.ts"

export type RewindModelAction =
  | {
      readonly op: "runTurnWithBgWriter"
      readonly seq: number
      readonly touchShared: boolean
    }
  | {
      readonly op: "siblingEditShared"
      readonly seq: number
    }
  | {
      readonly op: "rewindSession"
      readonly seq: number
      readonly steps: 1 | 2
      readonly mode: RewindMode
      readonly force: boolean
    }

export type RewindModelReply =
  | {
      readonly op: "runTurnWithBgWriter"
      readonly seq: number
      readonly turn: number
      readonly taskId: string
      readonly subagentId: string
    }
  | {
      readonly op: "siblingEditShared"
      readonly seq: number
      readonly siblingContent: string
    }
  | {
      readonly op: "rewindSession"
      readonly seq: number
      readonly outcome: "rewound" | "noop" | "conflict"
      readonly targetTurn?: number | undefined
      readonly postTargetRunningImmediatelyAfter: number
      readonly conflictingFiles: ReadonlyArray<string>
      readonly diskUnchangedOnConflict: boolean
      readonly codeRestoredCleanly: boolean
    }

export interface RewindModelSnapshot {
  readonly currentTurn: number
  readonly runningPostCurrentTasks: number
  readonly runningPostCurrentSubagents: number
  readonly writesAfterRetirement: number
  readonly activeFibers: number
  readonly duplicateNotifications: number
}

interface RewindModelState {
  nextSeq: number
  turnsCreated: number
}

const NOOP_SUBAGENT_SESSION: SubagentSessionLike = {
  streamTurn: () => {
    throw new Error("Unused in model harness")
  }
}

function writeTrackedFileWithSnapshot(params: {
  readonly store: TurnSnapshotStore
  readonly cache: FileStateCache
  readonly turn: number
  readonly filePath: string
  readonly content: string
}): void {
  const pending = params.store.preparePreEditSnapshot(params.turn, params.filePath)
  if (pending) {
    params.store.commitPreEditSnapshot(params.turn, pending)
  }
  fs.mkdirSync(path.dirname(params.filePath), { recursive: true })
  const buf = Buffer.from(params.content, "utf8")
  fs.writeFileSync(params.filePath, buf)
  const st = fs.statSync(params.filePath)
  params.cache.recordWrite({
    path: params.filePath,
    dev: st.dev,
    ino: st.ino,
    mtimeMs: st.mtimeMs,
    size: st.size,
    contentHash: computeFileContentHash(buf),
    byteLength: buf.byteLength,
    lastOp: "write"
  })
}

class RewindTaskRetirementHarness {
  readonly sched: EffectHostScheduler
  private readonly plantRestoreBeforeDrain: boolean
  private tmpDir!: string
  private workspaceDir!: string
  private alphaFile!: string
  private sharedFile!: string
  private rootScope!: Scope.Closeable
  private runtimeA!: TaskRuntime
  private snapshotsA!: TurnSnapshotStore
  private cacheA!: FileStateCache
  private subagentsA!: SubagentRegistry
  private unregisterA: (() => void) | undefined

  private snapshotsB!: TurnSnapshotStore
  private cacheB!: FileStateCache
  private unregisterB: (() => void) | undefined
  private siblingTurnCounter = 0

  private currentTurnA = 0
  private readonly retiredTaskIds = new Set<string>()
  private writesAfterRetirement = 0
  private sessionAMutex!: Semaphore.Semaphore
  private sessionBMutex!: Semaphore.Semaphore
  private readonly seenNotifications = new Set<string>()
  private duplicateNotifications = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantRestoreBeforeDrain = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 8,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: 1_710_000_000_000
      }
    })
  }

  async open(): Promise<void> {
    this.tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-rewind-retire-"))
    this.workspaceDir = path.join(this.tmpDir, "repo")
    fs.mkdirSync(this.workspaceDir, { recursive: true })
    this.alphaFile = path.join(this.workspaceDir, "alpha.txt")
    this.sharedFile = path.join(this.workspaceDir, "shared.txt")
    fs.writeFileSync(this.alphaFile, "alpha:base\n", "utf8")
    fs.writeFileSync(this.sharedFile, "shared:base\n", "utf8")

    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.rootScope = yield* Scope.make("sequential")
        self.sessionAMutex = yield* Semaphore.make(1)
        self.sessionBMutex = yield* Semaphore.make(1)
        self.runtimeA = yield* Effect.provideService(
          TaskRuntime.makeScoped({
            sessionId: "ses-rewind-A",
            defaultOwnerAgentId: "agent-A",
            tasksDir: path.join(self.tmpDir, "tasks-A"),
            processGroupGraceMs: 20,
            interactivePromptStallMs: 0
          }),
          Scope.Scope,
          self.rootScope
        )
        self.snapshotsA = new TurnSnapshotStore({
          sessionId: "ses-rewind-A",
          snapshotDir: path.join(self.tmpDir, "snapshots-A")
        })
        self.cacheA = new FileStateCache()
        self.subagentsA = new SubagentRegistry()

        self.snapshotsB = new TurnSnapshotStore({
          sessionId: "ses-rewind-B",
          snapshotDir: path.join(self.tmpDir, "snapshots-B")
        })
        self.cacheB = new FileStateCache()

        self.unregisterA = registerActiveCheckoutSession({
          sessionId: "ses-rewind-A",
          getCwd: () => self.workspaceDir,
          getTurnSnapshots: () => self.snapshotsA,
          getFileStateCache: () => self.cacheA,
          isActive: () => !self.runtimeA.isDisposed()
        })
        self.unregisterB = registerActiveCheckoutSession({
          sessionId: "ses-rewind-B",
          getCwd: () => self.workspaceDir,
          getTurnSnapshots: () => self.snapshotsB,
          getFileStateCache: () => self.cacheB,
          isActive: () => true
        })
      })
    )
  }

  act(action: RewindModelAction): Promise<RewindModelReply> {
    const self = this
    switch (action.op) {
      case "runTurnWithBgWriter":
        return self.sched.run(
          labelTask(
            `turn:run:${action.seq}`,
            self.sessionAMutex.withPermits(1)(
              Effect.gen(function* () {
                // Advance virtual clock slightly so snapshot timestamps are strictly ordered
                yield* Effect.sleep(Duration.millis(5))
                const turn = self.currentTurnA + 1
                self.runtimeA.setCurrentTurnNumber(turn)
                self.snapshotsA.beginTurn({
                  turn,
                  historyLengthBefore: self.currentTurnA * 2,
                  turnsBefore: self.currentTurnA,
                  transcriptHeadUuid: null,
                  promptPreview: `turn-${turn}`,
                  fileStateCacheBefore: self.cacheA.clone()
                })

                writeTrackedFileWithSnapshot({
                  store: self.snapshotsA,
                  cache: self.cacheA,
                  turn,
                  filePath: self.alphaFile,
                  content: `alpha:turn-${turn}\n`
                })

                if (action.touchShared) {
                  writeTrackedFileWithSnapshot({
                    store: self.snapshotsA,
                    cache: self.cacheA,
                    turn,
                    filePath: self.sharedFile,
                    content: `shared:A-turn-${turn}\n`
                  })
                }

                self.snapshotsA.finishTurn(turn)
                self.currentTurnA = turn

                const subRecord = self.subagentsA.createRecord({
                  id: `subagent-turn-${turn}-${action.seq}`,
                  subagentType: "general",
                  description: `worker turn ${turn}`,
                  prompt: `background write in turn ${turn}`,
                  model: "psionic-local",
                  startTime: Date.now(),
                  startedAtMs: Date.now(),
                  turnNumber: turn,
                  status: "running",
                  progressSummary: "Running",
                  session: NOOP_SUBAGENT_SESSION
                })

                const bgTask = self.runtimeA.launchEffectTask({
                  kind: "local_agent",
                  label: `bg-writer-turn-${turn}`,
                  ownerAgentId: "agent-A",
                  turnNumber: turn,
                  subagentId: subRecord.id,
                  onStop: () => {
                    self.subagentsA.stopOrDismiss(subRecord.id)
                  },
                  run: ({ taskId, appendOutput, signal }) =>
                    labelTask(
                      `bg-writer:turn-${turn}:${action.seq}`,
                      Effect.gen(function* () {
                        yield* Effect.yieldNow
                        yield* Effect.sleep(Duration.millis(8))
                        if (!signal.aborted && subRecord.status === "running") {
                          if (self.retiredTaskIds.has(taskId)) {
                            self.writesAfterRetirement += 1
                          }
                          fs.writeFileSync(
                            self.alphaFile,
                            `clobbered-by-bg-turn-${turn}\n`,
                            "utf8"
                          )
                          appendOutput(`wrote-turn-${turn}\n`)
                          subRecord.status = "completed"
                          subRecord.endTime = Date.now()
                        }
                        return { ok: true }
                      })
                    )
                })
                subRecord.taskId = bgTask.id

                return {
                  op: "runTurnWithBgWriter" as const,
                  seq: action.seq,
                  turn,
                  taskId: bgTask.id,
                  subagentId: subRecord.id
                }
              })
            )
          )
        )

      case "siblingEditShared":
        return self.sched.run(
          labelTask(
            `sibling:edit:${action.seq}`,
            self.sessionBMutex.withPermits(1)(
              Effect.gen(function* () {
                yield* Effect.sleep(Duration.millis(5))
                self.siblingTurnCounter += 1
                const bTurn = self.siblingTurnCounter
                self.snapshotsB.beginTurn({
                  turn: bTurn,
                  historyLengthBefore: (bTurn - 1) * 2,
                  turnsBefore: bTurn - 1,
                  transcriptHeadUuid: null,
                  promptPreview: `sibling-${bTurn}`,
                  fileStateCacheBefore: self.cacheB.clone()
                })
                const siblingContent = `shared:B-edit-${action.seq}\n`
                writeTrackedFileWithSnapshot({
                  store: self.snapshotsB,
                  cache: self.cacheB,
                  turn: bTurn,
                  filePath: self.sharedFile,
                  content: siblingContent
                })
                self.snapshotsB.finishTurn(bTurn)
                return {
                  op: "siblingEditShared" as const,
                  seq: action.seq,
                  siblingContent
                }
              })
            )
          )
        )

      case "rewindSession":
        return self.sched.run(
          labelTask(
            `rewind:${action.seq}`,
            self.sessionAMutex.withPermits(1)(
              Effect.gen(function* () {
                const selector = { kind: "steps" as const, steps: action.steps }
                const alphaBefore = fs.readFileSync(self.alphaFile, "utf8")
                const sharedBefore = fs.readFileSync(self.sharedFile, "utf8")

                if (self.plantRestoreBeforeDrain) {
                  // Harness-only planted bug: restore disk files BEFORE draining post-target tasks!
                  const targetPreview = self.snapshotsA.resolveRewindTarget(selector)
                  let bugRes
                  try {
                    bugRes = self.snapshotsA.rewind({
                      selector,
                      mode: action.mode,
                      force: action.force,
                      throwOnConflict: true,
                      fileStateCache: self.cacheA,
                      cwd: self.workspaceDir
                    })
                  } catch (err) {
                    if (err instanceof DirtyCheckoutConflictError) {
                      const alphaAfter = fs.readFileSync(self.alphaFile, "utf8")
                      const sharedAfter = fs.readFileSync(self.sharedFile, "utf8")
                      return {
                        op: "rewindSession" as const,
                        seq: action.seq,
                        outcome: "conflict" as const,
                        postTargetRunningImmediatelyAfter: 0,
                        conflictingFiles: err.conflictingFiles,
                        diskUnchangedOnConflict:
                          alphaAfter === alphaBefore && sharedAfter === sharedBefore,
                        codeRestoredCleanly: true
                      }
                    }
                    throw err
                  }
                  if (!bugRes.ok || bugRes.rewoundTurns === 0) {
                    return {
                      op: "rewindSession" as const,
                      seq: action.seq,
                      outcome: "noop" as const,
                      postTargetRunningImmediatelyAfter: 0,
                      conflictingFiles: [],
                      diskUnchangedOnConflict: true,
                      codeRestoredCleanly: true
                    }
                  }
                  const targetTurn =
                    bugRes.targetTurn ?? (targetPreview.ok ? targetPreview.targetTurn : 0)
                  for (const t of self.runtimeA.listTasks({ afterTurn: targetTurn })) {
                    self.retiredTaskIds.add(t.id)
                  }
                  if (action.mode !== "code-only") {
                    self.currentTurnA = targetTurn
                  }
                  const postRunning = self.runtimeA.listTasks({
                    status: "running",
                    afterTurn: targetTurn
                  }).length
                  const expectedAlphaSnap = targetPreview.ok
                    ? targetPreview.earliestFileSnapshots.get(
                        normalizeFileStatePath(self.alphaFile)
                      )
                    : undefined
                  const actualAlphaHash = computeFileContentHash(fs.readFileSync(self.alphaFile))
                  return {
                    op: "rewindSession" as const,
                    seq: action.seq,
                    outcome: "rewound" as const,
                    targetTurn,
                    postTargetRunningImmediatelyAfter: postRunning,
                    conflictingFiles: [],
                    diskUnchangedOnConflict: true,
                    codeRestoredCleanly:
                      action.mode === "conversation-only" ||
                      !expectedAlphaSnap?.contentHash ||
                      actualAlphaHash === expectedAlphaSnap.contentHash
                  }
                }

                const targetPreviewBefore = self.snapshotsA.resolveRewindTarget(selector)
                const expectedAlphaSnap = targetPreviewBefore.ok
                  ? targetPreviewBefore.earliestFileSnapshots.get(
                      normalizeFileStatePath(self.alphaFile)
                    )
                  : undefined

                const exit = yield* Effect.exit(
                  self.snapshotsA.rewindEffect({
                    selector,
                    mode: action.mode,
                    force: action.force,
                    fileStateCache: self.cacheA,
                    cwd: self.workspaceDir,
                    drainAfterTurn: (targetTurn) =>
                      Effect.gen(function* () {
                        for (const t of self.runtimeA.listTasks({ afterTurn: targetTurn })) {
                          self.retiredTaskIds.add(t.id)
                        }
                        yield* Effect.all(
                          [
                            self.runtimeA.retireTasksAfterTurnEffect(targetTurn),
                            self.subagentsA.retireAfterTurnEffect(targetTurn, {
                              dismiss: action.mode !== "code-only"
                            })
                          ],
                          { discard: true }
                        )
                      })
                  })
                )

                if (Exit.isFailure(exit)) {
                  const failureOpt = Exit.findErrorOption(exit)
                  if (
                    failureOpt._tag === "Some" &&
                    failureOpt.value instanceof DirtyCheckoutConflictError
                  ) {
                    const err = failureOpt.value
                    const alphaAfter = fs.readFileSync(self.alphaFile, "utf8")
                    const sharedAfter = fs.readFileSync(self.sharedFile, "utf8")
                    return {
                      op: "rewindSession" as const,
                      seq: action.seq,
                      outcome: "conflict" as const,
                      postTargetRunningImmediatelyAfter: 0,
                      conflictingFiles: err.conflictingFiles,
                      diskUnchangedOnConflict:
                        alphaAfter === alphaBefore && sharedAfter === sharedBefore,
                      codeRestoredCleanly: true
                    }
                  }
                  throw new Error(`Unexpected rewindEffect failure: ${String(exit)}`)
                }

                const res = exit.value
                if (!res.ok || res.rewoundTurns === 0) {
                  return {
                    op: "rewindSession" as const,
                    seq: action.seq,
                    outcome: "noop" as const,
                    postTargetRunningImmediatelyAfter: 0,
                    conflictingFiles: [],
                    diskUnchangedOnConflict: true,
                    codeRestoredCleanly: true
                  }
                }

                const targetTurn = res.targetTurn ?? 0
                if (action.mode !== "code-only") {
                  self.currentTurnA = targetTurn
                }

                const drainedNotes = self.runtimeA.drainPendingNotifications("agent-A")
                for (const n of drainedNotes) {
                  if (self.seenNotifications.has(n.taskId)) {
                    self.duplicateNotifications += 1
                  } else {
                    self.seenNotifications.add(n.taskId)
                  }
                }

                const postRunningTasks = self.runtimeA.listTasks({
                  status: "running",
                  afterTurn: targetTurn
                }).length
                const postRunningSubs = self.subagentsA
                  .listAll()
                  .filter((s) => s.status === "running" && (s.turnNumber ?? 0) > targetTurn).length
                const actualAlphaHash = computeFileContentHash(fs.readFileSync(self.alphaFile))

                return {
                  op: "rewindSession" as const,
                  seq: action.seq,
                  outcome: "rewound" as const,
                  targetTurn,
                  postTargetRunningImmediatelyAfter: postRunningTasks + postRunningSubs,
                  conflictingFiles: [],
                  diskUnchangedOnConflict: true,
                  codeRestoredCleanly:
                    action.mode === "conversation-only" ||
                    !expectedAlphaSnap?.contentHash ||
                    actualAlphaHash === expectedAlphaSnap.contentHash
                }
              })
            )
          )
        )
    }
  }

  observe(): RewindModelSnapshot {
    const runningPostCurrentTasks = this.runtimeA.listTasks({
      status: "running",
      afterTurn: this.currentTurnA
    }).length
    const runningPostCurrentSubagents = this.subagentsA
      .listAll()
      .filter((s) => s.status === "running" && (s.turnNumber ?? 0) > this.currentTurnA).length

    return {
      currentTurn: this.currentTurnA,
      runningPostCurrentTasks,
      runningPostCurrentSubagents,
      writesAfterRetirement: this.writesAfterRetirement,
      activeFibers: this.runtimeA.getActiveFiberCount(),
      duplicateNotifications: this.duplicateNotifications
    }
  }

  async close(): Promise<void> {
    this.unregisterA?.()
    this.unregisterB?.()
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        if (self.runtimeA) {
          yield* self.runtimeA.disposeEffect()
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

const rewindHost = host<
  RewindTaskRetirementHarness,
  RewindModelAction,
  RewindModelReply,
  RewindModelSnapshot
>({
  open: async (ctx) => {
    const h = new RewindTaskRetirementHarness(ctx.seed, ctx.bug === "restore-before-drain")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<RewindModelAction, RewindModelState, { engine: typeof rewindHost }>({
  id: "psionic-rewind-task-retirement",
  description:
    "Post-target TaskRuntime & subagent drain before /rewind file restore plus multi-session DirtyCheckoutConflictError safety",
  bug: "restore-before-drain",
  maxSteps: 10,
  concurrency: 2,
  hosts: { engine: rewindHost },

  state: () => ({
    nextSeq: 1,
    turnsCreated: 0
  }),

  choices(w): Choice<RewindModelAction>[] {
    const seq = w.state.nextSeq
    const modes: ReadonlyArray<RewindMode> = ["both", "code-only", "conversation-only"]
    const mode = modes[seq % modes.length]!
    const out: Choice<RewindModelAction>[] = [
      choice<RewindModelAction>(
        {
          op: "runTurnWithBgWriter",
          seq,
          touchShared: seq % 2 === 1
        },
        4
      ),
      choice<RewindModelAction>({ op: "siblingEditShared", seq }, 2)
    ]
    if (w.state.turnsCreated > 0) {
      out.push(
        choice<RewindModelAction>(
          {
            op: "rewindSession",
            seq,
            steps: seq % 3 === 0 ? 2 : 1,
            mode,
            force: seq % 4 === 0
          },
          4
        )
      )
    }
    return out
  },

  act(w, action) {
    w.state.nextSeq += 1
    if (action.op === "runTurnWithBgWriter") {
      w.state.turnsCreated += 1
    }
    w.hosts.engine.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as RewindModelReply
    if (sent.action.op === "rewindSession" && reply.op === "rewindSession") {
      if (reply.outcome === "rewound") {
        assert(
          reply.postTargetRunningImmediatelyAfter === 0,
          "post-target-tasks-drained-before-file-restore",
          "Rewind must drain all tasks & subagents with turnNumber > targetTurn before returning"
        )
        assert(
          reply.codeRestoredCleanly,
          "code-rewind-restores-exact-pre-turn-file",
          "Code/both rewind must restore exact pre-turn snapshot bytes"
        )
      } else if (reply.outcome === "conflict") {
        assert(
          sent.action.mode !== "conversation-only" && !sent.action.force,
          "conflict-only-on-unforced-code-restore",
          "DirtyCheckoutConflictError must only fire on unforced code/both rewind"
        )
        assert(
          reply.conflictingFiles.includes("shared.txt"),
          "conflict-identifies-shared-file",
          "DirtyCheckoutConflictError must report shared.txt in conflictingFiles"
        )
        assert(
          reply.diskUnchangedOnConflict,
          "conflict-preserves-sibling-file-bytes",
          "Refused rewind must never mutate disk files"
        )
      }
    }
  },

  check(w) {
    const snap = w.snapshots.engine
    expect(snap.runningPostCurrentTasks, "zero-running-post-target-tasks").toEqual(0)
    expect(snap.runningPostCurrentSubagents, "zero-running-post-target-subagents").toEqual(0)
    expect(snap.writesAfterRetirement, "zero-retired-task-disk-clobber").toEqual(0)
    expect(snap.duplicateNotifications, "zero-duplicate-task-notifications").toEqual(0)
    expect(snap.activeFibers, "zero-leaked-fibers-at-quiet").toEqual(0)
  }
})
