/**
 * Effect 4 model-based concurrency test for `@openagentsinc/effect-acp` bidirectional JSON-RPC 2.0.
 *
 * Drives two real `makeAcpRpcConnection` endpoints over `makeMemoryAcpTransportPair()` on an
 * `EffectHostScheduler`, exercising overlapping client->agent requests, bidirectional agent->client
 * permission requests, FIFO notifications, and fiber-interruption `$/cancel_request` propagation.
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  makeAcpRpcConnection,
  type AcpRpcConnection,
  type AcpTransport,
  type JsonRpcMessage
} from "./src/rpc.ts"
import { makeMemoryAcpTransportPair } from "./src/transports/index.ts"

export type RpcAction =
  | { readonly op: "echo"; readonly seq: number; readonly delayMs: number }
  | { readonly op: "reversePerm"; readonly callSeq: number }
  | { readonly op: "notify"; readonly seq: number }
  | { readonly op: "cancelSlow"; readonly seq: number }

export type RpcReply =
  | { readonly op: "echo"; readonly seq: number; readonly echoed: number }
  | { readonly op: "reversePerm"; readonly callSeq: number; readonly optionId: string }
  | { readonly op: "notify"; readonly seq: number }
  | { readonly op: "cancelSlow"; readonly seq: number; readonly interrupted: boolean }

export interface RpcSnapshot {
  readonly notificationsReceived: readonly number[]
  readonly activeSlowHandlers: number
  readonly agentCancelledCount: number
  readonly reversePermCount: number
}

interface RpcRef {
  nextSeq: number
  expectedNotifications: number[]
  expectedCancels: number
  expectedReversePerms: number
}

class AcpRpcHarness {
  readonly sched: EffectHostScheduler
  private readonly dropCancel: boolean
  private scope!: Scope.Closeable
  private clientRpc!: AcpRpcConnection
  private agentRpc!: AcpRpcConnection
  private readonly notifications: number[] = []
  private activeSlowHandlers = 0
  private agentCancelledCount = 0
  private reversePermCount = 0

  constructor(seed: bigint, dropCancel: boolean) {
    this.dropCancel = dropCancel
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
    const self = this
    await self.sched.run(
      Effect.gen(function* () {
        self.scope = yield* Scope.make()
        const pair = yield* makeMemoryAcpTransportPair().pipe(Scope.provide(self.scope))

        const clientTransport: AcpTransport = self.dropCancel
          ? {
              ...pair.client,
              send: (msg: JsonRpcMessage) =>
                "method" in msg && msg.method === "$/cancel_request"
                  ? Effect.void
                  : pair.client.send(msg)
            }
          : pair.client

        self.clientRpc = yield* makeAcpRpcConnection(clientTransport, {
          defaultTimeoutMs: 5_000
        }).pipe(Scope.provide(self.scope))
        self.agentRpc = yield* makeAcpRpcConnection(pair.server, {
          defaultTimeoutMs: 5_000
        }).pipe(Scope.provide(self.scope))

        yield* self.agentRpc.registerRequestHandler("test/echo", (params: unknown) =>
          labelTask(
            "agent:echo",
            Effect.gen(function* () {
              const p = params as { seq: number; delayMs: number }
              if (p.delayMs > 0) {
                yield* Effect.sleep(`${p.delayMs} millis`)
              } else {
                yield* Effect.yieldNow
              }
              return { echoed: p.seq }
            })
          )
        )

        yield* self.agentRpc.registerRequestHandler("test/slow", () =>
          labelTask(
            "agent:slow",
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                self.activeSlowHandlers += 1
                const exit = yield* Effect.exit(restore(Effect.never))
                self.activeSlowHandlers -= 1
                if (Exit.isFailure(exit)) {
                  self.agentCancelledCount += 1
                }
                return { done: true }
              })
            )
          )
        )

        yield* self.clientRpc.registerRequestHandler("session/request_permission", (params: unknown) =>
          labelTask(
            "client:permission",
            Effect.gen(function* () {
              const p = params as { callSeq: number }
              yield* Effect.yieldNow
              self.reversePermCount += 1
              return { optionId: `allow-${p.callSeq}` }
            })
          )
        )

        self.clientRpc.addNotificationListener((n) => {
          if (n.method === "session/update") {
            const p = n.params as { seq: number }
            self.notifications.push(p.seq)
          }
        })
      })
    )
  }

  act(action: RpcAction): Promise<RpcReply> {
    const self = this
    switch (action.op) {
      case "echo":
        return self.sched.run(
          labelTask(
            `client:echo:${action.seq}`,
            Effect.gen(function* () {
              const res = (yield* self.clientRpc.request("test/echo", {
                seq: action.seq,
                delayMs: action.delayMs
              })) as { echoed: number }
              return { op: "echo" as const, seq: action.seq, echoed: res.echoed }
            })
          )
        )

      case "reversePerm":
        return self.sched.run(
          labelTask(
            `agent:perm:${action.callSeq}`,
            Effect.gen(function* () {
              const res = (yield* self.agentRpc.request("session/request_permission", {
                callSeq: action.callSeq
              })) as { optionId: string }
              return { op: "reversePerm" as const, callSeq: action.callSeq, optionId: res.optionId }
            })
          )
        )

      case "notify":
        return self.sched.run(
          labelTask(
            `agent:notify:${action.seq}`,
            Effect.gen(function* () {
              yield* self.agentRpc.notify("session/update", { seq: action.seq })
              return { op: "notify" as const, seq: action.seq }
            })
          )
        )

      case "cancelSlow":
        return self.sched.run(
          labelTask(
            `client:cancel:${action.seq}`,
            Effect.gen(function* () {
              const slowFiber = yield* Effect.forkChild(
                self.clientRpc.request("test/slow", { seq: action.seq })
              )
              // Let the request cross the memory transport and enter the agent handler.
              yield* Effect.sleep("5 millis")
              yield* Fiber.interrupt(slowFiber)
              const exit = yield* Fiber.await(slowFiber)
              // Give $/cancel_request time to propagate and interrupt the agent handler.
              yield* Effect.sleep("5 millis")
              return {
                op: "cancelSlow" as const,
                seq: action.seq,
                interrupted: Exit.isFailure(exit)
              }
            })
          )
        )
    }
  }

  observe(): RpcSnapshot {
    return {
      notificationsReceived: [...this.notifications],
      activeSlowHandlers: this.activeSlowHandlers,
      agentCancelledCount: this.agentCancelledCount,
      reversePermCount: this.reversePermCount
    }
  }

  async close(): Promise<void> {
    if (this.scope) {
      await this.sched.run(Scope.close(this.scope, Exit.void))
    }
  }
}

const rpcHost = host<AcpRpcHarness, RpcAction, RpcReply, RpcSnapshot>({
  open: async (ctx) => {
    const h = new AcpRpcHarness(ctx.seed, ctx.bug === "drop-cancel")
    await h.open()
    return h
  },
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: (app) => app.close()
})

export default test<RpcAction, RpcRef, { rpc: typeof rpcHost }>({
  id: "effect-acp-rpc",
  description: "Bidirectional JSON-RPC 2.0 concurrency, notifications, and cancel propagation",
  bug: "drop-cancel",
  maxSteps: 10,
  concurrency: 2,
  hosts: { rpc: rpcHost },

  state: () => ({
    nextSeq: 1,
    expectedNotifications: [],
    expectedCancels: 0,
    expectedReversePerms: 0
  }),

  choices(w): Choice<RpcAction>[] {
    const seq = w.state.nextSeq
    return [
      choice<RpcAction>({ op: "echo", seq, delayMs: 0 }, 3),
      choice<RpcAction>({ op: "echo", seq: seq + 100, delayMs: 5 }, 2),
      choice<RpcAction>({ op: "reversePerm", callSeq: seq }, 2),
      choice<RpcAction>({ op: "notify", seq }, 2),
      choice<RpcAction>({ op: "cancelSlow", seq }, 2)
    ]
  },

  act(w, action) {
    w.state.nextSeq += 1
    if (action.op === "notify") {
      w.state.expectedNotifications.push(action.seq)
    } else if (action.op === "cancelSlow") {
      w.state.expectedCancels += 1
    } else if (action.op === "reversePerm") {
      w.state.expectedReversePerms += 1
    }
    w.hosts.rpc.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as RpcReply
    if (sent.action.op === "echo") {
      expect(reply, "echo-matches-seq").toEqual({
        op: "echo",
        seq: sent.action.seq,
        echoed: sent.action.seq
      })
    } else if (sent.action.op === "reversePerm") {
      expect(reply, "reverse-perm-matches-seq").toEqual({
        op: "reversePerm",
        callSeq: sent.action.callSeq,
        optionId: `allow-${sent.action.callSeq}`
      })
    } else if (sent.action.op === "cancelSlow") {
      assert(
        reply.op === "cancelSlow" && reply.interrupted,
        "client-fiber-interrupted",
        "cancelled slow RPC must interrupt client fiber"
      )
    }
  },

  check(w) {
    const snap = w.snapshots.rpc
    // Concurrent rounds may deliver two notifications in either order within a round,
    // so verify exact multiset preservation and count.
    expect(
      [...snap.notificationsReceived].sort((a, b) => a - b),
      "notifications-all-delivered"
    ).toEqual([...w.state.expectedNotifications].sort((a, b) => a - b))
    expect(snap.reversePermCount, "reverse-perm-count").toEqual(w.state.expectedReversePerms)
    expect(snap.activeSlowHandlers, "no-leaked-slow-handlers").toEqual(0)
    expect(snap.agentCancelledCount, "agent-cancel-propagated").toEqual(w.state.expectedCancels)
  }
})
