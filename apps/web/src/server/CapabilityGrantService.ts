import { randomUUID } from "node:crypto"
import { Clock, Context, Data, Effect, Layer } from "effect"
import {
  type CapabilityAuthDenialCode,
  type CapabilityEffectCheckContext,
  type CapabilityEffectKind,
  type CapabilityEffects,
  type CapabilityEffectScope,
  type CapabilityGrantPurpose,
  type CapabilityGrantV1,
  checkGrantAuthorizesEffect,
  extractScopeFromEffects,
  intersectCapabilityEffects,
  intersectScopes,
  normalizeCapabilityEffects
} from "@openagentsinc/shared/capability-grants.ts"

/**
 * NIP-CAP Separated Authority Grant Service (`openagents.grant.v1`).
 *
 * Manages evaluation grants and operational grants with strict account isolation,
 * intersection with declared capability effects, expiry, revocation, and audit logging.
 */

export const DEFAULT_EVALUATION_GRANT_TTL_MS = 60_000
export const MAX_EVALUATION_GRANT_TTL_MS = 5 * 60_000
export const DEFAULT_OPERATIONAL_GRANT_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_OPERATIONAL_GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000

export class CapabilityGrantError extends Data.TaggedError("CapabilityGrantError")<{
  readonly code: CapabilityAuthDenialCode | "grant_not_found" | "invalid_input" | "forbidden"
  readonly message: string
  readonly status: number
  readonly effect?: CapabilityEffectKind | undefined
}> {}

export interface CapabilityGrantAuditEntry {
  readonly id: string
  readonly timestampMs: number
  readonly accountId: string
  readonly grantId: string
  readonly capabilityId: string
  readonly action:
    | "issued_evaluation"
    | "issued_operational"
    | "authorized"
    | "denied"
    | "revoked"
  readonly effect?: CapabilityEffectKind | undefined
  readonly reason?: string | undefined
}

export interface IssueEvaluationGrantInput {
  readonly capabilityId: string
  readonly capabilityRevision?: number | undefined
  readonly principalId?: string | undefined
  readonly declaredEffects?: CapabilityEffects | undefined
  readonly scope?: CapabilityEffectScope | undefined
  readonly ttlMs?: number | undefined
}

export interface IssueOperationalGrantInput {
  readonly capabilityId: string
  readonly capabilityRevision?: number | undefined
  readonly principalId?: string | undefined
  readonly declaredEffects: CapabilityEffects
  readonly approvedEffects: CapabilityEffects
  readonly basisEvalRunId: string
  readonly scope?: CapabilityEffectScope | undefined
  readonly ttlMs?: number | undefined
}

export interface AssertEffectAuthorizedInput {
  readonly grantId: string
  readonly effect: CapabilityEffectKind
  readonly capabilityId?: string | undefined
  readonly principalId?: string | undefined
  readonly declaredEffects?: CapabilityEffects | undefined
  readonly targetPath?: string | undefined
  readonly targetHost?: string | undefined
  readonly callCount?: number | undefined
  readonly isMutation?: boolean | undefined
}

