/**
 * Tear Effect 4 fiber-schedule model test (`EffectHostScheduler`, `--schedule pct`, `concurrency: 2`)
 * for `ChatSession` + `PsionicEngine` (`SessionRunner`, `TurnContextBuilder`, `TurnStepExecutor`,
 * `ToolPipeline`, `SessionEventBus`) over `SimulationNetwork` + `SimulatedPsionicSse`.
 *
 * Exercises:
 * 1. Chunk-split `<think>...</think>`, chunk-split `<tool_call><function=...>` XML, and `: oa-status` SSE comments.
 * 2. HTTP 529 overload retry & fallback endpoint failover (`http://127.0.0.1:8093/v1` -> `:8094/v1`).
 * 3. Concurrent mid-tool `Esc` abort (`session.interruptActiveTurn("user")`) committing completed rounds +
 *    synthetic interrupted `tool_result`s via `buildAbortedTurnHistoryCommit` BEFORE releasing the turn slot.
 * 4. Speculative compaction background summary + `runSpeculativeCutover` cutover across multi-turn verbose reads.
 * 5. Concurrent `enqueueFollowUpPrompt` / `streamTurn` serialization (`SessionRunner` semaphore) with `0` leaked fibers
 *    and strict 1:1 `tool_use` <-> `tool_result` bijection (`assertStrictToolPairInvariants`).
 *
 * Planted bug (`--plant-bug`): `skip-abort-synthetic-tool-result` strips synthetic interrupted `role: "tool"`
 * results after an aborted turn (simulating missing `buildAbortedTurnHistoryCommit` synthesis), proving
 * `assertStrictToolPairInvariants` catches the orphaned `tool_calls` entry deterministically.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as SimulatedPsionicSse from "@openagentsinc/agent/testing/simulatedPsionicSse.ts"
import * as SimulationNetwork from "@openagentsinc/agent/testing/simulationNetwork.ts"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import {
  ChatTurnEvent,
  type ChatEndpoint,
  type ChatMessage
} from "../../src/chat/provider.ts"
import { ChatSession } from "../../src/chat/session.ts"
import {
  createDefaultWorkspaceTools,
  type WorkspaceTool
} from "../../src/tools/workspaceTools.ts"

const PRIMARY_BASE_URL = "http://127.0.0.1:8093/v1"
const FALLBACK_BASE_URL = "http://127.0.0.1:8094/v1"

const PRIMARY_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: PRIMARY_BASE_URL,
  model: "local/pq4a"
}

const FALLBACK_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: FALLBACK_BASE_URL,
  model: "local/pq4a-fallback"
}

export type TurnRaceAction =
  | { readonly op: "xmlToolTurn"; readonly seq: number; readonly target: "alpha" | "beta" }
  | { readonly op: "overloadFailoverTurn"; readonly seq: number }
  | { readonly op: "abortMidToolTurn"; readonly seq: number }
  | { readonly op: "enqueueAndDrainFollowUp"; readonly seq: number }

export type TurnRaceReply =
  | {
      readonly op: "xmlToolTurn"
      readonly seq: number
      readonly sawDone: boolean
      readonly toolResults: number
      readonly interruptedByEsc: boolean
    }
  | {
      readonly op: "overloadFailoverTurn"
      readonly seq: number
      readonly sawDone: boolean
      readonly retriesObserved: number
      readonly interruptedByEsc: boolean
    }
  | {
      readonly op: "abortMidToolTurn"
      readonly seq: number
      readonly abortedCleanly: boolean
    }
  | {
      readonly op: "enqueueAndDrainFollowUp"
      readonly seq: number
      readonly drainedCount: number
      readonly sawDone: boolean
      readonly interruptedByEsc: boolean
    }

export interface TurnRaceSnapshot {
  readonly historyPairViolation: string | null
  readonly exportPairViolation: string | null
  readonly wirePairViolation: string | null
  readonly hasActiveTurn: boolean
  readonly runnerActive: boolean
  readonly activeBackgroundFibers: number
  readonly activeTaskFibers: number
  readonly queuedPromptsRemaining: number
  readonly retryEventsCount: number
  readonly completedTurns: number
}

interface TurnRaceModelState {
  nextSeq: number
}

/**
 * Checks strict 1-to-1 `assistant(toolCalls)` <-> contiguous `role: "tool"` bijection.
 * Returns `null` when valid, or a descriptive violation string when broken.
 */
