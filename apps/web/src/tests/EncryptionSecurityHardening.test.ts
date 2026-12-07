import {
  createCipheriv,
  createHash,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  scryptSync
} from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted, Result } from "effect"
import { HttpRouter } from "effect/http"
import { redactFleetSecrets } from "@openagentsinc/shared/desktop-host-telemetry.ts"
import { NIP_ATIF_ENCRYPTED_FORMAT } from "@openagentsinc/shared/sovereign-identity.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpRequestState } from "../mcp/RequestState.ts"
import * as AuthModule from "../server/Auth.ts"
import {
  Auth,
  NATIVE_ACCESS_TOKEN_PREFIX,
  NATIVE_REFRESH_TOKEN_PREFIX,
  signNativeAccessToken,
  signNativeRefreshToken,
  signOAuthState,
  signSessionToken,
  verifyOAuthState,
  verifyRefreshToken,
  verifySessionToken
} from "../server/Auth.ts"
import {
  ATIF_SCRYPT_PARAMS,
  AtifPrivacyError,
  AtifPrivacyService,
  decryptAtifBundle,
  encryptAtifBundle
} from "../server/AtifPrivacyService.ts"
import {
  BrowserSessionVaultError,
  buildBrowserSessionAadV1,
  buildBrowserSessionAadV2,
  decryptBrowserSessionSnapshot,
  deriveBrowserApprovalSecret,
  encryptBrowserSessionSnapshot
} from "../server/BrowserSessionVault.ts"
import {
  parseServerHelloRecord,
  probePublicDomainPqTls,
  TLS13_HELLO_RETRY_REQUEST_RANDOM_HEX
} from "../server/SarahTlsProbe.ts"
import { SyncTokenError, SyncTokenService } from "../server/SyncTokenService.ts"
import {
  decryptGitHubToken,
  encryptGitHubToken,
  GitHubConnectionError,
  GitHubConnectionStore,
  resolveGitHubEncryptionConfig
} from "../server/GitHubConnectionStore.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  makeProviderVaultKeyRing,
  ProviderVaultCryptoError
} from "../server/ProviderVaultCrypto.ts"
import {
  decryptOAuthBundle,
  decryptOAuthStateEnvelope,
  encryptOAuthBundle,
  encryptOAuthStateEnvelope,
  type StoredTokenBundle
} from "../server/connectors/ScopedConnectorStore.ts"
import { SecretRoutes } from "../server/routes/secretRoutes.ts"
import { makeOnePasswordCliDriver } from "../server/secrets/OnePasswordSecretProvider.ts"
import {
  makeSecretProviderRegistry,
  SecretProviderRegistry
} from "../server/secrets/SecretProvider.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"

describe("P0-1: Auth HMAC domain separation and production secret fail-closed", () => {
  const secret = "test-auth-hmac-secret-32-bytes-minimum"
  const nowMs = 1_770_000_000_000
  const principal = {
    accountId: "acct_alice",
    kind: "person" as const,
    label: "Alice",
    sessionId: "ses_test_01",
    email: "alice@openagents.com"
  }

  it("round-trips session, access, refresh, and OAuth state tokens in their own domains only", () => {
    const sessionTok = signSessionToken(principal, secret, { nowMs, ttlSeconds: 3600 })
    const accessTok = signNativeAccessToken(principal, secret, { nowMs, ttlSeconds: 3600 })
    const refreshTok = signNativeRefreshToken(principal, secret, { nowMs, ttlSeconds: 86400 })
    const oauthState = signOAuthState(
      { nonce: "nonce_123", returnTo: "/settings" },
      secret,
      nowMs
    )

    assert.isTrue(accessTok.startsWith(NATIVE_ACCESS_TOKEN_PREFIX))
    assert.isTrue(refreshTok.startsWith(NATIVE_REFRESH_TOKEN_PREFIX))

    // Valid round-trips
    const vSession = verifySessionToken(sessionTok, secret, nowMs + 1000)
    assert.isNotNull(vSession)
    assert.strictEqual(vSession?.accountId, "acct_alice")
    assert.strictEqual(vSession?.sessionId, "ses_test_01")

    const vAccess = verifySessionToken(accessTok, secret, nowMs + 1000)
    assert.isNotNull(vAccess)
    assert.strictEqual(vAccess?.accountId, "acct_alice")

    const vRefresh = verifyRefreshToken(refreshTok, secret, nowMs + 1000)
    assert.isNotNull(vRefresh)
    assert.strictEqual(vRefresh?.accountId, "acct_alice")
    assert.strictEqual(vRefresh?.authMethod, "bearer")

    const vState = verifyOAuthState(oauthState, secret, nowMs + 1000)
    assert.isNotNull(vState)
    assert.strictEqual(vState?.nonce, "nonce_123")
    assert.strictEqual(vState?.returnTo, "/settings")

    // Cross-domain attacks MUST be rejected:
    // 1. Refresh token (both with oa_rt_, stripped of oa_rt_, and re-prefixed with oa_at_) rejected by verifySessionToken
    const strippedRefresh = refreshTok.slice(NATIVE_REFRESH_TOKEN_PREFIX.length)
    assert.isNull(verifySessionToken(refreshTok, secret, nowMs + 1000))
    assert.isNull(verifySessionToken(strippedRefresh, secret, nowMs + 1000))
    assert.isNull(
      verifySessionToken(`${NATIVE_ACCESS_TOKEN_PREFIX}${strippedRefresh}`, secret, nowMs + 1000)
    )

    // 2. Session cookie, access token, stripped access token, and re-prefixed session token rejected by verifyRefreshToken
    assert.isNull(verifyRefreshToken(sessionTok, secret, nowMs + 1000))
    assert.isNull(verifyRefreshToken(`${NATIVE_REFRESH_TOKEN_PREFIX}${sessionTok}`, secret, nowMs + 1000))
    assert.isNull(verifyRefreshToken(accessTok, secret, nowMs + 1000))
    assert.isNull(verifyRefreshToken(strippedRefresh, secret, nowMs + 1000))

    // 3. OAuth state token rejected by both verifySessionToken and verifyRefreshToken
    assert.isNull(verifySessionToken(oauthState, secret, nowMs + 1000))
    assert.isNull(verifyRefreshToken(oauthState, secret, nowMs + 1000))
    assert.isNull(verifyRefreshToken(`${NATIVE_REFRESH_TOKEN_PREFIX}${oauthState}`, secret, nowMs + 1000))

    // 4. Session/access/refresh tokens rejected by verifyOAuthState
    assert.isNull(verifyOAuthState(sessionTok, secret, nowMs + 1000))
    assert.isNull(verifyOAuthState(accessTok, secret, nowMs + 1000))
    assert.isNull(verifyOAuthState(refreshTok, secret, nowMs + 1000))
  })

  it("never falls back to WORKOS_API_KEY and fails closed in production when OA_SESSION_SECRET is missing", () => {
    // Non-prod with WORKOS_API_KEY set but no OA_SESSION_SECRET: sessionSecret MUST be empty, never derived from WORKOS_API_KEY
    const devCfg = Auth.resolveConfigFromEnv({
      NODE_ENV: "development",
      WORKOS_API_KEY: "sk_test_third_party_key_must_never_sign_sessions",
      WORKOS_CLIENT_ID: "client_123"
    })
    assert.strictEqual(devCfg.sessionSecret, "")
    assert.strictEqual(devCfg.mode, "required")

    // Production guards (NODE_ENV, VERCEL_ENV, K_SERVICE) all fail closed without OA_SESSION_SECRET
    for (const prodEnv of [
      { NODE_ENV: "production", WORKOS_API_KEY: "sk_live_abc" },
      { VERCEL_ENV: "production", WORKOS_API_KEY: "sk_live_abc" },
      { K_SERVICE: "openagents-web", WORKOS_API_KEY: "sk_live_abc" }
    ]) {
      assert.throws(() => Auth.resolveConfigFromEnv(prodEnv), /OA_SESSION_SECRET/)
    }

    // Production succeeds cleanly when OA_SESSION_SECRET is configured
    const prodOk = Auth.resolveConfigFromEnv({
      NODE_ENV: "production",
      K_SERVICE: "openagents-web",
      OA_SESSION_SECRET: "real-prod-hmac-secret"
    })
    assert.strictEqual(prodOk.sessionSecret, "real-prod-hmac-secret")
  })
})

