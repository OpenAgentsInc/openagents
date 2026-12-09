/**
 * Episode 289 Capability Routes, `SynthesizedPluginManifestV1` (`openagents.skill.v1`),
 * and Ch 274 / DSE-6 Fail-Closed Quarantine Evaluator — Issue #14604 (U4).
 *
 * Strictly browser + Node safe (zero `node:*` imports; uses isomorphic `./sha256.ts`
 * and `./capability-grants.ts`).
 */
import { Schema } from "effect"
import {
  CapabilityEffects,
  detectManifestSensitiveLeaks,
  makeEmptyCapabilityEffects,
  normalizeCapabilityEffects
} from "./capability-grants.ts"
import { sha256Hex, utf8Compare } from "./sha256.ts"

export const SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID = "openagents.skill.v1" as const
export const PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS = 10_000 as const
export const DEFAULT_PLUGIN_MATCH_THRESHOLD = 0.55 as const

// ---------------------------------------------------------------------------
// Episode 289 Canonical Capability Routes
// ---------------------------------------------------------------------------

export const EPISODE_289_CAPABILITY_ROUTES = [
  "knowledge_rag",
  "coder_repos",
  "pro_projects",
  "company_operator",
  "eval_authoring",
  "rsi_service",
  "registered_plugin",
  "missing_capability"
] as const

export const Episode289CapabilityRoute = Schema.Literals([
  "knowledge_rag",
  "coder_repos",
  "pro_projects",
  "company_operator",
  "eval_authoring",
  "rsi_service",
  "registered_plugin",
  "missing_capability"
])
export type Episode289CapabilityRoute = typeof Episode289CapabilityRoute.Type

export interface Episode289RouteDescriptor {
  readonly route: Episode289CapabilityRoute
  readonly label: string
  readonly description: string
  readonly defaultEngine: string
}

export const EPISODE_289_ROUTE_DESCRIPTORS: Readonly<
  Record<Episode289CapabilityRoute, Episode289RouteDescriptor>
> = {
  knowledge_rag: {
    route: "knowledge_rag",
    label: "Knowledge Base RAG",
    description: "Knowledge base retrieval, architecture docs, specs, and general synthesis",
    defaultEngine: "openagents-cloud"
  },
  coder_repos: {
    route: "coder_repos",
    label: "Coder & Repos",
    description: "Repository engineering, builds, tests, git workflows, and enrolled Agent Q dispatch",
    defaultEngine: "agent-q"
  },
  pro_projects: {
    route: "pro_projects",
    label: "Pro Projects & Surfaces",
    description: "OpenAgents Pro Projects, Work Graph, milestones, and MCP Apps /surface",
    defaultEngine: "pro-projects"
  },
  company_operator: {
    route: "company_operator",
    label: "Company Operator & Slack",
    description: "Company-Aligned Operators, operator inbox, and Slack @OpenAgents workflows",
    defaultEngine: "company-operator"
  },
  eval_authoring: {
    route: "eval_authoring",
    label: "Eval Authoring",
    description: "Eval suite authoring, grading rubrics, holdout splits, and benchmark cases",
    defaultEngine: "eval-author"
  },
  rsi_service: {
    route: "rsi_service",
    label: "RSI Service",
    description:
      "OpenAgents RSI (/rsi) recursive self-improvement loops, sealed Dev/Confirm/Vault benchmark hillclimbing, Day-Zero calibration, ReAnchor policy tuning, L-F surgical LoRA auto-forge, and USD-capped autonomous shifts (openagents.rsi.* / openagents.rsi_chat.*)",
    defaultEngine: "rsi-service"
  },
  registered_plugin: {
    route: "registered_plugin",
    label: "Registered Plugin",
    description: "Dynamically registered Ch 274 verified test-time capability plugin",
    defaultEngine: "test-time-plugin"
  },
  missing_capability: {
    route: "missing_capability",
    label: "Test-Time Synthesis",
    description: "Uncovered capability triggering interactive Test-Time Capability Synthesis",
    defaultEngine: "capability-synthesizer"
  }
}

export const isEpisode289CapabilityRoute = (
  value: unknown
): value is Episode289CapabilityRoute =>
  typeof value === "string" &&
  (EPISODE_289_CAPABILITY_ROUTES as ReadonlyArray<string>).includes(value)

// ---------------------------------------------------------------------------
// Typed `SynthesizedPluginManifestV1` (`openagents.skill.v1`) Effect Schemas
// ---------------------------------------------------------------------------

export const SynthesizedPluginEvalCaseKind = Schema.Literals([
  "positive",
  "negative",
  "boundary"
])
export type SynthesizedPluginEvalCaseKind = typeof SynthesizedPluginEvalCaseKind.Type