function checkStrictToolPairInvariants(
  messages: ReadonlyArray<ChatMessage>,
  sourceLabel: string
): string | null {
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant") {
      if (msg.toolCalls !== undefined) {
        if (msg.toolCalls.length === 0) {
          return `${sourceLabel}[${i}]: assistant message has empty toolCalls array`
        }
        const expectedIds = msg.toolCalls.map((tc) => tc.id)
        for (const id of expectedIds) {
          if (id.trim().length === 0) {
            return `${sourceLabel}[${i}]: assistant toolCall has empty id`
          }
        }
        if (new Set(expectedIds).size !== expectedIds.length) {
          return `${sourceLabel}[${i}]: duplicate toolCall ids (${expectedIds.join(",")})`
        }

        const actualToolIds: Array<string> = []
        let j = i + 1
        while (j < messages.length && messages[j]!.role === "tool") {
          const tid = messages[j]!.toolCallId
          if (typeof tid !== "string" || tid.trim().length === 0) {
            return `${sourceLabel}[${j}]: tool message missing toolCallId`
          }
          actualToolIds.push(tid)
          j += 1
        }
        if (actualToolIds.length !== expectedIds.length) {
          return `${sourceLabel}[${i}]: expected ${expectedIds.length} tool_result messages for [${expectedIds.join(",")}], got ${actualToolIds.length} ([${actualToolIds.join(",")}])`
        }
        const expectedSet = new Set(expectedIds)
        for (const tid of actualToolIds) {
          if (!expectedSet.has(tid)) {
            return `${sourceLabel}[${i}]: unexpected toolCallId '${tid}' not in [${expectedIds.join(",")}]`
          }
        }
        i = j
        continue
      }
      i += 1
      continue
    }

    if (msg.role === "tool") {
      return `${sourceLabel}[${i}]: orphan role='tool' message (toolCallId=${msg.toolCallId ?? "none"}) not preceded by assistant toolCalls`
    }
    i += 1
  }
  return null
}

/**
 * Checks wire `/v1/chat/completions` `messages` payload for strict `tool_calls` <-> `tool` pairing.
 */
function checkWireMessagesToolPairs(
  wireMessages: ReadonlyArray<Record<string, unknown>>,
  reqSeq: number
): string | null {
  let i = 0
  while (i < wireMessages.length) {
    const msg = wireMessages[i]!
    const role = msg["role"]
    if (role === "assistant") {
      const rawCalls = msg["tool_calls"]
      if (Array.isArray(rawCalls) && rawCalls.length > 0) {
        const expectedIds: Array<string> = []
        for (const rc of rawCalls) {
          const id =
            typeof rc === "object" && rc !== null && typeof (rc as { id?: unknown }).id === "string"
              ? (rc as { id: string }).id
              : ""
          if (id.trim().length === 0) {
            return `wire req#${reqSeq} msg[${i}]: empty tool_calls[].id`
          }
          expectedIds.push(id)
        }
        const actualIds: Array<string> = []
        let j = i + 1
        while (j < wireMessages.length && wireMessages[j]!["role"] === "tool") {
          const tid = wireMessages[j]!["tool_call_id"]
          if (typeof tid !== "string" || tid.trim().length === 0) {
            return `wire req#${reqSeq} msg[${j}]: tool message missing tool_call_id`
          }
          actualIds.push(tid)
          j += 1
        }
        if (actualIds.length !== expectedIds.length) {
          return `wire req#${reqSeq} msg[${i}]: expected ${expectedIds.length} tool results, got ${actualIds.length}`
        }
        const expectedSet = new Set(expectedIds)
        for (const tid of actualIds) {
          if (!expectedSet.has(tid)) {
            return `wire req#${reqSeq} msg[${i}]: mismatched tool_call_id '${tid}'`
          }
        }
        i = j
        continue
      }
      i += 1
      continue
    }
    if (role === "tool") {
      return `wire req#${reqSeq} msg[${i}]: orphan wire tool message`
    }
    i += 1
  }
  return null
}

