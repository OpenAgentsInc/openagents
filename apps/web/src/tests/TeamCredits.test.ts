import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  isTeamCreditAccountId,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  teamCreditAccountId,
  USD_MICROS_PER_DOLLAR
} from "@openagentsinc/shared/credits.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TEST_SECRET = "test-team-credits-secret-0123456789"
const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

const asUser = (accountId: string) => ({
  subject: accountId,
  issuer: "https://openagents.com",
  tokenIdentifier: `https://openagents.com|${accountId}`,
  email: `${accountId}@example.com`
})

describe("Team Credits — schema, isolation, ACID turn billing, and HTTP routes", () => {
  it("billing principal helpers keep personal and team IDs strictly disjoint", () => {
    const teamId = "f859ce5b-0bdb-4656-adb7-b032b08be605"
    const principal = teamCreditAccountId(teamId)
    expect(principal).toBe(`team:${teamId}`)
    expect(isTeamCreditAccountId(principal)).toBe(true)
    expect(parseTeamCreditAccountId(principal)).toBe(teamId)
    expect(isTeamCreditAccountId("wos_user_chris")).toBe(false)
    expect(parseTeamCreditAccountId("wos_user_chris")).toBeNull()
    expect(resolveBillingAccountId("wos_user_chris", teamId)).toBe(principal)
    expect(resolveBillingAccountId("wos_user_chris", null)).toBe("wos_user_chris")
    expect(resolveBillingAccountId("wos_user_chris", "")).toBe("wos_user_chris")
  })

  it.effect("Convex: team credit grant, member/non-member isolation, and ACID team vs personal turn deduction", () =>
    Effect.gen(function*() {
      const confect = yield* TestConfect
      const chrisId = "wos_chris"
      const jordanId = "wos_jordan"
      const outsiderId = "wos_outsider"
      const nowMs = Date.now()
      const threeMonthsMs = 90 * 24 * 60 * 60 * 1000

      const asChris = confect.withIdentity(asUser(chrisId))
      const asJordan = confect.withIdentity(asUser(jordanId))
      const asOutsider = confect.withIdentity(asUser(outsiderId))

      // Chris creates Arena Hall team and adds Jordan as member.
      const createdTeam = yield* asChris.mutation(refs.public.teams.create, {
        name: "Arena Hall",
        description: "Arena Hall team"
      })
      const teamId = createdTeam.id

      const inviteRes = yield* asChris.mutation(refs.public.teams.inviteMember, {
        teamId,
        email: `${jordanId}@example.com`,
        role: "member"
      })
      if (inviteRes.invitation) {
        yield* asJordan.mutation(refs.public.teams.acceptInvitation, {
          inviteId: inviteRes.invitation.id
        })
      }

      // Chris has $475 personal credits; Jordan has $0 personal credits.
      const chrisGrant = yield* confect.mutation(refs.internal.accounts.grantCreditsInternal, {
        accountId: chrisId,
        grantId: "grant_chris_personal_475",
        amountMicros: 475 * USD_MICROS_PER_DOLLAR,
        expiresAtMs: nowMs + threeMonthsMs,
        grantType: "manual_grant",
        reason: "Personal balance",
        nowMs
      })
      expect(chrisGrant.ok).toBe(true)
      expect(chrisGrant.status.balanceUsdMicros).toBe(475 * USD_MICROS_PER_DOLLAR)

      // Granting to a nonexistent team fails closed.
      const missingTeamGrant = yield* confect.mutation(
        refs.internal.accounts.grantTeamCreditsInternal,
        {
          teamId: "nonexistent-team-id",
          grantId: "grant_missing_team",
          amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
          expiresAtMs: nowMs + threeMonthsMs,
          nowMs
        }
      )
      expect(missingTeamGrant.ok).toBe(false)
      expect(missingTeamGrant.code).toBe("team_not_found")

      // Grant $1,000 for 3 months to Arena Hall (and verify idempotency).
      const teamGrant1 = yield* confect.mutation(
        refs.internal.accounts.grantTeamCreditsInternal,
        {
          teamId,
          grantId: "grant_arena_hall_1000_3m",
          amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
          expiresAtMs: nowMs + threeMonthsMs,
          grantType: "team_grant",
          reason: "Arena Hall $1000 3-month credit",
          actorAccountId: chrisId,
          nowMs
        }
      )
      expect(teamGrant1.ok).toBe(true)
      expect(teamGrant1.alreadyGranted).toBe(false)
      expect(teamGrant1.teamName).toBe("Arena Hall")
      expect(teamGrant1.status.balanceUsdMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)

      const teamGrantReplay = yield* confect.mutation(
        refs.internal.accounts.grantTeamCreditsInternal,
        {
          teamId,
          grantId: "grant_arena_hall_1000_3m",
          amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
          expiresAtMs: nowMs + threeMonthsMs,
          nowMs
        }
      )
      expect(teamGrantReplay.ok).toBe(true)
      expect(teamGrantReplay.alreadyGranted).toBe(true)
      expect(teamGrantReplay.status.balanceUsdMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)

      // Chris sees $475 personal and $1,000 Arena Hall; Jordan sees $0 personal and $1,000 Arena Hall;
      // Outsider sees null / $0 for Arena Hall.
      const chrisPersonalBal = yield* asChris.query(refs.public.accounts.getBalance, {})
      const chrisTeamBal = yield* asChris.query(refs.public.accounts.getBalance, { teamId })
      const jordanTeamBal = yield* asJordan.query(refs.public.accounts.getBalance, { teamId })
      const outsiderTeamBal = yield* asOutsider.query(refs.public.accounts.getBalance, { teamId })
      const outsiderTeamStatus = yield* asOutsider.query(refs.public.accounts.getCreditStatus, {
        teamId
      })

      expect(chrisPersonalBal?.promoMicros).toBe(475 * USD_MICROS_PER_DOLLAR)
      expect(chrisTeamBal?.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)
      expect(jordanTeamBal?.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR)
      expect(outsiderTeamBal).toBeNull()
      expect(outsiderTeamStatus.balanceUsdMicros).toBe(0)

      // Create a team conversation and complete a cloud turn by Chris -> must deduct ONLY from Arena Hall!
      yield* asChris.mutation(refs.public.conversations.ensure, {
        externalId: "conv_arena_hall_1",
        title: "Arena Hall Planning",
        workspace: "/workspace",
        sourceDevice: "web",
        teamId
      })
      yield* asChris.mutation(refs.public.events.appendEvent, {
        conversationId: "conv_arena_hall_1",
        turnId: "turn_team_1",
        kind: "usage",
        text: "",
        compute: "cloud",
        model: "google/gemini-4-neon",
        usage: { input: 200_000, output: 50_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
      })
      yield* asChris.mutation(refs.public.events.appendEvent, {
        conversationId: "conv_arena_hall_1",
        turnId: "turn_team_1",
        kind: "completed",
        text: "Done.",
        compute: "cloud",
        model: "google/gemini-4-neon",
        stopReason: "finished"
      })
      // Expected cost: 200k * $2.50/1M ($0.50) + 50k * $10/1M ($0.50) = $1.00 = 1_000_000 micros.
      const expectedTurnCost = 1_000_000

      const chrisPersonalAfter = yield* asChris.query(refs.public.accounts.getBalance, {})
      const teamAfter = yield* asJordan.query(refs.public.accounts.getBalance, { teamId })
      expect(chrisPersonalAfter?.promoMicros).toBe(475 * USD_MICROS_PER_DOLLAR)
      expect(teamAfter?.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR - expectedTurnCost)

      // Team ledger records actorAccountId and teamId.
      const teamLedger = yield* confect.query(refs.internal.accounts.listCreditLedgerInternal, {
        accountId: teamCreditAccountId(teamId)
      })
      const debitEntry = teamLedger.entries.find((e) => e.kind === "debit")
      expect(debitEntry).toBeDefined()
      expect(debitEntry?.amountMicros).toBe(expectedTurnCost)
      expect(debitEntry?.teamId).toBe(teamId)
      expect(debitEntry?.actorAccountId).toBe(chrisId)

      // Personal chat by Chris deducts strictly from Chris's personal balance, NOT Arena Hall.
      yield* asChris.mutation(refs.public.conversations.ensure, {
        externalId: "conv_chris_personal_1",
        title: "Personal Chat",
        workspace: "/workspace",
        sourceDevice: "web"
      })
      yield* asChris.mutation(refs.public.events.appendEvent, {
        conversationId: "conv_chris_personal_1",
        turnId: "turn_personal_1",
        kind: "usage",
        text: "",
        compute: "cloud",
        model: "google/gemini-4-neon",
        usage: { input: 200_000, output: 50_000, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
      })
      yield* asChris.mutation(refs.public.events.appendEvent, {
        conversationId: "conv_chris_personal_1",
        turnId: "turn_personal_1",
        kind: "completed",
        text: "Personal done.",
        compute: "cloud",
        model: "google/gemini-4-neon",
        stopReason: "finished"
      })

      const chrisPersonalFinal = yield* asChris.query(refs.public.accounts.getBalance, {})
      const teamFinal = yield* asChris.query(refs.public.accounts.getBalance, { teamId })
      expect(chrisPersonalFinal?.promoMicros).toBe(475 * USD_MICROS_PER_DOLLAR - expectedTurnCost)
      expect(teamFinal?.promoMicros).toBe(1000 * USD_MICROS_PER_DOLLAR - expectedTurnCost)
    }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it("HTTP routes: team credits status, usage summary, ledger, and 402 admission enforcement", async () => {
    const chrisId = "wos_chris_http"
    const jordanId = "wos_jordan_http"
    const outsiderId = "wos_outsider_http"
    const nowMs = Date.now()
    const expiryMs = nowMs + 90 * 24 * 60 * 60 * 1000

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: TEST_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
    )
    const teamStore = TeamProjectStore.makeMemory()
    const teamStoreLayer = Layer.succeed(TeamProjectStore, teamStore)
    const creditLedger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      initialGrants: [
        {
          grantId: "personal_chris_475",
          grantType: "manual_grant",
          accountId: chrisId,
          githubUserId: "",
          githubLogin: "",
          initialMicros: 475 * USD_MICROS_PER_DOLLAR,
          remainingMicros: 475 * USD_MICROS_PER_DOLLAR,
          grantedAtMs: nowMs,
          expiresAtMs: expiryMs,
          updatedMs: nowMs
        }
      ]
    })
    const creditLedgerLayer = Layer.succeed(CreditLedgerService, creditLedger)

    const fundedTeam = await Effect.runPromise(
      teamStore.createTeam(chrisId, { name: "Arena Hall" })
    )
    const emptyTeam = await Effect.runPromise(
      teamStore.createTeam(chrisId, { name: "Unfunded Team" })
    )
    // Add Jordan to Arena Hall via invite/accept flow or direct invite
    const inv = await Effect.runPromise(
      teamStore.inviteMember(chrisId, fundedTeam.id, {
        email: "jordan@arenahall.example",
        role: "member"
      })
    )
    if (inv.invitation) {
      await Effect.runPromise(
        teamStore.acceptInvitation(jordanId, inv.invitation.id, {
          email: "jordan@arenahall.example",
          displayName: "Jordan"
        })
      )
    }

    // Grant $1,000 to Arena Hall only (Unfunded Team stays at $0).
    await Effect.runPromise(
      creditLedger.grantTeamCredits!({
        teamId: fundedTeam.id,
        grantId: "arena_hall_1000",
        amountMicros: 1000 * USD_MICROS_PER_DOLLAR,
        expiresAtMs: expiryMs,
        actorAccountId: chrisId,
        nowMs
      })
    )

    const baseLayer = Layer.mergeAll(
      authLayer,
      SessionEventStore.layerMemory,
      Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "https://sandbox.test",
          token: "tok",
          fetchImpl: async () => new Response("offline", { status: 503 })
        })
      ),
      WorkspaceService.layerFromEnv,
      GitHubConnectionStore.layerMemory,
      WorkOSService.layerDisabled,
      teamStoreLayer,
      creditLedgerLayer
    )
    const fullLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const routes = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(fullLayer)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true })

    const tokenFor = (accountId: string) =>
      signNativeAccessToken(
        {
          accountId,
          kind: "person",
          label: accountId,
          sessionId: `sess_${accountId}`,
          email: `${accountId}@example.com`
        },
        TEST_SECRET
      )

    try {
      // 1. Personal vs Team credits status for Chris
      const chrisPersonalRes = await handler(
        new Request("http://localhost/api/credits/status", {
          headers: { authorization: `Bearer ${tokenFor(chrisId)}` }
        })
      )
      expect(chrisPersonalRes.status).toBe(200)
      const chrisPersonalJson = (await chrisPersonalRes.json()) as Record<string, unknown>
      expect(chrisPersonalJson["balanceUsdMicros"]).toBe(475 * USD_MICROS_PER_DOLLAR)
      expect(chrisPersonalJson["scope"]).toBe("personal")

      const chrisTeamRes = await handler(
        new Request(`http://localhost/api/credits/status?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(chrisId)}` }
        })
      )
      expect(chrisTeamRes.status).toBe(200)
      const chrisTeamJson = (await chrisTeamRes.json()) as Record<string, unknown>
      expect(chrisTeamJson["balanceUsdMicros"]).toBe(1000 * USD_MICROS_PER_DOLLAR)
      expect(chrisTeamJson["scope"]).toBe("team")
      expect(chrisTeamJson["teamId"]).toBe(fundedTeam.id)
      expect(chrisTeamJson["teamName"]).toBe("Arena Hall")

      // 2. Jordan ($0 personal) sees $1,000 in Arena Hall via /api/v1/usage/summary?teamId=...
      const jordanPersonalUsage = await handler(
        new Request("http://localhost/api/v1/usage/summary", {
          headers: { authorization: `Bearer ${tokenFor(jordanId)}` }
        })
      )
      expect(jordanPersonalUsage.status).toBe(200)
      expect(((await jordanPersonalUsage.json()) as Record<string, unknown>)["usdCreditsMicros"]).toBe(0)

      const jordanTeamUsage = await handler(
        new Request(`http://localhost/api/v1/usage/summary?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(jordanId)}` }
        })
      )
      expect(jordanTeamUsage.status).toBe(200)
      expect(((await jordanTeamUsage.json()) as Record<string, unknown>)["usdCreditsMicros"]).toBe(
        1000 * USD_MICROS_PER_DOLLAR
      )

      // 3. Outsider cannot read Arena Hall credits or usage (403)
      const outsiderStatus = await handler(
        new Request(`http://localhost/api/credits/status?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(outsiderId)}` }
        })
      )
      expect(outsiderStatus.status).toBe(403)

      const outsiderUsage = await handler(
        new Request(`http://localhost/api/v1/usage/summary?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(outsiderId)}` }
        })
      )
      expect(outsiderUsage.status).toBe(403)

      const outsiderLedger = await handler(
        new Request(`http://localhost/api/v1/credits/ledger?teamId=${encodeURIComponent(fundedTeam.id)}`, {
          headers: { authorization: `Bearer ${tokenFor(outsiderId)}` }
        })
      )
      expect(outsiderLedger.status).toBe(403)

      // 4. Admission: Chris ($475 personal) is BLOCKED (402) in Unfunded Team ($0 team credits)
      const unfundedTurn = await handler(
        new Request("http://localhost/api/sessions/sess_unfunded_team/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(chrisId)}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            task: "Hello from unfunded team",
            teamId: emptyTeam.id
          })
        })
      )
      expect(unfundedTurn.status).toBe(402)
      const unfundedJson = (await unfundedTurn.json()) as Record<string, unknown>
      expect(unfundedJson["scope"]).toBe("team")
      expect(unfundedJson["teamId"]).toBe(emptyTeam.id)

      // 5. Admission: Jordan ($0 personal) is BLOCKED (402) in personal chat,
      //    but PASSES credit admission in Arena Hall (not 402; fails later only because WorkerBackend is disabled -> 503)
      const jordanPersonalTurn = await handler(
        new Request("http://localhost/api/sessions/sess_jordan_personal/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(jordanId)}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ task: "Hello personal" })
        })
      )
      expect(jordanPersonalTurn.status).toBe(402)

      const jordanTeamTurn = await handler(
        new Request("http://localhost/api/sessions/sess_jordan_team/turn", {
          method: "POST",
          headers: {
            authorization: `Bearer ${tokenFor(jordanId)}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            task: "Hello Arena Hall",
            teamId: fundedTeam.id
          })
        })
      )
      expect(jordanTeamTurn.status).not.toBe(402)
    } finally {
      await dispose()
    }
  })
})
