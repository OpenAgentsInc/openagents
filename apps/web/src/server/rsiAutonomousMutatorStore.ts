/**
 * OpenAgents RSI Launch L1 (`#14618`) — SQLite Restart-Safe Declarative `RsiPersistedMutatorSpec`
 * Persistence, Turnkey Defaults, Target Reconstruction, and Loop Bootstrap Helpers.
 *
 * Strict Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 */
import { Clock, Effect, Ref, Schema } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import type {
  SurgeryAdapterFormat,
  SurgeryEditedModuleEntry
} from "@openagentsinc/shared/behavioral-surgery.ts"
import type { RsiLoopSpec } from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  type ActionInvokeServiceApi
} from "./ActionInvokeService.ts"
import type { CheckerScorecardInput } from "./behavioralSurgeryMarketplaceHelpers.ts"
import {
  canonicalJsonString,
  type MineBenchmarkRequest,
  type RsiBenchmarkSynthesizerApi,
  type RsiScorerProbeRequest,
  type RsiScorerProbeResult,
  type RsiScorerRunnerApi,
  sha256Hex,
  type SynthesizedBenchmarkBundle
} from "./RsiBenchmarkSynthesizer.ts"
import {
  parseFailureCode,
  parseLeverKind,
  parseSynthesizeBenchmarkInput,
  pickBoolean,
  pickNumber,
  pickString,
  type RsiBoundedReflectionCandidateTemplate,
  type RsiCandidatePatchRecipe,
  type RsiPersistedBoundedReflectionSpec,
  type RsiPersistedLoraEscalationSpec,
  type RsiPersistedMutatorSpec,
  type RsiPersistedReanchorPolicySpec,
  type StoredRsiLoopRecord,
  type StoredSynthesizedBenchmarkMeta
} from "./rsiLoopState.ts"
import type { ReAnchorDevExample, ReAnchorMetricKind } from "./rsiReanchorFitter.ts"
import type { RsiLoopShiftTargetConfig, RsiLoraEscalationConfig } from "./rsiShiftMutators.ts"
import { parseInlineCandidateRecipes } from "./rsiShiftStages.ts"

export type {
  RsiBoundedReflectionCandidateTemplate,
  RsiPersistedBoundedReflectionSpec,
  RsiPersistedLoraEscalationSpec,
  RsiPersistedMutatorSpec,
  RsiPersistedReanchorPolicySpec
}

export const RsiPersistedReanchorPolicySchema = Schema.Struct({
  targetRelPath: Schema.String,
  metric: Schema.optional(Schema.Literals(["f1_bps", "expected_utility_bps", "accuracy_bps"])),
  precisionFloorBps: Schema.optional(Schema.Number),
  devExamplesPath: Schema.optional(Schema.String),
  lever: Schema.optional(Schema.String),
  hypothesisSummary: Schema.optional(Schema.String)
})

export const RsiPersistedBoundedReflectionSchema = Schema.Struct({
  targetRelPath: Schema.String,
  maxPromptBytes: Schema.optional(Schema.Number),
  forbiddenSubstrings: Schema.optional(Schema.Array(Schema.String)),
  lever: Schema.optional(Schema.String)
})

export const RsiPersistedMutatorSpecSchema = Schema.Struct({
  reanchorPolicy: Schema.optional(RsiPersistedReanchorPolicySchema),
  boundedReflection: Schema.optional(RsiPersistedBoundedReflectionSchema),
  goldenGateCmd: Schema.optional(Schema.String),
  scorerExecutablePaths: Schema.optional(Schema.Array(Schema.String))
})

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

const parseReanchorMetric = (raw: unknown): ReAnchorMetricKind | undefined => {
  if (typeof raw !== "string") return undefined
  switch (raw.trim()) {
    case "f1_bps":
    case "f1":
      return "f1_bps"
    case "accuracy_bps":
    case "accuracy":
      return "accuracy_bps"
    case "expected_utility_bps":
    case "expected_utility":
    case "expected_cost":
      return "expected_utility_bps"
    default:
      return undefined
  }
}

const parseDevExamples = (raw: unknown): ReadonlyArray<ReAnchorDevExample> | undefined => {
  if (!Array.isArray(raw)) return undefined
  const out: Array<ReAnchorDevExample> = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = asRecord(raw[i])
    const exampleId = pickString(item, "example_id", "exampleId") ?? `dev_ex_${i + 1}`
    const groupId = pickString(item, "group_id", "groupId") ?? exampleId
    const probsRaw = item["probabilities"]
    const probs =
      probsRaw !== null && typeof probsRaw === "object" && !Array.isArray(probsRaw)
        ? (probsRaw as Readonly<Record<string, number>>)
        : undefined
    const boolsRaw = item["expected_booleans"] ?? item["expectedBooleans"]
    const expectedBooleans =
      boolsRaw !== null && typeof boolsRaw === "object" && !Array.isArray(boolsRaw)
        ? (boolsRaw as Readonly<Record<string, boolean>>)
        : undefined
    if (!probs && !expectedBooleans) continue
    const fnCost = pickNumber(item, "false_negative_cost", "falseNegativeCost")
    const fpCost = pickNumber(item, "false_positive_cost", "falsePositiveCost")
    out.push({
      exampleId,
      groupId,
      ...(probs !== undefined ? { probabilities: probs } : {}),
      ...(expectedBooleans !== undefined ? { expectedBooleans } : {}),
      ...(fnCost !== undefined ? { falseNegativeCost: fnCost } : {}),
      ...(fpCost !== undefined ? { falsePositiveCost: fpCost } : {})
    })
  }
  return out.length > 0 ? out : undefined
}