export interface CapabilityGrantServiceApi {
  readonly issueEvaluationGrant: (
    accountId: string,
    input: IssueEvaluationGrantInput
  ) => Effect.Effect<CapabilityGrantV1, CapabilityGrantError>
  readonly issueOperationalGrant: (
    accountId: string,
    input: IssueOperationalGrantInput
  ) => Effect.Effect<CapabilityGrantV1, CapabilityGrantError>
  readonly assertEffectAuthorized: (
    accountId: string,
    input: AssertEffectAuthorizedInput
  ) => Effect.Effect<CapabilityGrantV1, CapabilityGrantError>
  readonly assertGrantActive: (
    accountId: string,
    grantId: string,
    opts?: {
      readonly capabilityId?: string | undefined
      readonly principalId?: string | undefined
      readonly expectedPurpose?: CapabilityGrantPurpose | undefined
    }
  ) => Effect.Effect<CapabilityGrantV1, CapabilityGrantError>
  readonly getGrant: (
    accountId: string,
    grantId: string
  ) => Effect.Effect<CapabilityGrantV1 | null>
  readonly listGrants: (
    accountId: string,
    filter?: {
      readonly capabilityId?: string | undefined
      readonly purpose?: CapabilityGrantPurpose | undefined
      readonly activeOnly?: boolean | undefined
    }
  ) => Effect.Effect<ReadonlyArray<CapabilityGrantV1>>
  readonly revokeGrant: (
    accountId: string,
    grantId: string,
    reason?: string | undefined
  ) => Effect.Effect<CapabilityGrantV1, CapabilityGrantError>
  readonly revokeCapabilityGrants: (
    accountId: string,
    capabilityId: string,
    purpose?: CapabilityGrantPurpose | undefined,
    reason?: string | undefined
  ) => Effect.Effect<number>
  readonly listAuditTrail: (
    accountId: string,
    filter?: {
      readonly capabilityId?: string | undefined
      readonly grantId?: string | undefined
    }
  ) => Effect.Effect<ReadonlyArray<CapabilityGrantAuditEntry>>
}

const makeGrantId = (purpose: CapabilityGrantPurpose): string =>
  `grant_${purpose === "evaluation" ? "eval" : "op"}_${randomUUID().replace(/-/g, "").slice(0, 16)}`

const makeAuditId = (): string => `gaud_${randomUUID().replace(/-/g, "").slice(0, 16)}`

export class CapabilityGrantService extends Context.Service<
  CapabilityGrantService,
  CapabilityGrantServiceApi