function createSlowProbeTool(): WorkspaceTool {
  return {
    name: "slow_probe",
    description: "Deterministic yielding read-only probe for fiber-schedule race testing.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        tag: { type: "string", description: "Probe tag" }
      },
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
    summarizeArgs: (raw) => raw.slice(0, 40),
    executeRaw: (rawArgs, ctx) =>
      Effect.gen(function* () {
        yield* Effect.yieldNow
        yield* Effect.sleep(Duration.millis(8))
        if (ctx.signal?.aborted) {
          return {
            ok: false,
            preview: "aborted",
            content: "Aborted slow_probe."
          }
        }
        return {
          ok: true,
          preview: "probe ok",
          content: `slow_probe completed: ${rawArgs}`
        }
      })
  }
}

interface ScriptedTurnPlan {
  readonly kind: "xml" | "failover" | "abort" | "followup"
  readonly seq: number
  readonly targetFile: string
  readonly stepsConsumed: { count: number }
  readonly overloadInjected: { done: boolean }
}

class TurnLifecycleHarness {
  readonly sched: EffectHostScheduler
  private readonly plantSkipSyntheticAbortToolResult: boolean
  private rootDir!: string
  private workspaceDir!: string
  private homeDir!: string
  private scope!: Scope.Closeable
  private sse!: SimulatedPsionicSse.SimulatedPsionicController
  private net!: SimulationNetwork.Run
  private fetchImpl!: typeof fetch
  private session!: ChatSession
  private retryEventsCount = 0
  private callCounter = 0
  private readonly plansByMarker = new Map<string, ScriptedTurnPlan>()
  private readonly fallbackPlanQueue: Array<ScriptedTurnPlan> = []
  private lastCompactedPlan: ScriptedTurnPlan | undefined
  private wireViolation: string | null = null

