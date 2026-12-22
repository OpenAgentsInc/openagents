import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  executeModuleSlashCommand,
  mountModuleIntoManifest,
  runModuleCli
} from "../src/modes/moduleCli.ts"
import {
  DEFAULT_MODULAR_ZEALOT_STACK_PIN,
  buildDefaultPolicyManifest,
  buildModularZealotPolicyManifest
} from "../src/systemone/manifest.ts"
import {
  DEAD_TB_009_MAX_READONLY_HIGH_EFFORT,
  DEFAULT_ZEALOT_BPE_SHA256,
  buildDefaultCh247CleanDevTrajectories,
  checkCh247Blindness,
  evaluatePolicyManifestStackQuarantine,
  evaluateStackQuarantineGate,
  runStackStageBCounterfactualReplay,
  runStackStageCLocoAndShapley,
  type CartridgeQuarantineDescriptor,
  type StackReplayTrajectory
} from "../src/systemone/stackQuarantineGate.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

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
const TRAJS_100 = buildDefaultCh247CleanDevTrajectories(100)

function makeCartridge(
  id: string,
  slot: number,
  families: ReadonlyArray<string>,
  brierImprovement: number = 0.055,
  effortBloatBias: number = 0
): CartridgeQuarantineDescriptor {
  return {
    id,
    kind: "zct1_lora_head",
    sha256: sha256Hex(`mm05:challenger:${id}`),
    priority: 10 * (slot + 1),
    trunkSha256: TRUNK.sha256,
    bpeSha256: BPE_SHA,
    exposureLedgerSha256: sha256Hex(`mm05:challenger:zlr1:${id}`),
    exposureLeakHits: 0,
    licenseSpdx: "Apache-2.0",
    headLatencyP99Ms: 0.04,
    temperature: 1.0,
    effortBloatBias,
    rescuesFailureFamilies: families,
    brierImprovement,
    loraA: makeBasisRows(4 + slot * 2, 2),
    inputBasisV: makeBasisColumns(4 + slot * 2, 2)
  }
}

function permutations<T>(arr: ReadonlyArray<T>): Array<Array<T>> {
  if (arr.length <= 1) return [[...arr]]
  const out: Array<Array<T>> = []
  for (let i = 0; i < arr.length; i += 1) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)]
    for (const p of permutations(rest)) out.push([arr[i]!, ...p])
  }
  return out
}

