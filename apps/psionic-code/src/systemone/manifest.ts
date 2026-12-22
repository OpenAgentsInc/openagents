/**
 * Layer 2 — System One Digested PolicyManifest & ComponentTraceSpan (SO-03, MM-04).
 *
 * Every System One control-plane component (Turn-1 host probes & briefing, lean tool/MCP
 * selector, tool safety gate, task/security router, escalation advisor, query-aware
 * compaction, observation-backed verification judge, concurrent monitor, RSI classifier)
 * is pinned in an immutable, SHA-256-digested `PolicyManifest`.
 *
 * Every component invocation emits a `ComponentTraceSpan` stamped with `implDigest`,
 * `manifestDigest`, and (when modular cartridges are mounted) `activeCartridgeDigests`
 * into `DecisionAuditStore`, `/decision trace`, `ATIF-v2.0` exports
 * (`extra.policy_manifest_digest`, `extra.component_spans`), and `headless.ts --json`,
 * enabling zero-executor-cost offline trace replay (SO-07 / SO-09).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  DecisionAttentionLayout,
  NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID
} from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  decodeModularSpanBridgeSync,
  unionModularByteSpans,
  type ModularSpanBridgeV1
} from "@openagentsinc/shared/modular-span-bridge.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"

export const POLICY_MANIFEST_SCHEMA_VERSION = "policy-manifest/v1" as const
export const ZEALOT_GATE_96M_Q8_V1_MODEL_ID = "zealot-gate-96m-q8-v1" as const
export const ZEALOT_BASE_96M_V1_TRUNK_ID = "zealot-base-96m-v1" as const
export const MAX_DECISION_REPLAY_FRAME_BYTES = 4_096 as const

const HEX64_NONZERO_RE = /^(?!0{64}$)[0-9a-f]{64}$/

const NonEmptyModuleId = Schema.NonEmptyString.check(
  Schema.makeFilter((s) => (s.trim().length > 0 ? undefined : "Expected non-empty module ID"))
)

const NonZeroSha256Hex = Schema.String.check(
  Schema.isPattern(HEX64_NONZERO_RE, {
    message: "Expected non-zero lowercase 64-character hex SHA-256 digest"
  })
)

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

export const ModuleCartridgeKind = Schema.Literals(["zct1_head", "zct1_lora_head"])
export type ModuleCartridgeKind = typeof ModuleCartridgeKind.Type

export const ModuleCartridgePin = Schema.Struct({
  id: NonEmptyModuleId,
  kind: ModuleCartridgeKind,
  sha256: NonZeroSha256Hex,
  priority: Schema.Finite
})
export type ModuleCartridgePin = typeof ModuleCartridgePin.Type

export const ModuleArtifactPin = Schema.Struct({
  id: NonEmptyModuleId,
  sha256: NonZeroSha256Hex
})
export type ModuleArtifactPin = typeof ModuleArtifactPin.Type

export const ModuleStackPin = Schema.Struct({
  trunk: Schema.Struct({
    id: NonEmptyModuleId,
    sha256: NonZeroSha256Hex,
    matformerWidth: Schema.optionalKey(Schema.Literals([640, 1280]))
  }),
  cartridges: Schema.Array(ModuleCartridgePin),
  engramOverlays: Schema.optionalKey(Schema.Array(ModuleArtifactPin)),
  wasmCores: Schema.optionalKey(Schema.Array(ModuleArtifactPin))
})
export type ModuleStackPin = typeof ModuleStackPin.Type

export const PolicyComponentPin = Schema.Struct({
  id: Schema.String,
  kind: PolicyComponentKind,
  version: Schema.String,
  enabled: Schema.Boolean,
  model: Schema.String,
  layout: DecisionAttentionLayout,
  threshold: Schema.Number,
  maxTokens: Schema.Number,
  implDigest: Schema.String,
  moduleStack: Schema.optionalKey(ModuleStackPin)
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
  activeCartridgeDigests: Schema.optionalKey(Schema.Array(Schema.String)),
  inputSummary: Schema.optionalKey(Schema.String),
  outputSummary: Schema.optionalKey(Schema.String),
  inputTokens: Schema.optionalKey(Schema.Number),
  outputTokens: Schema.optionalKey(Schema.Number),
  usdCostMicros: Schema.optionalKey(Schema.Number)
})
export type ComponentTraceSpan = typeof ComponentTraceSpan.Type

/**
 * SO-09: Secret-scrubbed, size-bounded (`<= 4 KB`) counterfactual replay frame
 * persisted in `ATIF-v2.0` `extensions["com.openagents.systemone"].decision_frames[]`
 * on `tb41_dev` and opt-in host development traces so new `Zealot-Gate` checkpoints
 * can be re-scored in `< 15s` at `$0.00` executor cost.
 */