const parseReanchorPolicy = (raw: unknown): RsiPersistedReanchorPolicySpec | undefined => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const rec = raw as Readonly<Record<string, unknown>>
  const targetRelPath = pickString(rec, "target_rel_path", "targetRelPath")
  if (!targetRelPath) return undefined
  const metric = parseReanchorMetric(rec["metric"])
  const precisionFloorBps = pickNumber(rec, "precision_floor_bps", "precisionFloorBps")
  const devExamplesPath = pickString(rec, "dev_examples_path", "devExamplesPath")
  const devExamples = parseDevExamples(rec["dev_examples"] ?? rec["devExamples"])
  const lever = parseLeverKind(rec["lever"]) ?? undefined
  const hypothesisSummary = pickString(rec, "hypothesis_summary", "hypothesisSummary")
  return {
    targetRelPath,
    ...(metric !== undefined ? { metric } : {}),
    ...(precisionFloorBps !== undefined ? { precisionFloorBps: Math.trunc(precisionFloorBps) } : {}),
    ...(devExamplesPath !== undefined ? { devExamplesPath } : {}),
    ...(devExamples !== undefined ? { devExamples } : {}),
    ...(lever !== undefined ? { lever } : {}),
    ...(hypothesisSummary !== undefined ? { hypothesisSummary } : {})
  }
}

const parseBoundedReflection = (raw: unknown): RsiPersistedBoundedReflectionSpec | undefined => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const rec = raw as Readonly<Record<string, unknown>>
  const targetRelPath = pickString(rec, "target_rel_path", "targetRelPath")
  if (!targetRelPath) return undefined
  const maxPromptBytes = pickNumber(rec, "max_prompt_bytes", "maxPromptBytes")
  const forbiddenSubstrings = Array.isArray(
    rec["forbidden_substrings"] ?? rec["forbiddenSubstrings"]
  )
    ? ((rec["forbidden_substrings"] ?? rec["forbiddenSubstrings"]) as Array<unknown>).filter(
        (s): s is string => typeof s === "string" && s.length > 0
      )
    : undefined
  const rawTemplates = rec["candidate_templates"] ?? rec["candidateTemplates"]
  const candidateTemplates: Array<RsiBoundedReflectionCandidateTemplate> = []
  if (Array.isArray(rawTemplates)) {
    for (let i = 0; i < rawTemplates.length; i += 1) {
      const t = asRecord(rawTemplates[i])
      const content = typeof t["content"] === "string" ? t["content"] : undefined
      if (content === undefined || content.length === 0) continue
      const id = pickString(t, "id")
      const hypothesisSummary = pickString(t, "hypothesis_summary", "hypothesisSummary")
      const lever = parseLeverKind(t["lever"]) ?? undefined
      const failureCode = parseFailureCode(t["failure_code"] ?? t["failureCode"]) ?? undefined
      const signatureKey = pickString(t, "signature_key", "signatureKey")
      const estCost = pickNumber(
        t,
        "estimated_proposer_cost_usd_micros",
        "estimatedProposerCostUsdMicros"
      )
      const effGain = pickNumber(t, "efficiency_gain_bps", "efficiencyGainBps")
      candidateTemplates.push({
        ...(id !== undefined ? { id } : {}),
        ...(hypothesisSummary !== undefined ? { hypothesisSummary } : {}),
        content,
        ...(lever !== undefined ? { lever } : {}),
        ...(failureCode !== undefined ? { failureCode } : {}),
        ...(signatureKey !== undefined ? { signatureKey } : {}),
        ...(estCost !== undefined ? { estimatedProposerCostUsdMicros: Math.trunc(estCost) } : {}),
        ...(effGain !== undefined ? { efficiencyGainBps: Math.trunc(effGain) } : {})
      })
    }
  }
  const lever = parseLeverKind(rec["lever"]) ?? undefined
  return {
    targetRelPath,
    ...(maxPromptBytes !== undefined ? { maxPromptBytes: Math.trunc(maxPromptBytes) } : {}),
    ...(forbiddenSubstrings !== undefined && forbiddenSubstrings.length > 0
      ? { forbiddenSubstrings }
      : {}),
    ...(candidateTemplates.length > 0 ? { candidateTemplates } : {}),
    ...(lever !== undefined ? { lever } : {})
  }
}