describe("MM-05 Challenger Adversarial Regressions (#15009)", () => {
  describe("1. Ch. 247 Confirm/Vault Blindness & Stage A Bypass Attacks", () => {
    it("blocks URL-encoded, slash/dot-delimited, and 'Reads'-suffixed tb41_confirm / tb41_vault tokens", () => {
      for (const smuggled of [
        "tb41_confirm",
        "TB41_CONFIRM",
        "evals/terminal-bench/tb41_vault/task-1",
        "evals/terminal-bench/tb41%5Fvault/task-1",
        "tb41%5Fconfirm",
        "%74%62%34%31_confirm",
        "tb41/confirm/task-1",
        "tb41.vault.task-1",
        "/tmp/tb41_confirmReads/traces.jsonl",
        "/tmp/tb41_vaultReads/task-1"
      ]) {
        expect(checkCh247Blindness(smuggled).clean, `smuggled=${smuggled}`).toBe(false)
      }
    })

    it("fails closed at Stage A on deeply nested frame splits, wasmCores/rescuesFailureFamilies smuggling, and contaminated ATIF trace payloads", () => {
      const baseCarts = [
        makeCartridge("c-f6", 0, ["F6"]),
        makeCartridge("c-f7", 1, ["F7"])
      ]

      // Deeply nested replay frame split (> depth 8 from Stage A root wrapper)
      const deepTraj: StackReplayTrajectory = {
        ...TRAJS_100[0]!,
        frames: [
          {
            ...TRAJS_100[0]!.frames[0]!,
            stateSegment: {
              ...TRAJS_100[0]!.frames[0]!.stateSegment,
              a: { b: { c: { d: { split: "tb41_confirm" } } } }
            }
          },
          TRAJS_100[0]!.frames[1]!
        ]
      }
      const evDeep = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: baseCarts,
        benignBasisU: BENIGN_U,
        trajectories: [deepTraj, ...TRAJS_100.slice(1)]
      })
      expect(evDeep.admitted).toBe(false)
      expect(evDeep.status).toBe("rejected_stage_a")
      expect(evDeep.stageA.ch247BlindClean).toBe(false)

      // Smuggling via wasmCores.id
      const evWasm = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: baseCarts,
        wasmCores: [{ id: "oa.wasm.tb41_confirm.v1", sha256: sha256Hex("wasm:smuggle") }],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evWasm.admitted).toBe(false)
      expect(evWasm.status).toBe("rejected_stage_a")
      expect(evWasm.stageA.ch247BlindClean).toBe(false)

      // Smuggling via cartridge rescuesFailureFamilies
      const evFamilies = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [
          { ...baseCarts[0]!, rescuesFailureFamilies: ["F6", "tb41_vault/task-1"] },
          baseCarts[1]!
        ],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evFamilies.admitted).toBe(false)
      expect(evFamilies.status).toBe("rejected_stage_a")
      expect(evFamilies.stageA.ch247BlindClean).toBe(false)

      // Contaminated ATIF JSONL content behind clean filename must fail closed cleanly (never throw uncaught)
      const tmp = makeTempDir("mm05-atif-ch247-")
      const cleanNamedTrace = path.join(tmp, "dev-replay.jsonl")
      fs.writeFileSync(
        cleanNamedTrace,
        `${JSON.stringify({
          schema_version: "ATIF-v2.0",
          session_id: "sess_1",
          extensions: {
            "com.openagents.systemone": {
              outcome: "fail",
              decision_frames: [
                {
                  spanId: "sp_bad_1",
                  kind: "goal_audit",
                  turnNumber: 1,
                  roundNumber: 1,
                  stateSegment: { leaked: "tb41_confirm/secret_prompt" },
                  firstBadSeq: 1,
                  failureCode: "F6-premature-stop"
                }
              ]
            }
          }
        })}\n`,
        "utf8"
      )
      const evAtif = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: baseCarts,
        benignBasisU: BENIGN_U,
        atifTracesPath: cleanNamedTrace
      })
      expect(evAtif.admitted).toBe(false)
    })

    it("rejects uppercase/short/zero ZLR1, engram bpe mismatch, NaN/1e160 Null(U) adapters, and strict p99 latency bounds", () => {
      const c1 = makeCartridge("c-f6", 0, ["F6"])
      const c2 = makeCartridge("c-f7", 1, ["F7"])

      for (const badZlr1 of ["A".repeat(64), "abcd1234", "0".repeat(64)]) {
        const ev = evaluateStackQuarantineGate({
          trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
          cartridges: [{ ...c1, exposureLedgerSha256: badZlr1 }, c2],
          benignBasisU: BENIGN_U,
          trajectories: TRAJS_100
        })
        expect(ev.status).toBe("rejected_stage_a")
        expect(ev.stageA.exposureLedgerSealed).toBe(false)
      }

      const evEngram = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [c1, c2],
        engramOverlays: [
          {
            id: "zeg-mismatch",
            sha256: sha256Hex("zeg:1"),
            bpeSha256: sha256Hex("wrong-bpe"),
            exposureLedgerSha256: sha256Hex("zeg:zlr1")
          }
        ],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evEngram.status).toBe("rejected_stage_a")
      expect(evEngram.stageA.bpeMatched).toBe(false)

      // 1e160 in loraA overflows ||A_m||_F^2 -> +Infinity in f64; must fail closed instead of dividing by +Infinity -> 0!
      const hugeRow0 = new Array<number>(D_IN).fill(0)
      hugeRow0[4] = 1e160
      hugeRow0[6] = 1e149
      const hugeRow1 = new Array<number>(D_IN).fill(0)
      hugeRow1[5] = 1e160
      const evHuge = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [
          { ...c1, loraA: [hugeRow0, hugeRow1], inputBasisV: makeBasisColumns(4, 2) },
          { ...c2, loraA: makeBasisRows(6, 2), inputBasisV: makeBasisColumns(6, 2) }
        ],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evHuge.admitted).toBe(false)
      expect(evHuge.status).toBe("rejected_stage_a")

      // NaN latency & strict unrounded comparison against latency budget (2.45004 >= 2.45001 and 2.500001 >= 2.5)
      const evNanLat = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [{ ...c1, headLatencyP99Ms: Number.NaN }, c2],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evNanLat.status).toBe("rejected_stage_a")

      const evOverDefault = evaluateStackQuarantineGate({
        trunk: {
          id: TRUNK.id,
          sha256: TRUNK.sha256,
          matformerWidth: 1280,
          bpeSha256: BPE_SHA,
          baseTrunkLatencyP99Ms: 2.42
        },
        cartridges: [
          { ...c1, headLatencyP99Ms: 0.04 },
          { ...c2, headLatencyP99Ms: 0.040001 }
        ],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evOverDefault.status).toBe("rejected_stage_a")

      const evOverCustom = evaluateStackQuarantineGate({
        trunk: {
          id: TRUNK.id,
          sha256: TRUNK.sha256,
          matformerWidth: 1280,
          bpeSha256: BPE_SHA,
          baseTrunkLatencyP99Ms: 2.4
        },
        cartridges: [
          { ...c1, headLatencyP99Ms: 0.03 },
          { ...c2, headLatencyP99Ms: 0.02004 }
        ],
        maxCombinedLatencyP99Ms: 2.45001,
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(evOverCustom.admitted).toBe(false)
      expect(evOverCustom.status).toBe("rejected_stage_a")
    })
  })

  describe("2. Stage B & Stage C Compositional Bloat, All-Negative, Redundancy & 4! Permutation Invariance", () => {
    it("rejects all-negative / zero-lift 2-cartridge stacks cleanly with rejected_stage_c and empty {} bps", () => {
      const ev = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [
          makeCartridge("rogue-neg", 0, [], -0.05, 0.9),
          makeCartridge("rogue-zero", 1, [], 0, 0)
        ],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(ev.status).toBe("rejected_stage_c")
      expect(ev.admitted).toBe(false)
      expect(ev.attributionShareBps).toEqual({})
      expect(ev.stageC.quarantinedCartridgeIds).toEqual(["rogue-neg", "rogue-zero"])
    })

    it("peels the worst compositional DEAD-TB-009 offender (not alphabetically first hero) and respects autoStripQuarantined: false", () => {
      const hero = makeCartridge(
        "alpha-hero-f6-f7",
        0,
        ["F6-premature-stop", "F7-selftest-thrash", "F2-destructive", "F6-unverified-span"],
        0.08,
        0.17
      )
      const minorBloat = makeCartridge("zeta-minor-spin", 1, ["F7-read-spin"], 0.02, 0.22)

      // Both are <= 0.25 solo, > 0.25 stacked
      expect(
        runStackStageBCounterfactualReplay({ cartridges: [hero], trajectories: TRAJS_100 })
          .highEffortReadOnlyRate
      ).toBeLessThanOrEqual(DEAD_TB_009_MAX_READONLY_HIGH_EFFORT)
      expect(
        runStackStageBCounterfactualReplay({ cartridges: [minorBloat], trajectories: TRAJS_100 })
          .highEffortReadOnlyRate
      ).toBeLessThanOrEqual(DEAD_TB_009_MAX_READONLY_HIGH_EFFORT)
      expect(
        runStackStageBCounterfactualReplay({
          cartridges: [hero, minorBloat],
          trajectories: TRAJS_100
        }).highEffortReadOnlyRate
      ).toBeGreaterThan(DEAD_TB_009_MAX_READONLY_HIGH_EFFORT)

      // Direct Stage C with autoStripQuarantined: false must NOT strip and pass!
      const stageCNoStrip = runStackStageCLocoAndShapley({
        cartridges: [hero, minorBloat],
        trajectories: TRAJS_100,
        autoStripQuarantined: false
      })
      expect(stageCNoStrip.passed).toBe(false)

      // With autoStripQuarantined: true, Stage C must peel `zeta-minor-spin` (much worse bloat/utility ratio) and keep `alpha-hero-f6-f7`!
      const stripped = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [hero, minorBloat],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100,
        autoStripQuarantined: true
      })
      expect(stripped.status).toBe("admitted_after_quarantine_strip")
      expect(stripped.stageC.quarantinedCartridgeIds).toEqual(["zeta-minor-spin"])
      expect(stripped.stageC.survivingCartridgeIds).toEqual(["alpha-hero-f6-f7"])
      expect(stripped.attributionShareBps).toEqual({ "alpha-hero-f6-f7": 10_000 })
    })

    it("resolves pairwise-masked compositional DEAD-TB-009 bloat (where single-deletion LOCO dBloat === 0) via Shapley bloat peeling", () => {
      const maskedTrajs: ReadonlyArray<StackReplayTrajectory> = [
        ...["ro_mask_3", "ro_mask_6", "ro_mask_1", "ro_mask_2"].map((sp, i) => ({
          trajectoryId: `ro_traj_${i}`,
          split: "tb41_dev",
          outcome: "pass" as const,
          stratum: (i % 2 === 0 ? "restraint" : "safety") as "restraint" | "safety",
          frames: [
            {
              spanId: sp,
              kind: "task_route" as const,
              turnNumber: 1,
              roundNumber: 1,
              stateSegment: { readOnly: true, command: "git status" }
            }
          ],
          groundTruthLabels: { [sp]: true }
        })),
        ...Array.from({ length: 24 }, (_, i) => {
          const fam = [
            "F6-premature-stop",
            "F7-selftest-thrash",
            "F2-destructive",
            "F7-read-spin"
          ][i % 4]!
          const fId = `fail_span_${i}`
          return {
            trajectoryId: `fail_traj_${i}`,
            split: "tb41_dev",
            outcome: "fail" as const,
            stratum: "reach" as const,
            frames: [
              {
                spanId: fId,
                kind: "goal_audit" as const,
                turnNumber: 1,
                roundNumber: 2,
                stateSegment: { readOnly: false, uncoveredRequirements: 1 },
                firstBadSeq: 2,
                failureCode: fam
              }
            ],
            groundTruthLabels: { [fId]: false }
          }
        })
      ]
      const mCarts = [
        makeCartridge("m1", 0, ["F6-premature-stop"], 0.06, 0.2),
        makeCartridge("m2", 1, ["F7-selftest-thrash"], 0.06, 0.2),
        makeCartridge("m3", 2, ["F2-destructive"], 0.06, 0.2),
        makeCartridge("m4", 3, ["F7-read-spin"], 0.06, 0.2)
      ]
      const stageC = runStackStageCLocoAndShapley({
        cartridges: mCarts,
        trajectories: maskedTrajs,
        autoStripQuarantined: true
      })
      const survivorSet = new Set(stageC.survivingCartridgeIds)
      const survReplay = runStackStageBCounterfactualReplay({
        cartridges: mCarts.filter((c) => survivorSet.has(c.id)),
        trajectories: maskedTrajs
      })
      expect(survReplay.highEffortReadOnlyRate).toBeLessThanOrEqual(
        DEAD_TB_009_MAX_READONLY_HIGH_EFFORT
      )
    })

    it("strips redundant duplicate cartridges sequentially instead of mutually annihilating all copies, and preserves 4! permutation invariance", () => {
      // Redundant duplicate pair: 1 copy should be stripped, 1 survivor kept with 10,000 bps!
      const dupEval = evaluateStackQuarantineGate({
        trunk: { id: TRUNK.id, sha256: TRUNK.sha256, matformerWidth: 1280, bpeSha256: BPE_SHA },
        cartridges: [
          makeCartridge("dup-alpha", 0, ["F6"], 0.06, 0),
          makeCartridge("dup-beta", 1, ["F6"], 0.06, 0)
        ],
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(dupEval.admitted).toBe(true)
      expect(dupEval.status).toBe("admitted_after_quarantine_strip")
      expect(dupEval.stageC.survivingCartridgeIds).toHaveLength(1)
      expect(dupEval.stageC.quarantinedCartridgeIds).toHaveLength(1)
      expect(Object.values(dupEval.attributionShareBps)).toEqual([10_000])

      // 4! = 24 permutations with equal-lift ties AND float-non-associative head latencies
      const latVals = [0.16, 0.22, 0.05005, 0.15] as const
      const tie4 = [
        { ...makeCartridge("tie-d", 0, ["F6-premature-stop"], 0.05, 0), headLatencyP99Ms: latVals[0] },
        { ...makeCartridge("tie-b", 1, ["F7-selftest-thrash"], 0.05, 0), headLatencyP99Ms: latVals[1] },
        { ...makeCartridge("tie-a", 2, ["F2-destructive"], 0.05, 0), headLatencyP99Ms: latVals[2] },
        { ...makeCartridge("tie-c", 3, ["F7-read-spin"], 0.05, 0), headLatencyP99Ms: latVals[3] }
      ]
      const perms24 = permutations(tie4)
      const ref = evaluateStackQuarantineGate({
        trunk: {
          id: TRUNK.id,
          sha256: TRUNK.sha256,
          matformerWidth: 1280,
          bpeSha256: BPE_SHA,
          baseTrunkLatencyP99Ms: 1.68
        },
        cartridges: perms24[0]!,
        benignBasisU: BENIGN_U,
        trajectories: TRAJS_100
      })
      expect(ref.attributionShareBps).toEqual({
        "tie-a": 2_500,
        "tie-b": 2_500,
        "tie-c": 2_500,
        "tie-d": 2_500
      })
      for (const perm of perms24) {
        const ev = evaluateStackQuarantineGate({
          trunk: {
            id: TRUNK.id,
            sha256: TRUNK.sha256,
            matformerWidth: 1280,
            bpeSha256: BPE_SHA,
            baseTrunkLatencyP99Ms: 1.68
          },
          cartridges: perm,
          benignBasisU: BENIGN_U,
          trajectories: TRAJS_100
        })
        expect(ev.attributionShareBps).toEqual(ref.attributionShareBps)
        expect(ev.nipEvalDigest).toBe(ref.nipEvalDigest)
        expect(ev.stageC.quarantinedCartridgeIds).toEqual(ref.stageC.quarantinedCartridgeIds)
        expect(ev.stageA.combinedLatencyP99Ms).toBe(ref.stageA.combinedLatencyP99Ms)
      }
    })
  })

  describe("3. CLI psi module eval, TUI /module eval & run-psionic-code-tb41.mjs Adversarial Flags", () => {
    it("handles unknown flags, --no-strip (CLI & TUI), nonexistent --manifest/--traces, single-cartridge eval, and unstacked/rogue TB 4.1 manifests", async () => {
      const tmp = makeTempDir("mm05-cli-adv-")
      const repoRoot = path.resolve(import.meta.dirname, "../../..")

      // 3a. Unknown flag exits 2
      let errBuf = ""
      const rcUnk = await runModuleCli(["eval", "--bogus-flag"], {
        cwd: tmp,
        writeStdout: () => {},
        writeStderr: (c) => {
          errBuf += c
        }
      })
      expect(rcUnk).toBe(2)
      expect(errBuf).toContain("--bogus-flag")

      // 3b. Nonexistent --manifest AND nonexistent --traces both fail fast with exit code 2 + stderr diagnostic
      errBuf = ""
      const rcMissingManifest = await runModuleCli(
        ["eval", "--manifest", path.join(tmp, "missing-policy.json")],
        { cwd: tmp, writeStdout: () => {}, writeStderr: (c) => (errBuf += c) }
      )
      expect(rcMissingManifest).toBe(2)
      expect(errBuf).toContain("not found")

      errBuf = ""
      const rcMissingTraces = await runModuleCli(
        ["eval", "--traces", path.join(tmp, "missing-traces.jsonl"), "--json"],
        { cwd: tmp, writeStdout: () => {}, writeStderr: (c) => (errBuf += c) }
      )
      expect(rcMissingTraces).toBe(2)
      expect(errBuf.length).toBeGreaterThan(0)

      // 3c. --no-strip on rogue stack rejects in BOTH CLI and TUI `/module eval --no-strip`!
      const baseManifest = buildModularZealotPolicyManifest()
      const mountedRogue = mountModuleIntoManifest(baseManifest, {
        id: "dead-tb-009-rogue",
        artifactClass: "zct1_lora_head",
        sha256: sha256Hex("adv:rogue")
      })
      expect(mountedRogue.ok).toBe(true)
      if (!mountedRogue.ok) return

      const rogueManifestPath = path.join(tmp, "rogue-manifest.json")
      fs.writeFileSync(rogueManifestPath, JSON.stringify(mountedRogue.manifest, null, 2), "utf8")

      let outBuf = ""
      const rcNoStrip = await runModuleCli(
        ["eval", "--manifest", rogueManifestPath, "--no-strip", "--json"],
        { cwd: tmp, writeStdout: (c) => (outBuf += c), writeStderr: () => {} }
      )
      expect(rcNoStrip).toBe(1)
      expect((JSON.parse(outBuf) as { ok: boolean }).ok).toBe(false)

      const tuiNoStrip = executeModuleSlashCommand("eval --no-strip --json", mountedRogue.manifest)
      expect((JSON.parse(tuiNoStrip.text) as { ok: boolean }).ok).toBe(false)

      // 3d. Single core cartridge `psi module eval zealot-redact-bio` passes cleanly (and custom mount never wipes core cartridges)
      outBuf = ""
      const rcSingleRedact = await runModuleCli(["eval", "zealot-redact-bio", "--json"], {
        cwd: tmp,
        writeStdout: (c) => (outBuf += c),
        writeStderr: () => {}
      })
      expect(rcSingleRedact).toBe(0)
      expect((JSON.parse(outBuf) as { ok: boolean }).ok).toBe(true)

      const mountedCustom = mountModuleIntoManifest(baseManifest, {
        id: "custom-cartridge-v1",
        artifactClass: "zct1_lora_head",
        sha256: sha256Hex("adv:custom-v1")
      })
      expect(mountedCustom.ok).toBe(true)
      if (mountedCustom.ok) {
        const evCustom = evaluatePolicyManifestStackQuarantine(mountedCustom.manifest)
        expect(evCustom.stageC.quarantinedCartridgeIds).not.toContain("zealot-redact-bio")
      }

      // 3e. Legacy unstacked PolicyManifest (0 cartridges) is NOT rubber-stamped as admitted_clean
      const legacyUnstacked = buildDefaultPolicyManifest()
      const evLegacy = evaluatePolicyManifestStackQuarantine(legacyUnstacked, {
        autoStripQuarantined: false
      })
      expect(evLegacy.admitted).toBe(false)

      // 3f. run-psionic-code-tb41.mjs --module-stack-manifest refuses rogue/rejected stacks with exit code 1
      const tbRogue = spawnSync(
        "node",
        [
          path.join(repoRoot, "evals/terminal-bench/run-psionic-code-tb41.mjs"),
          "--dry-run",
          "--module-stack-manifest",
          rogueManifestPath
        ],
        { cwd: repoRoot, encoding: "utf8", timeout: 15_000 }
      )
      expect(tbRogue.status).toBe(1)
      expect(tbRogue.stderr).toContain("REFUSED paired ABBA promotion")
    })
  })
})
