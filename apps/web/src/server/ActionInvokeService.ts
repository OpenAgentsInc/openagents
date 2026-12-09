import { createHash } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  type ActionCatalogEntry,
  type ActionCatalogExportResponse,
  type ActionEffectKind,
  type ActionInvokeRequest,
  type ActionInvokeSuccessEnvelope,
  type ActionQueryOptions,
  type ActionScopeKind,
  admitGetInvoke,
  canonicalJsonStringify,
  effectSatisfies,
  fromMcpActionToolName,
  shouldEmitPolicyHints,
  type TaggedResourceRef,
  toMcpActionToolName
} from "@openagentsinc/shared/action-catalog.ts"
import { makeActionBusBuiltinStore } from "./actionBusBuiltins.ts"
import {
  PersistedMap,
  resolveSubstratePersistenceFromEnv,
  type SubstratePersistenceAdapter
} from "./substrateSqliteStore.ts"
import {
  type ActionAuthorizationDecision,
  type ActionAuthorizationHook,
  type ActionCallerContext,
  ActionInvokeError,
  callerFromAuthPrincipal,
  computeContractDigest,
  makeActionRequestId,
  type RegisteredActionHandlerSpec,
  type StoredProtectedAwareResource
} from "./actionInvokeTypes.ts"

export {
  type ActionAuthorizationDecision,
  type ActionAuthorizationHook,
  type ActionCallerContext,
  ActionInvokeError,
  callerFromAuthPrincipal,
  computeContractDigest,
  makeActionRequestId,
  type RegisteredActionHandlerSpec,
  type StoredProtectedAwareResource
}

export interface ActionCatalogBridgeApi {
  readonly listBridgedCatalogEntries: () => ReadonlyArray<ActionCatalogEntry>
  readonly invokeBridgedAction: (params: {
    readonly caller: ActionCallerContext
    readonly actionName: string
    readonly input: Readonly<Record<string, unknown>>
    readonly scope: ActionScopeKind
    readonly scopeId: string
  }) => Effect.Effect<unknown, ActionInvokeError>
}

export class ActionCatalogBridge extends Context.Service<
  ActionCatalogBridge,
  ActionCatalogBridgeApi
>()("openagents/server/ActionCatalogBridge") {}

interface StoredIdempotencyRecord {
  readonly payloadHash: string
  readonly envelope: ActionInvokeSuccessEnvelope
  readonly createdAtMs: number
}

export interface ActionSpanObservation {
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly actionName: string
  readonly httpStatus: number
  readonly durationMs: number
}

export interface ActionInvokeServiceApi {
  readonly persistence?: SubstratePersistenceAdapter | undefined
  readonly setBridge: (bridge: ActionCatalogBridgeApi) => void
  readonly registerActions: (specs: ReadonlyArray<RegisteredActionHandlerSpec>) => void
  readonly setAuthorizationHook: (hook: ActionAuthorizationHook) => void
  readonly setSpanObserver: (observer: (span: ActionSpanObservation) => void) => void
  readonly resolveBearerCaller: (
    rawBearerToken: string,
    origin: string,
    nowMs?: number
  ) => Effect.Effect<ActionCallerContext | null>
  readonly registerWorkspaceResourceForListing: (resource: StoredProtectedAwareResource) => void
  readonly listScopeResourcesSync: (
    scope: ActionScopeKind,
    scopeId: string
  ) => ReadonlyArray<StoredProtectedAwareResource>
  readonly getProtectedResourceMeta: (
    scope: ActionScopeKind,
    scopeId: string,
    resourceType: string,
    resourceId: string
  ) => StoredProtectedAwareResource | undefined
  readonly getResourceTags: (
    scope: ActionScopeKind,
    scopeId: string,
    resourceType: string,
    resourceId: string
  ) => ReadonlyArray<string>
  readonly listTaggedTargetsSync: (
    scope: ActionScopeKind,
    scopeId: string,
    tagOrId: string
  ) => ReadonlyArray<TaggedResourceRef>
  readonly exportCatalog: (params: {
    readonly caller: ActionCallerContext
    readonly catalogMode: "scoped" | "all"
    readonly scope?: ActionScopeKind | undefined
    readonly scopeId?: string | undefined
    readonly namespace?: string | undefined
  }) => Effect.Effect<ActionCatalogExportResponse>
  readonly invoke: (params: {
    readonly caller: ActionCallerContext
    readonly request: ActionInvokeRequest
    readonly bypassApprovalCheck?: boolean | undefined
  }) => Effect.Effect<ActionInvokeSuccessEnvelope, ActionInvokeError>
  readonly invokeGet: (params: {
    readonly caller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly version: number
    readonly action: string
    readonly rawUrlByteLength: number
    readonly input?: Readonly<Record<string, unknown>> | undefined
    readonly query?: ActionQueryOptions | undefined
  }) => Effect.Effect<
    { readonly envelope: ActionInvokeSuccessEnvelope; readonly etag: string },
    ActionInvokeError
  >
}