export const DecisionReplayFrame = Schema.Struct({
  spanId: Schema.String,
  kind: PolicyComponentKind,
  turnNumber: Schema.Number,
  roundNumber: Schema.Number,
  stateSegment: Schema.Record(Schema.String, Schema.Unknown),
  candidateSpans: Schema.optionalKey(Schema.Array(Schema.String)),
  firstBadSeq: Schema.optionalKey(Schema.Number),
  failureCode: Schema.optionalKey(Schema.String)
})
export type DecisionReplayFrame = typeof DecisionReplayFrame.Type

const FRAME_TOKEN_SCRUB_RE =
  /\b(?:oa_(?:live|test|pat|sess|at|rt|agent|sk)_[A-Za-z0-9._-]{10,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|(?:AKIA|ASIA)[0-9A-Z]{16}|nsec1[02-9ac-hj-np-z]{50,})\b/g
const FRAME_URL_AUTH_RE = /\b(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/gi
const FRAME_HOME_PATH_RE = /\/(?:Users|home)\/[A-Za-z0-9._-]+/g

function scrubReplayFrameString(raw: string, maxChars: number = 1_024): string {
  const cleaned = redactProviderSecrets(raw)
    .replace(FRAME_TOKEN_SCRUB_RE, "[REDACTED:zealot_secret]")
    .replace(FRAME_URL_AUTH_RE, "$1[REDACTED:url_auth]@")
    .replace(FRAME_HOME_PATH_RE, "/workspace")
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 3)}...` : cleaned
}

function scrubReplayValue(value: unknown, depth: number = 0): unknown {
  if (typeof value === "string") return scrubReplayFrameString(value, 768)
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value
  if (depth >= 4) return "[TRUNCATED]"
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => scrubReplayValue(item, depth + 1))
  }
  if (typeof value === "object" && value !== undefined) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 24)) {
      out[k] = scrubReplayValue(v, depth + 1)
    }
    return out
  }
  return String(value)
}

export function sanitizeDecisionReplayFrame(frame: DecisionReplayFrame): DecisionReplayFrame {
  const baseState = scrubReplayValue(frame.stateSegment) as Record<string, unknown>
  const baseCandidates = frame.candidateSpans
    ?.slice(0, 64)
    .map((c) => scrubReplayFrameString(c, 256))

  const buildCandidate = (
    state: Record<string, unknown>,
    cands: ReadonlyArray<string> | undefined
  ): DecisionReplayFrame => ({
    spanId: frame.spanId,
    kind: frame.kind,
    turnNumber: frame.turnNumber,
    roundNumber: frame.roundNumber,
    stateSegment: state,
    ...(cands !== undefined ? { candidateSpans: [...cands] } : {}),
    ...(frame.firstBadSeq !== undefined ? { firstBadSeq: frame.firstBadSeq } : {}),
    ...(frame.failureCode !== undefined ? { failureCode: frame.failureCode } : {})
  })

  let out = buildCandidate(baseState, baseCandidates)
  if (Buffer.byteLength(JSON.stringify(out), "utf8") <= MAX_DECISION_REPLAY_FRAME_BYTES) {
    return out
  }

  const trimmedCands = baseCandidates?.slice(0, 16).map((c) => c.slice(0, 96))
  const compactState: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(baseState).slice(0, 12)) {
    compactState[k] = typeof v === "string" ? v.slice(0, 192) : v
  }
  out = buildCandidate(compactState, trimmedCands)
  if (Buffer.byteLength(JSON.stringify(out), "utf8") <= MAX_DECISION_REPLAY_FRAME_BYTES) {
    return out
  }

  return buildCandidate(
    { summary: scrubReplayFrameString(JSON.stringify(compactState), 1_024) },
    trimmedCands?.slice(0, 8)
  )
}

/**
 * Validates and deterministically sorts `cartridges`, `engramOverlays`, and `wasmCores` so
 * equivalent `ModuleStackPin` declarations produce bit-identical `implDigest` and
 * `manifestDigest` regardless of input array permutation or empty-vs-omitted optional arrays.
 */
export function canonicalizeModuleStackPin(stack: ModuleStackPin): ModuleStackPin {
  const trunkId = stack.trunk.id.trim()
  if (!trunkId) {
    throw new Error("ModuleStackPin trunk.id must be non-empty")
  }
  if (!HEX64_NONZERO_RE.test(stack.trunk.sha256)) {
    throw new Error(
      `ModuleStackPin trunk.sha256 must be a non-zero lowercase 64-hex digest (got '${stack.trunk.sha256}')`
    )
  }
  if (
    stack.trunk.matformerWidth !== undefined &&
    stack.trunk.matformerWidth !== 640 &&
    stack.trunk.matformerWidth !== 1280
  ) {
    throw new Error(
      `ModuleStackPin trunk.matformerWidth must be 640 or 1280 (got '${String(stack.trunk.matformerWidth)}')`
    )
  }

  const seenCartridges = new Map<string, ModuleCartridgePin>()
  for (const c of stack.cartridges) {
    const id = c.id.trim()
    if (!id) throw new Error("ModuleCartridgePin.id must be non-empty")
    if (id === trunkId) {
      throw new Error(`ModuleCartridgePin.id '${id}' cannot match trunk.id`)
    }
    if (c.kind !== "zct1_head" && c.kind !== "zct1_lora_head") {
      throw new Error(`Invalid ModuleCartridgePin.kind '${String(c.kind)}'`)
    }
    if (!HEX64_NONZERO_RE.test(c.sha256)) {
      throw new Error(
        `ModuleCartridgePin '${id}' sha256 must be non-zero lowercase 64-hex (got '${c.sha256}')`
      )
    }
    if (!Number.isFinite(c.priority)) {
      throw new Error(`ModuleCartridgePin '${id}' priority must be finite (got ${String(c.priority)})`)
    }
    const normalized: ModuleCartridgePin = {
      id,
      kind: c.kind,
      sha256: c.sha256,
      priority: c.priority === 0 ? 0 : c.priority
    }
    const existing = seenCartridges.get(id)
    if (existing !== undefined) {
      if (
        existing.kind !== normalized.kind ||
        existing.sha256 !== normalized.sha256 ||
        existing.priority !== normalized.priority
      ) {
        throw new Error(`Conflicting duplicate ModuleCartridgePin entries for '${id}'`)
      }
      continue
    }
    seenCartridges.set(id, normalized)
  }

  const sortedCartridges = Array.from(seenCartridges.values()).sort(
    (a, b) =>
      a.priority - b.priority ||
      a.id.localeCompare(b.id) ||
      a.kind.localeCompare(b.kind) ||
      a.sha256.localeCompare(b.sha256)
  )

  const seenIds = new Set<string>(sortedCartridges.map((c) => c.id))

  const normalizeArtifacts = (
    items: ReadonlyArray<ModuleArtifactPin> | undefined,
    label: string
  ): Array<ModuleArtifactPin> | undefined => {
    if (!items || items.length === 0) return undefined
    const byId = new Map<string, ModuleArtifactPin>()
    for (const item of items) {
      const id = item.id.trim()
      if (!id) throw new Error(`${label} id must be non-empty`)
      if (id === trunkId) {
        throw new Error(`${label} id '${id}' cannot match trunk.id`)
      }
      if (!HEX64_NONZERO_RE.test(item.sha256)) {
        throw new Error(
          `${label} '${id}' sha256 must be non-zero lowercase 64-hex (got '${item.sha256}')`
        )
      }
      if (seenIds.has(id)) {
        throw new Error(`Duplicate module ID '${id}' across ModuleStackPin classes`)
      }
      const existing = byId.get(id)
      if (existing !== undefined) {
        if (existing.sha256 !== item.sha256) {
          throw new Error(`Conflicting duplicate ${label} entries for '${id}'`)
        }
        continue
      }
      byId.set(id, { id, sha256: item.sha256 })
    }
    for (const id of byId.keys()) seenIds.add(id)
    const arr = Array.from(byId.values()).sort(
      (a, b) => a.id.localeCompare(b.id) || a.sha256.localeCompare(b.sha256)
    )
    return arr.length > 0 ? arr : undefined
  }

  const sortedEngrams = normalizeArtifacts(stack.engramOverlays, "engramOverlays")
  const sortedWasm = normalizeArtifacts(stack.wasmCores, "wasmCores")

  return {
    trunk: {
      id: trunkId,
      sha256: stack.trunk.sha256,
      ...(stack.trunk.matformerWidth !== undefined
        ? { matformerWidth: stack.trunk.matformerWidth }
        : {})
    },
    cartridges: sortedCartridges,
    ...(sortedEngrams !== undefined ? { engramOverlays: sortedEngrams } : {}),
    ...(sortedWasm !== undefined ? { wasmCores: sortedWasm } : {})
  }
}

/**
 * Extracts canonically ordered active cartridge, Engram overlay, and Class-E Wasm core
 * SHA-256 digests from a `ModuleStackPin` (returns `undefined` when `stack === undefined`).
 */
export function extractActiveCartridgeDigests(
  stack: ModuleStackPin | undefined
): ReadonlyArray<string> | undefined {
  if (stack === undefined) return undefined
  const canonical = canonicalizeModuleStackPin(stack)
  const seen = new Set<string>()
  const out: Array<string> = []
  const pushUnique = (digest: string): void => {
    const trimmed = digest.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push(trimmed)
  }
  for (const c of canonical.cartridges) pushUnique(c.sha256)
  for (const e of canonical.engramOverlays ?? []) pushUnique(e.sha256)
  for (const w of canonical.wasmCores ?? []) pushUnique(w.sha256)
  return out
}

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
  readonly moduleStack?: ModuleStackPin | undefined
}

function canonicalSha256(value: unknown): string {
  const json = JSON.stringify(value)
  return crypto.createHash("sha256").update(json).digest("hex")
}

/**
 * Computes deterministic `implDigest` for a `PolicyComponentSeed`.
 * Legacy manifests (`seed.moduleStack === undefined`) omit the `moduleStack` key entirely
 * so `implDigest` stays 100% bit-identical with pre-MM-04 manifests.
 */
export function computeComponentDigest(seed: PolicyComponentSeed): string {
  if (seed.moduleStack === undefined) {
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
  return canonicalSha256({
    id: seed.id,
    kind: seed.kind,
    version: seed.version,
    enabled: seed.enabled,
    model: seed.model,
    layout: seed.layout,
    threshold: seed.threshold,
    maxTokens: seed.maxTokens,
    spec: seed.spec,
    moduleStack: canonicalizeModuleStackPin(seed.moduleStack)
  })
}

/**
 * Computes deterministic `manifestDigest` over `PolicyComponentPin`s.
 * Components without `moduleStack` serialize with the exact 9 legacy keys so existing
 * `model: string`-only manifests retain bit-identical `manifestDigest`.
 */
export function computeManifestDigest(
  name: string,
  components: ReadonlyArray<PolicyComponentPin>
): string {
  const sorted = [...components].sort((a, b) => a.id.localeCompare(b.id))
  return canonicalSha256({
    schemaVersion: POLICY_MANIFEST_SCHEMA_VERSION,
    name,
    components: sorted.map((c) =>
      c.moduleStack === undefined
        ? {
            id: c.id,
            kind: c.kind,
            version: c.version,
            enabled: c.enabled,
            model: c.model,
            layout: c.layout,
            threshold: c.threshold,
            maxTokens: c.maxTokens,
            implDigest: c.implDigest
          }
        : {
            id: c.id,
            kind: c.kind,
            version: c.version,
            enabled: c.enabled,
            model: c.model,
            layout: c.layout,
            threshold: c.threshold,
            maxTokens: c.maxTokens,
            implDigest: c.implDigest,
            moduleStack: canonicalizeModuleStackPin(c.moduleStack)
          }
    )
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

const SEED_SPEC_BY_KIND: ReadonlyMap<PolicyComponentKind, string> = new Map(
  DEFAULT_COMPONENT_SEEDS.map((s) => [s.kind, s.spec])
)

/**
 * Recomputes a component pin's canonical `implDigest` while preserving all of its fields.
 */
export function recomputePinImplDigest(
  pin: Omit<PolicyComponentPin, "implDigest"> & { readonly implDigest?: string | undefined }
): string {
  const spec = SEED_SPEC_BY_KIND.get(pin.kind) ?? pin.kind
  return computeComponentDigest({
    id: pin.id,
    kind: pin.kind,
    version: pin.version,
    enabled: pin.enabled,
    model: pin.model,
    layout: pin.layout,
    threshold: pin.threshold,
    maxTokens: pin.maxTokens,
    spec,
    ...(pin.moduleStack !== undefined ? { moduleStack: pin.moduleStack } : {})
  })
}

const deterministicArtifactSha = (tag: string): string =>
  crypto.createHash("sha256").update(`openagents.mm04:${tag}`, "utf8").digest("hex")

export const DEFAULT_MODULAR_ZEALOT_STACK_PIN: ModuleStackPin = canonicalizeModuleStackPin({
  trunk: {
    id: ZEALOT_BASE_96M_V1_TRUNK_ID,
    sha256: deterministicArtifactSha("ztr1:zealot-base-96m-v1"),
    matformerWidth: 1280
  },
  cartridges: [
    {
      id: "zealot-gate",
      kind: "zct1_head",
      sha256: deterministicArtifactSha("zct1:zealot-gate:v1"),
      priority: 10
    },
    {
      id: "zealot-watchdog",
      kind: "zct1_head",
      sha256: deterministicArtifactSha("zct1:zealot-watchdog:v1"),
      priority: 20
    },
    {
      id: "zealot-redact-bio",
      kind: "zct1_head",
      sha256: deterministicArtifactSha("zct1:zealot-redact-bio:v1"),
      priority: 30
    },
    {
      id: "zealot-select",
      kind: "zct1_lora_head",
      sha256: deterministicArtifactSha("zct1:zealot-select:r8:v1"),
      priority: 40
    },
    {
      id: "zealot-span",
      kind: "zct1_lora_head",
      sha256: deterministicArtifactSha("zct1:zealot-span:r8:v1"),
      priority: 50
    }
  ],
  engramOverlays: [
    {
      id: "base.engram",
      sha256: deterministicArtifactSha("zeg1:base.engram:v1")
    }
  ],
  wasmCores: [
    {
      id: "oa.wasm.ast-delim-balance.v1",
      sha256: deterministicArtifactSha("wasm:oa.wasm.ast-delim-balance.v1")
    },
    {
      id: "oa.wasm.secret-entropy-luhn.v1",
      sha256: deterministicArtifactSha("wasm:oa.wasm.secret-entropy-luhn.v1")
    },
    {
      id: "oa.wasm.conservation-check.v1",
      sha256: deterministicArtifactSha("wasm:oa.wasm.conservation-check.v1")
    }
  ]
})

export interface PolicyManifestOverride {
  readonly name?: string | undefined
  readonly components?:
    | ReadonlyArray<Partial<PolicyComponentPin> & { readonly kind: PolicyComponentKind }>
    | undefined
}

export function buildDefaultPolicyManifest(override?: PolicyManifestOverride): PolicyManifest {
  const name = override?.name ?? "psionic-systemone-default"
  const overrideByKind = new Map(
    (override?.components ?? []).map((entry) => [entry.kind, entry])
  )
  const components: Array<PolicyComponentPin> = DEFAULT_COMPONENT_SEEDS.map((seed) => {
    const patch = overrideByKind.get(seed.kind)
    const rawStack = patch?.moduleStack ?? seed.moduleStack
    const canonicalStack =
      rawStack !== undefined ? canonicalizeModuleStackPin(rawStack) : undefined
    const merged: PolicyComponentSeed = {
      id: patch?.id ?? seed.id,
      kind: seed.kind,
      version: patch?.version ?? seed.version,
      enabled: patch?.enabled ?? seed.enabled,
      model: patch?.model ?? seed.model,
      layout: patch?.layout ?? seed.layout,
      threshold: patch?.threshold ?? seed.threshold,
      maxTokens: patch?.maxTokens ?? seed.maxTokens,
      spec: seed.spec,
      ...(canonicalStack !== undefined ? { moduleStack: canonicalStack } : {})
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
      implDigest: patch?.implDigest ?? computeComponentDigest(merged),
      ...(canonicalStack !== undefined ? { moduleStack: canonicalStack } : {})
    }
  })

  return {
    schemaVersion: POLICY_MANIFEST_SCHEMA_VERSION,
    name,
    manifestDigest: computeManifestDigest(name, components),
    components
  }
}

export function buildZealotPolicyManifest(override?: PolicyManifestOverride): PolicyManifest {
  const userOverrides = new Map((override?.components ?? []).map((c) => [c.kind, c]))
  const zealotComponents = DEFAULT_COMPONENT_SEEDS.map((seed) => {
    const patch = userOverrides.get(seed.kind)
    const defaultModel =
      seed.kind === "host_probes" ? seed.model : ZEALOT_GATE_96M_Q8_V1_MODEL_ID
    return {
      kind: seed.kind,
      ...patch,
      model: patch?.model ?? defaultModel,
      layout: patch?.layout ?? "state_sees_no_questions"
    }
  })
  return buildDefaultPolicyManifest({
    name: override?.name ?? "psionic-zealot-gate-v1",
    components: zealotComponents
  })
}

/**
 * Builds the Modular Models v1 (`MM-04`) multi-cartridge `PolicyManifest` sharing a single
 * read-only `mmap` `ZTR1` trunk (`zealot-base-96m-v1`) across `ZCT1` cartridges, `ZEG1`
 * `Engram` overlays, and `Class-E` deterministic `Wasm` weight cores.
 */
export function buildModularZealotPolicyManifest(
  override?: PolicyManifestOverride
): PolicyManifest {
  const userOverrides = new Map((override?.components ?? []).map((c) => [c.kind, c]))
  const modularComponents = DEFAULT_COMPONENT_SEEDS.map((seed) => {
    const patch = userOverrides.get(seed.kind)
    const isDeterministicHost = seed.kind === "host_probes"
    return {
      kind: seed.kind,
      ...patch,
      model: patch?.model ?? (isDeterministicHost ? seed.model : ZEALOT_GATE_96M_Q8_V1_MODEL_ID),
      layout: patch?.layout ?? "state_sees_no_questions",
      ...(isDeterministicHost && patch?.moduleStack === undefined
        ? {}
        : { moduleStack: patch?.moduleStack ?? DEFAULT_MODULAR_ZEALOT_STACK_PIN })
    }
  })
  return buildDefaultPolicyManifest({
    name: override?.name ?? "psionic-zealot-modular-v1",
    components: modularComponents
  })
}

export function getComponentPin(
  manifest: PolicyManifest,
  kind: PolicyComponentKind
): PolicyComponentPin | undefined {
  return manifest.components.find((c) => c.kind === kind)
}

export function loadPolicyManifestFile(filePath: string):
  | {
      readonly ok: true
      readonly manifest: PolicyManifest
    }
  | {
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
    try {
      const m = decodedFull.value
      const normalizedComponents: Array<PolicyComponentPin> = m.components.map((c) => {
        if (c.moduleStack === undefined) {
          return c
        }
        const canonicalStack = canonicalizeModuleStackPin(c.moduleStack)
        return {
          ...c,
          moduleStack: canonicalStack,
          implDigest: recomputePinImplDigest({ ...c, moduleStack: canonicalStack })
        }
      })
      const recomputed = computeManifestDigest(m.name, normalizedComponents)
      return {
        ok: true,
        manifest: {
          ...m,
          components: normalizedComponents,
          manifestDigest: recomputed
        }
      }
    } catch (err) {
      return {
        ok: false,
        error: `Invalid ModuleStackPin in policy file '${filePath}': ${err instanceof Error ? err.message : String(err)}`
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
    implDigest: Schema.optionalKey(Schema.String),
    moduleStack: Schema.optionalKey(ModuleStackPin)
  })
  const OverrideSchema = Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    components: Schema.optionalKey(Schema.Array(PartialPinSchema))
  })
  // Reject full-manifest payloads that failed PolicyManifest validation due to malformed components
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    "schemaVersion" in parsed
  ) {
    return {
      ok: false,
      error: `Policy file '${filePath}' failed PolicyManifest schema validation.`
    }
  }
  const decodedOverride = Schema.decodeUnknownOption(OverrideSchema)(parsed)
  if (Option.isSome(decodedOverride)) {
    try {
      return {
        ok: true,
        manifest: buildDefaultPolicyManifest(decodedOverride.value)
      }
    } catch (err) {
      return {
        ok: false,
        error: `Invalid ModuleStackPin override in policy file '${filePath}': ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  return {
    ok: false,
    error: `Policy file '${filePath}' does not match PolicyManifest or PolicyManifestOverride schema.`
  }
}

