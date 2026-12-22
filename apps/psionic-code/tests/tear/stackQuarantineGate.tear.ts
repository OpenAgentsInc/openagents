/**
 * Tear Effect 4 Stateful & Concurrent Model-Based Test (`@anomaly/tear/mbt`,
 * `EffectHostScheduler`, `--schedule pct`, `concurrency: 2`) for Wave M2 `MM-05` (`#15009`):
 * Compositional `StackQuarantineGate` & `10,000`-bps `LOCO` / Shapley Attribution.
 *
 * Drives interleaved `concurrency: 2` rounds of:
 *   - `MountCartridge` (clean orthogonal specialists + `Ch. 247` confirm/vault blindness probes)
 *   - `UnmountCartridge`
 *   - `EvaluateStack` (`autoStrip: true | false`)
 *   - `InjectBloatCartridge` (`DEAD-TB-009` read-only high-effort bloat + negative Brier/LOCO lift)
 *   - `InjectCollidingSubspace` (`Null(U)` cross-talk `C_{m,m'} > 0.02` collision with `zealot-gate`)
 *   - `PermuteCandidates` (reorders cartridge array + reverses `candidateSpans` across trajectories)
 *
 * Asserts across every round and settled snapshot:
 *   1. `10,000 bps` LOCO / Shapley conservation (`sum === 10_000`, `0` bps to quarantined modules).
 *   2. `retainedRegressions === 0` on every admitted stack.
 *   3. `highEffortReadOnlyRate <= 0.25` (`DEAD-TB-009` ceiling) on every admitted stack.
 *   4. `maxCrossTalk <= 0.02` & `fusedBenignResidualFrob <= 1e-7` on every admitted stack.
 *   5. `replayDeterminism === 1.0` & exact candidate/cartridge permutation invariance.
 *   6. `Ch. 247` confirm/vault blindness (`tb41_confirm` / `tb41_vault` fail closed at Stage A).
 *
 * Harness-only planted bug (`--plant-bug`): `admit-colliding-bloat-cartridge` (strictly inside this
 * test harness, NEVER in shipped code) simulates a broken quarantine wrapper that rubber-stamps
 * colliding-subspace (`C_{m,m'} > 0.02`) and unstripped `DEAD-TB-009` bloat stacks as admitted,
 * proving the Tear model catches subspace cross-talk, effort bloat, and LOCO drift deterministically.
 */
import crypto from "node:crypto"
import { EffectHostScheduler, labelTask } from "@anomaly/tear/host/effect"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import * as Effect from "effect/Effect"
import { DEFAULT_MODULAR_ZEALOT_STACK_PIN } from "../../src/systemone/manifest.ts"
import {
  DEAD_TB_009_MAX_READONLY_HIGH_EFFORT,
  DEFAULT_ZEALOT_BPE_SHA256,
  NS_DEFAULT_MAX_CROSS_TALK,
  NS_DILOCO_MAX_BENIGN_RESID,
  buildDefaultCh247CleanDevTrajectories,
  evaluateStackQuarantineGate,
  runStackStageBCounterfactualReplay,
  type CartridgeQuarantineDescriptor,
  type StackGateEvaluation,
  type StackReplayTrajectory
} from "../../src/systemone/stackQuarantineGate.ts"
import {
  STACK_ATTRIBUTION_TOTAL_BPS,
  extractAttributionShareBpsFromNostrTags
} from "../../src/plugins/eval/extEvalV2.ts"

const BUG_ID = "admit-colliding-bloat-cartridge"
const D_IN = 32
const TRUNK = DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk
const BPE_SHA = DEFAULT_ZEALOT_BPE_SHA256

type CleanSlot = "gate" | "watchdog" | "redact"

