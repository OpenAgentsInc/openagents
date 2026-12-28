import { Db, type DbApi } from "@openagentsinc/effuse/server"
import { assert, describe, expect, expectTypeOf, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import refs from "../../confect/_generated/refs"
import * as providerAccountsConvex from "../../convex/providerAccounts"
import { teamMembersTable, teamsTable } from "../server/db/index.ts"
import {
  createLazyMemoryEffuseDeps,
  makeProviderAccountsRepo,
  ProviderAccountsRepoError,
  providerAccountsListLiveQuery,
  type TeamMemberRole,
  upsertCatalogRow
} from "../server/domains/d7-d8-agents-vaults-ops/index.ts"
import { ProviderAccountError, ProviderAccountService } from "../server/ProviderAccountService.ts"

const aliceIdentity = {
  subject: "acct_alice_pa_01",
  email: "alice@openagents.com"
}

const bobIdentity = {
  subject: "acct_bob_pa_02",
  email: "bob@openagents.com"
}

const charlieIdentity = {
  subject: "acct_charlie_pa_03",
  email: "charlie@openagents.com"
}

const sampleModels = [
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    supportsEffort: true,
    supportsPlan: true,
    supportsVision: true,
    contextWindow: 200_000
  }
]

const seedTeam = (
  db: DbApi,
  input: {
    readonly teamId: string
    readonly name: string
    readonly ownerAccountId: string
    readonly members: ReadonlyArray<{
      readonly accountId: string
      readonly email: string
      readonly role: TeamMemberRole
    }>
  }
) =>
  Effect.gen(function* () {
    const nowMs = 1_000_000
    yield* upsertCatalogRow(
      db,
      teamsTable,
      {
        teamId: input.teamId,
        slug: input.teamId.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
        name: input.name,
        ownerAccountId: input.ownerAccountId,
        plan: "pro",
        seatLimit: 25,
        sharedBalanceCents: 0,
        status: "active",
        createdMs: nowMs,
        updatedMs: nowMs
      },
      nowMs
    )
    for (const m of input.members) {
      yield* upsertCatalogRow(
        db,
        teamMembersTable,
        {
          teamId: input.teamId,
          accountId: m.accountId,
          email: m.email,
          role: m.role,
          joinedMs: nowMs,
          updatedMs: nowMs
        },
        nowMs
      )
    }
  })

const updateTeamRole = (
  db: DbApi,
  teamId: string,
  accountId: string,
  role: TeamMemberRole
) =>
  db.exec(
    `UPDATE ${db.quoteIdent("team_members")} SET ${db.quoteIdent("role")} = ? WHERE ${db.quoteIdent("team_id")} = ? AND ${db.quoteIdent("account_id")} = ?`,
    [role, teamId, accountId],
    { role: "write" }
  )

const removeTeamMember = (db: DbApi, teamId: string, accountId: string) =>
  db.exec(
    `DELETE FROM ${db.quoteIdent("team_members")} WHERE ${db.quoteIdent("team_id")} = ? AND ${db.quoteIdent("account_id")} = ?`,
    [teamId, accountId],
    { role: "write" }
  )

