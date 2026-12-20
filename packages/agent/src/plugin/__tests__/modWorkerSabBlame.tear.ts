/**
 * Tear Stateful Model-Based Test (`@anomaly/tear/mbt`, `--schedule pct`) for Stage 3 `PLG-03` (`#14930`):
 * Lock-Free 64-Byte `SharedArrayBuffer` 3-Tier Hang Attribution, Host-I/O Clock Pausing (`state = 2`),
 * `< 250ms` Worker Termination + Respawn, Quarantine Enforcement, Microtask `stalled()` Detection,
 * and Innocent Sibling `$.state` Preservation.
 *
 * Planted bug (`--plant-bug`): `blame-wrong-slot-and-drop-sibling-state` simulates a broken watchdog
 * that misattributes a synchronous hang to an innocent sibling slot and fails to restore committed
 * sibling `$.state` across worker respawns, proving Tear deterministically catches the regression.
 */
import { Context, Effect, Exit } from "effect"
import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  createModWorkerSupervisor,
  ModQuarantinedError,
  type ModWorkerSupervisor
} from "../modWorker.ts"
import { ModHangEvictedError } from "../sabHangWatchdog.ts"
import { ModPromiseStalledError } from "../vmHardening.ts"

const runTearEffectExit = Effect.runPromiseExitWith(Context.empty())
const runTearEffect = Effect.runPromiseWith(Context.empty())

export type RogueId = "rogue/hang-one" | "rogue/hang-two"

export type ModSabTearAction =
  | { readonly op: "bumpAlpha"; readonly delta: 1 | 3 }
  | { readonly op: "adjustBeta"; readonly delta: 5 | -2 }
  | { readonly op: "slowHostIoAlpha" }
  | { readonly op: "parallelHostIoAlpha" }
  | { readonly op: "triggerHang"; readonly target: RogueId }
  | { readonly op: "triggerInterleavedIoHang"; readonly target: RogueId }
  | { readonly op: "triggerPromiseStall" }
  | { readonly op: "callQuarantinedRogue"; readonly target: RogueId }

export interface ModSabTearReply {
  readonly op: ModSabTearAction["op"]
  readonly ok: boolean
  readonly errorTag?: string | undefined
  readonly blamedPluginId?: string | undefined
  readonly blamedHookName?: string | undefined
  readonly elapsedMs: number
  readonly alphaCounter: number
  readonly betaBalance: number
  readonly respawnCount: number
  readonly alphaEvicted: boolean
  readonly betaEvicted: boolean
}

export interface ModSabTearSnapshot {
  readonly alphaCounter: number
  readonly betaBalance: number
  readonly hangOneEvicted: boolean
  readonly hangTwoEvicted: boolean
  readonly alphaEvicted: boolean
  readonly betaEvicted: boolean
  readonly respawnCount: number
}

export interface ModSabTearModelState {
  alphaCounter: number
  betaBalance: number
  hangOneEvicted: boolean
  hangTwoEvicted: boolean
  expectedRespawns: number
}

interface ModSabTearHarness {
  readonly plantBug: boolean
  readonly supervisor: ModWorkerSupervisor
  bugDroppedAlphaState: boolean
  bugMisattributedAlpha: boolean
  init(): Promise<void>
  apply(action: ModSabTearAction): Promise<ModSabTearReply>
  snapshot(): ModSabTearSnapshot
  dispose(): Promise<void>
}

