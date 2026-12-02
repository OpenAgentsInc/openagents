import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type JsonWebKey,
  type KeyObject
} from "node:crypto"
import { Clock, Data, Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import {
  assertSecureMcpEndpoint,
  canonicalizeResourceUri,
  type InsecureEndpointError
} from "./OAuthPolicy.ts"

/**
 * Pure Effect implementations of MCP `2026-07-28` OAuth 2.1 Advanced Extensions:
 *  1. M2M `client_credentials` (`client_secret_basic` + RFC 7523 / RFC 10070 `private_key_jwt` JWT Bearer assertion)
 *  2. Enterprise-Managed Authorization (RFC 8693 Token Exchange -> ID-JAG -> RFC 7523 JWT Bearer grant)
 *  3. DPoP (RFC 9449 Demonstrating Proof-of-Possession): ES256 keypair, RFC 7638 JWK thumbprint,
 *     `dpop+jwt` proof creation with `ath`/`nonce`, `use_dpop_nonce` retry, and server-side verifier
 */

export const JWT_BEARER_CLIENT_ASSERTION_TYPE =
  "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" as const
export const JWT_BEARER_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:jwt-bearer" as const
export const TOKEN_EXCHANGE_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:token-exchange" as const
export const ID_JAG_TOKEN_TYPE =
  "urn:ietf:params:oauth:token-type:id-jag" as const
export const ID_TOKEN_TYPE =
  "urn:ietf:params:oauth:token-type:id_token" as const
export const ACCESS_TOKEN_TYPE =
  "urn:ietf:params:oauth:token-type:access_token" as const

export class OAuthExtensionError extends Data.TaggedError("OAuthExtensionError")<{
  readonly kind: "client_credentials" | "enterprise_id_jag" | "dpop"
  readonly status?: number | undefined
  readonly oauthError?: string | undefined
  readonly message: string
}> {}

export interface DpopKeyPair {
  readonly publicKey: KeyObject
  readonly privateKey: KeyObject
  readonly publicJwk: {
    readonly kty: "EC"
    readonly crv: "P-256"
    readonly x: string
    readonly y: string
  }
  readonly jkt: string
}

export interface OAuthExtensionTokenResult {
  readonly accessToken: string
  readonly tokenType: string
  readonly scopes: ReadonlyArray<string>
  readonly expiresAtMs?: number | undefined
  readonly dpopNonce?: string | undefined
}

const b64urlJson = (obj: unknown): string =>
  Buffer.from(JSON.stringify(obj), "utf8").toString("base64url")

/**
 * Computes RFC 7638 SHA-256 JWK Thumbprint (`jkt`) for an EC P-256 public JWK.
 */
export const computeEcJwkThumbprint = (jwk: {
  readonly kty: "EC"
  readonly crv: string
  readonly x: string
  readonly y: string
}): string => {
  // RFC 7638 canonical lexicographic member order for EC: crv, kty, x, y
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y
  })
  return createHash("sha256").update(canonical, "utf8").digest("base64url")
}

/**
 * Generates an ES256 (P-256) keypair + RFC 7638 thumbprint for DPoP or `private_key_jwt`.
 */
export const generateDpopKeyPair = (): DpopKeyPair => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const exported = publicKey.export({ format: "jwk" }) as JsonWebKey
  const publicJwk = {
    kty: "EC" as const,
    crv: "P-256" as const,
    x: String(exported.x ?? ""),
    y: String(exported.y ?? "")
  }
  const jkt = computeEcJwkThumbprint(publicJwk)
  return { publicKey, privateKey, publicJwk, jkt }
}

/**
 * Strips query string and fragment per RFC 9449 Section 4.2 (`htu`).
 */
export const normalizeDpopHtu = (rawUrl: string): string => {
  const parsed = new URL(rawUrl)
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname || "/"}`
}

/**
 * Computes RFC 9449 `ath` (base64url SHA-256 hash of ASCII access token).
 */
export const computeDpopAth = (accessToken: string): string =>
  createHash("sha256").update(accessToken, "ascii").digest("base64url")

/**
 * Signs an ES256 JWT (`ieee-p1363` raw R||S signature format required by JWS/RFC 7515).
 */
export const signEs256Jwt = (
  privateKey: KeyObject,
  header: Record<string, unknown>,
  payload: Record<string, unknown>
): string => {
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`
  const sig = cryptoSign("sha256", Buffer.from(signingInput, "ascii"), {
    key: privateKey,
    dsaEncoding: "ieee-p1363"
  })
  return `${signingInput}.${sig.toString("base64url")}`
}

