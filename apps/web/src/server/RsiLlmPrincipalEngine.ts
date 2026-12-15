/**
 * OpenAgents RSI-as-a-Service (`#14717` / `RSI-W3`) — `RsiLlmPrincipalEngine`.
 *
 * Implements the four-principal non-colluding LLM engine (`docs/rsi/MASTER_SPEC.md` §3.2)
 * over OpenAgents' 4-Plane Fleet (`PQ4A` + `DeepSeek V4.1 Flash 1214`):
 * - `P1` Explorer (`PQ4A`): autopsies failed `Dev` cases, `lessons.md`, and `rsi_dead_ends`
 *   with `0` access to sealed `Confirm`/`Vault` holdouts.
 * - `P2` Proposer (`PQ4A` on `L-A`/`L-B`; escalates to `openagents/psionic-deepseek-v41-1214`
 *   on `L-C`/`L-E` and plateaus, or `openagents/pq4a-confidential` on `confidential_silicon`):
 *   inspects allowed workspace files via `readWorkspaceFileAsProposer` (`403` on holdouts)
 *   and emits single-causal file mutations.
 * - `P3` Blind Judge: screens Rung 1 `Canary` with `PQ4A` and evaluates Rung 3 sealed `Confirm`
 *   `ABBA` pairs using the opposite model family (`Qwen4 != DeepSeek-V4.1`) to prevent
 *   self-preference bias.
 * - `P4` Two-Hop Release Refinery: executes unprivileged Hop-1 `goldenGateCmd`, runs cold
 *   cross-family LLM diff review (`reviewerFamily !== authorFamily`), and commits a real
 *   git branch `rsi/<slug>/<claimId>` in git-backed workspaces (plus optional GitHub PR).
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `process.env`, `0` raw `fetch`, `0` `fs.*Sync`,
 * `0` `console.*`, `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`, `0` `JSON.parse`).
 */
import { spawn } from "node:child_process"
import {
  Config,
  Context,
  Duration,
  Effect,
  type FileSystem,
  Layer,
  Option,
  type Path,
  Redacted,
  Schema
} from "effect"
import { ApiHttpClient } from "@openagentsinc/shared/effect-http-client.ts"
import {
  admitRsiCandidateMutation,
  resolveRsiConfidentialityModelPolicy,
  RsiFailureCode,
  type RsiInferencePrincipalKind,
  type RsiInferenceUsageStep,
  RsiLeverKind,
  type RsiLoopSpec
} from "@openagentsinc/shared/rsi-service.ts"
import { normalizeChatCompletionsUrl, parseFleetModelFamily } from "./lib/inferenceUpstreamDispatch.ts"
import type { RsiSynthesizedCase } from "./RsiBenchmarkSynthesizer.ts"
import type { RsiLlmRubricJudgeHook } from "./RsiManagedTemplateScorer.ts"
import { RsiShiftMutationError } from "./rsiShiftMutators.ts"

export type RsiModelFamily = "qwen4" | "deepseek_v41"

export class RsiLlmEngineError extends Schema.TaggedError<RsiLlmEngineError>()(
  "RsiLlmEngineError",
  {
    code: Schema.Literals([
      "llm_not_configured",
      "llm_upstream_failed",
      "llm_invalid_json",
      "cross_family_collusion_refused",
      "git_delivery_failed"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

export interface RsiChatCompletionRequest {
  readonly principal: RsiInferencePrincipalKind
  readonly model: string
  readonly systemPrompt: string
  readonly userPrompt: string
  readonly maxTokens?: number | undefined
  readonly timeoutMs?: number | undefined
}

export interface RsiChatCompletionResponse {
  readonly model: string
  readonly content: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
}

export type RsiCompletionTransport = (
  req: RsiChatCompletionRequest
) => Effect.Effect<RsiChatCompletionResponse, RsiLlmEngineError>

export interface RsiExplorerAutopsyResult {
  readonly failureCode: typeof RsiFailureCode.Type
  readonly firstBadSeq: number
  readonly hypothesisSummary: string
  readonly targetRelPaths: ReadonlyArray<string>
  readonly recommendedLever: typeof RsiLeverKind.Type
  readonly explorerModel: string
  readonly usageStep: RsiInferenceUsageStep
}

export interface RsiProposerFileEdit {
  readonly relPath: string
  readonly content: string
}

export interface RsiProposerMutationResult {
  readonly authorModel: string
  readonly authorFamily: RsiModelFamily
  readonly lever: typeof RsiLeverKind.Type
  readonly hypothesisSummary: string
  readonly signatureKey: string
  readonly edits: ReadonlyArray<RsiProposerFileEdit>
  readonly efficiencyGainBps: number
  readonly optimizerId: "bounded_reflection.v1" | "workspace_patch_recipe.v1"
  readonly usageStep: RsiInferenceUsageStep
}

export interface RsiRefineryReviewInput {
  readonly loopSpec: RsiLoopSpec
  readonly claimId: string
  readonly lever: typeof RsiLeverKind.Type
  readonly hypothesisSummary: string
  readonly authorModel: string
  readonly touchedPaths: ReadonlyArray<string>
  readonly unifiedDiffSummary: string
  readonly forbiddenPathGlobs: ReadonlyArray<string>
  readonly workspaceDir?: string | undefined
  readonly explicitReviewerModelOverride?: string | undefined
  readonly githubRepo?: string | undefined
}

export interface RsiRefineryDeliveryResult {
  readonly approved: boolean
  readonly authorModel: string
  readonly authorFamily: RsiModelFamily
  readonly reviewerModel: string
  readonly reviewerFamily: RsiModelFamily
  readonly crossFamilyVerified: boolean
  readonly rationale: string
  readonly gitBranch: string | null
  readonly gitCommitSha: string | null
  readonly pullRequestUrl: string | null
  readonly usageStep: RsiInferenceUsageStep
}

export interface RsiLlmPrincipalEngineApi {
  readonly enabled: boolean
  readonly hasDeepSeekEndpoint: boolean
  readonly autopsyFailures: (params: {
    readonly loopSpec: RsiLoopSpec
    readonly devCases: ReadonlyArray<RsiSynthesizedCase>
    readonly lessonsMarkdown: string
    readonly deadEndRows: ReadonlyArray<Readonly<Record<string, unknown>>>
    readonly workspaceCandidateRelPaths: ReadonlyArray<string>
  }) => Effect.Effect<RsiExplorerAutopsyResult, RsiLlmEngineError>
  readonly proposeMutation: (params: {
    readonly loopSpec: RsiLoopSpec
    readonly selectedLever: typeof RsiLeverKind.Type
    readonly autopsy: {
      readonly failureCode: typeof RsiFailureCode.Type | null
      readonly firstBadSeq: number
      readonly hypothesisSummary?: string | undefined
      readonly targetRelPaths?: ReadonlyArray<string> | undefined
    }
    readonly plateauStreak: number
    readonly devCases: ReadonlyArray<RsiSynthesizedCase>
    readonly lessonsMarkdown: string
    readonly deadEndSignatures: ReadonlySet<string>
    readonly defaultTargetRelPath: string
    readonly discoveredWorkspaceRelPaths?: ReadonlyArray<string> | undefined
    readonly workspaceDir?: string | null | undefined
    readonly fs?: FileSystem.FileSystem | undefined
    readonly pathSvc?: Path.Path | undefined
    readonly extraForbiddenGlobs?: ReadonlyArray<string> | undefined
    readonly readWorkspaceFileAsProposer: (
      path: string,
      fileId?: string
    ) => Effect.Effect<string, RsiShiftMutationError>
  }) => Effect.Effect<RsiProposerMutationResult, RsiLlmEngineError | RsiShiftMutationError>
  readonly makeRubricJudgeHook: (params: {
    readonly loopSpec: RsiLoopSpec
    readonly phase: "canary_or_dev" | "confirm_abba"
    readonly authorFamily: RsiModelFamily
  }) => RsiLlmRubricJudgeHook
  readonly reviewAndDeliverPromotion: (
    fs: FileSystem.FileSystem,
    pathSvc: Path.Path,
    input: RsiRefineryReviewInput
  ) => Effect.Effect<RsiRefineryDeliveryResult, RsiLlmEngineError>
}

// ---------------------------------------------------------------------------
// Wire & LLM Output Schemas (`Schema.fromJsonString`, `0` `JSON.parse`)
// ---------------------------------------------------------------------------

const OpenAiChatResponseSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.optional(
        Schema.Struct({
          content: Schema.NullOr(Schema.String)
        })
      )
    })
  ),
  usage: Schema.optional(
    Schema.Struct({
      prompt_tokens: Schema.optional(Schema.Number),
      completion_tokens: Schema.optional(Schema.Number),
      prompt_tokens_details: Schema.optional(
        Schema.Struct({
          cached_tokens: Schema.optional(Schema.Number)
        })
      )
    })
  )
})