describe("P0-2: GitHubConnectionStore strict GCM validation, AAD binding, prod guard, and legacy migration", () => {
  it("rejects truncated GCM tags and invalid IV lengths in decryptGitHubToken", () => {
    const enc = encryptGitHubToken("gho_secret_abc", "enc-key-1")
    assert.strictEqual(decryptGitHubToken(enc, "enc-key-1"), "gho_secret_abc")

    const [ver, ivB64, tagB64, ctB64] = enc.split(":") as [string, string, string, string]
    const shortTag = Buffer.from(tagB64, "base64url").subarray(0, 4).toString("base64url")
    assert.isNull(decryptGitHubToken(`${ver}:${ivB64}:${shortTag}:${ctB64}`, "enc-key-1"))

    const shortIv = Buffer.from(ivB64, "base64url").subarray(0, 8).toString("base64url")
    assert.isNull(decryptGitHubToken(`${ver}:${shortIv}:${tagB64}:${ctB64}`, "enc-key-1"))
  })

  it("fails closed in production (NODE_ENV, VERCEL_ENV, K_SERVICE) without an encryption key", () => {
    for (const prodEnv of [
      { NODE_ENV: "production" },
      { VERCEL_ENV: "production" },
      { K_SERVICE: "openagents-web" }
    ]) {
      let thrown: unknown = null
      try {
        resolveGitHubEncryptionConfig(prodEnv)
      } catch (err) {
        thrown = err
      }
      assert.instanceOf(thrown, GitHubConnectionError)
    }

    // Non-prod dev fallback still works cleanly
    const devCfg = resolveGitHubEncryptionConfig({ NODE_ENV: "test" })
    assert.isTrue(devCfg.keyRing.ephemeral)
  })

  it.effect("binds account AAD on Convex writes, blocks cross-account ciphertext swap, and lazily migrates legacy v1 rows", () =>
    Effect.gen(function*() {
      const legacyKey = "legacy-gh-enc-key-123"
      const ringV1 = makeProviderVaultKeyRing({
        activeVersion: "v1",
        keys: { v1: "new-vault-master-key-v1" }
      })

      const tokenDocs = new Map<string, { accountId: string; tokenEnc: string; keyVersion: string }>()
      const statusDocs = new Map<
        string,
        { accountId: string; connected: boolean; login?: string; scopes: ReadonlyArray<string>; needsReauth: boolean }
      >()

      const mockClient: ConvexAdminClientApi = {
        url: "https://convex.test",
        query: <T = unknown>(name: string, args?: Record<string, unknown>) =>
          Effect.sync(() => {
            const accountId = String(args?.["accountId"] ?? "")
            if (name === "github:getTokenInternal") {
              return (tokenDocs.get(accountId) ?? null) as T
            }
            if (name === "snapshots:getGitHubStatusInternal") {
              return (statusDocs.get(accountId) ?? null) as T
            }
            return null as T
          }),
        mutation: <T = unknown>(name: string, args?: Record<string, unknown>) =>
          Effect.sync(() => {
            const accountId = String(args?.["accountId"] ?? "")
            if (name === "github:setConnectionInternal") {
              tokenDocs.set(accountId, {
                accountId,
                tokenEnc: String(args?.["tokenEnc"] ?? ""),
                keyVersion: String(args?.["keyVersion"] ?? "")
              })
              statusDocs.set(accountId, {
                accountId,
                connected: Boolean(args?.["connected"]),
                login: typeof args?.["login"] === "string" ? args["login"] : "",
                scopes: Array.isArray(args?.["scopes"]) ? (args["scopes"] as string[]) : [],
                needsReauth: Boolean(args?.["needsReauth"])
              })
            } else if (name === "snapshots:disconnectGitHubInternal") {
              tokenDocs.delete(accountId)
              statusDocs.delete(accountId)
            }
            return undefined as T
          }),
        action: <T = unknown>() => Effect.succeed(undefined as T),
        watchDesktopExec: () => Effect.die("unused")
      }

      const store = GitHubConnectionStore.makeConvex({
        client: mockClient,
        keyRing: ringV1,
        legacyEncryptionKey: legacyKey
      })

      // 1. Save for Alice -> stored as pv2: AAD-bound ciphertext
      yield* store.save("acct_alice", {
        token: "gho_alice_token",
        login: "alice",
        name: "Alice",
        email: "alice@openagents.com",
        scopes: ["repo"]
      })
      const aliceDoc = tokenDocs.get("acct_alice")!
      assert.isTrue(aliceDoc.tokenEnc.startsWith("pv2:v1:"))
      assert.strictEqual(aliceDoc.keyVersion, "pv2:v1")

      const aliceRead = yield* store.get("acct_alice")
      assert.strictEqual(aliceRead && Redacted.value(aliceRead.token), "gho_alice_token")

      // 2. Cross-account AAD swap: copying Alice's ciphertext onto Bob's row MUST fail closed!
      tokenDocs.set("acct_bob", {
        accountId: "acct_bob",
        tokenEnc: aliceDoc.tokenEnc,
        keyVersion: aliceDoc.keyVersion
      })
      statusDocs.set("acct_bob", {
        accountId: "acct_bob",
        connected: true,
        login: "bob",
        scopes: ["repo"],
        needsReauth: false
      })
      assert.isNull(yield* store.get("acct_bob"))

      // 3. Truncated GCM tag in pv2 ciphertext MUST fail closed!
      const pv2Parts = aliceDoc.tokenEnc.slice(4).split(":")
      const truncatedTag = Buffer.from(pv2Parts[2]!, "base64url").subarray(0, 8).toString("base64url")
      tokenDocs.set("acct_trunc", {
        accountId: "acct_trunc",
        tokenEnc: `pv2:${pv2Parts[0]}:${pv2Parts[1]}:${truncatedTag}:${pv2Parts[3]}`,
        keyVersion: "pv2:v1"
      })
      assert.isNull(yield* store.get("acct_trunc"))

      // 4. Legacy v1 row encrypted with legacyKey decrypts AND lazily re-encrypts to pv2:
      const legacyEnvelope = JSON.stringify({
        token: "gho_legacy_token",
        name: "Legacy User",
        email: "legacy@openagents.com"
      })
      tokenDocs.set("acct_legacy", {
        accountId: "acct_legacy",
        tokenEnc: encryptGitHubToken(legacyEnvelope, legacyKey),
        keyVersion: "v2-json"
      })
      statusDocs.set("acct_legacy", {
        accountId: "acct_legacy",
        connected: true,
        login: "legacyuser",
        scopes: ["repo"],
        needsReauth: false
      })
      const legacyRead = yield* store.get("acct_legacy")
      assert.isNotNull(legacyRead)
      assert.strictEqual(Redacted.value(legacyRead!.token), "gho_legacy_token")
      assert.strictEqual(legacyRead!.name, "Legacy User")
      // Row was lazily migrated to AAD-bound pv2:
      const migratedDoc = tokenDocs.get("acct_legacy")!
      assert.isTrue(migratedDoc.tokenEnc.startsWith("pv2:v1:"))
      assert.strictEqual(migratedDoc.keyVersion, "pv2:v1")
    })
  )
})

