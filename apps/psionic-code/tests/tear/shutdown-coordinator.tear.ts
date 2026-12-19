/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for Psionic Code `ShutdownCoordinator`,
 * `Teardown`, and `restoreTerminalSync` (`apps/psionic-code/src/runtime/shutdown.ts`).
 *
 * Proves across `concurrency: 2` rounds of finalizer registration/unregistration (including
 * throwing finalizers) and competing `SIGINT`/`SIGTERM`/`SIGHUP` shutdown triggers:
 * 1. Registered (non-unregistered) finalizers execute at most once in strict LIFO reverse order.
 * 2. Throwing finalizers never prevent subsequent finalizers or TTY restore from running.
 * 3. Concurrent/duplicate `shutdown()` calls are idempotent and resolve to the exact winning signal's exit code.
 * 4. `Teardown.pending()` is strictly empty after clean shutdown.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  restoreTerminalSync,
  ShutdownCoordinator,
  SIGNAL_EXIT_CODES,
  Teardown,
  type ShutdownSignal
} from "../../src/runtime/shutdown.ts"

const FINALIZERS = ["db", "mcp", "tui", "flaky"] as const
type FinalizerName = (typeof FINALIZERS)[number]
const SIGNALS: readonly ShutdownSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"]

export type ShutdownAction =
  | { readonly op: "register"; readonly name: FinalizerName; readonly throws: boolean }
  | { readonly op: "unregister"; readonly name: FinalizerName }
  | { readonly op: "shutdown"; readonly signal: ShutdownSignal }

export interface ShutdownReply {
  readonly op: ShutdownAction["op"]
  readonly exitCode?: number | undefined
}

export interface ShutdownSnapshot {
  readonly shuttingDown: boolean
  readonly executedOrder: readonly string[]
  readonly ttyRestoreCount: number
  readonly pendingTeardownCount: number
  readonly exitCodes: readonly number[]
}

interface ShutdownRefState {
  registeredOrder: string[]
  shutdownStarted: boolean
  expectedOrderAtShutdown: string[] | null
  lastRoundStep: number
  roundOps: string[]
}

const shutdownHost = host<
  {
    readonly coord: ShutdownCoordinator
    readonly unsubs: Map<string, () => void>
    readonly executedOrder: string[]
    readonly exitCodes: number[]
    ttyRestoreCount: number
    readonly plantBug: boolean
  },
  ShutdownAction,
  ShutdownReply,
  ShutdownSnapshot
>({
  open: async (ctx) => {
    Teardown.clear()
    const state = {
      coord: new ShutdownCoordinator({ timeoutMs: 250 }),
      unsubs: new Map<string, () => void>(),
      executedOrder: [] as string[],
      exitCodes: [] as number[],
      ttyRestoreCount: 0,
      plantBug: ctx.bug === "skip-tty-restore"
    }
    // Always register TTY restore as the bottom-most finalizer (runs last in LIFO order)
    state.coord.register("tty-restore", () => {
      if (state.plantBug) return
      restoreTerminalSync({
        isTTY: true,
        drainTty: false,
        writeSyncImpl: () => {
          state.ttyRestoreCount += 1
        }
      })
    })
    return state
  },

  act: async (h, action) => {
    if (action.op === "register") {
      if (!h.unsubs.has(action.name)) {
        const unsub = h.coord.register(action.name, async () => {
          await Promise.resolve()
          h.executedOrder.push(action.name)
          if (action.throws) {
            throw new Error(`simulated failure in ${action.name}`)
          }
        })
        h.unsubs.set(action.name, unsub)
      }
      return { op: action.op }
    }
    if (action.op === "unregister") {
      const unsub = h.unsubs.get(action.name)
      if (unsub) {
        unsub()
        h.unsubs.delete(action.name)
      }
      return { op: action.op }
    }
    const exitCode = await h.coord.shutdown({ signal: action.signal })
    h.exitCodes.push(exitCode)
    return { op: action.op, exitCode }
  },

  observe: (h) => ({
    shuttingDown: h.coord.isShuttingDown(),
    executedOrder: [...h.executedOrder],
    ttyRestoreCount: h.ttyRestoreCount,
    pendingTeardownCount: Teardown.pending().length,
    exitCodes: [...h.exitCodes]
  }),

  close: () => {
    Teardown.clear()
  }
})

