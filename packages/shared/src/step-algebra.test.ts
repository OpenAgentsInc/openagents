import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  admitPreTurn1DispatchPolicy,
  admitStepNodePolicy,
  computeStepAlgebraGraphDigest,
  computeStepAlgebraStructureDigest,
  diffStepAlgebraGraphs,
  PRE_TURN1_DISPATCH_SCHEMA_ID,
  PreTurn1DispatchPlanV1,
  STEP_ALGEBRA_GRAPH_SCHEMA_ID,
  StepAlgebraGraphV1,
  validatePreTurn1DispatchPlan,
  validateStepAlgebraGraph
} from "./step-algebra.ts"

const VALID_HEX64_A = "a".repeat(64)
const VALID_HEX64_B = "b".repeat(64)

const makeValidCascadeGraph = (): StepAlgebraGraphV1 => ({
  schema: STEP_ALGEBRA_GRAPH_SCHEMA_ID,
  version: 1,
  graphId: "agent-q.flex.cascade.v1",
  description: "Judgment -> Class-E Operation -> Controller -> Session cascade",
  entryNodeId: "j_triage",
  optimizer: "step_algebra_compiler.v1",
  nodes: [
    {
      id: "j_triage",
      kind: "Judgment",
      label: "System One triage",
      runsTools: false,
      injectsProse: false,
      mutatesAuthority: false,
      judgmentQuestionId: "q.flex.needs_session",
      judgmentKind: "bool"
    },
    {
      id: "op_class_e",
      kind: "Operation",
      label: "Class-E exact core",
      runsTools: false,
      injectsProse: false,
      mutatesAuthority: false,
      operationId: "oa-exec-diff-verify",
      terminal: true
    },
    {
      id: "ctrl_gate",
      kind: "Controller",
      label: "#authority session gate",
      runsTools: false,
      injectsProse: false,
      mutatesAuthority: true,
      controllerPolicyId: "step_algebra_policy"
    },
    {
      id: "sess_react",
      kind: "Session",
      label: "Qwen4 ReAct session",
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
      id: "e_fast",
      from: "j_triage",
      to: "op_class_e",
      priority: 10,
      condition: {
        kind: "decision_threshold",
        decision: { threshold: 0.78 },
        matchValue: "false",
        minConfidence: 0.78
      }
    },
    {
      id: "e_esc",
      from: "j_triage",
      to: "ctrl_gate",
      priority: 20,
      condition: { kind: "always" }
    },
    {
      id: "e_admit",
      from: "ctrl_gate",
      to: "sess_react",
      priority: 10,
      condition: { kind: "controller_verdict", matchValue: "allow" }
    }
  ],
  decisionSettings: {
    j_triage: { threshold: 0.78 }
  }
})

