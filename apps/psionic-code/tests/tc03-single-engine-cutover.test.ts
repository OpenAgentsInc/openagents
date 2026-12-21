import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  CompactionServiceNode,
  EngineTurnEvent,
  HookRunnerNode,
  InferenceProviderRegistryNode,
  PermissionServiceNode,
  SessionEventBusNode,
  SessionRunnerNode,
  StreamingToolExecutorNode,
  SubagentService,
  SubagentServiceNode,
  TaskRuntimeNode,
  ToolPipelineNode,
  TurnContextBuilderNode,
  TurnLoopService,
  TurnLoopServiceNode,
  TurnSnapshotsNode,
  TurnStepExecutorNode,
  makeSubagentService,
  makeTurnLoopService,
  type CapabilityProvenanceItem,
  type SubagentServiceShape,
  type TurnLoopServiceShape
} from "@openagentsinc/agent/psionic-engine/index.ts"
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"

const TURN_LOOP_NODE_DEPS = [
  SessionEventBusNode,
  SessionRunnerNode,
  InferenceProviderRegistryNode,
  TurnContextBuilderNode,
  ToolPipelineNode,
  TurnStepExecutorNode,
  StreamingToolExecutorNode,
  CompactionServiceNode,
  TurnSnapshotsNode,
  PermissionServiceNode,
  HookRunnerNode,
  TaskRuntimeNode
] as const