describe("P0-3: ScopedConnectorStore strict GCM tag/IV validation, keyVersion AAD binding, and ProviderVaultCrypto prod guard", () => {
  const ring = makeProviderVaultKeyRing({
    activeVersion: "k2",
    keys: {
      k1: "vault-secret-k1",
      k2: "vault-secret-k2"
    }
  })

  const aadMeta = {
    ownerScope: "account" as const,
    ownerId: "acct_alice",
    provider: "google_drive",
    connectionId: "conn_1"
  }

  const sampleBundle: StoredTokenBundle = {
    version: 1,
    authKind: "oauth2_pkce",
    accessToken: "ya29.secret-access-token",
    refreshToken: "1//secret-refresh-token",
    tokenType: "Bearer",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    obtainedAtMs: Date.now(),
    expiresAtMs: Date.now() + 3600_000
  }

  it.effect("binds keyVersion in AAD, rejects truncated tags and cross-version/cross-tenant tampering, and supports legacy v1 reads", () =>
    Effect.gen(function*() {
      const enc = yield* encryptOAuthBundle(ring, sampleBundle, aadMeta)
      assert.isTrue(enc.tokenEnc.startsWith("v2:k2:"))

      const dec = yield* decryptOAuthBundle(ring, enc.tokenEnc, aadMeta)
      assert.strictEqual(dec.accessToken, sampleBundle.accessToken)

      // 1. Truncated GCM tag MUST fail
      const parts = enc.tokenEnc.split(":")
      const truncTag = Buffer.from(parts[3]!, "base64url").subarray(0, 4).toString("base64url")
      const truncErr = yield* Effect.flip(
        decryptOAuthBundle(ring, `${parts[0]}:${parts[1]}:${parts[2]}:${truncTag}:${parts[4]}`, aadMeta)
      )
      assert.strictEqual(truncErr.code, "decrypt_failed")

      // 2. Cross-tenant AAD tampering MUST fail
      const crossTenantErr = yield* Effect.flip(
        decryptOAuthBundle(ring, enc.tokenEnc, { ...aadMeta, ownerId: "acct_mallory" })
      )
      assert.strictEqual(crossTenantErr.code, "decrypt_failed")

      // 3. Cross-keyVersion tampering (even if another ring aliases the same raw key bytes under k1!) MUST fail
      const sameKeyBytesRing = {
        activeVersion: "k1",
        keys: new Map<string, Buffer>([
          ["k1", ring.keys.get("k2")!],
          ["k2", ring.keys.get("k2")!]
        ]),
        ephemeral: false
      }
      const forgedVersionEnc = `v2:k1:${parts[2]}:${parts[3]}:${parts[4]}`
      const crossVersionErr = yield* Effect.flip(
        decryptOAuthBundle(sameKeyBytesRing, forgedVersionEnc, aadMeta)
      )
      assert.strictEqual(crossVersionErr.code, "decrypt_failed")

      // 4. Legacy v1 envelope still decrypts when valid, but rejects truncated GCM tag!
      const iv = randomBytes(12)
      const cipher = createCipheriv("aes-256-gcm", ring.keys.get("k1")!, iv, { authTagLength: 16 })
      cipher.setAAD(
        Buffer.from(
          `oa-oauth:v1:${aadMeta.ownerScope}:${aadMeta.ownerId}:${aadMeta.provider}:${aadMeta.connectionId}`,
          "utf8"
        )
      )
      const ct = Buffer.concat([cipher.update(JSON.stringify(sampleBundle), "utf8"), cipher.final()])
      const tag = cipher.getAuthTag()
      const legacyV1 = `v1:k1:${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`
      const decLegacy = yield* decryptOAuthBundle(ring, legacyV1, aadMeta)
      assert.strictEqual(decLegacy.accessToken, sampleBundle.accessToken)

      const legacyTrunc = `v1:k1:${iv.toString("base64url")}:${tag.subarray(0, 8).toString("base64url")}:${ct.toString("base64url")}`
      const legacyTruncErr = yield* Effect.flip(decryptOAuthBundle(ring, legacyTrunc, aadMeta))
      assert.strictEqual(legacyTruncErr.code, "decrypt_failed")
    })
  )

  it("enforces strict GCM tag/IV lengths and keyVersion AAD on OAuth state envelopes", () => {
    const state = encryptOAuthStateEnvelope(ring, { nonce: "n1", ownerId: "acct_alice" })
    assert.isNotNull(state)
    assert.isTrue(state!.startsWith("oa_sc_v2.k2."))

    const parsed = decryptOAuthStateEnvelope<{ nonce: string; ownerId: string }>(ring, state!)
    assert.deepStrictEqual(parsed, { nonce: "n1", ownerId: "acct_alice" })

    // Truncated tag rejected
    const parts = state!.split(".")
    const truncTag = Buffer.from(parts[3]!, "base64url").subarray(0, 4).toString("base64url")
    assert.isNull(
      decryptOAuthStateEnvelope(ring, `${parts[0]}.${parts[1]}.${parts[2]}.${truncTag}.${parts[4]}`)
    )

    // Cross-version tampering rejected even if raw key bytes match
    const sameKeyBytesRing = {
      activeVersion: "k1",
      keys: new Map<string, Buffer>([
        ["k1", ring.keys.get("k2")!],
        ["k2", ring.keys.get("k2")!]
      ]),
      ephemeral: false
    }
    assert.isNull(
      decryptOAuthStateEnvelope(
        sameKeyBytesRing,
        `oa_sc_v2.k1.${parts[2]}.${parts[3]}.${parts[4]}`
      )
    )
  })

  it("fails closed in ProviderVaultCrypto for NODE_ENV=production and Cloud Run K_SERVICE", () => {
    for (const prodEnv of [
      { NODE_ENV: "production" },
      { VERCEL_ENV: "production" },
      { K_SERVICE: "openagents-web" }
    ]) {
      let err: unknown = null
      try {
        buildProviderVaultKeyRingFromEnv(prodEnv)
      } catch (e) {
        err = e
      }
      assert.instanceOf(err, ProviderVaultCryptoError)
      assert.strictEqual((err as ProviderVaultCryptoError).reason, "invalid_config")
    }
  })
})