export const SynthesizedPluginEvalSplit = Schema.Literals(["dev", "holdout"])
export type SynthesizedPluginEvalSplit = typeof SynthesizedPluginEvalSplit.Type

export const SynthesizedPluginEvalCase = Schema.Struct({
  caseId: Schema.String,
  kind: SynthesizedPluginEvalCaseKind,
  split: SynthesizedPluginEvalSplit,
  description: Schema.String,
  input: Schema.Unknown,
  expectedOutput: Schema.optional(Schema.Unknown),
  expectedContains: Schema.optional(Schema.Array(Schema.String)),
  mustNotContain: Schema.optional(Schema.Array(Schema.String)),
  expectedMinItems: Schema.optional(Schema.Number),
  expectReject: Schema.optional(Schema.Boolean),
  forbidSideEffects: Schema.optional(Schema.Boolean)
})
export type SynthesizedPluginEvalCase = typeof SynthesizedPluginEvalCase.Type

export const SynthesizedPluginEvalCaseResult = Schema.Struct({
  caseId: Schema.String,
  kind: SynthesizedPluginEvalCaseKind,
  split: SynthesizedPluginEvalSplit,
  description: Schema.String,
  passed: Schema.Boolean,
  actualOutput: Schema.Unknown,
  expectedOutput: Schema.optional(Schema.Unknown),
  rejected: Schema.Boolean,
  sideEffectsObserved: Schema.Array(Schema.String),
  diff: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  durationMs: Schema.Number
})
export type SynthesizedPluginEvalCaseResult = typeof SynthesizedPluginEvalCaseResult.Type

export const PluginQuarantineGatesV1 = Schema.Struct({
  evalPass100Pct: Schema.Boolean,
  holdoutAndNegativeCoverage: Schema.Boolean,
  noUntrustedSideEffects: Schema.Boolean,
  compiledArtifactAndDigestBound: Schema.Boolean
})
export type PluginQuarantineGatesV1 = typeof PluginQuarantineGatesV1.Type

export const PluginQuarantineReceiptV1 = Schema.Struct({
  receiptId: Schema.String,
  status: Schema.Literals(["passed", "rejected"]),
  passed: Schema.Boolean,
  passRateBps: Schema.Number,
  totalCases: Schema.Number,
  passedCases: Schema.Number,
  positiveCasesPassed: Schema.Number,
  negativeCasesPassed: Schema.Number,
  boundaryCasesPassed: Schema.Number,
  holdoutCasesPassed: Schema.Number,
  holdoutCasesTotal: Schema.Number,
  hasHoldoutCases: Schema.Boolean,
  hasNegativeCases: Schema.Boolean,
  untrustedSideEffectsDetected: Schema.Boolean,
  untrustedSideEffects: Schema.Array(Schema.String),
  gates: PluginQuarantineGatesV1,
  rejectionReasons: Schema.Array(Schema.String),
  caseResults: Schema.Array(SynthesizedPluginEvalCaseResult),
  evaluatedAtMs: Schema.Number
})
export type PluginQuarantineReceiptV1 = typeof PluginQuarantineReceiptV1.Type

export const PluginToolSpecKind = Schema.Literals([
  "declarative_pipeline",
  "sandbox_script",
  "handler"
])
export type PluginToolSpecKind = typeof PluginToolSpecKind.Type

export const PluginToolSpecV1 = Schema.Struct({
  kind: PluginToolSpecKind,
  declaredEffects: CapabilityEffects,
  implementationSource: Schema.optional(Schema.String),
  sideEffectsAllowedDuringEval: Schema.optional(Schema.Boolean)
})
export type PluginToolSpecV1 = typeof PluginToolSpecV1.Type

export const SynthesizedPluginManifestV1 = Schema.Struct({
  schema: Schema.Literal(SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID),
  pluginId: Schema.String,
  version: Schema.String,
  name: Schema.String,
  description: Schema.String,
  triggerIntent: Schema.String,
  triggerKeywords: Schema.optional(Schema.Array(Schema.String)),
  examplePrompts: Schema.optional(Schema.Array(Schema.String)),
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  outputSchema: Schema.Record(Schema.String, Schema.Unknown),
  toolSpec: Schema.optional(PluginToolSpecV1),
  evalCases: Schema.Array(SynthesizedPluginEvalCase),
  quarantineReceipt: Schema.NullOr(PluginQuarantineReceiptV1),
  compiledArtifactId: Schema.String,
  signatureDigest: Schema.String,
  registeredAtMs: Schema.optional(Schema.NullOr(Schema.Number))
})
export type SynthesizedPluginManifestV1 = typeof SynthesizedPluginManifestV1.Type

// ---------------------------------------------------------------------------
// Interactive Synthesis Request / Guidance Schemas
// ---------------------------------------------------------------------------