/**
 * Creates an RFC 9449 `dpop+jwt` proof JWT.
 */
export const createDpopProof = (options: {
  readonly keyPair: DpopKeyPair
  readonly method: string
  readonly url: string
  readonly accessToken?: string | undefined
  readonly nonce?: string | undefined
  readonly nowMs?: number | undefined
}): string => {
  const iat = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const header = {
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: options.keyPair.publicJwk
  }
  const payload: Record<string, unknown> = {
    jti: randomBytes(16).toString("base64url"),
    htm: options.method.toUpperCase(),
    htu: normalizeDpopHtu(options.url),
    iat,
    ...(options.accessToken !== undefined ? { ath: computeDpopAth(options.accessToken) } : {}),
    ...(options.nonce !== undefined ? { nonce: options.nonce } : {})
  }
  return signEs256Jwt(options.keyPair.privateKey, header, payload)
}

export interface VerifiedDpopProof {
  readonly jkt: string
  readonly jti: string
  readonly htm: string
  readonly htu: string
  readonly iat: number
  readonly ath?: string | undefined
  readonly nonce?: string | undefined
}

/**
 * Verifies an incoming RFC 9449 `DPoP` header proof JWT (signature, `typ`, `htm`, `htu`,
 * `iat` skew, single-use `jti` replay set, optional `ath`, `jkt`, and `nonce`).
 */