const parseFullPatchRecipes = (raw: unknown): ReadonlyArray<RsiCandidatePatchRecipe> | undefined => {
  if (!Array.isArray(raw)) return undefined
  const base = parseInlineCandidateRecipes(raw) ?? []
  const enriched: Array<RsiCandidatePatchRecipe> = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = asRecord(raw[i])
    const baseItem = base[i]
    const targetRelPath =
      baseItem?.targetRelPath ?? pickString(item, "target_rel_path", "targetRelPath")
    const lever = baseItem?.lever ?? parseLeverKind(item["lever"]) ?? undefined
    if (!targetRelPath || !lever) continue
    const srRaw = asRecord(item["search_replace"] ?? item["searchReplace"])
    const find = typeof srRaw["find"] === "string" ? srRaw["find"] : undefined
    const replace = typeof srRaw["replace"] === "string" ? srRaw["replace"] : undefined
    const failureCode = parseFailureCode(item["failure_code"] ?? item["failureCode"]) ?? undefined
    const nextContent =
      baseItem?.nextContent ??
      (typeof item["next_content"] === "string"
        ? item["next_content"]
        : typeof item["nextContent"] === "string"
          ? item["nextContent"]
          : undefined)
    enriched.push({
      id: baseItem?.id ?? pickString(item, "id") ?? `recipe_${i + 1}`,
      lever,
      ...(failureCode !== undefined ? { failureCode } : {}),
      hypothesisSummary:
        baseItem?.hypothesisSummary ??
        pickString(item, "hypothesis_summary", "hypothesisSummary") ??
        `Candidate patch ${i + 1} on ${targetRelPath}`,
      ...(baseItem?.signatureKey !== undefined ? { signatureKey: baseItem.signatureKey } : {}),
      targetRelPath,
      ...(nextContent !== undefined ? { nextContent } : {}),
      ...(find !== undefined && replace !== undefined ? { searchReplace: { find, replace } } : {}),
      ...(baseItem?.attemptedWorkspaceReadPath !== undefined
        ? { attemptedWorkspaceReadPath: baseItem.attemptedWorkspaceReadPath }
        : {}),
      ...(baseItem?.attemptedWorkspaceReadFileId !== undefined
        ? { attemptedWorkspaceReadFileId: baseItem.attemptedWorkspaceReadFileId }
        : {}),
      ...(baseItem?.estimatedProposerCostUsdMicros !== undefined
        ? { estimatedProposerCostUsdMicros: baseItem.estimatedProposerCostUsdMicros }
        : {}),
      ...(baseItem?.efficiencyGainBps !== undefined
        ? { efficiencyGainBps: baseItem.efficiencyGainBps }
        : {}),
      ...(baseItem?.authorityMutantsSurvived !== undefined
        ? { authorityMutantsSurvived: baseItem.authorityMutantsSurvived }
        : {}),
      ...(baseItem?.optimizerLabelOverride !== undefined
        ? { optimizerLabelOverride: baseItem.optimizerLabelOverride }
        : {})
    })
  }
  return enriched.length > 0 ? enriched : undefined
}

const serializeLoraEscalation = (raw: unknown): RsiPersistedLoraEscalationSpec | undefined => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const rec = raw as Readonly<Record<string, unknown>>
  const baseModelSha256 = pickString(rec, "base_model_sha256", "baseModelSha256")
  const modelFamily = pickString(rec, "model_family", "modelFamily")
  const reviewerPubkeys = Array.isArray(rec["reviewer_pubkeys"] ?? rec["reviewerPubkeys"])
    ? ((rec["reviewer_pubkeys"] ?? rec["reviewerPubkeys"]) as Array<unknown>).filter(
        (s): s is string => typeof s === "string" && s.length > 0
      )
    : undefined
  const priceMsat = pickNumber(rec, "price_msat", "priceMsat")
  const deadlineOffsetSeconds = pickNumber(rec, "deadline_offset_seconds", "deadlineOffsetSeconds")
  const targetRelPath = pickString(rec, "target_rel_path", "targetRelPath")
  const formatRaw = pickString(rec, "format")
  const format =
    formatRaw === "gguf_lora_v3" || formatRaw === "peft_safetensors"
      ? (formatRaw as SurgeryAdapterFormat)
      : formatRaw === "safetensors_peft_v1"
        ? ("peft_safetensors" as SurgeryAdapterFormat)
        : undefined
  const rawBytes = rec["adapter_bytes"] ?? rec["adapterBytes"]
  const adapterBytes =
    typeof rawBytes === "string"
      ? rawBytes
      : rawBytes instanceof Uint8Array
        ? `base64:${Buffer.from(rawBytes).toString("base64")}`
        : undefined
  const moduleTargets = Array.isArray(rec["module_targets"] ?? rec["moduleTargets"])
    ? ((rec["module_targets"] ?? rec["moduleTargets"]) as ReadonlyArray<SurgeryEditedModuleEntry>)
    : undefined
  const targetAllowlistOverride = pickString(
    rec,
    "target_allowlist_override",
    "targetAllowlistOverride"
  )
  const exposureLedgerClean = pickBoolean(rec, "exposure_ledger_clean", "exposureLedgerClean")
  const checkerOverridesRaw = rec["checker_scorecard_overrides"] ?? rec["checkerScorecardOverrides"]
  const checkerScorecardOverrides =
    checkerOverridesRaw !== null &&
    typeof checkerOverridesRaw === "object" &&
    !Array.isArray(checkerOverridesRaw)
      ? (checkerOverridesRaw as Readonly<Record<string, unknown>>)
      : undefined
  const rawEdits = rec["candidate_workspace_edits"] ?? rec["candidateWorkspaceEdits"]
  const candidateWorkspaceEdits = Array.isArray(rawEdits)
    ? rawEdits
        .map((e) => {
          const er = asRecord(e)
          const rp = pickString(er, "rel_path", "relPath")
          const ct = typeof er["content"] === "string" ? er["content"] : undefined
          return rp && ct !== undefined ? { relPath: rp, content: ct } : null
        })
        .filter((x): x is { readonly relPath: string; readonly content: string } => x !== null)
    : undefined
  const efficiencyGainBps = pickNumber(rec, "efficiency_gain_bps", "efficiencyGainBps")

  return {
    ...(baseModelSha256 !== undefined ? { baseModelSha256 } : {}),
    ...(modelFamily !== undefined ? { modelFamily } : {}),
    ...(reviewerPubkeys !== undefined && reviewerPubkeys.length > 0 ? { reviewerPubkeys } : {}),
    ...(priceMsat !== undefined ? { priceMsat: Math.trunc(priceMsat) } : {}),
    ...(deadlineOffsetSeconds !== undefined
      ? { deadlineOffsetSeconds: Math.trunc(deadlineOffsetSeconds) }
      : {}),
    ...(targetRelPath !== undefined ? { targetRelPath } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(adapterBytes !== undefined ? { adapterBytes } : {}),
    ...(moduleTargets !== undefined ? { moduleTargets } : {}),
    ...(targetAllowlistOverride !== undefined ? { targetAllowlistOverride } : {}),
    ...(exposureLedgerClean !== undefined ? { exposureLedgerClean } : {}),
    ...(checkerScorecardOverrides !== undefined ? { checkerScorecardOverrides } : {}),
    ...(candidateWorkspaceEdits !== undefined && candidateWorkspaceEdits.length > 0
      ? { candidateWorkspaceEdits }
      : {}),
    ...(efficiencyGainBps !== undefined ? { efficiencyGainBps: Math.trunc(efficiencyGainBps) } : {})
  }
}

