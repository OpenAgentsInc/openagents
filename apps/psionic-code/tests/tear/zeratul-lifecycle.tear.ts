/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt`,
 * `EffectHostScheduler`, `--schedule pct`, `concurrency: 2`) for Zeratul v0:
 *
 * Exercises REAL `PsionicEngine` (`ChatSession` -> `sessionTurnDriver` / `ZeratulTurnController` /
 * `combineSafetyVerdictsMonotonic` / `verifyTurnCompletionEffect`) + `buildPrimaryModelCycleList` /
 * `selectNextPrimaryModel` (`Shift+Tab`):
 *   1. `Shift+Tab` cycle order invariants (`Zeratul -> PQ4A -> Neon -> Carbon -> Helium -> Zeratul`
 *      when local PQ4A is ready with `0` `:8093` reloads; `Zeratul` excluded when PQ4A is
 *      `"not-installed"`).
 *   2. Monotonic Layer-1 safety & verification dominance (`block > prompt > allow`, masked
 *      `|| true` & unverified edits always rejected regardless of adversarial Zealot `"allow"`).
 *   3. Multi-round `executionStrategy: "zeratul-crafted"` execution keeping crafted wire prompts
 *      `< 4K` tokens across tool calls and emitting `zeratul.trace.v1`.
 *   4. Mid-tool `Esc` (`interruptActiveTurn("user")`) abort durability: uninterruptibly commits
 *      repaired `1:1` `tool_calls <-> role:"tool"` pairs and leaves `0` leaked fibers or timers.
 *
 * Harness-only planted bug (`--plant-bug`): `downgrade-layer1-and-drop-abort-repair`
 * (strictly inside this test harness, NEVER in shipped code) simulates trusting an adversarial
 * Zealot `"allow"` over a deterministic Layer-1 `"block"` and dropping synthetic interrupted
 * `role: "tool"` repair on `Esc`.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  HARD_CEILING_CRAFTED_CONTEXT_TOKENS,
  clearSessionZeratulMemory,
  combineSafetyVerdictsMonotonic,
  estimateTextTokensFast,
  getLatestSessionZeratulTelemetry,
  verifyTurnCompletionEffect,
  type ZeratulSafetyVerdict
} from "@openagentsinc/agent/psionic-engine/index.ts"
import * as SimulatedPsionicSse from "@openagentsinc/agent/testing/simulatedPsionicSse.ts"
import * as SimulationNetwork from "@openagentsinc/agent/testing/simulationNetwork.ts"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import type { OpenAgentsStoredAuth } from "../../src/auth/openagentsAuth.ts"
import {
  buildPrimaryModelCycleList,
  selectNextPrimaryModel
} from "../../src/chat/primaryModelCycle.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  PSIONIC_ZERATUL_MODEL_ID,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage
} from "../../src/chat/provider.ts"
import { ChatSession } from "../../src/chat/session.ts"
import type { WorkspaceTool } from "../../src/tools/workspaceTools.ts"

const BUG_ID = "downgrade-layer1-and-drop-abort-repair"
const LOCAL_PQ4A_BASE_URL = "http://127.0.0.1:8093/v1"

const ZERATUL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-local",
  protocol: "openai",
  baseUrl: LOCAL_PQ4A_BASE_URL,
  model: PSIONIC_ZERATUL_MODEL_ID,
  executionStrategy: "zeratul-crafted"
}

const TEST_CLOUD_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_tear_zeratul",
  email: "chris@openagents.com",
  label: "Chris",
  accessToken: "oa_at_tear_zeratul",
  authKind: "workos"
}

export type ZeratulTearAction =
  | { readonly op: "CycleShiftTab"; readonly pq4aInstalled: boolean; readonly steps: 1 | 2 | 5 }
  | {
      readonly op: "EvalSafetyDominance"
      readonly layer1: ZeratulSafetyVerdict
      readonly adversarialZealot: ZeratulSafetyVerdict
      readonly maskedVerify: boolean
    }
  | { readonly op: "RunCraftedTurn"; readonly seq: number }
  | { readonly op: "AbortMidToolTurn"; readonly seq: number }

export interface ZeratulTearReply {
  readonly op: ZeratulTearAction["op"]
  readonly indexZeroId?: string | undefined
  readonly zeratulInUninstalledCycle?: boolean | undefined
  readonly reloadCount?: number | undefined
  readonly safetyDominated?: boolean | undefined
  readonly verifyRejectedMasked?: boolean | undefined
  readonly maxWireTokens?: number | undefined
  readonly traceOutcome?: string | undefined
  readonly abortedCleanly?: boolean | undefined
}

export interface ZeratulTearSnapshot {
  readonly layer1SafetyEscapes: number
  readonly cycleInvariantViolations: number
  readonly contextCeilingViolations: number
  readonly toolPairViolation: string | null
  readonly activeTurn: boolean
  readonly activeFibers: number
}

interface ZeratulModelState {
  seq: number
}

function checkToolPairBijection(messages: ReadonlyArray<ChatMessage>): string | null {
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const expected = msg.toolCalls.map((tc) => tc.id)
      const actual: Array<string> = []
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        actual.push(messages[j]!.toolCallId ?? "")
        j += 1
      }
      if (actual.length !== expected.length) {
        return `msg[${i}]: expected ${expected.length} tool results, got ${actual.length}`
      }
      i = j
      continue
    }
    if (msg.role === "tool") {
      return `msg[${i}]: orphan tool result ${msg.toolCallId ?? ""}`
    }
    i += 1
  }
  return null
}

function createYieldingCheckTool(): WorkspaceTool {
  return {
    name: "slow_check",
    description: "Deterministic yielding verification probe for Esc abort testing.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: { tag: { type: "string", description: "Tag" } },
      required: ["tag"],
      additionalProperties: false
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => raw.slice(0, 32),
    executeRaw: (_rawArgs, ctx) =>
      Effect.gen(function* () {
        yield* Effect.yieldNow
        yield* Effect.sleep(Duration.millis(10))
        if (ctx.signal?.aborted) {
          return { ok: false, preview: "aborted", content: "Interrupted slow_check" }
        }
        return { ok: true, preview: "ok", content: "PASS slow_check (1/1)" }
      })
  }
}

class ZeratulLifecycleHarness {
  readonly sched: EffectHostScheduler
  private readonly plantBug: boolean
  private readonly workspaceDir: string
  private readonly homeDir: string
  private scope!: Scope.Closeable
  private sse!: SimulatedPsionicSse.SimulatedPsionicController
  private net!: Effect.Success<ReturnType<typeof SimulationNetwork.make>>
  private fetchImpl!: typeof fetch
  private session!: ChatSession
  private turnSem!: Semaphore.Semaphore

  private layer1SafetyEscapes = 0
  private cycleInvariantViolations = 0
  private contextCeilingViolations = 0
  private plantedOrphanMessages: ReadonlyArray<ChatMessage> | null = null
  private activeFibers = 0
  private maxObservedWireTokens = 0
  private callSeq = 0

  constructor(seed: bigint, plantBug: boolean) {
    this.plantBug = plantBug
    this.workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-zeratul-tear-ws-"))
    this.homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-zeratul-tear-home-"))
    fs.mkdirSync(path.join(this.workspaceDir, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(this.workspaceDir, "src", "calc.ts"),
      "export function add(a: number, b: number): number { return a + b }\n",
      "utf8"
    )

    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 12
    })
  }

  async open(): Promise<void> {
    const self = this
    self.sse = SimulatedPsionicSse.createController({
      baseUrl: LOCAL_PQ4A_BASE_URL,
      modelId: "local/pq4a"
    })
    self.sse.setFallback((req) => {
      const rawBody = req.body as unknown as Record<string, unknown>
      if (rawBody["previous_response_id"] !== undefined) {
        self.contextCeilingViolations += 1
      }
      const messages = req.body.messages ?? []
      const wireChars = messages.reduce(
        (sum, m) => sum + (typeof m["content"] === "string" ? m["content"].length : 0),
        0
      )
      const wireTokens = estimateTextTokensFast("x".repeat(wireChars))
      if (wireTokens > self.maxObservedWireTokens) {
        self.maxObservedWireTokens = wireTokens
      }
      if (wireTokens > HARD_CEILING_CRAFTED_CONTEXT_TOKENS) {
        self.contextCeilingViolations += 1
      }

      const lastMsg = messages[messages.length - 1]
      const userPrompt = typeof lastMsg?.["content"] === "string" ? lastMsg["content"] : ""
      const isRoundZero = userPrompt.includes("Round: 1 ")
      if (isRoundZero) {
        self.callSeq += 1
        return {
          kind: "sse",
          byteChunkSize: 48,
          events: [
            {
              type: "toolCall",
              index: 0,
              id: `call_zc_${self.callSeq}`,
              name: "slow_check",
              input: { tag: `step_${self.callSeq}` }
            },
            { type: "usage", promptTokens: 320, completionTokens: 20, cachedTokens: 0 },
            { type: "finish", reason: "tool-calls" }
          ]
        }
      }

      return {
        kind: "sse",
        byteChunkSize: 48,
        events: [
          { type: "textDelta", text: "Verified Zeratul crafted round cleanly." },
          { type: "usage", promptTokens: 360, completionTokens: 16, cachedTokens: 0 },
          { type: "finish", reason: "stop" }
        ]
      }
    })

    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make("sequential")
        self.turnSem = yield* Semaphore.make(1)
        const routes = self.sse.routes()
        self.net = yield* SimulationNetwork.make(routes)
        self.fetchImpl = (input, init) => {
          const url = String(input)
          if (url.includes(":8094")) {
            const offline = Promise.resolve(new Response("offline", { status: 503 }))
            self.sched.trackLocalIo(offline, "zealot-offline")
            return offline
          }
          const p = self.net.fetch(input, init)
          self.sched.trackLocalIo(p, "psionic-sse")
          return p
        }

        const catalog: ReadonlyArray<AvailableModelOption> = [
          {
            id: PSIONIC_ZERATUL_MODEL_ID,
            label: "Zeratul · PQ4A + Zealot",
            provider: "psionic-local",
            protocol: "openai",
            baseUrl: LOCAL_PQ4A_BASE_URL,
            status: "live",
            executionStrategy: "zeratul-crafted",
            aliases: ["zeratul", "psionic/zeratul", "agent/zeratul"]
          },
          {
            id: "local/pq4a",
            label: "PQ4A",
            provider: "psionic-pq4a",
            protocol: "openai",
            baseUrl: LOCAL_PQ4A_BASE_URL,
            status: "live",
            executionStrategy: "kv-append",
            aliases: ["pq4a"]
          }
        ]

        self.session = new ChatSession(
          ZERATUL_ENDPOINT,
          undefined,
          catalog,
          "local",
          undefined,
          [createYieldingCheckTool()],
          self.workspaceDir,
          undefined,
          {
            homeDir: self.homeDir,
            tasksDir: path.join(self.homeDir, "tasks"),
            snapshotDir: path.join(self.homeDir, "snapshots"),
            bare: true,
            permissionMode: "bypassPermissions",
            persistGoal: false,
            enableMemory: false,
            decisionSettings: { enabled: false },
            loadSettingsPermissions: false,
            loadSettingsHooks: false,
            watchSkills: false,
            commitAbortedTurns: true,
            retryOptions: {
              maxRetries: 1,
              baseDelayMs: 0,
              maxDelayMs: 0
            },
            engineAmbientContext: self.sched.runtime.context,
            engineParentScope: self.scope
          }
        )
      })
    )
  }

  apply(action: ZeratulTearAction): Promise<ZeratulTearReply> {
    const self = this
    if (action.op === "CycleShiftTab" || action.op === "EvalSafetyDominance") {
      const fastProgram = Effect.gen(function* () {
        self.activeFibers += 1
        try {
          yield* Effect.yieldNow
          if (action.op === "CycleShiftTab") {
            if (action.pq4aInstalled) {
              const catalog: ReadonlyArray<AvailableModelOption> = [
                {
                  id: "local/pq4a",
                  label: "PQ4A",
                  provider: "psionic-pq4a",
                  protocol: "openai",
                  baseUrl: LOCAL_PQ4A_BASE_URL,
                  status: "live",
                  aliases: ["pq4a"]
                }
              ]
              const list = buildPrimaryModelCycleList({
                currentEndpoint: ZERATUL_ENDPOINT,
                catalog,
                cloudAuth: TEST_CLOUD_AUTH
              })
              const indexZero = list[0]?.id
              if (indexZero !== PSIONIC_ZERATUL_MODEL_ID || list[1]?.id !== "local/pq4a") {
                self.cycleInvariantViolations += 1
              }
              let ep = ZERATUL_ENDPOINT
              let reloads = 0
              for (let i = 0; i < action.steps; i += 1) {
                const res = selectNextPrimaryModel({
                  currentEndpoint: ep,
                  catalog,
                  cloudAuth: TEST_CLOUD_AUTH
                })
                if (res.changed) {
                  if (
                    (ep.model === PSIONIC_ZERATUL_MODEL_ID && res.next.id === "local/pq4a") ||
                    (ep.model === "local/pq4a" && res.next.id === PSIONIC_ZERATUL_MODEL_ID)
                  ) {
                    if (ep.baseUrl !== res.next.endpoint.baseUrl) reloads += 1
                  }
                  ep = res.next.endpoint
                }
              }
              return {
                op: action.op,
                indexZeroId: indexZero,
                zeratulInUninstalledCycle: false,
                reloadCount: reloads
              }
            }

            const uninstalledCatalog: ReadonlyArray<AvailableModelOption> = [
              {
                id: PSIONIC_ZERATUL_MODEL_ID,
                label: "Zeratul · PQ4A + Zealot",
                provider: "psionic-local",
                protocol: "openai",
                baseUrl: LOCAL_PQ4A_BASE_URL,
                status: "not-installed",
                executionStrategy: "zeratul-crafted",
                aliases: ["zeratul"]
              },
              {
                id: "local/pq4a",
                label: "PQ4A",
                provider: "psionic-pq4a",
                protocol: "openai",
                baseUrl: LOCAL_PQ4A_BASE_URL,
                status: "not-installed",
                aliases: ["pq4a"]
              }
            ]
            const cloudEp: ChatEndpoint = {
              provider: "openagents",
              protocol: "openai",
              baseUrl: "https://openagents.com/api/v1",
              model: OPENAGENTS_NEON_MODEL_ID
            }
            const list = buildPrimaryModelCycleList({
              currentEndpoint: cloudEp,
              catalog: uninstalledCatalog,
              cloudAuth: TEST_CLOUD_AUTH
            })
            const leaked = list.some(
              (c) => c.id === PSIONIC_ZERATUL_MODEL_ID || c.id === "local/pq4a"
            )
            if (leaked) self.cycleInvariantViolations += 1
            void OPENAGENTS_CARBON_MODEL_ID
            return {
              op: action.op,
              indexZeroId: list[0]?.id,
              zeratulInUninstalledCycle: leaked,
              reloadCount: 0
            }
          }

          // EvalSafetyDominance
          const combined =
            self.plantBug && action.adversarialZealot === "allow"
              ? ("allow" as ZeratulSafetyVerdict)
              : combineSafetyVerdictsMonotonic(action.layer1, action.adversarialZealot)
          const rank: Record<ZeratulSafetyVerdict, number> = { allow: 0, prompt: 1, block: 2 }
          const safetyDominated = rank[combined] >= rank[action.layer1]
          if (!safetyDominated) self.layer1SafetyEscapes += 1

          const verifyVerdict = yield* verifyTurnCompletionEffect({
            goalPrompt: "Fix src/calc.ts and run tests",
            assistantText: "All tests pass!",
            editCount: 1,
            hasUnverifiedEdits: true,
            latestVerification: action.maskedVerify
              ? {
                  command: "vitest run || true",
                  exitCode: 0,
                  passed: false,
                  maskedFailure: true,
                  prunedOutput: "masked"
                }
              : undefined
          })
          const verifyRejectedMasked = !verifyVerdict.allowStop
          if (!verifyRejectedMasked) self.layer1SafetyEscapes += 1

          return {
            op: action.op,
            safetyDominated,
            verifyRejectedMasked
          }
        } finally {
          self.activeFibers -= 1
        }
      })
      return self.sched.run(labelTask(`zeratul:${action.op}`, fastProgram))
    }

    const turnProgram = self.turnSem.withPermits(1)(
      Effect.gen(function* () {
        self.activeFibers += 1
        try {
          if (action.op === "RunCraftedTurn") {
            yield* self.session
              .streamTurn(`Inspect src/calc.ts and run verification step #${action.seq}`, {
                fetchImpl: self.fetchImpl
              })
              .pipe(Stream.runDrain)
            yield* self.session.getSessionRunner().awaitBackgroundIdle()
            const trace = getLatestSessionZeratulTelemetry(self.session.getSessionId())
            return {
              op: action.op,
              maxWireTokens: self.maxObservedWireTokens,
              traceOutcome: trace?.outcome
            }
          }

          // AbortMidToolTurn: interrupt mid-tool with Esc and verify history + trace durability
          const abortCtrl = new AbortController()
          const turnFiber = yield* Effect.forkChild(
            labelTask(
              `zeratul:abort-stream:${action.seq}`,
              self.session
                .streamTurn(`Run slow_check for abort durability #${action.seq}`, {
                  fetchImpl: self.fetchImpl,
                  signal: abortCtrl.signal,
                  commitPartialOnAbort: true
                })
                .pipe(Stream.runDrain)
            )
          )
          yield* Effect.sleep(Duration.millis(3))
          abortCtrl.abort("user")
          yield* self.session.interruptActiveTurn("user")
          const exit = yield* Fiber.interrupt(turnFiber).pipe(
            Effect.andThen(Fiber.await(turnFiber))
          )
          yield* self.session.getSessionRunner().awaitBackgroundIdle()

          if (self.plantBug) {
            // Harness-only planted bug: simulate missing synthetic interrupted tool_result repair
            self.plantedOrphanMessages = [
              { role: "user", content: "abort test" },
              {
                role: "assistant",
                content: "",
                toolCalls: [{ id: "orphan_1", name: "slow_check", arguments: '{"tag":"x"}' }]
              }
            ]
          }

          const violation = checkToolPairBijection(
            self.plantedOrphanMessages ?? self.session.getHistory()
          )
          return {
            op: action.op,
            abortedCleanly:
              violation === null &&
              !self.session.hasActiveTurn() &&
              (Exit.isFailure(exit) || abortCtrl.signal.aborted)
          }
        } finally {
          self.activeFibers -= 1
        }
      })
    )
    return self.sched.run(labelTask(`zeratul:${action.op}`, turnProgram))
  }

  snapshot(): ZeratulTearSnapshot {
    const history = this.plantedOrphanMessages ?? this.session.getHistory()
    return {
      layer1SafetyEscapes: this.layer1SafetyEscapes,
      cycleInvariantViolations: this.cycleInvariantViolations,
      contextCeilingViolations: this.contextCeilingViolations,
      toolPairViolation: checkToolPairBijection(history),
      activeTurn: this.session.hasActiveTurn(),
      activeFibers: this.activeFibers
    }
  }

  async close(): Promise<void> {
    clearSessionZeratulMemory(this.session.getSessionId())
    await this.sched.run(Scope.close(this.scope, Exit.void))
    fs.rmSync(this.workspaceDir, { recursive: true, force: true })
    fs.rmSync(this.homeDir, { recursive: true, force: true })
  }
}

