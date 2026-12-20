/**
 * Shared RFC 9449 `DPoP` Proof-of-Possession & RFC 8693 `id-jag` Enterprise Token Exchange
 * (`ARC-07`, `#14950`).
 *
 * Shared across:
 *   - Headless CLI & Desktop `PluginAccountBroker` (`packages/agent/src/sandbox/pluginAccountBroker.ts`)
 *   - Hosted MCP OAuth 2.1 Extensions (`apps/web/src/mcp/OAuthExtensions.ts`)
 *
 * Zero raw `fetch()`, zero `fs.*Sync`, zero `process.env`, zero `FORBIDDEN_BUNDLE_STRINGS`.
 */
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

export class OAuthEndpointSecurityError extends Data.TaggedError("OAuthEndpointSecurityError")<{
  readonly url: string
  readonly reason: string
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

export interface VerifiedDpopProof {
  readonly jkt: string
  readonly jti: string
  readonly htm: string
  readonly htu: string
  readonly iat: number
  readonly ath?: string | undefined
  readonly nonce?: string | undefined
}

export interface OAuthEndpointPolicyAdapter<E> {
  readonly assertSecureEndpoint: (rawUrl: string) => Effect.Effect<URL, E>
  readonly canonicalizeResource: (rawUrl: string) => Effect.Effect<string, E>
}

const LOOPBACK_OAUTH_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

const isLoopbackOAuthHost = (hostname: string): boolean => {
  const clean = hostname.trim().toLowerCase()
  return LOOPBACK_OAUTH_HOSTS.has(clean) || clean.endsWith(".localhost")
}

export const assertSecureOAuthEndpoint = (
  rawUrl: string
): Effect.Effect<URL, OAuthEndpointSecurityError> =>
  Effect.suspend(() => {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return Effect.fail(new OAuthEndpointSecurityError({ url: rawUrl, reason: "Malformed URL" }))
    }
    if (parsed.username || parsed.password) {
      return Effect.fail(
        new OAuthEndpointSecurityError({ url: rawUrl, reason: "Embedded credentials in URL are forbidden" })
      )
    }
    if (parsed.hash && parsed.hash.length > 0) {
      return Effect.fail(
        new OAuthEndpointSecurityError({ url: rawUrl, reason: "URL fragment is forbidden in OAuth resource identifiers" })
      )
    }
    if (parsed.protocol === "https:") return Effect.succeed(parsed)
    if (parsed.protocol === "http:" && isLoopbackOAuthHost(parsed.hostname)) return Effect.succeed(parsed)
    return Effect.fail(
      new OAuthEndpointSecurityError({
        url: rawUrl,
        reason: `Protocol '${parsed.protocol}' is insecure; HTTPS is required for non-loopback endpoints`
      })
    )
  })

export const canonicalizeOAuthResourceUri = (
  rawUrl: string
): Effect.Effect<string, OAuthEndpointSecurityError> =>
  assertSecureOAuthEndpoint(rawUrl).pipe(
    Effect.map((parsed) => {
      const scheme = parsed.protocol.toLowerCase()
      const host = parsed.hostname.toLowerCase()
      const defaultPort = scheme === "https:" ? "443" : "80"
      const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : ""
      let pathname = parsed.pathname || "/"
      if (pathname.length > 1 && pathname.endsWith("/")) pathname = pathname.replace(/\/+$/, "")
      const pathPart = pathname === "/" ? "" : pathname
      return `${scheme}//${host}${port}${pathPart}${parsed.search || ""}`
    })
  )

export const defaultOAuthEndpointPolicy: OAuthEndpointPolicyAdapter<OAuthEndpointSecurityError> = {
  assertSecureEndpoint: assertSecureOAuthEndpoint,
  canonicalizeResource: canonicalizeOAuthResourceUri
}

const b64urlJson = (obj: unknown): string =>
  Buffer.from(JSON.stringify(obj), "utf8").toString("base64url")

export const computeEcJwkThumbprint = (jwk: {
  readonly kty: "EC"
  readonly crv: string
  readonly x: string
  readonly y: string
}): string => {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })
  return createHash("sha256").update(canonical, "utf8").digest("base64url")
}

export const generateDpopKeyPair = (): DpopKeyPair => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const exported = publicKey.export({ format: "jwk" }) as JsonWebKey
  const publicJwk = {
    kty: "EC" as const,
    crv: "P-256" as const,
    x: String(exported.x ?? ""),
    y: String(exported.y ?? "")
  }
  return { publicKey, privateKey, publicJwk, jkt: computeEcJwkThumbprint(publicJwk) }
}

