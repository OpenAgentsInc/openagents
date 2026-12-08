import { createHmac, generateKeyPairSync } from "node:crypto"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { ApiRoutes } from "../server/apiRoutes.ts"
import {
  Auth,
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifySessionToken
} from "../server/Auth.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import {
  clampSyncJwtTtlSeconds,
  computeEd25519Kid,
  computeRsaKid,
  DEFAULT_SYNC_JWT_AUDIENCE,
  DEFAULT_SYNC_JWT_ISSUER,
  DEFAULT_SYNC_JWT_TTL_SECONDS,
  extractEd25519PublicJwk,
  extractRsaPublicJwk,
  MAX_SYNC_JWT_TTL_SECONDS,
  MIN_SYNC_JWT_TTL_SECONDS,
  parseExtraPublicJwks,
  parseSyncJwtAlg,
  SyncTokenService,
  verifySyncToken
} from "../server/SyncTokenService.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const makeLegacySessionCookie = (
  payload: {
    readonly sub: string
    readonly kind: "person" | "dev"
    readonly label: string
    readonly email?: string
    readonly iat: number
    readonly exp: number
  },
  secret: string
): string => {
  const encoded = Buffer.from(
    JSON.stringify({ typ: "session", ...payload }),
    "utf8"
  ).toString("base64url")
  const sig = createHmac("sha256", secret).update(`oa.session.v2:${encoded}`).digest("base64url")
  return `${encoded}.${sig}`
}

