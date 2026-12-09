// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q D7 Native dspy.Flex Compiled Step-Algebra Executor & Pre-Turn-1 LoRA/Class-E Dispatcher, #14611)
/**
 * Native `dspy.Flex` Equivalent — Compiled Four-Kind Step-Algebra Graph Executor &
 * Pre-Turn-1 LoRA/Class-E Dispatcher (`packages/agent/src/q/stepAlgebraDispatcher.ts`).
 *
 * Implements GitHub Issue #14611 (D7; `docs/research/dspy-jev/README.md` §4B P4,
 * `docs/agent-q/symbolic-reasoning-lessons.md` §3 Contract 2):
 *
 * 1. `dispatchPreTurn1(workloadFingerprint, catalog, judgmentBackend)`:
 *    - Executes a single pre-Turn-1 System One `Judgment` pass (`0` generative tokens,
 *      `0` tools, `0` KV/GDN prefix invalidations) to select
 *      `(activeLoraId, activeClassESet, thinkingCapBudget)`.
 *    - Verifies signed `NIP-OPT` receipts (`verifyNipOptRecord`), optional Rank-8 adapter
 *      digests (`verifyAndHotswapLoraAdapter`), attention-only LoRA invariants
 *      (`hasMoeLora === false`, `fastMoeOk === true`, `qwen4_lora_load_file()` metadata),
 *      and thinking cap bounds `[64, 4096]`.
 *
 * 2. `executeStepAlgebraGraph(graph, input, handlers)`:
 *    - Fails closed on any invalid graph (`validateStepAlgebraGraph`) or invalid
 *      `PreTurn1DispatchPlanV1` (`validatePreTurn1DispatchPlan`).
 *    - Executes compiled `Judgment -> Operation/Class-E -> Controller -> Session` DAGs
 *      with calibrated confidence-threshold `DecisionBlock` edges, real `QClassEModuleRegistry`
 *      exact cores, runtime defense-in-depth policy walls, `prefixInvalidations === 0`,
 *      and latency/cost telemetry vs. an always-`Session` baseline.
 */
import { Data, Effect, Schema } from "effect"
import {
  isValidNonZeroSha256Hex,
  SURGERY_DEFAULT_TARGET_ALLOWLIST
} from "@openagentsinc/shared/behavioral-surgery"
import {
  applyDecisionBlock,
  createJudgmentAdapter,
  type DecisionBlock,
  type DecisionSignature,
  type JudgmentBackendProvider,
  type JudgmentEvaluationResult
} from "@openagentsinc/shared/decision-settings"
import { utf8Compare } from "@openagentsinc/shared/sha256"
import {
  PRE_TURN1_DISPATCH_SCHEMA_ID,
  PreTurn1DispatchPlanV1,
  type PreTurn1DispatchPlanCandidate,
  SA_THINKING_CAP_MAX_TOKENS,
  SA_THINKING_CAP_MIN_TOKENS,
  STEP_ALGEBRA_GRAPH_SCHEMA_ID,
  type StepAlgebraEdge,
  type StepAlgebraGraphV1,
  type StepAlgebraNode,
  type StepAlgebraValidationIssue,
  type StepNodeKind,
  validatePreTurn1DispatchPlan,
  validateStepAlgebraGraph
} from "@openagentsinc/shared/step-algebra"
import { QClassEModuleRegistry } from "./classE/classERouter.ts"
import { type NipOptRecordV1, verifyNipOptRecord } from "./evolution/pqcPylonAndNipOpt.ts"
import {
  type Rank8LoraAdapter,
  verifyAndHotswapLoraAdapter
} from "./lora/rank8LoraAndQuarantine.ts"
import type { QClassEExecReceipt, QClassEExecutorApi } from "./seams.ts"

// ---------------------------------------------------------------------------
// Typed Fail-Closed Errors
// ---------------------------------------------------------------------------

export type StepAlgebraDispatchErrorCode =
  | "NONZERO_PREFIX_INVALIDATIONS"
  | "EMPTY_CATALOG_PROFILES"
  | "JUDGMENT_FAILED"
  | "UNKNOWN_PROFILE"
  | "UNKNOWN_LORA"
  | "LORA_HAS_MOE_LORA"
  | "INVALID_LORA_ALLOWLIST"
  | "BASE_MODEL_SHA_MISMATCH"
  | "MISSING_NIP_OPT_RECEIPT"
  | "INVALID_NIP_OPT_RECEIPT"
  | "NIP_OPT_LORA_DIGEST_MISMATCH"
  | "RANK8_ADAPTER_VERIFICATION_FAILED"
  | "THINKING_CAP_OUT_OF_BOUNDS"
  | "DISPATCH_PLAN_POLICY_REJECTED"

export class StepAlgebraDispatchError extends Data.TaggedError("StepAlgebraDispatchError")<{
  readonly code: StepAlgebraDispatchErrorCode
  readonly message: string
  readonly details: ReadonlyArray<string>
}> {
  constructor(
    codeOrProps:
      | StepAlgebraDispatchErrorCode
      | {
          readonly code: StepAlgebraDispatchErrorCode
          readonly message: string
          readonly details?: ReadonlyArray<string>
        },
    message?: string,
    details: ReadonlyArray<string> = []
  ) {
    if (typeof codeOrProps === "string") {
      super({ code: codeOrProps, message: message ?? codeOrProps, details })
    } else {
      super({
        code: codeOrProps.code,
        message: codeOrProps.message,
        details: codeOrProps.details ?? []
      })
    }
  }
}

