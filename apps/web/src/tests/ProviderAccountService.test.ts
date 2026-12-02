import { createHmac, generateKeyPairSync, sign as cryptoSign } from "node:crypto"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Redacted, Result } from "effect"
import { TestClock } from "effect/testing"
import {
  MANAGED_PROVIDER_ACCOUNT_ID,
  validateOAuthCallbackUrl,
  validateProviderBaseUrl
} from "@openagentsinc/shared/provider-accounts.ts"
import {
  ProviderAccountError,
  ProviderAccountService
} from "../server/ProviderAccountService.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  decryptProviderSecret,
  encryptProviderSecret,
  makeProviderVaultKeyRing,
  ProviderVaultCryptoError
} from "../server/ProviderVaultCrypto.ts"

const makeRsaJwksFixture = () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const jwk = {
    ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kid: "test-key-1",
    alg: "RS256",
    use: "sig"
  }
  const signIdToken = (claims: Record<string, unknown>): string => {
    const header = Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-key-1" })
    ).toString("base64url")
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url")
    const signingInput = `${header}.${payload}`
    const sig = cryptoSign("sha256", Buffer.from(signingInput, "utf8"), privateKey).toString(
      "base64url"
    )
    return `${signingInput}.${sig}`
  }
  return { jwk, signIdToken }
}

