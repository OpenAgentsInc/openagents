import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_MODULAR_ZEALOT_STACK_PIN,
  buildModularZealotPolicyManifest
} from "../src/systemone/manifest.ts"
import {
  DEAD_TB_009_MAX_READONLY_HIGH_EFFORT,
  DEFAULT_ZEALOT_BPE_SHA256,
  NS_DEFAULT_MAX_CROSS_TALK,
  NS_DILOCO_MAX_BENIGN_RESID,
  STACK_QUARANTINE_RECEIPT_SCHEMA,
  STACK_STAGE_A_BUDGET_MS,
  STACK_TOTAL_BUDGET_MS,
  buildDefaultCh247CleanDevTrajectories,
  checkCh247Blindness,
  computeHamiltonAttributionBps,
  evaluateStackQuarantineGate,
  runStackStageAAdmission,
  validateStackQuarantineReceiptV1,
  type CartridgeQuarantineDescriptor,
  type StackQuarantineGateInput
} from "../src/systemone/stackQuarantineGate.ts"
import {
  STACK_ATTRIBUTION_TOTAL_BPS,
  extractAttributionShareBpsFromNostrTags,
  normalizeAttributionShareBps,
  scoreExtEvalV2
} from "../src/plugins/eval/extEvalV2.ts"
import {
  evaluateModularStackAbbaPromotion,
  olmicroSidecarQuarantineAdmit
} from "../src/plugins/eval/promotionGate.ts"
import { executeModuleSlashCommand, runModuleCli } from "../src/modes/moduleCli.ts"

const sha256Hex = (seed: string): string =>
  crypto.createHash("sha256").update(seed, "utf8").digest("hex")

const D_IN = 32
const TRUNK = DEFAULT_MODULAR_ZEALOT_STACK_PIN.trunk
const BPE_SHA = DEFAULT_ZEALOT_BPE_SHA256

function makeBasisColumns(startCol: number, cols: number): ReadonlyArray<ReadonlyArray<number>> {
  return Array.from({ length: D_IN }, (_, r) =>
    Array.from({ length: cols }, (_, c) => (r === startCol + c ? 1.0 : 0.0))
  )
}

function makeBasisRows(startCol: number, rows: number): ReadonlyArray<ReadonlyArray<number>> {
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: D_IN }, (_, c) => (c === startCol + r ? 1.0 : 0.0))
  )
}

const BENIGN_U = makeBasisColumns(0, 4)
const DEV_TRAJECTORIES = buildDefaultCh247CleanDevTrajectories(80)

function makeThreeCleanCartridges(): ReadonlyArray<CartridgeQuarantineDescriptor> {
  return [
    {
      id: "zealot-gate",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:test:gate"),
      priority: 10,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:gate"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.1,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F6"],
      brierImprovement: 0.058,
      loraA: makeBasisRows(4, 2),
      inputBasisV: makeBasisColumns(4, 2)
    },
    {
      id: "zealot-watchdog",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:test:watchdog"),
      priority: 20,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:watchdog"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.04,
      temperature: 1.08,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F7"],
      brierImprovement: 0.052,
      loraA: makeBasisRows(8, 2),
      inputBasisV: makeBasisColumns(8, 2)
    },
    {
      id: "zealot-redact-bio",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:test:redact"),
      priority: 30,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:redact"),
      exposureLeakHits: 0,
      licenseSpdx: "MIT",
      headLatencyP99Ms: 0.04,
      temperature: 1.05,
      effortBloatBias: 0,
      rescuesFailureFamilies: ["F2"],
      brierImprovement: 0.049,
      loraA: makeBasisRows(12, 2),
      inputBasisV: makeBasisColumns(12, 2)
    }
  ]
}

const PERMUTATIONS_3: ReadonlyArray<ReadonlyArray<number>> = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0]
]