describe("step-algebra.ts (D7 Four-Kind Step Algebra Schema, Validator, Digest & Diff)", () => {
  it("decodes and validates the canonical openagents.step-algebra.graph.v1 schema fixture", () => {
    const goldenFixture = {
      schema: "openagents.step-algebra.graph.v1",
      version: 1,
      graphId: "agent-q.flex.cascade.v1",
      description:
        "Compiled Judgment -> Class-E Operation -> Controller -> Session cascade mirroring dspy.Flex Predict -> ReAct.",
      entryNodeId: "j_triage",
      optimizer: "step_algebra_compiler.v1",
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
          label: "Class-E exact verification core",
          runsTools: false,
          injectsProse: false,
          mutatesAuthority: false,
          operationId: "oa-exec-diff-verify",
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
            decision: { threshold: 0.78 },
            matchValue: "false",
            minConfidence: 0.78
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
        j_triage: { threshold: 0.78 }
      }
    }
    const decoded = Schema.decodeUnknownSync(StepAlgebraGraphV1)(goldenFixture)
    const validation = validateStepAlgebraGraph(decoded)
    expect(validation.valid).toBe(true)
    expect(validation.issues).toEqual([])
    expect(validation.topologicalOrder).toEqual([
      "j_triage",
      "ctrl_session_gate",
      "op_class_e_verify",
      "sess_qwen4_react"
    ])
  })

  it("enforces Four-Kind #authority node invariants and rejects cycles / unguarded Session mutations", () => {
    const base = makeValidCascadeGraph()
    expect(validateStepAlgebraGraph(base).valid).toBe(true)

    // 1. Judgment running tools fails closed
    const badJudgmentTools: StepAlgebraGraphV1 = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === "j_triage" ? { ...n, runsTools: true } : n))
    }
    expect(validateStepAlgebraGraph(badJudgmentTools).issues.map((i) => i.code)).toContain(
      "judgment_runs_tools"
    )

    // 2. Judgment injecting prose fails closed
    const badJudgmentProse: StepAlgebraGraphV1 = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === "j_triage" ? { ...n, injectsProse: true } : n))
    }
    expect(validateStepAlgebraGraph(badJudgmentProse).issues.map((i) => i.code)).toContain(
      "judgment_injects_prose"
    )

    // 3. Judgment mutating authority fails closed
    const badJudgmentAuth: StepAlgebraGraphV1 = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === "j_triage" ? { ...n, mutatesAuthority: true } : n))
    }
    expect(validateStepAlgebraGraph(badJudgmentAuth).issues.map((i) => i.code)).toContain(
      "judgment_mutates_authority"
    )

    // 4. Operation mutating authority fails closed
    const badOpAuth: StepAlgebraGraphV1 = {
      ...base,
      nodes: base.nodes.map((n) => (n.id === "op_class_e" ? { ...n, mutatesAuthority: true } : n))
    }
    expect(validateStepAlgebraGraph(badOpAuth).issues.map((i) => i.code)).toContain(
      "non_controller_mutates_authority"
    )

    // 5. Unguarded Session mutation (bypass edge directly from Judgment to Session) fails closed
    const bypassSession: StepAlgebraGraphV1 = {
      ...base,
      edges: [
        ...base.edges,
        {
          id: "e_bypass",
          from: "j_triage",
          to: "sess_react",
          priority: 5,
          condition: { kind: "always" }
        }
      ]
    }
    expect(validateStepAlgebraGraph(bypassSession).issues.map((i) => i.code)).toContain(
      "unguarded_session_mutation"
    )

    // 6. Cycle detection fails closed
    const cyclic: StepAlgebraGraphV1 = {
      ...base,
      edges: [
        ...base.edges,
        {
          id: "e_cycle",
          from: "sess_react",
          to: "j_triage",
          priority: 99,
          condition: { kind: "always" }
        }
      ]
    }
    const cyclicRes = validateStepAlgebraGraph(cyclic)
    expect(cyclicRes.valid).toBe(false)
    expect(cyclicRes.issues.map((i) => i.code)).toContain("cycle_detected")
    expect(cyclicRes.topologicalOrder).toEqual([])
  })

  it("computes deterministic order-independent graph digests and distinguishes threshold-only vs structural diffs", () => {
    const g1 = makeValidCascadeGraph()
    const g1Reordered: StepAlgebraGraphV1 = {
      ...g1,
      nodes: [...g1.nodes].reverse(),
      edges: [...g1.edges].reverse()
    }
    expect(computeStepAlgebraGraphDigest(g1)).toBe(computeStepAlgebraGraphDigest(g1Reordered))
    expect(computeStepAlgebraStructureDigest(g1)).toBe(computeStepAlgebraStructureDigest(g1Reordered))

    // Threshold-only ReAnchor adjustment changes full digest but keeps structure digest invariant
    const gThresholdTuned: StepAlgebraGraphV1 = {
      ...g1,
      edges: g1.edges.map((e) =>
        e.id === "e_fast"
          ? {
              ...e,
              condition: {
                ...e.condition,
                decision: { threshold: 0.62 },
                minConfidence: 0.62
              }
            }
          : e
      ),
      decisionSettings: { j_triage: { threshold: 0.62 } }
    }
    const thresholdDiff = diffStepAlgebraGraphs(g1, gThresholdTuned)
    expect(thresholdDiff.identical).toBe(false)
    expect(thresholdDiff.structureChanged).toBe(false)
    expect(thresholdDiff.thresholdsOnlyChange).toBe(true)
    expect(thresholdDiff.changedDecisionSettings).toHaveLength(1)
    expect(thresholdDiff.modifiedEdges.map((e) => e.edgeId)).toEqual(["e_fast"])

    // Structural RSI proposal (adding a second Operation node) flips structureChanged
    const gExpanded: StepAlgebraGraphV1 = {
      ...g1,
      nodes: [
        ...g1.nodes,
        {
          id: "op_lint",
          kind: "Operation",
          label: "Class-E conf-lint",
          runsTools: false,
          injectsProse: false,
          mutatesAuthority: false,
          operationId: "oa-exec-conf-lint",
          terminal: true
        }
      ]
    }
    const structDiff = diffStepAlgebraGraphs(g1, gExpanded)
    expect(structDiff.structureChanged).toBe(true)
    expect(structDiff.thresholdsOnlyChange).toBe(false)
    expect(structDiff.addedNodes.map((n) => n.id)).toEqual(["op_lint"])
  })

  it("validates PreTurn1DispatchPlanV1 fail-closed on prefixInvalidations, MoE LoRA, NIP-OPT, and thinking cap", () => {
    const validPlan: PreTurn1DispatchPlanV1 = Schema.decodeUnknownSync(PreTurn1DispatchPlanV1)({
      schema: PRE_TURN1_DISPATCH_SCHEMA_ID,
      version: 1,
      workloadFingerprint: "sha256:4c47b4784c00112233445566778899aa",
      taskKind: "code_diff_verify",
      audience: "engineer",
      surface: "desktop",
      activeLoraId: "lora-qwen4-attn-coding-v1",
      loraSha256: VALID_HEX64_A,
      activeClassESet: ["oa-exec-diff-verify", "oa-exec-edit-anchor"],
      thinkingCapBudget: 1024,
      nipOptReceiptId: "nip-opt-q5-m5max-001",
      prefixInvalidations: 0,
      fastMoeOk: true,
      loraLoadMetadata: {
        loaderApi: "qwen4_lora_load_file",
        adapterPath: "/models/loras/qwen4-attn-coding-v1.safetensors",
        adapterSha256: VALID_HEX64_A,
        baseModelSha256: VALID_HEX64_B,
        targetAllowlist: "attention-no-gate",
        hasMoeLora: false,
        rank: 8,
        alpha: 16
      },
      judgmentBackend: "local:elephant-1",
      judgmentModelIdentity: "local:elephant-1@b3f8a934",
      judgmentConfidence: 0.91,
      judgmentLatencyMs: 14
    })
    expect(validatePreTurn1DispatchPlan(validPlan).valid).toBe(true)

    // Non-zero prefix invalidations fail closed
    const badPrefix = validatePreTurn1DispatchPlan({ ...validPlan, prefixInvalidations: 1 })
    expect(badPrefix.valid).toBe(false)
    expect(badPrefix.codes).toContain("nonzero_prefix_invalidations")

    // MoE LoRA fails closed
    const badMoe = validatePreTurn1DispatchPlan({
      ...validPlan,
      loraLoadMetadata: { ...validPlan.loraLoadMetadata!, hasMoeLora: true }
    })
    expect(badMoe.valid).toBe(false)
    expect(badMoe.codes).toContain("lora_has_moe_lora")

    // Missing NIP-OPT receipt when loading LoRA fails closed
    const missingReceipt = validatePreTurn1DispatchPlan({ ...validPlan, nipOptReceiptId: null })
    expect(missingReceipt.valid).toBe(false)
    expect(missingReceipt.codes).toContain("missing_nip_opt_receipt")

    // Out-of-bounds thinking cap fails closed
    expect(validatePreTurn1DispatchPlan({ ...validPlan, thinkingCapBudget: 32 }).codes).toContain(
      "thinking_cap_out_of_bounds"
    )
    expect(validatePreTurn1DispatchPlan({ ...validPlan, thinkingCapBudget: 8192 }).codes).toContain(
      "thinking_cap_out_of_bounds"
    )

    // Direct policy mirror sanity
    expect(
      admitStepNodePolicy({
        kind: "Judgment",
        runsTools: false,
        injectsProse: false,
        mutatesAuthority: false,
        hasControllerGate: false
      })
    ).toBe(true)
    expect(
      admitPreTurn1DispatchPolicy({
        prefixInvalidations: 0,
        loadsLora: true,
        hasValidNipOptReceipt: true,
        loraHasMoeLora: false,
        thinkingCapTokens: 512
      })
    ).toBe(true)
  })
})