describe("ProviderVaultCrypto (AES-256-GCM + AAD + Multi-Version Key Rotation)", () => {
  it("encrypts with random IV, verifies AAD ownership binding, detects tampering, and supports keyVersion rotation", () => {
    const ringV1 = makeProviderVaultKeyRing({
      activeVersion: "v1",
      keys: { v1: "secret-key-material-version-one-123456" }
    })

    const payload = { kind: "api_key", apiKey: "sk-ant-top-secret-987654321" }
    const encA = encryptProviderSecret(
      ringV1,
      { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
      payload
    )
    const encB = encryptProviderSecret(
      ringV1,
      { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
      payload
    )

    // Random 12-byte IV guarantees distinct ciphertexts for identical plaintexts
    expect(encA.keyVersion).toBe("v1")
    expect(encA.secretEnc).not.toBe(encB.secretEnc)
    expect(encA.secretEnc).not.toContain("sk-ant-top-secret")

    // Exact AAD decrypts cleanly
    const dec = decryptProviderSecret<typeof payload>(
      ringV1,
      { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
      encA.secretEnc
    )
    expect(dec).toEqual(payload)

    // Cross-account AAD replay MUST fail auth-tag verification without leaking plaintext
    let crossAccountErr: unknown = null
    try {
      decryptProviderSecret(
        ringV1,
        { accountId: "acct_bob", providerAccountId: "pa_claude_1" },
        encA.secretEnc
      )
    } catch (err) {
      crossAccountErr = err
    }
    expect(crossAccountErr).toBeInstanceOf(ProviderVaultCryptoError)
    expect((crossAccountErr as ProviderVaultCryptoError).reason).toBe("decrypt_failed")
    expect(String(crossAccountErr)).not.toContain("sk-ant-top-secret")

    // Cross-record AAD replay MUST fail
    expect(() =>
      decryptProviderSecret(
        ringV1,
        { accountId: "acct_alice", providerAccountId: "pa_claude_2" },
        encA.secretEnc
      )
    ).toThrow(ProviderVaultCryptoError)

    // Tampered ciphertext byte MUST fail
    const parts = encA.secretEnc.split(":")
    const tamperedCt = parts[3]!.slice(0, -2) + (parts[3]!.endsWith("AA") ? "BB" : "AA")
    expect(() =>
      decryptProviderSecret(
        ringV1,
        { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
        `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedCt}`
      )
    ).toThrow(ProviderVaultCryptoError)

    // Zero-downtime key rotation: ringV2 decrypts old v1 secrets AND encrypts new secrets with v2
    const ringV2 = makeProviderVaultKeyRing({
      activeVersion: "v2",
      keys: {
        v1: "secret-key-material-version-one-123456",
        v2: "secret-key-material-version-two-abcdef"
      }
    })
    expect(
      decryptProviderSecret(
        ringV2,
        { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
        encA.secretEnc
      )
    ).toEqual(payload)

    const encV2 = encryptProviderSecret(
      ringV2,
      { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
      payload
    )
    expect(encV2.keyVersion).toBe("v2")
    expect(encV2.secretEnc.startsWith("v2:")).toBe(true)
    expect(
      decryptProviderSecret(
        ringV2,
        { accountId: "acct_alice", providerAccountId: "pa_claude_1" },
        encV2.secretEnc
      )
    ).toEqual(payload)
  })

  it("fails closed in VERCEL_ENV=production when no vault key env var is set, while permitting configured prod keys and local dev fallback", () => {
    let prodErr: unknown = null
    try {
      buildProviderVaultKeyRingFromEnv({ VERCEL_ENV: "production" })
    } catch (err) {
      prodErr = err
    }
    expect(prodErr).toBeInstanceOf(ProviderVaultCryptoError)
    expect((prodErr as ProviderVaultCryptoError).reason).toBe("invalid_config")

    // Configured production variants all succeed
    expect(
      buildProviderVaultKeyRingFromEnv({
        VERCEL_ENV: "production",
        OA_PROVIDER_VAULT_KEY: "prod-primary-vault-secret"
      }).activeVersion
    ).toBe("v1")
    expect(
      buildProviderVaultKeyRingFromEnv({
        VERCEL_ENV: "production",
        OA_SESSION_SECRET: "prod-session-secret"
      }).activeVersion
    ).toBe("v1")
    expect(
      buildProviderVaultKeyRingFromEnv({
        VERCEL_ENV: "production",
        OA_PROVIDER_VAULT_KEYS_JSON: JSON.stringify({ v1: "prod-json-key" })
      }).activeVersion
    ).toBe("v1")

    // Local dev (non-production) fallback still works cleanly
    expect(buildProviderVaultKeyRingFromEnv({}).activeVersion).toBe("v1")
  })
})

describe("ProviderAccountService (OAuth PKCE S256, Credentials, Refresh Locking & Scope Enforcement)", () => {
  it.effect(
    "completes OpenAI dynamic PKCE S256 OAuth via redirect-URL paste fallback with JWKS ID token verification & replay protection",
    () =>
      Effect.gen(function*() {
        const { jwk, signIdToken } = makeRsaJwksFixture()
        const issuer = "https://auth.mock-openai.test"
        let lastNonce = ""
        let lastTokenForm = new URLSearchParams()

        const mockFetch: typeof fetch = async (input, init) => {
          const url = String(input)
          if (url === `${issuer}/.well-known/openid-configuration`) {
            return new Response(
              JSON.stringify({
                issuer,
                authorization_endpoint: `${issuer}/oauth/authorize`,
                token_endpoint: `${issuer}/oauth/token`,
                revocation_endpoint: `${issuer}/oauth/revoke`,
                jwks_uri: `${issuer}/.well-known/jwks.json`
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === `${issuer}/.well-known/jwks.json`) {
            return new Response(JSON.stringify({ keys: [jwk] }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url === `${issuer}/oauth/token`) {
            lastTokenForm = new URLSearchParams(String(init?.body ?? ""))
            const idToken = signIdToken({
              iss: issuer,
              aud: lastTokenForm.get("client_id"),
              sub: "user_openai_123",
              email: "codex-user@openagents.com",
              nonce: lastNonce,
              exp: Math.floor(Date.now() / 1000) + 3600,
              "https://api.openai.com/auth": { chatgpt_plan_type: "pro" }
            })
            return new Response(
              JSON.stringify({
                access_token: "oa_access_tok_111",
                refresh_token: "oa_refresh_tok_111",
                id_token: idToken,
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "https://api.mock-openai.test/v1/models") {
            return new Response(
              JSON.stringify({
                models: [
                  { slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list", context_window: 272_000 }
                ]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeMemory({
          fetchImpl: mockFetch,
          oauth: {
            openAiDiscoveryUrl: `${issuer}/.well-known/openid-configuration`,
            openAiClientId: "",
            openAiModelsUrl: "https://api.mock-openai.test/v1/models"
          }
        })

        const started = yield* svc.startOAuth("acct_alice", {
          provider: "openai",
          origin: "https://openagents.com",
          label: "Personal Codex"
        })
        expect(started.callbackMode).toBe("paste")
        const authUrl = new URL(started.authorizeUrl)
        expect(authUrl.searchParams.get("client_id")).toBe("dynamic_agent_client")
        expect(authUrl.searchParams.get("agent_name_hint")).toBe("OpenAgents")
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256")
        lastNonce = authUrl.searchParams.get("nonce") ?? ""

        // Reject missing dynamic oaiapp_* client_id WITHOUT destroying the active pending flow (typo recovery!)
        const badClient = yield* Effect.result(
          svc.completeOAuthCallback("acct_alice", {
            provider: "openai",
            flowId: started.flowId,
            callbackUrl: `${started.redirectUri}?code=code_bad&state=${encodeURIComponent(started.state)}`
          })
        )
        expect(Result.isFailure(badClient)).toBe(true)

        // Fixing the typo and submitting the valid pasted loopback URL for the SAME flowId MUST succeed!
        const pastedUrl = `${started.redirectUri}?code=auth_code_999&state=${encodeURIComponent(started.state)}&client_id=oaiapp_testclient42`
        const completed = yield* svc.completeOAuthCallback("acct_alice", {
          provider: "openai",
          flowId: started.flowId,
          callbackUrl: pastedUrl
        })

        expect(completed.account.provider).toBe("openai")
        expect(completed.account.authKind).toBe("oauth_subscription")
        expect(completed.account.executionScope).toBe("cloud_and_local")
        expect(completed.account.identitySummary).toBe("codex-user@openagents.com (Pro)")
        expect(completed.account.availableModels.map((m) => m.id)).toEqual(["gpt-6.1-sol"])
        expect(lastTokenForm.get("client_id")).toBe("oaiapp_testclient42")
        expect(lastTokenForm.get("code_verifier")?.length).toBeGreaterThan(30)

        // Replaying the same pending flow a second time MUST still fail (strictly single-use!)
        const replay = yield* Effect.result(
          svc.completeOAuthCallback("acct_alice", {
            provider: "openai",
            flowId: started.flowId,
            callbackUrl: pastedUrl
          })
        )
        expect(Result.isFailure(replay)).toBe(true)

        // Resolved credentials return Redacted<string>
        const resolved = yield* svc.resolveCredentialsForExecution(
          "acct_alice",
          completed.account.providerAccountId,
          { target: "cloud" }
        )
        expect(resolved.kind).toBe("oauth_subscription")
        if (resolved.kind === "oauth_subscription") {
          expect(Redacted.value(resolved.accessToken)).toBe("oa_access_tok_111")
        }
      })
  )

  it.effect(
    "saves Claude (API key, setup-token, Bedrock, Vertex) & Google (OAuth paste + API key + Vertex) and rejects local_only accounts on cloud target",
    () =>
      Effect.gen(function*() {
        const mockFetch: typeof fetch = async (input) => {
          const url = String(input)
          if (url === "https://oauth2.mock-google.test/token") {
            return new Response(
              JSON.stringify({
                access_token: "goog_access_tok_555",
                refresh_token: "goog_refresh_tok_555",
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "https://userinfo.mock-google.test") {
            return new Response(JSON.stringify({ email: "gemini-user@openagents.com" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeMemory({
          fetchImpl: mockFetch,
          oauth: {
            googleClientId: "google-test-client-id",
            googleClientSecret: "google-test-secret",
            googleTokenUrl: "https://oauth2.mock-google.test/token",
            googleUserinfoUrl: "https://userinfo.mock-google.test"
          }
        })

        // Claude API key
        const claudeApi = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          label: "Claude Work",
          apiKey: "sk-ant-api03-1234567890abcdef"
        })
        expect(claudeApi.executionScope).toBe("cloud_and_local")
        expect(claudeApi.identitySummary).not.toContain("1234567890abcdef")

        // Claude setup-token
        const claudeSetup = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "setup_token",
          label: "Claude Setup Token",
          setupToken: "sk-ant-oat01-setupsecret99999"
        })
        expect(claudeSetup.authKind).toBe("setup_token")
        expect(claudeSetup.executionScope).toBe("cloud_and_local")

        // Claude Bedrock
        const claudeBedrock = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          backend: "bedrock",
          label: "Claude Bedrock",
          awsRegion: "us-west-2",
          bedrockApiKey: "ABSK-bedrock-secret-key-7777"
        })
        expect(claudeBedrock.backend).toBe("bedrock")
        const resolvedBedrock = yield* svc.resolveCredentialsForExecution(
          "acct_alice",
          claudeBedrock.providerAccountId,
          { target: "cloud" }
        )
        expect(resolvedBedrock.kind).toBe("bedrock")

        // Google Vertex AI (invalid JSON rejected, valid SA JSON accepted)
        const badVertex = yield* Effect.result(
          svc.saveCredential("acct_alice", {
            provider: "google",
            authKind: "vertex_adc",
            backend: "vertex",
            gcpProject: "oa-gcp",
            gcpLocation: "us-central1",
            serviceAccountJson: "not-json"
          })
        )
        expect(Result.isFailure(badVertex)).toBe(true)

        const goodVertex = yield* svc.saveCredential("acct_alice", {
          provider: "google",
          authKind: "vertex_adc",
          backend: "vertex",
          gcpProject: "oa-gcp",
          gcpLocation: "us-central1",
          serviceAccountJson: JSON.stringify({
            client_email: "svc@oa-gcp.iam.gserviceaccount.com",
            private_key: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----"
          })
        })
        expect(goodVertex.authKind).toBe("vertex_adc")
        expect(goodVertex.identitySummary).toContain("svc@oa-gcp.iam.gserviceaccount.com")

        // Google OAuth raw code paste fallback
        const gStart = yield* svc.startOAuth("acct_alice", {
          provider: "google",
          origin: "https://openagents.com",
          callbackMode: "paste"
        })
        const gDone = yield* svc.completeOAuthCallback("acct_alice", {
          provider: "google",
          flowId: gStart.flowId,
          callbackUrl: "4/0AeaYSHA_raw_google_code_123"
        })
        expect(gDone.account.identitySummary).toBe("gemini-user@openagents.com")

        // Locally discovered Claude CLI account MUST be rejected for cloud target!
        const [localClaude] = yield* svc.upsertLocalDiscoveredAccounts("acct_alice", {
          desktopHostId: "host_mbp_09",
          hostLabel: "MacBook",
          accounts: [
            {
              providerAccountId: "local_host_mbp_09_claude_default",
              provider: "anthropic",
              label: "Claude CLI",
              identitySummary: "alice@example.com"
            }
          ]
        })
        expect(localClaude!.executionScope).toBe("local_only")

        const cloudBlocked = yield* Effect.result(
          svc.resolveCredentialsForExecution("acct_alice", localClaude!.providerAccountId, {
            target: "cloud"
          })
        )
        expect(Result.isFailure(cloudBlocked)).toBe(true)
        if (Result.isFailure(cloudBlocked)) {
          expect(cloudBlocked.failure).toBeInstanceOf(ProviderAccountError)
          expect(cloudBlocked.failure.code).toBe("local_only_account")
          expect(cloudBlocked.failure.status).toBe(400)
        }

        // OpenAgents Managed default resolves cleanly
        const managedCreds = yield* svc.resolveCredentialsForExecution(
          "acct_alice",
          MANAGED_PROVIDER_ACCOUNT_ID,
          { target: "cloud" }
        )
        expect(managedCreds.kind).toBe("managed_credits")
      })
  )

  it.effect(
    "coordinates concurrent OAuth refreshes under TestClock (single upstream call), maps invalid_grant -> needs_reauth, HTTP 429 -> rate_limited, and revokes on disconnect",
    () =>
      Effect.gen(function*() {
        let refreshCalls = 0
        let revokeCalls = 0
        let refreshBehavior: "ok" | "invalid_grant" | "rate_limited" = "ok"
        const refreshGate: { release: (() => void) | null } = { release: null }

        const mockFetch: typeof fetch = async (input, init) => {
          const url = String(input)
          if (url === "https://oauth2.mock-google.test/token") {
            const form = new URLSearchParams(String(init?.body ?? ""))
            const grant = form.get("grant_type")
            if (grant === "authorization_code") {
              return new Response(
                JSON.stringify({
                  access_token: "initial_short_lived_tok",
                  refresh_token: "rt_v1",
                  token_type: "Bearer",
                  expires_in: 30
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (grant === "refresh_token") {
              refreshCalls += 1
              if (refreshBehavior === "ok") {
                await new Promise<void>((r) => {
                  refreshGate.release = r
                })
                return new Response(
                  JSON.stringify({
                    access_token: "rotated_access_tok_v2",
                    refresh_token: "rt_v2",
                    token_type: "Bearer",
                    expires_in: 3600
                  }),
                  { status: 200, headers: { "content-type": "application/json" } }
                )
              }
              if (refreshBehavior === "rate_limited") {
                return new Response(
                  JSON.stringify({ error: "slow_down", error_description: "Too many refresh attempts" }),
                  {
                    status: 429,
                    headers: { "content-type": "application/json", "retry-after": "120" }
                  }
                )
              }
              return new Response(
                JSON.stringify({
                  error: "refresh_token_reused",
                  error_description: "Refresh token has been revoked"
                }),
                { status: 400, headers: { "content-type": "application/json" } }
              )
            }
          }
          if (url === "https://oauth2.mock-google.test/revoke") {
            revokeCalls += 1
            return new Response("", { status: 200 })
          }
          if (url === "https://userinfo.mock-google.test") {
            return new Response(JSON.stringify({ email: "lock@openagents.com" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeMemory({
          fetchImpl: mockFetch,
          refreshWaitStepMs: 50,
          oauth: {
            googleClientId: "google-test-client-id",
            googleTokenUrl: "https://oauth2.mock-google.test/token",
            googleRevokeUrl: "https://oauth2.mock-google.test/revoke",
            googleUserinfoUrl: "https://userinfo.mock-google.test"
          }
        })

        const started = yield* svc.startOAuth("acct_alice", {
          provider: "google",
          origin: "https://openagents.com",
          callbackMode: "paste"
        })
        const done = yield* svc.completeOAuthCallback("acct_alice", {
          provider: "google",
          flowId: started.flowId,
          callbackUrl: "raw_code_lock_test"
        })
        const accId = done.account.providerAccountId

        // Advance TestClock past expiry lead window so both concurrent callers require refresh
        yield* TestClock.adjust("5 seconds")

        const f1 = yield* Effect.forkChild(
          svc.resolveCredentialsForExecution("acct_alice", accId, { target: "cloud" })
        )
        const f2 = yield* Effect.forkChild(
          svc.resolveCredentialsForExecution("acct_alice", accId, { target: "cloud" })
        )

        // Let f1 acquire lock & enter upstream fetch, while f2 sees "locked" and sleeps
        yield* Effect.yieldNow
        yield* TestClock.adjust("25 millis")
        expect(refreshCalls).toBe(1)

        // Release upstream refresh response and advance TestClock so f2 wakes & adopts rotated token
        refreshGate.release?.()
        yield* TestClock.adjust("100 millis")

        const [r1, r2] = yield* Effect.all([Fiber.join(f1), Fiber.join(f2)])
        expect(refreshCalls).toBe(1) // Strictly ONE upstream refresh call!
        expect(r1.kind).toBe("oauth_subscription")
        expect(r2.kind).toBe("oauth_subscription")
        if (r1.kind === "oauth_subscription" && r2.kind === "oauth_subscription") {
          expect(Redacted.value(r1.accessToken)).toBe("rotated_access_tok_v2")
          expect(Redacted.value(r2.accessToken)).toBe("rotated_access_tok_v2")
        }

        // HTTP 429 -> marks status = "rate_limited" with resetAtMs
        refreshBehavior = "rate_limited"
        const rateLimitedRes = yield* Effect.result(
          svc.refreshAccount("acct_alice", accId, { force: true })
        )
        expect(Result.isFailure(rateLimitedRes)).toBe(true)
        const accRateLimited = yield* svc.getAccount("acct_alice", accId)
        expect(accRateLimited?.status).toBe("rate_limited")
        expect(accRateLimited?.resetAtMs).toBeGreaterThan(0)

        // Permanent revocation error (refresh_token_reused) -> marks status = "needs_reauth"
        refreshBehavior = "invalid_grant"
        const revokedRes = yield* Effect.result(
          svc.refreshAccount("acct_alice", accId, { force: true })
        )
        expect(Result.isFailure(revokedRes)).toBe(true)
        const accNeedsReauth = yield* svc.getAccount("acct_alice", accId)
        expect(accNeedsReauth?.status).toBe("needs_reauth")

        // Disconnect calls best-effort remote revocation and removes metadata & secret
        const disc = yield* svc.disconnectAccount("acct_alice", accId)
        expect(disc.disconnected).toBe(true)
        expect(revokeCalls).toBe(1)
        expect(yield* svc.getAccount("acct_alice", accId)).toBeNull()
      })
  )

  it.effect(
    "rejects SSRF baseUrls with 400 and 0 outbound fetches, enforces redirect:'error', masks short <16-char credentials cleanly, and blocks schemeless hosts in allowRawCode",
    () =>
      Effect.gen(function*() {
        let outboundFetches = 0
        let lastRedirectMode: RequestRedirect | undefined

        const mockFetch: typeof fetch = async (input, init) => {
          outboundFetches += 1
          lastRedirectMode = init?.redirect
          const url = String(input)
          if (url === "https://custom.provider.example/v1/models") {
            return new Response(
              JSON.stringify({ data: [{ id: "gpt-6.1-sol" }] }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeMemory({
          fetchImpl: mockFetch,
          verifyLiveCredentialsOnSave: true
        })

        const ssrfUrls = [
          "http://169.254.169.254/latest/meta-data",
          "http://127.0.0.1:8080/v1",
          "https://10.0.0.1/v1",
          "https://172.16.0.1/v1",
          "https://192.168.1.1/v1",
          "https://100.64.0.1/v1",
          "https://[::1]/v1",
          "https://[::ffff:169.254.169.254]/v1",
          "https://[::ffff:127.0.0.1]/v1",
          "https://[fc00::1]/v1",
          "https://[fe80::1]/v1",
          "https://metadata.google.internal/v1",
          "https://localhost/v1",
          "https://api.internal/v1",
          "https://user:pass@api.example.com/v1",
          "https://api.example.com/v1?x=1",
          "https://api.example.com/v1#frag",
          // R2-BUG-2: RFC 8215 NAT64 local-use, Teredo, Discard, Benchmarking, Documentation & bare trailing ? / #
          "https://[64:ff9b:1::169.254.169.254]/latest",
          "https://[64:ff9b:1::127.0.0.1]/v1",
          "https://[2001::7f00:1]/v1",
          "https://[100::1]/v1",
          "https://[2001:2::1]/v1",
          "https://[2001:db8::1]/v1",
          "https://api.example.com/v1?",
          "https://api.example.com/v1#"
        ]

        for (const badUrl of ssrfUrls) {
          expect(validateProviderBaseUrl(badUrl).ok).toBe(false)
          const res = yield* Effect.result(
            svc.saveCredential("acct_alice", {
              provider: "openai",
              authKind: "api_key",
              apiKey: "sk-proj-valid-length-test-key-123456",
              baseUrl: badUrl
            })
          )
          expect(Result.isFailure(res)).toBe(true)
          if (Result.isFailure(res)) {
            expect(res.failure.status).toBe(400)
            expect(res.failure.code).toBe("invalid_input")
          }
        }
        expect(outboundFetches).toBe(0)

        // R2-BUG-3: Reserved MANAGED_PROVIDER_ACCOUNT_ID ("managed_openagents_default") MUST be rejected on save & local discovery
        const saveManaged = yield* Effect.result(
          svc.saveCredential("acct_alice", {
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
            provider: "openai",
            authKind: "api_key",
            label: "Hijacked Managed",
            apiKey: "sk-proj-valid-length-test-key-123456"
          })
        )
        expect(Result.isFailure(saveManaged)).toBe(true)
        if (Result.isFailure(saveManaged)) {
          expect(saveManaged.failure.status).toBe(400)
          expect(saveManaged.failure.code).toBe("invalid_input")
        }

        const localManaged = yield* Effect.result(
          svc.upsertLocalDiscoveredAccounts("acct_alice", {
            desktopHostId: "host_mem_reserved_01",
            accounts: [
              {
                providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
                provider: "openai",
                label: "Hijacked Local Managed",
                identitySummary: "local"
              }
            ]
          })
        )
        expect(Result.isFailure(localManaged)).toBe(true)
        if (Result.isFailure(localManaged)) {
          expect(localManaged.failure.status).toBe(400)
          expect(localManaged.failure.code).toBe("invalid_input")
        }

        // Memory backend parity: teamId is immutable on existing accounts while rotation omitting teamId preserves teamId
        const memTeamAcc = yield* svc.saveCredential("acct_alice", {
          teamId: "team_alpha",
          provider: "anthropic",
          authKind: "api_key",
          label: "Mem Team Key",
          apiKey: "sk-ant-api03-mem-team-initial-123456"
        })
        const memRotatedNoTeam = yield* svc.saveCredential("acct_alice", {
          providerAccountId: memTeamAcc.providerAccountId,
          provider: "anthropic",
          authKind: "api_key",
          label: "Mem Team Key Rotated",
          apiKey: "sk-ant-api03-mem-team-rotated-654321"
        })
        expect(memRotatedNoTeam.teamId).toBe("team_alpha")
        const memCrossTeam = yield* Effect.result(
          svc.saveCredential("acct_alice", {
            providerAccountId: memTeamAcc.providerAccountId,
            teamId: "team_beta",
            provider: "anthropic",
            authKind: "api_key",
            label: "Mem Cross Team",
            apiKey: "sk-ant-api03-mem-team-hijack-999999"
          })
        )
        expect(Result.isFailure(memCrossTeam)).toBe(true)
        if (Result.isFailure(memCrossTeam)) {
          expect(memCrossTeam.failure.status).toBe(403)
          expect(memCrossTeam.failure.code).toBe("forbidden")
        }

        // Valid public HTTPS URL succeeds and enforces redirect: "error"
        const okAcc = yield* svc.saveCredential("acct_alice", {
          provider: "openai",
          authKind: "api_key",
          apiKey: "sk-proj-valid-length-test-key-123456",
          baseUrl: "https://custom.provider.example/v1/"
        })
        expect(okAcc.status).toBe("connected")
        expect(outboundFetches).toBe(1)
        expect(lastRedirectMode).toBe("error")

        // Short-key plaintext protection in maskCredentialHint (<16 chars -> "••••", >=16 -> 4…4)
        const short9 = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "api_key",
          apiKey: "K9mP2xQ7z"
        })
        expect(short9.identitySummary).toBe("Anthropic API Key (••••)")
        expect(short9.identitySummary).not.toContain("K9mP")
        expect(short9.identitySummary).not.toContain("xQ7z")

        const short10 = yield* svc.saveCredential("acct_alice", {
          provider: "openai",
          authKind: "api_key",
          apiKey: "sk-9xQ7zW2"
        })
        expect(short10.identitySummary).toBe("OpenAI API Key (••••)")
        expect(short10.identitySummary).not.toContain("sk-9")
        expect(short10.identitySummary).not.toContain("7zW2")

        const long20 = yield* svc.saveCredential("acct_alice", {
          provider: "anthropic",
          authKind: "setup_token",
          setupToken: "sk-ant-1234567890xyz"
        })
        expect(long20.identitySummary).toBe("Claude Setup Token (sk-a…0xyz)")
        expect(long20.identitySummary).not.toContain("123456789")

        // validateOAuthCallbackUrl (allowRawCode: true) rejects schemeless multi-subdomain & IPv4 URLs
        const badSub = validateOAuthCallbackUrl(
          "sub.evil.com/auth/callback",
          "https://openagents.com/api/provider-accounts/google/oauth/callback",
          "st_1",
          { allowRawCode: true }
        )
        const badIp = validateOAuthCallbackUrl(
          "10.0.0.1/callback",
          "https://openagents.com/api/provider-accounts/google/oauth/callback",
          "st_1",
          { allowRawCode: true }
        )
        const goodRaw = validateOAuthCallbackUrl(
          "4/0AeaYSHA_valid_google_code_999",
          "https://openagents.com/api/provider-accounts/google/oauth/callback",
          "st_1",
          { allowRawCode: true }
        )
        expect(badSub.ok).toBe(false)
        expect(badIp.ok).toBe(false)
        expect(goodRaw.ok).toBe(true)
      })
  )

  it.effect(
    "enforces lock fencing against hung lock holder takeover, coalesces 3 concurrent force:true refreshes into 1 upstream call, and releases transient 502 lock strictly once",
    () =>
      Effect.gen(function*() {
        let refreshCalls = 0
        let mode: "hung_then_takeover" | "force_coalesce" | "transient_502_then_ok" = "hung_then_takeover"
        const hungGate: { release: (() => void) | null } = { release: null }
        const coalesceGate: { release: (() => void) | null } = { release: null }

        const mockFetch: typeof fetch = async (input, init) => {
          const url = String(input)
          if (url === "https://oauth2.mock-fence.test/token") {
            const form = new URLSearchParams(String(init?.body ?? ""))
            const grant = form.get("grant_type")
            if (grant === "authorization_code") {
              return new Response(
                JSON.stringify({
                  access_token: "fence_tok_0",
                  refresh_token: "fence_rt_0",
                  token_type: "Bearer",
                  expires_in: 3600
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (grant === "refresh_token") {
              refreshCalls += 1
              if (mode === "hung_then_takeover") {
                if (refreshCalls === 1) {
                  // Caller 1 hangs past lockTtlMs and later receives invalid_grant after Caller 2 rotated!
                  await new Promise<void>((r) => {
                    hungGate.release = r
                  })
                  return new Response(
                    JSON.stringify({
                      error: "invalid_grant",
                      error_description: "Refresh token already rotated by newer caller"
                    }),
                    { status: 400, headers: { "content-type": "application/json" } }
                  )
                }
                return new Response(
                  JSON.stringify({
                    access_token: "caller2_rotated_tok",
                    refresh_token: "caller2_rt",
                    token_type: "Bearer",
                    expires_in: 3600
                  }),
                  { status: 200, headers: { "content-type": "application/json" } }
                )
              }
              if (mode === "force_coalesce") {
                await new Promise<void>((r) => {
                  coalesceGate.release = r
                })
                return new Response(
                  JSON.stringify({
                    access_token: "coalesced_force_tok",
                    refresh_token: "coalesced_force_rt",
                    token_type: "Bearer",
                    expires_in: 3600
                  }),
                  { status: 200, headers: { "content-type": "application/json" } }
                )
              }
              // transient_502_then_ok
              if (refreshCalls === 1) {
                return new Response("bad gateway", { status: 502 })
              }
              return new Response(
                JSON.stringify({
                  access_token: "recovered_after_502_tok",
                  refresh_token: "recovered_after_502_rt",
                  token_type: "Bearer",
                  expires_in: 3600
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
          }
          if (url === "https://userinfo.mock-fence.test") {
            return new Response(JSON.stringify({ email: "fence@openagents.com" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("not found", { status: 404 })
        }

        const svc = ProviderAccountService.makeMemory({
          fetchImpl: mockFetch,
          refreshLockTtlMs: 1_000,
          refreshWaitStepMs: 50,
          oauth: {
            googleClientId: "google-fence-client",
            googleTokenUrl: "https://oauth2.mock-fence.test/token",
            googleUserinfoUrl: "https://userinfo.mock-fence.test"
          }
        })

        const started = yield* svc.startOAuth("acct_alice", {
          provider: "google",
          origin: "https://openagents.com",
          callbackMode: "paste"
        })
        const done = yield* svc.completeOAuthCallback("acct_alice", {
          provider: "google",
          flowId: started.flowId,
          callbackUrl: "4/0AeaYSHA_fence_test"
        })
        const accId = done.account.providerAccountId

        // 1. Hung Caller 1 (lockTtlMs = 1_000) -> advance 1_500ms -> Caller 2 takes over & rotates cleanly ->
        //    Hung Caller 1 receives 400 invalid_grant -> account MUST stay connected with Caller 2's token!
        const hungCaller1 = yield* Effect.forkChild(
          Effect.result(svc.refreshAccount("acct_alice", accId, { force: true }))
        )
        yield* Effect.yieldNow
        yield* TestClock.adjust("1500 millis")

        const caller2Res = yield* svc.refreshAccount("acct_alice", accId, { force: true })
        expect(caller2Res.status).toBe("connected")

        hungGate.release?.()
        const caller1Res = yield* Fiber.join(hungCaller1)
        expect(Result.isFailure(caller1Res)).toBe(true)

        const accAfterStale = yield* svc.getAccount("acct_alice", accId)
        expect(accAfterStale?.status).toBe("connected")
        const credsAfterStale = yield* svc.resolveCredentialsForExecution("acct_alice", accId, {
          target: "cloud"
        })
        expect(credsAfterStale.kind).toBe("oauth_subscription")
        if (credsAfterStale.kind === "oauth_subscription") {
          expect(Redacted.value(credsAfterStale.accessToken)).toBe("caller2_rotated_tok")
        }

        // 2. 3 concurrent refreshAccount({ force: true }) calls MUST coalesce into strictly 1 upstream exchange!
        mode = "force_coalesce"
        refreshCalls = 0
        yield* TestClock.adjust("100 millis")

        const cf1 = yield* Effect.forkChild(svc.refreshAccount("acct_alice", accId, { force: true }))
        const cf2 = yield* Effect.forkChild(svc.refreshAccount("acct_alice", accId, { force: true }))
        const cf3 = yield* Effect.forkChild(svc.refreshAccount("acct_alice", accId, { force: true }))
        yield* Effect.yieldNow
        yield* TestClock.adjust("25 millis")
        expect(refreshCalls).toBe(1)

        coalesceGate.release?.()
        yield* TestClock.adjust("150 millis")
        const [a1, a2, a3] = yield* Effect.all([Fiber.join(cf1), Fiber.join(cf2), Fiber.join(cf3)])
        expect(refreshCalls).toBe(1)
        expect(a1.status).toBe("connected")
        expect(a2.status).toBe("connected")
        expect(a3.status).toBe("connected")

        // 3. Transient 502 releases lock cleanly once so subsequent caller succeeds cleanly
        mode = "transient_502_then_ok"
        refreshCalls = 0
        const err502 = yield* Effect.result(svc.refreshAccount("acct_alice", accId, { force: true }))
        expect(Result.isFailure(err502)).toBe(true)
        const okAfter502 = yield* svc.refreshAccount("acct_alice", accId, { force: true })
        expect(okAfter502.status).toBe("connected")
        expect(refreshCalls).toBe(2)
      })
  )

  it.effect(
    "fails closed when OpenAI OIDC discovery omits jwks_uri or id_token uses alg:none / HS256",
    () =>
      Effect.gen(function*() {
        const issuer = "https://auth.mock-no-jwks.test"

        // Case A: discovery omits jwks_uri -> startOAuth fails cleanly
        const svcNoJwks = ProviderAccountService.makeMemory({
          fetchImpl: async (input) => {
            if (String(input) === `${issuer}/.well-known/openid-configuration`) {
              return new Response(
                JSON.stringify({
                  issuer,
                  authorization_endpoint: `${issuer}/oauth/authorize`,
                  token_endpoint: `${issuer}/oauth/token`
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            return new Response("not found", { status: 404 })
          },
          oauth: {
            openAiDiscoveryUrl: `${issuer}/.well-known/openid-configuration`,
            openAiClientId: "static_client"
          }
        })
        const noJwksStart = yield* Effect.result(
          svcNoJwks.startOAuth("acct_alice", {
            provider: "openai",
            origin: "https://openagents.com"
          })
        )
        expect(Result.isFailure(noJwksStart)).toBe(true)
        if (Result.isFailure(noJwksStart)) {
          expect(noJwksStart.failure.code).toBe("upstream_error")
        }

        // Case B & C: discovery includes jwks_uri, but token endpoint returns alg:"none" or alg:"HS256" id_token -> fails oauth_exchange_failed
        const { jwk } = makeRsaJwksFixture()
        let lastNonce = ""
        let tokenAlgMode: "none" | "HS256" = "none"
        const svcBadAlg = ProviderAccountService.makeMemory({
          fetchImpl: async (input) => {
            const url = String(input)
            if (url === `${issuer}/.well-known/openid-configuration`) {
              return new Response(
                JSON.stringify({
                  issuer,
                  authorization_endpoint: `${issuer}/oauth/authorize`,
                  token_endpoint: `${issuer}/oauth/token`,
                  jwks_uri: `${issuer}/.well-known/jwks.json`
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            if (url === `${issuer}/.well-known/jwks.json`) {
              return new Response(JSON.stringify({ keys: [jwk] }), {
                status: 200,
                headers: { "content-type": "application/json" }
              })
            }
            if (url === `${issuer}/oauth/token`) {
              const payload = Buffer.from(
                JSON.stringify({
                  iss: issuer,
                  aud: "static_client",
                  sub: "forged_sub",
                  email: "attacker@evil.example",
                  nonce: lastNonce,
                  exp: Math.floor(Date.now() / 1000) + 3600
                })
              ).toString("base64url")
              let forgedIdToken: string
              if (tokenAlgMode === "HS256") {
                const hsHeader = Buffer.from(
                  JSON.stringify({ alg: "HS256", typ: "JWT", kid: "test-key-1" })
                ).toString("base64url")
                const signingInput = `${hsHeader}.${payload}`
                const sig = createHmac("sha256", "forged-hmac-key")
                  .update(signingInput)
                  .digest("base64url")
                forgedIdToken = `${signingInput}.${sig}`
              } else {
                const algNoneHeader = Buffer.from(
                  JSON.stringify({ alg: "none", typ: "JWT" })
                ).toString("base64url")
                forgedIdToken = `${algNoneHeader}.${payload}.`
              }
              return new Response(
                JSON.stringify({
                  access_token: "forged_access",
                  id_token: forgedIdToken,
                  token_type: "Bearer",
                  expires_in: 3600
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            }
            return new Response("not found", { status: 404 })
          },
          oauth: {
            openAiDiscoveryUrl: `${issuer}/.well-known/openid-configuration`,
            openAiClientId: "static_client"
          }
        })

        // Case B: alg:"none"
        tokenAlgMode = "none"
        const started = yield* svcBadAlg.startOAuth("acct_alice", {
          provider: "openai",
          origin: "https://openagents.com"
        })
        lastNonce = new URL(started.authorizeUrl).searchParams.get("nonce") ?? ""
        const algNoneRes = yield* Effect.result(
          svcBadAlg.completeOAuthCallback("acct_alice", {
            provider: "openai",
            flowId: started.flowId,
            state: started.state,
            code: "code_forged_1"
          })
        )
        expect(Result.isFailure(algNoneRes)).toBe(true)
        if (Result.isFailure(algNoneRes)) {
          expect(algNoneRes.failure.code).toBe("oauth_exchange_failed")
        }

        // Case C: alg:"HS256" (algorithm confusion attack MUST also fail closed)
        tokenAlgMode = "HS256"
        const startedHs256 = yield* svcBadAlg.startOAuth("acct_alice", {
          provider: "openai",
          origin: "https://openagents.com"
        })
        lastNonce = new URL(startedHs256.authorizeUrl).searchParams.get("nonce") ?? ""
        const hs256Res = yield* Effect.result(
          svcBadAlg.completeOAuthCallback("acct_alice", {
            provider: "openai",
            flowId: startedHs256.flowId,
            state: startedHs256.state,
            code: "code_forged_hs256"
          })
        )
        expect(Result.isFailure(hs256Res)).toBe(true)
        if (Result.isFailure(hs256Res)) {
          expect(hs256Res.failure.code).toBe("oauth_exchange_failed")
        }
      })
  )
})