>()("openagents/server/CapabilityGrantService") {
  static makeMemory(): CapabilityGrantServiceApi {
    const grantsByAccount = new Map<string, Map<string, CapabilityGrantV1>>()
    const auditByAccount = new Map<string, Array<CapabilityGrantAuditEntry>>()

    const getAccountMap = (accountId: string): Map<string, CapabilityGrantV1> => {
      let map = grantsByAccount.get(accountId)
      if (!map) {
        map = new Map<string, CapabilityGrantV1>()
        grantsByAccount.set(accountId, map)
      }
      return map
    }

    const recordAudit = (entry: Omit<CapabilityGrantAuditEntry, "id">): void => {
      let list = auditByAccount.get(entry.accountId)
      if (!list) {
        list = []
        auditByAccount.set(entry.accountId, list)
      }
      list.push({ id: makeAuditId(), ...entry })
      if (list.length > 2000) {
        list.splice(0, list.length - 2000)
      }
    }

    const issueEvaluationGrant: CapabilityGrantServiceApi["issueEvaluationGrant"] = (
      accountId,
      input
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const cleanCapId = input.capabilityId.trim()
        if (cleanAccount.length === 0 || cleanCapId.length === 0) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "invalid_input",
              message: "accountId and capabilityId are required to issue an evaluation grant.",
              status: 400
            })
          )
        }
        const nowMs = yield* Clock.currentTimeMillis
        const ttlMs = Math.max(
          1_000,
          Math.min(
            MAX_EVALUATION_GRANT_TTL_MS,
            Math.floor(input.ttlMs ?? DEFAULT_EVALUATION_GRANT_TTL_MS)
          )
        )
        const baseScope = intersectScopes(
          input.scope,
          input.declaredEffects ? extractScopeFromEffects(input.declaredEffects) : undefined
        )
        // Evaluation grants strictly zero-out operational mutation effects:
        // NO writes, NO network mutations, NO process execution, NO delegation.
        const effects: CapabilityEffects = {
          reads: input.declaredEffects ? input.declaredEffects.reads : true,
          writes: false,
          network: false,
          process: false,
          delegates: false,
          ...(baseScope.allowedPaths !== undefined ? { allowedPaths: [...baseScope.allowedPaths] } : {}),
          ...(baseScope.maxCallsPerRun !== undefined ? { maxCallsPerRun: baseScope.maxCallsPerRun } : {})
        }
        const grant: CapabilityGrantV1 = {
          schema: "openagents.grant.v1",
          grantId: makeGrantId("evaluation"),
          issuerAccountId: cleanAccount,
          principalId: input.principalId?.trim() || `eval_runner:${cleanAccount}`,
          capabilityId: cleanCapId,
          ...(input.capabilityRevision !== undefined
            ? { capabilityRevision: input.capabilityRevision }
            : {}),
          purpose: "evaluation",
          effects,
          scope: {
            ...(baseScope.allowedPaths !== undefined ? { allowedPaths: [...baseScope.allowedPaths] } : {}),
            ...(baseScope.maxCallsPerRun !== undefined ? { maxCallsPerRun: baseScope.maxCallsPerRun } : {})
          },
          basisEvalRunId: null,
          expiresAtMs: nowMs + ttlMs,
          revokedAtMs: null,
          createdAtMs: nowMs
        }
        getAccountMap(cleanAccount).set(grant.grantId, grant)
        recordAudit({
          timestampMs: nowMs,
          accountId: cleanAccount,
          grantId: grant.grantId,
          capabilityId: cleanCapId,
          action: "issued_evaluation"
        })
        return grant
      })

    const issueOperationalGrant: CapabilityGrantServiceApi["issueOperationalGrant"] = (
      accountId,
      input
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const cleanCapId = input.capabilityId.trim()
        const cleanEvalRunId = input.basisEvalRunId.trim()
        if (cleanAccount.length === 0 || cleanCapId.length === 0 || cleanEvalRunId.length === 0) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "invalid_input",
              message:
                "accountId, capabilityId, and a passing basisEvalRunId are required to issue an operational grant.",
              status: 400
            })
          )
        }
        const nowMs = yield* Clock.currentTimeMillis
        const ttlMs = Math.max(
          1_000,
          Math.min(
            MAX_OPERATIONAL_GRANT_TTL_MS,
            Math.floor(input.ttlMs ?? DEFAULT_OPERATIONAL_GRANT_TTL_MS)
          )
        )
        const declared = normalizeCapabilityEffects(input.declaredEffects)
        const approved = normalizeCapabilityEffects(input.approvedEffects)
        // NIP-CAP invariant: effective grant authority is strictly the intersection
        // of the definition's declared effects and the operator's approved effects.
        const intersected = intersectCapabilityEffects(declared, approved)
        const mergedScope = intersectScopes(
          extractScopeFromEffects(intersected),
          input.scope
        )
        const grant: CapabilityGrantV1 = {
          schema: "openagents.grant.v1",
          grantId: makeGrantId("operational"),
          issuerAccountId: cleanAccount,
          principalId: input.principalId?.trim() || cleanAccount,
          capabilityId: cleanCapId,
          ...(input.capabilityRevision !== undefined
            ? { capabilityRevision: input.capabilityRevision }
            : {}),
          purpose: "operational",
          effects: {
            reads: intersected.reads,
            writes: intersected.writes,
            network: intersected.network,
            process: intersected.process,
            delegates: intersected.delegates,
            ...(mergedScope.allowedPaths !== undefined
              ? { allowedPaths: [...mergedScope.allowedPaths] }
              : {}),
            ...(mergedScope.allowedHosts !== undefined
              ? { allowedHosts: [...mergedScope.allowedHosts] }
              : {}),
            ...(mergedScope.maxCallsPerRun !== undefined
              ? { maxCallsPerRun: mergedScope.maxCallsPerRun }
              : {})
          },
          scope: mergedScope,
          basisEvalRunId: cleanEvalRunId,
          expiresAtMs: nowMs + ttlMs,
          revokedAtMs: null,
          createdAtMs: nowMs
        }
        getAccountMap(cleanAccount).set(grant.grantId, grant)
        recordAudit({
          timestampMs: nowMs,
          accountId: cleanAccount,
          grantId: grant.grantId,
          capabilityId: cleanCapId,
          action: "issued_operational",
          reason: `basisEvalRunId=${cleanEvalRunId}`
        })
        return grant
      })

    const assertGrantActive: CapabilityGrantServiceApi["assertGrantActive"] = (
      accountId,
      grantId,
      opts
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const grant = getAccountMap(cleanAccount).get(grantId.trim())
        const nowMs = yield* Clock.currentTimeMillis
        if (!grant) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "grant_not_found",
              message: `Grant "${grantId}" was not found for this account.`,
              status: 404
            })
          )
        }
        if (grant.revokedAtMs !== null) {
          recordAudit({
            timestampMs: nowMs,
            accountId: cleanAccount,
            grantId: grant.grantId,
            capabilityId: grant.capabilityId,
            action: "denied",
            reason: "grant_revoked"
          })
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "grant_revoked",
              message: `Grant "${grant.grantId}" has been revoked.`,
              status: 403
            })
          )
        }
        if (nowMs >= grant.expiresAtMs) {
          recordAudit({
            timestampMs: nowMs,
            accountId: cleanAccount,
            grantId: grant.grantId,
            capabilityId: grant.capabilityId,
            action: "denied",
            reason: "grant_expired"
          })
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "grant_expired",
              message: `Grant "${grant.grantId}" has expired.`,
              status: 403
            })
          )
        }
        if (opts?.capabilityId !== undefined && grant.capabilityId !== opts.capabilityId) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "capability_mismatch",
              message: `Grant "${grant.grantId}" is not bound to capability "${opts.capabilityId}".`,
              status: 403
            })
          )
        }
        if (opts?.principalId !== undefined && grant.principalId !== opts.principalId) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "principal_mismatch",
              message: `Grant "${grant.grantId}" does not belong to principal "${opts.principalId}".`,
              status: 403
            })
          )
        }
        if (opts?.expectedPurpose !== undefined && grant.purpose !== opts.expectedPurpose) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "evaluation_grant_forbidden_effect",
              message: `Grant "${grant.grantId}" has purpose "${grant.purpose}", expected "${opts.expectedPurpose}".`,
              status: 403
            })
          )
        }
        return grant
      })

    const assertEffectAuthorized: CapabilityGrantServiceApi["assertEffectAuthorized"] = (
      accountId,
      input
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const grant = getAccountMap(cleanAccount).get(input.grantId.trim())
        const nowMs = yield* Clock.currentTimeMillis
        if (!grant) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "grant_not_found",
              message: `Grant "${input.grantId}" was not found for this account.`,
              status: 404,
              effect: input.effect
            })
          )
        }

        const checkCtx: CapabilityEffectCheckContext = {
          nowMs,
          ...(input.declaredEffects !== undefined ? { declaredEffects: input.declaredEffects } : {}),
          ...(input.targetPath !== undefined ? { targetPath: input.targetPath } : {}),
          ...(input.targetHost !== undefined ? { targetHost: input.targetHost } : {}),
          ...(input.callCount !== undefined ? { callCount: input.callCount } : {}),
          ...(input.capabilityId !== undefined ? { capabilityId: input.capabilityId } : {}),
          ...(input.principalId !== undefined ? { principalId: input.principalId } : {}),
          ...(input.isMutation !== undefined ? { isMutation: input.isMutation } : {})
        }

        const verdict = checkGrantAuthorizesEffect(grant, input.effect, checkCtx)
        if (!verdict.allowed) {
          recordAudit({
            timestampMs: nowMs,
            accountId: cleanAccount,
            grantId: grant.grantId,
            capabilityId: grant.capabilityId,
            action: "denied",
            effect: input.effect,
            reason: `${verdict.code}: ${verdict.reason}`
          })
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: verdict.code,
              message: verdict.reason,
              status: 403,
              effect: input.effect
            })
          )
        }

        recordAudit({
          timestampMs: nowMs,
          accountId: cleanAccount,
          grantId: grant.grantId,
          capabilityId: grant.capabilityId,
          action: "authorized",
          effect: input.effect
        })
        return grant
      })

    const getGrant: CapabilityGrantServiceApi["getGrant"] = (accountId, grantId) =>
      Effect.sync(() => getAccountMap(accountId.trim()).get(grantId.trim()) ?? null)

    const listGrants: CapabilityGrantServiceApi["listGrants"] = (accountId, filter) =>
      Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const all = Array.from(getAccountMap(accountId.trim()).values())
        return all
          .filter((g) => {
            if (filter?.capabilityId && g.capabilityId !== filter.capabilityId) return false
            if (filter?.purpose && g.purpose !== filter.purpose) return false
            if (filter?.activeOnly && (g.revokedAtMs !== null || nowMs >= g.expiresAtMs)) {
              return false
            }
            return true
          })
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
      })

    const revokeGrant: CapabilityGrantServiceApi["revokeGrant"] = (accountId, grantId, reason) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const map = getAccountMap(cleanAccount)
        const existing = map.get(grantId.trim())
        if (!existing) {
          return yield* Effect.fail(
            new CapabilityGrantError({
              code: "grant_not_found",
              message: `Grant "${grantId}" was not found for this account.`,
              status: 404
            })
          )
        }
        const nowMs = yield* Clock.currentTimeMillis
        const revoked: CapabilityGrantV1 =
          existing.revokedAtMs !== null
            ? existing
            : { ...existing, revokedAtMs: nowMs }
        map.set(revoked.grantId, revoked)
        recordAudit({
          timestampMs: nowMs,
          accountId: cleanAccount,
          grantId: revoked.grantId,
          capabilityId: revoked.capabilityId,
          action: "revoked",
          ...(reason !== undefined ? { reason } : {})
        })
        return revoked
      })

    const revokeCapabilityGrants: CapabilityGrantServiceApi["revokeCapabilityGrants"] = (
      accountId,
      capabilityId,
      purpose,
      reason
    ) =>
      Effect.gen(function*() {
        const cleanAccount = accountId.trim()
        const map = getAccountMap(cleanAccount)
        const nowMs = yield* Clock.currentTimeMillis
        let count = 0
        for (const [id, grant] of map.entries()) {
          if (grant.capabilityId !== capabilityId) continue
          if (purpose !== undefined && grant.purpose !== purpose) continue
          if (grant.revokedAtMs !== null) continue
          const revoked: CapabilityGrantV1 = { ...grant, revokedAtMs: nowMs }
          map.set(id, revoked)
          recordAudit({
            timestampMs: nowMs,
            accountId: cleanAccount,
            grantId: id,
            capabilityId,
            action: "revoked",
            ...(reason !== undefined ? { reason } : {})
          })
          count += 1
        }
        return count
      })

    const listAuditTrail: CapabilityGrantServiceApi["listAuditTrail"] = (accountId, filter) =>
      Effect.sync(() => {
        const entries = auditByAccount.get(accountId.trim()) ?? []
        return entries.filter((entry) => {
          if (filter?.capabilityId && entry.capabilityId !== filter.capabilityId) return false
          if (filter?.grantId && entry.grantId !== filter.grantId) return false
          return true
        })
      })

    return CapabilityGrantService.of({
      issueEvaluationGrant,
      issueOperationalGrant,
      assertEffectAuthorized,
      assertGrantActive,
      getGrant,
      listGrants,
      revokeGrant,
      revokeCapabilityGrants,
      listAuditTrail
    })
  }

  static readonly layerMemory = Layer.sync(CapabilityGrantService, () =>
    CapabilityGrantService.makeMemory()
  )

  static readonly layerFromEnv = CapabilityGrantService.layerMemory
}
