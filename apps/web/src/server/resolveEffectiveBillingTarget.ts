import { Effect } from "effect"
import { resolveBillingAccountId } from "@openagentsinc/shared/credits.ts"
import type { AccountCreditSummary, CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import type { TeamProjectStoreApi } from "./TeamProjectStore.ts"

export interface ResolveEffectiveBillingTargetInput {
  readonly accountId: string
  readonly email?: string | undefined
  readonly organizationId?: string | undefined
  readonly requestedTeamId?: string | null | undefined
  /**
   * When true (default for explicit `X-OpenAgents-Team-Id` headers), a non-member
   * `requestedTeamId` fails with 403. When false (for stale conversation/project metadata),
   * an inaccessible team is ignored and resolution falls through to personal/org lookup.
   */
  readonly strictTeamMembership?: boolean | undefined
  readonly teamProjectStore: TeamProjectStoreApi | null
  readonly creditLedger: CreditLedgerServiceApi | null
}

export type EffectiveBillingTargetResult =
  | {
      readonly ok: true
      readonly billingAccountId: string
      readonly billingTeamId: string | undefined
      readonly summary: AccountCreditSummary | null
      readonly fallbackFromPersonal: boolean
    }
  | {
      readonly ok: false
      readonly status: 403
      readonly error: string
      readonly teamId: string
    }

/**
 * Resolves which OpenAgents USD credit ledger account should fund and be charged for
 * a hosted request:
 *  1. If `requestedTeamId` is specified, verifies membership (when `teamProjectStore` is present)
 *     and bills that team's credit pool (`team:<teamId>`).
 *  2. Otherwise, checks the caller's personal credit balance. If personal balance > 0, bills personal.
 *  3. If personal balance <= 0 and the caller belongs to one or more active teams/organizations with
 *     a positive USD credit balance, automatically falls back to the funded org/team credit pool
 *     (preferring a team matching `organizationId`, otherwise the highest-balance active team).
 */
export const resolveEffectiveBillingTarget = (
  input: ResolveEffectiveBillingTargetInput
): Effect.Effect<EffectiveBillingTargetResult> =>
  Effect.gen(function*() {
    const cleanAccountId = input.accountId.trim()
    const requestedTeamId = (input.requestedTeamId ?? "").trim()
    const strict = input.strictTeamMembership !== false

    if (requestedTeamId.length > 0) {
      let resolvedTeamId: string | undefined
      if (input.teamProjectStore !== null) {
        const details = yield* input.teamProjectStore
          .getTeam(cleanAccountId, requestedTeamId)
          .pipe(Effect.orElseSucceed(() => null))
        if (details === null || details.team.status === "archived") {
          if (strict) {
            return {
              ok: false as const,
              status: 403 as const,
              error:
                details === null
                  ? `You do not have access to team ${requestedTeamId}.`
                  : `Team ${requestedTeamId} is archived.`,
              teamId: requestedTeamId
            }
          }
        } else {
          resolvedTeamId = details.team.id
        }
      } else {
        resolvedTeamId = requestedTeamId
      }

      if (resolvedTeamId !== undefined) {
        const billingAccountId = resolveBillingAccountId(cleanAccountId, resolvedTeamId)
        const summary = input.creditLedger
          ? yield* input.creditLedger.getAccountSummary(billingAccountId)
          : null
        return {
          ok: true as const,
          billingAccountId,
          billingTeamId: resolvedTeamId,
          summary,
          fallbackFromPersonal: false
        }
      }
    }

    if (input.creditLedger === null) {
      return {
        ok: true as const,
        billingAccountId: cleanAccountId,
        billingTeamId: undefined,
        summary: null,
        fallbackFromPersonal: false
      }
    }

    const personalSummary = yield* input.creditLedger.getAccountSummary(cleanAccountId)
    if (personalSummary.balanceUsdMicros > 0 || input.teamProjectStore === null) {
      return {
        ok: true as const,
        billingAccountId: cleanAccountId,
        billingTeamId: undefined,
        summary: personalSummary,
        fallbackFromPersonal: false
      }
    }

    const listed = yield* input.teamProjectStore
      .listTeams(cleanAccountId, input.email)
      .pipe(Effect.orElseSucceed(() => null))
    const activeTeams = (listed?.teams ?? []).filter((team) => team.status !== "archived")
    if (activeTeams.length === 0) {
      return {
        ok: true as const,
        billingAccountId: cleanAccountId,
        billingTeamId: undefined,
        summary: personalSummary,
        fallbackFromPersonal: false
      }
    }

    const cleanOrgId = (input.organizationId ?? "").trim()
    let bestTeam: {
      readonly teamId: string
      readonly billingAccountId: string
      readonly summary: AccountCreditSummary
      readonly orgMatch: boolean
    } | null = null

    for (const team of activeTeams) {
      const teamBillingAccountId = resolveBillingAccountId(cleanAccountId, team.id)
      const teamSummary = yield* input.creditLedger
        .getAccountSummary(teamBillingAccountId)
        .pipe(Effect.orElseSucceed(() => null))
      if (teamSummary === null || teamSummary.balanceUsdMicros <= 0) continue
      const orgMatch = cleanOrgId.length > 0 && team.id === cleanOrgId
      if (
        bestTeam === null ||
        (orgMatch && !bestTeam.orgMatch) ||
        (orgMatch === bestTeam.orgMatch &&
          teamSummary.balanceUsdMicros > bestTeam.summary.balanceUsdMicros)
      ) {
        bestTeam = {
          teamId: team.id,
          billingAccountId: teamBillingAccountId,
          summary: teamSummary,
          orgMatch
        }
      }
    }

    if (bestTeam !== null) {
      return {
        ok: true as const,
        billingAccountId: bestTeam.billingAccountId,
        billingTeamId: bestTeam.teamId,
        summary: bestTeam.summary,
        fallbackFromPersonal: true
      }
    }

    return {
      ok: true as const,
      billingAccountId: cleanAccountId,
      billingTeamId: undefined,
      summary: personalSummary,
      fallbackFromPersonal: false
    }
  })