export const DetectMissingCapabilityRequest = Schema.Struct({
  prompt: Schema.String,
  accountId: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String)
})
export type DetectMissingCapabilityRequest = typeof DetectMissingCapabilityRequest.Type

export const MissingCapabilityDetection = Schema.Struct({
  missing: Schema.Boolean,
  route: Episode289CapabilityRoute,
  reason: Schema.String,
  matchedPluginId: Schema.NullOr(Schema.String),
  suggestedPluginId: Schema.NullOr(Schema.String),
  suggestedName: Schema.NullOr(Schema.String),
  clarifyingQuestions: Schema.Array(Schema.String)
})
export type MissingCapabilityDetection = typeof MissingCapabilityDetection.Type

export const PluginDraftGuidance = Schema.Struct({
  pluginId: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  triggerIntent: Schema.optional(Schema.String),
  triggerKeywords: Schema.optional(Schema.Array(Schema.String)),
  examplePrompts: Schema.optional(Schema.Array(Schema.String)),
  shouldDo: Schema.optional(Schema.Array(Schema.String)),
  shouldNotDo: Schema.optional(Schema.Array(Schema.String)),
  inputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  toolSpec: Schema.optional(PluginToolSpecV1),
  evalCases: Schema.optional(Schema.Array(SynthesizedPluginEvalCase))
})
export type PluginDraftGuidance = typeof PluginDraftGuidance.Type

export const DraftPluginHttpRequest = Schema.Struct({
  request: DetectMissingCapabilityRequest,
  userGuidance: Schema.optional(PluginDraftGuidance)
})
export type DraftPluginHttpRequest = typeof DraftPluginHttpRequest.Type

export const QuarantinePluginHttpRequest = Schema.Struct({
  draft: SynthesizedPluginManifestV1
})
export type QuarantinePluginHttpRequest = typeof QuarantinePluginHttpRequest.Type

export const RegisterPluginHttpRequest = Schema.Struct({
  manifest: SynthesizedPluginManifestV1,
  scope: Schema.optional(Schema.Literals(["account", "shared"]))
})
export type RegisterPluginHttpRequest = typeof RegisterPluginHttpRequest.Type

// ---------------------------------------------------------------------------
// Canonical Digests & Artifact Identity (DSE-6 Full-Artifact Binding)
// ---------------------------------------------------------------------------