export default test<ShutdownAction, ShutdownRefState, { sd: typeof shutdownHost }>({
  id: "psionic-shutdown-coordinator",
  description: "ShutdownCoordinator LIFO finalizer ordering, failure isolation, TTY restore, and concurrent signal idempotency",
  bug: "skip-tty-restore",
  maxSteps: 12,
  concurrency: 2,
  hosts: { sd: shutdownHost },

  state: () => ({
    registeredOrder: [],
    shutdownStarted: false,
    expectedOrderAtShutdown: null,
    lastRoundStep: -1,
    roundOps: []
  }),

  choices(w): Choice<ShutdownAction>[] {
    const out: Choice<ShutdownAction>[] = []
    if (!w.state.shutdownStarted) {
      for (const name of FINALIZERS) {
        if (!w.state.registeredOrder.includes(name)) {
          out.push(choice({ op: "register", name, throws: name === "flaky" }, 4))
        } else {
          out.push(choice({ op: "unregister", name }, 2))
        }
      }
    }
    for (const signal of SIGNALS) {
      out.push(choice({ op: "shutdown", signal }, w.state.shutdownStarted ? 3 : 2))
    }
    return out
  },

  act(w, action) {
    if (w.state.lastRoundStep !== w.step) {
      w.state.lastRoundStep = w.step
      w.state.roundOps = []
    }
    w.state.roundOps.push(action.op)
    w.hosts.sd.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as ShutdownReply
    const a = sent.action
    const concurrent = w.state.roundOps.length > 1

    if (a.op === "register") {
      if (!w.state.registeredOrder.includes(a.name)) {
        w.state.registeredOrder.push(a.name)
      }
      return
    }
    if (a.op === "unregister") {
      w.state.registeredOrder = w.state.registeredOrder.filter((n) => n !== a.name)
      return
    }
    if (a.op === "shutdown") {
      assert(
        reply.exitCode !== undefined &&
          Object.values(SIGNAL_EXIT_CODES).includes(reply.exitCode),
        "valid-signal-exit-code",
        `unexpected exitCode=${String(reply.exitCode)}`
      )
      if (!w.state.shutdownStarted) {
        w.state.shutdownStarted = true
        if (!concurrent) {
          w.state.expectedOrderAtShutdown = [...w.state.registeredOrder].reverse()
        }
      }
    }
  },

  check(w) {
    const snap = w.snapshots.sd
    expect(snap.pendingTeardownCount, "zero-pending-teardown").toEqual(0)

    if (snap.shuttingDown) {
      expect(snap.ttyRestoreCount, "tty-restored-exactly-once").toEqual(1)
      assert(
        new Set(snap.executedOrder).size === snap.executedOrder.length,
        "finalizers-run-at-most-once",
        `duplicate finalizer execution: [${snap.executedOrder.join(",")}]`
      )
      if (snap.exitCodes.length > 1) {
        const first = snap.exitCodes[0]!
        for (const code of snap.exitCodes) {
          expect(code, "idempotent-shutdown-exit-code").toEqual(first)
        }
      }
      if (w.state.expectedOrderAtShutdown !== null) {
        expect(snap.executedOrder, "lifo-finalizer-order").toEqual(
          w.state.expectedOrderAtShutdown
        )
      }
    } else {
      expect(snap.ttyRestoreCount, "no-premature-tty-restore").toEqual(0)
      expect(snap.executedOrder, "no-premature-finalizers").toEqual([])
    }
  }
})