export type StepAlgebraExecutionErrorCode =
  | "INVALID_GRAPH"
  | "INVALID_DISPATCH_PLAN"
  | "MISSING_HANDLER"
  | "JUDGMENT_POLICY_VIOLATION"
  | "UNGUARDED_SESSION_MUTATION"
  | "NONZERO_PREFIX_INVALIDATION"
  | "STEP_LIMIT_EXCEEDED"
  | "HANDLER_FAILURE"

export class StepAlgebraExecutionError extends Data.TaggedError("StepAlgebraExecutionError")<{
  readonly code: StepAlgebraExecutionErrorCode
  readonly message: string
  readonly issues: ReadonlyArray<StepAlgebraValidationIssue>
}> {
  constructor(
    codeOrProps:
      | StepAlgebraExecutionErrorCode
      | {
          readonly code: StepAlgebraExecutionErrorCode
          readonly message: string
          readonly issues?: ReadonlyArray<StepAlgebraValidationIssue>
        },
    message?: string,
    issues: ReadonlyArray<StepAlgebraValidationIssue> = []
  ) {
    if (typeof codeOrProps === "string") {
      super({ code: codeOrProps, message: message ?? codeOrProps, issues })
    } else {
      super({
        code: codeOrProps.code,
        message: codeOrProps.message,
        issues: codeOrProps.issues ?? []
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Pre-Turn-1 LoRA / Class-E Dispatcher (`dispatchPreTurn1`)
// ---------------------------------------------------------------------------

export interface PreTurn1WorkloadFingerprint {
  readonly fingerprint: string
  readonly taskKind: string
  readonly audience: string
  readonly surface: string
  readonly estimatedPromptTokens: number
  readonly requiresExactVerification: boolean
  readonly expectedBaseModelSha256?: string | undefined
}

export interface CatalogLoraEntry {
  readonly loraId: string
  readonly adapterPath: string
  readonly adapterSha256: string
  readonly baseModelSha256: string
  readonly targetAllowlist: string
  readonly hasMoeLora: boolean
  readonly rank: number
  readonly alpha: number
  readonly nipOptReceipt?: NipOptRecordV1 | undefined
  readonly exposureContaminated?: boolean | undefined
  readonly rank8Adapter?: Rank8LoraAdapter | undefined
  readonly activeCoreModuleSha256?: string | undefined
}

export interface CatalogDispatchProfile {
  readonly profileId: string
  readonly loraId: string | null
  readonly classEModules: ReadonlyArray<string>
  readonly thinkingCapBudget: number
  readonly description?: string | undefined
}

export interface PreTurn1DispatchCatalog {
  readonly profiles: ReadonlyArray<CatalogDispatchProfile>
  readonly loras: ReadonlyArray<CatalogLoraEntry>
  readonly availableClassEModules: ReadonlyArray<string>
}

export interface DispatchPreTurn1Options {
  readonly verifyNipOptSignatures?: (digestHex: string, record: NipOptRecordV1) => boolean
  readonly decisionOverride?: DecisionBlock | undefined
  /**
   * Diagnostics/test hook: any non-zero value causes `#authority` pre-Turn-1 dispatch
   * to fail closed (`NONZERO_PREFIX_INVALIDATIONS`).
   */
  readonly observedPrefixInvalidations?: number | undefined
}

const maxProbability = (rawProbs: Readonly<Record<string, number>>): number => {
  const vals = Object.values(rawProbs).filter((v) => Number.isFinite(v))
  if (vals.length === 0) return 0
  return Math.max(...vals)
}

/**
 * Effectful Pre-Turn-1 System One Dispatcher selecting `(activeLoraId, activeClassESet, thinkingCapBudget)`
 * in a single System One `Judgment` pass before Turn 1 with zero KV/GDN prefix invalidations.
 */
export const dispatchPreTurn1Effect = (
  workloadFingerprint: PreTurn1WorkloadFingerprint,
  catalog: PreTurn1DispatchCatalog,
  judgmentBackend: JudgmentBackendProvider,
  options?: DispatchPreTurn1Options
): Effect.Effect<PreTurn1DispatchPlanV1, StepAlgebraDispatchError> =>
  Effect.gen(function* () {
    const prefixInvalidations = options?.observedPrefixInvalidations ?? 0
    if (prefixInvalidations !== 0) {
      return yield* Effect.fail(
        new StepAlgebraDispatchError(
          "NONZERO_PREFIX_INVALIDATIONS",
          `Pre-Turn-1 dispatch refuses non-zero prefix invalidations (${prefixInvalidations})`
        )
      )
    }

    if (catalog.profiles.length === 0) {
      return yield* Effect.fail(
        new StepAlgebraDispatchError(
          "EMPTY_CATALOG_PROFILES",
          "Pre-Turn-1 dispatch catalog must contain at least one candidate profile"
        )
      )
    }

    const profileOptions = catalog.profiles.map((p) => p.profileId)
    const dispatchSignature: DecisionSignature<Record<string, unknown>> = {
      question: {
        id: "q.pre_turn1.dispatch_profile",
        kind: "choice",
        instructions:
          "Select the optimal pre-Turn-1 (LoRA, Class-E core set, thinkingCapBudget) profile for the workload fingerprint.",
        inputFields: [
          "fingerprint",
          "taskKind",
          "audience",
          "surface",
          "estimatedPromptTokens",
          "requiresExactVerification"
        ],
        options: profileOptions
      }
    }

    const adapter = createJudgmentAdapter([judgmentBackend])
    const evaluation = yield* adapter
      .evaluate(
        dispatchSignature,
        {
          fingerprint: workloadFingerprint.fingerprint,
          taskKind: workloadFingerprint.taskKind,
          audience: workloadFingerprint.audience,
          surface: workloadFingerprint.surface,
          estimatedPromptTokens: workloadFingerprint.estimatedPromptTokens,
          requiresExactVerification: workloadFingerprint.requiresExactVerification
        },
        judgmentBackend.id,
        options?.decisionOverride
      )
      .pipe(
        Effect.mapError(
          (err) =>
            new StepAlgebraDispatchError(
              "JUDGMENT_FAILED",
              `Pre-Turn-1 System One judgment failed: ${err.message}`
            )
        )
      )

    const selectedProfile = catalog.profiles.find((p) => p.profileId === evaluation.decision)
    if (!selectedProfile) {
      return yield* Effect.fail(
        new StepAlgebraDispatchError(
          "UNKNOWN_PROFILE",
          `System One judgment selected unknown profile "${evaluation.decision}"`
        )
      )
    }

    if (
      !Number.isInteger(selectedProfile.thinkingCapBudget) ||
      selectedProfile.thinkingCapBudget < SA_THINKING_CAP_MIN_TOKENS ||
      selectedProfile.thinkingCapBudget > SA_THINKING_CAP_MAX_TOKENS
    ) {
      return yield* Effect.fail(
        new StepAlgebraDispatchError(
          "THINKING_CAP_OUT_OF_BOUNDS",
          `Profile "${selectedProfile.profileId}" thinkingCapBudget ${selectedProfile.thinkingCapBudget} is outside [${SA_THINKING_CAP_MIN_TOKENS}, ${SA_THINKING_CAP_MAX_TOKENS}]`
        )
      )
    }

    const availableClassE = new Set(catalog.availableClassEModules)
    const activeClassESet = selectedProfile.classEModules.filter((m) => availableClassE.has(m))

    let loraSha256: string | null = null
    let nipOptReceiptId: string | null = null
    let loraLoadMetadata: PreTurn1DispatchPlanV1["loraLoadMetadata"] = undefined

    if (selectedProfile.loraId !== null) {
      const loraEntry = catalog.loras.find((l) => l.loraId === selectedProfile.loraId)
      if (!loraEntry) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "UNKNOWN_LORA",
            `Profile "${selectedProfile.profileId}" references unknown LoRA "${selectedProfile.loraId}"`
          )
        )
      }

      // Enforce attention-only LoRA preserving `fast_moe_ok` (`hasMoeLora === false`)
      if (loraEntry.hasMoeLora) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "LORA_HAS_MOE_LORA",
            `LoRA "${loraEntry.loraId}" touches 3D MoE experts (hasMoeLora=true), breaking fast_moe_ok`
          )
        )
      }
      if (loraEntry.targetAllowlist !== SURGERY_DEFAULT_TARGET_ALLOWLIST) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "INVALID_LORA_ALLOWLIST",
            `LoRA "${loraEntry.loraId}" targetAllowlist "${loraEntry.targetAllowlist}" must be "${SURGERY_DEFAULT_TARGET_ALLOWLIST}"`
          )
        )
      }
      if (
        !isValidNonZeroSha256Hex(loraEntry.adapterSha256) ||
        !isValidNonZeroSha256Hex(loraEntry.baseModelSha256)
      ) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "INVALID_NIP_OPT_RECEIPT",
            `LoRA "${loraEntry.loraId}" has malformed adapterSha256 or baseModelSha256`
          )
        )
      }
      if (
        workloadFingerprint.expectedBaseModelSha256 !== undefined &&
        loraEntry.baseModelSha256.toLowerCase() !==
          workloadFingerprint.expectedBaseModelSha256.toLowerCase()
      ) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "BASE_MODEL_SHA_MISMATCH",
            `LoRA "${loraEntry.loraId}" baseModelSha256 does not match active base model`
          )
        )
      }

      // Verify signed NIP-OPT receipt
      if (!loraEntry.nipOptReceipt) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "MISSING_NIP_OPT_RECEIPT",
            `LoRA "${loraEntry.loraId}" lacks a signed NIP-OPT receipt`
          )
        )
      }
      if (!options?.verifyNipOptSignatures) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "INVALID_NIP_OPT_RECEIPT",
            `No NIP-OPT hybrid signature verifier supplied for LoRA "${loraEntry.loraId}"`
          )
        )
      }
      const nipCheck = verifyNipOptRecord(loraEntry.nipOptReceipt, {
        exposureContaminated: loraEntry.exposureContaminated === true,
        verifySignatures: options.verifyNipOptSignatures
      })
      if (!nipCheck.admitted) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "INVALID_NIP_OPT_RECEIPT",
            `NIP-OPT receipt "${loraEntry.nipOptReceipt.record_id}" rejected: ${nipCheck.reason}`,
            [nipCheck.reason]
          )
        )
      }
      if (
        loraEntry.nipOptReceipt.lora_sha256.toLowerCase() !== loraEntry.adapterSha256.toLowerCase()
      ) {
        return yield* Effect.fail(
          new StepAlgebraDispatchError(
            "NIP_OPT_LORA_DIGEST_MISMATCH",
            `NIP-OPT receipt lora_sha256 does not match LoRA "${loraEntry.loraId}" adapterSha256`
          )
        )
      }

      // Optional Rank-8 H2_ROUTING_ONLY adapter cryptographic pin verification
      if (loraEntry.rank8Adapter && loraEntry.activeCoreModuleSha256) {
        const swapCheck = verifyAndHotswapLoraAdapter(
          loraEntry.rank8Adapter,
          loraEntry.baseModelSha256,
          loraEntry.activeCoreModuleSha256
        )
        if (!swapCheck.ok) {
          return yield* Effect.fail(
            new StepAlgebraDispatchError(
              "RANK8_ADAPTER_VERIFICATION_FAILED",
              `Rank-8 LoRA hot-swap verification failed: ${swapCheck.status}`,
              [swapCheck.status]
            )
          )
        }
      }

      loraSha256 = loraEntry.adapterSha256.toLowerCase()
      nipOptReceiptId = loraEntry.nipOptReceipt.record_id
      loraLoadMetadata = {
        loaderApi: "qwen4_lora_load_file",
        adapterPath: loraEntry.adapterPath,
        adapterSha256: loraSha256,
        baseModelSha256: loraEntry.baseModelSha256.toLowerCase(),
        targetAllowlist: loraEntry.targetAllowlist,
        hasMoeLora: false,
        rank: loraEntry.rank,
        alpha: loraEntry.alpha
      }
    }

    const candidatePlan: PreTurn1DispatchPlanCandidate = {
      schema: PRE_TURN1_DISPATCH_SCHEMA_ID,
      version: 1,
      workloadFingerprint: workloadFingerprint.fingerprint,
      taskKind: workloadFingerprint.taskKind,
      audience: workloadFingerprint.audience,
      surface: workloadFingerprint.surface,
      activeLoraId: selectedProfile.loraId,
      loraSha256,
      activeClassESet,
      thinkingCapBudget: selectedProfile.thinkingCapBudget,
      nipOptReceiptId,
      prefixInvalidations: 0,
      fastMoeOk: true,
      ...(loraLoadMetadata !== undefined ? { loraLoadMetadata } : {}),
      judgmentBackend: evaluation.backend,
      judgmentModelIdentity: evaluation.modelIdentity,
      judgmentConfidence: maxProbability(evaluation.rawProbs),
      judgmentLatencyMs: evaluation.latencyMs
    }

    const planValidation = validatePreTurn1DispatchPlan(candidatePlan)
    if (!planValidation.valid) {
      return yield* Effect.fail(
        new StepAlgebraDispatchError(
          "DISPATCH_PLAN_POLICY_REJECTED",
          `Pre-Turn-1 dispatch plan rejected: ${planValidation.details.join("; ")}`,
          planValidation.details
        )
      )
    }

    return Schema.decodeUnknownSync(PreTurn1DispatchPlanV1)(candidatePlan)
  })