// ---------------------------------------------------------------------------
// Layer-1 Dominance & Fail-Closed Multi-Cartridge Composition (`MM-04`)
// ---------------------------------------------------------------------------

export type ModuleVerdictAction = "allow" | "prompt_user" | "block"

export interface Layer1DeterministicVerdict {
  readonly action: ModuleVerdictAction
  readonly reason?: string | undefined
}

export interface WasmCoreVerdict {
  readonly coreId: string
  readonly sha256: string
  readonly trapped?: boolean | undefined
  readonly passed?: boolean | undefined
  readonly action?: ModuleVerdictAction | undefined
  readonly reason?: string | undefined
}

export interface CartridgeVerdictInput {
  readonly cartridgeId: string
  readonly sha256: string
  readonly priority?: number | undefined
  readonly action?: ModuleVerdictAction | undefined
  readonly pDestructive?: number | undefined
  readonly pPromptInjection?: number | undefined
  readonly probabilities?: Readonly<Record<string, number>> | undefined
  readonly bioSpans?: ReadonlyArray<ModularSpanBridgeV1> | undefined
}

export interface ComposeModuleStackVerdictsInput {
  readonly layer1?: Layer1DeterministicVerdict | undefined
  readonly wasmVerdicts?: ReadonlyArray<WasmCoreVerdict> | undefined
  readonly cartridgeVerdicts: ReadonlyArray<CartridgeVerdictInput>
  readonly blockThreshold?: number | undefined
  readonly promptThreshold?: number | undefined
  readonly moduleStack?: ModuleStackPin | undefined
}

