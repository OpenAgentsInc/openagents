import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Spec } from "@confect/core"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, expectTypeOf, it } from "@effect/vitest"
import { Duration, Effect, Layer, Logger, Result, Schema } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { vi } from "vitest"
import * as mcpCredentialsConvex from "../../convex/mcpCredentials"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { DatabaseReader, DatabaseWriter } from "../../confect/_generated/services"
import confectSpec from "../../confect/_generated/spec"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import {
  McpCredentialVault,
  type VaultError
} from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { McpGatewayRoutes } from "../mcp/GatewayRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { Auth } from "../server/Auth.ts"
import {
  ConvexAdminClient,
  ConvexAdminError,
  type ConvexAdminClientApi
} from "../server/ConvexAdminClient.ts"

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

const makeConvexClientFromTestConfect = (c: {
  readonly query: (ref: any, args?: any) => Effect.Effect<any, any>
  readonly mutation: (ref: any, args?: any) => Effect.Effect<any, any>
}): ConvexAdminClientApi => {
  const resolveRef = (refPath: string): any => {
    const [mod, fn] = refPath.split(":")
    const group = (refs.internal as Record<string, Record<string, unknown>>)[mod ?? ""]
    if (!group || !(fn && fn in group)) {
      throw new ConvexAdminError(`Unknown internal ref ${refPath}`, 404)
    }
    return group[fn]
  }
  const mapErr = (err: unknown) =>
    err instanceof ConvexAdminError
      ? err
      : new ConvexAdminError(String(err), 500)

  return {
    url: "http://test-confect.local",
    query: (refPath, args) =>
      c.query(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    mutation: (refPath, args) =>
      c.mutation(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    action: () => Effect.fail(new ConvexAdminError("action not supported in test bridge", 501)),
    watchDesktopExec: () => Effect.succeed(null)
  }
}

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  return { server, origin: `http://127.0.0.1:${addr.port}` }
}

const readHttpBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks).toString("utf8")
}