describe("Option A1 SyncTokenService (RS256 Custom JWT, JWKS & Rotation)", () => {
  it("publishes valid RS256 JWKS, strips private JWK params, and supports multi-key rotation", async () => {
    const keyA = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const keyB = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const pemA = keyA.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const pemB = keyB.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const pubA = extractRsaPublicJwk(keyA.publicKey, "oa-key-v1")

    // Service A signs with key-v1
    const serviceA = SyncTokenService.make({
      privateKeyPem: pemA,
      kid: "oa-key-v1",
      issuer: "https://openagents.com",
      audience: "openagents-sync"
    })
    assert.isFalse(serviceA.ephemeral)
    assert.strictEqual(serviceA.kid, "oa-key-v1")

    const nowMs = 1_760_000_000_000
    const mintedByA = await Effect.runPromise(
      serviceA.mintSyncToken(
        {
          accountId: "acct_alice",
          authMethod: "session_cookie",
          label: "Alice",
          sessionId: "ses_rotation_01",
          email: "alice@openagents.com",
          organizationId: "org_openagents"
        },
        { nowMs, ttlSeconds: 600 }
      )
    )

    // Rotate active signing key to key-v2 while keeping key-v1 in extraPublicKeys
    // Even if someone accidentally passes private JWK params inside JSON, parseExtraPublicJwks strips them.
    const rawPrivateJwkA = {
      ...(keyA.privateKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "oa-key-v1"
    }
    const parsedExtra = parseExtraPublicJwks(JSON.stringify({ keys: [rawPrivateJwkA] }))
    assert.strictEqual(parsedExtra.length, 1)
    assert.isUndefined((parsedExtra[0] as unknown as Record<string, unknown>)["d"])
    assert.isUndefined((parsedExtra[0] as unknown as Record<string, unknown>)["p"])

    const serviceB = SyncTokenService.make({
      privateKeyPem: pemB,
      kid: "oa-key-v2",
      extraPublicKeys: parsedExtra,
      issuer: "https://openagents.com",
      audience: "openagents-sync"
    })

    const jwks = serviceB.getJwks()
    assert.strictEqual(jwks.keys.length, 2)
    assert.strictEqual(jwks.keys[0]!.kid, "oa-key-v2")
    assert.strictEqual(jwks.keys[1]!.kid, "oa-key-v1")
    for (const k of jwks.keys) {
      assert.strictEqual(k.kty, "RSA")
      assert.strictEqual(k.use, "sig")
      assert.strictEqual(k.alg, "RS256")
      if (k.kty === "RSA") {
        assert.isTrue(k.n.length > 100)
        assert.isTrue(k.e.length >= 2)
      }
      assert.isUndefined((k as unknown as Record<string, unknown>)["d"])
    }
    assert.deepStrictEqual(jwks.keys[1], pubA)

    // Token minted by old key-v1 still verifies cleanly against rotated serviceB JWKS
    const verifiedOld = verifySyncToken(mintedByA.token, {
      jwks,
      issuer: "https://openagents.com",
      audience: "openagents-sync",
      nowMs: nowMs + 60_000
    })
    assert.isTrue(verifiedOld.ok)
    if (verifiedOld.ok) {
      assert.strictEqual(verifiedOld.header.kid, "oa-key-v1")
      assert.strictEqual(verifiedOld.claims.sub, "acct_alice")
      assert.strictEqual(verifiedOld.claims.sid, "ses_rotation_01")
      assert.strictEqual(verifiedOld.claims.orgId, "org_openagents")
      assert.strictEqual(verifiedOld.claims.email, "alice@openagents.com")
      assert.strictEqual(verifiedOld.claims.name, "Alice")
    }

    // Token minted by new key-v2 verifies cleanly against the same JWKS
    const mintedByB = await Effect.runPromise(
      serviceB.mintSyncToken(
        {
          accountId: "acct_alice",
          authMethod: "session_cookie",
          label: "Alice",
          sessionId: "ses_rotation_02"
        },
        { nowMs }
      )
    )
    const verifiedNew = verifySyncToken(mintedByB.token, {
      jwks,
      issuer: "https://openagents.com",
      audience: "openagents-sync",
      nowMs: nowMs + 10_000
    })
    assert.isTrue(verifiedNew.ok)
    if (verifiedNew.ok) {
      assert.strictEqual(verifiedNew.header.kid, "oa-key-v2")
    }
  })

  it("mints RS256 JWTs, enforces TTL clamping, rejects expired/tampered/alg-none/wrong-aud tokens", async () => {
    assert.strictEqual(clampSyncJwtTtlSeconds(undefined), DEFAULT_SYNC_JWT_TTL_SECONDS)
    assert.strictEqual(clampSyncJwtTtlSeconds(10), MIN_SYNC_JWT_TTL_SECONDS)
    assert.strictEqual(clampSyncJwtTtlSeconds(9999), MAX_SYNC_JWT_TTL_SECONDS)
    assert.strictEqual(clampSyncJwtTtlSeconds(900), 900)

    const svc = SyncTokenService.makeEphemeral({
      convexUrl: "https://convex.openagents.com/"
    })
    assert.isTrue(svc.ephemeral)
    assert.strictEqual(svc.issuer, DEFAULT_SYNC_JWT_ISSUER)
    assert.strictEqual(svc.audience, DEFAULT_SYNC_JWT_AUDIENCE)
    assert.strictEqual(svc.convexUrl, "https://convex.openagents.com")

    const nowMs = 1_760_000_000_000
    const minted = await Effect.runPromise(
      svc.mintSyncToken(
        {
          accountId: "acct_chris",
          authMethod: "session_cookie",
          label: "Chris David",
          sessionId: "ses_abc123",
          email: "chris@openagents.com",
          organizationId: "org_oa"
        },
        { nowMs, ttlSeconds: 300, trust: "L2" }
      )
    )

    assert.strictEqual(minted.accountId, "acct_chris")
    assert.strictEqual(minted.sid, "ses_abc123")
    assert.strictEqual(minted.expiresAtMs, Math.floor(nowMs / 1000) * 1000 + 300_000)
    assert.strictEqual(minted.trust, "L2")

    const jwks = svc.getJwks()
    const ok = verifySyncToken(minted.token, {
      jwks,
      issuer: DEFAULT_SYNC_JWT_ISSUER,
      audience: DEFAULT_SYNC_JWT_AUDIENCE,
      nowMs: nowMs + 150_000
    })
    assert.isTrue(ok.ok)
    if (ok.ok) {
      assert.strictEqual(ok.header.alg, "RS256")
      assert.strictEqual(ok.header.typ, "JWT")
      assert.strictEqual(ok.header.kid, svc.kid)
      assert.strictEqual(ok.claims.sub, "acct_chris")
      assert.strictEqual(ok.claims.sid, "ses_abc123")
      assert.strictEqual(ok.claims.iss, DEFAULT_SYNC_JWT_ISSUER)
      assert.strictEqual(ok.claims.aud, DEFAULT_SYNC_JWT_AUDIENCE)
      assert.strictEqual(ok.claims.trust, "L2")
      assert.strictEqual(ok.claims.orgId, "org_oa")
      assert.strictEqual(ok.claims.email, "chris@openagents.com")
      assert.strictEqual(ok.claims.name, "Chris David")
      assert.strictEqual(ok.claims.exp - ok.claims.iat, 300)
    }

    // Expired token rejected at exp boundary and past exp
    const expired = verifySyncToken(minted.token, {
      jwks,
      issuer: DEFAULT_SYNC_JWT_ISSUER,
      audience: DEFAULT_SYNC_JWT_AUDIENCE,
      nowMs: nowMs + 300_000
    })
    assert.isFalse(expired.ok)
    if (!expired.ok) {
      assert.strictEqual(expired.code, "token_expired")
    }

    // Tampered payload rejected
    const [h, p, s] = minted.token.split(".") as [string, string, string]
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(p, "base64url").toString("utf8")),
        sub: "acct_victim"
      }),
      "utf8"
    ).toString("base64url")
    const tamperedRes = verifySyncToken(`${h}.${tamperedPayload}.${s}`, {
      jwks,
      nowMs: nowMs + 1_000
    })
    assert.isFalse(tamperedRes.ok)
    if (!tamperedRes.ok) {
      assert.strictEqual(tamperedRes.code, "invalid_signature")
    }

    // Tampered signature rejected
    const flippedSig = (s[0] === "A" ? "B" : "A") + s.slice(1)
    const badSigRes = verifySyncToken(`${h}.${p}.${flippedSig}`, {
      jwks,
      nowMs: nowMs + 1_000
    })
    assert.isFalse(badSigRes.ok)
    if (!badSigRes.ok) {
      assert.strictEqual(badSigRes.code, "invalid_signature")
    }

    // alg: "none" attack rejected
    const noneHeader = Buffer.from(
      JSON.stringify({ alg: "none", typ: "JWT", kid: svc.kid }),
      "utf8"
    ).toString("base64url")
    const noneRes = verifySyncToken(`${noneHeader}.${p}.${s}`, {
      jwks,
      nowMs: nowMs + 1_000
    })
    assert.isFalse(noneRes.ok)
    if (!noneRes.ok) {
      assert.strictEqual(noneRes.code, "unsupported_alg")
    }

    // Wrong issuer and wrong audience rejected
    const wrongIss = verifySyncToken(minted.token, {
      jwks,
      issuer: "https://evil.example",
      nowMs: nowMs + 1_000
    })
    assert.isFalse(wrongIss.ok)
    if (!wrongIss.ok) assert.strictEqual(wrongIss.code, "invalid_issuer")

    const wrongAud = verifySyncToken(minted.token, {
      jwks,
      audience: "wrong-audience",
      nowMs: nowMs + 1_000
    })
    assert.isFalse(wrongAud.ok)
    if (!wrongAud.ok) assert.strictEqual(wrongAud.code, "invalid_audience")

    // Unknown kid rejected
    const otherSvc = SyncTokenService.makeEphemeral()
    const unknownKid = verifySyncToken(minted.token, {
      jwks: otherSvc.getJwks(),
      nowMs: nowMs + 1_000
    })
    assert.isFalse(unknownKid.ok)
    if (!unknownKid.ok) assert.strictEqual(unknownKid.code, "unknown_kid")
  })

  it("loads \\n-escaped PEM and extra public JWKS via layerFromEnv with deterministic RFC 7638 kid", async () => {
    const key1 = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const key2 = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const pem1Escaped = key1.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString()
      .replace(/\n/g, "\\n")
    const pub1 = extractRsaPublicJwk(key1.publicKey)
    const pub2 = extractRsaPublicJwk(key2.publicKey, "rotated-prev")

    const expectedKid = computeRsaKid(pub1.n, pub1.e)
    assert.strictEqual(pub1.kid, expectedKid)

    const envKeys = [
      "OA_SYNC_JWT_PRIVATE_KEY_PEM",
      "OA_SYNC_JWT_KID",
      "OA_SYNC_JWT_ISSUER",
      "OA_SYNC_JWT_AUDIENCE",
      "OA_SYNC_JWT_TTL_SECONDS",
      "OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON",
      "CONVEX_URL"
    ] as const
    const prevEnv: Record<string, string | undefined> = {}
    for (const k of envKeys) prevEnv[k] = process.env[k]

    try {
      process.env["OA_SYNC_JWT_PRIVATE_KEY_PEM"] = pem1Escaped
      delete process.env["OA_SYNC_JWT_KID"]
      process.env["OA_SYNC_JWT_ISSUER"] = "https://auth.openagents.test"
      process.env["OA_SYNC_JWT_AUDIENCE"] = "oa-sync-test"
      process.env["OA_SYNC_JWT_TTL_SECONDS"] = "900"
      process.env["OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON"] = JSON.stringify([pub2])
      process.env["CONVEX_URL"] = "https://convex-staging.openagents.com"

      await Effect.runPromise(
        Effect.gen(function*() {
          const svc = yield* SyncTokenService
          assert.isFalse(svc.ephemeral)
          assert.strictEqual(svc.kid, expectedKid)
          assert.strictEqual(svc.issuer, "https://auth.openagents.test")
          assert.strictEqual(svc.audience, "oa-sync-test")
          assert.strictEqual(svc.ttlSeconds, 900)
          assert.strictEqual(svc.convexUrl, "https://convex-staging.openagents.com")
          const jwks = svc.getJwks()
          assert.strictEqual(jwks.keys.length, 2)
          assert.strictEqual(jwks.keys[0]!.kid, expectedKid)
          assert.strictEqual(jwks.keys[1]!.kid, "rotated-prev")

          const minted = yield* svc.mintSyncToken({
            accountId: "acct_env_test",
            authMethod: "session_cookie",
            label: "Env User",
            sessionId: "ses_env_1"
          })
          const verified = yield* svc.verifySyncToken(minted.token)
          assert.strictEqual(verified.claims.sub, "acct_env_test")
          assert.strictEqual(verified.claims.iss, "https://auth.openagents.test")
          assert.strictEqual(verified.claims.aud, "oa-sync-test")
        }).pipe(Effect.provide(SyncTokenService.layerFromEnv))
      )
    } finally {
      for (const k of envKeys) {
        if (prevEnv[k] === undefined) delete process.env[k]
        else process.env[k] = prevEnv[k]
      }
    }
  })

  it("enforces bounded local revocation and pushes best-effort revocation to Convex HTTP/mutation API", async () => {
    const httpCalls: Array<{ url: string; auth: string | null; secret: string | null; body: Record<string, unknown> }> = []
    const mockFetchHttp: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString()
      const headers = new Headers(init?.headers)
      httpCalls.push({
        url,
        auth: headers.get("authorization"),
        secret: headers.get("x-oa-convex-secret"),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const svc = SyncTokenService.makeEphemeral({
      convexUrl: "https://convex.openagents.com",
      convexInternalSecret: "convex_internal_secret_123",
      maxRevokedSessions: 2,
      fetchImpl: mockFetchHttp
    })

    const r1 = await Effect.runPromise(svc.revokeSession("acct_1", "ses_1"))
    assert.isTrue(r1.revokedLocally)
    assert.isTrue(r1.notifiedConvex)
    assert.isTrue(svc.isSessionRevoked("ses_1"))
    assert.strictEqual(httpCalls.length, 1)
    assert.strictEqual(httpCalls[0]!.url, "https://convex-http.openagents.com/internal/revoke-session")
    assert.strictEqual(httpCalls[0]!.auth, "Bearer convex_internal_secret_123")
    assert.strictEqual(httpCalls[0]!.secret, "convex_internal_secret_123")
    assert.strictEqual(httpCalls[0]!.body["accountId"], "acct_1")
    assert.strictEqual(httpCalls[0]!.body["sid"], "ses_1")

    // Minting for revoked sid fails with 401 session_revoked
    const mintExit = await Effect.runPromiseExit(
      svc.mintSyncToken({
        accountId: "acct_1",
        authMethod: "session_cookie",
        label: "User 1",
        sessionId: "ses_1"
      })
    )
    assert.isTrue(Exit.isFailure(mintExit))

    // Bounded local revocation set evicts oldest beyond maxRevokedSessions=2
    await Effect.runPromise(svc.revokeSession("acct_1", "ses_2"))
    await Effect.runPromise(svc.revokeSession("acct_1", "ses_3"))
    assert.isFalse(svc.isSessionRevoked("ses_1"))
    assert.isTrue(svc.isSessionRevoked("ses_2"))
    assert.isTrue(svc.isSessionRevoked("ses_3"))

    // Fallback to Convex /api/mutation when only CONVEX_DEPLOY_KEY is configured
    const mutationCalls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = []
    const svcDeployKey = SyncTokenService.makeEphemeral({
      convexUrl: "https://convex.openagents.com",
      convexDeployKey: "prod:deploy_key_xyz",
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers)
        mutationCalls.push({
          url: typeof input === "string" ? input : input.toString(),
          auth: headers.get("authorization"),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        })
        return new Response(JSON.stringify({ status: "success", value: null }), { status: 200 })
      }
    })
    const rMut = await Effect.runPromise(svcDeployKey.revokeSession("acct_2", "ses_mut_1"))
    assert.isTrue(rMut.revokedLocally)
    assert.isTrue(rMut.notifiedConvex)
    assert.strictEqual(mutationCalls.length, 1)
    assert.strictEqual(mutationCalls[0]!.url, "https://convex.openagents.com/api/mutation")
    assert.strictEqual(mutationCalls[0]!.auth, "Convex prod:deploy_key_xyz")
    assert.strictEqual(mutationCalls[0]!.body["path"], "accounts:revokeSessionInternal")

    // Network failure in Convex notification is best-effort: still revokes locally and does not throw
    const svcFailingNet = SyncTokenService.makeEphemeral({
      convexUrl: "https://convex.openagents.com",
      convexInternalSecret: "sec",
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED")
      }
    })
    const rFail = await Effect.runPromise(svcFailingNet.revokeSession("acct_3", "ses_net_err"))
    assert.isTrue(rFail.revokedLocally)
    assert.isFalse(rFail.notifiedConvex)
    assert.isTrue(svcFailingNet.isSessionRevoked("ses_net_err"))
  })

  it("supports Ed25519 (EdDSA) mint/verify, RFC 8037 OKP JWKS export, RS256<->EdDSA rotation, cross-alg confusion refusal, and ML-DSA-65 PQ sidecar proof", async () => {
    assert.strictEqual(parseSyncJwtAlg(undefined), "RS256")
    assert.strictEqual(parseSyncJwtAlg("RS256"), "RS256")
    assert.strictEqual(parseSyncJwtAlg("EdDSA"), "EdDSA")
    assert.throws(() => parseSyncJwtAlg("HS256"), /Unsupported OA_SYNC_JWT_ALG/i)

    const edPair = generateKeyPairSync("ed25519")
    const rsaPair = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const edPem = edPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const rsaPem = rsaPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const edPubJwk = extractEd25519PublicJwk(edPair.publicKey)
    const rsaPubJwk = extractRsaPublicJwk(rsaPair.publicKey, "oa-legacy-rsa")

    assert.strictEqual(edPubJwk.kty, "OKP")
    assert.strictEqual(edPubJwk.crv, "Ed25519")
    assert.strictEqual(edPubJwk.use, "sig")
    assert.strictEqual(edPubJwk.alg, "EdDSA")
    assert.strictEqual(edPubJwk.kid, computeEd25519Kid(edPubJwk.x))
    assert.isUndefined((edPubJwk as unknown as Record<string, unknown>)["d"])

    // Passing private OKP JWK params in extra JWKS strictly strips `d`
    const rawPrivateEdJwk = {
      ...(edPair.privateKey.export({ format: "jwk" }) as Record<string, unknown>),
      kid: "oa-ed-extra"
    }
    const sanitizedMixed = parseExtraPublicJwks(
      JSON.stringify({ keys: [rawPrivateEdJwk, rsaPubJwk] })
    )
    assert.strictEqual(sanitizedMixed.length, 2)
    assert.strictEqual(sanitizedMixed[0]!.kty, "OKP")
    assert.isUndefined((sanitizedMixed[0] as unknown as Record<string, unknown>)["d"])
    assert.strictEqual(sanitizedMixed[1]!.kty, "RSA")

    // EdDSA service with RSA legacy key in extraPublicKeys + ML-DSA-65 sidecar PQ proof
    const pqSeedHex = "11".repeat(32)
    const cfgFromEnv = SyncTokenService.resolveConfigFromEnv({
      OA_SYNC_JWT_ALG: "EdDSA",
      OA_SYNC_JWT_PRIVATE_KEY_PEM: edPem,
      OA_SYNC_JWT_EXTRA_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [rsaPubJwk] }),
      OA_SYNC_JWT_MLDSA65_SEED_HEX: pqSeedHex,
      OA_SYNC_JWT_REQUIRE_PQ_PROOF: "1",
      OA_SYNC_JWT_ISSUER: "https://openagents.com",
      OA_SYNC_JWT_AUDIENCE: "openagents-sync"
    })
    const edSvc = SyncTokenService.make(cfgFromEnv)
    assert.strictEqual(edSvc.alg, "EdDSA")
    assert.isFalse(edSvc.ephemeral)
    assert.strictEqual(edSvc.kid, edPubJwk.kid)
    assert.isNotNull(edSvc.pqKid)
    assert.isNotNull(edSvc.pqPublicKeySpkiBase64Url)

    const jwks = edSvc.getJwks()
    assert.strictEqual(jwks.keys.length, 2)
    assert.deepStrictEqual(jwks.keys[0], edPubJwk)
    assert.deepStrictEqual(jwks.keys[1], rsaPubJwk)

    const nowMs = 1_760_000_000_000
    const mintedEd = await Effect.runPromise(
      edSvc.mintSyncToken(
        {
          accountId: "acct_eddsa",
          authMethod: "session_cookie",
          label: "EdDSA User",
          sessionId: "ses_eddsa_1"
        },
        { nowMs, ttlSeconds: 600, trust: "L2" }
      )
    )

    // Verify via service (verifies BOTH Ed25519 signature AND ML-DSA-65 hybrid PQ proof)
    const verifiedSvc = await Effect.runPromise(
      edSvc.verifySyncToken(mintedEd.token, { nowMs: nowMs + 10_000 })
    )
    assert.strictEqual(verifiedSvc.header.alg, "EdDSA")
    assert.strictEqual(verifiedSvc.header.kid, edPubJwk.kid)
    assert.strictEqual(verifiedSvc.header.pqAlg, "ML-DSA-65")
    assert.strictEqual(verifiedSvc.header.pqKid, edSvc.pqKid)
    assert.isTrue((verifiedSvc.header.pqSig ?? "").length > 1000)
    assert.strictEqual(verifiedSvc.claims.sub, "acct_eddsa")
    assert.strictEqual(verifiedSvc.claims.trust, "L2")

    // Verify directly via verifySyncToken with JWKS + pqPublicKeys
    const verifiedDirect = verifySyncToken(mintedEd.token, {
      jwks,
      pqPublicKeys: { [edSvc.pqKid!]: edSvc.pqPublicKeySpkiBase64Url! },
      requirePqProof: true,
      issuer: "https://openagents.com",
      audience: "openagents-sync",
      nowMs: nowMs + 10_000
    })
    assert.isTrue(verifiedDirect.ok)

    // Tampered ML-DSA-65 pqSig (even if re-signed or modified) fails verification
    const [hdrB64, payB64, sigB64] = mintedEd.token.split(".") as [string, string, string]
    const flippedSig = (sigB64[0] === "A" ? "B" : "A") + sigB64.slice(1)
    const badEdSig = verifySyncToken(`${hdrB64}.${payB64}.${flippedSig}`, {
      jwks,
      nowMs: nowMs + 10_000
    })
    assert.isFalse(badEdSig.ok)
    if (!badEdSig.ok) assert.strictEqual(badEdSig.code, "invalid_signature")

    // Wrong ML-DSA-65 public key (simulating tampered/forged pqSig) fails closed
    const otherPqSvc = SyncTokenService.make({
      alg: "EdDSA",
      privateKeyPem: edPem,
      mldsa65SeedHex: "22".repeat(32)
    })
    const wrongPqKeyRes = verifySyncToken(mintedEd.token, {
      jwks,
      pqPublicKeys: { [edSvc.pqKid!]: otherPqSvc.pqPublicKeySpkiBase64Url! },
      requirePqProof: true,
      nowMs: nowMs + 10_000
    })
    assert.isFalse(wrongPqKeyRes.ok)
    if (!wrongPqKeyRes.ok) assert.strictEqual(wrongPqKeyRes.code, "invalid_signature")

    // Legacy RS256 token signed with rsaPair verifies cleanly against the SAME rotated JWKS
    const rsaSvc = SyncTokenService.make({
      alg: "RS256",
      privateKeyPem: rsaPem,
      kid: "oa-legacy-rsa",
      issuer: "https://openagents.com",
      audience: "openagents-sync"
    })
    const mintedRsa = await Effect.runPromise(
      rsaSvc.mintSyncToken(
        {
          accountId: "acct_rsa_legacy",
          authMethod: "session_cookie",
          label: "RSA Legacy",
          sessionId: "ses_rsa_1"
        },
        { nowMs }
      )
    )
    const verifiedRsa = verifySyncToken(mintedRsa.token, {
      jwks,
      issuer: "https://openagents.com",
      audience: "openagents-sync",
      nowMs: nowMs + 10_000
    })
    assert.isTrue(verifiedRsa.ok)
    if (verifiedRsa.ok) assert.strictEqual(verifiedRsa.header.alg, "RS256")

    // Missing PQ proof rejected when requirePqProof=true
    const missingPqRes = verifySyncToken(mintedRsa.token, {
      jwks,
      requirePqProof: true,
      nowMs: nowMs + 10_000
    })
    assert.isFalse(missingPqRes.ok)
    if (!missingPqRes.ok) assert.strictEqual(missingPqRes.code, "invalid_signature")

    // Cross-algorithm confusion refusals:
    // 1. Header claims RS256 while referencing the Ed25519 OKP kid -> unsupported_alg
    const confusedRs256OnEdKid = `${Buffer.from(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: edPubJwk.kid }),
      "utf8"
    ).toString("base64url")}.${payB64}.${sigB64}`
    const conf1 = verifySyncToken(confusedRs256OnEdKid, { jwks, nowMs: nowMs + 10_000 })
    assert.isFalse(conf1.ok)
    if (!conf1.ok) assert.strictEqual(conf1.code, "unsupported_alg")

    // 2. Header claims EdDSA while referencing the RSA kid -> unsupported_alg
    const confusedEdOnRsaKid = `${Buffer.from(
      JSON.stringify({ alg: "EdDSA", typ: "JWT", kid: rsaPubJwk.kid }),
      "utf8"
    ).toString("base64url")}.${payB64}.${sigB64}`
    const conf2 = verifySyncToken(confusedEdOnRsaKid, { jwks, nowMs: nowMs + 10_000 })
    assert.isFalse(conf2.ok)
    if (!conf2.ok) assert.strictEqual(conf2.code, "unsupported_alg")

    // 3. alg: "none" with Ed25519 kid -> unsupported_alg
    const noneOnEdKid = `${Buffer.from(
      JSON.stringify({ alg: "none", typ: "JWT", kid: edPubJwk.kid }),
      "utf8"
    ).toString("base64url")}.${payB64}.${sigB64}`
    const conf3 = verifySyncToken(noneOnEdKid, { jwks, nowMs: nowMs + 10_000 })
    assert.isFalse(conf3.ok)
    if (!conf3.ok) assert.strictEqual(conf3.code, "unsupported_alg")

    // 4. Mismatched private key type (RSA PEM under alg="EdDSA") fails closed at construction
    assert.throws(
      () => SyncTokenService.make({ alg: "EdDSA", privateKeyPem: rsaPem }),
      /must be a ed25519 private key/i
    )
    assert.throws(
      () => SyncTokenService.make({ alg: "RS256", privateKeyPem: edPem }),
      /must be a rsa private key/i
    )
  })
})