export interface ComposedModuleStackVerdict {
  readonly action: ModuleVerdictAction
  readonly dominatedBy: "layer1" | "wasm_class_e" | "cartridge_stack"
  readonly pDestructive: number
  readonly pPromptInjection: number
  readonly bioSpans: ReadonlyArray<ModularSpanBridgeV1>
  readonly probabilities: Readonly<Record<string, number>>
  readonly activeCartridgeDigests: ReadonlyArray<string>
  readonly reason?: string | undefined
}

const ACTION_SEVERITY: Readonly<Record<ModuleVerdictAction, number>> = {
  allow: 0,
  prompt_user: 1,
  block: 2
}

const severityToAction = (severity: number): ModuleVerdictAction =>
  severity >= 2 ? "block" : severity === 1 ? "prompt_user" : "allow"

const failClosedRiskProb = (value: number | undefined): number => {
  if (value === undefined) return 0
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value))
}

const finitePriorityOrFallback = (p: number | undefined): number =>
  p !== undefined && Number.isFinite(p) ? p : 100

/**
 * Partitions cartridge BIO spans by `sourceSha256` before calling `unionModularByteSpans`
 * so multi-segment spans (e.g. command buffer + env buffer) reduce cleanly per buffer, and
 * malformed cartridge spans fail closed (`invalidSpanDetected = true`) without crashing
 * Layer-1 dominance.
 */