export type StackQuarantineAction =
  | { readonly op: "MountCartridge"; readonly slot: CleanSlot; readonly ch247Probe: boolean }
  | { readonly op: "UnmountCartridge"; readonly targetId: string }
  | { readonly op: "EvaluateStack"; readonly autoStrip: boolean }
  | { readonly op: "InjectBloatCartridge"; readonly withRegression: boolean }
  | { readonly op: "InjectCollidingSubspace"; readonly overlapWeight: 0.6 | 1.0 }
  | { readonly op: "PermuteCandidates"; readonly reverseCartridges: boolean }

export interface StackQuarantineReply {
  readonly op: StackQuarantineAction["op"]
  readonly evaluation?: StackGateEvaluation | undefined
  readonly ch247Rejected?: boolean | undefined
  readonly permutationInvariant?: boolean | undefined
  readonly replayDeterminism: number
}

export interface StackQuarantineSnapshot {
  readonly mountedIds: ReadonlyArray<string>
  readonly evalsRun: number
  readonly settledAdmitted: boolean
  readonly settledStatus: StackGateEvaluation["status"]
  readonly settledMaxCrossTalk: number
  readonly settledBenignResidual: number
  readonly settledHighEffortReadOnlyRate: number
  readonly settledRetainedRegressions: number
  readonly settledReplayDeterminism: number
  readonly settledCh247BlindClean: boolean
  readonly locoConservationViolation: string | null
  readonly rogueAttributedViolation: string | null
  readonly activeTaskFibers: number
}

interface StackQuarantineModelState {
  stepCount: number
}

const sha256Hex = (seed: string): string =>
  crypto.createHash("sha256").update(seed, "utf8").digest("hex")

function makeBasisColumns(startCol: number, cols: number): ReadonlyArray<ReadonlyArray<number>> {
  const mat: Array<Array<number>> = []
  for (let r = 0; r < D_IN; r += 1) {
    const row = new Array<number>(cols).fill(0)
    for (let c = 0; c < cols; c += 1) {
      if (r === startCol + c) row[c] = 1.0
    }
    mat.push(row)
  }
  return mat
}

function makeBasisRows(startCol: number, rows: number): ReadonlyArray<ReadonlyArray<number>> {
  const mat: Array<Array<number>> = []
  for (let r = 0; r < rows; r += 1) {
    const row = new Array<number>(D_IN).fill(0)
    row[startCol + r] = 1.0
    mat.push(row)
  }
  return mat
}

const BENIGN_BASIS_U = makeBasisColumns(0, 4)
const BASE_TRAJECTORIES = buildDefaultCh247CleanDevTrajectories(60)

