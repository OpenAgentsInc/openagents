// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Compiled Four-Kind Step-Algebra Graphs & Pre-Turn-1 Dispatch Schema, #14611 D7)
/**
 * Typed Four-Kind Step-Algebra Graph Schema, Compiler Validator, Canonical Digest,
 * Graph Diffing, and Pre-Turn-1 Dispatch Plan Contract (`packages/shared/src/step-algebra.ts`).
 *
 * Canonical TypeScript `Effect.Schema` mirror of `#authority runtime/agent/step_algebra_policy.coax`
 * (`docs/research/dspy-jev/README.md` §4B P4, `docs/agent-q/symbolic-reasoning-lessons.md` §3 Contract 2,
 * GitHub Issue #14611 D7).
 *
 * Core invariants:
 *   1. Four-Kind Step Algebra (`Operation | Judgment | Session | Controller`):
 *      - `Judgment` steps MUST NEVER run tools, inject advisory prose, mutate state, or mutate `#authority`.
 *      - `Session` steps that run tools or mutate state MUST be dominated by a `Controller` gate on
 *        every path from `entryNodeId`.
 *      - Only `Controller` nodes may enforce/mutate `#authority` decisions.
 *      - Graphs MUST be valid bounded DAGs (zero cycles, `1..64` nodes, `0..256` edges).
 *   2. Pre-Turn-1 LoRA/Class-E Dispatch (`PreTurn1DispatchPlanV1`):
 *      - `prefixInvalidations === 0` (zero KV/GDN prefix invalidations).
 *      - Signed `NIP-OPT` receipt required whenever loading a LoRA.
 *      - Attention-only LoRA (`hasMoeLora === false`, `fastMoeOk === true`).
 *      - Bounded `thinkingCapBudget` in `[64, 4096]` tokens.
 *
 * Strictly browser + Node safe (zero `node:*` imports; uses isomorphic `./sha256.ts`).
 */
import { Schema } from "effect"
import {
  canonicalJsonStringify,
  DecisionBlock,
  DecisionPrimitiveKind,
  isValidThreshold,
  validateDecisionBlock
} from "./decision-settings.ts"
import { sha256Hex, utf8Compare } from "./sha256.ts"

export const STEP_ALGEBRA_GRAPH_SCHEMA_ID = "openagents.step-algebra.graph.v1" as const
export const PRE_TURN1_DISPATCH_SCHEMA_ID = "openagents.step-algebra.dispatch.v1" as const

export const SA_KIND_OPERATION = 0 as const
export const SA_KIND_JUDGMENT = 1 as const
export const SA_KIND_SESSION = 2 as const
export const SA_KIND_CONTROLLER = 3 as const

export const SA_THINKING_CAP_MIN_TOKENS = 64 as const
export const SA_THINKING_CAP_MAX_TOKENS = 4096 as const
export const SA_GRAPH_MAX_NODES = 64 as const
export const SA_GRAPH_MAX_EDGES = 256 as const

const HEX64_RE = /^[0-9a-fA-F]{64}$/
const ZERO64 = "0".repeat(64)

const isValidNonZeroHex64 = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length === 64 &&
  HEX64_RE.test(value) &&
  value.toLowerCase() !== ZERO64

// ---------------------------------------------------------------------------
// Effect.Schema Contracts
// ---------------------------------------------------------------------------

export const StepNodeKind = Schema.Literals(["Operation", "Judgment", "Session", "Controller"])
export type StepNodeKind = typeof StepNodeKind.Type

export const STEP_NODE_KIND_CODES: Readonly<Record<StepNodeKind, number>> = {
  Operation: SA_KIND_OPERATION,
  Judgment: SA_KIND_JUDGMENT,
  Session: SA_KIND_SESSION,
  Controller: SA_KIND_CONTROLLER
}

export const StepAlgebraNode = Schema.Struct({
  id: Schema.String,
  kind: StepNodeKind,
  label: Schema.String,
  runsTools: Schema.Boolean,
  injectsProse: Schema.Boolean,
  mutatesAuthority: Schema.Boolean,
  mutatesState: Schema.optional(Schema.Boolean),
  operationId: Schema.optional(Schema.String),
  judgmentQuestionId: Schema.optional(Schema.String),
  judgmentKind: Schema.optional(DecisionPrimitiveKind),
  decisionSettingName: Schema.optional(Schema.String),
  sessionProfile: Schema.optional(Schema.String),
  controllerPolicyId: Schema.optional(Schema.String),
  terminal: Schema.optional(Schema.Boolean)
})
export type StepAlgebraNode = typeof StepAlgebraNode.Type

