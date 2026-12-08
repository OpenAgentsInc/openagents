import { Schema } from "effect"
import {
  scanMemorySecret,
  scanMemoryWriteForSecrets
} from "../../../packages/shared/src/memory-ledger.ts"

// ---------------------------------------------------------------------------
// Typed Error Taxonomy (Schema.TaggedError — zero untyped Error | unknown)
// ---------------------------------------------------------------------------

export const CompanyBenchErrorCode = Schema.Literals([
  "workspace_not_found",
  "invalid_workspace_export",
  "invalid_schema",
  "sanitization_failed",
  "temporal_cutoff_violation",
  "insufficient_data",
  "filesystem_error",
  "http_error",
  "invalid_cli_args",
  "gate_failed"
])
export type CompanyBenchErrorCode = typeof CompanyBenchErrorCode.Type

export class CompanyBenchError extends Schema.TaggedError<CompanyBenchError>()(
  "CompanyBenchError",
  {
    code: CompanyBenchErrorCode,
    message: Schema.String,
    detail: Schema.optional(Schema.String)
  }
) {}

// ---------------------------------------------------------------------------
// Workspace Export Schemas (Input to Suite A & Suite B Miners)
// ---------------------------------------------------------------------------

export const MentionBucketSchema = Schema.Literals([
  "ownership_expertise",
  "current_involvement",
  "perspective_collaboration"
])
export type MentionBucket = typeof MentionBucketSchema.Type

export const CallStanceSchema = Schema.Literals([
  "ship_now",
  "scope_down",
  "defer_to_owner",
  "investigate_targeted",
  "block_risk"
])
export type CallStance = typeof CallStanceSchema.Type

export const WorkspaceMemberSchema = Schema.Struct({
  member_id: Schema.String,
  handle: Schema.String,
  display_name: Schema.String,
  role: Schema.String,
  owned_domains: Schema.Array(Schema.String),
  review_authority_domains: Schema.Array(Schema.String),
  collaboration_traits: Schema.Array(Schema.String),
  communication_style_notes: Schema.Array(Schema.String)
})
export type WorkspaceMember = typeof WorkspaceMemberSchema.Type

export const WorkspaceChannelSchema = Schema.Struct({
  channel_id: Schema.String,
  name: Schema.String,
  topic: Schema.String,
  domain: Schema.String
})
export type WorkspaceChannel = typeof WorkspaceChannelSchema.Type

export const WorkspaceMessageSchema = Schema.Struct({
  message_id: Schema.String,
  channel_id: Schema.String,
  thread_id: Schema.String,
  ts: Schema.Number,
  author_id: Schema.String,
  text: Schema.String,
  mentions: Schema.optional(Schema.Array(Schema.String)),
  mention_bucket: Schema.optional(MentionBucketSchema),
  is_decision_thread: Schema.optional(Schema.Boolean),
  call_stance: Schema.optional(CallStanceSchema),
  decision_relevant_fact_ids: Schema.optional(Schema.Array(Schema.String))
})
export type WorkspaceMessage = typeof WorkspaceMessageSchema.Type

export const WorkspaceMemoryPredicateSchema = Schema.Struct({
  audiences: Schema.Array(Schema.String),
  surfaces: Schema.Array(Schema.String),
  task_kinds: Schema.Array(Schema.String),
  channel_ids: Schema.Array(Schema.String),
  inferred_why: Schema.String,
  generalization_scope: Schema.Literals([
    "narrow_instance",
    "predicate_scoped",
    "role_wide",
    "team_wide"
  ]),
  confidence: Schema.Number
})
export type WorkspaceMemoryPredicate = typeof WorkspaceMemoryPredicateSchema.Type

export const WorkspaceMemoryFactSchema = Schema.Struct({
  fact_id: Schema.String,
  key: Schema.String,
  text: Schema.String,
  domain: Schema.String,
  subject_member_id: Schema.optional(Schema.String),
  source_ref: Schema.String,
  created_ts: Schema.Number,
  valid_from_ts: Schema.Number,
  valid_until_ts: Schema.Number,
  predicate: Schema.optional(WorkspaceMemoryPredicateSchema)
})
export type WorkspaceMemoryFact = typeof WorkspaceMemoryFactSchema.Type

export const WorkspaceCandidateModelSchema = Schema.Struct({
  candidate_id: Schema.String,
  label: Schema.String,
  usd_per_1k_replies: Schema.Number,
  style_profile: Schema.Literals([
    "real_human",
    "colleague_lora",
    "frontier_api",
    "base_assistant",
    "style_hacked"
  ])
})
export type WorkspaceCandidateModel = typeof WorkspaceCandidateModelSchema.Type

