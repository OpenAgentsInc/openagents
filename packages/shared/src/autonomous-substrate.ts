/**
 * Autonomous Workspace Substrate: Pub/Sub Events, 4-Level Filtered Subscriptions,
 * Declarative Durable Workflows (with Zero-Compute Event `wait`), Sandbox Outbound
 * Credential Proxy Rules (`outbound_network_policies`), and 4-Tripwire USD Cutoff Guard (#14469).
 *
 * Mirrors `#authority` `runtime/cloud/workflow-cutoff-policy.coax` (`85/85` mutants killed, `1` equivalent)
 * and `runtime/cloud/agent-proxy-policy.coax`.
 */
import { Schema } from "effect"

export const WC_MAX_WORKFLOW_STEPS = 100
export const WC_MAX_FOR_EACH_ITEMS = 1700
export const WC_MAX_PARALLEL_BRANCHES = 20
export const WC_MAX_RETRY_ATTEMPTS = 10
export const WC_MAX_EVENT_BYTES = 65_536
export const WC_MAX_DELIVERY_DEPTH = 8
export const MAX_FILTER_PREDICATE_DEPTH = 4
export const OA_PROXY_INJECTED_PLACEHOLDER = "oa-proxy-injected"

export type WorkflowStepErrorKind =
  | "transient"
  | "permission_denied"
  | "approval_required"
  | "invalid_input"
  | "insufficient_credit"
  | "conflict"

/**
 * Mirrors `runtime/cloud/workflow-cutoff-policy.coax` `wc_should_retry_step`.
 */
export const shouldRetryWorkflowStep = (
  errKind: WorkflowStepErrorKind,
  attempt: number,
  maxAttempts: number
): boolean => {
  if (errKind !== "transient") return false
  if (!Number.isInteger(maxAttempts) || maxAttempts < 2 || maxAttempts > WC_MAX_RETRY_ATTEMPTS) {
    return false
  }
  return Number.isInteger(attempt) && attempt >= 1 && attempt < maxAttempts
}

/**
 * Mirrors `runtime/cloud/workflow-cutoff-policy.coax` `wc_workflow_bounds_valid`.
 */
export const areWorkflowBoundsValid = (params: {
  readonly stepCount: number
  readonly forEachItems: number
  readonly maxParallel: number
}): boolean =>
  Number.isInteger(params.stepCount) &&
  params.stepCount >= 1 &&
  params.stepCount <= WC_MAX_WORKFLOW_STEPS &&
  Number.isInteger(params.forEachItems) &&
  params.forEachItems >= 0 &&
  params.forEachItems <= WC_MAX_FOR_EACH_ITEMS &&
  Number.isInteger(params.maxParallel) &&
  params.maxParallel >= 1 &&
  params.maxParallel <= WC_MAX_PARALLEL_BRANCHES

/**
 * Mirrors `runtime/cloud/workflow-cutoff-policy.coax` `wc_event_dispatch_admit`.
 */
export const admitEventDispatch = (params: {
  readonly payloadBytes: number
  readonly deliveryDepth: number
  readonly cutoffTripped: boolean
}): boolean =>
  !params.cutoffTripped &&
  Number.isInteger(params.payloadBytes) &&
  params.payloadBytes >= 1 &&
  params.payloadBytes <= WC_MAX_EVENT_BYTES &&
  Number.isInteger(params.deliveryDepth) &&
  params.deliveryDepth >= 0 &&
  params.deliveryDepth < WC_MAX_DELIVERY_DEPTH

export type CutoffDecisionKind =
  | "ok"
  | "cutoff_credit_event"
  | "cutoff_balance_floor"
  | "cutoff_tag_spend_cap"
  | "cutoff_failure_streak"
  | "soft_tier_70_warn"
  | "soft_tier_85_conserve"

/**
 * Mirrors `runtime/cloud/workflow-cutoff-policy.coax` `wc_evaluate_cutoff`.
 * All USD values are integer microdollars (`1 USD = 1_000_000` microdollars).
 */