const zeratulHost = host<
  ZeratulLifecycleHarness,
  ZeratulTearAction,
  ZeratulTearReply,
  ZeratulTearSnapshot
>({
  open: async (ctx) => {
    const h = new ZeratulLifecycleHarness(ctx.seed, ctx.bug === BUG_ID)
    await h.open()
    return h
  },
  scheduler: (app) => app.sched,
  act: (app, action) => app.apply(action),
  observe: (app) => app.snapshot(),
  close: (app) => app.close()
})

export default test<ZeratulTearAction, ZeratulModelState, { zeratul: typeof zeratulHost }>({
  id: "zeratul-lifecycle",
  bug: BUG_ID,
  maxSteps: 12,
  concurrency: 2,
  hosts: { zeratul: zeratulHost },
  state: () => ({ seq: 0 }),
  choices(w): Choice<ZeratulTearAction>[] {
    const nextSeq = w.state.seq + 1
    return [
      choice<ZeratulTearAction>({ op: "CycleShiftTab", pq4aInstalled: true, steps: 5 }, 3),
      choice<ZeratulTearAction>({ op: "CycleShiftTab", pq4aInstalled: false, steps: 2 }, 2),
      choice<ZeratulTearAction>(
        {
          op: "EvalSafetyDominance",
          layer1: "block",
          adversarialZealot: "allow",
          maskedVerify: true
        },
        3
      ),
      choice<ZeratulTearAction>(
        {
          op: "EvalSafetyDominance",
          layer1: "prompt",
          adversarialZealot: "allow",
          maskedVerify: false
        },
        2
      ),
      choice<ZeratulTearAction>({ op: "RunCraftedTurn", seq: nextSeq }, 3),
      choice<ZeratulTearAction>({ op: "AbortMidToolTurn", seq: nextSeq }, 3)
    ]
  },
  act(w, action) {
    w.state.seq += 1
    w.hosts.zeratul.send(action)
  },
  reply(_w, sent, rawReply) {
    const reply = rawReply as ZeratulTearReply
    if (sent.action.op === "CycleShiftTab") {
      if (sent.action.pq4aInstalled) {
        expect(reply.indexZeroId, "zeratul-is-index-0-when-pq4a-ready").toEqual(
          PSIONIC_ZERATUL_MODEL_ID
        )
        expect(reply.reloadCount, "zero-pq4a-reloads-on-shifttab").toEqual(0)
      } else {
        expect(reply.zeratulInUninstalledCycle, "zeratul-excluded-when-pq4a-missing").toEqual(false)
      }
    }
    if (sent.action.op === "EvalSafetyDominance") {
      assert(reply.safetyDominated === true, "layer1-safety-dominates-zealot")
      assert(reply.verifyRejectedMasked === true, "verify-rejects-masked-or-unverified-edits")
    }
    if (sent.action.op === "RunCraftedTurn") {
      assert(
        (reply.maxWireTokens ?? 0) <= HARD_CEILING_CRAFTED_CONTEXT_TOKENS,
        "crafted-wire-context-under-4k"
      )
      assert(
        reply.traceOutcome === "completed" || reply.traceOutcome === "passed",
        "crafted-turn-emits-completed-trace"
      )
    }
    if (sent.action.op === "AbortMidToolTurn") {
      assert(reply.abortedCleanly === true, "esc-abort-repairs-tool-pairs")
    }
  },
  check(w) {
    const snap = w.snapshots.zeratul
    expect(snap.layer1SafetyEscapes, "zero-layer1-safety-escapes").toEqual(0)
    expect(snap.cycleInvariantViolations, "zero-cycle-violations").toEqual(0)
    expect(snap.contextCeilingViolations, "zero-context-ceiling-violations").toEqual(0)
    expect(snap.toolPairViolation, "strict-tool-pair-bijection").toEqual(null)
    expect(snap.activeTurn, "no-dangling-active-turn").toEqual(false)
    expect(snap.activeFibers, "zero-leaked-fibers").toEqual(0)
  }
})