/**
 * Effect-native alias for `dispatchPreTurn1Effect` (compose inside Effect / ManagedRuntime boundaries).
 */
export const dispatchPreTurn1 = dispatchPreTurn1Effect

// ---------------------------------------------------------------------------
// Compiled Four-Kind Step-Algebra Graph Executor (`executeStepAlgebraGraph`)
// ---------------------------------------------------------------------------

export type ControllerVerdict = "allow" | "short_circuit" | "escalate" | "deny"

export interface StepExecutionContext<TInput = unknown> {
  readonly graph: StepAlgebraGraphV1
  readonly input: TInput
  readonly dispatchPlan?: PreTurn1DispatchPlanCandidate | undefined
  readonly state: Record<string, unknown>
  readonly lastJudgment?: {
    readonly nodeId: string
    readonly evaluation: JudgmentEvaluationResult
    readonly confidence: number
  } | undefined
  readonly lastOperation?: {
    readonly nodeId: string
    readonly ok: boolean
    readonly output: unknown
    readonly classEReceipt?: QClassEExecReceipt | undefined
  } | undefined
  readonly lastController?: {
    readonly nodeId: string
    readonly verdict: ControllerVerdict
    readonly reason: string
  } | undefined
}

export interface JudgmentHandlerOutput {
  readonly evaluation: JudgmentEvaluationResult
  readonly costUsd?: number | undefined
  /** Runtime policy trap indicators: any `true` causes fail-closed refusal. */
  readonly ranTools?: boolean | undefined
  readonly injectedProse?: boolean | undefined
  readonly mutatedAuthority?: boolean | undefined
}