export const verifyDpopProof = (options: {
  readonly proofJwt: string | null | undefined
  readonly expectedMethod: string
  readonly expectedUrl: string
  readonly accessToken?: string | undefined
  readonly expectedJkt?: string | undefined
  readonly expectedNonce?: string | undefined
  readonly seenJtis?: Set<string> | undefined
  readonly nowMs?: number | undefined
  readonly maxSkewSeconds?: number | undefined
}): Effect.Effect<VerifiedDpopProof, OAuthExtensionError> =>
  Effect.suspend(() => {
    const raw = (options.proofJwt ?? "").trim()
    const parts = raw.split(".")
    if (parts.length !== 3) {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "Malformed DPoP JWT" }))
    }
    let header: Record<string, unknown>
    let payload: Record<string, unknown>
    try {
      header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as Record<string, unknown>
      payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>
    } catch {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "Unparseable DPoP JWT JSON" }))
    }

    if (header["typ"] !== "dpop+jwt" || header["alg"] !== "ES256") {
      return Effect.fail(
        new OAuthExtensionError({
          kind: "dpop",
          message: "DPoP header must specify typ='dpop+jwt' and alg='ES256'"
        })
      )
    }

    const jwkRaw = header["jwk"]
    if (typeof jwkRaw !== "object" || jwkRaw === null || Array.isArray(jwkRaw)) {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "DPoP header missing public jwk" }))
    }
    const jwkRec = jwkRaw as Record<string, unknown>
    if (jwkRec["d"] !== undefined) {
      return Effect.fail(
        new OAuthExtensionError({ kind: "dpop", message: "DPoP jwk MUST NOT contain private key material" })
      )
    }
    if (
      jwkRec["kty"] !== "EC" ||
      jwkRec["crv"] !== "P-256" ||
      typeof jwkRec["x"] !== "string" ||
      typeof jwkRec["y"] !== "string"
    ) {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "Unsupported DPoP jwk curve/type" }))
    }

    const publicJwk = {
      kty: "EC" as const,
      crv: "P-256" as const,
      x: jwkRec["x"],
      y: jwkRec["y"]
    }

    let sigOk = false
    try {
      const pubKey = createPublicKey({ key: publicJwk, format: "jwk" })
      const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "ascii")
      const sig = Buffer.from(parts[2]!, "base64url")
      sigOk = cryptoVerify("sha256", signingInput, { key: pubKey, dsaEncoding: "ieee-p1363" }, sig)
    } catch {
      sigOk = false
    }
    if (!sigOk) {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "Invalid DPoP signature" }))
    }

    const jkt = computeEcJwkThumbprint(publicJwk)
    if (options.expectedJkt !== undefined && jkt !== options.expectedJkt) {
      return Effect.fail(
        new OAuthExtensionError({ kind: "dpop", message: "DPoP key thumbprint does not match bound cnf.jkt" })
      )
    }

    const htm = typeof payload["htm"] === "string" ? payload["htm"].toUpperCase() : ""
    const htu = typeof payload["htu"] === "string" ? payload["htu"] : ""
    const jti = typeof payload["jti"] === "string" ? payload["jti"] : ""
    const iat = typeof payload["iat"] === "number" ? payload["iat"] : NaN

    if (htm !== options.expectedMethod.toUpperCase()) {
      return Effect.fail(
        new OAuthExtensionError({ kind: "dpop", message: `DPoP htm '${htm}' does not match '${options.expectedMethod}'` })
      )
    }
    const expectedHtu = normalizeDpopHtu(options.expectedUrl)
    if (htu !== expectedHtu) {
      return Effect.fail(
        new OAuthExtensionError({ kind: "dpop", message: `DPoP htu '${htu}' does not match '${expectedHtu}'` })
      )
    }
    if (jti.length === 0 || !Number.isFinite(iat)) {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "DPoP missing jti or iat" }))
    }
    const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
    const maxSkew = options.maxSkewSeconds ?? 120
    if (Math.abs(nowSec - iat) > maxSkew) {
      return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "DPoP iat outside allowed clock window" }))
    }
    if (options.seenJtis) {
      if (options.seenJtis.has(jti)) {
        return Effect.fail(new OAuthExtensionError({ kind: "dpop", message: "DPoP jti replay detected" }))
      }
      options.seenJtis.add(jti)
    }
    const ath = typeof payload["ath"] === "string" ? payload["ath"] : undefined
    if (options.accessToken !== undefined) {
      const expectedAth = computeDpopAth(options.accessToken)
      if (ath !== expectedAth) {
        return Effect.fail(
          new OAuthExtensionError({ kind: "dpop", message: "DPoP ath does not match presented access token" })
        )
      }
    }
    const nonce = typeof payload["nonce"] === "string" ? payload["nonce"] : undefined
    if (options.expectedNonce !== undefined && nonce !== options.expectedNonce) {
      return Effect.fail(
        new OAuthExtensionError({ kind: "dpop", message: "DPoP nonce mismatch or missing" })
      )
    }

    return Effect.succeed({
      jkt,
      jti,
      htm,
      htu,
      iat,
      ...(ath !== undefined ? { ath } : {}),
      ...(nonce !== undefined ? { nonce } : {})
    })
  })

/**
 * Signs an RFC 7523 / RFC 10070 `private_key_jwt` client authentication assertion.
 */
export const createClientJwtAssertion = (options: {
  readonly clientId: string
  readonly audience: string
  readonly privateKey: KeyObject
  readonly kid?: string | undefined
  readonly lifetimeSeconds?: number | undefined
  readonly nowMs?: number | undefined
}): string => {
  const iat = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const exp = iat + Math.max(10, Math.min(300, options.lifetimeSeconds ?? 60))
  return signEs256Jwt(
    options.privateKey,
    {
      typ: "client-authentication+jwt",
      alg: "ES256",
      ...(options.kid ? { kid: options.kid } : {})
    },
    {
      iss: options.clientId,
      sub: options.clientId,
      aud: options.audience,
      jti: randomBytes(16).toString("base64url"),
      iat,
      exp
    }
  )
}

const parseScopes = (raw: unknown): ReadonlyArray<string> =>
  typeof raw === "string"
    ? raw
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : []

const postExtensionTokenForm = (options: {
  readonly kind: "client_credentials" | "enterprise_id_jag" | "dpop"
  readonly tokenEndpoint: string
  readonly form: Record<string, string>
  readonly basicAuth?: { readonly clientId: string; readonly clientSecret: string } | undefined
  readonly dpopKeyPair?: DpopKeyPair | undefined
  readonly initialDpopNonce?: string | undefined
}): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | InsecureEndpointError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const http = yield* HttpClient.HttpClient
    yield* assertSecureMcpEndpoint(options.tokenEndpoint)

    const sendOnce = (dpopNonce?: string | undefined) =>
      Effect.gen(function*() {
        const params = new URLSearchParams()
        for (const [k, v] of Object.entries(options.form)) {
          if (v.length > 0) params.set(k, v)
        }
        let req = HttpClientRequest.post(options.tokenEndpoint).pipe(
          HttpClientRequest.setHeader("accept", "application/json"),
          HttpClientRequest.setHeader("content-type", "application/x-www-form-urlencoded"),
          HttpClientRequest.bodyText(params.toString(), "application/x-www-form-urlencoded")
        )
        if (options.basicAuth) {
          const basic = Buffer.from(
            `${options.basicAuth.clientId}:${options.basicAuth.clientSecret}`,
            "utf8"
          ).toString("base64")
          req = HttpClientRequest.setHeader(req, "authorization", `Basic ${basic}`)
        }
        if (options.dpopKeyPair) {
          const nowMs = yield* Clock.currentTimeMillis
          const proof = createDpopProof({
            keyPair: options.dpopKeyPair,
            method: "POST",
            url: options.tokenEndpoint,
            nonce: dpopNonce,
            nowMs
          })
          req = HttpClientRequest.setHeader(req, "dpop", proof)
        }
        const res = yield* http.execute(req).pipe(
          Effect.mapError(
            (err) =>
              new OAuthExtensionError({
                kind: options.kind,
                message: `Token request failed: ${String(err)}`
              })
          )
        )
        const body = (yield* res.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
          string,
          unknown
        >
        const nextNonce = res.headers["dpop-nonce"]
        return { status: res.status, body, nextNonce }
      })

    let attempt = yield* sendOnce(options.initialDpopNonce)
    // RFC 9449 Section 8: automatic single retry on `use_dpop_nonce`
    if (
      options.dpopKeyPair &&
      attempt.status === 400 &&
      attempt.body["error"] === "use_dpop_nonce" &&
      typeof attempt.nextNonce === "string" &&
      attempt.nextNonce.length > 0
    ) {
      attempt = yield* sendOnce(attempt.nextNonce)
    }

    if (attempt.status < 200 || attempt.status >= 300) {
      const oauthError = typeof attempt.body["error"] === "string" ? attempt.body["error"] : undefined
      const desc =
        typeof attempt.body["error_description"] === "string"
          ? attempt.body["error_description"]
          : `Token endpoint returned HTTP ${attempt.status}`
      return yield* Effect.fail(
        new OAuthExtensionError({
          kind: options.kind,
          status: attempt.status,
          ...(oauthError !== undefined ? { oauthError } : {}),
          message: desc
        })
      )
    }

    const accessToken =
      typeof attempt.body["access_token"] === "string" ? attempt.body["access_token"].trim() : ""
    if (accessToken.length === 0) {
      return yield* Effect.fail(
        new OAuthExtensionError({
          kind: options.kind,
          status: attempt.status,
          message: "Token response missing access_token"
        })
      )
    }
    const tokenType =
      typeof attempt.body["token_type"] === "string" && attempt.body["token_type"].trim().length > 0
        ? attempt.body["token_type"].trim()
        : options.dpopKeyPair
          ? "DPoP"
          : "Bearer"
    const nowMs = yield* Clock.currentTimeMillis
    const expiresIn =
      typeof attempt.body["expires_in"] === "number" &&
      Number.isFinite(attempt.body["expires_in"]) &&
      attempt.body["expires_in"] > 0
        ? attempt.body["expires_in"]
        : undefined

    return {
      accessToken,
      tokenType,
      scopes: parseScopes(attempt.body["scope"]),
      ...(expiresIn !== undefined ? { expiresAtMs: nowMs + Math.floor(expiresIn * 1000) } : {}),
      ...(typeof attempt.nextNonce === "string" ? { dpopNonce: attempt.nextNonce } : {})
    }
  })