export const evaluateFourTripwireCutoff = (params: {
  readonly creditEventTripped: boolean
  readonly balanceUsdMicros: number
  readonly minBalanceFloorMicros: number
  readonly tagPeriodSpendMicros: number
  readonly tagMonthlyCapMicros: number
  readonly consecutiveLaneFailures: number
  readonly maxConsecutiveFailures: number
}): CutoffDecisionKind => {
  if (params.creditEventTripped) return "cutoff_credit_event"
  if (
    params.minBalanceFloorMicros > 0 &&
    params.balanceUsdMicros < params.minBalanceFloorMicros
  ) {
    return "cutoff_balance_floor"
  }
  if (
    params.tagMonthlyCapMicros > 0 &&
    params.tagPeriodSpendMicros >= params.tagMonthlyCapMicros
  ) {
    return "cutoff_tag_spend_cap"
  }
  if (
    params.maxConsecutiveFailures < 1 ||
    params.consecutiveLaneFailures >= params.maxConsecutiveFailures
  ) {
    return "cutoff_failure_streak"
  }
  if (params.tagMonthlyCapMicros > 0) {
    if (params.tagPeriodSpendMicros * 100 >= params.tagMonthlyCapMicros * 85) {
      return "soft_tier_85_conserve"
    }
    if (params.tagPeriodSpendMicros * 100 >= params.tagMonthlyCapMicros * 70) {
      return "soft_tier_70_warn"
    }
  }
  return "ok"
}

export const isHardCutoffDecision = (decision: CutoffDecisionKind): boolean =>
  decision === "cutoff_credit_event" ||
  decision === "cutoff_balance_floor" ||
  decision === "cutoff_tag_spend_cap" ||
  decision === "cutoff_failure_streak"

export type CreditBalanceEventKind =
  | "none"
  | "billing.credit_exhausted"
  | "billing.credit_low"
  | "billing.credit_topped_up"

/**
 * Mirrors `#authority` `apps/cli/rpc-rules.coax` `rpc_credit_event_kind`.
 */
export const evaluateCreditBalanceTransition = (params: {
  readonly prevMicros: number
  readonly nextMicros: number
  readonly lowFloorMicros: number
}): CreditBalanceEventKind => {
  const prev = Math.trunc(params.prevMicros)
  const next = Math.trunc(params.nextMicros)
  const floor = Math.trunc(params.lowFloorMicros)
  if (next > prev) return "billing.credit_topped_up"
  if (next <= 0 && prev > 0) return "billing.credit_exhausted"
  if (next > 0 && next <= floor && prev > floor) return "billing.credit_low"
  return "none"
}

export const formatUsdMicrosDecimal = (usdMicros: number): string => {
  const clean = Math.max(0, Math.trunc(usdMicros))
  const whole = Math.floor(clean / 1_000_000)
  const frac = String(clean % 1_000_000).padStart(6, "0").replace(/0+$/, "")
  return frac.length === 0
    ? `${whole}.00`
    : frac.length === 1
      ? `${whole}.${frac}0`
      : `${whole}.${frac}`
}

// ---- RFC 6901 JSON Pointer & 4-Level Subscription Filter Predicates ----

export const resolveJsonPointer = (
  pointer: string,
  target: unknown
): { readonly found: boolean; readonly value: unknown } => {
  const clean = pointer.trim()
  if (clean === "" || clean === "/") return { found: true, value: target }
  if (!clean.startsWith("/")) return { found: false, value: undefined }
  const segments = clean
    .slice(1)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
  let cur: unknown = target
  for (const seg of segments) {
    if (cur === null || typeof cur !== "object") return { found: false, value: undefined }
    if (Array.isArray(cur)) {
      const idx = Number.parseInt(seg, 10)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) {
        return { found: false, value: undefined }
      }
      cur = cur[idx]
    } else {
      const rec = cur as Record<string, unknown>
      if (!Object.prototype.hasOwnProperty.call(rec, seg)) {
        return { found: false, value: undefined }
      }
      cur = rec[seg]
    }
  }
  return { found: true, value: cur }
}

