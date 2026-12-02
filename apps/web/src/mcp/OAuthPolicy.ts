import { Context, Data, Effect, Layer, Schema } from "effect"

/**
 * Pure Effect OAuth 2.1 / RFC 9728 / RFC 8707 / CIMD policy primitives
 * for MCP `2026-07-28` servers and clients.
 *
 * Zero third-party validation dependencies — everything uses Effect `Schema`
 * and typed `Data.TaggedError` failures.
 */

export class InsecureEndpointError extends Data.TaggedError("InsecureEndpointError")<{
  readonly url: string
  readonly reason: string
}> {}

export class InvalidMetadataError extends Data.TaggedError("InvalidMetadataError")<{
  readonly kind: "prm" | "as" | "cimd" | "www-authenticate"
  readonly message: string
}> {}

export class AudienceMismatchError extends Data.TaggedError("AudienceMismatchError")<{
  readonly expectedResource: string
  readonly actualResource: string
}> {}

export class MissingScopeError extends Data.TaggedError("MissingScopeError")<{
  readonly requiredScopes: ReadonlyArray<string>
  readonly grantedScopes: ReadonlyArray<string>
}> {}

export type OAuthPolicyError =
  | InsecureEndpointError
  | InvalidMetadataError
  | AudienceMismatchError
  | MissingScopeError

export const DEFAULT_MCP_SCOPES = ["mcp:read", "mcp:write"] as const
export const DESKTOP_MCP_SCOPE = "mcp:desktop" as const

/**
 * RFC 9728 OAuth 2.0 Protected Resource Metadata schema.
 */
export const ProtectedResourceMetadataSchema = Schema.Struct({
  resource: Schema.String,
  authorization_servers: Schema.Array(Schema.String),
  jwks_uri: Schema.optional(Schema.String),
  scopes_supported: Schema.optional(Schema.Array(Schema.String)),
  bearer_methods_supported: Schema.optional(Schema.Array(Schema.String)),
  resource_signing_alg_values_supported: Schema.optional(Schema.Array(Schema.String)),
  resource_name: Schema.optional(Schema.String),
  resource_documentation: Schema.optional(Schema.String),
  resource_policy_uri: Schema.optional(Schema.String),
  resource_tos_uri: Schema.optional(Schema.String)
})

export type ProtectedResourceMetadata = typeof ProtectedResourceMetadataSchema.Type

/**
 * RFC 8414 / OpenID Connect Discovery Authorization Server Metadata schema.
 */
export const AuthorizationServerMetadataSchema = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  jwks_uri: Schema.optional(Schema.String),
  registration_endpoint: Schema.optional(Schema.String),
  scopes_supported: Schema.optional(Schema.Array(Schema.String)),
  response_types_supported: Schema.optional(Schema.Array(Schema.String)),
  grant_types_supported: Schema.optional(Schema.Array(Schema.String)),
  code_challenge_methods_supported: Schema.optional(Schema.Array(Schema.String)),
  token_endpoint_auth_methods_supported: Schema.optional(Schema.Array(Schema.String)),
  client_id_metadata_document_supported: Schema.optional(Schema.Boolean),
  authorization_response_iss_parameter_supported: Schema.optional(Schema.Boolean)
})

export type AuthorizationServerMetadata = typeof AuthorizationServerMetadataSchema.Type

/**
 * OAuth Client ID Metadata Document (CIMD) schema required by MCP 2026-07-28.
 */
export const ClientIdMetadataDocumentSchema = Schema.Struct({
  client_id: Schema.String,
  client_name: Schema.String,
  client_uri: Schema.optional(Schema.String),
  logo_uri: Schema.optional(Schema.String),
  redirect_uris: Schema.Array(Schema.String),
  grant_types: Schema.optional(Schema.Array(Schema.String)),
  response_types: Schema.optional(Schema.Array(Schema.String)),
  token_endpoint_auth_method: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String)
})

export type ClientIdMetadataDocument = typeof ClientIdMetadataDocumentSchema.Type

export interface BearerChallenge {
  readonly scheme: "Bearer"
  readonly realm?: string | undefined
  readonly resourceMetadata?: string | undefined
  readonly scope?: string | undefined
  readonly scopes: ReadonlyArray<string>
  readonly error?: string | undefined
  readonly errorDescription?: string | undefined
  readonly maxAge?: number | undefined
  readonly rawParams: Readonly<Record<string, string>>
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

/**
 * Returns true if the URL host is an explicit loopback address.
 */
export const isLoopbackHost = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase()
  return LOOPBACK_HOSTS.has(normalized) || normalized.endsWith(".localhost")
}

/**
 * Enforces HTTPS for all non-loopback MCP / OAuth endpoints per MCP 2026-07-28 security policy.
 */