/**
 * M2M `client_credentials` grant supporting `client_secret_basic`, `private_key_jwt`
 * (RFC 7523 / RFC 10070), RFC 8707 `resource`, and optional RFC 9449 DPoP binding.
 */
export const requestClientCredentialsToken = (options: {
  readonly tokenEndpoint: string
  readonly resourceUrl: string
  readonly clientId: string
  readonly auth:
    | { readonly kind: "client_secret_basic"; readonly clientSecret: string }
    | { readonly kind: "private_key_jwt"; readonly privateKey: KeyObject; readonly kid?: string | undefined; readonly audience?: string | undefined }
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly dpopKeyPair?: DpopKeyPair | undefined
}): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | InsecureEndpointError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const resourceUri = yield* canonicalizeResourceUri(options.resourceUrl)
    const nowMs = yield* Clock.currentTimeMillis
    const form: Record<string, string> = {
      grant_type: "client_credentials",
      resource: resourceUri,
      ...(options.scopes && options.scopes.length > 0 ? { scope: options.scopes.join(" ") } : {})
    }
    let basicAuth: { readonly clientId: string; readonly clientSecret: string } | undefined
    if (options.auth.kind === "client_secret_basic") {
      basicAuth = { clientId: options.clientId, clientSecret: options.auth.clientSecret }
    } else {
      form["client_id"] = options.clientId
      form["client_assertion_type"] = JWT_BEARER_CLIENT_ASSERTION_TYPE
      form["client_assertion"] = createClientJwtAssertion({
        clientId: options.clientId,
        audience: options.auth.audience ?? options.tokenEndpoint,
        privateKey: options.auth.privateKey,
        kid: options.auth.kid,
        nowMs
      })
    }

    return yield* postExtensionTokenForm({
      kind: "client_credentials",
      tokenEndpoint: options.tokenEndpoint,
      form,
      basicAuth,
      dpopKeyPair: options.dpopKeyPair
    })
  })

/**
 * Enterprise-Managed Authorization Step 1 (RFC 8693 Token Exchange):
 * Exchanges an Enterprise IdP `subject_token` for an Identity Assertion Authorization Grant (ID-JAG).
 */
export const exchangeSubjectTokenForIdJag = (options: {
  readonly idpTokenEndpoint: string
  readonly mcpAsIssuer: string
  readonly resourceUrl: string
  readonly subjectToken: string
  readonly subjectTokenType?: typeof ID_TOKEN_TYPE | typeof ACCESS_TOKEN_TYPE | undefined
  readonly idpClientId: string
  readonly idpClientSecret?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
}): Effect.Effect<{ readonly idJag: string; readonly issuedTokenType: string }, OAuthExtensionError | InsecureEndpointError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const http = yield* HttpClient.HttpClient
    yield* assertSecureMcpEndpoint(options.idpTokenEndpoint)
    const resourceUri = yield* canonicalizeResourceUri(options.resourceUrl)
    const params = new URLSearchParams()
    params.set("grant_type", TOKEN_EXCHANGE_GRANT_TYPE)
    params.set("requested_token_type", ID_JAG_TOKEN_TYPE)
    params.set("audience", options.mcpAsIssuer.trim().replace(/\/+$/, ""))
    params.set("resource", resourceUri)
    params.set("subject_token", options.subjectToken)
    params.set("subject_token_type", options.subjectTokenType ?? ID_TOKEN_TYPE)
    params.set("client_id", options.idpClientId)
    if (options.scopes && options.scopes.length > 0) {
      params.set("scope", options.scopes.join(" "))
    }

    let req = HttpClientRequest.post(options.idpTokenEndpoint).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.setHeader("content-type", "application/x-www-form-urlencoded"),
      HttpClientRequest.bodyText(params.toString(), "application/x-www-form-urlencoded")
    )
    if (options.idpClientSecret) {
      const basic = Buffer.from(`${options.idpClientId}:${options.idpClientSecret}`, "utf8").toString("base64")
      req = HttpClientRequest.setHeader(req, "authorization", `Basic ${basic}`)
    }
    const res = yield* http.execute(req).pipe(
      Effect.mapError(
        (err) =>
          new OAuthExtensionError({
            kind: "enterprise_id_jag",
            message: `IdP token exchange failed: ${String(err)}`
          })
      )
    )
    const body = (yield* res.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<string, unknown>
    if (res.status < 200 || res.status >= 300) {
      return yield* Effect.fail(
        new OAuthExtensionError({
          kind: "enterprise_id_jag",
          status: res.status,
          ...(typeof body["error"] === "string" ? { oauthError: body["error"] } : {}),
          message:
            typeof body["error_description"] === "string"
              ? body["error_description"]
              : `IdP token exchange returned HTTP ${res.status}`
        })
      )
    }
    const issuedType = typeof body["issued_token_type"] === "string" ? body["issued_token_type"] : ""
    const idJag = typeof body["access_token"] === "string" ? body["access_token"].trim() : ""
    if (idJag.length === 0 || (issuedType.length > 0 && issuedType !== ID_JAG_TOKEN_TYPE)) {
      return yield* Effect.fail(
        new OAuthExtensionError({
          kind: "enterprise_id_jag",
          status: res.status,
          message: `Unexpected ID-JAG response (issued_token_type='${issuedType}')`
        })
      )
    }
    return { idJag, issuedTokenType: issuedType || ID_JAG_TOKEN_TYPE }
  })