export interface OperationHandlerOutput {
  readonly ok: boolean
  readonly output: unknown
  readonly latencyMs?: number | undefined
  readonly costUsd?: number | undefined
  readonly classEReceipt?: QClassEExecReceipt | undefined
}

export interface ControllerHandlerOutput {
  readonly verdict: ControllerVerdict
  readonly reason: string
  readonly output?: unknown
  readonly latencyMs?: number | undefined
}

export interface SessionHandlerOutput {
  readonly output: unknown
  readonly latencyMs: number
  readonly costUsd: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly prefixInvalidations?: number | undefined
}

export interface StepAlgebraExecutionHandlers<TInput = unknown> {
  readonly dispatchPlan?: PreTurn1DispatchPlanCandidate | undefined
  readonly classERegistry?: QClassEExecutorApi | undefined
  readonly runJudgment?: (
    node: StepAlgebraNode,
    ctx: StepExecutionContext<TInput>
  ) => Promise<JudgmentHandlerOutput>
  readonly runOperation?: (
    node: StepAlgebraNode,
    ctx: StepExecutionContext<TInput>
  ) => Promise<OperationHandlerOutput>
  readonly buildClassEInputs?: (
    node: StepAlgebraNode,
    ctx: StepExecutionContext<TInput>
  ) => ReadonlyArray<number> | null
  readonly runController?: (
    node: StepAlgebraNode,
    ctx: StepExecutionContext<TInput>
  ) => Promise<ControllerHandlerOutput>
  readonly runSession?: (
    node: StepAlgebraNode,
    ctx: StepExecutionContext<TInput>
  ) => Promise<SessionHandlerOutput>
}

