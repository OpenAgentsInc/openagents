import fs from "node:fs"
import path from "node:path"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  createJudgmentAdapter,
  type DecisionSignature,
  type JudgmentBackendProvider
} from "@openagentsinc/shared/decision-settings"
import {
  diffStepAlgebraGraphs,
  STEP_ALGEBRA_GRAPH_SCHEMA_ID,
  StepAlgebraGraphV1,
  validatePreTurn1DispatchPlan,
  validateStepAlgebraGraph
} from "@openagentsinc/shared/step-algebra"
import { QClassEModuleRegistry } from "./classE/classERouter.ts"
import {
  canonicalizeNipOptSigningDigest,
  type NipOptRecordV1,
  Q_NIP_OPT_WIRE_SCHEMA
} from "./evolution/pqcPylonAndNipOpt.ts"
import { initRank8LoraAdapter } from "./lora/rank8LoraAndQuarantine.ts"
import {
  buildCompiledFlexCascadeGraph,
  compareCompiledVsAlwaysSessionBaseline,
  dispatchPreTurn1,
  executeStepAlgebraGraph,
  type PreTurn1DispatchCatalog,
  type PreTurn1WorkloadFingerprint,
  StepAlgebraDispatchError,
  StepAlgebraExecutionError
} from "./stepAlgebraDispatcher.ts"

const BASE_MODEL_SHA = "11".repeat(32)
const CORE_MODULE_SHA = "22".repeat(32)
const LORA_ATTN_SHA = "33".repeat(32)
const LORA_MOE_SHA = "44".repeat(32)

const makeValidNipOptReceipt = (loraSha256: string, recordId: string): NipOptRecordV1 => ({
  schema: Q_NIP_OPT_WIRE_SCHEMA,
  record_id: recordId,
  workload_fingerprint: "sha256:4c47b4784c00112233445566778899aa",
  profile_id: "q-desktop",
  lora_sha256: loraSha256,
  class_e_modules: ["oa-exec-diff-verify", "oa-exec-edit-anchor"],
  pass_bps: 9800,
  t_agent_sec: 14,
  compute_cents: 0,
  base_loss_units: 250000,
  cand_loss_units: 12000,
  quarantine_promoted: true,
  pq_alg: "slh-dsa-sha2-128s",
  schnorr_pubkey: "a".repeat(64),
  schnorr_sig: "b".repeat(128),
  pq_pubkey: "c".repeat(64),
  pq_sig: "d".repeat(15712),
  published_at: 1796540000
})

const makeDispatchCatalog = (overrides?: Partial<PreTurn1DispatchCatalog>): PreTurn1DispatchCatalog => {
  const rank8Adapter = initRank8LoraAdapter({
    seed: 7,
    rank: 8,
    alpha: 16,
    baseModelSha256: BASE_MODEL_SHA,
    coreModuleSha256: CORE_MODULE_SHA
  })

  return {
    profiles: [
      {
        profileId: "attn-coding-fast",
        loraId: "lora-qwen4-attn-coding-v1",
        classEModules: ["oa-exec-diff-verify", "oa-exec-edit-anchor"],
        thinkingCapBudget: 1024,
        description: "Attention-only coding LoRA + diff-verify/edit-anchor Class-E cores"
      },
      {
        profileId: "bad-moe-lora",
        loraId: "lora-qwen4-moe-slow",
        classEModules: ["oa-exec-diff-verify"],
        thinkingCapBudget: 1024
      },
      {
        profileId: "bad-thinking-cap",
        loraId: null,
        classEModules: ["oa-exec-diff-verify"],
        thinkingCapBudget: 8192
      },
      {
        profileId: "base-zero-lora",
        loraId: null,
        classEModules: ["oa-exec-conf-lint"],
        thinkingCapBudget: 512
      }
    ],
    loras: [
      {
        loraId: "lora-qwen4-attn-coding-v1",
        adapterPath: "/models/loras/qwen4-attn-coding-v1.safetensors",
        adapterSha256: LORA_ATTN_SHA,
        baseModelSha256: BASE_MODEL_SHA,
        targetAllowlist: "attention-no-gate",
        hasMoeLora: false,
        rank: 8,
        alpha: 16,
        nipOptReceipt: makeValidNipOptReceipt(LORA_ATTN_SHA, "nip-opt-d7-attn-001"),
        exposureContaminated: false,
        rank8Adapter,
        activeCoreModuleSha256: CORE_MODULE_SHA
      },
      {
        loraId: "lora-qwen4-moe-slow",
        adapterPath: "/models/loras/qwen4-moe-slow.gguf",
        adapterSha256: LORA_MOE_SHA,
        baseModelSha256: BASE_MODEL_SHA,
        targetAllowlist: "attention-no-gate",
        hasMoeLora: true,
        rank: 8,
        alpha: 16,
        nipOptReceipt: makeValidNipOptReceipt(LORA_MOE_SHA, "nip-opt-d7-moe-002"),
        exposureContaminated: false
      }
    ],
    availableClassEModules: [
      "oa-exec-diff-verify",
      "oa-exec-edit-anchor",
      "oa-exec-conf-lint"
    ],
    ...overrides
  }
}