describe("Effuse provider_accounts & provider_account_secrets Vault (#27 / #15134)", () => {
  it("exposes strictly the 4 public functions and marks all secret/vault helpers strictly internal", () => {
    expectTypeOf<keyof typeof refs.public.providerAccounts>().toEqualTypeOf<
      "list" | "get" | "disconnect" | "syncLocalDiscovered"
    >()

    expect(providerAccountsConvex.list.isPublic).toBe(true)
    expect(providerAccountsConvex.get.isPublic).toBe(true)
    expect(providerAccountsConvex.disconnect.isPublic).toBe(true)
    expect(providerAccountsConvex.syncLocalDiscovered.isPublic).toBe(true)

    expect(providerAccountsConvex.listInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.getAccountInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.upsertAccountWithSecretInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.upsertLocalDiscoveredInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.getSecretInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.acquireRefreshLockInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.completeRefreshInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.releaseRefreshLockInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.updateAccountMetadataInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.deleteAccountInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.savePendingOAuthInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.getPendingOAuthInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.consumePendingOAuthInternal.isInternal).toBe(true)
    expect(providerAccountsConvex.cleanupExpiredPendingOAuthInternal.isInternal).toBe(true)
  })

  it.effect("rejects unauthenticated callers on LiveQuery providerAccounts:list", () =>
    Effect.gen(function* () {
      const { db } = createLazyMemoryEffuseDeps()
      const res = yield* Effect.result(
        providerAccountsListLiveQuery
          .run({}, { actor: undefined, socketId: "conn_1" })
          .pipe(Effect.provideService(Db, db))
      )
      assert(Result.isFailure(res))
    })
  )

  it.effect(
    "enforces multi-account isolation, zero secret leakage in public/live queries, and team RBAC",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        yield* repo.upsertAccountWithSecret({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_openai_personal",
          provider: "openai",
          label: "Personal ChatGPT",
          authKind: "oauth_subscription",
          backend: "first_party",
          executionScope: "cloud_and_local",
          identitySummary: "alice@example.com (Pro)",
          availableModels: sampleModels,
          status: "connected",
          secretEnc: "v1:iv_personal:tag_personal:ct_personal_secret_token",
          keyVersion: "v1",
          expiresAtMs: 2_000_000,
          nowMs: 1_000_000
        })

        yield* repo.upsertAccountWithSecret({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_openai_work",
          provider: "openai",
          label: "Work OpenAI Key",
          authKind: "api_key",
          backend: "first_party",
          executionScope: "cloud_and_local",
          identitySummary: "OpenAI API Key (sk-pro…9999)",
          availableModels: sampleModels,
          status: "connected",
          secretEnc: "v1:iv_work:tag_work:ct_work_api_key",
          keyVersion: "v1",
          nowMs: 1_000_100
        })

        const aliceList = yield* providerAccountsListLiveQuery
          .run({}, { actor: { id: aliceIdentity.subject }, socketId: "conn_alice" })
          .pipe(Effect.provideService(Db, db))
        expect(aliceList).toHaveLength(2)
        for (const doc of aliceList) {
          expect("secretEnc" in doc).toBe(false)
          expect("refreshLockUntilMs" in doc).toBe(false)
          expect(JSON.stringify(doc)).not.toContain("ct_personal_secret_token")
          expect(JSON.stringify(doc)).not.toContain("ct_work_api_key")
        }

        const bobList = yield* repo.listAccounts(bobIdentity.subject)
        expect(bobList).toHaveLength(0)

        const bobGet = yield* repo.getAccount(bobIdentity.subject, "pa_openai_personal")
        expect(bobGet).toBeNull()

        const bobDisconnect = yield* Effect.result(
          repo.deleteAccount(bobIdentity.subject, "pa_openai_personal")
        )
        assert(Result.isFailure(bobDisconnect))
        expect(bobDisconnect.failure).toBeInstanceOf(ProviderAccountsRepoError)
        expect(bobDisconnect.failure.status).toBe(403)

        const teamId = "team_platform_eng"
        yield* seedTeam(db, {
          teamId,
          name: "Platform Eng",
          ownerAccountId: aliceIdentity.subject,
          members: [
            { accountId: aliceIdentity.subject, email: aliceIdentity.email, role: "owner" },
            { accountId: bobIdentity.subject, email: bobIdentity.email, role: "member" }
          ]
        })

        yield* repo.upsertAccountWithSecret({
          accountId: aliceIdentity.subject,
          teamId,
          providerAccountId: "pa_team_bedrock",
          provider: "anthropic",
          label: "Team Bedrock",
          authKind: "api_key",
          backend: "bedrock",
          executionScope: "cloud_and_local",
          identitySummary: "Amazon Bedrock · us-east-1",
          availableModels: sampleModels,
          status: "connected",
          secretEnc: "v1:iv_team:tag_team:ct_team_bedrock",
          keyVersion: "v1",
          nowMs: 1_000_200
        })

        const bobTeamList = yield* repo.listAccounts(bobIdentity.subject, teamId)
        expect(bobTeamList.map((a) => a.providerAccountId)).toEqual(["pa_team_bedrock"])
        expect("secretEnc" in bobTeamList[0]!).toBe(false)

        const bobTeamDisconnect = yield* Effect.result(
          repo.deleteAccount(bobIdentity.subject, "pa_team_bedrock")
        )
        assert(Result.isFailure(bobTeamDisconnect))
        expect(bobTeamDisconnect.failure.status).toBe(403)

        const charlieList = yield* repo.listAccounts(charlieIdentity.subject, teamId)
        expect(charlieList).toHaveLength(0)

        const disc = yield* repo.deleteAccount(aliceIdentity.subject, "pa_openai_personal")
        expect(disc.deleted).toBe(true)

        const secretAfterDelete = yield* repo.getSecret(
          aliceIdentity.subject,
          "pa_openai_personal"
        )
        expect(secretAfterDelete).toBeNull()
      })
  )

  it.effect(
    "enforces atomic refreshLockUntilMs mutual exclusion, TTL takeover & lock release",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        yield* repo.upsertAccountWithSecret({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          provider: "openai",
          label: "Lock Test",
          authKind: "oauth_subscription",
          executionScope: "cloud_and_local",
          identitySummary: "alice@example.com",
          availableModels: sampleModels,
          status: "connected",
          secretEnc: "v1:iv1:tag1:ct1",
          keyVersion: "v1",
          expiresAtMs: 5_000,
          nowMs: 1_000
        })

        const first = yield* repo.acquireRefreshLock({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          lockTtlMs: 25_000,
          nowMs: 10_000
        })
        expect(first.status).toBe("acquired")
        if (first.status !== "acquired") return
        expect(first.lockUntilMs).toBe(35_000)

        const second = yield* repo.acquireRefreshLock({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          lockTtlMs: 25_000,
          nowMs: 15_000
        })
        expect(second.status).toBe("locked")
        if (second.status === "locked") {
          expect(second.lockUntilMs).toBe(35_000)
        }

        const takeover = yield* repo.acquireRefreshLock({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          lockTtlMs: 25_000,
          nowMs: 36_000
        })
        expect(takeover.status).toBe("acquired")
        if (takeover.status !== "acquired") return

        const staleRelease = yield* repo.releaseRefreshLock({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          expectedLockUntilMs: first.lockUntilMs,
          status: "needs_reauth",
          statusDetail: "Stale invalid_grant must be ignored",
          nowMs: 36_100
        })
        expect(staleRelease.applied).toBe(false)
        expect(staleRelease.account?.status).toBe("connected")

        const staleComplete = yield* repo.completeRefresh({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          expectedLockUntilMs: first.lockUntilMs,
          secretEnc: "v1:iv_stale:tag_stale:ct_stale",
          keyVersion: "v1",
          expiresAtMs: 400_000,
          status: "connected",
          nowMs: 36_200
        })
        expect(staleComplete.applied).toBe(false)

        const completed = yield* repo.completeRefresh({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_lock_test",
          expectedLockUntilMs: takeover.lockUntilMs,
          secretEnc: "v1:iv2:tag2:ct2_rotated",
          keyVersion: "v1",
          expiresAtMs: 500_000,
          status: "connected",
          clearStatusDetail: true,
          clearResetAt: true,
          nowMs: 36_500
        })
        expect(completed.applied).toBe(true)
        expect(completed.account?.status).toBe("connected")

        const secretNow = yield* repo.getSecret(aliceIdentity.subject, "pa_lock_test")
        expect(secretNow?.secret.secretEnc).toBe("v1:iv2:tag2:ct2_rotated")
        expect(secretNow?.secret.refreshLockUntilMs).toBeUndefined()
      })
  )

  it.effect(
    "enforces single-use pending OAuth consumption, rejects getSecret on oauth_pending:*, and cleans up expired rows",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        yield* repo.savePendingOAuth({
          accountId: aliceIdentity.subject,
          flowId: "flow_abc123",
          secretEnc: "v1:iv:tag:pkce_verifier_enc",
          keyVersion: "v1",
          expiresAtMs: 20_000,
          nowMs: 10_000
        })

        const blocked = yield* repo.getSecret(
          aliceIdentity.subject,
          "oauth_pending:flow_abc123"
        )
        expect(blocked).toBeNull()

        const bobAttempt = yield* repo.consumePendingOAuth({
          accountId: bobIdentity.subject,
          flowId: "flow_abc123",
          nowMs: 12_000
        })
        expect(bobAttempt).toBeNull()

        const firstConsume = yield* repo.consumePendingOAuth({
          accountId: aliceIdentity.subject,
          flowId: "flow_abc123",
          nowMs: 13_000
        })
        expect(firstConsume?.secretEnc).toBe("v1:iv:tag:pkce_verifier_enc")

        const replay = yield* repo.consumePendingOAuth({
          accountId: aliceIdentity.subject,
          flowId: "flow_abc123",
          nowMs: 14_000
        })
        expect(replay).toBeNull()

        yield* repo.upsertAccountWithSecret({
          accountId: aliceIdentity.subject,
          providerAccountId: "pa_real_expiring",
          provider: "openai",
          label: "Real OAuth",
          authKind: "oauth_subscription",
          executionScope: "cloud_and_local",
          identitySummary: "alice@example.com",
          availableModels: sampleModels,
          status: "connected",
          secretEnc: "v1:iv:tag:real_secret",
          keyVersion: "v1",
          expiresAtMs: 15_000,
          nowMs: 10_000
        })
        yield* repo.savePendingOAuth({
          accountId: aliceIdentity.subject,
          flowId: "flow_expired_999",
          secretEnc: "v1:iv:tag:expired_pkce",
          keyVersion: "v1",
          expiresAtMs: 15_000,
          nowMs: 10_000
        })

        const cleaned = yield* repo.cleanupExpiredPendingOAuth({ nowMs: 25_000 })
        expect(cleaned.deleted).toBe(1)

        const realStillThere = yield* repo.getSecret(
          aliceIdentity.subject,
          "pa_real_expiring"
        )
        expect(realStillThere?.secret.secretEnc).toBe("v1:iv:tag:real_secret")
      })
  )

  it.effect(
    "upsertLocalDiscovered enforces local_cli_discovered + local_only server-side, prunes stale entries, and scrubs embedded secrets",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        const firstSync = yield* repo.upsertLocalDiscovered({
          accountId: aliceIdentity.subject,
          desktopHostId: "host_mbp_01",
          hostLabel: "MacBook Pro",
          accounts: [
            {
              providerAccountId: "local_host_mbp_01_claude_default",
              provider: "anthropic",
              label: "Claude CLI",
              identitySummary: "alice@example.com",
              availableModels: sampleModels
            },
            {
              providerAccountId: "local_host_mbp_01_codex_default",
              provider: "openai",
              label: "Codex CLI",
              identitySummary: "alice@example.com (Pro)",
              availableModels: sampleModels
            }
          ],
          nowMs: 1_000
        })
        expect(firstSync).toHaveLength(2)
        for (const doc of firstSync) {
          expect(doc.authKind).toBe("local_cli_discovered")
          expect(doc.executionScope).toBe("local_only")
          expect(doc.desktopHostId).toBe("host_mbp_01")
        }

        const secondSync = yield* repo.upsertLocalDiscovered({
          accountId: aliceIdentity.subject,
          desktopHostId: "host_mbp_01",
          hostLabel: "MacBook Pro",
          accounts: [
            {
              providerAccountId: "local_host_mbp_01_claude_default",
              provider: "anthropic",
              label: "Claude CLI",
              identitySummary: "alice@example.com",
              availableModels: sampleModels
            }
          ],
          nowMs: 2_000
        })
        expect(secondSync.map((d) => d.providerAccountId)).toEqual([
          "local_host_mbp_01_claude_default"
        ])

        const listed = yield* repo.listAccounts(aliceIdentity.subject)
        expect(listed).toHaveLength(1)
        expect(listed[0]!.executionScope).toBe("local_only")

        const spoofed = yield* Effect.result(
          repo.upsertLocalDiscovered({
            accountId: aliceIdentity.subject,
            desktopHostId: "host_mbp_01",
            accounts: [
              {
                providerAccountId: "oauth_pending:spoofed",
                provider: "openai",
                label: "Spoof",
                identitySummary: "spoof",
                availableModels: sampleModels
              }
            ],
            nowMs: 3_000
          })
        )
        assert(Result.isFailure(spoofed))
        expect(spoofed.failure.status).toBe(400)

        const sanitizedSync = yield* repo.upsertLocalDiscovered({
          accountId: aliceIdentity.subject,
          desktopHostId: "host_mbp_01",
          accounts: [
            {
              providerAccountId: "local_host_mbp_01_codex_clean",
              provider: "openai",
              label: "Codex sk-proj-LEAKEDLABEL998877665544",
              identitySummary: "dev@example.com",
              availableModels: [
                {
                  id: "gpt-6-sk-proj-LEAKEDSLUG998877665544",
                  label: "Bad Model",
                  supportsEffort: true,
                  supportsPlan: true,
                  supportsVision: true,
                  contextWindow: 272_000
                },
                {
                  id: "gpt-6.1-sol",
                  label: "GPT Secret sk-ant-api03-LEAKEDDISPLAY998877665544",
                  supportsEffort: true,
                  supportsPlan: true,
                  supportsVision: true,
                  contextWindow: 272_000
                }
              ]
            }
          ],
          nowMs: 4_000
        })
        const syncedSerialized = JSON.stringify(sanitizedSync)
        expect(syncedSerialized).not.toContain("sk-proj-LEAKEDLABEL")
        expect(syncedSerialized).not.toContain("sk-proj-LEAKEDSLUG")
        expect(syncedSerialized).not.toContain("sk-ant-api03-LEAKEDDISPLAY")
        expect(sanitizedSync[0]!.availableModels.map((m) => m.id)).toEqual(["gpt-6.1-sol"])
      })
  )

  it.effect(
    "prevents cron starvation in cleanupExpiredPendingOAuth even with >500 older expired real credentials",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        for (let i = 0; i < 505; i += 1) {
          yield* repo.upsertAccountWithSecret({
            accountId: aliceIdentity.subject,
            providerAccountId: `pa_dormant_${i}`,
            provider: "openai",
            label: `Dormant ${i}`,
            authKind: "oauth_subscription",
            executionScope: "cloud_and_local",
            identitySummary: `dormant${i}@example.com`,
            availableModels: sampleModels,
            status: "connected",
            secretEnc: `v1:iv:tag:real_${i}`,
            keyVersion: "v1",
            expiresAtMs: 10_000 + i,
            nowMs: 5_000
          })
        }

        yield* repo.savePendingOAuth({
          accountId: aliceIdentity.subject,
          flowId: "flow_newer_expired_1",
          secretEnc: "v1:iv:tag:pending_1",
          keyVersion: "v1",
          expiresAtMs: 20_000,
          nowMs: 15_000
        })
        yield* repo.savePendingOAuth({
          accountId: aliceIdentity.subject,
          flowId: "flow_newer_expired_2",
          secretEnc: "v1:iv:tag:pending_2",
          keyVersion: "v1",
          expiresAtMs: 20_500,
          nowMs: 15_500
        })

        const cleanedSmall = yield* repo.cleanupExpiredPendingOAuth({
          nowMs: 25_000,
          batchSize: 1
        })
        expect(cleanedSmall.deleted).toBe(1)
        expect(cleanedSmall.hasMore).toBe(true)

        const cleanedDefault = yield* repo.cleanupExpiredPendingOAuth({ nowMs: 25_000 })
        expect(cleanedDefault.deleted).toBe(1)

        const firstReal = yield* repo.getSecret(aliceIdentity.subject, "pa_dormant_0")
        const lastReal = yield* repo.getSecret(aliceIdentity.subject, "pa_dormant_504")
        expect(firstReal?.secret.secretEnc).toBe("v1:iv:tag:real_0")
        expect(lastReal?.secret.secretEnc).toBe("v1:iv:tag:real_504")
      })
  )

  it.effect(
    "enforces Team RBAC on disconnect revocation (0 upstream calls on 403), team-admin AAD credential rotation, and label rename RBAC via ProviderAccountService.makeEffuseDb",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        let revokeCalls = 0
        const mockFetch: typeof fetch = async (input, init) => {
          const url = String(input)
          if (url === "https://oauth2.mock-google.test/token") {
            const form = new URLSearchParams(String(init?.body ?? ""))
            if (form.get("grant_type") === "refresh_token") {
              return new Response("bad gateway", { status: 502 })
            }
            return new Response(
              JSON.stringify({
                access_token: "team_goog_access_1",
                refresh_token: "team_goog_refresh_secret_1",
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "https://userinfo.mock-google.test") {
            return new Response(JSON.stringify({ email: "team-google@openagents.com" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url === "https://oauth2.mock-google.test/revoke") {
            revokeCalls += 1
            expect(String(init?.body ?? "")).toContain("team_goog_refresh_secret_1")
            return new Response("", { status: 200 })
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeEffuseDb(
          { db },
          {
            fetchImpl: mockFetch,
            oauth: {
              googleClientId: "google-team-client",
              googleTokenUrl: "https://oauth2.mock-google.test/token",
              googleRevokeUrl: "https://oauth2.mock-google.test/revoke",
              googleUserinfoUrl: "https://userinfo.mock-google.test"
            }
          }
        )
        expect(svc.mode).toBe("effuse")

        const teamId = "team_rbac_1"
        yield* seedTeam(db, {
          teamId,
          name: "RBAC Team",
          ownerAccountId: aliceIdentity.subject,
          members: [
            { accountId: aliceIdentity.subject, email: aliceIdentity.email, role: "owner" },
            { accountId: bobIdentity.subject, email: bobIdentity.email, role: "admin" },
            { accountId: charlieIdentity.subject, email: charlieIdentity.email, role: "member" }
          ]
        })

        const gStart = yield* svc.startOAuth(aliceIdentity.subject, {
          provider: "google",
          origin: "https://openagents.com",
          teamId,
          callbackMode: "paste",
          label: "Team Google OAuth"
        })
        const gDone = yield* svc.completeOAuthCallback(aliceIdentity.subject, {
          provider: "google",
          flowId: gStart.flowId,
          callbackUrl: "4/0AeaYSHA_team_oauth_code"
        })
        const teamOAuthId = gDone.account.providerAccountId

        const err502 = yield* Effect.result(
          svc.refreshAccount(aliceIdentity.subject, teamOAuthId, { force: true })
        )
        assert(Result.isFailure(err502))
        // Confirm refresh lock was released after transient 502
        const post502Secret = yield* repo.getSecret(aliceIdentity.subject, teamOAuthId)
        expect(post502Secret?.secret.refreshLockUntilMs).toBeUndefined()

        const charlieDisc = yield* Effect.result(
          svc.disconnectAccount(charlieIdentity.subject, teamOAuthId)
        )
        assert(Result.isFailure(charlieDisc))
        expect(charlieDisc.failure).toBeInstanceOf(ProviderAccountError)
        expect(charlieDisc.failure.status).toBe(403)
        expect(revokeCalls).toBe(0)

        const charlieRename = yield* Effect.result(
          repo.updateAccountMetadata({
            accountId: charlieIdentity.subject,
            providerAccountId: teamOAuthId,
            label: "Hijacked Label",
            nowMs: 2_000_000
          })
        )
        assert(Result.isFailure(charlieRename))
        expect(charlieRename.failure.status).toBe(403)

        const bobRename = yield* repo.updateAccountMetadata({
          accountId: bobIdentity.subject,
          providerAccountId: teamOAuthId,
          label: "Team Google Renamed",
          nowMs: 2_000_100
        })
        expect(bobRename?.label).toBe("Team Google Renamed")

        const bobDisc = yield* svc.disconnectAccount(bobIdentity.subject, teamOAuthId)
        expect(bobDisc.disconnected).toBe(true)
        expect(revokeCalls).toBe(1)

        const teamKeyAcc = yield* svc.saveCredential(aliceIdentity.subject, {
          teamId,
          provider: "anthropic",
          authKind: "api_key",
          label: "Team Claude Key",
          apiKey: "sk-ant-api03-owner-initial-1234567890"
        })

        yield* svc.saveCredential(bobIdentity.subject, {
          providerAccountId: teamKeyAcc.providerAccountId,
          teamId,
          provider: "anthropic",
          authKind: "api_key",
          label: "Team Claude Key (Rotated)",
          apiKey: "sk-ant-api03-admin-rotated-9876543210"
        })

        const aliceResolved = yield* svc.resolveCredentialsForExecution(
          aliceIdentity.subject,
          teamKeyAcc.providerAccountId,
          { target: "cloud" }
        )
        const bobResolved = yield* svc.resolveCredentialsForExecution(
          bobIdentity.subject,
          teamKeyAcc.providerAccountId,
          { target: "cloud" }
        )
        expect(aliceResolved.kind).toBe("api_key")
        expect(bobResolved.kind).toBe("api_key")
        if (aliceResolved.kind === "api_key" && bobResolved.kind === "api_key") {
          expect(Redacted.value(aliceResolved.apiKey)).toBe(
            "sk-ant-api03-admin-rotated-9876543210"
          )
          expect(Redacted.value(bobResolved.apiKey)).toBe(
            "sk-ant-api03-admin-rotated-9876543210"
          )
        }

        const rotatedNoTeamArg = yield* svc.saveCredential(bobIdentity.subject, {
          providerAccountId: teamKeyAcc.providerAccountId,
          provider: "anthropic",
          authKind: "api_key",
          label: "Team Claude Key (Rotated Without TeamId)",
          apiKey: "sk-ant-api03-admin-rotated-no-team-7777"
        })
        expect(rotatedNoTeamArg.teamId).toBe(teamId)
        const aliceResolved2 = yield* svc.resolveCredentialsForExecution(
          aliceIdentity.subject,
          teamKeyAcc.providerAccountId,
          { target: "cloud" }
        )
        expect(aliceResolved2.kind).toBe("api_key")
        if (aliceResolved2.kind === "api_key") {
          expect(Redacted.value(aliceResolved2.apiKey)).toBe(
            "sk-ant-api03-admin-rotated-no-team-7777"
          )
        }
      })
  )

  it.effect(
    "revokes offboarded/demoted team creator access (even post-rotation), blocks cross-team teamId transfer, and rejects reserved managed_openagents_default (R2-BUG-1 & R2-BUG-3)",
    () =>
      Effect.gen(function* () {
        const { db } = createLazyMemoryEffuseDeps()
        const repo = makeProviderAccountsRepo({ db })

        let revokeCalls = 0
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input)
          if (url === "https://oauth2.mock-r2.test/token") {
            return new Response(
              JSON.stringify({
                access_token: "r2_team_access_1",
                refresh_token: "r2_team_refresh_1",
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "https://userinfo.mock-r2.test") {
            return new Response(JSON.stringify({ email: "secops@openagents.com" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url === "https://oauth2.mock-r2.test/revoke") {
            revokeCalls += 1
            return new Response("", { status: 200 })
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeEffuseDb(
          { db },
          {
            fetchImpl: mockFetch,
            oauth: {
              googleClientId: "google-r2-client",
              googleTokenUrl: "https://oauth2.mock-r2.test/token",
              googleRevokeUrl: "https://oauth2.mock-r2.test/revoke",
              googleUserinfoUrl: "https://userinfo.mock-r2.test"
            }
          }
        )

        const team1 = "team_secops_1"
        const team2 = "team_bob_private_2"
        yield* seedTeam(db, {
          teamId: team1,
          name: "SecOps Team 1",
          ownerAccountId: aliceIdentity.subject,
          members: [
            { accountId: aliceIdentity.subject, email: aliceIdentity.email, role: "owner" },
            { accountId: bobIdentity.subject, email: bobIdentity.email, role: "admin" },
            { accountId: charlieIdentity.subject, email: charlieIdentity.email, role: "member" }
          ]
        })
        yield* seedTeam(db, {
          teamId: team2,
          name: "Bob Private Team 2",
          ownerAccountId: bobIdentity.subject,
          members: [
            { accountId: bobIdentity.subject, email: bobIdentity.email, role: "owner" }
          ]
        })

        const aliceTeam1Acc = yield* svc.saveCredential(aliceIdentity.subject, {
          teamId: team1,
          provider: "openai",
          authKind: "api_key",
          label: "Team 1 OpenAI",
          apiKey: "sk-proj-team1-initial-111122223333"
        })
        const crossTeamMove = yield* Effect.result(
          svc.saveCredential(bobIdentity.subject, {
            providerAccountId: aliceTeam1Acc.providerAccountId,
            teamId: team2,
            provider: "openai",
            authKind: "api_key",
            label: "Stolen Into Team 2",
            apiKey: "sk-proj-team2-hijack-444455556666"
          })
        )
        assert(Result.isFailure(crossTeamMove))
        expect(crossTeamMove.failure.status).toBe(403)

        const alicePersonalAcc = yield* svc.saveCredential(aliceIdentity.subject, {
          provider: "openai",
          authKind: "api_key",
          label: "Alice Personal",
          apiKey: "sk-proj-personal-111122223333"
        })
        const personalToTeam = yield* Effect.result(
          svc.saveCredential(aliceIdentity.subject, {
            providerAccountId: alicePersonalAcc.providerAccountId,
            teamId: team1,
            provider: "openai",
            authKind: "api_key",
            label: "Promoted To Team",
            apiKey: "sk-proj-personal-promoted-9999"
          })
        )
        assert(Result.isFailure(personalToTeam))
        expect(personalToTeam.failure.status).toBe(403)

        const bobCreatedTeamKey = yield* svc.saveCredential(bobIdentity.subject, {
          teamId: team1,
          provider: "openai",
          authKind: "api_key",
          label: "Bob Created Team Key",
          apiKey: "sk-proj-initial-bob-secret-11112222"
        })
        const bobOAuthStart = yield* svc.startOAuth(bobIdentity.subject, {
          provider: "google",
          origin: "https://openagents.com",
          teamId: team1,
          callbackMode: "paste",
          label: "Bob Created Team Google"
        })
        const bobOAuthDone = yield* svc.completeOAuthCallback(bobIdentity.subject, {
          provider: "google",
          flowId: bobOAuthStart.flowId,
          callbackUrl: "4/0AeaYSHA_bob_team_oauth"
        })
        const bobCreatedTeamOAuthId = bobOAuthDone.account.providerAccountId

        // Demote creator Bob from admin -> member
        yield* updateTeamRole(db, team1, bobIdentity.subject, "member")

        const demotedDisconnect = yield* Effect.result(
          svc.disconnectAccount(bobIdentity.subject, bobCreatedTeamOAuthId)
        )
        assert(Result.isFailure(demotedDisconnect))
        expect(demotedDisconnect.failure.status).toBe(403)
        expect(revokeCalls).toBe(0)

        const demotedRotate = yield* Effect.result(
          svc.saveCredential(bobIdentity.subject, {
            providerAccountId: bobCreatedTeamKey.providerAccountId,
            teamId: team1,
            provider: "openai",
            authKind: "api_key",
            label: "Demoted Rotate Attempt",
            apiKey: "sk-proj-demoted-rotate-99998888"
          })
        )
        assert(Result.isFailure(demotedRotate))
        expect(demotedRotate.failure.status).toBe(403)

        const demotedRename = yield* Effect.result(
          repo.updateAccountMetadata({
            accountId: bobIdentity.subject,
            providerAccountId: bobCreatedTeamKey.providerAccountId,
            label: "Demoted Rename Attempt",
            nowMs: 3_000_000
          })
        )
        assert(Result.isFailure(demotedRename))
        expect(demotedRename.failure.status).toBe(403)

        // Offboard creator Bob completely, then Owner Alice rotates the team key
        yield* removeTeamMember(db, team1, bobIdentity.subject)
        yield* svc.saveCredential(aliceIdentity.subject, {
          providerAccountId: bobCreatedTeamKey.providerAccountId,
          teamId: team1,
          provider: "openai",
          authKind: "api_key",
          label: "Team Key Post-Offboarding",
          apiKey: "sk-proj-NEW-SECRET-AFTER-BOB-FIRED-9999"
        })

        const charlieResolved = yield* svc.resolveCredentialsForExecution(
          charlieIdentity.subject,
          bobCreatedTeamKey.providerAccountId,
          { target: "cloud" }
        )
        expect(charlieResolved.kind).toBe("api_key")
        if (charlieResolved.kind === "api_key") {
          expect(Redacted.value(charlieResolved.apiKey)).toBe(
            "sk-proj-NEW-SECRET-AFTER-BOB-FIRED-9999"
          )
        }

        const bobListed = yield* svc.listAccounts(bobIdentity.subject)
        expect(
          bobListed.some(
            (a) =>
              a.providerAccountId === bobCreatedTeamKey.providerAccountId ||
              a.providerAccountId === bobCreatedTeamOAuthId
          )
        ).toBe(false)

        const bobLiveList = yield* providerAccountsListLiveQuery
          .run({}, { actor: { id: bobIdentity.subject }, socketId: "conn_bob" })
          .pipe(Effect.provideService(Db, db))
        expect(
          bobLiveList.some((a) => a.providerAccountId === bobCreatedTeamKey.providerAccountId)
        ).toBe(false)

        const bobResolveKey = yield* Effect.result(
          svc.resolveCredentialsForExecution(
            bobIdentity.subject,
            bobCreatedTeamKey.providerAccountId,
            { target: "cloud" }
          )
        )
        assert(Result.isFailure(bobResolveKey))
        expect(bobResolveKey.failure.status).toBe(404)

        const bobDisconnectOAuth = yield* Effect.result(
          svc.disconnectAccount(bobIdentity.subject, bobCreatedTeamOAuthId)
        )
        assert(Result.isFailure(bobDisconnectOAuth))
        expect(bobDisconnectOAuth.failure.status).toBe(403)
        expect(revokeCalls).toBe(0)

        const bobDisconnectKey = yield* Effect.result(
          svc.disconnectAccount(bobIdentity.subject, bobCreatedTeamKey.providerAccountId)
        )
        assert(Result.isFailure(bobDisconnectKey))
        expect(bobDisconnectKey.failure.status).toBe(403)

        const directUpsertManaged = yield* Effect.result(
          repo.upsertAccountWithSecret({
            accountId: aliceIdentity.subject,
            providerAccountId: "managed_openagents_default",
            provider: "openai",
            label: "Shadowed Managed",
            authKind: "api_key",
            executionScope: "cloud_and_local",
            identitySummary: "Shadow",
            availableModels: sampleModels,
            status: "connected",
            secretEnc: "v1:iv:tag:shadow",
            keyVersion: "v1",
            nowMs: 2_000_000
          })
        )
        assert(Result.isFailure(directUpsertManaged))
        expect(directUpsertManaged.failure.status).toBe(400)

        const directSyncManaged = yield* Effect.result(
          repo.upsertLocalDiscovered({
            accountId: aliceIdentity.subject,
            desktopHostId: "host_mbp_r2_01",
            accounts: [
              {
                providerAccountId: "managed_openagents_default",
                provider: "openai",
                label: "Shadow Local",
                identitySummary: "shadow",
                availableModels: sampleModels
              }
            ],
            nowMs: 2_000_100
          })
        )
        assert(Result.isFailure(directSyncManaged))
        expect(directSyncManaged.failure.status).toBe(400)

        const svcSaveManaged = yield* Effect.result(
          svc.saveCredential(aliceIdentity.subject, {
            providerAccountId: "managed_openagents_default",
            provider: "openai",
            authKind: "api_key",
            label: "Shadow Managed",
            apiKey: "sk-proj-shadow-managed-1234567890"
          })
        )
        assert(Result.isFailure(svcSaveManaged))
        expect(svcSaveManaged.failure.status).toBe(400)
        expect(svcSaveManaged.failure.code).toBe("invalid_input")

        // Also verify layerFromEnv selects Effuse Db when Db is in context
        const envSvc = yield* ProviderAccountService.pipe(
          Effect.provide(
            ProviderAccountService.layerFromEnv.pipe(Layer.provide(Layer.succeed(Db, db)))
          )
        )
        expect(envSvc.mode).toBe("effuse")
      })
  )
})