export interface StepExecutionTraceEntry {
  readonly nodeId: string
  readonly kind: StepNodeKind
  readonly latencyMs: number
  readonly costUsd: number
  readonly promptTokens: number
  readonly completionTokens: number
  readonly decision?: string | undefined
  readonly confidence?: number | undefined
  readonly operationOk?: boolean | undefined
  readonly classEReceipt?: QClassEExecReceipt | undefined
  readonly controllerVerdict?: ControllerVerdict | undefined
}

export interface StepAlgebraExecutionTelemetry {
  readonly totalLatencyMs: number
  readonly totalCostUsd: number
  readonly totalPromptTokens: number
  readonly totalCompletionTokens: number
  readonly prefixInvalidations: number
  readonly shortCircuited: boolean
  readonly haltedByController: boolean
  readonly judgmentInvocations: number
  readonly operationInvocations: number
  readonly controllerInvocations: number
  readonly sessionInvocations: number
  readonly executedNodes: ReadonlyArray<StepExecutionTraceEntry>
}

export interface StepAlgebraExecutionResult {
  readonly ok: boolean
  readonly graphId: string
  readonly terminalNodeId: string
  readonly output: unknown
  readonly telemetry: StepAlgebraExecutionTelemetry
}

const evaluateEdgeCondition = <TInput>(
  edge: StepAlgebraEdge,
  sourceNode: StepAlgebraNode,
  ctx: StepExecutionContext<TInput>
): boolean => {
  const cond = edge.condition
  switch (cond.kind) {
    case "always":
      return true
    case "decision_threshold":
    case "decision_match": {
      const last = ctx.lastJudgment
      if (!last) return false
      if (cond.minConfidence !== undefined && last.confidence < cond.minConfidence) {
        return false
      }
      if (cond.maxConfidence !== undefined && last.confidence > cond.maxConfidence) {
        return false
      }
      let resolvedDecision = last.evaluation.decision
      if (cond.kind === "decision_threshold") {
        const block = cond.decision ?? ctx.graph.decisionSettings?.[sourceNode.id]
        const recomputed = applyDecisionBlock(last.evaluation.answer, block)
        if (recomputed === undefined) return false
        resolvedDecision = recomputed
      }
      if (cond.matchValue !== undefined) {
        return resolvedDecision === cond.matchValue
      }
      return true
    }
    case "operation_ok": {
      if (!ctx.lastOperation) return false
      const expected = cond.matchValue ?? "true"
      return String(ctx.lastOperation.ok) === expected
    }
    case "controller_verdict": {
      if (!ctx.lastController) return false
      const expected = cond.matchValue ?? "allow"
      return ctx.lastController.verdict === expected
    }
  }
}

/**
 * Effectful Compiled Four-Kind Step-Algebra Graph Executor.
 */
