import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import type { ChildProcess } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Deferred, Duration, Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { parseArgs } from "../standalone/desktop-host-bridge/constants-and-env.ts"
import {
  createDesktopJsonRpcLineTransport,
  killDesktopChildGracefullyEffect
} from "../standalone/desktop-host-bridge/provider-loopback.ts"
import {
  runConvexRelayEffect,
  type ConvexRelayClient
} from "../standalone/desktop-host-bridge/relay-convex.ts"
import { runHttpLongPollRelayEffect } from "../standalone/desktop-host-bridge/relay-http.ts"

const makeMockChildProcess = () => {
  const emitter = new EventEmitter() as unknown as ChildProcess & {
    readonly sentSignals: Array<string>
    readonly stdin: PassThrough
    readonly stdout: PassThrough
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    killed: boolean
  }
  const sentSignals: Array<string> = []
  Object.assign(emitter, {
    sentSignals,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    exitCode: null,
    signalCode: null,
    killed: false,
    kill: (sig?: NodeJS.Signals | number) => {
      sentSignals.push(String(sig ?? "SIGTERM"))
      return true
    }
  })
  return emitter
}

const yieldMicrotask = Effect.callback<void>((resume) => {
  queueMicrotask(() => resume(Effect.void))
  return Effect.void
})

const waitForTestClockSleepDeltaMs = Effect.gen(function* () {
  for (let i = 0; i < 500; i++) {
    yield* Effect.yieldNow
    const state = yield* TestClock.testClockWith((tc) => Effect.succeed(tc.stateUnsafe()))
    if (state.sleeps.length > 0) {
      return state.sleeps[0]![0] - state.timestamp
    }
    yield* yieldMicrotask
  }
  return -1
})