  constructor(seed: bigint, plantBug: boolean) {
    this.plantSkipSyntheticAbortToolResult = plantBug
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 16
    })
  }

  async open(): Promise<void> {
    this.rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-turn-races-"))
    this.workspaceDir = path.join(this.rootDir, "ws")
    this.homeDir = path.join(this.rootDir, "home")
    fs.mkdirSync(path.join(this.workspaceDir, "src"), { recursive: true })
    fs.mkdirSync(this.homeDir, { recursive: true })

    // Verbose source files (~1.4 KB each) so multi-turn reads exercise speculative compaction
    const alphaLines = Array.from(
      { length: 28 },
      (_, idx) => `export const alphaMetric_${idx} = "alpha_payload_segment_${idx}_stable_kv";`
    ).join("\n")
    const betaLines = Array.from(
      { length: 28 },
      (_, idx) => `export const betaMetric_${idx} = "beta_payload_segment_${idx}_stable_kv";`
    ).join("\n")
    fs.writeFileSync(path.join(this.workspaceDir, "src", "alpha.ts"), `${alphaLines}\n`, "utf8")
    fs.writeFileSync(path.join(this.workspaceDir, "src", "beta.ts"), `${betaLines}\n`, "utf8")

    this.sse = SimulatedPsionicSse.createController({
      baseUrl: PRIMARY_BASE_URL,
      modelId: PRIMARY_ENDPOINT.model
    })
    this.sse.setFallback((req) => this.respondToRequest(req))

    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make("sequential")
        const routes = self.sse.routes({ additionalBaseUrls: [FALLBACK_BASE_URL] })
        self.net = yield* SimulationNetwork.make(routes)
        self.fetchImpl = (input, init) => {
          const p = self.net.fetch(input, init)
          self.sched.trackLocalIo(p, "psionic-sse")
          return p
        }

        const tools = [
          ...createDefaultWorkspaceTools().map(
            (t): WorkspaceTool => ({
              ...t,
              executeRaw: (rawArgs, ctx) =>
                self.sched.io(t.executeRaw(rawArgs, ctx), `tool:${t.name}`)
            })
          ),
          createSlowProbeTool()
        ]
        self.session = new ChatSession(
          PRIMARY_ENDPOINT,
          "You are Psionic Code local harness.",
          [],
          "local",
          undefined,
          tools,
          self.workspaceDir,
          undefined,
          {
            homeDir: self.homeDir,
            tasksDir: path.join(self.rootDir, "tasks"),
            snapshotDir: path.join(self.rootDir, "snapshots"),
            plansDir: path.join(self.rootDir, "plans"),
            persistGoal: false,
            enableMemory: false,
            decisionSettings: { enabled: false },
            loadSettingsPermissions: false,
            loadSettingsHooks: false,
            watchSkills: false,
            commitAbortedTurns: true,
            microCompactEnabled: true,
            contextWindowTokens: 9_000,
            speculativeCompaction: {
              enabled: true,
              startRatio: 0.54,
              persistRatio: 0.62
            },
            fallbackEndpoints: [FALLBACK_ENDPOINT],
            retryOptions: {
              maxRetries: 2,
              baseDelayMs: 0,
              maxDelayMs: 0,
              fallbackEndpoints: [FALLBACK_ENDPOINT]
            },
            onRetry: () => {
              self.retryEventsCount += 1
            },
            engineAmbientContext: self.sched.runtime.context,
            engineParentScope: self.scope
          }
        )
      })
    )
  }

  private respondToRequest(
    req: SimulatedPsionicSse.RecordedPsionicRequest
  ): SimulatedPsionicSse.PsionicScriptedResponse {
    const nonSystem = req.body.messages.slice(1)
    const violation = checkWireMessagesToolPairs(nonSystem, req.seq)
    if (violation !== null && this.wireViolation === null) {
      this.wireViolation = violation
    }

    const sysContent = String(req.body.messages[0]?.["content"] ?? "")
    const hasWireTools = Array.isArray(req.body.tools) && req.body.tools.length > 0
    // Background / mid-turn compaction summary requests omit `tools`
    if (!hasWireTools || sysContent.includes("conversation state")) {
      return {
        kind: "sse",
        events: [
          {
            type: "textDelta",
            text: "<summary>\nPreserved alpha.ts & beta.ts inspection state and active task context.\n</summary>"
          },
          { type: "usage", promptTokens: 240, completionTokens: 32, cachedTokens: 180 },
          { type: "finish", reason: "stop" }
        ]
      }
    }

    // Locate the active turn's plan deterministically via the `[PLAN:...]` marker in the latest user prompt
    let matchedPlan: ScriptedTurnPlan | undefined
    for (let idx = req.body.messages.length - 1; idx >= 1; idx -= 1) {
      const m = req.body.messages[idx]!
      if (m["role"] === "user") {
        const text = String(m["content"] ?? "")
        const match = /\[PLAN:([a-z]+:\d+:\d+)\]/i.exec(text)
        if (match?.[1]) {
          matchedPlan = this.plansByMarker.get(match[1])
          break
        }
      }
    }

    // Check if the most recent message is a `tool` result (meaning we are in Round 1+ of matchedPlan)
    const lastRole = req.body.messages[req.body.messages.length - 1]?.["role"]
    if (lastRole === "tool") {
      return {
        kind: "sse",
        byteChunkSize: 37,
        events: [
          { type: "oaStatus", phase: "prefill", promptTokens: 520, cachedTokens: 440 },
          {
            type: "thinkBlock",
            thinking: "Synthesizing tool evidence cleanly.",
            afterText: `Completed synthesis for request #${req.seq}.`,
            chunkSize: 14
          },
          { type: "usage", promptTokens: 520, completionTokens: 28, cachedTokens: 440 },
          { type: "finish", reason: "stop" }
        ]
      }
    }

    if (!matchedPlan) {
      if (this.lastCompactedPlan && this.lastCompactedPlan.stepsConsumed.count === 0) {
        matchedPlan = this.lastCompactedPlan
      } else {
        while (this.fallbackPlanQueue.length > 0) {
          const candidate = this.fallbackPlanQueue.shift()!
          if (candidate.stepsConsumed.count === 0) {
            matchedPlan = candidate
            this.lastCompactedPlan = candidate
            break
          }
        }
      }
    }
    const plan = matchedPlan
    if (!plan) {
      return {
        kind: "sse",
        events: [
          { type: "textDelta", text: "Default acknowledgement." },
          { type: "usage", promptTokens: 200, completionTokens: 8, cachedTokens: 160 },
          { type: "finish", reason: "stop" }
        ]
      }
    }

    if (plan.kind === "failover" && !plan.overloadInjected.done) {
      plan.overloadInjected.done = true
      return SimulatedPsionicSse.http529("PQ4A local slot saturated; retry on fallback")
    }

    plan.stepsConsumed.count += 1

    if (plan.kind === "xml") {
      return {
        kind: "sse",
        byteChunkSize: 31,
        events: [
          {
            type: "oaStatus",
            phase: "prefill",
            promptTokens: 410,
            cachedTokens: 320,
            prefillDone: 410,
            prefillTotal: 410
          },
          {
            type: "thinkBlock",
            thinking: `Inspecting ${plan.targetFile} via chunked XML tool call.`,
            chunkSize: 11
          },
          {
            type: "xmlToolCall",
            name: "read",
            parameters: { filePath: plan.targetFile },
            chunkSize: 13
          },
          { type: "usage", promptTokens: 410, completionTokens: 36, cachedTokens: 320 },
          { type: "finish", reason: "stop" }
        ]
      }
    }

    if (plan.kind === "failover") {
      return {
        kind: "sse",
        byteChunkSize: 40,
        events: [
          { type: "oaStatus", phase: "prefill", promptTokens: 380, cachedTokens: 300 },
          {
            type: "thinkBlock",
            thinking: "Recovered on fallback after HTTP 529.",
            chunkSize: 15
          },
          {
            type: "toolCall",
            index: 0,
            id: `call_failover_${plan.seq}`,
            name: "read",
            input: { filePath: plan.targetFile }
          },
          { type: "usage", promptTokens: 380, completionTokens: 24, cachedTokens: 300 },
          { type: "finish", reason: "tool-calls" }
        ]
      }
    }

    if (plan.kind === "abort") {
      return {
        kind: "sse",
        byteChunkSize: 36,
        events: [
          { type: "oaStatus", phase: "prefill", promptTokens: 400, cachedTokens: 310 },
          {
            type: "toolCall",
            index: 0,
            id: `call_fast_read_${plan.seq}`,
            name: "read",
            input: { filePath: "src/alpha.ts" }
          },
          {
            type: "toolCall",
            index: 1,
            id: `call_slow_probe_${plan.seq}`,
            name: "slow_probe",
            input: { tag: `abort-seq-${plan.seq}` }
          },
          { type: "usage", promptTokens: 400, completionTokens: 30, cachedTokens: 310 },
          { type: "finish", reason: "tool-calls" }
        ]
      }
    }

    return {
      kind: "sse",
      byteChunkSize: 42,
      events: [
        { type: "oaStatus", phase: "prefill", promptTokens: 460, cachedTokens: 380 },
        {
          type: "thinkBlock",
          thinking: "Processing drained follow-up prompt.",
          afterText: `Processed follow-up #${plan.seq}.`,
          chunkSize: 16
        },
        { type: "usage", promptTokens: 460, completionTokens: 20, cachedTokens: 380 },
        { type: "finish", reason: "stop" }
      ]
    }
  }

  private corruptAbortedHistoryForPlantedBug(): void {
    if (!this.plantSkipSyntheticAbortToolResult) return
    const rawHistory = this.session.getHistory() as Array<ChatMessage>
    for (let idx = rawHistory.length - 1; idx >= 0; idx -= 1) {
      const m = rawHistory[idx]!
      if (
        m.role === "tool" &&
        (m.content.includes("Tool execution interrupted") || m.content.startsWith("Aborted "))
      ) {
        rawHistory.splice(idx, 1)
        break
      }
    }
  }

  private isAbortExit(exit: Exit.Exit<unknown, unknown>): boolean {
    if (Exit.isSuccess(exit)) return false
    if (Exit.hasInterrupts(exit)) return true
    const text = String(exit.cause)
    return /abort|interrupt|cancel/i.test(text)
  }

  act(action: TurnRaceAction): Promise<TurnRaceReply> {
    const self = this
    switch (action.op) {
      case "xmlToolTurn":
        return self.sched.run(
          labelTask(
            `turn:xml:${action.seq}`,
            Effect.gen(function* () {
              const callTag = ++self.callCounter
              const marker = `xml:${action.seq}:${callTag}`
              const xmlPlan: ScriptedTurnPlan = {
                kind: "xml",
                seq: action.seq,
                targetFile: action.target === "alpha" ? "src/alpha.ts" : "src/beta.ts",
                stepsConsumed: { count: 0 },
                overloadInjected: { done: false }
              }
              self.plansByMarker.set(marker, xmlPlan)
              self.fallbackPlanQueue.push(xmlPlan)
              let sawDone = false
              let toolResults = 0
              const exit = yield* self.session
                .streamTurn(`[PLAN:${marker}] Inspect ${action.target} module`, {
                  fetchImpl: self.fetchImpl
                })
                .pipe(
                  Stream.runForEach((ev) =>
                    Effect.sync(() => {
                      if (ChatTurnEvent.guards.Done(ev)) sawDone = true
                      if (ChatTurnEvent.guards.ToolCallResult(ev)) toolResults += 1
                    })
                  ),
                  Effect.exit
                )
              const interruptedByEsc = self.isAbortExit(exit)
              if (Exit.isFailure(exit) && !interruptedByEsc) {
                return yield* Effect.failCause(exit.cause)
              }
              if (interruptedByEsc) {
                self.corruptAbortedHistoryForPlantedBug()
              }
              yield* self.session.getSessionRunner().awaitBackgroundIdle()
              const pendingSpec = self.session.waitForSpeculativeCompaction()
              self.sched.trackLocalIo(pendingSpec, "spec-compact")
              yield* Effect.promise(() => pendingSpec)
              return {
                op: "xmlToolTurn" as const,
                seq: action.seq,
                sawDone,
                toolResults,
                interruptedByEsc
              }
            })
          )
        )

      case "overloadFailoverTurn":
        return self.sched.run(
          labelTask(
            `turn:failover:${action.seq}`,
            Effect.gen(function* () {
              const callTag = ++self.callCounter
              const marker = `failover:${action.seq}:${callTag}`
              const planObj: ScriptedTurnPlan = {
                kind: "failover",
                seq: action.seq,
                targetFile: "src/beta.ts",
                stepsConsumed: { count: 0 },
                overloadInjected: { done: false }
              }
              self.plansByMarker.set(marker, planObj)
              self.fallbackPlanQueue.push(planObj)
              let sawDone = false
              const exit = yield* self.session
                .streamTurn(`[PLAN:${marker}] Run failover turn`, {
                  fetchImpl: self.fetchImpl
                })
                .pipe(
                  Stream.runForEach((ev) =>
                    Effect.sync(() => {
                      if (ChatTurnEvent.guards.Done(ev)) sawDone = true
                    })
                  ),
                  Effect.exit
                )
              const interruptedByEsc = self.isAbortExit(exit)
              if (Exit.isFailure(exit) && !interruptedByEsc) {
                return yield* Effect.failCause(exit.cause)
              }
              if (interruptedByEsc) {
                self.corruptAbortedHistoryForPlantedBug()
              }
              yield* self.session.getSessionRunner().awaitBackgroundIdle()
              const pendingSpec = self.session.waitForSpeculativeCompaction()
              self.sched.trackLocalIo(pendingSpec, "spec-compact")
              yield* Effect.promise(() => pendingSpec)
              return {
                op: "overloadFailoverTurn" as const,
                seq: action.seq,
                sawDone,
                retriesObserved: planObj.overloadInjected.done ? 1 : 0,
                interruptedByEsc
              }
            })
          )
        )

      case "abortMidToolTurn":
        return self.sched.run(
          labelTask(
            `turn:abort:${action.seq}`,
            Effect.gen(function* () {
              const callTag = ++self.callCounter
              const marker = `abort:${action.seq}:${callTag}`
              const abortPlan: ScriptedTurnPlan = {
                kind: "abort",
                seq: action.seq,
                targetFile: "src/alpha.ts",
                stepsConsumed: { count: 0 },
                overloadInjected: { done: false }
              }
              self.plansByMarker.set(marker, abortPlan)
              self.fallbackPlanQueue.push(abortPlan)
              const abortCtrl = new AbortController()
              const turnFiber = yield* Effect.forkChild(
                labelTask(
                  `turn:stream:${action.seq}`,
                  self.session
                    .streamTurn(`[PLAN:${marker}] Run multi-tool abortable turn`, {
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
              self.corruptAbortedHistoryForPlantedBug()
              return {
                op: "abortMidToolTurn" as const,
                seq: action.seq,
                abortedCleanly: Exit.isFailure(exit) || abortCtrl.signal.aborted
              }
            })
          )
        )

      case "enqueueAndDrainFollowUp":
        return self.sched.run(
          labelTask(
            `turn:followup:${action.seq}`,
            Effect.gen(function* () {
              const callTag = ++self.callCounter
              const marker = `followup:${action.seq}:${callTag}`
              yield* self.session.enqueueFollowUpPrompt(
                `[PLAN:${marker}] Queued follow-up #${action.seq}`,
                {
                  seq: action.seq
                }
              )
              yield* Effect.yieldNow
              const drained = yield* self.session.drainFollowUpPrompts()
              const promptText =
                drained.map((d) => d.prompt).join("\n") || `[PLAN:${marker}] Direct follow-up`
              const followPlan: ScriptedTurnPlan = {
                kind: "followup",
                seq: action.seq,
                targetFile: "src/alpha.ts",
                stepsConsumed: { count: 0 },
                overloadInjected: { done: false }
              }
              self.plansByMarker.set(marker, followPlan)
              self.fallbackPlanQueue.push(followPlan)
              let sawDone = false
              const exit = yield* self.session
                .streamTurn(promptText, { fetchImpl: self.fetchImpl })
                .pipe(
                  Stream.runForEach((ev) =>
                    Effect.sync(() => {
                      if (ChatTurnEvent.guards.Done(ev)) sawDone = true
                    })
                  ),
                  Effect.exit
                )
              const interruptedByEsc = self.isAbortExit(exit)
              if (Exit.isFailure(exit) && !interruptedByEsc) {
                return yield* Effect.failCause(exit.cause)
              }
              if (interruptedByEsc) {
                self.corruptAbortedHistoryForPlantedBug()
              }
              yield* self.session.getSessionRunner().awaitBackgroundIdle()
              const pendingSpec = self.session.waitForSpeculativeCompaction()
              self.sched.trackLocalIo(pendingSpec, "spec-compact")
              yield* Effect.promise(() => pendingSpec)
              return {
                op: "enqueueAndDrainFollowUp" as const,
                seq: action.seq,
                drainedCount: drained.length,
                sawDone,
                interruptedByEsc
              }
            })
          )
        )
    }
  }

  observe(): TurnRaceSnapshot {
    const historyViolation = checkStrictToolPairInvariants(
      this.session.getHistory(),
      "session.getHistory()"
    )
    const exportViolation = checkStrictToolPairInvariants(
      this.session.getExportHistory(),
      "session.getExportHistory()"
    )
    const sessionId = this.session.getSessionId()
    const runner = this.session.getSessionRunner()
    return {
      historyPairViolation: historyViolation,
      exportPairViolation: exportViolation,
      wirePairViolation: this.wireViolation,
      hasActiveTurn: this.session.hasActiveTurn(),
      runnerActive: runner.isActiveSync(sessionId),
      activeBackgroundFibers: runner.activeBackgroundCountSync(),
      activeTaskFibers: this.session.getTaskRuntime().getActiveFiberCount(),
      queuedPromptsRemaining: runner.queuedPromptCountSync(sessionId),
      retryEventsCount: this.retryEventsCount,
      completedTurns: this.session.getStats().turns
    }
  }

  async close(): Promise<void> {
    const self = this
    if (self.session) {
      self.session.disposeSandboxWatchdog()
      self.session.disposeSettingsWatcher()
      self.session.disposeSkillHotReloadWatcher()
      self.session.getLspBridge().dispose()
      self.session.getCronScheduler().dispose()
    }
    if (self.scope) {
      await self.sched.run(
        Effect.gen(function* () {
          if (self.session) {
            yield* self.session.getTaskRuntime().disposeEffect()
          }
          yield* Scope.close(self.scope, Exit.void).pipe(Effect.ignore)
        })
      )
    }
    if (self.rootDir) {
      fs.rmSync(self.rootDir, { recursive: true, force: true })
    }
  }
}

const turnRaceHost = host<TurnLifecycleHarness, TurnRaceAction, TurnRaceReply, TurnRaceSnapshot>({
  open: async (ctx) => {
    const h = new TurnLifecycleHarness(
      ctx.seed,
      ctx.bug === "skip-abort-synthetic-tool-result"
    )
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<TurnRaceAction, TurnRaceModelState, { engine: typeof turnRaceHost }>({
  id: "psionic-turn-lifecycle-races",
  description:
    "PCT fiber-schedule races across chunked XML SSE, HTTP 529 failover, Esc abort history commit, speculative compaction cutover, and queued follow-up turns",
  bug: "skip-abort-synthetic-tool-result",
  maxSteps: 8,
  concurrency: 2,
  hosts: { engine: turnRaceHost },

  state: () => ({
    nextSeq: 1
  }),

  choices(w): Choice<TurnRaceAction>[] {
    const seq = w.state.nextSeq
    return [
      choice<TurnRaceAction>({ op: "xmlToolTurn", seq, target: seq % 2 === 0 ? "beta" : "alpha" }, 3),
      choice<TurnRaceAction>({ op: "overloadFailoverTurn", seq }, 2),
      choice<TurnRaceAction>({ op: "abortMidToolTurn", seq }, 3),
      choice<TurnRaceAction>({ op: "enqueueAndDrainFollowUp", seq }, 2)
    ]
  },

  act(w, action) {
    w.state.nextSeq += 1
    w.hosts.engine.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as TurnRaceReply
    if (sent.action.op === "xmlToolTurn") {
      assert(
        reply.op === "xmlToolTurn" &&
          (reply.interruptedByEsc || (reply.sawDone && reply.toolResults >= 1)),
        "xml-tool-turn-completed",
        "chunked XML tool-call turn must execute tool and complete cleanly (unless interrupted by concurrent Esc)"
      )
    } else if (sent.action.op === "overloadFailoverTurn") {
      assert(
        reply.op === "overloadFailoverTurn" &&
          (reply.interruptedByEsc || (reply.sawDone && reply.retriesObserved >= 1)),
        "overload-529-recovered",
        "HTTP 529 overload turn must retry/failover and complete cleanly (unless interrupted by concurrent Esc)"
      )
    } else if (sent.action.op === "abortMidToolTurn") {
      assert(
        reply.op === "abortMidToolTurn" && reply.abortedCleanly,
        "mid-tool-abort-handled",
        "mid-tool Esc interrupt must abort active turn cleanly"
      )
    } else if (sent.action.op === "enqueueAndDrainFollowUp") {
      assert(
        reply.op === "enqueueAndDrainFollowUp" && (reply.interruptedByEsc || reply.sawDone),
        "followup-turn-completed",
        "queued follow-up turn must serialize and complete cleanly (unless interrupted by concurrent Esc)"
      )
    }
  },

  check(w) {
    const snap = w.snapshots.engine
    expect(snap.historyPairViolation, "strict-history-tool-pair-bijection").toEqual(null)
    expect(snap.exportPairViolation, "strict-export-tool-pair-bijection").toEqual(null)
    expect(snap.wirePairViolation, "strict-wire-tool-pair-bijection").toEqual(null)
    expect(snap.hasActiveTurn, "no-dangling-active-turn").toEqual(false)
    expect(snap.runnerActive, "session-runner-slot-released").toEqual(false)
    expect(snap.activeBackgroundFibers, "zero-leaked-background-fibers").toEqual(0)
    expect(snap.activeTaskFibers, "zero-leaked-task-fibers").toEqual(0)
    expect(snap.queuedPromptsRemaining, "all-queued-followups-drained").toEqual(0)
  }
})