/**
 * Enterprise-Managed Authorization Step 2 (RFC 7523 JWT Bearer Grant):
 * Redeems an ID-JAG at the MCP Authorization Server for an audience-bound MCP access token.
 */
export const redeemIdJagForMcpToken = (options: {
  readonly mcpTokenEndpoint: string
  readonly resourceUrl: string
  readonly idJag: string
  readonly clientId: string
  readonly clientSecret?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly dpopKeyPair?: DpopKeyPair | undefined
}): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | InsecureEndpointError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const resourceUri = yield* canonicalizeResourceUri(options.resourceUrl)
    return yield* postExtensionTokenForm({
      kind: "enterprise_id_jag",
      tokenEndpoint: options.mcpTokenEndpoint,
      form: {
        grant_type: JWT_BEARER_GRANT_TYPE,
        assertion: options.idJag,
        resource: resourceUri,
        client_id: options.clientId,
        ...(options.scopes && options.scopes.length > 0 ? { scope: options.scopes.join(" ") } : {})
      },
      basicAuth: options.clientSecret
        ? { clientId: options.clientId, clientSecret: options.clientSecret }
        : undefined,
      dpopKeyPair: options.dpopKeyPair
    })
  })

/**
 * Full 2-step Enterprise-Managed Authorization flow (RFC 8693 ID-JAG -> MCP access token).
 */
export const runEnterpriseManagedAuth = (options: {
  readonly idpTokenEndpoint: string
  readonly mcpAsIssuer: string
  readonly mcpTokenEndpoint: string
  readonly resourceUrl: string
  readonly subjectToken: string
  readonly subjectTokenType?: typeof ID_TOKEN_TYPE | typeof ACCESS_TOKEN_TYPE | undefined
  readonly idpClientId: string
  readonly idpClientSecret?: string | undefined
  readonly mcpClientId: string
  readonly mcpClientSecret?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly dpopKeyPair?: DpopKeyPair | undefined
}): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | InsecureEndpointError, HttpClient.HttpClient> =>
  Effect.gen(function*() {
    const { idJag } = yield* exchangeSubjectTokenForIdJag({
      idpTokenEndpoint: options.idpTokenEndpoint,
      mcpAsIssuer: options.mcpAsIssuer,
      resourceUrl: options.resourceUrl,
      subjectToken: options.subjectToken,
      subjectTokenType: options.subjectTokenType,
      idpClientId: options.idpClientId,
      idpClientSecret: options.idpClientSecret,
      scopes: options.scopes
    })
    return yield* redeemIdJagForMcpToken({
      mcpTokenEndpoint: options.mcpTokenEndpoint,
      resourceUrl: options.resourceUrl,
      idJag,
      clientId: options.mcpClientId,
      clientSecret: options.mcpClientSecret,
      scopes: options.scopes,
      dpopKeyPair: options.dpopKeyPair
    })
  })
