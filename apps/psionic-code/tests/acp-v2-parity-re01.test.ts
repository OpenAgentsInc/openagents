import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import { afterEach, describe, expect, it } from "vitest"
import {
  ACP_ERROR_CODES,
  ACP_EXTENSION_METHODS,
  AcpProtocolError,
  AcpSchemaV1,
  AcpSchemaV2,
  asciiSafeLabel,
  makeAcpClient,
  makeMemoryAcpTransportPair,
  supportsSessionSteering,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { ChatSession, type ChatEndpoint } from "../src/index.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const localMockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

function makeLocalMockSession(cwd: string, model?: string): ChatSession {
  return new ChatSession(
    {
      ...localMockEndpoint,
      ...(model ? { model } : {})
    },
    undefined,
    [],
    "local",
    undefined,
    undefined,
    cwd,
    undefined,
    {
      permissionMode: "auto",
      decisionSettings: { enabled: false },
      trustedWorkspace: true,
      headless: true,
      loadSettingsPermissions: false
    }
  )
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("RE-01 (#14900) — psi acp v1/v2 wire parity, stopReason refusal fix, ASCII labels, cwd check & _session/steering", () => {
  it("negotiates protocolVersion 1 cleanly and decodes InitializeResponse, NewSessionResponse, and blocking PromptResponse against SchemaV1", async () => {
    const tmpDir = makeTempDir("psionic-re01-v1-")
    const mockFetch: typeof fetch = async () =>
      makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Hello from ACP v1" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 40, completion_tokens: 12 }
        })
      ])

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const updates: Array<AcpSessionUpdateEnvelope> = []

          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            fetchImpl: mockFetch,
            createSession: ({ cwd, model }) => makeLocalMockSession(cwd, model)
          })

          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => updates.push(ev)
          })

          const initRes = yield* client.initialize(
            {
              protocolVersion: 1,
              clientInfo: { name: "zed-v1", version: "1.30.0" }
            },
            { mode: 1 }
          )

          expect(initRes.protocolVersion).toBe(1)
          expect(initRes.generation).toBe(1)
          expect(supportsSessionSteering(initRes)).toBe(true)

          const strictInit = Schema.decodeUnknownSync(AcpSchemaV1.InitializeResponse, {
            onExcessProperty: "error"
          })(initRes.raw)
          expect(strictInit.protocolVersion).toBe(1)
          expect(strictInit.agentCapabilities?.loadSession).toBe(true)
          expect(strictInit.agentCapabilities?.promptCapabilities).toEqual({
            image: false,
            audio: false,
            embeddedContext: true
          })
          expect(strictInit.agentCapabilities?.mcpCapabilities).toEqual({
            http: true,
            sse: false,
            acp: false
          })

          const sessionRes = yield* client.session.new({ cwd: tmpDir })
          Schema.decodeUnknownSync(AcpSchemaV1.NewSessionResponse, {
            onExcessProperty: "error"
          })(sessionRes.raw)
          expect(sessionRes.modes).toBeDefined()

          const promptRes = yield* client.session.prompt({
            sessionId: sessionRes.sessionId,
            prompt: [{ type: "text", text: "Ping v1" }]
          })
          const strictPrompt = Schema.decodeUnknownSync(AcpSchemaV1.PromptResponse, {
            onExcessProperty: "error"
          })(promptRes.raw)
          expect(strictPrompt.stopReason).toBe("end_turn")
          expect(strictPrompt.usage?.totalTokens).toBe(52)
          expect(
            updates.some(
              (u) =>
                u.update.sessionUpdate === "agent_message_chunk" &&
                (u.update["content"] as { text?: string })?.text === "Hello from ACP v1"
            )
          ).toBe(true)
        })
      )
    )
  })

  it("negotiates protocolVersion 2 with strict {} capability structs, returns immediate { messageId } receipt, enforces busy guard + idempotencyKey, and supports async session/cancel", async () => {
    const tmpDir = makeTempDir("psionic-re01-v2-")
    let releaseSlowTurn: (() => void) | undefined
    let firstChunkSent: (() => void) | undefined

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string; content: string }>
      }
      const promptText =
        [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? ""

      if (promptText.includes("HOLD_OPEN")) {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Thinking...", content: "First chunk " } }] })}\n\n`
              )
            )
            firstChunkSent?.()
            releaseSlowTurn = () => {
              try {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ choices: [{ delta: { content: "done." }, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 10 } })}\n\n`
                  )
                )
                controller.enqueue(encoder.encode("data: [DONE]\n\n"))
                controller.close()
              } catch {
                // Closed on cancel
              }
            }
            init?.signal?.addEventListener(
              "abort",
              () => {
                try {
                  controller.error(new DOMException("Aborted", "AbortError"))
                } catch {
                  // Ignore
                }
              },
              { once: true }
            )
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Fast v2 reply" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 20, completion_tokens: 5 }
        })
      ])
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const rawNotifications: Array<unknown> = []

          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            fetchImpl: mockFetch,
            createSession: ({ cwd, model }) => makeLocalMockSession(cwd, model)
          })

          const client = yield* makeAcpClient(pair.client)
          client.rpc.addNotificationListener((n) => {
            if (n.method === "session/update") {
              rawNotifications.push(n.params)
            }
          })

          // Unsupported version 0 fails with -32022
          const unsupportedErr = yield* Effect.flip(
            client.rpc.request("initialize", {
              protocolVersion: 0,
              info: { name: "bad", version: "0.0.1" }
            })
          )
          expect(unsupportedErr).toBeInstanceOf(AcpProtocolError)
          expect((unsupportedErr as AcpProtocolError).code).toBe(
            ACP_ERROR_CODES.UNSUPPORTED_PROTOCOL_VERSION
          )

          // Requesting protocolVersion >= 2 negotiates 2 with strict SchemaV2 InitializeResponse
          const initRes = yield* client.initialize(
            {
              protocolVersion: 3,
              clientInfo: { name: "zed-v2", version: "1.35.0" }
            },
            { mode: 2 }
          )
          expect(initRes.protocolVersion).toBe(2)
          expect(initRes.generation).toBe(2)
          expect(supportsSessionSteering(initRes)).toBe(true)

          const strictV2Init = Schema.decodeUnknownSync(AcpSchemaV2.InitializeResponse, {
            onExcessProperty: "error"
          })(initRes.raw)
          expect(strictV2Init.capabilities?.session?.prompt).toEqual({ embeddedContext: {} })
          expect(strictV2Init.capabilities?.session?.mcp).toEqual({ stdio: {}, http: {} })

          const created = yield* client.session.new({ cwd: tmpDir })
          Schema.decodeUnknownSync(AcpSchemaV2.NewSessionResponse, {
            onExcessProperty: "error"
          })(created.raw)

          // 1. Slow v2 prompt returns { messageId } receipt immediately BEFORE turn completes!
          const chunkReady = yield* Deferred.make<void>()
          firstChunkSent = () => {
            Deferred.doneUnsafe(chunkReady, Exit.void)
          }
          const idleReached = yield* Deferred.make<Record<string, unknown>>()
          const detachIdle = client.onSessionUpdate((ev) => {
            if (
              ev.sessionId === created.sessionId &&
              ev.update.sessionUpdate === "state_update" &&
              ev.update["state"] === "idle"
            ) {
              Deferred.doneUnsafe(idleReached, Exit.succeed(ev.update))
            }
          })

          const receipt = yield* client.session.prompt({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "HOLD_OPEN turn 1" }],
            idempotencyKey: "idem-turn-1"
          })

          // Strict SchemaV2.PromptResponse: ONLY { messageId } (no blocking stopReason!)
          const strictReceipt = Schema.decodeUnknownSync(AcpSchemaV2.PromptResponse, {
            onExcessProperty: "error"
          })(receipt.raw)
          expect(strictReceipt.messageId).toMatch(/^msg_/)
          expect(receipt.stopReason).toBeUndefined()

          // Retrying same idempotencyKey returns identical { messageId } without error
          const duplicateReceipt = yield* client.session.prompt({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "HOLD_OPEN turn 1" }],
            idempotencyKey: "idem-turn-1"
          })
          expect(duplicateReceipt.messageId).toBe(strictReceipt.messageId)

          // Overlapping non-steered prompt on busy session is rejected cleanly
          const busyErr = yield* Effect.flip(
            client.session.prompt({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "overlapping prompt without steer" }]
            })
          )
          expect(busyErr).toBeInstanceOf(AcpProtocolError)
          expect((busyErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_REQUEST)

          // session/status reports running while turn is in flight
          const runningStatus = yield* client.request("session/status", {
            sessionId: created.sessionId
          })
          const decodedRunningStatus = Schema.decodeUnknownSync(AcpSchemaV2.SessionStatusResponse, {
            onExcessProperty: "error"
          })(runningStatus)
          expect(decodedRunningStatus.state).toEqual({ state: "running" })

          yield* Deferred.await(chunkReady)
          releaseSlowTurn?.()

          const terminalIdle = yield* Deferred.await(idleReached)
          detachIdle()
          expect(terminalIdle["stopReason"]).toBe("end_turn")

          // Every emitted notification decodes against AcpSchemaV2.UpdateSessionNotification
          expect(rawNotifications.length).toBeGreaterThanOrEqual(4)
          for (const rawNotif of rawNotifications) {
            Schema.decodeUnknownSync(AcpSchemaV2.UpdateSessionNotification)(rawNotif)
          }

          // 2. Mid-turn session/cancel on an in-flight async v2 turn transitions cleanly to cancelled
          const cancelChunkReady = yield* Deferred.make<void>()
          firstChunkSent = () => {
            Deferred.doneUnsafe(cancelChunkReady, Exit.void)
          }
          const cancelIdle = yield* Deferred.make<Record<string, unknown>>()
          const detachCancelIdle = client.onSessionUpdate((ev) => {
            if (
              ev.sessionId === created.sessionId &&
              ev.update.sessionUpdate === "state_update" &&
              ev.update["state"] === "idle"
            ) {
              Deferred.doneUnsafe(cancelIdle, Exit.succeed(ev.update))
            }
          })

          const cancelReceipt = yield* client.session.prompt({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "HOLD_OPEN cancel me" }]
          })
          expect(cancelReceipt.messageId).toMatch(/^msg_/)

          yield* Deferred.await(cancelChunkReady)
          yield* client.session.cancel({ sessionId: created.sessionId })

          const cancelledTerminal = yield* Deferred.await(cancelIdle)
          detachCancelIdle()
          expect(cancelledTerminal["stopReason"]).toBe("cancelled")
        })
      )
    )
  })

  it("reserves stopReason 'refusal' strictly for explicit content_filter refusals and never emits fake refusal on runtime turn_error (v1 & v2)", async () => {
    const tmpDir = makeTempDir("psionic-re01-refusal-")

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string; content: string }>
      }
      const promptText =
        [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? ""

      if (promptText.includes("TRIGGER_CONTENT_FILTER")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "content_policy_violation",
              message: "Response blocked by content_filter safety policy"
            }
          }),
          {
            status: 400,
            headers: { "content-type": "application/json" }
          }
        )
      }

      return new Response(JSON.stringify({ error: { message: "Upstream runtime request failed" } }), {
        status: 400,
        headers: { "content-type": "application/json" }
      })
    }

    // 1. ACP v1: runtime turn_error -> JSON-RPC internalError (-32603) with ZERO stopReason: "refusal"
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const updates: Array<AcpSessionUpdateEnvelope> = []

          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            fetchImpl: mockFetch,
            createSession: ({ cwd, model }) => makeLocalMockSession(cwd, model)
          })
          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => updates.push(ev)
          })

          yield* client.initialize({ protocolVersion: 1 }, { mode: 1 })
          const s1 = yield* client.session.new({ cwd: tmpDir })

          const err = yield* Effect.flip(
            client.session.prompt({
              sessionId: s1.sessionId,
              prompt: [{ type: "text", text: "Trigger HTTP 500 runtime failure" }]
            })
          )
          expect(err).toBeInstanceOf(AcpProtocolError)
          expect((err as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INTERNAL_ERROR)
          expect(
            updates.some(
              (u) => u.update.sessionUpdate === "state_update" && u.update["stopReason"] === "refusal"
            )
          ).toBe(false)
          expect(
            updates.some(
              (u) =>
                u.update.sessionUpdate === "state_update" &&
                u.update["state"] === "idle" &&
                u.update["stopReason"] === "error"
            )
          ).toBe(true)

          // Genuine content_filter refusal -> resolves with stopReason: "refusal"
          const refusalRes = yield* client.session.prompt({
            sessionId: s1.sessionId,
            prompt: [{ type: "text", text: "TRIGGER_CONTENT_FILTER" }]
          })
          expect(refusalRes.stopReason).toBe("refusal")
        })
      )
    )

    // 2. ACP v2: runtime turn_error -> state_update { state: "idle", stopReason: "error" } (zero fake "refusal")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const updates: Array<AcpSessionUpdateEnvelope> = []

          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            fetchImpl: mockFetch,
            createSession: ({ cwd, model }) => makeLocalMockSession(cwd, model)
          })
          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => updates.push(ev)
          })

          yield* client.initialize({ protocolVersion: 2 }, { mode: 2 })
          const s2 = yield* client.session.new({ cwd: tmpDir })

          const errOutcome = yield* client.session.promptUntilIdle({
            sessionId: s2.sessionId,
            prompt: [{ type: "text", text: "Trigger HTTP 500 runtime failure" }]
          })
          expect(errOutcome.messageId).toMatch(/^msg_/)
          expect(errOutcome.stopReason).toBe("error")
          expect(errOutcome.error?.["code"]).toBe(ACP_ERROR_CODES.INTERNAL_ERROR)
          expect(
            updates.some(
              (u) => u.update.sessionUpdate === "state_update" && u.update["stopReason"] === "refusal"
            )
          ).toBe(false)

          const refusalOutcome = yield* client.session.promptUntilIdle({
            sessionId: s2.sessionId,
            prompt: [{ type: "text", text: "TRIGGER_CONTENT_FILTER" }]
          })
          expect(refusalOutcome.stopReason).toBe("refusal")
        })
      )
    )
  })

  it("validates session/new cwd upfront, sanitizes non-ASCII labels, injects mid-turn _session/steering (erroring when idle), and replays session/load via fromSeq without duplicate chunks", async () => {
    const tmpDir = makeTempDir("psionic-re01-steer-replay-")
    const sampleFile = path.join(tmpDir, "not-a-dir.txt")
    fs.writeFileSync(sampleFile, "hello\n", "utf8")

    let releaseFirstTurn: (() => void) | undefined
    let firstTurnStarted: (() => void) | undefined
    const seenUserMessages: Array<string> = []

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string; content: string }>
      }
      const promptText =
        [...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? ""
      seenUserMessages.push(promptText)

      if (promptText.includes("STEERABLE_TURN_1")) {
        const encoder = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: "Turn1-partA " } }] })}\n\n`
              )
            )
            firstTurnStarted?.()
            releaseFirstTurn = () => {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "Turn1-partB." }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 8 } })}\n\n`
                )
              )
              controller.enqueue(encoder.encode("data: [DONE]\n\n"))
              controller.close()
            }
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }

      return makeSseResponse([
        JSON.stringify({
          choices: [
            {
              delta: { content: `SteeredAck:${promptText}` },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 25, completion_tokens: 10 }
        })
      ])
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const streamedChunks: Array<string> = []

          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            model: "local/pq4a—fast…",
            fetchImpl: mockFetch,
            createSession: ({ cwd, model }) => makeLocalMockSession(cwd, model)
          })

          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => {
              if (ev.update.sessionUpdate === "agent_message_chunk") {
                const text = (ev.update["content"] as { text?: string } | undefined)?.text
                if (text) streamedChunks.push(text)
              }
            }
          })

          yield* client.initialize({ protocolVersion: 2 }, { mode: 2 })

          // 1. Pre-spawn cwd validation: missing directory & file path both fail with invalidParams (-32602)
          const missingDirErr = yield* Effect.flip(
            client.session.new({ cwd: path.join(tmpDir, "does-not-exist-dir") })
          )
          expect(missingDirErr).toBeInstanceOf(AcpProtocolError)
          expect((missingDirErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

          const fileAsCwdErr = yield* Effect.flip(client.session.new({ cwd: sampleFile }))
          expect(fileAsCwdErr).toBeInstanceOf(AcpProtocolError)
          expect((fileAsCwdErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)

          // 2. Valid session/new + ASCII-safe option labels
          const created = yield* client.session.new({ cwd: tmpDir })
          for (const opt of created.configOptions) {
            expect(Buffer.byteLength(opt.name, "utf8")).toBe(opt.name.length)
            for (const item of opt.options ?? []) {
              const rec = item as { name?: string; description?: string }
              if (rec.name) expect(Buffer.byteLength(rec.name, "utf8")).toBe(rec.name.length)
              if (rec.description) {
                expect(Buffer.byteLength(rec.description, "utf8")).toBe(rec.description.length)
              }
            }
          }

          // 3. _session/steering when idle returns clear INVALID_REQUEST error
          const idleSteerErr = yield* Effect.flip(
            client.request(ACP_EXTENSION_METHODS.session_steering, {
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "Too early" }]
            })
          )
          expect(idleSteerErr).toBeInstanceOf(AcpProtocolError)
          expect((idleSteerErr as AcpProtocolError).code).toBe(ACP_ERROR_CODES.INVALID_REQUEST)
          expect((idleSteerErr as AcpProtocolError).message).toContain("no active turn")

          // 4. Mid-turn _session/steering while turn 1 is active keeps turn alive through steered follow-up
          const turnStartedGate = yield* Deferred.make<void>()
          firstTurnStarted = () => {
            Deferred.doneUnsafe(turnStartedGate, Exit.void)
          }

          const promptFiber = yield* Effect.forkChild(
            client.session.promptUntilIdle({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "STEERABLE_TURN_1" }]
            })
          )

          yield* Deferred.await(turnStartedGate)

          const steerAck = (yield* client.request(ACP_EXTENSION_METHODS.session_steering, {
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Switch focus to tests" }]
          })) as { accepted: boolean; queued: boolean; messageId: string }
          expect(steerAck.accepted).toBe(true)
          expect(steerAck.messageId).toMatch(/^msg_steer_/)

          // Now allow turn 1 stream to finish; SessionHost drains the steer into turn 2 before idle!
          releaseFirstTurn?.()

          const settled = yield* Fiber.join(promptFiber)
          expect(settled.stopReason).toBe("end_turn")
          expect(streamedChunks.join("")).toContain("Turn1-partA Turn1-partB.")
          expect(streamedChunks.join("")).toContain("SteeredAck:Switch focus to tests")

          // 5. Reconnect cursor replay via session/load with fromSeq (zero duplicate chunks)
          const replayedPass1: Array<Record<string, unknown>> = []
          const detachReplay1 = client.onSessionUpdate((ev) => {
            if (ev.update["_meta"] && (ev.update["_meta"] as { replay?: boolean }).replay) {
              replayedPass1.push(ev.update)
            }
          })
          const load1 = (yield* client.request("session/load", {
            sessionId: created.sessionId,
            cwd: tmpDir
          })) as { _meta: { latestSeq: number; nextSeq: number } }
          detachReplay1()

          expect(replayedPass1.length).toBeGreaterThanOrEqual(4)
          expect(load1._meta.nextSeq).toBe(load1._meta.latestSeq + 1)

          // Reconnect immediately at nextSeq with no new turns -> 0 duplicate chunks!
          const replayedEmpty: Array<Record<string, unknown>> = []
          const detachReplayEmpty = client.onSessionUpdate((ev) => {
            if (ev.update["_meta"] && (ev.update["_meta"] as { replay?: boolean }).replay) {
              replayedEmpty.push(ev.update)
            }
          })
          yield* client.request("session/load", {
            sessionId: created.sessionId,
            cwd: tmpDir,
            fromSeq: load1._meta.nextSeq
          })
          detachReplayEmpty()
          expect(replayedEmpty).toEqual([])

          // Run one more turn, then replay strictly from load1._meta.nextSeq -> ONLY new turn chunks!
          yield* client.session.promptUntilIdle({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Post-reconnect turn" }]
          })

          const replayedDelta: Array<Record<string, unknown>> = []
          const detachReplayDelta = client.onSessionUpdate((ev) => {
            if (ev.update["_meta"] && (ev.update["_meta"] as { replay?: boolean }).replay) {
              replayedDelta.push(ev.update)
            }
          })
          yield* client.request("session/load", {
            sessionId: created.sessionId,
            cwd: tmpDir,
            fromSeq: load1._meta.nextSeq
          })
          detachReplayDelta()

          const replayedTexts = replayedDelta
            .filter((u) => u["sessionUpdate"] === "agent_message_chunk")
            .map((u) => (u["content"] as { text?: string })?.text ?? "")
            .join("")
          expect(replayedTexts).toContain("SteeredAck:Post-reconnect turn")
          expect(replayedTexts).not.toContain("Turn1-partA")
        })
      )
    )
  })

  it("passes live child-process `psionic-code acp` stdio round-trip with strict SchemaV2 wire frames", async () => {
    const tmpDir = makeTempDir("psionic-re01-stdio-")
    const cliEntry = path.resolve(import.meta.dirname, "../src/cli.ts")
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", cliEntry, "acp", "--cwd", tmpDir, "--trust-workspace"],
      {
        cwd: tmpDir,
        stdio: ["pipe", "pipe", "pipe"]
      }
    )

    let stderrBuf = ""
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (c: string) => {
      stderrBuf += c
    })

    let stdoutBuf = ""
    const waiters = new Map<number, (frame: Record<string, unknown>) => void>()
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdoutBuf += chunk
      let nl = stdoutBuf.indexOf("\n")
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).trim()
        stdoutBuf = stdoutBuf.slice(nl + 1)
        if (line.length > 0) {
          const parsed = JSON.parse(line) as Record<string, unknown>
          if (typeof parsed["id"] === "number") {
            const w = waiters.get(parsed["id"])
            if (w) {
              waiters.delete(parsed["id"])
              w(parsed)
            }
          }
        }
        nl = stdoutBuf.indexOf("\n")
      }
    })

    const sendRpc = (
      id: number,
      method: string,
      params: Record<string, unknown>
    ): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id)
          reject(new Error(`ACP child timeout id=${id} (${method}). stderr=${stderrBuf}`))
        }, 10_000)
        waiters.set(id, (frame) => {
          clearTimeout(timer)
          resolve(frame)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
      })

    try {
      const initFrame = await sendRpc(1, "initialize", {
        protocolVersion: 2,
        info: { name: "zed-e2e", version: "1.35.0" }
      })
      const decodedInit = Schema.decodeUnknownSync(AcpSchemaV2.InitializeResponse, {
        onExcessProperty: "error"
      })(initFrame["result"])
      expect(decodedInit.protocolVersion).toBe(2)

      const optsFrame = await sendRpc(2, "session/options", { cwd: tmpDir })
      Schema.decodeUnknownSync(AcpSchemaV2.SessionOptionsResponse, {
        onExcessProperty: "error"
      })(optsFrame["result"])

      const badCwdFrame = await sendRpc(3, "session/new", {
        cwd: path.join(tmpDir, "missing-subdir")
      })
      expect((badCwdFrame["error"] as { code: number }).code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
    } finally {
      child.stdin.end()
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL")
          } catch {
            // ignore
          }
          resolve()
        }, 3_000)
        child.once("exit", () => {
          clearTimeout(killTimer)
          resolve()
        })
      })
    }
  }, 15_000)

  propTest(
    "PBT: asciiSafeLabel exported from modes/acp.ts preserves ASCII strings and eliminates multi-byte UTF-8 hazards",
    property(
      gen.string({ minLength: 0, maxLength: 40 }),
      gen.constantFrom("", " — ", " – ", "…", " ‘quote’ ", " “smart” ", " • "),
      (base, sep, cx) => {
        const combined = `${base}${sep}${base}`
        const sanitized = asciiSafeLabel(combined)
        cx.collect(sep.length === 0 ? "plain" : "punctuated")
        expect(Buffer.byteLength(sanitized, "utf8")).toBe(sanitized.length)
        expect(asciiSafeLabel(sanitized)).toBe(sanitized)
      }
    )
  )
})