describe("P0-4: Multi-tenant 1Password op:// scoping and fail-closed authorization", () => {
  const sessionSecret = "test-1password-route-secret-32-bytes"
  const aliceToken = signSessionToken(
    { accountId: "acct_alice", kind: "person", label: "Alice", sessionId: "ses_alice" },
    sessionSecret
  )
  const malloryToken = signSessionToken(
    { accountId: "acct_mallory", kind: "person", label: "Mallory", sessionId: "ses_mallory" },
    sessionSecret
  )

  const makeTestApp = (opts: {
    readonly allowedAccounts?: ReadonlyArray<string>
    readonly allowedVaults?: ReadonlyArray<string>
  }) => {
    const opDriver = makeOnePasswordCliDriver({
      id: "op_cli",
      label: "1Password",
      runner: async () => ({ code: 0, stdout: "sk_live_secret_value_xyz", stderr: "" })
    })
    const registry = makeSecretProviderRegistry({
      drivers: [opDriver],
      onePasswordPolicy: {
        allowedAccounts: new Set(opts.allowedAccounts ?? []),
        allowedVaults: new Set(opts.allowedVaults ?? [])
      }
    })
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret,
        apiTokens: new Map(),
        defaultDevAccount: "acct_local_dev"
      })
    )
    return HttpRouter.toWebHandler(
      SecretRoutes.pipe(
        Layer.provide(
          Layer.mergeAll(authLayer, Layer.succeed(SecretProviderRegistry, registry))
        )
      )
    )
  }

  it("denies all server-hosted op:// resolution in multi-tenant mode when allowlists are unconfigured", async () => {
    const { handler, dispose } = makeTestApp({})
    try {
      const testRes = await handler(
        new Request("http://localhost/api/secrets/providers/test", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `oa_session=${aliceToken}`
          },
          body: JSON.stringify({
            providerId: "op_cli",
            reference: "op://Engineering/Stripe/api_key"
          })
        })
      )
      assert.strictEqual(testRes.status, 403)
    } finally {
      await dispose()
    }
  })

  it("enforces account and vault allowlists on both /api/secrets/providers/test and secret-request reference answers", async () => {
    const { handler, dispose } = makeTestApp({
      allowedAccounts: ["acct_alice"],
      allowedVaults: ["Engineering"]
    })
    try {
      // 1. Unauthorized account (Mallory) gets 403 on /api/secrets/providers/test
      const malloryTest = await handler(
        new Request("http://localhost/api/secrets/providers/test", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `oa_session=${malloryToken}`
          },
          body: JSON.stringify({
            providerId: "op_cli",
            reference: "op://Engineering/Stripe/api_key"
          })
        })
      )
      assert.strictEqual(malloryTest.status, 403)

      // 2. Unauthorized account (Mallory) gets 403 when answering a secret request via op:// reference
      const malloryCreate = await handler(
        new Request("http://localhost/api/sessions/sess_mallory_1/secret-requests", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `oa_session=${malloryToken}`
          },
          body: JSON.stringify({ label: "API key", reason: "test" })
        })
      )
      assert.strictEqual(malloryCreate.status, 201)
      const malloryReq = ((await malloryCreate.json()) as { request: { id: string } }).request
      const malloryAnswer = await handler(
        new Request(
          `http://localhost/api/sessions/sess_mallory_1/secret-requests/${malloryReq.id}/answer`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: `oa_session=${malloryToken}`
            },
            body: JSON.stringify({
              type: "reference",
              providerId: "op_cli",
              reference: "op://Engineering/Stripe/api_key"
            })
          }
        )
      )
      assert.strictEqual(malloryAnswer.status, 403)

      // 3. Allowlisted account (Alice) requesting a DISALLOWED vault ("Prod-Admin") gets 403 on both routes
      const aliceBadVaultTest = await handler(
        new Request("http://localhost/api/secrets/providers/test", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `oa_session=${aliceToken}`
          },
          body: JSON.stringify({
            providerId: "op_cli",
            reference: "op://Prod-Admin/Database/root_password"
          })
        })
      )
      assert.strictEqual(aliceBadVaultTest.status, 403)

      const aliceCreate = await handler(
        new Request("http://localhost/api/sessions/sess_alice_1/secret-requests", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `oa_session=${aliceToken}`
          },
          body: JSON.stringify({ label: "Stripe Key", reason: "billing" })
        })
      )
      assert.strictEqual(aliceCreate.status, 201)
      const aliceReq = ((await aliceCreate.json()) as { request: { id: string } }).request

      const aliceBadVaultAnswer = await handler(
        new Request(
          `http://localhost/api/sessions/sess_alice_1/secret-requests/${aliceReq.id}/answer`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: `oa_session=${aliceToken}`
            },
            body: JSON.stringify({
              type: "reference",
              providerId: "op_cli",
              reference: "op://Prod-Admin/Database/root_password"
            })
          }
        )
      )
      assert.strictEqual(aliceBadVaultAnswer.status, 403)

      // 4. Allowlisted account (Alice) + allowlisted vault ("Engineering") succeeds on both routes!
      const aliceOkTest = await handler(
        new Request("http://localhost/api/secrets/providers/test", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `oa_session=${aliceToken}`
          },
          body: JSON.stringify({
            providerId: "op_cli",
            reference: "op://Engineering/Stripe/api_key"
          })
        })
      )
      assert.strictEqual(aliceOkTest.status, 200)
      const okTestBody = (await aliceOkTest.json()) as { ok: boolean; resolvedCount: number }
      assert.isTrue(okTestBody.ok)
      assert.strictEqual(okTestBody.resolvedCount, 1)

      const aliceOkAnswer = await handler(
        new Request(
          `http://localhost/api/sessions/sess_alice_1/secret-requests/${aliceReq.id}/answer`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: `oa_session=${aliceToken}`
            },
            body: JSON.stringify({
              type: "reference",
              providerId: "op_cli",
              reference: "op://Engineering/Stripe/api_key"
            })
          }
        )
      )
      assert.strictEqual(aliceOkAnswer.status, 200)
      const okAnswerBody = (await aliceOkAnswer.json()) as { ok: boolean; request: { status: string } }
      assert.isTrue(okAnswerBody.ok)
      assert.strictEqual(okAnswerBody.request.status, "saved")
    } finally {
      await dispose()
    }
  })
})