export const parsePersistedMutatorSpecFromInput = (
  input: Readonly<Record<string, unknown>>
): RsiPersistedMutatorSpec | undefined => {
  const nested = asRecord(input["autonomous_mutator_spec"] ?? input["autonomousMutatorSpec"])
  const source = Object.keys(nested).length > 0 ? { ...input, ...nested } : input

  const reanchorPolicy = parseReanchorPolicy(
    source["reanchor_policy"] ?? source["reanchorPolicy"] ?? source["reanchor"]
  )
  const boundedReflection = parseBoundedReflection(
    source["bounded_reflection"] ?? source["boundedReflection"]
  )
  const patchRecipes = parseFullPatchRecipes(
    source["patch_recipes"] ??
      source["patchRecipes"] ??
      source["candidate_recipes"] ??
      source["candidateRecipes"]
  )
  const loraEscalation = serializeLoraEscalation(
    source["lora_escalation"] ?? source["loraEscalation"]
  )
  const goldenGateCmd = pickString(source, "golden_gate_cmd", "goldenGateCmd")
  const scorerExecutablePaths = Array.isArray(
    source["scorer_executable_paths"] ?? source["scorerExecutablePaths"]
  )
    ? ((source["scorer_executable_paths"] ?? source["scorerExecutablePaths"]) as Array<unknown>).filter(
        (s): s is string => typeof s === "string" && s.length > 0
      )
    : undefined

  if (
    reanchorPolicy === undefined &&
    boundedReflection === undefined &&
    patchRecipes === undefined &&
    loraEscalation === undefined &&
    goldenGateCmd === undefined &&
    scorerExecutablePaths === undefined
  ) {
    return undefined
  }

  return {
    ...(reanchorPolicy !== undefined ? { reanchorPolicy } : {}),
    ...(boundedReflection !== undefined ? { boundedReflection } : {}),
    ...(patchRecipes !== undefined ? { patchRecipes } : {}),
    ...(loraEscalation !== undefined ? { loraEscalation } : {}),
    ...(goldenGateCmd !== undefined ? { goldenGateCmd } : {}),
    ...(scorerExecutablePaths !== undefined && scorerExecutablePaths.length > 0
      ? { scorerExecutablePaths }
      : {})
  }
}

export const buildTurnkeyDefaultMutatorSpec = (spec: RsiLoopSpec): RsiPersistedMutatorSpec => {
  const hasReanchor = spec.allowedLevers.includes("L-D_operator_policy")
  const hasLora = spec.allowedLevers.includes("L-F_sovereign_lora")
  const reflectLever = spec.allowedLevers.includes("L-A_prompt_context")
    ? "L-A_prompt_context"
    : (spec.allowedLevers[0] ?? "L-B_skill_tool_recipe")
  return {
    ...(hasReanchor
      ? {
          reanchorPolicy: {
            targetRelPath: "policy/decision-settings.json",
            metric: "f1_bps" as const,
            precisionFloorBps: 8_500
          }
        }
      : {}),
    boundedReflection: {
      targetRelPath: `.openagents/rsi/${spec.slug}-playbook.md`,
      maxPromptBytes: 16_384,
      forbiddenSubstrings: ["confirm.json", "vault.json"],
      lever: reflectLever,
      candidateTemplates: [
        {
          id: "rubric_v1_premise_and_citation",
          lever: reflectLever,
          hypothesisSummary: `Anchor ${spec.slug} resolution rubric with verified request premise & runbook citation`,
          content: `# ${spec.title} — Operational Rubric v1\n\n1. Verify request premise, account scope, and context facts before acting.\n2. Cite canonical runbook section or source reference for every claim.\n`,
          estimatedProposerCostUsdMicros: 15_000,
          efficiencyGainBps: 1_800
        },
        {
          id: "rubric_v2_escalation_and_checklist",
          lever: reflectLever,
          hypothesisSummary: `Add precision-bounded escalation threshold & post-resolution validation checklist for ${spec.slug}`,
          content: `# ${spec.title} — Operational Rubric v2\n\n1. Verify request premise, account scope, and context facts before acting.\n2. Cite canonical runbook section or source reference for every claim.\n3. Enforce precision-bounded escalation (>= 85% confidence threshold) on ambiguous requests.\n4. Complete post-resolution validation checklist to prevent regressions.\n`,
          estimatedProposerCostUsdMicros: 15_000,
          efficiencyGainBps: 2_400
        }
      ]
    },
    patchRecipes: [],
    ...(hasLora
      ? {
          loraEscalation: {
            modelFamily: "qwen4-35b-a3b",
            format: "gguf_lora_v3" as const
          }
        }
      : {})
  }
}

