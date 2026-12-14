import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  AGENT_GITHUB_CREDIT_DOLLARS,
  AGENT_GITHUB_CREDIT_MICROS,
  AGENT_GITHUB_GRANT_TYPE,
  agentGitHubGrantId
} from "@openagentsinc/shared/credits.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { AgentSelfRegistrationService } from "../server/AgentSelfRegistrationService.ts"
import { Auth } from "../server/Auth.ts"
import { makeChatAuthGuard } from "../server/chatAuthGuard.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { LocalDevKmsAdapter } from "../server/crypto/CloudKmsProvider.ts"
import {
  EncryptionKeyService,
  makeEncryptionKeyService
} from "../server/crypto/EncryptionKeyService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GatewayV1Service } from "../server/GatewayV1Service.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { MeshService } from "../server/MeshService.ts"
import { AgentSelfRegistrationRoutes } from "../server/routes/agentSelfRegistrationRoutes.ts"
import { GatewayV1Routes } from "../server/routes/gatewayV1Routes.ts"
import { GithubAuthRoutes } from "../server/routes/githubAuthRoutes.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SwarmXpRewardsService } from "../server/SwarmXpRewardsService.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"

const TEST_SESSION_SECRET = "agent-self-reg-e2e-session-secret-0123456789abcdef!"
const TEST_KEK =
  "projects/example-project/locations/us-central1/keyRings/oa-ring/cryptoKeys/oa-kek"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

interface MockGitHubUser {
  readonly id: number
  readonly login: string
  readonly name: string
  readonly email: string
}