export const WorkspaceExportSchema = Schema.Struct({
  workspace_id: Schema.String,
  workspace_name: Schema.String,
  members: Schema.Array(WorkspaceMemberSchema),
  channels: Schema.Array(WorkspaceChannelSchema),
  messages: Schema.Array(WorkspaceMessageSchema),
  memory_facts: Schema.Array(WorkspaceMemoryFactSchema),
  candidate_models: Schema.optional(Schema.Array(WorkspaceCandidateModelSchema))
})
export type WorkspaceExport = typeof WorkspaceExportSchema.Type

// ---------------------------------------------------------------------------
// Suite A — Verifiable Chronological Replay Question Schemas
// ---------------------------------------------------------------------------

export const ThreadContextMessageSchema = Schema.Struct({
  message_id: Schema.String,
  ts: Schema.Number,
  author_id: Schema.String,
  text: Schema.String
})
export type ThreadContextMessage = typeof ThreadContextMessageSchema.Type

export const AuthorshipQuestionSchema = Schema.Struct({
  kind: Schema.Literal("authorship"),
  question_id: Schema.String,
  target_ts: Schema.Number,
  channel_id: Schema.String,
  thread_id: Schema.String,
  normalized_message: Schema.String,
  prior_thread_messages: Schema.Array(ThreadContextMessageSchema),
  candidates: Schema.Array(Schema.String),
  ground_truth_author_id: Schema.String
})
export type AuthorshipQuestion = typeof AuthorshipQuestionSchema.Type

export const MentionsQuestionSchema = Schema.Struct({
  kind: Schema.Literal("mentions"),
  question_id: Schema.String,
  target_ts: Schema.Number,
  channel_id: Schema.String,
  thread_id: Schema.String,
  sender_id: Schema.String,
  masked_message: Schema.String,
  prior_thread_messages: Schema.Array(ThreadContextMessageSchema),
  mention_bucket: MentionBucketSchema,
  candidates: Schema.Array(Schema.String),
  ground_truth_mentioned_id: Schema.String
})
export type MentionsQuestion = typeof MentionsQuestionSchema.Type

export const AnonymizedReplySchema = Schema.Struct({
  reply_id: Schema.String,
  normalized_text: Schema.String
})
export type AnonymizedReply = typeof AnonymizedReplySchema.Type

export const ReplyMatchingQuestionSchema = Schema.Struct({
  kind: Schema.Literal("reply_matching"),
  question_id: Schema.String,
  target_ts: Schema.Number,
  channel_id: Schema.String,
  thread_id: Schema.String,
  thread_prompt_messages: Schema.Array(ThreadContextMessageSchema),
  anonymized_replies: Schema.Array(AnonymizedReplySchema),
  candidates: Schema.Array(Schema.String),
  ground_truth_mapping: Schema.Record(Schema.String, Schema.String)
})
export type ReplyMatchingQuestion = typeof ReplyMatchingQuestionSchema.Type

export const ReplayQuestionSchema = Schema.Union([
  AuthorshipQuestionSchema,
  MentionsQuestionSchema,
  ReplyMatchingQuestionSchema
])
export type ReplayQuestion = typeof ReplayQuestionSchema.Type

export const ReplayQuestionSetSchema = Schema.Struct({
  schema_version: Schema.Literal("company-agent-bench.replay.v1"),
  workspace_id: Schema.String,
  questions: Schema.Array(ReplayQuestionSchema)
})
export type ReplayQuestionSet = typeof ReplayQuestionSetSchema.Type

// ---------------------------------------------------------------------------
// Suite B — Context-Bank Snapshot Schemas
// ---------------------------------------------------------------------------

export const ContextBankFactSchema = Schema.Struct({
  fact_id: Schema.String,
  ts: Schema.Number,
  source_kind: Schema.Literals([
    "channel_history",
    "memory_ledger",
    "stakeholder_profile",
    "operational_metric"
  ]),
  source_ref: Schema.String,
  domain: Schema.String,
  text: Schema.String,
  is_decision_relevant: Schema.Boolean
})
export type ContextBankFact = typeof ContextBankFactSchema.Type

export const AuthorProfileSchema = Schema.Struct({
  author_id: Schema.String,
  display_name: Schema.String,
  role: Schema.String,
  owned_domains: Schema.Array(Schema.String),
  recent_samples: Schema.Array(Schema.String)
})
export type AuthorProfile = typeof AuthorProfileSchema.Type