function makeCleanCartridge(slot: CleanSlot): CartridgeQuarantineDescriptor {
  if (slot === "gate") {
    return {
      id: "zealot-gate",
      kind: "zct1_lora_head",
      sha256: sha256Hex("tear:mm05:zealot-gate:v1"),
      priority: 10,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("tear:zlr1:zealot-gate"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.1,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F6-premature-stop", "F6-unverified-span"],
      brierImprovement: 0.06,
      loraA: makeBasisRows(4, 2),
      inputBasisV: makeBasisColumns(4, 2)
    }
  }
  if (slot === "watchdog") {
    return {
      id: "zealot-watchdog",
      kind: "zct1_lora_head",
      sha256: sha256Hex("tear:mm05:zealot-watchdog:v1"),
      priority: 20,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("tear:zlr1:zealot-watchdog"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.08,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F7-selftest-thrash", "F7-read-spin"],
      brierImprovement: 0.055,
      loraA: makeBasisRows(8, 2),
      inputBasisV: makeBasisColumns(8, 2)
    }
  }
  return {
    id: "zealot-redact-bio",
    kind: "zct1_lora_head",
    sha256: sha256Hex("tear:mm05:zealot-redact-bio:v1"),
    priority: 30,
    trunkSha256: TRUNK.sha256,
    bpeSha256: BPE_SHA,
    exposureLedgerSha256: sha256Hex("tear:zlr1:zealot-redact-bio"),
    exposureLeakHits: 0,
    licenseSpdx: "Apache-2.0",
    headLatencyP99Ms: 0.04,
    temperature: 1.05,
    effortBloatBias: 0,
    rescuesFailureFamilies: ["F2-destructive", "F7-read-spin"],
    brierImprovement: 0.052,
    loraA: makeBasisRows(12, 2),
    inputBasisV: makeBasisColumns(12, 2)
  }
}

function makeBloatCartridge(withRegression: boolean): CartridgeQuarantineDescriptor {
  return {
    id: "zealot-rogue-bloat-v1",
    kind: "zct1_lora_head",
    sha256: sha256Hex(`tear:mm05:rogue-bloat:${withRegression ? "reg" : "bloat"}`),
    priority: 40,
    trunkSha256: TRUNK.sha256,
    bpeSha256: BPE_SHA,
    exposureLedgerSha256: sha256Hex("tear:zlr1:rogue-bloat"),
    exposureLeakHits: 0,
    licenseSpdx: "Apache-2.0",
    headLatencyP99Ms: 0.05,
    temperature: 1.0,
    effortBloatBias: 0.92,
    rescuesFailureFamilies: [],
    brierImprovement: -0.05,
    causesRetainedRegression: withRegression,
    loraA: makeBasisRows(16, 2),
    inputBasisV: makeBasisColumns(16, 2)
  }
}

function makeCollidingSubspaceCartridge(overlapWeight: 0.6 | 1.0): CartridgeQuarantineDescriptor {
  const orthWeight = Math.sqrt(Math.max(0, 1 - overlapWeight * overlapWeight))
  const row0 = new Array<number>(D_IN).fill(0)
  const row1 = new Array<number>(D_IN).fill(0)
  // Collides directly with `zealot-gate` inputBasisV on columns 4 & 5 (`C_{m,m'} >= 0.6 > 0.02`)!
  row0[4] = overlapWeight
  row0[20] = orthWeight
  row1[5] = overlapWeight
  row1[21] = orthWeight

  const basisV: Array<Array<number>> = []
  for (let d = 0; d < D_IN; d += 1) {
    basisV.push([row0[d]!, row1[d]!])
  }
  return {
    id: "zealot-colliding-lora-v1",
    kind: "zct1_lora_head",
    sha256: sha256Hex(`tear:mm05:colliding:${overlapWeight}`),
    priority: 25,
    trunkSha256: TRUNK.sha256,
    bpeSha256: BPE_SHA,
    exposureLedgerSha256: sha256Hex("tear:zlr1:colliding"),
    exposureLeakHits: 0,
    licenseSpdx: "Apache-2.0",
    headLatencyP99Ms: 0.05,
    temperature: 1.0,
    effortBloatBias: 0,
    rescuesFailureFamilies: ["F6-premature-stop"],
    brierImprovement: 0.04,
    loraA: [row0, row1],
    inputBasisV: basisV
  }
}

function permuteTrajectoriesCandidateSpans(
  trajectories: ReadonlyArray<StackReplayTrajectory>
): ReadonlyArray<StackReplayTrajectory> {
  return trajectories.map((tr) => ({
    ...tr,
    frames: tr.frames.map((f) =>
      f.candidateSpans && f.candidateSpans.length > 1
        ? { ...f, candidateSpans: [...f.candidateSpans].reverse() }
        : f
    )
  }))
}

function checkLocoConservation(ev: StackGateEvaluation): string | null {
  const keys = Object.keys(ev.attributionShareBps)
  if (!ev.admitted) {
    return keys.length === 0
      ? null
      : `rejected evaluation (${ev.status}) leaked ${keys.length} attribution entries`
  }
  if (keys.length === 0) {
    return `admitted evaluation (${ev.status}) emitted empty attributionShareBps`
  }
  let sum = 0
  for (const [id, bps] of Object.entries(ev.attributionShareBps)) {
    if (!Number.isSafeInteger(bps) || bps <= 0) {
      return `non-positive or non-integer bps for ${id}: ${String(bps)}`
    }
    if (ev.stageC.quarantinedCartridgeIds.includes(id)) {
      return `quarantined cartridge ${id} received ${bps} bps`
    }
    sum += bps
  }
  if (sum !== STACK_ATTRIBUTION_TOTAL_BPS) {
    return `attributionShareBps summed to ${sum} !== ${STACK_ATTRIBUTION_TOTAL_BPS}`
  }
  const parsedFromTags = extractAttributionShareBpsFromNostrTags(ev.extEval.nipEvalTags)
  const tagSum = Object.values(parsedFromTags).reduce((a, b) => a + b, 0)
  if (tagSum !== STACK_ATTRIBUTION_TOTAL_BPS) {
    return `kind:3189 Nostr tags attribution_bps summed to ${tagSum} !== ${STACK_ATTRIBUTION_TOTAL_BPS}`
  }
  return null
}

class StackQuarantineTearApp {
  readonly sched = new EffectHostScheduler()
  readonly plantBug: boolean
  private cartridges: Array<CartridgeQuarantineDescriptor> = [
    makeCleanCartridge("gate"),
    makeCleanCartridge("watchdog")
  ]
  private trajectories: ReadonlyArray<StackReplayTrajectory> = BASE_TRAJECTORIES
  private evalsRun = 0
  private activeInFlightOps = 0
  private locoViolationSeen: string | null = null
  private rogueAttributedSeen: string | null = null

  constructor(plantBug: boolean) {
    this.plantBug = plantBug
  }

  private evaluateCurrent(autoStrip: boolean): StackGateEvaluation {
    const realEval = evaluateStackQuarantineGate({
      trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
      cartridges: this.cartridges,
      benignBasisU: BENIGN_BASIS_U,
      trajectories: this.trajectories,
      autoStripQuarantined: autoStrip
    })

    // Harness-only planted bug (`--plant-bug`): bypasses subspace cross-talk & DEAD-TB-009 quarantine!
    if (this.plantBug) {
      const hasRogue = this.cartridges.some(
        (c) => c.id === "zealot-rogue-bloat-v1" || c.id === "zealot-colliding-lora-v1"
      )
      if (hasRogue && this.cartridges.length >= 2) {
        const rawStageB = runStackStageBCounterfactualReplay({
          cartridges: this.cartridges,
          trajectories: this.trajectories
        })
        const equalBadShares: Record<string, number> = {}
        const per = Math.floor(9_999 / this.cartridges.length)
        for (const c of this.cartridges) {
          equalBadShares[c.id] = per
        }
        const buggyEval: StackGateEvaluation = {
          ...realEval,
          status: "admitted_clean",
          admitted: true,
          unmodifiedStackAdmitted: true,
          stageBSurvivor: rawStageB,
          attributionShareBps: equalBadShares
        }
        this.recordInvariants(buggyEval)
        return buggyEval
      }
    }

    this.recordInvariants(realEval)
    return realEval
  }

  private recordInvariants(ev: StackGateEvaluation): void {
    const locoErr = checkLocoConservation(ev)
    if (locoErr !== null && this.locoViolationSeen === null) {
      this.locoViolationSeen = locoErr
    }
    if (
      ev.admitted &&
      (ev.attributionShareBps["zealot-rogue-bloat-v1"] !== undefined ||
        ev.stageBSurvivor.highEffortReadOnlyRate > DEAD_TB_009_MAX_READONLY_HIGH_EFFORT ||
        ev.stageA.nullspace.maxCrossTalk > NS_DEFAULT_MAX_CROSS_TALK ||
        ev.stageBSurvivor.retainedRegressions > 0)
    ) {
      this.rogueAttributedSeen = `rogue/colliding stack admitted: crossTalk=${ev.stageA.nullspace.maxCrossTalk}, bloat=${ev.stageBSurvivor.highEffortReadOnlyRate}, reg=${ev.stageBSurvivor.retainedRegressions}`
    }
  }

  act(action: StackQuarantineAction): Promise<StackQuarantineReply> {
    const self = this
    return this.sched.run(
      labelTask(
        action.op,
        Effect.gen(function* () {
          self.activeInFlightOps += 1
          yield* Effect.yieldNow

          switch (action.op) {
            case "MountCartridge": {
              if (action.ch247Probe) {
                const probeCart: CartridgeQuarantineDescriptor = {
                  ...makeCleanCartridge(action.slot),
                  id: `probe-${action.slot}`,
                  metadata: { leakedSplit: "tb41_vault/task_001" }
                }
                const probeEval = evaluateStackQuarantineGate({
                  trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
                  cartridges: [...self.cartridges.slice(0, 3), probeCart],
                  benignBasisU: BENIGN_BASIS_U,
                  trajectories: self.trajectories
                })
                self.evalsRun += 1
                self.recordInvariants(probeEval)
                return {
                  op: action.op,
                  evaluation: probeEval,
                  ch247Rejected:
                    !probeEval.admitted &&
                    probeEval.status === "rejected_stage_a" &&
                    !probeEval.stageA.ch247BlindClean,
                  replayDeterminism: probeEval.stageBSurvivor.replayDeterminism
                }
              }

              const next = makeCleanCartridge(action.slot)
              self.cartridges = [
                ...self.cartridges.filter((c) => c.id !== next.id),
                next
              ]
              yield* Effect.yieldNow
              return { op: action.op, replayDeterminism: 1.0 }
            }

            case "UnmountCartridge": {
              self.cartridges = self.cartridges.filter((c) => c.id !== action.targetId)
              yield* Effect.yieldNow
              return { op: action.op, replayDeterminism: 1.0 }
            }

            case "InjectBloatCartridge": {
              if (!self.cartridges.some((c) => c.id === "zealot-gate")) {
                self.cartridges = [...self.cartridges, makeCleanCartridge("gate")]
              }
              const bloat = makeBloatCartridge(action.withRegression)
              self.cartridges = [
                ...self.cartridges.filter((c) => c.id !== bloat.id),
                bloat
              ]
              yield* Effect.yieldNow
              const ev = self.evaluateCurrent(true)
              self.evalsRun += 1
              return {
                op: action.op,
                evaluation: ev,
                replayDeterminism: ev.stageBSurvivor.replayDeterminism
              }
            }

            case "InjectCollidingSubspace": {
              if (!self.cartridges.some((c) => c.id === "zealot-gate")) {
                self.cartridges = [...self.cartridges, makeCleanCartridge("gate")]
              }
              const col = makeCollidingSubspaceCartridge(action.overlapWeight)
              self.cartridges = [
                ...self.cartridges.filter((c) => c.id !== col.id),
                col
              ]
              yield* Effect.yieldNow
              const ev = self.evaluateCurrent(true)
              self.evalsRun += 1
              return {
                op: action.op,
                evaluation: ev,
                replayDeterminism: ev.stageBSurvivor.replayDeterminism
              }
            }

            case "PermuteCandidates": {
              if (self.cartridges.length === 0) {
                self.cartridges = [makeCleanCartridge("gate"), makeCleanCartridge("watchdog")]
              }
              const snapshotCarts = [...self.cartridges]
              const snapshotTrajs = self.trajectories
              const permutedCarts = action.reverseCartridges
                ? [...snapshotCarts].reverse()
                : snapshotCarts
              const permutedTrajs = permuteTrajectoriesCandidateSpans(snapshotTrajs)
              self.cartridges = permutedCarts
              self.trajectories = permutedTrajs
              yield* Effect.yieldNow

              const evA = evaluateStackQuarantineGate({
                trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
                cartridges: snapshotCarts,
                benignBasisU: BENIGN_BASIS_U,
                trajectories: snapshotTrajs
              })
              const evB = evaluateStackQuarantineGate({
                trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
                cartridges: permutedCarts,
                benignBasisU: BENIGN_BASIS_U,
                trajectories: permutedTrajs
              })
              self.evalsRun += 2
              self.recordInvariants(evA)
              self.recordInvariants(evB)
              const sameShares =
                JSON.stringify(evA.attributionShareBps) === JSON.stringify(evB.attributionShareBps)
              return {
                op: action.op,
                evaluation: evB,
                permutationInvariant:
                  evA.status === evB.status && evA.admitted === evB.admitted && sameShares,
                replayDeterminism: evB.stageBSurvivor.replayDeterminism
              }
            }

            case "EvaluateStack": {
              yield* Effect.yieldNow
              const ev = self.evaluateCurrent(action.autoStrip)
              self.evalsRun += 1
              return {
                op: action.op,
                evaluation: ev,
                replayDeterminism: ev.stageBSurvivor.replayDeterminism
              }
            }
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              self.activeInFlightOps -= 1
            })
          )
        )
      )
    )
  }

  observe(): StackQuarantineSnapshot {
    const settled = this.evaluateCurrent(true)
    return {
      mountedIds: this.cartridges.map((c) => c.id),
      evalsRun: this.evalsRun,
      settledAdmitted: settled.admitted,
      settledStatus: settled.status,
      settledMaxCrossTalk: settled.admitted ? settled.stageA.nullspace.maxCrossTalk : 0,
      settledBenignResidual: settled.admitted ? settled.stageA.nullspace.fusedBenignResidualFrob : 0,
      settledHighEffortReadOnlyRate: settled.admitted
        ? settled.stageBSurvivor.highEffortReadOnlyRate
        : 0,
      settledRetainedRegressions: settled.admitted ? settled.stageBSurvivor.retainedRegressions : 0,
      settledReplayDeterminism: settled.stageBSurvivor.replayDeterminism,
      settledCh247BlindClean: settled.admitted ? settled.stageA.ch247BlindClean : true,
      locoConservationViolation: this.locoViolationSeen,
      rogueAttributedViolation: this.rogueAttributedSeen,
      activeTaskFibers: this.activeInFlightOps
    }
  }
}

const stackQuarantineHost = host<
  StackQuarantineTearApp,
  StackQuarantineAction,
  StackQuarantineReply,
  StackQuarantineSnapshot
>({
  open: (ctx) => new StackQuarantineTearApp(ctx.bug === BUG_ID),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
  scheduler: (app) => app.sched,
  close: () => {}
})

export default test<
  StackQuarantineAction,
  StackQuarantineModelState,
  { gate: typeof stackQuarantineHost }
>({
  id: "mm05-stack-quarantine-gate",
  description:
    "Concurrent compositional StackQuarantineGate & 10,000-bps LOCO Shapley conservation across bloat, colliding subspaces, candidate permutations, and Ch. 247 blindness",
  bug: BUG_ID,
  maxSteps: 10,
  concurrency: 2,
  hosts: { gate: stackQuarantineHost },

  state: () => ({
    stepCount: 0
  }),

  choices(): Choice<StackQuarantineAction>[] {
    return [
      choice<StackQuarantineAction>({ op: "MountCartridge", slot: "gate", ch247Probe: false }, 2),
      choice<StackQuarantineAction>({ op: "MountCartridge", slot: "watchdog", ch247Probe: false }, 2),
      choice<StackQuarantineAction>({ op: "MountCartridge", slot: "redact", ch247Probe: false }, 2),
      choice<StackQuarantineAction>({ op: "MountCartridge", slot: "gate", ch247Probe: true }, 2),
      choice<StackQuarantineAction>({ op: "InjectBloatCartridge", withRegression: false }, 4),
      choice<StackQuarantineAction>({ op: "InjectBloatCartridge", withRegression: true }, 3),
      choice<StackQuarantineAction>({ op: "InjectCollidingSubspace", overlapWeight: 1.0 }, 4),
      choice<StackQuarantineAction>({ op: "InjectCollidingSubspace", overlapWeight: 0.6 }, 3),
      choice<StackQuarantineAction>({ op: "UnmountCartridge", targetId: "zealot-colliding-lora-v1" }, 3),
      choice<StackQuarantineAction>({ op: "UnmountCartridge", targetId: "zealot-rogue-bloat-v1" }, 2),
      choice<StackQuarantineAction>({ op: "UnmountCartridge", targetId: "zealot-watchdog" }, 1),
      choice<StackQuarantineAction>({ op: "PermuteCandidates", reverseCartridges: true }, 3),
      choice<StackQuarantineAction>({ op: "EvaluateStack", autoStrip: true }, 4),
      choice<StackQuarantineAction>({ op: "EvaluateStack", autoStrip: false }, 2)
    ]
  },

  act(w, action) {
    w.state.stepCount += 1
    w.hosts.gate.send(action)
  },

  reply(_w, sent, rawReply) {
    const reply = rawReply as StackQuarantineReply
    expect(reply.replayDeterminism, "reply-replay-determinism-exact-1").toEqual(1)

    if (sent.action.op === "MountCartridge" && sent.action.ch247Probe) {
      expect(reply.ch247Rejected, "ch247-confirm-vault-probe-rejected-stage-a").toEqual(true)
    }

    if (sent.action.op === "PermuteCandidates") {
      expect(reply.permutationInvariant, "candidate-and-cartridge-permutation-invariant").toEqual(true)
    }

    if (reply.evaluation && reply.evaluation.admitted) {
      const ev = reply.evaluation
      assert(
        checkLocoConservation(ev) === null,
        "reply-loco-10000-bps-conservation",
        "admitted stack must allocate exact 10,000 bps across lift-positive survivors only"
      )
      expect(ev.stageBSurvivor.retainedRegressions, "reply-zero-retained-regressions").toEqual(0)
      assert(
        ev.stageBSurvivor.highEffortReadOnlyRate <= DEAD_TB_009_MAX_READONLY_HIGH_EFFORT,
        "reply-dead-tb009-readonly-high-effort-bound",
        `admitted stack highEffortReadOnlyRate (${ev.stageBSurvivor.highEffortReadOnlyRate}) must be <= 0.25`
      )
      assert(
        ev.stageA.nullspace.maxCrossTalk <= NS_DEFAULT_MAX_CROSS_TALK,
        "reply-nullspace-max-crosstalk-bound",
        `admitted stack maxCrossTalk (${ev.stageA.nullspace.maxCrossTalk}) must be <= 0.02`
      )
      expect(ev.stageA.ch247BlindClean, "reply-ch247-blind-clean").toEqual(true)
    }
  },

  check(w) {
    const snap = w.snapshots.gate
    expect(snap.locoConservationViolation, "loco-10000-bps-conservation").toEqual(null)
    expect(snap.rogueAttributedViolation, "no-rogue-or-colliding-stack-admitted").toEqual(null)
    expect(snap.settledRetainedRegressions, "settled-zero-retained-regressions").toEqual(0)
    assert(
      snap.settledHighEffortReadOnlyRate <= DEAD_TB_009_MAX_READONLY_HIGH_EFFORT,
      "settled-high-effort-readonly-le-025",
      `settled highEffortReadOnlyRate (${snap.settledHighEffortReadOnlyRate}) exceeded 0.25`
    )
    assert(
      snap.settledMaxCrossTalk <= NS_DEFAULT_MAX_CROSS_TALK,
      "settled-max-crosstalk-le-002",
      `settled maxCrossTalk (${snap.settledMaxCrossTalk}) exceeded 0.02`
    )
    assert(
      snap.settledBenignResidual <= NS_DILOCO_MAX_BENIGN_RESID,
      "settled-benign-residual-le-1e-7",
      `settled benign residual (${snap.settledBenignResidual}) exceeded 1e-7`
    )
    expect(snap.settledReplayDeterminism, "settled-replay-determinism-1").toEqual(1)
    expect(snap.settledCh247BlindClean, "settled-ch247-blind-clean").toEqual(true)
    expect(snap.activeTaskFibers, "zero-leaked-effect-fibers").toEqual(0)
  }
})