const VALID_FAILURE_CODES: ReadonlyArray<RsiFailureCode> = [
  "F1_PREMISE_DRIFT",
  "F2_BLIND_MUTATION",
  "F3_EXACT_CALC_CFG",
  "F4_TOOL_GRAMMAR_TRUNC",
  "F5_EPOCH_MEMORY_LOSS",
  "F6_PREMATURE_FINISH",
  "F7_DEAD_END_THRASH",
  "F8_THINKING_TIMEOUT_BURN",
  "F9_DOMAIN_TOOLCHAIN_GAP",
  "F10_INFRA_ENV_FAULT"
]

const normalizeFailureCode = (raw: string): RsiFailureCode => {
  const upper = raw.trim().toUpperCase()
  const exact = VALID_FAILURE_CODES.find((c) => c === upper)
  if (exact) return exact
  const prefix = VALID_FAILURE_CODES.find(
    (c) => upper.startsWith(`${c.split("_")[0]}_`) || upper === c.split("_")[0]
  )
  return prefix ?? "F3_EXACT_CALC_CFG"
}

const ExplorerAutopsyPayloadSchema = Schema.Struct({
  failure_code: Schema.String,
  first_bad_seq: Schema.optional(Schema.Number),
  hypothesis_summary: Schema.String,
  target_rel_paths: Schema.optional(Schema.Array(Schema.String)),
  recommended_lever: Schema.optional(Schema.String)
})

const ProposerEditItemSchema = Schema.Struct({
  rel_path: Schema.String,
  content: Schema.optional(Schema.String),
  search_replace: Schema.optional(
    Schema.Struct({
      find: Schema.String,
      replace: Schema.String
    })
  )
})

const ProposerPayloadSchema = Schema.Struct({
  hypothesis_summary: Schema.optional(Schema.String),
  signature_key: Schema.optional(Schema.String),
  efficiency_gain_bps: Schema.optional(Schema.Number),
  probe_paths: Schema.optional(Schema.Array(Schema.String)),
  edits: Schema.Array(ProposerEditItemSchema)
})

const JudgeRubricPayloadSchema = Schema.Struct({
  score_bps: Schema.Number,
  rationale: Schema.optional(Schema.String)
})

const RefineryReviewPayloadSchema = Schema.Struct({
  approved: Schema.Boolean,
  rationale: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String)
})

const GitHubPrResponseSchema = Schema.Struct({
  html_url: Schema.optional(Schema.String)
})

const decodeOpenAiChatResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OpenAiChatResponseSchema)
)
const decodeExplorerAutopsy = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ExplorerAutopsyPayloadSchema)
)
const decodeProposerPayload = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ProposerPayloadSchema)
)
const decodeJudgeRubric = Schema.decodeUnknownEffect(
  Schema.fromJsonString(JudgeRubricPayloadSchema)
)
const decodeRefineryReview = Schema.decodeUnknownEffect(
  Schema.fromJsonString(RefineryReviewPayloadSchema)
)
const decodeGitHubPrResponseOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(GitHubPrResponseSchema)
)

/**
 * Strips `<think>...</think>` blocks and markdown code fences so structured JSON
 * responses from both `PQ4A` and `DeepSeek V4.1 Flash 1214` decode reliably.
 */