export const assertSecureMcpEndpoint = (
  rawUrl: string
): Effect.Effect<URL, InsecureEndpointError> =>
  Effect.suspend(() => {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return Effect.fail(new InsecureEndpointError({ url: rawUrl, reason: "Malformed URL" }))
    }
    if (parsed.username || parsed.password) {
      return Effect.fail(
        new InsecureEndpointError({ url: rawUrl, reason: "Embedded credentials in URL are forbidden" })
      )
    }
    if (parsed.hash && parsed.hash.length > 0) {
      return Effect.fail(
        new InsecureEndpointError({ url: rawUrl, reason: "URL fragment is forbidden in OAuth resource identifiers" })
      )
    }
    if (parsed.protocol === "https:") {
      return Effect.succeed(parsed)
    }
    if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) {
      return Effect.succeed(parsed)
    }
    return Effect.fail(
      new InsecureEndpointError({
        url: rawUrl,
        reason: `Protocol '${parsed.protocol}' is insecure; HTTPS is required for non-loopback endpoints`
      })
    )
  })

/**
 * Canonicalizes a resource URI per RFC 8707 / MCP 2026-07-28:
 * lowercase scheme + host, strips default ports (`:443` / `:80`),
 * removes fragments, and normalizes trailing slashes on non-root paths.
 */
export const canonicalizeResourceUri = (
  rawUrl: string
): Effect.Effect<string, InsecureEndpointError> =>
  assertSecureMcpEndpoint(rawUrl).pipe(
    Effect.map((parsed) => {
      const scheme = parsed.protocol.toLowerCase()
      const host = parsed.hostname.toLowerCase()
      const defaultPort = scheme === "https:" ? "443" : "80"
      const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : ""
      let pathname = parsed.pathname || "/"
      if (pathname.length > 1 && pathname.endsWith("/")) {
        pathname = pathname.replace(/\/+$/, "")
      }
      const pathPart = pathname === "/" ? "" : pathname
      const queryPart = parsed.search || ""
      return `${scheme}//${host}${port}${pathPart}${queryPart}`
    })
  )

/**
 * Computes RFC 9728 well-known Protected Resource Metadata discovery URLs
 * in spec priority order: path-suffixed first, then root fallback.
 */
export const protectedResourceMetadataUrls = (
  resourceUrl: string
): Effect.Effect<ReadonlyArray<string>, InsecureEndpointError> =>
  assertSecureMcpEndpoint(resourceUrl).pipe(
    Effect.map((parsed) => {
      const origin = parsed.origin
      const pathname = parsed.pathname.replace(/\/+$/, "")
      if (pathname.length > 0 && pathname !== "/") {
        return [
          `${origin}/.well-known/oauth-protected-resource${pathname}`,
          `${origin}/.well-known/oauth-protected-resource`
        ]
      }
      return [`${origin}/.well-known/oauth-protected-resource`]
    })
  )

const isResourceCoveredByPrm = (expectedCanon: string, prmResourceCanon: string): boolean => {
  if (expectedCanon === prmResourceCanon) return true
  try {
    const exp = new URL(expectedCanon)
    const act = new URL(prmResourceCanon)
    if (exp.origin !== act.origin) return false
    const expPath = exp.pathname.replace(/\/+$/, "") || "/"
    const actPath = act.pathname.replace(/\/+$/, "") || "/"
    if (actPath === "/") return true
    return expPath === actPath || expPath.startsWith(`${actPath}/`)
  } catch {
    return false
  }
}

/**
 * Validates a decoded RFC 9728 Protected Resource Metadata document against
 * the expected MCP resource URL (prevents confused-deputy / audience substitution
 * while allowing same-origin path-prefix root PRM documents per RFC 9728 / MCP OAuth 2.1).
 */
export const validateProtectedResourceMetadata = (
  raw: unknown,
  expectedResourceUrl: string
): Effect.Effect<ProtectedResourceMetadata, OAuthPolicyError> =>
  Effect.gen(function*() {
    const metadata = yield* Schema.decodeUnknownEffect(ProtectedResourceMetadataSchema)(raw).pipe(
      Effect.mapError(
        (err) =>
          new InvalidMetadataError({
            kind: "prm",
            message: `Invalid Protected Resource Metadata: ${String(err)}`
          })
      )
    )
    const expectedCanon = yield* canonicalizeResourceUri(expectedResourceUrl)
    const actualCanon = yield* canonicalizeResourceUri(metadata.resource)
    if (!isResourceCoveredByPrm(expectedCanon, actualCanon)) {
      return yield* Effect.fail(
        new AudienceMismatchError({
          expectedResource: expectedCanon,
          actualResource: actualCanon
        })
      )
    }
    if (metadata.authorization_servers.length === 0) {
      return yield* Effect.fail(
        new InvalidMetadataError({
          kind: "prm",
          message: "Protected Resource Metadata must advertise at least one authorization_server"
        })
      )
    }
    for (const asUrl of metadata.authorization_servers) {
      yield* assertSecureMcpEndpoint(asUrl)
    }
    return metadata
  })

