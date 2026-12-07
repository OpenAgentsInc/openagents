import { createCipheriv, randomBytes } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { HttpRouter } from "effect/http"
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