export const extractCleanJsonObjectText = (rawContent: string): string => {
  const withoutClosedThink = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, "").trim()
  const withoutThink = withoutClosedThink.replace(/^<think>[\s\S]*$/i, "").trim()
  const fenced = withoutThink.startsWith("```")
    ? /^```(?:json)?\s*([\s\S]*?)```\s*$/i.exec(withoutThink)
    : null
  const candidate = (fenced ? fenced[1]! : withoutThink).trim()
  const firstBrace = candidate.indexOf("{")
  const lastBrace = candidate.lastIndexOf("}")
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1)
  }
  return candidate
}

export const resolveRsiModelFamily = (model: string): RsiModelFamily => {
  const fam = parseFleetModelFamily(model)
  return fam === "deepseek_v41" ? "deepseek_v41" : "qwen4"
}

export const selectCrossFamilyPartnerModel = (params: {
  readonly loopSpec: RsiLoopSpec
  readonly authorFamily: RsiModelFamily
  readonly hasDeepSeekEndpoint: boolean
}): { readonly model: string; readonly family: RsiModelFamily } => {
  const policy = resolveRsiConfidentialityModelPolicy(params.loopSpec.confidentialityTier)
  if (!policy.allowPlane2NonTee) {
    return {
      model: policy.refineryReviewModel,
      family: resolveRsiModelFamily(policy.refineryReviewModel)
    }
  }
  if (params.authorFamily === "qwen4" && params.hasDeepSeekEndpoint) {
    return { model: "openagents/psionic-deepseek-v41-1214", family: "deepseek_v41" }
  }
  return { model: "openagents/pq4a", family: "qwen4" }
}

interface BoundedGitCommandResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const runGitSubprocess = (
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs = 15_000
): Effect.Effect<BoundedGitCommandResult> =>
  Effect.callback<BoundedGitCommandResult, never>((resume) => {
    let settled = false
    let stdout = ""
    let stderr = ""
    const child = spawn("git", [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < 65_536) stdout += chunk
    })
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 65_536) stderr += chunk
    })
    child.on("error", (err) => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: 127, stdout, stderr: err.message }))
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      resume(Effect.succeed({ exitCode: code ?? 1, stdout, stderr }))
    })
    return Effect.sync(() => {
      if (!settled && !child.killed) {
        settled = true
        child.kill("SIGKILL")
      }
    })
  }).pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.map((opt) =>
      Option.isSome(opt) ? opt.value : { exitCode: 124, stdout: "", stderr: "git_timeout" }
    )
  )

// ---------------------------------------------------------------------------
// Effect Config Resolution (`0` `process.env`)
// ---------------------------------------------------------------------------

interface RsiLlmEnvConfigValues {
  readonly gatewayUrl: Option.Option<string>
  readonly gatewayApiKey: Option.Option<Redacted.Redacted<string>>
  readonly confQwen4Url: Option.Option<string>
  readonly confQwen4Token: Option.Option<Redacted.Redacted<string>>
  readonly tpuUsUrl: Option.Option<string>
  readonly tpuToken: Option.Option<Redacted.Redacted<string>>
  readonly tpuDeepSeekUrl: Option.Option<string>
  readonly tpuDeepSeekToken: Option.Option<Redacted.Redacted<string>>
  readonly githubToken: Option.Option<Redacted.Redacted<string>>
  readonly timeoutMs: number
}

const RsiLlmEnvConfig: Config.Config<RsiLlmEnvConfigValues> = Config.all({
  gatewayUrl: Config.option(
    Config.String("OA_RSI_GATEWAY_URL").pipe(Config.orElse(() => Config.String("OPENAGENTS_API_BASE_URL")))
  ),
  gatewayApiKey: Config.option(
    Config.Redacted("OA_RSI_API_KEY").pipe(Config.orElse(() => Config.Redacted("OPENAGENTS_API_KEY")))
  ),
  confQwen4Url: Config.option(Config.String("OA_CONFIDENTIAL_QWEN4_URL")),
  confQwen4Token: Config.option(Config.Redacted("OA_CONFIDENTIAL_QWEN4_TOKEN")),
  tpuUsUrl: Config.option(Config.String("OA_TPU_US_URL")),
  tpuToken: Config.option(Config.Redacted("OA_TPU_TOKEN")),
  tpuDeepSeekUrl: Config.option(Config.String("OA_TPU_DEEPSEEK_URL")),
  tpuDeepSeekToken: Config.option(Config.Redacted("OA_TPU_DEEPSEEK_TOKEN")),
  githubToken: Config.option(Config.Redacted("GITHUB_TOKEN")),
  timeoutMs: Config.Int("OA_RSI_LLM_TIMEOUT_MS").pipe(Config.orElse(() => Config.succeed(45_000)))
})

const emptyEnvConfig = (): RsiLlmEnvConfigValues => ({
  gatewayUrl: Option.none(),
  gatewayApiKey: Option.none(),
  confQwen4Url: Option.none(),
  confQwen4Token: Option.none(),
  tpuUsUrl: Option.none(),
  tpuToken: Option.none(),
  tpuDeepSeekUrl: Option.none(),
  tpuDeepSeekToken: Option.none(),
  githubToken: Option.none(),
  timeoutMs: 45_000
})

