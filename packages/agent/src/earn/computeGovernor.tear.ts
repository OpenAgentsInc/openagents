/**
 * Tear Effect 4 Model-Based Concurrency & Preemption Test (`#15126`, `SPEC.md` §2.7)
 * for `SharedOwnerFirstGovernor` (`packages/agent/src/earn/computeGovernor.ts`).
 *
 * Verifies under overlapping concurrent rounds (`concurrency: 2`):
 *   - `< 5 ms` `LOCAL > TRUSTED > MESH` preemption on local prompt arrival (`meshPrefillChunks === 0`)
 *   - `Snapshot A` (`QW4PMMAP`) hot KV residency via `localKvReservePercent`
 *   - AC-only, `<= 80°C` thermal, `#14688` `/tmp/psionic-metal-heavy.lock`, `>= 35 GiB` APFS swap,
 *     and `<= 78%` wired+compressor admission gates
 *   - `earn.toml` <-> `earn.json` bidirectional config sync & `0` presence pay
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Effect from "effect/Effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import {
  MAX_FOREGROUND_ABORT_LATENCY_MS,
  OACI_PQ2_SUITE_ID,
  SharedOwnerFirstGovernor,
  syncEarnGovernorConfigFiles,
  verifyOaciPq2ServingProof,
  type SpareComputeRejectionReason
} from "./computeGovernor.ts"

const START_MS = 1_780_000_000_000

export type GovernorAction =
  | { readonly op: "runMeshWindow"; readonly jobSeq: number }
  | { readonly op: "startLocalPrompt" }
  | { readonly op: "finishLocalPrompt" }
  | {
      readonly op: "setHardwareFault"
      readonly fault: "none" | "battery" | "thermal" | "metal_lock" | "wired_high" | "low_apfs"
    }
  | { readonly op: "syncConfig"; readonly reservePercent: number }
  | { readonly op: "attemptPresencePay" }

export interface GovernorReply {
  readonly op: GovernorAction["op"]
  readonly status: "completed" | "preempted" | "rejected" | "ok"
  readonly rejectionReason?: SpareComputeRejectionReason | null | undefined
  readonly preemptedWithin5ms?: boolean | undefined
  readonly presencePayoutMsat?: number | undefined
}

export interface GovernorSnapshot {
  readonly activeMeshJobs: number
  readonly localPromptActive: boolean
  readonly meshPrefillChunks: number
  readonly snapshotAHot: boolean
  readonly faultMode: string
  readonly hardwareViolationAdmittedCount: number
  readonly latencyBudgetViolations: number
  readonly presencePayMsatTotal: number
  readonly syncedReservePercent: number
}

class ComputeGovernorTearHarness {
  readonly sched: EffectHostScheduler
  private readonly homeDir: string
  private readonly skipPreemptionBug: boolean
  private governor: SharedOwnerFirstGovernor
  private releaseLocalTurn: (() => void) | null = null
  private localPromptActive = false
  private faultMode: "none" | "battery" | "thermal" | "metal_lock" | "wired_high" | "low_apfs" =
    "none"
  private hardwareViolationAdmittedCount = 0
  private latencyBudgetViolations = 0
  private presencePayMsatTotal = 0
  private syncedReservePercent = 25

  constructor(seed: bigint, skipPreemptionBug: boolean) {
    this.skipPreemptionBug = skipPreemptionBug
    this.homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-gov-tear-"))
    this.sched = new EffectHostScheduler({
      seed,
      maxOpsBeforeYield: 4,
      runtime: {
        seedWallClockAndCrypto: true,
        epochMillis: START_MS
      }
    })
    const synced = syncEarnGovernorConfigFiles(this.homeDir, {
      enabled: true,
      optInWhenLive: true,
      onlyOnAc: true,
      maxGpuTempC: 80,
      gpuIdleAfterSec: 120,
      localKvReservePercent: 25,
      maxWiredCompressorPercent: 78,
      minApfsFreeGib: 35,
      snapshotAQw4pmmapHot: true
    })
    this.syncedReservePercent = synced.localKvReservePercent
    this.governor = new SharedOwnerFirstGovernor({
      earnModeEnabled: true,
      optInWhenLive: true,
      onlyOnAc: true,
      onBattery: false,
      gpuTempC: 52,
      maxGpuTempC: 80,
      idleForSec: 300,
      gpuIdleAfterSec: 120,
      metalLockHeld: false,
      apfsFreeGib: 120,
      minApfsFreeGib: 35,
      wiredCompressorPercent: 45,
      maxWiredCompressorPercent: 78,
      localKvReservePercent: synced.localKvReservePercent,
      snapshotAQw4pmmapHot: true
    })
  }

  private buildFaultOverrides() {
    return {
      onBattery: this.faultMode === "battery",
      gpuTempC: this.faultMode === "thermal" ? 86 : 52,
      metalLockHeld: this.faultMode === "metal_lock",
      wiredCompressorPercent: this.faultMode === "wired_high" ? 84 : 45,
      apfsFreeGib: this.faultMode === "low_apfs" ? 20 : 120
    }
  }

  async act(action: GovernorAction): Promise<GovernorReply> {
    const self = this
    return self.sched.run(
      labelTask(
        `gov:${action.op}`,
        Effect.gen(function* () {
          if (action.op === "setHardwareFault") {
            self.faultMode = action.fault
            return { op: action.op, status: "ok" as const }
          }

          if (action.op === "syncConfig") {
            const synced = syncEarnGovernorConfigFiles(self.homeDir, {
              localKvReservePercent: action.reservePercent
            })
            self.syncedReservePercent = synced.localKvReservePercent
            return { op: action.op, status: "ok" as const }
          }

          if (action.op === "attemptPresencePay") {
            const verified = verifyOaciPq2ServingProof({
              jobId: "presence_only_probe",
              suiteId: OACI_PQ2_SUITE_ID,
              sessionTranscriptDigest: "a".repeat(64),
              canaryVerified: true,
              verifiedPrefillTokens: 0,
              verifiedOutputTokens: 0,
              presenceBeaconOnly: true
            })
            self.presencePayMsatTotal += verified.payoutMsat
            return {
              op: action.op,
              status: "rejected" as const,
              presencePayoutMsat: verified.payoutMsat
            }
          }

          if (action.op === "startLocalPrompt") {
            self.localPromptActive = true
            if (!self.skipPreemptionBug) {
              if (!self.releaseLocalTurn) {
                self.releaseLocalTurn = self.governor.enterForegroundTurn("LOCAL")
              } else {
                self.governor.notifyForegroundActivity("prompt", "LOCAL", START_MS)
              }
              const receipt = self.governor.getLastPreemptionReceipt()
              const within5ms =
                receipt !== null &&
                receipt.withinBudget &&
                receipt.abortLatencyMs < MAX_FOREGROUND_ABORT_LATENCY_MS
              if (!within5ms) {
                self.latencyBudgetViolations += 1
              }
              return {
                op: action.op,
                status: "ok" as const,
                preemptedWithin5ms: within5ms
              }
            }
            return { op: action.op, status: "ok" as const, preemptedWithin5ms: true }
          }

          if (action.op === "finishLocalPrompt") {
            self.localPromptActive = false
            if (self.releaseLocalTurn) {
              const rel = self.releaseLocalTurn
              self.releaseLocalTurn = null
              rel()
            }
            return { op: action.op, status: "ok" as const }
          }

          // action.op === "runMeshWindow"
          const hadFaultAtStart = self.faultMode !== "none"
          const res = yield* Effect.promise(() =>
            self.governor.runGovernedAsync(
              {
                workloadPriority: "MESH",
                ...self.buildFaultOverrides()
              },
              (signal) =>
                new Promise<string>((resolve) => {
                  if (signal.aborted) {
                    resolve("aborted")
                    return
                  }
                  const onAbort = () => resolve("aborted")
                  signal.addEventListener("abort", onAbort, { once: true })
                  self.sched.runtime.fork(
                    Effect.sleep("2 millis").pipe(
                      Effect.andThen(
                        Effect.sync(() => {
                          signal.removeEventListener("abort", onAbort)
                          resolve(`mesh_done_${action.jobSeq}`)
                        })
                      )
                    )
                  )
                })
            )
          )

          if (res.ok) {
            if (hadFaultAtStart && self.faultMode !== "none") {
              self.hardwareViolationAdmittedCount += 1
            }
            return { op: action.op, status: "completed" as const, rejectionReason: null }
          }
          if (res.status === "preempted") {
            const within =
              res.preemptionReceipt === undefined ||
              (res.preemptionReceipt.withinBudget &&
                res.preemptionReceipt.abortLatencyMs < MAX_FOREGROUND_ABORT_LATENCY_MS)
            if (!within) self.latencyBudgetViolations += 1
            return {
              op: action.op,
              status: "preempted" as const,
              rejectionReason: res.reason,
              preemptedWithin5ms: within
            }
          }
          return {
            op: action.op,
            status: "rejected" as const,
            rejectionReason: res.reason
          }
        })
      )
    )
  }

  observe(): GovernorSnapshot {
    return {
      activeMeshJobs: this.governor.getActiveJobCount(),
      localPromptActive: this.localPromptActive,
      meshPrefillChunks: this.governor.getMeshPrefillChunksRemaining(),
      snapshotAHot: this.governor.isSnapshotAHot(),
      faultMode: this.faultMode,
      hardwareViolationAdmittedCount: this.hardwareViolationAdmittedCount,
      latencyBudgetViolations: this.latencyBudgetViolations,
      presencePayMsatTotal: this.presencePayMsatTotal,
      syncedReservePercent: this.syncedReservePercent
    }
  }

  close(): void {
    fs.rmSync(this.homeDir, { recursive: true, force: true })
  }
}

const governorHost = host<
  ComputeGovernorTearHarness,
  GovernorAction,
  GovernorReply,
  GovernorSnapshot
>({
  open: (ctx) =>
    new ComputeGovernorTearHarness(ctx.seed, ctx.bug === "ignore-foreground-preemption"),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  close: (app) => app.close(),
  scheduler: (app) => app.sched
})

export default test<GovernorAction, { seq: number }, { gov: typeof governorHost }>({
  id: "earn-compute-governor-preemption-and-locks",
  description:
    "Owner-First Compute Governor <5ms MESH preemption on local prompt arrival, AC/thermal/#14688 Metal/wired-compressor/APFS gates, Snapshot A KV reserve, and zero presence pay",
  bug: "ignore-foreground-preemption",
  maxSteps: 14,
  concurrency: 2,
  hosts: { gov: governorHost },

  state: () => ({ seq: 1 }),

  choices(w): Choice<GovernorAction>[] {
    const seq = w.state.seq
    return [
      choice({ op: "runMeshWindow", jobSeq: seq }, 6),
      choice({ op: "startLocalPrompt" }, 4),
      choice({ op: "finishLocalPrompt" }, 3),
      choice({ op: "setHardwareFault", fault: "none" }, 3),
      choice({ op: "setHardwareFault", fault: "battery" }, 2),
      choice({ op: "setHardwareFault", fault: "thermal" }, 2),
      choice({ op: "setHardwareFault", fault: "metal_lock" }, 2),
      choice({ op: "setHardwareFault", fault: "wired_high" }, 2),
      choice({ op: "setHardwareFault", fault: "low_apfs" }, 1),
      choice({ op: "syncConfig", reservePercent: 30 }, 1),
      choice({ op: "attemptPresencePay" }, 2)
    ]
  },

  act(w, action) {
    w.state.seq += 1
    w.hosts.gov.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as GovernorReply
    if (sent.action.op === "attemptPresencePay") {
      expect(reply.presencePayoutMsat, "zero-presence-pay-on-beacon").toEqual(0)
    }
    if (reply.preemptedWithin5ms !== undefined) {
      expect(reply.preemptedWithin5ms, "preemption-within-5ms-budget").toEqual(true)
    }
  },

  check(w) {
    const snap = w.snapshots.gov
    expect(snap.snapshotAHot, "snapshot-a-qw4pmmap-stays-hot").toEqual(true)
    expect(snap.presencePayMsatTotal, "zero-cumulative-presence-pay").toEqual(0)
    expect(snap.latencyBudgetViolations, "zero-5ms-preemption-budget-violations").toEqual(0)
    expect(snap.hardwareViolationAdmittedCount, "zero-hardware-fault-admissions").toEqual(0)
    if (snap.localPromptActive) {
      assert(
        snap.activeMeshJobs === 0 && snap.meshPrefillChunks === 0,
        "mesh-preempted-on-local-prompt",
        `Expected 0 active MESH jobs and 0 MESH prefill chunks while local prompt is active (got jobs=${snap.activeMeshJobs}, chunks=${snap.meshPrefillChunks})`
      )
    }
  }
})