export const StepEdgeConditionKind = Schema.Literals([
  "always",
  "decision_threshold",
  "decision_match",
  "controller_verdict",
  "operation_ok"
])
export type StepEdgeConditionKind = typeof StepEdgeConditionKind.Type

export const StepEdgeCondition = Schema.Struct({
  kind: StepEdgeConditionKind,
  decision: Schema.optional(DecisionBlock),
  matchValue: Schema.optional(Schema.String),
  minConfidence: Schema.optional(Schema.Number),
  maxConfidence: Schema.optional(Schema.Number)
})
export type StepEdgeCondition = typeof StepEdgeCondition.Type

export const StepAlgebraEdge = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  priority: Schema.optional(Schema.Number),
  condition: StepEdgeCondition
})
export type StepAlgebraEdge = typeof StepAlgebraEdge.Type

export const StepAlgebraGraphV1 = Schema.Struct({
  schema: Schema.Literal(STEP_ALGEBRA_GRAPH_SCHEMA_ID),
  version: Schema.Literal(1),
  graphId: Schema.String,
  description: Schema.optional(Schema.String),
  entryNodeId: Schema.String,
  nodes: Schema.Array(StepAlgebraNode),
  edges: Schema.Array(StepAlgebraEdge),
  decisionSettings: Schema.optional(Schema.Record(Schema.String, DecisionBlock)),
  datasetRev: Schema.optional(Schema.String),
  optimizer: Schema.optional(Schema.String)
})
export type StepAlgebraGraphV1 = typeof StepAlgebraGraphV1.Type

export const PreTurn1LoraLoadMetadata = Schema.Struct({
  loaderApi: Schema.Literal("qwen4_lora_load_file"),
  adapterPath: Schema.String,
  adapterSha256: Schema.String,
  baseModelSha256: Schema.String,
  targetAllowlist: Schema.String,
  hasMoeLora: Schema.Boolean,
  rank: Schema.Number,
  alpha: Schema.Number
})
export type PreTurn1LoraLoadMetadata = typeof PreTurn1LoraLoadMetadata.Type

export const PreTurn1DispatchPlanV1 = Schema.Struct({
  schema: Schema.Literal(PRE_TURN1_DISPATCH_SCHEMA_ID),
  version: Schema.Literal(1),
  workloadFingerprint: Schema.String,
  taskKind: Schema.String,
  audience: Schema.String,
  surface: Schema.String,
  activeLoraId: Schema.NullOr(Schema.String),
  loraSha256: Schema.NullOr(Schema.String),
  activeClassESet: Schema.Array(Schema.String),
  thinkingCapBudget: Schema.Number,
  nipOptReceiptId: Schema.NullOr(Schema.String),
  prefixInvalidations: Schema.Literal(0),
  fastMoeOk: Schema.Boolean,
  loraLoadMetadata: Schema.optional(PreTurn1LoraLoadMetadata),
  judgmentBackend: Schema.String,
  judgmentModelIdentity: Schema.String,
  judgmentConfidence: Schema.Number,
  judgmentLatencyMs: Schema.Number
})
export type PreTurn1DispatchPlanV1 = typeof PreTurn1DispatchPlanV1.Type

// ---------------------------------------------------------------------------
// Pure `#authority` Policy Mirror Helpers
// ---------------------------------------------------------------------------

/**
 * 1:1 mirror of `sa_admit_step_node` in `runtime/agent/step_algebra_policy.coax`.
 */
export const admitStepNodePolicy = (input: {
  readonly kind: StepNodeKind
  readonly runsTools: boolean
  readonly injectsProse: boolean
  readonly mutatesAuthority: boolean
  readonly hasControllerGate: boolean
  readonly mutatesState?: boolean | undefined
}): boolean => {
  const mutatesState = input.mutatesState ?? false
  if (input.mutatesAuthority && input.kind !== "Controller") {
    return false
  }
  if (input.kind === "Judgment" && (input.runsTools || input.injectsProse || mutatesState)) {
    return false
  }
  if (input.kind === "Session" && (input.runsTools || mutatesState) && !input.hasControllerGate) {
    return false
  }
  return true
}