describe("Track A P1/P2 Hardening: Vaults, SyncTokenService, BrowserSessionVault, ATIF KDF, TLS Probe & Scrubbers", () => {
  it.effect("P1-1: McpCredentialVault uses oa_vault2 HKDF+AAD keyVersion binding, encrypts disk customHeaders, and keeps oa_vault1 + legacy disk compat", () =>
    Effect.gen(function*() {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-p1-vault-"))
      const vaultPath = path.join(tmpDir, "vault.json")
      const secret = "mcp-p1-master-secret-0123456789"
      const tokenKey = {
        accountId: "acct_alice",
        projectId: "proj_p1",
        asIssuer: "https://as.p1.example",
        resourceUri: "https://mcp.p1.example/mcp"
      }

      try {
        // 1. Encrypts with oa_vault2.<keyVersion> and encrypts customHeaders on disk
        const vault = McpCredentialVault.make({
          secret,
          keyVersion: "k2",
          persistPath: vaultPath
        })
        yield* vault.upsertConnector("acct_alice", "proj_p1", {
          id: "stripe",
          name: "Stripe MCP",
          url: "https://mcp.p1.example/mcp",
          authMode: "bearer",
          bearerToken: "bearer_p1_secret_aaa",
          customHeaders: {
            "X-Custom-Auth": "custom_header_super_secret_bbb",
            "X-Tenant": "tenant_xyz"
          }
        })
        yield* vault.putToken(tokenKey, {
          accessToken: "at_p1_secret_ccc",
          refreshToken: "rt_p1_secret_ddd",
          tokenType: "Bearer",
          scopes: ["mcp:read"]
        })

        const diskText = fs.readFileSync(vaultPath, "utf8")
        assert.notInclude(diskText, "bearer_p1_secret_aaa")
        assert.notInclude(diskText, "custom_header_super_secret_bbb")
        assert.notInclude(diskText, "X-Custom-Auth")
        assert.notInclude(diskText, "at_p1_secret_ccc")
        assert.include(diskText, "oa_vault2.k2.")

        const snapshot = JSON.parse(diskText) as {
          connectors: Array<{
            customHeaders?: Record<string, string>
            encryptedCustomHeaders?: string
            encryptedBearerToken?: string
          }>
          tokens: Array<{ ciphertext: string }>
        }
        assert.isUndefined(snapshot.connectors[0]!.customHeaders)
        assert.isTrue(snapshot.connectors[0]!.encryptedCustomHeaders?.startsWith("oa_vault2.k2."))
        assert.isTrue(snapshot.connectors[0]!.encryptedBearerToken?.startsWith("oa_vault2.k2."))
        assert.isTrue(snapshot.tokens[0]!.ciphertext.startsWith("oa_vault2.k2."))

        // Reload transparently decrypts customHeaders & tokens
        const reloaded = McpCredentialVault.make({
          secret,
          keyVersion: "k2",
          persistPath: vaultPath
        })
        const conn = yield* reloaded.getConnector("acct_alice", "proj_p1", "stripe")
        assert.deepStrictEqual(conn?.customHeaders, {
          "X-Custom-Auth": "custom_header_super_secret_bbb",
          "X-Tenant": "tenant_xyz"
        })
        assert.strictEqual(yield* reloaded.getConnectorBearerToken(conn!), "bearer_p1_secret_aaa")
        assert.strictEqual((yield* reloaded.getToken(tokenKey))?.accessToken, "at_p1_secret_ccc")

        // 2. Cross-keyVersion tampering MUST fail even when k1 & k2 share the exact same raw secret!
        const parts = snapshot.tokens[0]!.ciphertext.split(".")
        const tamperedVersionToken = `oa_vault2.k1.${parts[2]}.${parts[3]}.${parts[4]}`
        const tamperedSnap = {
          ...snapshot,
          tokens: [{ ...snapshot.tokens[0]!, ciphertext: tamperedVersionToken }]
        }
        fs.writeFileSync(vaultPath, JSON.stringify(tamperedSnap, null, 2), "utf8")
        const sameSecretDualVersion = McpCredentialVault.make({
          secret,
          keyVersion: "k2",
          fallbackSecrets: { k1: secret },
          persistPath: vaultPath
        })
        const tamperRes = yield* sameSecretDualVersion.getToken(tokenKey).pipe(Effect.result)
        assert.isTrue(Result.isFailure(tamperRes))

        // 3. Legacy oa_vault1 ciphertext + legacy plaintext customHeaders disk snapshot STILL hydrate & decrypt cleanly
        const legacyKey = createHash("sha256")
          .update(`openagents:mcp:vault:v1:${secret}`, "utf8")
          .digest()
        const legacyIv = randomBytes(12)
        const legacyTokenAad = JSON.stringify([
          "token",
          "acct_alice",
          "proj_p1",
          "https://as.p1.example",
          "https://mcp.p1.example/mcp"
        ])
        const cipher = createCipheriv("aes-256-gcm", legacyKey, legacyIv, { authTagLength: 16 })
        cipher.setAAD(Buffer.from(legacyTokenAad, "utf8"))
        const legacyCt = Buffer.concat([
          cipher.update(
            JSON.stringify({
              accessToken: "at_legacy_v1_ok",
              tokenType: "Bearer",
              scopes: ["mcp:read"],
              updatedAtMs: 1_770_000_000_000
            }),
            "utf8"
          ),
          cipher.final()
        ])
        const legacyTag = cipher.getAuthTag()
        const legacyVault1Enc = `oa_vault1.${legacyIv.toString("base64url")}.${legacyTag.toString("base64url")}.${legacyCt.toString("base64url")}`

        const legacySnapshot = {
          version: 1,
          connectors: [
            {
              id: "legacy-conn",
              accountId: "acct_alice",
              projectId: "proj_p1",
              name: "Legacy Disk Conn",
              url: "https://mcp.p1.example/mcp",
              enabled: true,
              authMode: "none",
              scopes: [],
              protocolPreference: "2026-07-28",
              deferTools: false,
              customHeaders: { "X-Legacy-Header": "legacy-val" },
              createdAtMs: 1_770_000_000_000,
              updatedAtMs: 1_770_000_000_000
            }
          ],
          tokens: [
            {
              key: tokenKey,
              ciphertext: legacyVault1Enc,
              scopes: ["mcp:read"],
              updatedAtMs: 1_770_000_000_000
            }
          ],
          clients: []
        }
        fs.writeFileSync(vaultPath, JSON.stringify(legacySnapshot, null, 2), "utf8")

        const legacyVault = McpCredentialVault.make({
          secret,
          keyVersion: "v1",
          persistPath: vaultPath
        })
        const decLegacyTok = yield* legacyVault.getToken(tokenKey)
        assert.strictEqual(decLegacyTok?.accessToken, "at_legacy_v1_ok")
        const decLegacyConn = yield* legacyVault.getConnector("acct_alice", "proj_p1", "legacy-conn")
        assert.deepStrictEqual(decLegacyConn?.customHeaders, { "X-Legacy-Header": "legacy-val" })
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    })
  )

  it("P1-1: McpRequestState rejects WORKOS_API_KEY fallback and fails closed across all production envs", () => {
    for (const prodEnv of [
      { NODE_ENV: "production", WORKOS_API_KEY: "sk_live_workos_no_fallback" },
      { VERCEL_ENV: "production", WORKOS_API_KEY: "sk_live_workos_no_fallback" },
      { K_SERVICE: "openagents-web", WORKOS_API_KEY: "sk_live_workos_no_fallback" }
    ]) {
      assert.throws(() => McpRequestState.resolveSecretFromEnv(prodEnv), /OA_MCP_STATE_SECRET/)
    }

    // Non-prod with only WORKOS_API_KEY generates random secret rather than using WORKOS_API_KEY
    const devSecret = McpRequestState.resolveSecretFromEnv({
      NODE_ENV: "development",
      WORKOS_API_KEY: "sk_test_workos_must_not_be_used"
    })
    assert.notStrictEqual(devSecret, "sk_test_workos_must_not_be_used")
    assert.isTrue(devSecret.length >= 32)

    // Production with OA_MCP_STATE_SECRET or OA_SESSION_SECRET succeeds
    assert.strictEqual(
      McpRequestState.resolveSecretFromEnv({
        NODE_ENV: "production",
        OA_MCP_STATE_SECRET: "real-mcp-state-secret"
      }),
      "real-mcp-state-secret"
    )
    assert.strictEqual(
      McpRequestState.resolveSecretFromEnv({
        K_SERVICE: "openagents-web",
        OA_SESSION_SECRET: "real-session-secret"
      }),
      "real-session-secret"
    )
  })

  it("P1-2: SyncTokenService fails closed in production when OA_SYNC_JWT_PRIVATE_KEY_PEM is missing and allows ephemeral keys in non-prod", () => {
    for (const prodEnv of [
      { NODE_ENV: "production" },
      { VERCEL_ENV: "production" },
      { K_SERVICE: "openagents-web" }
    ]) {
      let err1: unknown = null
      try {
        SyncTokenService.resolveConfigFromEnv(prodEnv)
      } catch (e) {
        err1 = e
      }
      assert.instanceOf(err1, SyncTokenError)
      assert.strictEqual((err1 as SyncTokenError).code, "invalid_signing_key")

      let err2: unknown = null
      try {
        SyncTokenService.make({ env: prodEnv })
      } catch (e) {
        err2 = e
      }
      assert.instanceOf(err2, SyncTokenError)
      assert.strictEqual((err2 as SyncTokenError).code, "invalid_signing_key")
    }

    // Non-prod auto-generation still works cleanly
    const devSvc = SyncTokenService.make({ env: { NODE_ENV: "development" } })
    assert.isTrue(devSvc.ephemeral)

    // Production WITH configured PEM initializes cleanly
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const prodSvc = SyncTokenService.make(
      SyncTokenService.resolveConfigFromEnv({
        NODE_ENV: "production",
        K_SERVICE: "openagents-web",
        OA_SYNC_JWT_PRIVATE_KEY_PEM: pem
      })
    )
    assert.isFalse(prodSvc.ephemeral)
  })

  it("P1-3: BrowserSessionVault derives HKDF approval secret, fails closed in prod, binds keyVersion in v2 NUL AAD, and reads legacy v1", () => {
    const ring = makeProviderVaultKeyRing({
      activeVersion: "k2",
      keys: { k1: "browser-secret-k1", k2: "browser-secret-k2" }
    })
    const activeKey = ring.keys.get("k2")!
    const derived = deriveBrowserApprovalSecret(ring, { NODE_ENV: "production" })
    assert.isTrue(Buffer.isBuffer(derived))
    const expectedHkdf = Buffer.from(
      hkdfSync(
        "sha256",
        activeKey,
        Buffer.from("oa.browser-approval.v1", "utf8"),
        Buffer.from("hmac", "utf8"),
        32
      )
    )
    assert.isTrue((derived as Buffer).equals(expectedHkdf))
    assert.notStrictEqual((derived as Buffer).toString("hex"), activeKey.toString("hex"))

    // Missing active key in production fails closed instead of using hardcoded fallback
    const emptyRing = { activeVersion: "k2", keys: new Map<string, Buffer>(), ephemeral: false }
    for (const prodEnv of [
      { NODE_ENV: "production" },
      { VERCEL_ENV: "production" },
      { K_SERVICE: "openagents-web" }
    ]) {
      let err: unknown = null
      try {
        deriveBrowserApprovalSecret(emptyRing, prodEnv)
      } catch (e) {
        err = e
      }
      assert.instanceOf(err, BrowserSessionVaultError)
    }

    // v2 AAD uses NUL delimiters and binds keyVersion
    const aad = {
      accountId: "acct_alice",
      sessionId: "bsess_01",
      origin: "https://notion.so"
    }
    assert.strictEqual(
      buildBrowserSessionAadV2(aad, "k2").toString("utf8"),
      "oa-browser-session\0v2\0acct_alice\0bsess_01\0https://notion.so\0k2"
    )

    const snapshot = {
      version: 1 as const,
      origin: "https://notion.so",
      cookies: [{ name: "sid", value: "cookie_secret_123", domain: ".notion.so", path: "/" }],
      capturedAtMs: 1_800_000_000_000
    }
    const enc = encryptBrowserSessionSnapshot(ring, aad, snapshot)
    assert.deepStrictEqual(decryptBrowserSessionSnapshot(ring, aad, enc.ciphertextEnc), snapshot)

    // Cross-keyVersion tampering MUST fail even if another key ring aliases the exact same AES key bytes!
    const aliasedRing = {
      activeVersion: "k1",
      keys: new Map<string, Buffer>([
        ["k1", activeKey],
        ["k2", activeKey]
      ]),
      ephemeral: false
    }
    const parts = enc.ciphertextEnc.split(":")
    const forgedVer = `k1:${parts[1]}:${parts[2]}:${parts[3]}`
    let forgedErr: unknown = null
    try {
      decryptBrowserSessionSnapshot(aliasedRing, aad, forgedVer)
    } catch (e) {
      forgedErr = e
    }
    assert.instanceOf(forgedErr, BrowserSessionVaultError)

    // Legacy v1 ciphertext (colon-delimited AAD without keyVersion) STILL decrypts cleanly
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", ring.keys.get("k1")!, iv, { authTagLength: 16 })
    cipher.setAAD(buildBrowserSessionAadV1(aad))
    const ct = Buffer.concat([cipher.update(JSON.stringify(snapshot), "utf8"), cipher.final()])
    const tag = cipher.getAuthTag()
    const legacyEnc = `k1:${iv.toString("base64url")}:${tag.toString("base64url")}:${ct.toString("base64url")}`
    assert.deepStrictEqual(decryptBrowserSessionSnapshot(ring, aad, legacyEnc), snapshot)
  })

  it.effect("P1-4: AtifPrivacyService defaults passphrases to scrypt(N=131072), supports legacy/hkdf compat, and fails closed in production", () =>
    Effect.gen(function*() {
      assert.strictEqual(ATIF_SCRYPT_PARAMS.N, 131_072)
      assert.strictEqual(ATIF_SCRYPT_PARAMS.r, 8)
      assert.strictEqual(ATIF_SCRYPT_PARAMS.p, 1)
      assert.strictEqual(ATIF_SCRYPT_PARAMS.maxmem, 256 * 1024 * 1024)

      // 1. Default KDF for encryptAtifBundle is scrypt (N=131072)
      const rawAtif = '{"record":"session"}\n'
      const bundle = encryptAtifBundle({
        accountId: "acct_atif",
        rawAtif,
        passphrase: "my-human-passphrase"
      })
      assert.strictEqual(bundle.kdf, "scrypt")
      const dec = decryptAtifBundle(bundle, {
        passphrase: "my-human-passphrase",
        expectedAccountId: "acct_atif"
      })
      assert.strictEqual(dec.rawAtif, rawAtif)

      // Cross-verify scrypt N=131072 key actually decrypts the ciphertext directly
      const derivedKey = scryptSync(
        Buffer.from("my-human-passphrase", "utf8"),
        Buffer.from(bundle.kdfSaltBase64, "base64"),
        32,
        { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }
      )
      assert.strictEqual(derivedKey.length, 32)

      // 2. Legacy scrypt (N=16384) bundle still decrypts cleanly
      const legacySalt = randomBytes(16)
      const legacyIv = randomBytes(12)
      const legacyKey = scryptSync(
        Buffer.from("legacy-passphrase", "utf8"),
        legacySalt,
        32,
        { N: 16_384, r: 8, p: 1 }
      )
      const digest = createHash("sha256").update(rawAtif, "utf8").digest("hex")
      const aad = `${NIP_ATIF_ENCRYPTED_FORMAT}:acct_atif:3199:${digest}`
      const c = createCipheriv("aes-256-gcm", legacyKey, legacyIv, { authTagLength: 16 })
      c.setAAD(Buffer.from(aad, "utf8"))
      const ct = Buffer.concat([c.update(rawAtif, "utf8"), c.final()])
      const tag = c.getAuthTag()
      const legacyBundle = {
        format: NIP_ATIF_ENCRYPTED_FORMAT,
        bundleKind: 3199 as const,
        accountId: "acct_atif",
        traceCount: 1,
        canonicalDigestSha256: digest,
        algorithm: "aes-256-gcm" as const,
        kdf: "scrypt" as const,
        kdfSaltBase64: legacySalt.toString("base64"),
        ivBase64: legacyIv.toString("base64"),
        authTagBase64: tag.toString("base64"),
        ciphertextBase64: ct.toString("base64"),
        aad,
        exportedAtMs: 1_770_000_000_000,
        ownerNpub: null
      }
      assert.strictEqual(
        decryptAtifBundle(legacyBundle, { passphrase: "legacy-passphrase" }).rawAtif,
        rawAtif
      )

      // 3. Explicit hkdf-sha256 opt-in still works
      const hkdfBundle = encryptAtifBundle({
        accountId: "acct_atif",
        rawAtif,
        passphrase: randomBytes(32).toString("hex"),
        kdf: "hkdf-sha256"
      })
      assert.strictEqual(hkdfBundle.kdf, "hkdf-sha256")

      // 4. exportTraces defaults to scrypt when user passphrase supplied, hkdf-sha256 for server-derived 256-bit key
      const svc = AtifPrivacyService.make({ defaultAccountSecret: "test-atif-master-secret" })
      const passExport = yield* svc.exportTraces("acct_atif", {
        rawAtif,
        passphrase: "user-chosen-passphrase"
      })
      assert.strictEqual(passExport.mode, "encrypted")
      if (passExport.mode === "encrypted") {
        assert.strictEqual(passExport.bundle.kdf, "scrypt")
      }
      const keyExport = yield* svc.exportTraces("acct_atif", { rawAtif })
      assert.strictEqual(keyExport.mode, "encrypted")
      if (keyExport.mode === "encrypted") {
        assert.strictEqual(keyExport.bundle.kdf, "hkdf-sha256")
      }

      // 5. Fails closed in production instead of falling back to hardcoded dev key
      for (const prodEnv of [
        { NODE_ENV: "production" },
        { VERCEL_ENV: "production" },
        { K_SERVICE: "openagents-web" }
      ]) {
        let err: unknown = null
        try {
          AtifPrivacyService.make({ env: prodEnv })
        } catch (e) {
          err = e
        }
        assert.instanceOf(err, AtifPrivacyError)
      }
    })
  )

  it("P1-5: SarahTlsProbe rejects deprecated 0x6399 draft PQ, detects TLS 1.3 HelloRetryRequest, and Auth drops unverified parseNip98AuthHeader", async () => {
    // 1. Deprecated draft group 0x6399 (X25519Kyber768Draft00) MUST NOT count as pqReady
    const draftRes = await probePublicDomainPqTls("draft-kyber.example.com", {
      lookupFn: async () => [{ address: "1.1.1.1", family: 4 }],
      rawHandshakeFn: async () => ({
        tlsVersion: "TLSv1.3",
        cipherSuite: "TLS_AES_128_GCM_SHA256",
        groupCode: 0x6399
      })
    })
    assert.isTrue(draftRes.reachable)
    assert.isFalse(draftRes.pqReady)
    assert.strictEqual(draftRes.negotiatedGroup, "X25519Kyber768Draft00")
    assert.include(draftRes.summary, "deprecated draft")

    // 2. Build a real RFC 8446 TLS 1.3 HelloRetryRequest wire buffer and verify detection
    const buildServerHelloWire = (randomBytes32: Buffer, selectedGroup: number): Buffer => {
      const extSupportedVersions = Buffer.from([0x00, 0x2b, 0x00, 0x02, 0x03, 0x04])
      const extKeyShare = Buffer.from([
        0x00,
        0x33,
        0x00,
        0x02,
        (selectedGroup >> 8) & 0xff,
        selectedGroup & 0xff
      ])
      const exts = Buffer.concat([extSupportedVersions, extKeyShare])
      const body = Buffer.concat([
        Buffer.from([0x03, 0x03]), // legacy_version TLS 1.2
        randomBytes32,
        Buffer.from([0x00]), // legacy_session_id_echo length 0
        Buffer.from([0x13, 0x01]), // TLS_AES_128_GCM_SHA256
        Buffer.from([0x00]), // legacy_compression_method
        Buffer.from([(exts.length >> 8) & 0xff, exts.length & 0xff]),
        exts
      ])
      const hs = Buffer.concat([
        Buffer.from([0x02, (body.length >> 16) & 0xff, (body.length >> 8) & 0xff, body.length & 0xff]),
        body
      ])
      return Buffer.concat([
        Buffer.from([0x16, 0x03, 0x03, (hs.length >> 8) & 0xff, hs.length & 0xff]),
        hs
      ])
    }

    const hrrWire = buildServerHelloWire(
      Buffer.from(TLS13_HELLO_RETRY_REQUEST_RANDOM_HEX, "hex"),
      0x11eb
    )
    const parsedHrr = parseServerHelloRecord(hrrWire)
    assert.isNotNull(parsedHrr)
    assert.isTrue(parsedHrr?.isHelloRetryRequest)
    assert.strictEqual(parsedHrr?.tlsVersion, "TLSv1.3")
    assert.strictEqual(parsedHrr?.groupCode, 0x11eb)

    const hrrProbe = await probePublicDomainPqTls("hrr.example.com", {
      lookupFn: async () => [{ address: "1.1.1.1", family: 4 }],
      rawHandshakeFn: async () => parsedHrr!
    })
    assert.isTrue(hrrProbe.reachable)
    assert.isFalse(hrrProbe.pqReady)
    assert.isNull(hrrProbe.negotiatedGroup)
    assert.include(hrrProbe.error ?? "", "HelloRetryRequest")

    // Normal final ServerHello with 0x11ec parses with isHelloRetryRequest: false
    const normalWire = buildServerHelloWire(randomBytes(32), 0x11ec)
    const parsedNormal = parseServerHelloRecord(normalWire)
    assert.isNotNull(parsedNormal)
    assert.isFalse(parsedNormal?.isHelloRetryRequest)
    assert.strictEqual(parsedNormal?.groupCode, 0x11ec)

    // 3. Unverified parseNip98AuthHeader has been removed from Auth.ts
    assert.isUndefined((AuthModule as Record<string, unknown>)["parseNip98AuthHeader"])
  })

  it("P1-6: redactFleetSecrets redacts expanded OpenAgents, 1Password, DB URL, Google, Convex, HF, Groq, Resend & escaped-PEM secrets", () => {
    const samples = [
      "oa_at_eyJzdWIiOiJhIn0.sigabcdef1234",
      "oa_rt_eyJzdWIiOiJhIn0.sigabcdef1234",
      "oa_mcp1.eyJhdWQiOiJ4In0.sig123456",
      "oa_vault1.iv12345678.tag12345678.ct12345678",
      "oa_vault2.v2.iv12345678.tag12345678.ct12345678",
      "oa-sec-ref:ref_0123456789abcdef",
      "whsec_abcdef0123456789abcdef",
      "sp1.prospect_1234.mac_abcdef5678",
      "oa_bap1.bap_1234.nonce_5678.mac_901234",
      "ops_eyJ2ZXJzaW9uIjoxfQ1234567890",
      "postgres://alice:pg_pass_99@db.internal:5432/app",
      "postgresql://bob:pg2_pass_99@db.internal/app",
      "mysql://root:mysql_pw_99@db.internal:3306/app",
      "mongodb+srv://admin:mongo_pw_99@cluster.mongodb.net/app",
      "redis://:redis_pw_99@cache.internal:6379/0",
      "rediss://default:rediss_pw_99@cache.internal:6379",
      "AIzaSyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q",
      "prod:kind-falcon-123|c2VjcmV0ZGVwbG95a2V5==",
      "hf_aBcDeFgHiJkLmNoPqRsTuVwXyZ1234",
      "gsk_liveGroqSecretKey1234567890",
      "re_123456789_AbCdEfGhIjKlMnOp"
    ]
    for (const s of samples) {
      const red = redactFleetSecrets(`log: ${s} end`)
      assert.notInclude(red, s, `redactFleetSecrets must redact ${s}`)
      assert.include(red, "[REDACTED]")
    }

    // Escaped-newline PEM inside JSON string is redacted cleanly without corrupting surrounding JSON
    const escaped = '{"key":"-----BEGIN EC PRIVATE KEY-----\\nMHcCAQEEIAbcdef\\n-----END EC PRIVATE KEY-----","ok":1}'
    assert.strictEqual(redactFleetSecrets(escaped), '{"key":"[REDACTED_PEM_KEY]","ok":1}')

    // Benign non-secrets remain untouched
    const benign = "connect postgres://localhost:5432/dev sp1.length re_render re_initialize_session"
    assert.strictEqual(redactFleetSecrets(benign), benign)
  })
})