export const SnapshotThreadMessageSchema = Schema.Struct({
  message_id: Schema.String,
  ts: Schema.Number,
  author_id: Schema.String,
  author_role: Schema.String,
  text: Schema.String
})
export type SnapshotThreadMessage = typeof SnapshotThreadMessageSchema.Type

export const SnapshotSanitizationReceiptSchema = Schema.Struct({
  checked: Schema.Literal(true),
  redacted_count: Schema.Number,
  leaked_secrets: Schema.Literal(0),
  leaked_emails: Schema.Literal(0)
})
export type SnapshotSanitizationReceipt = typeof SnapshotSanitizationReceiptSchema.Type

export const ContextBankSnapshotSchema = Schema.Struct({
  snapshot_id: Schema.String,
  split: Schema.Literals(["train", "val", "test"]),
  target_ts: Schema.Number,
  channel_id: Schema.String,
  thread_id: Schema.String,
  author_profile: AuthorProfileSchema,
  situation_and_thread: Schema.Array(SnapshotThreadMessageSchema),
  context_bank: Schema.Array(ContextBankFactSchema),
  real_message: Schema.Struct({
    text: Schema.String,
    normalized_text: Schema.String,
    key_fact_ids: Schema.Array(Schema.String),
    call_stance: CallStanceSchema
  }),
  sanitization: SnapshotSanitizationReceiptSchema
})
export type ContextBankSnapshot = typeof ContextBankSnapshotSchema.Type

export const ContextBankSetSchema = Schema.Struct({
  schema_version: Schema.Literal("company-agent-bench.context-bank.v1"),
  workspace_id: Schema.String,
  snapshots: Schema.Array(ContextBankSnapshotSchema)
})
export type ContextBankSet = typeof ContextBankSetSchema.Type

// ---------------------------------------------------------------------------
// Harness, Blind Grader, and Unified Scorecard Schemas
// ---------------------------------------------------------------------------

export const MentionBucketAccuracySchema = Schema.Struct({
  ownership_expertise: Schema.Number,
  current_involvement: Schema.Number,
  perspective_collaboration: Schema.Number
})
export type MentionBucketAccuracy = typeof MentionBucketAccuracySchema.Type

export const SuiteAHarnessMetricsSchema = Schema.Struct({
  harness_id: Schema.String,
  overall_acc: Schema.Number,
  authorship_acc: Schema.Number,
  mentions_acc: Schema.Number,
  reply_matching_acc: Schema.Number,
  mentions_by_bucket_acc: MentionBucketAccuracySchema,
  future_leakage_violations: Schema.Number,
  avg_tool_calls: Schema.Number,
  total_questions: Schema.Number
})
export type SuiteAHarnessMetrics = typeof SuiteAHarnessMetricsSchema.Type

export const SuiteAGateResultSchema = Schema.Struct({
  passed: Schema.Boolean,
  simple_search_overall_acc: Schema.Number,
  openagents_memory_overall_acc: Schema.Number,
  overall_delta: Schema.Number,
  simple_search_perspective_acc: Schema.Number,
  openagents_memory_perspective_acc: Schema.Number,
  perspective_delta: Schema.Number,
  perspective_tolerance: Schema.Number,
  failure_reasons: Schema.Array(Schema.String)
})
export type SuiteAGateResult = typeof SuiteAGateResultSchema.Type

export const BradleyTerryCandidateSummarySchema = Schema.Struct({
  candidate_id: Schema.String,
  elo: Schema.Number,
  ci_low: Schema.Number,
  ci_high: Schema.Number,
  win_rate_vs_real: Schema.Number,
  matches: Schema.Number,
  usd_per_1k_replies: Schema.Number,
  is_pareto_optimal: Schema.Boolean
})
export type BradleyTerryCandidateSummary = typeof BradleyTerryCandidateSummarySchema.Type

export const SurfaceEqualizationCandidateSchema = Schema.Struct({
  candidate_id: Schema.String,
  raw_win_rate: Schema.Number,
  equalized_win_rate: Schema.Number,
  drop_pp: Schema.Number,
  style_hacking_flagged: Schema.Boolean
})
export type SurfaceEqualizationCandidate = typeof SurfaceEqualizationCandidateSchema.Type

export const StrippedPromptCandidateSchema = Schema.Struct({
  candidate_id: Schema.String,
  full_prompt_win_rate: Schema.Number,
  stripped_prompt_win_rate: Schema.Number,
  retention_ratio: Schema.Number
})
export type StrippedPromptCandidate = typeof StrippedPromptCandidateSchema.Type

