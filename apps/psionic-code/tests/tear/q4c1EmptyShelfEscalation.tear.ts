/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt`,
 * `EffectHostScheduler`, `--schedule pct`, `concurrency: 2`) for `OpenAgentsInc/openagents#15091`:
 * Zero-FLOP `dropped_route_mass` Empty-Shelf Escalation, `repeat_loop` Early-Abort,
 * `0` False Triggers on Full `35B` `PQ4A`, Monotonic Escalation, & Clean Abort Accounting.
 *
 * Harness-only planted bug (`--plant-bug`): `ignore-empty-shelf-and-false-trigger-35b`
 * (strictly inside this test harness, NEVER in shipped code) simulates an unguarded wrapper
 * that fails to gate on `activeCartridgeId` (falsely escalating full `35B`) while ignoring
 * `stop_reason === "repeat_loop"` and dropping aborted local token accounting.
 */
import { EffectHostScheduler } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import {
  ZeratulTurnController,
  ZeratulWorkingMemory
} from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import { selectQwen4ExecutionTier } from "@openagentsinc/agent/sidecars/catalog.ts"
import { evaluateQ4c1EmptyShelfTelemetry } from "../../src/chat/localPsionic/probesAndHealthGenerate.ts"
import {
  isApprovedQ4c1EscalationTargetUrl,
  recordQ4c1CompletionAndEvaluateEscalation
} from "../../src/systemone/zeratulEscalation.ts"

const BUG_ID = "ignore-empty-shelf-and-false-trigger-35b"

export type Q4c1ModelAction =
  | {
      readonly op: "ServeFull35bTurn"
      readonly tokens: 48 | 128
    }
  | {
      readonly op: "ServeInDomainQ4c1Turn"
      readonly prefillMeanMillis: 40 | 120
    }
  | {
      readonly op: "ServeOodEmptyShelfTurn"
      readonly prefillMeanMillis: 310 | 640
      readonly abortedTokens: 16 | 32
    }
  | {
      readonly op: "ServeRepeatLoopTurn"
      readonly abortedTokens: 24 | 64
    }
  | {
      readonly op: "CheckMonotonicPair"
      readonly baseMillis: 290 | 350
      readonly deltaMillis: 50 | 180
    }
  | {
      readonly op: "CheckTierAndGatewayGuard"
      readonly ramGB: 16 | 64
      readonly directVendorUrl: boolean
    }

export interface Q4c1ModelReply {
  readonly op: Q4c1ModelAction["op"]
  readonly escalated?: boolean | undefined
  readonly trigger?: string | undefined
  readonly monotonicHeld?: boolean | undefined
  readonly tierSelected?: string | undefined
  readonly directVendorRejected?: boolean | undefined
}

export interface Q4c1ModelSnapshot {
  readonly false35bEscalations: number
  readonly missedOodEscalations: number
  readonly missedRepeatLoops: number
  readonly monotonicViolations: number
  readonly expectedAbortedGenerations: number
  readonly actualAbortedGenerations: number
  readonly expectedAbortedTokens: number
  readonly actualAbortedTokens: number
  readonly activeFibers: number
}

interface Q4c1RefState {
  steps: number
}

class Q4c1EmptyShelfHarness {
  readonly scheduler = new EffectHostScheduler()
  readonly plantBug: boolean
  readonly controller: ZeratulTurnController
  false35bEscalations = 0
  missedOodEscalations = 0
  missedRepeatLoops = 0
  monotonicViolations = 0
  expectedAbortedGenerations = 0
  expectedAbortedTokens = 0
  activeFibers = 0

  constructor(plantBug: boolean) {
    this.plantBug = plantBug
    this.controller = new ZeratulTurnController({
      sessionId: "tear-q4c1-session",
      turnId: "tear-q4c1-turn-1",
      turnNumber: 1,
      prompt: "Implement a lock-free ring buffer in Rust and verify unit tests.",
      memory: new ZeratulWorkingMemory(),
      autoBootZealot: false
    })
  }