describe("DesktopHostBridge Effect v4 & TestClock determinism (#14545)", () => {
  it("runConvexRelayEffect times out initial auth deterministically under TestClock and closes client", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-auth-"))
    let closed = false

    const client: ConvexRelayClient<string> = {
      setAuth: (_fetchToken, _onChange) => {
        // Deliberately never invoke onChange to trigger authTimeoutMs
      },
      mutation: async () => ({}),
      onUpdate: () => () => undefined,
      close: async () => {
        closed = true
      }
    }

    try {
      const opts = parseArgs([
        "--origin",
        "http://127.0.0.1:1",
        "--token",
        "tok_test",
        "--workspace",
        tmpRoot,
        "--once"
      ])

      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            runConvexRelayEffect({
              opts,
              syncAuth: {
                token: "jwt_initial",
                expiresAtMs: Date.now() + 600_000,
                convexUrl: "https://test.convex.cloud"
              },
              hostId: "host_auth_timeout",
              realRoots: [fs.realpathSync(tmpRoot)],
              generation: 1,
              createClientImpl: () => client,
              makeFunctionRefImpl: (name) => name,
              authTimeoutMs: 5_000
            })
          )
          yield* Effect.yieldNow
          yield* TestClock.adjust(Duration.millis(5_000))
          return yield* Fiber.join(fiber)
        }).pipe(Effect.provide(TestClock.layer()))
      )

      expect(outcome).toEqual({ started: false, reason: "convex_auth_failed" })
      expect(closed).toBe(true)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("runConvexRelayEffect drives periodic heartbeats under TestClock and cleans up on interrupt", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-hb-"))
    let heartbeatCount = 0
    let unsubscribed = false
    let revoked = false
    let closed = false

    const readyDeferred = Effect.runSync(Deferred.make<void>())
    const hb1Deferred = Effect.runSync(Deferred.make<void>())
    const hb2Deferred = Effect.runSync(Deferred.make<void>())

    const client: ConvexRelayClient<string> = {
      setAuth: (_fetchToken, onChange) => {
        onChange?.(true)
      },
      mutation: async (fnRef) => {
        if (fnRef === "desktop:registerHost") return { epoch: 1 }
        if (fnRef === "desktop:issueGrant") return { grantId: "grant_1", epoch: 1 }
        if (fnRef === "desktop:heartbeatHost") {
          heartbeatCount += 1
          if (heartbeatCount === 1) Deferred.doneUnsafe(hb1Deferred, Exit.void)
          if (heartbeatCount === 2) Deferred.doneUnsafe(hb2Deferred, Exit.void)
          return { epoch: heartbeatCount >= 2 ? 2 : 1 }
        }
        if (fnRef === "desktop:revokeHost") {
          revoked = true
          return { ok: true }
        }
        return {}
      },
      onUpdate: () => {
        Deferred.doneUnsafe(readyDeferred, Exit.void)
        return () => {
          unsubscribed = true
        }
      },
      close: async () => {
        closed = true
      }
    }

    try {
      const opts = {
        ...parseArgs([
          "--origin",
          "http://127.0.0.1:1",
          "--token",
          "tok_test",
          "--workspace",
          tmpRoot
        ]),
        heartbeatMs: 1_000
      }

      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            runConvexRelayEffect({
              opts,
              syncAuth: {
                token: "jwt_initial",
                expiresAtMs: 9_999_999_999,
                convexUrl: "https://test.convex.cloud"
              },
              hostId: "host_hb_test",
              realRoots: [fs.realpathSync(tmpRoot)],
              generation: 1,
              createClientImpl: () => client,
              makeFunctionRefImpl: (name) => name
            })
          )
          // Wait until registration + subscription are live and heartbeat fiber is sleeping
          yield* Deferred.await(readyDeferred)
          const hbDelay1 = yield* waitForTestClockSleepDeltaMs
          expect(hbDelay1).toBe(1_000)
          expect(heartbeatCount).toBe(0)

          yield* TestClock.adjust(Duration.millis(1_000))
          yield* Deferred.await(hb1Deferred)
          expect(heartbeatCount).toBe(1)

          const hbDelay2 = yield* waitForTestClockSleepDeltaMs
          expect(hbDelay2).toBe(1_000)
          yield* TestClock.adjust(Duration.millis(1_000))
          yield* Deferred.await(hb2Deferred)
          expect(heartbeatCount).toBe(2)

          yield* Fiber.interrupt(fiber)
        }).pipe(Effect.provide(TestClock.layer()))
      )

      expect(unsubscribed).toBe(true)
      expect(revoked).toBe(true)
      expect(closed).toBe(true)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("runHttpLongPollRelayEffect backs off on poll errors deterministically under TestClock and recovers", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-http-"))
    const realRoot = fs.realpathSync(tmpRoot)
    let pollAttempts = 0
    const postedResults: Array<Record<string, unknown>> = []

    const poll1Deferred = Effect.runSync(Deferred.make<void>())
    const poll2Deferred = Effect.runSync(Deferred.make<void>())
    const resultPostedDeferred = Effect.runSync(Deferred.make<void>())

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/api/desktop/hosts/register")) {
        return new Response(JSON.stringify({ host: { id: "host_http_1", epoch: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/grants")) {
        return new Response(JSON.stringify({ grant: { id: "grant_http_1", epoch: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/local-discovered")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/poll")) {
        pollAttempts += 1
        if (pollAttempts === 1) {
          Deferred.doneUnsafe(poll1Deferred, Exit.void)
          return new Response(JSON.stringify({ error: "transient_503" }), {
            status: 503,
            headers: { "content-type": "application/json" }
          })
        }
        if (pollAttempts === 2) {
          Deferred.doneUnsafe(poll2Deferred, Exit.void)
          return new Response(JSON.stringify({ error: "transient_503" }), {
            status: 503,
            headers: { "content-type": "application/json" }
          })
        }
        if (pollAttempts === 3) {
          return new Response(
            JSON.stringify({
              epoch: 1,
              request: {
                requestId: "req_recovered",
                grantId: "grant_http_1",
                epoch: 1,
                cwd: realRoot,
                command: "echo recovered"
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ error: "post_recovery_pause" }), {
          status: 503,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.includes("/results/")) {
        postedResults.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        Deferred.doneUnsafe(resultPostedDeferred, Exit.void)
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    try {
      const opts = {
        ...parseArgs([
          "--origin",
          "http://127.0.0.1:9999",
          "--token",
          "tok_http",
          "--workspace",
          tmpRoot
        ]),
        heartbeatMs: 60_000
      }

      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            runHttpLongPollRelayEffect({
              opts,
              hostId: "host_http_1",
              realRoots: [realRoot],
              generation: 1,
              fetchImpl: mockFetch,
              runCommandImpl: async () => ({
                status: "completed",
                exitCode: 0,
                signal: null,
                stdout: "recovered\n",
                stderr: "",
                truncated: false,
                durationMs: 2
              })
            })
          )
          // First poll fails -> enters 1_000ms backoff sleep
          yield* Deferred.await(poll1Deferred)
          const backoff1 = yield* waitForTestClockSleepDeltaMs
          expect(backoff1).toBe(1_000)
          expect(pollAttempts).toBe(1)

          // Advance 1_000ms -> second poll fails -> enters 2_000ms backoff sleep
          yield* TestClock.adjust(Duration.millis(1_000))
          yield* Deferred.await(poll2Deferred)
          const backoff2 = yield* waitForTestClockSleepDeltaMs
          expect(backoff2).toBe(2_000)
          expect(pollAttempts).toBe(2)

          // Advance 2_000ms -> third poll succeeds, executes command, resets backoff to 1_000ms, then pauses on 4th poll 503
          yield* TestClock.adjust(Duration.millis(2_000))
          yield* Deferred.await(resultPostedDeferred)
          const backoffAfterRecovery = yield* waitForTestClockSleepDeltaMs
          expect(backoffAfterRecovery).toBe(1_000)
          expect(pollAttempts).toBeGreaterThanOrEqual(3)
          expect(postedResults).toHaveLength(1)
          expect(postedResults[0]?.["stdout"]).toBe("recovered\n")

          yield* Fiber.interrupt(fiber)
        }).pipe(Effect.provide(TestClock.layer()))
      )
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it("killDesktopChildGracefullyEffect escalates SIGINT -> SIGTERM -> SIGKILL deterministically under TestClock", async () => {
    const stubbornChild = makeMockChildProcess()

    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(killDesktopChildGracefullyEffect(stubbornChild))
        yield* Effect.yieldNow
        expect(stubbornChild.sentSignals).toEqual(["SIGINT"])

        yield* TestClock.adjust(Duration.millis(250))
        yield* Effect.yieldNow
        expect(stubbornChild.sentSignals).toEqual(["SIGINT", "SIGTERM"])

        yield* TestClock.adjust(Duration.millis(1_250))
        yield* Effect.yieldNow
        expect(stubbornChild.sentSignals).toEqual(["SIGINT", "SIGTERM", "SIGKILL"])

        yield* TestClock.adjust(Duration.millis(500))
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
      }).pipe(Effect.provide(TestClock.layer()))
    )

    // When child exits early after SIGINT, SIGTERM/SIGKILL are never sent
    const politeChild = makeMockChildProcess()
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(killDesktopChildGracefullyEffect(politeChild))
        yield* Effect.yieldNow
        expect(politeChild.sentSignals).toEqual(["SIGINT"])
        politeChild.exitCode = 0
        politeChild.emit("exit", 0, null)
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        yield* TestClock.adjust(Duration.millis(2_000))
        expect(politeChild.sentSignals).toEqual(["SIGINT"])
      }).pipe(Effect.provide(TestClock.layer()))
    )
  })

  it("createDesktopJsonRpcLineTransport resolves matching responses and fails pending requests cleanly", async () => {
    const child = makeMockChildProcess()
    const incoming: Array<Record<string, unknown>> = []
    const transport = createDesktopJsonRpcLineTransport(child, (msg) => incoming.push(msg), 5_000)

    const writtenLines: Array<string> = []
    child.stdin.setEncoding("utf8")
    child.stdin.on("data", (chunk: string) => {
      writtenLines.push(chunk)
    })

    const reqPromise = transport.sendRequest("ping", { hello: "world" })
    const sent = JSON.parse(writtenLines.join("").trim()) as { id: number; method: string }
    expect(sent.method).toBe("ping")

    child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: sent.id, result: { pong: true } })}\n`)
    const resp = await reqPromise
    expect(resp["result"]).toEqual({ pong: true })

    const failedPromise = transport.sendRequest("never_answers")
    transport.failAllPending("child exited")
    await expect(failedPromise).rejects.toThrow("child exited")
  })
})