const makeChoiceBackend = (selectedProfile: string, confidence = 0.93): JudgmentBackendProvider => ({
  id: "local:elephant-1",
  modelIdentity: "local:elephant-1@b3f8a934",
  evaluateRaw: (_question, _input) =>
    Effect.succeed({
      kind: "choice",
      choice: selectedProfile,
      probabilities: {
        [selectedProfile]: confidence,
        "base-zero-lora": Number((1 - confidence).toFixed(4))
      }
    })
})

const WORKLOAD_FP: PreTurn1WorkloadFingerprint = {
  fingerprint: "sha256:4c47b4784c00112233445566778899aa",
  taskKind: "code_diff_verify",
  audience: "engineer",
  surface: "desktop",
  estimatedPromptTokens: 2400,
  requiresExactVerification: true,
  expectedBaseModelSha256: BASE_MODEL_SHA
}

describe("stepAlgebraDispatcher.ts (D7 Pre-Turn-1 LoRA/Class-E Dispatcher & Flex Executor)", () => {
  it("decodes and validates the protocols/proto/coder/step-algebra-v1.json golden fixture on disk", () => {
    const schemaPath = path.resolve(
      import.meta.dirname,
      "../../../../protocols/proto/coder/step-algebra-v1.json"
    )
    const raw = JSON.parse(fs.readFileSync(schemaPath, "utf8")) as {
      readonly id: string
      readonly golden: unknown
    }
    expect(raw.id).toBe(STEP_ALGEBRA_GRAPH_SCHEMA_ID)
    const decoded = Schema.decodeUnknownSync(StepAlgebraGraphV1)(raw.golden)
    expect(validateStepAlgebraGraph(decoded).valid).toBe(true)
  })

  it("dispatches attention-only LoRA + Class-E set + thinkingCapBudget pre-Turn-1 with signed NIP-OPT & 0 prefix invalidations", async () => {
    const catalog = makeDispatchCatalog()
    const validDigests = new Set([
      canonicalizeNipOptSigningDigest(catalog.loras[0]!.nipOptReceipt!)
    ])

    const plan = await Effect.runPromise(
      dispatchPreTurn1(
        WORKLOAD_FP,
        catalog,
        makeChoiceBackend("attn-coding-fast", 0.94),
        {
          verifyNipOptSignatures: (digestHex) => validDigests.has(digestHex)
        }
      )
    )

    expect(plan.activeLoraId).toBe("lora-qwen4-attn-coding-v1")
    expect(plan.activeClassESet).toEqual(["oa-exec-diff-verify", "oa-exec-edit-anchor"])
    expect(plan.thinkingCapBudget).toBe(1024)
    expect(plan.nipOptReceiptId).toBe("nip-opt-d7-attn-001")
    expect(plan.prefixInvalidations).toBe(0)
    expect(plan.fastMoeOk).toBe(true)
    expect(plan.loraLoadMetadata?.loaderApi).toBe("qwen4_lora_load_file")
    expect(plan.loraLoadMetadata?.hasMoeLora).toBe(false)
    expect(validatePreTurn1DispatchPlan(plan).valid).toBe(true)
  })

  it("fails closed on MoE LoRA, non-zero prefixInvalidations, missing/invalid NIP-OPT receipt, and out-of-bounds thinkingCap", async () => {
    const catalog = makeDispatchCatalog()
    const acceptAllSigs = () => true

    // 1. MoE LoRA refused (`LORA_HAS_MOE_LORA`)
    await expect(
      Effect.runPromise(
        dispatchPreTurn1(WORKLOAD_FP, catalog, makeChoiceBackend("bad-moe-lora", 0.91), {
          verifyNipOptSignatures: acceptAllSigs
        })
      )
    ).rejects.toMatchObject({ code: "LORA_HAS_MOE_LORA" } satisfies Partial<StepAlgebraDispatchError>)

    // 2. Non-zero prefix invalidations refused (`NONZERO_PREFIX_INVALIDATIONS`)
    await expect(
      Effect.runPromise(
        dispatchPreTurn1(WORKLOAD_FP, catalog, makeChoiceBackend("attn-coding-fast", 0.91), {
          verifyNipOptSignatures: acceptAllSigs,
          observedPrefixInvalidations: 1
        })
      )
    ).rejects.toMatchObject({
      code: "NONZERO_PREFIX_INVALIDATIONS"
    } satisfies Partial<StepAlgebraDispatchError>)

    // 3. Invalid NIP-OPT signature refused (`INVALID_NIP_OPT_RECEIPT`)
    await expect(
      Effect.runPromise(
        dispatchPreTurn1(WORKLOAD_FP, catalog, makeChoiceBackend("attn-coding-fast", 0.91), {
          verifyNipOptSignatures: () => false
        })
      )
    ).rejects.toMatchObject({
      code: "INVALID_NIP_OPT_RECEIPT"
    } satisfies Partial<StepAlgebraDispatchError>)

    // 4. Out-of-bounds thinking cap refused (`THINKING_CAP_OUT_OF_BOUNDS`)
    await expect(
      Effect.runPromise(
        dispatchPreTurn1(WORKLOAD_FP, catalog, makeChoiceBackend("bad-thinking-cap", 0.91), {
          verifyNipOptSignatures: acceptAllSigs
        })
      )
    ).rejects.toMatchObject({
      code: "THINKING_CAP_OUT_OF_BOUNDS"
    } satisfies Partial<StepAlgebraDispatchError>)
  })

  it("fails closed before executing invalid graphs (Judgment running tools, unguarded Session, cyclic graph)", async () => {
    const base = buildCompiledFlexCascadeGraph()

    // 1. Judgment running tools fails closed
    const badJudgment: StepAlgebraGraphV1 = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === "j_triage" ? { ...n, runsTools: true } : n))
    }
    await expect(
      Effect.runPromise(executeStepAlgebraGraph(badJudgment, {}, {}))
    ).rejects.toMatchObject({
      code: "INVALID_GRAPH"
    } satisfies Partial<StepAlgebraExecutionError>)

    // 2. Unguarded Session (bypassing Controller gate) fails closed
    const unguardedSession: StepAlgebraGraphV1 = {
      ...base,
      edges: [
        ...base.edges,
        {
          id: "e_unguarded_bypass",
          from: "j_triage",
          to: "sess_qwen4_react",
          priority: 1,
          condition: { kind: "always" }
        }
      ]
    }
    await expect(
      Effect.runPromise(executeStepAlgebraGraph(unguardedSession, {}, {}))
    ).rejects.toMatchObject({
      code: "INVALID_GRAPH"
    } satisfies Partial<StepAlgebraExecutionError>)

    // 3. Runtime Judgment policy trap (if a buggy backend claims ranTools: true) fails closed
    await expect(
      Effect.runPromise(
        executeStepAlgebraGraph(base, {}, {
          runJudgment: async () => ({
            evaluation: {
              backend: "local:elephant-1",
              modelIdentity: "local:elephant-1@b3f8a934",
              questionSetDigest: "a".repeat(64),
              answer: { kind: "bool", probability: 0.1 },
              rawProbs: { true: 0.1, false: 0.9 },
              decision: "false",
              appliedSettings: { threshold: 0.78 },
              latencyMs: 12
            },
            ranTools: true
          })
        })
      )
    ).rejects.toMatchObject({
      code: "JUDGMENT_POLICY_VIOLATION"
    } satisfies Partial<StepAlgebraExecutionError>)
  })

  it("executes compiled Judgment -> Class-E Operation -> Controller -> Session pipeline E2E with 0 prefix invalidations and beats always-Session baseline", async () => {
    const catalog = makeDispatchCatalog()
    const validDigests = new Set([
      canonicalizeNipOptSigningDigest(catalog.loras[0]!.nipOptReceipt!)
    ])
    const dispatchPlan = await Effect.runPromise(
      dispatchPreTurn1(
        WORKLOAD_FP,
        catalog,
        makeChoiceBackend("attn-coding-fast", 0.95),
        { verifyNipOptSignatures: (digestHex) => validDigests.has(digestHex) }
      )
    )

    const graph = buildCompiledFlexCascadeGraph({
      classEModuleId: "oa-exec-diff-verify",
      shortCircuitThreshold: 0.78,
      datasetRev: "flex-eval-v1"
    })
    const classERegistry = new QClassEModuleRegistry("/nonexistent-portable-fallback")

    // Workload batch: 6 clear deterministic diff-verification tasks (low needs_session prob)
    // + 4 ambiguous/complex tasks requiring Controller-gated Session escalation
    interface WorkloadCase {
      readonly id: string
      readonly needsSessionProb: number
      readonly diffArgs: ReadonlyArray<number>
      readonly baselineLatencyMs: number
      readonly baselineCostUsd: number
    }

    const cases: ReadonlyArray<WorkloadCase> = [
      { id: "c1", needsSessionProb: 0.08, diffArgs: [1, 3, 1, 5, 20, 3, 3], baselineLatencyMs: 2200, baselineCostUsd: 0.008 },
      { id: "c2", needsSessionProb: 0.12, diffArgs: [4, 2, 4, 2, 15, 2, 2], baselineLatencyMs: 2400, baselineCostUsd: 0.009 },
      { id: "c3", needsSessionProb: 0.05, diffArgs: [2, 1, 2, 4, 12, 1, 1], baselineLatencyMs: 1950, baselineCostUsd: 0.007 },
      { id: "c4", needsSessionProb: 0.14, diffArgs: [5, 3, 5, 1, 18, 3, 3], baselineLatencyMs: 2300, baselineCostUsd: 0.0085 },
      { id: "c5", needsSessionProb: 0.09, diffArgs: [1, 2, 1, 2, 10, 2, 2], baselineLatencyMs: 2100, baselineCostUsd: 0.0075 },
      { id: "c6", needsSessionProb: 0.11, diffArgs: [3, 4, 3, 6, 30, 4, 4], baselineLatencyMs: 2500, baselineCostUsd: 0.0095 },
      { id: "c7", needsSessionProb: 0.89, diffArgs: [1, 3, 1, 5, 20, 3, 3], baselineLatencyMs: 2450, baselineCostUsd: 0.009 },
      { id: "c8", needsSessionProb: 0.61, diffArgs: [1, 3, 1, 5, 20, 3, 3], baselineLatencyMs: 2600, baselineCostUsd: 0.01 },
      { id: "c9", needsSessionProb: 0.94, diffArgs: [1, 3, 1, 5, 20, 3, 3], baselineLatencyMs: 2350, baselineCostUsd: 0.0088 },
      { id: "c10", needsSessionProb: 0.52, diffArgs: [1, 3, 1, 5, 20, 3, 3], baselineLatencyMs: 2250, baselineCostUsd: 0.0082 }
    ]

    const compiledRuns = []
    for (const item of cases) {
      const boolBackend: JudgmentBackendProvider = {
        id: "local:elephant-1",
        modelIdentity: "local:elephant-1@b3f8a934",
        evaluateRaw: () =>
          Effect.succeed({
            kind: "bool",
            probability: item.needsSessionProb
          })
      }
      const adapter = createJudgmentAdapter([boolBackend])
      const sig: DecisionSignature<Record<string, unknown>> = {
        question: {
          id: "q.flex.needs_session",
          kind: "bool",
          instructions: "Does this task require a generative tool-using Session?"
        }
      }

      const result = await Effect.runPromise(
        executeStepAlgebraGraph(graph, item, {
          dispatchPlan,
          classERegistry,
          runJudgment: async () => {
            const evalRes = await Effect.runPromise(
              adapter.evaluate(sig, { caseId: item.id }, "local:elephant-1", { threshold: 0.78 })
            )
            return {
              evaluation: { ...evalRes, latencyMs: 18 },
              costUsd: 0.00005
            }
          },
          buildClassEInputs: (_node, ctx) => ctx.input.diffArgs,
          runController: async () => ({
            verdict: "allow",
            reason: "controller_admitted_under_step_algebra_policy",
            latencyMs: 0.5
          }),
          runSession: async () => ({
            output: { resolvedBy: "session", caseId: item.id },
            latencyMs: item.baselineLatencyMs,
            costUsd: item.baselineCostUsd,
            promptTokens: 1800,
            completionTokens: 240,
            prefixInvalidations: 0
          })
        })
      )

      expect(result.ok).toBe(true)
      expect(result.telemetry.prefixInvalidations).toBe(0)
      compiledRuns.push(result)
    }

    // Clear cases (c1..c6) short-circuited via Judgment + Class-E exact core (`0` Session calls!)
    for (let i = 0; i < 6; i += 1) {
      const run = compiledRuns[i]!
      expect(run.telemetry.shortCircuited).toBe(true)
      expect(run.terminalNodeId).toBe("op_class_e_verify")
      expect(run.telemetry.sessionInvocations).toBe(0)
      expect(run.telemetry.operationInvocations).toBe(1)
      const opTrace = run.telemetry.executedNodes.find((n) => n.kind === "Operation")
      expect(opTrace?.classEReceipt?.ok).toBe(true)
      expect(opTrace?.classEReceipt?.sha256Receipt).toHaveLength(64)
    }

    // Ambiguous/complex cases (c7..c10) went through Controller -> Session
    for (let i = 6; i < 10; i += 1) {
      const run = compiledRuns[i]!
      expect(run.telemetry.shortCircuited).toBe(false)
      expect(run.terminalNodeId).toBe("sess_qwen4_react")
      expect(run.telemetry.controllerInvocations).toBe(1)
      expect(run.telemetry.sessionInvocations).toBe(1)
    }

    const summary = compareCompiledVsAlwaysSessionBaseline(
      compiledRuns,
      cases.map((c) => ({ latencyMs: c.baselineLatencyMs, costUsd: c.baselineCostUsd }))
    )

    expect(summary.sampleCount).toBe(10)
    expect(summary.shortCircuitCount).toBe(6)
    expect(summary.shortCircuitRate).toBe(0.6)
    expect(summary.maxPrefixInvalidations).toBe(0)
    expect(summary.latencyReductionPct).toBeGreaterThan(55)
    expect(summary.costReductionPct).toBeGreaterThan(55)
    expect(summary.compiledMeanLatencyMs).toBeLessThan(summary.baselineMeanLatencyMs)
    expect(summary.compiledTotalCostUsd).toBeLessThan(summary.baselineTotalCostUsd)

    // Verify RSI Proposer can diff a ReAnchor-tuned candidate cleanly
    const reanchored = buildCompiledFlexCascadeGraph({
      classEModuleId: "oa-exec-diff-verify",
      shortCircuitThreshold: 0.72,
      datasetRev: "flex-eval-v1"
    })
    const diff = diffStepAlgebraGraphs(graph, reanchored)
    expect(diff.thresholdsOnlyChange).toBe(true)
    expect(diff.structureChanged).toBe(false)
  })
})