const makeE2eRouter = async (opts?: {
  readonly githubUser?: MockGitHubUser
}) => {
  let activeGitHubUser: MockGitHubUser = opts?.githubUser ?? {
    id: 987654321,
    login: "octo-owner",
    name: "Octo Owner",
    email: "octo@example.com"
  }

  const githubFetchMock: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes("github.com/login/oauth/access_token")) {
      return new Response(
        JSON.stringify({
          access_token: "gho_test_verified_token_12345",
          scope: "read:user,user:email",
          token_type: "bearer"
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    if (url.includes("api.github.com/user")) {
      return new Response(
        JSON.stringify({
          id: activeGitHubUser.id,
          login: activeGitHubUser.login,
          name: activeGitHubUser.name,
          email: activeGitHubUser.email,
          created_at: "2022-01-01T00:00:00Z"
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    return new Response("not found", { status: 404 })
  }

  const inferenceUpstreamFetchMock: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          id: "chatcmpl-agent-e2e-1",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "qwen4-35b-a3b",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "OpenAgents headless agent inference is live and funded!"
              },
              finish_reason: "stop"
            }
          ],
          usage: {
            prompt_tokens: 1_200,
            completion_tokens: 400,
            total_tokens: 1_600
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })
  }

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  const swarmXp = SwarmXpRewardsService.make(creditLedger)
  const desktopHostHub = DesktopHostHub.makeMemory()
  const meshService = await Effect.runPromise(
    MeshService.makeEffect({
      creditLedger,
      swarmXp,
      desktopHostHub
    })
  )
  const gatewayV1 = await Effect.runPromise(
    Effect.gen(function*() {
      return yield* GatewayV1Service
    }).pipe(
      Effect.provide(
        GatewayV1Service.layer.pipe(Layer.provide(Layer.succeed(CreditLedgerService, creditLedger)))
      )
    )
  )
  const auth = Auth.make({
    mode: "required",
    sessionSecret: TEST_SESSION_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_unused",
    meshApiKeyVerifier: meshService.asApiKeyVerifier()
  })
  const ghStore = GitHubConnectionStore.makeMemory({
    clientId: "gh_client_agent_e2e",
    clientSecret: "gh_secret_agent_e2e",
    encryptionKey: TEST_SESSION_SECRET,
    fetchImpl: githubFetchMock
  })
  const localKms = new LocalDevKmsAdapter({ seed: "agent-self-reg-kms" })
  const encryptionService = makeEncryptionKeyService({
    kmsProvider: localKms,
    defaultKeyResource: TEST_KEK
  })
  const agentSelfReg = AgentSelfRegistrationService.make({
    ghStore,
    creditLedger,
    meshService,
    encryptionService
  })
  const sessionStore = await Effect.runPromise(SessionEventStore.makeMemoryEffect())
  const syncTokens = SyncTokenService.makeEphemeral()
  const workerLayer = WorkerBackend.layerUnattached()

  const baseServicesLayer = Layer.mergeAll(
    Layer.succeed(Auth, auth),
    Layer.succeed(CreditLedgerService, creditLedger),
    Layer.succeed(SwarmXpRewardsService, swarmXp),
    Layer.succeed(MeshService, meshService),
    Layer.succeed(GatewayV1Service, gatewayV1),
    Layer.succeed(GitHubConnectionStore, ghStore),
    Layer.succeed(EncryptionKeyService, encryptionService),
    Layer.succeed(AgentSelfRegistrationService, agentSelfReg),
    Layer.succeed(SessionEventStore, sessionStore),
    Layer.succeed(SyncTokenService, syncTokens),
    workerLayer,
    WorkOSService.layerDisabled
  )
  const servicesLayer = SessionHub.layer.pipe(Layer.provideMerge(baseServicesLayer))

  const InferenceRoutesTest = makeInferenceRoutes({
    env: {
      OA_TPU_US_URL: "http://127.0.0.1:49999/v1/chat/completions",
      OA_TPU_TOKEN: "test-tpu-token",
      OA_PSIONIC_SALT_SECRET: TEST_SESSION_SECRET
    },
    fetchImpl: inferenceUpstreamFetchMock,
    enableFleetHealthPolling: false
  })

  const appLayer = Layer.mergeAll(
    makeChatAuthGuard({ prereleaseDefault: true }),
    AgentReadyRoutes,
    AgentSelfRegistrationRoutes,
    GithubAuthRoutes,
    GatewayV1Routes,
    InferenceRoutesTest
  ).pipe(Layer.provide(Layer.mergeAll(servicesLayer, HttpServer.layerServices)))

  const { handler, dispose } = HttpRouter.toWebHandler(appLayer)
  return {
    handler,
    dispose,
    creditLedger,
    setGitHubUser: (next: MockGitHubUser) => {
      activeGitHubUser = next
    }
  }
}

describe("Headless AI Agent Self-Registration -> GitHub Owner Link ($5 Credit) -> Live Inference", () => {
  it("completes the full zero-UI registration, GitHub OAuth link, $5 credit grant, anti-sybil check, and prerelease-safe inference end-to-end", async () => {
    const { handler, dispose, creditLedger } = await makeE2eRouter()
    try {
      // 0. Even under prereleaseDefault: true, agent discovery docs and public model catalog are readable headlessly
      const agentsMdRes = await handler(new Request("https://openagents.com/AGENTS.md"))
      expect(agentsMdRes.status).toBe(200)
      const agentsMd = await agentsMdRes.text()
      expect(agentsMd).toContain("/api/auth/agent/register")
      expect(agentsMd).toContain("/skill.md")

      const skillMdRes = await handler(new Request("https://openagents.com/skill.md"))
      expect(skillMdRes.status).toBe(200)
      const skillMd = await skillMdRes.text()
      expect(skillMd).toContain("https://openagents.com/api/auth/agent/register")
      expect(skillMd).toContain("$5.00")

      const modelsRes = await handler(new Request("https://openagents.com/api/v1/models"))
      expect(modelsRes.status).toBe(200)

      // 1. Agent self-registers without any UI or session cookie
      const regRes = await handler(
        new Request("https://openagents.com/api/auth/agent/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "AutoCoder-7",
            description: "Autonomous code review agent"
          })
        })
      )
      expect(regRes.status).toBe(201)
      const regBody = (await regRes.json()) as {
        status: string
        registration_id: string
        account_id: string
        agent_name: string
        registration_token: string
        claim_code: string
        claim_url: string
        github_verification_url: string
        poll_url: string
        credit_grant_usd: number
        credit_grant_usd_micros: number
      }
      expect(regBody.status).toBe("pending_github")
      expect(regBody.account_id).toMatch(/^agent_[0-9a-f]+$/)
      expect(regBody.registration_token).toMatch(/^oa_reg_/)
      expect(regBody.claim_code).toMatch(/^OA-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
      expect(regBody.claim_url).toBe(regBody.github_verification_url)
      expect(regBody.credit_grant_usd).toBe(AGENT_GITHUB_CREDIT_DOLLARS)
      expect(regBody.credit_grant_usd_micros).toBe(AGENT_GITHUB_CREDIT_MICROS)

      // 2. Polling before owner links returns 202 pending_github
      const pendingPollRes = await handler(
        new Request("https://openagents.com/api/auth/agent/register/poll", {
          method: "POST",
          headers: { authorization: `Bearer ${regBody.registration_token}` }
        })
      )
      expect(pendingPollRes.status).toBe(202)
      const pendingPollBody = (await pendingPollRes.json()) as { status: string }
      expect(pendingPollBody.status).toBe("pending_github")

      // Non-destructive GET /api/auth/agent/status works with registration token
      const pendingStatusRes = await handler(
        new Request("https://openagents.com/api/auth/agent/status", {
          headers: { authorization: `Bearer ${regBody.registration_token}` }
        })
      )
      expect(pendingStatusRes.status).toBe(200)
      const pendingStatus = (await pendingStatusRes.json()) as {
        status: string
        balance_usd: number
      }
      expect(pendingStatus.status).toBe("pending_github")
      expect(pendingStatus.balance_usd).toBe(0)

      // 3. Human owner opens claim_url directly (no OpenAgents login required!) -> 302 to GitHub OAuth
      const startRes = await handler(new Request(regBody.claim_url))
      expect(startRes.status).toBe(302)
      const ghAuthorizeLoc = startRes.headers.get("location") ?? ""
      const ghAuthorizeUrl = new URL(ghAuthorizeLoc)
      expect(ghAuthorizeUrl.origin).toBe("https://github.com")
      expect(ghAuthorizeUrl.pathname).toBe("/login/oauth/authorize")
      expect(ghAuthorizeUrl.searchParams.get("client_id")).toBe("gh_client_agent_e2e")
      expect(ghAuthorizeUrl.searchParams.get("scope")).toBe("read:user user:email")
      const signedState = ghAuthorizeUrl.searchParams.get("state") ?? ""
      expect(signedState.length).toBeGreaterThan(20)

      // 4. GitHub redirects back to /auth/github/callback (testing stateless HMAC state without cookie too!)
      const cbRes = await handler(
        new Request(
          `https://openagents.com/auth/github/callback?code=gh_oauth_code_1&state=${encodeURIComponent(signedState)}`
        )
      )
      expect(cbRes.status).toBe(200)
      expect(cbRes.headers.get("content-type") ?? "").toContain("text/html")
      const cbHtml = await cbRes.text()
      expect(cbHtml).toContain("GitHub linked")
      expect(cbHtml).toContain("@octo-owner")
      expect(cbHtml).toContain("$5.00 USD credit assigned")

      // 5. Agent polls once and receives live oa_live_... API key + $5.00 credit balance
      const completedPollRes = await handler(
        new Request("https://openagents.com/api/auth/agent/register/poll", {
          method: "POST",
          headers: { authorization: `Bearer ${regBody.registration_token}` }
        })
      )
      expect(completedPollRes.status).toBe(200)
      const completed = (await completedPollRes.json()) as {
        status: string
        account_id: string
        github_login: string
        api_key: string
        api_key_id: string
        api_key_prefix: string
        credit_granted_usd: number
        credit_granted_usd_micros: number
        credit_grant_status: string
        balance_usd: number
        balance_usd_micros: number
        base_url: string
      }
      expect(completed.status).toBe("completed")
      expect(completed.account_id).toBe(regBody.account_id)
      expect(completed.github_login).toBe("octo-owner")
      expect(completed.api_key).toMatch(/^oa_live_[0-9a-f]{48}$/)
      expect(completed.credit_granted_usd).toBe(5)
      expect(completed.credit_granted_usd_micros).toBe(5_000_000)
      expect(completed.credit_grant_status).toBe("granted")
      expect(completed.balance_usd).toBe(5)
      expect(completed.balance_usd_micros).toBe(5_000_000)
      expect(completed.base_url).toBe("https://openagents.com/api/v1")

      // 6. Second poll NEVER re-exposes the secret (returns status: "claimed")
      const replayPollRes = await handler(
        new Request("https://openagents.com/api/auth/agent/register/poll", {
          method: "POST",
          headers: { authorization: `Bearer ${regBody.registration_token}` }
        })
      )
      expect(replayPollRes.status).toBe(200)
      const replayBody = (await replayPollRes.json()) as Record<string, unknown>
      expect(replayBody["status"]).toBe("claimed")
      expect(replayBody["api_key"]).toBeUndefined()

      // 7. Agent checks status & /api/v1/account/balance using its oa_live_... key under prerelease mode
      const activeStatusRes = await handler(
        new Request("https://openagents.com/api/auth/agent/status", {
          headers: { authorization: `Bearer ${completed.api_key}` }
        })
      )
      expect(activeStatusRes.status).toBe(200)
      const activeStatus = (await activeStatusRes.json()) as {
        status: string
        github_login: string
        balance_usd: number
      }
      expect(activeStatus.status).toBe("active")
      expect(activeStatus.github_login).toBe("octo-owner")
      expect(activeStatus.balance_usd).toBe(5)

      const balanceRes = await handler(
        new Request("https://openagents.com/api/v1/account/balance", {
          headers: { authorization: `Bearer ${completed.api_key}` }
        })
      )
      expect(balanceRes.status).toBe(200)
      const balanceBody = (await balanceRes.json()) as {
        balance_usd_micros: number
        balance_usd: number
      }
      expect(balanceBody.balance_usd_micros).toBe(5_000_000)
      expect(balanceBody.balance_usd).toBe(5)

      // 8. Agent runs live inference on POST /api/v1/chat/completions with Authorization: Bearer oa_live_...
      const inferRes = await handler(
        new Request("https://openagents.com/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${completed.api_key}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "psionic-qwen4",
            messages: [{ role: "user", content: "Confirm live inference works." }]
          })
        })
      )
      expect(inferRes.status).toBe(200)
      const inferBody = (await inferRes.json()) as {
        choices: Array<{ message: { content: string } }>
      }
      expect(inferBody.choices[0]?.message.content).toContain("OpenAgents headless agent inference")

      // Verify prepaid credit balance was actually deducted after inference
      const summaryAfter = await Effect.runPromise(
        creditLedger.getAccountSummary(regBody.account_id)
      )
      expect(summaryAfter.balanceUsdMicros).toBeLessThan(5_000_000)
      expect(summaryAfter.balanceUsdMicros).toBeGreaterThan(4_900_000)

      // 9. Anti-sybil: second agent linked by the SAME GitHub user gets an API key but $0 extra credit
      const reg2Res = await handler(
        new Request("https://openagents.com/api/auth/agent/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "AutoCoder-Duplicate" })
        })
      )
      expect(reg2Res.status).toBe(201)
      const reg2 = (await reg2Res.json()) as {
        registration_token: string
        claim_url: string
      }
      const start2Res = await handler(new Request(reg2.claim_url))
      expect(start2Res.status).toBe(302)
      const state2 = new URL(start2Res.headers.get("location") ?? "").searchParams.get("state") ?? ""
      const cb2Res = await handler(
        new Request(
          `https://openagents.com/auth/github/callback?code=gh_oauth_code_2&state=${encodeURIComponent(state2)}`
        )
      )
      expect(cb2Res.status).toBe(200)
      expect(await cb2Res.text()).toContain("already claimed")

      const poll2Res = await handler(
        new Request("https://openagents.com/api/auth/agent/register/poll", {
          method: "POST",
          headers: { authorization: `Bearer ${reg2.registration_token}` }
        })
      )
      expect(poll2Res.status).toBe(200)
      const poll2 = (await poll2Res.json()) as {
        status: string
        api_key: string
        credit_granted_usd: number
        credit_grant_status: string
        balance_usd: number
      }
      expect(poll2.status).toBe("completed")
      expect(poll2.api_key).toMatch(/^oa_live_/)
      expect(poll2.credit_granted_usd).toBe(0)
      expect(poll2.credit_grant_status).toBe("already_claimed_for_github_user")
      expect(poll2.balance_usd).toBe(0)

      // Unfunded duplicate agent receives 402 credits_exhausted_or_expired on paid inference
      const unfundedInferRes = await handler(
        new Request("https://openagents.com/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${poll2.api_key}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "psionic-qwen4",
            messages: [{ role: "user", content: "Should fail with 402." }]
          })
        })
      )
      expect(unfundedInferRes.status).toBe(402)
      const unfundedBody = (await unfundedInferRes.json()) as { code: string }
      expect(unfundedBody.code).toBe("credits_exhausted_or_expired")
    } finally {
      await dispose()
    }
  })

  it("handles owner GitHub cancellation cleanly without redirecting to /login or granting credits", async () => {
    const { handler, dispose } = await makeE2eRouter()
    try {
      const regRes = await handler(
        new Request("https://openagents.com/api/auth/agent/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "CancelledAgent" })
        })
      )
      const reg = (await regRes.json()) as { registration_token: string; claim_url: string }
      const startRes = await handler(new Request(reg.claim_url))
      const state = new URL(startRes.headers.get("location") ?? "").searchParams.get("state") ?? ""
      const cancelRes = await handler(
        new Request(
          `https://openagents.com/auth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`
        )
      )
      expect(cancelRes.status).toBe(200)
      expect(await cancelRes.text()).toContain("GitHub link cancelled")

      const pollRes = await handler(
        new Request("https://openagents.com/api/auth/agent/register/poll", {
          method: "POST",
          headers: { authorization: `Bearer ${reg.registration_token}` }
        })
      )
      expect(pollRes.status).toBe(202)
      expect(((await pollRes.json()) as { status: string }).status).toBe("pending_github")
    } finally {
      await dispose()
    }
  })

  it.effect(
    "persists agent registrations, atomic one-time key wipe, account upsert, and 1x-per-GitHub-ID $5 credit anti-sybil in Confect Convex",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const now = 1_800_000_000_000

        // 1. Create registration in Convex
        const created = yield* testConfect.mutation(
          refs.internal.agentRegistrations.createRegistrationInternal,
          {
            registrationId: "areg_convex_1",
            registrationTokenHash: "hash_convex_1",
            claimCode: "OA-ABCD-2345",
            accountId: "agent_convex_1",
            agentName: "ConvexAgent",
            keyLabel: "ConvexAgent key",
            minTier: "auto",
            createdMs: now,
            expiresAtMs: now + 900_000
          }
        )
        expect(created.status).toBe("pending_github")

        // 2. Grant $5.00 onboarding credit for GitHub user 555001
        const grant1 = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId: "agent_convex_1",
            grantId: agentGitHubGrantId("555001"),
            grantType: AGENT_GITHUB_GRANT_TYPE,
            amountMicros: AGENT_GITHUB_CREDIT_MICROS,
            expiresAtMs: now + 30 * 86_400_000,
            reason: "Agent GitHub onboarding credit ($5.00)",
            githubUserId: "555001",
            githubLogin: "convex-owner",
            nowMs: now
          }
        )
        expect(grant1.ok).toBe(true)
        expect(grant1.status.balanceUsdMicros).toBe(5_000_000)

        // Second account with SAME githubUserId (even with different grantId!) is blocked by by_githubUserId anti-sybil
        const grant2 = yield* testConfect.mutation(
          refs.internal.accounts.grantCreditsInternal,
          {
            accountId: "agent_convex_2",
            grantId: "agent_github_5_gh_555001_alt",
            grantType: AGENT_GITHUB_GRANT_TYPE,
            amountMicros: AGENT_GITHUB_CREDIT_MICROS,
            expiresAtMs: now + 30 * 86_400_000,
            reason: "Duplicate attempt",
            githubUserId: "555001",
            githubLogin: "convex-owner",
            nowMs: now + 1_000
          }
        )
        expect(grant2.ok).toBe(false)
        expect(grant2.code).toBe("github_already_claimed")

        // 3. Complete registration atomically (upserts accounts row + stores encrypted key)
        const completed = yield* testConfect.mutation(
          refs.internal.agentRegistrations.completeRegistrationInternal,
          {
            registrationId: "areg_convex_1",
            githubUserId: "555001",
            githubLogin: "convex-owner",
            githubName: "Convex Owner",
            githubEmail: "convex-owner@example.com",
            apiKeyId: "mkey_convex_1",
            apiKeyPrefix: "oa_live_12345678",
            encryptedApiKey: "enc_secret_payload_1",
            scopes: ["mesh:inference", "mesh:read", "usage:read", "account:read"],
            creditGrantId: grant1.grantId,
            creditGrantedMicros: 5_000_000,
            creditGrantStatus: "granted",
            creditExpiresAtMs: grant1.expiresAtMs,
            nowMs: now + 2_000
          }
        )
        expect(completed.ok).toBe(true)
        expect(completed.doc?.status).toBe("completed")

        // Non-destructive token lookup sees status === "completed" without consuming key
        const peeked = yield* testConfect.query(
          refs.internal.agentRegistrations.getRegistrationByTokenHashInternal,
          { registrationTokenHash: "hash_convex_1" }
        )
        expect(peeked?.status).toBe("completed")

        // 4. First poll delivers encryptedApiKey and atomically transitions completed -> claimed + wipes secret
        const firstPoll = yield* testConfect.mutation(
          refs.internal.agentRegistrations.pollRegistrationInternal,
          { registrationTokenHash: "hash_convex_1", nowMs: now + 3_000 }
        )
        expect(firstPoll.outcome).toBe("completed")
        expect(firstPoll.encryptedApiKey).toBe("enc_secret_payload_1")
        expect(firstPoll.doc?.status).toBe("claimed")
        expect(firstPoll.doc?.encryptedApiKey).toBeUndefined()

        // 5. Second poll returns claimed and NO encryptedApiKey
        const secondPoll = yield* testConfect.mutation(
          refs.internal.agentRegistrations.pollRegistrationInternal,
          { registrationTokenHash: "hash_convex_1", nowMs: now + 4_000 }
        )
        expect(secondPoll.outcome).toBe("claimed")
        expect(secondPoll.encryptedApiKey).toBeUndefined()
      }).pipe(Effect.provide(makeConfectTestLayer()))
  )
})