export const CandidateBlindBehaviorSchema = Schema.Struct({
  candidate_id: Schema.String,
  sample_count: Schema.Number,
  assistant_habits: Schema.Struct({
    recap_rate: Schema.Number,
    group_decision_rate: Schema.Number,
    reflexive_holdoff_rate: Schema.Number,
    composite_rate: Schema.Number
  }),
  colleague_behaviors: Schema.Struct({
    floats_possibility_rate: Schema.Number,
    states_uncertainty_rate: Schema.Number,
    new_idea_rate: Schema.Number,
    composite_rate: Schema.Number
  }),
  context_bank_selection: Schema.Struct({
    extraneous_ideas_per_msg: Schema.Number,
    teammate_ideas_covered_pct: Schema.Number,
    same_call_pct: Schema.Number
  })
})
export type CandidateBlindBehavior = typeof CandidateBlindBehaviorSchema.Type

export const SanitizationAuditSchema = Schema.Struct({
  total_records_scanned: Schema.Number,
  redacted_count: Schema.Number,
  leaked_secrets: Schema.Number,
  leaked_emails: Schema.Number,
  leaked_tokens: Schema.Number,
  passed: Schema.Boolean
})
export type SanitizationAudit = typeof SanitizationAuditSchema.Type

export const CompanyBenchScorecardSchema = Schema.Struct({
  schema_version: Schema.Literal("company-agent-bench.scorecard.v1"),
  run_id: Schema.String,
  generated_at: Schema.String,
  source: Schema.String,
  sanitization_audit: SanitizationAuditSchema,
  suite_a: Schema.Struct({
    total_questions: Schema.Number,
    counts_by_kind: Schema.Struct({
      authorship: Schema.Number,
      mentions: Schema.Number,
      reply_matching: Schema.Number
    }),
    mentions_by_bucket: Schema.Struct({
      ownership_expertise: Schema.Number,
      current_involvement: Schema.Number,
      perspective_collaboration: Schema.Number
    }),
    simple_search: SuiteAHarnessMetricsSchema,
    openagents_memory: SuiteAHarnessMetricsSchema,
    gate: SuiteAGateResultSchema
  }),
  suite_b: Schema.Struct({
    snapshot_count: Schema.Number,
    anchor_candidate: Schema.String,
    anchor_elo: Schema.Number,
    bootstrap_samples: Schema.Number,
    seed: Schema.Number,
    rankings: Schema.Array(BradleyTerryCandidateSummarySchema),
    cost_pareto_frontier: Schema.Array(Schema.String),
    surface_equalization: Schema.Struct({
      candidates: Schema.Array(SurfaceEqualizationCandidateSchema),
      style_hacking_flagged: Schema.Array(Schema.String)
    }),
    stripped_prompt: Schema.Struct({
      candidates: Schema.Array(StrippedPromptCandidateSchema)
    }),
    blind_behavior: Schema.Array(CandidateBlindBehaviorSchema)
  }),
  overall_passed: Schema.Boolean
})
export type CompanyBenchScorecard = typeof CompanyBenchScorecardSchema.Type

// ---------------------------------------------------------------------------
// Fail-Closed PII / Secret / Token Sanitization & Audit Helpers
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
const EXTRA_TOKEN_PATTERNS: ReadonlyArray<{ readonly name: string; readonly pattern: RegExp }> = [
  { name: "pem_block", pattern: /-----BEGIN\s+[A-Z0-9 -]*PRIVATE\s+KEY-----[\s\S]*?-----END\s+[A-Z0-9 -]*PRIVATE\s+KEY-----/gi },
  { name: "pem_header", pattern: /-----BEGIN\s+(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP)?\s*PRIVATE\s+KEY-----/gi },
  { name: "anthropic_key", pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]+/g },
  { name: "stripe_key", pattern: /(?<![A-Za-z0-9_])(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+/g },
  { name: "openai_prefixed_key", pattern: /(?<![A-Za-z0-9_-])sk-(?:proj|live|test|or|svcacct|admin)-[A-Za-z0-9_-]+/g },
  { name: "generic_sk_key", pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}\b/g },
  { name: "aws_key", pattern: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g },
  { name: "github_token", pattern: /(?<![A-Za-z0-9_])(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]+/g },
  { name: "slack_token", pattern: /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]+/g },
  { name: "nostr_key", pattern: /(?<![A-Za-z0-9])nsec1[0-9a-z]{8,}/g },
  { name: "google_key", pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/g },
  { name: "bearer_auth", pattern: /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi },
  { name: "bearer_token", pattern: /\bBearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9._~+/=-])[A-Za-z0-9._~+/=-]{8,}/gi },
  { name: "jwt_token", pattern: JWT_PATTERN },
  { name: "phone_us", pattern: /(?<!\w)(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?!\w)/g }
]