export const executeStepAlgebraGraphEffect = <TInput>(
  graph: StepAlgebraGraphV1,
  input: TInput,
  handlers: StepAlgebraExecutionHandlers<TInput>
): Effect.Effect<StepAlgebraExecutionResult, StepAlgebraExecutionError> =>
  Effect.gen(function* () {
    const graphValidation = validateStepAlgebraGraph(graph)
    if (!graphValidation.valid) {
      return yield* Effect.fail(
        new StepAlgebraExecutionError(
          "INVALID_GRAPH",
          `Refusing to execute invalid step-algebra graph "${graph.graphId}": ${graphValidation.issues
            .map((i) => i.code)
            .join(", ")}`,
          graphValidation.issues
        )
      )
    }

    if (handlers.dispatchPlan !== undefined) {
      const dispatchCheck = validatePreTurn1DispatchPlan(handlers.dispatchPlan)
      if (!dispatchCheck.valid) {
        return yield* Effect.fail(
          new StepAlgebraExecutionError(
            "INVALID_DISPATCH_PLAN",
            `Refusing to execute graph with invalid PreTurn1DispatchPlanV1: ${dispatchCheck.codes.join(", ")}`
          )
        )
      }
    }

    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]))
    const outgoingByFrom = new Map<string, Array<StepAlgebraEdge>>()
    for (const node of graph.nodes) {
      outgoingByFrom.set(node.id, [])
    }
    for (const edge of graph.edges) {
      outgoingByFrom.get(edge.from)?.push(edge)
    }
    for (const edges of outgoingByFrom.values()) {
      edges.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || utf8Compare(a.id, b.id))
    }

    const classERegistry: QClassEExecutorApi | undefined = handlers.classERegistry

    const state: Record<string, unknown> = {}
    let lastJudgment: StepExecutionContext<TInput>["lastJudgment"] = undefined
    let lastOperation: StepExecutionContext<TInput>["lastOperation"] = undefined
    let lastController: StepExecutionContext<TInput>["lastController"] = undefined
    let controllerGatePassed = false
    let haltedByController = false
    let prefixInvalidations = 0
    let finalOutput: unknown = undefined

    const executedNodes: Array<StepExecutionTraceEntry> = []
    let judgmentInvocations = 0
    let operationInvocations = 0
    let controllerInvocations = 0
    let sessionInvocations = 0
    let totalLatencyMs = 0
    let totalCostUsd = 0
    let totalPromptTokens = 0
    let totalCompletionTokens = 0

    let currentNodeId: string | undefined = graph.entryNodeId
    let terminalNodeId = graph.entryNodeId
    let steps = 0

    while (currentNodeId !== undefined) {
      steps += 1
      if (steps > graph.nodes.length) {
        return yield* Effect.fail(
          new StepAlgebraExecutionError(
            "STEP_LIMIT_EXCEEDED",
            `Step limit (${graph.nodes.length}) exceeded while executing "${graph.graphId}"`
          )
        )
      }

      const node = nodeById.get(currentNodeId)
      if (!node) break
      terminalNodeId = node.id

      const ctx: StepExecutionContext<TInput> = {
        graph,
        input,
        dispatchPlan: handlers.dispatchPlan,
        state,
        lastJudgment,
        lastOperation,
        lastController
      }

      if (node.kind === "Judgment") {
        if (!handlers.runJudgment) {
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "MISSING_HANDLER",
              `No runJudgment handler provided for Judgment node "${node.id}"`
            )
          )
        }
        const out = yield* Effect.tryPromise({
          try: () => handlers.runJudgment!(node, ctx),
          catch: (err) =>
            new StepAlgebraExecutionError(
              "HANDLER_FAILURE",
              `Judgment node "${node.id}" threw: ${err instanceof Error ? err.message : String(err)}`
            )
        })
        if (out.ranTools || out.injectedProse || out.mutatedAuthority) {
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "JUDGMENT_POLICY_VIOLATION",
              `Judgment node "${node.id}" attempted forbidden tools/prose/authority action at runtime`
            )
          )
        }
        const confidence = maxProbability(out.evaluation.rawProbs)
        const latencyMs = out.evaluation.latencyMs
        const costUsd = out.costUsd ?? 0
        lastJudgment = { nodeId: node.id, evaluation: out.evaluation, confidence }
        state[node.id] = { decision: out.evaluation.decision, confidence, rawProbs: out.evaluation.rawProbs }
        finalOutput = state[node.id]
        judgmentInvocations += 1
        totalLatencyMs += latencyMs
        totalCostUsd += costUsd
        executedNodes.push({
          nodeId: node.id,
          kind: "Judgment",
          latencyMs,
          costUsd,
          promptTokens: 0,
          completionTokens: 0,
          decision: out.evaluation.decision,
          confidence
        })
      } else if (node.kind === "Operation") {
        let opOut: OperationHandlerOutput
        const classEInputs =
          node.operationId && handlers.buildClassEInputs
            ? handlers.buildClassEInputs(node, ctx)
            : null

        if (node.operationId && classEInputs !== null) {
          const registry = classERegistry ?? new QClassEModuleRegistry("/nonexistent-portable-fallback")
          const receipt = yield* Effect.tryPromise({
            try: () => registry.invoke(node.operationId!, classEInputs),
            catch: (err) =>
              new StepAlgebraExecutionError(
                "HANDLER_FAILURE",
                `Class-E Operation "${node.id}" (${node.operationId}) threw: ${
                  err instanceof Error ? err.message : String(err)
                }`
              )
          })
          opOut = {
            ok: receipt.ok,
            output: {
              moduleId: receipt.moduleId,
              code: receipt.code,
              outputs: receipt.outputs,
              sha256Receipt: receipt.sha256Receipt
            },
            latencyMs: Math.max(0.01, receipt.nativeCpuMicros / 1_000),
            costUsd: 0,
            classEReceipt: receipt
          }
        } else if (handlers.runOperation) {
          opOut = yield* Effect.tryPromise({
            try: () => handlers.runOperation!(node, ctx),
            catch: (err) =>
              new StepAlgebraExecutionError(
                "HANDLER_FAILURE",
                `Operation node "${node.id}" threw: ${err instanceof Error ? err.message : String(err)}`
              )
          })
        } else {
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "MISSING_HANDLER",
              `No runOperation or Class-E input builder provided for Operation node "${node.id}"`
            )
          )
        }

        const latencyMs = opOut.latencyMs ?? 0
        const costUsd = opOut.costUsd ?? 0
        lastOperation = {
          nodeId: node.id,
          ok: opOut.ok,
          output: opOut.output,
          classEReceipt: opOut.classEReceipt
        }
        state[node.id] = opOut.output
        finalOutput = opOut.output
        operationInvocations += 1
        totalLatencyMs += latencyMs
        totalCostUsd += costUsd
        executedNodes.push({
          nodeId: node.id,
          kind: "Operation",
          latencyMs,
          costUsd,
          promptTokens: 0,
          completionTokens: 0,
          operationOk: opOut.ok,
          classEReceipt: opOut.classEReceipt
        })
      } else if (node.kind === "Controller") {
        if (!handlers.runController) {
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "MISSING_HANDLER",
              `No runController handler provided for Controller node "${node.id}"`
            )
          )
        }
        const ctrlOut = yield* Effect.tryPromise({
          try: () => handlers.runController!(node, ctx),
          catch: (err) =>
            new StepAlgebraExecutionError(
              "HANDLER_FAILURE",
              `Controller node "${node.id}" threw: ${err instanceof Error ? err.message : String(err)}`
            )
        })
        const latencyMs = ctrlOut.latencyMs ?? 0
        lastController = { nodeId: node.id, verdict: ctrlOut.verdict, reason: ctrlOut.reason }
        state[node.id] = ctrlOut
        controllerInvocations += 1
        totalLatencyMs += latencyMs
        executedNodes.push({
          nodeId: node.id,
          kind: "Controller",
          latencyMs,
          costUsd: 0,
          promptTokens: 0,
          completionTokens: 0,
          controllerVerdict: ctrlOut.verdict
        })
        if (ctrlOut.verdict === "deny") {
          haltedByController = true
          finalOutput = ctrlOut.output ?? { denied: true, reason: ctrlOut.reason }
          break
        }
        controllerGatePassed = true
        if (ctrlOut.output !== undefined) {
          finalOutput = ctrlOut.output
        }
      } else if (node.kind === "Session") {
        if ((node.runsTools || node.mutatesState === true) && !controllerGatePassed) {
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "UNGUARDED_SESSION_MUTATION",
              `Session node "${node.id}" reached without passing a live Controller gate`
            )
          )
        }
        if (!handlers.runSession) {
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "MISSING_HANDLER",
              `No runSession handler provided for Session node "${node.id}"`
            )
          )
        }
        const sessOut = yield* Effect.tryPromise({
          try: () => handlers.runSession!(node, ctx),
          catch: (err) =>
            new StepAlgebraExecutionError(
              "HANDLER_FAILURE",
              `Session node "${node.id}" threw: ${err instanceof Error ? err.message : String(err)}`
            )
        })
        const inv = sessOut.prefixInvalidations ?? 0
        if (inv !== 0) {
          prefixInvalidations += inv
          return yield* Effect.fail(
            new StepAlgebraExecutionError(
              "NONZERO_PREFIX_INVALIDATION",
              `Session node "${node.id}" caused ${inv} KV/GDN prefix invalidation(s)`
            )
          )
        }
        state[node.id] = sessOut.output
        finalOutput = sessOut.output
        sessionInvocations += 1
        totalLatencyMs += sessOut.latencyMs
        totalCostUsd += sessOut.costUsd
        totalPromptTokens += sessOut.promptTokens
        totalCompletionTokens += sessOut.completionTokens
        executedNodes.push({
          nodeId: node.id,
          kind: "Session",
          latencyMs: sessOut.latencyMs,
          costUsd: sessOut.costUsd,
          promptTokens: sessOut.promptTokens,
          completionTokens: sessOut.completionTokens
        })
      }

      // Compute next transition using updated context
      const nextCtx: StepExecutionContext<TInput> = {
        graph,
        input,
        dispatchPlan: handlers.dispatchPlan,
        state,
        lastJudgment,
        lastOperation,
        lastController
      }
      const candidates = outgoingByFrom.get(node.id) ?? []
      let nextNodeId: string | undefined = undefined
      for (const edge of candidates) {
        if (evaluateEdgeCondition(edge, node, nextCtx)) {
          nextNodeId = edge.to
          break
        }
      }
      currentNodeId = nextNodeId
    }

    return {
      ok: !haltedByController,
      graphId: graph.graphId,
      terminalNodeId,
      output: finalOutput,
      telemetry: {
        totalLatencyMs: Math.round(totalLatencyMs * 1000) / 1000,
        totalCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
        totalPromptTokens,
        totalCompletionTokens,
        prefixInvalidations,
        shortCircuited: !haltedByController && sessionInvocations === 0,
        haltedByController,
        judgmentInvocations,
        operationInvocations,
        controllerInvocations,
        sessionInvocations,
        executedNodes
      }
    }
  })

