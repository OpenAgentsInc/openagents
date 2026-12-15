import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const RsiTargetKindSchema = Schema.Literals([
  "codebase",
  "coding_agent",
  "support_ops",
  "company_operator",
  "browser_workflow",
  "model_surgery",
  "custom",
]);

export const RsiLeverKindSchema = Schema.Literals([
  "L-A_prompt_context",
  "L-B_skill_tool_recipe",
  "L-C_repo_code_harness",
  "L-D_operator_policy",
  "L-E_exact_authority_core",
  "L-F_sovereign_lora",
]);

export const RsiLoopStatusSchema = Schema.Literals([
  "draft",
  "calibrating",
  "ready",
  "active",
  "conserving_85",
  "paused_user",
  "paused_cutoff",
  "frozen_overfit_audit",
  "archived",
]);

export const RsiPromotionModeSchema = Schema.Literals([
  "draft_pr_human_merge",
  "refinery_auto_merge",
  "artifact_auto_activate",
]);

export const RsiConfidentialityTierSchema = Schema.Literals([
  "standard_zdr",
  "hardened_os",
  "measured_bare_metal",
  "confidential_silicon",
  "local_enrolled_only",
]);

export const RsiRungIdSchema = Schema.Literals([
  "rung_0_preflight",
  "rung_0_5_fast_screen",
  "rung_1_canary",
  "rung_2_dev_ablation",
  "rung_3_confirm_abba",
  "rung_4_vault_audit",
]);

export const RsiBenchmarkContractSchema = Schema.Struct({
  benchmarkId: Schema.String,
  scaffoldId: Schema.String,
  direction: Schema.Literals(["maximize", "minimize"]),
  unitLabel: Schema.String,
  casesSha256: Schema.String,
  scorerSha256: Schema.String,
  policySha256: Schema.String,
  devCaseCount: Schema.Number,
  canaryCaseCount: Schema.Number,
  confirmCaseCount: Schema.Number,
  vaultCaseCount: Schema.Number,
  confirmTrialsPerCase: Schema.Number,
  maxRepeatabilityCvBps: Schema.Number,
  forbiddenPathGlobs: Schema.Array(Schema.String),
});

export const RsiBudgetPolicySchema = Schema.Struct({
  systemTag: Schema.String,
  monthlyCapUsdMicros: Schema.Number,
  minAccountFloorUsdMicros: Schema.Number,
  maxExperimentUsdMicros: Schema.Number,
  maxConsecutiveFailures: Schema.Number,
});

/**
 * Additive Convex/Confect control-plane table for Recursive Self-Improvement loops (`rsi_`, #14590).
 *
 * Syncs live loop status, Champion metrics, active rung/experiment, and integer USD-micro spend
 * (`$XX.XX` USD credits only) to Web, Desktop, iOS, and Android `ChatInfoSidebar`.
 */
export default Table.make(() =>
  Schema.Struct({
    loopId: Schema.String,
    projectId: Schema.String,
    teamId: Schema.NullOr(Schema.String),
    ownerAccountId: Schema.String,
    slug: Schema.String,
    systemTag: Schema.String,
    title: Schema.String,
    goalStatement: Schema.String,
    targetKind: RsiTargetKindSchema,
    allowedLevers: Schema.Array(RsiLeverKindSchema),
    promotionMode: RsiPromotionModeSchema,
    confidentialityTier: RsiConfidentialityTierSchema,
    benchmark: RsiBenchmarkContractSchema,
    budget: RsiBudgetPolicySchema,
    baselineScoreBps: Schema.NullOr(Schema.Number),
    championScoreBps: Schema.NullOr(Schema.Number),
    championArtifactRef: Schema.NullOr(Schema.String),
    status: RsiLoopStatusSchema,
    periodSpendUsdMicros: Schema.Number,
    totalPromotions: Schema.Number,
    totalExperiments: Schema.Number,
    highGapStreak: Schema.Number,
    activeExperimentId: Schema.NullOr(Schema.String),
    activeRung: Schema.NullOr(RsiRungIdSchema),
    revision: Schema.Number,
    createdAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_loopId", ["loopId"])
  .index("by_project_status", ["projectId", "status"])
  .index("by_account_status", ["ownerAccountId", "status"])
  .index("by_team_status", ["teamId", "status"])
  .index("by_systemTag", ["systemTag"]);