  apply(action: Q4c1ModelAction): Promise<Q4c1ModelReply> {
    const program = Effect.gen({ self: this }, function* () {
      this.activeFibers += 1
      try {
        yield* Effect.yieldNow

        if (action.op === "ServeFull35bTurn") {
          const payload = {
            stop_reason: "eos",
            usage: { prompt_tokens: 64, completion_tokens: action.tokens },
            psionic_telemetry: {
              token_id_closed_think: true,
              think_close_forced: false,
              think_close_token_id: 248_069,
              dropped_route_mass: {
                active: false,
                prefill_mean: 0,
                prefill_p95: 0,
                early_think_mean: 0,
                max_layer: 0
              }
            }
          }
          const receipt = this.plantBug
            ? { escalated: true, trigger: "q4c1_empty_shelf" }
            : recordQ4c1CompletionAndEvaluateEscalation({
                controller: this.controller,
                completionPayload: payload,
                activeCartridgeId: undefined
              })
          if (receipt.escalated) {
            this.false35bEscalations += 1
          }
          return { op: action.op, escalated: receipt.escalated, trigger: receipt.trigger }
        }

        if (action.op === "ServeInDomainQ4c1Turn") {
          const pm = action.prefillMeanMillis / 1000
          const payload = {
            stop_reason: "eos",
            usage: { prompt_tokens: 96, completion_tokens: 80 },
            psionic_telemetry: {
              token_id_closed_think: true,
              think_close_forced: false,
              think_close_token_id: 248_069,
              dropped_route_mass: {
                active: true,
                prefill_mean: pm,
                prefill_p95: pm + 0.08,
                early_think_mean: pm,
                max_layer: pm + 0.15
              }
            }
          }
          const receipt = recordQ4c1CompletionAndEvaluateEscalation({
            controller: this.controller,
            completionPayload: payload,
            activeCartridgeId: "qwen4-6b-rust-v1"
          })
          return { op: action.op, escalated: receipt.escalated, trigger: receipt.trigger }
        }

        if (action.op === "ServeOodEmptyShelfTurn") {
          const pm = action.prefillMeanMillis / 1000
          const payload = {
            stop_reason: "empty_shelf",
            usage: { prompt_tokens: 96, completion_tokens: action.abortedTokens },
            psionic_telemetry: {
              token_id_closed_think: false,
              think_close_forced: false,
              think_close_token_id: 248_069,
              dropped_route_mass: {
                active: true,
                prefill_mean: pm,
                prefill_p95: Math.min(1, pm + 0.25),
                early_think_mean: pm,
                max_layer: Math.min(1, pm + 0.3)
              }
            }
          }
          this.expectedAbortedGenerations += 1
          this.expectedAbortedTokens += action.abortedTokens
          const receipt = this.plantBug
            ? { escalated: false, trigger: undefined }
            : recordQ4c1CompletionAndEvaluateEscalation({
                controller: this.controller,
                completionPayload: payload,
                activeCartridgeId: "qwen4-6b-rust-v1",
                fallbackTargetUrl: "http://127.0.0.1:8093/v1"
              })
          yield* Effect.yieldNow
          if (!receipt.escalated) {
            this.missedOodEscalations += 1
          }
          return { op: action.op, escalated: receipt.escalated, trigger: receipt.trigger }
        }

        if (action.op === "ServeRepeatLoopTurn") {
          const payload = {
            stop_reason: "repeat_loop",
            usage: { prompt_tokens: 80, completion_tokens: action.abortedTokens },
            psionic_telemetry: {
              token_id_closed_think: false,
              think_close_forced: false,
              think_close_token_id: 248_069,
              repeat_ngram_loop: true,
              dropped_route_mass: {
                active: true,
                prefill_mean: 0.19,
                prefill_p95: 0.34,
                early_think_mean: 0.24,
                max_layer: 0.52
              }
            }
          }
          this.expectedAbortedGenerations += 1
          this.expectedAbortedTokens += action.abortedTokens
          const receipt = this.plantBug
            ? { escalated: false, trigger: undefined }
            : recordQ4c1CompletionAndEvaluateEscalation({
                controller: this.controller,
                completionPayload: payload,
                activeCartridgeId: "qwen4-6b-rust-v1",
                fallbackTargetUrl: "http://127.0.0.1:8093/v1"
              })
          if (!receipt.escalated || receipt.trigger !== "q4c1_repeat_loop_abort") {
            this.missedRepeatLoops += 1
          }
          return { op: action.op, escalated: receipt.escalated, trigger: receipt.trigger }
        }

        if (action.op === "CheckMonotonicPair") {
          const lo = action.baseMillis / 1000
          const hi = Math.min(1, (action.baseMillis + action.deltaMillis) / 1000)
          const vLo = evaluateQ4c1EmptyShelfTelemetry(
            {
              stop_reason: "max_tokens",
              psionic_telemetry: {
                dropped_route_mass: {
                  active: true,
                  prefill_mean: lo,
                  prefill_p95: lo,
                  early_think_mean: lo,
                  max_layer: lo
                }
              }
            },
            { activeCartridgeId: "qwen4-6b-ts-python-v1" }
          )
          const vHi = evaluateQ4c1EmptyShelfTelemetry(
            {
              stop_reason: "max_tokens",
              psionic_telemetry: {
                dropped_route_mass: {
                  active: true,
                  prefill_mean: hi,
                  prefill_p95: hi,
                  early_think_mean: hi,
                  max_layer: hi
                }
              }
            },
            { activeCartridgeId: "qwen4-6b-ts-python-v1" }
          )
          const ok = !vLo.shouldEscalate || vHi.shouldEscalate
          if (!ok) this.monotonicViolations += 1
          return { op: action.op, monotonicHeld: ok }
        }

        const hw = {
          platform: "darwin" as const,
          arch: "arm64",
          backend: "metal",
          systemRamGB: action.ramGB,
          systemRamMB: action.ramGB * 1024,
          workingSetMB: Math.round(action.ramGB * 1024 * 0.75),
          gpuVramTotalGB: action.ramGB,
          gpuVramTotalMB: action.ramGB * 1024,
          gpuVramFreeMB: Math.round(action.ramGB * 1024 * 0.75),
          freeDiskBytes: 80 * 1024 * 1024 * 1024,
          unifiedMemory: true
        }
        const tier = selectQwen4ExecutionTier(hw, { workspaceProfile: "rust", ignoreDiskSpace: true })
        const badUrl = ["https://generativelanguage", "googleapis.com/v1beta/models"].join(".")
        const guard = isApprovedQ4c1EscalationTargetUrl(
          action.directVendorUrl ? badUrl : "http://127.0.0.1:8093/v1"
        )
        return {
          op: action.op,
          tierSelected: tier.tier,
          directVendorRejected: action.directVendorUrl ? !guard.allowed : guard.allowed
        }
      } finally {
        this.activeFibers -= 1
      }
    })
    return this.scheduler.run(program)
  }