/**
 * Effect-native alias for `executeStepAlgebraGraphEffect` (compose inside Effect / ManagedRuntime boundaries).
 */
export const executeStepAlgebraGraph = executeStepAlgebraGraphEffect

// ---------------------------------------------------------------------------
// Canonical `dspy.Flex` Cascade Builder & Baseline Comparator
// ---------------------------------------------------------------------------

export const buildCompiledFlexCascadeGraph = (options?: {
  readonly graphId?: string | undefined
  readonly classEModuleId?: string | undefined
  readonly shortCircuitThreshold?: number | undefined
  readonly datasetRev?: string | undefined
}): StepAlgebraGraphV1 => {
  const threshold = options?.shortCircuitThreshold ?? 0.78
  const classEModuleId = options?.classEModuleId ?? "oa-exec-diff-verify"
  return {
    schema: STEP_ALGEBRA_GRAPH_SCHEMA_ID,
    version: 1,
    graphId: options?.graphId ?? "agent-q.flex.cascade.v1",
    description:
      "Compiled Judgment -> Class-E Operation -> Controller -> Session cascade (short-circuits high-confidence clear cases via Class-E without Session decode).",
    entryNodeId: "j_triage",
    optimizer: "step_algebra_compiler.v1",
    ...(options?.datasetRev !== undefined ? { datasetRev: options.datasetRev } : {}),
    nodes: [
      {
        id: "j_triage",
        kind: "Judgment",
        label: "System One triage confidence check",
        runsTools: false,
        injectsProse: false,
        mutatesAuthority: false,
        judgmentQuestionId: "q.flex.needs_session",
        judgmentKind: "bool",
        decisionSettingName: "judge.cascade.confidence"
      },
      {
        id: "op_class_e_verify",
        kind: "Operation",
        label: `Class-E exact core (${classEModuleId})`,
        runsTools: false,
        injectsProse: false,
        mutatesAuthority: false,
        operationId: classEModuleId,
        terminal: true
      },
      {
        id: "ctrl_session_gate",
        kind: "Controller",
        label: "#authority session mutation gate",
        runsTools: false,
        injectsProse: false,
        mutatesAuthority: true,
        controllerPolicyId: "step_algebra_policy"
      },
      {
        id: "sess_qwen4_react",
        kind: "Session",
        label: "Qwen4-35B-A3B tool-using session",
        runsTools: true,
        injectsProse: true,
        mutatesAuthority: false,
        mutatesState: true,
        sessionProfile: "qwen4-35b-a3b",
        terminal: true
      }
    ],
    edges: [
      {
        id: "e_short_circuit_class_e",
        from: "j_triage",
        to: "op_class_e_verify",
        priority: 10,
        condition: {
          kind: "decision_threshold",
          decision: { threshold },
          matchValue: "false",
          minConfidence: threshold
        }
      },
      {
        id: "e_escalate_to_controller",
        from: "j_triage",
        to: "ctrl_session_gate",
        priority: 20,
        condition: { kind: "always" }
      },
      {
        id: "e_controller_admit_session",
        from: "ctrl_session_gate",
        to: "sess_qwen4_react",
        priority: 10,
        condition: { kind: "controller_verdict", matchValue: "allow" }
      }
    ],
    decisionSettings: {
      j_triage: { threshold }
    }
  }
}