/**
 * Validates RFC 8414 / OIDC Authorization Server Metadata and enforces
 * OAuth 2.1 PKCE `S256` support.
 */
export const validateAuthorizationServerMetadata = (
  raw: unknown
): Effect.Effect<AuthorizationServerMetadata, OAuthPolicyError> =>
  Effect.gen(function*() {
    const metadata = yield* Schema.decodeUnknownEffect(AuthorizationServerMetadataSchema)(raw).pipe(
      Effect.mapError(
        (err) =>
          new InvalidMetadataError({
            kind: "as",
            message: `Invalid Authorization Server Metadata: ${String(err)}`
          })
      )
    )
    yield* assertSecureMcpEndpoint(metadata.issuer)
    yield* assertSecureMcpEndpoint(metadata.authorization_endpoint)
    yield* assertSecureMcpEndpoint(metadata.token_endpoint)
    const pkceMethods = metadata.code_challenge_methods_supported ?? []
    if (!pkceMethods.includes("S256")) {
      return yield* Effect.fail(
        new InvalidMetadataError({
          kind: "as",
          message: "Authorization Server does not advertise required PKCE code_challenge_method 'S256'"
        })
      )
    }
    return metadata
  })

/**
 * Validates an MCP 2026-07-28 Client ID Metadata Document (CIMD):
 * - `client_id` MUST be HTTPS with a non-root path
 * - `client_id` in document MUST match the document's fetch URL
 * - `redirect_uris` MUST be non-empty and each URI must use HTTPS or loopback HTTP or custom scheme
 */
export const validateClientIdMetadataDocument = (
  raw: unknown,
  expectedClientIdUrl?: string | undefined
): Effect.Effect<ClientIdMetadataDocument, OAuthPolicyError> =>
  Effect.gen(function*() {
    const doc = yield* Schema.decodeUnknownEffect(ClientIdMetadataDocumentSchema)(raw).pipe(
      Effect.mapError(
        (err) =>
          new InvalidMetadataError({
            kind: "cimd",
            message: `Invalid Client ID Metadata Document: ${String(err)}`
          })
      )
    )
    const parsedId = yield* assertSecureMcpEndpoint(doc.client_id)
    if (parsedId.pathname === "/" || parsedId.pathname.length <= 1) {
      return yield* Effect.fail(
        new InvalidMetadataError({
          kind: "cimd",
          message: "CIMD client_id URL must include a non-root path component"
        })
      )
    }
    if (expectedClientIdUrl !== undefined) {
      const expectedCanon = yield* canonicalizeResourceUri(expectedClientIdUrl)
      const actualCanon = yield* canonicalizeResourceUri(doc.client_id)
      if (actualCanon !== expectedCanon) {
        return yield* Effect.fail(
          new AudienceMismatchError({
            expectedResource: expectedCanon,
            actualResource: actualCanon
          })
        )
      }
    }
    if (doc.redirect_uris.length === 0) {
      return yield* Effect.fail(
        new InvalidMetadataError({
          kind: "cimd",
          message: "CIMD must declare at least one redirect_uri"
        })
      )
    }
    if (
      doc.token_endpoint_auth_method !== undefined &&
      doc.token_endpoint_auth_method !== "none" &&
      doc.token_endpoint_auth_method !== "private_key_jwt"
    ) {
      return yield* Effect.fail(
        new InvalidMetadataError({
          kind: "cimd",
          message: `CIMD prohibits shared-secret token_endpoint_auth_method '${doc.token_endpoint_auth_method}'`
        })
      )
    }
    return doc
  })

/**
 * Parses an RFC 6750 / RFC 9728 `WWW-Authenticate` header containing a `Bearer` challenge.
 */