export const targetConfigToPersistedMutatorSpec = (
  cfg: RsiLoopShiftTargetConfig,
  existing?: RsiPersistedMutatorSpec | null | undefined
): RsiPersistedMutatorSpec => {
  const reanchorPolicy: RsiPersistedReanchorPolicySpec | undefined =
    cfg.reanchor !== undefined
      ? {
          targetRelPath: cfg.reanchor.targetRelPath,
          ...(cfg.reanchor.metric !== undefined ? { metric: cfg.reanchor.metric } : {}),
          ...(cfg.reanchor.precisionFloorBps !== undefined
            ? { precisionFloorBps: cfg.reanchor.precisionFloorBps }
            : {}),
          ...(cfg.reanchor.devExamplesPath !== undefined
            ? { devExamplesPath: cfg.reanchor.devExamplesPath }
            : {}),
          ...(cfg.reanchor.devExamples !== undefined
            ? { devExamples: [...cfg.reanchor.devExamples] }
            : {}),
          ...(cfg.reanchor.lever !== undefined ? { lever: cfg.reanchor.lever } : {}),
          ...(cfg.reanchor.hypothesisSummary !== undefined
            ? { hypothesisSummary: cfg.reanchor.hypothesisSummary }
            : {})
        }
      : existing?.reanchorPolicy
  const boundedReflection = cfg.boundedReflection ?? existing?.boundedReflection
  const patchRecipes =
    cfg.candidateRecipes !== undefined ? [...cfg.candidateRecipes] : existing?.patchRecipes
  const loraEscalation =
    cfg.loraEscalation !== undefined
      ? serializeLoraEscalation(cfg.loraEscalation)
      : existing?.loraEscalation
  const goldenGateCmd = cfg.goldenGateCmd ?? existing?.goldenGateCmd
  const scorerExecutablePaths =
    cfg.scorerExecutablePaths !== undefined
      ? [...cfg.scorerExecutablePaths]
      : existing?.scorerExecutablePaths

  return {
    ...(reanchorPolicy !== undefined ? { reanchorPolicy } : {}),
    ...(boundedReflection !== undefined ? { boundedReflection } : {}),
    ...(patchRecipes !== undefined ? { patchRecipes } : {}),
    ...(loraEscalation !== undefined ? { loraEscalation } : {}),
    ...(goldenGateCmd !== undefined ? { goldenGateCmd } : {}),
    ...(scorerExecutablePaths !== undefined ? { scorerExecutablePaths } : {})
  }
}

const deserializeLoraEscalation = (
  persisted: RsiPersistedLoraEscalationSpec | undefined
): RsiLoraEscalationConfig | undefined => {
  if (!persisted) return undefined
  const { checkerScorecardOverrides, adapterBytes, ...rest } = persisted
  const decodedBytes: Uint8Array | string | undefined =
    typeof adapterBytes === "string" && adapterBytes.startsWith("base64:")
      ? new Uint8Array(Buffer.from(adapterBytes.slice("base64:".length), "base64"))
      : adapterBytes
  return {
    ...rest,
    ...(decodedBytes !== undefined ? { adapterBytes: decodedBytes } : {}),
    ...(checkerScorecardOverrides !== undefined
      ? { checkerScorecardOverrides: checkerScorecardOverrides as CheckerScorecardInput }
      : {})
  }
}

export const reconstructTargetConfigFromLoopRecord = (
  rec: StoredRsiLoopRecord
): RsiLoopShiftTargetConfig => {
  const persisted = rec.autonomousMutatorSpec
  const hydratedLora = deserializeLoraEscalation(persisted?.loraEscalation)
  return {
    ...(typeof rec.workspaceDir === "string" && rec.workspaceDir.trim().length > 0
      ? { workspaceDir: rec.workspaceDir.trim() }
      : {}),
    ...(typeof rec.conversationId === "string" && rec.conversationId.trim().length > 0
      ? { conversationId: rec.conversationId.trim() }
      : {}),
    ...(persisted?.goldenGateCmd !== undefined ? { goldenGateCmd: persisted.goldenGateCmd } : {}),
    ...(persisted?.scorerExecutablePaths !== undefined
      ? { scorerExecutablePaths: persisted.scorerExecutablePaths }
      : {}),
    ...(persisted?.reanchorPolicy !== undefined ? { reanchor: persisted.reanchorPolicy } : {}),
    ...(persisted?.boundedReflection !== undefined
      ? { boundedReflection: persisted.boundedReflection }
      : {}),
    ...(persisted?.patchRecipes !== undefined && persisted.patchRecipes.length > 0
      ? { candidateRecipes: persisted.patchRecipes }
      : {}),
    ...(hydratedLora !== undefined ? { loraEscalation: hydratedLora } : {})
  }
}

export const toRuntimeLoraEscalation = deserializeLoraEscalation

// ---------------------------------------------------------------------------
// Extracted Loop Bootstrap & Calibration Helpers (keeps `RsiLoopService.ts` < 1,450 lines)
// ---------------------------------------------------------------------------

export const createJudgeServiceAccountEffect = (params: {
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
  readonly ownerCaller: ActionCallerContext
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly slug: string
}) =>
  Effect.gen(function* () {
    const judgeAllowedActions = [
      "openagents.docs.catalog_read",
      "openagents.file.read",
      "openagents.file.write",
      "openagents.file.stat",
      "openagents.rsi.evaluate_rung",
      "openagents.rsi.status",
      "openagents.database.query",
      "openagents.database.execute"
    ]
    const saRes = yield* params.callAction(
      params.ownerCaller,
      params.scope,
      params.scopeId,
      "openagents.service_account.create",
      {
        display_name: `rsi:${params.slug}:judge`,
        description: `Blind Judge principal holding exclusive protected read grant on Confirm & Vault splits for ${params.slug}`,
        max_effect: "write",
        allowed_actions: judgeAllowedActions,
        allowed_tags: [`rsi:${params.slug}`, `rsi:${params.slug}:holdout`]
      }
    )
    return {
      judgePrincipalId: String(asRecord(saRes["service_account"])["id"] ?? ""),
      judgeAllowedActions
    }
  })

