// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path schemas & wire types, #14447 Wave F0)
/**
 * Agent Q Fast-Path & Reflex Response Shared Schemas (`packages/shared/src/agent-q-fastpath.ts`).
 *
 * Canonical TypeScript `Effect.Schema` mirror of `protocols/proto/coder/agent-q-fastpath-v1.json`
 * and `runtime/agent/q_fastpath.coax` (`docs/agent-q/FAST_PATH_RESPONSE_SPEC.md`).
 *
 * Zero `eval` / zero `!!js` YAML traps: all declarative rules decode strictly through these schemas.
 */
import { Schema } from "effect"

export const Q_FASTPATH_SCHEMA_ID = "openagents.agent-q.fastpath.v1" as const
export const Q_FASTPATH_R0_MAX_CHARS = 120
export const Q_FASTPATH_R1_MAX_CHARS = 160
export const Q_FASTPATH_R2_MIN_CONFIDENCE_BPS = 9200
export const Q_FASTPATH_LOOKUP_MAX_TIMEOUT_MS = 150
export const Q_FASTPATH_DEMOTE_MIN_HITS = 10
export const Q_FASTPATH_DEMOTE_MAX_PCT = 5

export const QFastPathTier = Schema.Literals([
  "reflex_canned",
  "lookup_template",
  "micro_classified"
])
export type QFastPathTier = typeof QFastPathTier.Type

export const QFastPathRuleMode = Schema.Literals(["disabled", "shadow", "active"])
export type QFastPathRuleMode = typeof QFastPathRuleMode.Type

export const QFastPathRuleSource = Schema.Literals([
  "builtin",
  "plugin",
  "user_pack",
  "programmatic",
  "mined"
])
export type QFastPathRuleSource = typeof QFastPathRuleSource.Type

export const QFastPathTurnScope = Schema.Literals([
  "any_turn",
  "first_turn_only",
  "idle_session_only"
])
export type QFastPathTurnScope = typeof QFastPathTurnScope.Type

export const QFastPathLookupId = Schema.Literals([
  "none",
  "runtime_state",
  "split_routing_status",
  "git_readonly",
  "workspace_stat",
  "ledger_readonly",
  "delegates_status",
  "credits_usd"
])
export type QFastPathLookupId = typeof QFastPathLookupId.Type

export const QFastPathVerdict = Schema.Literals([
  "fallthrough",
  "shadow_log",
  "intercept",
  "deny_unsafe"
])
export type QFastPathVerdict = typeof QFastPathVerdict.Type

export const QFastPathMatcherSlot = Schema.Struct({
  anyOf: Schema.Array(Schema.String),
  optional: Schema.optional(Schema.Boolean)
})
export type QFastPathMatcherSlot = typeof QFastPathMatcherSlot.Type

export const QFastPathMatcher = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("exact_phrases"),
    phrases: Schema.Array(Schema.String),
    allowTypoTolerance: Schema.optional(Schema.Boolean)
  }),
  Schema.Struct({
    kind: Schema.Literal("anchored_slots"),
    slots: Schema.Array(QFastPathMatcherSlot)
  }),
  Schema.Struct({
    kind: Schema.Literal("intent_bag"),
    allOfGroups: Schema.Array(Schema.Array(Schema.String)),
    allowedExtraWords: Schema.Array(Schema.String),
    maxWords: Schema.Number
  })
])
export type QFastPathMatcher = typeof QFastPathMatcher.Type

export const QFastPathPreconditions = Schema.Struct({
  maxChars: Schema.Number,
  maxWords: Schema.Number,
  turnScope: QFastPathTurnScope,
  allowWhenActiveSubgoals: Schema.Boolean,
  allowWhenTainted: Schema.Boolean,
  whitelistedActionVerbs: Schema.optional(Schema.Array(Schema.String)),
  minConfidenceBps: Schema.optional(Schema.Number)
})
export type QFastPathPreconditions = typeof QFastPathPreconditions.Type

export const QFastPathLookupSpec = Schema.Struct({
  providerId: Schema.String,
  timeoutMs: Schema.Number,
  fallbackBehavior: Schema.Literals(["fallthrough_llm", "render_without_lookup"])
})
export type QFastPathLookupSpec = typeof QFastPathLookupSpec.Type