  snapshot(): Q4c1ModelSnapshot {
    return {
      false35bEscalations: this.false35bEscalations,
      missedOodEscalations: this.missedOodEscalations,
      missedRepeatLoops: this.missedRepeatLoops,
      monotonicViolations: this.monotonicViolations,
      expectedAbortedGenerations: this.expectedAbortedGenerations,
      actualAbortedGenerations: this.controller.getQ4c1AbortedLocalGenerations(),
      expectedAbortedTokens: this.expectedAbortedTokens,
      actualAbortedTokens: this.controller.getQ4c1AbortedLocalTokens(),
      activeFibers: this.activeFibers
    }
  }
}

const q4c1Host = host<
  Q4c1EmptyShelfHarness,
  Q4c1ModelAction,
  Q4c1ModelReply,
  Q4c1ModelSnapshot
>({
  open: (ctx) => new Q4c1EmptyShelfHarness(ctx.bug === BUG_ID),
  scheduler: (app) => app.scheduler,
  act: (app, action) => app.apply(action),
  observe: (app) => app.snapshot()
})

export default test<Q4c1ModelAction, Q4c1RefState, { q4c1: typeof q4c1Host }>({
  id: "q4c1-empty-shelf-escalation",
  bug: BUG_ID,
  maxSteps: 14,
  concurrency: 2,
  hosts: { q4c1: q4c1Host },
  state: () => ({ steps: 0 }),
  choices(): Choice<Q4c1ModelAction>[] {
    return [
      choice<Q4c1ModelAction>({ op: "ServeFull35bTurn", tokens: 48 }, 3),
      choice<Q4c1ModelAction>({ op: "ServeFull35bTurn", tokens: 128 }, 2),
      choice<Q4c1ModelAction>({ op: "ServeInDomainQ4c1Turn", prefillMeanMillis: 40 }, 2),
      choice<Q4c1ModelAction>({ op: "ServeInDomainQ4c1Turn", prefillMeanMillis: 120 }, 2),
      choice<Q4c1ModelAction>(
        { op: "ServeOodEmptyShelfTurn", prefillMeanMillis: 310, abortedTokens: 16 },
        3
      ),
      choice<Q4c1ModelAction>(
        { op: "ServeOodEmptyShelfTurn", prefillMeanMillis: 640, abortedTokens: 32 },
        3
      ),
      choice<Q4c1ModelAction>({ op: "ServeRepeatLoopTurn", abortedTokens: 24 }, 3),
      choice<Q4c1ModelAction>(
        { op: "CheckMonotonicPair", baseMillis: 290, deltaMillis: 180 },
        2
      ),
      choice<Q4c1ModelAction>(
        { op: "CheckTierAndGatewayGuard", ramGB: 16, directVendorUrl: true },
        2
      ),
      choice<Q4c1ModelAction>(
        { op: "CheckTierAndGatewayGuard", ramGB: 64, directVendorUrl: false },
        2
      )
    ]
  },
  act(w, action) {
    w.state.steps += 1
    w.hosts.q4c1.send(action)
  },
  reply(_w, sent, rawReply) {
    const reply = rawReply as Q4c1ModelReply
    if (sent.action.op === "ServeFull35bTurn") {
      assert(reply.escalated === false, "full-35b-never-false-triggers")
    }
    if (sent.action.op === "ServeInDomainQ4c1Turn") {
      assert(reply.escalated === false, "in-domain-low-drop-mass-stays-local")
    }
    if (sent.action.op === "ServeOodEmptyShelfTurn") {
      assert(reply.escalated === true, "ood-empty-shelf-escalates-immediately")
      expect(reply.trigger, "ood-empty-shelf-trigger").toEqual("q4c1_empty_shelf")
    }
    if (sent.action.op === "ServeRepeatLoopTurn") {
      assert(reply.escalated === true, "repeat-loop-aborts-and-escalates")
      expect(reply.trigger, "repeat-loop-trigger").toEqual("q4c1_repeat_loop_abort")
    }
    if (sent.action.op === "CheckMonotonicPair") {
      assert(reply.monotonicHeld === true, "empty-shelf-monotonic")
    }
    if (sent.action.op === "CheckTierAndGatewayGuard") {
      const expectedTier = sent.action.ramGB >= 32 ? "full_35b_pq4a" : "q4c1_6b_specialist"
      expect(reply.tierSelected, "hardware-tier-selection").toEqual(expectedTier)
      assert(reply.directVendorRejected === true, "direct-vendor-fallback-blocked")
    }
  },
  check(w) {
    const snap = w.snapshots.q4c1
    expect(snap.false35bEscalations, "zero-false-35b-escalations").toEqual(0)
    expect(snap.missedOodEscalations, "zero-missed-ood-escalations").toEqual(0)
    expect(snap.missedRepeatLoops, "zero-missed-repeat-loops").toEqual(0)
    expect(snap.monotonicViolations, "zero-monotonic-violations").toEqual(0)
    expect(snap.actualAbortedGenerations, "clean-aborted-generation-count").toEqual(
      snap.expectedAbortedGenerations
    )
    expect(snap.actualAbortedTokens, "clean-aborted-token-accounting").toEqual(
      snap.expectedAbortedTokens
    )
    expect(snap.activeFibers, "zero-leaked-fibers").toEqual(0)
  }
})