const resolveEndpointForModel = (
  cfg: RsiLlmEnvConfigValues,
  model: string
): { readonly url: string; readonly bearer: string | null; readonly upstreamModel: string } | null => {
  if (Option.isSome(cfg.gatewayUrl) && cfg.gatewayUrl.value.trim().length > 0) {
    return {
      url: normalizeChatCompletionsUrl(cfg.gatewayUrl.value.trim()),
      bearer: Option.isSome(cfg.gatewayApiKey)
        ? Redacted.value(cfg.gatewayApiKey.value).trim()
        : null,
      upstreamModel: model
    }
  }
  const fam = resolveRsiModelFamily(model)
  if (fam === "deepseek_v41") {
    if (Option.isSome(cfg.tpuDeepSeekUrl) && cfg.tpuDeepSeekUrl.value.trim().length > 0) {
      const tok = Option.isSome(cfg.tpuDeepSeekToken)
        ? Redacted.value(cfg.tpuDeepSeekToken.value).trim()
        : Option.isSome(cfg.tpuToken)
          ? Redacted.value(cfg.tpuToken.value).trim()
          : ""
      return {
        url: normalizeChatCompletionsUrl(cfg.tpuDeepSeekUrl.value.trim()),
        bearer: tok.length > 0 ? tok : null,
        upstreamModel: "deepseek-v4.1-flash-1214"
      }
    }
    return null
  }
  const wantsConf = model.includes("confidential") || model.includes("@tier:tee")
  if (!wantsConf && Option.isSome(cfg.tpuUsUrl) && cfg.tpuUsUrl.value.trim().length > 0) {
    const tok = Option.isSome(cfg.tpuToken) ? Redacted.value(cfg.tpuToken.value).trim() : ""
    return {
      url: normalizeChatCompletionsUrl(cfg.tpuUsUrl.value.trim()),
      bearer: tok.length > 0 ? tok : null,
      upstreamModel: "qwen4-35b-a3b"
    }
  }
  if (Option.isSome(cfg.confQwen4Url) && cfg.confQwen4Url.value.trim().length > 0) {
    const tok = Option.isSome(cfg.confQwen4Token)
      ? Redacted.value(cfg.confQwen4Token.value).trim()
      : ""
    return {
      url: normalizeChatCompletionsUrl(cfg.confQwen4Url.value.trim()),
      bearer: tok.length > 0 ? tok : null,
      upstreamModel: "qwen4-35b-a3b"
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Core Engine Constructor (`fromCompletionTransport` & `HttpLive`)
// ---------------------------------------------------------------------------

export const makeRsiLlmPrincipalEngineFromTransport = (options: {
  readonly enabled: boolean
  readonly hasDeepSeekEndpoint: boolean
  readonly transport: RsiCompletionTransport
  readonly http?: typeof ApiHttpClient.Service | undefined
  readonly githubToken?: string | undefined
}): RsiLlmPrincipalEngineApi => {
  const { enabled, hasDeepSeekEndpoint, transport } = options

  const autopsyFailures: RsiLlmPrincipalEngineApi["autopsyFailures"] = Effect.fn(
    "RsiLlmPrincipalEngine.autopsyFailures"
  )(function* (params) {
    const policy = resolveRsiConfidentialityModelPolicy(params.loopSpec.confidentialityTier)
    const explorerModel = policy.explorerModel
    const extractDevExpectedHint = (c: RsiSynthesizedCase): string | undefined => {
      const vp = c.verifierPayload
      const raw = vp["verifiedResolution"] ?? vp["expectedOutput"] ?? vp["expected"]
      return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined
    }
    const sampleDev = params.devCases.slice(0, 8).map((c) => {
      const exp = extractDevExpectedHint(c)
      return {
        caseId: c.caseId,
        category: c.category,
        prompt: c.prompt.slice(0, 360),
        ...(exp !== undefined ? { expectedOutput: exp.slice(0, 240) } : {})
      }
    })
    const deadEndSummary = params.deadEndRows.slice(0, 8).map((r) => ({
      signature: r["signature"],
      lever: r["lever"],
      failure_code: r["failure_code"],
      reason: r["reason_text"]
    }))

    const systemPrompt = [
      "You are Principal P1 (Autopsist / Explorer) of OpenAgents RSI-as-a-Service.",
      "Inspect ONLY the Dev split cases, lessons.md, and falsified dead-ends.",
      `Classify the dominant failure mode into one of [${VALID_FAILURE_CODES.join(", ")}],`,
      "identify first_bad_seq (>= 1), recommend an allowed lever, and output strict JSON:",
      '{"failure_code":"F3_EXACT_CALC_CFG","first_bad_seq":1,"hypothesis_summary":"...","target_rel_paths":["..."],"recommended_lever":"L-C_repo_code_harness"}'
    ].join(" ")

    const userPrompt = [
      `Loop: ${params.loopSpec.slug}`,
      `Goal: ${params.loopSpec.goalStatement}`,
      `Target kind: ${params.loopSpec.targetKind}`,
      `Allowed levers: ${JSON.stringify(params.loopSpec.allowedLevers)}`,
      `Candidate workspace files: ${JSON.stringify(params.workspaceCandidateRelPaths)}`,
      params.lessonsMarkdown.trim().length > 0
        ? `Lessons excerpt:\n${params.lessonsMarkdown.slice(0, 1_400)}`
        : "",
      deadEndSummary.length > 0 ? `Falsified dead-ends: ${JSON.stringify(deadEndSummary)}` : "",
      `Dev split cases:\n${sampleDev.map((c) => `- [${c.caseId}] (${c.category}): ${c.prompt}${c.expectedOutput ? ` -> expected: ${c.expectedOutput}` : ""}`).join("\n")}`,
      'Return JSON: {"failure_code":"F3_EXACT_CALC_CFG","first_bad_seq":1,"hypothesis_summary":"...","target_rel_paths":["..."],"recommended_lever":"L-C_repo_code_harness"}'
    ]
      .filter((s) => s.length > 0)
      .join("\n\n")

    const completion = yield* transport({
      principal: "P1_explorer",
      model: explorerModel,
      systemPrompt,
      userPrompt,
      maxTokens: 1_024
    })
    const cleaned = extractCleanJsonObjectText(completion.content)
    const decoded = yield* decodeExplorerAutopsy(cleaned).pipe(
      Effect.mapError(
        (err) =>
          new RsiLlmEngineError({
            code: "llm_invalid_json",
            status: 422,
            message: `P1 Explorer (${explorerModel}) returned malformed autopsy JSON: ${String(err)}`
          })
      )
    )
    const recommendedLever =
      decoded.recommended_lever !== undefined &&
      (params.loopSpec.allowedLevers as ReadonlyArray<string>).includes(decoded.recommended_lever)
        ? (decoded.recommended_lever as RsiLeverKind)
        : (params.loopSpec.allowedLevers[0] ?? "L-A_prompt_context")

    return {
      failureCode: normalizeFailureCode(decoded.failure_code),
      firstBadSeq: Math.max(1, Math.trunc(decoded.first_bad_seq ?? 1)),
      hypothesisSummary: decoded.hypothesis_summary.trim(),
      targetRelPaths:
        decoded.target_rel_paths && decoded.target_rel_paths.length > 0
          ? decoded.target_rel_paths
          : params.workspaceCandidateRelPaths.slice(0, 2),
      recommendedLever,
      explorerModel,
      usageStep: {
        principal: "P1_explorer",
        model: explorerModel,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
        ...(completion.cachedInputTokens !== undefined
          ? { cachedInputTokens: completion.cachedInputTokens }
          : {})
      }
    }
  })

  const proposeMutation: RsiLlmPrincipalEngineApi["proposeMutation"] = Effect.fn(
    "RsiLlmPrincipalEngine.proposeMutation"
  )(function* (params) {
    const policy = resolveRsiConfidentialityModelPolicy(params.loopSpec.confidentialityTier)
    const needsDeepModel =
      params.selectedLever === "L-C_repo_code_harness" ||
      params.selectedLever === "L-E_exact_authority_core" ||
      params.plateauStreak >= 1
    const authorModel =
      needsDeepModel && (hasDeepSeekEndpoint || !policy.allowPlane2NonTee)
        ? policy.proposerDeepModel
        : policy.proposerFastModel
    const authorFamily = resolveRsiModelFamily(authorModel)

    const candidatePaths = [
      ...new Set(
        [
          ...(params.autopsy.targetRelPaths ?? []).slice(0, 3),
          params.defaultTargetRelPath,
          ...(params.discoveredWorkspaceRelPaths ?? []).slice(0, 4)
        ]
          .map((p) => p.trim().replace(/^\.\//, ""))
          .filter((p) => p.length > 0)
      )
    ].slice(0, 5)

    const forbiddenGlobs = [
      ...params.loopSpec.benchmark.forbiddenPathGlobs,
      ...(params.extraForbiddenGlobs ?? [])
    ]
    const readSafeProposerFile = (
      targetPath: string
    ): Effect.Effect<string, RsiShiftMutationError> =>
      Effect.gen(function* () {
        const trimmed = targetPath.trim()
        if (trimmed.startsWith("/workspace/")) {
          return yield* params.readWorkspaceFileAsProposer(trimmed)
        }
        const check = admitRsiCandidateMutation({
          lever: params.selectedLever,
          touchedPaths: [trimmed],
          forbiddenPathGlobs: forbiddenGlobs
        })
        if (!check.admitted) {
          return yield* new RsiShiftMutationError({
            code:
              check.reason === "holdout_boundary_violated"
                ? "holdout_boundary_violated"
                : "forbidden_path_modified",
            status: 403,
            message: `Proposer read denied (${check.reason}) on "${trimmed}".`,
            attemptedPaths: [trimmed]
          })
        }
        if (params.workspaceDir && params.fs && params.pathSvc) {
          const abs = params.pathSvc.resolve(params.workspaceDir, trimmed)
          const root = params.pathSvc.resolve(params.workspaceDir)
          if (abs !== root && abs.startsWith(`${root}${params.pathSvc.sep}`)) {
            return yield* params.fs.readFileString(abs).pipe(Effect.orElseSucceed(() => ""))
          }
        }
        return ""
      })

    const currentFiles: Record<string, string> = {}
    for (const rel of candidatePaths) {
      const text = yield* readSafeProposerFile(rel).pipe(
        Effect.catchTag("RsiShiftMutationError", (err) =>
          err.code === "holdout_boundary_violated" ? Effect.fail(err) : Effect.succeed("")
        )
      )
      currentFiles[rel] = text.slice(0, 8_000)
    }

    const systemPrompt = [
      "You are Principal P2 (Proposer / Builder) of OpenAgents RSI-as-a-Service.",
      "Propose a single-causal mutation grounded in P1's autopsy that avoids all dead_end_signatures",
      "and never touches forbidden_path_globs or sealed Confirm/Vault splits.",
      "Output a JSON object with keys hypothesis_summary, signature_key, efficiency_gain_bps, and edits (non-empty array of { rel_path, content } containing the complete updated file text)."
    ].join(" ")

    const fileSections = Object.entries(currentFiles).map(
      ([relPath, text]) => `Current file \`${relPath}\`:\n\`\`\`\n${text}\n\`\`\``
    )
    const devSamplesText = params.devCases
      .slice(0, 6)
      .map((c) => {
        const vp = c.verifierPayload
        const raw = vp["verifiedResolution"] ?? vp["expectedOutput"] ?? vp["expected"]
        const exp = typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined
        return `- [${c.caseId}] (${c.category}): ${c.prompt.slice(0, 300)}${exp ? ` -> expected: ${exp.slice(0, 180)}` : ""}`
      })
      .join("\n")

    const userPrompt = [
      `Loop: ${params.loopSpec.slug}`,
      `Goal: ${params.loopSpec.goalStatement}`,
      `Selected lever: ${params.selectedLever}`,
      `Autopsy (${params.autopsy.failureCode}): ${params.autopsy.hypothesisSummary ?? "Fix failing Dev split cases."}`,
      `Forbidden path globs (DO NOT TOUCH): ${JSON.stringify(forbiddenGlobs)}`,
      params.deadEndSignatures.size > 0
        ? `Falsified dead-end signatures (AVOID): ${JSON.stringify([...params.deadEndSignatures].slice(0, 16))}`
        : "",
      params.lessonsMarkdown.trim().length > 0
        ? `Lessons excerpt:\n${params.lessonsMarkdown.slice(0, 1_200)}`
        : "",
      devSamplesText.length > 0 ? `Dev split cases:\n${devSamplesText}` : "",
      ...fileSections,
      'Return JSON: {"hypothesis_summary":"...","signature_key":"...","efficiency_gain_bps":0,"edits":[{"rel_path":"...","content":"..."}]}'
    ]
      .filter((section) => section.length > 0)
      .join("\n\n")

    const completion = yield* transport({
      principal: "P2_proposer",
      model: authorModel,
      systemPrompt,
      userPrompt,
      maxTokens: 4_096
    })
    const cleaned = extractCleanJsonObjectText(completion.content)
    const decoded = yield* decodeProposerPayload(cleaned).pipe(
      Effect.mapError(
        (err) =>
          new RsiLlmEngineError({
            code: "llm_invalid_json",
            status: 422,
            message: `P2 Proposer (${authorModel}) returned malformed edit JSON: ${String(err)} [preview=${JSON.stringify(completion.content.slice(0, 180))}]`
          })
      )
    )

    // Enforce 403 holdout guard on any paths the Proposer model attempted to probe
    for (const probePath of decoded.probe_paths ?? []) {
      yield* readSafeProposerFile(probePath)
    }

    const materializedEdits: Array<RsiProposerFileEdit> = []
    for (const ed of decoded.edits) {
      let nextContent = ed.content ?? ""
      if (ed.content === undefined && ed.search_replace !== undefined) {
        const prior =
          currentFiles[ed.rel_path] ??
          (yield* readSafeProposerFile(ed.rel_path).pipe(
            Effect.catchTag("RsiShiftMutationError", (err) =>
              err.code === "holdout_boundary_violated" ? Effect.fail(err) : Effect.succeed("")
            )
          ))
        nextContent = prior.replace(ed.search_replace.find, ed.search_replace.replace)
      }
      const cleanRelPath = ed.rel_path.trim().replace(/^\.\//, "")
      materializedEdits.push({ relPath: cleanRelPath, content: nextContent })
    }
    if (materializedEdits.length === 0) {
      return yield* new RsiLlmEngineError({
        code: "llm_invalid_json",
        status: 422,
        message: `P2 Proposer (${authorModel}) returned zero file edits.`
      })
    }

    const optimizerId =
      params.selectedLever === "L-C_repo_code_harness" ||
      params.selectedLever === "L-E_exact_authority_core"
        ? "workspace_patch_recipe.v1"
        : "bounded_reflection.v1"

    const hypothesisSummary = (
      decoded.hypothesis_summary ??
      params.autopsy.hypothesisSummary ??
      `Single-causal ${params.selectedLever} edit on ${materializedEdits.map((e) => e.relPath).join(",")}`
    ).trim()

    return {
      authorModel,
      authorFamily,
      lever: params.selectedLever,
      hypothesisSummary,
      signatureKey:
        decoded.signature_key?.trim() ||
        `${params.selectedLever}:${authorModel}:${hypothesisSummary}`,
      edits: materializedEdits,
      efficiencyGainBps: Math.max(0, Math.trunc(decoded.efficiency_gain_bps ?? 0)),
      optimizerId,
      usageStep: {
        principal: "P2_proposer",
        model: authorModel,
        inputTokens: completion.inputTokens,
        outputTokens: completion.outputTokens,
        ...(completion.cachedInputTokens !== undefined
          ? { cachedInputTokens: completion.cachedInputTokens }
          : {})
      }
    }
  })

  const makeRubricJudgeHook: RsiLlmPrincipalEngineApi["makeRubricJudgeHook"] = (params) => {
    const policy = resolveRsiConfidentialityModelPolicy(params.loopSpec.confidentialityTier)
    const judgeTarget =
      params.phase === "confirm_abba"
        ? selectCrossFamilyPartnerModel({
            loopSpec: params.loopSpec,
            authorFamily: params.authorFamily,
            hasDeepSeekEndpoint
          })
        : { model: policy.explorerModel, family: resolveRsiModelFamily(policy.explorerModel) }

    return {
      scoreCaseRubricBps: ({ slug, scorerKind, benchCase, candidateArtifactText }) =>
        Effect.gen(function* () {
          if (!enabled) return null
          const completionOpt = yield* transport({
            principal: "P3_judge",
            model: judgeTarget.model,
            systemPrompt: [
              `You are Principal P3 (Blind Judge, model=${judgeTarget.model}) grading ${scorerKind} case "${benchCase.caseId}".`,
              "Score candidate artifact quality against verifier ground truth on 0..10000 bps.",
              'Output strict JSON: {"score_bps":8500,"rationale":"..."}'
            ].join(" "),
            userPrompt: JSON.stringify({
              slug,
              case_id: benchCase.caseId,
              category: benchCase.category,
              prompt: benchCase.prompt,
              verifier_ground_truth: benchCase.verifierPayload,
              candidate_artifact: candidateArtifactText.slice(0, 6_000)
            }),
            maxTokens: 256
          }).pipe(Effect.option)

          if (Option.isNone(completionOpt)) return null
          const parsedOpt = yield* decodeJudgeRubric(
            extractCleanJsonObjectText(completionOpt.value.content)
          ).pipe(Effect.option)
          if (Option.isNone(parsedOpt)) return null
          const clamped = Math.max(0, Math.min(10_000, Math.round(parsedOpt.value.score_bps)))
          const usageStep: RsiInferenceUsageStep = {
            principal: "P3_judge",
            model: judgeTarget.model,
            inputTokens: completionOpt.value.inputTokens,
            outputTokens: completionOpt.value.outputTokens,
            ...(completionOpt.value.cachedInputTokens !== undefined
              ? { cachedInputTokens: completionOpt.value.cachedInputTokens }
              : {})
          }
          return {
            scoreBps: clamped,
            costUsdMicros: 0,
            usageStep
          }
        })
    }
  }

  const reviewAndDeliverPromotion: RsiLlmPrincipalEngineApi["reviewAndDeliverPromotion"] =
    Effect.fn("RsiLlmPrincipalEngine.reviewAndDeliverPromotion")(function* (fs, pathSvc, input) {
      const policy = resolveRsiConfidentialityModelPolicy(input.loopSpec.confidentialityTier)
      const authorFamily = resolveRsiModelFamily(input.authorModel)
      const partner = selectCrossFamilyPartnerModel({
        loopSpec: input.loopSpec,
        authorFamily,
        hasDeepSeekEndpoint
      })
      const reviewerModel = input.explicitReviewerModelOverride ?? partner.model
      const reviewerFamily = resolveRsiModelFamily(reviewerModel)
      const requiresCrossFamily = policy.allowPlane2NonTee && hasDeepSeekEndpoint

      if (requiresCrossFamily && reviewerFamily === authorFamily) {
        return yield* new RsiLlmEngineError({
          code: "cross_family_collusion_refused",
          status: 409,
          message: `Refinery Hop-2 cross-family non-collusion violated: reviewerModel="${reviewerModel}" (${reviewerFamily}) matches authorModel="${input.authorModel}" (${authorFamily}).`
        })
      }

      const completion = yield* transport({
        principal: "P4_refinery",
        model: reviewerModel,
        systemPrompt: [
          `You are Principal P4 (Release Refinery Hop-2 Independent Reviewer, model=${reviewerModel}).`,
          "Audit the candidate diff for benchmark hardcoding, forbidden path tampering, secret leaks, or regressions.",
          'Output a JSON object: {"approved":true,"rationale":"..."}'
        ].join(" "),
        userPrompt: [
          `Loop: ${input.loopSpec.slug} (claim ${input.claimId})`,
          `Lever: ${input.lever} | Author model: ${input.authorModel}`,
          `Hypothesis: ${input.hypothesisSummary}`,
          `Touched paths: ${JSON.stringify(input.touchedPaths)}`,
          `Forbidden path globs: ${JSON.stringify(input.forbiddenPathGlobs)}`,
          `Unified diff:\n\`\`\`diff\n${input.unifiedDiffSummary.slice(0, 6_000)}\n\`\`\``,
          'Return JSON: {"approved":true,"rationale":"..."}'
        ].join("\n\n"),
        maxTokens: 1_024
      })

      const decoded = yield* decodeRefineryReview(
        extractCleanJsonObjectText(completion.content)
      ).pipe(
        Effect.mapError(
          (err) =>
            new RsiLlmEngineError({
              code: "llm_invalid_json",
              status: 422,
              message: `P4 Refinery (${reviewerModel}) returned malformed review JSON: ${String(err)}`
            })
        )
      )

      let gitBranch: string | null = null
      let gitCommitSha: string | null = null
      let pullRequestUrl: string | null = null

      if (decoded.approved && input.workspaceDir && input.workspaceDir.trim().length > 0) {
        const hasGit = yield* fs
          .exists(pathSvc.join(input.workspaceDir, ".git"))
          .pipe(Effect.orElseSucceed(() => false))
        if (hasGit) {
          const branchName = `rsi/${input.loopSpec.slug}/${input.claimId}`
          const prevBranchRes = yield* runGitSubprocess(input.workspaceDir, [
            "rev-parse",
            "--abbrev-ref",
            "HEAD"
          ])
          const baseBranch = prevBranchRes.stdout.trim() || "main"
          const checkoutRes = yield* runGitSubprocess(input.workspaceDir, [
            "checkout",
            "-B",
            branchName
          ])
          if (checkoutRes.exitCode === 0) {
            for (const p of input.touchedPaths) {
              yield* runGitSubprocess(input.workspaceDir, ["add", "--", p])
            }
            const statusRes = yield* runGitSubprocess(input.workspaceDir, [
              "status",
              "--porcelain"
            ])
            if (statusRes.stdout.trim().length > 0) {
              const commitRes = yield* runGitSubprocess(input.workspaceDir, [
                "-c",
                "user.name=OpenAgents RSI Refinery",
                "-c",
                "user.email=rsi-refinery@openagents.com",
                "commit",
                "-m",
                `feat(rsi): ${input.hypothesisSummary} (${input.claimId})`
              ])
              if (commitRes.exitCode === 0) {
                gitBranch = branchName
                const shaRes = yield* runGitSubprocess(input.workspaceDir, ["rev-parse", "HEAD"])
                if (shaRes.exitCode === 0 && shaRes.stdout.trim().length > 0) {
                  gitCommitSha = shaRes.stdout.trim()
                }
              }
            } else {
              gitBranch = branchName
            }

            if (
              gitBranch !== null &&
              input.loopSpec.promotionMode === "draft_pr_human_merge" &&
              input.githubRepo &&
              options.http &&
              options.githubToken
            ) {
              const prResOpt = yield* options.http
                .request({
                  method: "POST",
                  url: `https://api.github.com/repos/${input.githubRepo}/pulls`,
                  headers: {
                    accept: "application/vnd.github+json",
                    authorization: `Bearer ${options.githubToken}`,
                    "content-type": "application/json"
                  },
                  jsonBody: {
                    title: `[RSI] ${input.loopSpec.slug}: ${input.hypothesisSummary}`,
                    head: gitBranch,
                    base: baseBranch,
                    draft: true,
                    body: `Automated RSI promotion \`${input.claimId}\`\n- Author: \`${input.authorModel}\`\n- Reviewer: \`${reviewerModel}\`\n- Rationale: ${decoded.rationale}`
                  },
                  timeoutMs: 15_000,
                  retries: 0
                })
                .pipe(Effect.option)
              if (Option.isSome(prResOpt) && prResOpt.value.ok) {
                const parsedPr = decodeGitHubPrResponseOption(prResOpt.value.text)
                if (Option.isSome(parsedPr) && parsedPr.value.html_url) {
                  pullRequestUrl = parsedPr.value.html_url
                }
              }
            }
          }
        }
      }

      return {
        approved: decoded.approved,
        authorModel: input.authorModel,
        authorFamily,
        reviewerModel,
        reviewerFamily,
        crossFamilyVerified: requiresCrossFamily ? reviewerFamily !== authorFamily : true,
        rationale: (decoded.rationale ?? decoded.summary ?? "Reviewed by Release Refinery.").trim(),
        gitBranch,
        gitCommitSha,
        pullRequestUrl,
        usageStep: {
          principal: "P4_refinery",
          model: reviewerModel,
          inputTokens: completion.inputTokens,
          outputTokens: completion.outputTokens,
          ...(completion.cachedInputTokens !== undefined
            ? { cachedInputTokens: completion.cachedInputTokens }
            : {})
        }
      }
    })

  return {
    enabled,
    hasDeepSeekEndpoint,
    autopsyFailures,
    proposeMutation,
    makeRubricJudgeHook,
    reviewAndDeliverPromotion
  }
}

export class RsiLlmPrincipalEngine extends Context.Service<
  RsiLlmPrincipalEngine,
  RsiLlmPrincipalEngineApi
>()("openagents/RsiLlmPrincipalEngine") {
  static readonly DeterministicFallback: Layer.Layer<RsiLlmPrincipalEngine> = Layer.succeed(
    RsiLlmPrincipalEngine,
    makeRsiLlmPrincipalEngineFromTransport({
      enabled: false,
      hasDeepSeekEndpoint: false,
      transport: () =>
        Effect.fail(
          new RsiLlmEngineError({
            code: "llm_not_configured",
            status: 503,
            message: "RsiLlmPrincipalEngine is running in deterministic offline fallback mode."
          })
        )
    })
  )

  static readonly fromCompletionTransport = (params: {
    readonly transport: RsiCompletionTransport
    readonly hasDeepSeekEndpoint?: boolean | undefined
    readonly http?: typeof ApiHttpClient.Service | undefined
    readonly githubToken?: string | undefined
  }): Layer.Layer<RsiLlmPrincipalEngine> =>
    Layer.succeed(
      RsiLlmPrincipalEngine,
      makeRsiLlmPrincipalEngineFromTransport({
        enabled: true,
        hasDeepSeekEndpoint: params.hasDeepSeekEndpoint ?? true,
        transport: params.transport,
        http: params.http,
        githubToken: params.githubToken
      })
    )

  static readonly HttpLive: Layer.Layer<RsiLlmPrincipalEngine, never, ApiHttpClient> =
    Layer.effect(
      RsiLlmPrincipalEngine,
      Effect.gen(function* () {
        const http = yield* ApiHttpClient
        const cfg = yield* RsiLlmEnvConfig.pipe(Effect.orElseSucceed(emptyEnvConfig))

        const hasAnyQwen4 =
          Option.isSome(cfg.gatewayUrl) ||
          Option.isSome(cfg.confQwen4Url) ||
          Option.isSome(cfg.tpuUsUrl)
        const hasDeepSeek =
          Option.isSome(cfg.gatewayUrl) || Option.isSome(cfg.tpuDeepSeekUrl)

        const transport: RsiCompletionTransport = Effect.fn("RsiLlmPrincipalEngine.httpTransport")(
          function* (req) {
            const endpoint = resolveEndpointForModel(cfg, req.model)
            if (!endpoint) {
              return yield* new RsiLlmEngineError({
                code: "llm_not_configured",
                status: 503,
                message: `No Psionic upstream endpoint configured for RSI principal ${req.principal} (${req.model}).`
              })
            }
            const headers: Record<string, string> = {
              "content-type": "application/json",
              "x-oa-rsi-principal": req.principal,
              "x-oa-priority": "P3_offline_eval_rsi"
            }
            if (endpoint.bearer) {
              headers["authorization"] = `Bearer ${endpoint.bearer}`
            }
            const isGatewayEndpoint =
              Option.isSome(cfg.gatewayUrl) && cfg.gatewayUrl.value.trim().length > 0

            const res = yield* http
              .request({
                method: "POST",
                url: endpoint.url,
                headers,
                jsonBody: {
                  model: endpoint.upstreamModel,
                  temperature: 0.2,
                  max_tokens: req.maxTokens ?? (req.principal === "P2_proposer" ? 4_096 : 1_536),
                  ...(isGatewayEndpoint ? { priority: "P3_offline_eval_rsi" } : {}),
                  messages: [
                    { role: "system", content: req.systemPrompt },
                    { role: "user", content: req.userPrompt }
                  ]
                },
                timeoutMs: req.timeoutMs ?? cfg.timeoutMs,
                retries: 1
              })
              .pipe(
                Effect.mapError(
                  (err) =>
                    new RsiLlmEngineError({
                      code: "llm_upstream_failed",
                      status: err.status ?? 502,
                      message: `RSI ${req.principal} (${req.model}) HTTP error: ${err.message}`
                    })
                )
              )

            if (!res.ok) {
              return yield* new RsiLlmEngineError({
                code: "llm_upstream_failed",
                status: res.status,
                message: `RSI ${req.principal} (${req.model}) failed with HTTP ${res.status}: ${res.text.slice(0, 240)}`
              })
            }

            const parsed = yield* decodeOpenAiChatResponse(res.text).pipe(
              Effect.mapError(
                (err) =>
                  new RsiLlmEngineError({
                    code: "llm_invalid_json",
                    status: 502,
                    message: `RSI ${req.principal} (${req.model}) invalid OpenAI completion envelope: ${String(err)}`
                  })
              )
            )
            const content = parsed.choices[0]?.message?.content ?? ""
            const inp = Math.max(0, Math.trunc(parsed.usage?.prompt_tokens ?? 0))
            const out = Math.max(0, Math.trunc(parsed.usage?.completion_tokens ?? 0))
            const cached = parsed.usage?.prompt_tokens_details?.cached_tokens
            return {
              model: req.model,
              content,
              inputTokens: inp > 0 ? inp : Math.max(32, Math.ceil((req.systemPrompt.length + req.userPrompt.length) / 4)),
              outputTokens: out > 0 ? out : Math.max(8, Math.ceil(content.length / 4)),
              ...(cached !== undefined && cached > 0 ? { cachedInputTokens: Math.trunc(cached) } : {})
            }
          }
        )

        return makeRsiLlmPrincipalEngineFromTransport({
          enabled: hasAnyQwen4,
          hasDeepSeekEndpoint: hasDeepSeek,
          transport,
          http,
          githubToken: Option.isSome(cfg.githubToken)
            ? Redacted.value(cfg.githubToken.value).trim()
            : undefined
        })
      })
    )
}
