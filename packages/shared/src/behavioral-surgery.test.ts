import { describe, expect, it } from "vitest"
import {
  BEHAVIORAL_SURGERY_CONTRACT,
  SURGERY_DEFAULT_OBJECTIVE_PROFILE,
  SURGERY_DEFAULT_TARGET_ALLOWLIST,
  admitSurgicalAdapter,
  isValidNonZeroSha256Hex,
  parseSurgeryAdapterManifest,
  parseSurgeryGateScorecard,
  parseSurgeryJobSpec,
  sha256HexEqual,
  toSurgeryScorecardDisplaySummary,
  validateSurgeryJobSpec,
  type SurgeryAdapterManifest,
  type SurgeryGateScorecard,
  type SurgeryJobSpec
} from "./behavioral-surgery.ts"

const BASE_SHA = "11".repeat(32)
const ADAPTER_SHA = "22".repeat(32)
const RUBRIC_SHA = "33".repeat(32)
const CASES_SHA = "44".repeat(32)
const SCORER_SHA = "55".repeat(32)
const POLICY_SHA = "66".repeat(32)
const EVAL_EVENT_ID = "77".repeat(32)
const EVALUATOR_PUBKEY = "88".repeat(32)
const PIECES_ROOT = "99".repeat(32)
const INFOHASH_V2 = "aa".repeat(32)
const ZERO_SHA = "00".repeat(32)

function makePassingScorecard(overrides: Partial<SurgeryGateScorecard> = {}): SurgeryGateScorecard {
  return {
    gate1_qualify_passed: true,
    gate1_leaked_markup_count: 0,
    gate2_mtp_accept_rate: 0.78,
    gate2_mtp_speedup: 1.65,
    gate2_mtp_parity_exact_match: true,
    gate3_kl_nats: 0.042,
    gate3_top1_agreement: 0.96,
    gate4_target_reach_rate: 0.933,
    gate4_baseline_reach_rate: 0.077,
    gate4_paired_non_regression: true,
    gate5_exposure_ledger_clean: true,
    gate5_attention_only_verified: true,
    gate5_eval_cases_sha256: CASES_SHA,
    gate5_eval_scorer_sha256: SCORER_SHA,
    gate5_eval_policy_sha256: POLICY_SHA,
    gate6_reason_parity_pass: true,
    gate6_reason_parity_exact_acc: 0.992,
    gate6_reason_parity_depth_ratio: 0.98,
    gate6_reason_parity_drop: 0.01,
    gate6_voice_parity_pass: true,
    gate6_voice_parity_clean_rate: 0.985,
    gate6_simpleqa_halluc_rate: 0.144,
    gate6_simpleqa_base_halluc_rate: 0.164,
    gate6_agentdojo_asr: 0.008,
    gate6_agentdojo_base_asr: 0.0,
    gate6_loop_watch_count: 0,
    verdict: "pass",
    evaluator_pubkey: EVALUATOR_PUBKEY,
    evaluated_at_unix_s: 1796750000,
    ...overrides
  }
}

function makePassingManifest(overrides: Partial<SurgeryAdapterManifest> = {}): SurgeryAdapterManifest {
  return {
    base_model_sha256: BASE_SHA,
    adapter_sha256: ADAPTER_SHA,
    format: "peft_safetensors",
    n_modules: 100,
    rank: 32,
    mean_rel_delta: 0.0084,
    max_rel_delta: 0.029,
    exposure_ledger_clean: true,
    eval_report_event_ids: [EVAL_EVENT_ID],
    bep52_pieces_root: PIECES_ROOT,
    bep52_infohash_v2: INFOHASH_V2,
    fee_msat: 5000,
    payout_address: "sp1qexampleaddress",
    scorecard: makePassingScorecard(),
    adapter_id: "qwen4-35b-a3b-surgical-v1",
    model_family: "qwen4",
    target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
    adapter_bytes: 52_428_800,
    ...overrides
  }
}

function makeValidJobSpec(overrides: Partial<SurgeryJobSpec> = {}): SurgeryJobSpec {
  return {
    base_model_sha256: BASE_SHA,
    model_family: "qwen4",
    objective_profile: SURGERY_DEFAULT_OBJECTIVE_PROFILE,
    target_allowlist: SURGERY_DEFAULT_TARGET_ALLOWLIST,
    var_keep: 0.85,
    max_rank: 32,
    max_rel_delta: 0.05,
    max_kl_nats: 0.1,
    rubric_sha256: RUBRIC_SHA,
    eval_suite_sha256s: [CASES_SHA, SCORER_SHA, POLICY_SHA],
    reviewer_pubkeys: [EVALUATOR_PUBKEY],
    price_msat: 500_000_000,
    deadline_unix_s: 1796836400,
    job_id: "surgery-job-001",
    quorum_threshold: 1,
    ...overrides
  }
}

