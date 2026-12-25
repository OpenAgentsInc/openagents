/**
 * Typed Resource Authorization Policies (`Policy.define`, `Policy.authorize`, `Policy.allows`,
 * `Policy.middleware`) (`#15085`, `docs/authorization.md`).
 *
 * Enforces the async re-authorization invariant: approval is confirmation, NOT authorization —
 * `Policy.authorize` evaluates live actor permissions on every invocation and workflow resume.
 */
import { Effect, Schema } from "effect"
import {
  type CoalesceResponse,
  Middleware,
  type MiddlewareDefinition,
  type RequestContext
} from "./middleware.js"

export class AuthorizationError extends Schema.TaggedError<AuthorizationError>()(
  "AuthorizationError",
  {
    ability: Schema.String,
    resource: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    message: Schema.String
  }
) {}

export interface PolicyDecision {
  readonly _kind: "CoalescePolicyDecision"
  readonly allowed: boolean
  readonly reason?: string | undefined
}

export type PolicyRuleOutcome<R = never> =
  | boolean
  | PolicyDecision
  | Effect.Effect<boolean | PolicyDecision, never, R>

export interface PolicyRules<Actor, Resource, R = never> {
  readonly before?: ((actor: Actor, ability: string) => PolicyDecision | boolean | undefined) | undefined
  readonly viewAny?: ((actor: Actor) => PolicyRuleOutcome<R>) | undefined
  readonly view?: ((actor: Actor, resource: Resource) => PolicyRuleOutcome<R>) | undefined
  readonly create?: ((actor: Actor) => PolicyRuleOutcome<R>) | undefined
  readonly update?: ((actor: Actor, resource: Resource) => PolicyRuleOutcome<R>) | undefined
  readonly delete?: ((actor: Actor, resource: Resource) => PolicyRuleOutcome<R>) | undefined
  readonly [customAbility: string]:
    | ((actor: Actor, resource: Resource) => PolicyRuleOutcome<R>)
    | ((actor: Actor, ability: string) => PolicyDecision | boolean | undefined)
    | undefined
}

export interface PolicyDefinition<Actor = unknown, Resource = unknown, R = never> {
  readonly _kind: "CoalescePolicyDefinition"
  readonly modelName: string
  readonly rules: PolicyRules<Actor, Resource, R>
}

function isPolicyDecision(value: unknown): value is PolicyDecision {
  return (
    typeof value === "object" &&
    value !== null &&
    "_kind" in value &&
    value._kind === "CoalescePolicyDecision"
  )
}

function isPolicyDefinition(value: unknown): value is PolicyDefinition<unknown, unknown, never> {
  return (
    typeof value === "object" &&
    value !== null &&
    "_kind" in value &&
    value._kind === "CoalescePolicyDefinition"
  )
}

function isRequestContextLike(value: unknown): value is RequestContext {
  return (
    typeof value === "object" &&
    value !== null &&
    "request" in value &&
    typeof value.request === "object" &&
    "auth" in value &&
    value.auth !== undefined
  )
}

const policyDefinitionsByName = new Map<string, PolicyDefinition<unknown, unknown, never>>()

function normalizeOutcomeToDecision<R>(
  outcome: PolicyRuleOutcome<R>
): Effect.Effect<PolicyDecision, never, R> {
  if (typeof outcome === "boolean") {
    return Effect.succeed({ _kind: "CoalescePolicyDecision", allowed: outcome })
  }
  if (isPolicyDecision(outcome)) {
    return Effect.succeed(outcome)
  }
  return Effect.map(outcome, (resolved) =>
    typeof resolved === "boolean"
      ? { _kind: "CoalescePolicyDecision" as const, allowed: resolved }
      : resolved
  )
}

function inferModelNameFromResource(resource: unknown): string | undefined {
  if (typeof resource === "string" && resource.length > 0) {
    return resource
  }
  if (typeof resource === "object" && resource !== null) {
    const explicit =
      ("_modelName" in resource ? resource._modelName : undefined) ??
      ("__model" in resource ? resource.__model : undefined)
    if (typeof explicit === "string" && explicit.length > 0) {
      return explicit
    }
    const ctorName = resource.constructor?.name
    if (typeof ctorName === "string" && ctorName !== "Object" && ctorName.length > 0) {
      return ctorName.endsWith("Schema") ? ctorName.slice(0, -6) : ctorName
    }
  }
  return undefined
}