export type EventFilterPredicate =
  | { readonly op: "eq"; readonly pointer: string; readonly value: string | number | boolean | null }
  | {
      readonly op: "in"
      readonly pointer: string
      readonly values: ReadonlyArray<string | number | boolean | null>
    }
  | { readonly op: "exists"; readonly pointer: string; readonly exists: boolean }
  | { readonly op: "all"; readonly predicates: ReadonlyArray<EventFilterPredicate> }
  | { readonly op: "any"; readonly predicates: ReadonlyArray<EventFilterPredicate> }

export const validateFilterPredicateDepth = (
  pred: EventFilterPredicate,
  depth = 1
): boolean => {
  if (depth > MAX_FILTER_PREDICATE_DEPTH) return false
  if (pred.op === "eq" || pred.op === "in" || pred.op === "exists") {
    return typeof pred.pointer === "string" && pred.pointer.startsWith("/")
  }
  if (pred.op === "all" || pred.op === "any") {
    return (
      Array.isArray(pred.predicates) &&
      pred.predicates.length >= 1 &&
      pred.predicates.length <= 20 &&
      pred.predicates.every((child) => validateFilterPredicateDepth(child, depth + 1))
    )
  }
  return false
}

export const evaluateSubscriptionFilter = (
  pred: EventFilterPredicate | null | undefined,
  data: unknown
): boolean => {
  if (!pred) return true
  if (pred.op === "eq") {
    const res = resolveJsonPointer(pred.pointer, data)
    return res.found && res.value === pred.value
  }
  if (pred.op === "in") {
    const res = resolveJsonPointer(pred.pointer, data)
    return res.found && pred.values.some((v) => v === res.value)
  }
  if (pred.op === "exists") {
    const res = resolveJsonPointer(pred.pointer, data)
    return res.found === pred.exists
  }
  if (pred.op === "all") {
    return pred.predicates.every((c) => evaluateSubscriptionFilter(c, data))
  }
  if (pred.op === "any") {
    return pred.predicates.some((c) => evaluateSubscriptionFilter(c, data))
  }
  return false
}

// ---- Declarative Durable Workflow DAG Types ----

export type WorkflowStepDefinition =
  | {
      readonly id: string
      readonly kind: "call.action"
      readonly action: string
      readonly input?: Readonly<Record<string, unknown>> | undefined
      readonly max_attempts?: number | undefined
    }
  | {
      readonly id: string
      readonly kind: "for_each"
      readonly items_pointer: string
      readonly item_var?: string | undefined
      readonly max_parallel?: number | undefined
      readonly action: string
      readonly input_template?: Readonly<Record<string, unknown>> | undefined
    }
  | {
      readonly id: string
      readonly kind: "parallel"
      readonly branches: ReadonlyArray<{
        readonly id: string
        readonly action: string
        readonly input?: Readonly<Record<string, unknown>> | undefined
      }>
    }
  | {
      readonly id: string
      readonly kind: "wait"
      readonly event_type: string
      readonly filter?: EventFilterPredicate | undefined
      readonly timeout_seconds?: number | undefined
    }

export type WorkflowRunStatus =
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"

// ---- Sandbox Outbound Credential Proxy (`outbound_network_policies`) ----

export const OutboundNetworkPolicyRuleSchema = Schema.Struct({
  policy_id: Schema.String,
  vault_id: Schema.String,
  credential_name: Schema.String,
  hosts: Schema.Array(Schema.String),
  header_name: Schema.optional(Schema.String),
  format: Schema.Literals(["bearer", "basic", "raw"]),
  username: Schema.optional(Schema.String),
  allow_mutating_methods: Schema.optional(Schema.Boolean)
})
export type OutboundNetworkPolicyRule = typeof OutboundNetworkPolicyRuleSchema.Type

export type EgressProxyEvaluationResult =
  | {
      readonly decision: "inject"
      readonly matchedRule: OutboundNetworkPolicyRule
      readonly headerName: string
    }
  | {
      readonly decision: "deny"
      readonly code:
        | "unregistered_domain"
        | "domain_collision"
        | "browser_credential_blocked"
        | "method_not_allowed"
        | "insecure_upstream"
      readonly message: string
    }