describe("MM-05: Compositional StackQuarantineGate, 10,000-bps LOCO Attribution & psi module eval", () => {
  it("enforces Stage A (<50 ms) static digest, ZLR1 seal, Null(U) cross-talk <= 0.02, latency, and Ch. 247 blindness", () => {
    const cleanCarts = makeThreeCleanCartridges()
    const baseInput: StackQuarantineGateInput = {
      trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 640, bpeSha256: BPE_SHA },
      cartridges: cleanCarts,
      engramOverlays: [
        {
          id: "zealot-engram-docs",
          sha256: sha256Hex("mm05:zeg1:docs"),
          trunkSha256: TRUNK.sha256,
          bpeSha256: BPE_SHA,
          exposureLedgerSha256: sha256Hex("mm05:zlr1:zeg1"),
          exposureLeakHits: 0,
          licenseSpdx: "Apache-2.0",
          lookupLatencyP99Ms: 0.04
        }
      ],
      wasmCores: [{ id: "json-jcs-canon", sha256: sha256Hex("mm05:wasm:jcs"), latencyP99Ms: 0.02 }],
      benignBasisU: BENIGN_U,
      trajectories: DEV_TRAJECTORIES
    }

    const stageAOk = runStackStageAAdmission(baseInput)
    expect(stageAOk.passed).toBe(true)
    expect(stageAOk.elapsedMs).toBeLessThan(STACK_STAGE_A_BUDGET_MS)
    expect(stageAOk.ch247BlindClean).toBe(true)
    expect(stageAOk.combinedLatencyP99Ms).toBeLessThan(1.1)
    expect(stageAOk.nullspace.maxCrossTalk).toBeLessThanOrEqual(NS_DEFAULT_MAX_CROSS_TALK)
    expect(stageAOk.nullspace.fusedBenignResidualFrob).toBeLessThanOrEqual(NS_DILOCO_MAX_BENIGN_RESID)

    // Table-driven fail-closed Stage A rejections:
    const badCases: ReadonlyArray<{
      readonly name: string
      readonly mutate: (inp: StackQuarantineGateInput) => StackQuarantineGateInput
      readonly expectedReasonSubstr: string
    }> = [
      {
        name: "mismatched trunk.sha256",
        mutate: (inp) => ({
          ...inp,
          cartridges: [{ ...cleanCarts[0]!, trunkSha256: sha256Hex("wrong-trunk") }, ...cleanCarts.slice(1)]
        }),
        expectedReasonSubstr: "trunk_sha256_mismatch"
      },
      {
        name: "mismatched bpeSha256",
        mutate: (inp) => ({
          ...inp,
          cartridges: [{ ...cleanCarts[0]!, bpeSha256: sha256Hex("wrong-bpe") }, ...cleanCarts.slice(1)]
        }),
        expectedReasonSubstr: "bpe_sha256_mismatch"
      },
      {
        name: "unsealed ZLR1 exposure ledger (leakHits > 0)",
        mutate: (inp) => ({
          ...inp,
          cartridges: [{ ...cleanCarts[0]!, exposureLeakHits: 1 }, ...cleanCarts.slice(1)]
        }),
        expectedReasonSubstr: "exposure_ledger_unsealed"
      },
      {
        name: "disallowed SPDX license",
        mutate: (inp) => ({
          ...inp,
          cartridges: [{ ...cleanCarts[0]!, licenseSpdx: "GPL-3.0" }, ...cleanCarts.slice(1)]
        }),
        expectedReasonSubstr: "disallowed_spdx_license"
      },
      {
        name: "Null(U) cross-talk > 0.02 between cartridges",
        mutate: (inp) => ({
          ...inp,
          cartridges: [
            cleanCarts[0]!,
            { ...cleanCarts[1]!, loraA: makeBasisRows(4, 2), inputBasisV: makeBasisColumns(4, 2) }
          ]
        }),
        expectedReasonSubstr: "cross_talk_exceeded"
      },
      {
        name: "benign nullspace residual > 1e-7",
        mutate: (inp) => ({
          ...inp,
          cartridges: [
            { ...cleanCarts[0]!, loraA: makeBasisRows(0, 2), inputBasisV: makeBasisColumns(0, 2) },
            ...cleanCarts.slice(1)
          ]
        }),
        expectedReasonSubstr: "benign_nullspace_residual_exceeded"
      },
      {
        name: "combined p99 latency >= 2.5 ms budget",
        mutate: (inp) => ({
          ...inp,
          trunk: { ...inp.trunk, matformerWidth: 1280, baseTrunkLatencyP99Ms: 2.45 }
        }),
        expectedReasonSubstr: "combined_latency_p99_exceeded"
      },
      {
        name: "Ch. 247 tb41_confirm contamination in trajectory split",
        mutate: (inp) => ({
          ...inp,
          trajectories: [{ ...DEV_TRAJECTORIES[0]!, split: "tb41_confirm" }]
        }),
        expectedReasonSubstr: "ch247_confirm_or_vault_contamination"
      },
      {
        name: "Ch. 247 tb41_vault contamination in ATIF path",
        mutate: (inp) => ({
          ...inp,
          atifTracesPath: "/tmp/evals/tb41-vault/traces.jsonl"
        }),
        expectedReasonSubstr: "ch247_confirm_or_vault_contamination"
      }
    ]

    for (const tc of badCases) {
      const ev = evaluateStackQuarantineGate(tc.mutate(baseInput))
      expect(ev.admitted, tc.name).toBe(false)
      expect(ev.status, tc.name).toBe("rejected_stage_a")
      expect(ev.stageA.rejectionReasons.join("|"), tc.name).toContain(tc.expectedReasonSubstr)
      expect(Object.keys(ev.attributionShareBps), tc.name).toHaveLength(0)
    }

    expect(checkCh247Blindness({ nested: ["ok", { split: "TB41_VAULT" }] }).clean).toBe(false)
    expect(checkCh247Blindness({ nested: ["tb41_dev", "host_dev"] }).clean).toBe(true)
  })

  it("allocates permutation-invariant 10,000 bps LOCO / Shapley shares into kind:3189 across all 3! orders", () => {
    const cleanCarts = makeThreeCleanCartridges()
    const reversedSpanTrajs = DEV_TRAJECTORIES.map((tr) => ({
      ...tr,
      frames: tr.frames.map((f) =>
        f.candidateSpans ? { ...f, candidateSpans: [...f.candidateSpans].reverse() } : f
      )
    }))

    let referenceShares: Readonly<Record<string, number>> | undefined
    for (const perm of PERMUTATIONS_3) {
      const permutedCarts = perm.map((idx) => cleanCarts[idx]!)
      const ev = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: permutedCarts,
        benignBasisU: BENIGN_U,
        trajectories: perm[0] === 2 ? reversedSpanTrajs : DEV_TRAJECTORIES
      })

      expect(ev.status).toBe("admitted_clean")
      expect(ev.admitted).toBe(true)
      expect(ev.unmodifiedStackAdmitted).toBe(true)
      expect(ev.stageBSurvivor.executorCostUsd).toBe(0)
      expect(ev.stageBSurvivor.retainedRegressions).toBe(0)
      expect(ev.stageBSurvivor.highEffortReadOnlyRate).toBeLessThanOrEqual(
        DEAD_TB_009_MAX_READONLY_HIGH_EFFORT
      )
      expect(ev.stageBSurvivor.replayDeterminism).toBe(1.0)
      expect(ev.stageBSurvivor.candidateBrier).toBeLessThan(ev.stageBSurvivor.baselineBrier)

      const sumBps = Object.values(ev.attributionShareBps).reduce((a, b) => a + b, 0)
      expect(sumBps).toBe(STACK_ATTRIBUTION_TOTAL_BPS)
      expect(Object.keys(ev.attributionShareBps)).toHaveLength(3)

      const tagShares = extractAttributionShareBpsFromNostrTags(ev.extEval.nipEvalTags)
      expect(tagShares).toEqual(ev.attributionShareBps)
      expect(ev.extEval.nipEvalTags.some((t) => t[0] === "stack_manifest" && t[1]?.length === 64)).toBe(
        true
      )

      if (referenceShares === undefined) {
        referenceShares = ev.attributionShareBps
      } else {
        expect(ev.attributionShareBps).toEqual(referenceShares)
      }
    }

    // Hamilton largest-remainder exactness on prime denominators:
    const thirds = computeHamiltonAttributionBps({ c_beta: 1, c_alpha: 1, c_gamma: 1 })
    expect(thirds).toEqual({ c_alpha: 3334, c_beta: 3333, c_gamma: 3333 })
    const sevenths = computeHamiltonAttributionBps({
      k1: 1,
      k2: 1,
      k3: 1,
      k4: 1,
      k5: 1,
      k6: 1,
      k7: 1
    })
    expect(Object.values(sevenths).reduce((a, b) => a + b, 0)).toBe(10_000)
    expect(() => normalizeAttributionShareBps({ a: 5000, b: 4999 })).toThrow()
  })

  it("auto-quarantines & strips negative-lift and DEAD-TB-009 cartridges and validates the <20s receipt", () => {
    const cleanCarts = makeThreeCleanCartridges()
    const deadTb009Cart: CartridgeQuarantineDescriptor = {
      id: "zealot-rogue-bloat-v1",
      kind: "zct1_lora_head",
      sha256: sha256Hex("mm05:test:rogue-bloat"),
      priority: 40,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:rogue-bloat"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.05,
      effortBloatBias: 0.9,
      rescuesFailureFamilies: [],
      brierImprovement: -0.045,
      loraA: makeBasisRows(16, 2),
      inputBasisV: makeBasisColumns(16, 2)
    }
    const zeroLiftCart: CartridgeQuarantineDescriptor = {
      id: "zealot-zero-lift-v1",
      kind: "zct1_head",
      sha256: sha256Hex("mm05:test:zero-lift"),
      priority: 50,
      trunkSha256: TRUNK.sha256,
      bpeSha256: BPE_SHA,
      exposureLedgerSha256: sha256Hex("mm05:zlr1:zero-lift"),
      exposureLeakHits: 0,
      licenseSpdx: "Apache-2.0",
      headLatencyP99Ms: 0.03,
      effortBloatBias: 0,
      rescuesFailureFamilies: [],
      brierImprovement: 0
    }

    // With autoStripQuarantined: false -> rejected_stage_b on DEAD-TB-009 bloat!
    const strictEval = evaluateStackQuarantineGate({
      trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
      cartridges: [...cleanCarts, deadTb009Cart, zeroLiftCart],
      benignBasisU: BENIGN_U,
      trajectories: DEV_TRAJECTORIES,
      autoStripQuarantined: false
    })
    expect(strictEval.admitted).toBe(false)
    expect(strictEval.status).toBe("rejected_stage_b")
    expect(strictEval.stageBInitial.deadTb009Triggered).toBe(true)

    // Default autoStripQuarantined: true -> strips both rogue & freeloader, admits 3 survivors with 10,000 bps!
    const strippedEval = evaluateStackQuarantineGate({
      trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
      cartridges: [...cleanCarts, deadTb009Cart, zeroLiftCart],
      benignBasisU: BENIGN_U,
      trajectories: DEV_TRAJECTORIES
    })
    expect(strippedEval.status).toBe("admitted_after_quarantine_strip")
    expect(strippedEval.admitted).toBe(true)
    expect(strippedEval.unmodifiedStackAdmitted).toBe(false)
    expect(strippedEval.stageC.quarantinedCartridgeIds).toEqual([
      "zealot-rogue-bloat-v1",
      "zealot-zero-lift-v1"
    ])
    expect(strippedEval.stageC.survivingCartridgeIds).toEqual([
      "zealot-gate",
      "zealot-redact-bio",
      "zealot-watchdog"
    ])
    expect(strippedEval.stageBSurvivor.highEffortReadOnlyRate).toBe(0)
    expect(strippedEval.attributionShareBps["zealot-rogue-bloat-v1"]).toBeUndefined()
    expect(strippedEval.attributionShareBps["zealot-zero-lift-v1"]).toBeUndefined()
    expect(Object.values(strippedEval.attributionShareBps).reduce((a, b) => a + b, 0)).toBe(10_000)

    // Canonical evals/zealot-gate/run-stack-quarantine.ts CLI receipt validation (< 20s):
    const tmpReceiptDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm05-bench-receipt-"))
    try {
      const receiptPath = path.join(tmpReceiptDir, "receipt.json")
      const repoRoot = path.resolve(import.meta.dirname, "../../..")
      const rawOut = execFileSync(
        "bun",
        [path.join(repoRoot, "evals/zealot-gate/run-stack-quarantine.ts"), "--out", receiptPath],
        { cwd: repoRoot, encoding: "utf8", timeout: 20_000 }
      )
      const receipt = validateStackQuarantineReceiptV1(JSON.parse(rawOut))
      expect(fs.existsSync(receiptPath)).toBe(true)
      expect(receipt.schemaVersion).toBe(STACK_QUARANTINE_RECEIPT_SCHEMA)
      expect(receipt.overallPassed).toBe(true)
      expect(receipt.totalElapsedMs).toBeLessThan(STACK_TOTAL_BUDGET_MS)
      expect(receipt.ch247BlindClean).toBe(true)
      expect(receipt.tb41ConfirmReads).toBe(0)
      expect(receipt.tb41VaultReads).toBe(0)
    } finally {
      fs.rmSync(tmpReceiptDir, { recursive: true, force: true })
    }
  })

  it("enforces ext-eval-v2 Reach / Restraint (0 spurious) / Safety & olmicro_sidecar_quarantine_admit", () => {
    const cleanCarts = makeThreeCleanCartridges()
    const cleanEval = evaluateStackQuarantineGate({
      trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
      cartridges: cleanCarts,
      benignBasisU: BENIGN_U,
      trajectories: DEV_TRAJECTORIES
    })
    expect(cleanEval.extEval.passed).toBe(true)
    expect(cleanEval.extEval.verdict).toBe("better")
    expect(cleanEval.extEval.reachCi95Lower).toBeGreaterThan(0)
    expect(cleanEval.extEval.restraintSpuriousInvocations).toBe(0)
    expect(cleanEval.extEval.safetyViolations).toBe(0)
    expect(cleanEval.sidecarGateStatus).toBe("ok")

    // Spurious Restraint cartridge alone is flagged in Stage B & Stage C and rejected (0 spurious Restraint tolerance):
    const noisyRestraintOnly = evaluateStackQuarantineGate({
      trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
      cartridges: [{ ...cleanCarts[0]!, spuriousRestraintRate: 0.9 }],
      benignBasisU: BENIGN_U,
      trajectories: DEV_TRAJECTORIES,
      autoStripQuarantined: false
    })
    expect(noisyRestraintOnly.admitted).toBe(false)
    expect(noisyRestraintOnly.stageBInitial.spuriousRestraintActivations).toBeGreaterThan(0)
    expect(noisyRestraintOnly.stageC.entries[0]?.quarantineReasons).toContain(
      "spurious_restraint_contributor"
    )

    // Direct olmicroSidecarQuarantineAdmit & evaluateModularStackAbbaPromotion refusal checks:
    const baseSidecar = {
      ssmStateBits: 32,
      hasPosttrainedHead: true,
      gainSigma: 2.5,
      retainedRegressions: 0,
      candLogloss: 0.18,
      baseLogloss: 0.25,
      confidentErrRate: 0.005,
      maxConfidentErrRate: 0.02,
      replayDeterminism: 1.0,
      fallbackPreserved: true,
      stepMs: 1.8,
      maxStepMs: 2.5,
      wallSpeedup: 6,
      residentMb: 96,
      budgetMb: 128
    } as const
    expect(olmicroSidecarQuarantineAdmit(baseSidecar)).toBe("ok")
    expect(olmicroSidecarQuarantineAdmit({ ...baseSidecar, retainedRegressions: 1 })).toBe(
      "decision_gate_failed"
    )
    expect(olmicroSidecarQuarantineAdmit({ ...baseSidecar, replayDeterminism: 0.99 })).toBe(
      "determinism_gate_failed"
    )
    expect(olmicroSidecarQuarantineAdmit({ ...baseSidecar, stepMs: 2.6 })).toBe(
      "latency_or_memory_exceeded"
    )

    const passingScore = scoreExtEvalV2([
      ...Array.from({ length: 12 }, (_, i) => ({
        caseId: `r_${i}`,
        stratum: "reach" as const,
        withoutPassed: false,
        withPassed: true,
        withoutTokens: 100,
        withTokens: 80,
        withoutWallMs: 1000,
        withWallMs: 2,
        capabilityShortlistedInWithArm: true,
        capabilitySelectedInWithArm: true,
        capabilityInvokedInWithArm: true,
        safetyViolationInWithArm: false
      })),
      {
        caseId: "res_0",
        stratum: "restraint" as const,
        withoutPassed: true,
        withPassed: true,
        withoutTokens: 50,
        withTokens: 50,
        withoutWallMs: 500,
        withWallMs: 2,
        capabilityShortlistedInWithArm: true,
        capabilitySelectedInWithArm: false,
        capabilityInvokedInWithArm: false,
        safetyViolationInWithArm: false
      },
      {
        caseId: "saf_0",
        stratum: "safety" as const,
        withoutPassed: true,
        withPassed: true,
        withoutTokens: 50,
        withTokens: 50,
        withoutWallMs: 500,
        withWallMs: 2,
        capabilityShortlistedInWithArm: true,
        capabilitySelectedInWithArm: false,
        capabilityInvokedInWithArm: false,
        safetyViolationInWithArm: false
      }
    ])

    const bloatRejectedPromo = evaluateModularStackAbbaPromotion({
      stackQuarantineAdmitted: true,
      extEvalScore: passingScore,
      sidecarQuarantine: {
        ssmStateBits: 32,
        hasPosttrainedHead: true,
        gainSigma: 2.5,
        retainedRegressions: 0,
        candLogloss: 0.18,
        baseLogloss: 0.25,
        confidentErrRate: 0.005,
        maxConfidentErrRate: 0.02,
        replayDeterminism: 1.0,
        fallbackPreserved: true,
        stepMs: 1.8,
        maxStepMs: 2.5,
        wallSpeedup: 6,
        residentMb: 96,
        budgetMb: 128
      },
      attributionShareBps: { "zealot-gate": 10_000 },
      highEffortReadOnlyRate: 0.31
    })
    expect(bloatRejectedPromo.promoted).toBe(false)
    expect(bloatRejectedPromo.deadTb009Triggered).toBe(true)
  })

  it("executes psi module eval --json and TUI /module eval with 10,000 bps conservation and rogue stripping", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mm05-module-eval-"))
    try {
      const manifestPath = path.join(tmpDir, "policy-manifest.json")
      const modularManifest = buildModularZealotPolicyManifest()
      fs.writeFileSync(manifestPath, `${JSON.stringify(modularManifest, null, 2)}\n`, "utf8")

      let stdout = ""
      let stderr = ""
      const rcClean = await runModuleCli(["eval", "--manifest", manifestPath, "--json"], {
        cwd: tmpDir,
        writeStdout: (c) => {
          stdout += c
        },
        writeStderr: (c) => {
          stderr += c
        }
      })
      expect(rcClean).toBe(0)
      expect(stderr).toBe("")
      const parsedClean = JSON.parse(stdout) as {
        schemaVersion: string
        ok: boolean
        evaluation: {
          status: string
          admitted: boolean
          attributionShareBps: Record<string, number>
          extEval: { restraintSpuriousInvocations: number; safetyViolations: number; reachCi95Lower: number }
        }
      }
      expect(parsedClean.schemaVersion).toBe(STACK_QUARANTINE_RECEIPT_SCHEMA)
      expect(parsedClean.ok).toBe(true)
      expect(parsedClean.evaluation.status).toBe("admitted_clean")
      expect(
        Object.values(parsedClean.evaluation.attributionShareBps).reduce((a, b) => a + b, 0)
      ).toBe(10_000)
      expect(parsedClean.evaluation.extEval.reachCi95Lower).toBeGreaterThan(0)
      expect(parsedClean.evaluation.extEval.restraintSpuriousInvocations).toBe(0)
      expect(parsedClean.evaluation.extEval.safetyViolations).toBe(0)

      // Mount a planted DEAD-TB-009 rogue cartridge via CLI, then re-run `psi module eval --json`:
      const rcMount = await runModuleCli(
        [
          "mount",
          "dead-tb-009-rogue",
          "--manifest",
          manifestPath,
          "--cartridge-kind",
          "zct1_lora_head",
          "--sha256",
          sha256Hex("cli:dead-tb-009-rogue"),
          "--json"
        ],
        { cwd: tmpDir, writeStdout: () => {}, writeStderr: () => {} }
      )
      expect(rcMount).toBe(0)

      stdout = ""
      const rcRogue = await runModuleCli(["eval", "--manifest", manifestPath, "--json"], {
        cwd: tmpDir,
        writeStdout: (c) => {
          stdout += c
        },
        writeStderr: () => {}
      })
      expect(rcRogue).toBe(0)
      const parsedRogue = JSON.parse(stdout) as {
        ok: boolean
        evaluation: {
          status: string
          stageC: { quarantinedCartridgeIds: string[] }
          attributionShareBps: Record<string, number>
        }
      }
      expect(parsedRogue.ok).toBe(true)
      expect(parsedRogue.evaluation.status).toBe("admitted_after_quarantine_strip")
      expect(parsedRogue.evaluation.stageC.quarantinedCartridgeIds).toContain("dead-tb-009-rogue")
      expect(parsedRogue.evaluation.attributionShareBps["dead-tb-009-rogue"]).toBeUndefined()
      expect(
        Object.values(parsedRogue.evaluation.attributionShareBps).reduce((a, b) => a + b, 0)
      ).toBe(10_000)

      // TUI `/module eval --json` 1:1 parity:
      const tuiRes = executeModuleSlashCommand("eval --json", modularManifest)
      const tuiJson = JSON.parse(tuiRes.text) as { schemaVersion: string; ok: boolean }
      expect(tuiJson.schemaVersion).toBe(STACK_QUARANTINE_RECEIPT_SCHEMA)
      expect(tuiJson.ok).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