function evaluatePolicyDecision<Actor, Resource, R>(
  actorInput: Actor,
  policyDef: PolicyDefinition<Actor, Resource, R>,
  ability: string,
  resource?: Resource | undefined
): Effect.Effect<PolicyDecision, never, R> {
  return Effect.gen(function* () {
    if (policyDef.rules.before) {
      const pre = policyDef.rules.before(actorInput, ability)
      if (pre !== undefined) {
        return typeof pre === "boolean"
          ? { _kind: "CoalescePolicyDecision" as const, allowed: pre }
          : pre
      }
    }
    const rule = policyDef.rules[ability]
    if (typeof rule !== "function") {
      return {
        _kind: "CoalescePolicyDecision" as const,
        allowed: false,
        reason: `No policy rule defined for "${ability}" on "${policyDef.modelName}".`
      }
    }
    const invokeRule = rule as (a: Actor, r: Resource | undefined) => PolicyRuleOutcome<R>
    return yield* normalizeOutcomeToDecision(invokeRule(actorInput, resource))
  })
}

function evaluateContextualPolicy(
  actorOrCtx: unknown,
  ability: string,
  resource: unknown
): Effect.Effect<PolicyDecision> {
  if (actorOrCtx === null || actorOrCtx === undefined) {
    return Effect.succeed({
      _kind: "CoalescePolicyDecision",
      allowed: false,
      reason: "Unauthenticated actor denied by policy."
    })
  }
  const modelName = inferModelNameFromResource(resource)
  const found = modelName ? policyDefinitionsByName.get(modelName) : undefined
  if (found) {
    return evaluatePolicyDecision(actorOrCtx, found, ability, resource)
  }

  if (isRequestContextLike(actorOrCtx)) {
    const user = actorOrCtx.user
    if (user === null) {
      return Effect.succeed({
        _kind: "CoalescePolicyDecision",
        allowed: false,
        reason: "Unauthenticated request denied by policy."
      })
    }
    if (
      user.tokenAbilities &&
      !user.tokenAbilities.includes("*") &&
      !user.tokenAbilities.includes(ability)
    ) {
      const scopedMatch = modelName ? `${modelName.toLowerCase()}:${ability}` : ""
      if (!scopedMatch || !user.tokenAbilities.includes(scopedMatch)) {
        return Effect.succeed({
          _kind: "CoalescePolicyDecision",
          allowed: false,
          reason: `Token lacks "${ability}" ability.`
        })
      }
    }
    if (typeof resource === "object" && resource !== null) {
      const ownerId =
        ("userId" in resource ? resource.userId : undefined) ??
        ("authorId" in resource ? resource.authorId : undefined) ??
        ("ownerId" in resource ? resource.ownerId : undefined)
      if (typeof ownerId === "string" && ability !== "view" && ability !== "viewAny") {
        return Effect.succeed({
          _kind: "CoalescePolicyDecision",
          allowed: ownerId === user.id,
          reason: ownerId === user.id ? undefined : "Actor does not own this resource."
        })
      }
    }
    return Effect.succeed({ _kind: "CoalescePolicyDecision", allowed: true })
  }

  return Effect.succeed({ _kind: "CoalescePolicyDecision", allowed: true })
}

export function policyAllows<Actor, Resource, R = never>(
  actor: Actor,
  policy: PolicyDefinition<Actor, Resource, R>,
  ability: string,
  resource?: Resource | undefined
): Effect.Effect<boolean, never, R>
export function policyAllows(
  actorOrCtx: unknown,
  ability: string,
  resource?: unknown
): Effect.Effect<boolean>
export function policyAllows(
  first: unknown,
  second: unknown,
  third?: unknown,
  fourth?: unknown
): Effect.Effect<boolean> {
  if (isPolicyDefinition(second) && typeof third === "string") {
    return Effect.map(evaluatePolicyDecision(first, second, third, fourth), (d) => d.allowed)
  }
  return Effect.map(evaluateContextualPolicy(first, String(second), third), (d) => d.allowed)
}

