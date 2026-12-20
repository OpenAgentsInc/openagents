import {
  ACCESS_TOKEN_TYPE,
  buildDpopBoundAuthHeaders,
  type ClientCredentialsTokenOptions,
  computeDpopAth,
  computeEcJwkThumbprint,
  createClientJwtAssertion,
  createDpopProof,
  type DpopKeyPair,
  exchangeSubjectTokenForIdJagWithPolicy,
  type ExchangeSubjectTokenForIdJagOptions,
  generateDpopKeyPair,
  ID_JAG_TOKEN_TYPE,
  ID_TOKEN_TYPE,
  JWT_BEARER_CLIENT_ASSERTION_TYPE,
  JWT_BEARER_GRANT_TYPE,
  normalizeDpopHtu,
  type OAuthEndpointPolicyAdapter,
  OAuthExtensionError,
  type OAuthExtensionTokenResult,
  redeemIdJagForMcpTokenWithPolicy,
  type RedeemIdJagForMcpTokenOptions,
  requestClientCredentialsTokenWithPolicy,
  runEnterpriseManagedAuthWithPolicy,
  type RunEnterpriseManagedAuthOptions,
  signEs256Jwt,
  TOKEN_EXCHANGE_GRANT_TYPE,
  type VerifiedDpopProof,
  verifyDpopProof
} from "@openagentsinc/agent/sandbox/oauthDpopIdJag.ts"
import type { Effect } from "effect"
import type { HttpClient } from "effect/http"
import {
  assertSecureMcpEndpoint,
  canonicalizeResourceUri,
  type InsecureEndpointError
} from "./OAuthPolicy.ts"

/**
 * Pure Effect implementations of MCP `2026-07-28` OAuth 2.1 Advanced Extensions,
 * delegating shared RFC 9449 `DPoP` + RFC 8693 `id-jag` primitives to
 * `@openagentsinc/agent/sandbox/oauthDpopIdJag.ts` (`ARC-07`, `#14950`).
 */

export {
  ACCESS_TOKEN_TYPE,
  buildDpopBoundAuthHeaders,
  computeDpopAth,
  computeEcJwkThumbprint,
  createClientJwtAssertion,
  createDpopProof,
  type DpopKeyPair,
  generateDpopKeyPair,
  ID_JAG_TOKEN_TYPE,
  ID_TOKEN_TYPE,
  JWT_BEARER_CLIENT_ASSERTION_TYPE,
  JWT_BEARER_GRANT_TYPE,
  normalizeDpopHtu,
  OAuthExtensionError,
  type OAuthExtensionTokenResult,
  signEs256Jwt,
  TOKEN_EXCHANGE_GRANT_TYPE,
  type VerifiedDpopProof,
  verifyDpopProof
}

const mcpEndpointPolicy: OAuthEndpointPolicyAdapter<InsecureEndpointError> = {
  assertSecureEndpoint: assertSecureMcpEndpoint,
  canonicalizeResource: canonicalizeResourceUri
}

export const requestClientCredentialsToken = (
  options: ClientCredentialsTokenOptions
): Effect.Effect<
  OAuthExtensionTokenResult,
  OAuthExtensionError | InsecureEndpointError,
  HttpClient.HttpClient
> => requestClientCredentialsTokenWithPolicy(options, mcpEndpointPolicy)

export const exchangeSubjectTokenForIdJag = (
  options: ExchangeSubjectTokenForIdJagOptions
): Effect.Effect<
  { readonly idJag: string; readonly issuedTokenType: string },
  OAuthExtensionError | InsecureEndpointError,
  HttpClient.HttpClient
> => exchangeSubjectTokenForIdJagWithPolicy(options, mcpEndpointPolicy)

export const redeemIdJagForMcpToken = (
  options: RedeemIdJagForMcpTokenOptions
): Effect.Effect<
  OAuthExtensionTokenResult,
  OAuthExtensionError | InsecureEndpointError,
  HttpClient.HttpClient
> => redeemIdJagForMcpTokenWithPolicy(options, mcpEndpointPolicy)

export const runEnterpriseManagedAuth = (
  options: RunEnterpriseManagedAuthOptions
): Effect.Effect<
  OAuthExtensionTokenResult,
  OAuthExtensionError | InsecureEndpointError,
  HttpClient.HttpClient
> => runEnterpriseManagedAuthWithPolicy(options, mcpEndpointPolicy)