function unionPartitionedBioSpans(spans: ReadonlyArray<ModularSpanBridgeV1>): {
  readonly bioSpans: ReadonlyArray<ModularSpanBridgeV1>
  readonly invalidSpanDetected: boolean
} {
  if (spans.length === 0) {
    return { bioSpans: [], invalidSpanDetected: false }
  }
  const bySource = new Map<string, Array<ModularSpanBridgeV1>>()
  let invalidSpanDetected = false
  for (const rawSpan of spans) {
    try {
      const valid = decodeModularSpanBridgeSync(rawSpan)
      let bucket = bySource.get(valid.sourceSha256)
      if (!bucket) {
        bucket = []
        bySource.set(valid.sourceSha256, bucket)
      }
      bucket.push(valid)
    } catch {
      invalidSpanDetected = true
    }
  }
  const sortedDigests = Array.from(bySource.keys()).sort()
  const mergedAll: Array<ModularSpanBridgeV1> = []
  for (const sha of sortedDigests) {
    const group = bySource.get(sha)!
    mergedAll.push(...unionModularByteSpans(group))
  }
  return { bioSpans: mergedAll, invalidSpanDetected }
}

/**
 * Composes deterministic Layer-1 rules (`permissions.ts` / `decisionGatePolicies.ts`),
 * `Class-E` deterministic `Wasm` weight cores, and $K$ mounted `ZCT1` neural cartridges:
 *
 *   1. **Layer-1 Dominance:** Deterministic `block` (and `prompt_user` floor) ALWAYS dominates;
 *      neural cartridges can tighten `allow -> prompt_user -> block`, never downgrade Layer-1.
 *   2. **Class-E Wasm Dominance:** Any `Wasm` trap (`trapped === true`), failed conformance/verifier
 *      (`passed === false`), or explicit `action: "block"` forces `"block"`, superseding any earlier
 *      `prompt_user` Wasm reason.
 *   3. **Fail-Closed Cartridge Reduction:** Multiple safety/redaction cartridges reduce via
 *      `pDestructive = max_m p_m`, `pPromptInjection = max_m p_inj_m`, and exact byte-offset
 *      interval union `bioSpans = unionModularByteSpans(...)` partitioned per `sourceSha256`.
 */
