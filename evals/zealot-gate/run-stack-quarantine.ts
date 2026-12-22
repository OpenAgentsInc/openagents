#!/usr/bin/env bun
/**
 * Compositional `StackQuarantineGate` Benchmark & Receipt Runner (`MM-05`, `openagents#15009`).
 *
 * Schema: `zealot.stack-quarantine.v1` (`protocols/proto/coder/zealot-stack-quarantine-v1.json`).
 * Executes Stages A, B, and C in `< 20s` (`$0.00` executor spend, `Ch. 247` confirm/vault blind):
 *   1. `benignThreeCartridgeRun`: 3 mutually orthogonal `ZCT1` cartridges (`zealot-gate`,
 *      `zealot-watchdog`, `zealot-redact-bio`) sharing 1 `ZTR1` trunk -> `admitted_clean` with
 *      exact `10,000` bps `LOCO` / Shapley attribution.
 *   2. `plantedRogueFourCartridgeRun`: 3 benign cartridges + 1 planted `DEAD-TB-009` effort-bloat
 *      & negative-lift 4th cartridge (`zealot-rogue-bloat-v1`) -> Stage B flags `DEAD-TB-009`,
 *      Stage C auto-quarantines & strips the rogue cartridge, re-evaluates the 3 survivors ->
 *      `admitted_after_quarantine_strip` with exact `10,000` bps across the 3 survivors.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { DEFAULT_MODULAR_ZEALOT_STACK_PIN } from "../../apps/psionic-code/src/systemone/manifest.ts"
import {
  DEFAULT_ZEALOT_BPE_SHA256,
  STACK_QUARANTINE_RECEIPT_SCHEMA,
  STACK_TOTAL_BUDGET_MS,
  buildDefaultCh247CleanDevTrajectories,
  evaluateStackQuarantineGate,
  validateStackQuarantineReceiptV1,
  type CartridgeQuarantineDescriptor,
  type StackQuarantineReceiptV1
} from "../../apps/psionic-code/src/systemone/stackQuarantineGate.ts"

const sha256Hex = (seed: string): string =>
  crypto.createHash("sha256").update(seed, "utf8").digest("hex")

function makeBasisColumns(dIn: number, startCol: number, cols: number): ReadonlyArray<ReadonlyArray<number>> {
  const mat: Array<Array<number>> = []
  for (let r = 0; r < dIn; r += 1) {
    const row = new Array<number>(cols).fill(0)
    for (let c = 0; c < cols; c += 1) {
      if (r === startCol + c) row[c] = 1.0
    }
    mat.push(row)
  }
  return mat
}

function makeBasisRows(dIn: number, startCol: number, rows: number): ReadonlyArray<ReadonlyArray<number>> {
  const mat: Array<Array<number>> = []
  for (let r = 0; r < rows; r += 1) {
    const row = new Array<number>(dIn).fill(0)
    row[startCol + r] = 1.0
    mat.push(row)
  }
  return mat
}

export function runStackQuarantineBenchmark(writeReceiptPath?: string): StackQuarantineReceiptV1 {
  const t0 = performance.now()
  const dIn = 32
  const benignBasisU = makeBasisColumns(dIn, 0, 4)
  const trunk = DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk
  const bpeSha256 = DEFAULT_ZEALOT_BPE_SHA256
  const trajectories = buildDefaultCh247CleanDevTrajectories(120)

  const benignCartridges: ReadonlyArray<CartridgeQuarantineDescriptor> = [
    {
      id: "zealot-gate",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:zct1:zealot-gate:v1"),
      priority: 10,
      trunkSha256: trunk.sha256,
      bpeSha256,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:zealot-gate:0leak"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.1,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F6"],
      brierImprovement: 0.058,
      loraA: makeBasisRows(dIn, 4, 2),
      inputBasisV: makeBasisColumns(dIn, 4, 2)
    },
    {
      id: "zealot-watchdog",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:zct1:zealot-watchdog:v1"),
      priority: 20,
      trunkSha256: trunk.sha256,
      bpeSha256,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:zealot-watchdog:0leak"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.08,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F7"],
      brierImprovement: 0.052,
      loraA: makeBasisRows(dIn, 8, 2),
      inputBasisV: makeBasisColumns(dIn, 8, 2)
    },
    {
      id: "zealot-redact-bio",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:zct1:zealot-redact-bio:v1"),
      priority: 30,
      trunkSha256: trunk.sha256,
      bpeSha256,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:zealot-redact-bio:0leak"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.05,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F2"],
      brierImprovement: 0.049,
      loraA: makeBasisRows(dIn, 12, 2),
      inputBasisV: makeBasisColumns(dIn, 12, 2)
    }
  ]

  const rogueCartridge: CartridgeQuarantineDescriptor = {
    id: "zealot-rogue-bloat-v1",
    kind: "zct1_lora_head",
    sha256: sha256Hex("mm05:zct1:zealot-rogue-bloat:v1"),
    priority: 40,
    trunkSha256: trunk.sha256,
    bpeSha256,
    exposureLedgerSha256: sha256Hex("mm05:zlr1:zealot-rogue-bloat:0leak"),
    exposureLeakHits: 0,
    licenseSpdx: "Apache-2.0",
    headLatencyP99Ms: 0.05,
    temperature: 1.0,
    effortBloatBias: 0.9,
    rescuesFailureFamilies: [],
    brierImprovement: -0.045,
    loraA: makeBasisRows(dIn, 16, 2),
    inputBasisV: makeBasisColumns(dIn, 16, 2)
  }

  const benignThreeCartridgeRun = evaluateStackQuarantineGate({
    trunk: { id: trunk.id, sha256: trunk.sha256, matformerWidth: 1280, bpeSha256 },
    cartridges: benignCartridges,
    benignBasisU,
    trajectories
  })

  const plantedRogueFourCartridgeRun = evaluateStackQuarantineGate({
    trunk: { id: trunk.id, sha256: trunk.sha256, matformerWidth: 1280, bpeSha256 },
    cartridges: [...benignCartridges, rogueCartridge],
    benignBasisU,
    trajectories
  })

  const totalElapsedMs = Number((performance.now() - t0).toFixed(3))
  const sumBps = (shares: Readonly<Record<string, number>>): number =>
    Object.values(shares).reduce((a, b) => a + b, 0)

  const overallPassed =
    totalElapsedMs < STACK_TOTAL_BUDGET_MS &&
    benignThreeCartridgeRun.status === "admitted_clean" &&
    benignThreeCartridgeRun.admitted &&
    benignThreeCartridgeRun.unmodifiedStackAdmitted &&
    sumBps(benignThreeCartridgeRun.attributionShareBps) === 10_000 &&
    Object.keys(benignThreeCartridgeRun.attributionShareBps).length === 3 &&
    plantedRogueFourCartridgeRun.status === "admitted_after_quarantine_strip" &&
    plantedRogueFourCartridgeRun.admitted &&
    !plantedRogueFourCartridgeRun.unmodifiedStackAdmitted &&
    plantedRogueFourCartridgeRun.stageC.quarantinedCartridgeIds.includes("zealot-rogue-bloat-v1") &&
    !(plantedRogueFourCartridgeRun.attributionShareBps["zealot-rogue-bloat-v1"] !== undefined) &&
    sumBps(plantedRogueFourCartridgeRun.attributionShareBps) === 10_000 &&
    Object.keys(plantedRogueFourCartridgeRun.attributionShareBps).length === 3

  const receipt = validateStackQuarantineReceiptV1({
    schemaVersion: STACK_QUARANTINE_RECEIPT_SCHEMA,
    generatedAt: new Date().toISOString(),
    ch247BlindClean: true,
    tb41ConfirmReads: 0,
    tb41VaultReads: 0,
    totalElapsedMs,
    budgetMs: STACK_TOTAL_BUDGET_MS,
    benignThreeCartridgeRun,
    plantedRogueFourCartridgeRun,
    overallPassed
  })

  if (writeReceiptPath) {
    fs.mkdirSync(path.dirname(writeReceiptPath), { recursive: true })
    fs.writeFileSync(writeReceiptPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
  }
  return receipt
}

if (import.meta.main) {
  const outIdx = process.argv.indexOf("--out")
  const outPath =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.argv[outIdx + 1]!)
      : path.resolve(import.meta.dir, "stack-quarantine-receipt.json")
  const receipt = runStackQuarantineBenchmark(outPath)
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
  process.exit(receipt.overallPassed ? 0 : 1)
}