const SUBAGENT_NODE_DEPS = [
  TurnLoopServiceNode,
  InferenceProviderRegistryNode,
  PermissionServiceNode,
  TaskRuntimeNode
] as const

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function buildOpenAiSseResponse(chunks: ReadonlyArray<Record<string, unknown>>): Response {
  const lines = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")
  return new Response(`${lines}data: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeTextSseResponse(
  text: string,
  usage: { readonly prompt_tokens: number; readonly completion_tokens: number }
): Response {
  return buildOpenAiSseResponse([
    {
      id: "chatcmpl-tc03-text",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }]
    },
    {
      id: "chatcmpl-tc03-text",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: {
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.prompt_tokens + usage.completion_tokens
      }
    }
  ])
}

function makeToolCallSseResponse(
  callId: string,
  toolName: string,
  argsObj: Record<string, unknown>,
  usage: { readonly prompt_tokens: number; readonly completion_tokens: number }
): Response {
  return buildOpenAiSseResponse([
    {
      id: `chatcmpl-${callId}`,
      object: "chat.completion.chunk",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name: toolName, arguments: JSON.stringify(argsObj) }
              }
            ]
          },
          finish_reason: null
        }
      ]
    },
    {
      id: `chatcmpl-${callId}`,
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: {
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.prompt_tokens + usage.completion_tokens
      }
    }
  ])
}

function walkTsFiles(dir: string): Array<string> {
  const out: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full))
    } else if (entry.isFile() && full.endsWith(".ts")) {
      out.push(full)
    }
  }
  return out.sort()
}

describe("TC-03 (#14956): Single PsionicEngine TurnLoopService & SubagentService Cutover", () => {
  it("executes headless (-p) and interactive TUI ChatSession.streamTurn through TurnLoopService and projects Done provenance + usage", async () => {
    const cwd = makeTempDir("tc03-cwd-")
    const homeDir = makeTempDir("tc03-home-")
    fs.writeFileSync(path.join(cwd, "sample.txt"), "hello-from-tc03-engine\n", "utf8")

    const endpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18991/v1",
      model: "mock-tc03"
    }

    const injectedProvenanceItem: CapabilityProvenanceItem = {
      kind: "tool",
      pillLabel: "tool:tc03-engine-probe",
      capabilityId: "tc03-engine-probe"
    }

    const observedStreamCalls: Array<{
      readonly sessionId: string
      readonly turnNumber: number
      readonly hasSessionDriver: boolean
      readonly emittedDone: boolean
    }> = []

    const turnLoopSpyReplacement = TurnLoopServiceNode.replace(
      makeLocationNode({
        service: TurnLoopService,
        layer: Layer.effect(
          TurnLoopService,
          Effect.gen(function* () {
            const base = yield* makeTurnLoopService()
            const instrumented: TurnLoopServiceShape = {
              runTurn: (input) => base.runTurn(input),
              streamTurn: (input) => {
                let sawDone = false
                return base.streamTurn(input).pipe(
                  Stream.map((ev) => {
                    if (EngineTurnEvent.guards.Done(ev)) {
                      sawDone = true
                      const mergedProvenance: ReadonlyArray<CapabilityProvenanceItem> = [
                        ...(ev.capabilityProvenance ?? []).filter(
                          (item) => item.kind !== "weights-only"
                        ),
                        injectedProvenanceItem
                      ]
                      return EngineTurnEvent.cases.Done.make({
                        ...ev,
                        capabilityProvenance: mergedProvenance
                      })
                    }
                    return ev
                  }),
                  Stream.ensuring(
                    Effect.sync(() => {
                      observedStreamCalls.push({
                        sessionId: input.sessionId,
                        turnNumber: input.turnNumber,
                        hasSessionDriver: input.sessionDriver !== undefined,
                        emittedDone: sawDone
                      })
                    })
                  )
                )
              }
            }
            return instrumented
          })
        ),
        deps: TURN_LOOP_NODE_DEPS
      })
    )

    // 1. Headless (-p) session turn with multi-round read tool call
    let headlessFetchRound = 0
    const headlessFetch: typeof fetch = async () => {
      headlessFetchRound += 1
      if (headlessFetchRound === 1) {
        return makeToolCallSseResponse(
          "call_tc03_read_1",
          "read",
          { filePath: "sample.txt" },
          { prompt_tokens: 120, completion_tokens: 25 }
        )
      }
      return makeTextSseResponse("Read sample.txt via TurnLoopService.", {
        prompt_tokens: 165,
        completion_tokens: 18
      })
    }

    const transcript = createSessionTranscript({
      cwd,
      homeDir,
      endpoint
    })!

    const headlessSession = new ChatSession(
      endpoint,
      "You are a concise assistant.",
      [],
      "local",
      undefined,
      undefined,
      cwd,
      transcript,
      {
        homeDir,
        headless: true,
        persistGoal: false,
        enableMemory: false,
        decisionSettings: { enabled: false },
        engineReplacements: [turnLoopSpyReplacement]
      }
    )

    try {
      const headlessEvents = await Effect.runPromise(
        Stream.runCollect(
          headlessSession.streamTurn("Read sample.txt and summarize.", {
            fetchImpl: headlessFetch
          })
        )
      )
      const doneEvents = [...headlessEvents].filter(ChatTurnEvent.guards.Done)
      expect(doneEvents).toHaveLength(1)
      const doneEv = doneEvents[0]!
      expect(doneEv.text).toBe("Read sample.txt via TurnLoopService.")
      expect(doneEv.usage).toMatchObject({
        inputTokens: 285,
        outputTokens: 43
      })
      expect(doneEv.capabilityProvenance).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "tool",
            pillLabel: "tool:tc03-engine-probe",
            capabilityId: "tc03-engine-probe"
          })
        ])
      )
      expect(headlessSession.getLastTurnCapabilityProvenance()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "tool",
            pillLabel: "tool:tc03-engine-probe",
            capabilityId: "tc03-engine-probe"
          })
        ])
      )
      expect(headlessSession.getStats()).toEqual({
        turns: 1,
        totalInputTokens: 285,
        totalOutputTokens: 43
      })

      transcript.flushSync()
      const persistedRaw = fs.readFileSync(transcript.filePath, "utf8")
      expect(persistedRaw).toContain("tool:tc03-engine-probe")
    } finally {
      await headlessSession.disposeTasks()
    }

    expect(observedStreamCalls).toHaveLength(1)
    expect(observedStreamCalls[0]).toMatchObject({
      turnNumber: 1,
      hasSessionDriver: true,
      emittedDone: true
    })

    // 2. Interactive TUI session (headless: false) turn
    const interactiveSession = new ChatSession(
      endpoint,
      "You are a concise interactive assistant.",
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      {
        homeDir,
        headless: false,
        persistGoal: false,
        enableMemory: false,
        decisionSettings: { enabled: false },
        engineReplacements: [turnLoopSpyReplacement]
      }
    )

    try {
      const tuiEvents = await Effect.runPromise(
        Stream.runCollect(
          interactiveSession.streamTurn("Say hi from interactive TUI.", {
            fetchImpl: async () =>
              makeTextSseResponse("Interactive TUI turn via TurnLoopService.", {
                prompt_tokens: 90,
                completion_tokens: 12
              })
          })
        )
      )
      const tuiDone = [...tuiEvents].find(ChatTurnEvent.guards.Done)
      expect(tuiDone).toBeDefined()
      expect(tuiDone?.text).toBe("Interactive TUI turn via TurnLoopService.")
      expect(tuiDone?.capabilityProvenance).toEqual(
        expect.arrayContaining([expect.objectContaining({ capabilityId: "tc03-engine-probe" })])
      )
    } finally {
      await interactiveSession.disposeTasks()
    }

    expect(observedStreamCalls).toHaveLength(2)
    expect(observedStreamCalls[1]).toMatchObject({
      turnNumber: 1,
      hasSessionDriver: true,
      emittedDone: true
    })
  })

  it("routes ChatSession subagent delegation through SubagentService AND executes child turns via TurnLoopService", async () => {
    const cwd = makeTempDir("tc03-subagent-cwd-")
    const homeDir = makeTempDir("tc03-subagent-home-")
    fs.writeFileSync(path.join(cwd, "notes.md"), "subagent-fact-42\n", "utf8")

    const endpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18992/v1",
      model: "mock-tc03-subagent"
    }

    const turnLoopSessions: Array<string> = []
    const subagentInvocations: Array<{
      readonly parentSessionId: string
      readonly subagentType: string
      readonly description: string
    }> = []

    const turnLoopSpy = TurnLoopServiceNode.replace(
      makeLocationNode({
        service: TurnLoopService,
        layer: Layer.effect(
          TurnLoopService,
          Effect.gen(function* () {
            const base = yield* makeTurnLoopService()
            return {
              runTurn: (input) => base.runTurn(input),
              streamTurn: (input) => {
                turnLoopSessions.push(input.sessionId)
                return base.streamTurn(input)
              }
            } satisfies TurnLoopServiceShape
          })
        ),
        deps: TURN_LOOP_NODE_DEPS
      })
    )

    const subagentSpy = SubagentServiceNode.replace(
      makeLocationNode({
        service: SubagentService,
        layer: Layer.effect(
          SubagentService,
          Effect.gen(function* () {
            const base = yield* makeSubagentService()
            return {
              ...base,
              runSubagent: (input) => {
                subagentInvocations.push({
                  parentSessionId: input.parentSessionId,
                  subagentType: input.agent,
                  description: input.description ?? ""
                })
                return base.runSubagent(input)
              }
            } satisfies SubagentServiceShape
          })
        ),
        deps: SUBAGENT_NODE_DEPS
      })
    )

    let requestIndex = 0
    const delegatedFetch: typeof fetch = async () => {
      requestIndex += 1
      if (requestIndex === 1) {
        // Parent round 1 -> delegate to explore subagent
        return makeToolCallSseResponse(
          "call_tc03_agent_1",
          "agent",
          {
            description: "Inspect notes",
            prompt: "Read notes.md and return the fact.",
            subagent_type: "explore"
          },
          { prompt_tokens: 150, completion_tokens: 35 }
        )
      }
      if (requestIndex === 2) {
        // Child subagent turn -> returns answer
        return makeTextSseResponse("Found subagent-fact-42 in notes.md.", {
          prompt_tokens: 80,
          completion_tokens: 14
        })
      }
      // Parent round 2 -> final answer synthesizing child result
      return makeTextSseResponse("Parent confirmed subagent-fact-42.", {
        prompt_tokens: 210,
        completion_tokens: 16
      })
    }

    const parentSession = new ChatSession(
      endpoint,
      "You coordinate exploration.",
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      {
        homeDir,
        headless: false,
        persistGoal: false,
        enableMemory: false,
        decisionSettings: { enabled: false },
        engineReplacements: [turnLoopSpy, subagentSpy]
      }
    )

    try {
      const events = await Effect.runPromise(
        Stream.runCollect(
          parentSession.streamTurn("Delegate to explore notes.md.", {
            fetchImpl: delegatedFetch
          })
        )
      )
      const done = [...events].find(ChatTurnEvent.guards.Done)
      expect(done?.text).toBe("Parent confirmed subagent-fact-42.")
    } finally {
      await parentSession.disposeTasks()
    }

    expect(subagentInvocations).toHaveLength(1)
    expect(subagentInvocations[0]).toMatchObject({
      parentSessionId: parentSession.getSessionId(),
      subagentType: "explore",
      description: "Inspect notes"
    })
    // Both parent turn and child subagent turn ran through TurnLoopService!
    expect(turnLoopSessions.length).toBeGreaterThanOrEqual(2)
    expect(new Set(turnLoopSessions).size).toBeGreaterThanOrEqual(2)
  })

  it("enforces zero mechanical *Part*.ts chunks, zero runtimeBindings globals, zero agentEnvRuntime/syncPersistenceRuntime calls, and strict LOC + AST budgets", async () => {
    const { analyzeSourceFileAst } = (await import(
      pathToFileURL(path.join(REPO_ROOT, "scripts/ci/check-thin-core.mjs")).href
    )) as {
      readonly analyzeSourceFileAst: (
        relPath: string,
        content: string
      ) => {
        readonly directRunCalls: ReadonlyArray<unknown>
        readonly runWithCalls: ReadonlyArray<unknown>
        readonly managedRuntimeCalls: ReadonlyArray<unknown>
        readonly runMainCalls: ReadonlyArray<unknown>
      }
    }
    const chatDir = path.join(REPO_ROOT, "apps/psionic-code/src/chat")
    const engineDir = path.join(REPO_ROOT, "packages/agent/src/psionic-engine")

    const allChatFiles = walkTsFiles(chatDir)
    const allEngineFiles = walkTsFiles(engineDir)

    // 1. Zero numbered *Part*.ts chunks or runtimeBindings.ts anywhere in chat/ or psionic-engine/
    const numberedOrBindingFiles = [...allChatFiles, ...allEngineFiles]
      .map((f) => path.relative(REPO_ROOT, f))
      .filter((rel) => /(?:Part\d+\.ts$|runtimeBindings\.ts$)/.test(rel))
    expect(numberedOrBindingFiles).toEqual([])

    const workerAChatPrefixes = [
      "apps/psionic-code/src/chat/commandRegistry.ts",
      "apps/psionic-code/src/chat/commands/",
      "apps/psionic-code/src/chat/localPsionic",
      "apps/psionic-code/src/chat/atif"
    ]
    const ownedChatFiles = allChatFiles.filter((full) => {
      const rel = path.relative(REPO_ROOT, full)
      return !workerAChatPrefixes.some((p) => rel.startsWith(p))
    })

    const ownedEngineSubdirs = [
      "compaction",
      "providers",
      "transcript",
      "subagent",
      "context",
      "rsi",
      "responses",
      "turn"
    ]
    const ownedEngineFiles = [
      path.join(engineDir, "TurnLoopService.ts"),
      path.join(engineDir, "SubagentService.ts"),
      path.join(engineDir, "SessionRunner.ts"),
      path.join(engineDir, "StreamingToolExecutor.ts"),
      path.join(engineDir, "index.ts"),
      ...ownedEngineSubdirs.flatMap((sub) => walkTsFiles(path.join(engineDir, sub)))
    ].filter((full) => !full.endsWith(".test.ts"))

    const runtimeEscapeMatches: Array<string> = []
    const globalBindingMatches: Array<string> = []
    const astRunnerViolations: Array<string> = []
    const oversizedFiles: Array<string> = []

    for (const full of [...ownedChatFiles, ...ownedEngineFiles]) {
      const rel = path.relative(REPO_ROOT, full)
      const content = fs.readFileSync(full, "utf8")
      const lineCount = content.split("\n").length - 1

      const limit = rel.includes("packages/agent/src/psionic-engine/compaction/") ? 800 : 1_500
      if (lineCount > limit) {
        oversizedFiles.push(`${rel} (${lineCount} > ${limit})`)
      }

      if (/\b(?:agentEnvRuntime|syncPersistenceRuntime)\b/.test(content)) {
        runtimeEscapeMatches.push(rel)
      }
      if (
        /\b(?:registerProviderRuntimeBindings|registerCompactionRuntimeBindings)\b/.test(content)
      ) {
        globalBindingMatches.push(rel)
      }

      // Note: analyzeSourceFileAst signature is strictly (relPath, content)!
      const ast = analyzeSourceFileAst(rel, content)
      const allowedRunWith =
        rel === "packages/agent/src/psionic-engine/StreamingToolExecutor.ts" ? 2 : 0
      if (
        ast.directRunCalls.length > 0 ||
        ast.runWithCalls.length > allowedRunWith ||
        ast.managedRuntimeCalls.length > 0 ||
        ast.runMainCalls.length > 0
      ) {
        astRunnerViolations.push(
          `${rel}: direct=${ast.directRunCalls.length} runWith=${ast.runWithCalls.length} managed=${ast.managedRuntimeCalls.length}`
        )
      }
    }

    expect(runtimeEscapeMatches).toEqual([])
    expect(globalBindingMatches).toEqual([])
    expect(astRunnerViolations).toEqual([])
    expect(oversizedFiles).toEqual([])

    const totalChatLines = allChatFiles.reduce(
      (acc, full) => acc + (fs.readFileSync(full, "utf8").split("\n").length - 1),
      0
    )
    expect(totalChatLines).toBeLessThanOrEqual(35_000)
  })
})
