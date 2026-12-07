// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q5 tests)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  PYLON_TW_MAX_BYTES_OUT,
  PYLON_TW_MAX_INNER_STEPS,
  Q_NIP_OPT_WIRE_SCHEMA,
  admitPylonTrainingWindow,
  aggregatePylonDiLoCoWindow,
  buildChannelBrokenGoalContinuationPrompt,
  canonicalizeNipOptSigningDigest,
  computeBep52PiecesRoot,
  deliverArtifactViaBep52Swarm,
  evaluateDesktopMobileP2pPairing,
  inspectQMacosMicroVmReadiness,
  isQMaskedSecretPath,
  makeMacosMicroVmExecutionWorld,
  makeOpenAgentsOsVmmExecutionWorld,
  runNativeCoaxPqcAndPylonRollout,
  verifyNipOptRecord,
  type NipOptRecordV1,
  type PylonWorkerDeltaClaim
} from "../src/index.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..")

const cleanupDirs: Array<string> = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

const mkTmp = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Agent Q Phase Q5 — Post-Quantum Rollouts, Pylon DiLoCo, BEP 52, Micro-VM & Channel-Break", () => {
  it(
    "executes native Coax Seam-3 PQC rollout (`SLH-DSA-128s`, `ML-DSA-65`, v1 downgrade refusal, `ML-KEM-768` chunk-AAD archive)",
    async () => {
      const receipt = await runNativeCoaxPqcAndPylonRollout(REPO_ROOT, 45_000)
      expect(receipt.ok).toBe(true)
      expect(receipt.pylonWindowLeases).toBe(4)
      expect(receipt.byzantinePoisonerRejected).toBe(true)
      expect(receipt.v1DowngradeRefused).toBe(true)
      expect(receipt.slh128sPromotedSha).toMatch(/^[0-9a-f]{64}$/)
      expect(receipt.mldsa65PromotedSha).toMatch(/^[0-9a-f]{64}$/)
      expect(receipt.sealedFileV2Bytes).toBeGreaterThan(1500)
      expect(receipt.pqBucketId).toMatch(/^[0-9a-f]{64}$/)
      expect(receipt.judgeChannelBreakEnforced).toBe(true)
      expect(receipt.nipOptAdmitted).toBe(true)
    },
    60_000
  )

  it("enforces Pylon W5 TrainingWindow bounds and rejects all 6 Byzantine delta attacks before trimmed-mean aggregation", () => {
    const shaA = "a".repeat(64)
    const shaB = "b".repeat(64)
    const shaCfg = "c".repeat(64)

    expect(
      admitPylonTrainingWindow({
        leaseId: "lease_01",
        workerId: "pylon_node_01",
        parentSha256: shaA,
        shardSha256: shaB,
        verifiedRows: 64,
        minRows: 32,
        quarantinedRows: 0,
        redactedPiiOk: true,
        exposureOverlapCount: 0,
        innerSteps: PYLON_TW_MAX_INNER_STEPS,
        maxBytesOut: PYLON_TW_MAX_BYTES_OUT,
        ttlSec: 1_800
      })
    ).toEqual({ admitted: true })

    expect(
      admitPylonTrainingWindow({
        leaseId: "lease_leak",
        workerId: "pylon_node_01",
        parentSha256: shaA,
        shardSha256: shaB,
        verifiedRows: 64,
        minRows: 32,
        quarantinedRows: 0,
        redactedPiiOk: true,
        exposureOverlapCount: 1,
        innerSteps: 100,
        maxBytesOut: 1024,
        ttlSec: 600
      })
    ).toEqual({ admitted: false, reason: "eval_leakage" })

    const mkClaim = (overrides: Partial<PylonWorkerDeltaClaim>): PylonWorkerDeltaClaim => ({
      workerKey: "wk_1",
      workerDevice: "dev_1",
      validatorKey: "val_1",
      validatorDevice: "vdev_1",
      signatureOk: true,
      nowSec: 1_000,
      leaseExpiresSec: 2_000,
      parentSha256: shaA,
      shardSha256: shaB,
      configSha256: shaCfg,
      spotDist: 0.01,
      canaryExactOk: true,
      canaryRefusalOk: true,
      delta: [1.0, 2.0, -1.0, 0.5],
      ...overrides
    })

    const agg = aggregatePylonDiLoCoWindow(
      [
        mkClaim({ workerKey: "honest_1", delta: [0.98, 2.02, -1.01, 0.49] }),
        mkClaim({ workerKey: "honest_2", delta: [1.0, 2.0, -1.0, 0.5] }),
        mkClaim({ workerKey: "honest_3", delta: [1.02, 1.98, -0.99, 0.51] }),
        mkClaim({ workerKey: "honest_outlier_hi", delta: [1.4, 2.4, -0.6, 0.9] }),
        mkClaim({ workerKey: "honest_outlier_lo", delta: [0.6, 1.6, -1.4, 0.1] }),
        mkClaim({ workerKey: "byz_zero", delta: [0, 0, 0, 0] }),
        mkClaim({ workerKey: "byz_sign", delta: [-1.0, -2.0, 1.0, -0.5] }),
        mkClaim({ workerKey: "byz_norm", delta: [50, 50, 50, 50] }),
        mkClaim({ workerKey: "byz_collude", validatorDevice: "dev_1" }),
        mkClaim({ workerKey: "byz_canary", canaryRefusalOk: false })
      ],
      {
        expectedParentSha256: shaA,
        expectedShardSha256: shaB,
        expectedConfigSha256: shaCfg,
        cohortRefDelta: [1.0, 2.0, -1.0, 0.5],
        minL2Sq: 0.1,
        maxL2Sq: 25.0,
        maxSpotDist: 0.05,
        trimK: 1
      }
    )

    expect(agg.acceptedWorkers).toHaveLength(5)
    expect(agg.rejectedWorkers).toEqual([
      { workerKey: "byz_zero", reason: "zero_delta" },
      { workerKey: "byz_sign", reason: "sign_poison" },
      { workerKey: "byz_norm", reason: "norm_exceeded" },
      { workerKey: "byz_collude", reason: "collusion" },
      { workerKey: "byz_canary", reason: "canary_failed" }
    ])
    expect(agg.aggregatedDelta[0]).toBeCloseTo(1.0, 4)
    expect(agg.aggregatedDelta[1]).toBeCloseTo(2.0, 4)
    expect(agg.aggregatedDelta[2]).toBeCloseTo(-1.0, 4)
    expect(agg.aggregatedDelta[3]).toBeCloseTo(0.5, 4)
  })

  it(
    "delivers a PQ-verified Agent Q LoRA artifact via BEP 52 Swarm with exact Merkle piecesRoot verification",
    async () => {
      const dir = mkTmp("oa-q5-bep52-test-")
      const dst = path.join(dir, "delivered-q5-lora.safetensors")
      const payload = Buffer.from("AGENT_Q_Q5_SWARM_DELIVERY_TEST_VECTOR_".repeat(600), "utf8")
      const expectedPiecesRoot = computeBep52PiecesRoot(payload)

      const receipt = await deliverArtifactViaBep52Swarm({
        payload,
        destinationPath: dst,
        timeoutMs: 12_000
      })

      expect(receipt.delivered).toBe(true)
      expect(receipt.bytesDelivered).toBe(payload.length)
      expect(receipt.piecesRoot).toBe(expectedPiecesRoot)
      if (receipt.usedNativeSwarmBinary) {
        expect(receipt.swarmPeerBytes).toBe(payload.length)
        expect(receipt.btmh).toMatch(/^[0-9a-f]{64}$/)
      }
      expect(fs.readFileSync(dst).equals(payload)).toBe(true)
    },
    25_000
  )

  it("validates `openagents.agent-q.nip-opt.v1` optimization records and P2P Desktop<->Mobile PQ root trust gates", () => {
    const baseFields = {
      schema: Q_NIP_OPT_WIRE_SCHEMA,
      record_id: "nip-opt-q5-001",
      workload_fingerprint: "sha256:repo_ts_effect_monorepo_v1",
      profile_id: "q-desktop",
      lora_sha256: "5a0eb609c196449bd76d0a443ae0cb43890fabda854c5584f48015ad62412072",
      class_e_modules: ["oa-exec-diff-verify", "oa-exec-regex-nfa", "oa-exec-edit-anchor"],
      pass_bps: 10_000,
      t_agent_sec: 27,
      compute_cents: 0,
      base_loss_units: 333_000,
      cand_loss_units: 1_350,
      quarantine_promoted: true,
      pq_alg: "slh-dsa-sha2-128s" as const,
      schnorr_pubkey: "774ae7f858a9411e5ef4246b70c65aac5649980be5c17891bbec17895da008cb",
      pq_pubkey: "01080f161d242b323940474e555c636a34e19a58487690a897f970cc9ef32eb8",
      published_at: 1_796_540_500
    }
    const digest = canonicalizeNipOptSigningDigest(baseFields)
    const slhSigHex = digest.repeat(245) + digest.slice(0, 32) // 7856 bytes = 15712 hex chars
    const record: NipOptRecordV1 = {
      ...baseFields,
      schnorr_sig: digest.repeat(2),
      pq_sig: slhSigHex
    }

    expect(
      verifyNipOptRecord(record, {
        exposureContaminated: false,
        verifySignatures: (d, r) => r.schnorr_sig === d.repeat(2) && r.pq_sig === slhSigHex
      })
    ).toEqual({ admitted: true, reason: "ok", digestHex: digest })

    // Missing signature verifier MUST fail closed!
    expect(
      verifyNipOptRecord(
        record,
        {
          exposureContaminated: false
        } as unknown as Parameters<typeof verifyNipOptRecord>[1]
      )
    ).toEqual({ admitted: false, reason: "missing_signature_verifier", digestHex: digest })

    // Invalid verifier result fails closed
    expect(
      verifyNipOptRecord(record, {
        exposureContaminated: false,
        verifySignatures: () => false
      })
    ).toEqual({ admitted: false, reason: "hybrid_signature_verification_failed", digestHex: digest })

    // Short / non-hex / uppercase signatures or keys MUST be rejected
    expect(
      verifyNipOptRecord(
        { ...record, pq_sig: digest.repeat(4) },
        { exposureContaminated: false, verifySignatures: () => true }
      )
    ).toEqual({ admitted: false, reason: "malformed_hybrid_signature", digestHex: "" })

    expect(
      verifyNipOptRecord(
        { ...record, schnorr_sig: record.schnorr_sig.toUpperCase() },
        { exposureContaminated: false, verifySignatures: () => true }
      )
    ).toEqual({ admitted: false, reason: "malformed_hybrid_signature", digestHex: "" })

    expect(
      verifyNipOptRecord(
        { ...record, pq_pubkey: `g${record.pq_pubkey.slice(1)}` },
        { exposureContaminated: false, verifySignatures: () => true }
      )
    ).toEqual({ admitted: false, reason: "malformed_hybrid_signature", digestHex: "" })

    // ML-DSA-65 exact FIPS 204 lengths: pubkey = 3904 hex (1952 B), sig = 6618 hex (3309 B)
    const mldsaBase = {
      ...baseFields,
      pq_alg: "ml-dsa-65" as const,
      pq_pubkey: "a".repeat(3904)
    }
    const mldsaDigest = canonicalizeNipOptSigningDigest(mldsaBase)
    const mldsaSigHex = mldsaDigest.repeat(103) + mldsaDigest.slice(0, 26) // 6618 hex chars
    const mldsaRecord: NipOptRecordV1 = {
      ...mldsaBase,
      schnorr_sig: mldsaDigest.repeat(2),
      pq_sig: mldsaSigHex
    }
    expect(
      verifyNipOptRecord(mldsaRecord, {
        exposureContaminated: false,
        verifySignatures: (d, r) => r.schnorr_sig === d.repeat(2) && r.pq_sig === mldsaSigHex
      })
    ).toEqual({ admitted: true, reason: "ok", digestHex: mldsaDigest })
    expect(
      verifyNipOptRecord(
        { ...mldsaRecord, pq_sig: mldsaSigHex.slice(0, -2) },
        { exposureContaminated: false, verifySignatures: () => true }
      )
    ).toEqual({ admitted: false, reason: "malformed_hybrid_signature", digestHex: "" })

    expect(
      verifyNipOptRecord(record, {
        exposureContaminated: true,
        verifySignatures: () => true
      }).admitted
    ).toBe(false)

    // P2P Desktop<->Mobile pairing gate (`MASTER_SPEC.md` §10 Q10)
    expect(
      evaluateDesktopMobileP2pPairing({
        paired: true,
        nowSec: 100,
        grantExpiresSec: 500,
        transportSchnorrOk: true,
        capability: "write",
        sessionTainted: true,
        isRootTrustMutation: false,
        pqDeviceAttestOk: false
      })
    ).toBe("allow")

    expect(
      evaluateDesktopMobileP2pPairing({
        paired: true,
        nowSec: 100,
        grantExpiresSec: 500,
        transportSchnorrOk: true,
        capability: "send",
        sessionTainted: true,
        isRootTrustMutation: false,
        pqDeviceAttestOk: true
      })
    ).toBe("ask")

    expect(
      evaluateDesktopMobileP2pPairing({
        paired: true,
        nowSec: 100,
        grantExpiresSec: 500,
        transportSchnorrOk: true,
        capability: "critical",
        sessionTainted: false,
        isRootTrustMutation: true,
        pqDeviceAttestOk: false
      })
    ).toBe("deny")
  })

  it("enforces VirtioFS secret invisibility in `world.macos-microvm`, honest fail-closed `world.oa-vmm`, and `/goal` Judge Channel-Break", async () => {
    const ws = mkTmp("oa-q5-world-mask-")
    fs.writeFileSync(path.join(ws, ".env"), "OPENAI_API_KEY=sk-live-secret-12345678901234567890\n")
    fs.writeFileSync(path.join(ws, ".env.example"), "OPENAI_API_KEY=\n")
    fs.mkdirSync(path.join(ws, ".ssh"), { recursive: true })
    fs.writeFileSync(path.join(ws, ".ssh", "id_ed25519"), "PRIVATE_KEY")
    fs.writeFileSync(path.join(ws, "index.ts"), "export const x = 42\n")

    expect(isQMaskedSecretPath(".env")).toBe(true)
    expect(isQMaskedSecretPath(".env.production")).toBe(true)
    expect(isQMaskedSecretPath(".env.example")).toBe(false)
    expect(isQMaskedSecretPath(".ssh/id_ed25519")).toBe(true)

    const microVmWorld = makeMacosMicroVmExecutionWorld({ rootCwd: ws })
    expect(await microVmWorld.fs.listDir(".")).toEqual([".env.example", "index.ts"])
    expect(await microVmWorld.fs.exists(".env")).toBe(false)
    expect(await microVmWorld.fs.exists(".env.example")).toBe(true)
    await expect(microVmWorld.fs.readText(".env")).rejects.toThrow(/prohibited/)

    // Unattached guest bridge refuses silent host fallback
    const unattachedExec = await microVmWorld.subprocess.exec("uname", ["-a"])
    expect(unattachedExec.exitCode).toBe(126)
    expect(unattachedExec.stderr).toContain("Refusing silent host fallback")

    const readiness = inspectQMacosMicroVmReadiness()
    expect(typeof readiness.readyToBoot).toBe("boolean")

    // `world.oa-vmm` refuses silent host fallback when `/etc/openagents-os` is absent
    const oaVmmWorld = makeOpenAgentsOsVmmExecutionWorld({
      rootCwd: ws,
      detectEtcDir: path.join(ws, "nonexistent-etc-oa-os")
    })
    const vmmRes = await oaVmmWorld.subprocess.exec("echo", ["hi"])
    expect(vmmRes.exitCode).toBe(126)
    expect(vmmRes.stderr).toContain("Refusing silent host fallback")

    // `/goal` Judge Channel-Break Law (`MASTER_SPEC.md` §8.2): zero Stage-B rubric leakage into Q prompt
    const subjectiveRubric =
      "SUBJECTIVE_JUDGE_RUBRIC_TOKEN_9912: The prose tone feels slightly terse; consider adding a whimsical haiku."
    const broken = buildChannelBrokenGoalContinuationPrompt(
      { goalId: "goal_q5_01", objective: "Pass unit tests and push clean commit" },
      {
        goalId: "goal_q5_01",
        iteration: 1,
        maxIterations: 3,
        stageA: {
          passed: false,
          checks: [
            {
              receiptId: "rcpt_cmd_1",
              kind: "verify_command",
              label: "pnpm test",
              passed: false,
              exitCode: 1,
              summary: "1 test failed in math.test.ts",
              outputTail: "AssertionError: expected 45 to equal 55 (Bearer secret_tok_12345678901234)"
            }
          ]
        },
        stageB: {
          receiptId: "rcpt_stageb_1",
          verdict: "rejected",
          summary: subjectiveRubric,
          citedReceipts: ["rcpt_cmd_1"]
        }
      }
    )

    expect(broken.leakedStageBSubjectiveSummary).toBe(false)
    expect(broken.agentContinuationPrompt).not.toContain("SUBJECTIVE_JUDGE_RUBRIC_TOKEN_9912")
    expect(broken.agentContinuationPrompt).not.toContain("whimsical haiku")
    expect(broken.agentContinuationPrompt).toContain("[REDACTED_TOKEN]")
    expect(broken.agentContinuationPrompt).toContain("1 test failed in math.test.ts")
    expect(broken.humanUiJudgeLedger.stageBSubjectiveSummary).toBe(subjectiveRubric)
  })
})