export const writeBenchmarkSplitsToWorkspaceEffect = (params: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
  readonly makeServiceAccountCaller: (
    principalId: string,
    label: string,
    origin?: string
  ) => ActionCallerContext
  readonly ownerCaller: ActionCallerContext
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly slug: string
  readonly judgePrincipalId: string
  readonly bundle: SynthesizedBenchmarkBundle
}) =>
  Effect.gen(function* () {
    const { actionInvoke, callAction, ownerCaller, scope, scopeId, slug, judgePrincipalId, bundle } =
      params
    const nowMs = yield* Clock.currentTimeMillis
    const devPath = `/workspace/rsi/${slug}/splits/dev.json`
    const confirmPath = `/workspace/rsi/${slug}/splits/confirm.json`
    const vaultPath = `/workspace/rsi/${slug}/splits/vault.json`

    const devText = canonicalJsonString(bundle.splits.dev)
    const confirmText = canonicalJsonString(bundle.splits.confirm)
    const devSplitSha256 = sha256Hex(devText)
    const confirmSplitSha256 = sha256Hex(confirmText)

    const devWrite = yield* callAction(ownerCaller, scope, scopeId, "openagents.file.write", {
      path: devPath,
      visibility: "workspace",
      content_type: "application/json; charset=utf-8",
      text: devText
    })
    const devFileId = String(asRecord(devWrite["file"])["file_id"] ?? "")

    const judgeCaller = params.makeServiceAccountCaller(
      judgePrincipalId,
      `rsi:${slug}:judge`,
      ownerCaller.origin
    )
    const confirmWrite = yield* callAction(judgeCaller, scope, scopeId, "openagents.file.write", {
      path: confirmPath,
      visibility: "protected",
      content_type: "application/json; charset=utf-8",
      text: confirmText
    })
    const confirmFileId = String(asRecord(confirmWrite["file"])["file_id"] ?? "")

    const vaultWrite = yield* callAction(judgeCaller, scope, scopeId, "openagents.file.write", {
      path: vaultPath,
      visibility: "protected",
      content_type: "application/json; charset=utf-8",
      text: canonicalJsonString(bundle.splits.vault)
    })
    const vaultFileId = String(asRecord(vaultWrite["file"])["file_id"] ?? "")

    actionInvoke.registerWorkspaceResourceForListing({
      id: confirmFileId,
      resourceType: "file",
      scope,
      scopeId,
      displayName: confirmPath,
      visibility: "protected",
      ownerAccountId: ownerCaller.accountId,
      configuration: { path: confirmPath, split: "confirm", benchmark_id: bundle.benchmarkId },
      createdAtMs: nowMs
    })
    actionInvoke.registerWorkspaceResourceForListing({
      id: vaultFileId,
      resourceType: "file",
      scope,
      scopeId,
      displayName: vaultPath,
      visibility: "protected",
      ownerAccountId: ownerCaller.accountId,
      configuration: { path: vaultPath, split: "vault", benchmark_id: bundle.benchmarkId },
      createdAtMs: nowMs
    })

    yield* callAction(ownerCaller, scope, scopeId, "openagents.tag.assign", {
      tag: `rsi:${slug}:holdout`,
      targets: [
        { resource_type: "file", resource_id: confirmFileId },
        { resource_type: "file", resource_id: vaultFileId }
      ]
    })

    return {
      devPath,
      devFileId,
      devSplitSha256,
      confirmPath,
      confirmFileId,
      confirmSplitSha256,
      vaultPath,
      vaultFileId
    }
  })

export const buildSimulatedCalibrateScorerRunner = (
  simObj: unknown
): RsiScorerRunnerApi | undefined => {
  if (!simObj || typeof simObj !== "object" || Array.isArray(simObj)) return undefined
  const sim = simObj as Record<string, unknown>
  const nullPassed = Boolean(sim["null_passed"] ?? sim["nullPassed"] ?? false)
  const nullScoreBps = Math.max(
    0,
    Math.trunc(pickNumber(sim, "null_score_bps", "nullScoreBps") ?? (nullPassed ? 10_000 : 0))
  )
  const brokenGoldenCaught = Boolean(
    sim["broken_golden_caught"] ?? sim["brokenGoldenCaught"] ?? !nullPassed
  )
  const trialScores = Array.isArray(sim["trial_scores_bps"] ?? sim["trialScoresBps"])
    ? ((sim["trial_scores_bps"] ?? sim["trialScoresBps"]) as Array<unknown>)
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.trunc(n))
    : [5_000, 5_020, 4_980]
  const trialCostMicros = Math.max(
    0,
    Math.trunc(pickNumber(sim, "trial_cost_usd_micros", "trialCostUsdMicros") ?? 25_000)
  )
  const harnessErrors = Math.max(
    0,
    Math.trunc(pickNumber(sim, "harness_errors", "harnessErrors") ?? 0)
  )
  return {
    runProbe: (req: RsiScorerProbeRequest): Effect.Effect<RsiScorerProbeResult> =>
      Effect.succeed(
        req.probeMode === "null_probe"
          ? {
              exitCode: nullPassed ? 0 : 1,
              passed: nullPassed,
              scoreBps: nullScoreBps,
              goldenRegressed: false,
              harnessErrors,
              metrics: {},
              durationMs: 12,
              costUsdMicros: trialCostMicros
            }
          : req.probeMode === "broken_golden_probe"
            ? {
                exitCode: brokenGoldenCaught ? 1 : 0,
                passed: !brokenGoldenCaught,
                scoreBps: nullScoreBps,
                goldenRegressed: brokenGoldenCaught,
                harnessErrors,
                metrics: {},
                durationMs: 12,
                costUsdMicros: trialCostMicros
              }
              : {
                exitCode: harnessErrors > 0 ? 2 : 0,
                passed: harnessErrors === 0,
                scoreBps: trialScores[req.trialIndex % Math.max(1, trialScores.length)] ?? 5_000,
                goldenRegressed: false,
                harnessErrors,
                metrics: {},
                durationMs: 20,
                costUsdMicros: trialCostMicros
              }
      )
  }
}