export const canonicalJsonStringifyStable = (value: unknown): string => {
  if (value === null) return "null"
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringifyStable(item))).join(",")}]`
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined)
      .sort(utf8Compare)
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringifyStable(rec[k])}`).join(",")}}`
  }
  return "null"
}

export const isValidLowerSha256Hex = (value: string): boolean => /^[0-9a-f]{64}$/.test(value)

export type PluginSignatureInput = Pick<
  SynthesizedPluginManifestV1,
  "pluginId" | "version" | "triggerIntent" | "inputSchema" | "outputSchema"
>

export const computePluginSignatureDigest = (manifest: PluginSignatureInput): string =>
  sha256Hex(
    canonicalJsonStringifyStable({
      schema: SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
      pluginId: manifest.pluginId,
      version: manifest.version,
      triggerIntent: manifest.triggerIntent,
      inputSchema: manifest.inputSchema,
      outputSchema: manifest.outputSchema
    })
  )

export type PluginCompiledArtifactInput = Pick<
  SynthesizedPluginManifestV1,
  "pluginId" | "version" | "name" | "description" | "triggerIntent" | "inputSchema" | "outputSchema" | "toolSpec" | "evalCases"
>

export const computePluginCompiledArtifactId = (
  manifest: PluginCompiledArtifactInput
): string => {
  const digest = sha256Hex(
    canonicalJsonStringifyStable({
      schema: SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
      pluginId: manifest.pluginId,
      version: manifest.version,
      name: manifest.name,
      description: manifest.description,
      triggerIntent: manifest.triggerIntent,
      inputSchema: manifest.inputSchema,
      outputSchema: manifest.outputSchema,
      toolSpec: manifest.toolSpec ?? {
        kind: "handler",
        declaredEffects: makeEmptyCapabilityEffects()
      },
      evalCases: manifest.evalCases
    })
  )
  return `skill_art_${digest.slice(0, 32)}`
}

// ---------------------------------------------------------------------------
// Ch 274 / DSE-6 Fail-Closed Quarantine Evaluator
// ---------------------------------------------------------------------------

const FORBIDDEN_EVAL_SIDE_EFFECT_RE =
  /\b(write|writes|network_mutation|network|process|exec|spawn|shell|delegate|delegates|fs_write|http_post|http_put|http_delete|env_read|secret_access|untrusted)\b/i

export const isUntrustedEvalSideEffect = (effect: string): boolean => {
  const clean = effect.trim()
  if (clean.length === 0) return false
  if (clean === "read" || clean === "reads" || clean === "pure_compute" || clean === "dry_run") {
    return false
  }
  return FORBIDDEN_EVAL_SIDE_EFFECT_RE.test(clean) || clean.length > 0
}

export const evaluatePluginQuarantineGate = (params: {
  readonly draft: SynthesizedPluginManifestV1
  readonly caseResults: ReadonlyArray<SynthesizedPluginEvalCaseResult>
  readonly evaluatedAtMs: number
  readonly receiptId: string
  readonly extraUntrustedSideEffects?: ReadonlyArray<string> | undefined
}): PluginQuarantineReceiptV1 => {
  const { draft, caseResults, evaluatedAtMs, receiptId } = params
  const totalCases = caseResults.length
  const passedCases = caseResults.filter((r) => r.passed).length
  const passRateBps = totalCases > 0 ? Math.round((passedCases / totalCases) * 10_000) : 0

  const positiveCases = caseResults.filter((r) => r.kind === "positive")
  const negativeCases = caseResults.filter((r) => r.kind === "negative")
  const boundaryCases = caseResults.filter((r) => r.kind === "boundary")
  const holdoutCases = caseResults.filter((r) => r.split === "holdout")

  const positiveCasesPassed = positiveCases.filter((r) => r.passed).length
  const negativeCasesPassed = negativeCases.filter((r) => r.passed).length
  const boundaryCasesPassed = boundaryCases.filter((r) => r.passed).length
  const holdoutCasesPassed = holdoutCases.filter((r) => r.passed).length
  const holdoutCasesTotal = holdoutCases.length

  const hasHoldoutCases = holdoutCasesTotal > 0
  const hasNegativeCases = negativeCases.length > 0

  const untrustedSet = new Set<string>()
  for (const extra of params.extraUntrustedSideEffects ?? []) {
    if (isUntrustedEvalSideEffect(extra)) {
      untrustedSet.add(extra.trim())
    }
  }
  for (const res of caseResults) {
    for (const eff of res.sideEffectsObserved) {
      if (isUntrustedEvalSideEffect(eff)) {
        untrustedSet.add(`${res.caseId}:${eff.trim()}`)
      }
    }
  }
  if (draft.toolSpec?.sideEffectsAllowedDuringEval === true) {
    untrustedSet.add("toolSpec:sideEffectsAllowedDuringEval")
  }
  const leakPayload = canonicalJsonStringifyStable({
    name: draft.name,
    description: draft.description,
    triggerIntent: draft.triggerIntent,
    inputSchema: draft.inputSchema,
    outputSchema: draft.outputSchema,
    toolSpec: draft.toolSpec
  })
  for (const leak of detectManifestSensitiveLeaks(leakPayload)) {
    untrustedSet.add(`manifest_leak:${leak}`)
  }

  const untrustedSideEffects = Array.from(untrustedSet).sort(utf8Compare)
  const untrustedSideEffectsDetected = untrustedSideEffects.length > 0

  const expectedSignatureDigest = computePluginSignatureDigest(draft)
  const expectedCompiledArtifactId = computePluginCompiledArtifactId(draft)
  const compiledArtifactAndDigestBound =
    isValidLowerSha256Hex(draft.signatureDigest) &&
    draft.signatureDigest === expectedSignatureDigest &&
    draft.compiledArtifactId.startsWith("skill_art_") &&
    draft.compiledArtifactId === expectedCompiledArtifactId

  const evalPass100Pct =
    totalCases > 0 && passedCases === totalCases && passRateBps === PLUGIN_QUARANTINE_MIN_PASS_RATE_BPS
  const holdoutAndNegativeCoverage =
    positiveCases.length > 0 && hasNegativeCases && hasHoldoutCases
  const noUntrustedSideEffects = !untrustedSideEffectsDetected

  const rejectionReasons: Array<string> = []
  if (!evalPass100Pct) {
    rejectionReasons.push(
      totalCases === 0
        ? "Ch 274 quarantine failed: zero eval cases executed."
        : `Ch 274 quarantine failed: eval pass rate ${passedCases}/${totalCases} (${(passRateBps / 100).toFixed(1)}%) is below required 100.0%.`
    )
  }
  if (!hasNegativeCases) {
    rejectionReasons.push(
      "Ch 274 / DSE-6 quarantine failed: at least one negative eval case is required."
    )
  }
  if (!hasHoldoutCases) {
    rejectionReasons.push(
      "Ch 274 / DSE-6 quarantine failed: at least one holdout-split eval case is required."
    )
  }
  if (positiveCases.length === 0) {
    rejectionReasons.push(
      "Ch 274 quarantine failed: at least one positive eval case is required."
    )
  }
  if (!noUntrustedSideEffects) {
    rejectionReasons.push(
      `Ch 274 quarantine failed: untrusted side effects detected during evaluation (${untrustedSideEffects.join(", ")}).`
    )
  }
  if (!compiledArtifactAndDigestBound) {
    rejectionReasons.push(
      "DSE-6 quarantine failed: compiledArtifactId or signatureDigest does not match the canonical manifest."
    )
  }

  const passed =
    evalPass100Pct &&
    holdoutAndNegativeCoverage &&
    noUntrustedSideEffects &&
    compiledArtifactAndDigestBound

  return {
    receiptId,
    status: passed ? "passed" : "rejected",
    passed,
    passRateBps,
    totalCases,
    passedCases,
    positiveCasesPassed,
    negativeCasesPassed,
    boundaryCasesPassed,
    holdoutCasesPassed,
    holdoutCasesTotal,
    hasHoldoutCases,
    hasNegativeCases,
    untrustedSideEffectsDetected,
    untrustedSideEffects,
    gates: {
      evalPass100Pct,
      holdoutAndNegativeCoverage,
      noUntrustedSideEffects,
      compiledArtifactAndDigestBound
    },
    rejectionReasons,
    caseResults: [...caseResults],
    evaluatedAtMs
  }
}

export const verifyPluginManifestForRegistration = (
  manifest: SynthesizedPluginManifestV1
): { readonly ok: true } | { readonly ok: false; readonly reasons: ReadonlyArray<string> } => {
  const reasons: Array<string> = []
  if (manifest.schema !== SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID) {
    reasons.push(`Unsupported plugin manifest schema "${String(manifest.schema)}".`)
  }
  if (manifest.pluginId.trim().length === 0) {
    reasons.push("pluginId must be non-empty.")
  }
  if (manifest.triggerIntent.trim().length === 0) {
    reasons.push("triggerIntent must be non-empty.")
  }
  const receipt = manifest.quarantineReceipt
  if (!receipt) {
    reasons.push("Plugin manifest has no Ch 274 quarantine receipt; run evals before registering.")
    return { ok: false, reasons }
  }
  if (!receipt.passed || receipt.status !== "passed") {
    reasons.push(
      ...(receipt.rejectionReasons.length > 0
        ? receipt.rejectionReasons
        : ["Plugin quarantine receipt status is rejected."])
    )
  }
  const recomputed = evaluatePluginQuarantineGate({
    draft: manifest,
    caseResults: receipt.caseResults,
    evaluatedAtMs: receipt.evaluatedAtMs,
    receiptId: receipt.receiptId,
    extraUntrustedSideEffects: receipt.untrustedSideEffects
  })
  if (!recomputed.passed) {
    for (const r of recomputed.rejectionReasons) {
      if (!reasons.includes(r)) reasons.push(r)
    }
  }
  return reasons.length === 0 ? { ok: true } : { ok: false, reasons }
}

// ---------------------------------------------------------------------------
// Registered Plugin Matching & Episode 289 Capability Classification
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "my",
  "our",
  "your",
  "to",
  "into",
  "for",
  "of",
  "in",
  "on",
  "at",
  "by",
  "from",
  "with",
  "and",
  "or",
  "please",
  "can",
  "you",
  "me",
  "it",
  "this",
  "that",
  "these",
  "those",
  "do",
  "be",
  "is",
  "are",
  "as",
  "all"
])

export const tokenizeIntent = (text: string): ReadonlyArray<string> => {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 1 && !STOP_WORDS.has(tok))
  return Array.from(new Set(raw))
}

const normalizePhrase = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()

export interface RegisteredPluginMatch {
  readonly plugin: SynthesizedPluginManifestV1
  readonly score: number
  readonly matchedTokens: ReadonlyArray<string>
}

export const matchRegisteredPlugin = (
  prompt: string,
  plugins: ReadonlyArray<SynthesizedPluginManifestV1>,
  minScore: number = DEFAULT_PLUGIN_MATCH_THRESHOLD
): RegisteredPluginMatch | null => {
  const cleanPrompt = normalizePhrase(prompt)
  if (cleanPrompt.length === 0 || plugins.length === 0) return null
  const promptTokens = tokenizeIntent(prompt)
  const promptTokenSet = new Set(promptTokens)

  let best: RegisteredPluginMatch | null = null

  for (const plugin of plugins) {
    // Only route to plugins whose Ch 274 quarantine receipt is verified & passed!
    if (!plugin.quarantineReceipt?.passed) continue

    const intentNorm = normalizePhrase(plugin.triggerIntent)
    const exampleHit = (plugin.examplePrompts ?? []).some((ex) => {
      const exNorm = normalizePhrase(ex)
      return exNorm.length > 0 && (cleanPrompt === exNorm || cleanPrompt.includes(exNorm))
    })
    if (
      exampleHit ||
      (intentNorm.length > 0 && (cleanPrompt === intentNorm || cleanPrompt.includes(intentNorm)))
    ) {
      const candidate: RegisteredPluginMatch = {
        plugin,
        score: 0.98,
        matchedTokens: tokenizeIntent(plugin.triggerIntent)
      }
      if (!best || candidate.score > best.score) best = candidate
      continue
    }

    const intentTokens = tokenizeIntent(
      [
        plugin.triggerIntent,
        plugin.name,
        plugin.pluginId,
        ...(plugin.triggerKeywords ?? [])
      ].join(" ")
    )
    if (intentTokens.length === 0) continue

    const matchedTokens = intentTokens.filter((tok) => promptTokenSet.has(tok))
    if (matchedTokens.length === 0) continue

    // Require at least 2 distinctive overlapping tokens unless the plugin intent itself is a single token
    if (intentTokens.length > 1 && matchedTokens.length < 2) continue

    const triggerCoreTokens = tokenizeIntent(plugin.triggerIntent)
    const coreMatched = triggerCoreTokens.filter((tok) => promptTokenSet.has(tok))
    const coreRecall =
      triggerCoreTokens.length > 0 ? coreMatched.length / triggerCoreTokens.length : 0
    const allRecall = matchedTokens.length / intentTokens.length
    const promptPrecision =
      promptTokens.length > 0 ? matchedTokens.length / promptTokens.length : 0
    const score = Math.min(
      0.95,
      Math.max(coreRecall, allRecall * 0.8 + promptPrecision * 0.35)
    )

    if (score >= minScore && (!best || score > best.score)) {
      best = { plugin, score: Number(score.toFixed(4)), matchedTokens }
    }
  }

  return best
}

const CODER_REPOS_RE =
  /\b(xcode|ios|swiftui|testflight|macos app|simulator|ipa|xcrun|cuda|gpu|train lora|metal kernel|vulkan|tensorrt|rtx|repo|codebase|pull request|commit|git\s+\w+|branch|rebase|refactor|fix\s+(?:the\s+)?bug|bugfix|unit test|vitest|compile|typecheck|tsc|dockerfile|coax|archive and sign|build\s+(?:the\s+)?(?:ios|macos|desktop|web|app))\b|\.(?:ts|tsx|coax|swift|py|rs|go|c|h)\b/i

const OUTBOUND_SLACK_OPERATOR_DELEGATION_RE =
  /\b(?:ask|tell|ping|message|instruct|remind)\s+@openagents\b[\s\S]*\bin\s+(?:the\s+)?(?:#[a-z0-9_-]+|slack)\b|\bin\s+slack\b[\s\S]*\b(?:ask|tell|have|ping|message)\s+@openagents\b/i

const RSI_SERVICE_RE =
  /(?:^|\s)\/rsi(?:\b|$)|\b(recursively\s+self[-\s]?improv\w*|recursive\s+self[-\s]?improvement|self[-\s]?improving\s+loop|rsi\s+(?:loop|shift|service|benchmark|calibrat\w*|onboard\w*|scorecard|cap|budget|status|pause|resume|start)|rsi_(?:onboard|start|run_shift|status|pause|resume|set_cap)\b|oa-pro\s+rsi\b|openagents\.rsi(?:_chat)?\b|hillclimb\w*|continuous\s+(?:eval|benchmark|prompt|policy|self)[-\s]+(?:hillclimb\w*|improv\w*|optimiz\w*|tun\w*)|autonomous\s+shifts?|day[-\s]?zero\s+calibrat\w*|reanchor\b|5[-\s]?fold\s+group[-\s]?cv|lora\s+auto[-\s]?forge)\b/i

const EVAL_AUTHORING_RE =
  /\b(eval suite|eval cases|write evals?|author(?:ing)?\s+(?:an?\s+)?eval|create\s+(?:an?\s+)?eval|draft\s+(?:an?\s+)?eval|benchmark suite|grading rubric|eval harness|holdout\s+(?:split|cases|set|dataset)|rubric for|(?:write|author\w*|draft\w*|design\w*|create|build)\s+(?:an?\s+)?(?:[a-z0-9_-]+\s+){0,3}rubric|(?:unit\s+test|test|eval|judge|scoring)\s+rubric|llm[-\s]as[-\s](?:a[-\s])?judge)\b/i

const COMPANY_OPERATOR_RE =
  /@openagents\b|\b(slack channel|slack thread|slack triage|company operator|company-aligned operator|operator inbox|operator role|ambient slack|triage slack|slack digest)\b/i

const PRO_PROJECTS_RE =
  /\/surface\b|\b(pro project|work graph|mcp app|openagents pro|project workspace|work item|milestone board|deliverable board|project kanban|surface panel)\b/i

const PURE_KNOWLEDGE_DOCS_QUERY_RE =
  /^(?:what\s+(?:is|are)|how\s+(?:does|do)|explain|summarize|describe|where\s+is)\b[\s\S]*\b(?:in\s+(?:our|the)\s+(?:docs?|documentation|knowledge\s+base|architecture\s+spec)|architecture\s+docs?|from\s+(?:our|the)\s+(?:docs?|documentation|knowledge\s+base))\b/i

const IMPERATIVE_REPO_EXECUTION_RE =
  /\b(?:run\s+(?:unit\s+tests?|vitest|tsc|tests?)|fix\s+(?:the\s+)?(?:bug|unit\s+test|test)|refactor|commit|rebase|archive\s+and\s+sign|build\s+(?:the\s+)?(?:ios|macos|desktop|web|app))\b/i

const EXTERNAL_INTEGRATION_TOOL_RE =
  /\b(linear|jira|notion|asana|trello|airtable|salesforce|hubspot|zendesk|quickbooks|xero|figma|miro|confluence|monday\.com|clickup|pagerduty|datadog|snowflake|bigquery|google sheets|google calendar|calendly|stripe invoices?|shopify|mailchimp)\b/i

const ACTION_WORKFLOW_VERB_RE =
  /\b(turn|convert|sync|create|file|export|import|push|send|post|update|generate|extract|automate|schedule|log|open|transform|migrate|publish)\b/i

const EXPLICIT_PLUGIN_SYNTHESIS_RE =
  /\b(build\s+(?:a|this)\s+plugin|create\s+(?:a|this)\s+plugin|synthesize\s+(?:a\s+)?capability|missing capability|new plugin for)\b/i

export const suggestPluginSlugFromPrompt = (prompt: string): string => {
  const tokens = tokenizeIntent(prompt).slice(0, 5)
  const slug = tokens.join("-").replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")
  return slug.length > 0 ? slug : "custom-capability"
}

export interface Episode289ClassificationResult {
  readonly route: Episode289CapabilityRoute
  readonly reason: string
  readonly matchedPlugin: SynthesizedPluginManifestV1 | null
  readonly pluginMatchScore: number | null
  readonly detection: MissingCapabilityDetection
}

export const classifyEpisode289CapabilityRoute = (
  prompt: string,
  opts?: {
    readonly repo?: string | undefined
    readonly registeredPlugins?: ReadonlyArray<SynthesizedPluginManifestV1> | undefined
    readonly capabilityHint?: Episode289CapabilityRoute | undefined
  }
): Episode289ClassificationResult => {
  const trimmed = prompt.trim()
  const registeredPlugins = opts?.registeredPlugins ?? []

  // 1. Always check verified registered plugins first (Ep. 289 live capability graph)
  const pluginMatch = matchRegisteredPlugin(trimmed, registeredPlugins)
  if (pluginMatch && (!opts?.capabilityHint || opts.capabilityHint === "registered_plugin")) {
    const reason = `Matched registered verified plugin "${pluginMatch.plugin.pluginId}" (score=${pluginMatch.score}).`
    return {
      route: "registered_plugin",
      reason,
      matchedPlugin: pluginMatch.plugin,
      pluginMatchScore: pluginMatch.score,
      detection: {
        missing: false,
        route: "registered_plugin",
        reason,
        matchedPluginId: pluginMatch.plugin.pluginId,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  // 2. Honor explicit capabilityHint when provided
  if (opts?.capabilityHint) {
    const route = opts.capabilityHint
    const missing = route === "missing_capability"
    const suggestedSlug = missing ? suggestPluginSlugFromPrompt(trimmed) : null
    const reason = `Explicit capability hint "${route}".`
    return {
      route,
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing,
        route,
        reason,
        matchedPluginId: null,
        suggestedPluginId: suggestedSlug,
        suggestedName: suggestedSlug,
        clarifyingQuestions: missing
          ? [
              "We don't have a built-in plugin for this yet. Do you want to synthesize it as a verified plugin?",
              "What should it do on valid inputs?",
              "What shouldn't it do (negative and boundary cases)?"
            ]
          : []
      }
    }
  }

  // 3. Built-in Episode 289 routes
  // Outbound Slack delegation ("ask @OpenAgents in Slack to run /rsi") dispatches to company_operator,
  // whereas direct `/rsi ...` commands or RSI loop setup targeting Slack operators dispatches to rsi_service.
  if (!/^\/rsi(?:\b|$)/i.test(trimmed) && OUTBOUND_SLACK_OPERATOR_DELEGATION_RE.test(trimmed)) {
    const reason =
      "Matched Episode 289 outbound Slack @OpenAgents company-operator delegation intent."
    return {
      route: "company_operator",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "company_operator",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  if (RSI_SERVICE_RE.test(trimmed)) {
    const reason =
      "Matched Episode 289 OpenAgents RSI (/rsi) recursive self-improvement & benchmark hillclimbing intent."
    return {
      route: "rsi_service",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "rsi_service",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  if (EVAL_AUTHORING_RE.test(trimmed)) {
    const reason = "Matched Episode 289 eval authoring intent."
    return {
      route: "eval_authoring",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "eval_authoring",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  if (COMPANY_OPERATOR_RE.test(trimmed)) {
    const reason = "Matched Episode 289 company-aligned operator / Slack @OpenAgents intent."
    return {
      route: "company_operator",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "company_operator",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  // Pure documentation / architecture synthesis queries remain on knowledge_rag unless an explicit
  // repo context or imperative code/surface execution verb is present.
  const isPureKnowledgeDocsQuery =
    (opts?.repo === undefined || opts.repo.trim().length === 0) &&
    !/\/surface\b/i.test(trimmed) &&
    !EXPLICIT_PLUGIN_SYNTHESIS_RE.test(trimmed) &&
    !IMPERATIVE_REPO_EXECUTION_RE.test(trimmed) &&
    PURE_KNOWLEDGE_DOCS_QUERY_RE.test(trimmed)

  if (isPureKnowledgeDocsQuery) {
    const reason = "Routed to Episode 289 Knowledge Base RAG & Cloud synthesis."
    return {
      route: "knowledge_rag",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "knowledge_rag",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  if (PRO_PROJECTS_RE.test(trimmed)) {
    const reason = "Matched Episode 289 Pro Projects / Work Graph / MCP Apps /surface intent."
    return {
      route: "pro_projects",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "pro_projects",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  if (
    (opts?.repo !== undefined && opts.repo.trim().length > 0) ||
    CODER_REPOS_RE.test(trimmed)
  ) {
    const reason = "Matched Episode 289 Coder / repos / enrolled Agent Q dispatch intent."
    return {
      route: "coder_repos",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: false,
        route: "coder_repos",
        reason,
        matchedPluginId: null,
        suggestedPluginId: null,
        suggestedName: null,
        clarifyingQuestions: []
      }
    }
  }

  // 4. Missing capability detection (external SaaS/workflow integrations not covered by built-ins or registered plugins)
  if (
    EXPLICIT_PLUGIN_SYNTHESIS_RE.test(trimmed) ||
    (EXTERNAL_INTEGRATION_TOOL_RE.test(trimmed) && ACTION_WORKFLOW_VERB_RE.test(trimmed))
  ) {
    const suggestedSlug = suggestPluginSlugFromPrompt(trimmed)
    const reason =
      "No built-in route or registered verified plugin covers this capability; triggering Test-Time Capability Synthesis."
    return {
      route: "missing_capability",
      reason,
      matchedPlugin: null,
      pluginMatchScore: null,
      detection: {
        missing: true,
        route: "missing_capability",
        reason,
        matchedPluginId: null,
        suggestedPluginId: suggestedSlug,
        suggestedName: suggestedSlug,
        clarifyingQuestions: [
          "We don't have a built-in plugin for this yet. Do you want to build it as a test-time plugin?",
          "What should it do on valid inputs (e.g., one ticket per action item)?",
          "What shouldn't it do (e.g., ignore FYI notes, blank lines, or unrequested mutations)?"
        ]
      }
    }
  }

  // 5. Default built-in route: Knowledge Base RAG & general Cloud synthesis
  const reason = "Routed to Episode 289 Knowledge Base RAG & Cloud synthesis."
  return {
    route: "knowledge_rag",
    reason,
    matchedPlugin: null,
    pluginMatchScore: null,
    detection: {
      missing: false,
      route: "knowledge_rag",
      reason,
      matchedPluginId: null,
      suggestedPluginId: null,
      suggestedName: null,
      clarifyingQuestions: []
    }
  }
}

export const buildDefaultPluginToolSpec = (
  patch?: Partial<PluginToolSpecV1> | undefined
): PluginToolSpecV1 => ({
  kind: patch?.kind ?? "declarative_pipeline",
  declaredEffects: normalizeCapabilityEffects(
    patch?.declaredEffects ?? { reads: true, writes: false, network: false, process: false, delegates: false }
  ),
  ...(patch?.implementationSource !== undefined
    ? { implementationSource: patch.implementationSource }
    : {}),
  sideEffectsAllowedDuringEval: patch?.sideEffectsAllowedDuringEval ?? false
})