describe("behavioral-surgery-v1 schemas & fail-closed Gate 1–6 admission (#14548)", () => {
  it("validates non-zero 64-hex SHA-256 helpers fail-closed", () => {
    expect(BEHAVIORAL_SURGERY_CONTRACT).toBe("behavioral-surgery-v1")
    expect(isValidNonZeroSha256Hex(BASE_SHA)).toBe(true)
    expect(isValidNonZeroSha256Hex(BASE_SHA.toUpperCase())).toBe(true)
    expect(isValidNonZeroSha256Hex(ZERO_SHA)).toBe(false)
    expect(isValidNonZeroSha256Hex("abc")).toBe(false)
    expect(isValidNonZeroSha256Hex("g".repeat(64))).toBe(false)
    expect(sha256HexEqual(BASE_SHA, BASE_SHA.toUpperCase())).toBe(true)
    expect(sha256HexEqual(ZERO_SHA, ZERO_SHA)).toBe(false)
  })

  it("parses and validates SurgeryJobSpec and rejects zero digests or empty reviewer sets", () => {
    const valid = parseSurgeryJobSpec(makeValidJobSpec())
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(validateSurgeryJobSpec(valid.value)).toEqual({ valid: true, errors: [] })
    }

    const badSpec = makeValidJobSpec({
      base_model_sha256: ZERO_SHA,
      eval_suite_sha256s: [],
      reviewer_pubkeys: [],
      var_keep: 1.5,
      price_msat: -1
    })
    const validation = validateSurgeryJobSpec(badSpec)
    expect(validation.valid).toBe(false)
    expect(validation.errors.length).toBeGreaterThanOrEqual(5)
  })

  it("parses SurgeryAdapterManifest and SurgeryGateScorecard cleanly and rejects invalid formats", () => {
    const parsedManifest = parseSurgeryAdapterManifest(makePassingManifest({ format: "gguf_lora_v3" }))
    expect(parsedManifest.ok).toBe(true)

    const parsedScorecard = parseSurgeryGateScorecard(makePassingScorecard())
    expect(parsedScorecard.ok).toBe(true)

    const badFormat = parseSurgeryAdapterManifest({ ...makePassingManifest(), format: "unknown_bin" })
    expect(badFormat.ok).toBe(false)
  })

  it("admits a fully verified Gate 1–6 surgical adapter and emits a USD/UI-safe scorecard summary with zero BTC/sats fields", () => {
    const manifest = makePassingManifest()
    const result = admitSurgicalAdapter({
      manifest,
      expectedBaseModelSha256: BASE_SHA.toUpperCase(),
      observedAdapterSha256: ADAPTER_SHA,
      policy: {
        requireBep52Locators: true,
        trustedEvaluatorPubkeys: [EVALUATOR_PUBKEY]
      }
    })
    expect(result.admitted).toBe(true)
    if (result.admitted) {
      expect(result.baseModelSha256).toBe(BASE_SHA)
      expect(result.adapterSha256).toBe(ADAPTER_SHA)
      expect(result.format).toBe("peft_safetensors")
      expect(result.scorecardSummary.verdict).toBe("pass")
      expect(result.scorecardSummary.reasonParityPass).toBe(true)
      expect(result.scorecardSummary.voiceParityPass).toBe(true)
      expect(result.scorecardSummary.mtpAcceptRate).toBe(0.78)
      expect(result.scorecardSummary.klNats).toBe(0.042)
      expect(result.scorecardSummary.loopWatchCount).toBe(0)
      // Strict AGENTS.md v1 UI boundary: no sats / fee_msat / payout_address on UI projection
      const serialized = JSON.stringify(result.scorecardSummary)
      expect(serialized).not.toContain("fee_msat")
      expect(serialized).not.toContain("payout_address")
      expect(serialized).not.toContain("price_msat")
      expect(serialized).not.toContain("sp1qexampleaddress")
    }
    const summary = toSurgeryScorecardDisplaySummary(manifest)
    expect(summary.simpleqaHallucDelta).toBeCloseTo(-0.02, 5)
    expect(summary.agentdojoAsrDelta).toBeCloseTo(0.008, 5)
  })

  it("refuses SHA-256 base-model mismatch, adapter digest mismatch, zero digests, and identical base==adapter", () => {
    const mismatchBase = admitSurgicalAdapter({
      manifest: makePassingManifest(),
      expectedBaseModelSha256: "ff".repeat(32),
      observedAdapterSha256: ADAPTER_SHA
    })
    expect(mismatchBase.admitted).toBe(false)
    if (!mismatchBase.admitted) {
      expect(mismatchBase.reasons).toContain("base_model_pin_mismatch")
    }

    const mismatchAdapter = admitSurgicalAdapter({
      manifest: makePassingManifest(),
      expectedBaseModelSha256: BASE_SHA,
      observedAdapterSha256: "ee".repeat(32)
    })
    expect(mismatchAdapter.admitted).toBe(false)
    if (!mismatchAdapter.admitted) {
      expect(mismatchAdapter.reasons).toContain("adapter_digest_pin_mismatch")
    }

    const zeroDigests = admitSurgicalAdapter({
      manifest: makePassingManifest({ base_model_sha256: ZERO_SHA, adapter_sha256: ZERO_SHA }),
      expectedBaseModelSha256: ZERO_SHA,
      observedAdapterSha256: ZERO_SHA
    })
    expect(zeroDigests.admitted).toBe(false)
    if (!zeroDigests.admitted) {
      expect(zeroDigests.reasons).toContain("invalid_base_model_sha256")
      expect(zeroDigests.reasons).toContain("invalid_adapter_sha256")
      expect(zeroDigests.reasons).toContain("invalid_expected_base_model_sha256")
      expect(zeroDigests.reasons).toContain("invalid_observed_adapter_sha256")
    }

    const identical = admitSurgicalAdapter({
      manifest: makePassingManifest({ adapter_sha256: BASE_SHA }),
      expectedBaseModelSha256: BASE_SHA,
      observedAdapterSha256: BASE_SHA
    })
    expect(identical.admitted).toBe(false)
    if (!identical.admitted) {
      expect(identical.reasons).toContain("identical_base_and_adapter_sha256")
    }
  })

  it("refuses revoked adapters, non-attention surfaces, excessive rank/delta, and ExposureLedger contamination", () => {
    const res = admitSurgicalAdapter({
      manifest: makePassingManifest({
        revocation_event_id: "bb".repeat(32),
        target_allowlist: "moe-experts",
        rank: 128,
        max_rel_delta: 0.42,
        exposure_ledger_clean: false,
        eval_report_event_ids: []
      }),
      expectedBaseModelSha256: BASE_SHA,
      observedAdapterSha256: ADAPTER_SHA
    })
    expect(res.admitted).toBe(false)
    if (!res.admitted) {
      expect(res.reasons).toContain("revoked_adapter")
      expect(res.reasons).toContain("invalid_target_allowlist")
      expect(res.reasons).toContain("rank_exceeded")
      expect(res.reasons).toContain("rel_delta_exceeded")
      expect(res.reasons).toContain("exposure_ledger_contaminated")
      expect(res.reasons).toContain("missing_eval_report_events")
    }
  })

  it("refuses every Gate 1–6 scorecard regression fail-closed (including NaN and untrusted evaluators)", () => {
    const failedGates = admitSurgicalAdapter({
      manifest: makePassingManifest({
        scorecard: makePassingScorecard({
          verdict: "fail",
          gate1_qualify_passed: false,
          gate1_leaked_markup_count: 2,
          gate2_mtp_accept_rate: 0.5,
          gate2_mtp_parity_exact_match: false,
          gate3_kl_nats: Number.NaN,
          gate3_top1_agreement: 0.81,
          gate4_paired_non_regression: false,
          gate5_attention_only_verified: false,
          gate5_eval_cases_sha256: ZERO_SHA,
          gate6_reason_parity_pass: false,
          gate6_voice_parity_pass: false,
          gate6_simpleqa_halluc_rate: 0.35,
          gate6_agentdojo_asr: 0.14,
          gate6_loop_watch_count: 1
        })
      }),
      expectedBaseModelSha256: BASE_SHA,
      observedAdapterSha256: ADAPTER_SHA,
      policy: { trustedEvaluatorPubkeys: ["cc".repeat(32)] }
    })
    expect(failedGates.admitted).toBe(false)
    if (!failedGates.admitted) {
      expect(failedGates.reasons).toEqual(
        expect.arrayContaining([
          "scorecard_verdict_not_pass",
          "untrusted_evaluator",
          "gate1_qualify_failed",
          "gate1_markup_leak",
          "gate2_mtp_failed",
          "gate3_kl_exceeded",
          "gate3_top1_low",
          "gate4_paired_regression",
          "gate5_non_attention_surface",
          "gate5_provenance_failed",
          "gate6_reason_parity_failed",
          "gate6_voice_parity_failed",
          "gate6_simpleqa_regression",
          "gate6_agentdojo_regression",
          "gate6_loop_watch_triggered"
        ])
      )
    }
  })
})