export const synthesizeRsiBenchmarkWorkspaceEffect = (params: {
  readonly caller: ActionCallerContext
  readonly input: Readonly<Record<string, unknown>>
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly actionInvoke: ActionInvokeServiceApi
  readonly benchmarkSynthesizer: RsiBenchmarkSynthesizerApi
  readonly bundlesCacheRef: Ref.Ref<ReadonlyMap<string, SynthesizedBenchmarkBundle>>
  readonly saveSynthesizedMeta: (key: string, meta: StoredSynthesizedBenchmarkMeta) => void
  readonly makeOwnerCaller: (ownerAccountId: string, origin?: string) => ActionCallerContext
  readonly makeServiceAccountCaller: (
    principalId: string,
    label: string,
    origin?: string
  ) => ActionCallerContext
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
}) =>
  Effect.gen(function* () {
    const { caller, input, scope, scopeId } = params
    const parsedReq = parseSynthesizeBenchmarkInput(input)
    if (!parsedReq) {
      return yield* new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message:
          "Unsupported or missing 'template' for openagents.rsi.synthesize_benchmark (expected T1_repo_performance..T6_custom_scorer)."
      })
    }

    const bundle = yield* params.benchmarkSynthesizer.synthesizeBenchmark(parsedReq).pipe(
      Effect.mapError(
        (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
      )
    )
    yield* Ref.update(params.bundlesCacheRef, (prev) => {
      const next = new Map(prev)
      next.set(bundle.benchmarkId, bundle)
      return next
    })

    const ownerCaller = params.makeOwnerCaller(caller.accountId, caller.origin)
    const { judgePrincipalId } = yield* createJudgeServiceAccountEffect({
      callAction: params.callAction,
      ownerCaller,
      scope,
      scopeId,
      slug: bundle.slug
    })
    const splitFiles = yield* writeBenchmarkSplitsToWorkspaceEffect({
      actionInvoke: params.actionInvoke,
      callAction: params.callAction,
      makeServiceAccountCaller: params.makeServiceAccountCaller,
      ownerCaller,
      scope,
      scopeId,
      slug: bundle.slug,
      judgePrincipalId,
      bundle
    })

    yield* params.callAction(ownerCaller, scope, scopeId, "openagents.policy.grant_protected", {
      resource_type: "file",
      resource_id: splitFiles.confirmFileId,
      assignee_principal_id: judgePrincipalId
    })
    yield* params.callAction(ownerCaller, scope, scopeId, "openagents.policy.grant_protected", {
      resource_type: "file",
      resource_id: splitFiles.vaultFileId,
      assignee_principal_id: judgePrincipalId
    })

    const nowMs = yield* Clock.currentTimeMillis
    params.saveSynthesizedMeta(`${scope}:${scopeId}:${bundle.benchmarkId}`, {
      benchmarkId: bundle.benchmarkId,
      scope,
      scopeId,
      slug: bundle.slug,
      ownerAccountId: caller.accountId,
      judgePrincipalId,
      ...splitFiles,
      synthesizedBundle: bundle,
      createdAtMs: nowMs
    })

    return {
      benchmark_id: bundle.benchmarkId,
      slug: bundle.slug,
      template: bundle.template,
      target_kind: bundle.targetKind,
      recommended_levers: bundle.recommendedLevers,
      contract: bundle.contract,
      sanitization: bundle.sanitization,
      splits: {
        dev_path: splitFiles.devPath,
        dev_file_id: splitFiles.devFileId,
        confirm_path: splitFiles.confirmPath,
        confirm_file_id: splitFiles.confirmFileId,
        vault_path: splitFiles.vaultPath,
        vault_file_id: splitFiles.vaultFileId,
        canary_case_ids: bundle.splits.canaryCaseIds
      }
    }
  })