/**
 * 1:1 mirror of `sa_admit_pre_turn1_dispatch_with_lora` in `runtime/agent/step_algebra_policy.coax`.
 */
export const admitPreTurn1DispatchPolicy = (input: {
  readonly prefixInvalidations: number
  readonly loadsLora: boolean
  readonly hasValidNipOptReceipt: boolean
  readonly loraHasMoeLora: boolean
  readonly thinkingCapTokens: number
}): boolean => {
  if (input.prefixInvalidations !== 0) return false
  if (input.loraHasMoeLora) return false
  if (input.loadsLora && !input.hasValidNipOptReceipt) return false
  if (
    !Number.isInteger(input.thinkingCapTokens) ||
    input.thinkingCapTokens < SA_THINKING_CAP_MIN_TOKENS ||
    input.thinkingCapTokens > SA_THINKING_CAP_MAX_TOKENS
  ) {
    return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Pure Graph Validator (`validateStepAlgebraGraph`)
// ---------------------------------------------------------------------------

export type StepAlgebraValidationCode =
  | "invalid_schema"
  | "empty_graph_id"
  | "node_budget_exceeded"
  | "edge_budget_exceeded"
  | "empty_node_id"
  | "duplicate_node_id"
  | "empty_edge_id"
  | "duplicate_edge_id"
  | "missing_entry_node"
  | "unknown_edge_endpoint"
  | "self_loop_edge"
  | "cycle_detected"
  | "judgment_runs_tools"
  | "judgment_injects_prose"
  | "judgment_mutates_authority"
  | "judgment_mutates_state"
  | "non_controller_mutates_authority"
  | "unguarded_session_mutation"
  | "invalid_edge_decision_block"
  | "invalid_edge_confidence_bounds"
  | "invalid_graph_decision_settings"

export interface StepAlgebraValidationIssue {
  readonly code: StepAlgebraValidationCode
  readonly message: string
  readonly nodeId?: string
  readonly edgeId?: string
}

export interface StepAlgebraValidationResult {
  readonly valid: boolean
  readonly issues: ReadonlyArray<StepAlgebraValidationIssue>
  readonly topologicalOrder: ReadonlyArray<string>
}

export const validateStepAlgebraGraph = (graph: StepAlgebraGraphV1): StepAlgebraValidationResult => {
  const issues: Array<StepAlgebraValidationIssue> = []

  if (graph.schema !== STEP_ALGEBRA_GRAPH_SCHEMA_ID || graph.version !== 1) {
    issues.push({
      code: "invalid_schema",
      message: `Expected schema "${STEP_ALGEBRA_GRAPH_SCHEMA_ID}" v1`
    })
  }
  if (!graph.graphId.trim()) {
    issues.push({
      code: "empty_graph_id",
      message: "graphId must be a non-empty string"
    })
  }
  if (graph.nodes.length < 1 || graph.nodes.length > SA_GRAPH_MAX_NODES) {
    issues.push({
      code: "node_budget_exceeded",
      message: `Graph node count (${graph.nodes.length}) must be in [1, ${SA_GRAPH_MAX_NODES}]`
    })
  }
  if (graph.edges.length > SA_GRAPH_MAX_EDGES) {
    issues.push({
      code: "edge_budget_exceeded",
      message: `Graph edge count (${graph.edges.length}) exceeds max (${SA_GRAPH_MAX_EDGES})`
    })
  }

  const nodeById = new Map<string, StepAlgebraNode>()
  for (const node of graph.nodes) {
    if (!node.id.trim()) {
      issues.push({ code: "empty_node_id", message: "Every step node must have a non-empty id" })
      continue
    }
    if (nodeById.has(node.id)) {
      issues.push({
        code: "duplicate_node_id",
        nodeId: node.id,
        message: `Duplicate step node id "${node.id}"`
      })
      continue
    }
    nodeById.set(node.id, node)

    // Four-Kind `#authority` node invariants
    if (node.kind === "Judgment") {
      if (node.runsTools) {
        issues.push({
          code: "judgment_runs_tools",
          nodeId: node.id,
          message: `Judgment node "${node.id}" must never run tools`
        })
      }
      if (node.injectsProse) {
        issues.push({
          code: "judgment_injects_prose",
          nodeId: node.id,
          message: `Judgment node "${node.id}" must never inject advisory prose`
        })
      }
      if (node.mutatesAuthority) {
        issues.push({
          code: "judgment_mutates_authority",
          nodeId: node.id,
          message: `Judgment node "${node.id}" must never mutate #authority`
        })
      }
      if (node.mutatesState) {
        issues.push({
          code: "judgment_mutates_state",
          nodeId: node.id,
          message: `Judgment node "${node.id}" must never mutate state`
        })
      }
    } else if (node.kind !== "Controller" && node.mutatesAuthority) {
      issues.push({
        code: "non_controller_mutates_authority",
        nodeId: node.id,
        message: `${node.kind} node "${node.id}" may not enforce or mutate #authority; only Controller nodes may`
      })
    }
  }

  if (!nodeById.has(graph.entryNodeId)) {
    issues.push({
      code: "missing_entry_node",
      nodeId: graph.entryNodeId,
      message: `entryNodeId "${graph.entryNodeId}" does not match any node`
    })
  }

  const edgeIds = new Set<string>()
  const outgoing = new Map<string, Array<StepAlgebraEdge>>()
  const inDegree = new Map<string, number>()
  for (const id of nodeById.keys()) {
    outgoing.set(id, [])
    inDegree.set(id, 0)
  }

  for (const edge of graph.edges) {
    if (!edge.id.trim()) {
      issues.push({ code: "empty_edge_id", message: "Every edge must have a non-empty id" })
    } else if (edgeIds.has(edge.id)) {
      issues.push({
        code: "duplicate_edge_id",
        edgeId: edge.id,
        message: `Duplicate edge id "${edge.id}"`
      })
    } else {
      edgeIds.add(edge.id)
    }

    const fromNode = nodeById.get(edge.from)
    const toNode = nodeById.get(edge.to)
    if (!fromNode || !toNode) {
      issues.push({
        code: "unknown_edge_endpoint",
        edgeId: edge.id,
        message: `Edge "${edge.id}" references unknown endpoint (${edge.from} -> ${edge.to})`
      })
    } else if (edge.from === edge.to) {
      issues.push({
        code: "self_loop_edge",
        edgeId: edge.id,
        nodeId: edge.from,
        message: `Edge "${edge.id}" forms a self-loop on "${edge.from}"`
      })
    } else {
      outgoing.get(edge.from)!.push(edge)
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1)
    }

    if (edge.condition.decision !== undefined) {
      const err = validateDecisionBlock(
        edge.condition.decision,
        fromNode?.judgmentKind ? { kind: fromNode.judgmentKind } : undefined
      )
      if (err !== null) {
        issues.push({
          code: "invalid_edge_decision_block",
          edgeId: edge.id,
          message: `Edge "${edge.id}" has invalid DecisionBlock: ${err}`
        })
      }
    }

    const minC = edge.condition.minConfidence
    const maxC = edge.condition.maxConfidence
    if (
      (minC !== undefined && !isValidThreshold(minC)) ||
      (maxC !== undefined && !isValidThreshold(maxC)) ||
      (minC !== undefined && maxC !== undefined && minC > maxC)
    ) {
      issues.push({
        code: "invalid_edge_confidence_bounds",
        edgeId: edge.id,
        message: `Edge "${edge.id}" has invalid confidence bounds [${String(minC)}, ${String(maxC)}]`
      })
    }
  }

  if (graph.decisionSettings) {
    for (const [key, block] of Object.entries(graph.decisionSettings)) {
      const targetNode = nodeById.get(key)
      const err = validateDecisionBlock(
        block,
        targetNode?.judgmentKind ? { kind: targetNode.judgmentKind } : undefined
      )
      if (err !== null) {
        issues.push({
          code: "invalid_graph_decision_settings",
          ...(targetNode ? { nodeId: key } : {}),
          message: `Graph decisionSettings["${key}"] is invalid: ${err}`
        })
      }
    }
  }

  // Kahn's topological sort with deterministic UTF-8 order tie-breaking to detect cycles.
  const queue: Array<string> = []
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id)
  }
  queue.sort(utf8Compare)

  const topologicalOrder: Array<string> = []
  while (queue.length > 0) {
    const current = queue.shift()!
    topologicalOrder.push(current)
    const edges = outgoing.get(current) ?? []
    let inserted = false
    for (const edge of edges) {
      const nextDeg = (inDegree.get(edge.to) ?? 1) - 1
      inDegree.set(edge.to, nextDeg)
      if (nextDeg === 0) {
        queue.push(edge.to)
        inserted = true
      }
    }
    if (inserted) {
      queue.sort(utf8Compare)
    }
  }

  if (topologicalOrder.length !== nodeById.size) {
    issues.push({
      code: "cycle_detected",
      message: "Step-algebra graph must be a strict DAG; cycle detected"
    })
  }

  // Controller-gate dominance check for mutating / tool-running Session nodes:
  // 1. Compute all nodes reachable from entryNodeId in the full graph.
  // 2. Compute all nodes reachable from entryNodeId WITHOUT passing through any Controller node.
  // A mutating Session node is admitted iff it is NOT reachable without passing through a Controller
  // AND has at least one Controller ancestor (so disconnected mutating Session nodes also fail closed).
  const reachableAll = new Set<string>()
  const reachableWithoutController = new Set<string>()
  const hasControllerAncestor = new Set<string>()

  if (nodeById.has(graph.entryNodeId)) {
    const bfsAll: Array<string> = [graph.entryNodeId]
    reachableAll.add(graph.entryNodeId)
    while (bfsAll.length > 0) {
      const u = bfsAll.shift()!
      for (const e of outgoing.get(u) ?? []) {
        if (!reachableAll.has(e.to)) {
          reachableAll.add(e.to)
          bfsAll.push(e.to)
        }
      }
    }

    const entryNode = nodeById.get(graph.entryNodeId)!
    if (entryNode.kind !== "Controller") {
      const bfsNoCtrl: Array<string> = [graph.entryNodeId]
      reachableWithoutController.add(graph.entryNodeId)
      while (bfsNoCtrl.length > 0) {
        const u = bfsNoCtrl.shift()!
        for (const e of outgoing.get(u) ?? []) {
          const toNode = nodeById.get(e.to)
          if (toNode && toNode.kind !== "Controller" && !reachableWithoutController.has(e.to)) {
            reachableWithoutController.add(e.to)
            bfsNoCtrl.push(e.to)
          }
        }
      }
    }

    // BFS from every reachable Controller node to find nodes that have a Controller ancestor
    const ctrlQueue: Array<string> = []
    for (const id of reachableAll) {
      if (nodeById.get(id)?.kind === "Controller") {
        ctrlQueue.push(id)
      }
    }
    const ctrlVisited = new Set<string>(ctrlQueue)
    while (ctrlQueue.length > 0) {
      const u = ctrlQueue.shift()!
      for (const e of outgoing.get(u) ?? []) {
        hasControllerAncestor.add(e.to)
        if (!ctrlVisited.has(e.to)) {
          ctrlVisited.add(e.to)
          ctrlQueue.push(e.to)
        }
      }
    }
  }

  for (const node of nodeById.values()) {
    if (node.kind === "Session" && (node.runsTools || node.mutatesState === true)) {
      const guarded =
        reachableAll.has(node.id) &&
        hasControllerAncestor.has(node.id) &&
        !reachableWithoutController.has(node.id)
      if (!guarded) {
        issues.push({
          code: "unguarded_session_mutation",
          nodeId: node.id,
          message: `Session node "${node.id}" runs tools or mutates state without a dominating Controller gate on every path from "${graph.entryNodeId}"`
        })
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    topologicalOrder: topologicalOrder.length === nodeById.size ? topologicalOrder : []
  }
}

// ---------------------------------------------------------------------------
// Pre-Turn-1 Dispatch Plan Validator (mirror of `sa_admit_pre_turn1_dispatch`)
// ---------------------------------------------------------------------------

export type PreTurn1DispatchValidationCode =
  | "invalid_schema"
  | "nonzero_prefix_invalidations"
  | "thinking_cap_out_of_bounds"
  | "lora_has_moe_lora"
  | "missing_nip_opt_receipt"
  | "invalid_lora_sha256"
  | "missing_lora_load_metadata"
  | "invalid_judgment_confidence"

export interface PreTurn1DispatchValidationResult {
  readonly valid: boolean
  readonly codes: ReadonlyArray<PreTurn1DispatchValidationCode>
  readonly details: ReadonlyArray<string>
}

export interface PreTurn1DispatchPlanCandidate
  extends Omit<PreTurn1DispatchPlanV1, "prefixInvalidations"> {
  readonly prefixInvalidations: number
}

export const validatePreTurn1DispatchPlan = (
  plan: PreTurn1DispatchPlanCandidate
): PreTurn1DispatchValidationResult => {
  const codes: Array<PreTurn1DispatchValidationCode> = []
  const details: Array<string> = []

  if (plan.schema !== PRE_TURN1_DISPATCH_SCHEMA_ID || plan.version !== 1) {
    codes.push("invalid_schema")
    details.push(`Expected schema "${PRE_TURN1_DISPATCH_SCHEMA_ID}" v1`)
  }
  if (plan.prefixInvalidations !== 0) {
    codes.push("nonzero_prefix_invalidations")
    details.push(`Pre-Turn-1 dispatch must incur 0 KV/GDN prefix invalidations (got ${plan.prefixInvalidations})`)
  }
  if (
    !Number.isInteger(plan.thinkingCapBudget) ||
    plan.thinkingCapBudget < SA_THINKING_CAP_MIN_TOKENS ||
    plan.thinkingCapBudget > SA_THINKING_CAP_MAX_TOKENS
  ) {
    codes.push("thinking_cap_out_of_bounds")
    details.push(
      `thinkingCapBudget (${plan.thinkingCapBudget}) must be an integer in [${SA_THINKING_CAP_MIN_TOKENS}, ${SA_THINKING_CAP_MAX_TOKENS}]`
    )
  }
  if (!isValidThreshold(plan.judgmentConfidence)) {
    codes.push("invalid_judgment_confidence")
    details.push(`judgmentConfidence (${plan.judgmentConfidence}) must be finite in [0, 1]`)
  }

  const loadsLora = plan.activeLoraId !== null
  const loraHasMoeLora = plan.loraLoadMetadata?.hasMoeLora === true || !plan.fastMoeOk

  if (loraHasMoeLora) {
    codes.push("lora_has_moe_lora")
    details.push("MoE LoRA adapters are forbidden; only attention-only LoRAs preserving fast_moe_ok are admitted")
  }

  if (loadsLora) {
    if (!plan.nipOptReceiptId || !plan.nipOptReceiptId.trim()) {
      codes.push("missing_nip_opt_receipt")
      details.push("Loading a LoRA requires a verified signed NIP-OPT receipt id")
    }
    if (!isValidNonZeroHex64(plan.loraSha256)) {
      codes.push("invalid_lora_sha256")
      details.push("Loading a LoRA requires a valid non-zero 64-hex SHA-256 digest")
    }
    if (
      !plan.loraLoadMetadata ||
      plan.loraLoadMetadata.loaderApi !== "qwen4_lora_load_file" ||
      !plan.loraLoadMetadata.adapterPath.trim() ||
      !isValidNonZeroHex64(plan.loraLoadMetadata.adapterSha256) ||
      !isValidNonZeroHex64(plan.loraLoadMetadata.baseModelSha256) ||
      (isValidNonZeroHex64(plan.loraSha256) &&
        plan.loraLoadMetadata.adapterSha256.toLowerCase() !== plan.loraSha256.toLowerCase())
    ) {
      codes.push("missing_lora_load_metadata")
      details.push("Loading a LoRA requires valid qwen4_lora_load_file() compatible metadata matching loraSha256")
    }
  }

  // Final cross-check against the exact Coax policy mirror
  const policyOk = admitPreTurn1DispatchPolicy({
    prefixInvalidations: plan.prefixInvalidations,
    loadsLora,
    hasValidNipOptReceipt: Boolean(plan.nipOptReceiptId && plan.nipOptReceiptId.trim()),
    loraHasMoeLora,
    thinkingCapTokens: plan.thinkingCapBudget
  })
  if (!policyOk && codes.length === 0) {
    codes.push("invalid_schema")
    details.push("Pre-Turn-1 dispatch rejected by #authority policy")
  }

  return {
    valid: codes.length === 0,
    codes,
    details
  }
}

// ---------------------------------------------------------------------------
// Canonical Graph Digests (`computeStepAlgebraGraphDigest`)
// ---------------------------------------------------------------------------

const canonicalizeEdgeForDigest = (edge: StepAlgebraEdge, stripDecisions: boolean) => ({
  id: edge.id,
  from: edge.from,
  to: edge.to,
  priority: edge.priority ?? 0,
  condition: stripDecisions
    ? {
        kind: edge.condition.kind,
        ...(edge.condition.matchValue !== undefined ? { matchValue: edge.condition.matchValue } : {})
      }
    : edge.condition
})

const canonicalizeGraphPayload = (graph: StepAlgebraGraphV1, stripDecisions: boolean) => {
  const sortedNodes = [...graph.nodes].sort((a, b) => utf8Compare(a.id, b.id))
  const sortedEdges = [...graph.edges]
    .map((e) => canonicalizeEdgeForDigest(e, stripDecisions))
    .sort(
      (a, b) =>
        utf8Compare(a.from, b.from) ||
        utf8Compare(a.to, b.to) ||
        a.priority - b.priority ||
        utf8Compare(a.id, b.id)
    )

  return {
    schema: graph.schema,
    version: graph.version,
    graphId: graph.graphId,
    entryNodeId: graph.entryNodeId,
    ...(graph.datasetRev !== undefined ? { datasetRev: graph.datasetRev } : {}),
    ...(graph.optimizer !== undefined ? { optimizer: graph.optimizer } : {}),
    nodes: sortedNodes,
    edges: sortedEdges,
    ...(!stripDecisions && graph.decisionSettings !== undefined
      ? { decisionSettings: graph.decisionSettings }
      : {})
  }
}

/**
 * Computes the deterministic full-artifact SHA-256 hex digest of a compiled step-algebra graph,
 * covering nodes, edges, confidence thresholds, and decision settings (DSE Invariant #1).
 */
export const computeStepAlgebraGraphDigest = (graph: StepAlgebraGraphV1): string =>
  sha256Hex(canonicalJsonStringify(canonicalizeGraphPayload(graph, false)))

/**
 * Computes the topology-only SHA-256 hex digest with decision thresholds/weights/cuts stripped,
 * allowing offline ReAnchor threshold refits to prove structural topology invariance.
 */
export const computeStepAlgebraStructureDigest = (graph: StepAlgebraGraphV1): string =>
  sha256Hex(canonicalJsonStringify(canonicalizeGraphPayload(graph, true)))

// ---------------------------------------------------------------------------
// Graph Diffing (`diffStepAlgebraGraphs`) for RSI Proposer & Ch 274 Quarantine
// ---------------------------------------------------------------------------

export interface StepAlgebraNodeDiff {
  readonly nodeId: string
  readonly before: StepAlgebraNode
  readonly after: StepAlgebraNode
  readonly changedFields: ReadonlyArray<string>
}

export interface StepAlgebraEdgeDiff {
  readonly edgeId: string
  readonly before: StepAlgebraEdge
  readonly after: StepAlgebraEdge
  readonly changedFields: ReadonlyArray<string>
}

export interface StepAlgebraDecisionSettingDiff {
  readonly key: string
  readonly kind: "added" | "removed" | "modified"
  readonly before?: DecisionBlock
  readonly after?: DecisionBlock
}

export interface StepAlgebraGraphDiff {
  readonly baseDigest: string
  readonly candidateDigest: string
  readonly baseStructureDigest: string
  readonly candidateStructureDigest: string
  readonly identical: boolean
  readonly structureChanged: boolean
  readonly thresholdsOnlyChange: boolean
  readonly entryNodeChanged: boolean
  readonly addedNodes: ReadonlyArray<StepAlgebraNode>
  readonly removedNodes: ReadonlyArray<StepAlgebraNode>
  readonly modifiedNodes: ReadonlyArray<StepAlgebraNodeDiff>
  readonly addedEdges: ReadonlyArray<StepAlgebraEdge>
  readonly removedEdges: ReadonlyArray<StepAlgebraEdge>
  readonly modifiedEdges: ReadonlyArray<StepAlgebraEdgeDiff>
  readonly changedDecisionSettings: ReadonlyArray<StepAlgebraDecisionSettingDiff>
  readonly summary: string
}

const diffObjectFields = (
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): Array<string> => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const changed: Array<string> = []
  for (const key of [...keys].sort(utf8Compare)) {
    if (canonicalJsonStringify(a[key]) !== canonicalJsonStringify(b[key])) {
      changed.push(key)
    }
  }
  return changed
}