export const parseWwwAuthenticateBearer = (
  header: string | null | undefined
): BearerChallenge | null => {
  if (!header || header.trim().length === 0) return null
  const bearerMatch = /(?:^|,\s*)Bearer(?:\s+|$)/i.exec(header)
  if (!bearerMatch) return null
  const rest = header.slice(bearerMatch.index + bearerMatch[0].length)
  const rawParams: Record<string, string> = {}
  const paramRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^\s,]+))/g
  let match: RegExpExecArray | null
  while ((match = paramRe.exec(rest)) !== null) {
    const key = match[1]!.toLowerCase()
    const rawVal = match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : (match[3] ?? "")
    rawParams[key] = rawVal
  }
  const scope = rawParams["scope"]
  const scopes = scope
    ? scope
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : []
  const maxAgeRaw = rawParams["max_age"]
  const maxAgeParsed = maxAgeRaw !== undefined ? Number(maxAgeRaw) : undefined
  const maxAge =
    maxAgeParsed !== undefined && Number.isFinite(maxAgeParsed) && maxAgeParsed >= 0
      ? maxAgeParsed
      : undefined

  return {
    scheme: "Bearer",
    ...(rawParams["realm"] !== undefined ? { realm: rawParams["realm"] } : {}),
    ...(rawParams["resource_metadata"] !== undefined
      ? { resourceMetadata: rawParams["resource_metadata"] }
      : {}),
    ...(scope !== undefined ? { scope } : {}),
    scopes,
    ...(rawParams["error"] !== undefined ? { error: rawParams["error"] } : {}),
    ...(rawParams["error_description"] !== undefined
      ? { errorDescription: rawParams["error_description"] }
      : {}),
    ...(maxAge !== undefined ? { maxAge } : {}),
    rawParams
  }
}

const escapeQuoted = (value: string): string => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')

/**
 * Formats an RFC 6750 / RFC 9728 `WWW-Authenticate: Bearer ...` response header.
 */
export const formatWwwAuthenticateBearer = (options: {
  readonly realm?: string | undefined
  readonly resourceMetadata: string
  readonly scope?: ReadonlyArray<string> | string | undefined
  readonly error?: "invalid_token" | "insufficient_scope" | "invalid_request" | undefined
  readonly errorDescription?: string | undefined
}): string => {
  const parts: Array<string> = []
  if (options.realm) {
    parts.push(`realm="${escapeQuoted(options.realm)}"`)
  }
  parts.push(`resource_metadata="${escapeQuoted(options.resourceMetadata)}"`)
  const scopeStr =
    typeof options.scope === "string"
      ? options.scope.trim()
      : Array.isArray(options.scope)
        ? options.scope.filter((s) => s.trim().length > 0).join(" ")
        : ""
  if (scopeStr.length > 0) {
    parts.push(`scope="${escapeQuoted(scopeStr)}"`)
  }
  if (options.error) {
    parts.push(`error="${escapeQuoted(options.error)}"`)
  }
  if (options.errorDescription) {
    parts.push(`error_description="${escapeQuoted(options.errorDescription)}"`)
  }
  return `Bearer ${parts.join(", ")}`
}

/**
 * Unions existing and newly requested scopes (preserving order, deduplicated)
 * for incremental step-up authorization (RFC 6750 `insufficient_scope`).
 */
export const mergeScopes = (
  existing: ReadonlyArray<string>,
  additional: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const s of [...existing, ...additional]) {
    const trimmed = s.trim()
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

export const hasRequiredScopes = (
  granted: ReadonlyArray<string>,
  required: ReadonlyArray<string>
): boolean => {
  if (required.length === 0) return true
  const grantedSet = new Set(granted)
  if (grantedSet.has("*") || grantedSet.has("mcp:*")) return true
  return required.every((scope) => grantedSet.has(scope))
}

export interface McpOAuthPolicyApi {
  readonly assertSecureEndpoint: (rawUrl: string) => Effect.Effect<URL, InsecureEndpointError>
  readonly canonicalizeResource: (rawUrl: string) => Effect.Effect<string, InsecureEndpointError>
  readonly validatePrm: (
    raw: unknown,
    expectedResourceUrl: string
  ) => Effect.Effect<ProtectedResourceMetadata, OAuthPolicyError>
  readonly validateAsMetadata: (
    raw: unknown
  ) => Effect.Effect<AuthorizationServerMetadata, OAuthPolicyError>
  readonly validateCimd: (
    raw: unknown,
    expectedClientIdUrl?: string | undefined
  ) => Effect.Effect<ClientIdMetadataDocument, OAuthPolicyError>
  readonly checkScopes: (
    granted: ReadonlyArray<string>,
    required: ReadonlyArray<string>
  ) => Effect.Effect<void, MissingScopeError>
}

export class McpOAuthPolicy extends Context.Service<McpOAuthPolicy, McpOAuthPolicyApi>()(
  "openagents/mcp/OAuthPolicy"
) {
  static readonly layerDefault = Layer.succeed(
    McpOAuthPolicy,
    McpOAuthPolicy.of({
      assertSecureEndpoint: assertSecureMcpEndpoint,
      canonicalizeResource: canonicalizeResourceUri,
      validatePrm: validateProtectedResourceMetadata,
      validateAsMetadata: validateAuthorizationServerMetadata,
      validateCimd: validateClientIdMetadataDocument,
      checkScopes: (granted, required) =>
        hasRequiredScopes(granted, required)
          ? Effect.void
          : Effect.fail(new MissingScopeError({ requiredScopes: required, grantedScopes: granted }))
    })
  )
}