const parseMineBenchmarkInput = (
  input: Readonly<Record<string, unknown>>
): MineBenchmarkRequest | null => {
  const rawSource = pickString(input, "source", "mine_source", "mineSource")?.toLowerCase()
  const slug = pickString(input, "slug")
  const confirmTrialsPerCase = pickNumber(input, "confirm_trials_per_case", "confirmTrialsPerCase")
  const secretModeRaw = pickString(asRecord(input["sanitization"]), "secretMode", "secret_mode")
  const sanitization: { readonly secretMode: "fail_closed" | "redact" } | undefined =
    secretModeRaw === "redact"
      ? { secretMode: "redact" }
      : secretModeRaw === "fail_closed"
        ? { secretMode: "fail_closed" }
        : undefined

  if (rawSource === "git") {
    const repoDir = pickString(input, "repo_dir", "repoDir", "workspace_dir", "workspaceDir") ?? ""
    return {
      source: "git",
      repoDir,
      repoSlug: pickString(input, "repo_slug", "repoSlug"),
      slug,
      maxCommits: pickNumber(input, "max_commits", "maxCommits"),
      minRecords: pickNumber(input, "min_records", "minRecords"),
      testCommand: pickString(input, "test_command", "testCommand"),
      confirmTrialsPerCase,
      sanitization
    }
  }
  if (rawSource === "atif") {
    const rawPaths = input["atif_paths"] ?? input["atifPaths"]
    const singlePath = pickString(input, "atif_path", "atifPath")
    const atifPaths = Array.isArray(rawPaths)
      ? rawPaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : singlePath
        ? [singlePath]
        : undefined
    return {
      source: "atif",
      slug,
      atifPaths,
      atifJsonlText: pickString(input, "atif_jsonl_text", "atifJsonlText", "text"),
      scorerCommand: pickString(input, "scorer_command", "scorerCommand"),
      confirmTrialsPerCase,
      sanitization
    }
  }
  if (rawSource === "support") {
    const tplRaw = pickString(input, "target_template", "targetTemplate", "template")
    const targetTemplate =
      tplRaw === "T4_company_operator" ? "T4_company_operator" : "T3_support_ops"
    return {
      source: "support",
      slug,
      targetTemplate,
      workspaceId: pickString(input, "workspace_id", "workspaceId"),
      exportPath: pickString(input, "export_path", "exportPath", "path"),
      exportText: pickString(input, "export_text", "exportText", "text"),
      strictTemporalCheck: pickBoolean(input, "strict_temporal_check", "strictTemporalCheck"),
      confirmTrialsPerCase,
      sanitization
    }
  }
  return null
}

export const mineRsiBenchmarkWorkspaceEffect = (params: {
  readonly caller: ActionCallerContext
  readonly input: Readonly<Record<string, unknown>>
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly actionInvoke: ActionInvokeServiceApi
  readonly benchmarkSynthesizer: RsiBenchmarkSynthesizerApi
  readonly bundlesCacheRef: Ref.Ref<ReadonlyMap<string, SynthesizedBenchmarkBundle>>
  readonly saveSynthesizedMeta: (key: string, meta: StoredSynthesizedBenchmarkMeta) => void
  readonly makeOwnerCaller: (ownerAccountId: string, origin?: string) => ActionCallerContext
  readonly makeServiceAccountCaller: (
    principalId: string,
    label: string,
    origin?: string
  ) => ActionCallerContext
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
}) =>
  Effect.gen(function* () {
    const { caller, input, scope, scopeId } = params
    const parsedReq = parseMineBenchmarkInput(input)
    if (!parsedReq) {
      return yield* new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message:
          "Unsupported or missing 'source' for openagents.rsi.mine_benchmark (expected 'git', 'atif', or 'support')."
      })
    }

    const mined = yield* params.benchmarkSynthesizer.mineBenchmark(parsedReq).pipe(
      Effect.mapError(
        (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
      )
    )
    const { bundle } = mined

    yield* Ref.update(params.bundlesCacheRef, (prev) => {
      const next = new Map(prev)
      next.set(bundle.benchmarkId, bundle)
      return next
    })

    const ownerCaller = params.makeOwnerCaller(caller.accountId, caller.origin)
    const { judgePrincipalId } = yield* createJudgeServiceAccountEffect({
      callAction: params.callAction,
      ownerCaller,
      scope,
      scopeId,
      slug: bundle.slug
    })
    const splitFiles = yield* writeBenchmarkSplitsToWorkspaceEffect({
      actionInvoke: params.actionInvoke,
      callAction: params.callAction,
      makeServiceAccountCaller: params.makeServiceAccountCaller,
      ownerCaller,
      scope,
      scopeId,
      slug: bundle.slug,
      judgePrincipalId,
      bundle
    })

    yield* params.callAction(ownerCaller, scope, scopeId, "openagents.policy.grant_protected", {
      resource_type: "file",
      resource_id: splitFiles.confirmFileId,
      assignee_principal_id: judgePrincipalId
    })
    yield* params.callAction(ownerCaller, scope, scopeId, "openagents.policy.grant_protected", {
      resource_type: "file",
      resource_id: splitFiles.vaultFileId,
      assignee_principal_id: judgePrincipalId
    })

    const nowMs = yield* Clock.currentTimeMillis
    params.saveSynthesizedMeta(`${scope}:${scopeId}:${bundle.benchmarkId}`, {
      benchmarkId: bundle.benchmarkId,
      scope,
      scopeId,
      slug: bundle.slug,
      ownerAccountId: caller.accountId,
      judgePrincipalId,
      ...splitFiles,
      synthesizedBundle: bundle,
      createdAtMs: nowMs
    })

    return {
      benchmark_id: bundle.benchmarkId,
      source: mined.source,
      mined_record_count: mined.minedRecordCount,
      ...(mined.detectedTestCommand !== undefined
        ? { detected_test_command: mined.detectedTestCommand }
        : {}),
      slug: bundle.slug,
      template: bundle.template,
      target_kind: bundle.targetKind,
      recommended_levers: bundle.recommendedLevers,
      contract: bundle.contract,
      sanitization: bundle.sanitization,
      splits: {
        dev_path: splitFiles.devPath,
        dev_file_id: splitFiles.devFileId,
        confirm_path: splitFiles.confirmPath,
        confirm_file_id: splitFiles.confirmFileId,
        vault_path: splitFiles.vaultPath,
        vault_file_id: splitFiles.vaultFileId,
        canary_case_ids: bundle.splits.canaryCaseIds
      }
    }
  })
