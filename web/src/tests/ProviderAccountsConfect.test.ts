import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, expectTypeOf, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as providerAccountsConvex from "../../convex/providerAccounts"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { UnauthenticatedError } from "../../confect/middleware/RequireAccount.spec"
import {
  InvalidProviderAccountError,
  ProviderAccountForbiddenError
} from "../../confect/providerAccounts.spec"
import { ConvexAdminError, type ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { ProviderAccountError, ProviderAccountService } from "../server/ProviderAccountService.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeTestLayer = () => TestConfect_.layer(confectSchema, convexSchema, modules)

const aliceIdentity = {
  subject: "acct_alice_pa_01",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_pa_1",
  trust: "L2"
}

const bobIdentity = {
  subject: "acct_bob_pa_02",
  issuer: "https://openagents.com",
  email: "bob@openagents.com",
  sid: "sid_bob_pa_1",
  trust: "L1"
}

const charlieIdentity = {
  subject: "acct_charlie_pa_03",
  issuer: "https://openagents.com",
  email: "charlie@openagents.com",
  sid: "sid_charlie_pa_1",
  trust: "L1"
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

describe("Confect providerAccounts & providerAccountSecrets Vault (#27)", () => {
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

  it.layer(makeTestLayer(), { buildPerTest: true })(
    "providerAccounts isolation, secret separation, refresh CAS locking & single-use pending OAuth",
    (test) => {
      test.effect("rejects unauthenticated callers on public endpoints", () =>
        Effect.gen(function*() {
          const c = yield* TestConfect
          const res = yield* Effect.result(c.query(refs.public.providerAccounts.list, {}))
          assert(Result.isFailure(res))
          expect(res.failure).toBeInstanceOf(UnauthenticatedError)
        })
      )

      test.effect(
        "enforces multi-account isolation, zero secret leakage in public queries, and team RBAC",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            // Alice saves two distinct OpenAI accounts + one Claude account with encrypted secrets
            yield* c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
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

            yield* c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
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

            // Alice sees both accounts via public query with ZERO secret fields
            const aliceList = yield* c
              .withIdentity(aliceIdentity)
              .query(refs.public.providerAccounts.list, {})
            expect(aliceList).toHaveLength(2)
            for (const doc of aliceList) {
              expect("secretEnc" in doc).toBe(false)
              expect("refreshLockUntilMs" in doc).toBe(false)
              expect(JSON.stringify(doc)).not.toContain("ct_personal_secret_token")
              expect(JSON.stringify(doc)).not.toContain("ct_work_api_key")
            }

            // Bob cannot list, get, or disconnect Alice's personal accounts
            const bobList = yield* c
              .withIdentity(bobIdentity)
              .query(refs.public.providerAccounts.list, {})
            expect(bobList).toHaveLength(0)

            const bobGet = yield* c
              .withIdentity(bobIdentity)
              .query(refs.public.providerAccounts.get, {
                providerAccountId: "pa_openai_personal"
              })
            expect(bobGet).toBeNull()

            const bobDisconnect = yield* Effect.result(
              c
                .withIdentity(bobIdentity)
                .mutation(refs.public.providerAccounts.disconnect, {
                  providerAccountId: "pa_openai_personal"
                })
            )
            assert(Result.isFailure(bobDisconnect))
            expect(bobDisconnect.failure).toBeInstanceOf(ProviderAccountForbiddenError)

            // Create a team owned by Alice with Bob as a member (Charlie is non-member)
            const createdTeam = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.create, {
                name: "Platform Eng",
                plan: "pro"
              })
            const invite = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.inviteMember, {
                teamId: createdTeam.id,
                email: bobIdentity.email,
                role: "member"
              })
            if (invite.kind === "invited" && invite.invitation) {
              yield* c.withIdentity(bobIdentity).mutation(refs.public.teams.acceptInvitation, {
                inviteId: invite.invitation.id
              })
            }

            // Alice connects a team-scoped Claude Bedrock account
            yield* c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
              accountId: aliceIdentity.subject,
              teamId: createdTeam.id,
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

            // Bob (team member) CAN read team account, CANNOT disconnect (not owner/admin)
            const bobTeamList = yield* c
              .withIdentity(bobIdentity)
              .query(refs.public.providerAccounts.list, { teamId: createdTeam.id })
            expect(bobTeamList.map((a) => a.providerAccountId)).toEqual(["pa_team_bedrock"])
            expect("secretEnc" in bobTeamList[0]!).toBe(false)

            const bobTeamDisconnect = yield* Effect.result(
              c
                .withIdentity(bobIdentity)
                .mutation(refs.public.providerAccounts.disconnect, {
                  providerAccountId: "pa_team_bedrock"
                })
            )
            assert(Result.isFailure(bobTeamDisconnect))
            expect(bobTeamDisconnect.failure).toBeInstanceOf(ProviderAccountForbiddenError)

            // Charlie (non-member) sees ZERO accounts for the team
            const charlieList = yield* c
              .withIdentity(charlieIdentity)
              .query(refs.public.providerAccounts.list, { teamId: createdTeam.id })
            expect(charlieList).toHaveLength(0)

            // Alice disconnects her personal account -> deletes BOTH metadata AND secret atomically
            const disc = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.providerAccounts.disconnect, {
                providerAccountId: "pa_openai_personal"
              })
            expect(disc.disconnected).toBe(true)

            const secretAfterDelete = yield* c.query(
              refs.internal.providerAccounts.getSecretInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_openai_personal"
              }
            )
            expect(secretAfterDelete).toBeNull()
          })
      )

      test.effect(
        "enforces atomic refreshLockUntilMs mutual exclusion, TTL takeover & lock release",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            yield* c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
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

            // First acquirer wins lock at t=10_000 for 25s (until 35_000)
            const first = yield* c.mutation(
              refs.internal.providerAccounts.acquireRefreshLockInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_lock_test",
                lockTtlMs: 25_000,
                nowMs: 10_000
              }
            )
            expect(first.status).toBe("acquired")
            expect(first.lockUntilMs).toBe(35_000)

            // Concurrent peer at t=15_000 sees "locked"
            const second = yield* c.mutation(
              refs.internal.providerAccounts.acquireRefreshLockInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_lock_test",
                lockTtlMs: 25_000,
                nowMs: 15_000
              }
            )
            expect(second.status).toBe("locked")
            expect(second.lockUntilMs).toBe(35_000)

            // After TTL expires (t=36_000), a new caller can take over the stale lock
            const takeover = yield* c.mutation(
              refs.internal.providerAccounts.acquireRefreshLockInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_lock_test",
                lockTtlMs: 25_000,
                nowMs: 36_000
              }
            )
            expect(takeover.status).toBe("acquired")

            // Stale caller 1 (whose lock expired at 35_000) MUST NOT overwrite or clear takeover's active lock!
            const staleRelease = yield* c.mutation(
              refs.internal.providerAccounts.releaseRefreshLockInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_lock_test",
                expectedLockUntilMs: first.lockUntilMs,
                status: "needs_reauth",
                statusDetail: "Stale invalid_grant must be ignored",
                nowMs: 36_100
              }
            )
            expect(staleRelease.applied).toBe(false)
            expect(staleRelease.account?.status).toBe("connected")

            const staleComplete = yield* c.mutation(
              refs.internal.providerAccounts.completeRefreshInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_lock_test",
                expectedLockUntilMs: first.lockUntilMs,
                secretEnc: "v1:iv_stale:tag_stale:ct_stale",
                keyVersion: "v1",
                expiresAtMs: 400_000,
                status: "connected",
                nowMs: 36_200
              }
            )
            expect(staleComplete.applied).toBe(false)

            // completeRefreshInternal with matching expectedLockUntilMs stores rotated secret and clears refreshLockUntilMs
            const completed = yield* c.mutation(
              refs.internal.providerAccounts.completeRefreshInternal,
              {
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
              }
            )
            expect(completed.applied).toBe(true)
            expect(completed.account?.status).toBe("connected")

            const secretNow = yield* c.query(
              refs.internal.providerAccounts.getSecretInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_lock_test"
              }
            )
            expect(secretNow?.secret.secretEnc).toBe("v1:iv2:tag2:ct2_rotated")
            expect(secretNow?.secret.refreshLockUntilMs).toBeUndefined()
          })
      )

      test.effect(
        "enforces single-use pending OAuth consumption, rejects getSecretInternal on oauth_pending:*, and cleans up expired rows",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            yield* c.mutation(refs.internal.providerAccounts.savePendingOAuthInternal, {
              accountId: aliceIdentity.subject,
              flowId: "flow_abc123",
              secretEnc: "v1:iv:tag:pkce_verifier_enc",
              keyVersion: "v1",
              expiresAtMs: 20_000,
              nowMs: 10_000
            })

            // getSecretInternal MUST reject oauth_pending:* prefix
            const blocked = yield* c.query(refs.internal.providerAccounts.getSecretInternal, {
              accountId: aliceIdentity.subject,
              providerAccountId: "oauth_pending:flow_abc123"
            })
            expect(blocked).toBeNull()

            // Bob cannot consume Alice's pending flow (and his attempt must NOT delete it)
            const bobAttempt = yield* c.mutation(
              refs.internal.providerAccounts.consumePendingOAuthInternal,
              {
                accountId: bobIdentity.subject,
                flowId: "flow_abc123",
                nowMs: 12_000
              }
            )
            expect(bobAttempt).toBeNull()

            // Alice consumes it once successfully
            const firstConsume = yield* c.mutation(
              refs.internal.providerAccounts.consumePendingOAuthInternal,
              {
                accountId: aliceIdentity.subject,
                flowId: "flow_abc123",
                nowMs: 13_000
              }
            )
            expect(firstConsume?.secretEnc).toBe("v1:iv:tag:pkce_verifier_enc")

            // Replay attempt returns null (strictly single-use!)
            const replay = yield* c.mutation(
              refs.internal.providerAccounts.consumePendingOAuthInternal,
              {
                accountId: aliceIdentity.subject,
                flowId: "flow_abc123",
                nowMs: 14_000
              }
            )
            expect(replay).toBeNull()

            // Expired pending flow is pruned by cleanupExpiredPendingOAuthInternal without touching real secrets
            yield* c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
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
            yield* c.mutation(refs.internal.providerAccounts.savePendingOAuthInternal, {
              accountId: aliceIdentity.subject,
              flowId: "flow_expired_999",
              secretEnc: "v1:iv:tag:expired_pkce",
              keyVersion: "v1",
              expiresAtMs: 15_000,
              nowMs: 10_000
            })

            const cleaned = yield* c.mutation(
              refs.internal.providerAccounts.cleanupExpiredPendingOAuthInternal,
              { nowMs: 25_000 }
            )
            expect(cleaned.deleted).toBe(1)

            // Real account secret with expiresAtMs <= 25_000 must still exist!
            const realStillThere = yield* c.query(
              refs.internal.providerAccounts.getSecretInternal,
              {
                accountId: aliceIdentity.subject,
                providerAccountId: "pa_real_expiring"
              }
            )
            expect(realStillThere?.secret.secretEnc).toBe("v1:iv:tag:real_secret")
          })
      )

      test.effect(
        "syncLocalDiscovered enforces local_cli_discovered + local_only server-side and prunes stale entries",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            const firstSync = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.providerAccounts.syncLocalDiscovered, {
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
                ]
              })
            expect(firstSync).toHaveLength(2)
            for (const doc of firstSync) {
              expect(doc.authKind).toBe("local_cli_discovered")
              expect(doc.executionScope).toBe("local_only")
              expect(doc.desktopHostId).toBe("host_mbp_01")
            }

            // Re-sync with only Claude -> Codex row is pruned cleanly
            const secondSync = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.providerAccounts.syncLocalDiscovered, {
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
                ]
              })
            expect(secondSync.map((d) => d.providerAccountId)).toEqual([
              "local_host_mbp_01_claude_default"
            ])

            const listed = yield* c
              .withIdentity(aliceIdentity)
              .query(refs.public.providerAccounts.list, {})
            expect(listed).toHaveLength(1)
            expect(listed[0]!.executionScope).toBe("local_only")

            // Rejects oauth_pending:* prefix and sanitizes secret-bearing models
            const spoofed = yield* Effect.result(
              c.withIdentity(aliceIdentity).mutation(refs.public.providerAccounts.syncLocalDiscovered, {
                desktopHostId: "host_mbp_01",
                accounts: [
                  {
                    providerAccountId: "oauth_pending:spoofed",
                    provider: "openai",
                    label: "Spoof",
                    identitySummary: "spoof",
                    availableModels: sampleModels
                  }
                ]
              })
            )
            assert(Result.isFailure(spoofed))
            expect(spoofed.failure).toBeInstanceOf(InvalidProviderAccountError)

            const sanitizedSync = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.providerAccounts.syncLocalDiscovered, {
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
                ]
              })
            const syncedSerialized = JSON.stringify(sanitizedSync)
            expect(syncedSerialized).not.toContain("sk-proj-LEAKEDLABEL")
            expect(syncedSerialized).not.toContain("sk-proj-LEAKEDSLUG")
            expect(syncedSerialized).not.toContain("sk-ant-api03-LEAKEDDISPLAY")
            expect(sanitizedSync[0]!.availableModels.map((m) => m.id)).toEqual(["gpt-6.1-sol"])
          })
      )

      test.effect(
        "prevents cron starvation in cleanupExpiredPendingOAuthInternal even with >500 older expired real credentials",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            // Seed 505 expired real OAuth account credentials with OLDER expiresAtMs than our pending flow
            for (let i = 0; i < 505; i += 1) {
              yield* c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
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

            // Seed expired pending OAuth flows with NEWER expiresAtMs than all 505 dormant accounts
            yield* c.mutation(refs.internal.providerAccounts.savePendingOAuthInternal, {
              accountId: aliceIdentity.subject,
              flowId: "flow_newer_expired_1",
              secretEnc: "v1:iv:tag:pending_1",
              keyVersion: "v1",
              expiresAtMs: 20_000,
              nowMs: 15_000
            })
            yield* c.mutation(refs.internal.providerAccounts.savePendingOAuthInternal, {
              accountId: aliceIdentity.subject,
              flowId: "flow_newer_expired_2",
              secretEnc: "v1:iv:tag:pending_2",
              keyVersion: "v1",
              expiresAtMs: 20_500,
              nowMs: 15_500
            })

            // Even with a tiny batchSize=1, index by_recordKind_expiresAtMs scans strictly pending_oauth rows!
            const cleanedSmall = yield* c.mutation(
              refs.internal.providerAccounts.cleanupExpiredPendingOAuthInternal,
              { nowMs: 25_000, batchSize: 1 }
            )
            expect(cleanedSmall.deleted).toBe(1)

            // Default batchSize (500) cleans the second expired pending flow despite 505 older real credentials!
            const cleanedDefault = yield* c.mutation(
              refs.internal.providerAccounts.cleanupExpiredPendingOAuthInternal,
              { nowMs: 25_000 }
            )
            expect(cleanedDefault.deleted).toBe(1)

            // Verify real dormant credentials remain completely untouched
            const firstReal = yield* c.query(refs.internal.providerAccounts.getSecretInternal, {
              accountId: aliceIdentity.subject,
              providerAccountId: "pa_dormant_0"
            })
            const lastReal = yield* c.query(refs.internal.providerAccounts.getSecretInternal, {
              accountId: aliceIdentity.subject,
              providerAccountId: "pa_dormant_504"
            })
            expect(firstReal?.secret.secretEnc).toBe("v1:iv:tag:real_0")
            expect(lastReal?.secret.secretEnc).toBe("v1:iv:tag:real_504")
          })
      )

      test.effect(
        "enforces Team RBAC on disconnect revocation (0 upstream calls on 403), team-admin AAD credential rotation, and label rename RBAC via ProviderAccountService.makeConvex",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            // Bridge TestConfect internal providerAccounts functions into ConvexAdminClientApi
            const internalRefs = refs.internal.providerAccounts as Record<string, unknown>
            const mapErr = (err: unknown): ConvexAdminError => {
              const reason =
                err && typeof err === "object" && "reason" in err && typeof (err as { reason?: unknown }).reason === "string"
                  ? (err as { reason: string }).reason
                  : String(err)
              const isForbidden =
                err instanceof ProviderAccountForbiddenError ||
                reason.toLowerCase().includes("permission") ||
                reason.toLowerCase().includes("admin")
              return new ConvexAdminError(reason, isForbidden ? 403 : 400, err)
            }
            const convexClient: ConvexAdminClientApi = {
              url: "https://test.convex.local",
              query: <T = unknown>(path: string, args: Record<string, unknown> = {}) => {
                const fnName = path.split(":")[1]!
                const ref = internalRefs[fnName] as Parameters<typeof c.query>[0]
                return (c.query(ref, args as never) as Effect.Effect<T, unknown>).pipe(
                  Effect.mapError(mapErr)
                )
              },
              mutation: <T = unknown>(path: string, args: Record<string, unknown> = {}) => {
                const fnName = path.split(":")[1]!
                if (fnName === "releaseRefreshLockInternal") {
                  releaseLockMutationCalls += 1
                }
                const ref = internalRefs[fnName] as Parameters<typeof c.mutation>[0]
                return (c.mutation(ref, args as never) as Effect.Effect<T, unknown>).pipe(
                  Effect.mapError(mapErr)
                )
              },
              action: () => Effect.fail(new ConvexAdminError("unused", 501)),
              watchDesktopExec: () => Effect.succeed(null)
            }

            let revokeCalls = 0
            let releaseLockMutationCalls = 0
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

            const svc = ProviderAccountService.makeConvex(convexClient, {
              fetchImpl: mockFetch,
              oauth: {
                googleClientId: "google-team-client",
                googleTokenUrl: "https://oauth2.mock-google.test/token",
                googleRevokeUrl: "https://oauth2.mock-google.test/revoke",
                googleUserinfoUrl: "https://userinfo.mock-google.test"
              }
            })

            // Alice creates team; Bob joins as admin; Charlie joins as regular member
            const team = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.create, { name: "RBAC Team", plan: "pro" })

            const invBob = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.inviteMember, {
                teamId: team.id,
                email: bobIdentity.email,
                role: "admin"
              })
            if (invBob.kind === "invited" && invBob.invitation) {
              yield* c.withIdentity(bobIdentity).mutation(refs.public.teams.acceptInvitation, {
                inviteId: invBob.invitation.id
              })
            }

            const invCharlie = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.inviteMember, {
                teamId: team.id,
                email: charlieIdentity.email,
                role: "member"
              })
            if (invCharlie.kind === "invited" && invCharlie.invitation) {
              yield* c.withIdentity(charlieIdentity).mutation(refs.public.teams.acceptInvitation, {
                inviteId: invCharlie.invitation.id
              })
            }

            // 1. Alice (owner) connects a team-scoped Google OAuth account
            const gStart = yield* svc.startOAuth(aliceIdentity.subject, {
              provider: "google",
              origin: "https://openagents.com",
              teamId: team.id,
              callbackMode: "paste",
              label: "Team Google OAuth"
            })
            const gDone = yield* svc.completeOAuthCallback(aliceIdentity.subject, {
              provider: "google",
              flowId: gStart.flowId,
              callbackUrl: "4/0AeaYSHA_team_oauth_code"
            })
            const teamOAuthId = gDone.account.providerAccountId

            // Transient 502 refresh MUST invoke releaseRefreshLockInternal strictly ONCE (no double-release!)
            const err502 = yield* Effect.result(
              svc.refreshAccount(aliceIdentity.subject, teamOAuthId, { force: true })
            )
            assert(Result.isFailure(err502))
            expect(releaseLockMutationCalls).toBe(1)

            // Regular member Charlie calls disconnectAccount -> MUST receive 403 AND trigger ZERO upstream revocations!
            const charlieDisc = yield* Effect.result(
              svc.disconnectAccount(charlieIdentity.subject, teamOAuthId)
            )
            assert(Result.isFailure(charlieDisc))
            expect(charlieDisc.failure).toBeInstanceOf(ProviderAccountError)
            expect(charlieDisc.failure.status).toBe(403)
            expect(revokeCalls).toBe(0)

            // Regular member Charlie cannot rename team account via updateAccountMetadataInternal
            const charlieRename = yield* Effect.result(
              c.mutation(refs.internal.providerAccounts.updateAccountMetadataInternal, {
                accountId: charlieIdentity.subject,
                providerAccountId: teamOAuthId,
                label: "Hijacked Label"
              })
            )
            assert(Result.isFailure(charlieRename))
            expect(charlieRename.failure).toBeInstanceOf(ProviderAccountForbiddenError)

            // Admin Bob CAN rename team account and disconnect it (triggering strictly 1 upstream revoke AFTER delete!)
            const bobRename = yield* c.mutation(
              refs.internal.providerAccounts.updateAccountMetadataInternal,
              {
                accountId: bobIdentity.subject,
                providerAccountId: teamOAuthId,
                label: "Team Google Renamed"
              }
            )
            expect(bobRename?.label).toBe("Team Google Renamed")

            const bobDisc = yield* svc.disconnectAccount(bobIdentity.subject, teamOAuthId)
            expect(bobDisc.disconnected).toBe(true)
            expect(revokeCalls).toBe(1)

            // 2. Owner Alice creates team API key -> Admin Bob rotates the same providerAccountId ->
            //    BOTH Alice and Bob MUST successfully decrypt & resolve the rotated key (no AAD corruption)!
            const teamKeyAcc = yield* svc.saveCredential(aliceIdentity.subject, {
              teamId: team.id,
              provider: "anthropic",
              authKind: "api_key",
              label: "Team Claude Key",
              apiKey: "sk-ant-api03-owner-initial-1234567890"
            })

            yield* svc.saveCredential(bobIdentity.subject, {
              providerAccountId: teamKeyAcc.providerAccountId,
              teamId: team.id,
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

            // Active admin Bob rotating WITHOUT repeating teamId MUST also succeed and preserve teamId!
            const rotatedNoTeamArg = yield* svc.saveCredential(bobIdentity.subject, {
              providerAccountId: teamKeyAcc.providerAccountId,
              provider: "anthropic",
              authKind: "api_key",
              label: "Team Claude Key (Rotated Without TeamId)",
              apiKey: "sk-ant-api03-admin-rotated-no-team-7777"
            })
            expect(rotatedNoTeamArg.teamId).toBe(team.id)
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

      test.effect(
        "revokes offboarded/demoted team creator access (even post-rotation), blocks cross-team teamId transfer, and rejects reserved managed_openagents_default (R2-BUG-1 & R2-BUG-3)",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect

            const internalRefs = refs.internal.providerAccounts as Record<string, unknown>
            const mapErr = (err: unknown): ConvexAdminError => {
              const reason =
                err && typeof err === "object" && "reason" in err && typeof (err as { reason?: unknown }).reason === "string"
                  ? (err as { reason: string }).reason
                  : String(err)
              const isForbidden =
                err instanceof ProviderAccountForbiddenError ||
                reason.toLowerCase().includes("permission") ||
                reason.toLowerCase().includes("admin")
              return new ConvexAdminError(reason, isForbidden ? 403 : 400, err)
            }
            const convexClient: ConvexAdminClientApi = {
              url: "https://test.convex.local",
              query: <T = unknown>(path: string, args: Record<string, unknown> = {}) => {
                const fnName = path.split(":")[1]!
                const ref = internalRefs[fnName] as Parameters<typeof c.query>[0]
                return (c.query(ref, args as never) as Effect.Effect<T, unknown>).pipe(
                  Effect.mapError(mapErr)
                )
              },
              mutation: <T = unknown>(path: string, args: Record<string, unknown> = {}) => {
                const fnName = path.split(":")[1]!
                const ref = internalRefs[fnName] as Parameters<typeof c.mutation>[0]
                return (c.mutation(ref, args as never) as Effect.Effect<T, unknown>).pipe(
                  Effect.mapError(mapErr)
                )
              },
              action: () => Effect.fail(new ConvexAdminError("unused", 501)),
              watchDesktopExec: () => Effect.succeed(null)
            }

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

            const svc = ProviderAccountService.makeConvex(convexClient, {
              fetchImpl: mockFetch,
              oauth: {
                googleClientId: "google-r2-client",
                googleTokenUrl: "https://oauth2.mock-r2.test/token",
                googleRevokeUrl: "https://oauth2.mock-r2.test/revoke",
                googleUserinfoUrl: "https://userinfo.mock-r2.test"
              }
            })

            // Alice owns team1; invites Bob as admin and Charlie as member
            const team1 = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.create, { name: "SecOps Team 1", plan: "pro" })

            const invBob = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.inviteMember, {
                teamId: team1.id,
                email: bobIdentity.email,
                role: "admin"
              })
            if (invBob.kind === "invited" && invBob.invitation) {
              yield* c.withIdentity(bobIdentity).mutation(refs.public.teams.acceptInvitation, {
                inviteId: invBob.invitation.id
              })
            }

            const invCharlie = yield* c
              .withIdentity(aliceIdentity)
              .mutation(refs.public.teams.inviteMember, {
                teamId: team1.id,
                email: charlieIdentity.email,
                role: "member"
              })
            if (invCharlie.kind === "invited" && invCharlie.invitation) {
              yield* c.withIdentity(charlieIdentity).mutation(refs.public.teams.acceptInvitation, {
                inviteId: invCharlie.invitation.id
              })
            }

            // Bob owns a separate team2 where Alice is NOT a member
            const team2 = yield* c
              .withIdentity(bobIdentity)
              .mutation(refs.public.teams.create, { name: "Bob Private Team 2", plan: "pro" })

            // 1. Cross-team transfer attack: Alice creates team1 account; dual-team admin Bob tries to move it to team2 -> 403!
            const aliceTeam1Acc = yield* svc.saveCredential(aliceIdentity.subject, {
              teamId: team1.id,
              provider: "openai",
              authKind: "api_key",
              label: "Team 1 OpenAI",
              apiKey: "sk-proj-team1-initial-111122223333"
            })
            const crossTeamMove = yield* Effect.result(
              svc.saveCredential(bobIdentity.subject, {
                providerAccountId: aliceTeam1Acc.providerAccountId,
                teamId: team2.id,
                provider: "openai",
                authKind: "api_key",
                label: "Stolen Into Team 2",
                apiKey: "sk-proj-team2-hijack-444455556666"
              })
            )
            assert(Result.isFailure(crossTeamMove))
            expect(crossTeamMove.failure.status).toBe(403)

            // Personal -> team reassignment MUST also be rejected with 403
            const alicePersonalAcc = yield* svc.saveCredential(aliceIdentity.subject, {
              provider: "openai",
              authKind: "api_key",
              label: "Alice Personal",
              apiKey: "sk-proj-personal-111122223333"
            })
            const personalToTeam = yield* Effect.result(
              svc.saveCredential(aliceIdentity.subject, {
                providerAccountId: alicePersonalAcc.providerAccountId,
                teamId: team1.id,
                provider: "openai",
                authKind: "api_key",
                label: "Promoted To Team",
                apiKey: "sk-proj-personal-promoted-9999"
              })
            )
            assert(Result.isFailure(personalToTeam))
            expect(personalToTeam.failure.status).toBe(403)

            // 2. Admin Bob creates BOTH a team API key AND a team Google OAuth account under team1
            const bobCreatedTeamKey = yield* svc.saveCredential(bobIdentity.subject, {
              teamId: team1.id,
              provider: "openai",
              authKind: "api_key",
              label: "Bob Created Team Key",
              apiKey: "sk-proj-initial-bob-secret-11112222"
            })
            const bobOAuthStart = yield* svc.startOAuth(bobIdentity.subject, {
              provider: "google",
              origin: "https://openagents.com",
              teamId: team1.id,
              callbackMode: "paste",
              label: "Bob Created Team Google"
            })
            const bobOAuthDone = yield* svc.completeOAuthCallback(bobIdentity.subject, {
              provider: "google",
              flowId: bobOAuthStart.flowId,
              callbackUrl: "4/0AeaYSHA_bob_team_oauth"
            })
            const bobCreatedTeamOAuthId = bobOAuthDone.account.providerAccountId

            // 3. Demote creator Bob from admin -> member: Bob MUST lose disconnect, rotate, and rename powers!
            yield* c.withIdentity(aliceIdentity).mutation(refs.public.teams.updateMemberRole, {
              teamId: team1.id,
              memberAccountId: bobIdentity.subject,
              role: "member"
            })

            const demotedDisconnect = yield* Effect.result(
              svc.disconnectAccount(bobIdentity.subject, bobCreatedTeamOAuthId)
            )
            assert(Result.isFailure(demotedDisconnect))
            expect(demotedDisconnect.failure.status).toBe(403)
            expect(revokeCalls).toBe(0)

            const demotedRotate = yield* Effect.result(
              svc.saveCredential(bobIdentity.subject, {
                providerAccountId: bobCreatedTeamKey.providerAccountId,
                teamId: team1.id,
                provider: "openai",
                authKind: "api_key",
                label: "Demoted Rotate Attempt",
                apiKey: "sk-proj-demoted-rotate-99998888"
              })
            )
            assert(Result.isFailure(demotedRotate))
            expect(demotedRotate.failure.status).toBe(403)

            const demotedRename = yield* Effect.result(
              c.mutation(refs.internal.providerAccounts.updateAccountMetadataInternal, {
                accountId: bobIdentity.subject,
                providerAccountId: bobCreatedTeamKey.providerAccountId,
                label: "Demoted Rename Attempt"
              })
            )
            assert(Result.isFailure(demotedRename))
            expect(demotedRename.failure).toBeInstanceOf(ProviderAccountForbiddenError)

            // 4. Offboard creator Bob completely via teams.removeMember, then Owner Alice rotates the team key
            yield* c.withIdentity(aliceIdentity).mutation(refs.public.teams.removeMember, {
              teamId: team1.id,
              memberAccountId: bobIdentity.subject
            })
            yield* svc.saveCredential(aliceIdentity.subject, {
              providerAccountId: bobCreatedTeamKey.providerAccountId,
              teamId: team1.id,
              provider: "openai",
              authKind: "api_key",
              label: "Team Key Post-Offboarding",
              apiKey: "sk-proj-NEW-SECRET-AFTER-BOB-FIRED-9999"
            })

            // Active team member Charlie CAN still decrypt the rotated key (AAD binding preserved!)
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

            // Removed creator Bob MUST NOT see team accounts in listAccounts, CANNOT resolve (404), CANNOT disconnect (403 + 0 revokes)!
            const bobListed = yield* svc.listAccounts(bobIdentity.subject)
            expect(
              bobListed.some(
                (a) =>
                  a.providerAccountId === bobCreatedTeamKey.providerAccountId ||
                  a.providerAccountId === bobCreatedTeamOAuthId
              )
            ).toBe(false)

            const bobPublicList = yield* c
              .withIdentity(bobIdentity)
              .query(refs.public.providerAccounts.list, {})
            expect(
              bobPublicList.some((a) => a.providerAccountId === bobCreatedTeamKey.providerAccountId)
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

            // 5. Reserved MANAGED_PROVIDER_ACCOUNT_ID ("managed_openagents_default") MUST be rejected on all Confect & service write paths
            const directUpsertManaged = yield* Effect.result(
              c.mutation(refs.internal.providerAccounts.upsertAccountWithSecretInternal, {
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
            expect(directUpsertManaged.failure).toBeInstanceOf(InvalidProviderAccountError)

            const directSyncManaged = yield* Effect.result(
              c.withIdentity(aliceIdentity).mutation(refs.public.providerAccounts.syncLocalDiscovered, {
                desktopHostId: "host_mbp_r2_01",
                accounts: [
                  {
                    providerAccountId: "managed_openagents_default",
                    provider: "openai",
                    label: "Shadow Local",
                    identitySummary: "shadow",
                    availableModels: sampleModels
                  }
                ]
              })
            )
            assert(Result.isFailure(directSyncManaged))
            expect(directSyncManaged.failure).toBeInstanceOf(InvalidProviderAccountError)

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
          })
      )
    }
  )
})
