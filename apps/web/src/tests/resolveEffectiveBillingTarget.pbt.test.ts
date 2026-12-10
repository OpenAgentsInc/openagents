import { describe, expect } from "vitest"
import { Effect } from "effect"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { resolveBillingAccountId } from "@openagentsinc/shared/credits.ts"
import type { AccountCreditSummary, CreditLedgerServiceApi } from "../server/CreditLedgerService.ts"
import type { TeamProjectStoreApi } from "../server/TeamProjectStore.ts"
import { resolveEffectiveBillingTarget } from "../server/resolveEffectiveBillingTarget.ts"

const makeSummary = (
  accountId: string,
  balanceUsdMicros: number,
  starterExpired: boolean
): AccountCreditSummary => ({
  accountId,
  balanceUsdMicros,
  starterClaimed: starterExpired,
  starterGrant: null,
  starterClaimsUsed: starterExpired ? 1 : 0,
  starterClaimsCap: 1,
  starterCapReached: starterExpired,
  nearestExpiryMs: starterExpired ? 1_764_000_000_000 : null,
  updatedMs: 1_765_000_000_000
})

const genTeamSpec = gen.record({
  id: gen.constantFrom("team_arena", "team_beta", "team_gamma", "team_delta"),
  archived: gen.bool(),
  isMember: gen.bool(),
  balanceUsdMicros: gen.constantFrom(0, 500_000, 12_000_000, 999_830_000)
})

const genScenario = gen.record({
  personalBalance: gen.constantFrom(0, 0, 0, 5_000_000),
  starterExpired: gen.bool(),
  userOrgId: gen.constantFrom("", "team_arena", "team_beta"),
  requestedTeamId: gen.constantFrom("", "team_arena", "team_beta", "team_unknown"),
  strictTeamMembership: gen.bool(),
  teams: gen.array(genTeamSpec, { minLength: 0, maxLength: 4 })
})

describe("resolveEffectiveBillingTarget Tear PBT invariants", () => {
  propTest(
    "always bills funded active org when personal balance is $0/expired, respects strict membership, and never bills archived teams",
    property(genScenario, async (scenario, cx) => {
      // Deduplicate generated teams by id so each team ID is unique in the store
      const byId = new Map<string, (typeof scenario.teams)[number]>()
      for (const t of scenario.teams) {
        if (!byId.has(t.id)) byId.set(t.id, t)
      }
      const teams = [...byId.values()]
      const accountId = "acct_jordan"

      const fakeTeamStore = {
        getTeam: (_acct: string, teamId: string) =>
          Effect.sync(() => {
            const found = byId.get(teamId)
            if (!found || !found.isMember) return null
            const record = {
              id: found.id,
              name: found.id,
              slug: found.id,
              status: found.archived ? "archived" : "active",
              ownerAccountId: accountId,
              createdAt: 1,
              updatedAt: 1
            }
            return { team: record, members: [], projects: [], currentUserRole: "member" as const }
          }),
        listTeams: () =>
          Effect.sync(() => ({
            teams: teams
              .filter((t) => t.isMember)
              .map((t) => ({
                id: t.id,
                name: t.id,
                slug: t.id,
                status: t.archived ? "archived" : "active",
                ownerAccountId: accountId,
                createdAt: 1,
                updatedAt: 1
              }))
          }))
      } as unknown as TeamProjectStoreApi

      const fakeLedger = {
        getAccountSummary: (acct: string) =>
          Effect.sync(() => {
            if (acct === accountId) {
              return makeSummary(acct, scenario.personalBalance, scenario.starterExpired)
            }
            const teamId = acct.startsWith("team:") ? acct.slice("team:".length) : ""
            const found = byId.get(teamId)
            return makeSummary(acct, found?.balanceUsdMicros ?? 0, false)
          })
      } as unknown as CreditLedgerServiceApi

      const result = await Effect.runPromise(
        resolveEffectiveBillingTarget({
          accountId,
          email: "jordan@arenahall.io",
          ...(scenario.userOrgId ? { organizationId: scenario.userOrgId } : {}),
          ...(scenario.requestedTeamId ? { requestedTeamId: scenario.requestedTeamId } : {}),
          strictTeamMembership: scenario.strictTeamMembership,
          teamProjectStore: fakeTeamStore,
          creditLedger: fakeLedger
        })
      )

      const requested = scenario.requestedTeamId ? byId.get(scenario.requestedTeamId) : undefined
      const requestedAccessible = Boolean(requested && requested.isMember && !requested.archived)

      if (scenario.requestedTeamId && !requestedAccessible && scenario.strictTeamMembership) {
        cx.collect("strict_403")
        expect(result.ok).toBe(false)
        if (!result.ok) {
          expect(result.status).toBe(403)
        }
        return
      }

      expect(result.ok).toBe(true)
      if (!result.ok) return

      if (scenario.requestedTeamId && requestedAccessible && requested) {
        cx.collect("explicit_team")
        expect(result.billingTeamId).toBe(requested.id)
        expect(result.billingAccountId).toBe(resolveBillingAccountId(accountId, requested.id))
        expect(result.fallbackFromPersonal).toBe(false)
        return
      }

      if (scenario.personalBalance > 0) {
        cx.collect("personal_funded")
        expect(result.billingTeamId).toBeUndefined()
        expect(result.billingAccountId).toBe(accountId)
        expect(result.fallbackFromPersonal).toBe(false)
        return
      }

      const fundedActiveMemberTeams = teams.filter(
        (t) => t.isMember && !t.archived && t.balanceUsdMicros > 0
      )

      if (fundedActiveMemberTeams.length > 0) {
        cx.collect("org_fallback")
        expect(result.fallbackFromPersonal).toBe(true)
        expect(result.billingTeamId).toBeDefined()
        const picked = byId.get(result.billingTeamId!)
        expect(picked).toBeDefined()
        expect(picked!.isMember).toBe(true)
        expect(picked!.archived).toBe(false)
        expect(picked!.balanceUsdMicros).toBeGreaterThan(0)
        // If user has a matching orgId (team.id === organizationId) with positive balance, it must be preferred
        const matchingOrg = scenario.userOrgId
          ? fundedActiveMemberTeams.find((t) => t.id === scenario.userOrgId)
          : undefined
        if (matchingOrg) {
          expect(picked!.id).toBe(scenario.userOrgId)
        } else {
          const maxBal = Math.max(...fundedActiveMemberTeams.map((t) => t.balanceUsdMicros))
          expect(picked!.balanceUsdMicros).toBe(maxBal)
        }
      } else {
        cx.collect("unfunded_personal")
        expect(result.billingTeamId).toBeUndefined()
        expect(result.billingAccountId).toBe(accountId)
        expect(result.fallbackFromPersonal).toBe(false)
      }
    }).example([
      // Jordan's exact real-world scenario: expired $100 starter credits ($0 personal), Arena Hall org has $999.83
      {
        personalBalance: 0,
        starterExpired: true,
        userOrgId: "team_arena",
        requestedTeamId: "",
        strictTeamMembership: true,
        teams: [
          {
            id: "team_arena",
            archived: false,
            isMember: true,
            balanceUsdMicros: 999_830_000
          }
        ]
      }
    ])
  )
})
