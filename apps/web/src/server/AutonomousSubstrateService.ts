import { randomBytes } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  type ActionScopeKind,
  admitCasRevision,
  canonicalJsonStringify
} from "@openagentsinc/shared/action-catalog.ts"
import {
  admitEventDispatch,
  areWorkflowBoundsValid,
  type EventFilterPredicate,
  evaluateFourTripwireCutoff,
  evaluateOutboundNetworkPolicy,
  evaluateSubscriptionFilter,
  formatInjectedSecretHeaderValue,
  formatUsdMicrosDecimal,
  isHardCutoffDecision,
  type OutboundNetworkPolicyRule,
  resolveJsonPointer,
  shouldRetryWorkflowStep,
  validateFilterPredicateDepth,
  type WorkflowStepDefinition,
  type WorkflowStepErrorKind
} from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import {
  interpolateWorkflowValue,
  makeAutonomousSubstrateStore,
  type StoredCutoffConfig,
  type StoredEventOccurrence,
  type StoredSubscriptionDoc,
  type StoredWorkflowDoc,
  type StoredWorkflowRunDoc
} from "./autonomousSubstrateState.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000

const classifyInvokeErrorForRetry = (err: ActionInvokeError): WorkflowStepErrorKind => {
  if (err.code === "permission_denied" || err.code === "insufficient_scope") {
    return "permission_denied"
  }
  if (err.code === "approval_required") return "approval_required"
  if (err.code === "invalid_input" || err.code === "unsupported_version") return "invalid_input"
  if (err.code === "insufficient_credit") return "insufficient_credit"
  if (err.code === "conflict") return "conflict"
  if (err.status >= 500 || err.status === 429) return "transient"
  return "invalid_input"
}

export interface EgressProxyExecuteInput {
  readonly accountId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly url: string
  readonly method?: string | undefined
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined
  readonly body?: string | undefined
  readonly allowLoopbackForTest?: boolean | undefined
}

export interface EgressProxyExecuteOutput {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly injected_policy_id: string
  readonly injected_header: string
}

export interface AutonomousSubstrateServiceApi {
  readonly executeEgressProxyRequest: (
    input: EgressProxyExecuteInput
  ) => Effect.Effect<EgressProxyExecuteOutput, ActionInvokeError>
}

export const makeAutonomousSubstrateServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly allowLoopbackEgressForTest?: boolean | undefined
}): AutonomousSubstrateServiceApi => {
  const { actionInvoke, creditLedger, allowLoopbackEgressForTest } = deps
  const st = makeAutonomousSubstrateStore()

  const isScopeTagCutoffTripped = (scope: ActionScopeKind, scopeId: string): boolean => {
    for (const cfg of st.cutoffConfigs.values()) {
      if (cfg.scope === scope && cfg.scopeId === scopeId && cfg.trippedReason !== null) {
        return true
      }
    }
    return false
  }

  const pauseTaggedSubscriptions = (
    scope: ActionScopeKind,
    scopeId: string,
    tag: string
  ): Array<string> => {
    const taggedTargets = actionInvoke.listTaggedTargetsSync(scope, scopeId, tag)
    const subIds = new Set(
      taggedTargets.filter((t) => t.resource_type === "subscription").map((t) => t.resource_id)
    )
    const paused: Array<string> = []
    for (const sub of st.subscriptions.values()) {
      if (sub.scope !== scope || sub.scopeId !== scopeId || !sub.active) continue
      if (subIds.size === 0 || subIds.has(sub.subscriptionId)) {
        sub.active = false
        sub.revision += 1
        sub.updatedAtMs = Date.now()
        paused.push(sub.subscriptionId)
      }
    }
    return paused
  }

  const invokeStepWithRetries = (params: {
    readonly caller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly action: string
    readonly input: Readonly<Record<string, unknown>>
    readonly maxAttempts: number
  }): Effect.Effect<unknown, ActionInvokeError> => {
    const loop = (attempt: number): Effect.Effect<unknown, ActionInvokeError> =>
      actionInvoke
        .invoke({
          caller: params.caller,
          request: {
            action: params.action,
            input: params.input,
            scope: params.scope,
            scope_id: params.scopeId,
            options: { version: 1 }
          }
        })
        .pipe(
          Effect.map((env) => env.result),
          Effect.catch((err) => {
            const errKind = classifyInvokeErrorForRetry(err)
            if (shouldRetryWorkflowStep(errKind, attempt, params.maxAttempts)) {
              return loop(attempt + 1)
            }
            return Effect.fail(err)
          })
        )
    return loop(1)
  }

  const advanceWorkflowRun = (
    run: StoredWorkflowRunDoc,
    steps: ReadonlyArray<WorkflowStepDefinition>,
    caller: ActionCallerContext,
    wakingEvent?: StoredEventOccurrence | undefined
  ): Effect.Effect<StoredWorkflowRunDoc> =>
    Effect.gen(function*() {
      if (wakingEvent && run.waitingOnStepId) {
        run.stepOutputs[run.waitingOnStepId] = {
          occurrence_id: wakingEvent.occurrenceId,
          event_type: wakingEvent.eventType,
          subject: wakingEvent.subject,
          data: wakingEvent.data
        }
        run.waitingOnStepId = null
        run.waitingOnEventType = null
        run.waitingFilter = null
        run.status = "running"
      }

      while (run.resumeStepIndex < steps.length) {
        if (run.status === "cancelled") return run
        const step = steps[run.resumeStepIndex]!

        if (step.kind === "wait") {
          run.status = "waiting"
          run.waitingOnStepId = step.id
          run.waitingOnEventType = step.event_type
          run.waitingFilter = step.filter ?? null
          run.resumeStepIndex += 1
          run.updatedAtMs = Date.now()
          return run
        }

        if (step.kind === "call.action") {
          const resolvedInput = interpolateWorkflowValue(step.input ?? {}, {
            input: run.input,
            steps: run.stepOutputs,
            event: wakingEvent?.data
          })
          const inputObj =
            resolvedInput && typeof resolvedInput === "object" && !Array.isArray(resolvedInput)
              ? (resolvedInput as Record<string, unknown>)
              : {}
          const maxAttempts = step.max_attempts ?? 1
          const stepRes = yield* invokeStepWithRetries({
            caller,
            scope: run.scope,
            scopeId: run.scopeId,
            action: step.action,
            input: inputObj,
            maxAttempts
          }).pipe(Effect.result)

          if (stepRes._tag === "Failure") {
            run.status = "failed"
            run.error = { code: stepRes.failure.code, message: stepRes.failure.message }
            run.updatedAtMs = Date.now()
            run.finishedAtMs = run.updatedAtMs
            return run
          }
          run.stepOutputs[step.id] = stepRes.success
          run.resumeStepIndex += 1
          continue
        }

        if (step.kind === "for_each") {
          const ptr = resolveJsonPointer(step.items_pointer, {
            input: run.input,
            steps: run.stepOutputs
          })
          const rawItems = Array.isArray(ptr.value)
            ? ptr.value
            : Array.isArray(resolveJsonPointer(step.items_pointer, run.input).value)
              ? (resolveJsonPointer(step.items_pointer, run.input).value as Array<unknown>)
              : []
          if (rawItems.length > 1700) {
            run.status = "failed"
            run.error = {
              code: "invalid_input",
              message: `for_each items (${rawItems.length}) exceed limit of 1,700.`
            }
            run.finishedAtMs = Date.now()
            return run
          }
          const concurrency = Math.max(1, Math.min(20, step.max_parallel ?? 5))
          const itemEffects = rawItems.map((item) => {
            const resolved = interpolateWorkflowValue(step.input_template ?? {}, {
              input: run.input,
              steps: run.stepOutputs,
              item
            })
            const inputObj =
              resolved && typeof resolved === "object" && !Array.isArray(resolved)
                ? (resolved as Record<string, unknown>)
                : {}
            return invokeStepWithRetries({
              caller,
              scope: run.scope,
              scopeId: run.scopeId,
              action: step.action,
              input: inputObj,
              maxAttempts: 1
            })
          })
          const batchRes = yield* Effect.all(itemEffects, { concurrency }).pipe(Effect.result)
          if (batchRes._tag === "Failure") {
            run.status = "failed"
            run.error = { code: batchRes.failure.code, message: batchRes.failure.message }
            run.finishedAtMs = Date.now()
            return run
          }
          run.stepOutputs[step.id] = batchRes.success
          run.resumeStepIndex += 1
          continue
        }

        if (step.kind === "parallel") {
          const branchEffects = step.branches.map((br) => {
            const resolved = interpolateWorkflowValue(br.input ?? {}, {
              input: run.input,
              steps: run.stepOutputs
            })
            const inputObj =
              resolved && typeof resolved === "object" && !Array.isArray(resolved)
                ? (resolved as Record<string, unknown>)
                : {}
            return invokeStepWithRetries({
              caller,
              scope: run.scope,
              scopeId: run.scopeId,
              action: br.action,
              input: inputObj,
              maxAttempts: 1
            }).pipe(Effect.map((val) => [br.id, val] as const))
          })
          const parRes = yield* Effect.all(branchEffects, { concurrency: "unbounded" }).pipe(
            Effect.result
          )
          if (parRes._tag === "Failure") {
            run.status = "failed"
            run.error = { code: parRes.failure.code, message: parRes.failure.message }
            run.finishedAtMs = Date.now()
            return run
          }
          const branchMap: Record<string, unknown> = {}
          for (const [bid, val] of parRes.success) branchMap[bid] = val
          run.stepOutputs[step.id] = branchMap
          run.resumeStepIndex += 1
        }
      }

      run.status = "succeeded"
      run.updatedAtMs = Date.now()
      run.finishedAtMs = run.updatedAtMs
      return run
    })

  const parseSteps = (raw: unknown): ReadonlyArray<WorkflowStepDefinition> => {
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: "Workflow requires 1..100 step definitions."
      })
    }
    let maxParallel = 1
    for (const s of raw) {
      if (!s || typeof s !== "object") {
        throw new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Each workflow step must be an object."
        })
      }
      const rec = s as Record<string, unknown>
      if (typeof rec["id"] !== "string" || rec["id"].trim().length === 0) {
        throw new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Each step requires a non-empty 'id'."
        })
      }
      const kind = rec["kind"]
      if (
        kind !== "call.action" &&
        kind !== "for_each" &&
        kind !== "parallel" &&
        kind !== "wait"
      ) {
        throw new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: `Unsupported step kind '${String(kind)}'.`
        })
      }
      if (kind === "parallel") {
        const branches = Array.isArray(rec["branches"]) ? rec["branches"] : []
        if (branches.length < 1 || branches.length > 20) {
          throw new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "'parallel' step requires 1..20 branches."
          })
        }
        maxParallel = Math.max(maxParallel, branches.length)
      }
      if (kind === "for_each" && typeof rec["max_parallel"] === "number") {
        maxParallel = Math.max(maxParallel, rec["max_parallel"])
      }
      if (kind === "wait" && rec["filter"] !== undefined && rec["filter"] !== null) {
        if (!validateFilterPredicateDepth(rec["filter"] as EventFilterPredicate)) {
          throw new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Invalid 'wait' filter predicate (exceeds depth 4 or invalid JSON pointer)."
          })
        }
      }
    }
    if (!areWorkflowBoundsValid({ stepCount: raw.length, forEachItems: 0, maxParallel })) {
      throw new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: "Workflow exceeds step (<=100) or parallelism (<=20) bounds."
      })
    }
    return raw as ReadonlyArray<WorkflowStepDefinition>
  }

  const toPublicRun = (r: StoredWorkflowRunDoc) => ({
    run_id: r.runId,
    workflow_id: r.workflowId,
    workflow_revision: r.workflowRevision,
    scope: r.scope,
    scope_id: r.scopeId,
    status: r.status,
    waiting_on_event_type: r.waitingOnEventType,
    waiting_on_step_id: r.waitingOnStepId,
    step_outputs: { ...r.stepOutputs },
    error: r.error,
    started_at_ms: r.startedAtMs,
    updated_at_ms: r.updatedAtMs,
    finished_at_ms: r.finishedAtMs
  })

  const executeEgressProxyRequest: AutonomousSubstrateServiceApi["executeEgressProxyRequest"] = (
    req
  ) =>
    Effect.gen(function*() {
      const scopedRules: Array<{
        readonly doc: NonNullable<ReturnType<typeof st.egressRules.get>>
        readonly rule: OutboundNetworkPolicyRule
      }> = []
      for (const doc of st.egressRules.values()) {
        if (doc.scope === req.scope && doc.scopeId === req.scopeId) {
          scopedRules.push({ doc, rule: doc.rule })
        }
      }

      const evalRes = evaluateOutboundNetworkPolicy({
        targetUrl: req.url,
        method: req.method ?? "GET",
        headers: req.headers ?? {},
        rules: scopedRules.map((x) => x.rule),
        allowLoopbackForTest:
          req.allowLoopbackForTest === true || allowLoopbackEgressForTest === true
      })

      if (evalRes.decision === "deny") {
        const status = evalRes.code === "method_not_allowed" || evalRes.code === "browser_credential_blocked" ? 403 : 400
        return yield* Effect.fail(
          new ActionInvokeError({
            status,
            code: evalRes.code,
            message: evalRes.message,
            outcome: "not_started"
          })
        )
      }

      const matchedDoc = scopedRules.find(
        (x) => x.rule.policy_id === evalRes.matchedRule.policy_id
      )?.doc
      if (!matchedDoc) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: "Matched egress rule credential not found.",
            outcome: "not_started"
          })
        )
      }

      const rawSecret = yield* Effect.try({
        try: () => st.unsealEgressSecret(matchedDoc),
        catch: () =>
          new ActionInvokeError({
            status: 500,
            code: "decrypt_failed",
            message: "Failed to decrypt sealed outbound network policy credential.",
            outcome: "not_started"
          })
      })

      const outHeaders = new Headers()
      for (const [k, v] of Object.entries(req.headers ?? {})) {
        if (v === undefined) continue
        const low = k.toLowerCase()
        if (
          low === "host" ||
          low === "content-length" ||
          low === evalRes.headerName.toLowerCase() ||
          low.startsWith("x-oa-")
        ) {
          continue
        }
        outHeaders.set(k, v)
      }
      outHeaders.set(
        evalRes.headerName,
        formatInjectedSecretHeaderValue(evalRes.matchedRule, rawSecret)
      )

      const method = (req.method ?? "GET").toUpperCase()
      const upstreamResp = yield* Effect.tryPromise({
        try: async () => {
          const r = await fetch(req.url, {
            method,
            headers: outHeaders,
            ...(method !== "GET" && method !== "HEAD" && req.body !== undefined
              ? { body: req.body }
              : {}),
            signal: AbortSignal.timeout(15_000)
          })
          const text = await r.text()
          const safeHeaders: Record<string, string> = {}
          r.headers.forEach((v, k) => {
            const lk = k.toLowerCase()
            if (lk !== "set-cookie" && lk !== "authorization") safeHeaders[lk] = v
          })
          return { status: r.status, headers: safeHeaders, body: text }
        },
        catch: (err) =>
          new ActionInvokeError({
            status: 502,
            code: "upstream_error",
            message: err instanceof Error ? err.message : "Upstream HTTPS request failed.",
            outcome: "unknown"
          })
      })

      return {
        status: upstreamResp.status,
        headers: upstreamResp.headers,
        body: upstreamResp.body,
        injected_policy_id: evalRes.matchedRule.policy_id,
        injected_header: evalRes.headerName
      }
    })

  const objSchema = (required: ReadonlyArray<string> = []) => ({
    type: "object",
    ...(required.length > 0 ? { required } : {})
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.event.create",
      version: 1,
      description: "Define a versioned custom workspace event (`publisher.event`, optional `conversation_path`).",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["event_type"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const eventType =
            typeof input["event_type"] === "string" ? input["event_type"].trim() : ""
          const version =
            typeof input["version"] === "number" && Number.isInteger(input["version"]) && input["version"] > 0
              ? input["version"]
              : 1
          if (eventType.length < 3 || !eventType.includes(".")) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'event_type' must be a dotted namespace name (e.g. 'acme.pr.updated')."
            })
          }
          const conversationPath =
            typeof input["conversation_path"] === "string" && input["conversation_path"].startsWith("/")
              ? input["conversation_path"].trim()
              : null
          const key = `${scope}:${scopeId}:${eventType}@v${version}`
          const doc = {
            eventType,
            version,
            scope,
            scopeId,
            description: typeof input["description"] === "string" ? input["description"] : "",
            conversationPath,
            createdAtMs: Date.now()
          }
          st.events.set(key, doc)
          return {
            event: {
              event_type: doc.eventType,
              version: doc.version,
              conversation_path: doc.conversationPath,
              description: doc.description
            }
          }
        })
    },
    {
      name: "openagents.event.list",
      version: 1,
      description: "List workspace event definitions.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const items = Array.from(st.events.values()).filter(
            (e) => e.scope === scope && e.scopeId === scopeId
          )
          return { events: items, count: items.length }
        })
    },
    {
      name: "openagents.subscription.create",
      version: 1,
      description:
        "Subscribe a durable Workflow or Conversation handler (`new | fixed | per_conversation`) to an event with optional 4-level structured filter.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["event_type", "target_kind", "target_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const eventType =
            typeof input["event_type"] === "string" ? input["event_type"].trim() : ""
          const targetKind = input["target_kind"]
          const targetId = typeof input["target_id"] === "string" ? input["target_id"].trim() : ""
          if (
            eventType.length === 0 ||
            (targetKind !== "workflow" && targetKind !== "conversation") ||
            targetId.length === 0
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Requires 'event_type', 'target_kind' ('workflow' | 'conversation'), and 'target_id'."
            })
          }
          let filter: EventFilterPredicate | null = null
          if (input["filter"] !== undefined && input["filter"] !== null) {
            const candidate = input["filter"] as EventFilterPredicate
            if (!validateFilterPredicateDepth(candidate)) {
              throw new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "Filter predicate exceeds maximum nesting depth of 4 or has invalid pointer."
              })
            }
            filter = candidate
          }
          const sessionPolicy: "new" | "fixed" | "per_conversation" =
            input["session_policy"] === "fixed" || input["session_policy"] === "per_conversation"
              ? input["session_policy"]
              : "new"
          const nowMs = Date.now()
          const sub: StoredSubscriptionDoc = {
            subscriptionId: `sub_${randomBytes(8).toString("hex")}`,
            scope,
            scopeId,
            eventType,
            filter,
            targetKind,
            targetId,
            sessionPolicy,
            active: true,
            revision: 1,
            conversationSessions: new Map(),
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          st.subscriptions.set(sub.subscriptionId, sub)
          return {
            subscription: {
              subscription_id: sub.subscriptionId,
              event_type: sub.eventType,
              target_kind: sub.targetKind,
              target_id: sub.targetId,
              session_policy: sub.sessionPolicy,
              active: sub.active,
              revision: sub.revision
            }
          }
        })
    },
    {
      name: "openagents.subscription.update",
      version: 1,
      description: "Pause or resume an event subscription with CAS expected_revision.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["subscription_id", "active", "expected_revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const id =
            typeof input["subscription_id"] === "string" ? input["subscription_id"].trim() : ""
          const sub = st.subscriptions.get(id)
          if (!sub || sub.scope !== scope || sub.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Subscription '${id}' not found.`
            })
          }
          const expectedRev =
            typeof input["expected_revision"] === "number" ? input["expected_revision"] : undefined
          const cas = admitCasRevision(true, expectedRev, sub.revision)
          if (cas !== "ok") {
            throw new ActionInvokeError({
              status: cas === "missing" ? 400 : 409,
              code: cas === "missing" ? "invalid_input" : "conflict",
              message: `Subscription revision mismatch (current: ${sub.revision}).`,
              currentRevision: sub.revision
            })
          }
          sub.active = Boolean(input["active"])
          sub.revision += 1
          sub.updatedAtMs = Date.now()
          return {
            subscription: {
              subscription_id: sub.subscriptionId,
              active: sub.active,
              revision: sub.revision
            }
          }
        })
    },
    {
      name: "openagents.subscription.list",
      version: 1,
      description: "List event subscriptions in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const subs = Array.from(st.subscriptions.values())
            .filter((s) => s.scope === scope && s.scopeId === scopeId)
            .map((s) => ({
              subscription_id: s.subscriptionId,
              event_type: s.eventType,
              target_kind: s.targetKind,
              target_id: s.targetId,
              session_policy: s.sessionPolicy,
              active: s.active,
              revision: s.revision
            }))
          return { subscriptions: subs, count: subs.length }
        })
    },
    {
      name: "openagents.event.dispatch",
      version: 1,
      description:
        "Dispatch a <=64 KiB event occurrence with 30-day idempotency_key dedupe, waking matching subscriptions and resuming parked zero-compute `wait` workflow runs.",
      effect: "use",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["event_type", "data"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const eventType =
            typeof input["event_type"] === "string" ? input["event_type"].trim() : ""
          const version =
            typeof input["version"] === "number" && Number.isInteger(input["version"])
              ? input["version"]
              : 1
          const dataObj =
            input["data"] && typeof input["data"] === "object" && !Array.isArray(input["data"])
              ? (input["data"] as Record<string, unknown>)
              : null
          if (eventType.length === 0 || !dataObj) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "Requires 'event_type' and JSON object 'data'."
              })
            )
          }

          const depth = typeof input["delivery_depth"] === "number" ? input["delivery_depth"] : 0
          const payloadBytes = Buffer.byteLength(canonicalJsonStringify(dataObj), "utf8")
          const cutoffTripped = isScopeTagCutoffTripped(scope, scopeId)
          if (!admitEventDispatch({ payloadBytes, deliveryDepth: depth, cutoffTripped })) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: cutoffTripped ? 429 : 400,
                code: cutoffTripped ? "cutoff_active" : "invalid_input",
                message: cutoffTripped
                  ? "Workspace spend/failure cutoff guard is active; event dispatch halted."
                  : "Event payload exceeds 64 KiB or delivery loop depth >= 8."
              })
            )
          }

          const nowMs = Date.now()
          const idempKey =
            typeof input["idempotency_key"] === "string" && input["idempotency_key"].trim().length > 0
              ? input["idempotency_key"].trim()
              : null
          const payloadHash = st.computeOccurrencePayloadHash(eventType, version, dataObj)

          if (idempKey) {
            const dedupeKey = `${scope}:${scopeId}:${eventType}:${idempKey}`
            const existing = st.eventIdempotency.get(dedupeKey)
            if (existing && existing.expiresAtMs > nowMs) {
              if (existing.payloadHash !== payloadHash) {
                return yield* Effect.fail(
                  new ActionInvokeError({
                    status: 409,
                    code: "conflict",
                    message: `Event idempotency_key '${idempKey}' already used with a different payload.`
                  })
                )
              }
              return {
                occurrence_id: existing.occurrenceId,
                deduplicated: true,
                resumed_workflow_runs: [],
                triggered_subscriptions: []
              }
            }
          }

          const occurrenceId = `occ_${randomBytes(8).toString("hex")}`
          const occ: StoredEventOccurrence = {
            occurrenceId,
            eventType,
            version,
            scope,
            scopeId,
            subject: typeof input["subject"] === "string" ? input["subject"] : null,
            data: dataObj,
            idempotencyKey: idempKey,
            createdAtMs: nowMs
          }
          st.occurrences.set(occurrenceId, occ)
          if (idempKey) {
            st.eventIdempotency.set(`${scope}:${scopeId}:${eventType}:${idempKey}`, {
              payloadHash,
              occurrenceId,
              expiresAtMs: nowMs + THIRTY_DAYS_MS
            })
          }

          // If billing.credit_low or billing.credit_exhausted arrives, trip matching cutoff configs!
          if (
            eventType === "billing.credit_low" ||
            eventType === "billing.credit_exhausted"
          ) {
            for (const cfg of st.cutoffConfigs.values()) {
              if (cfg.scope === scope && cfg.scopeId === scopeId) {
                cfg.creditEventTripped = true
                cfg.trippedReason = "cutoff_credit_event"
                pauseTaggedSubscriptions(scope, scopeId, cfg.tag)
              }
            }
          }

          // 1. Resume parked zero-compute `wait` workflow runs matching eventType + filter
          const resumedRuns: Array<string> = []
          for (const run of st.workflowRuns.values()) {
            if (
              run.scope === scope &&
              run.scopeId === scopeId &&
              run.status === "waiting" &&
              run.waitingOnEventType === eventType &&
              evaluateSubscriptionFilter(run.waitingFilter, dataObj)
            ) {
              const wf = st.workflows.get(run.workflowId)
              const rev = wf?.revisions.get(run.workflowRevision)
              if (rev) {
                yield* advanceWorkflowRun(run, rev.steps, caller, occ)
                resumedRuns.push(run.runId)
              }
            }
          }

          // 2. Deliver to matching active subscriptions (`workflow` or `per_conversation` session)
          const triggeredSubscriptions: Array<{
            readonly subscription_id: string
            readonly target_kind: string
            readonly run_id?: string | undefined
            readonly session_id?: string | undefined
          }> = []

          const evDef = st.events.get(`${scope}:${scopeId}:${eventType}@v${version}`)
          for (const sub of st.subscriptions.values()) {
            if (
              sub.scope !== scope ||
              sub.scopeId !== scopeId ||
              !sub.active ||
              sub.eventType !== eventType
            ) {
              continue
            }
            if (!evaluateSubscriptionFilter(sub.filter, dataObj)) continue

            if (sub.targetKind === "workflow") {
              const wf = st.workflows.get(sub.targetId)
              if (wf && wf.activeRevision !== null) {
                const rev = wf.revisions.get(wf.activeRevision)
                if (rev) {
                  const run: StoredWorkflowRunDoc = {
                    runId: `wrun_${randomBytes(8).toString("hex")}`,
                    workflowId: wf.workflowId,
                    workflowRevision: rev.revision,
                    scope,
                    scopeId,
                    callerAccountId: caller.accountId,
                    status: "running",
                    input: dataObj,
                    stepOutputs: {},
                    resumeStepIndex: 0,
                    waitingOnStepId: null,
                    waitingOnEventType: null,
                    waitingFilter: null,
                    error: null,
                    startedAtMs: Date.now(),
                    updatedAtMs: Date.now(),
                    finishedAtMs: null
                  }
                  st.workflowRuns.set(run.runId, run)
                  yield* advanceWorkflowRun(run, rev.steps, caller, occ)
                  triggeredSubscriptions.push({
                    subscription_id: sub.subscriptionId,
                    target_kind: "workflow",
                    run_id: run.runId
                  })
                }
              }
            } else {
              let convKey = "fixed"
              if (sub.sessionPolicy === "new") {
                convKey = occurrenceId
              } else if (sub.sessionPolicy === "per_conversation" && evDef?.conversationPath) {
                const ptr = resolveJsonPointer(evDef.conversationPath, dataObj)
                convKey = ptr.found && ptr.value !== undefined ? String(ptr.value) : occurrenceId
              }
              let sessionId = sub.conversationSessions.get(convKey)
              if (!sessionId) {
                sessionId = `asess_${randomBytes(6).toString("hex")}`
                sub.conversationSessions.set(convKey, sessionId)
              }
              triggeredSubscriptions.push({
                subscription_id: sub.subscriptionId,
                target_kind: "conversation",
                session_id: sessionId
              })
            }
          }

          return {
            occurrence_id: occurrenceId,
            deduplicated: false,
            resumed_workflow_runs: resumedRuns,
            triggered_subscriptions: triggeredSubscriptions
          }
        })
    },
    {
      name: "openagents.workflow.create",
      version: 1,
      description: "Create a declarative durable workflow resource.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const name = typeof input["name"] === "string" ? input["name"].trim() : ""
          if (name.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'name' is required."
            })
          }
          const nowMs = Date.now()
          const doc: StoredWorkflowDoc = {
            workflowId: `wf_${randomBytes(8).toString("hex")}`,
            scope,
            scopeId,
            name,
            description: typeof input["description"] === "string" ? input["description"] : "",
            revision: 0,
            activeRevision: null,
            revisions: new Map(),
            createdAtMs: nowMs,
            updatedAtMs: nowMs
          }
          st.workflows.set(doc.workflowId, doc)
          return {
            workflow: {
              workflow_id: doc.workflowId,
              name: doc.name,
              revision: doc.revision,
              active_revision: doc.activeRevision
            }
          }
        })
    },
    {
      name: "openagents.workflow.publish",
      version: 1,
      description:
        "Publish and optionally activate a validated immutable workflow DAG revision (`call.action`, `for_each`, `parallel`, and zero-compute `wait`).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["workflow_id", "steps"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const wfId = typeof input["workflow_id"] === "string" ? input["workflow_id"].trim() : ""
          const doc = st.workflows.get(wfId)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Workflow '${wfId}' not found.`
            })
          }
          const steps = parseSteps(input["steps"])
          doc.revision += 1
          const nowMs = Date.now()
          doc.revisions.set(doc.revision, {
            revision: doc.revision,
            steps,
            publishedAtMs: nowMs
          })
          if (input["activate"] !== false) {
            doc.activeRevision = doc.revision
          }
          doc.updatedAtMs = nowMs
          return {
            workflow_id: doc.workflowId,
            revision: doc.revision,
            active_revision: doc.activeRevision,
            step_count: steps.length
          }
        })
    },
    {
      name: "openagents.workflow.activate",
      version: 1,
      description: "Set the active published revision of a workflow.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["workflow_id", "revision"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const wfId = typeof input["workflow_id"] === "string" ? input["workflow_id"].trim() : ""
          const revNum = typeof input["revision"] === "number" ? input["revision"] : -1
          const doc = st.workflows.get(wfId)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId || !doc.revisions.has(revNum)) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Workflow '${wfId}' revision ${revNum} not found.`
            })
          }
          doc.activeRevision = revNum
          doc.updatedAtMs = Date.now()
          return { workflow_id: doc.workflowId, active_revision: doc.activeRevision }
        })
    },
    {
      name: "openagents.workflow.invoke",
      version: 1,
      description: "Start a durable workflow run (pausing at zero compute on `wait` steps).",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["workflow_id"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          if (isScopeTagCutoffTripped(scope, scopeId)) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 429,
                code: "cutoff_active",
                message: "Workspace spend/failure cutoff guard is active; workflow invocation blocked."
              })
            )
          }
          const wfId = typeof input["workflow_id"] === "string" ? input["workflow_id"].trim() : ""
          const doc = st.workflows.get(wfId)
          if (!doc || doc.scope !== scope || doc.scopeId !== scopeId || doc.activeRevision === null) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Active workflow '${wfId}' not found.`
              })
            )
          }
          const rev = doc.revisions.get(doc.activeRevision)!
          const runInput =
            input["input"] && typeof input["input"] === "object" && !Array.isArray(input["input"])
              ? (input["input"] as Record<string, unknown>)
              : {}
          const nowMs = Date.now()
          const run: StoredWorkflowRunDoc = {
            runId: `wrun_${randomBytes(8).toString("hex")}`,
            workflowId: doc.workflowId,
            workflowRevision: rev.revision,
            scope,
            scopeId,
            callerAccountId: caller.accountId,
            status: "running",
            input: runInput,
            stepOutputs: {},
            resumeStepIndex: 0,
            waitingOnStepId: null,
            waitingOnEventType: null,
            waitingFilter: null,
            error: null,
            startedAtMs: nowMs,
            updatedAtMs: nowMs,
            finishedAtMs: null
          }
          st.workflowRuns.set(run.runId, run)
          yield* advanceWorkflowRun(run, rev.steps, caller)
          return { run: toPublicRun(run) }
        })
    },
    {
      name: "openagents.workflow.get_run",
      version: 1,
      description: "Inspect a workflow run's status, waiting state, and step outputs.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["run_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const runId = typeof input["run_id"] === "string" ? input["run_id"].trim() : ""
          const run = st.workflowRuns.get(runId)
          if (!run || run.scope !== scope || run.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Workflow run '${runId}' not found.`
            })
          }
          return { run: toPublicRun(run) }
        })
    },
    {
      name: "openagents.workflow.list_runs",
      version: 1,
      description: "List workflow runs in a workspace scope.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const wfFilter =
            typeof input["workflow_id"] === "string" && input["workflow_id"].trim().length > 0
              ? input["workflow_id"].trim()
              : undefined
          const statusFilter =
            typeof input["status"] === "string" && input["status"].trim().length > 0
              ? input["status"].trim()
              : undefined
          const runs = Array.from(st.workflowRuns.values())
            .filter(
              (r) =>
                r.scope === scope &&
                r.scopeId === scopeId &&
                (wfFilter === undefined || r.workflowId === wfFilter) &&
                (statusFilter === undefined || r.status === statusFilter)
            )
            .map(toPublicRun)
          return { runs, count: runs.length }
        })
    },
    {
      name: "openagents.workflow.cancel_run",
      version: 1,
      description: "Cancel a running or waiting workflow run.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["run_id"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const runId = typeof input["run_id"] === "string" ? input["run_id"].trim() : ""
          const run = st.workflowRuns.get(runId)
          if (!run || run.scope !== scope || run.scopeId !== scopeId) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Workflow run '${runId}' not found.`
            })
          }
          if (run.status === "running" || run.status === "waiting") {
            run.status = "cancelled"
            run.waitingOnEventType = null
            run.waitingOnStepId = null
            run.updatedAtMs = Date.now()
            run.finishedAtMs = run.updatedAtMs
          }
          return { run: toPublicRun(run) }
        })
    },
    {
      name: "openagents.billing.record_tag_usage",
      version: 1,
      description: "Record metered USD microdollar usage against a workspace system tag.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["tag", "amount_usd_micros"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const micros =
            typeof input["amount_usd_micros"] === "number"
              ? Math.trunc(input["amount_usd_micros"])
              : -1
          if (tag.length === 0 || micros < 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Requires non-empty 'tag' and non-negative integer 'amount_usd_micros'."
            })
          }
          const key = `${scope}:${scopeId}:${tag}`
          const next = (st.tagSpendMicros.get(key) ?? 0) + micros
          st.tagSpendMicros.set(key, next)
          return {
            tag,
            period_spend_usd_micros: next,
            period_spend_usd: formatUsdMicrosDecimal(next)
          }
        })
    },
    {
      name: "openagents.billing.summarize_tag_usage",
      version: 1,
      description: "Summarize USD credit balance and period USD spend for a workspace tag.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["tag"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const spendMicros = st.tagSpendMicros.get(`${scope}:${scopeId}:${tag}`) ?? 0
          const summary = creditLedger
            ? yield* creditLedger.getAccountSummary(caller.accountId)
            : null
          const balanceMicros =
            typeof input["override_balance_usd_micros"] === "number"
              ? Math.trunc(input["override_balance_usd_micros"])
              : (summary?.balanceUsdMicros ?? 20_000_000)
          return {
            tag,
            currency: "USD",
            balance_usd_micros: balanceMicros,
            balance_usd: formatUsdMicrosDecimal(balanceMicros),
            period_spend_usd_micros: spendMicros,
            period_spend_usd: formatUsdMicrosDecimal(spendMicros)
          }
        })
    },
    {
      name: "openagents.guard.configure_cutoff",
      version: 1,
      description:
        "Configure the zero-LLM 4-tripwire USD spend & failure cutoff guard for a tagged workspace system.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["tag"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          if (tag.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'tag' is required."
            })
          }
          const key = `${scope}:${scopeId}:${tag}`
          const cfg: StoredCutoffConfig = {
            tag,
            scope,
            scopeId,
            minBalanceFloorMicros:
              typeof input["min_balance_floor_usd_micros"] === "number"
                ? Math.max(0, Math.trunc(input["min_balance_floor_usd_micros"]))
                : 0,
            tagMonthlyCapMicros:
              typeof input["tag_monthly_cap_usd_micros"] === "number"
                ? Math.max(0, Math.trunc(input["tag_monthly_cap_usd_micros"]))
                : 0,
            maxConsecutiveFailures:
              typeof input["max_consecutive_failures"] === "number"
                ? Math.max(1, Math.trunc(input["max_consecutive_failures"]))
                : 3,
            creditEventTripped: input["reset"] === true ? false : (st.cutoffConfigs.get(key)?.creditEventTripped ?? false),
            consecutiveFailuresByLane:
              input["reset"] === true
                ? new Map()
                : (st.cutoffConfigs.get(key)?.consecutiveFailuresByLane ?? new Map()),
            trippedReason: input["reset"] === true ? null : (st.cutoffConfigs.get(key)?.trippedReason ?? null),
            updatedAtMs: Date.now()
          }
          st.cutoffConfigs.set(key, cfg)
          return {
            tag: cfg.tag,
            min_balance_floor_usd: formatUsdMicrosDecimal(cfg.minBalanceFloorMicros),
            tag_monthly_cap_usd: formatUsdMicrosDecimal(cfg.tagMonthlyCapMicros),
            max_consecutive_failures: cfg.maxConsecutiveFailures,
            tripped_reason: cfg.trippedReason
          }
        })
    },
    {
      name: "openagents.guard.record_outcome",
      version: 1,
      description: "Record a lane run success or failure for the 3-strike failure-streak tripwire.",
      effect: "write",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["tag", "lane", "succeeded"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const lane = typeof input["lane"] === "string" ? input["lane"].trim() : "default"
          const succeeded = Boolean(input["succeeded"])
          const cfg = st.cutoffConfigs.get(`${scope}:${scopeId}:${tag}`)
          if (!cfg) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Cutoff config for tag '${tag}' not found.`
            })
          }
          const prev = cfg.consecutiveFailuresByLane.get(lane) ?? 0
          const next = succeeded ? 0 : prev + 1
          cfg.consecutiveFailuresByLane.set(lane, next)
          return { tag, lane, consecutive_failures: next }
        })
    },
    {
      name: "openagents.guard.evaluate_cutoff",
      version: 1,
      description:
        "Evaluate all 4 auto-recharge-safe USD cutoff tripwires + 70%/85% soft tiers, automatically pausing tagged subscriptions on hard trip.",
      effect: "use",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["tag"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const lane = typeof input["lane"] === "string" ? input["lane"].trim() : "default"
          const cfg = st.cutoffConfigs.get(`${scope}:${scopeId}:${tag}`)
          if (!cfg) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Cutoff config for tag '${tag}' not found.`
              })
            )
          }
          const spendMicros = st.tagSpendMicros.get(`${scope}:${scopeId}:${tag}`) ?? 0
          const summary = creditLedger
            ? yield* creditLedger.getAccountSummary(caller.accountId)
            : null
          const balanceMicros =
            typeof input["balance_usd_micros"] === "number"
              ? Math.trunc(input["balance_usd_micros"])
              : (summary?.balanceUsdMicros ?? 20_000_000)
          const laneFailures = cfg.consecutiveFailuresByLane.get(lane) ?? 0

          const decision = evaluateFourTripwireCutoff({
            creditEventTripped: cfg.creditEventTripped || input["credit_event_tripped"] === true,
            balanceUsdMicros: balanceMicros,
            minBalanceFloorMicros: cfg.minBalanceFloorMicros,
            tagPeriodSpendMicros: spendMicros,
            tagMonthlyCapMicros: cfg.tagMonthlyCapMicros,
            consecutiveLaneFailures: laneFailures,
            maxConsecutiveFailures: cfg.maxConsecutiveFailures
          })

          let pausedSubscriptions: Array<string> = []
          if (isHardCutoffDecision(decision)) {
            cfg.trippedReason = decision
            pausedSubscriptions = pauseTaggedSubscriptions(scope, scopeId, tag)
          }

          return {
            tag,
            decision,
            hard_cutoff: isHardCutoffDecision(decision),
            paused_subscriptions: pausedSubscriptions,
            balance_usd: formatUsdMicrosDecimal(balanceMicros),
            period_spend_usd: formatUsdMicrosDecimal(spendMicros)
          }
        })
    },
    {
      name: "openagents.egress_policy.upsert",
      version: 1,
      description:
        "Configure an AES-256-GCM sealed `outbound_network_policies` rule injecting Authorization headers outside sandboxes for allowlisted HTTPS hosts.",
      effect: "grant",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["vault_id", "credential_name", "secret_value", "hosts", "format"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.sync(() => {
          const vaultId = typeof input["vault_id"] === "string" ? input["vault_id"].trim() : ""
          const credName =
            typeof input["credential_name"] === "string" ? input["credential_name"].trim() : ""
          const rawSecret = typeof input["secret_value"] === "string" ? input["secret_value"] : ""
          const hosts = Array.isArray(input["hosts"])
            ? input["hosts"]
                .filter((h): h is string => typeof h === "string")
                .map((h) => h.trim().toLowerCase())
                .filter((h) => h.length > 0)
            : []
          const format = input["format"]
          if (
            vaultId.length === 0 ||
            credName.length === 0 ||
            rawSecret.length === 0 ||
            hosts.length === 0 ||
            (format !== "bearer" && format !== "basic" && format !== "raw")
          ) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message:
                "Requires 'vault_id', 'credential_name', non-empty 'secret_value', 'hosts', and 'format' ('bearer'|'basic'|'raw')."
            })
          }
          const policyId =
            typeof input["policy_id"] === "string" && input["policy_id"].trim().length > 0
              ? input["policy_id"].trim()
              : `epol_${randomBytes(8).toString("hex")}`
          const rule: OutboundNetworkPolicyRule = {
            policy_id: policyId,
            vault_id: vaultId,
            credential_name: credName,
            hosts,
            ...(typeof input["header_name"] === "string"
              ? { header_name: input["header_name"].trim() }
              : {}),
            format,
            ...(typeof input["username"] === "string" ? { username: input["username"] } : {}),
            ...(typeof input["allow_mutating_methods"] === "boolean"
              ? { allow_mutating_methods: input["allow_mutating_methods"] }
              : {})
          }
          const sealed = st.sealEgressSecret(caller.accountId, policyId, rawSecret)
          st.egressRules.set(`${scope}:${scopeId}:${policyId}`, {
            rule,
            scope,
            scopeId,
            ownerAccountId: caller.accountId,
            secretEnc: sealed.secretEnc,
            keyVersion: sealed.keyVersion,
            createdAtMs: Date.now()
          })
          // Never return secret_value or ciphertext!
          return { policy: rule }
        })
    },
    {
      name: "openagents.egress_policy.list",
      version: 1,
      description: "List non-secret `outbound_network_policies` rules in a workspace scope.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ scope, scopeId }) =>
        Effect.sync(() => {
          const rules = Array.from(st.egressRules.values())
            .filter((d) => d.scope === scope && d.scopeId === scopeId)
            .map((d) => d.rule)
          return { policies: rules, count: rules.length }
        })
    }
  ]

  actionInvoke.registerActions(specs)

  return { executeEgressProxyRequest }
}

export class AutonomousSubstrateService extends Context.Service<
  AutonomousSubstrateService,
  AutonomousSubstrateServiceApi
>()("openagents/server/AutonomousSubstrateService") {
  static readonly makeMemory = makeAutonomousSubstrateServiceImpl

  static readonly layerMemory = Layer.effect(
    AutonomousSubstrateService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const ledgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      return makeAutonomousSubstrateServiceImpl({
        actionInvoke,
        creditLedger: ledgerOpt._tag === "Some" ? ledgerOpt.value : undefined
      })
    })
  )

  static readonly layerFromEnv = AutonomousSubstrateService.layerMemory
}