async function makeSabTearHarness(plantBug: boolean): Promise<ModSabTearHarness> {
  const supervisor = createModWorkerSupervisor({
    cpuSliceBudgetMs: 40,
    sampleIntervalMs: 8,
      hostTools: [
      {
        key: "io.hostWait",
        namespace: "io",
        name: "hostWait",
        execute: (args) =>
          Effect.promise(
            () =>
              new Promise<{ readonly waitedMs: number }>((resolve) => {
                // Default 60ms > 40ms cpuSliceBudgetMs — proves state=2 (awaiting_host_io) pauses SAB hang timer!
                const ms = Number((args as { readonly ms?: number })?.ms ?? 60)
                setTimeout(() => resolve({ waitedMs: ms }), ms)
              })
          )
      }
    ]
  })

  await runTearEffect(
    supervisor.registerModEffect({
      pluginId: "innocent/alpha",
      initialState: { counter: 0 },
      code: `
        $.registerTool({
          name: "bump",
          execute: async (args) => {
            $.state.counter += Number(args.delta || 0);
            return { counter: $.state.counter };
          }
        });
        $.registerTool({
          name: "slowIo",
          execute: async () => {
            await $.tools.io.hostWait({ ms: 60 });
            $.state.counter += 10;
            return { counter: $.state.counter };
          }
        });
        $.registerTool({
          name: "parallelIo",
          execute: async () => {
            await Promise.all([
              $.tools.io.hostWait({ ms: 10 }),
              $.tools.io.hostWait({ ms: 65 })
            ]);
            $.state.counter += 7;
            return { counter: $.state.counter };
          }
        });
      `
    })
  )

  await runTearEffect(
    supervisor.registerModEffect({
      pluginId: "innocent/beta",
      initialState: { balance: 100 },
      code: `
        $.registerTool({
          name: "adjust",
          execute: async (args) => {
            $.state.balance += Number(args.delta || 0);
            return { balance: $.state.balance };
          }
        });
      `
    })
  )

  await runTearEffect(
    supervisor.registerModEffect({
      pluginId: "rogue/hang-one",
      code: `
        $.registerTool({
          name: "spinOne",
          execute: async () => {
            while (true) {}
          }
        });
        $.registerTool({
          name: "ioThenSpinOne",
          execute: async () => {
            await $.tools.io.hostWait({ ms: 30 });
            while (true) {}
          }
        });
      `
    })
  )

  await runTearEffect(
    supervisor.registerModEffect({
      pluginId: "rogue/hang-two",
      code: `
        $.registerTool({
          name: "spinTwo",
          execute: async () => {
            while (true) {}
          }
        });
        $.registerTool({
          name: "ioThenSpinTwo",
          execute: async () => {
            await $.tools.io.hostWait({ ms: 30 });
            while (true) {}
          }
        });
      `
    })
  )

  await runTearEffect(
    supervisor.registerModEffect({
      pluginId: "rogue/staller",
      code: `
        $.registerTool({
          name: "stallForever",
          execute: async () => {
            await new Promise(() => {});
          }
        });
      `
    })
  )

  const readAlphaCounter = (dropBug: boolean): number => {
    if (dropBug) return 0
    const st = supervisor.getPluginCommittedState("innocent/alpha") as
      | { readonly counter?: number }
      | undefined
    return st?.counter ?? 0
  }

  const readBetaBalance = (): number => {
    const st = supervisor.getPluginCommittedState("innocent/beta") as
      | { readonly balance?: number }
      | undefined
    return st?.balance ?? 100
  }

  const harness: ModSabTearHarness = {
    plantBug,
    supervisor,
    bugDroppedAlphaState: false,
    bugMisattributedAlpha: false,

    async init(): Promise<void> {},

    async apply(action: ModSabTearAction): Promise<ModSabTearReply> {
      const t0 = performance.now()
      let ok = false
      let errorTag: string | undefined
      let blamedPluginId: string | undefined
      let blamedHookName: string | undefined

      switch (action.op) {
        case "bumpAlpha": {
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: "innocent/alpha",
              toolName: "bump",
              args: { delta: action.delta }
            })
          )
          ok = Exit.isSuccess(exit)
          break
        }

        case "adjustBeta": {
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: "innocent/beta",
              toolName: "adjust",
              args: { delta: action.delta }
            })
          )
          ok = Exit.isSuccess(exit)
          break
        }

        case "slowHostIoAlpha": {
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: "innocent/alpha",
              toolName: "slowIo"
            })
          )
          ok = Exit.isSuccess(exit)
          if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
            errorTag = exit.cause.reasons[0].error._tag
          }
          break
        }

        case "parallelHostIoAlpha": {
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: "innocent/alpha",
              toolName: "parallelIo"
            })
          )
          ok = Exit.isSuccess(exit)
          if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
            errorTag = exit.cause.reasons[0].error._tag
          }
          break
        }

        case "triggerInterleavedIoHang": {
          const toolName = action.target === "rogue/hang-one" ? "ioThenSpinOne" : "ioThenSpinTwo"
          // Run innocent/beta concurrently during rogue's 30ms I/O window so SAB slot is overwritten by beta
          // before rogue resumes I/O and spins synchronously (C4 #3b regression!)
          const [rogueExit] = await Promise.all([
            runTearEffectExit(
              supervisor.invokeModToolEffect({
                pluginId: action.target,
                toolName
              })
            ),
            new Promise((r) => setTimeout(r, 8)).then(() =>
              runTearEffectExit(
                supervisor.invokeModToolEffect({
                  pluginId: "innocent/beta",
                  toolName: "adjust",
                  args: { delta: 5 }
                })
              )
            )
          ])
          ok = Exit.isSuccess(rogueExit)
          if (Exit.isFailure(rogueExit) && rogueExit.cause.reasons[0]?._tag === "Fail") {
            const err = rogueExit.cause.reasons[0].error
            errorTag = err._tag
            if (err instanceof ModHangEvictedError) {
              blamedPluginId = this.plantBug ? "innocent/alpha" : err.pluginId
              blamedHookName = err.hookName
            }
          }
          if (this.plantBug) {
            this.bugDroppedAlphaState = true
            this.bugMisattributedAlpha = true
          }
          break
        }

        case "triggerHang": {
          const toolName = action.target === "rogue/hang-one" ? "spinOne" : "spinTwo"
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: action.target,
              toolName
            })
          )
          ok = Exit.isSuccess(exit)
          if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
            const err = exit.cause.reasons[0].error
            errorTag = err._tag
            if (err instanceof ModHangEvictedError) {
              blamedPluginId = this.plantBug ? "innocent/alpha" : err.pluginId
              blamedHookName = err.hookName
            }
          }
          if (this.plantBug) {
            this.bugDroppedAlphaState = true
            this.bugMisattributedAlpha = true
          }
          break
        }

        case "triggerPromiseStall": {
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: "rogue/staller",
              toolName: "stallForever"
            })
          )
          ok = Exit.isSuccess(exit)
          if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
            const err = exit.cause.reasons[0].error
            errorTag = err._tag
            if (err instanceof ModPromiseStalledError) {
              blamedPluginId = err.pluginId
              blamedHookName = err.hookName
            }
          }
          break
        }

        case "callQuarantinedRogue": {
          const toolName = action.target === "rogue/hang-one" ? "spinOne" : "spinTwo"
          const exit = await runTearEffectExit(
            supervisor.invokeModToolEffect({
              pluginId: action.target,
              toolName
            })
          )
          ok = Exit.isSuccess(exit)
          if (Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail") {
            const err = exit.cause.reasons[0].error
            errorTag = err._tag
            if (err instanceof ModQuarantinedError) {
              blamedPluginId = err.pluginId
            }
          }
          break
        }
      }

      const elapsedMs = performance.now() - t0
      return {
        op: action.op,
        ok,
        ...(errorTag !== undefined ? { errorTag } : {}),
        ...(blamedPluginId !== undefined ? { blamedPluginId } : {}),
        ...(blamedHookName !== undefined ? { blamedHookName } : {}),
        elapsedMs,
        alphaCounter: readAlphaCounter(this.bugDroppedAlphaState),
        betaBalance: readBetaBalance(),
        respawnCount: supervisor.respawnCount(),
        alphaEvicted: this.bugMisattributedAlpha || supervisor.isPluginEvicted("innocent/alpha"),
        betaEvicted: supervisor.isPluginEvicted("innocent/beta")
      }
    },

    snapshot(): ModSabTearSnapshot {
      return {
        alphaCounter: readAlphaCounter(this.bugDroppedAlphaState),
        betaBalance: readBetaBalance(),
        hangOneEvicted: supervisor.isPluginEvicted("rogue/hang-one"),
        hangTwoEvicted: supervisor.isPluginEvicted("rogue/hang-two"),
        alphaEvicted: this.bugMisattributedAlpha || supervisor.isPluginEvicted("innocent/alpha"),
        betaEvicted: supervisor.isPluginEvicted("innocent/beta"),
        respawnCount: supervisor.respawnCount()
      }
    },

    async dispose(): Promise<void> {
      await runTearEffect(supervisor.closeEffect)
    }
  }

  return harness
}

