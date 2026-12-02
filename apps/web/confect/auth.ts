import type { AuthConfig } from "convex/server";

/**
 * Option A1 Custom JWT authentication config for self-hosted Convex.
 * Tokens are minted by openagents.com (`POST /api/auth/sync-token`) with
 * `sub: "acct_..."`, `sid`, `trust`, optional `email`/`orgId`, and verified
 * via `/.well-known/jwks.json`.
 */
export default {
  providers: [
    {
      type: "customJwt",
      applicationID: "openagents-sync",
      issuer: process.env["OA_SYNC_JWT_ISSUER"] ?? "https://openagents.com",
      jwks:
        process.env["OA_SYNC_JWKS_URL"] ??
        "https://openagents.com/.well-known/jwks.json",
      algorithm: "RS256",
    },
  ],
} satisfies AuthConfig;