/**
 * Mirrors `runtime/cloud/agent-proxy-policy.coax` `ap_evaluate_egress`:
 *  - Requires HTTPS upstream (except explicit `127.0.0.1` / `localhost` loopback test targets when `allowLoopbackForTest` is true).
 *  - Rejects browser `Sec-Fetch-Site` requests carrying placeholders (`AP_DENY_BROWSER_CREDENTIAL`).
 *  - Enforces unique domain ownership across active rules (`AP_DENY_DOMAIN_COLLISION`).
 *  - Enforces `allow_mutating_methods` (`POST/PUT/PATCH/DELETE`) unless explicitly permitted (`AP_DENY_METHOD_NOT_ALLOWED`).
 */
export const evaluateOutboundNetworkPolicy = (params: {
  readonly targetUrl: string
  readonly method: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly rules: ReadonlyArray<OutboundNetworkPolicyRule>
  readonly allowLoopbackForTest?: boolean | undefined
}): EgressProxyEvaluationResult => {
  let parsed: URL
  try {
    parsed = new URL(params.targetUrl)
  } catch {
    return {
      decision: "deny",
      code: "insecure_upstream",
      message: `Invalid target URL '${params.targetUrl}'.`
    }
  }
  const host = parsed.hostname.toLowerCase()
  const isLoopback = host === "127.0.0.1" || host === "localhost"
  if (parsed.protocol !== "https:" && !(params.allowLoopbackForTest === true && isLoopback && parsed.protocol === "http:")) {
    return {
      decision: "deny",
      code: "insecure_upstream",
      message: "Outbound credential proxy requires https:// targets."
    }
  }

  const matchingRules = params.rules.filter((r) =>
    r.hosts.some((pattern) => {
      const clean = pattern.trim().toLowerCase()
      if (clean.startsWith("*.")) {
        const suffix = clean.slice(1)
        return host.endsWith(suffix) && host.length > suffix.length
      }
      return host === clean
    })
  )

  if (matchingRules.length === 0) {
    return {
      decision: "deny",
      code: "unregistered_domain",
      message: `Host '${host}' is not covered by any outbound_network_policies rule.`
    }
  }
  if (matchingRules.length > 1) {
    return {
      decision: "deny",
      code: "domain_collision",
      message: `Host '${host}' matches multiple outbound_network_policies rules; domain ownership must be unique.`
    }
  }

  const rule = matchingRules[0]!
  const headerName = (rule.header_name?.trim() || "Authorization")
  const hasSecFetchSite =
    Object.keys(params.headers).some((k) => k.toLowerCase() === "sec-fetch-site")
  const existingHeaderVal =
    Object.entries(params.headers).find(([k]) => k.toLowerCase() === headerName.toLowerCase())?.[1] ?? ""
  const hasPlaceholder =
    existingHeaderVal.includes(OA_PROXY_INJECTED_PLACEHOLDER) ||
    /\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}/.test(existingHeaderVal)

  if (hasSecFetchSite && (hasPlaceholder || existingHeaderVal.length === 0)) {
    return {
      decision: "deny",
      code: "browser_credential_blocked",
      message: "Browser requests carrying Sec-Fetch-Site cannot trigger outbound credential injection."
    }
  }

  const upperMethod = params.method.toUpperCase()
  const isMutating =
    upperMethod !== "GET" && upperMethod !== "HEAD" && upperMethod !== "OPTIONS"
  if (isMutating && rule.allow_mutating_methods !== true) {
    return {
      decision: "deny",
      code: "method_not_allowed",
      message: `Rule '${rule.policy_id}' permits read-only HTTP methods only; '${upperMethod}' denied.`
    }
  }

  return {
    decision: "inject",
    matchedRule: rule,
    headerName
  }
}

export const formatInjectedSecretHeaderValue = (
  rule: OutboundNetworkPolicyRule,
  rawSecret: string
): string => {
  if (rule.format === "bearer") return `Bearer ${rawSecret}`
  if (rule.format === "basic") {
    const user = rule.username ?? "x-access-token"
    const bytes = new TextEncoder().encode(`${user}:${rawSecret}`)
    let bin = ""
    for (const b of bytes) bin += String.fromCharCode(b)
    return `Basic ${btoa(bin)}`
  }
  return rawSecret
}
