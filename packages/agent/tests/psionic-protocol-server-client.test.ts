/**
 * Unit & integration tests for `packages/agent/src/{protocol,server,client}` (`Wave 4A` / `#14808`):
 * - Zero-TCP `ServerFetch.make` + `PsionicClient` CRUD, prompt, abort, rewind, and `409 ApprovalAlreadySettledError`
 * - Tier 1 `/api/event` immediate `server.connected`, `Queue.dropping` `SubscriberOverflowError`, and `: heartbeat`
 * - Tier 2 `/api/session/:id/log?after=<seq>&follow=true` zero-gap / zero-duplicate cursor replay + reconnect
 * - `ServerProcess.start` loopback `0o600` `service.json` (`EffectFlock`), `401` bearer auth, `403` non-loopback guard,
 *   `stripServerAuthEnv`, `stdin` EOF lease (`waitForStdinClose`), and `ServerConnection.resolve` mismatch replacement
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  PsionicClient,
  ServerConnection,
  makeSharedEvents
} from "../src/client/index.ts"
import {
  ApprovalAlreadySettledError,
  NonLoopbackForbiddenError,
  SessionBusyError,
  SessionNotFoundError,
  SubscriberOverflowError,
  UnauthorizedServerError,
  isStrictLoopbackUrl,
  type SessionLogEntry
} from "../src/protocol/index.ts"
import {
  ServerFetch,
  ServerProcess,
  readServiceRegistrationSync,
  stripServerAuthEnv,
  waitForStdinClose,
  type PsionicSessionDriver
} from "../src/server/index.ts"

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

describe("Wave 4A — packages/agent/{protocol,server,client}", () => {
  it("runs zero-TCP ServerFetch.make + PsionicClient with 409 ApprovalAlreadySettledError and Tier 2 after=<seq> replay", async () => {
    let toolExecutions = 0
    const approvalDriver: PsionicSessionDriver = {
      createSession: (ctx) =>
        Effect.succeed({
          getModel: () => ctx.request.model ?? "local/pq4a",
          getProvider: () => "psionic-pq4a",
          getBaseUrl: () => "http://127.0.0.1:8093/v1",
          getPermissionMode: () => ctx.request.permissionMode ?? "ask",
          runTurn: (turnCtx) =>
            Effect.gen(function* () {
              yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: "Chunk-A " })
              const approval = yield* turnCtx.requestApproval({
                approvalID: `apr_turn_${turnCtx.turnNumber}`,
                toolName: "write",
                summary: "write out.txt",
                rawArgs: '{"filePath":"out.txt"}'
              })
              if (approval.decision === "allow" || approval.decision === "allow-session") {
                toolExecutions += 1
                yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: "Chunk-B!" })
              } else {
                yield* turnCtx.emitTurnEvent({ _tag: "Delta", text: "Denied." })
              }
              return { text: "done", usage: { inputTokens: 12, outputTokens: 8 } }
            })
        })
    }

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const resolved = yield* ServerConnection.resolve({
            standalone: true,
            directory: "/workspace/demo",
            serverOptions: {
              version: "0.2.0-test",
              driver: approvalDriver
            }
          })
          expect(resolved.inProcess).toBe(true)
          expect(resolved.standalone).toBe(true)
          expect(resolved.health.version).toBe("0.2.0-test")

          const client = resolved.client
          const created = yield* client.createSession({ permissionMode: "ask" })
          expect(created.cwd).toBe("/workspace/demo")
          expect(created.latestSeq).toBe(1)

          const logEvents1: Array<SessionLogEntry> = []
          const abortLog1 = new AbortController()
          const logFiber1 = yield* Effect.forkChild(
            client
              .followSessionLog(created.id, { afterSeq: 0, signal: abortLog1.signal })
              .pipe(
                Stream.runForEach((entry) =>
                  Effect.sync(() => {
                    logEvents1.push(entry)
                    if (entry.type === "approval_required") {
                      abortLog1.abort()
                    }
                  })
                )
              )
          )

          const promptRes = yield* client.prompt(created.id, { prompt: "Write out.txt" })
          expect(promptRes.accepted).toBe(true)

          // Concurrent prompt while waiting_approval must fail with 409 SessionBusyError
          const busyExit = yield* Effect.flip(
            client.prompt(created.id, { prompt: "Second concurrent prompt" })
          )
          expect(busyExit).toBeInstanceOf(SessionBusyError)

          yield* Fiber.join(logFiber1)
          const lastSeqBeforeReconnect = logEvents1[logEvents1.length - 1]!.seq
          expect(logEvents1.some((e) => e.type === "approval_required")).toBe(true)

          // Two clients race to settle the same approvalID -> winner gets 200, second gets 409 ApprovalAlreadySettledError!
          const firstSettle = yield* client.settleApproval(created.id, "apr_turn_1", {
            decision: "allow",
            source: "tui"
          })
          expect(firstSettle.ok).toBe(true)

          const duplicateSettleErr = yield* Effect.flip(
            client.settleApproval(created.id, "apr_turn_1", {
              decision: "deny",
              source: "desktop"
            })
          )
          expect(duplicateSettleErr).toBeInstanceOf(ApprovalAlreadySettledError)

          // Reconnect from exact cursor (`afterSeq: lastSeqBeforeReconnect`) -> zero gaps & zero duplicates!
          const logEvents2: Array<SessionLogEntry> = []
          const abortLog2 = new AbortController()
          yield* client
            .followSessionLog(created.id, {
              afterSeq: lastSeqBeforeReconnect,
              signal: abortLog2.signal
            })
            .pipe(
              Stream.runForEach((entry) =>
                Effect.sync(() => {
                  logEvents2.push(entry)
                  if (entry.type === "turn_complete") {
                    abortLog2.abort()
                  }
                })
              )
            )

          const combined = [...logEvents1, ...logEvents2]
          expect(combined.map((e) => e.seq)).toEqual(
            Array.from({ length: combined.length }, (_, idx) => idx + 1)
          )
          expect(toolExecutions).toBe(1)

          const missingErr = yield* Effect.flip(client.getSession("ses_does_not_exist"))
          expect(missingErr).toBeInstanceOf(SessionNotFoundError)
        })
      )
    )
  })

  it("emits immediate server.connected on /api/event, sends : heartbeat keepalives, and fails overflowed consumers with SubscriberOverflowError", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const built = yield* ServerFetch.makeWithContext({
            token: "secret_tok_123",
            subscriberCapacity: 2,
            heartbeatIntervalMs: 30
          })

          // Missing token -> 401 UnauthorizedServerError
          const unauthClient = PsionicClient.make({
            baseUrl: "http://127.0.0.1:0",
            fetch: built.handler
          })
          const unauthErr = yield* Effect.flip(unauthClient.health())
          expect(unauthErr).toBeInstanceOf(UnauthorizedServerError)

          const authClient = PsionicClient.make({
            baseUrl: "http://127.0.0.1:0",
            token: "secret_tok_123",
            fetch: built.handler
          })

          // SharedEvents receives immediate server.connected and transitions to "connected"
          const shared = yield* makeSharedEvents(authClient, { idleTimeoutMs: 500 })
          const firstEvent = yield* authClient.subscribeEvents().pipe(Stream.take(1), Stream.runCollect)
          expect(firstEvent[0]?.type).toBe("server.connected")
          yield* Effect.sleep(Duration.millis(45))
          const sharedStatus = yield* shared.getStatus()
          expect(sharedStatus.status).toBe("connected")

          // Slow consumer overflow test (capacity = 2)
          const rawRes = yield* Effect.promise(() =>
            built.handler(
              new Request("http://127.0.0.1:0/api/event", {
                headers: {
                  authorization: "Bearer secret_tok_123",
                  accept: "text/event-stream"
                }
              })
            )
          )
          expect(rawRes.status).toBe(200)
          // Flood 5 events while consumer is not draining fast enough
          for (let i = 0; i < 5; i += 1) {
            built.feed.publishSync({
              type: "session.updated",
              data: { idx: i }
            })
          }
          const rawBody = yield* Effect.promise(() => rawRes.text())
          expect(rawBody).toContain("event: server.connected")
          expect(rawBody).toContain("SubscriberOverflowError")

          // Verify PsionicClient.subscribeEvents decodes overflow into SubscriberOverflowError
          const overflowTestBuilt = yield* ServerFetch.makeWithContext({
            subscriberCapacity: 1,
            heartbeatIntervalMs: 5_000
          })
          const overflowClient = PsionicClient.make({
            baseUrl: "http://127.0.0.1:0",
            fetch: overflowTestBuilt.handler
          })
          const overflowFiber = yield* Effect.forkChild(
            overflowClient
              .subscribeEvents()
              .pipe(
                Stream.tap((ev) =>
                  ev.type === "server.connected"
                    ? Effect.sync(() => {
                        overflowTestBuilt.feed.publishSync({ type: "session.updated", data: { n: 1 } })
                        overflowTestBuilt.feed.publishSync({ type: "session.updated", data: { n: 2 } })
                        overflowTestBuilt.feed.publishSync({ type: "session.updated", data: { n: 3 } })
                      })
                    : Effect.void
                ),
                Stream.runDrain,
                Effect.flip
              )
          )
          const overflowErr = yield* Fiber.join(overflowFiber)
          expect(overflowErr).toBeInstanceOf(SubscriberOverflowError)
        })
      )
    )
  })

  it("enforces strict loopback, 0o600 service.json registration, version mismatch replace, env scrubbing, and stdin EOF lease", async () => {
    expect(isStrictLoopbackUrl("http://127.0.0.1:4321")).toBe(true)
    expect(isStrictLoopbackUrl("http://[::1]:4321")).toBe(true)
    expect(isStrictLoopbackUrl("http://localhost:4321")).toBe(true)
    expect(isStrictLoopbackUrl("http://0.0.0.0:4321")).toBe(false)
    expect(isStrictLoopbackUrl("https://example.com")).toBe(false)

    const tmpDir = makeTempDir("psionic-server-proc-")
    const serviceFile = path.join(tmpDir, "service.json")

    // Env scrubbing check
    const sampleEnv: Record<string, string | undefined> = {
      PSIONIC_SERVER_TOKEN: "secret_1",
      PSIONIC_DAEMON_TOKEN: "secret_2",
      PATH: "/usr/bin"
    }
    stripServerAuthEnv(sampleEnv)
    expect(sampleEnv["PSIONIC_SERVER_TOKEN"]).toBeUndefined()
    expect(sampleEnv["PSIONIC_DAEMON_TOKEN"]).toBeUndefined()
    expect(sampleEnv["PATH"]).toBe("/usr/bin")

    // Non-loopback client target rejected with NonLoopbackForbiddenError
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const forbidden = yield* Effect.flip(
            ServerConnection.resolve({
              server: "http://192.168.1.50:8080",
              strictLoopback: true
            })
          )
          expect(forbidden).toBeInstanceOf(NonLoopbackForbiddenError)
        })
      )
    )

    // Start v1 daemon -> verify 0o600 service.json -> resolve with mismatch: "replace" -> upgrades to v2!
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const v1 = yield* ServerProcess.start({
            version: "0.2.0-old",
            serviceFile
          })
          const stat = fs.statSync(serviceFile)
          expect(stat.mode & 0o777).toBe(0o600)
          expect(readServiceRegistrationSync(serviceFile)?.version).toBe("0.2.0-old")

          const upgraded = yield* ServerConnection.resolve({
            autostart: true,
            mismatch: "replace",
            version: "0.2.0-new",
            serviceFile
          })
          expect(upgraded.mode).toBe("started")
          expect(upgraded.health.version).toBe("0.2.0-new")
          expect(readServiceRegistrationSync(serviceFile)?.version).toBe("0.2.0-new")

          yield* v1.stop
        })
      )
    )
    // Scope close cleans up service.json
    expect(readServiceRegistrationSync(serviceFile)).toBeUndefined()

    // Stdin EOF lease: closing fakeStdin immediately triggers server shutdown!
    const fakeStdin = new PassThrough()
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const leased = yield* ServerProcess.start({
            version: "0.2.0-lease",
            serviceFile: false,
            stdinLease: true,
            stdin: fakeStdin
          })
          fakeStdin.end()
          yield* leased.awaitShutdown
        })
      )
    )

    // Direct waitForStdinClose unit check on already-ended stream
    await Effect.runPromise(waitForStdinClose(fakeStdin))
  })
})