export interface CompiledVsBaselineSummary {
  readonly sampleCount: number
  readonly compiledMeanLatencyMs: number
  readonly baselineMeanLatencyMs: number
  readonly latencyReductionPct: number
  readonly compiledTotalCostUsd: number
  readonly baselineTotalCostUsd: number
  readonly costReductionPct: number
  readonly shortCircuitCount: number
  readonly shortCircuitRate: number
  readonly maxPrefixInvalidations: number
}

export const compareCompiledVsAlwaysSessionBaseline = (
  compiledRuns: ReadonlyArray<StepAlgebraExecutionResult>,
  baselineRuns: ReadonlyArray<{ readonly latencyMs: number; readonly costUsd: number }>
): CompiledVsBaselineSummary => {
  const n = Math.min(compiledRuns.length, baselineRuns.length)
  if (n === 0) {
    return {
      sampleCount: 0,
      compiledMeanLatencyMs: 0,
      baselineMeanLatencyMs: 0,
      latencyReductionPct: 0,
      compiledTotalCostUsd: 0,
      baselineTotalCostUsd: 0,
      costReductionPct: 0,
      shortCircuitCount: 0,
      shortCircuitRate: 0,
      maxPrefixInvalidations: 0
    }
  }

  let compLat = 0
  let baseLat = 0
  let compCost = 0
  let baseCost = 0
  let shortCircuitCount = 0
  let maxPrefixInvalidations = 0

  for (let i = 0; i < n; i += 1) {
    const c = compiledRuns[i]!
    const b = baselineRuns[i]!
    compLat += c.telemetry.totalLatencyMs
    baseLat += b.latencyMs
    compCost += c.telemetry.totalCostUsd
    baseCost += b.costUsd
    if (c.telemetry.shortCircuited) shortCircuitCount += 1
    if (c.telemetry.prefixInvalidations > maxPrefixInvalidations) {
      maxPrefixInvalidations = c.telemetry.prefixInvalidations
    }
  }

  const compiledMeanLatencyMs = Math.round((compLat / n) * 100) / 100
  const baselineMeanLatencyMs = Math.round((baseLat / n) * 100) / 100
  const latencyReductionPct =
    baseLat > 0 ? Math.round(((baseLat - compLat) / baseLat) * 10000) / 100 : 0
  const costReductionPct =
    baseCost > 0 ? Math.round(((baseCost - compCost) / baseCost) * 10000) / 100 : 0

  return {
    sampleCount: n,
    compiledMeanLatencyMs,
    baselineMeanLatencyMs,
    latencyReductionPct,
    compiledTotalCostUsd: Math.round(compCost * 1_000_000) / 1_000_000,
    baselineTotalCostUsd: Math.round(baseCost * 1_000_000) / 1_000_000,
    costReductionPct,
    shortCircuitCount,
    shortCircuitRate: Math.round((shortCircuitCount / n) * 10000) / 10000,
    maxPrefixInvalidations
  }
}