export function policyAuthorize<Actor, Resource, R = never>(
  actor: Actor,
  policy: PolicyDefinition<Actor, Resource, R>,
  ability: string,
  resource?: Resource | undefined
): Effect.Effect<void, AuthorizationError, R>
export function policyAuthorize(
  actorOrCtx: unknown,
  ability: string,
  resource?: unknown
): Effect.Effect<void, AuthorizationError>
export function policyAuthorize(
  first: unknown,
  second: unknown,
  third?: unknown,
  fourth?: unknown
): Effect.Effect<void, AuthorizationError> {
  return Effect.gen(function* () {
    let decision: PolicyDecision
    let resourceLabel: string | undefined
    let abilityLabel: string

    if (isPolicyDefinition(second) && typeof third === "string") {
      abilityLabel = third
      resourceLabel = second.modelName
      decision = yield* evaluatePolicyDecision(first, second, third, fourth)
    } else {
      abilityLabel = String(second)
      resourceLabel = inferModelNameFromResource(third)
      decision = yield* evaluateContextualPolicy(first, abilityLabel, third)
    }

    if (!decision.allowed) {
      const errFields: {
        ability: string
        resource?: string
        reason?: string
        message: string
      } = {
        ability: abilityLabel,
        message: decision.reason ?? "This action is unauthorized."
      }
      if (resourceLabel !== undefined) errFields.resource = resourceLabel
      if (decision.reason !== undefined) errFields.reason = decision.reason
      return yield* new AuthorizationError(errFields)
    }
  })
}

export const Policy = {
  allow: (): PolicyDecision => ({
    _kind: "CoalescePolicyDecision",
    allowed: true
  }),

  deny: (reason?: string | undefined): PolicyDecision => ({
    _kind: "CoalescePolicyDecision",
    allowed: false,
    reason
  }),

  define: <Actor = RequestContext, Resource = unknown, R = never>(
    modelName: string,
    rules: PolicyRules<Actor, Resource, R>
  ): PolicyDefinition<Actor, Resource, R> => {
    const def: PolicyDefinition<Actor, Resource, R> = {
      _kind: "CoalescePolicyDefinition",
      modelName,
      rules
    }
    policyDefinitionsByName.set(
      modelName,
      def as unknown as PolicyDefinition<unknown, unknown, never>
    )
    return def
  },

  allows: policyAllows,

  denies: <Actor, Resource, R = never>(
    actor: Actor,
    policy: PolicyDefinition<Actor, Resource, R>,
    ability: string,
    resource?: Resource | undefined
  ): Effect.Effect<boolean, never, R> =>
    Effect.map(evaluatePolicyDecision(actor, policy, ability, resource), (d) => !d.allowed),

  authorize: policyAuthorize,

  middleware: <Actor, Resource, R = never>(
    policy: PolicyDefinition<Actor, Resource, R>,
    ability: string,
    boundParamName?: string | undefined
  ): MiddlewareDefinition<AuthorizationError, R> =>
    Middleware.define({
      name: `policy:${policy.modelName}:${ability}`,
      handle: (ctx, next) =>
        Effect.gen(function* () {
          if (ctx.user === null) {
            return yield* new AuthorizationError({
              ability,
              resource: policy.modelName,
              message: "Forbidden."
            })
          }
          const boundModel =
            boundParamName !== undefined ? (ctx.models[boundParamName] as Resource | undefined) : undefined
          const decision = yield* evaluatePolicyDecision(
            ctx.user as unknown as Actor,
            policy,
            ability,
            boundModel
          )
          if (!decision.allowed) {
            const errFields: {
              ability: string
              resource: string
              reason?: string
              message: string
            } = {
              ability,
              resource: policy.modelName,
              message: decision.reason ?? "This action is unauthorized."
            }
            if (decision.reason !== undefined) errFields.reason = decision.reason
            return yield* new AuthorizationError(errFields)
          }
          return yield* next(ctx) as Effect.Effect<CoalesceResponse, AuthorizationError, R>
        })
    })
} as const