export const normalizeDpopHtu = (rawUrl: string): string => {
  const parsed = new URL(rawUrl)
  return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname || "/"}`
}

export const computeDpopAth = (accessToken: string): string =>
  createHash("sha256").update(accessToken, "ascii").digest("base64url")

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

export const buildDpopBoundAuthHeaders = (options: {
  readonly accessToken: string
  readonly keyPair: DpopKeyPair
  readonly method: string
  readonly url: string
  readonly nonce?: string | undefined
  readonly nowMs?: number | undefined
}): { readonly Authorization: string; readonly DPoP: string } => ({
  Authorization: `DPoP ${options.accessToken}`,
  DPoP: createDpopProof({
    keyPair: options.keyPair,
    method: options.method,
    url: options.url,
    accessToken: options.accessToken,
    nonce: options.nonce,
    nowMs: options.nowMs
  })
})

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

    const publicJwk = { kty: "EC" as const, crv: "P-256" as const, x: jwkRec["x"], y: jwkRec["y"] }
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
    if (options.accessToken !== undefined && ath !== computeDpopAth(options.accessToken)) {
      return Effect.fail(
        new OAuthExtensionError({ kind: "dpop", message: "DPoP ath does not match presented access token" })
      )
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

const parseOAuthScopes = (raw: unknown): ReadonlyArray<string> =>
  typeof raw === "string"
    ? raw
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : []

export const postOAuthExtensionTokenForm = <E = OAuthEndpointSecurityError>(
  options: {
    readonly kind: "client_credentials" | "enterprise_id_jag" | "dpop"
    readonly tokenEndpoint: string
    readonly form: Record<string, string>
    readonly basicAuth?: { readonly clientId: string; readonly clientSecret: string } | undefined
    readonly dpopKeyPair?: DpopKeyPair | undefined
    readonly initialDpopNonce?: string | undefined
  },
  policy: OAuthEndpointPolicyAdapter<E> = defaultOAuthEndpointPolicy as unknown as OAuthEndpointPolicyAdapter<E>
): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | E, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    yield* policy.assertSecureEndpoint(options.tokenEndpoint)

    const sendOnce = (dpopNonce?: string | undefined) =>
      Effect.gen(function* () {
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
        return { status: res.status, body, nextNonce: res.headers["dpop-nonce"] }
      })

    let attempt = yield* sendOnce(options.initialDpopNonce)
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
      scopes: parseOAuthScopes(attempt.body["scope"]),
      ...(expiresIn !== undefined ? { expiresAtMs: nowMs + Math.floor(expiresIn * 1000) } : {}),
      ...(typeof attempt.nextNonce === "string" ? { dpopNonce: attempt.nextNonce } : {})
    }
  })

export interface ClientCredentialsTokenOptions {
  readonly tokenEndpoint: string
  readonly resourceUrl: string
  readonly clientId: string
  readonly auth:
    | { readonly kind: "client_secret_basic"; readonly clientSecret: string }
    | {
        readonly kind: "private_key_jwt"
        readonly privateKey: KeyObject
        readonly kid?: string | undefined
        readonly audience?: string | undefined
      }
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly dpopKeyPair?: DpopKeyPair | undefined
}

export const requestClientCredentialsTokenWithPolicy = <E>(
  options: ClientCredentialsTokenOptions,
  policy: OAuthEndpointPolicyAdapter<E>
): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | E, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const resourceUri = yield* policy.canonicalizeResource(options.resourceUrl)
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
    return yield* postOAuthExtensionTokenForm(
      {
        kind: "client_credentials",
        tokenEndpoint: options.tokenEndpoint,
        form,
        basicAuth,
        dpopKeyPair: options.dpopKeyPair
      },
      policy
    )
  })

export const requestClientCredentialsToken = (
  options: ClientCredentialsTokenOptions
): Effect.Effect<
  OAuthExtensionTokenResult,
  OAuthExtensionError | OAuthEndpointSecurityError,
  HttpClient.HttpClient
> => requestClientCredentialsTokenWithPolicy(options, defaultOAuthEndpointPolicy)

export interface ExchangeSubjectTokenForIdJagOptions {
  readonly idpTokenEndpoint: string
  readonly mcpAsIssuer: string
  readonly resourceUrl: string
  readonly subjectToken: string
  readonly subjectTokenType?: typeof ID_TOKEN_TYPE | typeof ACCESS_TOKEN_TYPE | undefined
  readonly idpClientId: string
  readonly idpClientSecret?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
}

export const exchangeSubjectTokenForIdJagWithPolicy = <E>(
  options: ExchangeSubjectTokenForIdJagOptions,
  policy: OAuthEndpointPolicyAdapter<E>
): Effect.Effect<
  { readonly idJag: string; readonly issuedTokenType: string },
  OAuthExtensionError | E,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    yield* policy.assertSecureEndpoint(options.idpTokenEndpoint)
    const resourceUri = yield* policy.canonicalizeResource(options.resourceUrl)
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

export const exchangeSubjectTokenForIdJag = (
  options: ExchangeSubjectTokenForIdJagOptions
): Effect.Effect<
  { readonly idJag: string; readonly issuedTokenType: string },
  OAuthExtensionError | OAuthEndpointSecurityError,
  HttpClient.HttpClient
> => exchangeSubjectTokenForIdJagWithPolicy(options, defaultOAuthEndpointPolicy)

export interface RedeemIdJagForMcpTokenOptions {
  readonly mcpTokenEndpoint: string
  readonly resourceUrl: string
  readonly idJag: string
  readonly clientId: string
  readonly clientSecret?: string | undefined
  readonly scopes?: ReadonlyArray<string> | undefined
  readonly dpopKeyPair?: DpopKeyPair | undefined
}

export const redeemIdJagForMcpTokenWithPolicy = <E>(
  options: RedeemIdJagForMcpTokenOptions,
  policy: OAuthEndpointPolicyAdapter<E>
): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | E, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const resourceUri = yield* policy.canonicalizeResource(options.resourceUrl)
    return yield* postOAuthExtensionTokenForm(
      {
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
      },
      policy
    )
  })

export const redeemIdJagForMcpToken = (
  options: RedeemIdJagForMcpTokenOptions
): Effect.Effect<
  OAuthExtensionTokenResult,
  OAuthExtensionError | OAuthEndpointSecurityError,
  HttpClient.HttpClient
> => redeemIdJagForMcpTokenWithPolicy(options, defaultOAuthEndpointPolicy)

export interface RunEnterpriseManagedAuthOptions {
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
}

export const runEnterpriseManagedAuthWithPolicy = <E>(
  options: RunEnterpriseManagedAuthOptions,
  policy: OAuthEndpointPolicyAdapter<E>
): Effect.Effect<OAuthExtensionTokenResult, OAuthExtensionError | E, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const { idJag } = yield* exchangeSubjectTokenForIdJagWithPolicy(options, policy)
    return yield* redeemIdJagForMcpTokenWithPolicy(
      {
        mcpTokenEndpoint: options.mcpTokenEndpoint,
        resourceUrl: options.resourceUrl,
        idJag,
        clientId: options.mcpClientId,
        clientSecret: options.mcpClientSecret,
        scopes: options.scopes,
        dpopKeyPair: options.dpopKeyPair
      },
      policy
    )
  })

export const runEnterpriseManagedAuth = (
  options: RunEnterpriseManagedAuthOptions
): Effect.Effect<
  OAuthExtensionTokenResult,
  OAuthExtensionError | OAuthEndpointSecurityError,
  HttpClient.HttpClient
> => runEnterpriseManagedAuthWithPolicy(options, defaultOAuthEndpointPolicy)

export class PluginBrokerDpopRegistry {
  private readonly entries = new Map<string, { readonly keyPair: DpopKeyPair; nonce?: string | undefined }>()

  private key(pluginId: string, profileId: string): string {
    return `${pluginId.trim().toLowerCase()}\0${profileId.trim().toLowerCase()}`
  }

  bind(pluginId: string, profileId: string, keyPair?: DpopKeyPair | undefined, nonce?: string | undefined): DpopKeyPair {
    const k = this.key(pluginId, profileId)
    const existing = this.entries.get(k)
    const resolved = keyPair ?? existing?.keyPair ?? generateDpopKeyPair()
    this.entries.set(k, { keyPair: resolved, ...(nonce !== undefined ? { nonce } : existing?.nonce ? { nonce: existing.nonce } : {}) })
    return resolved
  }

  get(pluginId: string, profileId: string): { readonly keyPair: DpopKeyPair; readonly nonce?: string | undefined } | undefined {
    return this.entries.get(this.key(pluginId, profileId))
  }

  clearPlugin(pluginId: string): void {
    const prefix = `${pluginId.trim().toLowerCase()}\0`
    for (const k of [...this.entries.keys()]) {
      if (k.startsWith(prefix)) this.entries.delete(k)
    }
  }

  clearAll(): void {
    this.entries.clear()
  }
}

export interface ExchangeBrokerIdJagInput extends RunEnterpriseManagedAuthOptions {
  readonly pluginId: string
  readonly profileId: string
  readonly bindDpop?: boolean | DpopKeyPair | undefined
  readonly targetHost?: string | undefined
  readonly persistToKeychain?: boolean | undefined
  readonly setActive?: boolean | undefined
}

export interface CreateBrokerDpopProofInput {
  readonly pluginId: string
  readonly profileId?: string | undefined
  readonly method: string
  readonly targetUrl: string
  readonly nonce?: string | undefined
  readonly nowMs?: number | undefined
}

export interface BrokerDpopProofResult {
  readonly profileId: string
  readonly jkt: string
  readonly authorization: string
  readonly dpopProof: string
}