const defaultPolicyHintForEffect = (effect: ActionEffectKind): ReadonlyArray<string> => [
  `policy_openagents_${effect}`
]

export const makeActionInvokeServiceImpl = (deps?: {
  readonly bridge?: ActionCatalogBridgeApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): ActionInvokeServiceApi => {
  let currentBridge = deps?.bridge
  const persistence = deps?.persistence
  let authHook: ActionAuthorizationHook | undefined
  let spanObserver: ((span: ActionSpanObservation) => void) | undefined
  let catalogRevision = 1

  const customHandlers = new Map<string, RegisteredActionHandlerSpec>()
  const customEntries = new Map<string, ActionCatalogEntry>()
  const idempotencyCache = new PersistedMap<StoredIdempotencyRecord>(
    persistence,
    "action_bus.idempotency"
  )

  const collectMergedEntries = (): Array<ActionCatalogEntry> => {
    const byKey = new Map<string, ActionCatalogEntry>()
    if (currentBridge) {
      for (const entry of currentBridge.listBridgedCatalogEntries()) {
        byKey.set(`${entry.name}@v${entry.version}`, entry)
      }
    }
    for (const [k, entry] of customEntries.entries()) {
      byKey.set(k, entry)
    }
    return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name))
  }

  const builtinStore = makeActionBusBuiltinStore(collectMergedEntries, persistence)

  const registerActions = (specs: ReadonlyArray<RegisteredActionHandlerSpec>): void => {
    for (const spec of specs) {
      const key = `${spec.name}@v${spec.version}`
      customHandlers.set(key, spec)
      const lastDot = spec.name.lastIndexOf(".")
      const namespace = lastDot > 0 ? spec.name.slice(0, lastDot) : "openagents"
      const digest = computeContractDigest({
        name: spec.name,
        version: spec.version,
        effect: spec.effect,
        idempotency: spec.idempotency,
        inputSchema: spec.inputSchema,
        outputSchema: spec.outputSchema
      })
      customEntries.set(key, {
        name: spec.name,
        mcpName: toMcpActionToolName(nameOf(spec)),
        namespace,
        version: spec.version,
        publisher: "openagents",
        description: spec.description,
        effect: spec.effect,
        idempotency: spec.idempotency,
        inputSchema: spec.inputSchema,
        ...(spec.outputSchema !== undefined ? { outputSchema: spec.outputSchema } : {}),
        digest
      })
    }
    catalogRevision += 1
  }

  function nameOf(s: RegisteredActionHandlerSpec): string {
    return s.name
  }

  registerActions(builtinStore.specs)

  const resolveScopePair = (
    caller: ActionCallerContext,
    rawScope?: unknown,
    rawScopeId?: unknown
  ): { readonly scope: ActionScopeKind; readonly scopeId: string } => {
    if (caller.pinnedScope) {
      const reqScope = typeof rawScope === "string" && rawScope.length > 0 ? rawScope : undefined
      const reqScopeId =
        typeof rawScopeId === "string" && rawScopeId.trim().length > 0
          ? rawScopeId.trim()
          : undefined
      if (
        (reqScope && reqScope !== caller.pinnedScope.scope) ||
        (reqScopeId && reqScopeId !== caller.pinnedScope.scopeId)
      ) {
        throw new ActionInvokeError({
          status: 403,
          code: "insufficient_scope",
          message: `Credential is pinned to ${caller.pinnedScope.scope}:${caller.pinnedScope.scopeId}.`,
          outcome: "not_started",
          reason: "scope_mismatch"
        })
      }
      return caller.pinnedScope
    }
    const scope: ActionScopeKind =
      rawScope === "team" || rawScope === "project" || rawScope === "account"
        ? rawScope
        : "account"
    const rawTrimmed =
      typeof rawScopeId === "string" && rawScopeId.trim().length > 0
        ? rawScopeId.trim()
        : ""
    const scopeId =
      rawTrimmed.length > 0 &&
      !(scope === "account" && (rawTrimmed === "self" || rawTrimmed === "me"))
        ? rawTrimmed
        : caller.accountId
    if (
      scope === "account" &&
      scopeId !== caller.accountId &&
      caller.kind !== "service_account" &&
      caller.kind !== "workload"
    ) {
      throw new ActionInvokeError({
        status: 403,
        code: "permission_denied",
        message: "Cross-tenant account scope access is forbidden.",
        outcome: "not_started",
        reason: "cross_tenant_denied"
      })
    }
    return { scope, scopeId }
  }

  const checkCallerBuiltinBoundary = (
    caller: ActionCallerContext,
    entry: ActionCatalogEntry,
    input: Readonly<Record<string, unknown>>,
    scope: ActionScopeKind,
    scopeId: string
  ): ActionAuthorizationDecision => {
    if (entry.name === "openagents.docs.catalog_read") {
      return { decision: "allow" }
    }
    if (caller.maxEffect !== undefined && !effectSatisfies(caller.maxEffect, entry.effect)) {
      return {
        decision: "deny",
        code: "permission_denied",
        reason: "effect_boundary_exceeded",
        message: `Caller credential ceiling '${caller.maxEffect}' cannot invoke '${entry.name}' (requires '${entry.effect}').`,
        violatesBoundary: true
      }
    }
    if (caller.allowedActions !== undefined && caller.allowedActions.length > 0) {
      const matched = caller.allowedActions.some((pat) =>
        pat === "*" || (pat.endsWith(".*") ? entry.name.startsWith(pat.slice(0, -1)) : pat === entry.name)
      )
      if (!matched) {
        return {
          decision: "deny",
          code: "permission_denied",
          reason: "action_boundary_exceeded",
          message: `Action '${entry.name}' is outside this credential's allowed action boundary.`,
          violatesBoundary: true
        }
      }
    }
    if (caller.allowedTags !== undefined && caller.allowedTags.length > 0) {
      const explicitTag = typeof input["tag"] === "string" ? input["tag"].trim() : undefined
      if (explicitTag !== undefined && !caller.allowedTags.includes(explicitTag)) {
        return {
          decision: "deny",
          code: "permission_denied",
          reason: "tag_boundary_exceeded",
          message: `Tag '${explicitTag}' is outside this credential's allowed tag boundary.`,
          violatesBoundary: true
        }
      }
      const targetId =
        typeof input["resource_id"] === "string"
          ? input["resource_id"]
          : typeof input["id"] === "string"
            ? input["id"]
            : undefined
      const targetType =
        typeof input["resource_type"] === "string" ? input["resource_type"] : undefined
      if (targetId && targetType) {
        const resourceTags = builtinStore.getResourceTags(scope, scopeId, targetType, targetId)
        if (!resourceTags.some((t) => caller.allowedTags?.includes(t))) {
          return {
            decision: "deny",
            code: "permission_denied",
            reason: "tag_boundary_exceeded",
            message: `Target ${targetType}:${targetId} does not carry any tag permitted for this credential.`,
            violatesBoundary: true
          }
        }
      }
    }
    const requiredWrite = entry.effect !== "view" && entry.effect !== "read"
    if (requiredWrite && !caller.scopes.includes("mcp:write") && caller.scopes.length > 0) {
      return {
        decision: "deny",
        code: "permission_denied",
        reason: "grant_required",
        message: `Caller lacks write permission for '${entry.name}'.`
      }
    }
    return { decision: "allow" }
  }

  const invoke: ActionInvokeServiceApi["invoke"] = ({
    caller,
    request,
    bypassApprovalCheck
  }) => {
    const startedAtMs = Date.now()
    return Effect.gen(function*() {
      const requestId = makeActionRequestId()
      const rawAction = request.action.trim()
      const normalizedAction = rawAction.includes("--")
        ? fromMcpActionToolName(rawAction)
        : rawAction
      const version = request.options?.version ?? 1
      if (!Number.isInteger(version) || version <= 0) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "'options.version' must be a positive integer.",
            outcome: "not_started"
          })
        )
      }

      const inputObj: Readonly<Record<string, unknown>> = request.input ?? {}
      const { scope, scopeId } = yield* Effect.try({
        try: () =>
          resolveScopePair(
            caller,
            request.scope ?? inputObj["scope"],
            request.scope_id ?? inputObj["scope_id"]
          ),
        catch: (err) =>
          err instanceof ActionInvokeError
            ? err
            : new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: String(err),
                outcome: "not_started"
              })
      })

      const merged = collectMergedEntries()
      const matchingByName = merged.filter((e) => e.name === normalizedAction)
      if (matchingByName.length === 0) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "unknown_action",
            message: `Unknown action '${normalizedAction}'. Inspect GET /api/v1/catalog/export or openagents.docs.catalog_read.`,
            outcome: "not_started"
          })
        )
      }
      const entry = matchingByName.find((e) => e.version === version)
      if (!entry) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "unsupported_version",
            message: `Action '${normalizedAction}' does not offer version ${version}.`,
            outcome: "not_started",
            availableVersions: matchingByName.map((e) => e.version)
          })
        )
      }

      const builtinDecision = checkCallerBuiltinBoundary(caller, entry, inputObj, scope, scopeId)
      const hookDecision: ActionAuthorizationDecision =
        builtinDecision.decision !== "allow"
          ? builtinDecision
          : authHook
            ? yield* authHook.authorizeInvocation({
                caller,
                action: entry,
                input: inputObj,
                options: {
                  version,
                  ...(request.options?.idempotency_key !== undefined
                    ? { idempotencyKey: request.options.idempotency_key }
                    : {}),
                  ...(request.options?.query !== undefined ? { query: request.options.query } : {})
                },
                scope,
                scopeId,
                bypassApprovalCheck
              })
            : { decision: "allow" }

      if (hookDecision.decision === "approval_required") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 403,
            code: "approval_required",
            message:
              hookDecision.message ??
              `Action '${entry.name}' requires reviewer approval before execution.`,
            outcome: "not_started",
            reason: "approval_required",
            reference: hookDecision.evaluationId
          })
        )
      }

      if (hookDecision.decision === "deny") {
        const customSpec = customHandlers.get(`${entry.name}@v${entry.version}`)
        const candidatePolicies =
          customSpec?.candidatePolicyIds ?? defaultPolicyHintForEffect(entry.effect)
        const emitHints = shouldEmitPolicyHints({
          isDenied: true,
          hasForbidMatch: hookDecision.hasForbidMatch === true,
          violatesBoundary: hookDecision.violatesBoundary === true,
          violatesProtected: hookDecision.violatesProtected === true,
          candidatePolicyIds: candidatePolicies
        })
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 403,
            code: hookDecision.code ?? "permission_denied",
            message:
              hookDecision.message ??
              `Caller is not permitted to perform '${entry.name}' in ${scope}:${scopeId}.`,
            outcome: "not_started",
            reason: hookDecision.reason ?? "grant_required",
            ...(emitHints ? { policyIds: candidatePolicies } : {})
          })
        )
      }

      const idempKey = request.options?.idempotency_key?.trim()
      const payloadHash = canonicalJsonStringify({
        action: entry.name,
        version,
        scope,
        scopeId,
        input: inputObj
      })
      const cacheKey =
        idempKey && idempKey.length > 0 && entry.idempotency === "idempotency_key"
          ? `${caller.accountId}:${caller.credentialId ?? "primary"}:${entry.name}:${idempKey}`
          : undefined

      if (cacheKey) {
        const cached = idempotencyCache.get(cacheKey)
        if (cached) {
          if (cached.payloadHash !== payloadHash) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 409,
                code: "conflict",
                message: `idempotency_key '${idempKey}' was already used with a different input payload.`,
                outcome: "not_started",
                reason: "idempotency_payload_mismatch"
              })
            )
          }
          return {
            ...cached.envelope,
            options: { ...cached.envelope.options, replayed: true }
          }
        }
      }

      const customSpec = customHandlers.get(`${entry.name}@v${entry.version}`)
      let resultValue: unknown
      if (customSpec) {
        resultValue = yield* customSpec
          .invoke({
            caller,
            input: inputObj,
            ...(request.options?.query !== undefined ? { query: request.options.query } : {}),
            scope,
            scopeId
          })
          .pipe(
            Effect.catchDefect((defect) =>
              defect instanceof ActionInvokeError
                ? Effect.fail(defect)
                : Effect.fail(
                    new ActionInvokeError({
                      status: 500,
                      code: "internal_error",
                      message: defect instanceof Error ? defect.message : String(defect),
                      outcome: "unknown"
                    })
                  )
            )
          )
      } else if (currentBridge) {
        resultValue = yield* currentBridge.invokeBridgedAction({
          caller,
          actionName: entry.name,
          input: inputObj,
          scope,
          scopeId
        })
      } else {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 503,
            code: "implementation_unavailable",
            message: `Action '${entry.name}' has no active handler bridge.`,
            outcome: "not_started"
          })
        )
      }

      const envelope: ActionInvokeSuccessEnvelope = {
        request_id: requestId,
        action: entry.name,
        options: {
          version,
          ...(request.options?.query !== undefined ? { query: request.options.query } : {})
        },
        result: resultValue
      }

      if (cacheKey) {
        idempotencyCache.set(cacheKey, { payloadHash, envelope, createdAtMs: Date.now() })
      }
      if (spanObserver && !entry.name.startsWith("openagents.telemetry.")) {
        spanObserver({
          scope,
          scopeId,
          actionName: entry.name,
          httpStatus: 200,
          durationMs: Math.max(0, Date.now() - startedAtMs)
        })
      }
      return envelope
    }).pipe(
      Effect.tapError((err) =>
        Effect.sync(() => {
          if (spanObserver && !String(request.action ?? "").startsWith("openagents.telemetry.")) {
            const fallbackScope =
              caller.pinnedScope?.scope ?? request.scope ?? "account"
            const fallbackScopeId =
              caller.pinnedScope?.scopeId ?? request.scope_id ?? caller.accountId
            spanObserver({
              scope: fallbackScope,
              scopeId: fallbackScopeId,
              actionName: String(request.action ?? ""),
              httpStatus: err.status,
              durationMs: Math.max(0, Date.now() - startedAtMs)
            })
          }
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          persistence?.flushAll()
        })
      )
    )
  }

  const invokeGet: ActionInvokeServiceApi["invokeGet"] = ({
    caller,
    scope,
    scopeId,
    version,
    action,
    rawUrlByteLength,
    input,
    query
  }) =>
    Effect.gen(function*() {
      const normalized = action.includes("--") ? fromMcpActionToolName(action) : action.trim()
      const entry = collectMergedEntries().find(
        (e) => e.name === normalized && e.version === (version > 0 ? version : 1)
      )
      const admission = admitGetInvoke(entry?.idempotency ?? "no_side_effects", rawUrlByteLength, version)
      if (admission === "invalid_version") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "GET invocation path version must be a positive integer (e.g. v1).",
            outcome: "not_started"
          })
        )
      }
      if (admission === "url_too_long") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 414,
            code: "invalid_input",
            message: "GET invocation URL exceeds the 8,192-byte limit; use POST /api/v1/invoke.",
            outcome: "not_started"
          })
        )
      }
      if (!entry) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "unknown_action",
            message: `Unknown action '${normalized}' at v${version}.`,
            outcome: "not_started"
          })
        )
      }
      if (admission === "side_effect_forbidden") {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 405,
            code: "method_not_allowed",
            message: `Action '${entry.name}' has idempotency '${entry.idempotency}' and must be invoked via POST /api/v1/invoke.`,
            outcome: "not_started"
          })
        )
      }

      const envelope = yield* invoke({
        caller,
        request: {
          action: entry.name,
          input: input ?? {},
          scope,
          scope_id: scopeId,
          options: { version, ...(query !== undefined ? { query } : {}) }
        }
      })

      const bodyDigest = createHash("sha256")
        .update(
          canonicalJsonStringify({
            action: envelope.action,
            options: envelope.options,
            result: envelope.result
          })
        )
        .digest("hex")
      return { envelope, etag: `"sha256-${bodyDigest.slice(0, 32)}"` }
    })

  const exportCatalog: ActionInvokeServiceApi["exportCatalog"] = ({
    caller,
    catalogMode,
    scope,
    scopeId,
    namespace
  }) =>
    Effect.gen(function*() {
      const resolved = yield* Effect.try({
        try: () => resolveScopePair(caller, scope, scopeId),
        catch: () => null
      }).pipe(
        Effect.orElseSucceed(() => ({ scope: "account" as const, scopeId: caller.accountId }))
      )
      const all = collectMergedEntries().filter(
        (entry) => namespace === undefined || entry.namespace === namespace
      )
      if (catalogMode === "all") {
        return { catalogMode, revision: catalogRevision, count: all.length, actions: all }
      }
      const visible: Array<ActionCatalogEntry> = []
      for (const entry of all) {
        if (
          checkCallerBuiltinBoundary(caller, entry, {}, resolved.scope, resolved.scopeId)
            .decision !== "allow"
        ) {
          continue
        }
        if (authHook) {
          const hookOk = yield* authHook.isActionVisibleInScopedCatalog({
            caller,
            action: entry,
            scope: resolved.scope,
            scopeId: resolved.scopeId
          })
          if (!hookOk) continue
        }
        visible.push(entry)
      }
      return { catalogMode, revision: catalogRevision, count: visible.length, actions: visible }
    })

  return {
    persistence,
    setBridge: (bridge) => {
      currentBridge = bridge
      catalogRevision += 1
    },
    registerActions,
    setAuthorizationHook: (hook) => {
      authHook = hook
      catalogRevision += 1
    },
    setSpanObserver: (observer) => {
      spanObserver = observer
    },
    resolveBearerCaller: (rawBearerToken, origin, nowMs = Date.now()) =>
      authHook?.resolveBearerCredential
        ? authHook.resolveBearerCredential(rawBearerToken, nowMs, origin)
        : Effect.succeed(null),
    registerWorkspaceResourceForListing: builtinStore.registerWorkspaceResourceForListing,
    listScopeResourcesSync: builtinStore.listScopeResourcesSync,
    getProtectedResourceMeta: builtinStore.getProtectedResourceMeta,
    getResourceTags: builtinStore.getResourceTags,
    listTaggedTargetsSync: builtinStore.listTaggedTargetsSync,
    exportCatalog,
    invoke,
    invokeGet
  }
}

export class ActionInvokeService extends Context.Service<
  ActionInvokeService,
  ActionInvokeServiceApi
>()("openagents/server/ActionInvokeService") {
  static readonly makeMemory = makeActionInvokeServiceImpl

  static readonly layerMemory = Layer.effect(
    ActionInvokeService,
    Effect.gen(function*() {
      const bridgeOpt = yield* Effect.serviceOption(ActionCatalogBridge)
      return makeActionInvokeServiceImpl({
        bridge: bridgeOpt._tag === "Some" ? bridgeOpt.value : undefined
      })
    })
  )

  static readonly layerFromEnv = Layer.effect(
    ActionInvokeService,
    Effect.gen(function*() {
      const bridgeOpt = yield* Effect.serviceOption(ActionCatalogBridge)
      const persistence = resolveSubstratePersistenceFromEnv()
      return makeActionInvokeServiceImpl({
        bridge: bridgeOpt._tag === "Some" ? bridgeOpt.value : undefined,
        persistence
      })
    })
  )
}
