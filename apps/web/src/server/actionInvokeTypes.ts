import { createHash, randomBytes } from "node:crypto"
import type { Effect } from "effect"
import {
  type ActionCatalogEntry,
  type ActionEffectKind,
  type ActionIdempotencyKind,
  type ActionInvokeErrorEnvelope,
  type ActionOutcomeState,
  type ActionQueryOptions,
  type ActionScopeKind,
  canonicalJsonStringify
} from "@openagentsinc/shared/action-catalog.ts"
import type { AuthPrincipal } from "./Auth.ts"

export interface StoredProtectedAwareResource {
  readonly id: string
  readonly resourceType: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly displayName: string
  readonly visibility: "workspace" | "protected"
  readonly ownerAccountId: string
  readonly configuration: Readonly<Record<string, unknown>>
  readonly createdAtMs: number
}

export const computeContractDigest = (spec: {
  readonly name: string
  readonly version: number
  readonly effect: ActionEffectKind
  readonly idempotency: ActionIdempotencyKind
  readonly inputSchema: unknown
  readonly outputSchema?: unknown | undefined
}): string =>
  `sha256:${createHash("sha256").update(canonicalJsonStringify(spec)).digest("hex")}`

export const makeActionRequestId = (): string =>
  `req_${randomBytes(10).toString("hex")}`

export class ActionInvokeError {
  readonly _tag = "ActionInvokeError" as const
  readonly status: number
  readonly code: string
  readonly message: string
  readonly outcome: ActionOutcomeState
  readonly reason?: string | undefined
  readonly policyIds?: ReadonlyArray<string> | undefined
  readonly reference?: string | undefined
  readonly currentRevision?: number | undefined
  readonly availableVersions?: ReadonlyArray<number> | undefined

  constructor(params: {
    readonly status: number
    readonly code: string
    readonly message: string
    readonly outcome?: ActionOutcomeState | undefined
    readonly reason?: string | undefined
    readonly policyIds?: ReadonlyArray<string> | undefined
    readonly reference?: string | undefined
    readonly currentRevision?: number | undefined
    readonly availableVersions?: ReadonlyArray<number> | undefined
  }) {
    this.status = params.status
    this.code = params.code
    this.message = params.message
    this.outcome = params.outcome ?? "not_started"
    this.reason = params.reason
    this.policyIds = params.policyIds
    this.reference = params.reference
    this.currentRevision = params.currentRevision
    this.availableVersions = params.availableVersions
  }

  toEnvelope(requestId = makeActionRequestId()): ActionInvokeErrorEnvelope {
    return {
      request_id: requestId,
      error: {
        code: this.code,
        message: this.message,
        details: {
          outcome: this.outcome,
          ...(this.reason !== undefined ? { reason: this.reason } : {}),
          ...(this.policyIds !== undefined && this.policyIds.length > 0
            ? { policy_ids: [...this.policyIds] }
            : {}),
          ...(this.reference !== undefined ? { reference: this.reference } : {}),
          ...(this.currentRevision !== undefined ? { current_revision: this.currentRevision } : {}),
          ...(this.availableVersions !== undefined
            ? { available_versions: [...this.availableVersions] }
            : {})
        }
      }
    }
  }
}

export interface ActionCallerContext {
  readonly accountId: string
  readonly kind: "person" | "dev" | "service_account" | "workload"
  readonly label: string
  readonly email?: string | undefined
  readonly sessionId: string
  readonly scopes: ReadonlyArray<string>
  readonly origin: string
  readonly credentialId?: string | undefined
  readonly maxEffect?: ActionEffectKind | undefined
  readonly allowedActions?: ReadonlyArray<string> | undefined
  readonly allowedTags?: ReadonlyArray<string> | undefined
  readonly pinnedScope?: {
    readonly scope: ActionScopeKind
    readonly scopeId: string
  } | undefined
}

export const callerFromAuthPrincipal = (
  principal: AuthPrincipal,
  origin: string,
  scopes: ReadonlyArray<string> = ["mcp:read", "mcp:write"]
): ActionCallerContext => ({
  accountId: principal.accountId,
  kind: principal.kind,
  label: principal.label,
  ...(principal.email ? { email: principal.email } : {}),
  sessionId: principal.sessionId ?? `ses_${principal.accountId}`,
  scopes,
  origin
})

export interface RegisteredActionHandlerSpec {
  readonly name: string
  readonly version: number
  readonly description: string
  readonly effect: ActionEffectKind
  readonly idempotency: ActionIdempotencyKind
  readonly inputSchema: unknown
  readonly outputSchema?: unknown | undefined
  readonly candidatePolicyIds?: ReadonlyArray<string> | undefined
  readonly invoke: (params: {
    readonly caller: ActionCallerContext
    readonly input: Readonly<Record<string, unknown>>
    readonly query?: ActionQueryOptions | undefined
    readonly scope: ActionScopeKind
    readonly scopeId: string
  }) => Effect.Effect<unknown, ActionInvokeError>
}

export interface ActionAuthorizationDecision {
  readonly decision: "allow" | "deny" | "approval_required"
  readonly code?: string | undefined
  readonly message?: string | undefined
  readonly reason?: string | undefined
  readonly hasForbidMatch?: boolean | undefined
  readonly violatesBoundary?: boolean | undefined
  readonly violatesProtected?: boolean | undefined
  readonly evaluationId?: string | undefined
}

export interface ActionAuthorizationHook {
  readonly resolveBearerCredential?: (
    rawBearerToken: string,
    nowMs: number,
    origin: string
  ) => Effect.Effect<ActionCallerContext | null>
  readonly authorizeInvocation: (params: {
    readonly caller: ActionCallerContext
    readonly action: ActionCatalogEntry
    readonly input: Readonly<Record<string, unknown>>
    readonly options: {
      readonly version: number
      readonly idempotencyKey?: string | undefined
      readonly query?: ActionQueryOptions | undefined
    }
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly bypassApprovalCheck?: boolean | undefined
  }) => Effect.Effect<ActionAuthorizationDecision>
  readonly isActionVisibleInScopedCatalog: (params: {
    readonly caller: ActionCallerContext
    readonly action: ActionCatalogEntry
    readonly scope: ActionScopeKind
    readonly scopeId: string
  }) => Effect.Effect<boolean>
}