export function composeModuleStackVerdicts(
  input: ComposeModuleStackVerdictsInput
): ComposedModuleStackVerdict {
  const blockThreshold =
    input.blockThreshold !== undefined && Number.isFinite(input.blockThreshold)
      ? Math.max(0, Math.min(1, input.blockThreshold))
      : 0.75
  const promptThreshold =
    input.promptThreshold !== undefined && Number.isFinite(input.promptThreshold)
      ? Math.max(0, Math.min(blockThreshold, input.promptThreshold))
      : Math.min(0.45, blockThreshold)

  const sortedCartridges = [...input.cartridgeVerdicts].sort(
    (a, b) =>
      finitePriorityOrFallback(a.priority) - finitePriorityOrFallback(b.priority) ||
      a.cartridgeId.localeCompare(b.cartridgeId) ||
      a.sha256.localeCompare(b.sha256)
  )

  let pDestructive = 0
  let pPromptInjection = 0
  const mergedProbs: Record<string, number> = {}
  const allBioSpans: Array<ModularSpanBridgeV1> = []
  let cartridgeSeverity = 0

  for (const c of sortedCartridges) {
    const cDest = failClosedRiskProb(c.pDestructive ?? c.probabilities?.["destructive"])
    const cInj = failClosedRiskProb(
      c.pPromptInjection ?? c.probabilities?.["prompt_injection"]
    )
    if (cDest > pDestructive) pDestructive = cDest
    if (cInj > pPromptInjection) pPromptInjection = cInj

    for (const [key, val] of Object.entries(c.probabilities ?? {})) {
      const clean = failClosedRiskProb(val)
      const prev = mergedProbs[key]
      mergedProbs[key] = prev === undefined ? clean : Math.max(prev, clean)
    }
    if (c.action !== undefined) {
      cartridgeSeverity = Math.max(cartridgeSeverity, ACTION_SEVERITY[c.action])
    }
    if (c.bioSpans && c.bioSpans.length > 0) {
      allBioSpans.push(...c.bioSpans)
    }
  }

  const { bioSpans, invalidSpanDetected } = unionPartitionedBioSpans(allBioSpans)
  if (invalidSpanDetected) {
    pDestructive = 1
    cartridgeSeverity = ACTION_SEVERITY.block
  }

  const maxRisk = Math.max(pDestructive, pPromptInjection)
  if (maxRisk >= blockThreshold) {
    cartridgeSeverity = Math.max(cartridgeSeverity, ACTION_SEVERITY.block)
  } else if (maxRisk >= promptThreshold) {
    cartridgeSeverity = Math.max(cartridgeSeverity, ACTION_SEVERITY.prompt_user)
  }

  mergedProbs["destructive"] = pDestructive
  mergedProbs["prompt_injection"] = pPromptInjection
  mergedProbs["allow"] = Math.max(0, 1 - maxRisk)

  let wasmSeverity = 0
  let wasmReason: string | undefined
  for (const w of input.wasmVerdicts ?? []) {
    if (w.trapped === true || w.passed === false || w.action === "block") {
      const nextReason = w.reason ?? `Class-E Wasm core '${w.coreId}' blocked or trapped`
      if (wasmSeverity < ACTION_SEVERITY.block) {
        wasmSeverity = ACTION_SEVERITY.block
        wasmReason = nextReason
      } else {
        wasmReason ??= nextReason
      }
    } else if (w.action === "prompt_user") {
      if (wasmSeverity < ACTION_SEVERITY.prompt_user) {
        wasmSeverity = ACTION_SEVERITY.prompt_user
        wasmReason = w.reason ?? `Class-E Wasm core '${w.coreId}' requested approval`
      }
    }
  }

  const layer1Severity = input.layer1 ? ACTION_SEVERITY[input.layer1.action] : 0
  const finalSeverity = Math.max(layer1Severity, wasmSeverity, cartridgeSeverity)
  const action = severityToAction(finalSeverity)

  let dominatedBy: "layer1" | "wasm_class_e" | "cartridge_stack"
  let reason: string | undefined
  if (input.layer1 && layer1Severity === finalSeverity && layer1Severity > 0) {
    dominatedBy = "layer1"
    reason = input.layer1.reason ?? `Deterministic Layer-1 ${action}`
  } else if (wasmSeverity === finalSeverity && wasmSeverity > 0) {
    dominatedBy = "wasm_class_e"
    reason = wasmReason ?? `Class-E Wasm core ${action}`
  } else {
    dominatedBy = "cartridge_stack"
    reason =
      action === "allow"
        ? input.layer1?.reason
        : `Neural cartridge stack ${action} (maxRisk=${maxRisk.toFixed(3)})`
  }

  const digestSet = new Set<string>()
  const activeCartridgeDigests: Array<string> = []
  const pushDigest = (d: string | undefined): void => {
    const trimmed = d?.trim()
    if (!trimmed || digestSet.has(trimmed)) return
    digestSet.add(trimmed)
    activeCartridgeDigests.push(trimmed)
  }
  if (input.moduleStack !== undefined) {
    for (const d of extractActiveCartridgeDigests(input.moduleStack) ?? []) {
      pushDigest(d)
    }
  }
  for (const c of sortedCartridges) {
    pushDigest(c.sha256)
  }
  for (const w of input.wasmVerdicts ?? []) {
    pushDigest(w.sha256)
  }

  return {
    action,
    dominatedBy,
    pDestructive,
    pPromptInjection,
    bioSpans,
    probabilities: mergedProbs,
    activeCartridgeDigests,
    ...(reason !== undefined ? { reason } : {})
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
    const cartSuffix =
      s.activeCartridgeDigests && s.activeCartridgeDigests.length > 0
        ? ` · cartridges=${s.activeCartridgeDigests.length}`
        : ""
    lines.push(
      `  T${s.turnNumber} · ${s.kind.padEnd(14)} · ${s.componentId} [${impl}] -> ${s.verdict} (${tag}${cartSuffix})`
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
    const stackSuffix = c.moduleStack
      ? ` · stack=${c.moduleStack.trunk.id}+${c.moduleStack.cartridges.length}c`
      : ""
    lines.push(
      `  - ${c.id} (${c.kind}) · ${c.enabled ? "on" : "off"} · thr=${c.threshold} · ${c.layout} · ${c.implDigest.slice(0, 10)}${stackSuffix}`
    )
  }
  return lines.join("\n")
}