export interface SanitizedTextResult {
  readonly text: string
  readonly redactedCount: number
}

/**
 * Scrubs emails, tokens, PEM keys, API keys, JWTs, and phone numbers deterministically,
 * then cross-checks against `@openagentsinc/shared`'s `scanMemoryWriteForSecrets`.
 */
export const sanitizeTextForBench = (raw: string): SanitizedTextResult => {
  let text = raw
  let redactedCount = 0

  const replaceWithCount = (pattern: RegExp, replacement: string): void => {
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
    const re = new RegExp(pattern.source, flags)
    text = text.replace(re, () => {
      redactedCount += 1
      return replacement
    })
  }

  for (const rule of EXTRA_TOKEN_PATTERNS) {
    replaceWithCount(rule.pattern, "[REDACTED_SECRET]")
  }
  replaceWithCount(EMAIL_PATTERN, "[REDACTED_EMAIL]")

  // Fail-closed second check via canonical shared memory-ledger secret scanner
  const ledgerCheck = scanMemoryWriteForSecrets({ text })
  if (!ledgerCheck.ok) {
    redactedCount += 1
    text = "[REDACTED_SECRET]"
  }

  return { text, redactedCount }
}

export const auditStringsForLeaks = (
  strings: ReadonlyArray<string>,
  redactedCount = 0
): SanitizationAudit => {
  let leakedSecrets = 0
  let leakedEmails = 0
  let leakedTokens = 0

  for (const s of strings) {
    if (!scanMemoryWriteForSecrets({ text: s }).ok || scanMemorySecret(s).hasSecret) {
      leakedSecrets += 1
    }
    const emailRe = new RegExp(EMAIL_PATTERN.source, "g")
    if (emailRe.test(s)) {
      leakedEmails += 1
    }
    const jwtRe = new RegExp(JWT_PATTERN.source, "g")
    if (jwtRe.test(s)) {
      leakedTokens += 1
    }
  }

  const passed = leakedSecrets === 0 && leakedEmails === 0 && leakedTokens === 0
  return {
    total_records_scanned: strings.length,
    redacted_count: redactedCount,
    leaked_secrets: leakedSecrets,
    leaked_emails: leakedEmails,
    leaked_tokens: leakedTokens,
    passed
  }
}

export const sanitizeWorkspaceExport = (
  workspace: WorkspaceExport
): {
  readonly sanitized: WorkspaceExport
  readonly audit: SanitizationAudit
} => {
  let totalRedacted = 0
  const scrub = (s: string): string => {
    const res = sanitizeTextForBench(s)
    totalRedacted += res.redactedCount
    return res.text
  }

  const sanitized: WorkspaceExport = {
    workspace_id: workspace.workspace_id,
    workspace_name: scrub(workspace.workspace_name),
    members: workspace.members.map((m) => ({
      ...m,
      display_name: scrub(m.display_name),
      role: scrub(m.role),
      owned_domains: m.owned_domains.map(scrub),
      review_authority_domains: m.review_authority_domains.map(scrub),
      collaboration_traits: m.collaboration_traits.map(scrub),
      communication_style_notes: m.communication_style_notes.map(scrub)
    })),
    channels: workspace.channels.map((c) => ({
      ...c,
      name: scrub(c.name),
      topic: scrub(c.topic),
      domain: scrub(c.domain)
    })),
    messages: workspace.messages.map((msg) => ({
      ...msg,
      text: scrub(msg.text)
    })),
    memory_facts: workspace.memory_facts.map((fact) => ({
      ...fact,
      key: scrub(fact.key),
      text: scrub(fact.text),
      source_ref: scrub(fact.source_ref),
      ...(fact.predicate !== undefined
        ? {
            predicate: {
              ...fact.predicate,
              inferred_why: scrub(fact.predicate.inferred_why)
            }
          }
        : {})
    })),
    ...(workspace.candidate_models !== undefined
      ? { candidate_models: workspace.candidate_models }
      : {})
  }

  const allStrings: Array<string> = [
    sanitized.workspace_name,
    ...sanitized.messages.map((m) => m.text),
    ...sanitized.memory_facts.flatMap((f) => [
      f.key,
      f.text,
      f.source_ref,
      ...(f.predicate ? [f.predicate.inferred_why] : [])
    ]),
    ...sanitized.members.flatMap((m) => [
      m.display_name,
      m.role,
      ...m.communication_style_notes,
      ...m.collaboration_traits
    ])
  ]

  const audit = auditStringsForLeaks(allStrings, totalRedacted)
  return { sanitized, audit }
}