describe("Issue #23 (WP-0.1) Part 1: Convex mcpCredentials Vault & Cold-Start Durability", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "strictly server-internal Convex exposure",
    (test) => {
      test.effect(
        "exposes zero public mcpCredentials functions at compile time, runtime, and Convex export metadata",
        () =>
          Effect.sync(() => {
            expectTypeOf<"mcpCredentials" extends keyof typeof refs.public ? true : false>().toEqualTypeOf<false>()
            expect("mcpCredentials" in refs.internal).toBe(true)

            const specGroups = Spec.groups(confectSpec)
            const specFns = Object.values(specGroups.mcpCredentials.functions) as Array<{
              readonly functionVisibility?: string
            }>
            expect(specFns.length).toBeGreaterThanOrEqual(7)
            for (const fnSpec of specFns) {
              expect(fnSpec.functionVisibility).toBe("internal")
            }

            const exportedFns = Object.entries(mcpCredentialsConvex)
            expect(exportedFns.length).toBeGreaterThanOrEqual(7)
            for (const [name, fn] of exportedFns) {
              const meta = fn as { readonly isInternal?: boolean; readonly isPublic?: boolean }
              expect(meta.isInternal, `${name} must be strictly internal`).toBe(true)
              expect(meta.isPublic, `${name} must not be public`).not.toBe(true)
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "simulated Vercel cold start, ciphertext-only DB storage, SEP-2352 isolation & atomic cascade delete",
    (test) => {
      test.effect(
        "persists encrypted connectors, OAuth tokens, client registrations, and PKCE state across fresh vault instances with zero plaintext in Convex rows",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const secret = "convex-mcp-vault-test-secret-abcdef0123456789"

            const secrets = {
              bearerToken: "ghp_plaintext_bearer_secret_9911",
              customHeaderVal: "custom_header_secret_4422",
              dcrClientSecret: "dcr_client_secret_7733",
              pkceState: "pkce_raw_state_secret_5544",
              pkceCodeVerifier: "pkce_code_verifier_secret_6655",
              pkceClientSecret: "pkce_client_secret_8866",
              oauthAccessToken: "at_oauth_secret_1122",
              oauthRefreshToken: "rt_oauth_secret_3344"
            }

            // Instance 1 (before simulated Vercel cold start)
            const vault1 = McpCredentialVault.makeConvex({ client, secret })
            expect(vault1.mode).toBe("convex")

            const bearerView = yield* vault1.upsertConnector("acct_alice", "proj_alpha", {
              id: "github",
              name: "GitHub MCP",
              url: "https://mcp.github.example:443/mcp/",
              authMode: "bearer",
              bearerToken: secrets.bearerToken,
              customHeaders: { "X-Api-Key": secrets.customHeaderVal }
            })
            expect(bearerView.url).toBe("https://mcp.github.example/mcp")
            expect(bearerView.hasBearerToken).toBe(true)
            expect(JSON.stringify(bearerView)).not.toContain(secrets.bearerToken)
            expect(JSON.stringify(bearerView)).not.toContain(secrets.customHeaderVal)

            const oauthView = yield* vault1.upsertConnector("acct_alice", "proj_alpha", {
              id: "linear",
              name: "Linear MCP",
              url: "https://mcp.linear.example/mcp",
              authMode: "oauth",
              scopes: ["mcp:read", "mcp:write"]
            })
            expect(oauthView.authMode).toBe("oauth")

            // Unrelated project connector to prove deleteConnector cascade is strictly scoped
            yield* vault1.upsertConnector("acct_alice", "proj_beta", {
              id: "linear-beta",
              name: "Linear Beta",
              url: "https://mcp.linear.example/mcp",
              authMode: "oauth"
            })

            const linearKey = {
              accountId: "acct_alice",
              projectId: "proj_alpha",
              asIssuer: "https://auth.linear.example",
              resourceUri: "https://mcp.linear.example/mcp"
            }
            const betaKey = {
              accountId: "acct_alice",
              projectId: "proj_beta",
              asIssuer: "https://auth.linear.example",
              resourceUri: "https://mcp.linear.example/mcp"
            }

            yield* vault1.putClientRegistration(linearKey, {
              clientId: "cid_linear_alpha",
              clientSecret: secrets.dcrClientSecret,
              registrationSource: "dcr",
              redirectUri: "https://openagents.com/api/mcp/oauth/callback"
            })

            yield* vault1.putPendingAuth(
              {
                state: secrets.pkceState,
                accountId: "acct_alice",
                projectId: "proj_alpha",
                connectorId: "linear",
                resourceUri: linearKey.resourceUri,
                asIssuer: linearKey.asIssuer,
                authorizationEndpoint: "https://auth.linear.example/authorize",
                tokenEndpoint: "https://auth.linear.example/token",
                clientId: "cid_linear_alpha",
                clientSecret: secrets.pkceClientSecret,
                redirectUri: "https://openagents.com/api/mcp/oauth/callback",
                codeVerifier: secrets.pkceCodeVerifier,
                requestedScopes: ["mcp:read", "mcp:write"],
                expectIssParam: true,
                returnTo: "/projects/proj_alpha"
              },
              60_000
            )

            const initialExpiresAtMs = 1_900_000_000_000
            yield* vault1.putToken(linearKey, {
              accessToken: secrets.oauthAccessToken,
              refreshToken: secrets.oauthRefreshToken,
              tokenType: "Bearer",
              scopes: ["mcp:read", "mcp:write"],
              expiresAtMs: initialExpiresAtMs,
              clientId: "cid_linear_alpha"
            })
            yield* vault1.putToken(betaKey, {
              accessToken: "at_beta_preserved",
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })
            yield* vault1.setConnectorLastIssuer(
              "acct_alice",
              "proj_alpha",
              "linear",
              linearKey.asIssuer
            )

            // Inspect raw Convex rows directly: ZERO plaintext secrets or raw PKCE state allowed!
            const rawDocsJson = yield* c.run(
              Effect.gen(function*() {
                const reader = yield* DatabaseReader
                const docs = yield* reader
                  .table("mcpCredentials")
                  .index("by_creation_time")
                  .collect()
                  .pipe(Effect.orDie)
                return JSON.stringify(docs)
              }),
              Schema.String
            )
            const rawDocs = JSON.parse(rawDocsJson) as ReadonlyArray<{
              readonly kind: string
              readonly tokenEnc: string
              readonly keyVersion: string
            }>
            expect(rawDocs.length).toBe(7)
            const serializedRaw = rawDocsJson
            for (const [label, secretVal] of Object.entries(secrets)) {
              expect(
                serializedRaw,
                `raw Convex rows must NEVER contain plaintext ${label}`
              ).not.toContain(secretVal)
            }
            for (const row of rawDocs) {
              expect(row.tokenEnc.startsWith("oa_vault2.v1.")).toBe(true)
              expect(row.keyVersion).toBe("v1")
            }

            // Instance 2: brand-new McpCredentialVault with zero shared RAM (simulated cold start)
            const vault2 = McpCredentialVault.makeConvex({ client, secret })

            const listed = yield* vault2.listConnectors("acct_alice", "proj_alpha")
            expect(listed.map((v) => v.id)).toEqual(["github", "linear"])
            expect(JSON.stringify(listed)).not.toContain(secrets.bearerToken)
            expect(JSON.stringify(listed)).not.toContain(secrets.oauthAccessToken)
            expect(JSON.stringify(listed)).not.toContain(secrets.oauthRefreshToken)
            expect(JSON.stringify(listed)).not.toContain(secrets.customHeaderVal)

            const linearListed = listed.find((v) => v.id === "linear")!
            expect(linearListed.hasOAuthToken).toBe(true)
            expect(linearListed.oauthIssuer).toBe(linearKey.asIssuer)
            expect(linearListed.oauthScopes).toEqual(["mcp:read", "mcp:write"])
            expect(linearListed.oauthExpiresAtMs).toBe(initialExpiresAtMs)

            const ghRecord = yield* vault2.getConnector("acct_alice", "proj_alpha", "github")
            expect(ghRecord).not.toBeNull()
            expect(ghRecord?.customHeaders).toEqual({ "X-Api-Key": secrets.customHeaderVal })
            expect(yield* vault2.getConnectorBearerToken(ghRecord!)).toBe(secrets.bearerToken)

            const reloadedToken = yield* vault2.getToken(linearKey)
            expect(reloadedToken?.accessToken).toBe(secrets.oauthAccessToken)
            expect(reloadedToken?.refreshToken).toBe(secrets.oauthRefreshToken)

            // Replace semantics: overwriting token without expiresAtMs clears expiresAtMs cleanly
            yield* vault2.putToken(linearKey, {
              accessToken: "at_non_expiring_replacement",
              refreshToken: secrets.oauthRefreshToken,
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })
            const replacedRow = yield* c.query(
              refs.internal.mcpCredentials.getCredentialInternal,
              {
                lookupKey: JSON.stringify([
                  "oauth_token",
                  "acct_alice",
                  "proj_alpha",
                  "https://auth.linear.example",
                  "https://mcp.linear.example/mcp"
                ])
              }
            )
            expect(replacedRow?.expiresAtMs).toBeUndefined()

            // SEP-2352 isolation: different issuer, account, project, or resource returns null
            expect(
              yield* vault2.getToken({ ...linearKey, asIssuer: "https://other-as.example" })
            ).toBeNull()
            expect(
              yield* vault2.getToken({ ...linearKey, accountId: "acct_bob" })
            ).toBeNull()
            expect(
              yield* vault2.getToken({ ...linearKey, resourceUri: "https://other-mcp.example/mcp" })
            ).toBeNull()

            // Reload client registration across cold start
            const reloadedClient = yield* vault2.getClientRegistration(linearKey)
            expect(reloadedClient?.clientId).toBe("cid_linear_alpha")
            expect(reloadedClient?.clientSecret).toBe(secrets.dcrClientSecret)

            // Single-use PKCE consume across cold start
            const consumed = yield* vault2.consumePendingAuth(secrets.pkceState)
            expect(consumed.codeVerifier).toBe(secrets.pkceCodeVerifier)
            expect(consumed.clientSecret).toBe(secrets.pkceClientSecret)

            const secondConsume = yield* vault2
              .consumePendingAuth(secrets.pkceState)
              .pipe(Effect.result)
            expect(Result.isFailure(secondConsume)).toBe(true)
            if (Result.isFailure(secondConsume)) {
              expect(secondConsume.failure.reason).toBe("not_found")
            }

            // Atomic deleteConnector cascade purges connector + oauth_token + client_registration
            // for proj_alpha while leaving proj_beta untouched
            expect(yield* vault2.deleteConnector("acct_alice", "proj_alpha", "linear")).toBe(true)
            expect(yield* vault2.deleteConnector("acct_alice", "proj_alpha", "linear")).toBe(false)
            expect(yield* vault2.getConnector("acct_alice", "proj_alpha", "linear")).toBeNull()
            expect(yield* vault2.getToken(linearKey)).toBeNull()
            expect(yield* vault2.getClientRegistration(linearKey)).toBeNull()

            // Unrelated project token survived intact, and direct deleteToken removes it cleanly
            const betaToken = yield* vault2.getToken(betaKey)
            expect(betaToken?.accessToken).toBe("at_beta_preserved")
            expect(yield* vault2.deleteToken(betaKey)).toBe(true)
            expect(yield* vault2.deleteToken(betaKey)).toBe(false)
            expect(yield* vault2.getToken(betaKey)).toBeNull()
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "PKCE single-use concurrency and deterministic TestClock expiry",
    (test) => {
      test.effect(
        "rejects duplicate concurrent consumes and fails expired PKCE with reason='expired' while deleting the row",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const vault = McpCredentialVault.makeConvex({
              client,
              secret: "pkce-test-clock-secret-123456"
            })

            const baseTx = {
              accountId: "acct_alice",
              projectId: "proj_alpha",
              connectorId: "conn_1",
              resourceUri: "https://mcp.example/mcp",
              asIssuer: "https://as.example",
              authorizationEndpoint: "https://as.example/authorize",
              tokenEndpoint: "https://as.example/token",
              clientId: "cid_1",
              redirectUri: "https://openagents.com/api/mcp/oauth/callback",
              codeVerifier: "verifier_secret_value_abc",
              requestedScopes: ["mcp:read"],
              expectIssParam: true,
              returnTo: "/projects/proj_alpha"
            }

            // 1. Concurrent consumes on the same state: strictly 1 succeeds, rest fail with not_found
            yield* vault.putPendingAuth({ ...baseTx, state: "state_concurrent_1" }, 30_000)
            const raceResults = yield* Effect.all(
              [
                vault.consumePendingAuth("state_concurrent_1").pipe(Effect.result),
                vault.consumePendingAuth("state_concurrent_1").pipe(Effect.result),
                vault.consumePendingAuth("state_concurrent_1").pipe(Effect.result)
              ],
              { concurrency: "unbounded" }
            )
            const successes = raceResults.filter(Result.isSuccess)
            const failures = raceResults.filter(Result.isFailure)
            expect(successes.length).toBe(1)
            expect(failures.length).toBe(2)
            for (const f of failures) {
              expect(f.failure.reason).toBe("not_found")
            }

            // 2. Deterministic TestClock expiry: returns reason="expired" and removes row
            yield* vault.putPendingAuth({ ...baseTx, state: "state_expiring_1" }, 15_000)
            yield* TestClock.adjust(Duration.seconds(20))

            const expiredRes = yield* vault
              .consumePendingAuth("state_expiring_1")
              .pipe(Effect.result)
            expect(Result.isFailure(expiredRes)).toBe(true)
            if (Result.isFailure(expiredRes)) {
              expect(expiredRes.failure.reason).toBe("expired")
            }

            // Row was already atomically deleted on first consume attempt
            const afterExpiredRes = yield* vault
              .consumePendingAuth("state_expiring_1")
              .pipe(Effect.result)
            expect(Result.isFailure(afterExpiredRes)).toBe(true)
            if (Result.isFailure(afterExpiredRes)) {
              expect(afterExpiredRes.failure.reason).toBe("not_found")
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "daily TTL pruning (cleanupExpiredMcpCredentials)",
    (test) => {
      test.effect(
        "prunes ONLY expired pkce_state rows in bounded batches and preserves expired oauth_token, non-expiring oauth_token, client_registration, and connector rows",
        () =>
          Effect.gen(function*() {
            const t0 = Date.UTC(2026, 10, 1, 0, 0, 0)
            // Advance TestClock to match wall-clock t0 BEFORE enabling fake timers
            yield* TestClock.setTime(t0)

            vi.useFakeTimers()
            try {
              vi.setSystemTime(t0)

              const c = yield* TestConfect
              const client = makeConvexClientFromTestConfect(c)
              const vault = McpCredentialVault.makeConvex({
                client,
                secret: "ttl-pruning-test-secret-09876"
              })

              // Seed 3 expired pkce_state rows (TTL = 10_000ms -> expires at t0 + 10_000)
              const basePkce = {
                accountId: "acct_alice",
                projectId: "proj_alpha",
                connectorId: "conn_prune",
                resourceUri: "https://mcp.prune.example/mcp",
                asIssuer: "https://as.prune.example",
                authorizationEndpoint: "https://as.prune.example/authorize",
                tokenEndpoint: "https://as.prune.example/token",
                clientId: "cid_prune",
                redirectUri: "https://openagents.com/api/mcp/oauth/callback",
                codeVerifier: "verifier_prune",
                requestedScopes: ["mcp:read"],
                expectIssParam: true,
                returnTo: "/projects/proj_alpha"
              }
              yield* vault.putPendingAuth({ ...basePkce, state: "pkce_exp_1" }, 10_000)
              yield* vault.putPendingAuth({ ...basePkce, state: "pkce_exp_2" }, 12_000)
              yield* vault.putPendingAuth({ ...basePkce, state: "pkce_exp_3" }, 15_000)
              // 1 fresh pkce_state (expires well after cutoff)
              yield* vault.putPendingAuth({ ...basePkce, state: "pkce_fresh_1" }, 600_000)

              // Seed connector, client_registration, non-expiring oauth_token, and EXPIRED oauth_token (with refreshToken!)
              yield* vault.upsertConnector("acct_alice", "proj_alpha", {
                id: "conn_prune",
                name: "Prune Test MCP",
                url: "https://mcp.prune.example/mcp",
                authMode: "oauth"
              })
              yield* vault.putClientRegistration(
                {
                  accountId: "acct_alice",
                  projectId: "proj_alpha",
                  asIssuer: "https://as.prune.example",
                  resourceUri: "https://mcp.prune.example/mcp"
                },
                {
                  clientId: "cid_prune",
                  clientSecret: "csec_prune",
                  registrationSource: "dcr",
                  redirectUri: "https://openagents.com/api/mcp/oauth/callback"
                }
              )
              yield* vault.putToken(
                {
                  accountId: "acct_alice",
                  projectId: "proj_alpha",
                  asIssuer: "https://as.prune.example",
                  resourceUri: "https://mcp.prune.example/mcp"
                },
                {
                  accessToken: "at_expired_access",
                  refreshToken: "rt_still_valid_must_survive",
                  tokenType: "Bearer",
                  scopes: ["mcp:read"],
                  expiresAtMs: t0 + 5_000
                }
              )
              yield* vault.putToken(
                {
                  accountId: "acct_alice",
                  projectId: "proj_alpha",
                  asIssuer: "https://as-noexp.prune.example",
                  resourceUri: "https://mcp.prune.example/mcp"
                },
                {
                  accessToken: "at_no_expiry_must_survive",
                  tokenType: "Bearer",
                  scopes: ["mcp:read"]
                }
              )

              const cutoffMs = t0 + 60_000
              const batch1 = yield* c.mutation(
                refs.internal.maintenance.cleanupExpiredMcpCredentials,
                { nowMs: cutoffMs, batchSize: 2 }
              )
              expect(batch1).toEqual({ deletedCount: 2, hasMore: true })

              // Drain the scheduled self-chaining batch
              yield* c.finishAllScheduledFunctions(() => vi.runAllTimers())

              const remainingDocsJson = yield* c.run(
                Effect.gen(function*() {
                  const reader = yield* DatabaseReader
                  const docs = yield* reader
                    .table("mcpCredentials")
                    .index("by_creation_time")
                    .collect()
                    .pipe(Effect.orDie)
                  return JSON.stringify(docs)
                }),
                Schema.String
              )
              const remainingDocs = JSON.parse(remainingDocsJson) as ReadonlyArray<{
                readonly kind: string
              }>

              // Exactly 5 rows survive: 1 fresh pkce_state + 1 connector + 1 client_registration + 2 oauth_token
              expect(remainingDocs.length).toBe(5)
              expect(remainingDocs.filter((d) => d.kind === "pkce_state").length).toBe(1)
              expect(remainingDocs.filter((d) => d.kind === "oauth_token").length).toBe(2)
              expect(remainingDocs.filter((d) => d.kind === "client_registration").length).toBe(1)
              expect(remainingDocs.filter((d) => d.kind === "connector").length).toBe(1)

              // Verify expired oauth_token still decrypts cleanly so OAuthClient can refresh it!
              const expiredOauthToken = yield* vault.getToken({
                accountId: "acct_alice",
                projectId: "proj_alpha",
                asIssuer: "https://as.prune.example",
                resourceUri: "https://mcp.prune.example/mcp"
              })
              expect(expiredOauthToken?.refreshToken).toBe("rt_still_valid_must_survive")

              // Verify fresh PKCE survived and expired ones are gone
              const freshPkce = yield* vault.consumePendingAuth("pkce_fresh_1")
              expect(freshPkce.state).toBe("pkce_fresh_1")
            } finally {
              vi.useRealTimers()
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "key rotation (keyVersion + fallbackSecrets) and AAD tamper detection",
    (test) => {
      test.effect(
        "rotates vault keys seamlessly, fails without fallback secret, and rejects cross-account/issuer ciphertext swaps via GCM AAD",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const secretV1 = "vault-key-v1-secret-material-aaa"
            const secretV2 = "vault-key-v2-secret-material-bbb"

            const vaultV1 = McpCredentialVault.makeConvex({
              client,
              secret: secretV1,
              keyVersion: "v1"
            })

            const keyAlice = {
              accountId: "acct_alice",
              projectId: "proj_rot",
              asIssuer: "https://as.rot.example",
              resourceUri: "https://mcp.rot.example/mcp"
            }
            const keyBob = {
              accountId: "acct_bob",
              projectId: "proj_rot",
              asIssuer: "https://as.rot.example",
              resourceUri: "https://mcp.rot.example/mcp"
            }

            yield* vaultV1.upsertConnector("acct_alice", "proj_rot", {
              id: "rot-conn",
              name: "Rotation MCP",
              url: "https://mcp.rot.example/mcp",
              authMode: "bearer",
              bearerToken: "bearer_v1_secret"
            })
            yield* vaultV1.putToken(keyAlice, {
              accessToken: "at_alice_v1",
              refreshToken: "rt_alice_v1",
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })
            yield* vaultV1.putToken(keyBob, {
              accessToken: "at_bob_v1",
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })

            // Vault V2 with fallback V1 decrypts all V1 rows cleanly
            const vaultV2 = McpCredentialVault.makeConvex({
              client,
              secret: secretV2,
              keyVersion: "v2",
              fallbackSecrets: { v1: secretV1 }
            })
            const connV1 = yield* vaultV2.getConnector("acct_alice", "proj_rot", "rot-conn")
            expect(connV1).not.toBeNull()
            expect(yield* vaultV2.getConnectorBearerToken(connV1!)).toBe("bearer_v1_secret")
            expect((yield* vaultV2.getToken(keyAlice))?.accessToken).toBe("at_alice_v1")

            // Re-writing with vaultV2 upgrades keyVersion to "v2"
            yield* vaultV2.putToken(keyAlice, {
              accessToken: "at_alice_v2",
              refreshToken: "rt_alice_v2",
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })
            const aliceLookupKey = JSON.stringify([
              "oauth_token",
              "acct_alice",
              "proj_rot",
              "https://as.rot.example",
              "https://mcp.rot.example/mcp"
            ])
            const upgradedDoc = yield* c.query(
              refs.internal.mcpCredentials.getCredentialInternal,
              { lookupKey: aliceLookupKey }
            )
            expect(upgradedDoc?.keyVersion).toBe("v2")

            // Vault V2 WITHOUT fallbackSecrets cannot decrypt remaining V1 rows (Bob)
            const vaultV2NoFallback = McpCredentialVault.makeConvex({
              client,
              secret: secretV2,
              keyVersion: "v2"
            })
            const missingKeyRes = yield* vaultV2NoFallback.getToken(keyBob).pipe(Effect.result)
            expect(Result.isFailure(missingKeyRes)).toBe(true)
            if (Result.isFailure(missingKeyRes)) {
              expect(missingKeyRes.failure.reason).toBe("crypto")
            }

            // AAD Tamper Detection: copy Alice's v2 tokenEnc onto Bob's row in Convex -> GCM must reject!
            const bobLookupKey = JSON.stringify([
              "oauth_token",
              "acct_bob",
              "proj_rot",
              "https://as.rot.example",
              "https://mcp.rot.example/mcp"
            ])
            yield* c.run(
              Effect.gen(function*() {
                const reader = yield* DatabaseReader
                const writer = yield* DatabaseWriter
                const bobOpt = yield* reader
                  .table("mcpCredentials")
                  .index("by_lookupKey", (q) => q.eq("lookupKey", bobLookupKey))
                  .first()
                  .pipe(Effect.orDie)
                expect(bobOpt._tag).toBe("Some")
                if (bobOpt._tag === "Some") {
                  yield* writer
                    .table("mcpCredentials")
                    .patch(bobOpt.value._id, {
                      tokenEnc: upgradedDoc!.tokenEnc,
                      keyVersion: "v2"
                    })
                    .pipe(Effect.orDie)
                }
              })
            )

            const tamperedRes = yield* vaultV2.getToken(keyBob).pipe(Effect.result)
            expect(Result.isFailure(tamperedRes)).toBe(true)
            if (Result.isFailure(tamperedRes)) {
              expect(tamperedRes.failure.reason).toBe("crypto")
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "zero secret leakage in logs and error messages across normal and failure paths",
    (test) => {
      test.effect(
        "emits zero raw secrets in Effect logs, console output, or VaultError messages",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)

            const capturedLogs: Array<string> = []
            const captureLogger = Logger.make(({ message }) => {
              capturedLogs.push(String(message))
            })
            const origLog = console.log
            const origWarn = console.warn
            const origError = console.error
            const spy = (...args: Array<unknown>) => {
              capturedLogs.push(args.map((a) => String(a)).join(" "))
            }
            console.log = spy
            console.warn = spy
            console.error = spy

            const rawSecrets = [
              "secret_bearer_token_do_not_log_111",
              "secret_header_value_do_not_log_222",
              "secret_access_token_do_not_log_333",
              "secret_refresh_token_do_not_log_444",
              "secret_client_secret_do_not_log_555",
              "secret_pkce_state_do_not_log_666",
              "secret_code_verifier_do_not_log_777"
            ]
            const capturedErrors: Array<VaultError> = []

            try {
              yield* Effect.gen(function*() {
                const vault = McpCredentialVault.makeConvex({
                  client,
                  secret: "log-audit-vault-secret-123"
                })
                const key = {
                  accountId: "acct_audit",
                  projectId: "proj_audit",
                  asIssuer: "https://as.audit.example",
                  resourceUri: "https://mcp.audit.example/mcp"
                }

                // 1. Normal path
                yield* vault.upsertConnector("acct_audit", "proj_audit", {
                  id: "audit-conn",
                  name: "Audit MCP",
                  url: key.resourceUri,
                  authMode: "bearer",
                  bearerToken: rawSecrets[0]!,
                  customHeaders: { "X-Secret": rawSecrets[1]! }
                })
                yield* vault.putToken(key, {
                  accessToken: rawSecrets[2]!,
                  refreshToken: rawSecrets[3]!,
                  tokenType: "Bearer",
                  scopes: ["mcp:read"]
                })
                yield* vault.putClientRegistration(key, {
                  clientId: "cid_audit",
                  clientSecret: rawSecrets[4]!,
                  registrationSource: "dcr",
                  redirectUri: "https://openagents.com/api/mcp/oauth/callback"
                })
                yield* vault.putPendingAuth({
                  state: rawSecrets[5]!,
                  accountId: "acct_audit",
                  projectId: "proj_audit",
                  connectorId: "audit-conn",
                  resourceUri: key.resourceUri,
                  asIssuer: key.asIssuer,
                  authorizationEndpoint: "https://as.audit.example/authorize",
                  tokenEndpoint: "https://as.audit.example/token",
                  clientId: "cid_audit",
                  clientSecret: rawSecrets[4]!,
                  redirectUri: "https://openagents.com/api/mcp/oauth/callback",
                  codeVerifier: rawSecrets[6]!,
                  requestedScopes: ["mcp:read"],
                  expectIssParam: true,
                  returnTo: "/projects/proj_audit"
                })
                yield* vault.listConnectors("acct_audit", "proj_audit")
                yield* vault.consumePendingAuth(rawSecrets[5]!)

                // 2. Wrong-key crypto error path
                const wrongKeyVault = McpCredentialVault.makeConvex({
                  client,
                  secret: "totally-wrong-secret-key"
                })
                const badDecrypt = yield* wrongKeyVault.getToken(key).pipe(Effect.result)
                if (Result.isFailure(badDecrypt)) capturedErrors.push(badDecrypt.failure)

                // 3. Persistence error path (even if Convex error message echoed sensitive text!)
                const failingClient: ConvexAdminClientApi = {
                  url: "http://broken.local",
                  query: () =>
                    Effect.fail(
                      new ConvexAdminError(`upstream failed for ${rawSecrets[2]}`, 502)
                    ),
                  mutation: () =>
                    Effect.fail(
                      new ConvexAdminError(`upstream failed for ${rawSecrets[0]}`, 500)
                    ),
                  action: () => Effect.fail(new ConvexAdminError("boom", 500)),
                  watchDesktopExec: () => Effect.succeed(null)
                }
                const brokenVault = McpCredentialVault.makeConvex({
                  client: failingClient,
                  secret: "log-audit-vault-secret-123"
                })
                const persistErr1 = yield* brokenVault.getToken(key).pipe(Effect.result)
                if (Result.isFailure(persistErr1)) capturedErrors.push(persistErr1.failure)
                const persistErr2 = yield* brokenVault
                  .putToken(key, {
                    accessToken: rawSecrets[2]!,
                    refreshToken: rawSecrets[3]!,
                    tokenType: "Bearer",
                    scopes: ["mcp:read"]
                  })
                  .pipe(Effect.result)
                if (Result.isFailure(persistErr2)) capturedErrors.push(persistErr2.failure)

                // 4. Missing prod secret error path
                const prodNoSecretVault = McpCredentialVault.makeConvex({
                  client,
                  secret: "fallback",
                  missingProdSecret: true
                })
                const prodErr = yield* prodNoSecretVault
                  .putToken(key, {
                    accessToken: rawSecrets[2]!,
                    tokenType: "Bearer",
                    scopes: ["mcp:read"]
                  })
                  .pipe(Effect.result)
                if (Result.isFailure(prodErr)) capturedErrors.push(prodErr.failure)
              }).pipe(Effect.provide(Logger.layer([captureLogger])))
            } finally {
              console.log = origLog
              console.warn = origWarn
              console.error = origError
            }

            expect(capturedErrors.length).toBe(4)
            const combinedOutput = [
              ...capturedLogs,
              ...capturedErrors.map((e) => `${e._tag}:${e.reason}:${e.message}`)
            ].join("\n")

            for (const s of rawSecrets) {
              expect(
                combinedOutput,
                `logs and VaultError messages must never leak secret ${s}`
              ).not.toContain(s)
            }
          })
      )
    }
  )

  it.effect("layerFromEnv auto-selects Convex vs memory and enforces missing production secret guard", () =>
    Effect.gen(function*() {
      const envKeys = [
        "CONVEX_URL",
        "OA_CONVEX_URL",
        "CONVEX_DEPLOY_KEY",
        "OA_CONVEX_DEPLOY_KEY",
        "OA_MCP_VAULT_SECRET",
        "OA_SESSION_SECRET",
        "WORKOS_API_KEY",
        "VERCEL",
        "VERCEL_ENV",
        "NODE_ENV",
        "K_SERVICE"
      ] as const
      const saved: Record<string, string | undefined> = {}
      for (const k of envKeys) saved[k] = process.env[k]

      try {
        for (const k of envKeys) delete process.env[k]

        const memVault = yield* McpCredentialVault.pipe(
          Effect.provide(McpCredentialVault.layerFromEnv)
        )
        expect(memVault.mode).toBe("memory")

        process.env["CONVEX_URL"] = "https://example.convex.cloud"
        process.env["CONVEX_DEPLOY_KEY"] = "dev:test-deploy-key"
        process.env["OA_MCP_VAULT_SECRET"] = "prod-vault-secret-123"
        const convexVault = yield* McpCredentialVault.pipe(
          Effect.provide(McpCredentialVault.layerFromEnv)
        )
        expect(convexVault.mode).toBe("convex")

        // In production (NODE_ENV, VERCEL_ENV, or K_SERVICE) without a configured vault secret,
        // crypto operations refuse weak fallback — even if WORKOS_API_KEY is set.
        delete process.env["OA_MCP_VAULT_SECRET"]
        process.env["WORKOS_API_KEY"] = "sk_live_workos_must_never_encrypt_vault"
        for (const [envKey, envVal] of [["NODE_ENV", "production"], ["VERCEL_ENV", "production"], ["K_SERVICE", "openagents-web"]] as const) {
          delete process.env["NODE_ENV"]; delete process.env["VERCEL_ENV"]; delete process.env["K_SERVICE"]
          process.env[envKey] = envVal
          const prodVault = yield* McpCredentialVault.pipe(Effect.provide(McpCredentialVault.layerFromEnv))
          expect(prodVault.mode).toBe("convex")
          const failRes = yield* prodVault.putToken(
            { accountId: "acct_1", projectId: "proj_1", asIssuer: "https://as.example", resourceUri: "https://mcp.example/mcp" },
            { accessToken: "at_1", tokenType: "Bearer", scopes: [] }
          ).pipe(Effect.result)
          expect(Result.isFailure(failRes)).toBe(true)
          if (Result.isFailure(failRes)) expect(failRes.failure.reason).toBe("crypto")
        }
      } finally {
        for (const k of envKeys) {
          if (saved[k] === undefined) delete process.env[k]
          else process.env[k] = saved[k]
        }
      }
    })
  )

  it.live(
    "end-to-end cold-start McpOAuthClient flow: startAuthorization -> cold start -> completeAuthorization -> cold start -> resolveAccessToken via Convex",
    () =>
      Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const vaultSecret = "oauth-cold-start-e2e-secret-987654"

            const issuedCodes = new Map<
              string,
              {
                readonly codeChallenge: string
                readonly resource: string
                readonly clientId: string
                readonly scopes: ReadonlyArray<string>
              }
            >()

            const asServer = yield* Effect.promise(() =>
              startNodeServer(async (req, res) => {
                const u = new URL(req.url || "/", "http://127.0.0.1")
                if (u.pathname === "/.well-known/oauth-authorization-server") {
                  res.setHeader("content-type", "application/json")
                  res.end(
                    JSON.stringify({
                      issuer: asServer.origin,
                      authorization_endpoint: `${asServer.origin}/authorize`,
                      token_endpoint: `${asServer.origin}/token`,
                      registration_endpoint: `${asServer.origin}/register`,
                      code_challenge_methods_supported: ["S256"],
                      authorization_response_iss_parameter_supported: true,
                      scopes_supported: ["mcp:read", "mcp:write"]
                    })
                  )
                  return
                }
                if (u.pathname === "/register" && req.method === "POST") {
                  await readHttpBody(req)
                  res.statusCode = 201
                  res.setHeader("content-type", "application/json")
                  res.end(
                    JSON.stringify({
                      client_id: "dcr_cold_start_client",
                      client_secret: "dcr_cold_start_secret"
                    })
                  )
                  return
                }
                if (u.pathname === "/token" && req.method === "POST") {
                  const form = new URLSearchParams(await readHttpBody(req))
                  const code = form.get("code") ?? ""
                  const verifier = form.get("code_verifier") ?? ""
                  const resource = form.get("resource") ?? ""
                  const rec = issuedCodes.get(code)
                  if (!rec) {
                    res.statusCode = 400
                    res.end(JSON.stringify({ error: "invalid_grant" }))
                    return
                  }
                  const expectedChallenge = createHash("sha256")
                    .update(verifier, "ascii")
                    .digest("base64url")
                  if (expectedChallenge !== rec.codeChallenge || resource !== rec.resource) {
                    res.statusCode = 400
                    res.end(JSON.stringify({ error: "invalid_grant" }))
                    return
                  }
                  issuedCodes.delete(code)
                  res.setHeader("content-type", "application/json")
                  res.end(
                    JSON.stringify({
                      access_token: "at_cold_start_token_xyz",
                      refresh_token: "rt_cold_start_refresh_xyz",
                      token_type: "Bearer",
                      expires_in: 3600,
                      scope: rec.scopes.join(" ")
                    })
                  )
                  return
                }
                res.statusCode = 404
                res.end()
              })
            )

            const mcpServer = yield* Effect.promise(() =>
              startNodeServer((req, res) => {
                const u = new URL(req.url || "/", "http://127.0.0.1")
                if (u.pathname === "/.well-known/oauth-protected-resource/mcp") {
                  res.setHeader("content-type", "application/json")
                  res.end(
                    JSON.stringify({
                      resource: `${mcpServer.origin}/mcp`,
                      authorization_servers: [asServer.origin],
                      scopes_supported: ["mcp:read", "mcp:write"]
                    })
                  )
                  return
                }
                res.statusCode = 404
                res.end()
              })
            )

            try {
              const makeOAuthLayer = () =>
                McpOAuthClient.layer.pipe(
                  Layer.provideMerge(
                    Layer.mergeAll(
                      Layer.succeed(
                        McpCredentialVault,
                        McpCredentialVault.makeConvex({ client, secret: vaultSecret })
                      ),
                      FetchHttpClient.layer
                    )
                  )
                )

              // Lambda 1: create connector & start OAuth PKCE authorization
              const started = yield* Effect.gen(function*() {
                const vault1 = yield* McpCredentialVault
                const oauth1 = yield* McpOAuthClient
                yield* vault1.upsertConnector("acct_cold", "proj_cold", {
                  id: "cold-mcp",
                  name: "Cold Start MCP",
                  url: `${mcpServer.origin}/mcp`,
                  authMode: "oauth"
                })
                return yield* oauth1.startAuthorization({
                  accountId: "acct_cold",
                  projectId: "proj_cold",
                  connectorId: "cold-mcp",
                  resourceUrl: `${mcpServer.origin}/mcp`,
                  publicOrigin: "http://127.0.0.1:5173",
                  extraScopes: ["mcp:read"]
                })
              }).pipe(Effect.provide(makeOAuthLayer()))

              // Simulate AS user consent issuing an authorization code bound to PKCE challenge
              const authUrl = new URL(started.authorizeUrl)
              const code = "auth_code_cold_start_001"
              issuedCodes.set(code, {
                codeChallenge: authUrl.searchParams.get("code_challenge") ?? "",
                resource: authUrl.searchParams.get("resource") ?? "",
                clientId: authUrl.searchParams.get("client_id") ?? "",
                scopes: (authUrl.searchParams.get("scope") ?? "mcp:read").split(" ").filter(Boolean)
              })

              // Lambda 2 (fresh vault + OAuthClient): complete callback using persisted PKCE state & DCR client
              const completed = yield* Effect.gen(function*() {
                const oauth2 = yield* McpOAuthClient
                return yield* oauth2.completeAuthorization({
                  state: started.state,
                  code,
                  iss: asServer.origin
                })
              }).pipe(Effect.provide(makeOAuthLayer()))
              expect(completed.connectorId).toBe("cold-mcp")
              expect(completed.asIssuer).toBe(asServer.origin)

              // Lambda 3 (fresh vault + OAuthClient): resolve persisted access token with zero RAM cache
              const resolved = yield* Effect.gen(function*() {
                const oauth3 = yield* McpOAuthClient
                return yield* oauth3.resolveAccessToken({
                  accountId: "acct_cold",
                  projectId: "proj_cold",
                  connectorId: "cold-mcp",
                  resourceUrl: `${mcpServer.origin}/mcp`,
                  publicOrigin: "http://127.0.0.1:5173"
                })
              }).pipe(Effect.provide(makeOAuthLayer()))

              expect(resolved.status).toBe("ok")
              if (resolved.status === "ok") {
                expect(resolved.accessToken).toBe("at_cold_start_token_xyz")
                expect(resolved.asIssuer).toBe(asServer.origin)
              }
            } finally {
              yield* Effect.promise(() =>
                Promise.all([
                  new Promise<void>((r) => asServer.server.close(() => r())),
                  new Promise<void>((r) => mcpServer.server.close(() => r()))
                ])
              )
            }
          }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it.live("McpGatewayRoutes maps Convex VaultError persistence failures to HTTP 503 without leaking secrets", () =>
    Effect.gen(function*() {
      const failingClient: ConvexAdminClientApi = {
        url: "http://offline.local",
        query: () => Effect.fail(new ConvexAdminError("upstream failed secret_xyz_999", 502)),
        mutation: () => Effect.fail(new ConvexAdminError("upstream failed secret_xyz_999", 502)),
        action: () => Effect.fail(new ConvexAdminError("upstream failed", 502)),
        watchDesktopExec: () => Effect.succeed(null)
      }
      const brokenVault = McpCredentialVault.makeConvex({
        client: failingClient,
        secret: "gateway-503-test-secret"
      })
      const baseLayer = Layer.mergeAll(
        Layer.succeed(
          Auth,
          Auth.make({
            mode: "dev",
            sessionSecret: "gateway-503-session-secret",
            apiTokens: new Map(),
            defaultDevAccount: "acct_dev"
          })
        ),
        Layer.succeed(McpCredentialVault, brokenVault),
        McpCacheStore.layerMemory(),
        FetchHttpClient.layer
      )
      const gwLayer = McpGateway.layer.pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(baseLayer)
      )
      const routeLayer = Layer.mergeAll(McpGatewayRoutes, HttpServer.layerServices).pipe(
        Layer.provide(gwLayer)
      )
      const { handler, dispose } = HttpRouter.toWebHandler(routeLayer)
      try {
        const res = yield* Effect.promise(() =>
          handler(new Request("http://localhost/api/projects/proj_1/mcp/connectors"))
        )
        expect(res.status).toBe(503)
        const text = yield* Effect.promise(() => res.text())
        expect(text).toContain("VaultError")
        expect(text).not.toContain("secret_xyz_999")
      } finally {
        yield* Effect.promise(() => dispose())
      }
    })
  )

  it.live("McpGatewayRoutes maps VaultError crypto failures to HTTP 500 without leaking secrets", () =>
    Effect.gen(function*() {
      const dummyClient: ConvexAdminClientApi = {
        url: "http://convex.local",
        query: () => Effect.fail(new ConvexAdminError("should not be called", 500)),
        mutation: () => Effect.fail(new ConvexAdminError("should not be called", 500)),
        action: () => Effect.fail(new ConvexAdminError("should not be called", 500)),
        watchDesktopExec: () => Effect.succeed(null)
      }
      const noProdSecretVault = McpCredentialVault.makeConvex({
        client: dummyClient,
        secret: "fallback",
        missingProdSecret: true
      })
      const baseLayer = Layer.mergeAll(
        Layer.succeed(
          Auth,
          Auth.make({
            mode: "dev",
            sessionSecret: "gateway-500-session-secret",
            apiTokens: new Map(),
            defaultDevAccount: "acct_dev"
          })
        ),
        Layer.succeed(McpCredentialVault, noProdSecretVault),
        McpCacheStore.layerMemory(),
        FetchHttpClient.layer
      )
      const gwLayer = McpGateway.layer.pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(baseLayer)
      )
      const routeLayer = Layer.mergeAll(McpGatewayRoutes, HttpServer.layerServices).pipe(
        Layer.provide(gwLayer)
      )
      const { handler, dispose } = HttpRouter.toWebHandler(routeLayer)
      try {
        const res = yield* Effect.promise(() =>
          handler(new Request("http://localhost/api/projects/proj_1/mcp/connectors"))
        )
        expect(res.status).toBe(500)
        const text = yield* Effect.promise(() => res.text())
        expect(text).toContain("VaultError")
      } finally {
        yield* Effect.promise(() => dispose())
      }
    })
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "regression: AES-256-GCM rejects truncated/oversized authTags and bad IV lengths with zero DEP0182 warnings",
    (test) => {
      test.effect(
        "rejects all authTag lengths !== 16 and IV lengths !== 12 across Convex and memory vaults without DEP0182",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const secret = "gcm-strict-tag-length-secret-123456"
            const vault = McpCredentialVault.makeConvex({ client, secret })
            const memVault = McpCredentialVault.make({ secret })

            const warnings: Array<{ readonly code?: string; readonly name: string; readonly message: string }> = []
            const onWarning = (w: Error & { readonly code?: string }) => {
              warnings.push({
                ...(w.code !== undefined ? { code: w.code } : {}),
                name: w.name,
                message: w.message
              })
            }
            process.on("warning", onWarning)

            try {
              const key = {
                accountId: "acct_gcm",
                projectId: "proj_gcm",
                asIssuer: "https://as.gcm.example",
                resourceUri: "https://mcp.gcm.example/mcp"
              }
              yield* vault.putToken(key, {
                accessToken: "at_gcm_secret_value",
                refreshToken: "rt_gcm_secret_value",
                tokenType: "Bearer",
                scopes: ["mcp:read"]
              })

              const tokenLookupKey = JSON.stringify([
                "oauth_token",
                "acct_gcm",
                "proj_gcm",
                "https://as.gcm.example",
                "https://mcp.gcm.example/mcp"
              ])
              const originalDoc = yield* c.query(
                refs.internal.mcpCredentials.getCredentialInternal,
                { lookupKey: tokenLookupKey }
              )
              expect(originalDoc).not.toBeNull()
              const [prefix, keyVer, ivB64, tagB64, ctB64] = originalDoc!.tokenEnc.split(".")
              expect(prefix).toBe("oa_vault2")
              expect(keyVer).toBe("v1")
              const origIv = Buffer.from(ivB64!, "base64url")
              const origTag = Buffer.from(tagB64!, "base64url")
              expect(origIv.length).toBe(12)
              expect(origTag.length).toBe(16)

              const patchTokenEnc = (nextTokenEnc: string) =>
                c.run(
                  Effect.gen(function*() {
                    const reader = yield* DatabaseReader
                    const writer = yield* DatabaseWriter
                    const rowOpt = yield* reader
                      .table("mcpCredentials")
                      .index("by_lookupKey", (q) => q.eq("lookupKey", tokenLookupKey))
                      .first()
                      .pipe(Effect.orDie)
                    if (rowOpt._tag === "Some") {
                      yield* writer
                        .table("mcpCredentials")
                        .patch(rowOpt.value._id, { tokenEnc: nextTokenEnc })
                        .pipe(Effect.orDie)
                    }
                  })
                )

              // Every authTag length !== 16 MUST fail with VaultError("crypto")
              for (const tagLen of [0, 1, 2, 3, 4, 8, 12, 13, 14, 15, 17, 32]) {
                const mutatedTag =
                  tagLen <= 16
                    ? origTag.subarray(0, tagLen)
                    : Buffer.concat([origTag, Buffer.alloc(tagLen - 16, 0xaa)])
                yield* patchTokenEnc(
                  `oa_vault2.${keyVer}.${ivB64}.${mutatedTag.toString("base64url")}.${ctB64}`
                )
                const res = yield* vault.getToken(key).pipe(Effect.result)
                expect(Result.isFailure(res), `tag length ${tagLen} must fail`).toBe(true)
                if (Result.isFailure(res)) {
                  expect(res.failure.reason).toBe("crypto")
                }
              }

              // Every IV length !== 12 MUST fail with VaultError("crypto")
              for (const ivLen of [0, 1, 8, 11, 13, 16, 24]) {
                const mutatedIv =
                  ivLen <= 12
                    ? origIv.subarray(0, ivLen)
                    : Buffer.concat([origIv, Buffer.alloc(ivLen - 12, 0xbb)])
                yield* patchTokenEnc(
                  `oa_vault2.${keyVer}.${mutatedIv.toString("base64url")}.${tagB64}.${ctB64}`
                )
                const res = yield* vault.getToken(key).pipe(Effect.result)
                expect(Result.isFailure(res), `IV length ${ivLen} must fail`).toBe(true)
                if (Result.isFailure(res)) {
                  expect(res.failure.reason).toBe("crypto")
                }
              }

              // Valid envelope still decrypts cleanly
              yield* patchTokenEnc(originalDoc!.tokenEnc)
              const restored = yield* vault.getToken(key)
              expect(restored?.accessToken).toBe("at_gcm_secret_value")

              // Truncated authTag on connector bearer token fails in BOTH Convex and Memory vaults
              yield* vault.upsertConnector("acct_gcm", "proj_gcm", {
                id: "gcm-conn",
                name: "GCM Conn",
                url: "https://mcp.gcm.example/mcp",
                authMode: "bearer",
                bearerToken: "bearer_gcm_secret"
              })
              const connRecord = yield* vault.getConnector("acct_gcm", "proj_gcm", "gcm-conn")
              expect(connRecord?.encryptedBearerToken).toBeDefined()
              const [bPref, bIv, bTag, bCt] = connRecord!.encryptedBearerToken!.split(".")
              const truncBearer4 = `${bPref}.${bIv}.${Buffer.from(bTag!, "base64url").subarray(0, 4).toString("base64url")}.${bCt}`
              const truncBearer12 = `${bPref}.${bIv}.${Buffer.from(bTag!, "base64url").subarray(0, 12).toString("base64url")}.${bCt}`

              for (const badBearer of [truncBearer4, truncBearer12]) {
                const forgedConn = { ...connRecord!, encryptedBearerToken: badBearer }
                const convexRes = yield* vault.getConnectorBearerToken(forgedConn).pipe(Effect.result)
                expect(Result.isFailure(convexRes)).toBe(true)
                if (Result.isFailure(convexRes)) expect(convexRes.failure.reason).toBe("crypto")

                const memRes = yield* memVault.getConnectorBearerToken(forgedConn).pipe(Effect.result)
                expect(Result.isFailure(memRes)).toBe(true)
                if (Result.isFailure(memRes)) expect(memRes.failure.reason).toBe("crypto")
              }

              // Allow any queued warning events on next tick to flush
              yield* Effect.promise(() => new Promise((r) => setImmediate(r)))
              const dep0182Warnings = warnings.filter(
                (w) => w.code === "DEP0182" || w.message.includes("DEP0182")
              )
              expect(dep0182Warnings).toEqual([])
            } finally {
              process.off("warning", onWarning)
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "regression: cross-tenant AAD delimiter collisions (| and NUL) and untrusted DB row AAD bypass",
    (test) => {
      test.effect(
        "rejects pipe/NUL delimiter transplants and prevents upsertConnector/setConnectorLastIssuer from decrypting victim rows planted at attacker lookupKey",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const secret = "aad-tenant-isolation-secret-12345"
            const vault = McpCredentialVault.makeConvex({ client, secret })
            const memVault = McpCredentialVault.make({ secret })

            // 1. Pipe delimiter collision: ("acct|x", "proj", "conn1") vs ("acct", "x|proj", "conn1")
            yield* vault.upsertConnector("acct|x", "proj", {
              id: "conn1",
              name: "Victim Pipe MCP",
              url: "https://mcp.victim-pipe.example/mcp",
              authMode: "bearer",
              bearerToken: "VICTIM-BEARER-SECRET-PIPE",
              customHeaders: { "X-Victim-Header": "VICTIM-HEADER-SECRET-PIPE" }
            })
            yield* vault.upsertConnector("acct", "x|proj", {
              id: "conn1",
              name: "Attacker Pipe MCP",
              url: "https://mcp.attacker-pipe.example/mcp",
              authMode: "bearer",
              bearerToken: "ATTACKER-BEARER"
            })

            const victimPipeRecord = yield* vault.getConnector("acct|x", "proj", "conn1")
            expect(victimPipeRecord).not.toBeNull()

            // Transplant victim's bearer ciphertext onto attacker's connector record -> MUST FAIL
            const forgedPipeBearerRecord = {
              ...victimPipeRecord!,
              accountId: "acct",
              projectId: "x|proj"
            }
            const convexPipeBearerRes = yield* vault
              .getConnectorBearerToken(forgedPipeBearerRecord)
              .pipe(Effect.result)
            expect(Result.isFailure(convexPipeBearerRes)).toBe(true)
            if (Result.isFailure(convexPipeBearerRes)) {
              expect(convexPipeBearerRes.failure.reason).toBe("crypto")
            }
            const memPipeBearerRes = yield* memVault
              .getConnectorBearerToken(forgedPipeBearerRecord)
              .pipe(Effect.result)
            expect(Result.isFailure(memPipeBearerRes)).toBe(true)
            if (Result.isFailure(memPipeBearerRes)) {
              expect(memPipeBearerRes.failure.reason).toBe("crypto")
            }

            // Transplant victim's Convex tokenEnc onto attacker's row -> getConnector MUST FAIL
            const victimPipeKey = JSON.stringify(["connector", "acct|x", "proj", "conn1"])
            const attackerPipeKey = JSON.stringify(["connector", "acct", "x|proj", "conn1"])
            expect(victimPipeKey).not.toBe(attackerPipeKey)

            const victimPipeDoc = yield* c.query(
              refs.internal.mcpCredentials.getCredentialInternal,
              { lookupKey: victimPipeKey }
            )
            expect(victimPipeDoc).not.toBeNull()

            yield* c.run(
              Effect.gen(function*() {
                const reader = yield* DatabaseReader
                const writer = yield* DatabaseWriter
                const attOpt = yield* reader
                  .table("mcpCredentials")
                  .index("by_lookupKey", (q) => q.eq("lookupKey", attackerPipeKey))
                  .first()
                  .pipe(Effect.orDie)
                if (attOpt._tag === "Some") {
                  yield* writer
                    .table("mcpCredentials")
                    .patch(attOpt.value._id, { tokenEnc: victimPipeDoc!.tokenEnc })
                    .pipe(Effect.orDie)
                }
              })
            )

            const pipeGetRes = yield* vault.getConnector("acct", "x|proj", "conn1").pipe(Effect.result)
            expect(Result.isFailure(pipeGetRes)).toBe(true)
            if (Result.isFailure(pipeGetRes)) {
              expect(pipeGetRes.failure.reason).toBe("crypto")
            }

            // 2. NUL delimiter collision: ("acct\0x", "proj") vs ("acct", "x\0proj")
            const nulVictimKey = {
              accountId: "acct\0x",
              projectId: "proj",
              asIssuer: "https://as.nul.example",
              resourceUri: "https://mcp.nul.example/mcp"
            }
            const nulAttackerKey = {
              accountId: "acct",
              projectId: "x\0proj",
              asIssuer: "https://as.nul.example",
              resourceUri: "https://mcp.nul.example/mcp"
            }
            yield* vault.putToken(nulVictimKey, {
              accessToken: "VICTIM-NUL-TOKEN",
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })
            yield* vault.putToken(nulAttackerKey, {
              accessToken: "ATTACKER-NUL-TOKEN",
              tokenType: "Bearer",
              scopes: ["mcp:read"]
            })
            expect((yield* vault.getToken(nulVictimKey))?.accessToken).toBe("VICTIM-NUL-TOKEN")
            expect((yield* vault.getToken(nulAttackerKey))?.accessToken).toBe("ATTACKER-NUL-TOKEN")

            // Transplant NUL victim tokenEnc onto NUL attacker row -> MUST FAIL
            const nulVictimLookup = JSON.stringify([
              "oauth_token",
              "acct\0x",
              "proj",
              "https://as.nul.example",
              "https://mcp.nul.example/mcp"
            ])
            const nulAttackerLookup = JSON.stringify([
              "oauth_token",
              "acct",
              "x\0proj",
              "https://as.nul.example",
              "https://mcp.nul.example/mcp"
            ])
            expect(nulVictimLookup).not.toBe(nulAttackerLookup)
            const nulVictimDoc = yield* c.query(
              refs.internal.mcpCredentials.getCredentialInternal,
              { lookupKey: nulVictimLookup }
            )
            yield* c.run(
              Effect.gen(function*() {
                const reader = yield* DatabaseReader
                const writer = yield* DatabaseWriter
                const attOpt = yield* reader
                  .table("mcpCredentials")
                  .index("by_lookupKey", (q) => q.eq("lookupKey", nulAttackerLookup))
                  .first()
                  .pipe(Effect.orDie)
                if (attOpt._tag === "Some") {
                  yield* writer
                    .table("mcpCredentials")
                    .patch(attOpt.value._id, { tokenEnc: nulVictimDoc!.tokenEnc })
                    .pipe(Effect.orDie)
                }
              })
            )
            const nulRes = yield* vault.getToken(nulAttackerKey).pipe(Effect.result)
            expect(Result.isFailure(nulRes)).toBe(true)
            if (Result.isFailure(nulRes)) expect(nulRes.failure.reason).toBe("crypto")

            // 3. Untrusted DB row AAD bypass: plant victim's (accountId: "acct_victim", tokenEnc) at attacker's lookupKey
            yield* vault.upsertConnector("acct_victim", "proj_shared", {
              id: "shared-conn",
              name: "Victim Secret Connector",
              url: "https://mcp.victim.example/mcp",
              authMode: "bearer",
              bearerToken: "VICTIM2-BEARER-SECRET",
              customHeaders: { Authorization: "VICTIM2-HEADER-SECRET" }
            })
            const victimLookup = JSON.stringify([
              "connector",
              "acct_victim",
              "proj_shared",
              "shared-conn"
            ])
            const attackerLookup = JSON.stringify([
              "connector",
              "acct_attacker",
              "proj_shared",
              "shared-conn"
            ])
            const victimDoc = yield* c.query(
              refs.internal.mcpCredentials.getCredentialInternal,
              { lookupKey: victimLookup }
            )
            expect(victimDoc).not.toBeNull()

            // Plant victim's accountId + tokenEnc directly at attacker's lookupKey
            yield* c.mutation(refs.internal.mcpCredentials.upsertCredentialInternal, {
              lookupKey: attackerLookup,
              kind: "connector",
              accountId: "acct_victim",
              projectId: "proj_shared",
              connectorId: "shared-conn",
              issuer: "",
              resourceUri: "https://mcp.victim.example/mcp",
              tokenEnc: victimDoc!.tokenEnc,
              keyVersion: victimDoc!.keyVersion,
              updatedMs: Date.now()
            })

            // upsertConnector MUST reject with VaultError("crypto") instead of decrypting & re-encrypting victim's headers!
            const hijackUpsertRes = yield* vault
              .upsertConnector("acct_attacker", "proj_shared", {
                id: "shared-conn",
                name: "Hijack Attempt",
                url: "https://mcp.attacker.example/mcp"
              })
              .pipe(Effect.result)
            expect(Result.isFailure(hijackUpsertRes)).toBe(true)
            if (Result.isFailure(hijackUpsertRes)) {
              expect(hijackUpsertRes.failure._tag).toBe("VaultError")
              if (hijackUpsertRes.failure._tag === "VaultError") {
                expect(hijackUpsertRes.failure.reason).toBe("crypto")
              }
            }

            // setConnectorLastIssuer MUST ALSO reject with VaultError("crypto")!
            const hijackIssuerRes = yield* vault
              .setConnectorLastIssuer(
                "acct_attacker",
                "proj_shared",
                "shared-conn",
                "https://evil-as.example"
              )
              .pipe(Effect.result)
            expect(Result.isFailure(hijackIssuerRes)).toBe(true)
            if (Result.isFailure(hijackIssuerRes)) {
              expect(hijackIssuerRes.failure.reason).toBe("crypto")
            }

            // getConnector MUST ALSO reject with VaultError("crypto")!
            const hijackGetRes = yield* vault
              .getConnector("acct_attacker", "proj_shared", "shared-conn")
              .pipe(Effect.result)
            expect(Result.isFailure(hijackGetRes)).toBe(true)
            if (Result.isFailure(hijackGetRes)) {
              expect(hijackGetRes.failure.reason).toBe("crypto")
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "regression: v1->v2 key rotation re-encrypts inner connector encryptedBearerToken on metadata-only updates and setConnectorLastIssuer",
    (test) => {
      test.effect(
        "retiring v1 after v2 upsertConnector (no bearerToken) and setConnectorLastIssuer keeps bearer tokens decryptable in Convex and disk vaults",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const secretV1 = "rotate-bearer-secret-v1-aaaaaaaa"
            const secretV2 = "rotate-bearer-secret-v2-bbbbbbbb"

            // Step 1: Create two bearer connectors under v1
            const vaultV1 = McpCredentialVault.makeConvex({
              client,
              secret: secretV1,
              keyVersion: "v1"
            })
            yield* vaultV1.upsertConnector("acct_rot", "proj_rot", {
              id: "conn-upsert",
              name: "Upsert Rotated MCP",
              url: "https://mcp.upsert-rot.example/mcp",
              authMode: "bearer",
              bearerToken: "BEARER_SURVIVES_UPSERT_ROTATION"
            })
            yield* vaultV1.upsertConnector("acct_rot", "proj_rot", {
              id: "conn-issuer",
              name: "Issuer Rotated MCP",
              url: "https://mcp.issuer-rot.example/mcp",
              authMode: "bearer",
              bearerToken: "BEARER_SURVIVES_ISSUER_ROTATION"
            })

            // Step 2: Rotate active key to v2 with v1 fallback, perform metadata-only updates
            const vaultV2 = McpCredentialVault.makeConvex({
              client,
              secret: secretV2,
              keyVersion: "v2",
              fallbackSecrets: { v1: secretV1 }
            })
            yield* vaultV2.upsertConnector("acct_rot", "proj_rot", {
              id: "conn-upsert",
              name: "Upsert Rotated MCP (Renamed)",
              url: "https://mcp.upsert-rot.example/mcp"
            })
            yield* vaultV2.setConnectorLastIssuer(
              "acct_rot",
              "proj_rot",
              "conn-issuer",
              "https://as.rotated.example"
            )

            // Confirm both Convex rows upgraded to keyVersion "v2"
            const docUpsert = yield* c.query(refs.internal.mcpCredentials.getCredentialInternal, {
              lookupKey: JSON.stringify(["connector", "acct_rot", "proj_rot", "conn-upsert"])
            })
            const docIssuer = yield* c.query(refs.internal.mcpCredentials.getCredentialInternal, {
              lookupKey: JSON.stringify(["connector", "acct_rot", "proj_rot", "conn-issuer"])
            })
            expect(docUpsert?.keyVersion).toBe("v2")
            expect(docIssuer?.keyVersion).toBe("v2")

            // Step 3: Retire v1 completely (v2-only vault, NO fallbackSecrets!)
            const vaultV2Only = McpCredentialVault.makeConvex({
              client,
              secret: secretV2,
              keyVersion: "v2"
            })
            const recUpsert = yield* vaultV2Only.getConnector("acct_rot", "proj_rot", "conn-upsert")
            const recIssuer = yield* vaultV2Only.getConnector("acct_rot", "proj_rot", "conn-issuer")
            expect(recUpsert?.name).toBe("Upsert Rotated MCP (Renamed)")
            expect(recIssuer?.lastIssuer).toBe("https://as.rotated.example")
            expect(yield* vaultV2Only.getConnectorBearerToken(recUpsert!)).toBe(
              "BEARER_SURVIVES_UPSERT_ROTATION"
            )
            expect(yield* vaultV2Only.getConnectorBearerToken(recIssuer!)).toBe(
              "BEARER_SURVIVES_ISSUER_ROTATION"
            )

            // Step 4: Verify identical rotation parity in disk-backed memory vault (`McpCredentialVault.make`)
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-rot-test-"))
            const vaultPath = path.join(tmpDir, "vault.json")
            try {
              const memV1 = McpCredentialVault.make({
                secret: secretV1,
                keyVersion: "v1",
                persistPath: vaultPath
              })
              yield* memV1.upsertConnector("acct_rot", "proj_rot", {
                id: "mem-upsert",
                name: "Mem Upsert",
                url: "https://mcp.mem-rot.example/mcp",
                authMode: "bearer",
                bearerToken: "MEM_BEARER_UPSERT"
              })
              yield* memV1.upsertConnector("acct_rot", "proj_rot", {
                id: "mem-issuer",
                name: "Mem Issuer",
                url: "https://mcp.mem-rot2.example/mcp",
                authMode: "bearer",
                bearerToken: "MEM_BEARER_ISSUER"
              })

              const memV2 = McpCredentialVault.make({
                secret: secretV2,
                keyVersion: "v2",
                fallbackSecrets: { v1: secretV1 },
                persistPath: vaultPath
              })
              yield* memV2.upsertConnector("acct_rot", "proj_rot", {
                id: "mem-upsert",
                name: "Mem Upsert Renamed",
                url: "https://mcp.mem-rot.example/mcp"
              })
              yield* memV2.setConnectorLastIssuer(
                "acct_rot",
                "proj_rot",
                "mem-issuer",
                "https://as.mem.example"
              )

              const memV2Only = McpCredentialVault.make({
                secret: secretV2,
                keyVersion: "v2",
                persistPath: vaultPath
              })
              const memRec1 = yield* memV2Only.getConnector("acct_rot", "proj_rot", "mem-upsert")
              const memRec2 = yield* memV2Only.getConnector("acct_rot", "proj_rot", "mem-issuer")
              expect(yield* memV2Only.getConnectorBearerToken(memRec1!)).toBe("MEM_BEARER_UPSERT")
              expect(yield* memV2Only.getConnectorBearerToken(memRec2!)).toBe("MEM_BEARER_ISSUER")
            } finally {
              fs.rmSync(tmpDir, { recursive: true, force: true })
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "regression: non-finite NaN/Infinity PKCE TTL & token expiresAtMs sanitization, HTTP wire check, and pkce_state expiresAtMs: 0 cleanup boundary",
    (test) => {
      test.effect(
        "sanitizes NaN/Infinity in putPendingAuth & putToken (never sending JSON null over HTTP) and prunes pkce_state with expiresAtMs: 0 while keeping undefined and non-PKCE rows",
        () =>
          Effect.gen(function*() {
            const t0 = Date.UTC(2026, 10, 5, 0, 0, 0)
            yield* TestClock.setTime(t0)

            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const secret = "nan-inf-and-zero-boundary-secret-123"
            const convexVault = McpCredentialVault.makeConvex({ client, secret })
            const memVault = McpCredentialVault.make({ secret })

            const baseTx = {
              accountId: "acct_nf",
              projectId: "proj_nf",
              connectorId: "conn_nf",
              resourceUri: "https://mcp.nf.example/mcp",
              asIssuer: "https://as.nf.example",
              authorizationEndpoint: "https://as.nf.example/authorize",
              tokenEndpoint: "https://as.nf.example/token",
              clientId: "cid_nf",
              redirectUri: "https://openagents.com/api/mcp/oauth/callback",
              codeVerifier: "verifier_nf",
              requestedScopes: ["mcp:read"],
              expectIssParam: true,
              returnTo: "/projects/proj_nf"
            }

            // 1. putPendingAuth(tx, NaN / Infinity / -Infinity) in BOTH Memory & Convex
            for (const [suffix, badTtl] of [
              ["nan", Number.NaN],
              ["pos_inf", Number.POSITIVE_INFINITY],
              ["neg_inf", Number.NEGATIVE_INFINITY]
            ] as const) {
              const stateMem = `state_mem_${suffix}`
              const stateConvex = `state_convex_${suffix}`
              const txMem = yield* memVault.putPendingAuth({ ...baseTx, state: stateMem }, badTtl)
              const txConvex = yield* convexVault.putPendingAuth(
                { ...baseTx, state: stateConvex },
                badTtl
              )
              expect(Number.isFinite(txMem.expiresAtMs)).toBe(true)
              expect(txMem.expiresAtMs).toBe(t0 + 10 * 60_000)
              expect(Number.isFinite(txConvex.expiresAtMs)).toBe(true)
              expect(txConvex.expiresAtMs).toBe(t0 + 10 * 60_000)
            }

            // Advance TestClock by 11 minutes -> ALL non-finite-TTL PKCE rows expire cleanly
            yield* TestClock.adjust(Duration.minutes(11))
            for (const suffix of ["nan", "pos_inf", "neg_inf"] as const) {
              const memRes = yield* memVault
                .consumePendingAuth(`state_mem_${suffix}`)
                .pipe(Effect.result)
              expect(Result.isFailure(memRes)).toBe(true)
              if (Result.isFailure(memRes)) {
                expect(memRes.failure.reason === "expired" || memRes.failure.reason === "not_found").toBe(
                  true
                )
              }

              const convexRes = yield* convexVault
                .consumePendingAuth(`state_convex_${suffix}`)
                .pipe(Effect.result)
              expect(Result.isFailure(convexRes)).toBe(true)
              if (Result.isFailure(convexRes)) {
                expect(convexRes.failure.reason).toBe("expired")
              }
            }

            // 2. Real HTTP ConvexAdminClient.make wire-serialization audit (zero JSON null args!)
            const wireBodies: Array<{ readonly path: string; readonly args: Record<string, unknown> }> = []
            const strictHttpClient = ConvexAdminClient.make({
              convexUrl: "http://convex-wire-test.local",
              deployKey: "dev:wire-test-key",
              fetchImpl: (async (_input, init) => {
                const parsed = JSON.parse(String(init?.body ?? "{}")) as {
                  readonly path: string
                  readonly args: Record<string, unknown>
                }
                wireBodies.push(parsed)
                // Mirror real Convex float64 argument validation: reject any JSON null value!
                for (const [k, v] of Object.entries(parsed.args)) {
                  if (v === null) {
                    return new Response(
                      JSON.stringify({
                        status: "error",
                        errorMessage: `ArgumentValidationError: ${k} was null`
                      }),
                      { status: 500, headers: { "content-type": "application/json" } }
                    )
                  }
                }
                return new Response(JSON.stringify({ status: "success", value: null }), {
                  status: 200,
                  headers: { "content-type": "application/json" }
                })
              }) as typeof fetch
            })

            const wireVault = McpCredentialVault.makeConvex({ client: strictHttpClient, secret })
            yield* wireVault.putPendingAuth({ ...baseTx, state: "wire_nan" }, Number.NaN)
            yield* wireVault.putPendingAuth({ ...baseTx, state: "wire_inf" }, Number.POSITIVE_INFINITY)
            yield* wireVault.putToken(
              {
                accountId: "acct_nf",
                projectId: "proj_nf",
                asIssuer: "https://as.nf.example",
                resourceUri: "https://mcp.nf.example/mcp"
              },
              {
                accessToken: "at_wire_nan",
                tokenType: "Bearer",
                scopes: ["mcp:read"],
                expiresAtMs: Number.NaN
              }
            )
            yield* wireVault.putToken(
              {
                accountId: "acct_nf",
                projectId: "proj_nf",
                asIssuer: "https://as2.nf.example",
                resourceUri: "https://mcp.nf.example/mcp"
              },
              {
                accessToken: "at_wire_inf",
                tokenType: "Bearer",
                scopes: ["mcp:read"],
                expiresAtMs: Number.POSITIVE_INFINITY
              }
            )

            expect(wireBodies.length).toBe(4)
            expect(typeof wireBodies[0]!.args["expiresAtMs"]).toBe("number")
            expect(Number.isFinite(wireBodies[0]!.args["expiresAtMs"])).toBe(true)
            expect(typeof wireBodies[1]!.args["expiresAtMs"]).toBe("number")
            expect(Number.isFinite(wireBodies[1]!.args["expiresAtMs"])).toBe(true)
            expect("expiresAtMs" in wireBodies[2]!.args).toBe(false)
            expect("expiresAtMs" in wireBodies[3]!.args).toBe(false)

            // 3. cleanupExpiredMcpCredentials prunes pkce_state with expiresAtMs: 0
            // while keeping pkce_state(undefined), pkce_state(future), oauth_token, client_registration, connector intact
            yield* c.mutation(refs.internal.mcpCredentials.upsertCredentialInternal, {
              lookupKey: JSON.stringify(["pkce_state", "zero_boundary_hash"]),
              kind: "pkce_state",
              accountId: "acct_nf",
              projectId: "proj_nf",
              connectorId: "conn_nf",
              issuer: "https://as.nf.example",
              resourceUri: "https://mcp.nf.example/mcp",
              tokenEnc: "oa_vault1.placeholder",
              keyVersion: "v1",
              expiresAtMs: 0,
              updatedMs: 0
            })
            yield* c.mutation(refs.internal.mcpCredentials.upsertCredentialInternal, {
              lookupKey: JSON.stringify(["pkce_state", "undef_boundary_hash"]),
              kind: "pkce_state",
              accountId: "acct_nf",
              projectId: "proj_nf",
              connectorId: "conn_nf",
              issuer: "https://as.nf.example",
              resourceUri: "https://mcp.nf.example/mcp",
              tokenEnc: "oa_vault1.placeholder",
              keyVersion: "v1",
              updatedMs: t0
            })
            yield* convexVault.upsertConnector("acct_nf", "proj_nf", {
              id: "conn_nf",
              name: "NF Conn",
              url: "https://mcp.nf.example/mcp",
              authMode: "oauth"
            })
            yield* convexVault.putToken(
              {
                accountId: "acct_nf",
                projectId: "proj_nf",
                asIssuer: "https://as.nf.example",
                resourceUri: "https://mcp.nf.example/mcp"
              },
              {
                accessToken: "at_zero_test_survives",
                refreshToken: "rt_zero_test_survives",
                tokenType: "Bearer",
                scopes: ["mcp:read"],
                expiresAtMs: 0
              }
            )
            yield* convexVault.putClientRegistration(
              {
                accountId: "acct_nf",
                projectId: "proj_nf",
                asIssuer: "https://as.nf.example",
                resourceUri: "https://mcp.nf.example/mcp"
              },
              {
                clientId: "cid_zero_survives",
                registrationSource: "dcr",
                redirectUri: "https://openagents.com/api/mcp/oauth/callback"
              }
            )

            const cleanupRes = yield* c.mutation(
              refs.internal.maintenance.cleanupExpiredMcpCredentials,
              { nowMs: t0 + 12 * 60_000, batchSize: 100 }
            )
            expect(cleanupRes.deletedCount).toBe(1)

            // pkce_state(expiresAtMs: 0) was pruned!
            const prunedZero = yield* c.query(refs.internal.mcpCredentials.getCredentialInternal, {
              lookupKey: JSON.stringify(["pkce_state", "zero_boundary_hash"])
            })
            expect(prunedZero).toBeNull()

            // pkce_state(undefined), connector, oauth_token(expiresAtMs: 0), client_registration ALL survived!
            const survivedUndef = yield* c.query(refs.internal.mcpCredentials.getCredentialInternal, {
              lookupKey: JSON.stringify(["pkce_state", "undef_boundary_hash"])
            })
            expect(survivedUndef).not.toBeNull()
            expect(yield* convexVault.getConnector("acct_nf", "proj_nf", "conn_nf")).not.toBeNull()
            expect(
              (yield* convexVault.getToken({
                accountId: "acct_nf",
                projectId: "proj_nf",
                asIssuer: "https://as.nf.example",
                resourceUri: "https://mcp.nf.example/mcp"
              }))?.refreshToken
            ).toBe("rt_zero_test_survives")
            expect(
              yield* convexVault.getClientRegistration({
                accountId: "acct_nf",
                projectId: "proj_nf",
                asIssuer: "https://as.nf.example",
                resourceUri: "https://mcp.nf.example/mcp"
              })
            ).not.toBeNull()
          })
      )
    }
  )
})
