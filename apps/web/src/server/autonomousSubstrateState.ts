import {
  type ActionScopeKind,
  canonicalJsonStringify
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type EventFilterPredicate,
  type OutboundNetworkPolicyRule,
  resolveJsonPointer,
  type WorkflowRunStatus,
  type WorkflowStepDefinition
} from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  decryptProviderSecret,
  encryptProviderSecret,
  type ProviderVaultKeyRing
} from "./ProviderVaultCrypto.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

export interface StoredEventDefinition {
  readonly eventType: string
  readonly version: number
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly description: string
  readonly conversationPath: string | null
  readonly createdAtMs: number
}

export interface StoredEventOccurrence {
  readonly occurrenceId: string
  readonly eventType: string
  readonly version: number
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly subject: string | null
  readonly data: Readonly<Record<string, unknown>>
  readonly idempotencyKey: string | null
  readonly createdAtMs: number
}

export interface StoredSubscriptionDoc {
  readonly subscriptionId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly eventType: string
  filter: EventFilterPredicate | null
  readonly targetKind: "workflow" | "conversation" | "function"
  readonly targetId: string
  readonly sessionPolicy: "new" | "fixed" | "per_conversation"
  active: boolean
  revision: number
  readonly conversationSessions: Map<string, string>
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface StoredWorkflowRevision {
  readonly revision: number
  readonly steps: ReadonlyArray<WorkflowStepDefinition>
  readonly publishedAtMs: number
}

export interface StoredWorkflowDoc {
  readonly workflowId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  name: string
  description: string
  revision: number
  activeRevision: number | null
  readonly revisions: Map<number, StoredWorkflowRevision>
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface StoredWorkflowRunDoc {
  readonly runId: string
  readonly workflowId: string
  readonly workflowRevision: number
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly callerAccountId: string
  status: WorkflowRunStatus
  readonly input: Readonly<Record<string, unknown>>
  readonly stepOutputs: Record<string, unknown>
  resumeStepIndex: number
  waitingOnStepId: string | null
  waitingOnEventType: string | null
  waitingFilter: EventFilterPredicate | null
  error: { readonly code: string; readonly message: string } | null
  readonly startedAtMs: number
  updatedAtMs: number
  finishedAtMs: number | null
}

export interface StoredCutoffConfig {
  readonly tag: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  minBalanceFloorMicros: number
  tagMonthlyCapMicros: number
  maxConsecutiveFailures: number
  creditEventTripped: boolean
  consecutiveFailuresByLane: Map<string, number>
  trippedReason: string | null
  readonly updatedAtMs: number
}

export interface StoredSealedEgressRule {
  readonly rule: OutboundNetworkPolicyRule
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly ownerAccountId: string
  readonly secretEnc: string
  readonly keyVersion: string
  readonly createdAtMs: number
}

export const interpolateWorkflowValue = (
  template: unknown,
  ctx: {
    readonly input: Readonly<Record<string, unknown>>
    readonly steps: Readonly<Record<string, unknown>>
    readonly event?: unknown
    readonly item?: unknown
  }
): unknown => {
  if (typeof template === "string") {
    if (template === "$item") return ctx.item
    if (template.startsWith("$item/")) {
      return resolveJsonPointer(template.slice("$item".length), ctx.item).value
    }
    if (template === "$input") return ctx.input
    if (template.startsWith("$input/")) {
      return resolveJsonPointer(template.slice("$input".length), ctx.input).value
    }
    if (template === "$event") return ctx.event
    if (template.startsWith("$event/")) {
      return resolveJsonPointer(template.slice("$event".length), ctx.event).value
    }
    if (template.startsWith("$steps.")) {
      const rest = template.slice("$steps.".length)
      const slashIdx = rest.indexOf("/")
      if (slashIdx === -1) return ctx.steps[rest]
      const stepId = rest.slice(0, slashIdx)
      const ptr = rest.slice(slashIdx)
      return resolveJsonPointer(ptr, ctx.steps[stepId]).value
    }
    return template
  }
  if (Array.isArray(template)) {
    return template.map((el) => interpolateWorkflowValue(el, ctx))
  }
  if (template && typeof template === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      out[k] = interpolateWorkflowValue(v, ctx)
    }
    return out
  }
  return template
}

export const makeAutonomousSubstrateStore = (opts?: {
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}) => {
  const ring = opts?.keyRing ?? buildProviderVaultKeyRingFromEnv()
  const persist = opts?.persistence

  const events = new PersistedMap<StoredEventDefinition>(persist, "substrate.events")
  const occurrences = new PersistedMap<StoredEventOccurrence>(persist, "substrate.occurrences")
  const eventIdempotency = new PersistedMap<{
    readonly payloadHash: string
    readonly occurrenceId: string
    readonly expiresAtMs: number
  }>(persist, "substrate.event_idempotency")
  const subscriptions = new PersistedMap<StoredSubscriptionDoc>(
    persist,
    "substrate.subscriptions",
    {
      serialize: (s) => ({
        ...s,
        conversationSessions: Object.fromEntries(s.conversationSessions.entries())
      }),
      deserialize: (raw: any): StoredSubscriptionDoc => ({
        ...raw,
        conversationSessions: new Map(
          raw?.conversationSessions && typeof raw.conversationSessions === "object"
            ? Object.entries(raw.conversationSessions)
            : []
        )
      })
    }
  )
  const workflows = new PersistedMap<StoredWorkflowDoc>(persist, "substrate.workflows", {
    serialize: (w) => ({
      ...w,
      revisions: Array.from(w.revisions.entries())
    }),
    deserialize: (raw: any): StoredWorkflowDoc => ({
      ...raw,
      revisions: new Map(
        Array.isArray(raw?.revisions)
          ? raw.revisions.map(([rev, doc]: [number, StoredWorkflowRevision]) => [Number(rev), doc])
          : []
      )
    })
  })
  const workflowRuns = new PersistedMap<StoredWorkflowRunDoc>(persist, "substrate.workflow_runs")
  const cutoffConfigs = new PersistedMap<StoredCutoffConfig>(
    persist,
    "substrate.cutoff_configs",
    {
      serialize: (c) => ({
        ...c,
        consecutiveFailuresByLane: Object.fromEntries(c.consecutiveFailuresByLane.entries())
      }),
      deserialize: (raw: any): StoredCutoffConfig => ({
        ...raw,
        consecutiveFailuresByLane: new Map(
          raw?.consecutiveFailuresByLane && typeof raw.consecutiveFailuresByLane === "object"
            ? Object.entries(raw.consecutiveFailuresByLane).map(([k, v]) => [k, Number(v)])
            : []
        )
      })
    }
  )
  const tagSpendMicros = new PersistedMap<number>(persist, "substrate.tag_spend_micros")
  const egressRules = new PersistedMap<StoredSealedEgressRule>(persist, "substrate.egress_rules")
  const creditBalanceFloors = new PersistedMap<{
    readonly lastBalanceMicros: number
    readonly lowFloorMicros: number
  }>(persist, "substrate.credit_balance_floors")

  const sealEgressSecret = (
    ownerAccountId: string,
    policyId: string,
    rawSecret: string
  ): { readonly secretEnc: string; readonly keyVersion: string } =>
    encryptProviderSecret(
      ring,
      { accountId: ownerAccountId, providerAccountId: policyId },
      { secret: rawSecret }
    )

  const unsealEgressSecret = (doc: StoredSealedEgressRule): string => {
    const decoded = decryptProviderSecret<{ readonly secret: string }>(
      ring,
      { accountId: doc.ownerAccountId, providerAccountId: doc.rule.policy_id },
      doc.secretEnc
    )
    return decoded.secret
  }

  const computeOccurrencePayloadHash = (
    eventType: string,
    version: number,
    data: Readonly<Record<string, unknown>>
  ): string => canonicalJsonStringify({ eventType, version, data })

  return {
    events,
    occurrences,
    eventIdempotency,
    subscriptions,
    workflows,
    workflowRuns,
    cutoffConfigs,
    tagSpendMicros,
    egressRules,
    creditBalanceFloors,
    sealEgressSecret,
    unsealEgressSecret,
    computeOccurrencePayloadHash
  }
}