describe("Auth.ts sid Compatibility (Fresh Cookies & Legacy Cookies)", () => {
  it("generates unique ses_<hex> on signSessionToken and preserves legacy cookies via ses_tok_ fallback", () => {
    const secret = "auth-sid-compat-secret-32-bytes!!"
    const nowMs = 1_760_000_000_000

    const t1 = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice" },
      secret,
      { nowMs, ttlSeconds: 3600 }
    )
    const t2 = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice" },
      secret,
      { nowMs, ttlSeconds: 3600 }
    )
    const p1 = verifySessionToken(t1, secret, nowMs + 1000)
    const p2 = verifySessionToken(t2, secret, nowMs + 1000)
    assert.isNotNull(p1)
    assert.isNotNull(p2)
    assert.match(p1!.sessionId ?? "", /^ses_[0-9a-f]{32}$/)
    assert.match(p2!.sessionId ?? "", /^ses_[0-9a-f]{32}$/)
    assert.notStrictEqual(p1!.sessionId, p2!.sessionId)

    // Explicit sessionId preserved
    const tExplicit = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", sessionId: "ses_custom_42" },
      secret,
      { nowMs, ttlSeconds: 3600 }
    )
    const pExplicit = verifySessionToken(tExplicit, secret, nowMs + 1000)
    assert.strictEqual(pExplicit?.sessionId, "ses_custom_42")

    // Legacy cookie (no `sid` in signed payload) still verifies with deterministic `ses_tok_` fallback
    const legacyToken = makeLegacySessionCookie(
      {
        sub: "acct_legacy",
        kind: "person",
        label: "Legacy User",
        email: "legacy@openagents.com",
        iat: Math.floor(nowMs / 1000),
        exp: Math.floor(nowMs / 1000) + 3600
      },
      secret
    )
    const pLegacyA = verifySessionToken(legacyToken, secret, nowMs + 1000)
    const pLegacyB = verifySessionToken(legacyToken, secret, nowMs + 2000)
    assert.isNotNull(pLegacyA)
    assert.strictEqual(pLegacyA?.accountId, "acct_legacy")
    assert.match(pLegacyA?.sessionId ?? "", /^ses_tok_[0-9a-f]{24}$/)
    assert.strictEqual(pLegacyA?.sessionId, pLegacyB?.sessionId)
  })
})

