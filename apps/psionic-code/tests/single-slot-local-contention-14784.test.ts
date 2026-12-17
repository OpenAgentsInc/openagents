import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import { probePsionicServerProps } from "../src/chat/localPsionic.ts"
import {
  ChatTurnEvent,
  OPENAGENTS_CARBON_MODEL_ID,
  isSingleSlotLocalEndpoint,
  resolveLocalEndpointSlotLimit,
  type AvailableModelOption,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  AGENT_TOOL_NAME,
  SubagentRegistry,
  createSubagentTool,
  localEndpointSlotGate,
  normalizeEndpointSlotKey
} from "../src/chat/subagent.ts"
import { selectSubagentSummaryEndpoint } from "../src/chat/subagentSummary.ts"
import { makeToolCallId } from "../src/contracts/ids.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { TaskRuntime } from "../src/runtime/taskRuntime.ts"
import { createDefaultWorkspaceTools, type WorkspaceTool } from "../src/tools/workspaceTools.ts"

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeDeferred<T = void>(): {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
} {
  let resolveFn!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve
  })
  return { promise, resolve: resolveFn }
}

interface ChunkStep {
  readonly lines: ReadonlyArray<string>
  readonly delayBeforeMs?: number | undefined
  readonly onBeforeEmit?: (() => void) | undefined
}

function createChunkedSseResponse(steps: ReadonlyArray<ChunkStep>): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const step of steps) {
          if (step.delayBeforeMs && step.delayBeforeMs > 0) {
            await sleepMs(step.delayBeforeMs)
          }
          step.onBeforeEmit?.()
          if (step.lines.length > 0) {
            controller.enqueue(encoder.encode(`${step.lines.join("\n")}\n`))
          }
        }
        controller.close()
      } catch (err) {
        controller.error(err)
      }
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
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

const PQ4A_8093: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const PQ4A_8093_LOCALHOST: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://localhost:8093/v1/",
  model: "local/pq4a"
}

const PQ4A_8094: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8094/v1",
  model: "local/pq4a"
}

const INKLING_18794_OPT: AvailableModelOption = {
  id: "local/psionic-inkling-2-mini",
  label: "Inkling 2 Mini",
  provider: "psionic-inkling",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18794/v1",
  status: "live"
}

const CLOUD_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_test",
  email: "dev@openagents.com",
  label: "Dev",
  accessToken: "oa_test_token",
  authKind: "api-key"
}