export const diffStepAlgebraGraphs = (
  base: StepAlgebraGraphV1,
  candidate: StepAlgebraGraphV1
): StepAlgebraGraphDiff => {
  const baseDigest = computeStepAlgebraGraphDigest(base)
  const candidateDigest = computeStepAlgebraGraphDigest(candidate)
  const baseStructureDigest = computeStepAlgebraStructureDigest(base)
  const candidateStructureDigest = computeStepAlgebraStructureDigest(candidate)

  const baseNodes = new Map(base.nodes.map((n) => [n.id, n]))
  const candNodes = new Map(candidate.nodes.map((n) => [n.id, n]))
  const allNodeIds = [...new Set([...baseNodes.keys(), ...candNodes.keys()])].sort(utf8Compare)

  const addedNodes: Array<StepAlgebraNode> = []
  const removedNodes: Array<StepAlgebraNode> = []
  const modifiedNodes: Array<StepAlgebraNodeDiff> = []

  for (const id of allNodeIds) {
    const b = baseNodes.get(id)
    const c = candNodes.get(id)
    if (!b && c) {
      addedNodes.push(c)
    } else if (b && !c) {
      removedNodes.push(b)
    } else if (b && c) {
      const changedFields = diffObjectFields(
        b as unknown as Record<string, unknown>,
        c as unknown as Record<string, unknown>
      )
      if (changedFields.length > 0) {
        modifiedNodes.push({ nodeId: id, before: b, after: c, changedFields })
      }
    }
  }

  const baseEdges = new Map(base.edges.map((e) => [e.id, e]))
  const candEdges = new Map(candidate.edges.map((e) => [e.id, e]))
  const allEdgeIds = [...new Set([...baseEdges.keys(), ...candEdges.keys()])].sort(utf8Compare)

  const addedEdges: Array<StepAlgebraEdge> = []
  const removedEdges: Array<StepAlgebraEdge> = []
  const modifiedEdges: Array<StepAlgebraEdgeDiff> = []

  for (const id of allEdgeIds) {
    const b = baseEdges.get(id)
    const c = candEdges.get(id)
    if (!b && c) {
      addedEdges.push(c)
    } else if (b && !c) {
      removedEdges.push(b)
    } else if (b && c) {
      const changedFields = diffObjectFields(
        b as unknown as Record<string, unknown>,
        c as unknown as Record<string, unknown>
      )
      if (changedFields.length > 0) {
        modifiedEdges.push({ edgeId: id, before: b, after: c, changedFields })
      }
    }
  }

  const baseSettings = base.decisionSettings ?? {}
  const candSettings = candidate.decisionSettings ?? {}
  const allSettingKeys = [
    ...new Set([...Object.keys(baseSettings), ...Object.keys(candSettings)])
  ].sort(utf8Compare)

  const changedDecisionSettings: Array<StepAlgebraDecisionSettingDiff> = []
  for (const key of allSettingKeys) {
    const b = baseSettings[key]
    const c = candSettings[key]
    if (b === undefined && c !== undefined) {
      changedDecisionSettings.push({ key, kind: "added", after: c })
    } else if (b !== undefined && c === undefined) {
      changedDecisionSettings.push({ key, kind: "removed", before: b })
    } else if (b !== undefined && c !== undefined && canonicalJsonStringify(b) !== canonicalJsonStringify(c)) {
      changedDecisionSettings.push({ key, kind: "modified", before: b, after: c })
    }
  }

  const identical = baseDigest === candidateDigest
  const structureChanged = baseStructureDigest !== candidateStructureDigest
  const thresholdsOnlyChange = !identical && !structureChanged
  const entryNodeChanged = base.entryNodeId !== candidate.entryNodeId

  const summary = identical
    ? `identical (${baseDigest.slice(0, 12)})`
    : thresholdsOnlyChange
      ? `thresholds-only diff: ${modifiedEdges.length} edge(s), ${changedDecisionSettings.length} setting(s)`
      : `structural diff: +${addedNodes.length}/-${removedNodes.length}/~${modifiedNodes.length} nodes, +${addedEdges.length}/-${removedEdges.length}/~${modifiedEdges.length} edges, ${changedDecisionSettings.length} setting(s)`

  return {
    baseDigest,
    candidateDigest,
    baseStructureDigest,
    candidateStructureDigest,
    identical,
    structureChanged,
    thresholdsOnlyChange,
    entryNodeChanged,
    addedNodes,
    removedNodes,
    modifiedNodes,
    addedEdges,
    removedEdges,
    modifiedEdges,
    changedDecisionSettings,
    summary
  }
}