const sabWatchdogHost = host<
  ModSabTearHarness,
  ModSabTearAction,
  ModSabTearReply,
  ModSabTearSnapshot
>({
  open: (ctx) => makeSabTearHarness(ctx.bug === "blame-wrong-slot-and-drop-sibling-state"),
  act: (h, action) => h.apply(action),
  observe: (h) => h.snapshot(),
  close: (h) => h.dispose()
})

export default test<
  ModSabTearAction,
  ModSabTearModelState,
  { watchdog: typeof sabWatchdogHost }
>({
  id: "plg03-mod-worker-sab-blame",
  bug: "blame-wrong-slot-and-drop-sibling-state",
  maxSteps: 8,
  hosts: { watchdog: sabWatchdogHost },
  state: () => ({
    alphaCounter: 0,
    betaBalance: 100,
    hangOneEvicted: false,
    hangTwoEvicted: false,
    expectedRespawns: 0
  }),
  choices(w): Choice<ModSabTearAction>[] {
    const out: Choice<ModSabTearAction>[] = [
      choice<ModSabTearAction>({ op: "bumpAlpha", delta: 3 }, 4),
      choice<ModSabTearAction>({ op: "adjustBeta", delta: 5 }, 3),
      choice<ModSabTearAction>({ op: "slowHostIoAlpha" }, 2),
      choice<ModSabTearAction>({ op: "parallelHostIoAlpha" }, 2),
      choice<ModSabTearAction>({ op: "triggerPromiseStall" }, 2)
    ]
    if (!w.state.hangOneEvicted) {
      out.push(choice<ModSabTearAction>({ op: "triggerHang", target: "rogue/hang-one" }, 2))
      out.push(
        choice<ModSabTearAction>({ op: "triggerInterleavedIoHang", target: "rogue/hang-one" }, 3)
      )
    } else {
      out.push(
        choice<ModSabTearAction>({ op: "callQuarantinedRogue", target: "rogue/hang-one" }, 2)
      )
    }
    if (!w.state.hangTwoEvicted) {
      out.push(choice<ModSabTearAction>({ op: "triggerHang", target: "rogue/hang-two" }, 3))
    } else {
      out.push(
        choice<ModSabTearAction>({ op: "callQuarantinedRogue", target: "rogue/hang-two" }, 2)
      )
    }
    return out
  },
  act(w, action) {
    w.hosts.watchdog.send(action)
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as ModSabTearReply
    const action = sent.action

    switch (action.op) {
      case "bumpAlpha": {
        w.state.alphaCounter += action.delta
        expect(reply.ok, "innocent-alpha-bump-succeeds").toEqual(true)
        expect(reply.alphaCounter, "alpha-counter-exact").toEqual(w.state.alphaCounter)
        break
      }

      case "adjustBeta": {
        w.state.betaBalance += action.delta
        expect(reply.ok, "innocent-beta-adjust-succeeds").toEqual(true)
        expect(reply.betaBalance, "beta-balance-exact").toEqual(w.state.betaBalance)
        break
      }

      case "slowHostIoAlpha": {
        w.state.alphaCounter += 10
        expect(reply.ok, "slow-host-io-never-falsely-evicted").toEqual(true)
        expect(reply.alphaEvicted, "alpha-not-evicted-on-host-io").toEqual(false)
        expect(reply.alphaCounter, "alpha-counter-after-io").toEqual(w.state.alphaCounter)
        expect(reply.respawnCount, "host-io-zero-respawns").toEqual(w.state.expectedRespawns)
        break
      }

      case "parallelHostIoAlpha": {
        w.state.alphaCounter += 7
        expect(reply.ok, "parallel-promise-all-io-never-falsely-evicted").toEqual(true)
        expect(reply.alphaEvicted, "alpha-not-evicted-on-parallel-io").toEqual(false)
        expect(reply.alphaCounter, "alpha-counter-after-parallel-io").toEqual(w.state.alphaCounter)
        expect(reply.respawnCount, "parallel-io-zero-respawns").toEqual(w.state.expectedRespawns)
        break
      }

      case "triggerInterleavedIoHang": {
        const expectedHook = action.target === "rogue/hang-one" ? "ioThenSpinOne" : "ioThenSpinTwo"
        if (action.target === "rogue/hang-one") {
          w.state.hangOneEvicted = true
        } else {
          w.state.hangTwoEvicted = true
        }
        w.state.betaBalance += 5
        w.state.expectedRespawns += 1

        expect(reply.ok, "interleaved-hang-rejected").toEqual(false)
        expect(reply.errorTag, "interleaved-hang-error-tag").toEqual("ModHangEvictedError")
        expect(reply.blamedPluginId, "interleaved-exact-plugin-blamed").toEqual(action.target)
        expect(reply.blamedHookName, "interleaved-exact-hook-blamed").toEqual(expectedHook)
        expect(reply.elapsedMs < 250, "interleaved-hang-evicted-under-250ms").toEqual(true)
        expect(reply.alphaEvicted, "innocent-alpha-never-blamed").toEqual(false)
        expect(reply.betaEvicted, "innocent-beta-never-blamed-despite-interleaving").toEqual(false)
        expect(reply.betaBalance, "innocent-beta-interleaved-state-preserved").toEqual(
          w.state.betaBalance
        )
        expect(reply.respawnCount, "worker-respawned-once").toEqual(w.state.expectedRespawns)
        break
      }

      case "triggerHang": {
        const expectedHook = action.target === "rogue/hang-one" ? "spinOne" : "spinTwo"
        if (action.target === "rogue/hang-one") {
          w.state.hangOneEvicted = true
        } else {
          w.state.hangTwoEvicted = true
        }
        w.state.expectedRespawns += 1

        expect(reply.ok, "hang-rejected").toEqual(false)
        expect(reply.errorTag, "hang-evicted-error-tag").toEqual("ModHangEvictedError")
        expect(reply.blamedPluginId, "exact-plugin-slot-blamed").toEqual(action.target)
        expect(reply.blamedHookName, "exact-hook-slot-blamed").toEqual(expectedHook)
        expect(reply.elapsedMs < 250, "hang-evicted-under-250ms").toEqual(true)
        expect(reply.alphaEvicted, "innocent-alpha-never-blamed").toEqual(false)
        expect(reply.betaEvicted, "innocent-beta-never-blamed").toEqual(false)
        expect(reply.alphaCounter, "innocent-alpha-state-preserved-across-respawn").toEqual(
          w.state.alphaCounter
        )
        expect(reply.betaBalance, "innocent-beta-state-preserved-across-respawn").toEqual(
          w.state.betaBalance
        )
        expect(reply.respawnCount, "worker-respawned-once").toEqual(w.state.expectedRespawns)
        break
      }

      case "triggerPromiseStall": {
        expect(reply.ok, "stalled-promise-rejected").toEqual(false)
        expect(reply.errorTag, "stalled-promise-tag").toEqual("ModPromiseStalledError")
        expect(reply.blamedPluginId, "stalled-promise-plugin-blamed").toEqual("rogue/staller")
        expect(reply.respawnCount, "stalled-promise-no-worker-crash").toEqual(
          w.state.expectedRespawns
        )
        expect(reply.alphaCounter, "alpha-state-intact-after-stall").toEqual(w.state.alphaCounter)
        break
      }

      case "callQuarantinedRogue": {
        expect(reply.ok, "quarantined-mod-blocked").toEqual(false)
        expect(reply.errorTag, "quarantined-mod-tag").toEqual("ModQuarantinedError")
        expect(reply.respawnCount, "quarantined-call-zero-respawns").toEqual(
          w.state.expectedRespawns
        )
        break
      }
    }
  },
  check(w) {
    const snap = w.snapshots.watchdog
    expect(snap.alphaEvicted, "alpha-always-innocent").toEqual(false)
    expect(snap.betaEvicted, "beta-always-innocent").toEqual(false)
    expect(snap.alphaCounter, "alpha-state-matches-model").toEqual(w.state.alphaCounter)
    expect(snap.betaBalance, "beta-state-matches-model").toEqual(w.state.betaBalance)
    expect(snap.hangOneEvicted, "hang-one-quarantine-matches-model").toEqual(
      w.state.hangOneEvicted
    )
    expect(snap.hangTwoEvicted, "hang-two-quarantine-matches-model").toEqual(
      w.state.hangTwoEvicted
    )
    expect(snap.respawnCount, "respawn-count-matches-model").toEqual(w.state.expectedRespawns)
  }
})