describe("Issue #14784 — Single-slot local PQ4A contention elimination", () => {
  describe("1. SubagentLiveSummarizer non-contending endpoint selection", () => {
    it("returns undefined on contended single-slot local endpoints when no separate live local server or cloud Carbon exists", () => {
      expect(isSingleSlotLocalEndpoint(PQ4A_8093)).toBe(true)
      expect(resolveLocalEndpointSlotLimit(PQ4A_8093)).toBe(1)

      // Empty catalog, local mode
      expect(
        selectSubagentSummaryEndpoint({
          subagentEndpoint: PQ4A_8093,
          catalog: [],
          mode: "local"
        })
      ).toBeUndefined()

      // Same server in catalog (including localhost alias) and non-live local-installed model
      expect(
        selectSubagentSummaryEndpoint({
          subagentEndpoint: PQ4A_8093,
          catalog: [
            {
              id: "local/pq4a",
              label: "PQ4A",
              provider: "psionic-pq4a",
              protocol: "openai",
              baseUrl: "http://localhost:8093/v1/",
              status: "live"
            },
            {
              ...INKLING_18794_OPT,
              status: "local-installed"
            }
          ],
          mode: "auto"
        })
      ).toBeUndefined()

      // Even with cloudAuth, mode === "local" must NOT use cloud Carbon and must NOT contend on 8093
      expect(
        selectSubagentSummaryEndpoint({
          subagentEndpoint: PQ4A_8093,
          catalog: [],
          mode: "local",
          cloudAuth: CLOUD_AUTH
        })
      ).toBeUndefined()

      // psionic-qwen4 provider is also treated as single-slot local by default
      expect(
        selectSubagentSummaryEndpoint({
          subagentEndpoint: { ...PQ4A_8093, provider: "psionic-qwen4" },
          catalog: [],
          mode: "local"
        })
      ).toBeUndefined()
    })

    it("selects an alternate already-live local server on a different baseUrl when available", () => {
      const selected = selectSubagentSummaryEndpoint({
        subagentEndpoint: PQ4A_8093,
        catalog: [INKLING_18794_OPT],
        mode: "local"
      })
      expect(selected).toBeDefined()
      expect(selected?.singleSlotLocal).toBe(false)
      expect(selected?.endpoint.baseUrl).toBe("http://127.0.0.1:18794/v1")
    })

    it.skipIf(!isCloudFeatureEnabled())(
      "selects OpenAgents Cloud Carbon when signed in and mode !== 'local'",
      () => {
        const selected = selectSubagentSummaryEndpoint({
          subagentEndpoint: PQ4A_8093,
          catalog: [],
          mode: "auto",
          cloudAuth: CLOUD_AUTH
        })
        expect(selected).toBeDefined()
        expect(selected?.singleSlotLocal).toBe(false)
        expect(selected?.endpoint.model).toBe(OPENAGENTS_CARBON_MODEL_ID)
      }
    )

    it("respects maxSlots > 1 from server props and skips single-slot restriction", async () => {
      const multiSlot: ChatEndpoint = { ...PQ4A_8093, maxSlots: 2 }
      expect(resolveLocalEndpointSlotLimit(multiSlot)).toBe(2)
      expect(isSingleSlotLocalEndpoint(multiSlot)).toBe(false)

      const selected = selectSubagentSummaryEndpoint({
        subagentEndpoint: multiSlot,
        catalog: [],
        mode: "local"
      })
      expect(selected).toBeDefined()
      expect(selected?.singleSlotLocal).toBe(false)
      expect(selected?.endpoint.baseUrl).toBe(multiSlot.baseUrl)

      // Verify probePsionicServerProps parses max_slots / total_slots
      const props = await probePsionicServerProps(8093, async (input) => {
        const url = String(input)
        if (url.endsWith("/props")) {
          return new Response(
            JSON.stringify({
              model_id: "local/pq4a",
              max_ctx: 65536,
              max_slots: 2
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      })
      expect(props?.maxSlots).toBe(2)
      expect(props?.contextWindowTokens).toBe(65536)
    })

    it("executes 0 summary HTTP calls when running a subagent on a contended single-slot local server and preserves instant tool activity labels", async () => {
      const homeDir = makeTempDir("psionic-14784-home-")
      const cwd = makeTempDir("psionic-14784-cwd-")
      const registry = new SubagentRegistry()

      let summaryFetchCalls = 0
      const observedActivitySummaries: Array<string | undefined> = []

      const spyFetch: typeof fetch = async () => {
        summaryFetchCalls += 1
        return new Response(
          JSON.stringify({ choices: [{ message: { role: "assistant", content: "Unexpected" } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      const agentTool = createSubagentTool({
        getEndpoint: () => PQ4A_8093,
        getCatalog: () => [],
        getMode: () => "local",
        getBaseTools: () => createDefaultWorkspaceTools(),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getDepth: () => 0,
        registry,
        createChildSession: () => ({
          streamTurn: () =>
            Stream.make(
              ChatTurnEvent.cases.ReasoningDelta.make({
                text: "Let me read package.json to inspect the workspace configuration in detail."
              }),
              ChatTurnEvent.cases.ToolCallStart.make({
                id: makeToolCallId("call_1"),
                name: "read",
                summary: "package.json"
              }),
              ChatTurnEvent.cases.ToolCallResult.make({
                id: makeToolCallId("call_1"),
                name: "read",
                summary: "package.json",
                preview: "42 lines",
                ok: true,
                durationMs: 5
              }),
              ChatTurnEvent.cases.Done.make({
                text: "Inspected package.json successfully.",
                reasoning: "Read package.json."
              })
            )
        })
      })

      const unsubscribe = registry.subscribe(() => {
        const rec = registry.listAll()[0]
        if (rec) {
          observedActivitySummaries.push(rec.activitySummary)
        }
      })

      try {
        const result = await Effect.runPromise(
          agentTool.executeWithHooks(
            JSON.stringify({
              subagent_type: "explore",
              description: "Inspect package manifest",
              prompt: "Read package.json"
            }),
            { cwd, sessionId: "sess-1", agentId: "main" },
            { fetchImpl: spyFetch }
          )
        )
        expect(result.ok).toBe(true)
        await sleepMs(30)
        expect(summaryFetchCalls).toBe(0)
        expect(observedActivitySummaries).toContain("Reading package.json")
        expect(registry.listAll()[0]?.summaryEndpoint).toBeUndefined()
      } finally {
        unsubscribe()
      }
    })
  })

  describe("2. Per-endpoint single-slot local subagent concurrency gate", () => {
    it("serializes two concurrent agent calls targeting the same single-slot local baseUrl (including localhost alias)", async () => {
      const homeDir = makeTempDir("psionic-14784-serial-home-")
      const cwd = makeTempDir("psionic-14784-serial-cwd-")

      let inFlight = 0
      let peakInFlight = 0
      const timeline: Array<string> = []
      const firstStarted = makeDeferred<void>()
      const releaseFirst = makeDeferred<void>()

      const makeToolForEndpoint = (endpoint: ChatEndpoint) =>
        createSubagentTool({
          getEndpoint: () => endpoint,
          getCatalog: () => [],
          getMode: () => "local",
          getBaseTools: () => createDefaultWorkspaceTools(),
          getCwd: () => cwd,
          getHomeDir: () => homeDir,
          getDepth: () => 0,
          createChildSession: () => ({
            streamTurn: (prompt) =>
              Stream.unwrap(
                Effect.promise(async () => {
                  inFlight += 1
                  peakInFlight = Math.max(peakInFlight, inFlight)
                  timeline.push(`start:${prompt}`)
                  if (prompt === "task-A") {
                    firstStarted.resolve()
                    await releaseFirst.promise
                  } else {
                    await sleepMs(15)
                  }
                  timeline.push(`end:${prompt}`)
                  inFlight -= 1
                  return Stream.make(
                    ChatTurnEvent.cases.Done.make({
                      text: `done:${prompt}`,
                      reasoning: ""
                    })
                  )
                })
              )
          })
        })

      // Normalized key matches 127.0.0.1:8093/v1 and localhost:8093/v1/
      expect(normalizeEndpointSlotKey(PQ4A_8093.baseUrl)).toBe(
        normalizeEndpointSlotKey(PQ4A_8093_LOCALHOST.baseUrl)
      )

      const toolA = makeToolForEndpoint(PQ4A_8093)
      const toolB = makeToolForEndpoint(PQ4A_8093_LOCALHOST)

      const pA = Effect.runPromise(
        toolA.executeWithHooks(
          JSON.stringify({ subagent_type: "explore", description: "Task A", prompt: "task-A" }),
          { cwd, sessionId: "s-serial", agentId: "main" }
        )
      )
      await firstStarted.promise

      const pB = Effect.runPromise(
        toolB.executeWithHooks(
          JSON.stringify({ subagent_type: "explore", description: "Task B", prompt: "task-B" }),
          { cwd, sessionId: "s-serial", agentId: "main" }
        )
      )

      // Give B plenty of time to attempt to enter streamTurn while A holds the slot
      await sleepMs(35)
      expect(timeline).toEqual(["start:task-A"])
      expect(localEndpointSlotGate.getBucketStats(PQ4A_8093.baseUrl)).toEqual({
        inUse: 1,
        queued: 1
      })

      releaseFirst.resolve()
      const [resA, resB] = await Promise.all([pA, pB])
      expect(resA.ok).toBe(true)
      expect(resB.ok).toBe(true)
      expect(peakInFlight).toBe(1)
      expect(timeline).toEqual(["start:task-A", "end:task-A", "start:task-B", "end:task-B"])
      expect(localEndpointSlotGate.getBucketStats(PQ4A_8093.baseUrl)).toEqual({
        inUse: 0,
        queued: 0
      })
    })

    it("also serializes background + foreground subagents sharing the same single-slot local baseUrl", async () => {
      const homeDir = makeTempDir("psionic-14784-bg-home-")
      const cwd = makeTempDir("psionic-14784-bg-cwd-")
      const taskRuntime = new TaskRuntime({ sessionId: "s-bg", homeDir })

      let inFlight = 0
      let peakInFlight = 0
      const timeline: Array<string> = []
      const bgStarted = makeDeferred<void>()
      const releaseBg = makeDeferred<void>()
      const bgFinished = makeDeferred<void>()

      const tool = createSubagentTool({
        getEndpoint: () => PQ4A_8093,
        getCatalog: () => [],
        getMode: () => "local",
        getBaseTools: () => createDefaultWorkspaceTools(),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getDepth: () => 0,
        taskRuntime,
        createChildSession: () => ({
          streamTurn: (prompt) =>
            Stream.unwrap(
              Effect.promise(async () => {
                inFlight += 1
                peakInFlight = Math.max(peakInFlight, inFlight)
                timeline.push(`start:${prompt}`)
                if (prompt === "bg-task") {
                  bgStarted.resolve()
                  await releaseBg.promise
                } else {
                  await sleepMs(10)
                }
                timeline.push(`end:${prompt}`)
                inFlight -= 1
                if (prompt === "bg-task") {
                  bgFinished.resolve()
                }
                return Stream.make(
                  ChatTurnEvent.cases.Done.make({ text: `done:${prompt}`, reasoning: "" })
                )
              })
            )
        })
      })

      try {
        const bgLaunch = await Effect.runPromise(
          tool.executeWithHooks(
            JSON.stringify({
              subagent_type: "explore",
              description: "BG task",
              prompt: "bg-task",
              run_in_background: true
            }),
            { cwd, sessionId: "s-bg", agentId: "main" }
          )
        )
        expect(bgLaunch.ok).toBe(true)
        await bgStarted.promise

        const fgPromise = Effect.runPromise(
          tool.executeWithHooks(
            JSON.stringify({
              subagent_type: "explore",
              description: "FG task",
              prompt: "fg-task"
            }),
            { cwd, sessionId: "s-bg", agentId: "main" }
          )
        )

        await sleepMs(30)
        expect(timeline).toEqual(["start:bg-task"])

        releaseBg.resolve()
        const fgRes = await fgPromise
        await bgFinished.promise

        expect(fgRes.ok).toBe(true)
        expect(peakInFlight).toBe(1)
        expect(timeline).toEqual(["start:bg-task", "end:bg-task", "start:fg-task", "end:fg-task"])
      } finally {
        await taskRuntime.dispose()
      }
    })

    it("still executes subagents in parallel when targeting different endpoints or multi-slot local servers", async () => {
      const homeDir = makeTempDir("psionic-14784-parallel-home-")
      const cwd = makeTempDir("psionic-14784-parallel-cwd-")

      const runParallelPair = async (ep1: ChatEndpoint, ep2: ChatEndpoint): Promise<number> => {
        let inFlight = 0
        let peakInFlight = 0
        const bothEntered = makeDeferred<void>()

        const makeTool = (endpoint: ChatEndpoint) =>
          createSubagentTool({
            getEndpoint: () => endpoint,
            getCatalog: () => [],
            getMode: () => "local",
            getBaseTools: () => createDefaultWorkspaceTools(),
            getCwd: () => cwd,
            getHomeDir: () => homeDir,
            getDepth: () => 0,
            createChildSession: () => ({
              streamTurn: (prompt) =>
                Stream.unwrap(
                  Effect.promise(async () => {
                    inFlight += 1
                    peakInFlight = Math.max(peakInFlight, inFlight)
                    if (inFlight >= 2) {
                      bothEntered.resolve()
                    }
                    await Promise.race([bothEntered.promise, sleepMs(200)])
                    inFlight -= 1
                    return Stream.make(
                      ChatTurnEvent.cases.Done.make({ text: `ok:${prompt}`, reasoning: "" })
                    )
                  })
                )
            })
          })

        const [r1, r2] = await Promise.all([
          Effect.runPromise(
            makeTool(ep1).executeWithHooks(
              JSON.stringify({ subagent_type: "explore", description: "P1", prompt: "p1" }),
              { cwd, sessionId: "s-par", agentId: "main" }
            )
          ),
          Effect.runPromise(
            makeTool(ep2).executeWithHooks(
              JSON.stringify({ subagent_type: "explore", description: "P2", prompt: "p2" }),
              { cwd, sessionId: "s-par", agentId: "main" }
            )
          )
        ])
        expect(r1.ok).toBe(true)
        expect(r2.ok).toBe(true)
        return peakInFlight
      }

      // 1. Two different single-slot local ports (:8093 vs :8094) run in parallel
      expect(await runParallelPair(PQ4A_8093, PQ4A_8094)).toBe(2)

      // 2. Local PQ4A (:8093) vs Inkling (:18794) run in parallel
      expect(
        await runParallelPair(PQ4A_8093, {
          provider: "psionic-inkling",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:18794/v1",
          model: "local/psionic-inkling-2-mini"
        })
      ).toBe(2)

      // 3. Multi-slot local PQ4A (maxSlots: 2) runs 2 subagents in parallel
      const multiSlotPq4a: ChatEndpoint = { ...PQ4A_8093, maxSlots: 2 }
      expect(await runParallelPair(multiSlotPq4a, multiSlotPq4a)).toBe(2)
    })

    it.skipIf(!isCloudFeatureEnabled())(
      "executes two concurrent cloud subagents in parallel (peak in-flight = 2)",
      async () => {
        const homeDir = makeTempDir("psionic-14784-cloud-par-home-")
        const cwd = makeTempDir("psionic-14784-cloud-par-cwd-")
        const cloudEndpoint: ChatEndpoint = {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: "google/gemini-4-neon",
          apiKey: "oa_test"
        }

        let inFlight = 0
        let peakInFlight = 0
        const bothEntered = makeDeferred<void>()

        const tool = createSubagentTool({
          getEndpoint: () => cloudEndpoint,
          getCatalog: () => [],
          getMode: () => "cloud",
          getBaseTools: () => createDefaultWorkspaceTools(),
          getCwd: () => cwd,
          getHomeDir: () => homeDir,
          getDepth: () => 0,
          createChildSession: () => ({
            streamTurn: (prompt) =>
              Stream.unwrap(
                Effect.promise(async () => {
                  inFlight += 1
                  peakInFlight = Math.max(peakInFlight, inFlight)
                  if (inFlight >= 2) bothEntered.resolve()
                  await Promise.race([bothEntered.promise, sleepMs(200)])
                  inFlight -= 1
                  return Stream.make(
                    ChatTurnEvent.cases.Done.make({ text: `cloud:${prompt}`, reasoning: "" })
                  )
                })
              )
          })
        })

        const [r1, r2] = await Promise.all([
          Effect.runPromise(
            tool.executeWithHooks(
              JSON.stringify({ subagent_type: "explore", description: "C1", prompt: "c1" }),
              { cwd, sessionId: "s-c", agentId: "main" }
            )
          ),
          Effect.runPromise(
            tool.executeWithHooks(
              JSON.stringify({ subagent_type: "explore", description: "C2", prompt: "c2" }),
              { cwd, sessionId: "s-c", agentId: "main" }
            )
          )
        ])
        expect(r1.ok).toBe(true)
        expect(r2.ok).toBe(true)
        expect(peakInFlight).toBe(2)
      }
    )

    it("cancels an aborted queued subagent promptly without deadlocking or leaking the slot permit", async () => {
      const homeDir = makeTempDir("psionic-14784-abort-home-")
      const cwd = makeTempDir("psionic-14784-abort-cwd-")
      const registry = new SubagentRegistry()

      const holderStarted = makeDeferred<void>()
      const releaseHolder = makeDeferred<void>()
      const executedPrompts: Array<string> = []

      const tool = createSubagentTool({
        getEndpoint: () => PQ4A_8093,
        getCatalog: () => [],
        getMode: () => "local",
        getBaseTools: () => createDefaultWorkspaceTools(),
        getCwd: () => cwd,
        getHomeDir: () => homeDir,
        getDepth: () => 0,
        registry,
        createChildSession: () => ({
          streamTurn: (prompt) =>
            Stream.unwrap(
              Effect.promise(async () => {
                executedPrompts.push(prompt)
                if (prompt === "holder-1") {
                  holderStarted.resolve()
                  await releaseHolder.promise
                }
                return Stream.make(
                  ChatTurnEvent.cases.Done.make({ text: `done:${prompt}`, reasoning: "" })
                )
              })
            )
        })
      })

      // 1. Holder acquires the single slot
      const p1 = Effect.runPromise(
        tool.executeWithHooks(
          JSON.stringify({ subagent_type: "explore", description: "Holder 1", prompt: "holder-1" }),
          { cwd, sessionId: "s-abort", agentId: "main" }
        )
      )
      await holderStarted.promise

      // 2. Second subagent queues behind holder, then its AbortSignal fires
      const abort2 = new AbortController()
      const p2 = Effect.runPromise(
        tool.executeWithHooks(
          JSON.stringify({ subagent_type: "explore", description: "Queued 2", prompt: "queued-2" }),
          { cwd, sessionId: "s-abort", agentId: "main" },
          { signal: abort2.signal }
        )
      )

      // 3. Third subagent queues behind second
      const p3 = Effect.runPromise(
        tool.executeWithHooks(
          JSON.stringify({ subagent_type: "explore", description: "Queued 3", prompt: "queued-3" }),
          { cwd, sessionId: "s-abort", agentId: "main" }
        )
      )

      await sleepMs(20)
      expect(localEndpointSlotGate.getBucketStats(PQ4A_8093.baseUrl)).toEqual({
        inUse: 1,
        queued: 2
      })

      // Abort subagent #2 while holder #1 is still running: #2 must reject/finish promptly
      abort2.abort("cancelled_while_queued")
      const res2 = await p2
      expect(res2.ok).toBe(false)
      expect(res2.content).toContain("aborted while waiting for local endpoint slot")
      expect(localEndpointSlotGate.getBucketStats(PQ4A_8093.baseUrl)).toEqual({
        inUse: 1,
        queued: 1
      })

      // Now release holder #1: subagent #3 must acquire the slot and succeed cleanly
      releaseHolder.resolve()
      const [res1, res3] = await Promise.all([p1, p3])
      expect(res1.ok).toBe(true)
      expect(res3.ok).toBe(true)
      expect(executedPrompts).toEqual(["holder-1", "queued-3"])
      expect(localEndpointSlotGate.getBucketStats(PQ4A_8093.baseUrl)).toEqual({
        inUse: 0,
        queued: 0
      })
    })
  })

  describe("3. ChatSession defers `agent` tool calls until stream complete on single-slot local endpoints", () => {
    it("defers read-only `agent` (`explore`) until Done on single-slot local PQ4A while still allowing non-LLM `read` speculatively", async () => {
      const homeDir = makeTempDir("psionic-14784-session-home-")
      const cwd = makeTempDir("psionic-14784-session-cwd-")

      let chunk2EmittedAt = 0
      const readStartedAtByPath = new Map<string, number>()
      let agentStartedAt = 0

      const fakeReadTool: WorkspaceTool = {
        name: "read",
        description: "Fake read tool",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"]
        },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "README.md",
        executeRaw: (rawArgs) =>
          Effect.promise(async () => {
            const parsed = JSON.parse(rawArgs || "{}") as { readonly path?: string }
            readStartedAtByPath.set(parsed.path ?? "unknown", performance.now())
            await sleepMs(10)
            return { ok: true, preview: "1 line", content: "# README\n" }
          })
      }

      const fakeAgentTool: WorkspaceTool = {
        name: AGENT_TOOL_NAME,
        description: "Fake agent tool",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: {
            description: { type: "string" },
            prompt: { type: "string" },
            subagent_type: { type: "string" }
          },
          required: ["description", "prompt"]
        },
        readOnly: false,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: (input) =>
          typeof input === "object" &&
          input !== null &&
          (input as { readonly subagent_type?: unknown }).subagent_type === "explore",
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "explore: inspect repo",
        executeRaw: () =>
          Effect.promise(async () => {
            agentStartedAt = performance.now()
            return { ok: true, preview: "1 tool", content: "<subagent_result>ok</subagent_result>" }
          })
      }

      let round = 0
      const mockFetch: typeof fetch = async () => {
        round += 1
        if (round === 1) {
          // OpenAI SSE emits ToolCallReady for index 0 (`read`) when index 1 (`agent`) starts,
          // and ToolCallReady for index 1 (`agent`) when index 2 (`read`) starts — BEFORE chunk 2 / finish_reason!
          return createChunkedSseResponse([
            {
              lines: [
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_read_1",
                            type: "function",
                            function: { name: "read", arguments: '{"path":"README.md"}' }
                          }
                        ]
                      }
                    }
                  ]
                })}`,
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 1,
                            id: "call_agent_1",
                            type: "function",
                            function: {
                              name: "agent",
                              arguments:
                                '{"subagent_type":"explore","description":"Inspect repo","prompt":"Check files"}'
                            }
                          }
                        ]
                      }
                    }
                  ]
                })}`,
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 2,
                            id: "call_read_2",
                            type: "function",
                            function: { name: "read", arguments: '{"path":"package.json"}' }
                          }
                        ]
                      }
                    }
                  ]
                })}`
              ]
            },
            {
              delayBeforeMs: 70,
              onBeforeEmit: () => {
                chunk2EmittedAt = performance.now()
              },
              lines: [
                `data: ${JSON.stringify({
                  choices: [{ delta: {}, finish_reason: "tool_calls" }]
                })}`,
                "data: [DONE]"
              ]
            }
          ])
        }
        return createChunkedSseResponse([
          {
            lines: [
              `data: ${JSON.stringify({
                choices: [{ delta: { content: "All done." }, finish_reason: "stop" }]
              })}`,
              "data: [DONE]"
            ]
          }
        ])
      }

      const session = new ChatSession(
        PQ4A_8093,
        undefined,
        [],
        "local",
        undefined,
        [fakeReadTool, fakeAgentTool],
        cwd,
        undefined,
        {
          homeDir,
          enableSubagents: false,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      try {
        await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Inspect repo with explore subagent", {
              fetchImpl: mockFetch
            })
          )
        )

        const firstReadStartedAt = readStartedAtByPath.get("README.md") ?? 0
        expect(chunk2EmittedAt).toBeGreaterThan(0)
        expect(firstReadStartedAt).toBeGreaterThan(0)
        expect(agentStartedAt).toBeGreaterThan(0)
        // `read` (`README.md`) ran speculatively mid-stream BEFORE chunk 2 / Done arrived
        expect(firstReadStartedAt).toBeLessThan(chunk2EmittedAt)
        // `agent` (`explore`) was DEFERRED until after chunk 2 / Done arrived on single-slot local PQ4A!
        expect(agentStartedAt).toBeGreaterThanOrEqual(chunk2EmittedAt)
      } finally {
        session.disposeLsp()
      }
    })

    it("still allows speculative mid-stream read-only `agent` (`explore`) on multi-slot / non-single-slot endpoints", async () => {
      const homeDir = makeTempDir("psionic-14784-multi-session-home-")
      const cwd = makeTempDir("psionic-14784-multi-session-cwd-")

      let chunk2EmittedAt = 0
      let agentStartedAt = 0

      const fakeAgentTool: WorkspaceTool = {
        name: AGENT_TOOL_NAME,
        description: "Fake agent tool",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: {
            description: { type: "string" },
            prompt: { type: "string" },
            subagent_type: { type: "string" }
          },
          required: ["description", "prompt"]
        },
        readOnly: false,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: (input) =>
          typeof input === "object" &&
          input !== null &&
          (input as { readonly subagent_type?: unknown }).subagent_type === "explore",
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "explore: inspect repo",
        executeRaw: () =>
          Effect.promise(async () => {
            agentStartedAt = performance.now()
            return { ok: true, preview: "1 tool", content: "<subagent_result>ok</subagent_result>" }
          })
      }

      const fakeReadTool: WorkspaceTool = {
        name: "read",
        description: "Fake read tool",
        origin: "builtin",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"]
        },
        readOnly: true,
        concurrencySafe: true,
        destructive: false,
        isEnabled: () => true,
        isReadOnly: () => true,
        isConcurrencySafe: () => true,
        isDestructive: () => false,
        summarizeArgs: () => "README.md",
        executeRaw: () => Effect.succeed({ ok: true, preview: "1 line", content: "# README\n" })
      }

      let round = 0
      const mockFetch: typeof fetch = async () => {
        round += 1
        if (round === 1) {
          return createChunkedSseResponse([
            {
              lines: [
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_agent_spec",
                            type: "function",
                            function: {
                              name: "agent",
                              arguments:
                                '{"subagent_type":"explore","description":"Inspect repo","prompt":"Check files"}'
                            }
                          }
                        ]
                      }
                    }
                  ]
                })}`,
                `data: ${JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 1,
                            id: "call_read_tail",
                            type: "function",
                            function: { name: "read", arguments: '{"path":"README.md"}' }
                          }
                        ]
                      }
                    }
                  ]
                })}`
              ]
            },
            {
              delayBeforeMs: 70,
              onBeforeEmit: () => {
                chunk2EmittedAt = performance.now()
              },
              lines: [
                `data: ${JSON.stringify({
                  choices: [{ delta: {}, finish_reason: "tool_calls" }]
                })}`,
                "data: [DONE]"
              ]
            }
          ])
        }
        return createChunkedSseResponse([
          {
            lines: [
              `data: ${JSON.stringify({
                choices: [{ delta: { content: "All done." }, finish_reason: "stop" }]
              })}`,
              "data: [DONE]"
            ]
          }
        ])
      }

      const multiSlotEndpoint: ChatEndpoint = { ...PQ4A_8093, maxSlots: 2 }
      const session = new ChatSession(
        multiSlotEndpoint,
        undefined,
        [],
        "local",
        undefined,
        [fakeAgentTool, fakeReadTool],
        cwd,
        undefined,
        {
          homeDir,
          enableSubagents: false,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false
        }
      )

      try {
        await Effect.runPromise(
          Stream.runCollect(
            session.streamTurn("Inspect repo on multi-slot server", {
              fetchImpl: mockFetch
            })
          )
        )

        expect(chunk2EmittedAt).toBeGreaterThan(0)
        expect(agentStartedAt).toBeGreaterThan(0)
        // On a multi-slot server (`maxSlots: 2`), read-only `agent` (`explore`) can still run speculatively mid-stream
        expect(agentStartedAt).toBeLessThan(chunk2EmittedAt)
      } finally {
        session.disposeLsp()
      }
    })
  })
})