describe("HTTP Routes: /.well-known/jwks.json, /api/auth/sync-token, and Logout Revocation", () => {
  const buildTestHandler = (opts: {
    readonly authMode: "dev" | "required"
    readonly secret: string
    readonly workosEnabled: boolean
    readonly syncJwtAlg?: "RS256" | "EdDSA" | undefined
    readonly apiTokens?: ReadonlyMap<string, {
      readonly accountId: string
      readonly kind: "person" | "dev"
      readonly authMethod: "session_cookie" | "bearer" | "nip98" | "dev_local"
      readonly label: string
    }>
    readonly onConvexRevoke?: (payload: Record<string, unknown>) => void
  }) => {
    const syncLayer = SyncTokenService.layer({
      alg: opts.syncJwtAlg,
      issuer: "https://openagents.com",
      audience: "openagents-sync",
      convexUrl: "https://convex.openagents.com",
      convexInternalSecret: opts.onConvexRevoke ? "internal_revoke_secret" : undefined,
      fetchImpl: opts.onConvexRevoke
        ? async (_url, init) => {
          opts.onConvexRevoke!(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        : undefined
    })

    const workosLayer = opts.workosEnabled
      ? Layer.succeed(
        WorkOSService,
        WorkOSService.of({
          ...WorkOSService.makeDisabled(),
          enabled: true,
          clientId: "client_test"
        })
      )
      : WorkOSService.layerDisabled

    const testLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                Layer.succeed(
                  Auth,
                  Auth.make({
                    mode: opts.authMode,
                    sessionSecret: opts.secret,
                    apiTokens: opts.apiTokens ?? new Map(),
                    defaultDevAccount: "acct_local_dev"
                  })
                ),
                SessionEventStore.layerMemory,
                WorkerBackend.layerUnattached(),
                workosLayer
              )
            )
          ),
          syncLayer,
          WorkspaceService.layerFromEnv
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    return HttpRouter.toWebHandler(testLayer)
  }

  it("serves public JWKS, enforces auth, mints RS256 sync JWT for cookie & bearer, revokes on logout, and works with WorkOS disabled", async () => {
    const secret = "sync-token-http-test-secret-key!!"
    const revokedPushes: Array<Record<string, unknown>> = []
    const apiTokens = new Map([
      [
        "oa_pat_secret_1",
        {
          accountId: "acct_api_bot",
          kind: "person" as const,
          authMethod: "bearer" as const,
          label: "API Bot"
        }
      ]
    ])

    // workosEnabled: false tests Option A1 rollback safety (OA_WORKOS_ENABLED=0)
    const { handler, dispose } = buildTestHandler({
      authMode: "required",
      secret,
      workosEnabled: false,
      apiTokens,
      onConvexRevoke: (payload) => revokedPushes.push(payload)
    })

    try {
      // 1. GET /.well-known/jwks.json is public (no auth required), cacheable, CORS-open
      const jwksRes = await handler(new Request("https://openagents.com/.well-known/jwks.json"))
      assert.strictEqual(jwksRes.status, 200)
      assert.strictEqual(jwksRes.headers.get("cache-control"), "public, max-age=300")
      assert.strictEqual(jwksRes.headers.get("access-control-allow-origin"), "*")
      const jwks = (await jwksRes.json()) as {
        keys: ReadonlyArray<{
          kty: "RSA"
          use: "sig"
          alg: "RS256"
          kid: string
          n: string
          e: string
        }>
      }
      assert.strictEqual(jwks.keys.length, 1)
      assert.strictEqual(jwks.keys[0]!.kty, "RSA")
      assert.strictEqual(jwks.keys[0]!.alg, "RS256")
      assert.strictEqual(jwks.keys[0]!.use, "sig")
      assert.isTrue(jwks.keys[0]!.kid.length > 0)

      // 2. Unauthenticated POST /api/auth/sync-token returns 401 under mode="required"
      const unauthRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", { method: "POST" })
      )
      assert.strictEqual(unauthRes.status, 401)

      // 3. Signed session cookie mints valid RS256 sync JWT even when workosEnabled=false
      const cookieToken = signSessionToken(
        {
          accountId: "acct_chris",
          kind: "person",
          label: "Chris David",
          email: "chris@openagents.com",
          organizationId: "org_openagents"
        },
        secret
      )
      const cookieHeaders = { cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` }

      const mintCookieRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: cookieHeaders
        })
      )
      assert.strictEqual(mintCookieRes.status, 200)
      assert.strictEqual(mintCookieRes.headers.get("cache-control"), "no-store")
      const cookieMintBody = (await mintCookieRes.json()) as {
        token: string
        expiresAtMs: number
        issuer: string
        audience: string
        accountId: string
        sid: string
        convexUrl: string | null
      }
      assert.strictEqual(cookieMintBody.accountId, "acct_chris")
      assert.strictEqual(cookieMintBody.issuer, "https://openagents.com")
      assert.strictEqual(cookieMintBody.audience, "openagents-sync")
      assert.strictEqual(cookieMintBody.convexUrl, "https://convex.openagents.com")
      assert.match(cookieMintBody.sid, /^ses_[0-9a-f]{32}$/)
      assert.isTrue(cookieMintBody.expiresAtMs > Date.now())

      const verifiedCookieJwt = verifySyncToken(cookieMintBody.token, {
        jwks,
        issuer: "https://openagents.com",
        audience: "openagents-sync"
      })
      assert.isTrue(verifiedCookieJwt.ok)
      if (verifiedCookieJwt.ok) {
        assert.strictEqual(verifiedCookieJwt.claims.sub, "acct_chris")
        assert.strictEqual(verifiedCookieJwt.claims.sid, cookieMintBody.sid)
        assert.strictEqual(verifiedCookieJwt.claims.trust, "L1")
        assert.strictEqual(verifiedCookieJwt.claims.email, "chris@openagents.com")
        assert.strictEqual(verifiedCookieJwt.claims.orgId, "org_openagents")
        assert.strictEqual(verifiedCookieJwt.claims.name, "Chris David")
      }

      // 4. Bearer tokens (static API token AND signed session bearer) mint valid RS256 sync JWTs
      const mintBearerRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: { authorization: "Bearer oa_pat_secret_1" }
        })
      )
      assert.strictEqual(mintBearerRes.status, 200)
      const bearerBody = (await mintBearerRes.json()) as {
        token: string
        accountId: string
        sid: string
      }
      assert.strictEqual(bearerBody.accountId, "acct_api_bot")
      assert.match(bearerBody.sid, /^ses_tok_[0-9a-f]{24}$/)
      const verifiedBearerJwt = verifySyncToken(bearerBody.token, {
        jwks,
        issuer: "https://openagents.com",
        audience: "openagents-sync"
      })
      assert.isTrue(verifiedBearerJwt.ok)

      const signedBearer = signSessionToken(
        {
          accountId: "acct_desktop_user",
          kind: "person",
          label: "Desktop User",
          email: "desktop@openagents.com"
        },
        secret
      )
      const mintSignedBearerRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: { authorization: `Bearer ${signedBearer}` }
        })
      )
      assert.strictEqual(mintSignedBearerRes.status, 200)
      const signedBearerBody = (await mintSignedBearerRes.json()) as {
        token: string
        accountId: string
        sid: string
      }
      assert.strictEqual(signedBearerBody.accountId, "acct_desktop_user")
      assert.match(signedBearerBody.sid, /^ses_[0-9a-f]{32}$/)
      const verifiedSignedBearerJwt = verifySyncToken(signedBearerBody.token, {
        jwks,
        issuer: "https://openagents.com",
        audience: "openagents-sync"
      })
      assert.isTrue(verifiedSignedBearerJwt.ok)

      // 5. Legacy cookie without `sid` also mints valid sync JWT and revokes cleanly on GET /api/auth/logout
      const nowSec = Math.floor(Date.now() / 1000)
      const legacyCookie = makeLegacySessionCookie(
        {
          sub: "acct_legacy_http",
          kind: "person",
          label: "Legacy HTTP",
          iat: nowSec,
          exp: nowSec + 3600
        },
        secret
      )
      const legacyHeaders = { cookie: `${SESSION_COOKIE_NAME}=${legacyCookie}` }
      const legacyMintRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: legacyHeaders
        })
      )
      assert.strictEqual(legacyMintRes.status, 200)
      const legacyBody = (await legacyMintRes.json()) as { sid: string }
      assert.match(legacyBody.sid, /^ses_tok_[0-9a-f]{24}$/)

      const getLogoutRes = await handler(
        new Request("https://openagents.com/api/auth/logout", {
          method: "GET",
          headers: legacyHeaders
        })
      )
      assert.strictEqual(getLogoutRes.status, 302)
      assert.include(getLogoutRes.headers.get("set-cookie") ?? "", `${SESSION_COOKIE_NAME}=`)
      const legacyAfterLogout = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: legacyHeaders
        })
      )
      assert.strictEqual(legacyAfterLogout.status, 401)

      // 6. POST /api/auth/logout revokes cookie's sid, notifies Convex, clears cookie, and blocks replay
      const postLogoutRes = await handler(
        new Request("https://openagents.com/api/auth/logout", {
          method: "POST",
          headers: cookieHeaders
        })
      )
      assert.strictEqual(postLogoutRes.status, 200)
      assert.include(postLogoutRes.headers.get("set-cookie") ?? "", `${SESSION_COOKIE_NAME}=`)
      assert.isTrue(
        revokedPushes.some(
          (p) => p["accountId"] === "acct_chris" && p["sid"] === cookieMintBody.sid
        )
      )

      // Replaying the revoked cookie to /api/auth/sync-token MUST return 401
      const replayRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: cookieHeaders
        })
      )
      assert.strictEqual(replayRes.status, 401)

      // Meanwhile, a fresh login session cookie for the same account works cleanly (new sid)
      const freshCookieToken = signSessionToken(
        {
          accountId: "acct_chris",
          kind: "person",
          label: "Chris David",
          email: "chris@openagents.com"
        },
        secret
      )
      const freshMintRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${freshCookieToken}` }
        })
      )
      assert.strictEqual(freshMintRes.status, 200)
      const freshBody = (await freshMintRes.json()) as { sid: string }
      assert.notStrictEqual(freshBody.sid, cookieMintBody.sid)
    } finally {
      await dispose()
    }
  })

  it("allows dev-mode sync tokens cleanly and does not break dev_local on logout without cookie", async () => {
    const { handler, dispose } = buildTestHandler({
      authMode: "dev",
      secret: "dev-mode-secret",
      workosEnabled: false
    })
    try {
      const res1 = await handler(
        new Request("http://localhost:5173/api/auth/sync-token", { method: "POST" })
      )
      assert.strictEqual(res1.status, 200)
      const body1 = (await res1.json()) as { accountId: string; sid: string; token: string }
      assert.strictEqual(body1.accountId, "acct_local_dev")
      assert.match(body1.sid, /^ses_tok_[0-9a-f]{24}$/)

      const logoutRes = await handler(
        new Request("http://localhost:5173/api/auth/logout", { method: "POST" })
      )
      assert.strictEqual(logoutRes.status, 200)

      const res2 = await handler(
        new Request("http://localhost:5173/api/auth/sync-token", { method: "POST" })
      )
      assert.strictEqual(res2.status, 200)
    } finally {
      await dispose()
    }
  })

  it("populates Convex accounts profile via accounts:upsertProfile on /api/auth/sync-token with TTL dedup and graceful degradation (#14240)", async () => {
    const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const privateKeyPem = keyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
    const secret = "profile-sync-test-secret-key-!!"
    const profileCalls: Array<{
      readonly url: string
      readonly auth: string
      readonly path: string
      readonly args: Record<string, unknown>
    }> = []
    let failNextCall = false

    const syncLayer = SyncTokenService.layer({
      privateKeyPem,
      issuer: "https://openagents.com",
      audience: "openagents-sync",
      convexUrl: "https://convex.openagents.com",
      profileSyncTtlMs: 60_000,
      fetchImpl: async (url, init) => {
        if (failNextCall) {
          failNextCall = false
          return new Response(JSON.stringify({ status: "error", errorMessage: "transient" }), {
            status: 500
          })
        }
        const headers = (init?.headers ?? {}) as Record<string, string>
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly path: string
          readonly args: Record<string, unknown>
        }
        profileCalls.push({
          url: String(url),
          auth: headers["authorization"] ?? "",
          path: body.path,
          args: body.args
        })
        return new Response(JSON.stringify({ status: "success", value: { ok: true } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
    })

    const testLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          SessionHub.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                Layer.succeed(
                  Auth,
                  Auth.make({
                    mode: "required",
                    sessionSecret: secret,
                    apiTokens: new Map(),
                    defaultDevAccount: "acct_local_dev"
                  })
                ),
                SessionEventStore.layerMemory,
                WorkerBackend.layerUnattached(),
                WorkOSService.layerDisabled
              )
            )
          ),
          syncLayer,
          WorkspaceService.layerFromEnv
        )
      ),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(testLayer)
    try {
      const cookie = signSessionToken(
        {
          accountId: "wos_user_profile_test_1",
          kind: "person",
          label: "Test User",
          email: "test@example.test",
          organizationId: "org_test_1"
        },
        secret
      )
      const headers = { cookie: `${SESSION_COOKIE_NAME}=${cookie}` }

      // 1. Transient Convex error never blocks /api/auth/sync-token and is NOT cached
      failNextCall = true
      const res1 = await handler(
        new Request("https://openagents.com/api/auth/sync-token", { method: "POST", headers })
      )
      assert.strictEqual(res1.status, 200)
      assert.strictEqual(profileCalls.length, 0)

      // 2. Next request succeeds and upserts profile using the freshly minted Bearer JWT
      const res2 = await handler(
        new Request("https://openagents.com/api/auth/sync-token", { method: "POST", headers })
      )
      assert.strictEqual(res2.status, 200)
      const body2 = (await res2.json()) as { token: string }
      assert.strictEqual(profileCalls.length, 1)
      assert.strictEqual(profileCalls[0]!.url, "https://convex.openagents.com/api/mutation")
      assert.strictEqual(profileCalls[0]!.auth, `Bearer ${body2.token}`)
      assert.strictEqual(profileCalls[0]!.path, "accounts:upsertProfile")
      assert.deepStrictEqual(profileCalls[0]!.args, {
        email: "test@example.test",
        displayName: "Test User",
        workosOrgId: "org_test_1"
      })

      // 3. Repeated request with unchanged profile within TTL is deduplicated (no extra Convex write)
      const res3 = await handler(
        new Request("https://openagents.com/api/auth/sync-token", { method: "POST", headers })
      )
      assert.strictEqual(res3.status, 200)
      assert.strictEqual(profileCalls.length, 1)

      // 4. Updated profile metadata triggers a fresh upsert
      const updatedCookie = signSessionToken(
        {
          accountId: "wos_user_profile_test_1",
          kind: "person",
          label: "Updated User",
          email: "test@example.test",
          organizationId: "org_test_1"
        },
        secret
      )
      const res4 = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${updatedCookie}` }
        })
      )
      assert.strictEqual(res4.status, 200)
      assert.strictEqual(profileCalls.length, 2)
      assert.strictEqual(profileCalls[1]!.args["displayName"], "Updated User")

      // 5. Non-Convex account prefixes (e.g. npub_) are skipped without failing
      const npubCookie = signSessionToken(
        {
          accountId: "npub_test_no_convex_profile",
          kind: "person",
          label: "Nostr User"
        },
        secret
      )
      const res5 = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${npubCookie}` }
        })
      )
      assert.strictEqual(res5.status, 200)
      assert.strictEqual(profileCalls.length, 2)
    } finally {
      await dispose()
    }
  })

  it("serves RFC 8037 OKP/Ed25519 JWK at /.well-known/jwks.json and mints EdDSA sync JWTs when configured with alg=EdDSA", async () => {
    const secret = "eddsa-http-route-test-secret-key!!"
    const { handler, dispose } = buildTestHandler({
      authMode: "required",
      secret,
      workosEnabled: false,
      syncJwtAlg: "EdDSA"
    })
    try {
      const jwksRes = await handler(new Request("https://openagents.com/.well-known/jwks.json"))
      assert.strictEqual(jwksRes.status, 200)
      const jwks = (await jwksRes.json()) as {
        keys: ReadonlyArray<{
          kty: "OKP"
          crv: "Ed25519"
          use: "sig"
          alg: "EdDSA"
          kid: string
          x: string
        }>
      }
      assert.strictEqual(jwks.keys.length, 1)
      assert.strictEqual(jwks.keys[0]!.kty, "OKP")
      assert.strictEqual(jwks.keys[0]!.crv, "Ed25519")
      assert.strictEqual(jwks.keys[0]!.alg, "EdDSA")
      assert.strictEqual(jwks.keys[0]!.use, "sig")
      assert.isUndefined((jwks.keys[0] as unknown as Record<string, unknown>)["d"])

      const cookie = signSessionToken(
        { accountId: "acct_ed_http", kind: "person", label: "Ed HTTP" },
        secret
      )
      const mintRes = await handler(
        new Request("https://openagents.com/api/auth/sync-token", {
          method: "POST",
          headers: { cookie: `${SESSION_COOKIE_NAME}=${cookie}` }
        })
      )
      assert.strictEqual(mintRes.status, 200)
      const body = (await mintRes.json()) as { token: string; accountId: string }
      const verified = verifySyncToken(body.token, {
        jwks,
        issuer: "https://openagents.com",
        audience: "openagents-sync"
      })
      assert.isTrue(verified.ok)
      if (verified.ok) {
        assert.strictEqual(verified.header.alg, "EdDSA")
        assert.strictEqual(verified.claims.sub, "acct_ed_http")
      }
    } finally {
      await dispose()
    }
  })
})