export const QFastPathRenderSpec = Schema.Struct({
  variants: Schema.Array(Schema.String),
  rotation: Schema.Literals(["deterministic_cycle", "first"])
})
export type QFastPathRenderSpec = typeof QFastPathRenderSpec.Type

export const QFastPathExamples = Schema.Struct({
  positive: Schema.Array(Schema.String),
  negative: Schema.Array(Schema.String)
})
export type QFastPathExamples = typeof QFastPathExamples.Type

export const QFastPathRule = Schema.Struct({
  id: Schema.String,
  version: Schema.Number,
  description: Schema.String,
  tier: QFastPathTier,
  mode: QFastPathRuleMode,
  priority: Schema.Number,
  source: QFastPathRuleSource,
  pinned: Schema.optional(Schema.Boolean),
  preconditions: QFastPathPreconditions,
  matcher: QFastPathMatcher,
  lookup: QFastPathLookupSpec,
  render: QFastPathRenderSpec,
  postReplyHint: Schema.Literals(["prewarm_snapshot_a", "none"]),
  examples: QFastPathExamples
})
export type QFastPathRule = typeof QFastPathRule.Type

export const QFastPathRulePack = Schema.Struct({
  schema: Schema.Literal(Q_FASTPATH_SCHEMA_ID),
  version: Schema.Literal(1),
  packId: Schema.String,
  packVersion: Schema.String,
  rules: Schema.Array(QFastPathRule)
})
export type QFastPathRulePack = typeof QFastPathRulePack.Type

export const QFastPathReceipt = Schema.Struct({
  ruleId: Schema.String,
  tier: QFastPathTier,
  lookupProvider: Schema.optional(Schema.String),
  elapsedMs: Schema.Number,
  prewarmTriggered: Schema.Boolean,
  confidenceBps: Schema.optional(Schema.Number),
  elideFromEpochZero: Schema.optional(Schema.Boolean)
})
export type QFastPathReceipt = typeof QFastPathReceipt.Type

export const QFastPathTestResult = Schema.Struct({
  matched: Schema.Boolean,
  verdict: QFastPathVerdict,
  tier: Schema.optional(QFastPathTier),
  ruleId: Schema.optional(Schema.String),
  lookupProvider: Schema.optional(Schema.String),
  predictedReply: Schema.optional(Schema.String),
  normalizedPrompt: Schema.String,
  normalizedTokens: Schema.Array(Schema.String),
  vetoReasons: Schema.Array(Schema.String),
  elapsedMs: Schema.Number,
  wouldPrewarmSnapshotA: Schema.Boolean
})
export type QFastPathTestResult = typeof QFastPathTestResult.Type

export const QFastPathRuleTelemetry = Schema.Struct({
  ruleId: Schema.String,
  hits: Schema.Number,
  shadowHits: Schema.Number,
  estimatedSavedMs: Schema.Number,
  explicitEscalations: Schema.Number,
  implicitCorrections: Schema.Number,
  autoDemotedAtMs: Schema.optional(Schema.Number),
  lastHitAtMs: Schema.optional(Schema.Number)
})
export type QFastPathRuleTelemetry = typeof QFastPathRuleTelemetry.Type

export const QFastPathTelemetrySnapshot = Schema.Struct({
  version: Schema.Literal(1),
  totalHits: Schema.Number,
  totalShadowHits: Schema.Number,
  totalEstimatedSavedMs: Schema.Number,
  totalExplicitEscalations: Schema.Number,
  totalImplicitCorrections: Schema.Number,
  autoDemotedRuleIds: Schema.Array(Schema.String),
  byRule: Schema.Record(Schema.String, QFastPathRuleTelemetry),
  updatedAtMs: Schema.Number
})
export type QFastPathTelemetrySnapshot = typeof QFastPathTelemetrySnapshot.Type

export const QFastPathMineCandidate = Schema.Struct({
  clusterKey: Schema.String,
  sampleCount: Schema.Number,
  meanTtftMs: Schema.Number,
  samplePrompts: Schema.Array(Schema.String),
  suggestedRule: QFastPathRule,
  antiHijackPassed: Schema.Boolean,
  antiHijackFailures: Schema.Array(Schema.String)
})
export type QFastPathMineCandidate = typeof QFastPathMineCandidate.Type

export const decodeQFastPathRuleSync = Schema.decodeUnknownSync(QFastPathRule)
export const decodeQFastPathRulePackSync = Schema.decodeUnknownSync(QFastPathRulePack)
