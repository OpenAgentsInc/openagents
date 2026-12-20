/**
 * Layer 2 — System One Digested PolicyManifest & ComponentTraceSpan (SO-03).
 *
 * Every System One control-plane component (Turn-1 host probes & briefing, lean tool/MCP
 * selector, tool safety gate, task/security router, escalation advisor, query-aware
 * compaction, observation-backed verification judge, concurrent monitor, RSI classifier)
 * is pinned in an immutable, SHA-256-digested `PolicyManifest`.
 *
 * Every component invocation emits a `ComponentTraceSpan` stamped with `implDigest` and
 * `manifestDigest` into `DecisionAuditStore`, `/decision trace`, `ATIF-v2.0` exports
 * (`extra.policy_manifest_digest`, `extra.component_spans`), and `headless.ts --json`,
 * enabling zero-executor-cost offline trace replay (SO-07).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  DecisionAttentionLayout,
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID
} from "@openagentsinc/agent/providers/systemOneDecision.ts"

export const POLICY_MANIFEST_SCHEMA_VERSION = "policy-manifest/v1" as const

export const PolicyComponentKind = Schema.Literals([
  "host_probes",
  "turn_briefing",
  "tool_select",
  "capability_shortlist",
  "tool_safety",
  "task_route",
  "escalation",
  "skill_select",
  "compaction",
  "goal_audit",
  "verify_judge",
  "monitor_signal",
  "rsi_classify"
])
export type PolicyComponentKind = typeof PolicyComponentKind.Type

export const PolicyComponentPin = Schema.Struct({
  id: Schema.String,
  kind: PolicyComponentKind,
  version: Schema.String,
  enabled: Schema.Boolean,
  model: Schema.String,
  layout: DecisionAttentionLayout,
  threshold: Schema.Number,
  maxTokens: Schema.Number,
  implDigest: Schema.String
})
export type PolicyComponentPin = typeof PolicyComponentPin.Type

export const PolicyManifest = Schema.Struct({
  schemaVersion: Schema.Literal(POLICY_MANIFEST_SCHEMA_VERSION),
  name: Schema.String,
  manifestDigest: Schema.String,
  components: Schema.Array(PolicyComponentPin)
})
export type PolicyManifest = typeof PolicyManifest.Type

export const ComponentTraceSpan = Schema.Struct({
  spanId: Schema.String,
  componentId: Schema.String,
  kind: PolicyComponentKind,
  implDigest: Schema.String,
  manifestDigest: Schema.String,
  turnNumber: Schema.Number,
  startedAt: Schema.String,
  latencyMs: Schema.Number,
  model: Schema.String,
  layout: DecisionAttentionLayout,
  fallback: Schema.Boolean,
  verdict: Schema.String,
  probabilities: Schema.Record(Schema.String, Schema.Number),
  inputSummary: Schema.optionalKey(Schema.String),
  outputSummary: Schema.optionalKey(Schema.String),
  inputTokens: Schema.optionalKey(Schema.Number),
  outputTokens: Schema.optionalKey(Schema.Number),
  usdCostMicros: Schema.optionalKey(Schema.Number)
})
export type ComponentTraceSpan = typeof ComponentTraceSpan.Type

export interface PolicyComponentSeed {
  readonly id: string
  readonly kind: PolicyComponentKind
  readonly version: string
  readonly enabled: boolean
  readonly model: string
  readonly layout: DecisionAttentionLayout
  readonly threshold: number
  readonly maxTokens: number
  readonly spec: string
}

function canonicalSha256(value: unknown): string {
  const json = JSON.stringify(value)
  return crypto.createHash("sha256").update(json).digest("hex")
}

export function computeComponentDigest(seed: PolicyComponentSeed): string {
  return canonicalSha256({
    id: seed.id,
    kind: seed.kind,
    version: seed.version,
    enabled: seed.enabled,
    model: seed.model,
    layout: seed.layout,
    threshold: seed.threshold,
    maxTokens: seed.maxTokens,
    spec: seed.spec
  })
}

export function computeManifestDigest(
  name: string,
  components: ReadonlyArray<PolicyComponentPin>
): string {
  const sorted = [...components].sort((a, b) => a.id.localeCompare(b.id))
  return canonicalSha256({
    schemaVersion: POLICY_MANIFEST_SCHEMA_VERSION,
    name,
    components: sorted.map((c) => ({
      id: c.id,
      kind: c.kind,
      version: c.version,
      enabled: c.enabled,
      model: c.model,
      layout: c.layout,
      threshold: c.threshold,
      maxTokens: c.maxTokens,
      implDigest: c.implDigest
    }))
  })
}

const DEFAULT_COMPONENT_SEEDS: ReadonlyArray<PolicyComponentSeed> = [
  {
    id: "so.host_probes.v1",
    kind: "host_probes",
    version: "1.0.0",
    enabled: true,
    model: "deterministic-host",
    layout: "state_sees_no_questions",
    threshold: 0.45,
    maxTokens: 1200,
    spec: "git status/log/diff + rg identifier seed + git ls-files top-12 lexical rank"
  },
  {
    id: "so.turn_briefing.v1",
    kind: "turn_briefing",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.55,
    maxTokens: 1200,
    spec: "packed noul read over host probes + candidate files + skills; verbatim post-boundary briefing"
  },
  {
    id: "so.tool_select.v1",
    kind: "tool_select",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.55,
    maxTokens: 800,
    spec: "lean 6-tool default surface + dynamic MCP/extra tool & subdirectory gotchas.md selection"
  },
  {
    id: "so.capability_shortlist",
    kind: "capability_shortlist",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.32,
    maxTokens: 300,
    spec: "Jev/Olmicro <200ms p95 pre-turn capability shortlist (<= 300 tokens, NIP-EVAL lift + startupEstimatedTokens)"
  },
  {
    id: "so.tool_safety.v1",
    kind: "tool_safety",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.55,
    maxTokens: 512,
    spec: "choice(allow|prompt_user|block) + noul(destructive, prompt_injection)"
  },
  {
    id: "so.task_route.v1",
    kind: "task_route",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.65,
    maxTokens: 512,
    spec: "per-task complexity/domain/sensitivity profiling + hard secrets_or_pii local-only wall"
  },
  {
    id: "so.escalation.v1",
    kind: "escalation",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.65,
    maxTokens: 512,
    spec: "consecutive error escalation advisor (stay | escalate_effort_inplace | compact_and_handoff)"
  },
  {
    id: "so.skill_select.v1",
    kind: "skill_select",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.55,
    maxTokens: 512,
    spec: "packed noul skill relevance filter over discovered SKILL.md entries"
  },
  {
    id: "so.compaction.v1",
    kind: "compaction",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 1.5,
    maxTokens: 4000,
    spec: "query-aware 4-level meta-attention chunk scoring (0=omit .. 3=keep_verbatim)"
  },
  {
    id: "so.goal_audit.v1",
    kind: "goal_audit",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_own_question",
    threshold: 0.7,
    maxTokens: 512,
    spec: "goal completion verification audit (verified noul + next_step choice)"
  },
  {
    id: "so.verify_judge.v1",
    kind: "verify_judge",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.7,
    maxTokens: 1024,
    spec: "observation-backed narrow per-requirement coverage judge + single bounded repair pass"
  },
  {
    id: "so.monitor_signal.v1",
    kind: "monitor_signal",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_no_questions",
    threshold: 0.75,
    maxTokens: 512,
    spec: "concurrent stream monitor for loop detection, drift, and secret egress"
  },
  {
    id: "so.rsi_classify.v1",
    kind: "rsi_classify",
    version: "1.0.0",
    enabled: true,
    model: NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID,
    layout: "state_sees_own_question",
    threshold: 0.6,
    maxTokens: 512,
    spec: "RSI F1..F8 failure-mode classifier over shift trajectories"
  }
]

export interface PolicyManifestOverride {
  readonly name?: string | undefined
  readonly components?: ReadonlyArray<Partial<PolicyComponentPin> & { readonly kind: PolicyComponentKind }> | undefined
}

export function buildDefaultPolicyManifest(override?: PolicyManifestOverride): PolicyManifest {
  const name = override?.name ?? "psionic-systemone-default"
  const overrideByKind = new Map(
    (override?.components ?? []).map((entry) => [entry.kind, entry])
  )
  const components: Array<PolicyComponentPin> = DEFAULT_COMPONENT_SEEDS.map((seed) => {
    const patch = overrideByKind.get(seed.kind)
    const merged: PolicyComponentSeed = {
      id: patch?.id ?? seed.id,
      kind: seed.kind,
      version: patch?.version ?? seed.version,
      enabled: patch?.enabled ?? seed.enabled,
      model: patch?.model ?? seed.model,
      layout: patch?.layout ?? seed.layout,
      threshold: patch?.threshold ?? seed.threshold,
      maxTokens: patch?.maxTokens ?? seed.maxTokens,
      spec: seed.spec
    }
    return {
      id: merged.id,
      kind: merged.kind,
      version: merged.version,
      enabled: merged.enabled,
      model: merged.model,
      layout: merged.layout,
      threshold: merged.threshold,
      maxTokens: merged.maxTokens,
      implDigest: patch?.implDigest ?? computeComponentDigest(merged)
    }
  })

  return {
    schemaVersion: POLICY_MANIFEST_SCHEMA_VERSION,
    name,
    manifestDigest: computeManifestDigest(name, components),
    components
  }
}

export function getComponentPin(
  manifest: PolicyManifest,
  kind: PolicyComponentKind
): PolicyComponentPin | undefined {
  return manifest.components.find((c) => c.kind === kind)
}

export function loadPolicyManifestFile(filePath: string): {
  readonly ok: true
  readonly manifest: PolicyManifest
} | {
  readonly ok: false
  readonly error: string
} {
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch (err) {
    return { ok: false, error: `Failed to read policy file '${filePath}': ${String(err)}` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { ok: false, error: `Invalid JSON in policy file '${filePath}': ${String(err)}` }
  }

  const decodedFull = Schema.decodeUnknownOption(PolicyManifest)(parsed)
  if (Option.isSome(decodedFull)) {
    const m = decodedFull.value
    const recomputed = computeManifestDigest(m.name, m.components)
    return {
      ok: true,
      manifest: {
        ...m,
        manifestDigest: recomputed
      }
    }
  }

  const PartialPinSchema = Schema.Struct({
    kind: PolicyComponentKind,
    id: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(Schema.String),
    enabled: Schema.optionalKey(Schema.Boolean),
    model: Schema.optionalKey(Schema.String),
    layout: Schema.optionalKey(DecisionAttentionLayout),
    threshold: Schema.optionalKey(Schema.Number),
    maxTokens: Schema.optionalKey(Schema.Number),
    implDigest: Schema.optionalKey(Schema.String)
  })
  const OverrideSchema = Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    components: Schema.optionalKey(Schema.Array(PartialPinSchema))
  })
  const decodedOverride = Schema.decodeUnknownOption(OverrideSchema)(parsed)
  if (Option.isSome(decodedOverride)) {
    return {
      ok: true,
      manifest: buildDefaultPolicyManifest(decodedOverride.value)
    }
  }

  return {
    ok: false,
    error: `Policy file '${filePath}' does not match PolicyManifest or PolicyManifestOverride schema.`
  }
}

export function nextTraceSpanId(): string {
  return `span_${crypto.randomBytes(4).toString("hex")}`
}

export function formatPolicyTraceTable(
  manifest: PolicyManifest,
  spans: ReadonlyArray<ComponentTraceSpan>
): string {
  const shortManifest = manifest.manifestDigest.slice(0, 12)
  const lines = [
    `System One Policy Trace (${manifest.name} · digest ${shortManifest})`,
    `Pinned components: ${manifest.components.filter((c) => c.enabled).length}/${manifest.components.length} enabled`
  ]
  if (spans.length === 0) {
    lines.push("No component trace spans recorded in this session yet.")
    return lines.join("\n")
  }
  lines.push("")
  for (const s of spans.slice(-20)) {
    const impl = s.implDigest.slice(0, 8)
    const tag = s.fallback ? "fallback" : `${Math.round(s.latencyMs)}ms`
    lines.push(
      `  T${s.turnNumber} · ${s.kind.padEnd(14)} · ${s.componentId} [${impl}] -> ${s.verdict} (${tag})`
    )
  }
  return lines.join("\n")
}

export function formatPolicyManifestSummary(manifest: PolicyManifest): string {
  const lines = [
    `PolicyManifest: ${manifest.name}`,
    `Schema: ${manifest.schemaVersion}`,
    `Digest: ${manifest.manifestDigest}`,
    "",
    "Components:"
  ]
  for (const c of manifest.components) {
    lines.push(
      `  - ${c.id} (${c.kind}) · ${c.enabled ? "on" : "off"} · thr=${c.threshold} · ${c.layout} · ${c.implDigest.slice(0, 10)}`
    )
  }
  return lines.join("\n")
}
